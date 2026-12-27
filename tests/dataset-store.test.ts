import { describe, expect, it } from 'vitest';
import { buildDicomManifest, saveDicomDataset, toStoredDicomDataset, type DicomHeaderFile } from '../src/lib/datasets/dicom-manifest';
import { computeDatasetLockV2 } from '../src/lib/datasets/lock';
import {
  addDicomDataset,
  addExampleDataset,
  EXAMPLE_DATASET_CASE,
  currentVersion,
  datasetCsv,
  datasetFacts,
  datasetRefText,
  deleteDataset,
  findVersion,
  reportDataset,
  importDatasetManifest,
  listDatasets,
  readDatasets,
  rebuildDataset,
  renameDataset,
  shortVersion,
} from '../src/lib/datasets/store';
import { clearProfileData, memoryKV, type AsyncKV } from '../src/lib/state/profile-data';
import { deleteProfileAndData } from '../src/lib/state/profile-delete';
import { profileScope } from '../src/lib/workspace/profiles';

const SALT = 'b'.repeat(64);

function header(series: string, extra: Record<string, unknown> = {}): DicomHeaderFile {
  return {
    name: `PATIENT_DOE_JANE/${series}.dcm`,
    meta: {
      SeriesInstanceUID: series,
      FrameOfReferenceUID: `${series}.9`,
      Modality: 'CT',
      BodyPartExamined: 'ABDOMEN',
      StudyDate: '20240311',
      Manufacturer: 'Siemens',
      ManufacturerModelName: 'Force',
      Rows: 64,
      Columns: 64,
      PatientIdentityRemoved: 'YES',
      ...extra,
    },
  };
}

const seg = (series: string): DicomHeaderFile => ({
  name: `PATIENT_DOE_JANE/${series}-seg.dcm`,
  meta: { Modality: 'SEG', ReferencedSeriesSequence: [{ SeriesInstanceUID: series }] },
});

function memLocal() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    keys: () => [...map.keys()],
    persists: () => true,
  };
}

let clock = 0;
const deps = (extra: Partial<Parameters<typeof listDatasets>[1]> = {}) => ({
  data: memoryKV(),
  legacy: memLocal(),
  salt: SALT,
  now: () => new Date(Date.UTC(2026, 11, 8, 0, 0, clock++)).toISOString(),
  ...extra,
});

