/**
 * "Label a folder" (#133), the parts without a model: which files of a folder
 * are read and what is written for each, which models offer the action, the
 * time-left line, the record (`prelabel.json`) and the zip written case by case.
 *
 * The names and numbers here are MADE UP (hand-checked, no image needed); the
 * runs on the real example CTs are in tests/prelabel-run.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { canLabelFolder, isPrelabelImage, outputNames, planOutput, prelabelCases, skippedOutputs } from '../src/lib/prelabel/cases';
import { msLeft, timeLeftText } from '../src/lib/prelabel/eta';
import { buildPrelabelRecord, prelabelJson, PRELABEL_SCHEMA } from '../src/lib/prelabel/report';
import { folderSink, outputFolderState, writeProblem, ZipSink, type WritableDirectory } from '../src/lib/prelabel/sinks';
import { mappingForRun } from '../src/lib/prelabel/run';
import { namedRows, suggestMapping } from '../src/lib/labels/mapping';
import { readZip } from '../src/lib/export/zip';
import type { LabelList } from '../src/lib/labels/lists';

describe('the cases of a folder', () => {
  it('reads NIfTI images only, and never the files a run writes', () => {
    expect(isPrelabelImage('a.nii.gz')).toBe(true);
    expect(isPrelabelImage('B.NII')).toBe(true);
    for (const n of ['a.seg.nii.gz', 'a.seg.labels.json', 'prelabel.json', 'notes.txt', 'a.dcm', '.hidden.nii.gz', 'a.nrrd']) {
      expect(isPrelabelImage(n), n).toBe(false);
    }
  });

  it('sorts by name with numbers in order and gives each image its own mask name', () => {
    const cases = prelabelCases(['case10.nii.gz', 'case2.nii.gz', 'case2.seg.nii.gz', 'prelabel.json', 'a.nii', 'a.nii.gz', 'x:y.nii']);
    expect(cases.map((c) => c.imageName)).toEqual(['a.nii', 'a.nii.gz', 'case2.nii.gz', 'case10.nii.gz', 'x:y.nii']);
    expect(cases.map((c) => c.maskName)).toEqual(['a.seg.nii.gz', 'a-2.seg.nii.gz', 'case2.seg.nii.gz', 'case10.seg.nii.gz', 'x_y.seg.nii.gz']);
    expect(cases[1]!.labelsName).toBe('a-2.seg.labels.json');
    expect(outputNames(cases.slice(0, 1))).toEqual(['a.seg.nii.gz', 'a.seg.labels.json', 'prelabel.json']);
  });
});

describe('which models offer "Label a folder" (criterion 1)', () => {
  const entry = {};
  it('a radiology segmentation model of the Library', () => {
    expect(canLabelFolder({ family: 'task', kind: 'segmentation', viewer: 'radiology', entry })).toBe(true);
  });
  it.each([
    ['classification', { family: 'task', kind: 'classification', viewer: 'radiology', entry }],
    ['detection', { family: 'task', kind: 'detection', viewer: 'radiology', entry }],
    ['an encoder', { family: 'foundation', kind: 'encoder', viewer: 'radiology' }],
    ['a pathology segmentation model', { family: 'task', kind: 'segmentation', viewer: 'pathology' }],
  ])('not %s', (_, m) => {
    expect(canLabelFolder(m)).toBe(false);
  });
});

describe('time left (criterion 7)', () => {
  it('says nothing before the first case is finished, or when nothing is left', () => {
    expect(timeLeftText([], 3)).toBe('');
    expect(timeLeftText([60_000], 0)).toBe('');
  });
  it('after one case: its time times the cases left', () => {
    expect(msLeft([60_000], 4)).toBe(240_000);
    expect(timeLeftText([60_000], 4)).toBe('about 4 min left');
    expect(timeLeftText([10_000], 2)).toBe('under a minute left');
    expect(timeLeftText([3_600_000], 2)).toBe('about 2 h left');
    expect(timeLeftText([4_200_000], 2)).toBe('about 2 h 20 min left');
  });
  it('the last three cases weigh twice as much as the run as a whole', () => {
    // Recent mean 30 s, whole-run mean (120 + 30 + 30 + 30) / 4 = 52.5 s: (2 × 30 + 52.5) / 3 = 37.5 s a case.
    expect(msLeft([120_000, 30_000, 30_000, 30_000], 8)).toBe(300_000);
  });
  it('never says a negative or absurd time', () => {
    expect(timeLeftText([-5, NaN], 3)).toBe('');
    expect(timeLeftText([1e9], 1000)).toBe('more than a day left');
  });
});

/** A two-label list, as `addList` would make it (made up). */
const list = {
  id: 'll-test',
  schema: {
    name: 'Test list',
    labels: [
      { value: 1, name: 'Liver', color: '#ff0000' },
      { value: 2, name: 'Spleen', color: '#00ff00' },
    ],
  },
} as unknown as LabelList;

