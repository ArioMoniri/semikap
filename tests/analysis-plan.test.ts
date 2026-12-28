/**
 * Analysis plan schema, lock, version chain, amendment rules and the results
 * gate (#258 slice P1; decision 1 acceptance 1–3, 6–7; strict review T3).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalV2 } from '../src/lib/plan/canonical';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { classifyChange, MIN_REASON_LENGTH, NewStudyRequiredError, planSha256 } from '../src/lib/plan/lock';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import { draftPlan, OPTIONAL_PLAN_FIELDS, planFieldPaths, validatePlan, PLAN_SCHEMA_TABLE, type AnalysisPlan } from '../src/lib/plan/plan';
import {
  amendStudy,
  BuildChangedError,
  createStudy,
  isLockedAnalysis,
  lockedAnalysis,
  lockStudy,
  NotLockedError,
  openResults,
  PlanParameterError,
  recordReviewDecision,
  resultsOpened,
  startFollowingStudy,
  strictPlan,
  studyJson,
  StudyStateError,
  tombstoneStudy,
  updateDraft,
  verifyStudy,
  versionStatus,
  type Study,
  type StudyContext,
} from '../src/lib/plan/study';

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-01T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const at = (min: number): StudyContext => ({ ...ctx, now: `2026-12-01T10:${String(min).padStart(2, '0')}:00.000Z` });
const REASON = 'The threshold in the protocol was 0.40, not 0.45.';

function file(role: FileFingerprint['role'], c: string, productId: string | null = null, content = c): FileFingerprint {
  return { role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(content) };
}
const DATA: DataFingerprint = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A'), file('output', 'd', 'B')]);

function plan(): AnalysisPlan {
  const p = draftPlan({
    title: 'Chest X-ray triage, 2026 cohort',
    domain: 'radiology',
    intendedUse: 'Flag adult chest radiographs with a suspected nodule for priority reading.',
    population: { description: 'Adults, consecutive outpatient exams', sites: ['site-1', 'site-2'] },
    products: [
      { id: 'A', name: 'Product A', version: '3.1' },
      { id: 'B', name: 'Product B', version: '1.0' },
    ],
    productUnderTest: 'A',
  });
  return {
    ...p,
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.4, positiveWhen: 'score>=threshold' },
    ],
    subgroup: {
      field: 'sex',
      groupA: 'M',
      groupB: 'F',
      metric: 'sensitivity',
      productId: 'A',
      margin: 0.05,
      verdictRule: 'newcombe-lower-above-minus-margin',
      interval: 'newcombe-independent',
      minN: 30,
    },
    caseMix: {
      siteField: 'site',
      strata: ['care_setting'],
      standard: 'pooled',
      standardSite: null,
      metric: 'sensitivity',
      productId: 'A',
      method: 'direct-standardisation',
      interval: 'cluster-bootstrap',
      comparison: { a: 'site-1', b: 'site-2' },
      crossCheck: 'mantel-haenszel',
    },
    vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
    matching: {
      criterion: 'centre-distance',
      threshold: 7.5,
      unit: 'mm',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'false-alarm',
      mpp: null,
      ignoreLabels: ['ignore'],
      region: 'whole-image',
      unitFromFindings: { minFindings: 1, minImages: 1 },
    },
  };
}

async function locked(): Promise<Study> {
  return lockStudy(await createStudy(plan(), { ...ctx, id: 'study_1' }), DATA, at(1));
}

describe('plan schema', () => {
  it('a complete draft has no problems, and locking fills the build and data fields', async () => {
    expect(validatePlan(plan())).toEqual([]);
    expect(validatePlan(plan(), { locked: true })).toHaveLength(3);
    const s = await locked();
    expect(s.versions[0]!.plan.appVersion).toBe('0.22.0');
    expect(s.versions[0]!.plan.statsVersion).toBe('tamias-stats-1');
    expect(s.versions[0]!.plan.dataSha256).toBe(s.versions[0]!.dataSha256);
  });

  it('intention-to-diagnose is the default failure rule', () => {
    expect(plan().failureHandling).toEqual({ primary: 'intention-to-diagnose', sensitivityAnalysis: 'exclude', missingReference: 'exclude' });
  });

  it('refuses a key the schema does not have, at any depth (a parameter left out of the plan cannot ride along)', () => {
    expect(validatePlan({ ...plan(), iouSlider: 0.3 })).toContain('iouSlider is not a plan field');
    const p = plan();
    (p.bootstrap as unknown as Record<string, unknown>).stratified = true;
    expect(validatePlan(p)).toContain('bootstrap.stratified is not a plan field');
  });

  it('refuses a missing field: a field that does not apply is null, never left out', () => {
    const p = plan() as unknown as Record<string, unknown>;
    delete p.matching;
    expect(validatePlan(p)).toContain('matching is missing (use null when it does not apply)');
  });

  it('allows one pre-specified subgroup only (T4): a list of two is refused', () => {
    const p = plan();
    const two = { ...p, subgroup: [p.subgroup, p.subgroup] };
    expect(validatePlan(two).some((m) => m.startsWith('subgroup must be an object'))).toBe(true);
  });

  it('checks cross-field rules', () => {
    const p = plan();
    expect(validatePlan({ ...p, thresholds: [p.thresholds[1]!] })).toContain('thresholds: product "A" needs a threshold');
    expect(validatePlan({ ...p, productUnderTest: 'Z' })).toContain('productUnderTest must be one of products');
    expect(validatePlan({ ...p, vendorPairs: [{ a: 'A', b: 'A', tests: ['mcnemar-exact'] }] })).toContain('vendorPairs[0] compares a product with itself');
    expect(validatePlan({ ...p, matching: { ...p.matching!, unit: 'um' } })).toContain('matching.mpp is required for a tolerance in µm');
    expect(validatePlan({ ...p, matching: { ...p.matching!, criterion: 'iou' } })).toContain(
      'matching: an IoU threshold uses unit ratio, and a distance uses mm, um or px',
    );
    expect(validatePlan({ ...p, matching: { ...p.matching!, criterion: 'centre-in-box', threshold: 2 } })).toContain(
      'matching.threshold: centre-in-box has no tolerance; set it to 0',
    );
    expect(validatePlan({ ...p, matching: { ...p.matching!, unitFromFindings: { minFindings: 1, minImages: 2 } } })).toContain(
      'matching.unitFromFindings: minFindings must be at least minImages',
    );
    expect(validatePlan({ ...p, matching: { ...p.matching!, ignoreLabels: ['ignore', 'ignore'] } })).toContain('matching.ignoreLabels lists a label twice');
    expect(validatePlan({ ...p, alpha: 0 })).toContain('alpha must be above 0');
    expect(validatePlan({ ...p, bootstrap: { ...p.bootstrap, seed: 1.5 } })).toContain('bootstrap.seed must be a whole number');
    expect(validatePlan({ ...p, unitLevel: 'slide' })).toContain('unitLevel must be exam for radiology');
  });

  it('accepts a pathology plan with a µm tolerance and its mpp', () => {
    const p: AnalysisPlan = {
      ...plan(),
      domain: 'pathology',
      unitLevel: 'slide',
      aggregation: { to: 'patient', rule: 'max' },
      slideIds: { patientIdScope: 'global', slidesWithoutPatient: 'refuse' },
      slideDisplay: { colourProfile: 'applied' },
      matching: { ...plan().matching!, unit: 'um', threshold: 7.5, mpp: { x: 0.252, y: 0.252, source: 'file' } },
    };
    expect(validatePlan(p)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// T3: every parameter a result reads is a field of the plan, and in its hash
// ---------------------------------------------------------------------------

/** A value of the same type but different from `v`, valid for the schema where possible. */
function other(v: unknown): unknown {
  if (typeof v === 'number') return v === 0 ? 1 : v / 2;
  if (typeof v === 'string') return /^[0-9a-f]{64}$/.test(v) ? h('e') : `${v}x`;
  if (typeof v === 'boolean') return !v;
  if (v === null) return 'set';
  return v;
}

