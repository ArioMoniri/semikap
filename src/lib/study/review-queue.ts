/**
 * The review queue of a locked-plan study (#258 slice Q1; medical review §3
 * and P3, pathology medical review §4.4).
 *
 * Built from one locked version and the study's units, with the results
 * engine's own calls (`unitCalls` in results/engine.ts and `findingOutcomes`
 * in results/detection.ts), so it holds exactly the errors the locked result
 * counts:
 * - every false negative ("miss") and false positive ("false alarm") of each
 *   product the plan gives an operating point (a threshold, or for a scored
 *   plan its primary cut-off, #288), per counted unit (exam, slide,
 *   case or patient), under the plan's primary failure rule (a unit with no
 *   output is a miss or a false alarm under intention-to-diagnose, and is not
 *   in the queue when failures are left out);
 * - with detection metrics in the plan (pathology), every reference object no
 *   finding matched and every product finding that matched nothing, per slide;
 * - a sample of concordant units ("controls", where every product's call
 *   agrees with the reference), so the reviewer does not see only the
 *   product's errors (discrepant-analysis bias, Hadgu 1996). The sample is
 *   fixed by the lock: {@link CONTROL_FRACTION} of the concordant units,
 *   rounded up, those with the smallest SHA-256 of the lock hash and the
 *   unit id. Nobody chooses them, and they are the same on every visit.
 *
 * The order is a declared rule, never the score (ordering by score teaches the
 * reviewer what the product thinks): `random`, by the SHA-256 of the lock hash
 * and the item id (fixed by the lock), or `by-unit`, by exam or slide.
 *
 * Products are named by their place in the plan, "Product 1", "Product 2", never
 * by their own names. Ids are the study's pseudonyms; nothing here is stored.
 *
 * Review is not evaluation: dispositions go into the study's audit chain as
 * `review.decided` records (`recordReviewDecision`), a separate, dated layer
 * that points at the lock. They never change a locked version or its result.
 * {@link afterReview} counts them for the "after review (secondary, not
 * pre-specified)" table.
 */
import { byCodePoint } from '../plan/canonical';
import { sha256Text } from '../plan/fingerprint';
import type { LockedAnalysis, Study } from '../plan/study';
import { findingOutcomes } from '../results/detection';
import { unitCalls, type ResultUnit } from '../results/engine';
import type { SlideRecord } from '../pathology/eval/slide-manifest';
import type { EvalUnit } from './eval-unit';
import { cmp, targetKey, type ReferenceChange, type ReferenceCorrection } from './reference-versions';

export const REVIEW_QUEUE_SCHEMA = 'tamias.review-queue.v1' as const;

/** The share of concordant units sampled into the queue as controls. */
export const CONTROL_FRACTION = 0.1;

export type ReviewKind = 'miss' | 'false-alarm' | 'control';
/** A whole unit (exam, slide, case or patient), or one finding on a slide. */
export type ReviewLevel = 'unit' | 'finding';
export type QueueOrder = 'random' | 'by-unit';

export interface ReviewItem {
  /** Stable across visits: level, kind, product, unit and finding. Pseudonymous. */
  id: string;
  kind: ReviewKind;
  level: ReviewLevel;
  unitId: string;
  clusterId: string;
  /** The slides of a case or patient made from slides; null otherwise. */
  slideIds: string[] | null;
  /** The reference of the unit. */
  positive: boolean;
  /** The plan's product id; null for a control. */
  productId: string | null;
  /** 1-based place of the product in the plan ("Product 1"); null for a control. */
  productIndex: number | null;
  /** The product's unit score and threshold; null for a control or a finding. */
  score: number | null;
  threshold: number | null;
  /** The product gave no output for this unit (counted against it under intention-to-diagnose). */
  noOutput: boolean;
  /** The finding of a finding-level item: a reference object (miss) or a product finding (false alarm). */
  findingId: string | null;
  /** A scored plan (#288): the product's score and the primary cut-off in words, in place of the threshold; absent otherwise. */
  scoreText?: string;
  cutoffText?: string;
}

export interface ProductQueueCounts {
  productId: string;
  productIndex: number;
  /** Units: the primary table's false negatives and false positives. */
  misses: number;
  falseAlarms: number;
  /** Findings, when the plan has detection metrics; null otherwise. */
  findingMisses: number | null;
  findingFalseAlarms: number | null;
}

