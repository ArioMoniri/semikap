/**
 * The model cache folder is shared by every profile. Its sidecar
 * (`<hash>.meta.json`) keeps the first manifest stored and is never
 * overwritten; whether one is there is asked of the folder itself, so a file
 * another tab removed is written again (review of PR 13, round 3).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cacheModel, deleteCachedModel, loadCachedModel } from '../src/lib/fs/opfs';
import { memoryDirectory, setStorageEnv } from '../src/lib/fs/storage-probe';
import { parseManifest } from '../src/lib/inference/manifest';
import { asBytes, type ModelManifest } from '../src/types';

const bytes = asBytes(new Uint8Array(readFileSync('examples/threshold_seg.onnx')));
const base = parseManifest(JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')));
const liver = (version: string, modality: ModelManifest['modality']): ModelManifest => ({ ...base, name: 'Liver', version, modality });

let root: FileSystemDirectoryHandle;
const folder = () => root.getDirectoryHandle('tamias-models');
const sidecarOnDisk = async (hash: string) =>
  JSON.parse(await (await (await (await folder()).getFileHandle(`${hash}.meta.json`)).getFile()).text()) as { manifest: ModelManifest };

describe('the shared model cache sidecar', () => {
  beforeEach(() => {
    root = memoryDirectory('root');
    setStorageEnv({ storage: { getDirectory: async () => root } });
  });
  afterEach(async () => {
    setStorageEnv(null);
  });

  it('keeps the first manifest stored: a later add of the same file never overwrites it', async () => {
    const { hash } = await cacheModel(bytes, liver('2.0', 'MR'));
    await cacheModel(bytes, liver('1.0', 'CT'));
    expect((await sidecarOnDisk(hash)).manifest).toMatchObject({ version: '2.0', modality: 'MR' });
    expect((await loadCachedModel(hash))!.meta.manifest).toMatchObject({ version: '2.0', modality: 'MR' });
  });

  it('writes it again when it is gone, even if this session read it before', async () => {
    const { hash } = await cacheModel(bytes, liver('2.0', 'MR'));
    expect((await loadCachedModel(hash))!.meta.manifest.version).toBe('2.0');
    // Another tab removes the model; this tab still has the sidecar in memory.
    await (await folder()).removeEntry(`${hash}.meta.json`);
    await (await folder()).removeEntry(`${hash}.onnx`);
    await cacheModel(bytes, liver('1.0', 'CT'));
    expect((await sidecarOnDisk(hash)).manifest).toMatchObject({ version: '1.0', modality: 'CT' });
    expect((await loadCachedModel(hash))!.meta.manifest.version).toBe('1.0');
  });

  it('writes it again after this tab removed the model', async () => {
    const { hash } = await cacheModel(bytes, liver('2.0', 'MR'));
    await deleteCachedModel(hash);
    await cacheModel(bytes, liver('1.0', 'CT'));
    expect((await sidecarOnDisk(hash)).manifest.version).toBe('1.0');
  });
});
