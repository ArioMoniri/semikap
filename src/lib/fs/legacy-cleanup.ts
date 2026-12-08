/**
 * Browser storage earlier versions used and nothing reads any more.
 *
 *  - tamias-pathology-examples: the pathology example kit, once downloaded into
 *    OPFS; it now comes with the app (lib/fs/bundled-examples.ts).
 *
 * Removed at startup, best effort: a missing folder or blocked storage is fine.
 */
import { opfsRoot } from './storage-probe';

const LEGACY_FOLDERS = ['tamias-pathology-examples'];

export async function removeLegacyExampleFolders(
  root: () => Promise<FileSystemDirectoryHandle | null> = opfsRoot,
): Promise<void> {
  try {
    const dir = await root();
    if (!dir) return;
    for (const name of LEGACY_FOLDERS) await dir.removeEntry(name, { recursive: true }).catch(() => undefined);
  } catch {
    /* storage blocked (private window): nothing was stored there either */
  }
}