export interface ReviewQueue {
  schema: typeof REVIEW_QUEUE_SCHEMA;
  studyId: string;
  version: number;
  lockSha256: string;
  domain: 'radiology' | 'pathology';
  /** What a unit is: exam, slide, case or patient. */
  unit: ResultUnit;
  order: QueueOrder;
  items: ReviewItem[];
  counts: {
    products: ProductQueueCounts[];
    /** Units every product called right, and how many of them are in the queue as controls. */
    concordant: number;
    controls: number;
  };
}

export interface QueueOptions {
  order?: QueueOrder;
  /** The slides behind slide units, when the plan combines them into cases or patients. */
  slides?: readonly Pick<SlideRecord, 'slideKey' | 'partKey'>[];
}

const itemId = (level: ReviewLevel, kind: ReviewKind, productId: string | null, unitId: string, findingId: string | null) =>
  [level, kind, productId ?? '-', unitId, ...(findingId ? [findingId] : [])].join(':');

async function sortByHash<T>(xs: readonly T[], key: (x: T) => string): Promise<T[]> {
  const keyed = await Promise.all(xs.map(async (x) => ({ x, h: await sha256Text(key(x)), k: key(x) })));
  keyed.sort((a, b) => byCodePoint(a.h, b.h) || byCodePoint(a.k, b.k));
  return keyed.map((e) => e.x);
}

const KIND_ORDER: Record<ReviewKind, number> = { miss: 0, 'false-alarm': 1, control: 2 };

/**
 * Build the queue of one locked version. `analysis` must come from the gate
 * (`lockedAnalysis` or `openResults`), as for the results engine.
 */
export async function buildReviewQueue(analysis: LockedAnalysis, units: readonly EvalUnit[], opts: QueueOptions = {}): Promise<ReviewQueue> {
  const order = opts.order ?? 'random';
  const plan = analysis.plan;
  const calls = unitCalls(analysis, units, opts.slides ? { slides: opts.slides } : {});
  const indexOf = new Map(plan.products.map((p, i) => [p.id, i + 1]));
  const items: ReviewItem[] = [];
  const counts: ProductQueueCounts[] = [];
  /** Per unit: whether every product listing it called it right. */
  const right = new Map<string, { clusterId: string; positive: boolean; slideIds: string[] | null; ok: boolean }>();
  for (const p of calls.products) {
    const productIndex = indexOf.get(p.productId)!;
    let misses = 0;
    let falseAlarms = 0;
    for (const c of p.calls) {
      const prev = right.get(c.unitId);
      right.set(c.unitId, { clusterId: c.clusterId, positive: c.positive, slideIds: c.slideIds, ok: (prev?.ok ?? true) && c.call === c.positive });
      if (c.call === c.positive) continue;
      const kind: ReviewKind = c.positive ? 'miss' : 'false-alarm';
      if (kind === 'miss') misses++;
      else falseAlarms++;
      items.push({
        id: itemId('unit', kind, p.productId, c.unitId, null),
        kind,
        level: 'unit',
        unitId: c.unitId,
        clusterId: c.clusterId,
        slideIds: c.slideIds,
        positive: c.positive,
        productId: p.productId,
        productIndex,
        score: c.score,
        threshold: p.threshold.value,
        noOutput: c.score === null,
        findingId: null,
        ...(p.cutoffText !== undefined ? { cutoffText: p.cutoffText, ...(c.scoreText !== undefined ? { scoreText: c.scoreText } : {}) } : {}),
      });
    }
    counts.push({ productId: p.productId, productIndex, misses, falseAlarms, findingMisses: null, findingFalseAlarms: null });
  }

  const findings = findingOutcomes(plan, units);
  for (const f of findings ?? []) {
    const productIndex = indexOf.get(f.productId)!;
    let c = counts.find((x) => x.productId === f.productId);
    if (!c) {
      c = { productId: f.productId, productIndex, misses: 0, falseAlarms: 0, findingMisses: 0, findingFalseAlarms: 0 };
      counts.push(c);
    }
    c.findingMisses = 0;
    c.findingFalseAlarms = 0;
    for (const s of f.slides) {
      const add = (kind: ReviewKind, findingId: string) =>
        items.push({
          id: itemId('finding', kind, f.productId, s.unitId, findingId),
          kind,
          level: 'finding',
          unitId: s.unitId,
          clusterId: s.clusterId,
          slideIds: null,
          positive: kind === 'miss',
          productId: f.productId,
          productIndex,
          score: null,
          threshold: null,
          noOutput: s.failed,
          findingId,
        });
      for (const id of s.missed) {
        c.findingMisses++;
        add('miss', id);
      }
      for (const id of s.falseAlarms) {
        c.findingFalseAlarms++;
        add('false-alarm', id);
      }
    }
  }
  counts.sort((a, b) => a.productIndex - b.productIndex);

  const concordant = [...right].filter(([, v]) => v.ok).map(([unitId, v]) => ({ unitId, ...v }));
  const k = concordant.length === 0 ? 0 : Math.ceil(CONTROL_FRACTION * concordant.length);
  const chosen = (await sortByHash(concordant, (u) => `${analysis.lockSha256}\u0000control\u0000${u.unitId}`)).slice(0, k);
  for (const u of chosen) {
    items.push({
      id: itemId('unit', 'control', null, u.unitId, null),
      kind: 'control',
      level: 'unit',
      unitId: u.unitId,
      clusterId: u.clusterId,
      slideIds: u.slideIds,
      positive: u.positive,
      productId: null,
      productIndex: null,
      score: null,
      threshold: null,
      noOutput: false,
      findingId: null,
    });
  }

  const ordered =
    order === 'random'
      ? await sortByHash(items, (i) => `${analysis.lockSha256}\u0000order\u0000${i.id}`)
      : [...items].sort(
          (a, b) =>
            byCodePoint(a.unitId, b.unitId) ||
            (a.productIndex ?? 99) - (b.productIndex ?? 99) ||
            KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
            byCodePoint(a.id, b.id),
        );
  return {
    schema: REVIEW_QUEUE_SCHEMA,
    studyId: analysis.studyId,
    version: analysis.version,
    lockSha256: analysis.lockSha256,
    domain: plan.domain,
    unit: calls.unit,
    order,
    items: ordered,
    counts: { products: counts, concordant: concordant.length, controls: chosen.length },
  };
}

