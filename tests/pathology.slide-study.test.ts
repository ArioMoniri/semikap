/**
 * Pathology slide list and slide-score import (#258 slice D2): pathology
 * feature report P1/P2, strict review T3 (slides against patients) and T6
 * (leakage across sites and sets).
 *
 * Fixtures: tests/fixtures/pathology-eval/ (made-up pseudonymous ids over the
 * real example images; see its README). The pinned fingerprint comes from
 * tests/fixtures/pathology-eval/fingerprint_reference.py, written with the
 * Python standard library only:
 *   python3 -I tests/fixtures/pathology-eval/fingerprint_reference.py
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkOpenedSlide, openedSlideText, slideIdOfFileName } from '../src/lib/pathology/eval/slide-check';
import { idProblem } from '../src/lib/pathology/eval/ids';
import { parseExclusions, parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { aggregateSlides, joinSlideStudy, type SlideStudy } from '../src/lib/pathology/eval/slide-study';
import { SlideImportError, type PickedTable } from '../src/lib/pathology/eval/table';
import { checkSlideSha256, dataSha256 } from '../src/lib/plan/fingerprint';
import { draftPlan, validatePlan, type AnalysisPlan, type SlideIdPlan } from '../src/lib/plan/plan';
import { lockStudy, createStudy, lockedAnalysis, type Study, type StudyContext } from '../src/lib/plan/study';
import { buildReviewQueue } from '../src/lib/study/review-queue';
import { memoryKV } from '../src/lib/state/profile-data';
import { createStudyStore } from '../src/lib/state/study-store';
import { clusterRatioBootstrap } from '../src/lib/stats/cluster-bootstrap';
import { wideGamutTestProfile } from '../e2e/fixtures/icc';
import { realJpegTiledSlide } from '../e2e/fixtures/real-jpeg-slide';

const DIR = 'tests/fixtures/pathology-eval';
const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const GLOBAL: SlideIdPlan = { patientIdScope: 'global', slidesWithoutPatient: 'refuse' };
const ctx: StudyContext = { actor: 'Dr P', now: '2026-12-27T10:00:00.000Z', appVersion: '0.22.0', statsVersion: 'tamias-stats-1' };

const text = (name: string) => readFileSync(`${DIR}/${name}`, 'utf8');
const picked = (name: string, body?: string): PickedTable => ({ name, bytes: new TextEncoder().encode(body ?? text(name)) });
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** Every raw id in the fixtures: none of them may be kept. */
const RAW_IDS = [...text('slides.csv').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);

function plan(ids: SlideIdPlan = GLOBAL): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Colon biopsy triage, made-up cohort',
      domain: 'pathology',
      intendedUse: 'Flag H&E colon slides with suspected adenocarcinoma for priority review.',
      population: { description: 'Made-up slides', sites: ['site-1', 'site-2'] },
      products: [
        { id: 'A', name: 'Product A', version: '1.0' },
        { id: 'B', name: 'Product B', version: '2.0' },
      ],
      productUnderTest: 'A',
    }),
    slideIds: ids,
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
  };
}

async function study(opts: { ids?: SlideIdPlan; slides?: string; reference?: string; exclusions?: boolean } = {}): Promise<SlideStudy> {
  const ids = opts.ids ?? GLOBAL;
  const manifest = await parseSlideManifest(picked('slides.csv', opts.slides), SALT, ids);
  const reference = await parseSlideReference(picked('reference.csv', opts.reference), SALT);
  const a = await parseSlideScores(picked('product-a.csv'), SALT, 'A');
  const b = await parseSlideScores(picked('product-b.tsv'), SALT, 'B');
  const exclusions = opts.exclusions ? await parseExclusions(picked('exclusions.csv'), SALT, ids) : null;
  return joinSlideStudy({ manifest, reference, outputs: [a, b], exclusions }, plan(ids));
}

const refused = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(SlideImportError);
    return (e as Error).message;
  }
  throw new Error('expected the import to be refused');
};

