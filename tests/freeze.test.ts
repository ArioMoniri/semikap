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
  outputsCheck,
  frozenCheck,
  frozenNote,
  settingsText,
  recordsSha256,
  settingsSha256,
  statisticsAt,
  statisticsSha256,
  comparisonStatistics,
  type ComparisonSettings,
  type FrozenState,
} from '../src/lib/benchmark/freeze';
import {
  buildBenchmarkBundle,
  bundleFileNotes,
  bundleZip,
  checkBundle,
  checkText,
  IdentifierConfirmationRequired,
  labelListText,
  type BundleInput,
} from '../src/lib/benchmark/bundle';
import type { Comparison } from '../src/lib/benchmark/comparisons';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
import { readZip, zipStored } from '../src/lib/export/zip';
import { newestPerCase } from '../src/lib/benchmark/result-sets';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { LabelList } from '../src/lib/labels/lists';
import type { LabelSchema } from '../src/lib/labels/schema';
import { labelListStamp } from '../src/lib/labels/stamp';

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

const listOf = (labels: LabelSchema['labels']): LabelList => ({
  id: 'list-liver',
  schema: { schema: 'tamias.labelschema.v1', name: 'Liver', labels } as LabelSchema,
  order: labels.map((l) => l.value),
  addedAt: NOW,
  updatedAt: NOW,
});
const LIVER = listOf([{ value: 1, name: 'liver' }] as LabelSchema['labels']);
const LIVER_V2 = listOf([{ value: 1, name: 'liver', synonyms: ['hepar'] }] as LabelSchema['labels']);

/** Results scored with a label list (as Evaluate's scoring stamps them). */
const stamped = (records: BenchmarkRecord[], list: LabelList | null) => records.map((r) => ({ ...r, ...labelListStamp(list) }));

