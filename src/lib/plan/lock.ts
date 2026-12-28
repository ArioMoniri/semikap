/**
 * Hashes of a locked plan version, and what a change to a locked plan is
 * (#258, decision 1).
 *
 *   planSha256_k = SHA-256(canonicalV2(plan_k))
 *   dataSha256   = SHA-256(canonicalV2(dataFingerprint))      (fingerprint.ts)
 *   lockSha256_k = SHA-256(canonicalV2(lockBody_k))
 *
 * where lockBody_k is {@link LockBody}: the plan and data hashes, the hash of
 * the version before (`prevLockSha256`, null for version 1), the written
 * reason, whether results had been opened before this version was locked, and
 * the version number, class, changed fields, time and same-data disclosure.
 * The versions form a hash chain: changing version 1 breaks version 2.
 *
 * Pure module apart from WebCrypto.
 */
import { canonicalV2 } from './canonical';
import { sameContent, sha256Text, type DataFingerprint } from './fingerprint';
import { changeClassOfPath, PLAN_SCHEMA_TABLE, type AnalysisPlan } from './plan';

export const LOCK_SCHEMA = 'tamias.lock.v1' as const;

/** Shortest written reason for an amendment. */
export const MIN_REASON_LENGTH = 20;

export type VersionClass = 'initial' | 'amendment' | 'administrative';

/** Everything the lock hash covers. */
export interface LockBody {
  schema: typeof LOCK_SCHEMA;
  /** 1 for the first lock, k + 1 for each amendment. */
  version: number;
  classification: VersionClass;
  planSha256: string;
  dataSha256: string;
  prevLockSha256: string | null;
  /** Null for version 1; at least {@link MIN_REASON_LENGTH} characters otherwise. */
  reason: string | null;
  /** True when results of an earlier version had been opened before this version was locked. */
  amendedAfterResultsOpened: boolean;
  /** Plan fields that differ from the version before, as paths (empty for version 1). */
  changedFields: string[];
  /** ISO 8601 UTC. */
  lockedAt: string;
  /**
   * Other studies in this profile that had locked the same data (same
   * dataSha256) before this lock, by study id. A study that was abandoned and
   * started again on the same data shows up here.
   */
  sameDataInOtherStudies: string[];
}

export function planSha256(plan: AnalysisPlan): Promise<string> {
  return sha256Text(canonicalV2(plan));
}

export function lockSha256(body: LockBody): Promise<string> {
  return sha256Text(canonicalV2(body));
}

// ---------------------------------------------------------------------------
// What a change is
// ---------------------------------------------------------------------------

export type ChangeKind = 'none' | 'administrative' | 'amendment' | 'new-study';

export interface ChangeClassification {
  kind: ChangeKind;
  /** Changed plan fields as paths, for example `thresholds`, `endpoints.primary`, `products[B].version`. */
  changedFields: string[];
  /** Why a new study is needed, in words; empty unless kind is new-study. */
  newStudyBecause: string[];
}

const RANK: Record<ChangeKind, number> = { none: 0, administrative: 1, amendment: 2, 'new-study': 3 };
const same = (a: unknown, b: unknown) => canonicalV2(a) === canonicalV2(b);

const NEW_STUDY_WORDS: Partial<Record<string, string>> = {
  domain: 'the domain changed',
  unitLevel: 'the unit of analysis changed',
  intendedUse: 'the intended use changed',
  population: 'the population or site set changed',
  productUnderTest: 'the product under test changed',
  'endpoints.primary': 'the primary endpoint changed',
  scoring: 'the endpoint changed between a yes/no and a scored endpoint',
};

/**
 * Classify the change from a locked version to a proposed next one, by the
 * decision 1 table, mechanically:
 * - the data: a different data fingerprint is a new study, unless every file
 *   has the same content (only bytes such as line ends differ), which is an
 *   amendment;
 * - a declared product whose name or version changed is a new study; adding
 *   or removing another product is an amendment;
 * - every other field by its class in {@link PLAN_SCHEMA_TABLE}.
 * `kind` is the most serious class among the changes. `administrative`
 * means only text fields changed and the data fingerprint is byte-identical.
 * The app and stats versions are not compared here; the caller sets them.
 */
