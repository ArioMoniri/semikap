import type { BenchmarkTask } from '../datasets/manifest';
import type { AnyDatasetLock } from '../datasets/lock';
import type { BenchmarkRecord } from './types';
import { recordModelKey } from '../eval/compare-records';

/**
 * A comparison's models as a definition names them: each model's weights hash,
 * or its name@version when its results were imported (no weights). Only the
 * comparison's own models, never every registered one.
 */
export function comparisonModelHashes(models: readonly { id: string }[], records: readonly BenchmarkRecord[]): string[] {
  const hashOf = (id: string) => records.find((r) => recordModelKey(r) === id)?.model.sha256 || id;
  return [...new Set(models.map((m) => hashOf(m.id)))];
}

/** The reference-set lock a definition is bound to (enough to verify against). */
export interface BoundReferenceLock {
  schema: AnyDatasetLock['schema'];
  datasetName: string;
  caseCount: number;
  fingerprint: string;
  caseListSha256?: string;
  labelsSha256?: string;
}

/**
 * A versioned, lockable benchmark definition binding a dataset, a set of model
 * hashes, and metric configuration (Phase 4).
 */
export interface BenchmarkDefinition {
  schema: 'tamias.benchmarkdef.v1';
  id: string;
  name: string;
  version: string;
  task: BenchmarkTask;
  datasetName: string;
  modelHashes: string[];
  metricConfig: { surface: boolean };
  locked: boolean;
  createdAt: string;
  /** Reference set the results were scored on; set when the definition is locked with one. */
  referenceLock?: BoundReferenceLock;
}

const VALID_TASKS: readonly BenchmarkTask[] = ['segmentation', 'classification'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== 'string') {
    throw new TypeError(`BenchmarkDefinition.${key} must be a string`);
  }
  return value;
}

/**
 * Parse an unknown value into a BenchmarkDefinition, throwing precise TypeErrors
 * when the schema, task, model hashes, or boolean fields are invalid.
 */
export function parseBenchmarkDefinition(raw: unknown): BenchmarkDefinition {
  if (!isObject(raw)) {
    throw new TypeError('BenchmarkDefinition must be an object');
  }
  if (raw['schema'] !== 'tamias.benchmarkdef.v1') {
    throw new TypeError("BenchmarkDefinition.schema must be 'tamias.benchmarkdef.v1'");
  }
  const id = requireString(raw, 'id');
  const name = requireString(raw, 'name');
  const version = requireString(raw, 'version');
  const task = raw['task'];
  if (typeof task !== 'string' || !VALID_TASKS.includes(task as BenchmarkTask)) {
    throw new TypeError("BenchmarkDefinition.task must be 'segmentation' or 'classification'");
  }
  const datasetName = requireString(raw, 'datasetName');

  const modelHashes = raw['modelHashes'];
  if (!Array.isArray(modelHashes) || modelHashes.length === 0) {
    throw new TypeError('BenchmarkDefinition.modelHashes must be a non-empty array');
  }
  for (let i = 0; i < modelHashes.length; i++) {
    if (typeof modelHashes[i] !== 'string') {
      throw new TypeError(`BenchmarkDefinition.modelHashes[${i}] must be a string`);
    }
  }

  const metricConfig = raw['metricConfig'];
  if (!isObject(metricConfig) || typeof metricConfig['surface'] !== 'boolean') {
    throw new TypeError('BenchmarkDefinition.metricConfig.surface must be a boolean');
  }

  const locked = raw['locked'];
  if (typeof locked !== 'boolean') {
    throw new TypeError('BenchmarkDefinition.locked must be a boolean');
  }

  const createdAt = requireString(raw, 'createdAt');

  let referenceLock: BoundReferenceLock | undefined;
  const rl = raw['referenceLock'];
  if (rl !== undefined) {
    if (
      !isObject(rl) ||
      (rl['schema'] !== 'tamias.datasetlock.v1' && rl['schema'] !== 'tamias.datasetlock.v2') ||
      typeof rl['fingerprint'] !== 'string' ||
      typeof rl['datasetName'] !== 'string' ||
      typeof rl['caseCount'] !== 'number'
    ) {
      throw new TypeError('BenchmarkDefinition.referenceLock must be a dataset lock (schema, datasetName, caseCount, fingerprint)');
    }
    referenceLock = {
      schema: rl['schema'],
      datasetName: rl['datasetName'],
      caseCount: rl['caseCount'],
      fingerprint: rl['fingerprint'],
      ...(typeof rl['caseListSha256'] === 'string' ? { caseListSha256: rl['caseListSha256'] } : {}),
      ...(typeof rl['labelsSha256'] === 'string' ? { labelsSha256: rl['labelsSha256'] } : {}),
    };
  }

  return {
    schema: 'tamias.benchmarkdef.v1',
    id,
    name,
    version,
    task: task as BenchmarkTask,
    datasetName,
    modelHashes: (modelHashes as string[]).slice(),
    metricConfig: { surface: metricConfig['surface'] },
    locked,
    createdAt,
    ...(referenceLock ? { referenceLock } : {}),
  };
}

/**
 * Return an immutable copy of the definition with locked set to true, leaving
 * the input definition unchanged. With a reference-set lock, the definition is
 * bound to it: results claimed under this definition must verify against it.
 */
export function lockDefinition(def: BenchmarkDefinition, lock?: AnyDatasetLock): BenchmarkDefinition {
  if (!lock) return { ...def, locked: true };
  const referenceLock: BoundReferenceLock = {
    schema: lock.schema,
    datasetName: lock.datasetName,
    caseCount: lock.caseCount,
    fingerprint: lock.fingerprint,
    ...(lock.schema === 'tamias.datasetlock.v2' ? { caseListSha256: lock.caseListSha256, labelsSha256: lock.labelsSha256 } : {}),
  };
  return { ...def, locked: true, referenceLock };
}

/** Whether a lock is the one the definition is bound to (false when it is bound to none). */
export function definitionMatchesLock(def: BenchmarkDefinition, lock: AnyDatasetLock): boolean {
  const b = def.referenceLock;
  return !!b && b.schema === lock.schema && b.fingerprint === lock.fingerprint && b.caseCount === lock.caseCount;
}
