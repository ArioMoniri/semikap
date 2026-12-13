import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The two example images that are not in this repository (CT_Abdo.nii.gz and
 * mni152.nii.gz, real public images from github.com/niivue/niivue-demo-images;
 * see src/lib/fs/examples.ts for their sources). A test that must finish
 * downloading every example ("Save everything for a demo") answers the
 * browser with these real files. They are fetched once by the test runner,
 * never by the page, and kept in E2E_EXAMPLE_CACHE (or the system's temp
 * folder). The app itself checks each against its listed size and SHA-256.
 *
 * Null when they cannot be fetched (no network for the runner): the test
 * that needs them is skipped and says why.
 */
const IMAGES: Record<string, string> = {
  'CT_Abdo.nii.gz': 'https://raw.githubusercontent.com/niivue/niivue-demo-images/main/CT_Abdo.nii.gz',
  'mni152.nii.gz': 'https://raw.githubusercontent.com/niivue/niivue-demo-images/main/mni152.nii.gz',
};

export async function outsideImages(): Promise<Map<string, Buffer> | null> {
  const dir = process.env.E2E_EXAMPLE_CACHE ?? join(tmpdir(), 'tamias-e2e-examples');
  mkdirSync(dir, { recursive: true });
  const out = new Map<string, Buffer>();
  for (const [name, url] of Object.entries(IMAGES)) {
    const file = join(dir, name);
    if (!existsSync(file)) {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      } catch {
        return null;
      }
    }
    out.set(name, readFileSync(file));
  }
  return out;
}
