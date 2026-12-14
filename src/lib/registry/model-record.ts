/**
 * Model registry record (`tamias.modelrecord.v1`): every field the benchmarking
 * plan asks the registry to hold for a model, in one versioned JSON object that
 * can be exported, archived with a benchmark, and cited in a paper.
 *
 * Built from a {@link RegistryEntry} alone (no model bytes), so it works for any
 * registered model. Fields an older entry did not record are named in `missing`
 * rather than guessed. Pure: the caller passes `generatedAt`.
 */

import type {
  PostprocessingProfile,
  PreprocessingProfile,
  RegistryEntry,
  RuntimeCheckSummary,
  StoredTensor,
} from './registry';

export interface ModelRecord {
  schema: 'tamias.modelrecord.v1';
  name: string;
  task?: string;
  version: string;
  licence: string;
  modality: string;
  sourceUrl?: string;
  /** SHA-256 of the .onnx file. */
  sha256: string;
  onnx: {
    irVersion?: number;
    /** Default-domain (ai.onnx) opset. */
    opset?: number;
    opsets: { domain: string; version: number }[];
    inputs: StoredTensor[];
    outputs: StoredTensor[];
    operators?: string[];
    nodeCount?: number;
    producer?: string;
    structureOk: boolean;
  };
  preprocessing?: PreprocessingProfile;
  postprocessing?: PostprocessingProfile;
  runtime?: RuntimeCheckSummary;
  intendedUse?: string;
  limitations?: string;
  addedAt: string;
  generatedAt: string;
  /** Plan fields this entry does not record. */
  missing: string[];
}

/** Assemble the exportable record for one registry entry. */
export function buildModelRecord(entry: RegistryEntry, generatedAt: string): ModelRecord {
  const v = entry.validation;
  const inputs: StoredTensor[] =
    v.inputTensors ?? v.inputs.map((name, i) => ({ name, elemTypeName: i === 0 ? v.precision ?? '' : '', shape: i === 0 ? v.inputShape ?? [] : [] }));
  const outputs: StoredTensor[] = v.outputTensors ?? v.outputs.map((name) => ({ name, elemTypeName: '', shape: [] }));
  const opset = v.opsets.find((o) => o.domain === '' || o.domain === 'ai.onnx')?.version;

  const missing: string[] = [];
  if (!entry.task) missing.push('task');
  if (!entry.sourceUrl) missing.push('source URL');
  if (!entry.intendedUse) missing.push('intended use');
  if (!entry.limitations) missing.push('limitations');
  if (!entry.preprocessing) missing.push('pre-processing profile');
  if (!entry.postprocessing) missing.push('post-processing profile');
  if (!entry.runtime) missing.push('browser runtime check');
  if (!v.outputTensors) missing.push('output shapes');

  return {
    schema: 'tamias.modelrecord.v1',
    name: entry.name,
    ...(entry.task ? { task: entry.task } : {}),
    version: entry.version,
    licence: entry.license,
    modality: entry.modality,
    ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
    sha256: entry.hash,
    onnx: {
      ...(v.irVersion !== undefined ? { irVersion: v.irVersion } : {}),
      ...(opset !== undefined ? { opset } : {}),
      opsets: v.opsets,
      inputs,
      outputs,
      ...(v.opTypes ? { operators: v.opTypes } : {}),
      ...(v.nodeCount !== undefined ? { nodeCount: v.nodeCount } : {}),
      ...(v.producer ? { producer: v.producer } : {}),
      structureOk: v.ok,
    },
    ...(entry.preprocessing ? { preprocessing: entry.preprocessing } : {}),
    ...(entry.postprocessing ? { postprocessing: entry.postprocessing } : {}),
    ...(entry.runtime ? { runtime: entry.runtime } : {}),
    ...(entry.intendedUse ? { intendedUse: entry.intendedUse } : {}),
    ...(entry.limitations ? { limitations: entry.limitations } : {}),
    addedAt: entry.addedAt,
    generatedAt,
    missing,
  };
}

/** File name for a downloaded record, safe on every file system. */
export function modelRecordFileName(m: { name: string; version: string }): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return `model-record-${safe(m.name)}-${safe(m.version)}.json`;
}
