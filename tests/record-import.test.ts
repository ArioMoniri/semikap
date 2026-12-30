import { describe, expect, it } from 'vitest';
import { isUsableRecord, planImport, readRecordFile, importSummary, type FileRead } from '../src/lib/benchmark/record-import';
import { parseNdjson, serializeNdjson } from '../src/lib/benchmark/store';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

// Importing tamias.benchmark.v1 records from files (Evaluate › Many models › Import records):
// how desktop users carry results from 0.16.2 across the origin reset. The record shapes below
// are the ones 0.16.2 wrote (its NDJSON store and its "Export JSON" array); the metric values are
// made up, the parsing rules are what is tested.

const RELEASED_LINE =
  '{"schema":"tamias.benchmark.v1","id":"r-2","profileId":"default","datasetName":"hcc_tace_seg","task":"segmentation",' +
  '"model":{"name":"nnU-Net","version":"1","sha256":"' + 'c'.repeat(64) + '","catalogId":"nnunet-liver"},' +
  '"case":{"caseId":"case-002","imageName":"case-002.nii.gz"},' +
  '"runtime":{"provider":"cpu (onnxruntime-node)","inferMs":5000,"totalMs":6000},' +
  '"segmentation":[{"label":1,"dice":0.95,"iou":0.9,"precision":0.95,"recall":0.95,"f1":0.95,"tp":1,"fp":0,"fn":0,"refVoxels":1000,"predVoxels":1100,"volumeDiffMl":100,"volumetricSimilarity":0.95,"hd95Mm":3,"assdMm":1,"nsd2Mm":0.8,"nsd5Mm":0.9}],' +
  '"postprocess":["lcc"],"tumourInclusion":0.97,' +
  '"env":{"provider":"cpu","appVersion":"headless-runner","runner":"headless","cpuCores":4},' +
  '"createdAt":"2026-09-01T00:00:00.000Z","appVersion":"0.16.2"}';

function rec(id: string, model: string, caseId: string, dice: number, extra: Partial<BenchmarkRecord> = {}): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id,
    profileId: 'old-profile',
    datasetName: 'site-a',
    task: 'segmentation',
    model: { name: model, version: '1', sha256: model },
    case: { caseId, imageName: `${caseId}.nii.gz` },
    runtime: { provider: 'wasm', inferMs: 900, totalMs: 1000 },
    segmentation: [{ label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 1, assdMm: 0 }],
    createdAt: '2026-09-01T00:00:00.000Z',
    appVersion: '0.16.2',
    ...extra,
  };
}

const line = (r: BenchmarkRecord) => JSON.stringify(r);

