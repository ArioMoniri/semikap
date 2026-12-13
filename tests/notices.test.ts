import { describe, expect, it, vi } from 'vitest';
import {
  OUT_OF_DATE,
  WEB_UPDATE_ADVICE,
  backendItem,
  displayVersion,
  errorAnnouncer,
  mergeProblems,
  offlineUseItem,
  plainError,
  reloadLoss,
  updateReadyText,
  safeText,
  plainReleaseNotes,
  problemText,
  problemsLabel,
  shortenMiddle,
  timesLabel,
} from '../src/lib/ui/notices';
import type { OfflineAvailability } from '../src/lib/offline/useOfflineAvailability';
import type { OfflinePack, PackPart, PartBytes } from '../src/lib/offline/assets';
import type { BackendInfo } from '../src/types';

const pack: OfflinePack = { viewer: [], runtime: [], foundation: [] };

function ready(kept: Record<PackPart, number>): OfflineAvailability {
  const total = { viewer: 50, runtime: 27, foundation: 1 };
  const parts = Object.fromEntries(
    (Object.keys(total) as PackPart[]).map((p) => [p, { kept: kept[p], total: total[p] } satisfies PartBytes])
  ) as Record<PackPart, PartBytes>;
  const status = { viewer: kept.viewer >= 50, runtime: kept.runtime >= 27, foundation: kept.foundation >= 1 };
  const remaining = 78 - kept.viewer - kept.runtime - kept.foundation;
  return { kind: 'ready', pack, status, remaining, parts };
}

describe('offline use item (B-04)', () => {
  it('says "app only" while neither the viewer nor the model runtime is saved', () => {
    const item = offlineUseItem(ready({ viewer: 9, runtime: 0, foundation: 0 }))!;
    expect(item.label).toBe('Offline use: app only');
    expect(item.ready).toBe(false);
    // The helper is the sentence Settings › Storage shows, and says where to go.
    expect(item.help).toBe(
      'Available offline: viewer partly, model runtime not yet, foundation model runtime not yet. See Settings › Storage.'
    );
  });

  it('never says "ready" with only one of the two saved', () => {
    for (const kept of [
      { viewer: 50, runtime: 0, foundation: 0 },
      { viewer: 0, runtime: 27, foundation: 1 },
      { viewer: 50, runtime: 26, foundation: 1 },
      { viewer: 50, runtime: 27, foundation: 0 },
    ]) {
      const item = offlineUseItem(ready(kept))!;
      expect(item.label).toBe('Offline use: incomplete');
      expect(item.ready).toBe(false);
      expect(item.label).not.toMatch(/ready/i);
    }
  });

  it('says "ready" once the viewer and both model runtimes are saved', () => {
    const item = offlineUseItem(ready({ viewer: 50, runtime: 27, foundation: 1 }))!;
    expect(item.label).toBe('Offline use: ready');
    expect(item.ready).toBe(true);
  });

  it('says "unavailable" where this window cannot keep files, and nothing while checking or on the desktop', () => {
    expect(offlineUseItem({ kind: 'unsupported' })).toMatchObject({ label: 'Offline use: unavailable', ready: false });
    expect(offlineUseItem({ kind: 'checking' })).toBeNull();
    // The desktop app ships every file: nothing to report.
    expect(offlineUseItem({ kind: 'desktop' })).toBeNull();
  });

  it('keeps every label within 24 characters and every helper within 120', () => {
    const states: OfflineAvailability[] = [
      ready({ viewer: 0, runtime: 0, foundation: 0 }),
      ready({ viewer: 9, runtime: 5, foundation: 0 }),
      ready({ viewer: 50, runtime: 5, foundation: 0 }),
      ready({ viewer: 50, runtime: 27, foundation: 1 }),
      { kind: 'unsupported' },
    ];
    for (const s of states) {
      const item = offlineUseItem(s)!;
      expect(item.label.length).toBeLessThanOrEqual(24);
      expect(item.help.length).toBeLessThanOrEqual(120);
    }
  });
});

