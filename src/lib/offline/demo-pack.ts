/**
 * "Save everything for a demo" (issue #142): one action, in Settings ›
 * Storage › Offline use and under the examples' "Manage downloads", that
 * saves the viewer, the model runtime and every example on this device, so a
 * demo then runs with no network.
 *
 * Nothing here downloads by itself: the viewer and runtime go through
 * warmOfflinePack (the build's offline-pack.json, from the app's own site),
 * each example through downloadExample (the host examples have always come
 * from). Sizes are the pack's and the example list's own. The plan, the run
 * and the controller both buttons share are here, without React, so they are
 * tested in node (tests/demo-pack.test.ts).
 *
 * Failures are plain sentences: never a file name, an address or a series.
 */
import { EXAMPLES, ExampleDownloadError, type DownloadProgress, type Example } from '../fs/examples';
import { failureText } from '../ui/example-copy';
import {
  DOWNLOAD_STOPPED,
  STORAGE_FULL,
  formatMegabytes,
  storageWarning,
  type OfflinePack,
  type PackPart,
  type PackStatus,
  type PartBytes,
  type WarmProgress,
} from './assets';

export type DemoItemState = 'saved' | 'waiting' | 'saving' | 'failed' | 'stopped';

export interface DemoItem {
  /** 'viewer', 'runtime' or the example's id. */
  id: string;
  kind: 'viewer' | 'runtime' | 'example';
  label: string;
  /** Bytes this item adds to the demo (a file two examples share counts in the first). */
  total: number;
  /** Bytes of it kept on this device. */
  done: number;
  state: DemoItemState;
  /** Nothing to save: it comes with the app (or the desktop app). */
  included?: string;
  /** Why it could not be saved, in one plain sentence. */
  failure?: string;
}

export interface DemoPlan {
  items: DemoItem[];
  /** The desktop app ships the viewer and the runtime. */
  desktop: boolean;
}

export const DEMO_READY = 'Demo ready. Works without a network.';
/** The same words "Make available offline" says when it is stopped. */
export const DEMO_STOPPED = DOWNLOAD_STOPPED;

const RUNTIME_PARTS: readonly PackPart[] = ['runtime', 'foundation'];

/**
 * What the demo saves, and what of it is kept already. `parts` is
 * packParts() (bytes kept per part), `saved` savedExampleFiles().
 */
export function planDemo(o: {
  pack: OfflinePack | null;
  parts: Record<PackPart, PartBytes> | null;
  saved: ReadonlyMap<string, number | null>;
  desktop: boolean;
  examples?: readonly Example[];
}): DemoPlan {
  const items: DemoItem[] = [];
  const part = (id: 'viewer' | 'runtime', label: string, of: readonly PackPart[]): DemoItem => {
    if (o.desktop || !o.pack || !o.parts) {
      return { id, kind: id, label, total: 0, done: 0, state: 'saved', included: 'Comes with the desktop app' };
    }
    const total = of.reduce((s, p) => s + o.parts![p].total, 0);
    const done = Math.min(total, of.reduce((s, p) => s + o.parts![p].kept, 0));
    return { id, kind: id, label, total, done, state: done >= total ? 'saved' : 'waiting' };
  };
  items.push(part('viewer', 'Viewer', ['viewer']), part('runtime', 'Model runtime', RUNTIME_PARTS));

  const counted = new Set<string>();
  for (const ex of o.examples ?? EXAMPLES) {
    if (ex.files.length === 0) {
      items.push({ id: ex.id, kind: 'example', label: ex.name, total: 0, done: 0, state: 'saved', included: 'Comes with the app' });
      continue;
    }
    const own = ex.files.filter((f) => !counted.has(f.name));
    for (const f of own) counted.add(f.name);
    const isSaved = (name: string) => o.saved.get(name) != null;
    const total = own.reduce((s, f) => s + f.bytes, 0);
    const done = own.filter((f) => isSaved(f.name)).reduce((s, f) => s + f.bytes, 0);
    items.push({ id: ex.id, kind: 'example', label: ex.name, total, done, state: ex.files.every((f) => isSaved(f.name)) ? 'saved' : 'waiting' });
  }
  return { items, desktop: o.desktop };
}

export const demoTotal = (items: readonly DemoItem[]): number => items.reduce((s, i) => s + i.total, 0);
const demoDone = (items: readonly DemoItem[]): number => items.reduce((s, i) => s + (i.state === 'saved' ? i.total : Math.min(i.done, i.total)), 0);
export const demoRemaining = (items: readonly DemoItem[]): number => demoTotal(items) - demoDone(items);
export const demoReady = (items: readonly DemoItem[]): boolean => items.every((i) => i.state === 'saved');

/** 0 to 1: how much of the demo is on this device. */
export function demoFraction(items: readonly DemoItem[]): number {
  const total = demoTotal(items);
  return total > 0 ? demoDone(items) / total : 1;
}

