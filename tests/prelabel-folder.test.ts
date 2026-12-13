/**
 * "Label a folder" (#133), the parts without a model: which files of a folder
 * are read and what is written for each, which models offer the action, the
 * time-left line, the record (`prelabel.json`) and the zip written case by case.
 *
 * The names and numbers here are MADE UP (hand-checked, no image needed); the
 * runs on the real example CTs are in tests/prelabel-run.test.ts.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canLabelFolder, dicomFiles, isPrelabelImage, outputNames, planOutput, prelabelCases, skippedOutputs } from '../src/lib/prelabel/cases';
import { msLeft, timeLeftText } from '../src/lib/prelabel/eta';
import { buildPrelabelRecord, prelabelJson, PRELABEL_SCHEMA } from '../src/lib/prelabel/report';
import { folderSink, outputFolderState, writeProblem, ZipSink, type WritableDirectory } from '../src/lib/prelabel/sinks';
import { mappingForRun } from '../src/lib/prelabel/run';
import { imagesText, problemText, whereText } from '../src/lib/prelabel/summary';
import { namedRows, suggestMapping } from '../src/lib/labels/mapping';
import { readZip } from '../src/lib/export/zip';
import type { LabelList } from '../src/lib/labels/lists';

/** SHA-256 and size of a file's text, as the record holds them. */
const digest = (name: string, text: string) => ({ name, sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) });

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
    earlierFiles: [digest('old.seg.nii.gz', 'm'), digest('old.seg.labels.json', 'l')],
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
    // H1: the size and SHA-256 of every file it vouches for (the done case wrote none here: no digests given).
    expect(record.files).toEqual([digest('old.seg.nii.gz', 'm'), digest('old.seg.labels.json', 'l')]);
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
  // The record of a run that wrote a, b and carried c; its time is the latest of all (it is rewritten after every case).
  const record = recordText(
    [{ image: 'a.nii', status: 'done', mask: 'a.seg.nii.gz', labelsFile: 'a.seg.labels.json' }, { image: 'b.nii', status: 'done', mask: 'b.seg.nii.gz', labelsFile: 'b.seg.labels.json' }],
    { earlierFiles: ['c.seg.nii.gz'], files: [digest('a.seg.nii.gz', 'm-a'), digest('a.seg.labels.json', 'l-a'), digest('b.seg.nii.gz', 'm-b'), digest('b.seg.labels.json', 'l-b'), digest('c.seg.nii.gz', 'm-c')] }
  );

  it('a file is ours only while its size and SHA-256 are the ones the record holds', async () => {
    const state = await outputFolderState(
      datedFolder({
        'prelabel.json': { text: record, at: 10_000 },
        'a.seg.nii.gz': { text: 'm-a', at: 9_000 },
        'a.seg.labels.json': { text: 'l-a', at: 9_500 },
        // A person corrected this mask and saved it over the earlier one, a minute later.
        'b.seg.nii.gz': { text: 'mine', at: 70_000 },
        'c.seg.nii.gz': { text: 'm-c', at: 5_000 },
        'd.seg.nii.gz': { text: 'mine', at: 1_000 },
      })
    );
    expect([...state.existing].sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'b.seg.nii.gz', 'c.seg.nii.gz', 'd.seg.nii.gz', 'prelabel.json', 'sub']);
    expect([...state.ours].sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'c.seg.nii.gz', 'prelabel.json']);
  });

  it('a person’s file older than the record is still theirs: saved during the run, copied in with its old time, or within the 2 s slack', async () => {
    for (const at of [9_999, 1_000, 11_000]) {
      const state = await outputFolderState(
        datedFolder({
          'prelabel.json': { text: record, at: 10_000 },
          // Their own mask, of the same size as the run's (same header and grid), other voxels.
          'a.seg.nii.gz': { text: 'M-A', at },
          'a.seg.labels.json': { text: 'l-a', at: 9_500 },
        })
      );
      expect([...state.ours].sort(), String(at)).toEqual(['prelabel.json']);
    }
  });

  it('the run’s labels file beside a mask that is now the person’s is theirs too', async () => {
    const state = await outputFolderState(
      datedFolder({ 'prelabel.json': { text: record, at: 10_000 }, 'a.seg.nii.gz': { text: 'mine', at: 9_000 }, 'a.seg.labels.json': { text: 'l-a', at: 9_500 } })
    );
    expect([...state.ours]).toEqual(['prelabel.json']);
    const plan = planOutput(prelabelCases(['a.nii']), state);
    expect(plan.kept.sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz']);
    expect(plan.cases[0]!.maskName).toBe('a-2.seg.nii.gz');
  });

  it('a record of an earlier version, without hashes: none of the files it names is ours', async () => {
    const old = recordText([{ image: 'a.nii', status: 'done', mask: 'a.seg.nii.gz', labelsFile: 'a.seg.labels.json' }], { earlierFiles: ['c.seg.nii.gz'] });
    const state = await outputFolderState(
      datedFolder({ 'prelabel.json': { text: old, at: 10_000 }, 'a.seg.nii.gz': { text: 'm-a', at: 9_000 }, 'a.seg.labels.json': { text: 'l-a', at: 9_000 }, 'c.seg.nii.gz': { text: 'm-c', at: 9_000 } })
    );
    expect([...state.ours]).toEqual(['prelabel.json']);
  });

  it('the digests of our files come with the state, for the next record to carry', async () => {
    const state = await outputFolderState(datedFolder({ 'prelabel.json': { text: record, at: 10_000 }, 'c.seg.nii.gz': { text: 'm-c', at: 5_000 } }));
    expect(state.digests?.get('c.seg.nii.gz')).toEqual(digest('c.seg.nii.gz', 'm-c'));
  });

  it('a prelabel.json of anything else, or that does not parse, is a person’s file', async () => {
    for (const text of ['{"schema":"something.else","cases":[{"mask":"a.seg.nii.gz"}]}', 'not json', recordText([]).replace('cases', 'kases')]) {
      const state = await outputFolderState(datedFolder({ 'prelabel.json': { text, at: 10_000 }, 'a.seg.nii.gz': { text: 'm', at: 1 } }));
      expect([...state.ours], text).toEqual([]);
    }
  });
  it('a name with a folder in it is never taken for one of ours', async () => {
    const state = await outputFolderState(datedFolder({ 'prelabel.json': { text: recordText([{ mask: '../a.seg.nii.gz' }], { files: [digest('../a.seg.nii.gz', 'm')] }), at: 10_000 } }));
    expect([...state.ours]).toEqual(['prelabel.json']);
  });
});