describe('prelabel.json (criterion 6)', () => {
  const cases = prelabelCases(['b.nii.gz', 'a.nii.gz', 'c.nii.gz']);
  const record = buildPrelabelRecord({
    appVersion: '9.9.9',
    model: { name: 'M', version: '1', sha256: 'f'.repeat(64) },
    mapping: { rows: [{ to: 1, from: [2, 3] }, { to: 2, from: [] }], list, modelLabels: { 0: 'background', 2: 'liver_left', 3: 'liver_right' } },
    startedAt: '2026-12-13T10:00:00.000Z',
    endedAt: '2026-12-13T10:05:00.000Z',
    cancelled: true,
    entries: [
      {
        case: cases[0]!,
        status: 'done',
        ms: 1234,
        stats: [{ index: 1, label: 'Liver', voxels: 10, ml: 0.01, firstSlice: 0, lastSlice: 1, sliceCount: 2 }],
        leftOut: [{ value: 4, name: 'gallbladder', voxels: 7 }],
        // Anything else a caller holds is not copied.
        ...({ path: '/home/someone/scans/a.nii.gz', PatientName: 'X' } as object),
      },
      { case: cases[1]!, status: 'failed', ms: 50, reason: 'The file could not be read as a NIfTI image: NIfTI file is truncated' },
      { case: cases[2]!, status: 'not started' },
    ],
    earlierFiles: ['old.seg.nii.gz', 'old.seg.labels.json'],
  });

  it('holds the model and its file hash, the list, the mapping by name and value, and per-case per-label voxels and mL', () => {
    expect(record.schema).toBe(PRELABEL_SCHEMA);
    expect(record.model).toEqual({ name: 'M', version: '1', sha256: 'f'.repeat(64) });
    expect(record.labelList).toEqual({ id: 'll-test', name: 'Test list' });
    expect(record.mapping).toEqual([
      { label: { value: 1, name: 'Liver' }, from: [{ value: 2, name: 'liver_left' }, { value: 3, name: 'liver_right' }] },
      { label: { value: 2, name: 'Spleen' }, from: [] },
    ]);
    expect(record.cases).toEqual([
      { image: 'a.nii.gz', status: 'done', mask: 'a.seg.nii.gz', labelsFile: 'a.seg.labels.json', seconds: 1.2, labels: [{ value: 1, name: 'Liver', voxels: 10, volumeMl: 0.01 }], leftOut: [{ value: 4, name: 'gallbladder', voxels: 7 }] },
      { image: 'b.nii.gz', status: 'failed', reason: 'The file could not be read as a NIfTI image: NIfTI file is truncated', seconds: 0.1 },
      { image: 'c.nii.gz', status: 'not started' },
    ]);
    expect(record.counts).toEqual({ done: 1, failed: 1, notStarted: 1 });
    expect(record.cancelled).toBe(true);
    expect(record.app).toEqual({ name: 'TAMIAS', version: '9.9.9' });
    // L1: the model labels the mapping left out; and the files of an earlier run still there, by name.
    expect(record.earlierFiles).toEqual(['old.seg.nii.gz', 'old.seg.labels.json']);
  });

  it('holds no path and no patient field', () => {
    const text = prelabelJson(record);
    expect(text).not.toMatch(/home|someone|PatientName|"path"/);
    // Every string value is a name, a word or a time; none holds a folder separator.
    const strings: string[] = [];
    JSON.parse(text, (_k, v) => (typeof v === 'string' && strings.push(v), v));
    expect(strings.filter((s) => /[\\/]/.test(s))).toEqual([]);
  });

  it('without a mapping: no list, no mapping', () => {
    const r = buildPrelabelRecord({ appVersion: '1', model: { name: 'M', version: '1', sha256: 'a' }, mapping: null, startedAt: 's', endedAt: null, cancelled: false, entries: [] });
    expect(r.labelList).toBeNull();
    expect(r.mapping).toBeNull();
  });
});

