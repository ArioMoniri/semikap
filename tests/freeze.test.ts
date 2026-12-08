/**
 * Issue #97: a frozen comparison pins its exact inputs (record ids, each
 * results file's content hash, the reference set and label list, the
 * settings), so editing or re-importing never changes it silently; only a
 * frozen comparison makes a reproducibility bundle, and "Check a bundle"
 * re-hashes one on the device.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  freezeState,
  historyChange,
  inputsCheck,
  isFrozenState,
  settingsSha256,
  type ComparisonSettings,
} from '../src/lib/benchmark/freeze';
import {
  buildBenchmarkBundle,
  bundleFileNotes,
  bundleZip,
  checkBundle,
  checkText,
  comparisonStatistics,
  type BundleInput,
} from '../src/lib/benchmark/bundle';
import type { Comparison } from '../src/lib/benchmark/comparisons';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
import { readZip } from '../src/lib/export/zip';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { LabelSchema } from '../src/lib/labels/schema';

const SALT = 'a'.repeat(64);
const NOW = '2026-12-08T10:00:00.000Z';

async function example(importId = 'aaaa1111'): Promise<BenchmarkRecord[]> {
  const f = exampleResultsFile('segmentation');
  return segRowsToRecords(await parseSegResultsFile(f.name, f.bytes), {
    profileId: 'p',
    appVersion: 'test',
    datasetName: 'study.csv',
    createdAt: '2026-12-01T09:00:00Z',
    importId,
  });
}

const comparisonOf = (records: BenchmarkRecord[], over: Partial<Comparison> = {}): Comparison => ({
  schema: 'tamias.comparison.v1',
  id: 'cmp-0011223344556677',
  name: 'nnUNet-3d vs UNet-baseline',
  type: 'segmentation',
  source: 'import',
  models: [
    { id: 'nnUNet-3d@imported', name: 'nnUNet-3d' },
    { id: 'UNet-baseline@imported', name: 'UNet-baseline' },
  ],
  cases: 24,
  dataset: 'study.csv',
  results: { store: 'benchmark-records', recordIds: records.map((r) => r.id) },
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const SETTINGS: ComparisonSettings = { ...DEFAULT_SETTINGS, metric: 'dice' };

const LABELS: LabelSchema = { schema: 'tamias.labelschema.v1', name: 'Liver', labels: [{ value: 1, name: 'liver' }] } as LabelSchema;

async function frozen(records: BenchmarkRecord[], over: { labelList?: LabelSchema | null; settings?: ComparisonSettings } = {}) {
  return freezeState({
    comparison: comparisonOf(records),
    records,
    settings: over.settings ?? SETTINGS,
    salt: SALT,
    labelList: 'labelList' in over ? over.labelList : LABELS,
    now: NOW,
    definitionId: 'def-0001',
  });
}

describe('freezing pins the exact inputs', () => {
  it('records ids, file content hashes, models, the reference set, the label list and the settings', async () => {
    const records = await example();
    const f = await frozen(records);
    expect(f.at).toBe(NOW);
    expect(f.definitionId).toBe('def-0001');
    expect(f.recordIds).toEqual(records.map((r) => r.id).sort());
    expect(f.inputsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(f.files).toEqual([{ key: 'import:aaaa1111', records: 48, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(f.modelHashes).toEqual(['UNet-baseline@imported', 'nnUNet-3d@imported']);
    expect(f.reference).toMatchObject({ caseCount: 24, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(f.labelList).toEqual({ name: 'Liver', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(f.settings).toEqual(SETTINGS);
    expect(f.settingsSha256).toBe(await settingsSha256(SETTINGS));
    expect(isFrozenState(f)).toBe(true);
    // Stored as it is; no label list when the profile has none.
    expect(isFrozenState(JSON.parse(JSON.stringify(f)))).toBe(true);
    expect((await frozen(records, { labelList: null })).labelList).toBeUndefined();
    for (const bad of [null, {}, { ...f, recordIds: 'x' }, { ...f, settings: { ...SETTINGS, alpha: 'x' } }, { ...f, files: [{ key: 1 }] }])
      expect(isFrozenState(bad)).toBe(false);
  });

  it('the same inputs give the same hashes; another order of the same records too', async () => {
    const records = await example();
    const a = await frozen(records);
    const b = await frozen([...records].reverse());
    expect(b.inputsSha256).toBe(a.inputsSha256);
    expect(b.files).toEqual(a.files);
    expect(b.reference).toEqual(a.reference);
  });

  it('an edit or a re-import under the same ids is found, file by file; a new import beside it is not a change', async () => {
    const records = await example();
    const f = await frozen(records);
    expect(await inputsCheck(f, records)).toEqual({ same: true, missing: 0, changedFiles: [] });
    // Another file imported beside it: the frozen inputs are as they were.
    expect((await inputsCheck(f, [...records, ...(await example('bbbb2222'))])).same).toBe(true);
    // One score edited in place (same id).
    const edited = records.map((r, i) => (i === 3 ? { ...r, segmentation: r.segmentation!.map((s) => ({ ...s, dice: 0.1 })) } : r));
    expect(await inputsCheck(f, edited)).toEqual({ same: false, missing: 0, changedFiles: ['import:aaaa1111'] });
    // Results removed.
    expect(await inputsCheck(f, records.slice(2))).toEqual({ same: false, missing: 2, changedFiles: ['import:aaaa1111'] });
  });

  it('history says what changed between two freezes', async () => {
    const records = await example();
    const a = await frozen(records);
    const b = await frozen(records, { settings: { ...SETTINGS, alpha: 0.01 } });
    const ev = (x: typeof a) => ({ at: x.at, what: 'frozen' as const, definitionId: x.definitionId, inputsSha256: x.inputsSha256, settingsSha256: x.settingsSha256 });
    expect(historyChange(ev(a), ev(a))).toBe('Same inputs and settings as the freeze before.');
    expect(historyChange(ev(a), ev(b))).toBe('Settings changed since the freeze before.');
    expect(historyChange(ev(a), { ...ev(b), inputsSha256: 'x' })).toBe('Inputs and settings changed since the freeze before.');
    expect(historyChange(ev(a), { ...ev(a), inputsSha256: 'x' })).toBe('Inputs changed since the freeze before.');
  });
});

describe('the bundle of a frozen comparison', () => {
  async function bundleOf(records: BenchmarkRecord[], c: Comparison) {
    const answer = pairedAtDefaults(records)!;
    const input: BundleInput = {
      profileName: 'local',
      records,
      entries: [],
      runtimeSamples: [],
      environment: [['Browser', 'Chrome 131']],
      appVersion: '0.15.0',
      generatedAt: NOW,
      definitionId: c.frozen!.definitionId,
      surface: true,
      salt: SALT,
      comparison: { id: c.id, frozen: c.frozen!, statistics: comparisonStatistics(answer, c.frozen!.settings) },
    };
    const bundle = await buildBenchmarkBundle(input);
    return { bundle, zip: bundleZip(bundle, new Date(NOW)) };
  }

  it('holds settings, statistics, the freeze and method notes, all in SHA256SUMS; no raw case or patient ids', async () => {
    const records = await example();
    const c = comparisonOf(records, { frozen: await frozen(records) });
    const { zip } = await bundleOf(records, c);
    const files = await readZip(zip);
    for (const name of ['settings.json', 'statistics.json', 'freeze.json', 'METHODS.txt']) expect(files.has(name), name).toBe(true);
    const text = (n: string) => new TextDecoder().decode(files.get(n)!);
    const sums = text('SHA256SUMS').trim().split('\n');
    expect(sums).toHaveLength(files.size - 1);
    for (const line of sums) {
      const [hex, name] = line.split('  ') as [string, string];
      expect(createHash('sha256').update(files.get(name)!).digest('hex'), name).toBe(hex);
    }
    expect(JSON.parse(text('settings.json'))).toMatchObject({ alpha: 0.05, adjust: 'holm', margin: 0, mode: 'all-pairs', metric: 'dice' });
    const freeze = JSON.parse(text('freeze.json'));
    expect(freeze).toMatchObject({ comparisonId: c.id, definitionId: 'def-0001', inputsSha256: c.frozen!.inputsSha256, settingsSha256: c.frozen!.settingsSha256 });
    expect(JSON.parse(text('benchmark-definition.json')).id).toBe('def-0001');
    const stats = JSON.parse(text('statistics.json'));
    expect(stats.verdict.sentence).toMatch(/nnUNet-3d/);
    expect(stats.measures[0]).toMatchObject({ a: 'nnUNet-3d@imported', b: 'UNet-baseline@imported', n: 24, role: 'primary' });
    expect(text('METHODS.txt')).toMatch(/Holm/);
    // Neither the raw case ids, the patient ids nor the record ids are anywhere in the bundle.
    for (const [name] of files) {
      if (name === 'SHA256SUMS') continue;
      const t = text(name);
      expect(t, name).not.toMatch(/\bcase0\d\d\b/);
      expect(t, name).not.toMatch(/\bP0\d\d\b/);
      expect(t, name).not.toContain('imported:nnUNet');
    }
    // Every file has a note for the download sheet.
    for (const [name] of files) expect(bundleFileNotes[name] ?? '', name).not.toBe('');
  });

  it('Check a bundle: an intact bundle matches; a changed file is named; another comparison is refused', async () => {
    const records = await example();
    const c = comparisonOf(records, { frozen: await frozen(records) });
    const { zip, bundle } = await bundleOf(records, c);
    const ok = await checkBundle(zip, c);
    expect(ok).toMatchObject({ readable: true, changed: [], missing: [], sameFreeze: true, ok: true });
    expect(checkText(ok)).toMatch(/^All \d+ files match their checksums, and the bundle is this comparison's freeze\.$/);

    const files = bundle.files.map((f) => (f.name === 'records.json' ? { ...f, data: new TextEncoder().encode('{}') } : f));
    const changed = await checkBundle(bundleZip({ ...bundle, files }, new Date(NOW)), c);
    expect(changed).toMatchObject({ ok: false, changed: ['records.json'] });
    expect(checkText(changed)).toContain('records.json');

    const other = comparisonOf(records, { id: 'cmp-8899aabbccddeeff', frozen: { ...c.frozen!, definitionId: 'def-0002' } });
    const wrong = await checkBundle(zip, other);
    expect(wrong).toMatchObject({ ok: false, sameFreeze: false, changed: [] });
    expect(checkText(wrong)).toMatch(/not this comparison's freeze/);

    expect(await checkBundle(new Uint8Array([1, 2, 3]), c)).toMatchObject({ readable: false, ok: false });
    expect(checkText(await checkBundle(new Uint8Array([1, 2, 3]), c))).toBe('This file is not a bundle made by TAMIAS.');
  });
});