/** The line under the button: the total, and what is still to download once part of it is kept. */
export function demoHelper(plan: DemoPlan): string {
  const total = demoTotal(plan.items);
  const left = demoRemaining(plan.items);
  const amount = left > 0 && left < total ? `${formatMegabytes(total)}, ${size(left)} still to download` : formatMegabytes(total);
  return plan.desktop
    ? `Saves all examples on this device (${amount}). The viewer and model runtime come with the desktop app.`
    : `Saves the viewer, the model runtime and all examples on this device (${amount}). Then it works without a network.`;
}

/**
 * Settings › Offline use shows "Make available offline" and "Save everything
 * for a demo" side by side, with one short line for both: what each still
 * downloads (each button's full sentence is its description for screen readers).
 */
export function settingsSizeLine(packLeft: number, demoLeft: number): string {
  return `Viewer and runtime ${formatMegabytes(packLeft)}; with all examples ${formatMegabytes(demoLeft)}.`;
}

/** "7.8 MB", "475 KB": the list's sizes, in the units of the helper's total. */
function size(bytes: number): string {
  if (bytes >= 1_000_000) return formatMegabytes(bytes);
  return `${bytes > 0 ? Math.max(1, Math.round(bytes / 1_000)) : 0} KB`;
}

/** What a row of the list says on the right. */
export function itemStatusText(item: DemoItem): string {
  const left = Math.max(0, item.total - item.done);
  switch (item.state) {
    case 'saved':
      return item.included ?? 'Saved';
    case 'waiting':
      // An example whose files an earlier row saves has nothing of its own to download.
      return left > 0 ? `Waiting, ${size(left)}` : 'Waiting';
    case 'saving':
      return `${size(Math.min(item.done, item.total))} of ${size(item.total)}`;
    case 'stopped':
      return 'Not saved';
    case 'failed':
      return item.failure ?? 'Not saved';
  }
}

/** One sentence after a run where something could not be saved; null when nothing failed. */
export function demoSummary(items: readonly DemoItem[]): string | null {
  const failed = items.filter((i) => i.state === 'failed');
  if (failed.length === 0) return null;
  return failed.length === 1
    ? `${failed[0]!.label} could not be saved. Try it again below.`
    : `${failed.length} items could not be saved. Try each one again below.`;
}

// --- Run -----------------------------------------------------------------------

export interface DemoDeps {
  /** warmOfflinePack for these parts. */
  warm(parts: readonly PackPart[], o: { signal: AbortSignal; onProgress(p: WarmProgress): void }): Promise<PackStatus>;
  /** downloadExample. */
  download(id: string, o: { signal: AbortSignal; onProgress(p: DownloadProgress): void }): Promise<'done' | 'cancelled'>;
  online?(): boolean;
}

export type DemoOutcome = 'ready' | 'partial' | 'stopped';

const isQuota = (e: unknown) => e instanceof Error && (e.name === 'QuotaExceededError' || /quota/i.test(e.name));

/** The one sentence for an item that could not be saved. Never the error's own text: it can name a file. */
function failureOf(item: DemoItem, e: unknown, online: boolean): string {
  if (e instanceof ExampleDownloadError) return failureText(e.failure, online);
  if (isQuota(e)) return item.kind === 'example' ? failureText({ kind: 'storage', bytes: item.total }, online) : STORAGE_FULL;
  if (!online) return 'You are offline. Connect to save this.';
  return item.kind === 'example' ? 'Could not download this example. Try again.' : "Could not download it from this app's own site. Try again.";
}

/**
 * Save each item that is not saved yet (or only those in `only`), one after
 * the other. One that fails is marked with its reason and the rest go on.
 * After `signal` aborts, the item in flight and every one not started are
 * "stopped"; what was saved stays.
 */
export async function runDemo(
  start: readonly DemoItem[],
  deps: DemoDeps,
  o: { signal: AbortSignal; only?: readonly string[]; onChange(items: DemoItem[]): void },
): Promise<{ items: DemoItem[]; outcome: DemoOutcome }> {
  let items = start.map((i) => ({ ...i }));
  const set = (id: string, patch: Partial<DemoItem>) => {
    items = items.map((i) => (i.id === id ? { ...i, ...patch } : i));
    o.onChange(items);
  };
  const online = () => deps.online?.() ?? true;
  const todo = items.filter((i) => i.state !== 'saved' && (!o.only || o.only.includes(i.id))).map((i) => i.id);
  let stopped = false;
  for (const id of todo) {
    const item = items.find((i) => i.id === id)!;
    if (o.signal.aborted) {
      stopped = true;
      set(id, { state: 'stopped' });
      continue;
    }
    // What is kept of it already: the bar starts there (an example's saved files, part of the viewer).
    const before = item.done;
    set(id, { state: 'saving', done: before, failure: undefined });
    const progress = (loaded: number) => {
      if (!o.signal.aborted) set(id, { done: Math.min(item.total, before + loaded) });
    };
    try {
      if (item.kind === 'example') {
        const result = await deps.download(id, { signal: o.signal, onProgress: (p) => progress(p.loaded) });
        if (result === 'cancelled') throw new DOMException('Cancelled', 'AbortError');
        set(id, { state: 'saved', done: item.total });
      } else {
        const parts = item.kind === 'viewer' ? (['viewer'] as const) : RUNTIME_PARTS;
        const status = await deps.warm(parts, { signal: o.signal, onProgress: (p) => progress(p.done) });
        if (parts.every((p) => status[p])) set(id, { state: 'saved', done: item.total });
        // Every file arrived but the service worker did not keep them all: the browser is out of room.
        else set(id, { state: 'failed', failure: STORAGE_FULL });
      }
    } catch (e) {
      if (o.signal.aborted) {
        stopped = true;
        set(id, { state: 'stopped' });
      } else {
        set(id, { state: 'failed', failure: failureOf(item, e, online()) });
      }
    }
  }
  return { items, outcome: outcomeOf(items, stopped) };
}

