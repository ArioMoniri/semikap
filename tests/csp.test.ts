/**
 * Content-Security-Policy guard for both shells: the browser PWA (the meta tag
 * in index.html) and the desktop app (app.security.csp in tauri.conf.json).
 *
 *  - The two policies allow the same network hosts.
 *  - Scripts come from the app itself only: no CDN in script-src.
 *  - connect-src lists exactly the hosts the app downloads from (examples,
 *    Hugging Face models, the IDC DICOMweb proxy, the IDC open-data bucket for catalogue
 *    datasets); a new host needs a reason
 *    and an update here.
 *  - Hosts of removed features (TotalSegmentator ran Pyodide from jsDelivr and
 *    installed wheels from PyPI) stay out.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (f: string) => readFileSync(f, 'utf8');

const webCsp =
  read('index.html').match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? '';
const desktopCsp = (
  JSON.parse(read('src-tauri/tauri.conf.json')) as { app: { security: { csp: string } } }
).app.security.csp;

function directive(policy: string, name: string): string[] {
  const d = policy
    .split(';')
    .map((s) => s.trim().split(/\s+/))
    .find((parts) => parts[0] === name);
  return d ? d.slice(1) : [];
}

// Network origins, leaving out the Tauri IPC / custom-protocol origins (*.localhost).
const externalHosts = (sources: string[]) =>
  sources.filter((s) => /^https?:\/\//.test(s) && !/^https?:\/\/[^/]*localhost$/.test(s)).sort();

const POLICIES = [
  ['index.html', webCsp],
  ['tauri.conf.json', desktopCsp],
] as const;

const ALLOWED_CONNECT_HOSTS = [
  // Example kit downloads (src/lib/fs/examples.ts).
  'https://raw.githubusercontent.com',
  // Model downloads (SAM presets, foundation models) and the storage CDNs they redirect to.
  'https://huggingface.co',
  'https://*.huggingface.co',
  'https://cdn-lfs.huggingface.co',
  'https://cdn-lfs-us-1.huggingface.co',
  'https://*.xethub.hf.co',
  'https://cas-bridge.xethub.hf.co',
  'https://*.cdn.hf.co',
  // Imaging Data Commons DICOMweb proxy (src/lib/idc/dicomweb.ts).
  'https://proxy.imaging.datacommons.cancer.gov',
  // Imaging Data Commons API: collections and study / series search (src/lib/idc/dicomweb.ts).
  'https://api.imaging.datacommons.cancer.gov',
  // Imaging Data Commons open-data bucket: the catalogue datasets' CT series and reference
  // segmentations (src/lib/catalogue/idc-files.ts, issue #192 slice S9). Each file is checked
  // against the size and checksum the catalogue pins before it is kept; nothing is uploaded.
  'https://idc-open-data.s3.amazonaws.com',
].sort();

const REMOVED_HOSTS = [
  'cdn.jsdelivr.net',
  'files.pythonhosted.org',
  'pypi.org',
  'unpkg.com',
  'cdnjs.cloudflare.com',
];

describe('Content-Security-Policy', () => {
  it('both policies are present', () => {
    expect(webCsp).toMatch(/^default-src /);
    expect(desktopCsp).toMatch(/^default-src /);
  });

  it('web and desktop allow the same network hosts', () => {
    for (const name of ['default-src', 'connect-src', 'script-src', 'worker-src', 'img-src']) {
      expect(directive(desktopCsp, name), name).toEqual(directive(webCsp, name));
    }
  });

  it.each(POLICIES)('%s: script-src loads no third-party script', (_file, policy) => {
    expect(directive(policy, 'script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });

  it.each(POLICIES)('%s: connect-src allows exactly the download hosts', (_file, policy) => {
    expect(externalHosts(directive(policy, 'connect-src'))).toEqual(ALLOWED_CONNECT_HOSTS);
  });

  it.each(POLICIES)('%s: no host of a removed feature (Pyodide, PyPI, CDNs)', (_file, policy) => {
    for (const host of REMOVED_HOSTS) expect(policy).not.toContain(host);
  });

  it('every host the example downloaders fetch from is allowed', () => {
    const urls = ['src/lib/fs/examples.ts'].flatMap(
      (f) => read(f).match(/https:\/\/[a-z0-9.-]+/g) ?? []
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const origin of new Set(urls)) expect(ALLOWED_CONNECT_HOSTS).toContain(origin);
  });

  it('the catalogue dataset downloader fetches from the allowed bucket only', () => {
    const urls = read('src/lib/catalogue/idc-files.ts').match(/https:\/\/[a-z0-9.-]+/g) ?? [];
    expect([...new Set(urls)]).toEqual(['https://idc-open-data.s3.amazonaws.com']);
    for (const origin of urls) expect(ALLOWED_CONNECT_HOSTS).toContain(origin);
  });
});