describe('readRecordFile', () => {
  it('reads NDJSON as 0.16.2 stored it: one record per line, blank lines, CRLF and a byte-order mark', () => {
    const text = '﻿' + [RELEASED_LINE, '', line(rec('a', 'A', 'c1', 0.9)), '   ', line(rec('b', 'B', 'c1', 0.8))].join('\r\n') + '\r\n';
    const f = readRecordFile(text);
    expect(f.records.map((r) => r.id)).toEqual(['r-2', 'a', 'b']);
    expect(f.records[0]).toEqual(JSON.parse(RELEASED_LINE));
    expect(f).toMatchObject({ malformed: [], newerSchema: 0, notRecords: 0 });
    expect(f.unreadable).toBeUndefined();
  });

  it('reads the JSON array 0.16.2 "Export JSON" wrote (pretty-printed)', () => {
    const recs = [rec('a', 'A', 'c1', 0.9), rec('b', 'B', 'c1', 0.8)];
    const f = readRecordFile(JSON.stringify(recs, null, 2));
    expect(f.records).toEqual(recs);
    expect(f.malformed).toEqual([]);
  });

  it('skips a line that is not JSON (a write cut short) and keeps the others, with its line number', () => {
    const good = line(rec('a', 'A', 'c1', 0.9));
    const text = [good, good.slice(0, 40), line(rec('b', 'B', 'c1', 0.8)), '{"schema":'].join('\n');
    const f = readRecordFile(text);
    expect(f.records.map((r) => r.id)).toEqual(['a', 'b']);
    expect(f.malformed).toEqual([2, 4]);
  });

  it('counts records of a newer schema version apart from things that are not records', () => {
    const v2 = { ...rec('n', 'A', 'c1', 0.9), schema: 'tamias.benchmark.v2' };
    const other = { schema: 'tamias.monitoring.v1', id: 'm1' };
    const noModel = { ...rec('x', 'A', 'c1', 0.9), model: undefined };
    const noCase = { ...rec('y', 'A', 'c1', 0.9), case: { imageName: 'z' } };
    const noRuntime = { ...rec('w', 'A', 'c1', 0.9), runtime: null };
    const badSeg = { ...rec('v', 'A', 'c1', 0.9), segmentation: { label: 1 } };
    const text = [v2, other, noModel, noCase, noRuntime, badSeg, 42, 'null', rec('ok', 'A', 'c1', 0.9)].map((o) => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n');
    const f = readRecordFile(text);
    expect(f.records.map((r) => r.id)).toEqual(['ok']);
    expect(f.newerSchema).toBe(1);
    expect(f.notRecords).toBe(7);
    expect(f.malformed).toEqual([]);
  });

  it('an empty file and a broken JSON array are unreadable as a whole', () => {
    expect(readRecordFile('').unreadable).toBe('empty');
    expect(readRecordFile(' \n\r\n ').unreadable).toBe('empty');
    expect(readRecordFile('[{"schema":"tamias.benchmark.v1",').unreadable).toBe('not-json');
    // A spreadsheet picked by mistake: every line fails, so nothing is a record.
    const csv = readRecordFile('caseId,model,dice\nc1,A,0.9\n');
    expect(csv.records).toEqual([]);
    expect(csv.unreadable).toBe('not-json');
  });

  it('values the store wrote as null (NaN in memory) read as they were stored', () => {
    const r = rec('a', 'A', 'c1', 0.9);
    r.segmentation![0]!.hd95Mm = NaN;
    const stored = serializeNdjson([r]);
    expect(readRecordFile(stored).records).toEqual(parseNdjson(stored));
  });
});

describe('planImport', () => {
  const read = (...rs: BenchmarkRecord[]): FileRead => readRecordFile(rs.map(line).join('\n'));
  let n = 0;
  const ids = () => `imp${++n}`;

  it('stamps the current profile on every record and one import id per file (kept when a record has one)', () => {
    n = 0;
    const plan = planImport([], [read(rec('a', 'A', 'c1', 0.9), rec('b', 'B', 'c1', 0.8, { importId: 'kept' })), read(rec('c', 'A', 'c2', 0.7))], {
      profileId: 'me',
      newImportId: ids,
    });
    expect(plan.added.map((r) => [r.id, r.profileId, r.importId])).toEqual([
      ['a', 'me', 'imp1'],
      ['b', 'me', 'kept'],
      ['c', 'me', 'imp2'],
    ]);
    expect(plan.files.map((f) => f.added)).toEqual([2, 1]);
  });

  it('skips a record already stored (whatever its profile, import id or "~n" id), and one repeated across files', () => {
    const stored = { ...rec('a', 'A', 'c1', 0.9), profileId: 'me', importId: 'first', id: 'a~2' };
    const again = rec('a', 'A', 'c1', 0.9);
    const plan = planImport([stored], [read(again, rec('b', 'B', 'c1', 0.8)), read(rec('b', 'B', 'c1', 0.8))], { profileId: 'me', newImportId: ids });
    expect(plan.added.map((r) => r.id)).toEqual(['b']);
    expect(plan.files.map((f) => [f.added, f.duplicates])).toEqual([
      [1, 1],
      [0, 1],
    ]);
  });

  it('a different result under an id already used is kept, with the id made unique as the store makes it', () => {
    const stored = { ...rec('a', 'A', 'c1', 0.9), profileId: 'me' };
    const clash = rec('a', 'A', 'c1', 0.5);
    const plan = planImport([stored], [read(clash, rec('a', 'A', 'c2', 0.6))], { profileId: 'me', newImportId: ids });
    expect(plan.added.map((r) => r.id)).toEqual(['a~2', 'a~3']);
    // What the store reads back after the append gives the same ids.
    const roundTrip = parseNdjson(serializeNdjson([stored, ...plan.added.map((r) => ({ ...r, id: 'a' }))]));
    expect(roundTrip.slice(1).map((r) => r.id)).toEqual(plan.added.map((r) => r.id));
  });

  it('duplicate detection does not depend on the order of keys in the file', () => {
    const r = rec('a', 'A', 'c1', 0.9);
    const reordered = Object.fromEntries(Object.entries(r).reverse());
    const plan = planImport([{ ...r, profileId: 'me' }], [readRecordFile(JSON.stringify(reordered))], { profileId: 'me', newImportId: ids });
    expect(plan.added).toEqual([]);
    expect(plan.files[0]!.duplicates).toBe(1);
  });

  it('a file of records without an import id gets its own, even after a record that has one', () => {
    n = 0;
    const plan = planImport([], [read(rec('b', 'B', 'c1', 0.8, { importId: 'kept' }), rec('a', 'A', 'c1', 0.9))], { profileId: 'me', newImportId: ids });
    expect(plan.added.map((r) => r.importId)).toEqual(['kept', 'imp1']);
  });

  it('carries each file’s problems into its outcome', () => {
    const bad = readRecordFile([line(rec('a', 'A', 'c1', 0.9)), '{oops', JSON.stringify({ ...rec('n', 'A', 'c1', 0.9), schema: 'tamias.benchmark.v3' })].join('\n'));
    const plan = planImport([], [bad, readRecordFile('')], { profileId: 'me', newImportId: ids });
    expect(plan.files[0]).toMatchObject({ added: 1, duplicates: 0, malformed: [2], newerSchema: 1, notRecords: 0 });
    expect(plan.files[1]).toMatchObject({ added: 0, unreadable: 'empty' });
  });
});

describe('importSummary', () => {
  it('says what was added and what was skipped, per file, in plain words and without file names', () => {
    const ids = () => 'x';
    const files = [
      readRecordFile([line(rec('a', 'A', 'c1', 0.9)), line(rec('b', 'B', 'c1', 0.8)), '{oops'].join('\n')),
      readRecordFile(line(rec('a', 'A', 'c1', 0.9))),
      readRecordFile(JSON.stringify({ ...rec('n', 'A', 'c1', 0.9), schema: 'tamias.benchmark.v2' })),
      readRecordFile('caseId,model\n'),
    ];
    const s = importSummary(planImport([], files, { profileId: 'me', newImportId: ids }));
    expect(s.headline).toBe('Added 2 results from 4 files.');
    expect(s.details).toEqual([
      'File 1: added 2; 1 line could not be read (line 3).',
      'File 2: nothing new (1 already here).',
      'File 3: nothing added; 1 result was written by a newer version of TAMIAS. Update TAMIAS to read it.',
      'File 4: not a results file (no tamias.benchmark.v1 records).',
    ]);
    // One clean file, some of it already here: no stray detail line.
    const clean = importSummary(
      planImport([{ ...rec('a', 'A', 'c1', 0.9), profileId: 'me' }], [readRecordFile([line(rec('a', 'A', 'c1', 0.9)), line(rec('b', 'B', 'c1', 0.8))].join('\n'))], { profileId: 'me', newImportId: ids })
    );
    expect(clean).toEqual({ headline: 'Added 1 result.', details: ['1 already here.'] });
    const one = importSummary(planImport([], [files[0]!], { profileId: 'me', newImportId: ids }));
    expect(one.headline).toBe('Added 2 results.');
    expect(one.details).toEqual(['1 line could not be read (line 3).']);
  });

  it('lists at most five line numbers', () => {
    const text = ['{', '{', '{', '{', '{', '{', '{', line(rec('a', 'A', 'c1', 0.9))].join('\n');
    const s = importSummary(planImport([], [readRecordFile(text)], { profileId: 'me', newImportId: () => 'x' }));
    expect(s.details).toEqual(['7 lines could not be read (lines 1, 2, 3, 4, 5 and 2 more).']);
  });
});

describe('fields the page reads are checked on import', () => {
  const base = rec('a', 'A', 'c1', 0.9);
  const segOf = (extra: Record<string, unknown>) => [{ ...base.segmentation![0]!, ...extra }];
  const bad: [string, Record<string, unknown>][] = [
    ['a segmentation entry that is null', { segmentation: [null] }],
    ['a segmentation label that is text', { segmentation: segOf({ label: '1' }) }],
    ['a segmentation label that is not finite', { segmentation: segOf({ label: null }) }],
    ['a score that is text', { segmentation: segOf({ dice: '0.5' }) }],
    ['label names that are not text', { labelNames: { 1: 5 } }],
    ['label names that are not an object', { labelNames: ['liver'] }],
    ['a label mapping without rows', { labelMapping: {} }],
    ['a label mapping row that is null', { labelMapping: { list: 'x', rows: [null], leftOut: [] } }],
    ['post-processing as text', { postprocess: 'lcc' }],
    ['post-processing steps that are not text', { postprocess: [1] }],
    ['case attributes that are not an object', { case: { caseId: 'c1', imageName: 'c1', meta: 'x' } }],
    ['lesions that are not an object', { lesions: 'x' }],
    ['lesion components that are not a list', { lesions: { minVolumeMl: 0.5, refLesions: 1, tp: 1, fn: 0, fpComponents: 0, refComponents: 'x' } }],
    ['a lesion count that is text', { lesions: { minVolumeMl: 0.5, refLesions: '1', tp: 1, fn: 0, fpComponents: 0 } }],
    ['a tumour share that is text', { tumourInclusion: '0.5' }],
    ['a run time that is text', { runtime: { provider: 'cpu', inferMs: '5' } }],
    ['a model hash that is not text', { model: { name: 'A', version: '1', sha256: 5 } }],
    ['label groups that are not text', { labelGroups: 5 }],
    ['an environment that is not an object', { env: 'x' }],
    ['a count of voxels with no value that is text (#218)', { noValueVoxels: 'x' }],
  ];
  for (const [what, extra] of bad)
    it(`refuses ${what}`, () => {
      const v = { ...base, ...extra };
      expect(isUsableRecord(v)).toBe(false);
      const f = readRecordFile(JSON.stringify(v));
      expect(f.records).toHaveLength(0);
      expect(f.notRecords).toBe(1);
    });

  it('takes the records 0.16.2 wrote, NaN stored as null included', () => {
    expect(isUsableRecord(JSON.parse(RELEASED_LINE))).toBe(true);
    expect(isUsableRecord({ ...base, segmentation: segOf({ hd95Mm: null, assdMm: null }) })).toBe(true);
    expect(isUsableRecord({ ...base, segmentation: segOf({ hd95Mm: NaN }) })).toBe(true);
    expect(isUsableRecord({ ...base, labelMapping: { list: 'x', rows: [{ label: 'liver', from: ['1'], value: 1 }], leftOut: [] } })).toBe(true);
    expect(isUsableRecord({ ...base, case: { caseId: 'c1', imageName: 'c1', meta: { sliceThicknessMm: 1, sex: 'F' } } })).toBe(true);
    expect(isUsableRecord({ ...base, noValueVoxels: 701_064 })).toBe(true);
  });
});
