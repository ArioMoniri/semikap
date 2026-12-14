/**
 * Offline before the viewer was ever downloaded, the OHIF iframe shows the
 * browser's error page (another origin). Reading `services` from it throws a
 * raw "Failed to read a named property 'services'…" error; the bridge treats
 * that as not ready, and once the shell marks the viewer unavailable every
 * wait fails at once with the plain "connect once" message.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OhifBridge } from '../src/lib/ohif/bridge';
import { CONNECT_ONCE } from '../src/lib/offline/assets';
import type { TamiasOhifRegistry } from '../src/lib/ohif/bridge';

const crossOrigin = new Proxy(
  {},
  {
    get() {
      throw new DOMException("Failed to read a named property 'services' from 'Window'", 'SecurityError');
    },
  },
);

const registry = {} as TamiasOhifRegistry;

// A fake-timer test that fails must not leave fake timers to the next one.
afterEach(() => void vi.useRealTimers());

describe('OhifBridge when the viewer cannot load', () => {
  it('is not ready, and does not throw, on a cross-origin error page', () => {
    const bridge = new OhifBridge(() => crossOrigin as never, registry, 'http://app.test');
    expect(bridge.isReady()).toBe(false);
  });

  it('fails waits at once with the plain message once marked unavailable', async () => {
    const bridge = new OhifBridge(() => null, registry, 'http://app.test');
    const waiting = bridge.waitForReady(60_000);
    bridge.setUnavailable(true);
    await expect(waiting).rejects.toThrow(CONNECT_ONCE);
    await expect(bridge.waitForReady(60_000)).rejects.toThrow(CONNECT_ONCE);
    bridge.setUnavailable(false);
    await expect(bridge.waitForReady(10)).rejects.toThrow(/Timed out/);
  });

  it('tells a listener that subscribes after the viewer was marked unavailable', () => {
    // Offline, the iframe's error page can load (and the shell mark the viewer
    // unavailable) before the shell's listener is subscribed. Told only of
    // later changes, the store stayed at "Starting viewer…" for good.
    const bridge = new OhifBridge(() => crossOrigin as never, registry, 'http://app.test');
    bridge.setUnavailable(true);
    const seen: boolean[] = [];
    const off = bridge.onUnavailableChange((on) => seen.push(on));
    bridge.setUnavailable(true); // marked again: not a change
    bridge.setUnavailable(false);
    off();
    bridge.setUnavailable(true);
    expect(seen).toEqual([true, false]);
  });

  it('offline while the viewer is still starting, with viewer files missing, time alone is no evidence it cannot start (#124)', async () => {
    vi.useFakeTimers();
    try {
      const bridge = new OhifBridge(() => null, registry, 'http://app.test');
      bridge.offlineAssetsMissing = async () => true;
      const outcome = bridge.waitForReady(30_000).then(
        () => 'ready',
        (e: Error) => e.message
      );
      // A busy machine: a viewer that starts fine can take well over 8 s.
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await outcome).toMatch(/Timed out/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with viewer files missing, a viewer page that loaded without its first script cannot start, and says so within seconds', async () => {
    vi.useFakeTimers();
    try {
      // The cached page loaded, but its scripts (tamias-boot.js first) are gone from the cache.
      const page = { location: { origin: 'http://app.test', pathname: '/ohif/', search: '' }, document: { readyState: 'complete' } };
      const bridge = new OhifBridge(() => page as never, registry, 'http://app.test');
      bridge.offlineAssetsMissing = async () => true;
      let at = 0;
      const t0 = Date.now();
      const outcome = bridge.waitForReady(60_000).then(
        () => 'ready',
        (e: Error) => ((at = Date.now()), e.message)
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await outcome).toContain(CONNECT_ONCE);
      expect(at - t0).toBeLessThan(2_500);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with viewer files missing, a viewer script its boot script saw fail means it cannot start', async () => {
    vi.useFakeTimers();
    try {
      const page = {
        location: { origin: 'http://app.test', pathname: '/ohif/', search: '' },
        document: { readyState: 'interactive' },
        __tamiasBoot: true,
        // Failed before the shell began to wait (the iframe's load event comes after the scripts).
        __tamiasAssetFailures: [{ url: 'http://app.test/ohif/app.bundle.0123456789abcdef.js', at: Date.now() - 5_000 }],
      };
      const bridge = new OhifBridge(() => page as never, registry, 'http://app.test');
      bridge.offlineAssetsMissing = async () => true;
      const outcome = bridge.waitForReady(60_000).then(
        () => 'ready',
        (e: Error) => e.message
      );
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await outcome).toContain(CONNECT_ONCE);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with viewer files missing, a viewer page that is still starting (its first script ran, nothing failed) is waited for', async () => {
    vi.useFakeTimers();
    try {
      const page = { location: { origin: 'http://app.test', pathname: '/ohif/', search: '' }, document: { readyState: 'complete' }, __tamiasBoot: true, __tamiasAssetFailures: [] };
      const bridge = new OhifBridge(() => page as never, registry, 'http://app.test');
      bridge.offlineAssetsMissing = async () => true;
      const outcome = bridge.waitForReady(20_000).then(
        () => 'ready',
        (e: Error) => e.message
      );
      await vi.advanceTimersByTimeAsync(21_000);
      expect(await outcome).toMatch(/Timed out/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with viewer files missing, a viewer that is still starting is not cut short', async () => {
    const bridge = new OhifBridge(() => null, registry, 'http://app.test');
    bridge.offlineAssetsMissing = async () => true;
    // A 1.5 s wait ends on its own timeout, not "connect once".
    await expect(bridge.waitForReady(1_500)).rejects.toThrow(/Timed out/);
  });

  it('offline on the browser error page with viewer files missing, the wait ends within about a second', async () => {
    const bridge = new OhifBridge(() => crossOrigin as never, registry, 'http://app.test');
    bridge.offlineAssetsMissing = async () => true;
    const t0 = Date.now();
    await expect(bridge.waitForReady(60_000)).rejects.toThrow(CONNECT_ONCE);
    expect(Date.now() - t0).toBeLessThan(3_000);
  });
});
