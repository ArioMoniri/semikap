import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Session recovery when OHIF rebuilds its display sets (iframe reload,
 * navigation inside OHIF). The bridge is faked: `shown` is what OHIF has.
 */
const fake = vi.hoisted(() => {
  const state = {
    shown: null as null | { displaySetInstanceUID: string; StudyInstanceUID: string; SeriesInstanceUID: string },
    opens: 0,
    failOpen: false,
    nextUid: 1,
  };
  const geometry = { dims: [2, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const show = () => {
    state.shown = { displaySetInstanceUID: `DS${state.nextUid++}`, StudyInstanceUID: 'ST', SeriesInstanceUID: 'SE' };
    return { ...state.shown, imageIds: ['a', 'b'] };
  };
  const bridge = {
    waitForReady: async () => undefined,
    async openLocal() {
      state.opens++;
      if (state.failOpen) throw new Error('blob URL is gone');
      return { study: { name: 'ct.nii', kind: 'volume', warnings: [], sourceVolumes: {}, convertedSeries: {} }, displaySet: show() };
    },
    async openIdcStudy() {
      state.opens++;
      return show();
    },
    tryActiveDisplaySet: () => (state.shown ? { ...state.shown, imageIds: ['a', 'b'] } : null),
    findDisplaySetForSeries: (se: string) =>
      state.shown && state.shown.SeriesInstanceUID === se ? { ...state.shown, imageIds: ['a', 'b'] } : null,
    geometryOf: async () => geometry,
    listSegmentations: () => [],
    jumpToMiddleSlice: async () => undefined,
    waitForSeriesShown: async (se: string) =>
      state.shown && state.shown.SeriesInstanceUID === se ? { ...state.shown, imageIds: ['a', 'b'] } : null,
  };
  return { state, bridge, show };
});

vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: fake.bridge }));

const { useAppStore } = await import('../src/lib/state/store');
const session = await import('../src/lib/ohif/session');

const file = { name: 'ct.nii', bytes: new Uint8Array(8) } as never;

describe('OHIF session recovery', () => {
  beforeEach(async () => {
    fake.state.shown = null;
    fake.state.opens = 0;
    fake.state.failOpen = false;
    session.closeStudy();
    await session.openLocalFiles([file]);
  });

  it('re-points the store at the rebuilt display set of the same series', async () => {
    expect(useAppStore.getState().volume?.displaySetInstanceUID).toBe('DS1');
    fake.show(); // OHIF reloaded: same series, new display set
    const v = await session.ensureStudyDisplayed();
    expect(v.displaySetInstanceUID).toBe('DS2');
    expect(useAppStore.getState().volume?.displaySetInstanceUID).toBe('DS2');
    expect(fake.state.opens).toBe(1);
  });

  it('reopens the study from the files in memory when OHIF no longer shows it', async () => {
    fake.state.shown = null; // OHIF navigated away
    const v = await session.ensureStudyDisplayed();
    expect(fake.state.opens).toBe(2);
    expect(v.seriesInstanceUID).toBe('SE');
    expect(v.displaySetInstanceUID).toBe(fake.state.shown!.displaySetInstanceUID);
  });

  it('fails with a plain message, not silently, when the study cannot be reopened', async () => {
    fake.state.shown = null;
    fake.state.failOpen = true;
    await expect(session.ensureStudyDisplayed()).rejects.toThrow(/no longer shows ct\.nii.*blob URL is gone/);
  });

  it('after an iframe reload re-syncs when the series comes back, or reopens it', async () => {
    fake.show();
    expect(await session.onViewerLoaded({ waitMs: 50 })).toBeNull();
    expect(useAppStore.getState().volume?.displaySetInstanceUID).toBe(fake.state.shown!.displaySetInstanceUID);
    fake.state.shown = null;
    const msg = await session.onViewerLoaded({ waitMs: 50 });
    expect(msg).toMatch(/opened again/);
    expect(fake.state.opens).toBe(2);
    expect(useAppStore.getState().volume?.displaySetInstanceUID).toBe(fake.state.shown!.displaySetInstanceUID);
  });

  it('does nothing after a reload when no study is open', async () => {
    session.closeStudy();
    expect(await session.onViewerLoaded({ waitMs: 10 })).toBeNull();
    expect(fake.state.opens).toBe(1);
  });
});