describe('problems (E-02)', () => {
  it('merges identical messages with a count, newest first', () => {
    const problems = mergeProblems([
      { message: 'Export failed: disk full' },
      { message: 'SAM: no slice' },
      { message: 'Export failed: disk full' },
      { message: 'Export failed: disk full', stack: 'at save (export.ts:1)' },
      { message: 'Export failed: disk full' },
    ]);
    expect(problems.map((p) => [p.message, p.count])).toEqual([
      ['Export failed: disk full', 4],
      ['SAM: no slice', 1],
    ]);
    // The most recent stack is the one kept.
    expect(problems[0]!.stack).toBe('at save (export.ts:1)');
    expect(problems[1]!.stack).toBeUndefined();
  });

  it('counts in words', () => {
    expect(problemsLabel(1)).toBe('1 problem');
    expect(problemsLabel(3)).toBe('3 problems');
    expect(timesLabel(1)).toBe('');
    expect(timesLabel(4)).toBe('4 times');
  });

  it('shortens a long path in the middle: first 24 and last 24 characters', () => {
    const path = '/Volumes/Research-Share/Radiology/2026/Q4/model-outputs/synthetic_ct_Example_model_threshold_demo_seg.nii.gz';
    const short = shortenMiddle(`Export failed: The destination ${path} could not be written: not enough free space on the device`);
    expect(short).toBe(
      'Export failed: The destination /Volumes/Research-Share/…hreshold_demo_seg.nii.gz could not be written: not enough free space on the device'
    );
    const token = short.split(' ').find((t) => t.includes('…'))!;
    expect(token).toHaveLength(49);
    expect(token.startsWith(path.slice(0, 24))).toBe(true);
    expect(token.endsWith(path.slice(-24))).toBe(true);
  });

  it('leaves ordinary sentences and tokens of up to 49 characters alone', () => {
    const plain = 'This model could not be started. Library › Details lists the problems found.';
    expect(shortenMiddle(plain)).toBe(plain);
    const fits = 'a'.repeat(49);
    expect(shortenMiddle(`Could not open ${fits}`)).toBe(`Could not open ${fits}`);
    expect(shortenMiddle(`Could not open ${'b'.repeat(50)}`)).toBe(`Could not open ${'b'.repeat(24)}…${'b'.repeat(24)}`);
  });

  it('keeps line breaks and spacing when shortening', () => {
    expect(shortenMiddle('one\n  two')).toBe('one\n  two');
  });

  it('copies the whole message, how often it happened and the stack', () => {
    expect(problemText({ message: 'Export failed', count: 1 })).toBe('Export failed');
    expect(problemText({ message: 'Export failed', count: 4, stack: 'at save' })).toBe('Export failed (4 times)\n\nat save');
  });
});

describe('desktop update text (B-06)', () => {
  it('drops build metadata from the version shown', () => {
    expect(displayVersion('0.16.0-rc.1+build.20261213')).toBe('0.16.0-rc.1');
    expect(displayVersion('0.16.0+build.7')).toBe('0.16.0');
    expect(displayVersion('0.16.0')).toBe('0.16.0');
  });

  it('turns markdown release notes into plain lines, in full', () => {
    const notes = '## What changed\n\nThis release adds the bundle export.\n\n- item one\n* item two\n\n| a | b |\n|---|---|\n<details>\n\nLast line, not cut.';
    expect(plainReleaseNotes(notes)).toBe('What changed\n\nThis release adds the bundle export.\n\n• item one\n• item two\n\nLast line, not cut.');
    expect(plainReleaseNotes('')).toBe('');
  });
});

describe('compute backend item', () => {
  const wasm = (over: Partial<BackendInfo> = {}): BackendInfo =>
    ({ provider: 'wasm', crossOriginIsolated: true, wasmThreads: 4, ...over }) as BackendInfo;

  it('names the CPU in plain words and keeps the detail for the tooltip', () => {
    const item = backendItem(wasm(), 4);
    expect(item.label).toBe("Runs on this computer's CPU");
    expect(item.help).toBe('WebAssembly (WASM), 4 CPU threads.');
    expect(item.status).toBe('neutral');
  });

  it('says so in words when only one thread can be used', () => {
    const item = backendItem(wasm({ crossOriginIsolated: false, wasmThreads: undefined }), 1);
    expect(item.label).toBe("Runs on this computer's CPU, one thread");
    expect(item.help).toBe('WebAssembly (WASM), 1 CPU thread: this page is not cross-origin isolated, so models run slower.');
    expect(item.status).toBe('warning');
  });

  it('names the graphics card with WebGPU', () => {
    const item = backendItem(
      { provider: 'webgpu', crossOriginIsolated: true, adapter: { vendor: 'nvidia', description: 'NVIDIA RTX 4070' } } as BackendInfo,
      8
    );
    expect(item.label).toBe("Runs on this computer's graphics card");
    expect(item.help).toBe('WebGPU, NVIDIA RTX 4070. 8 CPU threads for steps that run on the CPU.');
    expect(item.status).toBe('success');
  });
});

