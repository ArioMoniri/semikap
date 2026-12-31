// Results of a pathology reader study (#376): agreement between the readers,
// each reader against the reference, aided against unaided, the readers
// against the AI, and reading times. Built on the existing engines, not
// copies: Fleiss' kappa (agreement/categorical.ts), ICC(2,1) and ICC(3,1)
// (agreement/icc.ts), Readers vs AI (agreement/reader-band.ts), Wilson and
// Newcombe intervals (stats/proportions.ts).

import { fleissKappa, type ChanceCorrected } from '../../agreement/categorical';
import { intraclassCorrelation, type IccResult } from '../../agreement/icc';
import { readersVsAi, type ReadersVsAi } from '../../agreement/reader-band';
import { newcombePairedDiff, wilson, type Interval } from '../../stats/proportions';
import type { ReaderStudyDesign, ReadValue, Session, StudyRead } from './design';

export interface ReaderAccuracy {
  reader: string;
  /** Against the reference, on the cases the reader read that have one. */
  sensitivity: Interval & { x: number; n: number };
  specificity: Interval & { x: number; n: number };
}

export interface SessionResult {
  session: Session;
  /** Cases × readers; null where not read. */
  readers: string[];
  /** Readers who finished the session. */
  complete: string[];
  kappa: ChanceCorrected | null;
  icc: IccResult | null;
  accuracy: ReaderAccuracy[];
  /** Readers against the AI's reads (categorical, or numeric at the cut-off). */
  vsAi: ReadersVsAi | null;
}

export interface AidedEffect {
  reader: string;
  /** Aided minus unaided, on the same cases (Newcombe's interval for paired proportions). */
  sensitivity: Interval & { n: number };
  specificity: Interval & { n: number };
  /** Median reading time per case, aided minus unaided (ms). */
  medianMs: number;
}

export interface ReaderTiming {
  reader: string;
  session: Session;
  reads: number;
  medianMs: number;
  meanMs: number;
  totalMs: number;
}

export interface ReaderStudyResults {
  sessions: SessionResult[];
  aided: AidedEffect[];
  /** Mean over readers of the aided minus unaided sensitivity and specificity. */
  meanAided: { sensitivity: number; specificity: number } | null;
  timing: ReaderTiming[];
}