describe('fixtures are real images', () => {
  it('each slide SHA-256 in the slide list is a real image that ships with TAMIAS', () => {
    const files = [...Array.from({ length: 8 }, (_, i) => `examples/foundation/images/colon_0${i}.png`), 'examples/pathology/colon_he_cptac_coad.jpg'];
    const listed = [...text('slides.csv').matchAll(/[0-9a-f]{64}/g)].map((m) => m[0]);
    expect(listed).toEqual(files.map(sha));
  });
});

describe('P1: the slide list ties slide, part, block and patient', () => {
  it('three slides of one patient are one cluster; every id is a pseudonym', async () => {
    const s = await study();
    expect(s.units).toHaveLength(9);
    expect(s.check.patients).toBe(6);
    expect(s.check.parts).toBe(7);
    expect(s.check.sites).toBe(2);
    const p01 = s.slides.filter((x) => x.row >= 2 && x.row <= 4);
    expect(new Set(p01.map((x) => x.clusterKey)).size).toBe(1);
    expect(new Set(p01.map((x) => x.partKey)).size).toBe(2);
    for (const u of s.units) {
      expect(u.unitId).toMatch(/^slide-[0-9a-f]{16}$/);
      expect(u.clusterId).toMatch(/^patient-[0-9a-f]{16}$/);
      expect(u.level).toBe('slide');
    }
    const first = s.slides.find((x) => x.row === 2)!;
    expect(first).toMatchObject({ site: 'site-1', scanner: 'scanner-1', scannerModel: 'model-x', stain: 'H&E', specimen: 'resection', mpp: { x: 4, y: 4 } });
    expect(first.sha256).toBe(sha('examples/foundation/images/colon_00.png'));
    expect(s.units.find((u) => u.unitId === first.slideKey)!.strata).toEqual({ site: 'site-1', scanner: 'scanner-1', scannerModel: 'model-x', stain: 'H&E', specimen: 'resection' });
    expect(s.check.problems).toEqual([]);
  });

  it('the patient pseudonym is the radiology import rule: patient- and HMAC-SHA-256(salt, "patient" NUL id)', async () => {
    const s = await study();
    const expected = `patient-${createHmac('sha256', SALT).update('patient\u0000P-01').digest('hex').slice(0, 16)}`;
    expect(s.slides.find((x) => x.row === 2)!.patientKey).toBe(expected);
  });

  it('no raw id is in the units, slides, check or hashes', async () => {
    const s = await study({ exclusions: true });
    const json = JSON.stringify({ units: s.units, slides: s.slides, check: s.check, files: s.files, fp: s.fingerprint });
    expect(RAW_IDS.length).toBeGreaterThan(20);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);
    expect(json).not.toMatch(/\bA1\b|\bB1\b/);
  });

  it('refuses accession-, barcode- and name-like ids, and keeps nothing', async () => {
    const body = text('slides.csv').replace('SL-0002,', 'S24-012345_A1 DOE^JANE,').replace('P-04,', '0012345678,');
    const msg = await refused(parseSlideManifest(picked('slides.csv', body), SALT, GLOBAL));
    expect(msg).toMatch(/column "slide id", row 3: this looks like an accession number/);
    expect(msg).toMatch(/column "patient id", row 8: this looks like a barcode or record number/);
    expect(msg).toMatch(/Nothing from this file was kept/);
    expect(msg).not.toMatch(/012345|DOE|JANE/);
    expect(idProblem('DOE^JANE')).toBe('name');
    expect(idProblem('Doe, Jane')).toBe('name');
    expect(idProblem('MRN A12345')).toBe('record-number');
    expect(idProblem('1980-03-04')).toBe('date');
    expect(idProblem('A1B2C3D4E5F6')).toBe('barcode');
    for (const ok of ['SL-0001', 'P-01', 'PT-001', 'C-01', 'A1', 'slide-3fa2b1c9d0e1f2a3']) expect(idProblem(ok), ok).toBeNull();
    // A score file keyed by accession numbers is refused the same way.
    const scores = 'slide_id,score\nS24-012345 A1,0.5\n';
    expect(await refused(parseSlideScores(picked('a.csv', scores), SALT, 'A'))).not.toMatch(/012345/);
  });

  it('does not read columns it does not know; names identifier-like ones', async () => {
    const body = text('slides.csv')
      .split('\n')
      .map((l, i) => (l ? `${l},${i === 0 ? 'accession' : `S24-00${i}`},${i === 0 ? 'comment' : 'x'}` : l))
      .join('\n');
    const m = await parseSlideManifest(picked('slides.csv', body), SALT, GLOBAL);
    expect(m.unreadColumns).toEqual([
      { column: 12, identifier: true },
      { column: 13, identifier: false },
    ]);
    expect(JSON.stringify(m.slides)).not.toMatch(/S24/);
  });

  it('refuses an implausible mpp, a bad SHA-256 and an unknown specimen type', async () => {
    const body = text('slides.csv').replace(',4,1b05', ',400,1b05').replace('biopsy,4,05f2', 'smear,4,05f2').replace(/,e12e29[0-9a-f]+/, ',e12e29');
    const msg = await refused(parseSlideManifest(picked('slides.csv', body), SALT, GLOBAL));
    expect(msg).toMatch(/column "mpp", row 2: the value is not a scan resolution/);
    expect(msg).toMatch(/column "specimen", row 5/);
    expect(msg).toMatch(/column "slide SHA-256", row 9/);
  });
});

