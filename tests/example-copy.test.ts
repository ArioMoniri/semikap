/**
 * Wording of a download in Open › Examples (lib/ui/example-copy.ts, #140):
 * size before, bytes and time left during, one sentence when it stops.
 */
import { describe, expect, it } from 'vitest';
import {
  ETA_AFTER_MS,
  DOWNLOAD_NOT_THE_FILE,
  SAVED_COPY_REMOVED,
  VIEWER_NOT_SAVED,
  downloadLabel,
  failureText,
  offlineLabel,
  progressPercent,
  progressText,
  secondsLeft,
} from '../src/lib/ui/example-copy';
import type { DownloadFailure } from '../src/lib/fs/examples';

const MB = 1024 * 1024;

describe('progress of a download', () => {
  it('says bytes done of bytes expected, in whole units', () => {
    expect(progressText({ loaded: 0, total: 7_753_434, dataMs: 0, stalled: false })).toBe('0 KB of 7 MB');
    expect(progressText({ loaded: 310 * 1024, total: 465 * 1024, dataMs: 500, stalled: false })).toBe('310 KB of 465 KB');
    expect(progressText({ loaded: 3.2 * MB, total: 7.4 * MB, dataMs: 1000, stalled: false })).toBe('3 MB of 7 MB');
    // The shape the row is tested for (issue #140, criterion 7), at any point of a download.
    for (const loaded of [0, 1, 1023, 500_000, MB - 1, MB, 5 * MB, 7_753_434]) {
      expect(progressText({ loaded, total: 7_753_434, dataMs: 0, stalled: false })).toMatch(/^\d+ (KB|MB) of \d+ (KB|MB)$/);
    }
  });

  it('gives no time left until data has arrived for two seconds', () => {
    expect(ETA_AFTER_MS).toBe(2000);
    const half = { loaded: 2 * MB, total: 4 * MB, stalled: false };
    expect(secondsLeft({ ...half, dataMs: 0 })).toBeNull();
    expect(secondsLeft({ ...half, dataMs: 1999 })).toBeNull();
    expect(progressText({ ...half, dataMs: 1999 })).toBe('2 MB of 4 MB');
    // Half done in 2 s: 2 s more.
    expect(secondsLeft({ ...half, dataMs: 2000 })).toBe(2);
    expect(progressText({ ...half, dataMs: 2000 })).toBe('2 MB of 4 MB, about 2 s left');
  });

  it('estimates from the average rate so far, in seconds, then minutes', () => {
    // 1 MB in 4 s, 9 MB to go: 36 s.
    expect(secondsLeft({ loaded: MB, total: 10 * MB, dataMs: 4000 })).toBe(36);
    // 1 MB in 30 s, 9 MB to go: 270 s.
    expect(progressText({ loaded: MB, total: 10 * MB, dataMs: 30_000, stalled: false })).toBe('1 MB of 10 MB, about 5 min left');
    // Never "0 s left" while bytes are missing.
    expect(secondsLeft({ loaded: 10 * MB - 1, total: 10 * MB, dataMs: 5000 })).toBe(1);
    // Nothing to estimate when nothing arrived or all of it did.
    expect(secondsLeft({ loaded: 0, total: MB, dataMs: 5000 })).toBeNull();
    expect(secondsLeft({ loaded: MB, total: MB, dataMs: 5000 })).toBeNull();
  });

  it('says it is still waiting when no data came for a while, with no time left', () => {
    expect(progressText({ loaded: MB, total: 4 * MB, dataMs: 30_000, stalled: true })).toBe('1 MB of 4 MB. Still waiting for the server…');
  });

  it('gives a whole per cent between 0 and 100', () => {
    expect(progressPercent({ loaded: 0, total: 0 })).toBe(0);
    expect(progressPercent({ loaded: 0, total: 100 })).toBe(0);
    expect(progressPercent({ loaded: 1, total: 3 })).toBe(33);
    expect(progressPercent({ loaded: 3, total: 3 })).toBe(100);
    expect(progressPercent({ loaded: 5, total: 3 })).toBe(100);
  });
});

