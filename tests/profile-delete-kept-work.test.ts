import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

/*
 * Deleting a profile removes the masks it kept for Restore your work (#152),
 * and its folder, and leaves another profile's copy alone. The mask is cut
 * from the real head and neck CT that comes with the app
 * (examples/CT_AVM.nii.gz): its bright voxels, as a threshold tool writes them.
 */
vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: { clearViewer: () => undefined, isOpening: () => false } }));

const { memoryDirectory } = await import('../src/lib/fs/storage-probe');
const { keepWork, savedWork } = await import('../src/lib/state/saved-work');
const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');
const { memoryKV } = await import('../src/lib/state/profile-data');
const { readNifti } = await import('../src/lib/ohif/volume-readers');

async function folders(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (h.kind === 'directory') out.push(name);
  }
  return out;
}

describe('deleting a profile (#152)', () => {
  it('removes its kept masks and their folder; another profile keeps its own', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
    const mask = new Uint8Array(vol.voxels.length);
    for (let i = 0; i < mask.length; i++) if (vol.voxels[i]! > 300) mask[i] = 1;
    const root = memoryDirectory('tamias-unsaved-work');
    const work = {
      target: { kind: 'example', exampleId: 'shipped-ct' } as const,
      name: 'CT_AVM.nii.gz',
      segmentations: [{ name: 'Hand drawn', dims: vol.dims, segments: [{ index: 1, label: 'Vessel' }], labels: mask }],
    };
    await keepWork('reader-2', work, { root });
    await keepWork('local', work, { root });
    expect((await folders(root)).length).toBe(2);

    await deleteProfileAndData('reader-2', {
      data: memoryKV(),
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
      savedWorkRoot: root,
    });

    expect(await savedWork('reader-2', { root })).toBeNull();
    expect((await folders(root)).length).toBe(1);
    expect((await savedWork('local', { root }))?.name).toBe('CT_AVM.nii.gz');
  });
});