describe('T3: slides against patients', () => {
  const noPatient = () => text('slides.csv').replace('SL-0004,P-02,', 'SL-0004,,').replace('SL-0009,P-06,', 'SL-0009,,');

  it('slides without a patient keep the plan from locking when the plan refuses them', async () => {
    const s = await study({ slides: noPatient() });
    expect(s.check.problems).toEqual(['Slide list: rows 5 and 10 have no patient id. Add it, or let the plan use such slides as their own cluster.']);
    expect(s.fingerprint).toBeNull();
  });

  it('with own-cluster, each such slide is its own cluster and the check says how many', async () => {
    const s = await study({ slides: noPatient(), ids: { patientIdScope: 'global', slidesWithoutPatient: 'own-cluster' } });
    expect(s.check.problems).toEqual([]);
    expect(s.check.slidesWithoutPatient).toBe(2);
    expect(s.check.notes).toContain('2 slide(s) have no patient id and are used as their own cluster.');
    const own = s.slides.filter((x) => x.patientKey === null);
    expect(own.map((x) => x.clusterKey)).toEqual(own.map((x) => x.slideKey));
    expect(s.check.patients).toBe(6);
  });

  it('the aggregation rule makes one unit per patient or per part', async () => {
    const s = await study();
    const byPatient = aggregateSlides(s.units, s.slides, { to: 'patient', rule: 'max' });
    expect(byPatient).toHaveLength(6);
    const p01 = s.slides.find((x) => x.row === 2)!.clusterKey;
    const g = byPatient.find((x) => x.unitId === p01)!;
    // P-01: slides SL-0001..3, product A 0.91, 0.12, 0.77; references 1, 0, 1.
    expect(g.scores.A).toBe(0.91);
    expect(g.reference.positive).toBe(true);
    expect(g.slideIds).toHaveLength(3);
    expect(aggregateSlides(s.units, s.slides, { to: 'patient', rule: 'mean' }).find((x) => x.unitId === p01)!.scores.A).toBeCloseTo((0.91 + 0.12 + 0.77) / 3, 12);
    // P-03 has no product B output on SL-0006: the patient has none either.
    const p03 = s.slides.find((x) => x.row === 7)!.clusterKey;
    expect(byPatient.find((x) => x.unitId === p03)!.scores.B).toBeNull();
    // P-05 (SL-0008) has no reference: unknown, not negative.
    const p05 = s.slides.find((x) => x.row === 9)!.clusterKey;
    expect(byPatient.find((x) => x.unitId === p05)!.reference.positive).toBeNull();
    const byPart = aggregateSlides(s.units, s.slides, { to: 'case', rule: 'max' });
    expect(byPart).toHaveLength(7);
    expect(byPart.every((x) => x.level === 'case')).toBe(true);
    // Order does not matter.
    expect(aggregateSlides([...s.units].reverse(), [...s.slides].reverse(), { to: 'patient', rule: 'mean' })).toEqual(aggregateSlides(s.units, s.slides, { to: 'patient', rule: 'mean' }));
  });

  it('duplicating every slide of one patient barely moves the patient-cluster interval; the slide-level one narrows', async () => {
    const s = await study();
    const positives = s.units.filter((u) => u.reference.positive === true);
    const p01 = s.slides.find((x) => x.row === 2)!.clusterKey;
    // Copies of P-01's slides: same patient, new slide ids.
    const copies = Array.from({ length: 6 }, (_, k) => positives.filter((u) => u.clusterId === p01).map((u) => ({ ...u, unitId: `${u.unitId}-copy${k}` }))).flat();
    const more = [...positives, ...copies];
    const tp = (u: (typeof more)[number]) => ((u.scores.A ?? -1) >= 0.5 ? 1 : 0);
    const width = (rows: typeof more, cluster: (u: (typeof more)[number]) => string) => {
      const b = clusterRatioBootstrap(rows, tp, () => 1, { clusterOf: cluster, B: 2000, seed: 7 });
      return b.high - b.low;
    };
    const byPatient = (u: (typeof more)[number]) => u.clusterId;
    const bySlide = (u: (typeof more)[number]) => u.unitId;
    expect(width(more, bySlide)).toBeLessThan(width(positives, bySlide));
    expect(Math.abs(width(more, byPatient) - width(positives, byPatient))).toBeLessThanOrEqual(width(positives, byPatient) * 0.5);
    expect(width(more, byPatient)).toBeGreaterThan(width(more, bySlide));
  });
});