/** Every leaf of a value, as [path segments]. */
function leaves(v: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (v === null || typeof v !== 'object') return [path];
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as object);
  return entries.flatMap(([k, x]) => leaves(x, [...path, k]));
}

function setIn(o: unknown, path: (string | number)[], value: unknown): void {
  let cur = o as Record<string | number, unknown>;
  for (const k of path.slice(0, -1)) cur = cur[k] as Record<string | number, unknown>;
  cur[path[path.length - 1]!] = value;
}

describe('T3: the plan holds every parameter, and the hash covers them', () => {
  it('changing any single leaf of the plan changes its hash', async () => {
    const s = await locked();
    const base = s.versions[0]!.plan;
    const baseSha = await planSha256(base);
    const paths = leaves(base);
    expect(paths.length).toBeGreaterThan(40);
    for (const p of paths) {
      const copy = structuredClone(base);
      setIn(copy, p, other(p.reduce<unknown>((o, k) => (o as Record<string | number, unknown>)[k], base)));
      expect(await planSha256(copy), `plan.${p.join('.')}`).not.toBe(baseSha);
    }
  });

  it('every top-level schema field is in a full plan, so every field enters the hash', () => {
    const p = plan();
    // `scoring` (#288 E1), `prevalences` (#288 E10) and `slideQc` (#288 E7) are the fields a plan may
    // leave out, so plans without them hash as before.
    expect(OPTIONAL_PLAN_FIELDS).toEqual(['scoring', 'prevalences', 'slideQc']);
    const required = Object.keys(PLAN_SCHEMA_TABLE).filter((k) => !OPTIONAL_PLAN_FIELDS.includes(k as keyof AnalysisPlan));
    for (const k of required) expect(k in p, k).toBe(true);
    expect(Object.keys(p).sort()).toEqual(required.sort());
  });

  it('a results function that reads a parameter the plan lacks throws, through the gate', async () => {
    const { analysis } = await openResults(await locked(), at(2));
    // A results function written against the plan: fine.
    const readsPlanned = (a: typeof analysis) => [a.plan.alpha, a.plan.bootstrap.resamples, a.plan.bootstrap.seed, a.plan.thresholds.map((t) => t.threshold), a.plan.matching?.threshold];
    expect(readsPlanned(analysis)).toEqual([0.05, 2000, 20261227, [0.5, 0.4], 7.5]);
    // One that reads a slider value, a CI level or an IoU that are not plan fields: refused.
    const p = analysis.plan as unknown as Record<string, Record<string, unknown>>;
    expect(() => p.iouThreshold).toThrow(PlanParameterError);
    expect(() => p.bootstrap!.ciLevel).toThrow(/plan\.bootstrap\.ciLevel/);
    expect(() => (analysis.plan.thresholds[0] as unknown as Record<string, unknown>).margin).toThrow(/plan\.thresholds\[\]\.margin/);
  });

  it('the locked plan the gate gives is read-only', async () => {
    const { analysis } = await openResults(await locked(), at(2));
    expect(() => {
      (analysis.plan as { alpha: number }).alpha = 0.1;
    }).toThrow(TypeError);
    expect(() => {
      analysis.plan.thresholds.push({ productId: 'A', threshold: 0.1, positiveWhen: 'score>=threshold' });
    }).toThrow(TypeError);
    // JSON and promise probes are not parameter reads.
    expect(JSON.parse(JSON.stringify(analysis.plan)).alpha).toBe(0.05);
    expect(await Promise.resolve(strictPlan({ a: 1 }))).toBeTruthy();
  });

  /**
   * Plan reads in source text that the schema does not have. A chain such as
   * `analysis.plan.bootstrap.ciLevel` is followed field by field; it may stop
   * at a leaf, or continue into a list method after a list field.
   */
  function unknownPlanReads(source: string): string[] {
    const fields = planFieldPaths();
    const allowed = new Set(fields.map((x) => x.replace(/\[\]/g, '')));
    const lists = new Set(fields.filter((x) => fields.includes(`${x}[]`) || fields.some((y) => y.startsWith(`${x}[].`))).map((x) => x.replace(/\[\]/g, '')));
    const parents = new Set([...allowed].filter((x) => [...allowed].some((y) => y.startsWith(`${x}.`))));
    // Code only: comments and string literals are not property reads.
    const text = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
    const bad: string[] = [];
    for (const m of text.matchAll(/\bplan\??\.((?:[A-Za-z_]\w*\??\.?)+)/g)) {
      const parts = m[1]!.replace(/\?/g, '').split('.').filter(Boolean);
      const path: string[] = [];
      for (const part of parts) {
        if (allowed.has([...path, part].join('.'))) path.push(part);
        else break;
      }
      const at = path.join('.');
      const next = parts[path.length];
      if (next === undefined) continue;
      if (path.length === 0 || (parents.has(at) && !lists.has(at))) bad.push(`plan.${parts.join('.')}`);
    }
    return bad;
  }

  it('the source scan finds a read of a field the plan lacks', () => {
    expect(unknownPlanReads('const t = analysis.plan.iouSlider;')).toEqual(['plan.iouSlider']);
    expect(unknownPlanReads('const t = a.plan.bootstrap.ciLevel;')).toEqual(['plan.bootstrap.ciLevel']);
    expect(unknownPlanReads('a.plan.thresholds.map((x) => x); a.plan.alpha.toFixed(2); a.plan.subgroup?.margin')).toEqual([]);
    expect(unknownPlanReads("// plan.notAField\nconst s = 'plan.created';")).toEqual([]);
  });

  it('code under src/lib/study, src/lib/plan and src/lib/results reads only plan fields the schema has (static scan)', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const f = join(dir, n);
        if (statSync(f).isDirectory()) walk(f);
        else if (/\.tsx?$/.test(n)) files.push(f);
      }
    };
    walk(join(__dirname, '../src/lib/study'));
    walk(join(__dirname, '../src/lib/plan'));
    walk(join(__dirname, '../src/lib/results'));
    const bad = files.flatMap((f) => unknownPlanReads(readFileSync(f, 'utf8')).map((r) => `${f}: ${r}`));
    expect(bad).toEqual([]);
    expect(files.length).toBeGreaterThan(5);
  });

  it('the app and stats versions are in the plan hash (T3: a new app version is not silent)', async () => {
    const s = await locked();
    const p = s.versions[0]!.plan;
    expect(await planSha256({ ...p, appVersion: '0.23.0' })).not.toBe(s.versions[0]!.planSha256);
    expect(await planSha256({ ...p, statsVersion: 'tamias-stats-2' })).not.toBe(s.versions[0]!.planSha256);
  });
});

