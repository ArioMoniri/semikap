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
    /** Thrown by the next open (an error object the test builds). */
    openError: null as Error | null,
    modalities: [] as (string | undefined)[],
    nextUid: 1,
    series: 'SE',
    opening: false,
    lastFiles: [] as { name: string }[],
    idcOpens: [] as string[][],
    annotations: [] as string[],
    idcError: null as string | null,
    /** Series of the local study the next openLocal returns (DICOM-JSON manifest). */
    manifestSeries: [] as { SeriesInstanceUID: string; Modality: string }[],
    annotationError: null as string | null,
    /** Called while openIdcStudy waits (OHIF events firing mid-open). */
    duringIdcOpen: null as null | (() => Promise<void>),
    viewerCleared: 0,
    /** Called while showAnnotationSeries swaps the viewport. */
    duringAnnotation: null as null | (() => Promise<void>),
    jumps: 0,
    /** The viewer shows the open IDC study (series can be added to it). */
    idcShown: false,
    added: [] as string[][],
    layers: [] as string[],
    imageShown: [] as string[],
    /** The image series each annotation series labels. */
    refs: {} as Record<string, string>,
    /** The next local open reports progress, then waits for this (a conversion running). */
    localGate: null as null | Promise<void>,
  };
  const geometry = { dims: [2, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const show = () => {
    state.shown = { displaySetInstanceUID: `DS${state.nextUid++}`, StudyInstanceUID: 'ST', SeriesInstanceUID: state.series };
    return { ...state.shown, imageIds: ['a', 'b'] };
  };
  const bridge = {
    waitForReady: async () => undefined,
    isOpening: () => state.opening,
    async openLocal(files: { name: string }[], opts: { modality?: string; onProgress?: (text: string) => void } = {}) {
      state.opens++;
      if (state.localGate) {
        const gate = state.localGate;
        state.localGate = null;
        opts.onProgress?.('Converting: slice 3 of 10');
        state.opening = true;
        await gate;
        // A late update from the replaced open (its last slice).
        opts.onProgress?.('Converting: slice 10 of 10');
      }
      state.lastFiles = files;
      state.modalities.push(opts.modality);
      if (state.failOpen) throw new Error('blob URL is gone');
      if (state.openError) throw state.openError;
      const manifest = { studies: [{ StudyInstanceUID: 'ST', series: state.manifestSeries.map((x) => ({ ...x, instances: [] })) }] };
      return {
        study: { name: 'ct.nii', kind: 'volume', warnings: [], sourceVolumes: {}, convertedSeries: {}, manifest },
        displaySet: show(),
      };
    },
    async openIdcStudy(_study: string, series: string[]) {
      state.opens++;
      state.idcOpens.push(series);
      if (state.idcError) throw new Error(state.idcError);
      if (state.openError) throw state.openError;
      const ds = show();
      if (state.duringIdcOpen) {
        state.opening = true;
        await state.duringIdcOpen();
        state.opening = false;
      }
      return ds;
    },
    async showAnnotationSeries(uid: string) {
      state.annotations.push(uid);
      if (state.duringAnnotation) await state.duringAnnotation();
      if (state.annotationError) throw new Error(state.annotationError);
    },
    showsIdcStudy: (study: string) => state.idcShown && state.shown?.StudyInstanceUID === study,
    async addIdcSeries(_study: string, series: string[]) {
      state.added.push(series);
    },
    async addAnnotationLayer(uid: string) {
      state.layers.push(uid);
      // A SEG of another image series replaces the view with that series.
      const ref = state.refs[uid];
      if (ref && state.shown && state.shown.SeriesInstanceUID !== ref) state.shown = { ...state.shown, SeriesInstanceUID: ref };
    },
    showImageSeries: (uid: string) => {
      state.imageShown.push(uid);
      if (state.shown) state.shown = { ...state.shown, SeriesInstanceUID: uid };
    },
    referencedSeriesOf: (uid: string) => state.refs[uid] ?? null,
    clearViewer: () => void state.viewerCleared++,
    tryActiveDisplaySet: () => (state.shown ? { ...state.shown, imageIds: ['a', 'b'] } : null),
    findDisplaySetForSeries: (se: string) =>
      state.shown && state.shown.SeriesInstanceUID === se ? { ...state.shown, imageIds: ['a', 'b'] } : null,
    geometryOf: async () => geometry,
    listSegmentations: () => [],
    jumpToMiddleSlice: async () => void state.jumps++,
    spacingWarningOf: () => null,
    waitForSeriesShown: async (se: string) =>
      state.shown && state.shown.SeriesInstanceUID === se ? { ...state.shown, imageIds: ['a', 'b'] } : null,
  };
  return { state, bridge, show };
});

vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: fake.bridge }));
const preflight = vi.hoisted(() => ({ calls: [] as string[][], error: null as Error | null }));
vi.mock('../src/lib/idc/dicomweb', () => ({
  preflightIdcSeries: async (study: string, series: string[]) => {
    preflight.calls.push([study, ...series]);
    if (preflight.error) throw preflight.error;
  },
}));

const { useAppStore } = await import('../src/lib/state/store');
const session = await import('../src/lib/ohif/session');
const { segDatasetToPart10 } = await import('../src/lib/ohif/dicom-seg');
const { NotDrawnError, markLostStudy } = await import('../src/lib/ohif/bridge');
const { nextTask } = await import('../src/lib/ohif/next-task');
const { useAsk } = await import('../src/lib/ui/ask');

const file = { name: 'ct.nii', bytes: new Uint8Array(8) } as never;

/** A minimal DICOM-SEG Part-10 file labelling `seriesUID`. */
function segFile(seriesUID: string): Uint8Array {
  return segDatasetToPart10({
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
    SOPInstanceUID: '2.25.71',
    StudyInstanceUID: '2.25.72',
    SeriesInstanceUID: '2.25.73',
    Modality: 'SEG',
    Rows: 2,
    Columns: 2,
    NumberOfFrames: 1,
    ReferencedSeriesSequence: [{ SeriesInstanceUID: seriesUID, ReferencedInstanceSequence: [] }],
    PixelData: new Uint8Array([0b1111]).buffer,
  });
}

