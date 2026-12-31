/**
 * Pathology reader study (#376): design and lock, blinded per-reader order,
 * washout gate, timing, and the statistics, worked out by hand on small read
 * tables. The slides are the real example slide and the IDC DICOM WSI
 * fixtures, referenced by SHA-256.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canRead,
  caseOrder,
  caseView,
  DAY_MS,
  designSha256,
  lockDesign,
  newDesign,
  nextCase,
  recordRead,
  verifyDesign,
  type ReaderStudyDesign,
  type ReadValue,
  type StudyRead,
} from '../src/lib/pathology/reader-study/design';
import { analyseReaderStudy } from '../src/lib/pathology/reader-study/analysis';
import { listReaderStudies, updateReaderStudy } from '../src/lib/pathology/reader-study/store';
import { memoryKV } from '../src/lib/state/profile-data';

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const SLIDES = [
  sha('examples/pathology/colon_he_cptac_coad.jpg'),
  sha('tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm'),
  sha('tests/fixtures/pathology/dicom-wsi/gtex/level-1.dcm'),
  sha('tests/fixtures/pathology/dicom-wsi/cptac/level-0.dcm'),
];
const T0 = '2026-12-01T09:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

async function yesNoStudy(washoutDays = 0): Promise<ReaderStudyDesign> {
  const reference = ['yes', 'no', 'yes', 'no'];
  const ai = ['yes', 'no', 'yes', 'yes'];
  const d = newDesign(
    {
      title: 'Tumour present',
      question: { kind: 'categorical', categories: ['yes', 'no'], positive: 'yes' },
      slides: SLIDES.map((s, i) => ({ sha256: s, reference: reference[i], ai: ai[i] })),
      readers: 3,
      washoutDays,
      aiName: 'Tissue mask 0.1.0',
    },
    T0,
    'rs-test'
  );
  return lockDesign(d, T0);
}

/** Read every case of a session for a reader in their order, `answer[case index]`, each taking `ms`. */
function readAll(d: ReaderStudyDesign, reads: StudyRead[], reader: string, session: 1 | 2, answer: ReadValue[], start: number, ms = 1000): StudyRead[] {
  let out = reads;
  let t = start;
  for (let id = nextCase(d, out, reader, session); id; id = nextCase(d, out, reader, session)) {
    const i = d.cases.findIndex((c) => c.id === id);
    out = recordRead(d, out, { reader, session, caseId: id, value: answer[i]!, openedAt: at(t), recordedAt: at(t + ms) });
    t += ms + 10;
  }
  return out;
}

describe('design, lock and blinding', () => {
  it('lists cases by pseudonym and readers by label, and locks to a stable hash', async () => {
    const d = await yesNoStudy();
    expect(d.cases.map((c) => c.id)).toEqual(['Case 1', 'Case 2', 'Case 3', 'Case 4']);
    expect(d.readers).toEqual(['Reader 1', 'Reader 2', 'Reader 3']);
    expect(d.lock!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await designSha256(d)).toBe(d.lock!.sha256);
    expect(await verifyDesign(d)).toBe(true);
    expect(await verifyDesign({ ...d, washoutDays: 3 })).toBe(false);
    await expect(lockDesign(d, T0)).rejects.toThrow(/already locked/);
    expect(JSON.stringify(d)).not.toMatch(/colon_he|level-0|\.dcm|\.jpg/);
  });

  it('refuses a design that names readers wrong or repeats a slide', () => {
    const base = { title: 'x', question: { kind: 'categorical' as const, categories: ['a', 'b'], positive: 'a' }, readers: 2, washoutDays: 0, aiName: '' };
    expect(() => newDesign({ ...base, slides: [{ sha256: SLIDES[0]! }, { sha256: SLIDES[0]! }] }, T0)).toThrow(/twice/);
    expect(() => newDesign({ ...base, readers: 1, slides: SLIDES.map((s) => ({ sha256: s })) }, T0)).toThrow(/2 to 50 readers/);
    expect(() => newDesign({ ...base, question: { kind: 'categorical', categories: ['a', 'b'], positive: 'c' }, slides: SLIDES.map((s) => ({ sha256: s })) }, T0)).toThrow(/positive/);
  });

  it('gives each reader and session its own fixed order of every case', async () => {
    const d = await yesNoStudy();
    const orders = d.readers.flatMap((r) => [caseOrder(d, r, 1), caseOrder(d, r, 2)]);
    for (const o of orders) expect([...o].sort()).toEqual(['Case 1', 'Case 2', 'Case 3', 'Case 4']);
    expect(caseOrder(d, 'Reader 1', 1)).toEqual(caseOrder(d, 'Reader 1', 1));
    expect(new Set(orders.map((o) => o.join())).size).toBeGreaterThan(1);
  });

  it('shows the AI read in session 2 only and the reference never', async () => {
    const d = await yesNoStudy();
    expect(caseView(d, 'Case 4', 1)).toEqual({ id: 'Case 4', slide: SLIDES[3], ai: null });
    expect(caseView(d, 'Case 4', 2)).toEqual({ id: 'Case 4', slide: SLIDES[3], ai: 'yes' });
    expect(Object.keys(caseView(d, 'Case 1', 2))).not.toContain('reference');
  });
});