// ---------------------------------------------------------------------------
// Lock and the version chain
// ---------------------------------------------------------------------------

describe('lock and version chain (decision 1 acceptance 2)', () => {
  it('locks v1, then an amendment gives v2 linked to v1; both stay readable and verify', async () => {
    const s1 = await locked();
    const p2 = { ...s1.versions[0]!.plan, thresholds: [{ ...plan().thresholds[0]!, threshold: 0.4 }, plan().thresholds[1]!] };
    const s2 = await amendStudy(s1, { plan: p2, reason: REASON }, at(3));
    expect(s2.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(s2.versions[1]!.prevLockSha256).toBe(s2.versions[0]!.lockSha256);
    expect(s2.versions[0]).toEqual(s1.versions[0]);
    expect(s2.versions[1]!.changedFields).toEqual(['thresholds']);
    expect(s2.versions[1]!.classification).toBe('amendment');
    expect((await verifyStudy(s2)).ok).toBe(true);
  });

  it('altering v1 breaks verify at v2 (the lock hash of v2 covers v1)', async () => {
    const s1 = await locked();
    const s2 = await amendStudy(s1, { plan: { ...s1.versions[0]!.plan, alpha: 0.01 }, reason: REASON }, at(3));
    const t = structuredClone(s2);
    t.versions[0]!.plan.thresholds[0]!.threshold = 0.3;
    const v = await verifyStudy(t);
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ where: 'version 1', message: 'Its plan does not match its recorded hash: the plan was changed after it was locked.' });
    // Rebuilding v1's hashes to hide the edit breaks the link from v2.
    const { planSha256: ps, lockSha256: ls } = await import('../src/lib/plan/lock');
    t.versions[0]!.planSha256 = await ps(t.versions[0]!.plan);
    const { plan: _p, data: _d, lockSha256: _l, ...body } = t.versions[0]!;
    t.versions[0]!.lockSha256 = await ls(body);
    const v2 = await verifyStudy(t);
    expect(v2.problems.map((x) => x.where)).toContain('version 2');
    expect(v2.problems).toContainEqual({ where: 'version 2', message: 'It does not link to the version before it.' });
  });

  it('a draft can change before the lock, never after', async () => {
    const s = await createStudy(plan(), ctx);
    const d = updateDraft(s, { ...plan(), alpha: 0.01 });
    expect(d.draft!.alpha).toBe(0.01);
    const l = await lockStudy(d, DATA, at(1));
    expect(l.draft).toBeNull();
    expect(() => updateDraft(l, plan())).toThrow(StudyStateError);
    await expect(lockStudy(l, DATA, at(2))).rejects.toThrow(/already locked/);
  });

  it('an invalid plan cannot be locked', async () => {
    const s = await createStudy({ ...plan(), thresholds: [] }, ctx);
    await expect(lockStudy(s, DATA, at(1))).rejects.toThrow(/needs a threshold/);
  });
});