describe('T6: leakage across sites and sets', () => {
  const twoSites = () => text('slides.csv').replace('SL-0007,P-04,', 'SL-0007,P-01,');

  it('global ids: one patient at two sites is listed before the lock and stays one cluster', async () => {
    const s = await study({ slides: twoSites() });
    expect(s.check.leakage.patientsAtSeveralSites).toEqual([[2, 3, 4, 8]]);
    expect(s.check.notes.join(' ')).toMatch(/1 patient\(s\) have slides at more than one site \(rows 2, 3, 4 and 8\)/);
    expect(new Set(s.slides.filter((x) => [2, 3, 4, 8].includes(x.row)).map((x) => x.clusterKey)).size).toBe(1);
    expect(s.check.problems).toEqual([]);
  });

  it('per-site ids: the same id at two sites is two patients', async () => {
    const s = await study({ slides: twoSites(), ids: { patientIdScope: 'per-site', slidesWithoutPatient: 'refuse' } });
    expect(s.check.leakage.patientsAtSeveralSites).toEqual([]);
    expect(new Set(s.slides.filter((x) => [2, 8].includes(x.row)).map((x) => x.clusterKey)).size).toBe(2);
    // Per-site ids need the site.
    const noSite = twoSites().replace('C-05,A1,site-2,', 'C-05,A1,,');
    expect(await refused(parseSlideManifest(picked('slides.csv', noSite), SALT, { patientIdScope: 'per-site', slidesWithoutPatient: 'refuse' }))).toMatch(/column "site", row 8/);
  });

  it('one slide file under two slide ids keeps the plan from locking', async () => {
    const body = text('slides.csv').replace(/(SL-0008,[^\n]*,)e12e29[0-9a-f]+/, `$1${sha('examples/pathology/colon_he_cptac_coad.jpg')}`);
    const s = await study({ slides: body });
    expect(s.check.leakage.sameSlideUnderSeveralIds).toEqual([[9, 10]]);
    expect(s.check.problems).toContain('Slide list: rows 9 and 10 have the same slide SHA-256 under different slide ids: one slide file is listed more than once.');
    expect(s.fingerprint).toBeNull();
  });

  it('a slide id given twice is refused, not chosen', async () => {
    const s = await study({ slides: text('slides.csv').replace('SL-0005,', 'SL-0004,') });
    expect(s.check.duplicateSlideRows).toEqual([[5, 6]]);
    expect(s.units).toHaveLength(7);
    expect(s.check.problems[0]).toMatch(/rows 5 and 6 give the same slide id/);
  });

  it('a patient on the exclusion list is left out and counted', async () => {
    const s = await study({ exclusions: true });
    expect(s.check.excluded).toEqual({ patients: 1, slides: 1 });
    expect(s.units).toHaveLength(8);
    expect(s.check.notes).toContain('1 slide(s) of 1 patient(s) on the exclusion list were left out.');
    expect(s.files.map((f) => f.role)).toContain('exclusions');
  });
});

