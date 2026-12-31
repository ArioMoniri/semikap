/**
 * Settings › Compute › Graphics card: "Automatic" (the default: the best backend there is) or
 * "Off" (every model on the CPU: WASM in a browser, the native CPU provider in the desktop app).
 * Kept in this browser profile's localStorage by the window; workers, which have no
 * localStorage, ask the window over a BroadcastChannel and follow its changes.
 */
export type GpuPref = 'auto' | 'off';

const KEY = 'tamias.compute.gpu';
const CHANNEL = 'tamias-compute-pref';

type Msg = { kind: 'ask' } | { kind: 'pref'; pref: GpuPref };

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function readGpuPref(): GpuPref {
  return storage()?.getItem(KEY) === 'off' ? 'off' : 'auto';
}

/** The window: store the choice and tell every worker. */
export function writeGpuPref(pref: GpuPref): void {
  const s = storage();
  if (pref === 'off') s?.setItem(KEY, 'off');
  else s?.removeItem(KEY);
  if (typeof BroadcastChannel === 'undefined') return;
  const bc = new BroadcastChannel(CHANNEL);
  bc.postMessage({ kind: 'pref', pref } satisfies Msg);
  bc.close();
}

/** The window: answer workers that ask. Returns the stop function. */
export function startGpuPrefResponder(read: () => GpuPref = readGpuPref): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = (ev: MessageEvent<Msg>) => {
    if (ev.data?.kind === 'ask') bc.postMessage({ kind: 'pref', pref: read() } satisfies Msg);
  };
  return () => bc.close();
}

let known: GpuPref | null = null;
let listener: BroadcastChannel | null = null;

/** The choice, from wherever this runs: localStorage in a window, the window's answer in a worker. */
export async function gpuPref(timeoutMs = 500): Promise<GpuPref> {
  if (storage()) return readGpuPref();
  if (typeof BroadcastChannel === 'undefined') return 'auto';
  if (!listener) {
    listener = new BroadcastChannel(CHANNEL);
    listener.onmessage = (ev: MessageEvent<Msg>) => {
      if (ev.data?.kind === 'pref') known = ev.data.pref;
    };
  }
  if (known) return known;
  const bc = listener;
  return new Promise<GpuPref>((resolve) => {
    const timer = setTimeout(() => resolve(known ?? 'auto'), timeoutMs);
    const prev = bc.onmessage;
    bc.onmessage = (ev: MessageEvent<Msg>) => {
      prev?.call(bc, ev);
      if (ev.data?.kind === 'pref') {
        clearTimeout(timer);
        bc.onmessage = prev;
        resolve(ev.data.pref);
      }
    };
    const ask = new BroadcastChannel(CHANNEL);
    ask.postMessage({ kind: 'ask' } satisfies Msg);
    ask.close();
  });
}

/** Tests only. */
export function resetGpuPrefForTests(): void {
  listener?.close();
  listener = null;
  known = null;
}