describe('names that look the same are the same name (M2: Unicode)', () => {
  const nfc = 'caf\u00e9';
  const nfd = 'cafe\u0301';
  it('a person’s café.seg.nii.gz written in the other form is kept', () => {
    for (const [image, theirs] of [[nfc, nfd], [nfd, nfc]]) {
      const plan = planOutput(prelabelCases([`${image}.nii.gz`]), { existing: new Set([`${theirs}.seg.nii.gz`]), ours: new Set() });
      expect(plan.kept).toEqual([`${theirs}.seg.nii.gz`]);
      expect(plan.cases[0]!.maskName).toBe(`${image}-2.seg.nii.gz`);
    }
  });
  it('an earlier run’s file in the other form is replaced, not doubled', () => {
    const existing = new Set([`${nfd}.seg.nii.gz`, `${nfd}.seg.labels.json`]);
    const plan = planOutput(prelabelCases([`${nfc}.nii.gz`]), { existing, ours: existing });
    expect(plan.cases[0]!.maskName).toBe(`${nfc}.seg.nii.gz`);
    expect(plan.replaces).toEqual([`${nfc}.seg.nii.gz`, `${nfc}.seg.labels.json`]);
  });
  it('two images café (one of each form) get two masks', () => {
    const cases = prelabelCases([`${nfc}.nii.gz`, `${nfd}.nii.gz`]);
    const keys = cases.map((c) => c.maskName.normalize('NFC').toLowerCase());
    expect(new Set(keys).size).toBe(2);
    expect(keys.some((k) => k.endsWith('-2.seg.nii.gz'))).toBe(true);
  });
});

