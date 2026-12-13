/**
 * Reproducibility environment capture (Phase 3).
 *
 * Turns a resolved runtime {@link BackendInfo} into a portable {@link ReproEnv}
 * so benchmark records carry what hardware/runtime produced them and can be
 * compared across browsers and devices. Pure — the only ambient access is a
 * guarded read of `globalThis.navigator` (userAgent, hardwareConcurrency,
 * deviceMemory) and of whether a window exists; whatever is absent is simply
 * omitted. Cores, memory and the OS family are what the runtime log
 * (./runtime-log) already records for every run, at the same coarseness.
 * No PHI, no network, no DOM mutation.
 */

import type { BackendInfo } from '../../types';
import type { ReproEnv } from './types';
import { parseUserAgent } from './runtime-log';

/**
 * Capture the reproducibility environment from a backend + app version.
 *
 * @contract Returns a ReproEnv whose `provider` is `backend.provider` (or
 * `'wasm'` when `backend` is null); adapterVendor/adapterArchitecture come from
 * `backend.adapter`, wasmThreads/crossOriginIsolated from `backend`, and
 * userAgent from `globalThis.navigator?.userAgent` when present. Every optional
 * field that resolves to `undefined` is omitted from the returned object.
 */
export function captureEnv(backend: BackendInfo | null, appVersion: string): ReproEnv {
  const env: ReproEnv = {
    provider: backend?.provider ?? 'wasm',
    appVersion,
  };

  const adapter = backend?.adapter;
  if (adapter?.vendor !== undefined) env.adapterVendor = adapter.vendor;
  if (adapter?.architecture !== undefined) env.adapterArchitecture = adapter.architecture;

  if (backend?.wasmThreads !== undefined) env.wasmThreads = backend.wasmThreads;
  if (backend?.crossOriginIsolated !== undefined) {
    env.crossOriginIsolated = backend.crossOriginIsolated;
  }

  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  if (nav?.userAgent !== undefined) env.userAgent = nav.userAgent;
  // The same hardware facts, at the same coarseness, as the runtime log keeps
  // (./runtime-log: hardwareConcurrency, deviceMemory, OS family from the user agent).
  if (typeof nav?.hardwareConcurrency === 'number') env.cpuCores = nav.hardwareConcurrency;
  if (typeof nav?.deviceMemory === 'number') env.memoryGb = nav.deviceMemory;
  if (nav?.userAgent) {
    const os = parseUserAgent(nav.userAgent).os;
    if (os !== 'Unknown') env.os = os;
  }
  // Node also has a navigator; only a window means a browser or the desktop WebView.
  if ('window' in globalThis) env.runner = '__TAURI_INTERNALS__' in globalThis ? 'desktop' : 'browser';

  return env;
}

/**
 * Render a one-line human summary of a ReproEnv.
 *
 * @contract Returns segments joined by `' · '`: the provider, then the adapter
 * label (vendor and architecture joined by a space, omitting whichever is
 * absent) when either is present, then the literal `'COI'` when
 * `crossOriginIsolated` is true. e.g. `'webgpu · apple metal-3 · COI'`.
 */
export function describeEnv(env: ReproEnv): string {
  const segments: string[] = [env.provider];

  const adapter = [env.adapterVendor, env.adapterArchitecture]
    .filter((part): part is string => part !== undefined)
    .join(' ');
  if (adapter.length > 0) segments.push(adapter);

  if (env.crossOriginIsolated === true) segments.push('COI');

  return segments.join(' · ');
}
