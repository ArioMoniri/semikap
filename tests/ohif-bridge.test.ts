import { describe, expect, it } from 'vitest';
import { OhifBridge, type OhifWindowLike, type TamiasOhifRegistry } from '../src/lib/ohif/bridge';
import type { DicomJsonManifest } from '../src/lib/ohif/dicom-json';

/**
 * A fake of the OHIF window surface the bridge uses: two-slice 3×2 series,
 * services with the method names of OHIF 3.13, cornerstone cache/loader.
 */
function fakeOhif() {
  const imageIds = ['img:0', 'img:1'];
  const planes: Record<string, unknown> = {
    'img:0': { imagePositionPatient: [0, 0, 10], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], rowPixelSpacing: 1, columnPixelSpacing: 1, rows: 2, columns: 3 },
    'img:1': { imagePositionPatient: [0, 0, 8], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], rowPixelSpacing: 1, columnPixelSpacing: 1, rows: 2, columns: 3 },
  };
  const pixels: Record<string, Float32Array> = {
    'img:0': new Float32Array([0, 1, 2, 3, 4, 5]),
    'img:1': new Float32Array([6, 7, 8, 9, 10, 11]),
  };
  const ds = { displaySetInstanceUID: 'DS1', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SE', Modality: 'CT', imageIds };
  const segImages: Record<string, Uint8Array> = {};
  const segs = new Map<string, { segmentationId: string; label: string; segments: Record<string, { label: string }>; representationData: { Labelmap: { imageIds: string[]; referencedImageIds: string[] } } }>();
  const calls: string[] = [];
  const events = new Map<string, Array<() => void>>();
  const pubsub = (names: string[]) => ({
    EVENTS: Object.fromEntries(names.map((n) => [n, `evt:${n}`])),
    subscribe(ev: string, cb: () => void) {
      events.set(ev, [...(events.get(ev) ?? []), cb]);
      return { unsubscribe: () => events.set(ev, (events.get(ev) ?? []).filter((c) => c !== cb)) };
    },
  });
  const pushed: string[] = [];
  const win: OhifWindowLike = {
    history: {
      pushState: (_d, _u, url) => {
        pushed.push(url);
        const study = new URL(url, 'http://app.test').searchParams.get('StudyInstanceUIDs');
        if (study) ds.StudyInstanceUID = study.split(',')[0]!;
      },
    },
    location: { origin: 'http://app.test', pathname: '/ohif/', search: '' },
    dispatchEvent: () => true,
    PopStateEvent: class extends Event {} as unknown as typeof PopStateEvent,
    commandsManager: { runCommand: (name, args) => calls.push(`${name}:${JSON.stringify(args)}`) },
    services: {
      displaySetService: { ...pubsub(['DISPLAY_SETS_ADDED']), getDisplaySetByUID: (u) => (u === 'DS1' ? ds : undefined), getActiveDisplaySets: () => [ds] },
      viewportGridService: {
        ...pubsub(['ACTIVE_VIEWPORT_ID_CHANGED']),
        getActiveViewportId: () => 'vp1',
        getDisplaySetsUIDsForViewport: () => ['DS1'],
      },
      segmentationService: {
        ...pubsub(['SEGMENTATION_ADDED', 'SEGMENTATION_MODIFIED']),
        async createLabelmapForDisplaySet(d, opts) {
          const id = `seg${segs.size + 1}`;
          const ids = d.imageIds!.map((r) => `${id}:${r}`);
          ids.forEach((i) => (segImages[i] = new Uint8Array(6)));
          segs.set(id, {
            segmentationId: id,
            label: opts.label ?? '',
            segments: Object.fromEntries(Object.entries(opts.segments ?? {}).map(([k, v]) => [k, { label: v.label }])),
            representationData: { Labelmap: { imageIds: ids, referencedImageIds: [...d.imageIds!] } },
          });
          calls.push(`create:${opts.label}`);
          return id;
        },
        async addSegmentationRepresentation(vp, o) {
          calls.push(`rep:${vp}:${o.segmentationId}`);
        },
        getSegmentation: (id) => segs.get(id),
        getSegmentations: () => [...segs.values()],
        setSegmentColor: (_vp, id, idx, c) => calls.push(`color:${id}:${idx}:${c.join(',')}`),
      },
      cornerstoneViewportService: {
        getCornerstoneViewport: () => ({ getCurrentImageId: () => 'img:0', getCurrentImageIdIndex: () => 1 }),
      },
    },
    cornerstone: {
      metaData: { get: (_t, id) => planes[id] },
      imageLoader: { loadAndCacheImage: async (id) => ({ getPixelData: () => pixels[id]!, preScale: { scaled: true } }) },
      cache: {
        getImage: (id) =>
          segImages[id] ? { getPixelData: () => segImages[id]!, voxelManager: { getScalarData: () => segImages[id]! } } : undefined,
      },
    },
    cornerstoneTools: {
      segmentation: { triggerSegmentationEvents: { triggerSegmentationDataModified: (id) => calls.push(`modified:${id}`) } },
      annotation: {
        state: {
          getAllAnnotations: () => [
            { annotationUID: 'a1', metadata: { toolName: 'Probe', referencedImageId: 'img:1' }, data: { handles: { points: [[2, 1, 8]] } } },
            { annotationUID: 'a2', metadata: { toolName: 'Probe', referencedImageId: 'other' }, data: { handles: { points: [[0, 0, 10]] } } },
          ],
        },
      },
    },
  };
  return { win, calls, pushed, segImages, events };
}

