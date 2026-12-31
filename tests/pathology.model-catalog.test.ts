/**
 * The pathology model catalogue (issue #372): every entry records name,
 * version, µm/px, patch and licence (with the URL it was read at and the
 * day); one-click entries are pinned by revision, size and SHA-256;
 * non-commercial ones stay locked until the licence is accepted; the user's
 * Hugging Face token goes to huggingface.co only and nowhere else.
 *
 * The network is a stand-in: the "model" bytes in the download tests are
 * MADE UP, with pins computed here, so no test downloads a model.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PATHOLOGY_CATALOGUE,
  acceptanceKey,
  catalogueEntry,
  catalogueLicenceGate,
  exportCommand,
  needsAcceptance,
  type DownloadEntry,
} from '../src/lib/pathology/model-catalog';
import { getCatalogueModel, sourceOf } from '../src/lib/pathology/catalog-download';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { fetchPinned } from '../src/lib/catalogue/download';
import {
  clearSessionTokens,
  forgetToken,
  heldToken,
  hubAuthHeaders,
  loadToken,
  plausibleToken,
  saveToken,
  withoutToken,
} from '../src/lib/foundation/hf-token';
import { licenseAckKey, licenseGate, listLicenseAcks, setLicenseAckKey } from '../src/lib/foundation/license-ack';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';
import { listPathologyRegistry, registerPathologyModel } from '../src/lib/registry/pathology-models';
import type { KVStore } from '../src/lib/workspace/profiles';
import { validateOnnx } from '../src/lib/registry/onnx-validate';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const TOKEN = 'hf_madeUpTokenForTests0123456789abcd';

function memoryStore(): KVStore & { all(): Record<string, string> } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    all: () => Object.fromEntries(m),
  } as KVStore & { all(): Record<string, string> };
}

function response(body: Uint8Array, opts: { url?: string; status?: number } = {}): Response {
  const r = new Response(body, { status: opts.status ?? 200, headers: { 'content-length': String(body.byteLength) } });
  Object.defineProperty(r, 'url', { value: opts.url ?? 'https://huggingface.co/x' });
  return r;
}

afterEach(() => clearSessionTokens());

describe('catalogue entries', () => {
  it('record name, version, µm/px, patch and a licence read on a stated day at an https URL', () => {
    expect(PATHOLOGY_CATALOGUE.length).toBeGreaterThan(3);
    const ids = new Set<string>();
    for (const e of PATHOLOGY_CATALOGUE) {
      expect(ids.has(e.id), e.id).toBe(false);
      ids.add(e.id);
      expect(e.name && e.version, e.id).toBeTruthy();
      expect(e.mpp, e.id).toBeGreaterThan(0);
      expect(e.patch.every((n) => Number.isInteger(n) && n > 0), e.id).toBe(true);
      expect(e.licence.url, e.id).toMatch(/^https:\/\//);
      expect(e.licence.checked, e.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.licence.spdx, e.id).toMatch(/^[A-Za-z0-9.-]+$/);
      expect(e.revision, e.id).toMatch(/^[0-9a-f]{40}$/);
      expect(e.repo, e.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(e.licence.terms.length, e.id).toBeGreaterThan(10);
    }
  });

  it('pin one-click files by size and SHA-256, and their manifest agrees with the entry', () => {
    const downloads = PATHOLOGY_CATALOGUE.filter((e): e is DownloadEntry => e.kind === 'download');
    expect(downloads.length).toBeGreaterThan(0);
    for (const e of downloads) {
      expect(e.onnx.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(e.onnx.bytes).toBeGreaterThan(0);
      expect(e.manifest.sha256).toBe(e.onnx.sha256);
      expect(e.manifest.mpp).toBe(e.mpp);
      expect(e.manifest.patch).toEqual(e.patch);
      expect(e.manifest.license).toBe(e.licence.spdx);
      // The manifest goes through the same strict parser as a user's own.
      expect(parsePathologyManifest(JSON.parse(JSON.stringify(e.manifest)))).toEqual(e.manifest);
      // One-click is for permissive models only.
      expect(needsAcceptance(e), e.id).toBe(false);
      expect(e.licence.gated, e.id).toBe(false);
    }
  });

  it('lists the non-commercial / no-derivatives foundation encoders as export-only, locked until accepted', () => {
    const nc = PATHOLOGY_CATALOGUE.filter((e) => e.licence.nonCommercial || e.licence.noDerivatives);
    expect(nc.map((e) => e.id)).toEqual(expect.arrayContaining(['uni', 'uni2-h', 'virchow2']));
    for (const e of nc) {
      expect(e.kind).toBe('export');
      expect(catalogueLicenceGate(e, [])).toEqual({ needsAcceptance: true, accepted: false, canDownload: false, canExport: false });
      expect(catalogueLicenceGate(e, [acceptanceKey(e)])).toMatchObject({ accepted: true, canExport: true });
    }
  });

  it('lets permissive models through with no acceptance', () => {
    const cx = catalogueEntry('cx-tissue-seg')!;
    expect(catalogueLicenceGate(cx, [])).toEqual({ needsAcceptance: false, accepted: false, canDownload: true, canExport: false });
    const tia = catalogueEntry('tia-resnet18-kather100k')!;
    expect(catalogueLicenceGate(tia, [])).toMatchObject({ canExport: true });
  });

  it('match the presets of the export script (repository, name, version, µm/px and patch)', () => {
    const py = readFileSync('scripts/export_pathology_onnx.py', 'utf8');
    for (const e of PATHOLOGY_CATALOGUE) {
      if (e.kind !== 'export') continue;
      const start = py.indexOf(`"${e.id}": Preset(`);
      expect(start, e.id).toBeGreaterThan(0);
      const block = py.slice(start, py.indexOf('\n    ),', start));
      expect(block, e.id).toContain(`repo="${e.repo}"`);
      expect(block, e.id).toContain(`name="${e.manifestName.replace(/ features$/, '')}"`);
      expect(block, e.id).toContain(`version="${e.version}"`);
      expect(block, e.id).toContain(`mpp=${e.mpp}`);
      expect(block, e.id).toContain(`size=${e.patch[0]}`);
      expect(block, e.id).toContain(`"${e.licence.spdx}"`);
      expect(exportCommand(e)).toContain(`--preset ${e.id}`);
      expect(exportCommand(e).includes('HF_TOKEN'), e.id).toBe(e.licence.gated);
    }
  });

  it('use, for an encoder, the acceptance key the foundation loader checks for the exported manifest', () => {
    const uni = catalogueEntry('uni')!;
    const exported = parseFoundationManifest({
      schema: 'tamias.foundation.v1',
      task: 'embedding',
      runtime: 'ort',
      name: 'UNI features',
      version: 'b55a5ec',
      license: { spdx: 'CC-BY-NC-ND-4.0', name: 'CC-BY-NC-ND-4.0', url: uni.licence.url, nonCommercial: true, noDerivatives: true, gated: true, clinicalUse: 'research-only' },
      files: [{ role: 'encoder', path: 'uni-features.onnx', sha256: 'a'.repeat(64), dtype: 'fp32' }],
      input: { kind: 'image', name: 'input', layout: 'NCHW', size: [224, 224], channels: 3, rescale: 1 / 255, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
      output: { name: 'output', pool: 'none', dim: 1024, normalize: false },
      mpp: 0.5,
    });
    expect(exported.mpp).toBe(0.5);
    expect(licenseAckKey(exported)).toBe(acceptanceKey(uni));
    const store = memoryStore();
    setLicenseAckKey('p1', acceptanceKey(uni), true, store);
    expect(licenseGate(exported, listLicenseAcks('p1', store)).allowed.files).toBe(true);
    expect(licenseGate(exported, listLicenseAcks('p2', store)).allowed.files).toBe(false);
  });
});

describe('foundation manifest µm/px', () => {
  const base = {
    schema: 'tamias.foundation.v1',
    task: 'embedding',
    runtime: 'ort',
    name: 'x',
    version: '1',
    license: { name: 'MIT', nonCommercial: false, gated: false, clinicalUse: 'research-only' },
    files: [{ role: 'encoder', path: 'm.onnx' }],
    input: { kind: 'image', name: 'input', layout: 'NCHW', size: [224, 224], channels: 3, rescale: 1 / 255, mean: [0, 0, 0], std: [1, 1, 1] },
    output: { name: 'output', pool: 'none', dim: 8, normalize: false },
  };
  it('is optional and must be a plausible positive number', () => {
    expect(parseFoundationManifest(base).mpp).toBeUndefined();
    expect(parseFoundationManifest({ ...base, mpp: 0.25 }).mpp).toBe(0.25);
    expect(() => parseFoundationManifest({ ...base, mpp: 0 })).toThrow(/mpp/);
    expect(() => parseFoundationManifest({ ...base, mpp: '0.5' })).toThrow(/mpp/);
  });
});

describe('one-click download', () => {
  const bytes = new Uint8Array([8, 6, 7, 5, 3, 0, 9]);
  const manifest = parsePathologyManifest({
    name: 'made-up',
    version: '1',
    license: 'MIT',
    sha256: sha(bytes),
    mpp: 2,
    patch: [16, 16],
    stride: [16, 16],
    channelOrder: 'rgb',
    normalization: { type: 'minmax', min: 0, max: 1 },
    output: { type: 'heatmap', label: 'x' },
  });
  const entry: DownloadEntry = {
    ...catalogueEntry('cx-tissue-seg')!,
    kind: 'download',
    role: 'patch-model',
    id: 'made-up',
    name: 'made-up',
    onnx: { path: 'model.onnx', sha256: sha(bytes), bytes: bytes.byteLength },
    manifest,
  } as DownloadEntry;

  it('reads the pinned revision from huggingface.co and builds a record whose hash is the pin', async () => {
    const fetchImpl = vi.fn(async () => response(bytes, { url: 'https://cas-bridge.xethub.hf.co/abc' }));
    const rec = await getCatalogueModel(entry, { accepted: [], fetchImpl, cached: async () => null });
    expect(rec.hash).toBe(sha(bytes));
    expect(rec.manifest.name).toBe('made-up');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://huggingface.co/conflux-xyz/cx-tissue-seg/resolve/${entry.revision}/model.onnx`);
    expect(init.credentials).toBe('omit');
    expect(init.headers).toBeUndefined();
  });

  it('uses the copy already in this browser instead of downloading', async () => {
    const fetchImpl = vi.fn();
    const rec = await getCatalogueModel(entry, { accepted: [], fetchImpl, cached: async () => bytes.slice() as Uint8Array<ArrayBuffer> });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(rec.hash).toBe(sha(bytes));
  });

  it('refuses other bytes and a redirect off the Hugging Face hosts', async () => {
    const other = new Uint8Array([1, 1, 1, 1, 1, 1, 1]);
    await expect(getCatalogueModel(entry, { accepted: [], fetchImpl: async () => response(other), cached: async () => null })).rejects.toThrow(/SHA-256/);
    await expect(
      getCatalogueModel(entry, { accepted: [], fetchImpl: async () => response(bytes, { url: 'https://example.org/x' }), cached: async () => null })
    ).rejects.toThrow(/not a Hugging Face host/);
  });

  it('sends the token to huggingface.co as a Bearer header and never puts it in an error', async () => {
    const fetchImpl = vi.fn(async () => response(new Uint8Array(0), { status: 401 }));
    const err = await getCatalogueModel(entry, { accepted: [], token: TOKEN, fetchImpl, cached: async () => null }).catch((e: Error) => e);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(String(err)).toMatch(/refused the access token \(HTTP 401\)/);
    expect(String(err)).not.toContain(TOKEN);
  });

  it('says a gated file needs a token when there is none', async () => {
    const pin = { path: 'a.onnx', sha256: sha(bytes), bytes: bytes.byteLength };
    await expect(fetchPinned('https://huggingface.co/o/r/resolve/main/a.onnx', pin, { fetchImpl: async () => response(new Uint8Array(0), { status: 403 }) })).rejects.toThrow(
      /gated or private \(HTTP 403\)\. Accept its terms on huggingface.co and enter an access token/
    );
  });

  it('keeps the provenance with the Library entry', () => {
    const store = memoryStore();
    const cx = catalogueEntry('cx-tissue-seg') as DownloadEntry;
    const validation = validateOnnx(new Uint8Array(readFileSync('examples/pathology/tissue_mask.onnx')));
    registerPathologyModel('p1', { hash: cx.onnx.sha256, manifest: cx.manifest, validation, source: sourceOf(cx) }, store);
    const [row] = listPathologyRegistry('p1', store);
    expect(row).toMatchObject({ hash: cx.onnx.sha256, name: cx.name, version: cx.version, mpp: 40, license: 'Apache-2.0' });
    expect(row!.source).toEqual({
      catalogueId: 'cx-tissue-seg',
      repo: 'conflux-xyz/cx-tissue-seg',
      revision: cx.revision,
      path: 'model.onnx',
      licenceUrl: 'https://huggingface.co/conflux-xyz/cx-tissue-seg',
      licenceChecked: cx.licence.checked,
    });
    // Added again (from a file): the provenance stays.
    registerPathologyModel('p1', { hash: cx.onnx.sha256, manifest: cx.manifest, validation }, store);
    expect(listPathologyRegistry('p1', store)[0]!.source?.catalogueId).toBe('cx-tissue-seg');
  });
});

describe('Hugging Face token', () => {
  it('goes to https://huggingface.co only', () => {
    expect(hubAuthHeaders('https://huggingface.co/o/r/resolve/main/x', TOKEN)).toEqual({ Authorization: `Bearer ${TOKEN}` });
    for (const url of ['https://cdn-lfs.huggingface.co/x', 'https://cas-bridge.xethub.hf.co/x', 'http://huggingface.co/x', 'https://huggingface.co.evil.example/x', 'https://example.org', 'not a url']) {
      expect(hubAuthHeaders(url, TOKEN), url).toEqual({});
    }
    expect(hubAuthHeaders('https://huggingface.co/x', null)).toEqual({});
  });

  it('is kept in memory for the session in a browser, never in storage', async () => {
    const before = JSON.stringify(globalThis.localStorage ?? {});
    expect(await saveToken('p1', `  ${TOKEN}  `, { invoke: null, keychain: true })).toBe('session');
    expect(heldToken('p1')).toBe(TOKEN);
    expect(heldToken('p2')).toBeNull();
    expect(await loadToken('p1', { invoke: null })).toEqual({ token: TOKEN, place: 'session' });
    expect(JSON.stringify(globalThis.localStorage ?? {})).toBe(before);
    await forgetToken('p1', { invoke: null });
    expect(heldToken('p1')).toBeNull();
  });

  it('goes to the keychain under the profile in the desktop app, and falls back to the session without one', async () => {
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const vault = new Map<string, string>();
    const invoke = async (cmd: string, args?: Record<string, unknown>) => {
      calls.push([cmd, args]);
      const p = args!.profile as string;
      if (cmd === 'hf_token_set') vault.set(p, args!.token as string);
      if (cmd === 'hf_token_get') return vault.get(p) ?? null;
      if (cmd === 'hf_token_delete') vault.delete(p);
      return null;
    };
    expect(await saveToken('p1', TOKEN, { invoke, keychain: true })).toBe('keychain');
    clearSessionTokens();
    expect(await loadToken('p1', { invoke })).toEqual({ token: TOKEN, place: 'keychain' });
    expect(await loadToken('p2', { invoke })).toBeNull();
    await forgetToken('p1', { invoke });
    expect(vault.size).toBe(0);
    expect(calls.map((c) => c[0])).toEqual(['hf_token_set', 'hf_token_get', 'hf_token_get', 'hf_token_delete']);

    const broken = async () => {
      throw new Error('no keychain');
    };
    expect(await saveToken('p3', TOKEN, { invoke: broken, keychain: true })).toBe('session');
    expect(await saveToken('p4', TOKEN, { invoke, keychain: false })).toBe('session');
    expect(vault.has('p4')).toBe(false);
  });

  it('refuses what is not a token or not a profile, without echoing it', async () => {
    expect(plausibleToken(TOKEN)).toBe(true);
    for (const bad of ['short', 'has a space inside', 'x'.repeat(257), 'tab\tinside_token']) expect(plausibleToken(bad), bad).toBe(false);
    await expect(saveToken('p1', 'has a space inside', { invoke: null })).rejects.toThrow('That does not look like an access token.');
    await expect(saveToken('../x', TOKEN, { invoke: null })).rejects.toThrow('Not a profile id.');
    expect(withoutToken(`failed for ${TOKEN} and ${TOKEN}`, TOKEN)).toBe('failed for [token] and [token]');
  });

  it('opens the hub path of a gated foundation model only with a token', () => {
    const m = parseFoundationManifest({
      schema: 'tamias.foundation.v1',
      task: 'embedding',
      runtime: 'ort',
      name: 'g',
      version: '1',
      license: { name: 'Apache-2.0', nonCommercial: false, gated: true, clinicalUse: 'research-only' },
      source: { hfRepo: 'owner/gated' },
      files: [{ role: 'encoder', path: 'onnx/model.onnx' }],
      input: { kind: 'image', name: 'input', layout: 'NCHW', size: [224, 224], channels: 3, rescale: 1 / 255, mean: [0, 0, 0], std: [1, 1, 1] },
      output: { name: 'output', pool: 'none', dim: 8, normalize: false },
    });
    expect(licenseGate(m, []).allowed.hub).toBe(false);
    expect(licenseGate(m, [], { hasToken: true }).allowed.hub).toBe(true);
  });
});

describe('desktop keychain wiring', () => {
  it('registers the three commands, allows them in the capability, and adds no network permission', () => {
    const lib = readFileSync('src-tauri/src/lib.rs', 'utf8');
    for (const c of ['hf_token_get', 'hf_token_set', 'hf_token_delete']) expect(lib).toContain(`secrets::${c}`);
    const perm = readFileSync('src-tauri/permissions/secrets.toml', 'utf8');
    expect(perm).toContain('commands.allow = ["hf_token_get", "hf_token_set", "hf_token_delete"]');
    const cap = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8')) as { permissions: unknown[] };
    expect(cap.permissions).toContain('allow-hf-token');
    expect(readFileSync('src-tauri/src/secrets.rs', 'utf8')).not.toMatch(/println!|eprintln!|log::|dbg!/);
  });
});