/** The declared rule of a queue, in words, as the queue shows it above its items. */
export function queueRule(q: ReviewQueue): string[] {
  const u = q.unit;
  const lines = [
    `Every ${u} a product missed or flagged wrongly at its locked operating point, under the plan's primary failure rule.`,
    ...(q.counts.products.some((p) => p.findingMisses !== null)
      ? ['Every reference object no finding matched, and every product finding that matched nothing, by the plan\u2019s matching rule.']
      : []),
    `Plus ${q.counts.controls} of the ${q.counts.concordant} ${u}s every product called right, as controls: ${Math.round(CONTROL_FRACTION * 100)} %, rounded up, chosen by the lock hash.`,
    q.order === 'random' ? 'Order: random, fixed by the lock hash. Not by score.' : `Order: by ${u}. Not by score.`,
  ];
  return lines;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const UNIT_WORD: Record<ReviewQueue['unit'], string> = { exam: 'Exam', slide: 'Slide', case: 'Case', patient: 'Patient', tile: 'Tile' };

/** "0.51": at most three decimals. */
const num = (x: number) => String(Number(x.toFixed(3)));

/** The item's kind in words. */
export function kindLabel(i: Pick<ReviewItem, 'kind' | 'level'>): string {
  if (i.kind === 'control') return 'Control';
  if (i.level === 'finding') return i.kind === 'miss' ? 'Missed reference object' : 'Unmatched product finding';
  return i.kind === 'miss' ? 'Miss' : 'False alarm';
}

/** One line about the item: what it is, by whom, and the score against the threshold. */
export function itemFacts(q: ReviewQueue, i: ReviewItem, shown: boolean): string {
  const unit = `${UNIT_WORD[q.unit]} ${i.unitId}`;
  if (!shown) return unit;
  const who = i.productIndex === null ? 'every product agrees with the reference' : `Product ${i.productIndex}`;
  const score =
    i.productIndex === null || i.level === 'finding'
      ? null
      : i.noOutput
        ? 'no output (counted against it)'
        : i.cutoffText !== undefined
          ? `score ${i.scoreText ?? (i.score === null ? '—' : num(i.score))}, cut-off ${i.cutoffText}`
          : i.score !== null && i.threshold !== null
            ? `score ${num(i.score)}, threshold ${num(i.threshold)}`
            : null;
  return [unit, `${kindLabel(i)}: ${who}`, score].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------------------
// Categories (medical review §3; pathology medical review §4.4)
// ---------------------------------------------------------------------------

export interface ReviewCategory {
  key: string;
  label: string;
  /** The reviewer says the reference is wrong, and in which direction it would change. */
  referenceWrong?: 'positive-to-negative' | 'negative-to-positive';
}

const SECOND_OPINION: ReviewCategory = { key: 'second-opinion', label: 'Needs a second opinion' };

const RADIOLOGY: Record<ReviewKind, ReviewCategory[]> = {
  miss: [
    { key: 'clear-miss', label: 'Visible, clear miss' },
    { key: 'subtle', label: 'Subtle or borderline' },
    { key: 'outside-intended-use', label: 'Outside intended use' },
    { key: 'image-quality', label: 'Image quality or technical' },
    { key: 'mislocated', label: 'Found but mislocated' },
    { key: 'reference-wrong', label: 'Reference wrong (no finding on review)', referenceWrong: 'positive-to-negative' },
    SECOND_OPINION,
  ],
  'false-alarm': [
    { key: 'true-false-alarm', label: 'No finding (true false alarm)' },
    { key: 'reference-missed', label: 'Real finding missed by the reference', referenceWrong: 'negative-to-positive' },
    { key: 'mimic', label: 'Other finding or mimic' },
    { key: 'stable-known', label: 'Stable known finding' },
    { key: 'device-artefact', label: 'Device or artefact' },
    SECOND_OPINION,
  ],
  control: [],
};

const PATHOLOGY: Record<ReviewKind, ReviewCategory[]> = {
  miss: [
    { key: 'true-miss', label: 'True miss' },
    { key: 'reference-wrong', label: 'Reference wrong (no lesion)', referenceWrong: 'positive-to-negative' },
    { key: 'too-small', label: 'Lesion too small or below the claim' },
    { key: 'outside-area', label: 'Outside the scanned or analysed area' },
    { key: 'artefact-obscures', label: 'Artefact obscures' },
    SECOND_OPINION,
  ],
  'false-alarm': [
    { key: 'true-false-alarm', label: 'True false alarm' },
    { key: 'reference-missed', label: 'Reference missed it (real lesion)', referenceWrong: 'negative-to-positive' },
    { key: 'mimic', label: 'Mimic' },
    { key: 'artefact', label: 'Artefact (fold, crush, cautery, bubble, debris, pen ink)' },
    { key: 'out-of-focus', label: 'Out of focus' },
    { key: 'stain-issue', label: 'Stain issue' },
    { key: 'tissue-edge', label: 'Edge of tissue' },
    SECOND_OPINION,
  ],
  control: [],
};

/** Categories for an item; a control's depend on its reference. */
export function categoriesFor(domain: 'radiology' | 'pathology', item: Pick<ReviewItem, 'kind' | 'positive'>): ReviewCategory[] {
  if (item.kind === 'control') {
    return [
      { key: 'reference-correct', label: 'Reference correct' },
      { key: 'reference-wrong', label: 'Reference wrong', referenceWrong: item.positive ? 'positive-to-negative' : 'negative-to-positive' },
      SECOND_OPINION,
    ];
  }
  return (domain === 'radiology' ? RADIOLOGY : PATHOLOGY)[item.kind];
}

/** The first look in blind mode, before the item's kind and the product's marks are shown. */
export const FIRST_LOOK: readonly ReviewCategory[] = [
  { key: 'finding', label: 'Finding present' },
  { key: 'no-finding', label: 'No finding' },
  { key: 'cannot-tell', label: 'Cannot tell' },
];

// ---------------------------------------------------------------------------
// Dispositions, from the study's audit chain
// ---------------------------------------------------------------------------

/** A `review.decided` record's `decision` is `first-look` or `category`; its `category` is a key. */
export interface Disposition {
  /** The latest first look, in blind mode. */
  firstLook: string | null;
  /** The latest category. */
  category: string | null;
  actor: string;
  at: string;
}

/**
 * The dispositions of one locked version, by item id, from the study's audit
 * chain (latest record wins). Records of other versions are not read.
 */
export function dispositions(study: Study, lockSha256: string): Map<string, Disposition> {
  const out = new Map<string, Disposition>();
  for (const r of study.audit) {
    if (r.kind !== 'review.decided' || r.data.lockSha256 !== lockSha256) continue;
    const id = String(r.data.itemId);
    const prev = out.get(id) ?? { firstLook: null, category: null, actor: r.actor, at: r.ts };
    const cat = typeof r.data.category === 'string' ? r.data.category : null;
    if (r.data.decision === 'first-look') out.set(id, { ...prev, firstLook: cat, actor: r.actor, at: r.ts });
    else if (r.data.decision === 'category') out.set(id, { ...prev, category: cat, actor: r.actor, at: r.ts });
  }
  return out;
}

// ---------------------------------------------------------------------------
// After review (secondary, not pre-specified)
// ---------------------------------------------------------------------------

export interface AfterReviewRow {
  kind: ReviewKind;
  /** Null for controls. */
  productIndex: number | null;
  items: number;
  reviewed: number;
  byCategory: { key: string; label: string; count: number }[];
}

export interface AfterReview {
  rows: AfterReviewRow[];
  /** References the reviewer called wrong, by the direction they would change. */
  referenceWrong: { positiveToNegative: number; negativeToPositive: number };
  reviewed: number;
  items: number;
}

/**
 * The counts of the review: per product and kind, how many items were
 * reviewed and with which category, and how many references the reviewer
 * called wrong, in each direction. Counts only: no locked number is
 * recomputed, and a reference stays as locked until a new study is planned
 * on corrected labels.
 */
export function afterReview(q: ReviewQueue, done: ReadonlyMap<string, Disposition>): AfterReview {
  const rows: AfterReviewRow[] = [];
  const ref = { positiveToNegative: 0, negativeToPositive: 0 };
  let reviewed = 0;
  const groups = new Map<string, ReviewItem[]>();
  for (const i of q.items) {
    const k = `${i.productIndex ?? 99}:${KIND_ORDER[i.kind]}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  for (const k of [...groups.keys()].sort((a, b) => {
    const [pa, ka] = a.split(':').map(Number);
    const [pb, kb] = b.split(':').map(Number);
    return pa! - pb! || ka! - kb!;
  })) {
    const its = groups.get(k)!;
    const first = its[0]!;
    const counts = new Map<string, number>();
    let n = 0;
    for (const i of its) {
      const c = done.get(i.id)?.category;
      if (!c) continue;
      n++;
      counts.set(c, (counts.get(c) ?? 0) + 1);
      const cat = categoriesFor(q.domain, i).find((x) => x.key === c);
      if (cat?.referenceWrong === 'positive-to-negative') ref.positiveToNegative++;
      if (cat?.referenceWrong === 'negative-to-positive') ref.negativeToPositive++;
    }
    reviewed += n;
    rows.push({
      kind: first.kind,
      productIndex: first.productIndex,
      items: its.length,
      reviewed: n,
      byCategory: categoriesFor(q.domain, first)
        .map((c) => ({ key: c.key, label: c.label, count: counts.get(c.key) ?? 0 }))
        .filter((c) => c.count > 0),
    });
  }
  return { rows, referenceWrong: ref, reviewed, items: q.items.length };
}

// ---------------------------------------------------------------------------
// Corrections for a new reference version (#287 PV8)
// ---------------------------------------------------------------------------

/**
 * The corrections the review asks for now: each item whose latest category
 * says the reference is wrong, one correction per unit or finding. A unit or
 * finding that one item calls wrong and another calls right (or wrong the
 * other way) is a conflict, and is left out.
 */
export function reviewCorrections(q: ReviewQueue, done: ReadonlyMap<string, Disposition>): { corrections: ReferenceCorrection[]; conflicts: number } {
  const byTarget = new Map<string, { c: ReferenceCorrection; changes: Set<string> }>();
  for (const i of q.items) {
    const key = done.get(i.id)?.category;
    if (!key) continue;
    const cat = categoriesFor(q.domain, i).find((x) => x.key === key);
    const finding = i.level === 'finding' && i.findingId !== null;
    const base = {
      target: finding ? ('finding' as const) : ('unit' as const),
      unitId: i.unitId,
      findingId: finding ? i.findingId : null,
      // A product's finding is its own; a missed reference object is the reference's.
      productId: finding && i.kind === 'false-alarm' ? i.productId : null,
    };
    const k = targetKey(base);
    const entry = byTarget.get(k) ?? { c: { ...base, change: 'positive-to-negative' as ReferenceChange, itemIds: [] }, changes: new Set<string>() };
    entry.changes.add(cat?.referenceWrong ?? 'keep');
    if (cat?.referenceWrong) {
      entry.c.change = cat.referenceWrong;
      entry.c.itemIds.push(i.id);
    }
    byTarget.set(k, entry);
  }
  const corrections: ReferenceCorrection[] = [];
  let conflicts = 0;
  for (const { c, changes } of byTarget.values()) {
    if (c.itemIds.length === 0) continue;
    if (changes.size > 1) {
      conflicts++;
      continue;
    }
    corrections.push({ ...c, itemIds: [...c.itemIds].sort(cmp) });
  }
  corrections.sort((a, b) => cmp(targetKey(a), targetKey(b)));
  return { corrections, conflicts };
}