function outcomeOf(items: readonly DemoItem[], stopped: boolean): DemoOutcome {
  if (stopped) return 'stopped';
  if (demoReady(items)) return 'ready';
  return items.some((i) => i.state === 'failed') ? 'partial' : 'stopped';
}

// --- Controller ----------------------------------------------------------------

export interface DemoEnv extends DemoDeps {
  /** What the demo saves and what is kept, read afresh; null where it cannot be saved (no service worker). */
  plan(): Promise<DemoPlan | null>;
  freeStorage(): Promise<number | null>;
  /** After a run (the status bar's check, the examples list). */
  after?(outcome: DemoOutcome): Promise<void>;
}

export interface DemoSnapshot {
  /** Null until the plan has been read, or where it cannot be saved. */
  items: DemoItem[] | null;
  desktop: boolean;
  running: boolean;
  /** How the last run ended; null before one. */
  outcome: DemoOutcome | null;
  /** Too little room, as the browser says, before it started. */
  warning: string | null;
}

/**
 * The one demo run of the page: both buttons drive it, so a second click
 * (on either) while it runs starts nothing new, and both show the same list.
 */
export function demoController(env: DemoEnv, publish: (s: DemoSnapshot) => void) {
  let snap: DemoSnapshot = { items: null, desktop: false, running: false, outcome: null, warning: null };
  let running: Promise<void> | null = null;
  let ctl: AbortController | null = null;
  const update = (patch: Partial<DemoSnapshot>) => {
    snap = { ...snap, ...patch };
    publish(snap);
  };

  /** Read the plan again (nothing runs). Failures of the last run stay on their rows. */
  /** Each read of the plan is numbered: an answer that comes after a later one is dropped. */
  let reads = 0;
  const load = async (): Promise<void> => {
    if (running) return;
    const n = ++reads;
    const plan = await env.plan();
    if (running || n !== reads) return;
    update({ items: plan ? carry(plan.items, snap.items, false) : null, desktop: plan?.desktop ?? false });
  };

  const start = (only?: readonly string[]): Promise<void> => {
    if (running) return running;
    const c = new AbortController();
    ctl = c;
    running = (async () => {
      ++reads;
      // A full run starts every row afresh; "Try again" on one row keeps the others as they were.
      const fresh = (i: DemoItem): DemoItem => (i.state === 'failed' || i.state === 'stopped' ? { ...i, state: 'waiting', failure: undefined } : i);
      update({ running: true, outcome: null, warning: null, ...(snap.items && !only ? { items: snap.items.map(fresh) } : {}) });
      let outcome: DemoOutcome = 'stopped';
      try {
        const plan = await env.plan();
        if (!plan) {
          update({ items: null });
          return;
        }
        const items = carry(plan.items, snap.items, true, only);
        const needed = items.filter((i) => !only || only.includes(i.id)).reduce((s, i) => s + (i.state === 'saved' ? 0 : i.total - i.done), 0);
        update({ items, desktop: plan.desktop, warning: storageWarning(await env.freeStorage(), needed) });
        const result = await runDemo(items, env, { signal: c.signal, ...(only ? { only } : {}), onChange: (next) => update({ items: next }) });
        outcome = result.outcome;
        update({ items: result.items, ...(outcome === 'ready' ? { warning: null } : {}) });
      } finally {
        await env.after?.(outcome).catch(() => undefined);
        ctl = null;
        running = null;
        update({ running: false, outcome });
      }
    })();
    return running;
  };

  const stop = () => ctl?.abort();
  return { load, start, stop };
}

/**
 * A fresh plan, with the last run's failed or stopped rows kept as they were
 * where they are still not saved: all of them when the list is only read
 * again (`only` undefined, `run` false), the ones a "Try again" does not
 * retry (`only`). A full run starts every row afresh.
 */
function carry(fresh: readonly DemoItem[], last: readonly DemoItem[] | null, run: boolean, only?: readonly string[]): DemoItem[] {
  return fresh.map((i) => {
    if (i.state === 'saved' || only?.includes(i.id) || (run && !only)) return i;
    const was = last?.find((l) => l.id === i.id);
    if (!was || (was.state !== 'failed' && was.state !== 'stopped')) return i;
    return { ...i, state: was.state, ...(was.failure ? { failure: was.failure } : {}) };
  });
}