describe('sessions, washout and timing', () => {
  it('reads only after the lock, in order, session 2 only after session 1 and the washout', async () => {
    const unlocked = newDesign(
      { title: 't', question: { kind: 'categorical', categories: ['yes', 'no'], positive: 'yes' }, slides: SLIDES.map((s) => ({ sha256: s })), readers: 2, washoutDays: 2, aiName: '' },
      T0
    );
    expect(() => recordRead(unlocked, [], { reader: 'Reader 1', session: 1, caseId: 'Case 1', value: 'yes', openedAt: T0, recordedAt: T0 })).toThrow(/not locked/);
    const d = await yesNoStudy(2);
    const first = nextCase(d, [], 'Reader 1', 1)!;
    const other = d.cases.map((c) => c.id).find((id) => id !== first)!;
    expect(() => recordRead(d, [], { reader: 'Reader 1', session: 1, caseId: other, value: 'yes', openedAt: T0, recordedAt: T0 })).toThrow(/order/);
    expect(() => recordRead(d, [], { reader: 'Reader 1', session: 1, caseId: first, value: 'maybe', openedAt: T0, recordedAt: T0 })).toThrow(/categories/);
    expect(canRead(d, [], 'Reader 1', 2, T0)).toMatchObject({ ok: false, reason: expect.stringMatching(/after session 1/) });
    const reads = readAll(d, [], 'Reader 1', 1, ['yes', 'no', 'yes', 'no'], 0);
    const finished = reads.map((r) => r.recordedAt).sort().at(-1)!;
    const gate = canRead(d, reads, 'Reader 1', 2, new Date(Date.parse(finished) + DAY_MS).toISOString());
    expect(gate).toEqual({ ok: false, reason: `The washout ends at ${new Date(Date.parse(finished) + 2 * DAY_MS).toISOString()}.`, availableAt: new Date(Date.parse(finished) + 2 * DAY_MS).toISOString() });
    expect(canRead(d, reads, 'Reader 1', 2, new Date(Date.parse(finished) + 2 * DAY_MS).toISOString())).toEqual({ ok: true });
    expect(canRead(d, reads, 'Reader 1', 1, finished)).toMatchObject({ ok: false, reason: 'Session 1 is finished.' });
    expect(reads.every((r) => r.ms === 1000)).toBe(true);
  });
});