describe('P2: slide scores of one or more products', () => {
  it('joins scores by slide; no output is counted, never dropped', async () => {
    const s = await study();
    expect(s.check.products).toEqual([
      { productId: 'A', slidesWithScore: 9, slidesWithoutOutput: 0, rowsNotInSlideList: [], duplicateRows: [] },
      { productId: 'B', slidesWithScore: 8, slidesWithoutOutput: 1, rowsNotInSlideList: [], duplicateRows: [] },
    ]);
    const sl6 = s.slides.find((x) => x.row === 7)!.slideKey;
    expect(s.units.find((u) => u.unitId === sl6)!.scores).toEqual({ A: 0.33, B: null });
    expect(s.check.reference).toEqual({ positive: 4, negative: 4, missing: 1, rowsNotInSlideList: [], duplicateRows: [] });
  });

  it('a slide scored twice, a slide not in the list, a score that is not a number, another product', async () => {
    const body = `${text('product-a.csv')}SL-0003,A,0.5\nSL-9999,A,0.4\n`;
    const a = await parseSlideScores(picked('product-a.csv', body), SALT, 'A');
    const manifest = await parseSlideManifest(picked('slides.csv'), SALT, GLOBAL);
    const reference = await parseSlideReference(picked('reference.csv'), SALT);
    const s = joinSlideStudy({ manifest, reference, outputs: [a] }, plan());
    expect(s.check.products[0]).toMatchObject({ rowsNotInSlideList: [12], duplicateRows: [[4, 11]], slidesWithoutOutput: 1 });
    expect(s.check.problems).toContain('Score file for "A": rows 4 and 11 give one slide twice.');
    expect(await refused(parseSlideScores(picked('a.csv', 'slide_id,score\nSL-0001,high\n'), SALT, 'A'))).toMatch(/row 2: the score is not a finite number/);
    expect(await refused(parseSlideScores(picked('product-a.csv'), SALT, 'B'))).toMatch(/name another product than "B"/);
    expect(joinSlideStudy({ manifest, reference, outputs: [await parseSlideScores(picked('product-a.csv', text('product-a.csv').replaceAll(',A,', ',Z,')), SALT, 'Z')] }, plan()).check.problems).toContain(
      'Score file for "Z": the plan has no such product.',
    );
  });

  it('the data check holds counts only: no score, call or result', async () => {
    const s = await study();
    const json = JSON.stringify(s.check);
    for (const score of ['0.91', '0.12', '0.77', '0.64', '0.33', '0.41']) expect(json).not.toContain(score);
    expect(json).not.toMatch(/sensitivity|specificity|auc|%/i);
  });

  it('the hashes are in the radiology import shape', async () => {
    const s = await study();
    expect(s.files.map((f) => Object.keys(f).sort())).toEqual([
      ['bytesSha256', 'contentSha256', 'role'],
      ['bytesSha256', 'contentSha256', 'role'],
      ['bytesSha256', 'contentSha256', 'product', 'role'],
      ['bytesSha256', 'contentSha256', 'product', 'role'],
    ]);
    expect(s.files[0]!.bytesSha256).toBe(sha(`${DIR}/slides.csv`));
  });
});

