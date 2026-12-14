/**
 * Lightweight, dependency-free ONNX structural validator.
 *
 * The authoritative loadability check is creating an onnxruntime-web session
 * (browser only, heavy). Before paying that cost — and so the registry can flag
 * problems even when a session can't be created — we parse the ONNX ModelProto
 * protobuf just enough to read the IR version, opset imports, and graph
 * input/output names + node count. This catches the common failure modes:
 * opset newer than the runtime supports, empty graph, or a non-ONNX file.
 *
 * We only read a few top-level fields and never materialize tensor data, so it
 * is fast and memory-cheap. Any parse failure degrades to `ok:false` with a
 * clear error rather than throwing.
 *
 * Operators and tensors are looked for everywhere a model can hold them: the
 * main graph, the subgraphs of control-flow nodes (If, Loop, Scan: attribute
 * `g` and `graphs`), tensors in attributes (a Constant's `value`: `t`,
 * `tensors`, sparse tensors) and the bodies of model-local functions. A node
 * that calls a local function is not a custom operator; the operators of the
 * function body are checked instead.
 *
 * ModelProto field numbers (onnx.proto): ir_version=1, producer_name=2, graph=7,
 * opset_import=8, metadata_props=14, functions=25. GraphProto: node=1,
 * initializer=5, input=11, output=12, sparse_initializer=15. NodeProto: input=1,
 * op_type=4, attribute=5, domain=7. AttributeProto: t=5, g=6, tensors=10,
 * graphs=11, sparse_tensor=22, sparse_tensors=23. SparseTensorProto: values=1,
 * indices=2. FunctionProto: name=1, node=7, domain=10. TensorProto: dims=1,
 * data_type=2, name=8, external_data=13, data_location=14. ValueInfoProto: name=1.
 * OperatorSetIdProto: domain=1, version=2. StringStringEntryProto: key=1, value=2.
 */

/** onnxruntime-web 1.20 supports the ONNX default-domain opset up to ~21. */
export const MAX_SUPPORTED_OPSET = 21;
const MIN_SUPPORTED_OPSET = 7;

export interface OnnxOpset {
  domain: string;
  version: number;
}

/** ONNX tensor element-type enum → human name (subset used by imaging models). */
const ELEM_TYPE_NAMES: Record<number, string> = {
  1: 'float32',
  2: 'uint8',
  3: 'int8',
  4: 'uint16',
  5: 'int16',
  6: 'int32',
  7: 'int64',
  8: 'string',
  9: 'bool',
  10: 'float16',
  11: 'float64',
  12: 'uint32',
  13: 'uint64',
  16: 'bfloat16',
};

export interface TensorInfo {
  name: string;
  /** ONNX elem_type enum (0 = unknown). */
  elemType: number;
  /** Human name for the precision, e.g. "float32". */
  elemTypeName: string;
  /** Declared shape; a string entry is a symbolic/dynamic dim (e.g. "N"), -1 = unknown. */
  shape: (number | string)[];
}

export interface OnnxValidation {
  ok: boolean;
  irVersion?: number;
  opsets: OnnxOpset[];
  inputs: string[];
  outputs: string[];
  /** Full input tensor descriptors (shape + precision), when the graph declares them. */
  inputTensors: TensorInfo[];
  outputTensors: TensorInfo[];
  /** Distinct operator types present in the graph (for eyeballing unsupported ops). */
  opTypes: string[];
  /**
   * Distinct (domain, operator) pairs of every node, in subgraphs and local
   * function bodies too, without the calls to local functions; the default
   * domain is reported as `ai.onnx`.
   */
  nodeOps: { domain: string; opType: string }[];
  /** Functions the model defines itself (ModelProto.functions). */
  localFunctions: { domain: string; name: string }[];
  /** Operator types of the nodes that read a graph input directly, in graph order. */
  inputConsumers: string[];
  /** Initializer (weight) count per element type, e.g. `{ float32: 12, int8: 4 }`. */
  initializerTypes: Record<string, number>;
  /**
   * True when some tensor keeps its data in a separate file: an initializer of
   * the graph or of a subgraph, or a tensor in a node attribute.
   */
  externalData: boolean;
  /** True when a Conv node has a 5-D kernel or a 5-D input (a 3-D convolution). */
  conv3d: boolean;
  /** ModelProto.metadata_props as a plain map. */
  metadata: Record<string, string>;
  producer?: string;
  nodeCount?: number;
  errors: string[];
  warnings: string[];
}