describe('statistics, by hand', () => {
  // Reference yes, no, yes, no; the AI yes, no, yes, yes.
  // Unaided (cases 1 to 4):  Reader 1 yes no yes no; Reader 2 yes no yes no; Reader 3 yes no no yes.
  // Aided:                   Reader 1 yes no yes no; Reader 2 yes no yes yes; Reader 3 yes no yes no.
  async function run() {
    const d = await yesNoStudy(0);
    let reads: StudyRead[] = [];
    reads = readAll(d, reads, 'Reader 1', 1, ['yes', 'no', 'yes', 'no'], 0, 2000);
    reads = readAll(d, reads, 'Reader 2', 1, ['yes', 'no', 'yes', 'no'], 0, 3000);
    reads = readAll(d, reads, 'Reader 3', 1, ['yes', 'no', 'no', 'yes'], 0, 4000);
    const later = 10 * DAY_MS;
    reads = readAll(d, reads, 'Reader 1', 2, ['yes', 'no', 'yes', 'no'], later, 1000);
    reads = readAll(d, reads, 'Reader 2', 2, ['yes', 'no', 'yes', 'yes'], later, 1500);
    reads = readAll(d, reads, 'Reader 3', 2, ['yes', 'no', 'yes', 'no'], later, 2500);
    return { d, reads, r: analyseReaderStudy(d, reads) };
  }

  it("Fleiss' kappa per session", async () => {
    const { r } = await run();
    // Unaided: per-case agreement 1, 1, 1/3, 1/3 (mean 2/3); yes and no each 6 of 12, chance 1/2: κ = (2/3 − 1/2)/(1/2) = 1/3.
    expect(r.sessions[0]!.kappa!.coefficient).toBeCloseTo(1 / 3, 12);
    // Aided: cases 1 to 3 agree (1 each), case 4 1/3: mean 5/6; yes 7 of 12, no 5: chance 49/144 + 25/144 = 74/144.
    const pe = 74 / 144;
    expect(r.sessions[1]!.kappa!.coefficient).toBeCloseTo((5 / 6 - pe) / (1 - pe), 12);
    expect(r.sessions[0]!.complete).toEqual(['Reader 1', 'Reader 2', 'Reader 3']);
  });

  it('per-reader sensitivity and specificity with Wilson intervals', async () => {
    const { r } = await run();
    const r3 = r.sessions[0]!.accuracy.find((a) => a.reader === 'Reader 3')!;
    expect(r3.sensitivity).toMatchObject({ x: 1, n: 2, estimate: 0.5 });
    expect(r3.specificity).toMatchObject({ x: 1, n: 2, estimate: 0.5 });
    // Wilson 95% for 1 of 2: (p + z²/2n ± z√(p(1−p)/n + z²/4n²)) / (1 + z²/n).
    const z = 1.959963984540054;
    const c = (0.5 + (z * z) / 4) / (1 + (z * z) / 2);
    const h = (z * Math.sqrt(0.25 / 2 + (z * z) / 16)) / (1 + (z * z) / 2);
    expect(r3.sensitivity.low).toBeCloseTo(c - h, 6);
    expect(r3.sensitivity.high).toBeCloseTo(c + h, 6);
    const r1 = r.sessions[0]!.accuracy.find((a) => a.reader === 'Reader 1')!;
    expect([r1.sensitivity.estimate, r1.specificity.estimate]).toEqual([1, 1]);
  });

  it('aided minus unaided per reader, with the mean over readers', async () => {
    const { r } = await run();
    const by = Object.fromEntries(r.aided.map((a) => [a.reader, a]));
    // Reader 3: sensitivity 1/2 → 2/2, specificity 1/2 → 2/2. Reader 2: sensitivity 1 → 1, specificity 1 → 1/2.
    expect(by['Reader 3']!.sensitivity.estimate).toBeCloseTo(0.5, 12);
    expect(by['Reader 3']!.specificity.estimate).toBeCloseTo(0.5, 12);
    expect(by['Reader 2']!.sensitivity.estimate).toBeCloseTo(0, 12);
    expect(by['Reader 2']!.specificity.estimate).toBeCloseTo(-0.5, 12);
    expect(by['Reader 3']!.sensitivity.low).toBeLessThan(0.5);
    expect(by['Reader 3']!.sensitivity.high).toBeGreaterThan(0.5);
    expect(r.meanAided!.sensitivity).toBeCloseTo(0.5 / 3, 12);
    expect(r.meanAided!.specificity).toBeCloseTo(0, 12);
    // Reading times: Reader 3 took 4 s a case unaided and 2.5 s aided.
    expect(by['Reader 3']!.medianMs).toBe(-1500);
  });

  it('reading time per reader and session', async () => {
    const { r } = await run();
    expect(r.timing.find((t) => t.reader === 'Reader 2' && t.session === 1)).toEqual({ reader: 'Reader 2', session: 1, reads: 4, medianMs: 3000, meanMs: 3000, totalMs: 12000 });
  });

  it('readers against the AI, by the Readers vs AI engine, against the reference', async () => {
    const { r } = await run();
    const v = r.sessions[0]!.vsAi!;
    expect(v.reference).toBe('column');
    // The AI is right on 3 of 4 cases.
    expect(v.ai.agreement).toBeCloseTo(0.75, 12);
    expect(v.readers.map((x) => x.agreement)).toEqual([1, 1, 0.5]);
  });

  it('ICC(2,1) and ICC(3,1) on a numeric scale', async () => {
    const d = await lockDesign(
      newDesign(
        { title: 'Ki-67 %', question: { kind: 'numeric', min: 0, max: 100, unit: '%', cutoff: 20 }, slides: SLIDES.slice(0, 3).map((s, i) => ({ sha256: s, reference: [10, 30, 50][i] })), readers: 2, washoutDays: 0, aiName: '' },
        T0
      ),
      T0
    );
    let reads: StudyRead[] = [];
    reads = readAll(d, reads, 'Reader 1', 1, [1, 3, 5], 0);
    reads = readAll(d, reads, 'Reader 2', 1, [2, 4, 6], 0);
    const icc = analyseReaderStudy(d, reads).sessions[0]!.icc!;
    // Readers differ by a constant 1: MSR 8, MSC 1.5, MSE 0. ICC(3,1) = 1; ICC(2,1) = 8 / (8 + 2·1.5/3) = 8/9.
    expect(icc.icc31.icc).toBeCloseTo(1, 12);
    expect(icc.icc21.icc).toBeCloseTo(8 / 9, 12);
    expect(() => recordRead(d, reads, { reader: 'Reader 1', session: 2, caseId: nextCase(d, reads, 'Reader 1', 2)!, value: 101, openedAt: at(DAY_MS), recordedAt: at(DAY_MS) })).toThrow(/0 to 100/);
  });
});