describe('dataset store', () => {
  it('adds, lists, renames and deletes datasets, several per profile', async () => {
    const d = deps();
    expect(await listDatasets('p1', d)).toEqual([]);
    const a = await addDicomDataset('p1', 'Liver set', await buildDicomManifest([header('1.1'), seg('1.1')], 'x', SALT), d);
    const b = await addDicomDataset('p1', 'Chest set', await buildDicomManifest([header('2.1'), header('2.2')], 'x', SALT), d);
    const list = await listDatasets('p1', d);
    expect(list.map((x) => x.name)).toEqual(['Liver set', 'Chest set']);
    expect(list.map((x) => x.source)).toEqual(['dicom-folder', 'dicom-folder']);
    expect(datasetFacts(list[0]!)).toMatchObject({ cases: 1, withReference: 1, modalities: { CT: 1 } });
    expect(datasetFacts(list[1]!)).toMatchObject({ cases: 2, withReference: 0 });

    // The typed name is the dataset's name; the manifest takes it too.
    expect(currentVersion(a).manifest.name).toBe('Liver set');

    await renameDataset('p1', b.id, 'Chest CT', d);
    expect((await listDatasets('p1', d)).map((x) => x.name)).toEqual(['Liver set', 'Chest CT']);
    // A rename leaves the version alone and is in the history.
    const renamed = (await listDatasets('p1', d)).find((x) => x.id === b.id)!;
    expect(renamed.versions).toHaveLength(1);
    expect(renamed.history.map((h) => h.what)).toEqual(['added', 'renamed']);

    await deleteDataset('p1', a.id, d);
    expect((await listDatasets('p1', d)).map((x) => x.name)).toEqual(['Chest CT']);
  });

  it('refuses an empty name, and a name another dataset has', async () => {
    const d = deps();
    const r = await buildDicomManifest([header('1.1')], 'x', SALT);
    await expect(addDicomDataset('p1', '   ', r, d)).rejects.toThrow(/name/i);
    await addDicomDataset('p1', 'Liver set', r, d);
    await expect(addDicomDataset('p1', 'liver SET ', r, d)).rejects.toThrow(/already/);
  });

  it('keeps no file or folder names; case ids are salted pseudonyms', async () => {
    const d = deps();
    const uid = '1.2.826.0.1.3680043.99.7';
    const r = await buildDicomManifest([header(uid), seg(uid), { name: 'PATIENT_DOE_JANE/notes.txt', error: 'Not DICOM' }], 'PATIENT_DOE_JANE', SALT);
    await addDicomDataset('p1', 'Liver set', r, d);
    const stored = JSON.stringify(await d.data.get(profileScope('p1').key('tamias.data.datasets.v1')));
    expect(stored).not.toContain('PATIENT_DOE_JANE');
    expect(stored).not.toContain('notes.txt');
    expect(stored).not.toContain(uid);
    const [e] = await listDatasets('p1', d);
    expect(currentVersion(e!).manifest.cases[0]!.caseId).toMatch(/^s-[0-9a-f]{12}$/);
  });

  it('an imported manifest keeps pseudonyms, not the case ids and file names it had', async () => {
    const d = deps();
    const e = await importDatasetManifest(
      'p1',
      'Imported',
      {
        schema: 'tamias.dataset.v1',
        name: 'DOE_JANE_MRN123',
        task: 'segmentation',
        cases: [
          { caseId: 'MRN123', imageName: 'DOE_JANE.nii.gz', referenceLabelName: 'DOE_JANE_mask.nii.gz', modality: 'CT', notes: 'Jane Doe, bed 4' },
          { caseId: 'MRN124', imageName: 'ROE_RICH.nii.gz' },
        ],
      },
      d
    );
    expect(e.source).toBe('manifest');
    const text = JSON.stringify(e);
    for (const s of ['MRN123', 'DOE_JANE', 'ROE_RICH', 'bed 4']) expect(text).not.toContain(s);
    expect(datasetFacts(e)).toMatchObject({ cases: 2, withReference: 1 });
    // The same id gives the same pseudonym within the profile, so results can be matched later.
    const again = await importDatasetManifest('p1', 'Imported again', { schema: 'tamias.dataset.v1', name: 'n', task: 'segmentation', cases: [{ caseId: 'MRN123', imageName: 'a' }] }, d);
    expect(currentVersion(again).manifest.cases[0]!.caseId).toBe(currentVersion(e).manifest.cases[0]!.caseId);
    await expect(importDatasetManifest('p1', 'Bad', { schema: 'nope' }, d)).rejects.toThrow(/schema/);
  });

  it('an imported manifest reports an age over 89 as 90, as the DICOM path does, and drops its free-text label names', async () => {
    const d = deps();
    const e = await importDatasetManifest(
      'p1',
      'Ages',
      {
        schema: 'tamias.dataset.v1',
        name: 'n',
        task: 'segmentation',
        labels: { 1: 'Tumour of Jane Doe' },
        cases: [
          { caseId: 'a', imageName: 'a', ageYears: 97 },
          { caseId: 'b', imageName: 'b', ageYears: 45 },
        ],
      },
      d
    );
    const m = currentVersion(e).manifest;
    expect(m.cases.map((c) => c.ageYears)).toEqual([90, 45]);
    expect(m.labels).toBeUndefined();
    expect(JSON.stringify(e)).not.toContain('Jane Doe');
  });

  it('a version keeps the case list fingerprint of computeDatasetLockV2, and its own id from the whole content', async () => {
    const d = deps();
    const r = await buildDicomManifest([header('1.1'), seg('1.1'), header('1.2')], 'x', SALT);
    const e = await addDicomDataset('p1', 'Liver set', r, d);
    const v = currentVersion(e);
    const lock = await computeDatasetLockV2(v.manifest, {}, v.builtAt);
    expect(v.fingerprint).toBe(lock.fingerprint);
    expect(v.id).toMatch(/^[0-9a-f]{64}$/);
    expect(v.id).not.toBe(v.fingerprint);
    expect(shortVersion(v.id)).toBe(v.id.slice(0, 6));
    expect(e.history[0]).toMatchObject({ what: 'added', version: v.id });
  });

  it('a re-read where only properties change is a new version with its own id; an identical re-read adds nothing', async () => {
    const d = deps();
    const e = await addDicomDataset('p1', 'Liver set', await buildDicomManifest([header('1.1'), seg('1.1')], 'x', SALT), d);
    const first = currentVersion(e);
    // Same case and reference, so the same case list fingerprint; only the study date and size differ.
    const props = await rebuildDataset('p1', e.id, await buildDicomManifest([header('1.1', { StudyDate: '20240412', Rows: 128 }), seg('1.1')], 'x', SALT), d);
    expect(props.changed).toBe(true);
    const [a, b] = props.entry.versions;
    expect(b!.fingerprint).toBe(a!.fingerprint);
    expect(b!.id).not.toBe(a!.id);
    expect(a).toEqual(first);
    expect(props.entry.history.map((h) => h.version)).toEqual([a!.id, b!.id]);
    const again = await rebuildDataset('p1', e.id, await buildDicomManifest([header('1.1', { StudyDate: '20240412', Rows: 128 }), seg('1.1')], 'y', SALT), d);
    expect(again.changed).toBe(false);
    expect(again.entry.versions).toHaveLength(2);
  });

  it('never changes a saved version: reading the folder again adds a version, and the same content adds none', async () => {
    const d = deps();
    const first = await buildDicomManifest([header('1.1'), seg('1.1')], 'x', SALT);
    const e = await addDicomDataset('p1', 'Liver set', first, d);
    const before = structuredClone(currentVersion(e));

    const same = await rebuildDataset('p1', e.id, await buildDicomManifest([header('1.1'), seg('1.1')], 'y', SALT), d);
    expect(same.changed).toBe(false);
    expect(same.entry.versions).toHaveLength(1);

    const more = await rebuildDataset('p1', e.id, await buildDicomManifest([header('1.1'), seg('1.1'), header('1.3')], 'y', SALT), d);
    expect(more.changed).toBe(true);
    expect(more.entry.versions).toHaveLength(2);
    expect(more.entry.versions[0]).toEqual(before);
    expect(currentVersion(more.entry).id).not.toBe(before.id);
    expect(more.entry.history.map((h) => h.what)).toEqual(['added', 'rebuilt']);
    expect(datasetFacts(more.entry).cases).toBe(2);
  });

  it('keeps each profile’s datasets apart', async () => {
    const d = deps();
    await addDicomDataset('p1', 'Liver set', await buildDicomManifest([header('1.1')], 'x', SALT), d);
    expect(await listDatasets('p2', d)).toEqual([]);
    await addDicomDataset('p2', 'Liver set', await buildDicomManifest([header('1.1')], 'x', SALT), d);
    expect(await listDatasets('p1', d)).toHaveLength(1);
    expect(await listDatasets('p2', d)).toHaveLength(1);
  });

  it('the example set is the real chest CT that ships with the app: one case, no reference, de-identified', async () => {
    const d = deps();
    const e = await addExampleDataset('p1', d);
    expect(e.source).toBe('example');
    expect(e.name).toBe('Example: chest CT');
    expect(e.name).not.toMatch(/synthetic|made up|phantom/i);
    expect(datasetFacts(e)).toMatchObject({ cases: 1, withReference: 0, modalities: { CT: 1 } });
    // The grid of examples/real/chest_ct.nii.gz (e2e/fixtures/example-ct.ts).
    expect(currentVersion(e).manifest.cases[0]).toMatchObject({
      dims: [256, 196, 41],
      bodyPart: 'CHEST',
      deidentification: { status: 'de-identified' },
    });
    expect(EXAMPLE_DATASET_CASE).toBe('example:chest-ct');
    // Adding it twice keeps one.
    await addExampleDataset('p1', d);
    expect(await listDatasets('p1', d)).toHaveLength(1);
  });

  it('exports the manifest as CSV with study year and month, and no dataset name', async () => {
    const d = deps();
    const e = await addDicomDataset('p1', 'Liver set of Jane Doe', await buildDicomManifest([header('1.1')], 'x', SALT), d);
    const csv = await datasetCsv(e, SALT);
    expect(csv.split('\n')[0]).toContain('caseId');
    expect(csv).toContain(',2024-03,');
    expect(csv).not.toContain('20240311');
    expect(csv).not.toContain('Jane Doe');
  });
});

