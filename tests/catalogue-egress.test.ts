/**
 * Network rules for the model catalogue (issue #192, slice S8), checked on the sources:
 *
 *  - Only src/lib/catalogue/download.ts calls fetch(), once, without cookies, and it refuses
 *    a redirect off the Hugging Face hosts (the ones both Content-Security-Policies allow).
 *  - Slice S9 adds src/lib/catalogue/idc-files.ts: the dataset downloader. It reads from the
 *    IDC open-data bucket only, without cookies, refuses any redirect, sends nothing, and
 *    runs from the Run models sheet's button only.
 *  - The download runs from the Add model sheet's button only, never on its own.
 *  - The catalogue names no host outside huggingface.co to download from: the GitHub
 *    release and Zenodo pages are provenance, shown as links, never fetched.
 *  - Nothing in the catalogue or its Library code sends anything about the open images.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) collect(p, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
  }
  return out;
}
const read = (f: string) => readFileSync(f, 'utf8');
const FETCH = /\bfetch\s*\(/;

describe('model catalogue egress', () => {
  it('only download.ts calls fetch() in the catalogue and the Library code', () => {
    const files = [...collect('src/lib/catalogue'), ...collect('src/lib/registry'), ...collect('src/components/library'), 'src/lib/inference/run-inputs.ts'];
    expect(files.filter((f) => FETCH.test(read(f))).sort()).toEqual([
      'src/lib/catalogue/download.ts',
      'src/lib/catalogue/idc-files.ts',
    ]);
  });

  it('download.ts fetches once, without cookies, and checks the final host', () => {
    const src = read('src/lib/catalogue/download.ts');
    const calls = src.match(/\bfetch\s*\([^;]*/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(src).toMatch(/fetchImpl\(url, \{ signal, credentials: 'omit', \.\.\.\(Object\.keys\(headers\)\.length \? \{ headers \} : \{\}\) \}\)/);
    expect(src).toMatch(/const host = new URL\(res\.url \|\| url\)\.host;\s*if \(!isHfHost\(host\)\) throw/);
    expect(src).toMatch(/if \(new URL\(url\)\.host !== 'huggingface\.co'\) throw/);
    // It sends nothing: no body, no method other than GET. Its one header is the user's own Hugging
    // Face token for a gated repository, which hubAuthHeaders gives for https://huggingface.co only (#372).
    expect(src).not.toMatch(/method:|body:/);
    const sent = src.split('\n').filter((l) => /\bheaders\b/.test(l) && !/res\.headers\.get/.test(l)).map((l) => l.trim());
    expect(sent).toEqual([
      'const headers = hubAuthHeaders(url, token);',
      "return await fetchImpl(url, { signal, credentials: 'omit', ...(Object.keys(headers).length ? { headers } : {}) });",
    ]);
    expect(src).toMatch(/const headers = hubAuthHeaders\(url, token\);/);
  });

  it('the pathology catalogue downloads through fetchPinned only, from its Get button', () => {
    const src = read('src/lib/pathology/catalog-download.ts');
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).toMatch(/await fetchPinned\(catalogueFileUrl\(e, pin\), pin,/);
    const users = [...collect('src/components'), ...collect('src/lib')].filter(
      (f) => !f.endsWith('pathology/catalog-download.ts') && /\bgetCatalogueModel\b/.test(read(f))
    );
    expect(users).toEqual(['src/components/pathology/PathologyModelCatalog.tsx']);
    const ui = read('src/components/pathology/PathologyModelCatalog.tsx');
    expect(ui).not.toMatch(/useEffect\([^)]*\bget\(\)/s);
    expect(ui).toMatch(/onClick=\{\(\) => void get\(\)\}/);
  });

  it('the download runs from a button handler of the Add model sheet only', () => {
    const users = [...collect('src/components'), ...collect('src/lib')].filter(
      (f) => !f.endsWith('catalogue/download.ts') && /\bdownloadCatalogueModel\b/.test(read(f))
    );
    expect(users).toEqual(['src/components/library/AddModelSheet.tsx']);
    const sheet = read('src/components/library/AddModelSheet.tsx');
    expect(sheet).not.toMatch(/useEffect\([^)]*downloadCatalogue/s);
    expect(sheet).toMatch(/onClick=\{\(\) => void downloadCatalogue\(\)\}/);
  });

  it('the catalogue reads files from huggingface.co only', () => {
    const src = read('src/lib/catalogue/models.ts');
    const urls = src.match(/https?:\/\/[^'"`\s)]+/g) ?? [];
    // Provenance links (shown, not fetched) are the only other hosts.
    const hosts = new Set(urls.map((u) => new URL(u).host));
    expect([...hosts].sort()).toEqual(['github.com', 'zenodo.org']);
    expect(src).toMatch(/return hfResolveUrl\(m\.repo, f\.path, m\.revision\);/);
  });

  it('idc-files.ts reads from the IDC open-data bucket only, without cookies or redirects', () => {
    const src = read('src/lib/catalogue/idc-files.ts');
    const urls = src.match(/https?:\/\/[^'"`\s)]+/g) ?? [];
    expect([...new Set(urls.map((u) => new URL(u).host))]).toEqual(['idc-open-data.s3.amazonaws.com']);
    // One request helper: GET without cookies, no redirect, refused off the bucket.
    const calls = src.match(/\bfetchImpl\s*\([^;]*/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/fetchImpl\(url, \{ credentials: 'omit', redirect: 'error'/);
    expect(src).toMatch(/if \(!url\.startsWith\(`\$\{IDC_BUCKET\}\/`\)\) throw/);
    expect(src).toMatch(/export const IDC_BUCKET = 'https:\/\/idc-open-data\.s3\.amazonaws\.com';/);
    expect(src).not.toMatch(/method:|body:|headers:/);
  });

  it('dataset downloads run from a button of the Run models sheet only', () => {
    const users = [...collect('src/components'), ...collect('src/lib')].filter(
      (f) => !f.startsWith('src/lib/catalogue/') && /\brunCatalogueBatch\b/.test(read(f))
    );
    expect(users).toEqual(['src/components/library/CatalogueRunSheet.tsx']);
    const sheet = read('src/components/library/CatalogueRunSheet.tsx');
    expect(sheet).not.toMatch(/useEffect\([^)]*runCatalogue/s);
    expect(sheet).toMatch(/onClick=\{\(\) => void start\(\)\}/);
  });
});