async function frozen(records: BenchmarkRecord[], over: { settings?: ComparisonSettings } = {}) {
  return freezeState({
    comparison: comparisonOf(records),
    records,
    settings: over.settings ?? SETTINGS,
    salt: SALT,
    labelLists: [LIVER],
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
    // Imported results carry no label-list stamp: counted, not invented.
    expect(f.labelLists).toEqual([]);
    expect(f.unstampedRecords).toBe(48);
    expect(f.labelStampsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(f.settings).toEqual(SETTINGS);
    expect(f.settingsSha256).toBe(await settingsSha256(SETTINGS));
    expect(isFrozenState(f)).toBe(true);
    // Stored as it is.
    expect(isFrozenState(JSON.parse(JSON.stringify(f)))).toBe(true);
    for (const bad of [null, {}, { ...f, recordIds: 'x' }, { ...f, settings: { ...SETTINGS, alpha: 'x' } }, { ...f, files: [{ key: 1 }] }, { ...f, labelLists: [{ labelListId: 1, records: 1 }] }])
      expect(isFrozenState(bad)).toBe(false);
  });

  it('results read back from storage (NaN stored as null) are the frozen ones: no false alarm after a reload', async () => {
    const records = (await example()).map((r, i) => (i === 0 ? { ...r, segmentation: r.segmentation!.map((s) => ({ ...s, hd95Mm: NaN, assdMm: Infinity })) } : r));
    const f = await frozen(records);
    const reread = records.map((r) => JSON.parse(JSON.stringify(r)) as BenchmarkRecord);
    expect(await inputsCheck(f, reread)).toEqual({ same: true, missing: 0, changedFiles: [], labelListChanged: false });
    expect(await outputsCheck(f, reread)).toBe(true);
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
    expect(await inputsCheck(f, records)).toEqual({ same: true, missing: 0, changedFiles: [], labelListChanged: false });
    // Another file imported beside it: the frozen inputs are as they were.
    expect((await inputsCheck(f, [...records, ...(await example('bbbb2222'))])).same).toBe(true);
    // One score edited in place (same id).
    const edited = records.map((r, i) => (i === 3 ? { ...r, segmentation: r.segmentation!.map((s) => ({ ...s, dice: 0.1 })) } : r));
    expect(await inputsCheck(f, edited)).toEqual({ same: false, missing: 0, changedFiles: ['import:aaaa1111'], labelListChanged: false });
    // Results removed.
    expect(await inputsCheck(f, records.slice(2))).toEqual({ same: false, missing: 2, changedFiles: ['import:aaaa1111'], labelListChanged: false });
  });

  it("pins each result's label-list stamp, and finds results scored again with another list or version", async () => {
    const records = stamped(await example(), LIVER);
    const f = await frozen(records);
    expect(f.labelLists).toEqual([{ ...labelListStamp(LIVER), name: 'Liver', records: 48 }]);
    expect(f.unstampedRecords).toBe(0);
    expect(labelListText(f)).toBe(`Liver (version ${labelListStamp(LIVER).labelSchemaHash})`);
    // The same results, another order: the same pin.
    expect((await frozen([...records].reverse())).labelStampsSha256).toBe(f.labelStampsSha256);
    // One result re-scored under a new version of the list (same id, same scores).
    const restamped = records.map((r, i) => (i === 5 ? { ...r, ...labelListStamp(LIVER_V2) } : r));
    expect(labelListStamp(LIVER_V2).labelSchemaHash).not.toBe(labelListStamp(LIVER).labelSchemaHash);
    expect(await inputsCheck(f, restamped)).toEqual({ same: false, missing: 0, changedFiles: ['import:aaaa1111'], labelListChanged: true });
    expect((await frozen(restamped)).labelStampsSha256).not.toBe(f.labelStampsSha256);
    // A list deleted since: its id and version stay pinned, without a name.
    const plain = await example();
    const mixed = [...stamped(plain.slice(0, 40), LIVER), ...stamped(plain.slice(40), null)];
    const g = await freezeState({ comparison: comparisonOf(mixed), records: mixed, settings: SETTINGS, salt: SALT, labelLists: [], now: NOW, definitionId: 'd' });
    expect(labelListText(g)).toBe(`No label list: 8 results; A list no longer kept (version ${labelListStamp(LIVER).labelSchemaHash}): 40 results`);
    expect(labelListText({ labelLists: [], unstampedRecords: 3 })).toBe('Not recorded on these results');
  });

  it('the reference set and the counted-results hash cover only the results that count', async () => {
    // An older import whose reference files were named otherwise, then the same cases again: only the newer counts.
    const older = (await example('old11111')).map((r) => ({ ...r, case: { ...r.case, referenceName: `${r.case.referenceName ?? 'ref'}_old` } }));
    const newer = (await example('new22222')).map((r) => ({ ...r, createdAt: '2026-12-02T09:00:00Z' }));
    const all = [...older, ...newer];
    const counted = newestPerCase(all).records;
    expect(counted).toHaveLength(48);
    const f = await frozen(all);
    const onlyCounted = await frozen(counted);
    expect(f.reference).toEqual(onlyCounted.reference);
    expect(f.countedSha256).toBe(onlyCounted.countedSha256);
    // Every bound result is still pinned (an edit to the older import is found).
    expect(f.recordIds).toHaveLength(96);
    expect(f.inputsSha256).not.toBe(onlyCounted.inputsSha256);
  });

  it('pins the verdict and its evidence (the statistics) and finds a verdict now computed differently', async () => {
    const records = await example();
    const f = await frozen(records);
    expect(f.statistics).toEqual(comparisonStatistics(pairedAtDefaults(records, SETTINGS), SETTINGS));
    expect(f.statistics).toEqual(statisticsAt(records, SETTINGS));
    expect(f.statistics.measures[0]).toMatchObject({ a: 'nnUNet-3d@imported', b: 'UNet-baseline@imported', n: 24 });
    expect(f.outputsSha256).toBe(await statisticsSha256(f.statistics));
    expect(await outputsCheck(f, records)).toBe(true);
    // Stored and read back (NaN and undefined as JSON keeps them): still the same.
    const stored = JSON.parse(JSON.stringify(f)) as FrozenState;
    expect(await outputsCheck(stored, records)).toBe(true);
    // Computed differently now: say so.
    expect(await outputsCheck({ ...f, outputsSha256: await statisticsSha256({ ...f.statistics, verdict: null }) }, records)).toBe(false);
    expect(await outputsCheck(f, records.filter((r) => r.case.caseId !== 'case001'))).toBe(false);
  });

  it('one check for the page and the list: results changed, computed differently, or as frozen', async () => {
    const records = await example();
    const f = await frozen(records);
    const same = await frozenCheck(f, records, records);
    expect(same).toEqual({ inputs: { same: true, missing: 0, changedFiles: [], labelListChanged: false }, outputsSame: true });
    expect(frozenNote(same)).toBeNull();
    expect(frozenNote(null)).toBeNull();
    // Stored results not read yet look like every result removed: the caller waits for them.
    const none = await frozenCheck(f, [], []);
    expect(none.inputs).toMatchObject({ same: false, missing: 48 });
    expect(frozenNote(none)).toBe('results changed');
    const odd = { ...f, outputsSha256: 'x' };
    expect(frozenNote(await frozenCheck(odd, records, records))).toBe('computed differently now');
  });

  it('says the frozen settings in words', () => {
    expect(settingsText(SETTINGS)).toBe('Overlap (Dice) · all pairs · Holm correction · α 0.05 · equivalence off');
    const names = new Map([['UNet-baseline@imported', 'UNet-baseline'], ['nnUNet-3d@imported', 'nnUNet-3d']]);
    expect(
      settingsText({ ...SETTINGS, mode: 'vs-baseline', baseline: 'UNet-baseline@imported', adjust: 'none', alpha: 0.01, margin: 0.02, excluded: ['nnUNet-3d@imported'] }, names)
    ).toBe('Overlap (Dice) · each vs UNet-baseline · no correction · α 0.01 · margin ±0.02 · left out: nnUNet-3d');
  });

  it('hashes canonical JSON: the order of keys never changes a hash', async () => {
    const reversed = Object.fromEntries(Object.entries(SETTINGS).reverse()) as unknown as ComparisonSettings;
    expect(JSON.stringify(reversed)).not.toBe(JSON.stringify(SETTINGS));
    expect(await settingsSha256(reversed)).toBe(await settingsSha256(SETTINGS));
    const records = await example();
    const s = statisticsAt(records, SETTINGS);
    const shuffled = { measures: s.measures.map((m) => Object.fromEntries(Object.entries(m).reverse())), verdict: s.verdict, settings: reversed };
    expect(await statisticsSha256(shuffled)).toBe(await statisticsSha256(s));
    const keysReversed = records.map((r) => Object.fromEntries(Object.entries(r).reverse()) as unknown as BenchmarkRecord);
    expect(await recordsSha256(keysReversed)).toBe(await recordsSha256(records));
    expect((await frozen(keysReversed)).inputsSha256).toBe((await frozen(records)).inputsSha256);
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
  async function bundleOf(records: BenchmarkRecord[], c: Comparison, over: Partial<BundleInput> = {}) {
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
      comparison: { id: c.id, frozen: c.frozen! },
      ...over,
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
    expect(freeze).toMatchObject({
      comparisonId: c.id,
      definitionId: 'def-0001',
      inputsSha256: c.frozen!.inputsSha256,
      labelStampsSha256: c.frozen!.labelStampsSha256,
      settingsSha256: c.frozen!.settingsSha256,
      outputsSha256: c.frozen!.outputsSha256,
      countedSha256: c.frozen!.countedSha256,
    });
    expect(JSON.parse(text('benchmark-definition.json')).id).toBe('def-0001');
    // The frozen numbers, and the records that count, as pinned.
    expect(await statisticsSha256(JSON.parse(text('statistics.json')))).toBe(c.frozen!.outputsSha256);
    expect(await recordsSha256(JSON.parse(text('records.json')))).toBe(c.frozen!.countedSha256);
    // The reference set the freeze pinned is the bundle's reference lock.
    expect(JSON.parse(text('reference-lock.json')).fingerprint).toBe(c.frozen!.reference!.fingerprint);
    const stats = JSON.parse(text('statistics.json'));
    expect(stats.verdict.sentence).toMatch(/nnUNet-3d/);
    expect(stats.measures[0]).toMatchObject({ a: 'nnUNet-3d@imported', b: 'UNet-baseline@imported', n: 24, role: 'primary' });
    expect(text('METHODS.txt')).toMatch(/Holm/);
    expect(text('METHODS.txt')).toContain('Label list the results were scored with: Not recorded on these results.');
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
    expect(checkText(ok)).toMatch(
      /^All \d+ files match their checksums, and the bundle is this comparison's freeze\. report\.html is a readable rendering and is not checked against the freeze\.$/
    );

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
  it('Check a bundle: an ensemble scored with and without mirror TTA is two models, and the bundle checks', async () => {
    // Evaluate records an ensemble run under its run identity (src/lib/inference/run-inputs.ts).
    const on = { name: 'Liver ensemble (+mirror TTA)', version: '1.0.0', sha256: 'e'.repeat(64) };
    const off = { name: 'Liver ensemble', version: '1.0.0', sha256: 'f'.repeat(64) };
    const records = (await example()).map((r) => ({ ...r, model: r.model.name === 'nnUNet-3d' ? on : off }));
    const models = [
      { id: `${on.name}@${on.version}`, name: on.name },
      { id: `${off.name}@${off.version}`, name: off.name },
    ];
    const open = comparisonOf(records, { models });
    const f = await freezeState({ comparison: open, records, settings: SETTINGS, salt: SALT, labelLists: [LIVER], now: NOW, definitionId: 'def-0001' });
    const c = comparisonOf(records, { models, frozen: f });
    expect(c.frozen!.modelHashes).toEqual([on.sha256, off.sha256]);
    const { zip } = await bundleOf(records, c);
    expect(await checkBundle(zip, c)).toMatchObject({ readable: true, changed: [], missing: [], ok: true });
    const files = await readZip(zip);
    const definition = JSON.parse(new TextDecoder().decode(files.get('benchmark-definition.json')!));
    expect(definition.modelHashes).toEqual([on.sha256, off.sha256]);
  });

  /** The bundle's files with one changed, and SHA256SUMS recomputed to match, as a forger would. */
  async function forged(zip: Uint8Array, change: (files: Map<string, Uint8Array>) => void): Promise<Uint8Array> {
    const files = await readZip(zip);
    change(files);
    const sums = [...files]
      .filter(([n]) => n !== 'SHA256SUMS')
      .map(([n, d]) => `${createHash('sha256').update(d).digest('hex')}  ${n}`)
      .join('\n');
    files.set('SHA256SUMS', new TextEncoder().encode(sums + '\n'));
    return zipStored([...files].map(([name, data]) => ({ name, data })), new Date(NOW));
  }
  const edit = (files: Map<string, Uint8Array>, name: string, f: (v: Record<string, unknown>) => unknown) =>
    files.set(name, new TextEncoder().encode(JSON.stringify(f(JSON.parse(new TextDecoder().decode(files.get(name)!))), null, 2) + '\n'));

  it('numeric case ids (1 to 24) and patient id "1": every file reads, and the numbers are as frozen', async () => {
    const base = await example();
    const ids = [...new Set(base.map((r) => r.case.caseId))];
    const num = new Map(ids.map((id, i) => [id, String(i + 1)]));
    const records = base.map((r) => {
      const caseId = num.get(r.case.caseId)!;
      const { patientId: _p, ...rest } = r.case;
      return { ...r, case: { ...rest, caseId, ...(caseId === '1' || caseId === '2' ? { patientId: '1' } : {}) } };
    });
    const c = comparisonOf(records, { frozen: await frozen(records) });
    const { zip } = await bundleOf(records, c);
    const files = await readZip(zip);
    const text = (n: string) => new TextDecoder().decode(files.get(n)!);
    for (const [name] of files) if (name.endsWith('.json')) expect(() => JSON.parse(text(name)), name).not.toThrow();
    expect(JSON.parse(text('statistics.json'))).toEqual(JSON.parse(JSON.stringify(c.frozen!.statistics)));
    expect(JSON.parse(text('statistics.json')).measures[0].n).toBe(24);
    expect(text('METHODS.txt')).not.toMatch(/case-[0-9a-f]{16}/);
    expect(text('METHODS.txt')).toContain("each patient's mean difference");
    expect((await checkBundle(zip, c)).ok).toBe(true);
  });

  it('the statistics are the frozen ones, even when the results would now be computed differently', async () => {
    const records = await example();
    const f = await frozen(records);
    const odd = { ...f, statistics: { ...f.statistics, verdict: null } };
    odd.outputsSha256 = await statisticsSha256(odd.statistics);
    const c = comparisonOf(records, { frozen: odd });
    const files = await readZip((await bundleOf(records, c)).zip);
    expect(JSON.parse(new TextDecoder().decode(files.get('statistics.json')!)).verdict).toBeNull();
  });

  it('a label-list name that looks like an identifier needs confirming, as case names do', async () => {
    const records = stamped(await example(), { ...LIVER, schema: { ...LIVER.schema, name: 'Smith, John 1984-03-02' } });
    const f = await freezeState({
      comparison: comparisonOf(records),
      records,
      settings: SETTINGS,
      salt: SALT,
      labelLists: [{ ...LIVER, schema: { ...LIVER.schema, name: 'Smith, John 1984-03-02' } }],
      now: NOW,
      definitionId: 'def-0001',
    });
    const c = comparisonOf(records, { frozen: f });
    await expect(bundleOf(records, c)).rejects.toBeInstanceOf(IdentifierConfirmationRequired);
    await expect(bundleOf(records, c, { identifiersConfirmed: true })).resolves.toBeTruthy();
  });

  it('Check a bundle re-derives case-level.csv from records.json: an edited value fails (#110)', async () => {
    const records = await example();
    const c = comparisonOf(records, { frozen: await frozen(records) });
    const { zip } = await bundleOf(records, c);
    const csv = new TextDecoder().decode((await readZip(zip)).get('case-level.csv')!);
    const [head, first, ...rest] = csv.split('\n');
    const cells = first!.split(',');
    const dice = head!.split(',').indexOf('dice');
    expect(dice).toBeGreaterThan(0);
    cells[dice] = '0.999';
    const r = await checkBundle(
      await forged(zip, (files) => files.set('case-level.csv', new TextEncoder().encode([head, cells.join(','), ...rest].join('\n')))),
      c
    );
    expect(r).toMatchObject({ ok: false, changed: [], missing: [], unlisted: [], notFrozen: ['case-level.csv'] });
    expect(checkText(r)).toContain('Not what was frozen: case-level.csv');
    // A row dropped is found too.
    const dropped = await checkBundle(
      await forged(zip, (files) => files.set('case-level.csv', new TextEncoder().encode([head, ...rest].join('\n')))),
      c
    );
    expect(dropped.notFrozen).toEqual(['case-level.csv']);
    // METHODS.txt says what the check covers, and that report.html is not checked.
    const methods = new TextDecoder().decode((await readZip(zip)).get('METHODS.txt')!);
    expect(methods).toContain('report.html is a readable rendering of these files; Check a bundle does not verify it.');
  });

  it('Check a bundle is not fooled by a forged file with SHA256SUMS recomputed', async () => {
    const records = await example();
    const c = comparisonOf(records, { frozen: await frozen(records) });
    const { zip } = await bundleOf(records, c);

    // An edited p-value.
    const p = await checkBundle(
      await forged(zip, (files) =>
        edit(files, 'statistics.json', (v) => ({ ...v, measures: (v['measures'] as Record<string, unknown>[]).map((m) => ({ ...m, pRaw: 0.0001, significant: true })) }))
      ),
      c
    );
    expect(p).toMatchObject({ ok: false, changed: [], missing: [], unlisted: [], notFrozen: ['statistics.json'] });
    expect(checkText(p)).toContain('Not what was frozen: statistics.json');
    // An edited result.
    const r = await checkBundle(
      await forged(zip, (files) => edit(files, 'records.json', (v) => (v as unknown as Record<string, unknown>[]).slice(1))),
      c
    );
    // records.json is not what was frozen, and case-level.csv no longer matches it either.
    expect(r).toMatchObject({ ok: false, notFrozen: ['records.json', 'case-level.csv'] });
    // An edited setting.
    const s = await checkBundle(await forged(zip, (files) => edit(files, 'settings.json', (v) => ({ ...v, alpha: 0.5 }))), c);
    expect(s).toMatchObject({ ok: false, notFrozen: ['settings.json'] });
    // The pinned settings hash changed in freeze.json: not this comparison's freeze.
    const f = await checkBundle(await forged(zip, (files) => edit(files, 'freeze.json', (v) => ({ ...v, settingsSha256: 'f'.repeat(64) }))), c);
    expect(f).toMatchObject({ ok: false, sameFreeze: false });
    for (const key of ['outputsSha256', 'countedSha256', 'inputsSha256', 'labelStampsSha256', 'definitionId', 'comparisonId']) {
      const x = await checkBundle(await forged(zip, (files) => edit(files, 'freeze.json', (v) => ({ ...v, [key]: 'x' }))), c);
      expect(x.sameFreeze, key).toBe(false);
    }
    // A file added and listed: not part of the bundle; nor is a name outside it.
    const added = await checkBundle(await forged(zip, (files) => files.set('extra.txt', new Uint8Array([1]))), c);
    expect(added).toMatchObject({ ok: false, notFrozen: [], unlisted: ['extra.txt'] });
    const outside = await checkBundle(await forged(zip, (files) => files.set('../../evil.txt', new Uint8Array([1]))), c);
    expect(outside).toMatchObject({ ok: false, unlisted: ['../../evil.txt'] });
    // A file removed (and dropped from SHA256SUMS).
    const removed = await checkBundle(await forged(zip, (files) => files.delete('METHODS.txt')), c);
    expect(removed).toMatchObject({ ok: false, missing: ['METHODS.txt'] });
  });

  it('Check a bundle: a file the checksums do not list fails the check, and is named', async () => {
    const records = await example();
    const c = comparisonOf(records, { frozen: await frozen(records) });
    const { bundle } = await bundleOf(records, c);
    const zip = bundleZip({ ...bundle, files: [...bundle.files, { name: 'notes.txt', data: new Uint8Array([1]) }] }, new Date(NOW));
    const r = await checkBundle(zip, c);
    expect(r).toMatchObject({ ok: false, changed: [], missing: [], unlisted: ['notes.txt'], sameFreeze: true });
    expect(checkText(r)).toContain('Not part of the bundle: notes.txt');
  });
});
