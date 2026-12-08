/**
 * Offline before the viewer was ever downloaded, the OHIF iframe shows the
 * browser's error page (another origin). Reading `services` from it throws a
 * raw "Failed to read a named property 'services'…" error; the bridge treats
 * that as not ready, and once the shell marks the viewer unavailable every
 * wait fails at once with the plain "connect once" message.
 */
import { describe, expect, it } from 'vitest';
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

  it('offline while the viewer is still starting, with viewer files missing, the wait ends once nothing moves', async () => {
    const bridge = new OhifBridge(() => null, registry, 'http://app.test');
    bridge.offlineAssetsMissing = async () => true;
    bridge.offlineStallMs = 500;
    const t0 = Date.now();
    await expect(bridge.waitForReady(60_000)).rejects.toThrow(CONNECT_ONCE);
    expect(Date.now() - t0).toBeLessThan(3_000);
  });

  it('offline with viewer files missing, a viewer that is still starting gets the stall window first', async () => {
    const bridge = new OhifBridge(() => null, registry, 'http://app.test');
    bridge.offlineAssetsMissing = async () => true;
    // Default 8 s window: a 1.5 s wait ends on its own timeout, not "connect once".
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