describe('partial reads', () => {
  it('a session with one read so far has no agreement yet, and no error', async () => {
    const d = await yesNoStudy();
    const id = nextCase(d, [], 'Reader 1', 1)!;
    const reads = recordRead(d, [], { reader: 'Reader 1', session: 1, caseId: id, value: 'yes', openedAt: at(0), recordedAt: at(500) });
    const r = analyseReaderStudy(d, reads);
    expect(r.sessions[0]!.kappa).toBeNull();
    expect(r.sessions[0]!.complete).toEqual([]);
    expect(r.aided).toEqual([]);
    expect(r.timing).toEqual([{ reader: 'Reader 1', session: 1, reads: 1, medianMs: 500, meanMs: 500, totalMs: 500 }]);
  });
});

describe('the store', () => {
  it('keeps studies per profile', async () => {
    const store = memoryKV();
    const d = await yesNoStudy();
    await updateReaderStudy('p1', d.id, () => ({ design: d, reads: [] }), store);
    expect((await listReaderStudies('p1', store)).map((s) => s.design.id)).toEqual([d.id]);
    expect(await listReaderStudies('p2', store)).toEqual([]);
    await expect(updateReaderStudy('p1', d.id, () => { throw new Error('no'); }, store)).rejects.toThrow('no');
    expect(await listReaderStudies('p1', store)).toHaveLength(1);
  });
});
