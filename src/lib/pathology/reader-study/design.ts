// Pathology reader study (#376): the design, its lock, each reader's blinded
// case order and the session gates.
//
// A study reads the same slides twice: session 1 unaided, session 2 aided
// (the AI's read is shown), with a washout of at least `washoutDays` between a
// reader finishing session 1 and starting session 2. Cases are listed by
// pseudonym (`Case 1`, `Case 2`…) and their slide by SHA-256 only; readers are
// labels ("Reader 1"…), never names. The design is locked (canonical JSON,
// SHA-256) before the first read and cannot change afterwards; it may name
// the lock hash of the locked analysis plan it belongs to.
//
// Each reader's order in each session is a seeded shuffle of the cases, the
// seed taken from the design's lock hash, the reader and the session, so the
// order is fixed by the locked design, differs between readers and sessions,
// and cannot be chosen after the lock.

import { canonicalV2 } from '../../plan/canonical';
import { sha256Text } from '../../plan/fingerprint';
import { md5Hex } from '../../crypto/md5';
import { mulberry32 } from '../../stats/paired-tests';
import { readerLabels } from '../../agreement/reader-names';

export const READER_STUDY_SCHEMA = 'tamias.reader-study.v1' as const;
export const DAY_MS = 86_400_000;

export type Session = 1 | 2;
export type ReadValue = string | number;

export type Question =
  | { kind: 'categorical'; categories: string[]; /** The category counted as positive for sensitivity and specificity. */ positive: string }
  | { kind: 'numeric'; min: number; max: number; unit: string; /** Reads at or above it count as positive; null: no sensitivity or specificity. */ cutoff: number | null };

export interface StudyCase {
  /** `Case 1`, `Case 2`…: the only name a reader sees. */
  id: string;
  /** SHA-256 of the slide file; the slide is opened and checked by it. */
  slide: string;
  /** The reference read; never shown to a reader. Null: none. */
  reference: ReadValue | null;
  /** The AI's read, shown in session 2 only. Null: none for this case. */
  ai: ReadValue | null;
}

export interface ReaderStudyDesign {
  schema: typeof READER_STUDY_SCHEMA;
  id: string;
  /** Typed by the user. */
  title: string;
  question: Question;
  cases: StudyCase[];
  /** "Reader 1", "Reader 2"…, never names. */
  readers: string[];
  washoutDays: number;
  /** The AI whose reads are shown in session 2 (name and version as the model records them). */
  aiName: string;
  /** Lock hash of the locked analysis plan this study belongs to, or null. */
  planLockSha256: string | null;
  createdAt: string;
  lock: { sha256: string; lockedAt: string } | null;
}

class ReaderStudyError extends Error {}

export interface NewDesign {
  title: string;
  question: Question;
  slides: { sha256: string; reference?: ReadValue | null; ai?: ReadValue | null }[];
  readers: number;
  washoutDays: number;
  aiName: string;
  planLockSha256?: string | null;
}

const isSha = (s: string) => /^[0-9a-f]{64}$/.test(s);

/** A new, unlocked design. Problems are thrown in words the form can show. */
export function newDesign(d: NewDesign, now: string, id: string = `rs-${crypto.randomUUID()}`): ReaderStudyDesign {
  const title = d.title.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!title) throw new ReaderStudyError('Give the study a title.');
  if (!Number.isInteger(d.readers) || d.readers < 2 || d.readers > 50) throw new ReaderStudyError('A reader study needs 2 to 50 readers.');
  if (!(d.washoutDays >= 0) || d.washoutDays > 365) throw new ReaderStudyError('The washout is 0 to 365 days.');
  if (d.slides.length < 2) throw new ReaderStudyError('A reader study needs at least 2 slides.');
  const seen = new Set<string>();
  for (const s of d.slides) {
    if (!isSha(s.sha256)) throw new ReaderStudyError('Each slide is given by its SHA-256.');
    if (seen.has(s.sha256)) throw new ReaderStudyError('A slide is listed twice.');
    seen.add(s.sha256);
  }
  const q = d.question;
  if (q.kind === 'categorical') {
    const cats = [...new Set(q.categories.map((c) => c.trim()).filter(Boolean))];
    if (cats.length < 2) throw new ReaderStudyError('Give at least two categories.');
    if (!cats.includes(q.positive)) throw new ReaderStudyError('The positive category must be one of the categories.');
  } else if (!(q.max > q.min)) throw new ReaderStudyError('The scale needs a maximum above its minimum.');
  if (d.planLockSha256 && !isSha(d.planLockSha256)) throw new ReaderStudyError('The plan lock hash is a SHA-256.');
  return {
    schema: READER_STUDY_SCHEMA,
    id,
    title,
    question: q.kind === 'categorical' ? { ...q, categories: [...new Set(q.categories.map((c) => c.trim()).filter(Boolean))] } : q,
    cases: d.slides.map((s, i) => ({ id: `Case ${i + 1}`, slide: s.sha256, reference: s.reference ?? null, ai: s.ai ?? null })),
    readers: readerLabels(Array.from({ length: d.readers }, () => '')),
    washoutDays: d.washoutDays,
    aiName: d.aiName.trim().slice(0, 80) || 'AI',
    planLockSha256: d.planLockSha256 ?? null,
    createdAt: now,
    lock: null,
  };
}

