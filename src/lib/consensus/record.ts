/**
 * Fingerprint of a consensus reference (`tamias.consensus.v1`), in the
 * spirit of the dataset lock (src/lib/datasets/lock.ts): the SHA-256 of a
 * canonical JSON of the method, its parameters, the grid and every reader's
 * mask hash. The same inputs and method always give the same fingerprint,
 * whatever order the readers were added in; a changed mask, reader, grid or
 * method gives another. The output's own hash is kept next to it, and
 * {@link verifyConsensus} says which inputs changed since the build.
 *
 * Only `crypto.subtle` is needed, in the browser and in Node. Pure.
 */
import { buildConsensus, type ConsensusInput, type ConsensusMethod, type ConsensusResult, type StapleOptions } from './fusion';

export interface ConsensusRecord {
  schema: 'tamias.consensus.v1';
  method: ConsensusMethod;
  /** Method parameters that change the result (STAPLE's), with defaults filled in. */
  params: Record<string, number>;
  grid: { dims: [number, number, number]; spacing: [number, number, number] };
  readers: Array<{ reader: string; sha256: string }>;
  labels: number[];
  /** SHA-256 of the consensus mask. */
  outputSha256: string;
  /** SHA-256 of the canonical inputs and method: equal fingerprints, equal consensus. */
  fingerprint: string;
  builtAt: string;
  /** STAPLE: each reader's estimated sensitivity and specificity per label. */
  staple?: ConsensusResult['staple'];
  dropped: ConsensusResult['dropped'];
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of a label mask's values, one byte per voxel. */
export async function maskSha256(mask: ArrayLike<number>): Promise<string> {
  const bytes = mask instanceof Uint8Array ? mask : Uint8Array.from(mask as ArrayLike<number>);
  return hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

function stapleParams(o: StapleOptions = {}): Record<string, number> {
  return {
    initial: o.initial ?? 0.99,
    tolerance: o.tolerance ?? 1e-7,
    maxIterations: o.maxIterations ?? 500,
    threshold: o.threshold ?? 0.5,
  };
}

async function fingerprintOf(
  method: ConsensusMethod,
  params: Record<string, number>,
  grid: ConsensusRecord['grid'],
  readers: ConsensusRecord['readers'],
  labels: readonly number[]
): Promise<string> {
  const sorted = [...readers].sort((a, b) => (a.reader < b.reader ? -1 : a.reader > b.reader ? 1 : a.sha256 < b.sha256 ? -1 : 1));
  const canonical = JSON.stringify([
    'tamias.consensus.v1',
    method,
    Object.keys(params)
      .sort()
      .map((k) => [k, params[k]]),
    grid.dims,
    grid.spacing,
    sorted.map((r) => [r.reader, r.sha256]),
    [...labels].sort((a, b) => a - b),
  ]);
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
}

/** The record of a consensus just built from `inputs`. */
export async function consensusRecord(
  inputs: readonly ConsensusInput[],
  result: ConsensusResult,
  grid: { dims: readonly [number, number, number]; spacing: readonly [number, number, number] },
  opts: { staple?: StapleOptions; builtAt?: string } = {}
): Promise<ConsensusRecord> {
  const params = result.method === 'staple' ? stapleParams(opts.staple) : {};
  const g = { dims: [...grid.dims] as [number, number, number], spacing: [...grid.spacing] as [number, number, number] };
  const readers = await Promise.all(inputs.map(async (r) => ({ reader: r.reader, sha256: await maskSha256(r.mask) })));
  return {
    schema: 'tamias.consensus.v1',
    method: result.method,
    params,
    grid: g,
    readers,
    labels: [...result.labels],
    outputSha256: await maskSha256(result.mask),
    fingerprint: await fingerprintOf(result.method, params, g, readers, result.labels),
    builtAt: opts.builtAt ?? new Date().toISOString(),
    ...(result.staple ? { staple: result.staple } : {}),
    dropped: result.dropped,
  };
}

/** Whether `inputs` are still the ones the record was built from, and which readers changed. */
export async function verifyConsensus(
  record: ConsensusRecord,
  inputs: readonly ConsensusInput[]
): Promise<{ ok: boolean; changed: string[]; missing: string[]; added: string[] }> {
  const now = new Map(await Promise.all(inputs.map(async (r) => [r.reader, await maskSha256(r.mask)] as const)));
  const then = new Map(record.readers.map((r) => [r.reader, r.sha256]));
  const changed = [...then].filter(([r, h]) => now.has(r) && now.get(r) !== h).map(([r]) => r);
  const missing = [...then.keys()].filter((r) => !now.has(r));
  const added = [...now.keys()].filter((r) => !then.has(r));
  const fp = await fingerprintOf(
    record.method,
    record.params,
    record.grid,
    [...now].map(([reader, sha256]) => ({ reader, sha256 })),
    record.labels
  );
  return { ok: fp === record.fingerprint, changed, missing, added };
}

/** Short form of a fingerprint for labels: its first 12 hex digits. */
export const shortFingerprint = (fp: string) => fp.slice(0, 12);

/** A consensus without STAPLE's per-voxel probabilities. */
export type ConsensusSummary = Omit<ConsensusResult, 'probability'>;

/** Build a consensus and its record in one go (in the metrics worker, or in the page as a fallback). */
export async function buildConsensusWithRecord(
  inputs: readonly ConsensusInput[],
  method: ConsensusMethod,
  grid: { dims: readonly [number, number, number]; spacing: readonly [number, number, number] }
): Promise<{ summary: ConsensusSummary; record: ConsensusRecord }> {
  const summary = buildConsensus(inputs, method);
  return { summary, record: await consensusRecord(inputs, summary, grid) };
}