describe('where a run writes', () => {
  it('a folder: each file created or replaced', async () => {
    const files = new Map<string, Uint8Array>();
    const dir: WritableDirectory = {
      async getFileHandle(name, opts) {
        expect(opts).toEqual({ create: true });
        return {
          async createWritable() {
            let data = new Uint8Array();
            return { write: async (d) => void (data = new Uint8Array(d)), close: async () => void files.set(name, data) };
          },
        };
      },
    };
    const sink = folderSink(dir);
    await sink.write('a.txt', 'one');
    await sink.write('a.txt', 'two');
    await sink.write('b.bin', new Uint8Array([1, 2, 3]));
    expect(new TextDecoder().decode(files.get('a.txt'))).toBe('two');
    expect([...files.get('b.bin')!]).toEqual([1, 2, 3]);
    expect(sink.rewrites).toBe(true);
  });

  it('a zip, entry by entry, that the app’s own zip reader opens', async () => {
    const zip = new ZipSink(new Date(2026, 11, 13, 10, 0, 0));
    const big = new Uint8Array(100_000).map((_, i) => (i * 7) % 251);
    await zip.write('a.seg.nii.gz', big);
    await zip.write('a.seg.labels.json', '{"x":1}\n');
    await zip.write('prelabel.json', '{}\n');
    await expect(zip.write('prelabel.json', '{}')).rejects.toThrow('already in the zip');
    expect(zip.rewrites).toBe(false);
    const blob = zip.finish();
    expect(blob.type).toBe('application/zip');
    const entries = await readZip(new Uint8Array(await blob.arrayBuffer()));
    expect([...entries.keys()]).toEqual(['a.seg.nii.gz', 'a.seg.labels.json', 'prelabel.json']);
    expect(Buffer.from(entries.get('a.seg.nii.gz')!).equals(Buffer.from(big))).toBe(true);
    expect(new TextDecoder().decode(entries.get('a.seg.labels.json'))).toBe('{"x":1}\n');
  });
});

describe('names every file system takes (L5)', () => {
  it('Windows device names get a leading underscore, trailing dots and spaces go', () => {
    const cases = prelabelCases(['CON.nii.gz', 'nul.x.nii', 'com1.nii', 'aux_scan.nii.gz', 'scan. .nii']);
    expect(cases.map((c) => c.maskName).sort()).toEqual(['_CON.seg.nii.gz', '_com1.seg.nii.gz', '_nul.x.seg.nii.gz', 'aux_scan.seg.nii.gz', 'scan.seg.nii.gz']);
  });
  it('masks and labels files of a folder are counted as left out (L2)', () => {
    expect(skippedOutputs(['a.nii.gz', 'a.seg.nii.gz', 'a.seg.labels.json', 'b.SEG.NII', 'prelabel.json', '.x.seg.nii.gz'])).toBe(3);
  });
});