describe('migration of the one stored DICOM dataset', () => {
  async function legacy(profileId: string, d: ReturnType<typeof deps>, files = [header('1.1'), seg('1.1'), header('1.2')]) {
    const r = await buildDicomManifest(files, 'PATIENT_FOLDER', SALT);
    const stored = toStoredDicomDataset(r, '2026-01-02T03:04:05.000Z');
    saveDicomDataset(profileId, stored, d.legacy);
    return stored;
  }

  it('appears in the list on first read, unchanged, and is moved once', async () => {
    const d = deps();
    const old = await legacy('p1', d);
    const [e, ...rest] = await listDatasets('p1', d);
    expect(rest).toEqual([]);
    const v = currentVersion(e!);
    // The cases, their counts and the date it was built are kept as they were;
    // the folder name the manifest was stored under is not copied.
    expect({ ...v.manifest, name: old.manifest.name }).toEqual(old.manifest);
    expect(JSON.stringify(e)).not.toContain('PATIENT_FOLDER');
    expect(v.skipped).toEqual(old.skipped);
    expect(v.derivedObjects).toBe(old.derivedObjects);
    expect(v.builtAt).toBe(old.builtAt);
    expect(e!.addedAt).toBe(old.builtAt);
    expect(e!.source).toBe('dicom-folder');
    // Its name is not the folder's.
    expect(e!.name).not.toContain('PATIENT_FOLDER');
    expect(e!.history.map((h) => h.what)).toEqual(['added', 'moved']);
    expect(v.fingerprint).toBe((await computeDatasetLockV2(old.manifest, {}, old.builtAt)).fingerprint);
    expect(e!.history[0]!.version).toBe(v.id);
    // The old key is removed once its dataset is in Library: nothing reads it any more.
    expect(d.legacy.getItem(profileScope('p1').key('tamias.dicomdataset.v1'))).toBeNull();
    // A second read, or two at once, moves nothing again.
    const again = await Promise.all([listDatasets('p1', d), listDatasets('p1', d)]);
    expect(again.map((l) => l.length)).toEqual([1, 1]);
  });

  it('a migrated dataset that is deleted stays deleted', async () => {
    const d = deps();
    await legacy('p1', d);
    const [e] = await listDatasets('p1', d);
    await deleteDataset('p1', e!.id, d);
    expect(await listDatasets('p1', d)).toEqual([]);
  });

  it('a manifest built again in Evaluate after the move becomes a new version, not a lost one', async () => {
    const d = deps();
    await legacy('p1', d);
    const [e] = await listDatasets('p1', d);
    const r = await buildDicomManifest([header('1.1'), seg('1.1'), header('1.2'), header('1.4')], 'x', SALT);
    saveDicomDataset('p1', toStoredDicomDataset(r, '2026-02-02T00:00:00.000Z'), d.legacy);
    const [after] = await listDatasets('p1', d);
    expect(after!.id).toBe(e!.id);
    expect(after!.versions).toHaveLength(2);
    expect(datasetFacts(after!).cases).toBe(3);
  });

  it('a profile with no stored dataset gets an empty list, and other profiles are untouched', async () => {
    const d = deps();
    await legacy('p1', d);
    expect(await listDatasets('p2', d)).toEqual([]);
  });

  it('profile delete removes every dataset, the moved one included', async () => {
    const d = deps();
    await legacy('p1', d);
    await listDatasets('p1', d);
    await addExampleDataset('p1', d);
    await addExampleDataset('p2', d);
    await deleteProfileAndData('p1', {
      kv: d.legacy,
      data: d.data,
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });
    expect(await listDatasets('p1', d)).toEqual([]);
    expect(await listDatasets('p2', d)).toHaveLength(1);
    // clearProfileData alone sweeps the list too.
    await clearProfileData('p2', d.data);
    expect(await listDatasets('p2', d)).toEqual([]);
  });

  it('an old manifest that cannot be read is left as it is, and the page can say so; new datasets still work', async () => {
    for (const broken of [
      (m: { cases: unknown[] }) => ({ ...m, cases: [] }),
      (m: { cases: Array<{ caseId: string }> }) => ({ ...m, cases: [m.cases[0], m.cases[0]] }),
      () => null,
    ]) {
      const d = deps();
      const old = await legacy('p1', d);
      const key = profileScope('p1').key('tamias.dicomdataset.v1');
      const bad = JSON.stringify({ ...old, manifest: broken(old.manifest as never) });
      d.legacy.setItem(key, bad);
      expect(await readDatasets('p1', d)).toEqual({ datasets: [], unreadableLegacy: true });
      expect(await listDatasets('p1', d)).toEqual([]);
      expect(d.legacy.getItem(key)).toBe(bad);
      // The example set (or any new dataset) is still added.
      await addExampleDataset('p1', d);
      const after = await readDatasets('p1', d);
      expect(after.datasets.map((e) => e.source)).toEqual(['example']);
      expect(after.unreadableLegacy).toBe(true);
      expect(d.legacy.getItem(key)).toBe(bad);
    }
  });
});

