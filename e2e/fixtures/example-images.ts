import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The example images that are not in this repository (CT_Abdo.nii.gz and
 * mni152.nii.gz: real public images from github.com/niivue/niivue-demo-images,
 * whose terms are not stated, so they are not committed; see
 * src/lib/fs/examples.ts). Only the test that saves every example and then
 * works offline (e2e/demo-pack.spec.ts) needs them: it is the one exception
 * to "no test uses the network" (e2e/examples-flow.spec.ts). The test runner
 * fetches each once, never the page, checks its size and SHA-256 against the
 * example list, and keeps it in E2E_EXAMPLE_CACHE (CI caches that folder,
 * .github/workflows/ci.yml) or the system's temp folder. A file is written
 * under a temporary name and renamed once whole, and a cached copy that does
 * not match is fetched again.
 */
export const OUTSIDE_FILES = listedFiles().filter((f) => !existsSync(`examples/${f.name}`));

interface ListedFile {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

/**
 * Every file the example list names, read from its source (an e2e spec cannot import the app's
 * modules): name, address, size and SHA-256, each file once.
 */
function listedFiles(): ListedFile[] {
  const src = readFileSync('src/lib/fs/examples.ts', 'utf8');
  const bases = new Map([...src.matchAll(/const (\w+) = '(https:[^']+)';/g)].map((m) => [m[1]!, m[2]!] as const));
  const out = new Map<string, ListedFile>();
  const entry = /name: '([^']+)',\s*description: '[^']*',\s*url: `\$\{(\w+)\}\/([^`]+)`,\s*bytes: ([\d_]+),\s*sha256: '([0-9a-f]{64})'/g;
  for (const m of src.matchAll(entry)) {
    const base = bases.get(m[2]!);
    if (!base) throw new Error(`examples.ts: unknown base ${m[2]}`);
    out.set(m[1]!, { name: m[1]!, url: `${base}/${m[3]}`, bytes: Number(m[4]!.replace(/_/g, '')), sha256: m[5]! });
  }
  if (out.size === 0) throw new Error('examples.ts: no file entries found');
  return [...out.values()];
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export type OutsideImages = { ok: true; images: Map<string, Buffer> } | { ok: false; reason: string };

export async function outsideImages(): Promise<OutsideImages> {
  const dir = process.env.E2E_EXAMPLE_CACHE ?? join(tmpdir(), 'tamias-e2e-examples');
  mkdirSync(dir, { recursive: true });
  const images = new Map<string, Buffer>();
  for (const f of OUTSIDE_FILES) {
    const file = join(dir, f.name);
    const good = (b: Buffer) => b.length === f.bytes && sha256(b) === f.sha256;
    if (existsSync(file) && good(readFileSync(file))) {
      images.set(f.name, readFileSync(file));
      continue;
    }
    let body: Buffer;
    try {
      const res = await fetch(f.url);
      if (!res.ok) return { ok: false, reason: `${f.name}: the server answered ${res.status}` };
      body = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      return { ok: false, reason: `${f.name}: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!good(body)) return { ok: false, reason: `${f.name}: not the listed file (size or SHA-256 differs)` };
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, body);
    try {
      renameSync(part, file);
    } finally {
      rmSync(part, { force: true });
    }
    images.set(f.name, body);
  }
  return { ok: true, images };
}