export function classifyChange(prev: { plan: AnalysisPlan; data: DataFingerprint; dataSha256: string }, next: { plan: AnalysisPlan; data: DataFingerprint; dataSha256: string }): ChangeClassification {
  let kind: ChangeKind = 'none';
  const changed: string[] = [];
  const because: string[] = [];
  const bump = (k: ChangeKind) => {
    if (RANK[k] > RANK[kind]) kind = k;
  };

  if (prev.dataSha256 !== next.dataSha256) {
    changed.push('dataSha256');
    if (sameContent(prev.data, next.data)) bump('amendment');
    else {
      bump('new-study');
      because.push('the data changed (cases, reference or outputs)');
    }
  }

  for (const key of Object.keys(PLAN_SCHEMA_TABLE) as (keyof AnalysisPlan)[]) {
    if (key === 'dataSha256' || key === 'appVersion' || key === 'statsVersion' || key === 'schema') continue;
    const a = prev.plan[key];
    const b = next.plan[key];
    if (key === 'scoring' && (a === undefined) !== (b === undefined)) {
      // A yes/no endpoint became a scored one, or the other way round.
      changed.push(key);
      bump('new-study');
      because.push(NEW_STUDY_WORDS[key]!);
      continue;
    }
    if (a === undefined && b === undefined) continue;
    if ((a === undefined) !== (b === undefined)) {
      // Another optional field (`prevalences`, #288 E10) added or removed: by its class, an amendment.
      changed.push(key);
      bump(changeClassOfPath([key]) as ChangeKind);
      continue;
    }
    if (same(a, b)) continue;
    if (key === 'products') {
      const before = new Map(prev.plan.products.map((p) => [p.id, p]));
      const after = new Map(next.plan.products.map((p) => [p.id, p]));
      for (const [id, p] of before) {
        const q = after.get(id);
        if (!q) {
          changed.push(`products[${id}]`);
          bump(id === prev.plan.productUnderTest ? 'new-study' : 'amendment');
        } else if (p.name !== q.name || p.version !== q.version) {
          changed.push(`products[${id}].${p.name !== q.name ? 'name' : 'version'}`);
          bump('new-study');
          because.push(`a product or product version under test changed`);
        }
      }
      for (const id of after.keys()) {
        if (!before.has(id)) {
          changed.push(`products[${id}]`);
          bump('amendment');
        }
      }
      continue;
    }
    if (key === 'endpoints') {
      if (!same(prev.plan.endpoints.primary, next.plan.endpoints.primary)) {
        changed.push('endpoints.primary');
        bump('new-study');
        because.push(NEW_STUDY_WORDS['endpoints.primary']!);
      }
      if (!same(prev.plan.endpoints.secondary, next.plan.endpoints.secondary)) {
        changed.push('endpoints.secondary');
        bump(changeClassOfPath(['endpoints', 'secondary']) as ChangeKind);
      }
      continue;
    }
    changed.push(key);
    const cls = changeClassOfPath([key]);
    bump(cls === 'fixed' ? 'new-study' : cls);
    if (cls === 'new-study') because.push(NEW_STUDY_WORDS[key] ?? `${key} changed`);
  }
  return { kind, changedFields: changed, newStudyBecause: [...new Set(because)] };
}

/** Refusal of an amendment that needs a new, linked study. */
export class NewStudyRequiredError extends Error {
  readonly because: string[];
  readonly changedFields: string[];
  constructor(c: ChangeClassification) {
    super(`This is a new study: ${c.newStudyBecause.join('; ')}. Start a new study that follows this one.`);
    this.name = 'NewStudyRequiredError';
    this.because = c.newStudyBecause;
    this.changedFields = c.changedFields;
  }
}
