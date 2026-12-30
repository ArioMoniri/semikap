/**
 * Study import (#258, slice D1): cases, reference and product outputs.
 *
 * Fixtures: e2e/fixtures/study-import/, a small realistic table with
 * made-up pseudonymous ids (24 CT exams of 18 patients at two sites), two
 * products' outputs (one CSV, one Excel file) and box rows on axial slices
 * of the shipped real chest CT (256 × 196 pixels). No patient data.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  contentSha256,
  joinStudy,
  parseBoxes,
  parseCases,
  parseOutput,
  parseReference,
  studyDataFiles,
  tableContent,
  type StudyInput,
} from '../src/lib/study/import';
import { parseDelimited } from '../src/lib/stats/table-import';
import { pseudonym } from '../src/lib/benchmark/export-privacy';

const SALT = 'a'.repeat(64);
const DIR = 'e2e/fixtures/study-import';
const file = (name: string) => new Uint8Array(readFileSync(`${DIR}/${name}`));
const text = (s: string) => new TextEncoder().encode(s);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function fixtureStudy(): Promise<StudyInput> {
  const cases = await parseCases('cases.csv', file('cases.csv'), SALT);
  const reference = await parseReference('reference.tsv', file('reference.tsv'), SALT);
  const a = await parseOutput('product-a.csv', file('product-a.csv'), SALT, { name: 'Product A' });
  const boxes = await parseBoxes('product-a-boxes.csv', file('product-a-boxes.csv'), SALT, { name: 'Product A' }, 'output-boxes');
  const b = await parseOutput('product-b.xlsx', file('product-b.xlsx'), SALT, { name: 'Product B', version: '1.0' });
  return { cases, reference, products: [{ output: a, boxes }, { output: b }] };
}

describe('file hashes (strict review T1)', () => {
  const base = 'exam,score,site\nEX-2,0.10,Zu\u0308rich\nEX-1,1e-1,\u{1D538}-ward\nEX-1,0.1,\uFF21-ward\nEX-3,NA,ICU\n';

  it('pins the content hash against an independent Python computation', async () => {
    // Reference: python3 tools snippet below (json.dumps with sort_keys, separators=(",", ":"),
    // ensure_ascii=False; rows sorted by their JSON text; NFC strings; hashlib.sha256):
    //   rows = [{"exam":"EX-2","score":0.1,"site":nfc("Zürich")}, {"exam":"EX-1","score":0.1,"site":"𝔸-ward"},
    //           {"exam":"EX-1","score":0.1,"site":"Ａ-ward"}, {"exam":"EX-3","score":None,"site":"ICU"}]
    //   rows.sort(key=dump); hashlib.sha256(dump({"schema":"tamias.table-content.v1","rows":rows}).encode()).hexdigest()
    // The two "-ward" rows sort by code point (U+FF21 before U+1D538), as Python's sorted() does, not by UTF-16 unit.
    expect(await contentSha256(tableContent(parseDelimited(base)))).toBe('bb72c109a2076bedeb6069be538f76ed4a8650ca23802e30a315864afcd035e6');
  });

  it('keeps the content hash across row order, CRLF, a BOM, NFD and number spelling; the bytes hash changes', async () => {
    const variants = [
      base,
      '\uFEFF' + base.replace(/\n/g, '\r\n'),
      'exam,score,site\nEX-3,,ICU\nEX-1,0.1,\uFF21-ward\nEX-1,0.100,\u{1D538}-ward\nEX-2,1.0e-1,Z\u00fcrich\n',
    ];
    const hashes = await Promise.all(
      variants.map(async (v) => {
        const r = await parseOutput('o.csv', text(v), SALT, { name: 'P' }).catch(() => null);
        return { bytes: sha(text(v)), content: await contentSha256(tableContent(parseDelimited(v))), r };
      }),
    );
    expect(new Set(hashes.map((h) => h.content)).size).toBe(1);
    expect(new Set(hashes.map((h) => h.bytes)).size).toBe(3);
  });

  it('records the raw-bytes hash as sha256sum gives it, and the same content hash for CSV and TSV', async () => {
    const csv = await parseCases('cases.csv', file('cases.csv'), SALT);
    expect(csv.hash).toMatchObject({ role: 'cases', bytesSha256: sha(file('cases.csv')) });
    const tsv = await parseCases('cases.tsv', text(new TextDecoder().decode(file('cases.csv')).replace(/,/g, '\t')), SALT);
    expect(tsv.hash.contentSha256).toBe(csv.hash.contentSha256);
    expect(tsv.hash.bytesSha256).not.toBe(csv.hash.bytesSha256);
  });

  it('keeps an id with a leading zero apart from the number ("0012" is not 12)', async () => {
    const a = await contentSha256(tableContent(parseDelimited('exam\n0012\n')));
    const b = await contentSha256(tableContent(parseDelimited('exam\n12\n')));
    expect(a).not.toBe(b);
  });

  it('lists the files for the data fingerprint in a fixed order, whatever order they were picked in', async () => {
    const s = await fixtureStudy();
    const files = studyDataFiles(s);
    expect(files.map((f) => [f.role, f.product ?? ''])).toEqual([
      ['cases', ''],
      ['output', 'Product A'],
      ['output', 'Product B'],
      ['output-boxes', 'Product A'],
      ['reference', ''],
    ]);
    expect(studyDataFiles({ ...s, products: [...s.products].reverse() })).toEqual(files);
    for (const f of files) {
      expect(f.bytesSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('identifier scan and pseudonyms (strict review T11)', () => {
  it('refuses columns named like identifiers, and strata whose values are dates or free text', async () => {
    const csv = [
      'exam_id,patient_id,patient_name,date_of_birth,site,exam_date,notes_field,MRN',
      'EX-1,PT-1,Doe,1961-04-02,site-a,2024-03-04,seen in clinic after a fall at home,1234567',
      'EX-2,PT-2,Roe,1958-11-30,site-b,2024-03-05,ok,7654321',
    ].join('\n');
    const c = await parseCases('c.csv', text(csv), SALT);
    expect(c.refused.map((r) => [r.column, r.reason, r.kind])).toEqual([
      [3, 'identifier-name', undefined],
      [4, 'identifier-name', undefined],
      [6, 'identifier-values', 'date'],
      [7, 'free-text', undefined],
      [8, 'identifier-name', undefined],
    ]);
    expect(c.strata).toEqual(['site']);
    const kept = JSON.stringify([...c.cases.values()]);
    for (const raw of ['Doe', '1961', '2024-03-04', 'clinic', '1234567', 'EX-1', 'PT-1']) expect(kept).not.toContain(raw);
  });

  it('warns when an exam id looks like an NHS number, and replaces it by a pseudonym', async () => {
    const c = await parseCases('c.csv', text('exam_id,site\n943 476 5919,site-a\nEX-2,site-b\n'), SALT);
    expect(c.idWarnings).toEqual([{ column: 'exam', kind: 'nhs', count: 1 }]);
    const keys = [...c.cases.keys()];
    expect(keys.every((k) => /^case-[0-9a-f]{16}$/.test(k))).toBe(true);
    expect(JSON.stringify([...c.cases.values()])).not.toContain('943');
  });

  it('uses the profile salt: same id, same key; another salt, another key; NFC and NFD ids are one exam', async () => {
    const one = await parseCases('c.csv', text('exam\nJos\u00e9-1\n'), SALT);
    const nfd = await parseCases('c.csv', text('exam\nJose\u0301-1\n'), SALT);
    const other = await parseCases('c.csv', text('exam\nJos\u00e9-1\n'), 'b'.repeat(64));
    expect([...nfd.cases.keys()]).toEqual([...one.cases.keys()]);
    expect([...other.cases.keys()]).not.toEqual([...one.cases.keys()]);
  });

  it('treats each exam as its own patient when there is no patient column, and says so', async () => {
    const c = await parseCases('c.csv', text('exam\nEX-1\nEX-2\n'), SALT);
    expect(c.noPatientColumn).toBe(true);
    expect(new Set([...c.cases.values()].map((x) => x.clusterKey)).size).toBe(2);
  });
});

describe('the same-exams report', () => {
  it('joins the fixture study: no output counted, ids outside the case list listed, nothing dropped', async () => {
    const { report, units } = joinStudy(await fixtureStudy());
    expect(report.exams).toBe(24);
    expect(report.patients).toBe(18);
    expect(report.reference).toEqual({ positive: 8, negative: 15, notKnown: 1, missing: 0 });
    expect(report.products).toEqual([
      { product: 'Product A', version: '2.4.1', noOutput: 2 },
      { product: 'Product B', version: '1.0', noOutput: 0 },
    ]);
    expect(report.sameExams).toBe(22);
    expect(report.sameExamsWithReference).toBe(21);
    const b = report.files.find((f) => f.role === 'output' && f.product === 'Product B')!;
    expect(b.notInCaseList).toEqual([26]);
    expect(report.blocking).toEqual([]);
    expect(report.idWarnings).toEqual([]);
    // Every exam is a unit; a missing output is a null score, never a dropped exam.
    expect(units).toHaveLength(24);
    expect(units.filter((u) => u.scores['Product A'] === null)).toHaveLength(2);
    expect(units[0]).toMatchObject({ level: 'exam', strata: expect.objectContaining({ site: expect.any(String), careSetting: expect.any(String) }) });
    const raw = JSON.stringify({ report, units });
    for (const id of ['EX-01000', 'PT-001', 'EX-09999', 'slice-18']) expect(raw).not.toContain(id);
  });

  it('reads the Excel product with the shared .xlsx reader: calls and scores per exam', async () => {
    const b = await parseOutput('product-b.xlsx', file('product-b.xlsx'), SALT, { name: 'Product B' });
    expect(b.rows).toBe(25);
    expect([...b.outputs.values()].every((o) => o.score !== null && o.call !== null)).toBe(true);
  });

  it('refuses every row of a duplicated exam id, counts the exam as no output and blocks the lock', async () => {
    const cases = await parseCases('c.csv', text('exam,patient\nEX-1,P1\nEX-2,P1\nEX-3,P2\n'), SALT);
    const reference = await parseReference('r.csv', text('exam,label\nEX-1,1\nEX-2,0\nEX-3,0\n'), SALT);
    const out = await parseOutput('o.csv', text('exam,score\nEX-1,0.9\nEX-2,0.2\nEX-2,0.3\nEX-4,0.5\n'), SALT, { name: 'P' });
    const { report, units } = joinStudy({ cases, reference, products: [{ output: out }] });
    expect(out.issues.duplicates).toEqual({ exams: 1, rows: [3, 4] });
    expect(report.products[0]!.noOutput).toBe(2);
    expect(report.files.find((f) => f.role === 'output')!.notInCaseList).toEqual([5]);
    expect(report.blocking).toEqual(['Outputs of P: 1 exam ids appear on more than one row (rows 3, 4).']);
    expect(units.map((u) => u.scores['P'])).toContain(0.9);
  });

  it('uses a call as the unit score when a product gives calls only, and keeps an indeterminate reference as not known', async () => {
    const cases = await parseCases('c.csv', text('exam\nEX-1\nEX-2\n'), SALT);
    const reference = await parseReference('r.csv', text('exam,reference\nEX-1,positive\nEX-2,indeterminate\n'), SALT);
    const out = await parseOutput('o.csv', text('exam,call\nEX-1,positive\nEX-2,negative\n'), SALT, { name: 'P' });
    const { units } = joinStudy({ cases, reference, products: [{ output: out }] });
    const byRef = new Map(units.map((u) => [u.reference.positive, u.scores['P']]));
    expect(byRef.get(true)).toBe(1);
    expect(byRef.get(null)).toBe(0);
  });

  it('refuses a version column with two versions, and two products with one name', async () => {
    await expect(parseOutput('o.csv', text('exam,score,version\nEX-1,0.1,1.0\nEX-2,0.2,1.1\n'), SALT, { name: 'P' })).rejects.toThrow(
      'Import one file per product version.',
    );
    const s = await fixtureStudy();
    expect(() => joinStudy({ ...s, products: [s.products[0]!, s.products[0]!] })).toThrow('Two products have the same name.');
  });

  it('names the file by its role and lists accepted columns when the exam column is missing', async () => {
    await expect(parseReference('Smith_John.csv', text('patient,label\nX,1\n'), SALT)).rejects.toThrow(/^Reference: no exam id column\. Name it one of: exam id/);
    await expect(parseReference('Smith_John.xls', text('x'), SALT)).rejects.not.toThrow(/Smith/);
  });
});

describe('box files in the decision-3 frame', () => {
  it('refuses a box file with no frame declaration, with the line to add', async () => {
    const csv = 'exam_id,image,image_width,image_height,x,y,w,h\nEX-1,s1,256,196,1,2,3,4\n';
    await expect(parseBoxes('b.csv', text(csv), SALT, { name: 'P' }, 'output-boxes')).rejects.toThrow(
      'Boxes of P: no coordinate frame declared. Declare the frame. In a CSV, make the first line "# frame units=px order=xywh"',
    );
    await expect(parseBoxes('b.json', text('[{"exam":"EX-1"}]'), SALT, { name: 'P' }, 'output-boxes')).rejects.toThrow('no coordinate frame declared');
  });

  it('gives the same corners from px x,y,w,h, px corners and normalised units with the image size', async () => {
    const box = async (s: string, n = 'b.csv') => {
      const b = await parseBoxes(n, text(s), SALT, { name: 'P' }, 'output-boxes');
      return [...b.findings.values()][0]![0]!.finding;
    };
    const xywh = await box('# frame units=px order=xywh\nexam,image,image_width,image_height,x,y,w,h,score\nEX-1,s1,256,196,64,49,32,24.5,0.7\n');
    const xyxy = await box('# frame units=px order=xyxy\nexam,image,image_width,image_height,x0,y0,x1,y1,score\nEX-1,s1,256,196,64,49,96,73.5,0.7\n');
    const norm = await box('# frame units=normalized order=xyxy\nexam,image,image_width,image_height,x0,y0,x1,y1,score\nEX-1,s1,256,196,0.25,0.25,0.375,0.375,0.7\n');
    const json = await box(
      JSON.stringify({ frame: { units: 'px', order: 'xywh' }, boxes: [{ exam: 'EX-1', image: 's1', image_width: 256, image_height: 196, x: 64, y: 49, w: 32, h: 24.5, score: 0.7 }] }),
      'b.json',
    );
    for (const f of [xywh, xyxy, norm, json]) {
      expect(f.shape).toEqual({ kind: 'box2d', x0: 64, y0: 49, x1: 96, y1: 73.5 });
      expect(f.image).toMatchObject({ kind: 'image-file', dims: [256, 196] });
      expect(f.score).toBe(0.7);
    }
    expect(xywh.image).toEqual(json.image);
  });

  it('counts a zero-size box, a normalised box without the image size and a box with no image as unreadable rows', async () => {
    const b = await parseBoxes(
      'b.csv',
      text('# frame units=normalized order=xywh\nexam,image,image_width,image_height,x,y,w,h\nEX-1,s1,256,196,0.1,0.1,0,0.2\nEX-1,s1,,,0.1,0.1,0.2,0.2\nEX-2,,,,0.1,0.1,0.2,0.2\n'),
      SALT,
      { name: 'P' },
      'output-boxes',
    );
    expect(b.issues.unreadable).toEqual([3, 4, 5]);
  });

  it('attaches the fixture boxes to their exams as shared findings, with no box count in the report', async () => {
    const s = await fixtureStudy();
    const { units, report } = joinStudy(s);
    const withBoxes = units.filter((u) => u.findings?.['Product A']?.length);
    expect(withBoxes.length).toBeGreaterThan(0);
    expect(withBoxes[0]!.findings!['Product A']![0]).toMatchObject({ product: 'Product A', version: '', source: { format: 'tamias-csv' } });
    const boxFile = report.files.find((f) => f.role === 'output-boxes')!;
    expect(Object.keys(boxFile).sort()).toEqual(['blankIds', 'duplicates', 'geometry', 'notInCaseList', 'product', 'refused', 'role', 'unreadable']);
    expect(boxFile.geometry).toEqual([]);
  });
});

describe('box files through the geometry importers (slice G1)', () => {
  const geo = (n: string) => new Uint8Array(readFileSync(`tests/fixtures/geometry/${n}`));

  it('reads a COCO file: exams from the images, file names kept only as pseudonyms', async () => {
    const b = await parseBoxes('coco-chest-ct.json', geo('coco-chest-ct.json'), SALT, { name: 'P' }, 'reference-boxes');
    expect(b.format).toBe('coco');
    expect(b.frame).toBeUndefined();
    expect(b.geometry).toEqual([]);
    expect([...b.findings.keys()].sort()).toEqual((await Promise.all(['EX-01000', 'EX-01021', 'EX-01042'].map((e) => pseudonym(SALT, 'case', e)))).sort());
    expect(b.findings.get(await pseudonym(SALT, 'case', 'EX-01000'))).toHaveLength(4);
    expect(JSON.stringify([...b.findings.values()])).not.toContain('chest_ct');
    expect(b.hash.bytesSha256).toBe(sha(geo('coco-chest-ct.json')));
  });

  it('reads a GeoJSON file that names its exam and image next to "features"', async () => {
    const fc = JSON.parse(new TextDecoder().decode(geo('geojson-colon.geojson'))) as Record<string, unknown>;
    const named = text(JSON.stringify({ ...fc, exam_id: 'EX-01000', image: 'colon', image_width: 2560, image_height: 1024 }));
    const b = await parseBoxes('regions.geojson', named, SALT, { name: 'P' }, 'output-boxes');
    expect(b.format).toBe('geojson');
    expect(b.findings.get(await pseudonym(SALT, 'case', 'EX-01000'))!.length).toBeGreaterThan(20);
    await expect(parseBoxes('regions.geojson', geo('geojson-colon.geojson'), SALT, { name: 'P' }, 'output-boxes')).rejects.toThrow(
      'Boxes of P, field "image_width": the file does not say which image it is drawn on, or its size.',
    );
  });

  it('puts decision 3’s messages in the report: errors block the lock, warnings do not', async () => {
    const cases = await parseCases('cases.csv', text('exam_id\nEX-01000\nEX-01021\n'), SALT);
    const reference = await parseReference('reference.csv', text('exam_id,label\nEX-01000,1\nEX-01021,0\n'), SALT);
    const output = await parseOutput('o.csv', text('exam_id,score\nEX-01000,0.9\nEX-01021,0.1\n'), SALT, { name: 'P' });
    const referenceBoxes = await parseBoxes('e04.csv', geo('errors/e04-outside-image.csv'), SALT, { name: 'P' }, 'reference-boxes');
    expect(referenceBoxes.issues.unreadable).toEqual([5]);
    const { report } = joinStudy({ cases, reference, products: [{ output }], referenceBoxes });
    expect(report.blocking).toEqual(['Reference boxes, row 5: the box lies outside the image (4 px beyond its 256 × 196 pixels). Check the image size and the frame (px or normalized, xyxy or xywh).']);
    expect(report.warnings).toEqual(['Reference boxes, row 4: the box lies up to 0.5 px outside the image; it was clipped to the image. Counted; nothing was dropped.']);
  });

  it('refuses a whole file with the geometry message: mixed scored and unscored boxes', async () => {
    await expect(parseBoxes('m.json', geo('errors/e06-mixed-scores.json'), SALT, { name: 'P' }, 'output-boxes')).rejects.toThrow(
      /^Boxes of P: mixed scored and unscored boxes: 1 of 3 have no score \(boxes 2\)\./,
    );
  });
});
