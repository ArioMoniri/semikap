/**
 * The model catalogue (ported from v0.16.2's src/lib/catalog/catalog.ts, commits 3caeff8,
 * 8df696b and 1eb40a3; issue #192, slice S8): every file pinned by SHA-256 and size, every
 * download from a host both Content-Security-Policies already allow, at a fixed revision.
 *
 * The pins are those of the zenodo-models-v1 release of the export workflow, which the Hugging
 * Face mirror holds byte for byte (same SHA-256 and sizes in its file list).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { catalogueDownloadBytes, catalogueFileUrl, catalogueModel, MODEL_CATALOGUE } from '../src/lib/catalogue/models';
import { formatBytes } from '../src/lib/ui/format';

const webCsp = readFileSync('index.html', 'utf8').match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? '';
const desktopCsp = (JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')) as { app: { security: { csp: string } } }).app.security.csp;
const connectSrc = (policy: string) =>
  policy
    .split(';')
    .map((s) => s.trim().split(/\s+/))
    .find((p) => p[0] === 'connect-src')!
    .slice(1);

/** Whether a CSP source list allows the origin (exact, or a `https://*.` wildcard). */
function allowed(sources: string[], url: string): boolean {
  const { protocol, host } = new URL(url);
  return sources.some((s) => {
    const m = /^(https?:)\/\/(\*\.)?(.+)$/.exec(s);
    if (!m || m[1] !== protocol) return false;
    return m[2] ? host.endsWith(`.${m[3]}`) : host === m[3];
  });
}

const FOLD_SHAS = [
  '803176c487041d9186f757e9f3b660d428a158a44a1d2207fe5c182643efe5e7',
  '1843c1a706bae45b16401997f40569148a2e6f5773275a589aa326db694cf292',
  '03494e90147f71e3872fda193bb449c14b9d7c9ba85a348e4ba218d9a80e3779',
  '2a55510b270785fb55047cde3453fbad3b93eb79dee1ac6f46afb32538414044',
  '6c1b84c2d0c8d02f9ce01172b6d3d5b5b596076b11ee8f190852265ee3a1c59d',
];

describe('model catalogue', () => {
  it('lists the nnU-Net liver model: fold 0, and the 5-fold ensemble with mirror TTA', () => {
    expect(MODEL_CATALOGUE.map((m) => [m.id, m.kind])).toEqual([
      ['nnunet_liver_lits', 'single'],
      ['nnunet_liver_lits_ens5', 'ensemble'],
    ]);
    const ens = catalogueModel('nnunet_liver_lits_ens5');
    expect(ens?.kind === 'ensemble' && ens.members.map((f) => f.sha256)).toEqual(FOLD_SHAS);
    expect(ens?.kind === 'ensemble' && [ens.aggregation, ens.tta]).toEqual(['logit-mean', 'mirror']);
    expect(catalogueModel('nope')).toBeUndefined();
  });

  it('pins every file by SHA-256 and size, and names plain file names only', () => {
    for (const m of MODEL_CATALOGUE) {
      const files = [m.manifest, ...(m.kind === 'single' ? [m.onnx] : m.members)];
      for (const f of files) {
        expect(f.sha256, `${m.id} ${f.path}`).toMatch(/^[0-9a-f]{64}$/);
        expect(Number.isInteger(f.bytes) && f.bytes > 0, `${m.id} ${f.path}`).toBe(true);
        expect(f.path).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*\.(onnx|json)$/);
      }
    }
    const single = catalogueModel('nnunet_liver_lits');
    expect(single?.kind === 'single' && single.onnx).toEqual({ path: 'nnunet_liver_lits.onnx', sha256: FOLD_SHAS[0], bytes: 124_809_221 });
    expect(catalogueDownloadBytes(catalogueModel('nnunet_liver_lits_ens5')!)).toBe(5 * 124_809_221 + 1941);
  });

  it('downloads from huggingface.co at a fixed revision, a host both policies already allow', () => {
    for (const m of MODEL_CATALOGUE) {
      expect(m.revision).toMatch(/^[0-9a-f]{40}$/);
      for (const f of [m.manifest, ...(m.kind === 'single' ? [m.onnx] : m.members)]) {
        const url = catalogueFileUrl(m, f);
        expect(url).toBe(`https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.path}`);
        expect(allowed(connectSrc(webCsp), url), url).toBe(true);
        expect(allowed(connectSrc(desktopCsp), url), url).toBe(true);
      }
    }
  });

  it('pins the run identity the exporter published for the ensemble, with and without TTA', () => {
    const ens = catalogueModel('nnunet_liver_lits_ens5');
    expect(ens?.kind === 'ensemble' && ens.runSha256).toEqual({
      mirror: '6ef01766ec11e531fb4332e78cb95c6f93a3093c9902fd676c57f52433baf34b',
      plain: '91c76beb2ca89dfe5665dde305115a8cd6a48844330755324ffc948cb1211f05',
    });
  });

  it('leaves out LightningMedSeg3D (licence decision pending) and carries no per-person fields', () => {
    const text = JSON.stringify(MODEL_CATALOGUE).toLowerCase();
    expect(text).not.toMatch(/lightningmedseg|lms3d/);
    expect(text).not.toMatch(/token|password|email/);
  });

  it('says where each model comes from, its licence and what it is not for', () => {
    for (const m of MODEL_CATALOGUE) {
      expect(m.license).toMatch(/CC-BY-4.0/);
      expect(m.doi).toBe('10.5281/zenodo.11582728');
      expect(m.citation.length).toBeGreaterThan(40);
      expect(m.limitations).toMatch(/research/i);
    }
  });

  it('says it in plain words: no command names, run counts or TTA, and no size other than the pinned one', () => {
    for (const m of MODEL_CATALOGUE) {
      for (const text of [m.name, m.summary, m.limitations]) {
        expect(text).not.toMatch(/nnUNetv2_predict|runs per patch|TTA/);
        // The sheet says the size from the pins (formatBytes of catalogueDownloadBytes); the texts give none of their own.
        expect(text).not.toMatch(/\d\s*[MG]B/);
      }
    }
    expect(formatBytes(catalogueDownloadBytes(catalogueModel('nnunet_liver_lits_ens5')!))).toBe('595.1 MB');
    expect(formatBytes(catalogueDownloadBytes(catalogueModel('nnunet_liver_lits')!))).toBe('119.0 MB');
    // The changelog gives the same sizes.
    const unreleased = readFileSync('CHANGELOG.md', 'utf8').split('## [0.17.0]')[0]!;
    expect(unreleased).toContain('595.1 MB');
    expect(unreleased).toContain('119.0 MB');
    expect(unreleased).not.toMatch(/625 MB|125 MB/);
  });
});