const median = (xs: readonly number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Positive, negative or null (no read, or no cut-off on a numeric scale). */
function positive(d: ReaderStudyDesign, v: ReadValue | null | undefined): boolean | null {
  if (v === null || v === undefined) return null;
  const q = d.question;
  if (q.kind === 'categorical') return v === q.positive;
  return q.cutoff === null ? null : Number(v) >= q.cutoff;
}

function matrix(d: ReaderStudyDesign, reads: readonly StudyRead[], session: Session): (ReadValue | null)[][] {
  const at = new Map<string, ReadValue>();
  for (const r of reads) if (r.session === session) at.set(`${r.caseId}\u0000${r.reader}`, r.value);
  return d.cases.map((c) => d.readers.map((reader) => at.get(`${c.id}\u0000${reader}`) ?? null));
}

function accuracy(d: ReaderStudyDesign, m: (ReadValue | null)[][], j: number): ReaderAccuracy {
  let tp = 0, pos = 0, tn = 0, neg = 0;
  d.cases.forEach((c, i) => {
    const ref = positive(d, c.reference);
    const read = positive(d, m[i]![j]);
    if (ref === null || read === null) return;
    if (ref) {
      pos += 1;
      if (read) tp += 1;
    } else {
      neg += 1;
      if (!read) tn += 1;
    }
  });
  return { reader: d.readers[j]!, sensitivity: { ...wilson(tp, pos), x: tp, n: pos }, specificity: { ...wilson(tn, neg), x: tn, n: neg } };
}

const asCategory = (d: ReaderStudyDesign, v: ReadValue | null): string | null => {
  if (v === null) return null;
  if (d.question.kind === 'categorical') return String(v);
  const p = positive(d, v);
  return p === null ? null : p ? 'positive' : 'negative';
};

/** An engine's result, or null where the reads so far cannot carry it (too few cases read by two readers). */
function safe<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function sessionResult(d: ReaderStudyDesign, reads: readonly StudyRead[], session: Session): SessionResult {
  const m = matrix(d, reads, session);
  const complete = d.readers.filter((_, j) => m.every((row) => row[j] !== null));
  const q = d.question;
  const anyRead = m.some((row) => row.some((v) => v !== null));
  const kappa = anyRead ? safe(() => fleissKappa(m.map((row) => row.map((v) => (v === null ? null : q.kind === 'categorical' ? String(v) : asCategory(d, v)))), q.kind === 'categorical' ? { categories: q.categories } : {})) : null;
  // ICC on complete cases only (a case a reader skipped is left out, as icc.ts does).
  const icc = q.kind === 'numeric' && anyRead ? safe(() => intraclassCorrelation(m.map((row) => row.map((v) => (v === null ? null : Number(v)))))) : null;
  const hasAi = d.cases.some((c) => c.ai !== null);
  const canDichotomise = q.kind === 'categorical' || q.cutoff !== null;
  const vsAi =
    hasAi && anyRead && canDichotomise
      ? safe(() => readersVsAi({
          readers: d.readers,
          values: m.map((row) => row.map((v) => asCategory(d, v))),
          ai: d.cases.map((c) => asCategory(d, c.ai)),
          reference: d.cases.some((c) => c.reference !== null) ? d.cases.map((c) => asCategory(d, c.reference)) : null,
        }))
      : null;
  return { session, readers: d.readers, complete, kappa: q.kind === 'categorical' || q.cutoff !== null ? kappa : null, icc, accuracy: d.readers.map((_, j) => accuracy(d, m, j)), vsAi };
}

function aidedEffect(d: ReaderStudyDesign, reads: readonly StudyRead[], j: number): AidedEffect {
  const m1 = matrix(d, reads, 1);
  const m2 = matrix(d, reads, 2);
  // Paired 2×2 per reference class: right in both, unaided only, aided only, neither.
  const cells = { pos: [0, 0, 0, 0], neg: [0, 0, 0, 0] };
  d.cases.forEach((c, i) => {
    const ref = positive(d, c.reference);
    const r1 = positive(d, m1[i]![j]);
    const r2 = positive(d, m2[i]![j]);
    if (ref === null || r1 === null || r2 === null) return;
    const right1 = r1 === ref;
    const right2 = r2 === ref;
    const t = ref ? cells.pos : cells.neg;
    t[right1 && right2 ? 0 : right1 ? 1 : right2 ? 2 : 3]! += 1;
  });
  // newcombePairedDiff(a, b, c, d) is p1 − p2 with p1 = (a + b)/n; passing (a, c, b, d) gives aided − unaided.
  const diff = (t: number[]) => ({ ...newcombePairedDiff(t[0]!, t[2]!, t[1]!, t[3]!), n: t[0]! + t[1]! + t[2]! + t[3]! });
  const reader = d.readers[j]!;
  const ms = (s: Session) => median(reads.filter((r) => r.reader === reader && r.session === s).map((r) => r.ms));
  return { reader, sensitivity: diff(cells.pos), specificity: diff(cells.neg), medianMs: ms(2) - ms(1) };
}

export function analyseReaderStudy(d: ReaderStudyDesign, reads: readonly StudyRead[]): ReaderStudyResults {
  const sessions = ([1, 2] as const).map((s) => sessionResult(d, reads, s));
  const both = d.readers.map((_, j) => j).filter((j) => sessions[0]!.complete.includes(d.readers[j]!) && sessions[1]!.complete.includes(d.readers[j]!));
  const aided = both.map((j) => aidedEffect(d, reads, j));
  const finite = (xs: number[]) => xs.filter(Number.isFinite);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  const meanAided = aided.length
    ? { sensitivity: avg(finite(aided.map((a) => a.sensitivity.estimate))), specificity: avg(finite(aided.map((a) => a.specificity.estimate))) }
    : null;
  const timing: ReaderTiming[] = [];
  for (const reader of d.readers)
    for (const session of [1, 2] as const) {
      const ms = reads.filter((r) => r.reader === reader && r.session === session).map((r) => r.ms);
      if (!ms.length) continue;
      const total = ms.reduce((a, b) => a + b, 0);
      timing.push({ reader, session, reads: ms.length, medianMs: median(ms), meanMs: total / ms.length, totalMs: total });
    }
  return { sessions, aided, meanAided, timing };
}
