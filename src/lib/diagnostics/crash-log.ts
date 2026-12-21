/**
 * Crash log: errors the app did not handle, kept on this device.
 *
 * What is recorded:
 *  - uncaught errors and unhandled promise rejections on the page,
 *  - render errors caught by the React error boundary,
 *  - uncaught errors inside the OHIF viewer and inside workers,
 *  - Content-Security-Policy violations (a blocked script or request),
 *  - a session that ended without closing (the tab or the desktop window
 *    crashed or ran out of memory), found when the app next starts,
 *  - Rust panics of the desktop app (src-tauri), read on the next start.
 *
 * Every message and stack is scrubbed (./scrub.ts) before it is stored, so a
 * saved report can be attached to a bug report. Nothing is sent anywhere: the
 * log lives in localStorage, which is written synchronously, so an entry is
 * on disk even if the page dies right after the error. Repeats of the same
 * error are counted, not stored again, and the log keeps the 50 most recent.
 */

import { scrub, scrubStack } from './scrub';

export const CRASH_LOG_KEY = 'tamias-crash-log';
const SESSIONS_KEY = 'tamias-live-sessions';
export const CRASH_LOG_EVENT = 'tamias-crash-log-changed';
export const CRASH_REPORT_SCHEMA = 'tamias.crash-report.v1';

const MAX_ENTRIES = 50;
/** New entries allowed per minute; past this, errors are only counted. */
const MAX_NEW_PER_MINUTE = 20;
const HEARTBEAT_MS = 30_000;
/** A frozen or hidden session older than this is forgotten, not reported. */
const FORGET_AFTER_MS = 24 * 3600_000;
const PING_TIMEOUT_MS = 1000;

export type CrashSource =
  | 'error'
  | 'unhandled-rejection'
  | 'render'
  | 'viewer'
  | 'worker'
  | 'csp'
  | 'unclean-exit'
  | 'native';

export interface CrashEntry {
  id: string;
  source: CrashSource;
  name: string;
  message: string;
  stack?: string;
  componentStack?: string;
  /** App route when it happened, e.g. `/radiology` (hash path only). */
  route?: string;
  appVersion: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  /** Small extra facts, e.g. the worker's name or the JS heap in MB. */
  detail?: Record<string, string | number | boolean>;
}

interface StoredLog {
  entries: CrashEntry[];
  /** Errors not stored because of the rate limit. */
  suppressed: number;
}

/** What the logger needs from the page. Injected so tests run in node. */
export interface CrashEnv {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now(): number;
  origin?: string;
  appVersion: string;
  route(): string | undefined;
  /** Used JS heap in MB where the browser reports it (Chromium). */
  heapMb?(): number | undefined;
}

let env: CrashEnv | null = null;
let recent: number[] = [];

function defaultEnv(): CrashEnv | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  return {
    storage: localStorage,
    now: () => Date.now(),
    origin: location.origin,
    appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
    route: () => location.hash.replace(/^#/, '').split('?')[0] || '/',
    heapMb: () => {
      const m = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      return m ? Math.round(m.usedJSHeapSize / 1048576) : undefined;
    },
  };
}

function getEnv(): CrashEnv | null {
  return env ?? (env = defaultEnv());
}

/** For tests and for installCrashLogger. */
export function setCrashEnv(next: CrashEnv | null): void {
  env = next;
  recent = [];
}

function read(e: CrashEnv): StoredLog {
  try {
    const raw = e.storage.getItem(CRASH_LOG_KEY);
    if (!raw) return { entries: [], suppressed: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredLog>;
    return {
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      suppressed: typeof parsed.suppressed === 'number' ? parsed.suppressed : 0,
    };
  } catch {
    return { entries: [], suppressed: 0 };
  }
}

function write(e: CrashEnv, log: StoredLog): void {
  let entries = log.entries;
  // Keep under ~1 MB of localStorage even with long stacks.
  for (;;) {
    const text = JSON.stringify({ entries, suppressed: log.suppressed });
    if (text.length < 1_000_000 || entries.length <= 1) {
      try {
        e.storage.setItem(CRASH_LOG_KEY, text);
      } catch {
        if (entries.length > 1) {
          entries = entries.slice(Math.ceil(entries.length / 2));
          continue;
        }
      }
      break;
    }
    entries = entries.slice(1);
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(CRASH_LOG_EVENT));
  }
}

export interface CrashInput {
  source: CrashSource;
  /** An Error, a thrown value of any kind, or a message. */
  error?: unknown;
  message?: string;
  componentStack?: string | null;
  detail?: CrashEntry['detail'];
}