/** Profile data whose next `update` waits until `release()`; `blocked` resolves once it waits. */
function gatedKV(inner: AsyncKV & { keys(): string[] }) {
  let release!: () => void;
  let onBlocked!: () => void;
  const blocked = new Promise<void>((r) => (onBlocked = r));
  const gate = new Promise<void>((r) => (release = r));
  let armed = true;
  let updates = 0;
  const kv: AsyncKV & { keys(): string[] } = {
    ...inner,
    keys: () => inner.keys(),
    update: async (key, fn) => {
      updates++;
      if (armed) {
        armed = false;
        onBlocked();
        await gate;
      }
      return inner.update(key, fn);
    },
  };
  return { kv, blocked, release, updates: () => updates };
}

describe('migration under concurrent reads and writes', () => {
  async function legacy(profileId: string, d: ReturnType<typeof deps>) {
    const r = await buildDicomManifest([header('1.1'), seg('1.1')], 'PATIENT_FOLDER', SALT);
    saveDicomDataset(profileId, toStoredDicomDataset(r, '2026-01-02T03:04:05.000Z'), d.legacy);
  }

  it('two first reads at once move the manifest once', async () => {
    const g = gatedKV(memoryKV());
    const d = deps({ data: g.kv });
    await legacy('p1', d);
    // The first read stops just before its write; the second reads the same empty record and writes.
    const first = listDatasets('p1', d);
    await g.blocked;
    const second = await listDatasets('p1', d);
    g.release();
    const [a] = await Promise.all([first]);
    expect(second).toHaveLength(1);
    expect(a).toHaveLength(1);
    const list = await listDatasets('p1', d);
    expect(list).toHaveLength(1);
    expect(list[0]!.history.map((h) => h.what)).toEqual(['added', 'moved']);
  });

  it('a delete made while a first read is still moving the manifest stays deleted', async () => {
    const g = gatedKV(memoryKV());
    const d = deps({ data: g.kv });
    await legacy('p1', d);
    const pending = listDatasets('p1', d);
    await g.blocked;
    // Another tab moves it, and the person deletes it, before the first read writes.
    const [moved] = await listDatasets('p1', d);
    await deleteDataset('p1', moved!.id, d);
    g.release();
    await pending;
    expect(await listDatasets('p1', d)).toEqual([]);
  });

  it('once moved, a read writes nothing', async () => {
    const g = gatedKV(memoryKV());
    const d = deps({ data: g.kv });
    await legacy('p1', d);
    const first = listDatasets('p1', d);
    await g.blocked;
    g.release();
    await first;
    const writes = g.updates();
    await listDatasets('p1', d);
    await listDatasets('p1', d);
    expect(g.updates()).toBe(writes);
  });
});

