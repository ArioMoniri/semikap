/**
 * The pathology example kit used to be downloaded into OPFS
 * ("tamias-pathology-examples"); it now comes with the app. The old copy is
 * removed once at startup, and any failure is ignored.
 */
import { describe, expect, it, vi } from 'vitest';
import { removeLegacyExampleFolders } from '../src/lib/fs/legacy-cleanup';

describe('removeLegacyExampleFolders', () => {
  it('removes the old pathology examples folder, recursively', async () => {
    const removeEntry = vi.fn(async () => undefined);
    await removeLegacyExampleFolders(async () => ({ removeEntry }) as unknown as FileSystemDirectoryHandle);
    expect(removeEntry).toHaveBeenCalledWith('tamias-pathology-examples', { recursive: true });
  });

  it('ignores a missing folder, a blocked storage and no storage at all', async () => {
    const missing = vi.fn(async () => {
      throw new DOMException('not found', 'NotFoundError');
    });
    await expect(removeLegacyExampleFolders(async () => ({ removeEntry: missing }) as unknown as FileSystemDirectoryHandle)).resolves.toBeUndefined();
    await expect(removeLegacyExampleFolders(async () => null)).resolves.toBeUndefined();
    await expect(
      removeLegacyExampleFolders(async () => {
        throw new Error('SecurityError');
      }),
    ).resolves.toBeUndefined();
  });
});
