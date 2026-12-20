import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { memoryDirectory } from '../src/lib/fs/storage-probe';
import {
  dropSavedWork,
  keepWork,
  savedLabels,
  savedWork,
  savedWorkBytes,
  studyKey,
  type WorkToKeep,
} from '../src/lib/state/saved-work';
import { readNifti } from '../src/lib/ohif/volume-readers';
import type { Vec3 } from '../src/lib/ohif/geometry';

/*
 * Masks kept on the device for "Restore your work" (#152). The mask is cut
 * from the real head and neck CT that comes with the app
 * (examples/CT_AVM.nii.gz): its bright voxels (vessels and bone), as a
 * threshold tool would write them, with a second label on part of them.
 */
let dims: Vec3;
let mask: Uint8Array;
let wide: Uint16Array;

beforeAll(async () => {
  const vol = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
  dims = vol.dims;
  mask = new Uint8Array(vol.voxels.length);
  wide = new Uint16Array(vol.voxels.length);
  for (let i = 0; i < vol.voxels.length; i++) {
    const v = vol.voxels[i]!;
    if (v > 300) mask[i] = i % 2 === 0 ? 1 : 2;
    if (v > 600) wide[i] = 300;
  }
});

const example = { kind: 'example', exampleId: 'shipped-ct' } as const;

function work(over: Partial<WorkToKeep> = {}): WorkToKeep {
  return {
    target: example,
    name: 'CT_AVM.nii.gz',
    segmentations: [
      { name: 'Hand drawn', dims, segments: [{ index: 1, label: 'Lesion' }, { index: 2, label: 'Vessel' }], labels: mask },
      { name: 'Wide', dims, segments: [{ index: 300, label: 'Bone' }], labels: wide },
    ],
    ...over,
  };
}

/** Every file name under a folder, with its folder. */
async function fileNames(dir: FileSystemDirectoryHandle, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (h.kind === 'directory') out.push(...(await fileNames(h as FileSystemDirectoryHandle, `${prefix}${name}/`)));
    else out.push(`${prefix}${name}`);
  }
  return out;
}

describe('masks kept on the device (#152)', () => {
  it('reads back what was kept, voxel for voxel, 8- and 16-bit', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    expect(await keepWork('local', work(), { root })).toBe('kept');
    const saved = await savedWork('local', { root });
    expect(saved?.name).toBe('CT_AVM.nii.gz');
    expect(saved?.target).toEqual(example);
    expect(saved?.studyKey).toBe(await studyKey(example));
    expect(saved?.segmentations.map((s) => s.name)).toEqual(['Hand drawn', 'Wide']);
    const [a, b] = saved!.segmentations;
    const back = await savedLabels('local', a!, { root });
    expect(back).toBeInstanceOf(Uint8Array);
    expect(back.length).toBe(mask.length);
    expect(Buffer.from(back.buffer, back.byteOffset, back.byteLength).equals(Buffer.from(mask))).toBe(true);
    const backWide = await savedLabels('local', b!, { root });
    expect(backWide).toBeInstanceOf(Uint16Array);
    expect(Array.from(backWide).every((v, i) => v === wide[i])).toBe(true);
    expect(b!.segments).toEqual([{ index: 300, label: 'Bone' }]);
    expect(b!.dims).toEqual(dims);
    // Compressed: the CT's mask takes far less room than its voxels.
    expect(await savedWorkBytes('local', { root })).toBeLessThan(mask.length / 4);
  });

  it('names its files by hashes only: no file name, study text or profile name in them', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    const idc = { kind: 'idc', studyInstanceUID: '1.2.840.113654.2.55.1', seriesInstanceUID: '1.2.840.113654.2.55.2' } as const;
    await keepWork('Dr Smith', work({ target: idc, name: 'Jane Doe CT chest' }), { root });
    const names = await fileNames(root);
    expect(names.length).toBe(3);
    for (const n of names) {
      expect(n).toMatch(/^p-[0-9a-f]{24}\/[0-9a-f]{64}(?:-[0-9a-z]+-\d+\.bin|\.json)$/);
      expect(n).not.toMatch(/Smith|Jane|1\.2\.840|CT/);
    }
  });

  it('keeps one study per profile: new work replaces the older copy and its files', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    const other = { kind: 'example', exampleId: 'liver' } as const;
    await keepWork('local', work({ target: other, name: 'liver.nii.gz', segmentations: [work().segmentations[0]!] }), { root });
    const saved = await savedWork('local', { root });
    expect(saved?.target).toEqual(other);
    expect((await fileNames(root)).length).toBe(2);
    // Another profile has its own copy and does not see this one.
    expect(await savedWork('reader-2', { root })).toBeNull();
  });

  it('removes the copy on Discard, and only the given study when one is named', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    await dropSavedWork('local', { root, studyKey: await studyKey({ kind: 'example', exampleId: 'liver' }) });
    expect(await savedWork('local', { root })).not.toBeNull();
    await dropSavedWork('local', { root, studyKey: await studyKey(example) });
    expect(await savedWork('local', { root })).toBeNull();
    expect(await fileNames(root)).toEqual([]);
    await keepWork('local', work(), { root });
    await dropSavedWork('local', { root });
    expect(await savedWork('local', { root })).toBeNull();
  });

  it('keeps nothing without a profile, without storage, or past the size limit', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    expect(await keepWork(null, work(), { root })).toBe('no-storage');
    expect(await keepWork('local', work(), { root: null })).toBe('no-storage');
    expect(await keepWork('local', work(), { root, maxBytes: mask.length })).toBe('too-large');
    expect(await savedWork('local', { root })).toBeNull();
  });

  it('a copy whose mask file is gone or damaged is not offered', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    const names = await fileNames(root);
    const bin = names.find((n) => n.endsWith('.bin'))!;
    const [folder, file] = bin.split('/');
    await (await root.getDirectoryHandle(folder!)).removeEntry(file!);
    expect(await savedWork('local', { root })).toBeNull();
  });

  it('gives the same key for the same study, another for another', async () => {
    expect(await studyKey(example)).toBe(await studyKey({ exampleId: 'shipped-ct', kind: 'example' }));
    expect(await studyKey(example)).not.toBe(await studyKey({ kind: 'example', exampleId: 'liver' }));
    expect(await studyKey(example)).toMatch(/^[0-9a-f]{64}$/);
  });
});
