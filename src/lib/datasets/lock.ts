/**
 * Reference-set locking (Phase 4).
 *
 * A {@link DatasetLock} pins a dataset's reference set to a content fingerprint
 * so benchmark results stay reproducible: if the reference files, case list, or
 * their SHA-256 hashes change, verification fails and stale results are caught.
 *
 * The fingerprint is deliberately order-independent — it hashes a canonical,
 * caseId-sorted projection of each case plus its image/reference file hashes —
 * so two manifests describing the same cases in a different order lock to the
 * same value. Pure module: the only host dependency is `crypto.subtle`, which
 * is available both in the browser and in Node's global `crypto`.
 */

import type { DatasetManifest } from './manifest';

/** Immutable fingerprint of a dataset's reference set. */
export interface DatasetLock {
  schema: 'tamias.datasetlock.v1';
  datasetName: string;
  caseCount: number;
  /** SHA-256 hex of the canonical, order-independent case+hash projection. */
  fingerprint: string;
  lockedAt: string;
}

/**
 * Version 2 also pins the labels: classification reference classes enter the
 * fingerprint (v1 left them out, so a relabelled case still verified), and the
 * case list and the labels each get their own hash, so a mismatch says which
 * changed. v1 locks still verify with {@link verifyDatasetLock}.
 */
export interface DatasetLockV2 {
  schema: 'tamias.datasetlock.v2';
  datasetName: string;
  task: DatasetManifest['task'];
  caseCount: number;
  /** SHA-256 of the sorted case ids. */
  caseListSha256: string;
  /** SHA-256 of the sorted (case id, reference file name and hash, reference class) rows. */
  labelsSha256: string;
  /** SHA-256 over every case row: ids, file names, file hashes and reference classes. */
  fingerprint: string;
  lockedAt: string;
}

export type AnyDatasetLock = DatasetLock | DatasetLockV2;

/** Lower-case hex-encode a byte buffer. */
function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

/** Build the canonical JSON string the fingerprint hashes (order-independent). */
function canonicalJson(ds: DatasetManifest, fileHashes: Record<string, string>): string {
  const rows = ds.cases
    .slice()
    .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0))
    .map((c) => {
      const refName = c.referenceLabelName ?? '';
      return [
        c.caseId,
        c.imageName,
        refName,
        fileHashes[c.imageName] ?? '',
        refName === '' ? '' : fileHashes[refName] ?? '',
      ];
    });
  return JSON.stringify(rows);
}

/**
 * Compute a {@link DatasetLock} pinning `ds`'s reference set to a SHA-256
 * fingerprint of its caseId-sorted case+file-hash projection.
 */
export async function computeDatasetLock(
  ds: DatasetManifest,
  fileHashes: Record<string, string>,
  lockedAt: string,
): Promise<DatasetLock> {
  const json = canonicalJson(ds, fileHashes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return {
    schema: 'tamias.datasetlock.v1',
    datasetName: ds.name,
    caseCount: ds.cases.length,
    fingerprint: toHex(digest),
    lockedAt,
  };
}

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/**
 * Compute a {@link DatasetLockV2}: case list, labels and the whole reference set.
 * Throws when two cases share a case id: the lock could not tell them apart.
 */
export async function computeDatasetLockV2(
  ds: DatasetManifest,
  fileHashes: Record<string, string>,
  lockedAt: string,
): Promise<DatasetLockV2> {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const c of ds.cases) (seen.has(c.caseId) ? dups : seen).add(c.caseId);
  if (dups.size > 0) {
    const list = [...dups].slice(0, 5).join(', ');
    throw new Error(`Cannot lock the reference set: duplicate case id${dups.size === 1 ? '' : 's'} ${list}${dups.size > 5 ? ', …' : ''}. Each case needs its own id.`);
  }
  const cases = ds.cases.slice().sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  const label = (c: (typeof cases)[number]) => {
    const ref = c.referenceLabelName ?? '';
    return [ref, ref === '' ? '' : fileHashes[ref] ?? '', c.referenceClass ?? null];
  };
  const caseList = cases.map((c) => c.caseId);
  const labels = cases.map((c) => [c.caseId, ...label(c)]);
  const rows = cases.map((c) => [c.caseId, c.imageName, fileHashes[c.imageName] ?? '', ...label(c)]);
  return {
    schema: 'tamias.datasetlock.v2',
    datasetName: ds.name,
    task: ds.task,
    caseCount: cases.length,
    caseListSha256: await sha256Hex(JSON.stringify(caseList)),
    labelsSha256: await sha256Hex(JSON.stringify(labels)),
    fingerprint: await sha256Hex(JSON.stringify({ task: ds.task, rows })),
    lockedAt,
  };
}

export interface LockCheck {
  ok: boolean;
  /** What changed, when it is known: 'cases', 'labels', 'files'. */
  changed: Array<'cases' | 'labels' | 'files'>;
}

/** Check a v2 lock and say what changed (case list, labels, or image files). */
export async function checkDatasetLock(
  ds: DatasetManifest,
  fileHashes: Record<string, string>,
  lock: AnyDatasetLock,
): Promise<LockCheck> {
  if (lock.schema === 'tamias.datasetlock.v1') {
    return { ok: await verifyDatasetLock(ds, fileHashes, lock), changed: [] };
  }
  const now = await computeDatasetLockV2(ds, fileHashes, lock.lockedAt);
  const changed: LockCheck['changed'] = [];
  if (now.caseListSha256 !== lock.caseListSha256) changed.push('cases');
  if (now.labelsSha256 !== lock.labelsSha256) changed.push('labels');
  if (changed.length === 0 && now.fingerprint !== lock.fingerprint) changed.push('files');
  return { ok: now.fingerprint === lock.fingerprint && now.caseCount === lock.caseCount, changed };
}

/**
 * Verify `lock` still matches `ds`/`fileHashes` by recomputing the fingerprint
 * and comparing both it and the case count. Accepts v1 and v2 locks.
 */
export async function verifyDatasetLock(
  ds: DatasetManifest,
  fileHashes: Record<string, string>,
  lock: AnyDatasetLock,
): Promise<boolean> {
  if (lock.schema === 'tamias.datasetlock.v2') return (await checkDatasetLock(ds, fileHashes, lock)).ok;
  const recomputed = await computeDatasetLock(ds, fileHashes, lock.lockedAt);
  return recomputed.fingerprint === lock.fingerprint && recomputed.caseCount === lock.caseCount;
}
