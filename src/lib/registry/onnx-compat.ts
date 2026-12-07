/**
 * Browser-runtime check of an ONNX model, from the structure {@link validateOnnx}
 * reads. Pure: no session is created and nothing is loaded.
 *
 * It answers, before a run: will onnxruntime-web load this file at all (WASM),
 * which operators the WebGPU execution provider has no kernel for (onnxruntime
 * then runs those nodes on the CPU, which is slower but works), what precision
 * the inputs and weights use, how the inputs are laid out, whether the graph
 * seems to normalise its own input, and whether the model fits TAMIAS's volume
 * pipeline (the inference worker feeds one float32 tensor [1, 1, Z, Y, X]).
 *
 * The WebGPU operator table is generated from the one shipped with the installed
 * onnxruntime-web (see ./webgpu-ops.ts). These are hints: the authoritative test
 * is creating a session, which happens when the model runs.
 */

import { MAX_SUPPORTED_OPSET, type OnnxValidation } from './onnx-validate';
import { WEBGPU_OPS, WEBGPU_OPS_VERSION } from './webgpu-ops';

export type CompatStatus = 'ok' | 'warn' | 'fail';

export interface CompatInput {
  name: string;
  elemTypeName: string;
  shape: (number | string)[];
  /** Named or unknown dimensions, set when the model runs. */
  dynamicDims: string[];
  layout: 'NCHW' | 'NHWC' | 'NCDHW' | 'other';
}

export interface OnnxCompatibility {
  wasm: { status: CompatStatus; notes: string[] };
  webgpu: { status: CompatStatus; notes: string[]; cpuFallbackOps: string[] };
  /** For example "inputs float32; weights float16". */
  precision: string;
  /** True for QDQ or integer-arithmetic quantized graphs. */
  quantized: boolean;
  inputs: CompatInput[];
  /** One sentence on input normalisation, a hint. */
  normalisation: string;
  /** Whether the model takes what TAMIAS's segmentation worker sends. */
  volumePipeline: { fits: boolean; note: string };
  /** onnxruntime-web version whose operator table was used. */
  opsTableVersion: string;
}

/** Domains every onnxruntime-web build has kernels for. */
const BUILT_IN_DOMAINS = new Set(['ai.onnx', 'com.microsoft']);
const QUANT_OPS = new Set([
  'QuantizeLinear',
  'DequantizeLinear',
  'QLinearConv',
  'QLinearMatMul',
  'MatMulInteger',
  'ConvInteger',
  'DynamicQuantizeLinear',
  'MatMulNBits',
]);
const RESCALE_OPS = new Set(['Sub', 'Div', 'Mul', 'Add', 'BatchNormalization', 'InstanceNormalization', 'LayerNormalization']);

function worst(a: CompatStatus, b: CompatStatus): CompatStatus {
  const rank: Record<CompatStatus, number> = { ok: 0, warn: 1, fail: 2 };
  return rank[a] >= rank[b] ? a : b;
}

function layoutOf(shape: (number | string)[]): CompatInput['layout'] {
  const small = (d: number | string | undefined) => typeof d === 'number' && d >= 1 && d <= 4;
  if (shape.length === 5 && small(shape[1])) return 'NCDHW';
  if (shape.length === 4 && small(shape[1])) return 'NCHW';
  if (shape.length === 4 && small(shape[3])) return 'NHWC';
  return 'other';
}

/** Opset version the graph imports for a domain (`ai.onnx` matches the empty default). */
function opsetFor(v: OnnxValidation, domain: string): number | undefined {
  return v.opsets.find((o) => (o.domain === '' ? 'ai.onnx' : o.domain) === domain)?.version;
}

/**
 * Whether the WebGPU provider has a kernel for `opType` at the model's opset of
 * `domain`: the opset must fall inside one of the operator's ranges (GridSample
 * "16-19" has none at opset 20, where the operator changed).
 */
export function webgpuHasKernel(domain: string, opType: string, opset: number): boolean {
  const entry = WEBGPU_OPS[domain]?.[opType];
  return !!entry && entry.ranges.some(([from, to]) => opset >= from && (to === null || opset <= to));
}