describe('the data fingerprint, the lock and what is stored', () => {
  /** From fingerprint_reference.py. */
  const PINNED_DATA_SHA256 = '2d1f27323e1c8060a0cbbba10d04aa791a1d9387921492ec572f3a5729469d9e';

  it('equals the Python reference, and covers the slide hashes under pseudonymous keys', async () => {
    const s = await study();
    expect(s.fingerprint!.slideBytes).toBe('manifest-hashes');
    expect(s.fingerprint!.slides).toHaveLength(9);
    expect(await dataSha256(s.fingerprint!)).toBe(PINNED_DATA_SHA256);
    const key = s.slides.find((x) => x.row === 10)!.slideKey;
    expect(key).toBe('slide-eb9d1af6e3d50d2c');
    expect(checkSlideSha256(s.fingerprint!, key, sha('examples/pathology/colon_he_cptac_coad.jpg'))).toBe('match');
    expect(checkSlideSha256(s.fingerprint!, key, sha('examples/foundation/images/colon_00.png'))).toBe('mismatch');
  });

  it('one changed score changes dataSha256; reordered rows and CRLF do not change the content', async () => {
    const base = await study();
    const manifest = await parseSlideManifest(picked('slides.csv'), SALT, GLOBAL);
    const reference = await parseSlideReference(picked('reference.csv'), SALT);
    const b = await parseSlideScores(picked('product-b.tsv'), SALT, 'B');
    const changed = await parseSlideScores(picked('product-a.csv', text('product-a.csv').replace('0.91', '0.92')), SALT, 'A');
    const lines = text('product-a.csv').trim().split('\n');
    const reordered = await parseSlideScores(picked('product-a.csv', [lines[0], ...lines.slice(1).reverse()].join('\r\n')), SALT, 'A');
    const a = (o: typeof changed) => joinSlideStudy({ manifest, reference, outputs: [o, b] }, plan()).fingerprint!;
    expect(await dataSha256(a(changed))).not.toBe(await dataSha256(base.fingerprint!));
    expect(a(reordered).files.find((f) => f.productId === 'A')!.contentSha256).toBe(base.fingerprint!.files.find((f) => f.productId === 'A')!.contentSha256);
  });

  it('a pathology plan locks on it, and no raw id reaches the stored study', async () => {
    const s = await study({ exclusions: true });
    const p = plan();
    expect(validatePlan(p)).toEqual([]);
    const kv = memoryKV();
    const store = createStudyStore({ kv, locks: null });
    const created = await store.create('alice', p, ctx);
    await store.lock('alice', created.id, s.fingerprint!, ctx);
    const stored = JSON.stringify(await kv.get(kv.keys()[0]!));
    expect(stored).toContain(s.fingerprint!.slides![0]!.slideKey);
    for (const id of new Set(RAW_IDS)) expect(stored, id).not.toContain(id);
    // The pure lock gives the same fingerprint.
    const locked = await lockStudy(await createStudy(p, ctx), s.fingerprint!, ctx);
    expect(locked.versions[0]!.data.slides).toEqual(s.fingerprint!.slides);
  });
});

