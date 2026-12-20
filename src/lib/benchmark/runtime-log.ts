/**
 * Runtime log (`tamias.runtime.v1`): one sample per model run, successful or
 * not, with the time spent in each stage, memory where the browser reports it,
 * and the browser, operating system, execution provider and GPU adapter.
 *
 * It answers the platform questions of the benchmarking plan: how long does
 * loading, inference and rendering take, how often do runs fail, and how do
 * browsers and devices compare. Benchmark records keep only scored runs; this
 * log also keeps the failures, so a failure rate can be reported.
 *
 * Stored per profile in the IndexedDB profile store (../state/profile-data;
 * the newest 500 samples), under the profile's namespace, so deleting a profile
 * deletes its log. A log kept in localStorage by an earlier version is moved
 * there on first read; where IndexedDB refuses writes (some private windows)
 * the log stays in localStorage. No image data, no file names, no network:
 * error messages are stored without file paths or file names and cut to 300
 * characters ({@link sanitizeErrorMessage}).
 */

import { profileScope, type KVStore } from '../workspace/profiles';
import { profileDataKV, type AsyncKV } from '../state/profile-data';
import type { BackendInfo } from '../../types';
import { pushTo } from '../collections/group';
import { maxOf } from '../stats/extent';

/** Time per stage, in ms. Stages a path does not have are left out. */
export interface RuntimeTimings {
  /** Reading the image from the viewer or a file. */
  readMs?: number;
  /** Resampling and intensity normalisation in the worker. */
  preprocessMs?: number;
  /** Creating the onnxruntime session (model load). */
  loadMs?: number;
  /** Running the network. */
  inferMs?: number;
  /** Argmax and resampling back to the source grid. */
  postprocessMs?: number;
  /** Writing the result into the viewer. */
  renderMs?: number;
  /** Whole workflow, from the click to the result on screen. */
  totalMs: number;
}

export interface RuntimeEnvironment {
  browser: string;
  browserVersion: string;
  os: string;
  /** GPU adapter vendor and architecture, when WebGPU reports them. */
  adapter?: string;
  wasmThreads?: number;
  crossOriginIsolated?: boolean;
  hardwareConcurrency?: number;
}

export interface RuntimeSample {
  schema: 'tamias.runtime.v1';
  id: string;
  /** ISO time the run started. */
  at: string;
  model: { name: string; version: string; sha256: string };
  ok: boolean;
  /** Error message of a failed run. */
  error?: string;
  /** Execution provider the session used (webgpu, webnn, wasm), or the one tried first on failure. */
  provider: string;
  attempted?: string[];
  timings: RuntimeTimings;
  memory?: {
    /** JavaScript heap of the page after the run (Chromium only). */
    jsHeapMb?: number;
    /** navigator.deviceMemory, rounded by the browser. */
    deviceMemoryGb?: number;
  };
  env: RuntimeEnvironment;
  /** Input size in voxels, without the image. */
  voxels?: number;
}

const BASE_KEY = 'tamias.runtime.v1';
const MAX_SAMPLES = 500;
/** Fired on `globalThis` after a sample is stored, so open views can refresh. */
export const RUNTIME_LOG_EVENT = 'tamias:runtime-log';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* sandboxed */
  }
  return null;
}

