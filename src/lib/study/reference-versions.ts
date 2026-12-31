/**
 * Reference versions of a locked study (#287 PV8, #258 decision 1).
 *
 * The locked reference is version 1: it is part of the lock and never
 * changes. When review says the reference is wrong ("Reference wrong",
 * "Reference missed it"), the reviewer can save those corrections as the
 * next reference version: a `reference.versioned` record in the study's
 * audit chain that names the lock, its number, the version before it by
 * hash, every correction, and its own SHA-256. Nothing else changes: the
 * locked versions stay the same bytes, and every locked number is computed
 * from the locked reference as before. A corrected reference is for an
 * "after review" analysis and for planning a new study on corrected labels.
 *
 * Each version holds every correction made so far, against the locked
 * reference, so one version can be read on its own. A correction is:
 * - for a unit (exam, slide, case or patient): its reference turned from
 *   positive to negative, or from negative to positive;
 * - for a finding on a slide: a reference object removed (a miss whose
 *   object was not there), or a product's finding added to the reference
 *   (a false alarm that was real).
 * Items that disagree about the same unit or finding are left out and
 * counted as conflicts: someone has to decide them first.
 *
 * Ids are the study's pseudonyms; no name or file name is recorded.
 */
import { canonicalV2 } from '../plan/canonical';
import { sha256Text } from '../plan/fingerprint';
import type { Study } from '../plan/study';
import type { Finding } from '../geometry/types';
import type { EvalUnit } from './eval-unit';

const REFERENCE_VERSION_SCHEMA = 'tamias.reference-version.v1' as const;

export type ReferenceChange = 'positive-to-negative' | 'negative-to-positive';

export interface ReferenceCorrection {
  /** A whole unit's reference, or one finding on it. */
  target: 'unit' | 'finding';
  unitId: string;
  /** The reference object removed, or the product finding added; null for a unit. */
  findingId: string | null;
  /** The product whose finding is added; null otherwise. */
  productId: string | null;
  change: ReferenceChange;
  /** The review items that asked for it, sorted. */
  itemIds: string[];
}

export interface ReferenceVersion {
  /** 1 is the locked reference. */
  number: number;
  lockSha256: string;
  /** The SHA-256 of the version before; for version 2, the lock hash. Null for version 1. */
  parentSha256: string | null;
  /** For version 1, the lock hash. */
  sha256: string;
  /** Every correction against the locked reference; none for version 1. */
  corrections: ReferenceCorrection[];
  actor: string | null;
  at: string | null;
}

export const targetKey = (c: Pick<ReferenceCorrection, 'target' | 'unitId' | 'findingId' | 'productId'>) =>
  [c.target, c.unitId, c.productId ?? '-', c.findingId ?? '-'].join('\u0000');

export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The hash a version records: of its schema, lock, number, parent and corrections. */
export async function referenceVersionSha256(v: Pick<ReferenceVersion, 'lockSha256' | 'number' | 'parentSha256' | 'corrections'>): Promise<string> {
  return sha256Text(
    canonicalV2({ schema: REFERENCE_VERSION_SCHEMA, lockSha256: v.lockSha256, number: v.number, parentSha256: v.parentSha256, corrections: v.corrections }),
  );
}

/** Whether two sets of corrections say the same. */
export const sameCorrections = (a: readonly ReferenceCorrection[], b: readonly ReferenceCorrection[]): boolean => canonicalV2(a) === canonicalV2(b);

/**
 * The reference versions of one locked version, from the study's audit
 * chain: version 1 (the locked reference), then each saved version in order.
 */
export function referenceVersions(study: Study, lockSha256: string): ReferenceVersion[] {
  const out: ReferenceVersion[] = [{ number: 1, lockSha256, parentSha256: null, sha256: lockSha256, corrections: [], actor: null, at: null }];
  for (const r of study.audit) {
    if (r.kind !== 'reference.versioned' || r.data.lockSha256 !== lockSha256) continue;
    out.push({
      number: Number(r.data.number),
      lockSha256,
      parentSha256: String(r.data.parentSha256),
      sha256: String(r.data.sha256),
      corrections: (r.data.corrections as ReferenceCorrection[]) ?? [],
      actor: r.actor,
      at: r.ts,
    });
  }
  return out;
}

/** The next version's fields, or null when the corrections are those of the latest version (nothing new to save). */
export async function nextReferenceVersion(
  versions: readonly ReferenceVersion[],
  corrections: readonly ReferenceCorrection[],
): Promise<Pick<ReferenceVersion, 'number' | 'lockSha256' | 'parentSha256' | 'sha256' | 'corrections'> | null> {
  const last = versions[versions.length - 1]!;
  if (corrections.length === 0 && last.number === 1) return null;
  if (sameCorrections(last.corrections, corrections)) return null;
  const body = { number: last.number + 1, lockSha256: last.lockSha256, parentSha256: last.sha256, corrections: corrections.map((c) => ({ ...c, itemIds: [...c.itemIds] })) };
  return { ...body, sha256: await referenceVersionSha256(body) };
}

/**
 * The units with a reference version's corrections applied, as new objects:
 * the units given are not changed. A unit's reference flips; a reference
 * object is removed; a product finding is added to the reference (with its
 * id, so it can be traced). Corrections naming a unit or finding that is not
 * there are skipped.
 */
export function correctedUnits(units: readonly EvalUnit[], corrections: readonly ReferenceCorrection[]): EvalUnit[] {
  const byUnit = new Map<string, ReferenceCorrection[]>();
  for (const c of corrections) byUnit.set(c.unitId, [...(byUnit.get(c.unitId) ?? []), c]);
  return units.map((u) => {
    const cs = byUnit.get(u.unitId);
    if (!cs) return u;
    let positive = u.reference.positive;
    let findings: Finding[] | undefined = u.reference.findings ? [...u.reference.findings] : undefined;
    for (const c of cs) {
      if (c.target === 'unit') {
        if (c.change === 'positive-to-negative' && positive === true) positive = false;
        if (c.change === 'negative-to-positive' && positive === false) positive = true;
      } else if (c.change === 'positive-to-negative') {
        findings = findings?.filter((f) => f.id !== c.findingId);
      } else {
        const add = c.productId ? u.findings?.[c.productId]?.find((f) => f.id === c.findingId) : undefined;
        if (add && !findings?.some((f) => f.id === add.id)) findings = [...(findings ?? []), structuredClone(add)];
      }
    }
    return { ...u, reference: { ...u.reference, positive, ...(findings ? { findings } : {}) } };
  });
}

/** A reference version as a file: its hashes and corrections, and every unit's corrected reference. Pseudonymous ids only. */
export function referenceVersionFile(studyId: string, v: ReferenceVersion, units: readonly EvalUnit[]) {
  const fixed = correctedUnits(units, v.corrections);
  return {
    schema: REFERENCE_VERSION_SCHEMA,
    studyId,
    lockSha256: v.lockSha256,
    number: v.number,
    parentSha256: v.parentSha256,
    sha256: v.sha256,
    savedAt: v.at,
    corrections: v.corrections,
    references: fixed.map((u) => ({ unitId: u.unitId, positive: u.reference.positive, ...(u.reference.findings ? { findings: u.reference.findings } : {}) })),
  };
}
