import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkDesktopUpdate, desktopInfo, type DesktopInfo } from '../src/lib/desktop/updater';
import { desktopOriginNotice } from '../src/lib/diagnostics/startup';

const info = (over: Partial<DesktopInfo> = {}): DesktopInfo => ({
  debugBuild: false,
  origin: 'http://127.0.0.1:26427',
  portBusy: false,
  port: 26427,
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('@tauri-apps/plugin-updater');
});

describe('desktopInfo', () => {
  it('is null in the browser and reads what the shell injected', () => {
    vi.stubGlobal('window', {});
    expect(desktopInfo()).toBeNull();
    vi.stubGlobal('window', { __TAMIAS_DESKTOP__: info({ portBusy: true }) });
    expect(desktopInfo()?.portBusy).toBe(true);
  });
});

describe('checkDesktopUpdate', () => {
  it('makes no request in a debug build', async () => {
    const check = vi.fn();
    vi.doMock('@tauri-apps/plugin-updater', () => ({ check }));
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, __TAMIAS_DESKTOP__: info({ debugBuild: true }) });
    await expect(checkDesktopUpdate()).resolves.toEqual({ available: false, skipped: 'debug-build' });
    expect(check).not.toHaveBeenCalled();
  });

  it('is a no-op in the browser', async () => {
    vi.stubGlobal('window', {});
    await expect(checkDesktopUpdate()).resolves.toEqual({ available: false });
  });
});

describe('desktopOriginNotice', () => {
  it('says nothing in the browser or when the app owns its port', () => {
    expect(desktopOriginNotice(null)).toBeNull();
    expect(desktopOriginNotice(info())).toBeNull();
  });

  it('explains the limited mode when the port was taken', () => {
    const msg = desktopOriginNotice(info({ portBusy: true, origin: null }));
    expect(msg).toMatch(/port 26427/);
    expect(msg).toMatch(/one CPU thread, no WebGPU/);
    expect(msg).toMatch(/restart TAMIAS/);
  });
});