/* ------------------------- After the review of #138 ------------------------ */

describe('offline use while saving and where it cannot be kept (L5, L7)', () => {
  it('says "saving" with the percentage Settings shows while "Make available offline" runs', () => {
    const state = ready({ viewer: 9, runtime: 0, foundation: 0 });
    expect(offlineUseItem(state, 42)).toMatchObject({ label: 'Offline use: saving 42%', ready: false });
    // Before the first file arrives the total is not known yet.
    expect(offlineUseItem(state, -1)).toMatchObject({ label: 'Offline use: saving…', ready: false });
    expect(offlineUseItem(state, 42)!.label.length).toBeLessThanOrEqual(24);
    // Finished: the item says what is kept again.
    expect(offlineUseItem(state, null)!.label).toBe('Offline use: app only');
  });

  it('does not claim one reason for "unavailable"', () => {
    expect(offlineUseItem({ kind: 'unsupported' })!.help).toBe(
      'This window cannot keep files for offline use (a private window, or storage is blocked).'
    );
  });
});

describe('what a reload loses (M3)', () => {
  it('counts the segmentations the open study would lose', () => {
    expect(reloadLoss({ studyOpen: true, segmentations: 2 })).toBe(
      'Reloading closes the open study. Its 2 segmentations will be lost unless you exported them.'
    );
    expect(reloadLoss({ studyOpen: true, segmentations: 1 })).toBe(
      'Reloading closes the open study. Its segmentation will be lost unless you exported it.'
    );
  });

  it('threatens no loss when nothing is open (N1)', () => {
    expect(reloadLoss({ studyOpen: false, segmentations: 0 })).toBe('');
    expect(reloadLoss({ studyOpen: false, segmentations: 0, measurements: 0, taskRunning: false, slideWork: false })).toBe('');
    expect(updateReadyText({ studyOpen: false, slideWork: false })).toBe('A new version is ready.');
  });

  it('a study with nothing drawn or measured is only closed (N1)', () => {
    expect(reloadLoss({ studyOpen: true, segmentations: 0 })).toBe('Reloading closes the open study; open it again afterwards.');
    expect(reloadLoss({ studyOpen: true, segmentations: 0, verb: 'Restarting' })).toBe(
      'Restarting closes the open study; open it again afterwards.'
    );
    expect(updateReadyText({ studyOpen: true, slideWork: false })).toBe('A new version is ready. Reload when you are done with this study.');
  });

  it('names only what is really at risk (N1)', () => {
    expect(reloadLoss({ studyOpen: true, segmentations: 0, measurements: 2 })).toBe(
      'Reloading closes the open study. Its 2 measurements will be lost.'
    );
    expect(reloadLoss({ studyOpen: true, segmentations: 1, measurements: 1 })).toBe(
      'Reloading closes the open study. Its segmentation will be lost unless you exported it. Its measurement will be lost too.'
    );
    expect(reloadLoss({ studyOpen: false, segmentations: 0, taskRunning: true })).toBe('Reloading stops the task under way.');
    expect(reloadLoss({ studyOpen: false, segmentations: 0, slideWork: true })).toBe(
      'Reloading closes the open slide. What you drew or measured on it will be lost.'
    );
    expect(updateReadyText({ studyOpen: false, slideWork: true })).toBe('A new version is ready. Reload when you are done with this slide.');
  });
});

