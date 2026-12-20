import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryDirectory } from '../src/lib/fs/storage-probe';
import {
  dropSavedWork,
  keepWork,
  savedLabels,
  savedWork,
  savedWorkBytes,
  studyKey,
  type SavedWork,
  type WorkToKeep,
} from '../src/lib/state/saved-work';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { applySegmentOrigins, SegmentProvenance } from '../src/lib/ohif/seg-provenance';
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

/** Folder names directly under a folder. */
async function folderNames(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (h.kind === 'directory') out.push(name);
  }
  return out;
}

/**
 * The folder, with every file write recorded by name; `failOn(name, n)` makes
 * the write of a file throw as a full device does (n: earlier writes of any file).
 */
function countingWrites(root: FileSystemDirectoryHandle) {
  const state = { writes: [] as string[], failOn: (_name: string, _n: number) => false, root: root };
  let n = 0;
  const wrapDir = (dir: FileSystemDirectoryHandle): FileSystemDirectoryHandle =>
    new Proxy(dir, {
      get(target, prop) {
        if (prop === 'getDirectoryHandle') {
          return async (name: string, o?: FileSystemGetDirectoryOptions) => wrapDir(await target.getDirectoryHandle(name, o));
        }
        if (prop === 'getFileHandle') {
          return async (name: string, o?: FileSystemGetFileOptions) => {
            const fh = await target.getFileHandle(name, o);
            return new Proxy(fh, {
              get(t, p) {
                if (p === 'createWritable') {
                  return async () => {
                    const w = await t.createWritable();
                    return {
                      write: async (d: FileSystemWriteChunkType) => {
                        if (state.failOn(name, n)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
                        n++;
                        state.writes.push(name);
                        return w.write(d);
                      },
                      close: () => w.close(),
                      abort: () => w.abort(),
                    };
                  };
                }
                const v = Reflect.get(t, p, t) as unknown;
                return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
              },
            });
          };
        }
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  state.root = wrapDir(root);
  return state;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('masks kept on the device (#152)', () => {
  it('reads back what was kept, voxel for voxel, 8- and 16-bit', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    expect((await keepWork('local', work(), { root })).status).toBe('kept');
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

  it('keeps one study per profile: new work replaces the copy this visit wrote, and its files', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    const other = { kind: 'example', exampleId: 'liver' } as const;
    const r = await keepWork('local', work({ target: other, name: 'liver.nii.gz', segmentations: [work().segmentations[0]!] }), {
      root,
      replaces: await studyKey(example),
    });
    expect(r.status).toBe('kept');
    const saved = await savedWork('local', { root });
    expect(saved?.target).toEqual(other);
    expect((await fileNames(root)).length).toBe(2);
    // Another profile has its own copy and does not see this one.
    expect(await savedWork('reader-2', { root })).toBeNull();
  });

  it('never replaces a copy an earlier visit left (still offered): new work is not written, the copy stays as it was', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    const before = await fileNames(root);
    const pending = await savedWork('local', { root });
    const other = { kind: 'example', exampleId: 'liver' } as const;
    // Another study, and the same study again: neither may take the earlier copy's place.
    expect((await keepWork('local', work({ target: other, name: 'liver.nii.gz' }), { root })).status).toBe('pending');
    expect((await keepWork('local', work(), { root })).status).toBe('pending');
    expect((await keepWork('local', work({ target: other }), { root, replaces: await studyKey(other) })).status).toBe('pending');
    expect(await fileNames(root)).toEqual(before);
    expect(await savedWork('local', { root })).toEqual(pending);
    const back = await savedLabels('local', pending!.segmentations[0]!, { root });
    expect(Buffer.from(back.buffer, back.byteOffset, back.byteLength).equals(Buffer.from(mask))).toBe(true);
    // Once it is discarded, new work is kept again.
    await dropSavedWork('local', { root });
    expect((await keepWork('local', work({ target: other }), { root })).status).toBe('kept');
  });

  it('past the size limit, an earlier visit\'s copy stays; only this visit\'s own older copy goes', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    const pending = await savedWork('local', { root });
    const before = await fileNames(root);
    const other = { kind: 'example', exampleId: 'liver' } as const;
    // Too large, and another visit's copy is here: nothing goes.
    const r = await keepWork('local', work({ target: other }), { root, maxBytes: mask.length });
    expect(r.status).not.toBe('kept');
    expect(await fileNames(root)).toEqual(before);
    expect(await savedWork('local', { root })).toEqual(pending);
    // This visit's own copy of the same study, now too large: it no longer matches the masks and goes.
    expect((await keepWork('local', work(), { root, maxBytes: mask.length, replaces: await studyKey(example) })).status).toBe('too-large');
    expect(await savedWork('local', { root })).toBeNull();
  });

  it('keeps the file of a segmentation that did not change: it is not written again', async () => {
    const counted = countingWrites(memoryDirectory('tamias-unsaved-work'));
    const root = counted.root;
    const first = await keepWork('local', work(), { root });
    if (first.status !== 'kept') throw new Error(first.status);
    const [a, b] = first.saved.segmentations;
    expect(counted.writes.filter((n) => n.endsWith('.bin')).length).toBe(2);
    counted.writes.length = 0;
    // The second segmentation changed; the first did not.
    const changed = new Uint16Array(wide);
    changed[0] = 300;
    const segs = work().segmentations;
    const second = await keepWork(
      'local',
      work({ segmentations: [{ ...segs[0]!, labels: undefined, reuse: a! }, { ...segs[1]!, labels: changed }] }),
      { root, replaces: first.saved.studyKey }
    );
    if (second.status !== 'kept') throw new Error(second.status);
    expect(counted.writes.filter((n) => n.endsWith('.bin'))).toEqual([second.saved.segmentations[1]!.file]);
    expect(second.saved.segmentations[0]!.file).toBe(a!.file);
    expect(second.saved.segmentations[1]!.file).not.toBe(b!.file);
    // The earlier file of the changed one is gone, the reused one stays and reads back.
    const names = await fileNames(root);
    expect(names.some((n) => n.endsWith(b!.file))).toBe(false);
    expect(names.length).toBe(3);
    const back = await savedLabels('local', (await savedWork('local', { root }))!.segmentations[0]!, { root });
    expect(Buffer.from(back.buffer, back.byteOffset, back.byteLength).equals(Buffer.from(mask))).toBe(true);
  });

  it('a file to reuse that is gone asks for the masks again', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    const first = await keepWork('local', work(), { root });
    if (first.status !== 'kept') throw new Error(first.status);
    const a = first.saved.segmentations[0]!;
    const folder = (await fileNames(root))[0]!.split('/')[0]!;
    await (await root.getDirectoryHandle(folder)).removeEntry(a.file);
    const segs = work().segmentations;
    const r = await keepWork('local', work({ segmentations: [{ ...segs[0]!, labels: undefined, reuse: a }] }), { root, replaces: first.saved.studyKey });
    expect(r.status).toBe('stale');
  });

  it('when the device refuses a write (full), the files of that attempt go and the copy before it stays', async () => {
    const counted = countingWrites(memoryDirectory('tamias-unsaved-work'));
    const root = counted.root;
    const first = await keepWork('local', work(), { root });
    if (first.status !== 'kept') throw new Error(first.status);
    const before = await fileNames(root);
    // The second mask file of the next attempt does not fit.
    counted.failOn = (name, n) => name.endsWith('-1.bin') && n > 0;
    const changed = new Uint8Array(mask);
    changed[0] = 1;
    const r = await keepWork('local', work({ segmentations: [{ ...work().segmentations[0]!, labels: changed }, work().segmentations[1]!] }), {
      root,
      replaces: first.saved.studyKey,
    });
    expect(r.status).toBe('failed');
    expect(await fileNames(root)).toEqual(before);
    expect(await savedWork('local', { root })).toEqual(first.saved);
  });

  it('keeps where each segment came from and the image grid with the masks', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    const algorithm = { name: 'TotalSegmentator', version: '2.4.0' };
    const segs = work().segmentations;
    const grid = { spacing: [0.7, 0.7, 2] as Vec3, direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    await keepWork(
      'local',
      work({
        grid,
        segmentations: [
          { ...segs[0]!, origins: [{ index: 1, origin: { type: 'AUTOMATIC', algorithm } }, { index: 2, origin: { type: 'SEMIAUTOMATIC', algorithm, edited: true } }] },
          segs[1]!,
        ],
      }),
      { root }
    );
    const saved = (await savedWork('local', { root })) as SavedWork;
    expect(saved.grid).toEqual(grid);
    expect(saved.segmentations[0]!.origins).toEqual([
      { index: 1, origin: { type: 'AUTOMATIC', algorithm } },
      { index: 2, origin: { type: 'SEMIAUTOMATIC', algorithm, edited: true } },
    ]);
    expect(saved.segmentations[1]!.origins).toBeUndefined();
  });

  it('removes the copy on Discard, and only the given study when one is named', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    await dropSavedWork('local', { root, studyKey: await studyKey({ kind: 'example', exampleId: 'liver' }) });
    expect(await savedWork('local', { root })).not.toBeNull();
    await dropSavedWork('local', { root, studyKey: await studyKey(example) });
    expect(await savedWork('local', { root })).toBeNull();
    expect(await fileNames(root)).toEqual([]);
    // The profile's folder goes with its last file.
    expect(await folderNames(root)).toEqual([]);
    await keepWork('local', work(), { root });
    await dropSavedWork('local', { root });
    expect(await savedWork('local', { root })).toBeNull();
  });

  it('keeps nothing without a profile, without storage, or past the size limit', async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    expect((await keepWork(null, work(), { root })).status).toBe('no-storage');
    expect((await keepWork('local', work(), { root: null })).status).toBe('no-storage');
    expect((await keepWork('local', work(), { root, maxBytes: mask.length })).status).toBe('too-large');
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

  it('a raw mask file with one byte changed (same size) is refused on read: its SHA-256 no longer matches', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const root = memoryDirectory('tamias-unsaved-work');
    await keepWork('local', work(), { root });
    const saved = (await savedWork('local', { root }))!;
    const seg = saved.segmentations[0]!;
    expect(seg.encoding).toBe('raw');
    const folder = (await fileNames(root))[0]!.split('/')[0]!;
    const fh = await (await root.getDirectoryHandle(folder)).getFileHandle(seg.file);
    const bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
    const at = bytes.findIndex((v) => v === 1);
    bytes[at] = 2;
    const w = await fh.createWritable();
    await w.write(bytes);
    await w.close();
    // Same size: still listed, but its voxels are not given back.
    expect((await savedWork('local', { root }))?.segmentations[0]?.stored).toBe(bytes.length);
    await expect(savedLabels('local', seg, { root })).rejects.toThrow('The kept copy could not be read.');
  });

  it("Restore puts back where each segment came from: a model's untouched segment exports AUTOMATIC, an edit after it SEMIAUTOMATIC", async () => {
    const root = memoryDirectory('tamias-unsaved-work');
    const model = { name: 'TotalSegmentator', version: '2.4.0' };
    // In the viewer: a model wrote the mask, then a person took one voxel out of segment 2.
    const viewer = new SegmentProvenance();
    viewer.recordWrite('s1', model, mask, [1, 2]);
    viewer.markModified('s1');
    const drawn = new Uint8Array(mask);
    drawn[drawn.indexOf(2)] = 0;
    const origins = viewer.origins('s1', [1, 2], drawn);
    expect(origins.get(1)?.type).toBe('AUTOMATIC');
    expect(origins.get(2)?.type).toBe('SEMIAUTOMATIC');
    const segs = work().segmentations;
    await keepWork('local', work({ segmentations: [{ ...segs[0]!, labels: drawn, origins: [...origins].map(([index, origin]) => ({ index, origin })) }] }), { root });

    // After a reload: the mask is written into a new segmentation and its origins put back.
    const saved = (await savedWork('local', { root }))!;
    const seg = saved.segmentations[0]!;
    const labels = await savedLabels('local', seg, { root });
    const restored = new SegmentProvenance();
    restored.recordRestored('r1', new Map(seg.origins!.map((o) => [o.index, o.origin])), labels);
    restored.markModified('r1'); // the viewer reports the write as a change
    const exported = (current: ArrayLike<number>) => {
      const dataset = { SegmentSequence: [{ SegmentNumber: '1' }, { SegmentNumber: '2' }] };
      applySegmentOrigins(dataset, restored.origins('r1', [1, 2], current));
      return dataset.SegmentSequence as Record<string, unknown>[];
    };
    const [one, two] = exported(labels);
    expect(one!.SegmentAlgorithmType).toBe('AUTOMATIC');
    expect(one!.SegmentAlgorithmName).toBe('TotalSegmentator 2.4.0');
    expect(two!.SegmentAlgorithmType).toBe('SEMIAUTOMATIC');
    // A person changes segment 1 after the restore: it is SEMIAUTOMATIC from then on, the model still named.
    const edited = new Uint8Array(labels);
    edited[edited.indexOf(1)] = 0;
    const [oneAfter, twoAfter] = exported(edited);
    expect(oneAfter!.SegmentAlgorithmType).toBe('SEMIAUTOMATIC');
    expect(oneAfter!.SegmentAlgorithmName).toBe('TotalSegmentator 2.4.0');
    expect(twoAfter!.SegmentAlgorithmType).toBe('SEMIAUTOMATIC');
  });

  it('gives the same key for the same study, another for another', async () => {
    expect(await studyKey(example)).toBe(await studyKey({ exampleId: 'shipped-ct', kind: 'example' }));
    expect(await studyKey(example)).not.toBe(await studyKey({ kind: 'example', exampleId: 'liver' }));
    expect(await studyKey(example)).toMatch(/^[0-9a-f]{64}$/);
  });
});