describe('a slide opened in the viewer is checked against locked studies', () => {
  async function lockedStudies() {
    const s = await study();
    return [await lockStudy(await createStudy(plan(), ctx), s.fingerprint!, ctx)];
  }

  it('the right file matches; another file under a listed slide id is a mismatch, with a plain message', async () => {
    const studies = await lockedStudies();
    const jpg = sha('examples/pathology/colon_he_cptac_coad.jpg');
    expect(await checkOpenedSlide(studies, { name: 'SL-0009.jpg', sha256: jpg }, SALT)).toEqual({ result: 'match', studies: 1, colourProfile: 'not-applied' });
    const wrong = await checkOpenedSlide(studies, { name: 'C:\\slides\\SL-0009.jpg', sha256: sha('examples/foundation/images/colon_00.png') }, SALT);
    expect(wrong).toEqual({ result: 'mismatch', studies: 1, colourProfile: null });
    expect(openedSlideText(wrong)).toBe(
      'This file is not the slide the locked study was planned on: its SHA-256 differs from the one in the study’s slide list. Check that you opened the right file.',
    );
    // Under another name, a listed SHA-256 still matches; an unlisted file shows nothing.
    expect((await checkOpenedSlide(studies, { name: 'colon_he_cptac_coad.jpg', sha256: jpg }, SALT))?.result).toBe('match');
    expect(await checkOpenedSlide(studies, { name: 'other.jpg', sha256: 'ab'.repeat(32) }, SALT)).toBeNull();
    expect(openedSlideText(null)).toBeNull();
    // A study set aside is not checked.
    expect(await checkOpenedSlide([{ ...studies[0]!, tombstone: { at: ctx.now!, reason: 'x' } }], { name: 'SL-0009.jpg', sha256: 'ab'.repeat(32) }, SALT)).toBeNull();
    expect(slideIdOfFileName('/a/b/SL-0001.svs')).toBe('SL-0001');
  });

  it("gives the plan's colour profile setting for the slide view to use, unless the matching plans disagree (#286)", async () => {
    const s = await study();
    const jpg = sha('examples/pathology/colon_he_cptac_coad.jpg');
    const applied = await lockStudy(await createStudy({ ...plan(), slideDisplay: { colourProfile: 'applied' } }, ctx), s.fingerprint!, ctx);
    const notApplied = await lockStudy(await createStudy(plan(), ctx), s.fingerprint!, ctx);
    const opened = { name: 'SL-0009.jpg', sha256: jpg };
    expect((await checkOpenedSlide([applied], opened, SALT))?.colourProfile).toBe('applied');
    expect(await checkOpenedSlide([applied, notApplied], opened, SALT)).toEqual({ result: 'match', studies: 2, colourProfile: null });
  });
});

describe('the plan holds the slide id rules and the aggregation rule', () => {
  it('pathology needs slideIds; radiology must not have them; both are amendment fields', async () => {
    const p = plan();
    expect(validatePlan({ ...p, slideIds: null })).toContain('slideIds is required for pathology: say whether patient ids are global or per site');
    expect(validatePlan({ ...p, aggregation: { to: 'patient', rule: 'any-positive' } })).toEqual([]);
    expect(validatePlan({ ...p, aggregation: { to: 'block', rule: 'max' } as never })).toContain('aggregation.to must be one of case, patient');
    const r = draftPlan({ ...p, domain: 'radiology' });
    expect(r.slideIds).toBeNull();
    expect(validatePlan({ ...r, thresholds: p.thresholds, slideIds: GLOBAL })).toContain('slideIds is for pathology; set it to null');
    const { changeClassOfPath } = await import('../src/lib/plan/plan');
    expect(changeClassOfPath(['slideIds'])).toBe('amendment');
    expect(changeClassOfPath(['aggregation'])).toBe('amendment');
  });
});

describe('the slide display field (#286)', () => {
  it("pathology says whether the slide's colour profile is applied; radiology has none; changing it is an amendment", async () => {
    const p = plan();
    expect(p.slideDisplay).toEqual({ colourProfile: 'not-applied' });
    expect(validatePlan({ ...p, slideDisplay: { colourProfile: 'applied' } })).toEqual([]);
    expect(validatePlan({ ...p, slideDisplay: null })).toContain(
      "slideDisplay is required for pathology: say whether the slide's colour profile is applied"
    );
    expect(validatePlan({ ...p, slideDisplay: { colourProfile: 'on' } as never })).toContain(
      'slideDisplay.colourProfile must be one of applied, not-applied'
    );
    expect(validatePlan({ ...p, slideDisplay: { colourProfile: 'on' } as never })).toHaveLength(1);
    const r = draftPlan({ ...p, domain: 'radiology' });
    expect(r.slideDisplay).toBeNull();
    expect(validatePlan({ ...r, thresholds: p.thresholds, slideDisplay: { colourProfile: 'applied' } })).toContain(
      'slideDisplay is for pathology; set it to null'
    );
    const { changeClassOfPath } = await import('../src/lib/plan/plan');
    expect(changeClassOfPath(['slideDisplay'])).toBe('amendment');
  });
});