describe('names longer than a file system takes (255 bytes)', () => {
  const bytes = (s: string) => Buffer.byteLength(s);
  it('the stem is shortened so the mask and labels names fit, and they stay unique', () => {
    const long = 'x'.repeat(300);
    const accented = '\u00e9'.repeat(200);
    const cases = prelabelCases([`${long}a.nii.gz`, `${long}b.nii.gz`, `${accented}.nii`, 'short.nii']);
    for (const c of cases) {
      expect(bytes(c.maskName), c.maskName).toBeLessThanOrEqual(255);
      expect(bytes(c.labelsName), c.labelsName).toBeLessThanOrEqual(255);
      expect(c.labelsName.replace('.seg.labels.json', '')).toBe(c.maskName.replace('.seg.nii.gz', ''));
      expect(c.maskName).not.toMatch(/\uFFFD/);
    }
    expect(new Set(cases.map((c) => c.maskName.toLowerCase())).size).toBe(4);
    expect(cases.find((c) => c.imageName === 'short.nii')!.maskName).toBe('short.seg.nii.gz');
    // A clash in the output folder: the -2 name fits too.
    const first = cases.find((c) => c.imageName === `${long}a.nii.gz`)!;
    const plan = planOutput([first], { existing: new Set([first.maskName]), ours: new Set() });
    expect(bytes(plan.cases[0]!.labelsName)).toBeLessThanOrEqual(255);
    expect(plan.cases[0]!.maskName).toMatch(/-2\.seg\.nii\.gz$/);
  });
});