/** Longest error message kept in the log. */
const MAX_ERROR_CHARS = 300;
const FILE_EXT = String.raw`\.(?:nii(?:\.gz)?|gz|dcm|dicom|ima|nrrd|nhdr|mha|mhd|hdr|img|raw|png|jpe?g|bmp|tiff?|svs|ndpi|scn|mrxs|jp2|onnx|ort|json|csv|tsv|txt|zip|bin|data)\b`;
/** URLs, Windows drive and UNC paths, POSIX paths, relative paths to a file, bare file names. */
const PATH_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]*/gi, '<path>'],
  [/(?:\b[A-Za-z]:|\\\\[^\\\s]+)\\[^,;"'<>()\n]*/g, '<path>'],
  [/(?<=^|[\s"'(=:])(?:~|\.{1,2})?\/[^\s,;"'<>()]+/g, '<path>'],
  [new RegExp(String.raw`[^\s"'<>(),;]+\/[^\s"'<>(),;]*${FILE_EXT}`, 'gi'), '<path>'],
  [new RegExp(String.raw`[^\s"'<>(),;:/\\]+${FILE_EXT}`, 'gi'), '<file>'],
];

/**
 * An error message as the log keeps it: file paths, URLs and file names are
 * replaced by `<path>` or `<file>` (they can carry a patient's name or record
 * number) and the result is cut to 300 characters.
 */
export function sanitizeErrorMessage(message: string): string {
  return maskPaths(message).slice(0, MAX_ERROR_CHARS);
}

/** `text` with file paths, URLs and file names replaced by `<path>` or `<file>`, at its full length. */
export function maskPaths(text: string): string {
  let out = String(text);
  for (const [re, by] of PATH_RULES) out = out.replace(re, by);
  return out;
}

function cleanSamples(parsed: unknown): RuntimeSample[] {
  if (!Array.isArray(parsed)) return [];
  // Samples stored before messages were cleaned are cleaned on read.
  return (parsed as RuntimeSample[]).map((s) => (typeof s?.error === 'string' ? { ...s, error: sanitizeErrorMessage(s.error) } : s));
}

const keyFor = (profileId: string): string => profileScope(profileId).key(BASE_KEY);

function readLegacy(key: string, legacy: KVStore | null): unknown {
  try {
    const raw = legacy?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Write the whole log; when IndexedDB does not keep it, keep it in localStorage instead. */
async function writeAll(key: string, list: RuntimeSample[], store: AsyncKV, legacy: KVStore | null): Promise<void> {
  await store.set(key, list);
  const kept = Array.isArray(await store.get(key));
  try {
    if (kept) legacy?.removeItem(key);
    else legacy?.setItem(key, JSON.stringify(list));
  } catch {
    /* storage full or blocked: the run itself is unaffected */
  }
}

async function readAll(profileId: string, store: AsyncKV, legacy: KVStore | null): Promise<RuntimeSample[]> {
  const key = keyFor(profileId);
  const stored = await store.get(key);
  if (stored !== null && stored !== undefined) return cleanSamples(stored);
  const old = cleanSamples(readLegacy(key, legacy));
  if (old.length > 0) await writeAll(key, old.slice(-MAX_SAMPLES), store, legacy);
  return old;
}

/** One write at a time per profile, so samples appended without waiting are all kept. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(
    key,
    next.catch(() => undefined)
  );
  return next;
}

/** The profile's samples, oldest first. A corrupt entry reads as an empty log. */
export function listRuntimeSamples(
  profileId: string,
  store: AsyncKV = profileDataKV(),
  legacy: KVStore | null = defaultStore()
): Promise<RuntimeSample[]> {
  return serial(keyFor(profileId), () => readAll(profileId, store, legacy));
}

/** Store one sample, keeping the newest {@link MAX_SAMPLES}. */
export async function appendRuntimeSample(
  profileId: string,
  sample: RuntimeSample,
  store: AsyncKV = profileDataKV(),
  legacy: KVStore | null = defaultStore()
): Promise<void> {
  const clean = sample.error === undefined ? sample : { ...sample, error: sanitizeErrorMessage(sample.error) };
  await serial(keyFor(profileId), async () => {
    const all = [...(await readAll(profileId, store, legacy)), clean].slice(-MAX_SAMPLES);
    await writeAll(keyFor(profileId), all, store, legacy);
  });
  const g = globalThis as { dispatchEvent?: (e: Event) => boolean };
  if (typeof g.dispatchEvent === 'function' && typeof Event === 'function') g.dispatchEvent(new Event(RUNTIME_LOG_EVENT));
}

export async function clearRuntimeSamples(
  profileId: string,
  store: AsyncKV = profileDataKV(),
  legacy: KVStore | null = defaultStore()
): Promise<void> {
  await serial(keyFor(profileId), async () => {
    await store.delete(keyFor(profileId));
    try {
      legacy?.removeItem(keyFor(profileId));
    } catch {
      /* blocked */
    }
  });
}

/** Browser, major version and operating system from a user-agent string. */
export function parseUserAgent(ua: string): { browser: string; version: string; os: string } {
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Unknown';
  const m = (re: RegExp) => re.exec(ua)?.[1];
  let browser = 'Unknown';
  let version = '';
  if (m(/Edg\/(\d+)/)) [browser, version] = ['Edge', m(/Edg\/(\d+)/)!];
  else if (m(/Firefox\/(\d+)/)) [browser, version] = ['Firefox', m(/Firefox\/(\d+)/)!];
  else if (m(/Chrome\/(\d+)/)) [browser, version] = ['Chrome', m(/Chrome\/(\d+)/)!];
  else if (/Safari\//.test(ua) && m(/Version\/(\d+)/)) [browser, version] = ['Safari', m(/Version\/(\d+)/)!];
  else if (m(/AppleWebKit\/(\d+)/)) [browser, version] = ['WebKit', m(/AppleWebKit\/(\d+)/)!];
  return { browser, version, os };
}

/** Where a run happens, from the resolved backend and the navigator (both optional). */
export function runtimeEnvironment(
  backend: BackendInfo | null,
  nav: { userAgent?: string; hardwareConcurrency?: number } | undefined
): RuntimeEnvironment {
  const ua = parseUserAgent(nav?.userAgent ?? '');
  const adapter = [backend?.adapter?.vendor, backend?.adapter?.architecture].filter(Boolean).join(' ');
  return {
    browser: ua.browser,
    browserVersion: ua.version,
    os: ua.os,
    ...(adapter ? { adapter } : {}),
    ...(backend?.wasmThreads !== undefined ? { wasmThreads: backend.wasmThreads } : {}),
    ...(backend ? { crossOriginIsolated: backend.crossOriginIsolated } : {}),
    ...(typeof nav?.hardwareConcurrency === 'number' ? { hardwareConcurrency: nav.hardwareConcurrency } : {}),
  };
}

/**
 * Memory the browser reports: the page's JavaScript heap (`performance.memory`,
 * Chromium only; the worker's heap is not visible) and `navigator.deviceMemory`.
 * Undefined when neither is available.
 */
export function memorySnapshot(perf: unknown, nav: unknown): RuntimeSample['memory'] | undefined {
  const used = (perf as { memory?: { usedJSHeapSize?: unknown } } | undefined)?.memory?.usedJSHeapSize;
  const device = (nav as { deviceMemory?: unknown } | undefined)?.deviceMemory;
  const out: NonNullable<RuntimeSample['memory']> = {};
  if (typeof used === 'number' && Number.isFinite(used)) out.jsHeapMb = Math.round((used / 1_048_576) * 10) / 10;
  if (typeof device === 'number' && Number.isFinite(device)) out.deviceMemoryGb = device;
  return Object.keys(out).length ? out : undefined;
}

/** What a caller knows about a run; {@link logRun} adds the id, environment and memory. */
export interface RunReport {
  at: string;
  model: RuntimeSample['model'];
  ok: boolean;
  error?: string;
  provider: string;
  attempted?: string[];
  timings: RuntimeTimings;
  voxels?: number;
}

/**
 * Store a run in the profile's runtime log, reading the environment and memory
 * from this window (`navigator`, `performance`). Resolves to the stored sample.
 */
export async function logRun(
  profileId: string,
  backend: BackendInfo | null,
  report: RunReport,
  store?: AsyncKV,
  legacy?: KVStore | null
): Promise<RuntimeSample> {
  const nav = (globalThis as { navigator?: { userAgent?: string; hardwareConcurrency?: number } }).navigator;
  const memory = memorySnapshot((globalThis as { performance?: unknown }).performance, nav);
  const sample: RuntimeSample = {
    schema: 'tamias.runtime.v1',
    id: crypto.randomUUID(),
    ...report,
    ...(memory ? { memory } : {}),
    env: runtimeEnvironment(backend, nav),
  };
  if (sample.error !== undefined) sample.error = sanitizeErrorMessage(sample.error);
  await appendRuntimeSample(profileId, sample, store, legacy);
  return sample;
}

/**
 * Log a batch case whose image could not be read as a failed run of each model
 * that would have run on it, so read failures count in the failure rate.
 */
export async function logReadFailure(
  profileId: string,
  backend: BackendInfo | null,
  models: ReadonlyArray<RuntimeSample['model']>,
  error: unknown,
  readMs: number,
  store?: AsyncKV,
  legacy?: KVStore | null
): Promise<void> {
  const at = new Date().toISOString();
  const message = `Image read failed: ${error instanceof Error ? error.message : String(error)}`;
  for (const model of models) {
    await logRun(
      profileId,
      backend,
      { at, model, ok: false, error: message, provider: backend?.provider ?? 'auto', timings: { readMs, totalMs: readMs } },
      store,
      legacy
    );
  }
}

/** One line naming where a run happened: browser, OS, provider and adapter. */
export function environmentLabel(s: Pick<RuntimeSample, 'env' | 'provider'>): string {
  const parts = [`${s.env.browser}${s.env.browserVersion ? ` ${s.env.browserVersion}` : ''}`, s.env.os, s.provider];
  if (s.env.adapter) parts.push(s.env.adapter);
  return parts.join(' · ');
}

const TIMING_KEYS = ['readMs', 'preprocessMs', 'loadMs', 'inferMs', 'postprocessMs', 'renderMs', 'totalMs'] as const;
type TimingKey = (typeof TIMING_KEYS)[number];

/** Percentile with linear interpolation between order statistics (numpy.percentile's default). */
function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (s.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return s[lo]! + (s[hi]! - s[lo]!) * (rank - lo);
}

export interface RuntimeSummaryRow {
  model: string;
  environment: string;
  runs: number;
  failures: number;
  failureRate: number;
  /** Medians and 95th percentiles over successful runs; NaN when a stage was never measured. */
  median: Record<TimingKey, number>;
  p95: Record<TimingKey, number>;
  /** Highest JavaScript heap seen, in MB (NaN when the browser does not report it). */
  peakHeapMb: number;
  /** Distinct error messages, in order of first appearance. */
  errors: string[];
}

/**
 * Summarise runs per model and environment (browser, OS, provider, adapter):
 * run and failure counts, and the median and 95th percentile of each stage over
 * the successful runs. Groups appear in order of their first run.
 */
export function summarizeRuntime(samples: readonly RuntimeSample[]): RuntimeSummaryRow[] {
  const groups = new Map<string, RuntimeSample[]>();
  for (const s of samples) {
    const key = `${s.model.name} ${s.model.version}\u0000${environmentLabel(s)}`;
    pushTo(groups, key, s);
  }
  return [...groups].map(([key, list]) => {
    const [model, environment] = key.split('\u0000') as [string, string];
    const ok = list.filter((s) => s.ok);
    const stat = (p: number) =>
      Object.fromEntries(
        TIMING_KEYS.map((k) => [k, percentile(ok.map((s) => s.timings[k]).filter((v): v is number => Number.isFinite(v)), p)])
      ) as Record<TimingKey, number>;
    const heaps = list.map((s) => s.memory?.jsHeapMb).filter((v): v is number => Number.isFinite(v));
    const failures = list.length - ok.length;
    return {
      model,
      environment,
      runs: list.length,
      failures,
      failureRate: failures / list.length,
      median: stat(50),
      p95: stat(95),
      peakHeapMb: heaps.length ? maxOf(heaps) : NaN,
      errors: [...new Set(list.filter((s) => !s.ok && s.error).map((s) => s.error!))],
    };
  });
}

function csvCell(v: unknown): string {
  if (v === undefined || v === null) return '';
  const s = typeof v === 'number' ? (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '') : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One CSV row per run, every stage and environment field in its own column. */
export function runtimeSamplesToCsv(samples: readonly RuntimeSample[]): string {
  const header = [
    'id', 'at', 'model', 'version', 'sha256', 'ok', 'error', 'provider', 'browser', 'browserVersion', 'os', 'adapter',
    ...TIMING_KEYS, 'jsHeapMb', 'deviceMemoryGb', 'hardwareConcurrency',
  ];
  const rows = samples.map((s) =>
    [
      s.id, s.at, s.model.name, s.model.version, s.model.sha256, s.ok, s.error, s.provider,
      s.env.browser, s.env.browserVersion, s.env.os, s.env.adapter,
      ...TIMING_KEYS.map((k) => s.timings[k]),
      s.memory?.jsHeapMb, s.memory?.deviceMemoryGb, s.env.hardwareConcurrency,
    ]
      .map(csvCell)
      .join(',')
  );
  return [header.join(','), ...rows].join('\n') + '\n';
}

/** Label/value rows describing where something ran, for reports and bundles. */
export function environmentRows(env: RuntimeEnvironment, provider: string, appVersion: string): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['Browser', `${env.browser} ${env.browserVersion}`.trim()],
    ['Operating system', env.os],
    ['Execution provider', provider],
  ];
  if (env.adapter) rows.push(['GPU adapter', env.adapter]);
  if (env.wasmThreads !== undefined) rows.push(['WASM threads', String(env.wasmThreads)]);
  if (env.crossOriginIsolated !== undefined) rows.push(['Cross-origin isolated', env.crossOriginIsolated ? 'yes' : 'no']);
  if (env.hardwareConcurrency !== undefined) rows.push(['Logical processors', String(env.hardwareConcurrency)]);
  rows.push(['TAMIAS version', appVersion]);
  return rows;
}