// ---------------------------------------------------------------------------
// Amendment rules (decision 1 table and acceptance 3, 7)
// ---------------------------------------------------------------------------

describe('what counts as an amendment and what needs a new study', () => {
  const amendable: [string, (p: AnalysisPlan) => AnalysisPlan][] = [
    ['threshold', (p) => ({ ...p, thresholds: [{ ...p.thresholds[0]!, threshold: 0.45 }, p.thresholds[1]!] })],
    ['matching tolerance', (p) => ({ ...p, matching: { ...p.matching!, threshold: 5 } })],
    ['verdict margin', (p) => ({ ...p, subgroup: { ...p.subgroup!, margin: 0.1 } })],
    ['minN', (p) => ({ ...p, subgroup: { ...p.subgroup!, minN: 50 } })],
    ['subgroup definition', (p) => ({ ...p, subgroup: { ...p.subgroup!, field: 'age-band', groupA: '<65', groupB: '>=65' } })],
    ['case-mix strata', (p) => ({ ...p, caseMix: { ...p.caseMix!, strata: ['care_setting', 'scanner'] } })],
    ['bootstrap B', (p) => ({ ...p, bootstrap: { ...p.bootstrap, resamples: 5000 } })],
    ['bootstrap seed', (p) => ({ ...p, bootstrap: { ...p.bootstrap, seed: 7 } })],
    ['alpha', (p) => ({ ...p, alpha: 0.01 })],
    ['failure handling', (p) => ({ ...p, failureHandling: { ...p.failureHandling, primary: 'exclude' } })],
    ['secondary endpoint added', (p) => ({ ...p, endpoints: { ...p.endpoints, secondary: [...p.endpoints.secondary, { id: 'auc', metric: 'auc', productId: 'A', target: null }] } })],
    ['second vendor pair', (p) => ({ ...p, products: [...p.products, { id: 'C', name: 'Product C', version: '2' }], thresholds: [...p.thresholds, { productId: 'C', threshold: 0.5, positiveWhen: 'score>=threshold' }], vendorPairs: [...p.vendorPairs, { a: 'A', b: 'C', tests: ['mcnemar-exact'] }] })],
  ];
  for (const [what, edit] of amendable) {
    it(`${what}: an amendment`, async () => {
      const s = await locked();
      const v = await amendStudy(s, { plan: edit(s.versions[0]!.plan), reason: REASON }, at(3));
      expect(v.versions[1]!.classification).toBe('amendment');
    });
  }

  it('a text fix is administrative, and leaves dataSha256 byte-identical (acceptance 7)', async () => {
    const s = await locked();
    const v = await amendStudy(s, { plan: { ...s.versions[0]!.plan, title: 'Chest X-ray triage, 2026 cohort (typo fixed)' }, reason: REASON }, at(3));
    expect(v.versions[1]!.classification).toBe('administrative');
    expect(v.versions[1]!.dataSha256).toBe(v.versions[0]!.dataSha256);
    expect(canonicalV2(v.versions[1]!.data)).toBe(canonicalV2(v.versions[0]!.data));
  });

  const newStudy: [string, (p: AnalysisPlan) => AnalysisPlan, RegExp][] = [
    ['primary endpoint', (p) => ({ ...p, endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, metric: 'specificity' } } }), /primary endpoint/],
    ['product version under test', (p) => ({ ...p, products: [{ ...p.products[0]!, version: '3.2' }, p.products[1]!] }), /product version/],
    ['comparator version', (p) => ({ ...p, products: [p.products[0]!, { ...p.products[1]!, version: '1.1' }] }), /product version/],
    ['product under test', (p) => ({ ...p, productUnderTest: 'B', endpoints: { primary: { ...p.endpoints.primary, productId: 'B' }, secondary: [] }, subgroup: { ...p.subgroup!, productId: 'B' } }), /product under test/],
    ['population', (p) => ({ ...p, population: { ...p.population, description: 'Adults and children' } }), /population/],
    ['site set', (p) => ({ ...p, population: { ...p.population, sites: ['site-1'] } }), /population or site set/],
    ['intended use', (p) => ({ ...p, intendedUse: 'Rule out nodules' }), /intended use/],
  ];
  for (const [what, edit, msg] of newStudy) {
    it(`${what}: refused, this is a new study`, async () => {
      const s = await locked();
      const err = await amendStudy(s, { plan: edit(s.versions[0]!.plan), reason: REASON }, at(3)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NewStudyRequiredError);
      expect((err as Error).message).toMatch(/^This is a new study/);
      expect((err as Error).message).toMatch(msg);
    });
  }

  it('a data fingerprint change (a case added, a new output file) is refused as a new study', async () => {
    const s = await locked();
    const more = buildDataFingerprint([...DATA.files.filter((f) => f.role !== 'cases'), file('cases', 'z')]);
    await expect(amendStudy(s, { plan: s.versions[0]!.plan, data: more, reason: REASON }, at(3))).rejects.toThrow(/new study.*data changed/);
  });

  it('a file replaced by one with the same content (other line ends) is an amendment, not a new study', async () => {
    const s = await locked();
    const resaved = buildDataFingerprint([...DATA.files.filter((f) => f.role !== 'cases'), file('cases', 'y', null, 'a')]);
    const v = await amendStudy(s, { plan: s.versions[0]!.plan, data: resaved, reason: 'Cases file saved again with Windows line ends.' }, at(3));
    expect(v.versions[1]!.classification).toBe('amendment');
    expect(v.versions[1]!.changedFields).toEqual(['dataSha256']);
  });

  it(`refuses an amendment whose reason is shorter than ${MIN_REASON_LENGTH} characters, and one that changes nothing`, async () => {
    const s = await locked();
    const p = { ...s.versions[0]!.plan, alpha: 0.01 };
    await expect(amendStudy(s, { plan: p, reason: 'typo' }, at(3))).rejects.toThrow(/at least 20 characters/);
    await expect(amendStudy(s, { plan: p, reason: '                         ' }, at(3))).rejects.toThrow(/at least 20 characters/);
    await expect(amendStudy(s, { plan: s.versions[0]!.plan, reason: REASON }, at(3))).rejects.toThrow(/Nothing changed/);
  });

  it('the refused new study can be started, linked to the old one', async () => {
    const s = await locked();
    const { prev, next } = await startFollowingStudy(s, { ...plan(), products: [{ ...plan().products[0]!, version: '3.2' }, plan().products[1]!] }, { ...at(4), id: 'study_2' });
    expect(next.follows).toBe(s.id);
    expect(prev.supersededBy).toBe('study_2');
    expect(prev.versions).toEqual(s.versions);
    expect((await verifyStudy(prev)).ok).toBe(true);
    expect((await verifyStudy(next)).ok).toBe(true);
  });

  it('classifyChange names the changed fields', async () => {
    const s = await locked();
    const v = s.versions[0]!;
    const c = classifyChange(v, { plan: { ...v.plan, alpha: 0.01, notes: 'x' }, data: v.data, dataSha256: v.dataSha256 });
    expect(c).toEqual({ kind: 'amendment', changedFields: ['notes', 'alpha'], newStudyBecause: [] });
  });
});