interface Field {
  field: number;
  wire: number;
  /** varint value (wire 0). */
  varint: number;
  /** payload slice for length-delimited (wire 2). */
  start: number;
  end: number;
}

function readVarint(buf: Uint8Array, pos: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let p = pos;
  // Cap at 10 bytes (64-bit varint). Use Number; opset/ir versions are small.
  for (let i = 0; i < 10; i++) {
    if (p >= buf.length) throw new Error('varint overran buffer');
    const b = buf[p]!;
    result += (b & 0x7f) * Math.pow(2, shift);
    p++;
    if ((b & 0x80) === 0) return { value: result, next: p };
    shift += 7;
  }
  throw new Error('varint too long');
}

function* scanFields(buf: Uint8Array, start: number, end: number): Generator<Field> {
  let p = start;
  while (p < end) {
    const { value: tag, next } = readVarint(buf, p);
    p = next;
    const field = Math.floor(tag / 8);
    const wire = tag & 0x7;
    if (wire === 0) {
      const v = readVarint(buf, p);
      yield { field, wire, varint: v.value, start: p, end: v.next };
      p = v.next;
    } else if (wire === 2) {
      const len = readVarint(buf, p);
      const s = len.next;
      const e = s + len.value;
      if (e > end) throw new Error('length-delimited field overran buffer');
      yield { field, wire, varint: 0, start: s, end: e };
      p = e;
    } else if (wire === 5) {
      yield { field, wire, varint: 0, start: p, end: p + 4 };
      p += 4;
    } else if (wire === 1) {
      yield { field, wire, varint: 0, start: p, end: p + 8 };
      p += 8;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
}

function readString(buf: Uint8Array, start: number, end: number): string {
  return new TextDecoder().decode(buf.subarray(start, end));
}

function parseOpset(buf: Uint8Array, start: number, end: number): OnnxOpset {
  let domain = '';
  let version = 0;
  for (const f of scanFields(buf, start, end)) {
    if (f.field === 1 && f.wire === 2) domain = readString(buf, f.start, f.end);
    else if (f.field === 2 && f.wire === 0) version = f.varint;
  }
  return { domain, version };
}

/** TypeProto → { elemType, shape }. TypeProto.tensor_type(1) → Tensor.elem_type(1)/shape(2); shape.dim(1) → dim_value(1)/dim_param(2). */
function parseTypeProto(buf: Uint8Array, start: number, end: number): { elemType: number; shape: (number | string)[] } {
  let elemType = 0;
  const shape: (number | string)[] = [];
  for (const f of scanFields(buf, start, end)) {
    if (f.field === 1 && f.wire === 2) {
      // Tensor
      for (const t of scanFields(buf, f.start, f.end)) {
        if (t.field === 1 && t.wire === 0) elemType = t.varint;
        else if (t.field === 2 && t.wire === 2) {
          // TensorShapeProto
          for (const s of scanFields(buf, t.start, t.end)) {
            if (s.field === 1 && s.wire === 2) {
              // Dimension
              let dim: number | string = -1;
              for (const d of scanFields(buf, s.start, s.end)) {
                if (d.field === 1 && d.wire === 0) dim = d.varint;
                else if (d.field === 2 && d.wire === 2) dim = readString(buf, d.start, d.end);
              }
              shape.push(dim);
            }
          }
        }
      }
    }
  }
  return { elemType, shape };
}

/** ValueInfoProto → TensorInfo. name(1), type(2). */
function parseValueInfo(buf: Uint8Array, start: number, end: number): TensorInfo {
  let name = '';
  let elemType = 0;
  let shape: (number | string)[] = [];
  for (const f of scanFields(buf, start, end)) {
    if (f.field === 1 && f.wire === 2) name = readString(buf, f.start, f.end);
    else if (f.field === 2 && f.wire === 2) {
      const t = parseTypeProto(buf, f.start, f.end);
      elemType = t.elemType;
      shape = t.shape;
    }
  }
  return { name, elemType, elemTypeName: ELEM_TYPE_NAMES[elemType] ?? `type${elemType}`, shape };
}

interface GraphNode {
  opType: string;
  domain: string;
  inputs: string[];
}

interface Initializer {
  name: string;
  dims: number[];
  elemType: number;
  external: boolean;
}

/** TensorProto → name, dims, element type and whether its data lives outside the file. */
function parseInitializer(buf: Uint8Array, start: number, end: number): Initializer {
  const init: Initializer = { name: '', dims: [], elemType: 0, external: false };
  for (const f of scanFields(buf, start, end)) {
    if (f.field === 1 && f.wire === 0) init.dims.push(f.varint);
    else if (f.field === 1 && f.wire === 2) {
      // packed repeated int64
      let p = f.start;
      while (p < f.end) {
        const v = readVarint(buf, p);
        init.dims.push(v.value);
        p = v.next;
      }
    } else if (f.field === 2 && f.wire === 0) init.elemType = f.varint;
    else if (f.field === 8 && f.wire === 2) init.name = readString(buf, f.start, f.end);
    else if (f.field === 13 && f.wire === 2) init.external = true;
    // Any value but DEFAULT (0), read as the whole varint like the Rust check (src-tauri/src/onnx_scan.rs):
    // an int32 enum keeps the low 32 bits, so 2^32 + 1 is EXTERNAL.
    else if (f.field === 14 && f.wire === 0 && f.varint !== 0) init.external = true;
  }
  return init;
}

/** Deepest subgraph nesting read; deeper files are refused (a malformed file cannot exhaust the stack). */
const MAX_GRAPH_DEPTH = 32;

interface ParsedGraph {
  inputTensors: TensorInfo[];
  outputTensors: TensorInfo[];
  /** Nodes of this graph only. */
  nodes: GraphNode[];
  /** Initializers of this graph only. */
  initializers: Initializer[];
  /** Nodes of this graph and of every subgraph in its attributes. */
  allNodes: GraphNode[];
  /** Initializers of this graph and of every subgraph. */
  allInitializers: Initializer[];
  /** True when any tensor here or below (attributes included) uses external data. */
  externalData: boolean;
}

/** What a node's attributes hold: subgraphs and tensors. */
interface AttributeContent {
  graphs: ParsedGraph[];
  tensors: Initializer[];
}

/** SparseTensorProto → its values and indices tensors. */
function parseSparse(buf: Uint8Array, start: number, end: number, out: Initializer[]): void {
  for (const f of scanFields(buf, start, end)) {
    if ((f.field === 1 || f.field === 2) && f.wire === 2) out.push(parseInitializer(buf, f.start, f.end));
  }
}

/** AttributeProto → subgraphs (g, graphs) and tensors (t, tensors, sparse_tensor, sparse_tensors). */
function parseAttribute(buf: Uint8Array, start: number, end: number, depth: number, out: AttributeContent): void {
  for (const f of scanFields(buf, start, end)) {
    if (f.wire !== 2) continue;
    if (f.field === 5 || f.field === 10) out.tensors.push(parseInitializer(buf, f.start, f.end));
    else if (f.field === 22 || f.field === 23) parseSparse(buf, f.start, f.end, out.tensors);
    else if (f.field === 6 || f.field === 11) {
      // Refuse rather than skip: an unread subgraph could hide a custom operator.
      if (depth >= MAX_GRAPH_DEPTH) throw new Error(`subgraphs nested more than ${MAX_GRAPH_DEPTH} deep`);
      out.graphs.push(parseGraph(buf, f.start, f.end, depth + 1));
    }
  }
}

/** NodeProto → op type, domain and input names; subgraphs and tensors of its attributes go to `content`. */
function parseNode(buf: Uint8Array, start: number, end: number, depth: number, content: AttributeContent): GraphNode {
  const node: GraphNode = { opType: '', domain: '', inputs: [] };
  for (const f of scanFields(buf, start, end)) {
    if (f.wire !== 2) continue;
    if (f.field === 1) node.inputs.push(readString(buf, f.start, f.end));
    else if (f.field === 4) node.opType = readString(buf, f.start, f.end);
    else if (f.field === 7) node.domain = readString(buf, f.start, f.end);
    else if (f.field === 5) parseAttribute(buf, f.start, f.end, depth, content);
  }
  return node;
}

/** Fold the nodes, initializers and attribute tensors of subgraphs into their parent. */
function absorb(g: ParsedGraph, content: AttributeContent): void {
  for (const sub of content.graphs) {
    g.allNodes.push(...sub.allNodes);
    g.allInitializers.push(...sub.allInitializers);
    if (sub.externalData) g.externalData = true;
  }
  if (content.tensors.some((t) => t.external)) g.externalData = true;
}

function parseGraph(buf: Uint8Array, start: number, end: number, depth = 0): ParsedGraph {
  const g: ParsedGraph = {
    inputTensors: [],
    outputTensors: [],
    nodes: [],
    initializers: [],
    allNodes: [],
    allInitializers: [],
    externalData: false,
  };
  const content: AttributeContent = { graphs: [], tensors: [] };
  const sparse: Initializer[] = [];
  for (const f of scanFields(buf, start, end)) {
    if (f.wire !== 2) continue;
    if (f.field === 1) g.nodes.push(parseNode(buf, f.start, f.end, depth, content));
    else if (f.field === 5) g.initializers.push(parseInitializer(buf, f.start, f.end));
    else if (f.field === 11) g.inputTensors.push(parseValueInfo(buf, f.start, f.end));
    else if (f.field === 12) g.outputTensors.push(parseValueInfo(buf, f.start, f.end));
    else if (f.field === 15) parseSparse(buf, f.start, f.end, sparse);
  }
  // Before IR 4 every initializer was also listed as a graph input; those are weights, not inputs.
  const weights = new Set(g.initializers.map((i) => i.name));
  g.inputTensors = g.inputTensors.filter((t) => !weights.has(t.name));
  g.allNodes.push(...g.nodes);
  g.allInitializers.push(...g.initializers);
  g.externalData = g.initializers.some((i) => i.external) || sparse.some((i) => i.external);
  absorb(g, content);
  return g;
}

interface ParsedFunction {
  domain: string;
  name: string;
  /** Nodes of the body, with those of any subgraph in it. */
  nodes: GraphNode[];
  externalData: boolean;
}

/** FunctionProto → name, domain and body nodes. */
function parseFunction(buf: Uint8Array, start: number, end: number): ParsedFunction {
  const fn: ParsedFunction = { domain: '', name: '', nodes: [], externalData: false };
  const content: AttributeContent = { graphs: [], tensors: [] };
  for (const f of scanFields(buf, start, end)) {
    if (f.wire !== 2) continue;
    if (f.field === 1) fn.name = readString(buf, f.start, f.end);
    else if (f.field === 10) fn.domain = readString(buf, f.start, f.end);
    else if (f.field === 7) fn.nodes.push(parseNode(buf, f.start, f.end, 0, content));
  }
  for (const sub of content.graphs) {
    fn.nodes.push(...sub.allNodes);
    if (sub.externalData) fn.externalData = true;
  }
  if (content.tensors.some((t) => t.external)) fn.externalData = true;
  return fn;
}

/** Fill the graph-derived fields of a validation result. */
function describeGraph(result: OnnxValidation, g: ParsedGraph, functions: readonly ParsedFunction[]): void {
  result.inputTensors = g.inputTensors;
  result.outputTensors = g.outputTensors;
  result.inputs = g.inputTensors.map((t) => t.name);
  result.outputs = g.outputTensors.map((t) => t.name);
  result.nodeCount = g.nodes.length;
  result.localFunctions = functions.map((f) => ({ domain: f.domain, name: f.name }));
  const local = new Set(functions.map((f) => `${f.domain}\u0000${f.name}`));
  // Every operator that runs: the graph, its subgraphs and the bodies of local functions,
  // but not the calls to local functions (their bodies stand for them).
  const ops = [...g.allNodes, ...functions.flatMap((f) => f.nodes)].filter((n) => !local.has(`${n.domain}\u0000${n.opType}`));
  result.opTypes = [...new Set(ops.map((n) => n.opType))].sort();
  const pairs = new Map<string, { domain: string; opType: string }>();
  for (const n of ops) {
    const domain = n.domain === '' ? 'ai.onnx' : n.domain;
    pairs.set(`${domain}\u0000${n.opType}`, { domain, opType: n.opType });
  }
  result.nodeOps = [...pairs.values()].sort((a, b) =>
    a.domain === b.domain ? a.opType.localeCompare(b.opType) : a.domain.localeCompare(b.domain)
  );
  const inputNames = new Set(result.inputs);
  result.inputConsumers = g.nodes.filter((n) => n.inputs.some((i) => inputNames.has(i))).map((n) => n.opType);
  const byName = new Map(g.allInitializers.map((i) => [i.name, i]));
  const inputRank = new Map(g.inputTensors.map((t) => [t.name, t.shape.length]));
  result.conv3d = ops.some(
    (n) =>
      n.opType === 'Conv' &&
      (byName.get(n.inputs[1] ?? '')?.dims.length === 5 || inputRank.get(n.inputs[0] ?? '') === 5)
  );
  result.externalData = g.externalData || functions.some((f) => f.externalData);
  const types: Record<string, number> = {};
  for (const i of g.allInitializers) {
    const name = ELEM_TYPE_NAMES[i.elemType] ?? `type${i.elemType}`;
    types[name] = (types[name] ?? 0) + 1;
  }
  result.initializerTypes = types;
}

/** StringStringEntryProto → [key, value]. */
function parseEntry(buf: Uint8Array, start: number, end: number): [string, string] {
  let key = '';
  let value = '';
  for (const f of scanFields(buf, start, end)) {
    if (f.field === 1 && f.wire === 2) key = readString(buf, f.start, f.end);
    else if (f.field === 2 && f.wire === 2) value = readString(buf, f.start, f.end);
  }
  return [key, value];
}

/** Parse and sanity-check an ONNX model buffer. Never throws. */
export function validateOnnx(bytes: Uint8Array): OnnxValidation {
  const result: OnnxValidation = {
    ok: false,
    opsets: [],
    inputs: [],
    outputs: [],
    inputTensors: [],
    outputTensors: [],
    opTypes: [],
    nodeOps: [],
    localFunctions: [],
    inputConsumers: [],
    initializerTypes: {},
    externalData: false,
    conv3d: false,
    metadata: {},
    errors: [],
    warnings: [],
  };
  try {
    let graph: ParsedGraph | null = null;
    // Protobuf merges repeated `graph` fields; external data in any of them counts.
    let anyGraphExternal = false;
    const functions: ParsedFunction[] = [];
    for (const f of scanFields(bytes, 0, bytes.length)) {
      if (f.field === 1 && f.wire === 0) result.irVersion = f.varint;
      else if (f.field === 8 && f.wire === 2) result.opsets.push(parseOpset(bytes, f.start, f.end));
      else if (f.field === 2 && f.wire === 2) result.producer = readString(bytes, f.start, f.end);
      else if (f.field === 7 && f.wire === 2) {
        graph = parseGraph(bytes, f.start, f.end);
        if (graph.externalData) anyGraphExternal = true;
      } else if (f.field === 25 && f.wire === 2) functions.push(parseFunction(bytes, f.start, f.end));
      else if (f.field === 14 && f.wire === 2) {
        const [k, v] = parseEntry(bytes, f.start, f.end);
        if (k) result.metadata[k] = v;
      }
    }
    // Functions can follow the graph in the file, so the graph is described after the scan.
    if (graph) describeGraph(result, graph, functions);
    if (anyGraphExternal) result.externalData = true;
  } catch (e) {
    result.errors.push(`Not a parseable ONNX model: ${(e as Error).message}`);
    return result;
  }

  if (result.irVersion === undefined && result.opsets.length === 0 && result.nodeCount === undefined) {
    result.errors.push('File does not look like an ONNX model (no ir_version/opset/graph found).');
    return result;
  }
  if (!result.nodeCount || result.nodeCount === 0) {
    result.errors.push('ONNX graph has no nodes.');
  }
  if (result.inputs.length === 0) result.errors.push('ONNX graph declares no inputs.');
  if (result.outputs.length === 0) result.errors.push('ONNX graph declares no outputs.');

  const defaultOpset = result.opsets.find((o) => o.domain === '' || o.domain === 'ai.onnx');
  if (defaultOpset) {
    if (defaultOpset.version > MAX_SUPPORTED_OPSET) {
      result.warnings.push(
        `Opset ${defaultOpset.version} exceeds the supported ${MAX_SUPPORTED_OPSET}; the model may fail to load in the browser runtime.`
      );
    } else if (defaultOpset.version < MIN_SUPPORTED_OPSET) {
      result.warnings.push(`Opset ${defaultOpset.version} is very old (< ${MIN_SUPPORTED_OPSET}); operators may be unsupported.`);
    }
  }

  result.ok = result.errors.length === 0;
  return result;
}