function describe(error: unknown): { name: string; message: string; stack?: string } {
  if (error && typeof error === 'object') {
    const o = error as { name?: unknown; message?: unknown; stack?: unknown };
    if (typeof o.message === 'string') {
      return {
        name: typeof o.name === 'string' && o.name ? o.name : 'Error',
        message: o.message,
        ...(typeof o.stack === 'string' ? { stack: o.stack } : {}),
      };
    }
    try {
      return { name: 'Error', message: JSON.stringify(error) };
    } catch {
      return { name: 'Error', message: String(error) };
    }
  }
  if (error === undefined) return { name: 'Error', message: '' };
  return { name: 'Error', message: String(error) };
}

/** The first stack frame that is not the message line. */
function topFrame(stack: string | undefined): string {
  if (!stack) return '';
  const lines = stack.split('\n').map((l) => l.trim());
  return lines.find((l) => /^at\s|@|:\d+:\d+/.test(l)) ?? '';
}

function fingerprint(c: Pick<CrashEntry, 'source' | 'name' | 'message' | 'stack'>): string {
  return [c.source, c.name, c.message, topFrame(c.stack)].join('|');
}

/**
 * Record one error. Returns the entry stored or counted, or null when the
 * logger has no storage (server render) or the rate limit applies.
 */
export function recordCrash(input: CrashInput): CrashEntry | null {
  const e = getEnv();
  if (!e) return null;
  const now = e.now();
  const d = describe(input.error);
  const message = scrub(input.message ?? d.message ?? '');
  const stack = d.stack ? scrubStack(d.stack, e.origin) : undefined;
  const componentStack = input.componentStack ? scrubStack(input.componentStack, e.origin, 4000) : undefined;
  const name = scrub(d.name, 80);
  // An earlier session's crash happened elsewhere: this page's route and heap say nothing about it.
  const fromThisPage = input.source !== 'unclean-exit' && input.source !== 'native';
  const route = fromThisPage ? e.route() : undefined;
  const heap = fromThisPage ? e.heapMb?.() : undefined;
  const iso = new Date(now).toISOString();

  const log = read(e);
  const key = fingerprint({ source: input.source, name, message, ...(stack ? { stack } : {}) });
  const same = log.entries.find((x) => fingerprint(x) === key);
  if (same) {
    same.count += 1;
    same.lastSeen = iso;
    if (route) same.route = route;
    log.entries = [...log.entries.filter((x) => x !== same), same];
    write(e, log);
    return same;
  }

  recent = recent.filter((t) => now - t < 60_000);
  if (recent.length >= MAX_NEW_PER_MINUTE) {
    log.suppressed += 1;
    write(e, log);
    return null;
  }
  recent.push(now);

  const detail = { ...(input.detail ?? {}), ...(heap !== undefined ? { heapMb: heap } : {}) };
  const entry: CrashEntry = {
    id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    source: input.source,
    name,
    message,
    ...(stack ? { stack } : {}),
    ...(componentStack ? { componentStack } : {}),
    ...(route ? { route } : {}),
    appVersion: e.appVersion,
    firstSeen: iso,
    lastSeen: iso,
    count: 1,
    ...(Object.keys(detail).length ? { detail } : {}),
  };
  log.entries = [...log.entries, entry].slice(-MAX_ENTRIES);
  write(e, log);
  return entry;
}

export function readCrashLog(): { entries: CrashEntry[]; suppressed: number } {
  const e = getEnv();
  return e ? read(e) : { entries: [], suppressed: 0 };
}

export function clearCrashLog(): void {
  const e = getEnv();
  if (!e) return;
  e.storage.removeItem(CRASH_LOG_KEY);
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(CRASH_LOG_EVENT));
  }
}

export interface CrashReportEnvironment {
  userAgent?: string;
  platform?: string;
  hardwareConcurrency?: number;
  deviceMemoryGb?: number;
  crossOriginIsolated?: boolean;
  webgpu?: boolean;
  desktop?: boolean;
}

export interface CrashReport {
  schema: typeof CRASH_REPORT_SCHEMA;
  createdAt: string;
  appVersion: string;
  environment: CrashReportEnvironment;
  suppressed: number;
  entries: CrashEntry[];
}

/** Facts about the browser that help reproduce a crash; no identifiers. */
function collectEnvironment(): CrashReportEnvironment {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: unknown; userAgentData?: { platform?: string } };
  return {
    userAgent: nav.userAgent,
    ...(nav.userAgentData?.platform ? { platform: nav.userAgentData.platform } : {}),
    hardwareConcurrency: nav.hardwareConcurrency,
    ...(typeof nav.deviceMemory === 'number' ? { deviceMemoryGb: nav.deviceMemory } : {}),
    ...(typeof crossOriginIsolated === 'boolean' ? { crossOriginIsolated } : {}),
    webgpu: 'gpu' in nav && !!nav.gpu,
    desktop: typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window,
  };
}