// ---------------------------------------------------------------------------
// The gate and results.opened (acceptance 1, the primacy rule)
// ---------------------------------------------------------------------------

describe('results gate', () => {
  it('throws on a study with no locked version (acceptance 1, engine level)', async () => {
    const draft = await createStudy(plan(), ctx);
    expect(() => lockedAnalysis(draft, ctx)).toThrow(NotLockedError);
    await expect(openResults(draft, ctx)).rejects.toThrow(NotLockedError);
  });

  it('only the gate makes a LockedAnalysis', async () => {
    const { analysis } = await openResults(await locked(), at(2));
    expect(isLockedAnalysis(analysis)).toBe(true);
    expect(isLockedAnalysis({ ...analysis })).toBe(false);
  });

  it('records results.opened once per version and build', async () => {
    const s = await locked();
    const a = await openResults(s, at(2));
    expect(resultsOpened(s)).toBe(false);
    expect(resultsOpened(a.study)).toBe(true);
    const b = await openResults(a.study, at(3));
    expect(b.study.audit.filter((r) => r.kind === 'results.opened')).toHaveLength(1);
    expect(b.study).toBe(a.study);
  });

  it('amended before results were seen: the latest version is primary', async () => {
    const s = await amendStudy(await locked(), { plan: { ...plan(), alpha: 0.01, appVersion: null, statsVersion: null, dataSha256: null }, reason: REASON }, at(3));
    const st = versionStatus(s);
    expect(st.map((x) => [x.primary, x.label, x.banner])).toEqual([
      [false, 'Replaced before results were seen (v1 of 2)', null],
      [true, 'Amended before results were seen (v2 of 2)', null],
    ]);
    const { analysis } = await openResults(s, at(4));
    expect(analysis.version).toBe(2);
    expect(analysis.status.verdictAllowed).toBe(true);
  });

  it('amended after results were seen: the version open at unblinding stays primary, later ones get the banner and no verdict (acceptance 5)', async () => {
    const opened = (await openResults(await locked(), at(2))).study;
    const s = await amendStudy(opened, { plan: { ...opened.versions[0]!.plan, alpha: 0.01 }, reason: REASON }, at(3));
    expect(s.versions[1]!.amendedAfterResultsOpened).toBe(true);
    const st = versionStatus(s);
    expect(st[0]).toMatchObject({ primary: true, verdictAllowed: true, banner: null });
    expect(st[1]).toMatchObject({ primary: false, verdictAllowed: false, label: 'Secondary analysis, plan amended after results were seen' });
    expect(st[1]!.banner).toBe(`Amendment 1, made after results were seen: ${REASON}`);
    const { analysis } = await openResults(s, at(4));
    expect(analysis.version).toBe(1);
    const later = await openResults(s, { ...at(5), version: 2 });
    expect(later.analysis.status.verdictAllowed).toBe(false);
    expect((await verifyStudy(later.study)).ok).toBe(true);
  });

  it('a new app version is detected: opening results is refused until the change is accepted, and then recorded', async () => {
    const s = await locked();
    const next = { ...at(2), appVersion: '0.23.0' };
    await expect(openResults(s, next)).rejects.toThrow(BuildChangedError);
    await expect(openResults(s, next)).rejects.toThrow(/locked with TAMIAS 0\.22\.0 .*this is TAMIAS 0\.23\.0/);
    const r = await openResults(s, { ...next, acceptBuildChange: true });
    expect(r.analysis.build).toEqual({ lockedApp: '0.22.0', lockedStats: 'tamias-stats-1', app: '0.23.0', stats: 'tamias-stats-1', buildMatches: false });
    const rec = r.study.audit.at(-1)!;
    expect(rec.kind).toBe('results.opened');
    expect(rec.data).toMatchObject({ appVersion: '0.23.0', buildMatches: false });
    // A new stats module is caught the same way.
    await expect(openResults(s, { ...at(2), statsVersion: 'tamias-stats-2' })).rejects.toThrow(BuildChangedError);
  });
});

