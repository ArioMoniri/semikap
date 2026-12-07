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
    modalities: [] as (string | undefined)[],
    nextUid: 1,
    series: 'SE',
    opening: false,
    lastFiles: [] as { name: string }[],
    idcOpens: [] as string[][],
    annotations: [] as string[],
    idcError: null as string | null,
  };
  const geometry = { dims: [2, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const show = () => {
    state.shown = { displaySetInstanceUID: `DS${state.nextUid++}`, StudyInstanceUID: 'ST', SeriesInstanceUID: state.series };
    return { ...state.shown, imageIds: ['a', 'b'] };
  };
  const bridge = {
    waitForReady: async () => undefined,
    isOpening: () => state.opening,
    async openLocal(files: { name: string }[], opts: { modality?: string } = {}) {
      state.opens++;
      state.lastFiles = files;
      state.modalities.push(opts.modality);
      if (state.failOpen) throw new Error('blob URL is gone');
      return { study: { name: 'ct.nii', kind: 'volume', warnings: [], sourceVolumes: {}, convertedSeries: {} }, displaySet: show() };
    },
    async openIdcStudy(_study: string, series: string[]) {
      state.opens++;
      state.idcOpens.push(series);
      if (state.idcError) throw new Error(state.idcError);
      return show();
    },
    async showAnnotationSeries(uid: string) {
      state.annotations.push(uid);
    },
    tryActiveDisplaySet: () => (state.shown ? { ...state.shown, imageIds: ['a', 'b'] } : null),
    findDisplaySetForSeries: (se: string) =>
      state.shown && state.shown.SeriesInstanceUID === se ? { ...state.shown, imageIds: ['a', 'b'] } : null,
    geometryOf: async () => geometry,
    listSegmentations: () => [],
    jumpToMiddleSlice: async () => undefined,
    spacingWarningOf: () => null,
    waitForSeriesShown: async (se: string) =>
      state.shown && state.shown.SeriesInstanceUID === se ? { ...state.shown, imageIds: ['a', 'b'] } : null,
  };
  return { state, bridge, show };
});

vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: fake.bridge }));

const { useAppStore } = await import('../src/lib/state/store');
const session = await import('../src/lib/ohif/session');
const { segDatasetToPart10 } = await import('../src/lib/ohif/dicom-seg');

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
    fake.state.modalities = [];
    fake.state.series = 'SE';
    fake.state.opening = false;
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
});