export function buildCrashReport(environment: CrashReportEnvironment = collectEnvironment()): CrashReport {
  const e = getEnv();
  const { entries, suppressed } = readCrashLog();
  return {
    schema: CRASH_REPORT_SCHEMA,
    createdAt: new Date(e ? e.now() : Date.now()).toISOString(),
    appVersion: e?.appVersion ?? 'unknown',
    environment,
    suppressed,
    entries,
  };
}

// ---------------------------------------------------------------------------
// Sessions that ended without closing
// ---------------------------------------------------------------------------

interface LiveSession {
  startedAt: number;
  lastBeat: number;
  /** 'frozen': hidden, frozen or in the back/forward cache; not expected to answer. */
  state: 'active' | 'frozen';
  route?: string;
  heapMb?: number;
  appVersion: string;
}

type Sessions = Record<string, LiveSession>;

function readSessions(e: CrashEnv): Sessions {
  try {
    const raw = e.storage.getItem(SESSIONS_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : {};
    return v && typeof v === 'object' ? (v as Sessions) : {};
  } catch {
    return {};
  }
}

function writeSessions(e: CrashEnv, s: Sessions): void {
  try {
    if (Object.keys(s).length) e.storage.setItem(SESSIONS_KEY, JSON.stringify(s));
    else e.storage.removeItem(SESSIONS_KEY);
  } catch {
    // Storage full: liveness is best effort.
  }
}

function updateSession(e: CrashEnv, id: string, patch: Partial<LiveSession> | null): void {
  const s = readSessions(e);
  if (patch === null) delete s[id];
  else {
    const now = e.now();
    const route = e.route();
    const heap = e.heapMb?.();
    const prev = s[id];
    s[id] = {
      startedAt: prev?.startedAt ?? now,
      state: prev?.state ?? 'active',
      appVersion: e.appVersion,
      lastBeat: now,
      ...(route ? { route } : {}),
      ...(heap !== undefined ? { heapMb: heap } : {}),
      ...patch,
    };
  }
  writeSessions(e, s);
}

/** A channel other open TAMIAS tabs answer on. BroadcastChannel in the app. */
export interface LivenessChannel {
  post(msg: { type: 'ping' | 'pong'; id: string }): void;
  onMessage(fn: (msg: { type: 'ping' | 'pong'; id: string }) => void): void;
  close(): void;
}

/**
 * Sessions that were running when they were last seen and do not answer now
 * ended without closing. Each becomes one 'unclean-exit' entry. Returns how
 * many were found. `self` is this session's id, already registered or not.
 */
export async function findUncleanExits(
  self: string,
  channel: LivenessChannel | null,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<number> {
  const e = getEnv();
  if (!e) return 0;
  const now = e.now();
  const sessions = readSessions(e);
  const candidates: string[] = [];
  for (const [id, s] of Object.entries(sessions)) {
    if (id === self) continue;
    if (s.state === 'frozen') {
      if (now - s.lastBeat > FORGET_AFTER_MS) delete sessions[id];
      continue;
    }
    candidates.push(id);
  }
  writeSessions(e, sessions);
  if (!candidates.length) return 0;

  const alive = new Set<string>();
  if (channel) {
    channel.onMessage((m) => {
      if (m.type === 'pong') alive.add(m.id);
    });
    channel.post({ type: 'ping', id: self });
    await wait(PING_TIMEOUT_MS);
  }
  // Re-read: a live tab may have beaten or closed while we waited.
  const after = readSessions(e);
  let found = 0;
  for (const id of candidates) {
    const s = after[id];
    if (!s || alive.has(id) || s.state === 'frozen') continue;
    if (e.now() - s.lastBeat < PING_TIMEOUT_MS) continue;
    delete after[id];
    found += 1;
    recordCrash({
      source: 'unclean-exit',
      message: 'The app closed without shutting down: the tab or window crashed, ran out of memory or was killed.',
      detail: {
        lastSeen: new Date(s.lastBeat).toISOString(),
        ranForMin: Math.round((s.lastBeat - s.startedAt) / 60_000),
        ...(s.route ? { lastRoute: s.route } : {}),
        ...(s.heapMb !== undefined ? { heapMb: s.heapMb } : {}),
        ...(s.appVersion ? { sessionVersion: s.appVersion } : {}),
      },
    });
  }
  writeSessions(e, after);
  return found;
}

// ---------------------------------------------------------------------------
// Wiring into the page
// ---------------------------------------------------------------------------

/** Listens to a worker's uncaught errors. Returns the worker. */
export function watchWorker<W extends Pick<Worker, 'addEventListener'>>(worker: W, name: string): W {
  worker.addEventListener('error', (ev: Event) => recordWorkerError(ev, name));
  return worker;
}

/**
 * Records a worker's uncaught error. For a worker whose own code decides
 * what counts: one that could not load and whose work then ran in the page
 * is not a crash (the conversion worker, #164).
 */
export function recordWorkerError(ev: Event, name: string): void {
  const e = ev as ErrorEvent;
  recordCrash({
    source: 'worker',
    error: e.error ?? { name: 'Error', message: e.message || 'The worker failed to start or crashed.' },
    detail: {
      worker: name,
      ...(e.filename ? { at: scrubStack(`${e.filename}:${e.lineno}:${e.colno}`, getEnv()?.origin, 300) } : {}),
    },
  });
}

const BENIGN = [/^ResizeObserver loop/, /^Script error\.?$/];

/** Listens to uncaught errors, rejections and CSP violations of a window. */
export function watchWindow(w: Window, source: 'page' | 'viewer'): void {
  w.addEventListener('error', (ev) => {
    const e = ev as ErrorEvent;
    // Resource load errors (img, script) arrive here without an ErrorEvent message.
    if (!(e.error || e.message)) return;
    // Benign browser notices, and cross-origin script errors that carry nothing.
    if (!e.error && BENIGN.some((re) => re.test(e.message))) return;
    recordCrash({ source: source === 'viewer' ? 'viewer' : 'error', error: e.error ?? e.message });
  });
  w.addEventListener('unhandledrejection', (ev) => {
    recordCrash({
      source: source === 'viewer' ? 'viewer' : 'unhandled-rejection',
      error: (ev as PromiseRejectionEvent).reason,
    });
  });
  w.addEventListener('securitypolicyviolation', (ev) => {
    const v = ev as SecurityPolicyViolationEvent;
    let blocked = v.blockedURI || 'inline';
    try {
      blocked = new URL(blocked).host || blocked;
    } catch {
      // 'inline', 'eval', 'wasm-eval'
    }
    recordCrash({
      source: 'csp',
      message: `The content security policy blocked ${blocked} (${v.effectiveDirective})`,
      detail: { in: source },
    });
  });
}

let installed = false;

/**
 * Start recording. Safe to call once at startup; returns a promise that
 * resolves to the number of earlier sessions that ended without closing.
 */
export function installCrashLogger(): Promise<number> {
  if (installed || typeof window === 'undefined') return Promise.resolve(0);
  installed = true;
  const e = getEnv();
  if (!e) return Promise.resolve(0);
  watchWindow(window, 'page');

  const id = `${e.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel('tamias-liveness');
    channel.addEventListener('message', (m: MessageEvent<{ type: string; id: string }>) => {
      if (m.data?.type === 'ping' && m.data.id !== id) channel?.postMessage({ type: 'pong', id });
    });
  } catch {
    channel = null;
  }

  updateSession(e, id, {});
  window.setInterval(() => updateSession(e, id, {}), HEARTBEAT_MS);
  window.addEventListener('hashchange', () => updateSession(e, id, {}));
  // A clean close, or the page going into the back/forward cache.
  window.addEventListener('pagehide', () => updateSession(e, id, null));
  window.addEventListener('pageshow', (ev) => {
    if ((ev as PageTransitionEvent).persisted) updateSession(e, id, {});
  });
  document.addEventListener('freeze', () => updateSession(e, id, { state: 'frozen' }));
  document.addEventListener('resume', () => updateSession(e, id, { state: 'active' }));

  const pingChannel: LivenessChannel | null = channel
    ? (() => {
        const own = new BroadcastChannel('tamias-liveness');
        return {
          post: (m) => own.postMessage(m),
          onMessage: (fn) => own.addEventListener('message', (m: MessageEvent) => fn(m.data)),
          close: () => own.close(),
        };
      })()
    : null;
  return findUncleanExits(id, pingChannel).finally(() => pingChannel?.close());
}

/** The desktop app's Rust panics, saved by src-tauri and read once. */
export async function importNativeCrashes(take: () => Promise<string[]>): Promise<number> {
  let reports: string[] = [];
  try {
    reports = await take();
  } catch {
    return 0;
  }
  for (const text of reports) {
    const [first = 'panic', ...rest] = text.split('\n');
    recordCrash({
      source: 'native',
      error: { name: 'Panic', message: first, stack: rest.join('\n') },
    });
  }
  return reports.length;
}