// ---------------------------------------------------------------------------
// Audit chain and bypass routes (RR T3)
// ---------------------------------------------------------------------------

describe('per-study audit chain', () => {
  it('a review decision records how the slide was shown, so the view can be set up again (#286)', async () => {
    let s = await locked();
    const display = { colourProfile: 'applied' as const, brightness: 0.1, contrast: 1.2, gamma: 0.9 };
    s = await recordReviewDecision(s, { itemId: 'u_3f2a', version: 1, decision: 'agree', display }, at(2));
    s = await recordReviewDecision(s, { itemId: 'u_3f2b', version: 1, decision: 'agree' }, at(3));
    const decided = s.audit.filter((r) => r.kind === 'review.decided');
    expect(decided[0]!.data.display).toEqual(display);
    expect(decided[1]!.data.display).toBeNull();
    expect((await verifyStudy(s)).ok).toBe(true);
  });

  it('records lock, results.opened, amendment and review.decision in one verifiable chain', async () => {
    let s = await locked();
    s = (await openResults(s, at(2))).study;
    s = await amendStudy(s, { plan: { ...s.versions[0]!.plan, alpha: 0.01 }, reason: REASON }, at(3));
    s = await recordReviewDecision(s, { itemId: 'u_3f2a', version: 1, decision: 'reference-error', category: 'missed-by-reference' }, at(4));
    expect(s.audit.map((r) => r.kind)).toEqual(['plan.created', 'plan.locked', 'results.opened', 'plan.amended', 'review.decided']);
    expect(s.audit.every((r) => r.data.studyId === s.id)).toBe(true);
    const v = await verifyStudy(s);
    expect(v).toMatchObject({ ok: true, problems: [], headLockSha256: s.versions[1]!.lockSha256 });
    expect(v.auditHead).toEqual({ seq: 4, hash: s.audit[4]!.hash });
    // The JSON view: pretty, keys in canonical order, round-trips to the same study.
    const json = studyJson(s);
    expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(s)));
    expect(json.split('\n')[1]).toBe('  "audit": [');
  });

  it('an edited audit record is detected', async () => {
    const s = structuredClone((await openResults(await locked(), at(2))).study);
    s.audit[2]!.data.appVersion = '9.9.9';
    expect((await verifyStudy(s)).problems[0]).toEqual({ where: 'audit', message: 'Record 3: it was changed after it was written (its hash does not match).' });
  });

  it('removing results.opened to make a late amendment look early is detected', async () => {
    const opened = (await openResults(await locked(), at(2))).study;
    const s = await amendStudy(opened, { plan: { ...opened.versions[0]!.plan, alpha: 0.01 }, reason: REASON }, at(3));
    const t = structuredClone(s);
    t.audit.splice(2, 1);
    const v = await verifyStudy(t);
    expect(v.ok).toBe(false);
    expect(v.problems.some((p) => p.where === 'audit')).toBe(true);
    expect(v.problems).toContainEqual({ where: 'version 2', message: 'Its "amended after results were seen" flag does not match the audit chain.' });
  });

  it('a version removed from the end is detected (the audit chain still records it)', async () => {
    const s = await amendStudy(await locked(), { plan: { ...plan(), alpha: 0.01, appVersion: null, statsVersion: null, dataSha256: null }, reason: REASON }, at(3));
    const t = structuredClone(s);
    t.versions.pop();
    expect((await verifyStudy(t)).problems).toContainEqual({ where: 'study', message: 'The audit chain records 2 locks but the study has 1 version.' });
  });

  it('a full rewrite of a study (every hash rebuilt) is caught only by an anchor recorded outside TAMIAS', async () => {
    const s = await locked();
    const anchor = (await verifyStudy(s)).auditHead!;
    // Rebuild the same study from scratch with another threshold: every hash is consistent.
    const forged = await lockStudy(await createStudy({ ...plan(), thresholds: [{ ...plan().thresholds[0]!, threshold: 0.3 }, plan().thresholds[1]!] }, { ...ctx, id: 'study_1' }), DATA, at(1));
    expect((await verifyStudy(forged)).ok).toBe(true);
    const v = await verifyStudy(forged, { anchor });
    expect(v.ok).toBe(false);
    expect(v.problems[0]!.message).toMatch(/rewritten/);
  });

  it('setting a study aside keeps everything and is recorded; it cannot be undone', async () => {
    const s = await locked();
    await expect(tombstoneStudy(s, 'short', ctx)).rejects.toThrow(/20 characters/);
    const t = await tombstoneStudy(s, 'Wrong cohort exported from the archive.', at(5));
    expect(t.versions).toEqual(s.versions);
    expect(t.audit.at(-1)!.kind).toBe('study.tombstoned');
    expect((await verifyStudy(t)).ok).toBe(true);
    await expect(amendStudy(t, { plan: { ...s.versions[0]!.plan, alpha: 0.01 }, reason: REASON }, at(6))).rejects.toThrow(/set aside/);
    const undone = { ...t, tombstone: null };
    expect((await verifyStudy(undone)).problems).toContainEqual({ where: 'study', message: 'Whether the study was set aside differs from its audit chain.' });
  });

  it('delete and recreate on the same data is disclosed in the new lock', async () => {
    const first = await tombstoneStudy(await locked(), 'Started again with another threshold.', at(5));
    const again = await lockStudy(await createStudy(plan(), { ...ctx, id: 'study_9' }), DATA, at(6), [first]);
    expect(again.versions[0]!.sameDataInOtherStudies).toEqual(['study_1']);
    expect(again.audit.at(-1)!.data.sameDataInOtherStudies).toEqual(['study_1']);
  });
});