describe('Settings › About says how a web update is applied (M4)', () => {
  it('does not say a reload picks it up', () => {
    expect(WEB_UPDATE_ADVICE).toBe(
      'A new version waits until you choose "Update ready" in the status bar, or until every TAMIAS tab is closed.'
    );
    expect(WEB_UPDATE_ADVICE).not.toMatch(/reload/i);
  });
});

describe('a tab left on an old version (M2)', () => {
  it('turns errors from loading a part of the app into one plain sentence', () => {
    for (const raw of [
      'TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:5199/assets/SettingsPage-3f2a1b.js',
      'Importing a module script failed.',
      'ChunkLoadError: Loading chunk 42 failed.',
      'Could not open the viewer: error loading dynamically imported module: /assets/x.js',
    ]) {
      expect(plainError(raw)).toBe(OUT_OF_DATE);
    }
    expect(OUT_OF_DATE).toBe('This tab is out of date. Reload it to keep working.');
  });

  it('leaves every other error as it is', () => {
    expect(plainError('Export failed: disk full')).toBe('Export failed: disk full');
  });

  it('merges such errors into one problem', () => {
    const problems = mergeProblems([
      { message: 'Failed to fetch dynamically imported module: /assets/a.js' },
      { message: 'Failed to fetch dynamically imported module: /assets/b.js' },
    ]);
    expect(problems).toEqual([{ message: OUT_OF_DATE, count: 2 }]);
  });
});

describe('text from files is shown as it is written (L1)', () => {
  it('replaces bidirectional control characters with a visible mark', () => {
    // U+202E (right-to-left override) would show "…gpj.exe" as "…exe.jpg".
    const name = 'report‮gpj.exe';
    expect(safeText(`Could not open ${name}`)).toBe('Could not open report�gpj.exe');
    for (const c of ['‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩', '‎', '‏']) {
      expect(safeText(`a${c}b`)).toBe('a�b');
    }
    expect(safeText('plain text, ünïcode, 日本語')).toBe('plain text, ünïcode, 日本語');
  });
});

describe('errors are announced at most once every 2 s (M5)', () => {
  it('says the first at once and sums up the rest of the window', () => {
    vi.useFakeTimers();
    try {
      const said: string[] = [];
      const announce = errorAnnouncer((t) => said.push(t));
      announce('Export failed: disk full');
      expect(said).toEqual(['Export failed: disk full']);
      for (let i = 0; i < 49; i++) announce(`Problem ${i}`);
      expect(said).toHaveLength(1);
      vi.advanceTimersByTime(2_000);
      expect(said).toEqual(['Export failed: disk full', '49 more problems']);
      // Quiet for a while: the next one is said at once again.
      vi.advanceTimersByTime(5_000);
      announce('SAM: no slice');
      expect(said).toEqual(['Export failed: disk full', '49 more problems', 'SAM: no slice']);
      // The same problem again is not one more problem (N2): the bar still says one.
      announce('SAM: no slice');
      announce('SAM: no mask');
      vi.advanceTimersByTime(2_000);
      expect(said.slice(-2)).toEqual(['SAM: no slice', '1 more problem']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts different problems, as the bar does (N2)', () => {
    vi.useFakeTimers();
    try {
      const said: string[] = [];
      const announce = errorAnnouncer((t) => said.push(t));
      // 200 errors from 5 messages: the bar says "5 problems".
      for (let i = 0; i < 200; i++) announce(`Problem ${i % 5}`);
      vi.advanceTimersByTime(2_000);
      expect(said).toEqual(['Problem 0', '4 more problems']);
      // More of the same in the next window: nothing new to say.
      for (let i = 0; i < 20; i++) announce(`Problem ${i % 5}`);
      vi.advanceTimersByTime(2_000);
      expect(said).toEqual(['Problem 0', '4 more problems']);
      // Quiet, then the same problem again: said at once, as a new arrival.
      vi.advanceTimersByTime(5_000);
      announce('Problem 3');
      expect(said.at(-1)).toBe('Problem 3');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('problem counts are true (M5)', () => {
  it('adds up merged counts', () => {
    expect(mergeProblems([{ message: 'a', count: 14 }, { message: 'b' }, { message: 'a' }])).toEqual([
      { message: 'a', count: 15 },
      { message: 'b', count: 1 },
    ]);
  });
});