/** SHA-256 of everything but the lock. */
export function designSha256(d: ReaderStudyDesign): Promise<string> {
  const { lock: _lock, ...body } = d;
  return sha256Text(canonicalV2(body));
}

export async function lockDesign(d: ReaderStudyDesign, now: string): Promise<ReaderStudyDesign> {
  if (d.lock) throw new ReaderStudyError('The design is already locked.');
  return { ...d, lock: { sha256: await designSha256(d), lockedAt: now } };
}

/** True when the design still hashes to its lock. */
export async function verifyDesign(d: ReaderStudyDesign): Promise<boolean> {
  return !!d.lock && (await designSha256(d)) === d.lock.sha256;
}

/** A reader's case order in a session: a seeded shuffle fixed by the lock. */
export function caseOrder(d: ReaderStudyDesign, reader: string, session: Session): string[] {
  if (!d.lock) throw new ReaderStudyError('Lock the design before reading.');
  const seed = parseInt(md5Hex(new TextEncoder().encode(`${d.lock.sha256}|${reader}|${session}`)).slice(0, 8), 16);
  const rand = mulberry32(seed);
  const ids = d.cases.map((c) => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  }
  return ids;
}

export interface StudyRead {
  reader: string;
  session: Session;
  caseId: string;
  value: ReadValue;
  /** ISO 8601: when the case was opened, and when the read was recorded. */
  openedAt: string;
  recordedAt: string;
  /** Time from opening the case to recording the read. */
  ms: number;
}

const readsOf = (reads: readonly StudyRead[], reader: string, session: Session) => reads.filter((r) => r.reader === reader && r.session === session);

/** The next case this reader has not read in this session, in their order; null when the session is done. */
export function nextCase(d: ReaderStudyDesign, reads: readonly StudyRead[], reader: string, session: Session): string | null {
  const done = new Set(readsOf(reads, reader, session).map((r) => r.caseId));
  return caseOrder(d, reader, session).find((id) => !done.has(id)) ?? null;
}

/** When the reader finished session 1 (their last read in it), or null while it is not finished. */
function sessionOneFinished(d: ReaderStudyDesign, reads: readonly StudyRead[], reader: string): string | null {
  const r = readsOf(reads, reader, 1);
  if (new Set(r.map((x) => x.caseId)).size < d.cases.length) return null;
  return r.map((x) => x.recordedAt).sort().at(-1) ?? null;
}

export type Gate = { ok: true } | { ok: false; reason: string; availableAt?: string };

/** Whether a reader may read in a session now: locked design, session 1 first, then the washout. */
export function canRead(d: ReaderStudyDesign, reads: readonly StudyRead[], reader: string, session: Session, now: string): Gate {
  if (!d.lock) return { ok: false, reason: 'The design is not locked yet.' };
  if (!d.readers.includes(reader)) return { ok: false, reason: 'That reader is not in the study.' };
  if (session === 1) return nextCase(d, reads, reader, 1) ? { ok: true } : { ok: false, reason: 'Session 1 is finished.' };
  const finished = sessionOneFinished(d, reads, reader);
  if (!finished) return { ok: false, reason: 'Session 2 starts after session 1 is finished.' };
  const availableAt = new Date(Date.parse(finished) + d.washoutDays * DAY_MS).toISOString();
  if (now < availableAt) return { ok: false, reason: `The washout ends at ${availableAt}.`, availableAt };
  return nextCase(d, reads, reader, 2) ? { ok: true } : { ok: false, reason: 'Session 2 is finished.' };
}

/** What the reader sees for a case: its pseudonym, and the AI's read in session 2 only. Never the reference. */
export function caseView(d: ReaderStudyDesign, caseId: string, session: Session): { id: string; slide: string; ai: ReadValue | null } {
  const c = d.cases.find((x) => x.id === caseId);
  if (!c) throw new ReaderStudyError('That case is not in the study.');
  return { id: c.id, slide: c.slide, ai: session === 2 ? c.ai : null };
}

/** Check a read against the question: a listed category, or a number on the scale. */
function checkValue(q: Question, v: ReadValue): ReadValue {
  if (q.kind === 'categorical') {
    if (typeof v !== 'string' || !q.categories.includes(v)) throw new ReaderStudyError('Choose one of the categories.');
    return v;
  }
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || n < q.min || n > q.max) throw new ReaderStudyError(`Give a number from ${q.min} to ${q.max}.`);
  return n;
}

/** The list of reads with this one added, after the gates. */
export function recordRead(
  d: ReaderStudyDesign,
  reads: readonly StudyRead[],
  r: { reader: string; session: Session; caseId: string; value: ReadValue; openedAt: string; recordedAt: string }
): StudyRead[] {
  const gate = canRead(d, reads, r.reader, r.session, r.openedAt);
  if (!gate.ok) throw new ReaderStudyError(gate.reason);
  if (nextCase(d, reads, r.reader, r.session) !== r.caseId) throw new ReaderStudyError('Cases are read in the order given.');
  const value = checkValue(d.question, r.value);
  const ms = Math.max(0, Date.parse(r.recordedAt) - Date.parse(r.openedAt));
  return [...reads, { reader: r.reader, session: r.session, caseId: r.caseId, value, openedAt: r.openedAt, recordedAt: r.recordedAt, ms }];
}