describe('size labels', () => {
  it('names the size before the download and when there is no network', () => {
    expect(downloadLabel(7_753_434)).toBe('7.4 MB download');
    expect(downloadLabel(4_336_029)).toBe('4.1 MB download');
    expect(downloadLabel(1009)).toBe('1 KB download');
    expect(offlineLabel(7_753_434)).toBe('Needs a network connection (7.4 MB).');
    for (const n of [1009, 4_336_029, 7_753_434]) expect(downloadLabel(n)).toMatch(/^\d+(\.\d+)? (KB|MB) download$/);
  });
});

describe('a download that stopped', () => {
  const all: DownloadFailure[] = [
    { kind: 'connection', saved: 0, total: 3 },
    { kind: 'connection', saved: 1, total: 3 },
    { kind: 'server', status: 404 },
    { kind: 'server', status: 503 },
    { kind: 'storage', bytes: 7_753_434 },
      { kind: 'corrupt' },
  ];

  it('says what happened in one or two plain sentences', () => {
    expect(all.map((f) => failureText(f))).toEqual([
      'The connection was lost before anything was saved.',
      'The connection was lost. 1 of 3 files saved.',
      'The download server answered 404. Try again later, or use the example that comes with the app.',
      'The download server answered 503. Try again later, or use the example that comes with the app.',
      'Not enough browser storage. This example needs 7.4 MB.',
      'The download was not the expected file, so nothing was saved. Try again.',
    ]);
  });

  it('says "You are offline" when the browser knows there is no network (radiologist simulation F-32)', () => {
    expect(failureText({ kind: 'connection', saved: 0, total: 3 }, false)).toBe('You are offline. Connect once to download this example.');
    expect(failureText({ kind: 'connection', saved: 1, total: 3 }, false)).toBe(
      'You are offline. 1 of 3 files saved; connect to download the rest.',
    );
    // A server's answer and a storage limit are what they are, online or not.
    expect(failureText({ kind: 'server', status: 404 }, false)).toContain('404');
    expect(failureText({ kind: 'storage', bytes: 1024 }, false)).toContain('Not enough browser storage');
  });

  it('never lists file names or addresses, and stays within 120 characters', () => {
    for (const [f, online] of all.flatMap((x) => [[x, true], [x, false]] as const)) {
      const t = failureText(f, online);
      expect(t).not.toContain('Failed to fetch');
      expect(t.length, t).toBeLessThanOrEqual(120);
      expect(t).not.toMatch(/\.json|\.onnx|\.nii|https?:|githubusercontent/);
      // No list of failures strung together with semicolons (one clause after one is fine).
      expect(t.split(';').length).toBeLessThanOrEqual(2);
      expect(t).not.toMatch(/\bkit\b|\bbundle\b/i);
    }
  });

  it('says in plain words that a download was not the expected file, and that a bad saved copy was removed', () => {
    expect(failureText({ kind: 'corrupt' })).toBe('The download was not the expected file, so nothing was saved. Try again.');
    expect(failureText({ kind: 'corrupt' }, false)).toBe(DOWNLOAD_NOT_THE_FILE);
    expect(SAVED_COPY_REMOVED).toBe('The saved copy could not be read and was removed. Download it again.');
    for (const t of [DOWNLOAD_NOT_THE_FILE, SAVED_COPY_REMOVED]) {
      expect(t.length, t).toBeLessThanOrEqual(120);
      expect(t).not.toMatch(/sha|hash|checksum|corrupt|\.nii|https?:/i);
    }
  });

  it('has one sentence for a viewer that is not saved for offline use', () => {
    expect(VIEWER_NOT_SAVED).toBe('The viewer is not saved for offline use yet. Connect once, then it works offline.');
    expect(VIEWER_NOT_SAVED.length).toBeLessThanOrEqual(120);
  });
});
