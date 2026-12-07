/**
 * Hugging Face Hub conventions and local-folder matching. Pure: no requests are made
 * here. The only network access for foundation models is the explicit "Download from
 * Hugging Face" action in ./runtime.ts, against the hosts `isHfHost` accepts (all
 * allowed by the CSP in index.html and src-tauri/tauri.conf.json).
 */

import type { Dtype, FoundationManifest } from './manifest';

/**
 * Hosts a model download may touch. huggingface.co redirects weight files to storage
 * CDNs whose names change (cdn-lfs*.huggingface.co, cas-bridge.xethub.hf.co,
 * us.aws.cdn.hf.co …), so hosts are matched by suffix: huggingface.co itself, its
 * subdomains and subdomains of hf.co.
 */
export function isHfHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'huggingface.co' || h.endsWith('.huggingface.co') || h === 'hf.co' || h.endsWith('.hf.co');
}

/**
 * A readable message for a failed download. Browsers report a fetch blocked by the
 * Content-Security-Policy (often on a redirect to a new storage host) only as
 * "Failed to fetch"; `blockedUrls` are the URLs of `securitypolicyviolation` events seen
 * during the request, so the message can name the host.
 */
export function describeFetchFailure(err: unknown, file: string, blockedUrls: readonly string[]): string {
  if (err instanceof DOMException && err.name === 'AbortError') return 'Download cancelled.';
  for (const u of blockedUrls) {
    let host = u;
    try {
      host = new URL(u).host;
    } catch {
      /* keep the raw value */
    }
    return `Download of ${file} was blocked: it redirected to ${host}, which this app's Content-Security-Policy does not allow.`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `Download of ${file} failed: network error (offline, or blocked by a proxy or firewall). ${msg}`;
}

const REPO_RE = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;

function checkRepo(repo: string): void {
  if (!REPO_RE.test(repo) || repo.includes('..')) throw new Error(`Not a Hugging Face repo id: "${repo}".`);
}

function encodePath(path: string): string {
  const parts = path.split('/');
  if (path.startsWith('/') || parts.some((p) => p === '' || p === '..' || p === '.')) {
    throw new Error(`Not a relative file path: "${path}".`);
  }
  return parts.map(encodeURIComponent).join('/');
}

export function hfResolveUrl(repo: string, path: string, revision = 'main'): string {
  checkRepo(repo);
  return `https://huggingface.co/${repo}/resolve/${encodeURIComponent(revision)}/${encodePath(path)}`;
}

/** Model info including the `siblings` file list. */
export function hfApiUrl(repo: string, revision = 'main'): string {
  checkRepo(repo);
  return `https://huggingface.co/api/models/${repo}/revision/${encodeURIComponent(revision)}`;
}

// Transformers.js file-name suffixes per dtype (DEFAULT_DTYPE_SUFFIX_MAPPING).
const SUFFIX: Record<Dtype, string> = {
  fp32: '',
  fp16: '_fp16',
  int8: '_int8',
  uint8: '_uint8',
  q8: '_quantized',
  quantized: '_quantized',
  q4: '_q4',
  q4f16: '_q4f16',
  bnb4: '_bnb4',
};
const SUFFIX_TO_DTYPE: [string, Dtype][] = [
  ['_q4f16', 'q4f16'],
  ['_quantized', 'q8'],
  ['_fp16', 'fp16'],
  ['_int8', 'int8'],
  ['_uint8', 'uint8'],
  ['_bnb4', 'bnb4'],
  ['_q4', 'q4'],
];

const CONFIG_RE = /^[^/]+\.(json|jinja|txt|model)$/;
const SKIP_CONFIG = new Set(['README.md', '.gitattributes']);

function parseOnnxName(path: string): { component: string; dtype: Dtype; graph: string } | null {
  const m = path.match(/^onnx\/([^/]+?)\.onnx(?:_data(?:_\d+)?)?$/);
  if (!m) return null;
  const stem = m[1]!;
  for (const [suf, dt] of SUFFIX_TO_DTYPE) {
    if (stem.endsWith(suf)) return { component: stem.slice(0, -suf.length), dtype: dt, graph: `onnx/${stem}.onnx` };
  }
  return { component: stem, dtype: 'fp32', graph: `onnx/${stem}.onnx` };
}

/**
 * Files Transformers.js needs from a repo listing: root config/tokenizer files plus, per
 * ONNX component, the graph of the requested dtype and its external-data shards. With a
 * per-component dtype map only the listed components are taken.
 */
export function selectTransformersFiles(siblings: readonly string[], dtype: Dtype | Record<string, Dtype>): string[] {
  const configs = siblings.filter((f) => CONFIG_RE.test(f) && !SKIP_CONFIG.has(f));
  const parsed = siblings.map((f) => ({ f, p: parseOnnxName(f) })).filter((x) => x.p !== null) as {
    f: string;
    p: NonNullable<ReturnType<typeof parseOnnxName>>;
  }[];
  const components = [...new Set(parsed.map((x) => x.p.component))].sort();
  const wanted: [string, Dtype][] =
    typeof dtype === 'string' ? components.map((c) => [c, dtype]) : Object.entries(dtype).sort((a, b) => a[0].localeCompare(b[0]));
  const graphs: string[] = [];
  for (const [component, dt] of wanted) {
    const graph = `onnx/${component}${SUFFIX[dt]}.onnx`;
    if (!siblings.includes(graph)) {
      const have = [...new Set(parsed.filter((x) => x.p.component === component).map((x) => x.p.dtype))].sort();
      throw new Error(
        have.length === 0
          ? `The repo has no ONNX graph for component "${component}".`
          : `No ${dt} file for "${component}"; available: ${have.join(', ')}.`,
      );
    }
    graphs.push(graph);
  }
  const onnx = parsed.filter((x) => graphs.includes(x.p.graph)).map((x) => x.f);
  return [...configs, ...onnx].sort();
}

/** Files an `ort` manifest lists (graphs and their external data). */
export function requiredFiles(m: FoundationManifest): string[] {
  const out: string[] = [];
  for (const f of m.files ?? []) {
    out.push(f.path);
    for (const e of f.externalData ?? []) out.push(e.path);
  }
  return out;
}

export interface PickedFile {
  name: string;
  /** Set by <input webkitdirectory>: "folder/sub/file.ext"; empty for single-file picks. */
  webkitRelativePath?: string;
}

export interface MatchResult<F extends PickedFile> {
  matched: Map<string, F>;
  missing: string[];
  ambiguous: string[];
}

/**
 * Map manifest paths to files the user picked. A folder pick matches by the path
 * relative to the picked folder (top folder stripped); single files match by name
 * when exactly one picked file has that name.
 */
export function matchLocalFiles<F extends PickedFile>(picked: readonly F[], needed: readonly string[]): MatchResult<F> {
  const matched = new Map<string, F>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  const rel = (f: F) => {
    const p = f.webkitRelativePath ?? '';
    return p.includes('/') ? p.slice(p.indexOf('/') + 1) : '';
  };
  for (const path of needed) {
    const byPath = picked.filter((f) => rel(f) === path || rel(f).endsWith(`/${path}`));
    if (byPath.length === 1) {
      matched.set(path, byPath[0]!);
      continue;
    }
    const base = path.split('/').pop()!;
    const byName = picked.filter((f) => f.name === base);
    if (byName.length === 1) matched.set(path, byName[0]!);
    else {
      missing.push(path);
      if (byName.length > 1 || byPath.length > 1) ambiguous.push(path);
    }
  }
  return { matched, missing, ambiguous };
}