describe('the output folder: an earlier run’s files are replaced, a person’s own are kept (H1)', () => {
  const cases = prelabelCases(['chest_ct.nii.gz', 'avm.nii.gz']);
  it('a person’s own mask of the same name is kept: the case writes -2, and the sheet can name both', () => {
    const plan = planOutput(cases, { existing: new Set(['chest_ct.nii.gz', 'chest_ct.seg.nii.gz']), ours: new Set() });
    expect(plan.cases.map((c) => [c.imageName, c.maskName, c.labelsName])).toEqual([
      ['avm.nii.gz', 'avm.seg.nii.gz', 'avm.seg.labels.json'],
      ['chest_ct.nii.gz', 'chest_ct-2.seg.nii.gz', 'chest_ct-2.seg.labels.json'],
    ]);
    expect(plan.kept).toEqual(['chest_ct.seg.nii.gz']);
    expect(plan.replaces).toEqual([]);
    expect(plan.recordName).toBe('prelabel.json');
  });
  it('a labels file alone, in another case, also moves the case on', () => {
    const plan = planOutput(cases, { existing: new Set(['AVM.SEG.LABELS.JSON']), ours: new Set() });
    expect(plan.cases[0]!.maskName).toBe('avm-2.seg.nii.gz');
    expect(plan.kept).toEqual(['AVM.SEG.LABELS.JSON']);
  });
  it('an earlier run’s files are replaced, and named', () => {
    const existing = new Set(['avm.seg.nii.gz', 'avm.seg.labels.json', 'prelabel.json']);
    const plan = planOutput(cases, { existing, ours: existing });
    expect(plan.cases.map((c) => c.maskName)).toEqual(['avm.seg.nii.gz', 'chest_ct.seg.nii.gz']);
    expect(plan.replaces).toEqual(['avm.seg.nii.gz', 'avm.seg.labels.json', 'prelabel.json']);
    expect(plan.kept).toEqual([]);
  });
  it('an earlier run that already moved to -2 is found again there', () => {
    const plan = planOutput(cases.slice(1), {
      existing: new Set(['chest_ct.seg.nii.gz', 'chest_ct-2.seg.nii.gz', 'chest_ct-2.seg.labels.json', 'prelabel.json']),
      ours: new Set(['chest_ct-2.seg.nii.gz', 'chest_ct-2.seg.labels.json', 'prelabel.json']),
    });
    expect(plan.cases[0]!.maskName).toBe('chest_ct-2.seg.nii.gz');
    expect(plan.replaces).toEqual(['chest_ct-2.seg.nii.gz', 'chest_ct-2.seg.labels.json', 'prelabel.json']);
    expect(plan.kept).toEqual(['chest_ct.seg.nii.gz']);
  });
  it('a prelabel.json that is not this tool’s is kept: the record is prelabel-2.json', () => {
    const plan = planOutput(cases, { existing: new Set(['prelabel.json']), ours: new Set() });
    expect(plan.recordName).toBe('prelabel-2.json');
    expect(plan.kept).toEqual(['prelabel.json']);
  });
});

/** A folder of named files with their times, the File System Access shape. */
function datedFolder(files: Record<string, { text: string; at: number }>): WritableDirectory {
  const file = (n: string) => new File([files[n]!.text], n, { lastModified: files[n]!.at });
  return {
    async getFileHandle() {
      throw new Error('not used');
    },
    async *values() {
      for (const n of Object.keys(files)) yield { kind: 'file', name: n, getFile: async () => file(n) };
      yield { kind: 'directory', name: 'sub' };
    },
  };
}
const recordText = (cases: object[], extra: object = {}) => JSON.stringify({ schema: PRELABEL_SCHEMA, cases, ...extra });