describe('OHIF session recovery', () => {
  beforeEach(async () => {
    fake.state.shown = null;
    fake.state.opens = 0;
    fake.state.failOpen = false;
    fake.state.openError = null;
    fake.state.modalities = [];
    fake.state.series = 'SE';
    fake.state.opening = false;
    fake.state.manifestSeries = [];
    fake.state.annotations = [];
    fake.state.annotationError = null;
    fake.state.duringIdcOpen = null;
    useAppStore.getState().clearErrors();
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

  it('sets the store, which names the study, in a task after the one that read the series (#240)', async () => {
    // A probe task queued while the series is read: it runs before the store
    // is set only if the update waits for a later task.
    let probeRan = false;
    const spacing = fake.bridge.spacingWarningOf;
    fake.bridge.spacingWarningOf = () => {
      // Queued on the same channel as the session's own wait for the next task, so it runs first.
      void nextTask().then(() => (probeRan = true));
      return null;
    };
    let probeWhenSet: boolean | null = null;
    const stop = useAppStore.subscribe((s, prev) => {
      if (s.volume && s.volume !== prev.volume) probeWhenSet = probeRan;
    });
    let shown: string;
    try {
      shown = fake.show().displaySetInstanceUID;
      await session.syncActiveSeries(true);
    } finally {
      stop();
      fake.bridge.spacingWarningOf = spacing;
    }
    expect(useAppStore.getState().volume?.displaySetInstanceUID).toBe(shown);
    expect(probeWhenSet).toBe(true);
  });

  it('a newer sync of the active series wins over one still waiting to set the store (#240)', async () => {
    fake.show();
    const first = session.syncActiveSeries(true);
    const latest = fake.show().displaySetInstanceUID;
    const second = session.syncActiveSeries(true);
    const seen: string[] = [];
    const stop = useAppStore.subscribe((s, prev) => {
      if (s.volume && s.volume !== prev.volume) seen.push(s.volume.displaySetInstanceUID ?? '');
    });
    await Promise.all([first, second]);
    stop();
    expect(seen).toEqual([latest]);
  });

  it('reopens the study from the files in memory when OHIF no longer shows it', async () => {
    fake.state.shown = null; // OHIF navigated away
    const v = await session.ensureStudyDisplayed();
    expect(fake.state.opens).toBe(2);
    expect(v.seriesInstanceUID).toBe('SE');
    expect(v.displaySetInstanceUID).toBe(fake.state.shown!.displaySetInstanceUID);
  });

  it('reconverts as the chosen modality, and keeps that choice when reopening', async () => {
    await session.convertLocalStudyAs('CT');
    fake.state.shown = null;
    await session.ensureStudyDisplayed();
    expect(fake.state.modalities).toEqual([undefined, 'CT', 'CT']);
  });

  it('fails with a plain message, not silently, when the study cannot be reopened', async () => {
    fake.state.shown = null;
    fake.state.failOpen = true;
    await expect(session.ensureStudyDisplayed()).rejects.toThrow(/no longer shows ct\.nii.*blob URL is gone/);
  });

  it('stops naming the previous study when the viewer did not draw the new one (#112)', async () => {
    expect(useAppStore.getState().volume).not.toBeNull();
    fake.state.openError = new NotDrawnError();
    await expect(session.openLocalFiles([file])).rejects.toThrow(/did not draw it/);
    expect(useAppStore.getState().volume).toBeNull();
    expect(await session.onViewerLoaded({ waitMs: 10 })).toBeNull();

    fake.state.openError = null;
    await session.openLocalFiles([file]);
    expect(useAppStore.getState().volume).not.toBeNull();
    fake.state.openError = new NotDrawnError();
    await expect(session.openIdcSeries('ST', 'IDC-CT', 'CT')).rejects.toThrow(/did not draw it/);
    expect(useAppStore.getState().volume).toBeNull();
  });

  it('stops naming the previous study when the open fails in any way after the viewer restarted', async () => {
    fake.state.openError = markLostStudy(new Error('The image proxy refused the request (HTTP 403)'));
    await expect(session.openLocalFiles([file])).rejects.toThrow('HTTP 403');
    expect(useAppStore.getState().volume).toBeNull();
  });

  it('keeps the open study when an open fails before the viewer let go of it', async () => {
    fake.state.openError = new Error('blob URL is gone');
    await expect(session.openLocalFiles([file])).rejects.toThrow('blob URL is gone');
    expect(useAppStore.getState().volume).not.toBeNull();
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

  it('leaves the viewer alone after a reload while a study is being opened', async () => {
    fake.state.shown = null;
    fake.state.opening = true; // the bridge restarted the viewer for a new open
    expect(await session.onViewerLoaded({ waitMs: 10 })).toBeNull();
    expect(fake.state.opens).toBe(1);
  });

  it('adds a DICOM-SEG opened on its own to the open local study it labels', async () => {
    fake.state.series = '1.2.826.0.1.5';
    session.closeStudy();
    await session.openLocalFiles([file]);
    await session.openLocalFiles([{ name: 'm_seg.dcm', bytes: segFile('1.2.826.0.1.5') } as never]);
    expect(fake.state.opens).toBe(3);
    expect(fake.state.lastFiles.map((f) => f.name)).toEqual(['ct.nii', 'm_seg.dcm']);
  });

  it('refuses a DICOM-SEG whose series is not open, and says why', async () => {
    await expect(session.openLocalFiles([{ name: 'm_seg.dcm', bytes: segFile('1.2.3.999') } as never])).rejects.toThrow(
      /^m_seg\.dcm is a DICOM-SEG and the image series it labels is not loaded/
    );
    expect(fake.state.opens).toBe(1);
  });

  it('opens an IDC SEG on the image series of its study', async () => {
    const studySeries = [
      { SeriesInstanceUID: 'CT1', Modality: 'CT', name: 'CT (133 images)' },
      { SeriesInstanceUID: 'SEG1', Modality: 'SEG', name: 'Nodule 1 (1 image)' },
      { SeriesInstanceUID: 'SR1', Modality: 'SR', name: 'Nodule 1 evaluations' },
    ];
    fake.state.idcOpens = [];
    fake.state.annotations = [];
    fake.state.series = 'CT1';
    await session.openIdcSeries('ST', 'SEG1', 'Nodule 1 (1 image)', studySeries);
    expect(fake.state.idcOpens).toEqual([['CT1', 'SEG1']]);
    expect(fake.state.annotations).toEqual(['SEG1']);
    expect(useAppStore.getState().volume?.name).toBe('CT (133 images) + Nodule 1 (1 image)');
    // Reopening (after OHIF lost the study) shows the SEG again.
    fake.state.shown = null;
    await session.ensureStudyDisplayed();
    expect(fake.state.idcOpens).toEqual([['CT1', 'SEG1'], ['CT1', 'SEG1']]);
    expect(fake.state.annotations).toEqual(['SEG1', 'SEG1']);
    // An image series opens alone.
    await session.openIdcSeries('ST', 'CT1', 'CT (133 images)', studySeries);
    expect(fake.state.idcOpens.at(-1)).toEqual(['CT1']);
    await expect(session.openIdcSeries('ST', 'SEG1', 'Nodule 1', [studySeries[1]!])).rejects.toThrow(
      /Nodule 1 is a SEG series and its study has no image series to show it on/
    );
  });

  it('adds a SEG of the IDC study on screen to it: no reopen, no question, the name says what is shown (#151)', async () => {
    const studySeries = [
      { SeriesInstanceUID: 'CT1', Modality: 'CT', name: 'CT (133 images)' },
      { SeriesInstanceUID: 'SEG1', Modality: 'SEG', name: 'Segmentation (1 image)' },
      { SeriesInstanceUID: 'SEG2', Modality: 'SEG', name: 'nnU-Net (1 image)' },
    ];
    fake.state.idcOpens = [];
    fake.state.annotations = [];
    fake.state.added = [];
    fake.state.layers = [];
    fake.state.imageShown = [];
    fake.state.series = 'CT1';
    fake.state.idcShown = false;
    await session.openIdcSeries('ST', 'CT1', 'CT (133 images)', studySeries);
    expect(fake.state.idcOpens).toEqual([['CT1']]);
    fake.state.idcShown = true;
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm });
    try {
      await session.openIdcSeries('ST', 'SEG1', 'Segmentation (1 image)', studySeries);
      expect(fake.state.idcOpens).toHaveLength(1);
      expect(fake.state.added).toEqual([['CT1', 'SEG1']]);
      expect(fake.state.layers).toEqual(['SEG1']);
      expect(useAppStore.getState().volume?.name).toBe('CT (133 images) + Segmentation (1 image)');
      await session.openIdcSeries('ST', 'SEG2', 'nnU-Net (1 image)', studySeries);
      expect(fake.state.layers).toEqual(['SEG1', 'SEG2']);
      expect(useAppStore.getState().volume?.name).toBe('CT (133 images) + 2 segmentations');
      // The CT of the same study: shown, the segmentations stay.
      await session.openIdcSeries('ST', 'CT1', 'CT (133 images)', studySeries);
      expect(fake.state.imageShown).toEqual(['CT1']);
      expect(fake.state.idcOpens).toHaveLength(1);
      expect(useAppStore.getState().volume?.name).toBe('CT (133 images) + 2 segmentations');
      expect(confirm).not.toHaveBeenCalled();
      // Reopened after OHIF lost it: the CT and both SEGs come back.
      fake.state.idcShown = false;
      fake.state.shown = null;
      await session.ensureStudyDisplayed();
      expect(fake.state.idcOpens.at(-1)).toEqual(['CT1', 'SEG1', 'SEG2']);
      expect(fake.state.annotations.at(-1)).toBe('SEG1');
      expect(fake.state.layers.at(-1)).toBe('SEG2');
    } finally {
      vi.unstubAllGlobals();
      fake.state.idcShown = false;
    }
  });

  it('names only what is shown when the view moves to another image series of the open IDC study (#151 review)', async () => {
    const studySeries = [
      { SeriesInstanceUID: 'CT1', Modality: 'CT', name: 'CT 1' },
      { SeriesInstanceUID: 'CT2', Modality: 'CT', name: 'CT 2' },
      { SeriesInstanceUID: 'SEG1', Modality: 'SEG', name: 'Seg of CT 1' },
      { SeriesInstanceUID: 'SEG2', Modality: 'SEG', name: 'Seg of CT 2' },
    ];
    fake.state.refs = { SEG1: 'CT1', SEG2: 'CT2' };
    fake.state.idcOpens = [];
    fake.state.annotations = [];
    fake.state.layers = [];
    fake.state.series = 'CT1';
    fake.state.idcShown = false;
    await session.openIdcSeries('ST', 'CT1', 'CT 1', studySeries);
    fake.state.idcShown = true;
    try {
      await session.openIdcSeries('ST', 'SEG1', 'Seg of CT 1', studySeries);
      expect(useAppStore.getState().volume?.name).toBe('CT 1 + Seg of CT 1');
      // Another image series: its view does not show SEG1.
      await session.openIdcSeries('ST', 'CT2', 'CT 2', studySeries);
      expect(useAppStore.getState().volume?.name).toBe('CT 2');
      // Back on CT 1 with SEG1, then a SEG of CT 2: the view moves to CT 2.
      await session.openIdcSeries('ST', 'CT1', 'CT 1', studySeries);
      await session.openIdcSeries('ST', 'SEG1', 'Seg of CT 1', studySeries);
      await session.openIdcSeries('ST', 'SEG2', 'Seg of CT 2', studySeries);
      expect(useAppStore.getState().volume?.name).toBe('CT 2 + Seg of CT 2');
      // A reopen shows what was on screen.
      fake.state.idcShown = false;
      fake.state.shown = null;
      fake.state.annotations = [];
      fake.state.layers = [];
      await session.ensureStudyDisplayed();
      expect(fake.state.annotations).toEqual(['SEG2']);
      expect(fake.state.layers).toEqual([]);
    } finally {
      fake.state.idcShown = false;
      fake.state.refs = {};
    }
  });

  it('passes on why the viewer did not show an IDC study', async () => {
    fake.state.idcError = 'Timed out waiting for OHIF to display the study: the viewer failed while loading the study (EvalError: x).';
    await expect(session.openIdcSeries('ST', 'CT1', 'CT')).rejects.toThrow(
      /^the viewer did not show the study: the viewer failed while loading the study \(EvalError: x\)\.$/
    );
    fake.state.idcError = null;
  });

  it('does nothing after a reload when no study is open', async () => {
    session.closeStudy();
    expect(await session.onViewerLoaded({ waitMs: 10 })).toBeNull();
    expect(fake.state.opens).toBe(1);
  });
  it('shows a DICOM-SEG opened with its series on that series at once', async () => {
    fake.state.manifestSeries = [
      { SeriesInstanceUID: 'SE', Modality: 'CT' },
      { SeriesInstanceUID: 'SEG9', Modality: 'SEG' },
    ];
    fake.state.annotations = [];
    await session.openLocalFiles([file, { name: 'm_seg.dcm', bytes: new Uint8Array(4) } as never]);
    expect(fake.state.annotations).toEqual(['SEG9']);
    expect(useAppStore.getState().volume?.seriesInstanceUID).toBe('SE');
    // Reopened after OHIF lost it: the SEG is shown again.
    fake.state.shown = null;
    await session.ensureStudyDisplayed();
    expect(fake.state.annotations).toEqual(['SEG9', 'SEG9']);
  });

  it('does not scroll the viewport a SEG is replacing when the viewer reloads meanwhile', async () => {
    fake.state.manifestSeries = [
      { SeriesInstanceUID: 'SE', Modality: 'CT' },
      { SeriesInstanceUID: 'SEG9', Modality: 'SEG' },
    ];
    // An earlier study is open, so onViewerLoaded has one to restore.
    await session.openLocalFiles([file]);
    const before = fake.state.jumps;
    let during: string | null | undefined;
    fake.state.duringAnnotation = async () => {
      during = await session.onViewerLoaded({ waitMs: 10 });
    };
    try {
      await session.openLocalFiles([file]);
    } finally {
      fake.state.duringAnnotation = null;
    }
    expect(during).toBeNull();
    expect(fake.state.jumps).toBe(before);
    // Once the SEG is shown, a reload restores the middle slice as before.
    await session.onViewerLoaded({ waitMs: 10 });
    expect(fake.state.jumps).toBe(before + 1);
  });

  it('opens the series even when its SEG cannot be shown, and says why', async () => {
    fake.state.manifestSeries = [
      { SeriesInstanceUID: 'SE', Modality: 'CT' },
      { SeriesInstanceUID: 'SEG9', Modality: 'SEG' },
    ];
    fake.state.annotationError = 'The viewer could not load the SEG series (Error: x).';
    const warnings = await session.openLocalFiles([file]);
    expect(useAppStore.getState().volume?.seriesInstanceUID).toBe('SE');
    expect(warnings).toEqual(['The segmentation could not be shown: The viewer could not load the SEG series (Error: x).']);
  });

  it('clears study-load errors when a new open starts', async () => {
    const store = useAppStore.getState();
    store.pushError('Could not open the image: only_seg.dcm is a DICOM-SEG', { kind: 'study' });
    store.pushError('Inference failed: out of memory');
    await session.openLocalFiles([file]);
    expect(useAppStore.getState().errors.map((e) => e.message)).toEqual(['Inference failed: out of memory']);
    store.pushError('Could not open the IDC series: x', { kind: 'study' });
    await session.openIdcSeries('ST', 'CT1', 'CT');
    expect(useAppStore.getState().errors.map((e) => e.message)).toEqual(['Inference failed: out of memory']);
  });

  it('clears the progress line of a local open that an IDC open replaces (#164 review)', async () => {
    let release!: () => void;
    fake.state.localGate = new Promise<void>((r) => (release = r));
    const local = session.openLocalFiles([file]);
    await vi.waitFor(() => expect(useAppStore.getState().studyProgress).toBe('Converting: slice 3 of 10'));
    let duringIdc: string | null | undefined;
    fake.state.series = 'IDC-CT';
    fake.state.duringIdcOpen = async () => {
      duringIdc = useAppStore.getState().studyProgress;
      // The local open ends (cancelled) while the IDC open is still running.
      release();
      await local.catch(() => undefined);
    };
    await session.openIdcSeries('ST', 'IDC-CT', 'CT (133 images)');
    expect(duringIdc).toBeNull();
    expect(useAppStore.getState().studyProgress).toBeNull();
  });

  it('never records an IDC series under the name of the local study it replaces', async () => {
    const seen: { origin: string; name: string; series: string }[] = [];
    const off = useAppStore.subscribe((s) => {
      if (s.volume) seen.push({ origin: s.volume.origin, name: s.volume.name, series: s.volume.seriesInstanceUID });
    });
    fake.state.series = 'IDC-CT';
    // OHIF announces the new display set before the open returns.
    fake.state.duringIdcOpen = () => session.syncActiveSeries();
    await session.openIdcSeries('ST', 'IDC-CT', 'CT (133 images)');
    off();
    const records = new Set(seen.filter((v) => v.series === 'IDC-CT').map((v) => `${v.origin}:${v.name}`));
    expect([...records]).toEqual(['idc:CT (133 images)']);
  });

  it('closes the study and empties the viewer', async () => {
    expect(useAppStore.getState().volume).not.toBeNull();
    session.closeViewerStudy();
    expect(useAppStore.getState().volume).toBeNull();
    expect(fake.state.viewerCleared).toBe(1);
    // Nothing to reopen after the viewer reloads.
    expect(await session.onViewerLoaded({ waitMs: 10 })).toBeNull();
  });
  it('checks the image proxy before opening an IDC series, and reports each stage', async () => {
    preflight.calls = [];
    fake.state.idcOpens = [];
    const stages: string[] = [];
    await session.openIdcSeries('ST', 'CT1', 'CT', [], { onStage: (s) => stages.push(s) });
    expect(preflight.calls).toEqual([['ST', 'CT1']]);
    expect(stages).toEqual(['Checking the image proxy', 'Loading the images']);
    const { proxyFailure } = await import('../src/lib/idc/proxy-errors');
    preflight.error = proxyFailure(403);
    await expect(session.openIdcSeries('ST', 'CT1', 'CT')).rejects.toMatchObject({ kind: 'refused' });
    expect(fake.state.idcOpens).toHaveLength(1); // the viewer was not asked to wait for it
    preflight.error = null;
  });
});

/**
 * #234: closing a study with segmentations asks in the app (lib/ui/ask.ts),
 * not with window.confirm (the macOS desktop app answers that with Cancel
 * without showing it). Nothing closes, is fetched or opens before the
 * answer; Cancel changes nothing. The question names what is being opened.
 */
describe('closing a study with segmentations asks in the app (#234)', () => {
  const two = [{ id: 'a' }, { id: 'b' }] as never;
  /** Wait until the question is on screen. */
  const asked = async () => {
    await vi.waitFor(() => expect(useAsk.getState().question).not.toBeNull());
    return useAsk.getState().question!;
  };

  beforeEach(async () => {
    useAsk.setState({ pending: [], question: null, answer: null });
    fake.state.opens = 0;
    fake.state.failOpen = false;
    fake.state.openError = null;
    fake.state.idcShown = false;
    fake.state.idcOpens = [];
    fake.state.idcError = null;
    preflight.calls = [];
    preflight.error = null;
    session.closeStudy();
    await session.openLocalFiles([file]);
    useAppStore.getState().setSegmentations(two);
  });

  it('asks plainly, naming what is opened; the action button says Close study', async () => {
    const answer = session.confirmCloseStudy('Open chest_ct.nii.gz');
    const q = await asked();
    expect(q.id).toBe('close-study');
    expect(q.title).toBe('Open chest_ct.nii.gz and close the open study?');
    expect(q.description).toBe('The open study has 2 segmentations. They are closed too; export what you need first.');
    expect(q.confirmLabel).toBe('Close study');
    useAsk.getState().answer!(true);
    await expect(answer).resolves.toBe(true);
    expect(useAsk.getState().question).toBeNull();
  });

  it('does not ask when there is nothing to lose', async () => {
    useAppStore.getState().setSegmentations([]);
    await expect(session.confirmCloseStudy('Sign out')).resolves.toBe(true);
    expect(useAsk.getState().question).toBeNull();
  });

  it('opening another study waits for the answer; Cancel keeps the open study and its segmentations', async () => {
    const before = useAppStore.getState().volume;
    const opening = session.openLocalStudy([{ name: 'chest_ct.nii.gz', bytes: new Uint8Array(8) } as never]);
    expect((await asked()).title).toBe('Open chest_ct.nii.gz and close the open study?');
    // Nothing is opened, closed or reset while the question is open.
    expect(fake.state.opens).toBe(1);
    expect(useAppStore.getState().volume).toBe(before);
    useAsk.getState().answer!(false);
    await expect(opening).resolves.toEqual({ opened: false, warnings: [] });
    expect(fake.state.opens).toBe(1);
    expect(useAppStore.getState().volume).toBe(before);
    expect(useAppStore.getState().segmentations).toHaveLength(2);
  });

  it('several files are named by their count', async () => {
    const opening = session.openLocalStudy([file, { name: 'b.dcm', bytes: new Uint8Array(8) } as never]);
    expect((await asked()).title).toBe('Open 2 files and close the open study?');
    useAsk.getState().answer!(false);
    await opening;
  });

  it('Close study opens the new study', async () => {
    const opening = session.openLocalStudy([file]);
    await asked();
    expect(fake.state.opens).toBe(1);
    useAsk.getState().answer!(true);
    await expect(opening).resolves.toMatchObject({ opened: true });
    expect(fake.state.opens).toBe(2);
  });

  it('converting the study as another modality asks too; Cancel keeps it as it is', async () => {
    const converting = session.convertLocalStudyAs('MR');
    expect((await asked()).title).toBe('Open the study as MR and close the open study?');
    useAsk.getState().answer!(false);
    await converting;
    expect(fake.state.opens).toBe(1);
    const again = session.convertLocalStudyAs('MR');
    await asked();
    useAsk.getState().answer!(true);
    await again;
    expect(fake.state.opens).toBe(2);
    expect(fake.state.modalities.at(-1)).toBe('MR');
  });

  it('an IDC series waits for the answer: Cancel fetches and opens nothing, Close study opens it', async () => {
    const opening = session.openIdcSeries('ST', 'IDC-CT', 'CT (133 images)');
    expect((await asked()).title).toBe('Open CT (133 images) and close the open study?');
    // Nothing is checked with the image proxy or asked of the viewer before the answer.
    expect(preflight.calls).toEqual([]);
    expect(fake.state.idcOpens).toEqual([]);
    useAsk.getState().answer!(false);
    await opening;
    expect(preflight.calls).toEqual([]);
    expect(fake.state.idcOpens).toEqual([]);
    expect(useAppStore.getState().segmentations).toHaveLength(2);
    const again = session.openIdcSeries('ST', 'IDC-CT', 'CT (133 images)');
    await asked();
    useAsk.getState().answer!(true);
    await again;
    expect(preflight.calls).toEqual([['ST', 'IDC-CT']]);
    expect(fake.state.idcOpens).toEqual([['IDC-CT']]);
  });

  it('two opens ask in turn: each question is answered by its own dialog (#234 review)', async () => {
    const first = session.openLocalStudy([{ name: 'first.nii.gz', bytes: new Uint8Array(8) } as never]);
    expect((await asked()).title).toBe('Open first.nii.gz and close the open study?');
    // An IDC open asks meanwhile (a download that finished).
    const second = session.openIdcSeries('ST', 'IDC-CT', 'CT (133 images)');
    expect(useAsk.getState().question?.title).toBe('Open first.nii.gz and close the open study?');
    // The IDC question waits behind it; it does not take the first one over.
    useAsk.getState().answer!(false);
    await expect(first).resolves.toEqual({ opened: false, warnings: [] });
    expect((await asked()).title).toBe('Open CT (133 images) and close the open study?');
    expect(fake.state.idcOpens).toEqual([]);
    useAsk.getState().answer!(true);
    await second;
    expect(fake.state.idcOpens).toEqual([['IDC-CT']]);
  });
});