describe('the version a comparison used', () => {
  it('is found again after the folder is read again; the current version moves on', async () => {
    const d = deps();
    const e = await addDicomDataset('p1', 'Liver set', await buildDicomManifest([header('1.1'), seg('1.1')], 'x', SALT), d);
    const used = currentVersion(e).id;
    const more = await rebuildDataset('p1', e.id, await buildDicomManifest([header('1.1'), seg('1.1'), header('1.3')], 'x', SALT), d);
    expect(findVersion(more.entry, used)?.manifest.cases).toHaveLength(1);
    expect(currentVersion(more.entry).id).not.toBe(used);
    expect(findVersion(more.entry, 'f'.repeat(64))).toBeNull();
  });

  it('describes itself as "name, version abc123", and says when the dataset changed or went', async () => {
    const d = deps();
    const e = await addDicomDataset('p1', 'Liver set', await buildDicomManifest([header('1.1'), seg('1.1')], 'x', SALT), d);
    const v = currentVersion(e);
    const ref = { id: e.id, name: 'Liver set', version: v.id, fingerprint: v.fingerprint };
    expect(datasetRefText(ref, [e])).toEqual({ text: `Liver set, version ${shortVersion(v.id)}`, note: null, flag: null });
    const more = await rebuildDataset('p1', e.id, await buildDicomManifest([header('1.1'), seg('1.1'), header('1.3')], 'x', SALT), d);
    // A short flag for the folded header, and the full note inside.
    expect(datasetRefText(ref, [more.entry]).flag).toBe('Newer dataset version in Library');
    expect(datasetRefText(ref, [more.entry]).note).toBe(
      `The dataset has a newer version (${shortVersion(currentVersion(more.entry).id)}). This comparison keeps the one it used.`
    );
    await renameDataset('p1', e.id, 'Liver set B', d);
    const renamed = (await listDatasets('p1', d))[0]!;
    expect(datasetRefText(ref, [renamed]).text).toBe(`Liver set B, version ${shortVersion(v.id)}`);
    expect(datasetRefText(ref, [])).toEqual({
      text: `Liver set, version ${shortVersion(v.id)}`,
      note: 'The dataset was deleted from Library. This comparison keeps its results.',
      flag: 'Dataset deleted from Library',
    });
  });

  it('is what the governance bundle and report read, in the shape Evaluate kept', async () => {
    const d = deps();
    const e = await addDicomDataset('p1', 'Liver set', await buildDicomManifest([header('1.1'), seg('1.1')], 'x', SALT), d);
    const v = currentVersion(e);
    const ref = { id: e.id, name: 'Liver set', version: v.id, fingerprint: v.fingerprint };
    const stored = reportDataset([e], ref);
    expect(stored).toEqual({
      schema: 'tamias.dicomdataset.v1',
      builtAt: v.builtAt,
      manifest: v.manifest,
      derivedObjects: v.derivedObjects,
      skipped: v.skipped,
    });
    // Without a comparison: only the dataset moved from Evaluate (as before), never another one.
    expect(reportDataset([e])).toBeNull();
    expect(reportDataset([{ ...e, fromEvaluate: true }])?.manifest).toEqual(v.manifest);
    expect(reportDataset([], ref)).toBeNull();
  });
});