// ---------------------------------------------------------------------------
// #258 S3: the DeLong minimum and the endpoint target are plan fields
// ---------------------------------------------------------------------------

describe('plan fields the results page needs (#258 S3; strict review T7; medical review §2)', () => {
  it('the DeLong minimum per class is a plan field, 10 by default, an amendment to change', () => {
    const p = draftPlan({ title: 't', domain: 'radiology', intendedUse: 'u', population: { description: 'd', sites: ['s'] }, products: [{ id: 'A', name: 'A', version: '1' }], productUnderTest: 'A' });
    expect(p.delongMinPerClass).toBe(10);
    expect(PLAN_SCHEMA_TABLE.delongMinPerClass.change).toBe('amendment');
    const c = classifyChange({ plan: p, data: DATA, dataSha256: h('f') }, { plan: { ...p, delongMinPerClass: 20 }, data: DATA, dataSha256: h('f') });
    expect(c.kind).toBe('amendment');
    expect(c.changedFields).toEqual(['delongMinPerClass']);
    expect(validatePlan({ ...plan(), delongMinPerClass: 1 })).toContain('delongMinPerClass must be at least 2');
    expect(validatePlan({ ...plan(), delongMinPerClass: 2.5 })).toContain('delongMinPerClass must be a whole number');
  });

  it('an endpoint can carry a pre-specified target; the primary endpoint’s target is part of the primary endpoint (a new study to change)', () => {
    const p = plan();
    expect(p.endpoints.primary.target).toBeNull();
    const withTarget = { ...p, endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, target: 0.9 } } };
    expect(validatePlan(withTarget)).toEqual([]);
    const cls = (next: AnalysisPlan) => classifyChange({ plan: p, data: DATA, dataSha256: h('f') }, { plan: next, data: DATA, dataSha256: h('f') }).kind;
    expect(cls(withTarget)).toBe('new-study');
    const sec = { ...p, endpoints: { ...p.endpoints, secondary: p.endpoints.secondary.map((e) => ({ ...e, target: 0.8 })) } };
    expect(cls(sec)).toBe('amendment');
    expect(validatePlan({ ...p, endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, target: 1.2 } } })).toContain(
      'endpoints: the target of "primary" must be between 0 and 1',
    );
    const per100 = { ...p, endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, metric: 'false-alarms-per-100' as const, target: 12 } } };
    expect(validatePlan(per100)).toEqual([]);
    expect(validatePlan({ ...per100, endpoints: { ...per100.endpoints, primary: { ...per100.endpoints.primary, target: 120 } } })).toContain(
      'endpoints: the target of "primary" must be between 0 and 100',
    );
  });
});