describe('a write that fails leaves nothing behind (M2)', () => {
  /** A folder that creates a file on getFileHandle({ create: true }), as File System Access does. */
  function creatingFolder(opts: { failWrite?: boolean; failRemove?: boolean; initial?: Record<string, string> } = {}) {
    const files = new Map<string, Uint8Array>(Object.entries(opts.initial ?? {}).map(([n, t]) => [n, new TextEncoder().encode(t)]));
    const dir: WritableDirectory = {
      async getFileHandle(name, o) {
        if (!files.has(name)) {
          if (!o?.create) throw new DOMException('not found', 'NotFoundError');
          files.set(name, new Uint8Array());
        }
        return {
          async createWritable() {
            let data = new Uint8Array();
            return {
              write: async (d) => {
                if (opts.failWrite) throw new DOMException('full', 'QuotaExceededError');
                data = new Uint8Array(d);
              },
              close: async () => void files.set(name, data),
              abort: async () => undefined,
            };
          },
        };
      },
      async removeEntry(name) {
        if (opts.failRemove) throw new DOMException('no', 'NoModificationAllowedError');
        files.delete(name);
      },
    };
    return { files, dir };
  }
  it('a file the write created is removed again', async () => {
    const f = creatingFolder({ failWrite: true });
    await expect(folderSink(f.dir).write('prelabel.json', '{}')).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect([...f.files.keys()]).toEqual([]);
  });
  it('a file that was there before stays as it was', async () => {
    const f = creatingFolder({ failWrite: true, initial: { 'prelabel.json': 'old' } });
    await expect(folderSink(f.dir).write('prelabel.json', '{}')).rejects.toThrow();
    expect(new TextDecoder().decode(f.files.get('prelabel.json'))).toBe('old');
  });
  it('when the empty file cannot be removed either, the sink says which', async () => {
    const f = creatingFolder({ failWrite: true, failRemove: true });
    const sink = folderSink(f.dir);
    await expect(sink.write('a.seg.nii.gz', 'x')).rejects.toThrow();
    expect(sink.leftBehind).toEqual(['a.seg.nii.gz']);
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

describe('what the summary says about the output (M2 leftovers)', () => {
  const c = prelabelCases(['a.nii.gz', 'b.nii.gz']);
  const done = c.map((x) => ({ case: x, status: 'done' as const }));
  const ok = { entries: done, outputProblem: null, recordProblem: null, recordWritten: true, recordName: 'prelabel.json', leftBehind: [] };
  it('all written', () => {
    expect(whereText(ok, 'out')).toBe('Masks and labels files and prelabel.json are in out.');
    expect(problemText(ok, 'out')).toBeNull();
  });
  it('only the last record write failed: every file was written, the record could not be saved', () => {
    const r = { ...ok, recordWritten: false, recordProblem: 'the disk or the browser’s storage is full' };
    expect(whereText(r, 'out')).toBe('Masks and labels files are in out.');
    expect(problemText(r, 'out')).toBe(
      'Every mask and labels file was written, but prelabel.json could not be saved at the end: the disk or the browser’s storage is full. The one in out still shows the run as not finished.'
    );
  });
  it('the folder stopped taking files, and an empty file could not be removed', () => {
    const r = { ...ok, entries: [done[0]!, { case: c[1]!, status: 'failed' as const }], recordWritten: false, outputProblem: 'the folder or the file is read-only', leftBehind: ['b.seg.nii.gz'] };
    expect(problemText(r, 'out')).toBe(
      'out stopped taking files: the folder or the file is read-only. Choose another folder and run again. b.seg.nii.gz could not be removed after the failed write: delete it by hand.'
    );
  });
  it('nothing written', () => {
    const r = { ...ok, entries: c.map((x) => ({ case: x, status: 'not started' as const })), recordWritten: false, outputProblem: 'the folder or the file is read-only' };
    expect(whereText(r, 'ro')).toBe('Nothing was written to ro.');
    expect(whereText({ ...r }, null)).toBe('Nothing was written.');
    expect(problemText(r, null)).toBe('The zip could not take more files: the folder or the file is read-only. Choose a folder to save into instead.');
  });
});

describe('what step 1 says about the chosen folder (L2)', () => {
  it('counts the subfolders and DICOM files it does not read, and the masks and labels files it leaves out', () => {
    expect(dicomFiles(['a.dcm', 'B.DCM', 'DICOMDIR', 'a.nii.gz', 'x.dcm.txt'])).toBe(3);
    expect(imagesText({ folder: 'scans', images: 2, skipped: 0, subfolders: 0, dicom: 0 })).toBe('2 NIfTI images in scans.');
    expect(imagesText({ folder: 'scans', images: 4, skipped: 4, subfolders: 0, dicom: 0 })).toBe('4 NIfTI images in scans. 4 masks or labels files left out.');
    expect(imagesText({ folder: 'study', images: 1, skipped: 1, subfolders: 3, dicom: 1 })).toBe(
      '1 NIfTI image in study. 1 mask or labels file left out. 3 subfolders and 1 DICOM file not read: only NIfTI images at the top of the folder are.'
    );
    expect(imagesText({ folder: 'dicom', images: 0, skipped: 0, subfolders: 0, dicom: 120 })).toBe(
      'No NIfTI images (.nii, .nii.gz) at the top of dicom. 120 DICOM files not read: only NIfTI images at the top of the folder are.'
    );
    expect(imagesText({ folder: 'empty', images: 0, skipped: 0, subfolders: 0, dicom: 0 })).toBe('No NIfTI images (.nii, .nii.gz) at the top of empty.');
    expect(imagesText(null)).toBe('NIfTI images (.nii, .nii.gz) at the top of a folder.');
  });
});