function bridgeWith(win: OhifWindowLike) {
  const registry: TamiasOhifRegistry = { manifests: new Map() };
  return { bridge: new OhifBridge(() => win, registry, 'http://app.test'), registry };
}

describe('OhifBridge', () => {
  it('opens a manifest by registering it and navigating to the dicomjson route', async () => {
    const { win, pushed } = fakeOhif();
    const { bridge, registry } = bridgeWith(win);
    const manifest: DicomJsonManifest = {
      studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }],
    };
    const ds = await bridge.openManifest(manifest);
    expect(ds.displaySetInstanceUID).toBe('DS1');
    expect(registry.manifests.size).toBe(1);
    const [id, body] = [...registry.manifests.entries()][0]!;
    expect(JSON.parse(body)).toEqual(manifest);
    expect(pushed).toHaveLength(1);
    const url = new URL(pushed[0]!, 'http://app.test');
    expect(url.pathname).toBe('/ohif/segmentation/dicomjson');
    expect(url.searchParams.get('url')).toBe(`http://app.test/ohif/__tamias__/${id}.json`);
  });

  it('opens IDC studies in segmentation mode through the idc data source', async () => {
    const { win, pushed } = fakeOhif();
    const { bridge } = bridgeWith(win);
    await bridge.openIdcStudy('ST', ['SE']);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatch(/^\/ohif\/segmentation\/idc\?.*SeriesInstanceUIDs=SE/);
    // No mode switching: a re-navigation would drop unsaved labelmaps.
    expect((bridge as unknown as Record<string, unknown>).switchMode).toBeUndefined();
  });

  it('reads the active display set as a volume in OHIF slice order', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const v = await bridge.getVolume();
    expect(v.dims).toEqual([3, 2, 2]);
    expect(Array.from(v.voxels)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(v.direction.slice(6)).toEqual([0, 0, -1]);
    expect(v.displaySetInstanceUID).toBe('DS1');
  });

  it('writes a label volume as an OHIF labelmap and reads it back', async () => {
    const { win, calls, segImages } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const labels = new Uint8Array([0, 1, 1, 0, 0, 0, 2, 2, 0, 0, 0, 1]);
    const id = await bridge.writeLabelmap({
      labels,
      dims: [3, 2, 2],
      name: 'threshold_seg',
      segments: [
        { index: 1, label: 'Vessel', color: '#ff0000' },
        { index: 2, label: 'Other' },
      ],
    });
    expect(Array.from(segImages[`${id}:img:1`]!)).toEqual([2, 2, 0, 0, 0, 1]);
    expect(calls).toContain('create:threshold_seg');
    expect(calls).toContain(`modified:${id}`);
    expect(calls).toContain(`rep:vp1:${id}`);
    expect(calls).toContain(`color:${id}:1:255,0,0,255`);
    expect(bridge.listSegmentations()).toEqual([
      { segmentationId: id, label: 'threshold_seg', segments: [{ index: 1, label: 'Vessel' }, { index: 2, label: 'Other' }], displaySetInstanceUID: 'DS1' },
    ]);
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels)).toEqual(Array.from(labels));
    expect(back.dims).toEqual([3, 2, 2]);
  });

  it('rejects a mask whose slice count does not match the series', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    await expect(
      bridge.writeLabelmap({ labels: new Uint8Array(6), dims: [3, 2, 1], name: 'x', segments: [] })
    ).rejects.toThrow(/slices/);
  });

  it('lists point prompts on the displayed series only', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const prompts = await bridge.listPrompts();
    expect(prompts).toEqual([{ uid: 'a1', toolName: 'Probe', kind: 'point', points: [[2, 1, 1]] }]);
  });

  it('opens local files as an in-memory study and revokes the previous one', async () => {
    const { win, pushed } = fakeOhif();
    const { bridge, registry } = bridgeWith(win);
    const revoked: string[] = [];
    let n = 0;
    const io = { createUrl: () => `blob:http://app.test/${++n}`, revokeUrl: (u: string) => revoked.push(u) };
    const vol = {
      voxels: new Int16Array([0, 1, 2, 3, 4, 5, 6, 7]),
      dims: [2, 2, 2] as [number, number, number],
      affineRas: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
    };
    const { volumeToDicomSeries } = await import('../src/lib/ohif/nifti-to-dicom');
    const series = volumeToDicomSeries(vol, { name: 'x', modality: 'CT' });
    const files = series.instances.map((inst, i) => ({ name: `IM${i}`, bytes: inst.bytes }));
    const first = await bridge.openLocal(files, io);
    expect(first.study.studyInstanceUIDs).toEqual([series.studyInstanceUID]);
    expect(first.displaySet.displaySetInstanceUID).toBe('DS1');
    expect(registry.manifests.size).toBe(1);
    expect(pushed[0]).toMatch(/^\/ohif\/segmentation\/dicomjson\?/);
    expect(revoked).toEqual([]);
    await bridge.openLocal(files, io);
    expect(revoked).toEqual(['blob:http://app.test/1', 'blob:http://app.test/2']);
  });

  it('reports the slice index shown in the active viewport', () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    expect(bridge.getCurrentSliceIndex()).toBe(1);
  });

  it('reports the viewport plane from the camera (sagittal / coronal / axial) and refuses oblique views', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    let camera = { viewPlaneNormal: [1, 0, 0], focalPoint: [2, 0.4, 9.2] };
    win.services!.cornerstoneViewportService = {
      getCornerstoneViewport: () => ({ getCurrentImageIdIndex: () => 0, getCamera: () => camera }),
    };
    expect(await bridge.getViewPlane()).toEqual({ axis: 0, index: 2, orientation: 'sagittal' });
    camera = { viewPlaneNormal: [0, -1, 0], focalPoint: [1, 1, 10] };
    expect(await bridge.getViewPlane()).toEqual({ axis: 1, index: 1, orientation: 'coronal' });
    camera = { viewPlaneNormal: [0, 0, 1], focalPoint: [1, 1, 8] };
    expect(await bridge.getViewPlane()).toEqual({ axis: 2, index: 1, orientation: 'axial' });
    camera = { viewPlaneNormal: [0.6, 0, 0.8], focalPoint: [1, 1, 8] };
    await expect(bridge.getViewPlane()).rejects.toThrow(/oblique/);
  });

  it('falls back to the displayed image index for stack viewports without a camera', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    expect(await bridge.getViewPlane()).toEqual({ axis: 2, index: 1, orientation: 'axial' });
  });

  it('runs OHIF’s DICOM-SEG download command and forwards events', () => {
    const { win, calls, events } = fakeOhif();
    const { bridge } = bridgeWith(win);
    bridge.downloadDicomSeg('seg1');
    expect(calls).toContain('downloadSegmentation:{"segmentationId":"seg1"}');
    const seen: string[] = [];
    const off = bridge.subscribe((e) => seen.push(e.type));
    events.get('evt:SEGMENTATION_ADDED')![0]!();
    expect(seen).toEqual(['segmentations-changed']);
    off();
    expect(events.get('evt:SEGMENTATION_ADDED')).toEqual([]);
  });
});
