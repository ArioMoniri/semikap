/**
 * The update banner and the update page (src/lib/ui/update-flow.ts): which
 * version the banner offers, "Later" for one version only, and what the
 * download says while it runs or after it failed.
 */
import { describe, expect, it } from 'vitest';
import {
  LATER_KEY,
  compareVersions,
  installErrorText,
  progressPercent,
  progressText,
  readLater,
  showBanner,
  storeLater,
} from '../src/lib/ui/update-flow';

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}

describe('compareVersions', () => {
  it('orders by number, not by text', () => {
    expect(compareVersions('0.22.0', '0.21.1')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.21.1', '0.22.0')).toBeLessThan(0);
  });
  it('puts a pre-release before its release and ignores build metadata', () => {
    expect(compareVersions('0.22.0-rc.1', '0.22.0')).toBeLessThan(0);
    expect(compareVersions('0.22.0-rc.2', '0.22.0-rc.1')).toBeGreaterThan(0);
    expect(compareVersions('0.22.0+build.7', '0.22.0')).toBe(0);
    expect(compareVersions('v0.22.0', '0.22.0')).toBe(0);
  });
});

describe('the banner', () => {
  it('shows for an update nobody put off', () => {
    expect(showBanner('0.22.0', null)).toBe(true);
  });
  it('stays away after "Later" for that version, and comes back only for a newer one', () => {
    expect(showBanner('0.22.0', '0.22.0')).toBe(false);
    expect(showBanner('0.22.0+build.2', '0.22.0')).toBe(false);
    expect(showBanner('0.21.9', '0.22.0')).toBe(false);
    expect(showBanner('0.22.1', '0.22.0')).toBe(true);
    expect(showBanner('0.23.0-rc.1', '0.22.0')).toBe(true);
  });
  it('shows nothing without a version', () => {
    expect(showBanner(undefined, null)).toBe(false);
    expect(showBanner('', null)).toBe(false);
  });
  it('keeps "Later" across restarts, and a broken value counts as none', () => {
    const store = memoryStore();
    expect(readLater(store)).toBeNull();
    storeLater('0.22.0', store);
    expect(store.m.get(LATER_KEY)).toBe('0.22.0');
    expect(readLater(store)).toBe('0.22.0');
    store.setItem(LATER_KEY, 'not a version <script>');
    expect(readLater(store)).toBeNull();
    // No storage (a locked-down window): nothing is kept, nothing throws.
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readLater(broken)).toBeNull();
    expect(() => storeLater('0.22.0', broken)).not.toThrow();
  });
});

describe('download progress', () => {
  it('is a whole percentage once the size is known', () => {
    expect(progressPercent({ downloaded: 0, total: null })).toBeNull();
    expect(progressPercent({ downloaded: 42, total: 100 })).toBe(42);
    expect(progressPercent({ downloaded: 1, total: 3 })).toBe(33);
    expect(progressPercent({ downloaded: 120, total: 100 })).toBe(100);
    expect(progressPercent({ downloaded: 5, total: 0 })).toBeNull();
  });
  it('says how much is done, in MB', () => {
    expect(progressText({ downloaded: 0, total: null })).toBe('Starting the download…');
    expect(progressText({ downloaded: 12_400_000, total: null })).toBe('12.4 MB downloaded');
    expect(progressText({ downloaded: 12_400_000, total: 48_000_000 })).toBe('12.4 of 48.0 MB');
  });
});

describe('install errors', () => {
  it('are said plainly, with what to do', () => {
    expect(
      installErrorText(
        new Error('error sending request for url (https://github.com/...): connection refused')
      )
    ).toBe('The update could not be downloaded. Check the connection and try again.');
    expect(installErrorText(new Error('signature verification failed: invalid signature'))).toBe(
      'The downloaded update did not match its signature, so it was not installed. Try again later.'
    );
    expect(installErrorText('boom')).toBe('The update could not be installed. Try again.');
  });
});