/** Judge a parsed model against the onnxruntime-web WASM and WebGPU providers. */
export function assessCompatibility(parsed: OnnxValidation): OnnxCompatibility {
  // Validation objects stored or built before the graph details existed lack them.
  const v: OnnxValidation = {
    ...parsed,
    nodeOps: parsed.nodeOps ?? [],
    inputConsumers: parsed.inputConsumers ?? [],
    initializerTypes: parsed.initializerTypes ?? {},
    metadata: parsed.metadata ?? {},
  };
  const wasm = { status: 'ok' as CompatStatus, notes: [] as string[] };
  const webgpu = { status: 'ok' as CompatStatus, notes: [] as string[], cpuFallbackOps: [] as string[] };
  const both = (status: CompatStatus, note: string) => {
    wasm.status = worst(wasm.status, status);
    webgpu.status = worst(webgpu.status, status);
    wasm.notes.push(note);
    webgpu.notes.push(note);
  };

  if (!v.ok) both('fail', v.errors[0] ?? 'The file is not a valid ONNX model.');

  if (v.externalData) {
    both(
      'fail',
      'Weights are stored in a separate external-data file. TAMIAS loads a single .onnx file; re-export with the weights inside the model.'
    );
  }

  const opset = opsetFor(v, 'ai.onnx');
  if (opset !== undefined && opset > MAX_SUPPORTED_OPSET) {
    both('warn', `Opset ${opset} is newer than ${MAX_SUPPORTED_OPSET}, the newest this check knows the runtime supports.`);
  }

  const custom = v.nodeOps.filter((o) => !BUILT_IN_DOMAINS.has(o.domain));
  const ml = custom.filter((o) => o.domain === 'ai.onnx.ml');
  const other = custom.filter((o) => o.domain !== 'ai.onnx.ml');
  if (other.length > 0) {
    both(
      'fail',
      `Custom operators onnxruntime-web has no kernels for: ${other.map((o) => `${o.domain}.${o.opType}`).join(', ')}.`
    );
  }
  if (ml.length > 0) {
    both('warn', `Classic machine-learning operators (${ml.map((o) => o.opType).join(', ')}) may be missing from the browser build.`);
  }

  // WebGPU: operators without a kernel run on the CPU (WASM) provider instead.
  for (const o of v.nodeOps) {
    if (!BUILT_IN_DOMAINS.has(o.domain)) continue;
    if (!webgpuHasKernel(o.domain, o.opType, opsetFor(v, o.domain) ?? 1)) webgpu.cpuFallbackOps.push(o.opType);
  }
  if (v.conv3d) webgpu.cpuFallbackOps.push('Conv (3-D)');
  if (webgpu.cpuFallbackOps.length > 0) {
    webgpu.status = worst(webgpu.status, 'warn');
    webgpu.notes.push(
      `No WebGPU kernel for ${webgpu.cpuFallbackOps.join(', ')}; these run on the CPU, with copies between GPU and CPU memory.`
    );
  }

  const inputTypes = [...new Set(v.inputTensors.map((t) => t.elemTypeName))];
  const weightTypes = Object.keys(v.initializerTypes).sort();
  const precision = `inputs ${inputTypes.join(', ') || 'not declared'}; weights ${weightTypes.join(', ') || 'none'}`;
  if (inputTypes.includes('float16') || weightTypes.includes('float16')) {
    webgpu.notes.push('float16 tensors need a GPU with the shader-f16 feature; WASM computes them more slowly.');
  }
  if (inputTypes.includes('float64') || weightTypes.includes('float64')) {
    webgpu.status = worst(webgpu.status, 'warn');
    webgpu.notes.push('WebGPU has no float64; nodes that use it run on the CPU.');
  }
  const quantized = v.opTypes.some((op) => QUANT_OPS.has(op));

  const inputs: CompatInput[] = v.inputTensors.map((t) => ({
    name: t.name,
    elemTypeName: t.elemTypeName,
    shape: t.shape,
    dynamicDims: t.shape.filter((d) => typeof d === 'string' || d < 0).map(String),
    layout: layoutOf(t.shape),
  }));

  const rescales = v.inputConsumers.filter((op) => RESCALE_OPS.has(op));
  const meta = Object.entries(v.metadata).filter(([k]) => /norm|mean|std|scale|window/i.test(k));
  const metaText = meta.length > 0 ? ` Model metadata: ${meta.map(([k, val]) => `${k}: ${val}`).join('; ')}.` : '';
  const normalisation =
    rescales.length > 0
      ? `The graph applies ${[...new Set(rescales)].join(', ')} to its input first; if that rescales intensities, the manifest should not normalise again.${metaText}`
      : `The graph does not rescale its input itself, so the manifest's normalisation has to match training.${metaText}`;

  const first = v.inputTensors[0];
  let volumePipeline: OnnxCompatibility['volumePipeline'];
  if (!first) volumePipeline = { fits: false, note: 'The graph declares no input.' };
  else if (v.inputTensors.length > 1)
    volumePipeline = { fits: false, note: `The graph has ${v.inputTensors.length} inputs; the volume pipeline feeds one.` };
  else if (first.shape.length !== 5)
    volumePipeline = {
      fits: false,
      note: `Input is ${first.shape.length}-D; the volume pipeline feeds a 5-D tensor [1, 1, Z, Y, X].`,
    };
  else if (first.elemTypeName !== 'float32')
    volumePipeline = { fits: false, note: `Input is ${first.elemTypeName}; the volume pipeline feeds float32.` };
  else if (typeof first.shape[1] === 'number' && first.shape[1] !== 1)
    volumePipeline = { fits: false, note: `Input has ${first.shape[1]} channels; the volume pipeline feeds one.` };
  else volumePipeline = { fits: true, note: 'Takes one float32 tensor [1, 1, Z, Y, X], as the volume pipeline sends.' };

  return {
    wasm,
    webgpu,
    precision,
    quantized,
    inputs,
    normalisation,
    volumePipeline,
    opsTableVersion: WEBGPU_OPS_VERSION,
  };
}