describe('the e2e fixture', () => {
  /** The salt the e2e test gives the profile. */
  const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const E2E_STUDY = 'e2e/fixtures/pathology-locked-study.json';

  it('is the fixture study locked with the e2e salt (regenerate with UPDATE_E2E_FIXTURE=1)', async () => {
    const ids = GLOBAL;
    const p = plan();
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), E2E_SALT, ids),
        reference: await parseSlideReference(picked('reference.csv'), E2E_SALT),
        outputs: [await parseSlideScores(picked('product-a.csv'), E2E_SALT, 'A'), await parseSlideScores(picked('product-b.tsv'), E2E_SALT, 'B')],
      },
      p,
    );
    // e2e/study-review.spec.ts opens the review queue's control on the colon slide (SL-0009, the one real
    // full-size slide), and the queue picks its control from the concordant slides by the lock hash. So the
    // fixture takes the first lock time, minute by minute from 10:00, whose lock hash picks that slide.
    // Any change to the plan's fields moves the hash: regenerating finds the time again.
    // It is locked under an earlier TAMIAS than any release that runs it, so the e2e test opens its
    // results through the "locked with another version" question whatever the app's own version is.
    const colon = sha('examples/pathology/colon_he_cptac_coad.jpg');
    let locked: Study | null = null;
    for (let minute = 0; minute < 120 && !locked; minute++) {
      const at = { ...ctx, actor: 'e2e', appVersion: '0.21.1', now: new Date(Date.parse(ctx.now!) + minute * 60_000).toISOString() };
      const l = await lockStudy(await createStudy(p, { ...at, id: 'study_e2e_pathology_d2' }), s.fingerprint!, at);
      const q = await buildReviewQueue(lockedAnalysis(l, { appVersion: at.appVersion, statsVersion: ctx.statsVersion }), s.units);
      const key = l.versions[0]!.data.slides!.find((x) => x.sha256 === colon)!.slideKey;
      if (q.items.filter((i) => i.kind === 'control').map((i) => i.unitId).join() === key) locked = l;
    }
    expect(locked, 'a lock time whose control is the colon slide').not.toBeNull();
    const json = `${JSON.stringify({ salt: E2E_SALT, study: locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(E2E_STUDY, json);
    expect(readFileSync(E2E_STUDY, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);
  });

  it('the study whose plan applies the colour profile, locked on the example section as tiles with a profile (regenerate with UPDATE_E2E_FIXTURE=1)', async () => {
    // e2e/pathology-locked-slide.spec.ts opens the real example section as a JPEG-tiled TIFF with an embedded
    // colour profile (e2e/fixtures/real-jpeg-slide.ts, e2e/fixtures/icc.ts), named SL-0009. This study's slide
    // list has that file's SHA-256 for SL-0009 in place of the JPEG's, and its plan applies the profile (#286).
    const tiled = createHash('sha256').update(await realJpegTiledSlide({ iccProfile: wideGamutTestProfile() })).digest('hex');
    const colon = sha('examples/pathology/colon_he_cptac_coad.jpg');
    expect(text('slides.csv')).toContain(colon);
    const p: AnalysisPlan = { ...plan(), slideDisplay: { colourProfile: 'applied' } };
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv', text('slides.csv').replace(colon, tiled)), E2E_SALT, GLOBAL),
        reference: await parseSlideReference(picked('reference.csv'), E2E_SALT),
        outputs: [await parseSlideScores(picked('product-a.csv'), E2E_SALT, 'A'), await parseSlideScores(picked('product-b.tsv'), E2E_SALT, 'B')],
      },
      p,
    );
    const at = { ...ctx, actor: 'e2e', appVersion: '0.21.1' };
    const locked = await lockStudy(await createStudy(p, { ...at, id: 'study_e2e_pathology_profile' }), s.fingerprint!, at);
    expect(await checkOpenedSlide([locked], { name: 'SL-0009.tif', sha256: tiled }, E2E_SALT)).toEqual({ result: 'match', studies: 1, colourProfile: 'applied' });
    const json = `${JSON.stringify({ salt: E2E_SALT, study: locked }, null, 2)}\n`;
    const path = 'e2e/fixtures/pathology-locked-study-profile.json';
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(path, json);
    expect(readFileSync(path, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);
  }, 60_000);
});