describe('which files in the output folder an earlier run wrote (H1)', () => {
  it('named in a record of this tool and not newer than it', async () => {
    const state = await outputFolderState(
      datedFolder({
        'prelabel.json': { text: recordText([{ image: 'a.nii', status: 'done', mask: 'a.seg.nii.gz', labelsFile: 'a.seg.labels.json' }, { image: 'b.nii', status: 'done', mask: 'b.seg.nii.gz', labelsFile: 'b.seg.labels.json' }], { earlierFiles: ['c.seg.nii.gz'] }), at: 10_000 },
        'a.seg.nii.gz': { text: 'm', at: 9_000 },
        'a.seg.labels.json': { text: 'l', at: 9_500 },
        // A person corrected this mask and saved it over the earlier one, a minute later.
        'b.seg.nii.gz': { text: 'mine', at: 70_000 },
        'c.seg.nii.gz': { text: 'm', at: 5_000 },
        'd.seg.nii.gz': { text: 'mine', at: 1_000 },
      })
    );
    expect([...state.existing].sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'b.seg.nii.gz', 'c.seg.nii.gz', 'd.seg.nii.gz', 'prelabel.json', 'sub']);
    expect([...state.ours].sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'c.seg.nii.gz', 'prelabel.json']);
  });
  it('a prelabel.json of anything else, or that does not parse, is a person’s file', async () => {
    for (const text of ['{"schema":"something.else","cases":[{"mask":"a.seg.nii.gz"}]}', 'not json', recordText([]).replace('cases', 'kases')]) {
      const state = await outputFolderState(datedFolder({ 'prelabel.json': { text, at: 10_000 }, 'a.seg.nii.gz': { text: 'm', at: 1 } }));
      expect([...state.ours], text).toEqual([]);
    }
  });
  it('a name with a folder in it is never taken for one of ours', async () => {
    const state = await outputFolderState(datedFolder({ 'prelabel.json': { text: recordText([{ mask: '../a.seg.nii.gz' }]), at: 10_000 } }));
    expect([...state.ours]).toEqual(['prelabel.json']);
  });
});

describe('a folder that does not take files, in plain words (M2)', () => {
  it.each([
    ['QuotaExceededError', 'the disk or the browser’s storage is full'],
    ['NotAllowedError', 'the browser is not allowed to write to that folder'],
    ['NoModificationAllowedError', 'the folder or the file is read-only'],
    ['NotFoundError', 'the folder is no longer there'],
  ])('%s', (name, text) => {
    expect(writeProblem(new DOMException('raw browser words', name))).toBe(text);
  });
  it('anything else keeps the browser’s words', () => {
    expect(writeProblem(new Error('Disk on fire.'))).toBe('the folder did not take the file (Disk on fire)');
  });
});

describe('the run never applies a stale mapping (M7)', () => {
  const labels = { 0: 'background', 1: 'liver', 2: 'spleen' };
  const saved = { rows: namedRows(suggestMapping(labels, list).rows, labels, list), model: { 1: 'liver', 2: 'spleen' }, savedAt: 'x' };
  it('applies the saved one when it fits model and list', () => {
    const m = mappingForRun(labels, list, { list, saved });
    expect(m?.list).toBe(list);
    expect(m?.rows.map((r) => [r.to, r.from])).toEqual([[1, [1]], [2, [2]]]);
  });
  it('refuses a mapping saved for model labels that changed since', () => {
    const changed = { 0: 'background', 1: 'liver', 2: 'kidney' };
    expect(() => mappingForRun(changed, list, { list, saved })).toThrow('The saved label mapping is out of date: check it again first.');
  });
  it('refuses to run without one where the list asks for it', () => {
    expect(() => mappingForRun(labels, list, null)).toThrow('Check the label mapping to Test list first.');
    expect(() => mappingForRun(labels, list, { list, saved: null })).toThrow('Check the label mapping to Test list first.');
    expect(() => mappingForRun(labels, list, { list: { ...list, id: 'other' }, saved })).toThrow('Check the label mapping');
  });
  it('a one-label model, or no list: no mapping', () => {
    expect(mappingForRun({ 0: 'background', 1: 'liver' }, list, null)).toBeNull();
    expect(mappingForRun(labels, null, { list, saved })).toBeNull();
  });
});
