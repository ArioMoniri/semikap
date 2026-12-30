import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { OhifBridge, type BridgeEvent, type HistoryMemoItem, type OhifWindowLike, type TamiasOhifRegistry } from '../src/lib/ohif/bridge';
import type { DicomJsonManifest } from '../src/lib/ohif/dicom-json';
import { CONNECT_ONCE } from '../src/lib/offline/assets';

/**
 * A fake of the OHIF window surface the bridge uses: two-slice 3×2 series,
 * services with the method names of OHIF 3.13, cornerstone cache/loader.
 */
const registries = new WeakMap<OhifWindowLike, TamiasOhifRegistry>();

function fakeOhif([nx, ny, nz]: [number, number, number] = [3, 2, 2]) {
  const registry: TamiasOhifRegistry = { manifests: new Map() };
  /** While true, navigation does not change what OHIF shows (a stuck or failed open). */
  const state = {
    frozen: false,
    /**
     * As OHIF 3.13.18: deleting a segment clears its voxels only for the first
     * segment deleted in a segmentation; from the second on they stay (#149
     * review, probe P8). True here leaves them every time.
     */
    keepVoxelsOnDelete: false,
  };
  /** The segmentation each viewport paints into (OHIF's active segmentation). */
  const activeSegmentation = new Map<string, string>();
  // Slices 2 mm apart going down from z = 10; pixel values count up through the volume.
  const imageIds = Array.from({ length: nz }, (_, k) => `img:${k}`);
  const planes: Record<string, unknown> = Object.fromEntries(
    imageIds.map((id, k) => [
      id,
      { imagePositionPatient: [0, 0, 10 - 2 * k], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], rowPixelSpacing: 1, columnPixelSpacing: 1, rows: ny, columns: nx },
    ])
  );
  const pixels: Record<string, Float32Array> = Object.fromEntries(
    imageIds.map((id, k) => [id, Float32Array.from({ length: nx * ny }, (_, i) => k * nx * ny + i)])
  );
  const ds = { displaySetInstanceUID: 'DS1', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SE', Modality: 'CT', imageIds };
  const segImages: Record<string, Uint8Array> = {};
  const segs = new Map<
    string,
    { segmentationId: string; label: string; segments: Record<string, { label: string; active?: boolean; locked?: boolean }>; representationData: { Labelmap: { imageIds: string[]; referencedImageIds: string[] } } }
  >();
  const calls: string[] = [];
  const events = new Map<string, Array<(payload?: unknown) => void>>();
  const emit = (name: string, payload?: unknown) => [...(events.get(`evt:${name}`) ?? [])].forEach((cb) => cb(payload));
  /** Images dropped from the cornerstone cache. */
  const freed: string[] = [];
  const pubsub = (names: string[]) => ({
    EVENTS: Object.fromEntries(names.map((n) => [n, `evt:${n}`])),
    subscribe(ev: string, cb: (payload?: unknown) => void) {
      events.set(ev, [...(events.get(ev) ?? []), cb]);
      return { unsubscribe: () => events.set(ev, (events.get(ev) ?? []).filter((c) => c !== cb)) };
    },
  });
  const pushed: string[] = [];
  const win: OhifWindowLike = {
    history: {
      pushState: (_d, _u, url) => {
        pushed.push(url);
        if (state.frozen) return;
        const q = new URL(url, 'http://app.test').searchParams;
        const study = q.get('StudyInstanceUIDs');
        if (study) ds.StudyInstanceUID = study.split(',')[0]!;
        const series = q.get('SeriesInstanceUIDs');
        if (series) ds.SeriesInstanceUID = series.split(',')[0]!;
        const manifestId = q.get('url')?.match(/__tamias__\/(.+)\.json$/)?.[1];
        const manifest = manifestId ? registry.manifests.get(manifestId) : undefined;
        const first = manifest ? (JSON.parse(manifest) as DicomJsonManifest).studies[0]?.series[0] : undefined;
        if (first) ds.SeriesInstanceUID = first.SeriesInstanceUID;
      },
    },
    location: { origin: 'http://app.test', pathname: '/ohif/', search: '' },
    dispatchEvent: () => true,
    PopStateEvent: class extends Event {} as unknown as typeof PopStateEvent,
    commandsManager: { runCommand: (name, args) => calls.push(`${name}:${JSON.stringify(args)}`) },
    services: {
      displaySetService: {
        ...pubsub(['DISPLAY_SETS_ADDED']),
        getDisplaySetByUID: (u) => (u === ds.displaySetInstanceUID ? ds : undefined),
        getActiveDisplaySets: () => [ds],
      },
      viewportGridService: {
        ...pubsub(['ACTIVE_VIEWPORT_ID_CHANGED']),
        getActiveViewportId: () => 'vp1',
        getDisplaySetsUIDsForViewport: () => [ds.displaySetInstanceUID],
      },
      segmentationService: {
        ...pubsub(['SEGMENTATION_ADDED', 'SEGMENTATION_MODIFIED', 'SEGMENTATION_DATA_MODIFIED', 'SEGMENTATION_REMOVED', 'SEGMENTATION_REPRESENTATION_MODIFIED']),
        async createLabelmapForDisplaySet(d, opts) {
          const id = opts.segmentationId ?? `seg${segs.size + 1}`;
          const ids = d.imageIds!.map((r) => `${id}:${r}`);
          ids.forEach((i) => (segImages[i] = new Uint8Array(nx * ny)));
          segs.set(id, {
            segmentationId: id,
            label: opts.label ?? '',
            segments: Object.fromEntries(Object.entries(opts.segments ?? {}).map(([k, v]) => [k, { label: v.label, ...(v.active ? { active: true } : {}) }])),
            representationData: { Labelmap: { imageIds: ids, referencedImageIds: [...d.imageIds!] } },
          });
          calls.push(`create:${opts.label}`);
          return id;
        },
        // As OHIF 3.13: the segmentation just shown becomes the one the viewport paints into.
        async addSegmentationRepresentation(vp, o) {
          calls.push(`rep:${vp}:${o.segmentationId}`);
          activeSegmentation.set(vp, o.segmentationId);
        },
        getActiveSegmentation: (vp) => segs.get(activeSegmentation.get(vp) ?? ''),
        setActiveSegmentation(vp, id) {
          activeSegmentation.set(vp, id);
          calls.push(`activeSegmentation:${vp}:${id}`);
          emit('SEGMENTATION_REPRESENTATION_MODIFIED', { segmentationId: id, viewportId: vp });
        },
        getViewportIdsWithSegmentation: (id) => (segs.has(id) ? ['vp1'] : []),
        setSegmentLocked(id, index, locked) {
          const x = segs.get(id)!.segments[String(index)]!;
          if (locked) x.locked = true;
          else delete x.locked;
          calls.push(`locked:${id}:${index}:${locked}`);
          emit('SEGMENTATION_MODIFIED', { segmentationId: id });
        },
        // As OHIF 3.13.18 (deleteSegmentCommand, the panel's Delete): the segment leaves the list,
        // its voxels are cleared or left behind (keepVoxelsOnDelete), then the change is announced.
        removeSegment(id, index) {
          const seg = segs.get(id)!;
          const rest = { ...seg.segments };
          delete rest[String(index)];
          seg.segments = rest;
          if (!state.keepVoxelsOnDelete) {
            for (const img of seg.representationData.Labelmap.imageIds) segImages[img]?.forEach((v, i, a) => v === index && (a[i] = 0));
          }
          calls.push(`removeSegment:${id}:${index}`);
          emit('SEGMENTATION_MODIFIED', { segmentationId: id });
        },
        getSegmentation: (id) => segs.get(id),
        getSegmentations: () => [...segs.values()],
        setSegmentColor: (_vp, id, idx, c) => calls.push(`color:${id}:${idx}:${c.join(',')}`),
        // As OHIF 3.13: the new segment becomes the active one, and several events follow.
        addSegment(id, config = {}) {
          const seg = segs.get(id)!;
          const index = config.segmentIndex!;
          for (const x of Object.values(seg.segments)) delete x.active;
          seg.segments = { ...seg.segments, [index]: { label: config.label ?? `Segment ${index}`, active: true, ...(config.isLocked ? { locked: true } : {}) } };
          calls.push(`addSegment:${id}:${index}:${config.label}:${config.color?.join(',') ?? ''}${config.isLocked ? ':locked' : ''}`);
          for (let i = 0; i < 3; i++) emit('SEGMENTATION_MODIFIED', { segmentationId: id });
        },
        setActiveSegment(id, index) {
          const seg = segs.get(id)!;
          for (const [k, x] of Object.entries(seg.segments)) {
            if (Number(k) === index) x.active = true;
            else delete x.active;
          }
          calls.push(`active:${id}:${index}`);
          emit('SEGMENTATION_MODIFIED', { segmentationId: id });
        },
        // As OHIF 3.13: gone first, then announced twice.
        remove(id) {
          segs.delete(id);
          calls.push(`remove:${id}`);
          emit('SEGMENTATION_REMOVED', { segmentationId: id });
          emit('SEGMENTATION_REMOVED', { segmentationId: id });
        },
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
        removeImageLoadObject: (id) => {
          delete segImages[id];
          freed.push(id);
        },
      },
    },
    cornerstoneTools: {
      segmentation: {
        triggerSegmentationEvents: {
          // As cornerstone: the viewer's segmentation service announces the change at once.
          triggerSegmentationDataModified: (id) => {
            calls.push(`modified:${id}`);
            emit('SEGMENTATION_DATA_MODIFIED', { segmentationId: id });
          },
        },
      },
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
  registries.set(win, registry);
  return { win, ds, state, calls, pushed, segImages, events, emit, freed, activeSegmentation, segs };
}

function bridgeWith(win: OhifWindowLike) {
  const registry = registries.get(win)!;
  return { bridge: new OhifBridge(() => win, registry, 'http://app.test'), registry };
}

function localSeries(seed: number) {
  return import('../src/lib/ohif/nifti-to-dicom').then(({ volumeToDicomSeries }) => {
    const vol = {
      voxels: new Int16Array([0, 1, 2, 3, 4, 5, 6, seed]),
      dims: [2, 2, 2] as [number, number, number],
      affineRas: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
    };
    let n = 0;
    const series = volumeToDicomSeries(vol, { name: 'x', modality: 'CT', uid: () => `2.25.${seed}${++n}` });
    return { series, files: series.instances.map((inst, i) => ({ name: `IM${i}`, bytes: inst.bytes })) };
  });
}

// A fake-timer test that fails must not leave fake timers to the next one.
afterEach(() => void vi.useRealTimers());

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

  it('offline with viewer files missing, a started viewer still tries the open (files cached while used online)', async () => {
    const { win, pushed } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const changes: boolean[] = [];
    bridge.onUnavailableChange((on) => changes.push(on));
    bridge.offlineAssetsMissing = async () => true;
    const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }] };
    await expect(bridge.openManifest(manifest)).resolves.toMatchObject({ displaySetInstanceUID: 'DS1' });
    expect(pushed).toHaveLength(1);
    // Told the state at once (available), and nothing since.
    expect(changes).toEqual([false]);
  });

  it('once the viewer is marked unavailable, every open fails at once with "connect once" until it is reloaded', async () => {
    const { win, pushed } = fakeOhif();
    const { bridge, registry } = bridgeWith(win);
    bridge.setUnavailable(true);
    const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }] };
    await expect(bridge.openManifest(manifest)).rejects.toThrow(CONNECT_ONCE);
    await expect(bridge.openIdcStudy('ST', ['SE'])).rejects.toThrow(CONNECT_ONCE);
    expect(pushed).toHaveLength(0);
    expect(registry.manifests.size).toBe(0);
    bridge.setUnavailable(false);
    await expect(bridge.openManifest(manifest)).resolves.toMatchObject({ displaySetInstanceUID: 'DS1' });
  });

  it('offline with files missing, an open where nothing moves for long but no viewer file failed is not cut short (#124)', async () => {
    vi.useFakeTimers();
    try {
      const { win, state } = fakeOhif();
      const { bridge } = bridgeWith(win);
      state.frozen = true;
      const changes: boolean[] = [];
      bridge.onUnavailableChange((on) => changes.push(on));
      bridge.offlineAssetsMissing = async () => true;
      const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST2', NumInstances: 2, Modalities: 'CT', series: [] }] };
      const opening = bridge.openManifest(manifest, { timeoutMs: 30_000 });
      const outcome = opening.then(
        () => 'opened',
        (e: Error) => e.message
      );
      // Under load a study that opens fine can take this long: time alone is no evidence.
      await vi.advanceTimersByTimeAsync(31_000);
      const said = await outcome;
      expect(said).toMatch(/^Timed out waiting for OHIF to display the study/);
      expect(said).not.toContain(CONNECT_ONCE);
      expect(changes).toEqual([false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offline with files missing, a viewer file the document's boot script saw fail ends the wait (#124)", async () => {
    vi.useFakeTimers();
    try {
      const { win, state } = fakeOhif();
      const { bridge } = bridgeWith(win);
      state.frozen = true;
      bridge.offlineAssetsMissing = async () => true;
      // A failure from before this open does not count.
      win.__tamiasAssetFailures = [{ url: 'http://app.test/ohif/old.js', at: Date.now() - 60_000 }];
      const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST2', NumInstances: 2, Modalities: 'CT', series: [] }] };
      const t0 = Date.now();
      const opening = bridge.openManifest(manifest, { timeoutMs: 60_000 });
      const outcome = opening.then(
        () => 'opened',
        (e: Error) => e.message
      );
      await vi.advanceTimersByTimeAsync(3_000);
      win.__tamiasAssetFailures.push({ url: 'http://app.test/ohif/1234.bundle.0123456789abcdef.js', at: Date.now() });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await outcome).toContain(CONNECT_ONCE);
      expect(Date.now() - t0).toBeLessThan(4_500);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with files missing, a viewer restart whose new document takes over 8 s to start is not cut short (#124)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      const services = win.services;
      win.location.replace = () => {
        // A new document that starts slowly (a busy machine) from cached files.
        delete win.__tamiasStudies;
        win.services = undefined;
        win.__tamiasBoot = true;
        win.document = { readyState: 'complete' };
        setTimeout(() => (win.services = services), 12_000);
      };
      const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }] };
      await bridge.openManifest(manifest);
      bridge.offlineAssetsMissing = async () => true;
      // The same study again: the viewer restarts.
      const again = bridge.openManifest(manifest).then(
        (ds) => ds.displaySetInstanceUID,
        (e: Error) => e.message
      );
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await again).toBe('DS1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with files missing, a failure of the document a restart replaces, still on screen for a moment, does not count (#124)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }] };
      await bridge.openManifest(manifest);
      // The old document once failed to load an optional stylesheet; it had started anyway.
      win.__tamiasAssetFailures = [{ url: 'http://app.test/ohif/1602.css', at: Date.now() + 1 }];
      const services = win.services;
      win.location.replace = () => {
        // The old document stays until the new one replaces it 3 s later.
        setTimeout(() => {
          delete win.__tamiasStudies;
          win.__tamiasAssetFailures = [];
          win.__tamiasBoot = true;
          win.services = services;
        }, 3_000);
        win.services = undefined;
      };
      bridge.offlineAssetsMissing = async () => true;
      vi.advanceTimersByTime(5);
      const again = bridge.openManifest(manifest).then(
        (ds) => ds.displaySetInstanceUID,
        (e: Error) => e.message
      );
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await again).toBe('DS1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline with files missing, a restarted viewer whose first script never ran cannot start, and says so within seconds (#124)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }] };
      await bridge.openManifest(manifest);
      win.location.replace = () => {
        // The cached page loaded, but none of its scripts could (gone from the cache).
        delete win.__tamiasStudies;
        delete win.__tamiasBoot;
        win.services = undefined;
        win.document = { readyState: 'complete' };
      };
      bridge.offlineAssetsMissing = async () => true;
      const t0 = Date.now();
      let at = 0;
      const again = bridge.openManifest(manifest).then(
        () => 'opened',
        (e: Error) => ((at = Date.now()), e.message)
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await again).toContain(CONNECT_ONCE);
      expect(at - t0).toBeLessThan(2_500);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a viewer script that fails to load offline ends the wait within about a second', async () => {
    const { win, state } = fakeOhif();
    const listeners: Array<{ type: string; cb: (e: Event) => void; capture?: boolean }> = [];
    win.addEventListener = (type, cb, capture) => listeners.push({ type, cb, capture });
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    bridge.offlineAssetsMissing = async () => true;
    const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST2', NumInstances: 2, Modalities: 'CT', series: [] }] };
    const t0 = Date.now();
    const opening = bridge.openManifest(manifest, { timeoutMs: 60_000 });
    setTimeout(() => {
      const failed = { target: { tagName: 'SCRIPT' } } as unknown as Event;
      for (const l of listeners) if (l.type === 'error' && l.capture) l.cb(failed);
    }, 200);
    await expect(opening).rejects.toThrow(CONNECT_ONCE);
    // Well inside the 8 s stall window: the failed script is the evidence,
    // checked as soon as it fails rather than at the next one-second tick.
    expect(Date.now() - t0).toBeLessThan(800);
  });

  it('offline with files missing, an open that keeps making progress is not cut short', async () => {
    const { win, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    bridge.offlineAssetsMissing = async () => true;
    state.frozen = true;
    const manifest: DicomJsonManifest = { studies: [{ StudyInstanceUID: 'ST', NumInstances: 2, Modalities: 'CT', series: [] }] };
    const opening = bridge.openManifest(manifest, { timeoutMs: 60_000 });
    // The study arrives after 250 ms, inside the stall window.
    setTimeout(() => (state.frozen = false), 250);
    setTimeout(() => win.history.pushState({}, '', '/ohif/segmentation/dicomjson?StudyInstanceUIDs=ST'), 250);
    await expect(opening).resolves.toMatchObject({ displaySetInstanceUID: 'DS1' });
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

  it('restarts the viewer before showing a local study it has loaded before (OHIF would reuse revoked URLs)', async () => {
    const { win, pushed } = fakeOhif();
    const { bridge, registry } = bridgeWith(win);
    const restarts: string[] = [];
    win.location.replace = (url) => {
      restarts.push(url);
      // A new document: the bridge's bookkeeping on the old one is gone.
      delete win.__tamiasStudies;
    };
    let n = 0;
    const io = { createUrl: () => `blob:http://app.test/${++n}`, revokeUrl: () => undefined };
    const a = await localSeries(1);
    const b = await localSeries(2);
    let opening = false;
    const open = (files: typeof a.files) => {
      const p = bridge.openLocal(files, io);
      opening = bridge.isOpening();
      return p;
    };
    await open(a.files);
    expect(opening).toBe(true);
    expect(bridge.isOpening()).toBe(false);
    await open(b.files);
    expect(restarts).toEqual([]);
    await open(a.files);
    expect(restarts).toEqual(['http://app.test/ohif/']);
    expect(win.__tamiasStudies).toEqual([a.series.studyInstanceUID]);
    expect(registry.manifests.size).toBe(1);
    expect(pushed).toHaveLength(3);
  });

  it('re-resolves a stale display-set UID by SeriesInstanceUID after OHIF rebuilt its display sets', async () => {
    const { win, ds } = fakeOhif();
    const { bridge } = bridgeWith(win);
    expect((await bridge.getVolume('DS1')).displaySetInstanceUID).toBe('DS1');
    // Iframe reload / OHIF navigation: same series, new display set.
    ds.displaySetInstanceUID = 'DS7';
    expect((await bridge.getVolume('DS1')).displaySetInstanceUID).toBe('DS7');
    expect((await bridge.displaySetGeometry('DS1')).dims).toEqual([3, 2, 2]);
    const id = await bridge.writeLabelmap({ labels: new Uint8Array(12), dims: [3, 2, 2], name: 'x', segments: [], displaySetInstanceUID: 'DS1' });
    expect(bridge.listSegmentations()[0]!.segmentationId).toBe(id);
    expect(bridge.findDisplaySetForSeries('SE')?.displaySetInstanceUID).toBe('DS7');
  });

  it('says the series is no longer shown when it cannot be re-resolved', async () => {
    const { win, ds } = fakeOhif();
    const { bridge } = bridgeWith(win);
    await bridge.getVolume('DS1');
    ds.displaySetInstanceUID = 'DS9';
    ds.SeriesInstanceUID = 'OTHER';
    await expect(bridge.getVolume('DS1')).rejects.toThrow(/no longer shows/);
    await expect(bridge.getVolume('NEVER-SEEN')).rejects.toThrow(/No image series is displayed/);
  });

  it('treats services whose state is not mounted yet (right after a reload) as "nothing shown"', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const grid = win.services!.viewportGridService;
    const original = grid.getActiveViewportId;
    grid.getActiveViewportId = () => {
      throw new TypeError('this.serviceImplementation._getState is not a function');
    };
    expect(bridge.tryActiveDisplaySet()).toBeNull();
    expect(await bridge.waitForSeriesShown('SE', 200)).toBeNull();
    grid.getActiveViewportId = original;
    expect((await bridge.waitForSeriesShown('SE', 200))?.displaySetInstanceUID).toBe('DS1');
  });

  it('waits for the requested series, not just the study', async () => {
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    await bridge.openIdcStudy('ST', ['SE']);
    state.frozen = true;
    ds.SeriesInstanceUID = 'SE';
    await expect(bridge.openIdcStudy('ST', ['SE2'], { timeoutMs: 300 })).rejects.toThrow(/Timed out/);
  });

  it('says why a study did not appear: the error inside the viewer, or that nothing arrived', async () => {
    const { win, state } = fakeOhif();
    const listeners = new Map<string, (e: Event) => void>();
    win.addEventListener = (type, fn) => void listeners.set(type, fn);
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    const open = bridge.openIdcStudy('ST2', ['SE2'], { timeoutMs: 400 });
    await new Promise((r) => setTimeout(r, 50));
    const reason = { name: 'EvalError', message: "Evaluating a string as JavaScript violates the Content Security Policy" };
    listeners.get('unhandledrejection')!(Object.assign(new Event('unhandledrejection'), { reason }));
    await expect(open).rejects.toThrow(/viewer failed while loading the study \(EvalError: Evaluating a string/);
    // A new open starts with a clean record; nothing of the study arrived.
    win.services!.displaySetService.getActiveDisplaySets = () => [];
    await expect(bridge.openIdcStudy('ST3', [], { timeoutMs: 300 })).rejects.toThrow(
      /no series information arrived within 0 s\. The network may be down, or the IDC proxy's daily quota/
    );
  });

  it('records the errors of a new viewer document after the frame reloads: the window stays, the document does not (#220)', async () => {
    const { win, state } = fakeOhif();
    let listeners = new Map<string, (e: Event) => void>();
    win.addEventListener = (type, fn) => void listeners.set(type, fn);
    win.document = {};
    const { bridge } = bridgeWith(win);
    await bridge.openIdcStudy('ST', ['SE']);
    expect(listeners.has('unhandledrejection')).toBe(true);
    // The frame reloads: the same window object, a new document with no listeners on it
    // (and a new inner window, which carries none of the old one's expandos).
    listeners = new Map();
    win.document = {};
    delete win.__tamiasErrorsWatched;
    state.frozen = true;
    const open = bridge.openIdcStudy('ST2', ['SE2'], { timeoutMs: 400 });
    await new Promise((r) => setTimeout(r, 50));
    const reason = { name: 'TypeError', message: 'the new document failed' };
    listeners.get('unhandledrejection')?.(Object.assign(new Event('unhandledrejection'), { reason }));
    await expect(open).rejects.toThrow(/viewer failed while loading the study \(TypeError: the new document failed/);
  });

  it('hooks the errors of the first viewer document once, though it replaced about:blank in the same window (#228 review)', async () => {
    const { win } = fakeOhif();
    const added: string[] = [];
    win.addEventListener = (type) => void added.push(type);
    // The frame's first document, about:blank: the bridge may look at it before OHIF's arrives.
    win.document = {};
    const { bridge } = bridgeWith(win);
    await bridge.openIdcStudy('ST', ['SE']);
    // OHIF's document replaces about:blank; the browser keeps the window and its listeners.
    win.document = {};
    await bridge.openIdcStudy('ST2', ['SE2']);
    expect(added.filter((t) => t === 'unhandledrejection')).toHaveLength(2); // the bridge's and the crash log's, once each
  });

  it('stops an IDC open at once when the image proxy refuses or cannot be reached, and says which', async () => {
    const { win, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    // A failure recorded before this open does not count.
    win.__tamiasHttpErrors = [{ status: 500, at: Date.now() - 60_000 }];
    const t0 = Date.now();
    const open = bridge.openIdcStudy('ST2', ['SE2'], { timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 200));
    win.__tamiasHttpErrors.push({ status: 403, at: Date.now() });
    await expect(open).rejects.toMatchObject({ kind: 'refused' });
    await expect(open).rejects.toThrow(/HTTP 403.*daily quota/);
    expect(Date.now() - t0).toBeLessThan(5_000);
    const again = bridge.openIdcStudy('ST3', ['SE3'], { timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 200));
    win.__tamiasHttpErrors.push({ status: 0, at: Date.now() });
    await expect(again).rejects.toMatchObject({ kind: expect.stringMatching(/^(offline|unreachable)$/) });
  }, 15_000);

  it('gives the viewer keyboard focus once a study is shown', async () => {
    const { win } = fakeOhif();
    let focused = 0;
    win.focus = () => void focused++;
    const { bridge } = bridgeWith(win);
    await bridge.openIdcStudy('ST', ['SE']);
    expect(focused).toBe(1);
  });

  it('stops waiting at once when only a SEG of the study loaded', async () => {
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    const t0 = Date.now();
    await expect(bridge.openIdcStudy('ST', ['SEG1'], { timeoutMs: 60_000 })).rejects.toThrow(
      /cannot be shown: the viewer loaded only a DICOM-SEG series, which has no images of its own/
    );
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 15_000);

  it('a SEG that arrives before the image series it is opened with is waited for, not taken for a SEG alone (#124)', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    // A slow connection: the SEG's display set is there at once, the CT's only after 6 s.
    state.frozen = true;
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [seg];
    setTimeout(() => {
      ds.StudyInstanceUID = 'ST';
      ds.SeriesInstanceUID = 'CT1';
      win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    }, 6_000);
    const opening = bridge.openIdcStudy('ST', ['CT1', 'SEG1'], { timeoutMs: 60_000, jumpToMiddle: false });
    await vi.advanceTimersByTimeAsync(7_000);
    expect((await opening).SeriesInstanceUID).toBe('CT1');
  });

  it('a whole study whose SEGs arrive one by one before its CT is waited for while series keep arriving', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    // The viewport still shows another study until the CT arrives.
    ds.StudyInstanceUID = 'OLD';
    const seg = (n: number) => ({ displaySetInstanceUID: `DS-SEG${n}`, StudyInstanceUID: 'ST', SeriesInstanceUID: `SEG${n}`, Modality: 'SEG' });
    let sets: unknown[] = [seg(1)];
    win.services!.displaySetService.getActiveDisplaySets = () => sets as never;
    // A new SEG every 3 s, each under the 5 s with nothing new; the CT after 9 s.
    setTimeout(() => (sets = [seg(1), seg(2)]), 3_000);
    setTimeout(() => (sets = [seg(1), seg(2), seg(3)]), 6_000);
    setTimeout(() => {
      ds.StudyInstanceUID = 'ST';
      sets = [ds, seg(1), seg(2), seg(3)];
    }, 9_000);
    const opening = bridge.openIdcStudy('ST', [], { timeoutMs: 60_000, jumpToMiddle: false });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await opening).StudyInstanceUID).toBe('ST');
  });

  it('a SEG opened with a series that never arrives waits the full time, then says only the SEG arrived and which series did not', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    ds.StudyInstanceUID = 'OLD';
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    const outcome = bridge.openIdcStudy('ST', ['CT1', 'SEG1'], { timeoutMs: 30_000, jumpToMiddle: false }).then(
      () => 'opened',
      (e: Error) => e.message
    );
    let settled = false;
    void outcome.then(() => (settled = true));
    // The CT may still be on its way: no "SEG alone" verdict after 5 s.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(21_000);
    const said = await outcome;
    expect(said).toMatch(/^Timed out waiting for OHIF to display the study: only the DICOM-SEG series arrived within 30 s; 1 of the 2 series asked for did not, so there is no image to show it on\. Try again\.$/);
    // Series identifiers stay out of the message.
    expect(said).not.toContain('CT1');
    expect(said).not.toMatch(/image server|no images of its own/);
  });

  it('progress is a new display set of the opened study, though the count stays the same', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    ds.StudyInstanceUID = 'OLD';
    // OHIF rebuilds the SEG's display set (a new UID) every 3 s, while the CT is on its way.
    let n = 0;
    const seg = () => ({ displaySetInstanceUID: `DS-SEG-${n}`, StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' });
    let sets: unknown[] = [ds, seg()];
    win.services!.displaySetService.getActiveDisplaySets = () => sets as never;
    const rebuild = setInterval(() => {
      n++;
      sets = [ds, seg()];
    }, 3_000);
    onTestFinished(() => clearInterval(rebuild));
    setTimeout(() => {
      clearInterval(rebuild);
      ds.StudyInstanceUID = 'ST';
      ds.SeriesInstanceUID = 'CT1';
      sets = [ds, seg()];
    }, 9_000);
    const outcome = bridge.openIdcStudy('ST', ['SEG1'], { timeoutMs: 60_000, jumpToMiddle: false }).then(
      () => 'shown',
      (e: Error) => e.message
    );
    let settled = false;
    void outcome.then(() => (settled = true));
    // Still waiting at 10 s: each rebuild is progress, so no "SEG alone" verdict after 5 s.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toBe(false);
  });

  it("another study's display sets are no progress of this open", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    ds.StudyInstanceUID = 'OLD';
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    // Another study's display set is rebuilt every 2 s; this open has only its SEG.
    win.services!.displaySetService.getActiveDisplaySets = () => [{ ...ds, displaySetInstanceUID: `OLD-${Math.floor(Date.now() / 2_000)}` }, seg];
    const t0 = Date.now();
    let at = 0;
    const outcome = bridge.openIdcStudy('ST', ['SEG1'], { timeoutMs: 60_000, jumpToMiddle: false }).then(
      () => 'shown',
      (e: Error) => ((at = Date.now()), e.message)
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await outcome).toMatch(/cannot be shown: the viewer loaded only a DICOM-SEG series, which has no images of its own/);
    expect(at - t0).toBeLessThan(6_000);
  });

  it("a series asked for counts as arrived only as the opened study's", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    // CT1 is on screen as part of another study; this study's CT1 has not arrived.
    ds.StudyInstanceUID = 'OLD';
    ds.SeriesInstanceUID = 'CT1';
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    let settled = false;
    const outcome = bridge.openIdcStudy('ST', ['CT1', 'SEG1'], { timeoutMs: 60_000, jumpToMiddle: false }).then(
      () => 'shown',
      (e: Error) => e.message
    );
    void outcome.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toBe(false);
  });

  it('a whole study (no series list) with only a SEG so far is waited for past 5 s: its image series may be on its way', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { win, ds, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    state.frozen = true;
    ds.StudyInstanceUID = 'OLD';
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    let sets: unknown[] = [ds, seg];
    win.services!.displaySetService.getActiveDisplaySets = () => sets as never;
    // The CT arrives 8 s after the last SEG.
    setTimeout(() => {
      ds.StudyInstanceUID = 'ST';
      sets = [ds, seg];
    }, 8_000);
    const opening = bridge.openIdcStudy('ST', [], { timeoutMs: 60_000, jumpToMiddle: false });
    await vi.advanceTimersByTimeAsync(9_000);
    expect((await opening).StudyInstanceUID).toBe('ST');
  });

  it('shows a SEG on the image series it labels and waits for its segmentation', async () => {
    const { win, ds } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    const set: string[][] = [];
    win.services!.viewportGridService.setDisplaySetsForViewport = ({ displaySetInstanceUIDs }) => {
      set.push(displaySetInstanceUIDs);
      // OHIF loads the SEG onto its referenced series as a segmentation.
      void win.services!.segmentationService.createLabelmapForDisplaySet(ds, { label: 'Nodule 1' });
    };
    await bridge.showAnnotationSeries('SEG1');
    expect(set).toEqual([['DS9']]);
    expect(bridge.listSegmentations().map((x) => x.label)).toEqual(['Nodule 1']);
    // A SEG described only as "Research Derived series" is named after its model.
    const generic = {
      displaySetInstanceUID: 'DS10',
      StudyInstanceUID: 'ST',
      SeriesInstanceUID: 'SEG2',
      Modality: 'SEG',
      SeriesDescription: 'Research Derived series',
      instance: { Modality: 'SEG', SegmentSequence: [{ SegmentLabel: 'a', SegmentAlgorithmName: 'Threshold 1.0' }] },
    };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg, generic];
    await bridge.showAnnotationSeries('SEG2');
    expect(generic.SeriesDescription).toBe('Threshold 1.0');
    await expect(bridge.showAnnotationSeries('NOT-LOADED')).rejects.toThrow(/did not load the annotation series/);
  });

  it('moves to the shown segment once the SEG viewport is in place, else to the middle slice', async () => {
    const { win, ds } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    const jumps: string[] = [];
    let center = true;
    win.services!.viewportGridService.setDisplaySetsForViewport = () => {
      void win.services!.segmentationService.createLabelmapForDisplaySet(ds, { label: 'Nodule', segments: { 1: { label: 'n' } } }).then((id) => {
        const s = win.services!.segmentationService.getSegmentation(id)!;
        if (center) s.segments['1'] = { ...s.segments['1'], segmentIndex: 1, cachedStats: { center: { world: [0, 0, 5] } } };
      });
    };
    win.services!.segmentationService.jumpToSegmentCenter = (id, index, vp) => void jumps.push(`center:${id}:${index}:${vp}`);
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = () => ({
      element: {} as HTMLElement,
      getCurrentImageId: () => 'img:0',
      getCurrentImageIdIndex: () => 0,
      getImageIds: () => ['a', 'b', 'c', 'd', 'e'],
    });
    (win.cornerstone as unknown as { utilities: unknown }).utilities = {
      jumpToSlice: async (_el: unknown, o: { imageIndex: number }) => void jumps.push(`slice:${o.imageIndex}`),
    };
    await bridge.showAnnotationSeries('SEG1');
    expect(jumps).toEqual(['center:seg1:1:vp1']);
    // No segment center known (OHIF has no stats for it): the middle slice.
    center = false;
    await bridge.showAnnotationSeries('SEG1');
    expect(jumps).toEqual(['center:seg1:1:vp1', 'slice:2']);
  });

  it('moves to the segment on the viewport OHIF mounts when it hydrates the SEG, not on the one it replaces', async () => {
    // OHIF shows a SEG in a viewport of its own, loads it (the segmentation
    // appears), then hydrates it: it stores that viewport's position (the
    // first segmented slice), mounts the viewport again on the image series
    // at that position and broadcasts VIEWPORT_DATA_CHANGED. A jump made in
    // between lands on the viewport being replaced and is lost: the reopened
    // study stayed on an almost empty edge slice. Here the remount finishes
    // only after a jump (or 200 ms), so a jump made too early always loses.
    const { win, ds } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    const FIRST_SEGMENTED = 1;
    const CENTER = 87;
    let viewport = { index: 0 };
    let viewportData: { data: Array<{ displaySetInstanceUID: string }> } = { data: [{ displaySetInstanceUID: 'DS1' }] };
    const dataChanged = new Set<(p: unknown) => void>();
    let finishRemount: (() => void) | null = null;
    win.services!.cornerstoneViewportService = {
      EVENTS: { VIEWPORT_DATA_CHANGED: 'evt:VIEWPORT_DATA_CHANGED' },
      subscribe: (_ev: string, cb: (p: unknown) => void) => {
        dataChanged.add(cb);
        return { unsubscribe: () => void dataChanged.delete(cb) };
      },
      getViewportInfo: () => ({ getViewportData: () => viewportData }),
      getCornerstoneViewport: () => ({
        element: {} as HTMLElement,
        getCurrentImageId: () => `img:${viewport.index}`,
        getCurrentImageIdIndex: () => viewport.index,
        getImageIds: () => Array.from({ length: 154 }, (_, i) => `img:${i}`),
      }),
    };
    const mount = (data: typeof viewportData, index: number) => {
      viewport = { index };
      viewportData = data;
      for (const cb of [...dataChanged]) cb({ viewportId: 'vp1', viewportData: data });
    };
    win.services!.viewportGridService.setDisplaySetsForViewport = () => {
      // The SEG viewport: the image series with the SEG on top, on the first segmented slice.
      mount({ data: [{ displaySetInstanceUID: 'DS1' }, { displaySetInstanceUID: 'DS9' }] }, FIRST_SEGMENTED);
      void win.services!.segmentationService.createLabelmapForDisplaySet(ds, { label: 'Nodule', segments: { 1: { label: 'n' } } }).then((id) => {
        const s = win.services!.segmentationService.getSegmentation(id)!;
        s.segments['1'] = { ...s.segments['1'], segmentIndex: 1, cachedStats: { center: { world: [0, 0, 5] } } };
        // Hydration: the position is stored now, the new mount lands later.
        const stored = viewport.index;
        let done = false;
        finishRemount = () => {
          if (done) return;
          done = true;
          mount({ data: [{ displaySetInstanceUID: 'DS1' }] }, stored);
        };
        setTimeout(() => finishRemount?.(), 200);
      });
    };
    win.services!.segmentationService.jumpToSegmentCenter = () => {
      viewport.index = CENTER;
      finishRemount?.();
    };
    await bridge.showAnnotationSeries('SEG1');
    expect(viewport.index).toBe(CENTER);
    expect(dataChanged.size).toBe(0);
  });

  /**
   * A SEG whose hydrated viewport OHIF reports only when the test says so
   * (`remount()`), or never. The jump moves to slice 87; the remount puts the
   * view back on the first segmented slice (1), where OHIF stored it.
   */
  function segNoSettle() {
    const { win, ds } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const seg = { displaySetInstanceUID: 'DS9', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SEG1', Modality: 'SEG' };
    win.services!.displaySetService.getActiveDisplaySets = () => [ds, seg];
    const view = { index: 0, jumps: 0 };
    let viewportData: unknown = { data: [{ displaySetInstanceUID: 'DS1' }] };
    const dataChanged = new Set<(p: unknown) => void>();
    const listeners = new Map<string, Set<(e: Event) => void>>();
    win.addEventListener = (t, cb) => void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(cb);
    win.removeEventListener = (t, cb) => void listeners.get(t)?.delete(cb);
    win.services!.cornerstoneViewportService = {
      EVENTS: { VIEWPORT_DATA_CHANGED: 'evt:VIEWPORT_DATA_CHANGED' },
      subscribe: (_ev: string, cb: (p: unknown) => void) => {
        dataChanged.add(cb);
        return { unsubscribe: () => void dataChanged.delete(cb) };
      },
      getViewportInfo: () => ({ getViewportData: () => viewportData }),
      getCornerstoneViewport: () => ({
        element: {} as HTMLElement,
        getCurrentImageId: () => `img:${view.index}`,
        getImageIds: () => Array.from({ length: 154 }, (_, i) => `img:${i}`),
      }),
    };
    win.services!.viewportGridService.setDisplaySetsForViewport = () => {
      view.index = 1;
      void win.services!.segmentationService.createLabelmapForDisplaySet(ds, { label: 'Nodule', segments: { 1: { label: 'n' } } }).then((id) => {
        const s = win.services!.segmentationService.getSegmentation(id)!;
        s.segments['1'] = { ...s.segments['1'], segmentIndex: 1, cachedStats: { center: { world: [0, 0, 5] } } };
      });
    };
    win.services!.segmentationService.jumpToSegmentCenter = () => {
      view.index = 87;
      view.jumps++;
    };
    const remount = () => {
      view.index = 1;
      viewportData = { data: [{ displaySetInstanceUID: 'DS1' }] };
      for (const cb of [...dataChanged]) cb({ viewportId: 'vp1', viewportData });
    };
    const input = (type: string) => listeners.get(type)?.forEach((cb) => cb(new Event(type)));
    return { bridge, view, dataChanged, listeners, remount, input };
  }

  it('moves to the segment within a few seconds when OHIF never reports the hydrated viewport', async () => {
    // No hydration, or no remount because the image series is already shown:
    // VIEWPORT_DATA_CHANGED exists but no event matches. The move must not
    // wait for the 60 s load timeout.
    const { bridge, view } = segNoSettle();
    expect(bridge.settleCapMs).toBeGreaterThan(0);
    expect(bridge.settleCapMs).toBeLessThanOrEqual(5_000);
    bridge.settleCapMs = 300;
    const t0 = Date.now();
    await bridge.showAnnotationSeries('SEG1');
    const took = Date.now() - t0;
    expect(view.index).toBe(87);
    expect(took).toBeGreaterThanOrEqual(300);
    expect(took).toBeLessThan(2_000);
  });

  it('moves again when OHIF reports the hydrated viewport after that move, unless the person moved first', async () => {
    const late = segNoSettle();
    late.bridge.settleCapMs = 200;
    await late.bridge.showAnnotationSeries('SEG1');
    expect(late.view).toEqual({ index: 87, jumps: 1 });
    late.remount(); // the hydration lands after the move and puts the view back
    expect(late.view.index).toBe(1);
    await vi.waitFor(() => expect(late.view).toEqual({ index: 87, jumps: 2 }), { timeout: 2_000 });
    expect(late.dataChanged.size).toBe(0);
    expect([...late.listeners.values()].every((l) => l.size === 0)).toBe(true);

    const moved = segNoSettle();
    moved.bridge.settleCapMs = 200;
    await moved.bridge.showAnnotationSeries('SEG1');
    moved.input('wheel'); // the person scrolls: leave the view where they put it
    moved.view.index = 40;
    moved.remount();
    await new Promise((r) => setTimeout(r, 500));
    expect(moved.view).toEqual({ index: 1, jumps: 1 });
    expect(moved.dataChanged.size).toBe(0);
  });

  it('revokes blob URLs of an open that failed or was superseded, and of local studies replaced by IDC', async () => {
    const { win, state } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const revoked: string[] = [];
    let n = 0;
    const io = { createUrl: () => `blob:http://app.test/${++n}`, revokeUrl: (u: string) => revoked.push(u) };
    const a = await localSeries(1);
    const b = await localSeries(2);
    await bridge.openLocal(a.files, io); // blob 1, 2 shown
    state.frozen = true;
    await expect(bridge.openLocal(b.files, { ...io, timeoutMs: 300 })).rejects.toThrow(/Timed out/);
    // The failed open's URLs go; the study still on screen keeps its URLs.
    expect(revoked).toEqual(['blob:http://app.test/3', 'blob:http://app.test/4']);
    state.frozen = false;
    // Two opens racing: the first to start is superseded by the second.
    // (Their URLs may be made interleaved: the page gets a turn between
    // URLs, #164. Each open names its own.)
    let m = 0;
    const firstIo = { ...io, createUrl: () => `blob:http://app.test/first-${++m}` };
    const secondIo = { ...io, createUrl: () => `blob:http://app.test/second-${++m}` };
    const first = bridge.openLocal(a.files, firstIo);
    const second = bridge.openLocal(b.files, secondIo);
    await expect(first).rejects.toThrow(/superseded/);
    const shown = await second;
    const firstUrls = revoked.slice(2).filter((u) => u.includes('first-'));
    expect(firstUrls).toHaveLength(2);
    expect(revoked.slice(2).sort()).toEqual(['blob:http://app.test/1', 'blob:http://app.test/2', ...firstUrls].sort());
    expect(shown.study.urls.every((u) => u.includes('second-'))).toBe(true);
    await bridge.openIdcStudy('ST', ['SE']);
    expect(revoked.slice(6).sort()).toEqual([...shown.study.urls].sort());
  });

  for (const next of ['a local study', 'an IDC study'] as const) {
    it(`opening ${next} stops a NIfTI still converting for the open before it: no instances of it are made (#164 review)`, async () => {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      let made = 0;
      const nifti = [{ name: 'chest_ct.nii.gz', bytes: new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')) }];
      const first = bridge.openLocal(nifti, { createUrl: () => `blob:http://app.test/nifti-${++made}`, revokeUrl: () => undefined });
      const b = await localSeries(2);
      const second =
        next === 'a local study'
          ? bridge.openLocal(b.files, { createUrl: () => 'blob:http://app.test/dicom', revokeUrl: () => undefined })
          : bridge.openIdcStudy('ST', ['SE']);
      await expect(first).rejects.toThrow(/superseded/);
      await second;
      expect(made).toBe(0);
    });
  }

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

  it('writes the DICOM-SEG OHIF generates as a Part-10 file', async () => {
    const { win, calls } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const segId = await bridge.writeLabelmap({
      labels: new Uint8Array(12).fill(1),
      dims: [3, 2, 2],
      segments: [],
      name: 'Threshold output',
      algorithm: { name: 'Threshold', version: '1.0' },
    });
    const dataset = {
      _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
      _vrMap: { PixelData: 'OB' },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: '2.25.1234',
      StudyInstanceUID: '1.2.3',
      SeriesInstanceUID: '2.25.99',
      Modality: 'SEG',
      SeriesDescription: 'Research Derived series',
      SegmentSequence: [{ SegmentNumber: 1, SegmentLabel: 'Segment 1', SegmentAlgorithmType: 'MANUAL', SegmentAlgorithmName: 'OHIF Brush' }],
      Rows: 2,
      Columns: 3,
      NumberOfFrames: 1,
      PixelData: new Uint8Array([0b111111]).buffer,
    };
    win.commandsManager = {
      runCommand: (name, args) => {
        calls.push(`${name}:${JSON.stringify(args)}`);
        return name === 'generateSegmentation' ? { dataset } : undefined;
      },
    };
    const bytes = await bridge.dicomSegBytes(segId);
    // Classic binary, uncompressed, unless asked for a label map (#156).
    const binary = { sopClassUID: '1.2.840.10008.5.1.4.1.1.66.4', transferSyntaxUID: '1.2.840.10008.1.2.1', transferSyntaxUid: '1.2.840.10008.1.2.1' };
    expect(calls).toContain(`generateSegmentation:${JSON.stringify({ segmentationId: segId, options: binary })}`);
    expect(new TextDecoder().decode(bytes.subarray(128, 132))).toBe('DICM');
    const { parseDicomPart10 } = await import('../src/lib/ohif/dicom-json');
    const md = parseDicomPart10(bytes);
    expect(md).toMatchObject({ Modality: 'SEG', StudyInstanceUID: '1.2.3', Rows: 2, Columns: 3 });
    // The SEG gets its own valid 2.25 SOP Instance UID (#55), not the one dcmjs made.
    expect(md.SOPInstanceUID).toMatch(/^2\.25\.[1-9]\d*$/);
    expect(md.SOPInstanceUID).not.toBe('2.25.1234');
    expect(BigInt(String(md.SOPInstanceUID).slice(5)) < 2n ** 128n).toBe(true);
    // Named after the segmentation, and the segments after the model that made them.
    expect(md.SeriesDescription).toBe('Threshold output');
    expect(md.SegmentSequence).toMatchObject([
      {
        SegmentAlgorithmName: 'Threshold 1.0',
        SegmentAlgorithmType: 'AUTOMATIC',
        SegmentationAlgorithmIdentificationSequence: [
          {
            AlgorithmFamilyCodeSequence: [{ CodeValue: '123110', CodingSchemeDesignator: 'DCM', CodeMeaning: 'Artificial Intelligence' }],
            AlgorithmName: 'Threshold',
            AlgorithmVersion: '1.0',
          },
        ],
      },
    ]);
    await expect(bridge.dicomSegBytes('nope')).rejects.toThrow(/not found/);
    win.commandsManager = { runCommand: () => ({ dataset: { ...dataset, Modality: 'CT' } }) };
    await expect(bridge.dicomSegBytes(segId)).rejects.toThrow(/DICOM-SEG/);
  });

  it('writes a segmentation whose segments overlap as uncompressed classic binary when a label map was asked (#156)', async () => {
    const { win, calls } = fakeOhif();
    const { bridge } = bridgeWith(win);
    // Two layers on one 3 × 2 slice: Liver on voxels 0-2, Vessel on 2-3; voxel 2 is in both.
    const segId = await bridge.writeLabelmap({
      labels: new Uint8Array(12).fill(1),
      dims: [3, 2, 2],
      segments: [
        { index: 1, label: 'Liver' },
        { index: 2, label: 'Vessel' },
      ],
      name: 'Two layers',
    });
    const LABELMAP_SOP = '1.2.840.10008.5.1.4.1.1.66.7';
    const BINARY_SOP = '1.2.840.10008.5.1.4.1.1.66.4';
    const dim = '2.25.77';
    // One 1-bit frame per segment, as the viewer writes a binary SEG.
    const frame = (segment: number) => ({
      PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 0] }],
      FrameContentSequence: [{ DimensionIndexValues: [segment, 1] }],
      SegmentIdentificationSequence: [{ ReferencedSegmentNumber: segment }],
    });
    const binaryDataset = (transferSyntax: string) => ({
      _meta: { TransferSyntaxUID: { Value: [transferSyntax], vr: 'UI' } },
      _vrMap: { PixelData: 'OB' },
      SOPClassUID: BINARY_SOP,
      SOPInstanceUID: '2.25.9',
      StudyInstanceUID: '1.2.3',
      SeriesInstanceUID: '2.25.10',
      FrameOfReferenceUID: '2.25.11',
      Modality: 'SEG',
      SeriesNumber: 1,
      InstanceNumber: 1,
      ContentLabel: 'SEG',
      SegmentationType: 'BINARY',
      BitsAllocated: 1,
      BitsStored: 1,
      HighBit: 0,
      SamplesPerPixel: 1,
      PhotometricInterpretation: 'MONOCHROME2',
      Rows: 2,
      Columns: 3,
      NumberOfFrames: 2,
      SegmentSequence: [1, 2].map((n) => ({
        SegmentNumber: n,
        SegmentLabel: n === 1 ? 'Liver' : 'Vessel',
        SegmentAlgorithmType: 'MANUAL',
        SegmentedPropertyCategoryCodeSequence: [{ CodeValue: 'T-D0050', CodingSchemeDesignator: 'SRT', CodeMeaning: 'Tissue' }],
        SegmentedPropertyTypeCodeSequence: [{ CodeValue: 'T-D0050', CodingSchemeDesignator: 'SRT', CodeMeaning: 'Tissue' }],
      })),
      DimensionOrganizationSequence: [{ DimensionOrganizationUID: dim }],
      DimensionIndexSequence: [
        { DimensionOrganizationUID: dim, DimensionIndexPointer: 0x0062000b, FunctionalGroupPointer: 0x0062000a },
        { DimensionOrganizationUID: dim, DimensionIndexPointer: 0x00200032, FunctionalGroupPointer: 0x00209113 },
      ],
      SharedFunctionalGroupsSequence: [
        { PlaneOrientationSequence: [{ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }], PixelMeasuresSequence: [{ PixelSpacing: [1, 1], SliceThickness: 1 }] },
      ],
      PerFrameFunctionalGroupsSequence: [frame(1), frame(2)],
      ReferencedSeriesSequence: [{ SeriesInstanceUID: '2.25.5', ReferencedInstanceSequence: [] }],
      // Frame 1: bits 0-2 (Liver); frame 2: bits 8-9 (Vessel, voxels 2-3 of its slice).
      PixelData: new Uint8Array([0b00000111, 0b00001100]).buffer,
    });
    // OHIF 3.13: segments that overlap cannot be a label map, so it writes
    // binary, but in the transfer syntax it was asked for.
    win.commandsManager = {
      runCommand: (name, args) => {
        calls.push(`${name}:${JSON.stringify(args)}`);
        const options = (args as { options: { sopClassUID: string; transferSyntaxUID: string } }).options;
        return name === 'generateSegmentation' ? { dataset: binaryDataset(options.transferSyntaxUID) } : undefined;
      },
    };
    const out = await bridge.dicomSeg(segId, { type: 'labelmap' });
    expect(out.type).toBe('binary');
    expect(calls.filter((c) => c.startsWith('generateSegmentation')).map((c) => JSON.parse(c.slice(c.indexOf(':') + 1)).options.sopClassUID)).toEqual([
      LABELMAP_SOP,
      BINARY_SOP,
    ]);
    const { checkDicomSeg } = await import('../scripts/check-dicom-seg.mjs');
    const checked = checkDicomSeg(out.bytes);
    expect(checked.problems).toEqual([]);
    expect(checked.transferSyntax).toBe('1.2.840.10008.1.2.1');
    // Read independently of the app: the overlap voxel counts in both segments.
    expect(checked.segments).toEqual({ '1': { label: 'Liver', voxels: 3 }, '2': { label: 'Vessel', voxels: 2 } });
  });

  it('marks edited model segments SEMIAUTOMATIC and hand-drawn ones MANUAL in the DICOM-SEG', async () => {
    const { win, events, segImages } = fakeOhif();
    const { bridge } = bridgeWith(win);
    // Slice 0 (img:0): label 1 on voxels 0-1, label 2 on voxel 5; slice 1 empty.
    const labels = new Uint8Array([1, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]);
    const segId = await bridge.writeLabelmap({
      labels,
      dims: [3, 2, 2],
      segments: [
        { index: 1, label: 'Liver' },
        { index: 2, label: 'Spleen' },
      ],
      name: 'Organs',
      algorithm: { name: 'OrganNet', version: '2.3.1' },
    });
    const item = (n: number) => ({ SegmentNumber: String(n), SegmentLabel: `S${n}`, SegmentAlgorithmType: 'MANUAL', SegmentAlgorithmName: 'OHIF Brush' });
    const dataset = {
      _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: '2.25.1234',
      StudyInstanceUID: '1.2.3',
      SeriesInstanceUID: '2.25.99',
      Modality: 'SEG',
      SegmentSequence: [item(1), item(2), item(3)],
    };
    win.commandsManager = { runCommand: () => ({ dataset }) };
    const { parseDicomPart10 } = await import('../src/lib/ohif/dicom-json');
    const types = async () => {
      const md = parseDicomPart10(await bridge.dicomSegBytes(segId));
      return (md.SegmentSequence as Array<Record<string, unknown>>).map((x) => ({
        type: x.SegmentAlgorithmType,
        name: x.SegmentAlgorithmName,
        version: (x.SegmentationAlgorithmIdentificationSequence as Array<Record<string, unknown>> | undefined)?.[0]?.AlgorithmVersion,
      }));
    };
    const announce = (payload: unknown) => {
      for (const cb of events.get('evt:SEGMENTATION_DATA_MODIFIED') ?? []) cb(payload);
    };

    // Untouched model output, plus a segment 3 the person added (still empty).
    const seg = win.services!.segmentationService.getSegmentation(segId)!;
    seg.segments['3'] = { label: 'Lesion' };
    expect(await types()).toEqual([
      { type: 'AUTOMATIC', name: 'OrganNet 2.3.1', version: '2.3.1' },
      { type: 'AUTOMATIC', name: 'OrganNet 2.3.1', version: '2.3.1' },
      { type: 'MANUAL', name: 'OHIF Brush', version: undefined },
    ]);

    // The person grows the liver by one voxel and paints segment 3 on slice 1;
    // OHIF announces the change.
    segImages[`${segId}:img:0`]![2] = 1;
    segImages[`${segId}:img:1`]![0] = 3;
    announce({ segmentationId: segId });
    expect(await types()).toEqual([
      { type: 'SEMIAUTOMATIC', name: 'OrganNet 2.3.1', version: '2.3.1' },
      { type: 'AUTOMATIC', name: 'OrganNet 2.3.1', version: '2.3.1' },
      { type: 'MANUAL', name: 'OHIF Brush', version: undefined },
    ]);

    // Undoing the edit exactly makes the liver untouched model output again.
    segImages[`${segId}:img:0`]![2] = 0;
    announce({ segmentationId: segId });
    expect((await types())[0]).toEqual({ type: 'AUTOMATIC', name: 'OrganNet 2.3.1', version: '2.3.1' });

    // A segmentation the person drew from scratch keeps OHIF's MANUAL.
    const drawn = await bridge.writeLabelmap({ labels: new Uint8Array(12), dims: [3, 2, 2], segments: [], name: 'Mine' });
    win.commandsManager = { runCommand: () => ({ dataset: { ...dataset, SegmentSequence: [item(1)] } }) };
    const md = parseDicomPart10(await bridge.dicomSegBytes(drawn));
    expect(md.SegmentSequence).toMatchObject([{ SegmentAlgorithmType: 'MANUAL', SegmentAlgorithmName: 'OHIF Brush' }]);
    expect((md.SegmentSequence as Array<Record<string, unknown>>)[0]!.SegmentationAlgorithmIdentificationSequence).toBeUndefined();

    // A removed segmentation is forgotten.
    for (const cb of events.get('evt:SEGMENTATION_REMOVED') ?? []) cb({ segmentationId: segId });
    expect(await bridge.segmentOrigins(segId)).toEqual(new Map());
  });

  it('exports a segment by the label list and value it was made with, after the label is renamed', async () => {
    const { win, events } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
    const lists = await import('../src/lib/labels/lists');
    const at = '2026-12-01T10:00:00.000Z';
    let rec = lists.addList(lists.emptyLists(), EXAMPLE_LABEL_SCHEMAS[0]!, { id: 'list-1', at });
    const segId = await bridge.writeLabelmap({
      labels: new Uint8Array(12).fill(1),
      dims: [3, 2, 2],
      segments: [{ index: 1, label: 'Liver', color: '#d55e00', labelListId: 'list-1', labelValue: 1 }],
      name: 'Annotation',
    });
    // Renamed in Library after the segment was made; the segment keeps its old name.
    rec = lists.updateListLabel(rec, 'list-1', 1, { name: 'Hepatic' }, at);
    rec = lists.updateListLabel(rec, 'list-1', 1, { synonyms: [] }, at);
    const dataset = {
      _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: '2.25.1234',
      StudyInstanceUID: '1.2.3',
      SeriesInstanceUID: '2.25.99',
      Modality: 'SEG',
      SegmentSequence: [{ SegmentNumber: '1', SegmentLabel: 'Liver', SegmentAlgorithmType: 'MANUAL' }],
    };
    win.commandsManager = { runCommand: () => ({ dataset: structuredClone(dataset) }) };
    const { parseDicomPart10 } = await import('../src/lib/ohif/dicom-json');
    const segment = async (opts: Parameters<typeof bridge.dicomSegBytes>[1]) =>
      (parseDicomPart10(await bridge.dicomSegBytes(segId, opts)).SegmentSequence as Array<Record<string, unknown>>)[0]!;
    // Even with the synonym removed, the list and value find the label.
    expect(await segment({ schema: rec.lists[0]!.schema, lists: rec.lists })).toMatchObject({
      SegmentLabel: 'Hepatic',
      SegmentedPropertyTypeCodeSequence: [{ CodeValue: '10200004', CodingSchemeDesignator: 'SCT' }],
    });
    // Without the list the name no longer matches, and OHIF's segment stands.
    expect((await segment({ schema: rec.lists[0]!.schema, lists: [] })).SegmentLabel).toBe('Liver');
    // A removed segmentation is forgotten.
    for (const cb of events.get('evt:SEGMENTATION_REMOVED') ?? []) cb({ segmentationId: segId });
    expect(bridge.segmentLabelRefs(segId)).toEqual(new Map());
  });

  it('forwards OHIF events', () => {
    const { win, events } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const seen: string[] = [];
    const off = bridge.subscribe((e) => seen.push(e.type));
    events.get('evt:SEGMENTATION_ADDED')![0]!();
    expect(seen).toEqual(['segmentations-changed']);
    off();
    expect(events.get('evt:SEGMENTATION_ADDED')).toEqual([]);
  });

  /**
   * A stack viewport of `n` images. `jumpToSlice` moves it unless `ready` is
   * false; `resetAfterJumps` puts it back on slice 0 after that many jumps (as
   * OHIF did on WebKit once the open settled).
   */
  function sliceViewport(
    win: OhifWindowLike,
    n: number,
    opts: { ready?: () => boolean; resetAfterJumps?: number; jumpThrows?: boolean; resetDelayMs?: (jump: number) => number | null } = {}
  ) {
    const state = { index: 0, jumps: 0, element: new EventTarget() };
    const ids = Array.from({ length: n }, (_, k) => `img:${k}`);
    const ready = opts.ready ?? (() => true);
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = () => ({
      element: state.element as unknown as HTMLElement,
      getCurrentImageId: () => ids[state.index],
      getCurrentImageIdIndex: () => state.index,
      getImageIds: () => (ready() ? ids : []),
      setImageIdIndex: (k: number) => {
        if (ready()) state.index = k;
      },
    });
    (win.cornerstone as unknown as { utilities: unknown }).utilities = {
      jumpToSlice: async (_el: unknown, o: { imageIndex: number }) => {
        if (opts.jumpThrows) throw new Error('jumpToSlice failed');
        state.jumps++;
        if (!ready()) return;
        state.index = o.imageIndex;
        if (opts.resetAfterJumps === state.jumps) setTimeout(() => (state.index = 0), 30);
        const late = opts.resetDelayMs?.(state.jumps);
        if (late != null) setTimeout(() => (state.index = 0), late);
      },
    };
    return state;
  }

  it('shows the middle slice even when the viewer puts the viewport back on slice 1', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const vp = sliceViewport(win, 154, { resetAfterJumps: 1 });
    await bridge.jumpToMiddleSlice();
    expect(vp.index).toBe(77);
    await vi.waitFor(() => expect(vp.jumps).toBe(2), { timeout: 2000 });
    expect(vp.index).toBe(77);
  });

  it('keeps the middle slice when the viewer resets it again late, under load (#190)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      // A first reset at once; a second one 2.45 s after the jump that undid it.
      const vp = sliceViewport(win, 154, { resetDelayMs: (jump) => (jump === 1 ? 30 : jump === 2 ? 2_450 : null) });
      await bridge.jumpToMiddleSlice();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(vp.jumps).toBe(3);
      expect(vp.index).toBe(77);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops holding the middle slice after 6 s, however often the viewer resets it (#190)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      const vp = sliceViewport(win, 154, { resetDelayMs: () => 2_000 });
      await bridge.jumpToMiddleSlice();
      await vi.advanceTimersByTimeAsync(20_000);
      // The jump and the corrections within 6 s of it (resets 2 s apart): not one every 2 s for ever.
      expect(vp.jumps).toBeLessThanOrEqual(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reader who presses a key on the viewport (Home: the first slice) is not snapped back (#190)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = fakeOhif();
      const { bridge } = bridgeWith(win);
      const vp = sliceViewport(win, 154);
      await bridge.jumpToMiddleSlice();
      expect(vp.index).toBe(77);
      vp.element.dispatchEvent(new Event('keydown'));
      vp.index = 0; // Home
      await vi.advanceTimersByTimeAsync(3_000);
      expect(vp.index).toBe(0);
      expect(vp.jumps).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the viewport to have its images before moving to the middle slice', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    let polls = 0;
    const vp = sliceViewport(win, 154, { ready: () => ++polls > 6 });
    await bridge.jumpToMiddleSlice();
    await vi.waitFor(() => expect(vp.index).toBe(77), { timeout: 2000 });
  });

  it('uses the viewport API when jumpToSlice fails', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const vp = sliceViewport(win, 9, { jumpThrows: true });
    await bridge.jumpToMiddleSlice();
    expect(vp.index).toBe(4);
  });

  it('leaves the slice alone once the user has scrolled', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const vp = sliceViewport(win, 10);
    await bridge.jumpToMiddleSlice();
    expect(vp.index).toBe(5);
    vp.index = 8; // the user pages on
    await new Promise((r) => setTimeout(r, 400));
    expect(vp.index).toBe(8);
    expect(vp.jumps).toBe(1);
  });

  it("leaves out the unaccepted preview of OHIF's AI labelmap tools (segment index 255) when reading a segmentation", async () => {
    const { win, segImages } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const id = await bridge.writeLabelmap({
      labels: new Uint8Array(12),
      dims: [3, 2, 2],
      name: 'ai',
      segments: [{ index: 1, label: 'Lesion' }],
    });
    // cornerstone's LabelmapBaseTool paints its preview with index 255 until accepted.
    segImages[`${id}:img:0`]!.set([1, 255, 255, 0, 0, 1]);
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels.slice(0, 6))).toEqual([1, 0, 0, 0, 0, 1]);
    expect(back.segments).toEqual([{ index: 1, label: 'Lesion' }]);
  });

  it('keeps label 255 when it is a real segment of the segmentation', async () => {
    const { win, segImages } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const id = await bridge.writeLabelmap({
      labels: new Uint8Array(12),
      dims: [3, 2, 2],
      name: 'imported',
      segments: [{ index: 255, label: 'Mask' }],
    });
    segImages[`${id}:img:0`]!.set([255, 0, 0, 0, 0, 255]);
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels.slice(0, 6))).toEqual([255, 0, 0, 0, 0, 255]);
  });
});

/* ---------------- Slices, plane writes and scratch layers (#125) ---------------- */

describe('OhifBridge: slices, plane writes and removing a segmentation', () => {
  const GRID: [number, number, number] = [4, 4, 3];
  /** Rows 1 and 2 of a 4 × 4 plane. */
  const MASK = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0];

  /**
   * A viewport of the fake viewer that can be moved and that announces a new
   * image the way cornerstone does: an event on its element, caught by
   * listeners on the viewer window while it travels down (capture).
   */
  function movableViewport(win: OhifWindowLike, n: number, opts: { type?: string; camera?: () => { viewPlaneNormal: number[]; focalPoint: number[] }; moves?: boolean } = {}) {
    const state = { index: 0, jumps: [] as number[] };
    const listeners = new Map<string, Set<(e: Event) => void>>();
    win.addEventListener = (type, listener) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    win.removeEventListener = (type, listener) => void listeners.get(type)?.delete(listener);
    const ids = Array.from({ length: n }, (_, k) => `img:${k}`);
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = () => ({
      element: {} as HTMLElement,
      ...(opts.type ? { type: opts.type } : {}),
      ...(opts.camera ? { getCamera: opts.camera } : {}),
      getCurrentImageId: () => ids[state.index],
      getCurrentImageIdIndex: () => state.index,
      getImageIds: () => ids,
      setImageIdIndex: (k: number) => void (state.index = k),
    });
    (win.cornerstone as unknown as { utilities: unknown }).utilities = {
      jumpToSlice: async (_el: unknown, o: { imageIndex: number }) => {
        state.jumps.push(o.imageIndex);
        if (opts.moves !== false) state.index = o.imageIndex;
      },
    };
    /** What cornerstone dispatches when a viewport shows another image (or draws the same one again). */
    const announce = (type: 'CORNERSTONE_STACK_NEW_IMAGE' | 'CORNERSTONE_VOLUME_NEW_IMAGE', viewportId = 'vp1') => {
      for (const cb of listeners.get(type) ?? []) cb({ detail: { viewportId } } as unknown as Event);
    };
    return { state, announce, listenerCount: () => [...listeners.values()].reduce((sum, x) => sum + x.size, 0) };
  }

  it('goes to a slice of the active viewport and says when the request was out of range', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const { state } = movableViewport(win, 56);
    expect(await bridge.goToSlice(40)).toEqual({ index: 40, axis: 2, clamped: false, viewportId: 'vp1' });
    expect(bridge.getCurrentSliceIndex()).toBe(40);
    expect(await bridge.goToSlice(99)).toEqual({ index: 55, axis: 2, clamped: true, viewportId: 'vp1' });
    expect(bridge.getCurrentSliceIndex()).toBe(55);
    expect(await bridge.goToSlice(-3)).toEqual({ index: 0, axis: 2, clamped: true, viewportId: 'vp1' });
    expect(state.index).toBe(0);
    // A fraction goes to the nearest slice; that is not "out of range".
    expect(await bridge.goToSlice(6.6)).toEqual({ index: 7, axis: 2, clamped: false, viewportId: 'vp1' });
  });

  it('stays on a slice somebody asked for right after an open, even the first one', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const { state } = movableViewport(win, 10);
    // An open puts the viewport on the middle slice and, for a moment, back on it when the viewer resets to slice 1.
    await bridge.jumpToMiddleSlice();
    expect(state.index).toBe(5);
    await bridge.goToSlice(0);
    await new Promise((r) => setTimeout(r, 400));
    expect(state.index).toBe(0);
    expect(state.jumps).toEqual([5, 0]);
  });

  it('says in plain words why it cannot go to a slice', async () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    // The base fake viewport has no element: nothing is drawn.
    await expect(bridge.goToSlice(1)).rejects.toThrow('No image is shown in the viewer');
    movableViewport(win, 56);
    await expect(bridge.goToSlice(Number.NaN)).rejects.toThrow('not a number');
    // A viewport that does not follow (it is being replaced).
    movableViewport(win, 56, { moves: false });
    bridge.goToSliceWaitMs = 200;
    await expect(bridge.goToSlice(9)).rejects.toThrow('The viewer did not move to slice 10');
  });

  it('counts slices in the series grid on a volume viewport, whichever way the viewport numbers them', async () => {
    const { win } = fakeOhif(GRID);
    const { bridge } = bridgeWith(win);
    // A coronal view looking along -y: the viewport numbers its slices against the voxel rows.
    const view = { j: 3 };
    const { state } = movableViewport(win, 3, {
      type: 'orthographic',
      camera: () => ({ viewPlaneNormal: [0, -1, 0], focalPoint: [1.5, view.j, 8] }),
    });
    const follow = () => (view.j = 3 - state.index);
    const jump = (win.cornerstone!.utilities as { jumpToSlice(el: unknown, o: { imageIndex: number }): Promise<void> }).jumpToSlice;
    win.cornerstone!.utilities!.jumpToSlice = async (el, o) => {
      await jump(el, o);
      follow();
    };
    expect(await bridge.goToSlice(1)).toEqual({ index: 1, axis: 1, clamped: false, viewportId: 'vp1' });
    // Row 1 of 4 is the viewport's slice 2.
    expect(state.jumps).toEqual([2]);
    expect(await bridge.getViewPlane()).toMatchObject({ axis: 1, index: 1 });
    expect(await bridge.goToSlice(7)).toEqual({ index: 3, axis: 1, clamped: true, viewportId: 'vp1' });
    expect(state.jumps).toEqual([2, 0]);
    // An oblique view has no slice number.
    movableViewport(win, 3, { type: 'orthographic', camera: () => ({ viewPlaneNormal: [0.6, 0, 0.8], focalPoint: [1, 1, 8] }) });
    await expect(bridge.goToSlice(1)).rejects.toThrow(/oblique/);
  });

  it('reports a slice change once, and not when the same slice is drawn again', () => {
    const { win } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const { state, announce, listenerCount } = movableViewport(win, 56);
    const seen: unknown[] = [];
    const off = bridge.subscribe((e) => {
      if (e.type === 'slice-changed') seen.push(e);
    });
    // Drawn again on the slice it was on when the caller subscribed: no event.
    announce('CORNERSTONE_STACK_NEW_IMAGE');
    expect(seen).toEqual([]);
    state.index = 12;
    announce('CORNERSTONE_STACK_NEW_IMAGE');
    expect(seen).toEqual([{ type: 'slice-changed', index: 12, axis: 2, viewportId: 'vp1' }]);
    // More renders of slice 12, and a new image in a viewport that is not the active one.
    announce('CORNERSTONE_STACK_NEW_IMAGE');
    announce('CORNERSTONE_VOLUME_NEW_IMAGE');
    state.index = 13;
    announce('CORNERSTONE_STACK_NEW_IMAGE', 'another-viewport');
    expect(seen).toHaveLength(1);
    announce('CORNERSTONE_STACK_NEW_IMAGE');
    expect(seen).toEqual([
      { type: 'slice-changed', index: 12, axis: 2, viewportId: 'vp1' },
      { type: 'slice-changed', index: 13, axis: 2, viewportId: 'vp1' },
    ]);
    off();
    expect(listenerCount()).toBe(0);
    state.index = 20;
    announce('CORNERSTONE_STACK_NEW_IMAGE');
    expect(seen).toHaveLength(2);
  });

  it('reports the slice of the viewport that becomes active, and the axis of a volume view', () => {
    const { win, emit } = fakeOhif(GRID);
    const { bridge } = bridgeWith(win);
    const { state } = movableViewport(win, 3);
    const seen: unknown[] = [];
    bridge.subscribe((e) => {
      if (e.type === 'slice-changed') seen.push(e);
    });
    // The person clicks into a sagittal viewport that shows column 2.
    movableViewport(win, 4, { type: 'orthographic', camera: () => ({ viewPlaneNormal: [1, 0, 0], focalPoint: [2, 1.5, 8] }) });
    emit('ACTIVE_VIEWPORT_ID_CHANGED');
    expect(seen).toEqual([{ type: 'slice-changed', index: 2, axis: 0, viewportId: 'vp1' }]);
    // Activating it again changes nothing.
    emit('ACTIVE_VIEWPORT_ID_CHANGED');
    expect(seen).toHaveLength(1);
    expect(state.index).toBe(0);
  });

  /** A hand-made segmentation on the 4 × 4 × 3 series: label 1 top left and label 2 top right of slice 1, more on slices 0 and 2. */
  async function gridSegmentation(algorithm?: { name: string; version: string }) {
    const fake = fakeOhif(GRID);
    const { bridge } = bridgeWith(fake.win);
    const labels = new Uint8Array(48);
    labels.set([2, 2, 2, 2], 0);
    labels.set([1, 1, 2, 2, 1, 1, 2, 2], 16);
    labels.set([1, 1, 1, 1], 44);
    const id = await bridge.writeLabelmap({
      labels,
      dims: GRID,
      name: 'Organs',
      segments: [
        { index: 1, label: 'Liver' },
        { index: 2, label: 'Spleen' },
      ],
      ...(algorithm ? { algorithm } : {}),
    });
    fake.calls.length = 0;
    return { ...fake, bridge, id, labels };
  }

  it('fill-empty-and-same fills the label on one plane; other labels and planes stay byte-identical', async () => {
    const { bridge, id, labels, calls } = await gridSegmentation();
    const events: string[] = [];
    bridge.subscribe((e) => events.push(e.type));
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'fill-empty-and-same' });
    expect(out).toEqual({ segmentationId: id, changedVoxels: 4, addedSegment: false, token: expect.any(String), undoable: false });
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels.slice(16, 32))).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0]);
    expect(Array.from(back.labels.slice(0, 16))).toEqual(Array.from(labels.slice(0, 16)));
    expect(Array.from(back.labels.slice(32))).toEqual(Array.from(labels.slice(32)));
    // The viewer is told to repaint, and listeners hear of the change once.
    expect(calls).toEqual([`modified:${id}`]);
    expect(events).toEqual(['segmentations-changed']);
    expect(bridge.listSegmentations().map((x) => x.segmentationId)).toEqual([id]);
  });

  it('replace makes the label on the plane exactly the mask; other planes stay byte-identical', async () => {
    const { bridge, id, labels } = await gridSegmentation();
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace' });
    expect(out.changedVoxels).toBe(8);
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels.slice(16, 32))).toEqual([0, 0, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
    expect(Array.from(back.labels.slice(0, 16))).toEqual(Array.from(labels.slice(0, 16)));
    expect(Array.from(back.labels.slice(32))).toEqual(Array.from(labels.slice(32)));
  });

  it('writes a sagittal plane across the slices', async () => {
    const { bridge, id, labels } = await gridSegmentation();
    // Column 0 of every slice: 4 rows wide, 3 slices high.
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 2, plane: { axis: 0, index: 0 }, mask: new Uint8Array(12).fill(1), mode: 'replace' });
    const back = await bridge.readSegmentation(id);
    const expected = Uint8Array.from(labels);
    for (let k = 0; k < 3; k++) for (let j = 0; j < 4; j++) expected[k * 16 + j * 4] = 2;
    expect(Array.from(back.labels)).toEqual(Array.from(expected));
  });

  it('a write that changes nothing tells nobody', async () => {
    const { bridge, id, calls } = await gridSegmentation();
    const events: string[] = [];
    bridge.subscribe((e) => events.push(e.type));
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: new Uint8Array(16), mode: 'fill-empty-and-same' });
    expect(out.changedVoxels).toBe(0);
    expect(calls).toEqual([]);
    expect(events).toEqual([]);
  });

  it('adds the segment with its name and colour when the label value is new, in the same segmentation', async () => {
    const { bridge, id, calls, win } = await gridSegmentation();
    const events: string[] = [];
    bridge.subscribe((e) => events.push(e.type));
    const out = await bridge.writePlaneIntoSegmentation({
      segmentationId: id,
      segmentValue: 7,
      plane: { axis: 2, index: 2 },
      mask: MASK,
      mode: 'fill-empty-and-same',
      segment: { label: 'Lesion', color: '#00ff80', labelListId: 'list-1', labelValue: 3 },
    });
    expect(out).toEqual({ segmentationId: id, changedVoxels: 8, addedSegment: true, token: expect.any(String), undoable: false });
    expect(bridge.listSegmentations()).toEqual([
      {
        segmentationId: id,
        label: 'Organs',
        segments: [
          { index: 1, label: 'Liver' },
          { index: 2, label: 'Spleen' },
          { index: 7, label: 'Lesion' },
        ],
        displaySetInstanceUID: 'DS1',
      },
    ]);
    expect(calls).toContain(`addSegment:${id}:7:Lesion:0,255,128,255`);
    // The segment the person was painting with is still the active one.
    expect(win.services!.segmentationService.getSegmentation(id)!.segments['1']).toMatchObject({ active: true });
    expect(win.services!.segmentationService.getSegmentation(id)!.segments['7']).not.toHaveProperty('active');
    expect(bridge.segmentLabelRefs(id).get(7)).toEqual({ labelListId: 'list-1', labelValue: 3 });
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels.slice(32))).toEqual([0, 0, 0, 0, 7, 7, 7, 7, 7, 7, 7, 7, 1, 1, 1, 1]);
    // One event for the whole change, however many the viewer sent.
    expect(events).toEqual(['segmentations-changed']);
    // Without a name the viewer's own naming is used.
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 9, plane: { axis: 2, index: 0 }, mask: MASK, mode: 'replace' });
    expect(bridge.listSegmentations()[0]!.segments.at(-1)).toEqual({ index: 9, label: 'Segment 9' });
  });

  it('refuses a stale segmentation id, a bad label value or a wrong mask in plain words, and writes nothing', async () => {
    const { bridge, id, labels, calls } = await gridSegmentation();
    const write = (over: Record<string, unknown>) =>
      bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace', ...over } as Parameters<typeof bridge.writePlaneIntoSegmentation>[0]);
    // An id from before the viewer restarted.
    await expect(write({ segmentationId: 'seg-from-before' })).rejects.toThrow('The viewer no longer has this segmentation (it was removed, or the study was opened again).');
    await expect(write({ segmentValue: 0 })).rejects.toThrow(/whole number from 1/);
    await expect(write({ segmentValue: 1.5 })).rejects.toThrow(/whole number from 1/);
    await expect(write({ segmentValue: 300 })).rejects.toThrow(/up to 255/);
    await expect(write({ mode: 'overwrite' })).rejects.toThrow(/mode/);
    await expect(write({ mask: [1, 1] })).rejects.toThrow(/Mask is 2 pixels/);
    await expect(write({ plane: { axis: 2, index: 3 } })).rejects.toThrow(/outside the volume/);
    // A new label value with a bad mask: the segment is not added either.
    await expect(write({ segmentValue: 5, mask: [1] })).rejects.toThrow(/Mask is 1 pixels/);
    expect(bridge.listSegmentations()[0]!.segments.map((x) => x.index)).toEqual([1, 2]);
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(labels));
    expect(calls).toEqual([]);
  });

  it('removes a segmentation: gone from the list, one event, its images freed; an unknown id is a quiet false', async () => {
    const { bridge, id, calls, freed } = await gridSegmentation({ name: 'OrganNet', version: '1' });
    const events: string[] = [];
    bridge.subscribe((e) => events.push(e.type));
    // A person's segmentation (here a model result) is removed only when the caller says so.
    expect(() => bridge.removeSegmentation(id)).toThrow("not a tool's working layer; nothing was removed");
    expect(bridge.listSegmentations()).toHaveLength(1);
    expect(events).toEqual([]);
    expect(bridge.removeSegmentation(id, { onlyScratch: false })).toBe(true);
    expect(bridge.listSegmentations()).toEqual([]);
    // The viewer announces a removal twice; listeners hear of it once.
    expect(events).toEqual(['segmentations-changed']);
    expect(calls).toEqual([`remove:${id}`]);
    expect(freed).toEqual([`${id}:img:0`, `${id}:img:1`, `${id}:img:2`]);
    // Already gone (or an id from before the viewer restarted).
    expect(bridge.removeSegmentation(id, { onlyScratch: false })).toBe(false);
    expect(bridge.removeSegmentation(id)).toBe(false);
    expect(events).toHaveLength(1);
    await expect(bridge.segmentOrigins(id)).rejects.toThrow('Segmentation not found');
  });

  it('keeps a scratch segmentation out of the list, the export and reads, but lets its tool read, write and remove it', async () => {
    const { win, calls } = fakeOhif();
    const { bridge } = bridgeWith(win);
    const seen: string[] = [];
    // The app's list is rebuilt when the viewer announces a new segmentation: by then the layer must already be marked.
    const create = win.services!.segmentationService.createLabelmapForDisplaySet;
    win.services!.segmentationService.createLabelmapForDisplaySet = async (d, opts) => {
      const id = await create(d, opts);
      seen.push(bridge.listSegmentations().some((x) => x.segmentationId === id) ? 'listed' : 'not listed');
      return id;
    };
    const id = await bridge.writeLabelmap({ labels: new Uint8Array(12), dims: [3, 2, 2], name: 'Preview', segments: [{ index: 1, label: 'Preview' }], scratch: true });
    const kept = await bridge.writeLabelmap({ labels: new Uint8Array(12), dims: [3, 2, 2], name: 'Mine', segments: [{ index: 1, label: 'Liver' }] });
    expect(seen[0]).toBe('not listed');
    expect(bridge.isScratch(id)).toBe(true);
    expect(bridge.isScratch(kept)).toBe(false);
    expect(bridge.listSegmentations().map((x) => x.segmentationId)).toEqual([kept]);
    expect(bridge.listSegmentations({ includeScratch: true }).map((x) => [x.segmentationId, x.scratch])).toEqual([
      [id, true],
      [kept, undefined],
    ]);
    // Every bridge on the same viewer document agrees.
    expect(bridgeWith(win).bridge.listSegmentations().map((x) => x.segmentationId)).toEqual([kept]);
    await expect(bridge.readSegmentation(id)).rejects.toThrow("This is a tool's working layer");
    await expect(bridge.dicomSegBytes(id)).rejects.toThrow("This is a tool's working layer");
    // Its tool writes and reads it by plane; such writes are not on the undo history.
    const history = withHistory(win);
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 0 }, mask: [1, 0, 0, 0, 0, 1], mode: 'replace' });
    expect(out).toMatchObject({ changedVoxels: 2, undoable: false });
    expect(history).toEqual([]);
    expect(Array.from(bridge.readSegmentationPlane({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 0 } }))).toEqual([1, 0, 0, 0, 0, 1]);
    // The default remove takes only a scratch layer.
    calls.length = 0;
    expect(() => bridge.removeSegmentation(kept)).toThrow('nothing was removed');
    expect(calls).toEqual([]);
    expect(bridge.removeSegmentation(id)).toBe(true);
    expect(bridge.isScratch(id)).toBe(false);
    expect(bridge.listSegmentations({ includeScratch: true }).map((x) => x.segmentationId)).toEqual([kept]);
  });

  it("a new segment a tool fills is the tool's; a person's stroke in it makes it edited, and stays so after more tool writes", async () => {
    const { bridge, id, segImages, emit } = await gridSegmentation();
    const sam = { name: 'SAM 2.1 Tiny', version: '2.1' };
    const samType = { ...sam, type: 'SEMIAUTOMATIC' as const };
    const write = (index: number, more: Record<string, unknown> = {}) =>
      bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 3, plane: { axis: 2, index }, mask: MASK, mode: 'fill-empty-and-same', origin: 'semiautomatic', algorithm: sam, segment: { label: 'Lesion' }, ...more });
    await write(2);
    let origins = await bridge.segmentOrigins(id);
    expect(origins.get(3)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: samType });
    // Segments 1 and 2 were drawn by hand and the tool did not touch them: the viewer's MANUAL stands.
    expect(origins.has(1)).toBe(false);
    expect(origins.has(2)).toBe(false);
    // The person paints one more lesion voxel; the viewer announces it.
    segImages[`${id}:img:2`]![0] = 3;
    emit('SEGMENTATION_DATA_MODIFIED', { segmentationId: id });
    origins = await bridge.segmentOrigins(id);
    expect(origins.get(3)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: samType, edited: true });
    // Another tool write does not wash the person's voxel out of the record.
    await write(0);
    expect((await bridge.segmentOrigins(id)).get(3)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: samType, edited: true });
  });

  it('a tool writing into a hand-drawn segment never makes it AUTOMATIC or untouched', async () => {
    const { bridge, id } = await gridSegmentation();
    const sam = { name: 'SAM 2.1 Tiny', version: '2.1' };
    // Automatic, even: the liver already holds the person's voxels.
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'fill-empty-and-same', origin: 'automatic', algorithm: sam });
    expect((await bridge.segmentOrigins(id)).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: { ...sam, type: 'AUTOMATIC' }, edited: true });
  });

  /** The viewer's undo history (cornerstone's DefaultHistoryMemo) on the fake viewer. */
  function withHistory(win: OhifWindowLike) {
    const history: HistoryMemoItem[] = [];
    (win.cornerstone as unknown as { utilities: unknown }).utilities = { HistoryMemo: { DefaultHistoryMemo: { push: (m: HistoryMemoItem) => history.push(m) } } };
    return history;
  }

  it('refuses a plane that is not a whole plane of the grid, or a mask that is not 0 and 1, before anything happens', async () => {
    const { bridge, id, labels, calls } = await gridSegmentation();
    const history = withHistory(bridge['getWindow']()!);
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => events.push(e));
    const write = (over: Record<string, unknown>) =>
      bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 5, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace', segment: { label: 'New' }, ...over } as Parameters<typeof bridge.writePlaneIntoSegmentation>[0]);
    await expect(write({ plane: { axis: 2, index: 1.5 } })).rejects.toThrow('The plane index must be a whole number, not 1.5');
    await expect(write({ plane: { axis: 2, index: Number.NaN } })).rejects.toThrow('whole number, not NaN');
    await expect(write({ plane: { axis: 3, index: 0 } })).rejects.toThrow("The plane's axis must be 0, 1 or 2");
    await expect(write({ plane: { axis: 2, index: -1 } })).rejects.toThrow('Plane -1 is outside the volume (0 to 2 along this axis)');
    await expect(write({ plane: undefined })).rejects.toThrow('No plane was given');
    await expect(write({ mask: undefined })).rejects.toThrow('The mask must be a list of numbers');
    await expect(write({ mask: 'x'.repeat(16) })).rejects.toThrow('The mask must be a list of numbers');
    await expect(write({ mask: MASK.map((v) => v * 255) })).rejects.toThrow('The mask holds 255 at pixel 4; only 0 (outside) and 1 (inside) are allowed');
    await expect(write({ mask: MASK.map((v) => v * 0.5) })).rejects.toThrow('holds 0.5');
    await expect(write({ origin: 'manual' })).rejects.toThrow('Unknown origin "manual"');
    // In a batch, a bad plane anywhere stops the whole call, and says which one.
    await expect(
      bridge.writePlanesIntoSegmentation({ segmentationId: id, segmentValue: 5, mode: 'replace', planes: [{ plane: { axis: 2, index: 0 }, mask: MASK }, { plane: { axis: 0, index: 9 }, mask: new Uint8Array(12) }] })
    ).rejects.toThrow('Plane 2 of 2: Plane 9 is outside the volume');
    await expect(bridge.writePlanesIntoSegmentation({ segmentationId: id, segmentValue: 5, mode: 'replace', planes: [] })).rejects.toThrow('No planes to write');
    // No segment 5 was added, no voxel changed, nothing repainted, nobody told, nothing to undo.
    expect(bridge.listSegmentations()[0]!.segments.map((x) => x.index)).toEqual([1, 2]);
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(labels));
    expect(calls).toEqual([]);
    expect(events).toEqual([]);
    expect(history).toEqual([]);
  });

  it('refuses a segment OHIF keeps in a labelmap of its own (it overlaps another one), for writes and reads', async () => {
    const { bridge, id, labels, win } = await gridSegmentation();
    const lm = win.services!.segmentationService.getSegmentation(id)!.representationData.Labelmap!;
    Object.assign(lm, { primaryLabelmapId: 'primary', segmentBindings: { 1: { labelmapId: 'primary', labelValue: 1 }, 2: { labelmapId: 'second', labelValue: 1 } } });
    const plane = { axis: 2, index: 1 } as const;
    await expect(bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 2, plane, mask: MASK, mode: 'replace' })).rejects.toThrow('This segment overlaps another one and is stored apart');
    expect(() => bridge.readSegmentationPlane({ segmentationId: id, segmentValue: 2, plane })).toThrow('stored apart');
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(labels));
    // A segment in the primary labelmap is written as before.
    expect((await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane, mask: MASK, mode: 'fill-empty-and-same' })).changedVoxels).toBe(4);
  });

  it('puts each write on the viewer undo history as one step that takes back exactly its voxels, and makes them again', async () => {
    const { bridge, id, labels, calls, segImages, win } = await gridSegmentation();
    const history = withHistory(win);
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace' });
    expect(out.undoable).toBe(true);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ id: `tamias-plane-write-${out.token}`, operationType: 'labelmap', segmentationId: id });
    const written = Array.from((await bridge.readSegmentation(id)).labels);
    // The person paints a voxel elsewhere after the write: undo of the write leaves it.
    segImages[`${id}:img:2`]![0] = 2;
    const expectBefore = Array.from(labels);
    expectBefore[32] = 2;
    const expectAfter = [...written];
    expectAfter[32] = 2;
    calls.length = 0;
    history[0]!.restoreMemo(true);
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(expectBefore);
    expect(calls).toEqual([`modified:${id}`]);
    history[0]!.restoreMemo(false);
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(expectAfter);
    history[0]!.restoreMemo(true);
    history[0]!.restoreMemo(true); // undo twice does not take back more
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(expectBefore);
    // Gone since: undo does nothing and does not throw.
    bridge.removeSegmentation(id, { onlyScratch: false });
    expect(() => history[0]!.restoreMemo(false)).not.toThrow();
  });

  it('writes several planes as one change: one repaint, one event, one undo step', async () => {
    const { bridge, id, labels, calls, win } = await gridSegmentation();
    const history = withHistory(win);
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => events.push(e));
    const sagittal = new Uint8Array(12).fill(1);
    const out = await bridge.writePlanesIntoSegmentation({
      segmentationId: id,
      segmentValue: 3,
      mode: 'replace',
      segment: { label: 'Lesion' },
      token: 'batch-1',
      planes: [
        { plane: { axis: 2, index: 0 }, mask: MASK },
        { plane: { axis: 2, index: 2 }, mask: MASK },
        // Crosses both: column 0 of every slice.
        { plane: { axis: 0, index: 0 }, mask: sagittal },
      ],
    });
    // Hand count: 8 + 8 on the two axial planes; the sagittal plane adds 3 on slice 0 (rows 0 and 3 were 2, 0),
    // 4 on slice 1 and 3 on slice 2, and finds rows 1 and 2 of slices 0 and 2 already 3.
    expect(out.perPlane).toEqual([8, 8, 2 + 4 + 2]);
    const expected = Uint8Array.from(labels);
    for (const k of [0, 2]) for (let i = 4; i < 12; i++) expected[k * 16 + i] = 3;
    for (let k = 0; k < 3; k++) for (let j = 0; j < 4; j++) expected[k * 16 + j * 4] = 3;
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(expected));
    expect(out.changedVoxels).toBe(Array.from(expected).filter((v, i) => v !== labels[i]).length);
    expect(out).toMatchObject({ addedSegment: true, token: 'batch-1', undoable: true });
    expect(calls.filter((c) => c.startsWith('modified:'))).toEqual([`modified:${id}`]);
    expect(events).toEqual([{ type: 'segmentations-changed', source: 'bridge', token: 'batch-1', segmentationId: id }]);
    expect(history).toHaveLength(1);
    history[0]!.restoreMemo(true);
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(labels));
    history[0]!.restoreMemo(false);
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(expected));
  });

  it('reads one plane back as the mask that wrote it, on all three axes', async () => {
    const { bridge, id } = await gridSegmentation();
    const cases = [
      { plane: { axis: 2, index: 1 } as const, size: 16 },
      { plane: { axis: 1, index: 2 } as const, size: 12 },
      { plane: { axis: 0, index: 3 } as const, size: 12 },
    ];
    for (const { plane, size } of cases) {
      // A mask with no symmetry, so a flipped or transposed read would not match.
      const mask = Uint8Array.from({ length: size }, (_, i) => ((i * 7) % 5 < 2 ? 1 : 0));
      await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 4, plane, mask, mode: 'replace' });
      expect(Array.from(bridge.readSegmentationPlane({ segmentationId: id, segmentValue: 4, plane }))).toEqual(Array.from(mask));
    }
    // Without a value: the label values of the plane (slice 0 as gridSegmentation drew it, then the writes above).
    const all = bridge.readSegmentationPlane({ segmentationId: id, plane: { axis: 2, index: 0 } });
    expect(all).toBeInstanceOf(Uint8Array);
    expect(all).toHaveLength(16);
    expect(() => bridge.readSegmentationPlane({ segmentationId: 'gone', plane: { axis: 2, index: 0 } })).toThrow('The viewer no longer has this segmentation');
    expect(() => bridge.readSegmentationPlane({ segmentationId: id, plane: { axis: 2, index: 3 } })).toThrow('outside the volume');
    expect(() => bridge.readSegmentationPlane({ segmentationId: id, segmentValue: 0, plane: { axis: 2, index: 0 } })).toThrow('whole number from 1');
  });

  it('says who made a segmentation change: the bridge once with its token, the viewer for a person, never the late statistics echo', async () => {
    const { bridge, id, emit, win } = await gridSegmentation();
    const events: BridgeEvent[] = [];
    let originsOnEvent: Promise<Map<number, unknown>> | undefined;
    bridge.subscribe((e) => {
      if (e.type !== 'segmentations-changed') return;
      events.push(e);
      // A listener that asks for the origin on the event already gets the tool's.
      if (e.source === 'bridge') originsOnEvent = bridge.segmentOrigins(id);
    });
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 3, plane: { axis: 2, index: 2 }, mask: MASK, mode: 'replace', origin: 'semiautomatic', token: 't1', segment: { label: 'Lesion' } });
    expect(events).toEqual([{ type: 'segmentations-changed', source: 'bridge', token: 't1', segmentationId: id }]);
    expect(out.token).toBe('t1');
    expect((await originsOnEvent!).get(3)).toMatchObject({ type: 'SEMIAUTOMATIC' });
    // OHIF's new statistics of the segments, seconds later: the same change, not told again.
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toHaveLength(1);
    // The person renames a segment meanwhile: that is news.
    win.services!.segmentationService.getSegmentation(id)!.segments['3']!.label = 'Tumour';
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events.at(-1)).toEqual({ type: 'segmentations-changed', source: 'viewer', segmentationId: id });
    // A brush stroke right after the write, and the statistics that follow it, are passed on.
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 3, plane: { axis: 2, index: 0 }, mask: MASK, mode: 'replace' });
    const n = events.length;
    emit('SEGMENTATION_DATA_MODIFIED', { segmentationId: id });
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events.slice(n)).toEqual([
      { type: 'segmentations-changed', source: 'viewer', segmentationId: id },
      { type: 'segmentations-changed', source: 'viewer', segmentationId: id },
    ]);
    // An echo for another segmentation is not held back.
    emit('SEGMENTATION_MODIFIED', { segmentationId: 'other' });
    expect(events.at(-1)).toEqual({ type: 'segmentations-changed', source: 'viewer', segmentationId: 'other' });
  });

  it('holds the statistics echo back only for a while', async () => {
    const { bridge, id, emit } = await gridSegmentation();
    vi.useFakeTimers({ toFake: ['Date'] });
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => e.type === 'segmentations-changed' && events.push(e));
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace' });
    vi.setSystemTime(Date.now() + 9_000);
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2_000);
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toHaveLength(2);
  });

  it('a slice call right after the active viewport changed is about the new one; a viewport id is used as given', async () => {
    const { win, emit } = fakeOhif(GRID);
    const { bridge } = bridgeWith(win);
    win.addEventListener = () => undefined;
    win.removeEventListener = () => undefined;
    // An axial stack (vp1) and a sagittal volume view (vp2) of the series.
    const index: Record<string, number> = { vp1: 0, vp2: 0 };
    const elements: Record<string, HTMLElement> = { vp1: {} as HTMLElement, vp2: {} as HTMLElement };
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = (vid: string) =>
      vid === 'vp1'
        ? { element: elements.vp1, getCurrentImageId: () => `img:${index.vp1}`, getCurrentImageIdIndex: () => index.vp1!, getImageIds: () => ['img:0', 'img:1', 'img:2'] }
        : vid === 'vp2'
          ? { element: elements.vp2, type: 'orthographic', getCamera: () => ({ viewPlaneNormal: [1, 0, 0], focalPoint: [index.vp2!, 1.5, 8] }), getCurrentImageIdIndex: () => index.vp2!, getImageIds: () => [] }
          : undefined;
    (win.cornerstone as unknown as { utilities: unknown }).utilities = {
      jumpToSlice: async (el: HTMLElement, o: { imageIndex: number }) => void (index[el === elements.vp1 ? 'vp1' : 'vp2'] = o.imageIndex),
    };
    let active = 'vp1';
    win.services!.viewportGridService.getActiveViewportId = () => active;
    // As OHIF: the grid state changes a moment later, the announcement is queued on a timer.
    const setActive = (vid: string) => {
      setTimeout(() => emit('ACTIVE_VIEWPORT_ID_CHANGED', { viewportId: vid }), 0);
      setTimeout(() => (active = vid), 30);
    };
    await bridge.getSliceInfo(); // the bridge is following the grid
    setActive('vp2');
    expect(await bridge.goToSlice(2)).toEqual({ index: 2, axis: 0, clamped: false, viewportId: 'vp2' });
    expect(index).toEqual({ vp1: 0, vp2: 2 });
    // Named: no waiting on the grid, and the other viewport is left alone.
    expect(await bridge.goToSlice(1, { viewportId: 'vp1' })).toEqual({ index: 1, axis: 2, clamped: false, viewportId: 'vp1' });
    expect(index).toEqual({ vp1: 1, vp2: 2 });
    expect(await bridge.getSliceInfo({ viewportId: 'vp2' })).toMatchObject({ viewportId: 'vp2', axis: 0, orientation: 'sagittal', index: 2, count: 4 });
    await expect(bridge.goToSlice(1, { viewportId: 'vp9' })).rejects.toThrow('The viewer has no viewport "vp9"');
  });

  it('follows the active viewport of a new viewer document after the frame reloads (#220)', async () => {
    const { win } = fakeOhif(GRID);
    const { bridge } = bridgeWith(win);
    win.addEventListener = () => undefined;
    win.removeEventListener = () => undefined;
    const elements: Record<string, HTMLElement> = { vp1: {} as HTMLElement, vp2: {} as HTMLElement };
    const index: Record<string, number> = { vp1: 0, vp2: 0 };
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = (vid: string) =>
      vid === 'vp1' || vid === 'vp2'
        ? { element: elements[vid]!, getCurrentImageId: () => `img:${index[vid]}`, getCurrentImageIdIndex: () => index[vid]!, getImageIds: () => ['img:0', 'img:1', 'img:2'] }
        : undefined;
    (win.cornerstone as unknown as { utilities: unknown }).utilities = {
      jumpToSlice: async (el: HTMLElement, o: { imageIndex: number }) => void (index[el === elements.vp1 ? 'vp1' : 'vp2'] = o.imageIndex),
    };
    await bridge.getSliceInfo(); // following the first document's grid
    // The frame reloads: same window, new services (OHIF's viewport grid among them).
    const announce = new Set<(p?: unknown) => void>();
    let active = 'vp1';
    const old = win.services!.viewportGridService;
    win.services!.viewportGridService = {
      ...old,
      EVENTS: { ACTIVE_VIEWPORT_ID_CHANGED: 'evt:new:ACTIVE_VIEWPORT_ID_CHANGED' },
      subscribe: (_ev: string, cb: (p?: unknown) => void) => {
        announce.add(cb);
        return { unsubscribe: () => void announce.delete(cb) };
      },
      getActiveViewportId: () => active,
    };
    const setActive = (vid: string) => {
      setTimeout(() => announce.forEach((cb) => cb({ viewportId: vid })), 0);
      setTimeout(() => (active = vid), 30);
    };
    await bridge.getSliceInfo();
    expect(announce.size).toBe(1);
    setActive('vp2');
    expect(await bridge.goToSlice(2)).toMatchObject({ index: 2, viewportId: 'vp2' });
    expect(index).toEqual({ vp1: 0, vp2: 2 });
  });

  it('does not wait on what the previous viewer document announced as active (#228 review)', async () => {
    const { win, emit } = fakeOhif(GRID);
    const { bridge } = bridgeWith(win);
    win.addEventListener = () => undefined;
    win.removeEventListener = () => undefined;
    const elements: Record<string, HTMLElement> = { vp1: {} as HTMLElement, vp2: {} as HTMLElement };
    const index: Record<string, number> = { vp1: 0, vp2: 0 };
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = (vid: string) =>
      vid === 'vp1' || vid === 'vp2'
        ? { element: elements[vid]!, getCurrentImageId: () => `img:${index[vid]}`, getCurrentImageIdIndex: () => index[vid]!, getImageIds: () => ['img:0', 'img:1', 'img:2'] }
        : undefined;
    (win.cornerstone as unknown as { utilities: unknown }).utilities = {
      jumpToSlice: async (el: HTMLElement, o: { imageIndex: number }) => void (index[el === elements.vp1 ? 'vp1' : 'vp2'] = o.imageIndex),
    };
    await bridge.getSliceInfo(); // following the first document's grid
    // The old document announces vp2, then the frame reloads before it is applied.
    emit('ACTIVE_VIEWPORT_ID_CHANGED', { viewportId: 'vp2' });
    const old = win.services!.viewportGridService;
    win.services!.viewportGridService = { ...old, subscribe: () => ({ unsubscribe: () => undefined }), getActiveViewportId: () => 'vp1' };
    const t0 = Date.now();
    expect(await bridge.goToSlice(1)).toMatchObject({ index: 1, viewportId: 'vp1' });
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('gives the number the reader sees: the overlay position and the Instance Number, also on a mirrored view', async () => {
    const { win } = fakeOhif(GRID);
    const { bridge } = bridgeWith(win);
    const meta = win.cornerstone!.metaData.get;
    // Instance Numbers that run against the image order, as on many scanners.
    win.cornerstone!.metaData.get = (type: string, id: string) => (type === 'generalImageModule' ? { instanceNumber: 30 - Number(id.split(':')[1]) } : meta(type, id));
    // Stack view of the axial images: position k + 1 of 3, and the image's own number.
    const { state } = movableViewport(win, 3);
    state.index = 1;
    expect(await bridge.getSliceInfo()).toEqual({
      viewportId: 'vp1',
      axis: 2,
      orientation: 'axial',
      index: 1,
      count: 3,
      reader: { position: 2, count: 3, instanceNumber: 29, text: 'I: 29 (2/3)' },
    });
    // With no viewport along the axis: as OHIF's three-plane view counts (coronal runs against the rows here).
    expect(bridge.readerSliceNumber({ axis: 1, index: 1 })).toEqual({ position: 3, count: 4, text: '3/4' });
    expect(bridge.readerSliceNumber({ axis: 0, index: 1 })).toEqual({ position: 2, count: 4, text: '2/4' });
    expect(bridge.readerSliceNumber({ axis: 2, index: 0 })).toMatchObject({ text: 'I: 30 (1/3)' });
    expect(bridge.readerSliceNumber({ axis: 2, index: 3 })).toBeNull();
    // A coronal view looking along +y counts with the rows: the shown viewport decides.
    movableViewport(win, 4, { type: 'orthographic', camera: () => ({ viewPlaneNormal: [0, 1, 0], focalPoint: [1.5, 1, 8] }) });
    expect(bridge.readerSliceNumber({ axis: 1, index: 1 })).toEqual({ position: 2, count: 4, text: '2/4' });
    expect((await bridge.getSliceInfo()).reader).toEqual({ position: 2, count: 4, text: '2/4' });
    // An axial volume view: OHIF's overlay takes the Instance Number from the volume's own image list at the
    // viewport's position, which here runs the other way round; the reader is shown that number.
    movableViewport(win, 3, { type: 'orthographic', camera: () => ({ viewPlaneNormal: [0, 0, -1], focalPoint: [1.5, 1.5, 10] }) });
    const get = win.services!.cornerstoneViewportService!.getCornerstoneViewport;
    win.services!.cornerstoneViewportService!.getCornerstoneViewport = (v: string) => ({ ...get(v)!, getImageIds: () => ['img:2', 'img:1', 'img:0'] });
    expect((await bridge.getSliceInfo()).reader).toEqual({ position: 1, count: 3, instanceNumber: 28, text: 'I: 28 (1/3)' });
  });

  it("puts back a segment it added when the viewer's late statistics drop it from the list, not one a person removed", async () => {
    const { bridge, id, calls, emit, win, segImages } = await gridSegmentation();
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 7, plane: { axis: 2, index: 2 }, mask: MASK, mode: 'fill-empty-and-same', segment: { label: 'Lesion', color: '#00ff80' }, token: 'w1' });
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => e.type === 'segmentations-changed' && events.push(e));
    calls.length = 0;
    const seg = win.services!.segmentationService.getSegmentation(id)!;
    // As OHIF 3.13.18: statistics worked out on a copy of the list taken before the write are written back.
    delete seg.segments['7'];
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(calls).toEqual([`addSegment:${id}:7:Lesion:0,255,128,255`, `active:${id}:1`]);
    expect(bridge.listSegmentations()[0]!.segments.map((x) => x.index)).toEqual([1, 2, 7]);
    expect(events).toEqual([{ type: 'segmentations-changed', source: 'bridge', token: out.token, segmentationId: id }]);
    // A person removes the segment: its voxels go with it, and it stays removed.
    calls.length = 0;
    delete seg.segments['7'];
    for (const k of Object.keys(segImages)) segImages[k]!.forEach((v, i, a) => v === 7 && (a[i] = 0));
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(calls).toEqual([]);
    expect(bridge.listSegmentations()[0]!.segments.map((x) => x.index)).toEqual([1, 2]);
  });

  it('a segment a person deletes stays deleted, also when the viewer leaves its voxels behind', async () => {
    const { bridge, id, calls, emit, win, segImages, state } = await gridSegmentation();
    // As OHIF 3.13.18 from the second deletion in a segmentation on: the voxels stay.
    state.keepVoxelsOnDelete = true;
    const svc = win.services!.segmentationService;
    const add = (value: number, index: number, label: string) =>
      bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: value, plane: { axis: 2, index }, mask: MASK, mode: 'fill-empty-and-same', segment: { label }, token: `w${value}` });
    await add(7, 2, 'Seven');
    await add(8, 0, 'Eight');
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => e.type === 'segmentations-changed' && events.push(e));
    calls.length = 0;
    // The person deletes both, one after the other, in OHIF's panel.
    svc.removeSegment!(id, 7);
    svc.removeSegment!(id, 8);
    // OHIF's late statistics, written back from a copy taken before: the list without them.
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(calls).toEqual([`removeSegment:${id}:7`, `removeSegment:${id}:8`]);
    expect(bridge.listSegmentations()[0]!.segments.map((x) => x.index)).toEqual([1, 2]);
    expect(events.every((e) => e.type === 'segmentations-changed' && e.source === 'viewer')).toBe(true);
    // The voxels the viewer left behind are still there ...
    expect(Array.from(segImages[`${id}:img:2`]!).filter((v) => v === 7)).toHaveLength(8);
    // ... and a later write that adds 7 again clears them first: the new segment is only what this write puts.
    const again = await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 7, plane: { axis: 2, index: 1 }, mask: [1, ...new Array(15).fill(0)], mode: 'replace', segment: { label: 'Seven again' } });
    expect(again).toMatchObject({ addedSegment: true, changedVoxels: 1 + 8 });
    const back = await bridge.readSegmentation(id);
    expect(Array.from(back.labels).filter((v) => v === 7)).toHaveLength(1);
    // Segment 8 was not written again: its left-behind voxels stay (OHIF's own behaviour), not a segment.
    expect(Array.from(segImages[`${id}:img:0`]!).filter((v) => v === 8)).toHaveLength(8);
  });

  it("a person's change passed on inside the echo window is the new reference: a change back is passed on too", async () => {
    const { bridge, id, emit, win } = await gridSegmentation();
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => e.type === 'segmentations-changed' && events.push(e));
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace', token: 't' });
    const seg = win.services!.segmentationService.getSegmentation(id)!;
    const rename = (label: string) => {
      seg.segments['2']!.label = label;
      emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    };
    rename('X');
    rename('Spleen');
    expect(events.map((e) => (e.type === 'segmentations-changed' ? e.source : ''))).toEqual(['bridge', 'viewer', 'viewer']);
    // Lock, and unlock again.
    seg.segments['1'] = { ...seg.segments['1']!, locked: true };
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    delete seg.segments['1']!.locked;
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toHaveLength(5);
    // The statistics echo with the list as it is now is still held back, for every subscriber alike.
    const second: BridgeEvent[] = [];
    bridge.subscribe((e) => e.type === 'segmentations-changed' && second.push(e));
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toHaveLength(5);
    expect(second).toEqual([]);
    rename('Y');
    expect(events).toHaveLength(6);
    expect(second).toHaveLength(1);
  });

  it('undo of a write that added a segment removes the segment again, and redo adds it back', async () => {
    const { bridge, id, win, calls, segImages } = await gridSegmentation();
    const history = withHistory(win);
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 7, plane: { axis: 2, index: 2 }, mask: MASK, mode: 'fill-empty-and-same', segment: { label: 'Lesion', color: '#00ff80' } });
    const segments = () => bridge.listSegmentations()[0]!.segments.map((x) => `${x.index}:${x.label}`);
    expect(segments()).toEqual(['1:Liver', '2:Spleen', '7:Lesion']);
    calls.length = 0;
    history[0]!.restoreMemo(true);
    expect(segments()).toEqual(['1:Liver', '2:Spleen']);
    // Removed without a step of its own on the history (that would end the redo).
    expect(calls).toContain(`removeSegment:${id}:7`);
    expect(history).toHaveLength(1);
    history[0]!.restoreMemo(false);
    expect(segments()).toEqual(['1:Liver', '2:Spleen', '7:Lesion']);
    expect(calls).toContain(`addSegment:${id}:7:Lesion:0,255,128,255`);
    // The segment the person paints with is still theirs.
    expect(win.services!.segmentationService.getSegmentation(id)!.segments['1']).toMatchObject({ active: true });
    // A segment that also holds a person's voxels by the time of the undo stays.
    segImages[`${id}:img:0`]![0] = 7;
    history[0]!.restoreMemo(true);
    expect(segments()).toEqual(['1:Liver', '2:Spleen', '7:Lesion']);
  });

  it('a write while a brush stroke is in progress waits for the stroke to end, then lands after it on the history', async () => {
    const { bridge, id, win, segImages } = await gridSegmentation();
    const history = withHistory(win);
    // A labelmap tool in the middle of a stroke: cornerstone keeps its edit data and its open memo.
    const brush: Record<string, unknown> = { createMemo: () => undefined, _editData: {}, memo: { id: 'stroke' } };
    (win.cornerstoneTools as unknown as Record<string, unknown>).ToolGroupManager = { getAllToolGroups: () => [{ _toolInstances: { Brush: brush, Length: { _editData: {} } } }] };
    let done = false;
    const pending = bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 2, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace', token: 'mid' }).then((r) => ((done = true), r));
    await new Promise((r) => setTimeout(r, 120));
    expect(done).toBe(false);
    expect(Array.from(segImages[`${id}:img:1`]!)).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    // Mouse up: the brush pushes its stroke and lets go.
    history.push({ id: 'stroke', operationType: 'labelmap', restoreMemo: () => undefined });
    brush._editData = null;
    brush.memo = null;
    const out = await pending;
    expect(out).toMatchObject({ changedVoxels: 8, undoable: true });
    expect(history.map((h) => h.id)).toEqual(['stroke', 'tamias-plane-write-mid']);
  });

  it('a write gives up in plain words when a brush stroke does not end, and writes nothing', async () => {
    const { bridge, id, win, labels } = await gridSegmentation();
    const history = withHistory(win);
    (win.cornerstoneTools as unknown as Record<string, unknown>).ToolGroupManager = { getAllToolGroups: () => [{ _toolInstances: { Brush: { createMemo: () => undefined, _editData: {}, memo: {} } } }] };
    vi.useFakeTimers();
    const pending = bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 2, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace' });
    const outcome = pending.then(() => 'written', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await outcome).toBe('A brush stroke in the viewer has not ended; nothing was written. Try again when the stroke is done.');
    vi.useRealTimers();
    expect(Array.from((await bridge.readSegmentation(id)).labels)).toEqual(Array.from(labels));
    expect(history).toEqual([]);
    // A scratch layer (a tool's own preview, not on the history) is written at once.
    const scratch = await bridge.writeLabelmap({ labels: new Uint8Array(48), dims: GRID, name: 'Preview', segments: [{ index: 1, label: 'Preview' }], scratch: true });
    expect((await bridge.writePlaneIntoSegmentation({ segmentationId: scratch, segmentValue: 1, plane: { axis: 2, index: 0 }, mask: MASK, mode: 'replace' })).changedVoxels).toBe(8);
  });

  it('a scratch layer is named as a preview, its segments are locked, and the viewport keeps painting into the person\'s segmentation', async () => {
    const { bridge, id, win, activeSegmentation, emit } = await gridSegmentation();
    const svc = win.services!.segmentationService;
    expect(activeSegmentation.get('vp1')).toBe(id);
    const scratch = await bridge.writeLabelmap({ labels: new Uint8Array(48), dims: GRID, name: 'My tool', segments: [{ index: 1, label: 'Mask' }], scratch: true });
    const seg = svc.getSegmentation(scratch)!;
    expect(seg.label).toBe('Preview (not saved)');
    expect(seg.segments['1']).toMatchObject({ locked: true });
    // Shown, but the brush still paints into the person's segmentation.
    expect(activeSegmentation.get('vp1')).toBe(id);
    // Made active by hand (a click on it in OHIF's panel): the person's segmentation is made active again.
    svc.setActiveSegmentation!('vp1', scratch);
    expect(activeSegmentation.get('vp1')).toBe(id);
    // The tool's own writes still land, and a segment they add is locked too.
    const out = await bridge.writePlaneIntoSegmentation({ segmentationId: scratch, segmentValue: 2, plane: { axis: 2, index: 0 }, mask: MASK, mode: 'replace', segment: { label: 'Second' } });
    expect(out).toMatchObject({ changedVoxels: 8, addedSegment: true });
    expect(svc.getSegmentation(scratch)!.segments['2']).toMatchObject({ locked: true });
    expect(Array.from(bridge.readSegmentationPlane({ segmentationId: scratch, segmentValue: 2, plane: { axis: 2, index: 0 } }))).toEqual(Array.from(MASK));
    // With no person's segmentation in the viewport, the preview is left as it is.
    bridge.removeSegmentation(id, { onlyScratch: false });
    emit('SEGMENTATION_REPRESENTATION_MODIFIED', { segmentationId: scratch, viewportId: 'vp1' });
    svc.setActiveSegmentation!('vp1', scratch);
    expect(activeSegmentation.get('vp1')).toBe(scratch);
  });

  it('forgets what it kept about segmentations of a study that is closed', async () => {
    const { bridge, id, segs, emit } = await gridSegmentation();
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 7, plane: { axis: 2, index: 2 }, mask: MASK, mode: 'replace', segment: { label: 'Lesion' } });
    const kept = () => [bridge['addedSegments'].size, bridge['recentWrites'].size];
    expect(kept()).toEqual([1, 1]);
    // Another study opened in the same viewer document: the segmentation is gone, without a removal event.
    segs.delete(id);
    emit('DISPLAY_SETS_ADDED', {});
    expect(kept()).toEqual([0, 0]);
  });

  it('holds back the statistics echo of a segmentation it created, not what follows', async () => {
    const { bridge, id, emit } = await gridSegmentation();
    const events: BridgeEvent[] = [];
    bridge.subscribe((e) => e.type === 'segmentations-changed' && events.push(e));
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toEqual([]);
    emit('SEGMENTATION_DATA_MODIFIED', { segmentationId: id });
    emit('SEGMENTATION_MODIFIED', { segmentationId: id });
    expect(events).toHaveLength(2);
  });

  it('a tool plane in a model result names the model and then the tool; the untouched model segments stay AUTOMATIC', async () => {
    const model = { name: 'OrganNet', version: '2.3.1' };
    const tool = { name: 'Interactive tool', version: 'unknown', type: 'SEMIAUTOMATIC' };
    const { bridge, id } = await gridSegmentation(model);
    expect([...(await bridge.segmentOrigins(id)).values()].map((o) => o.type)).toEqual(['AUTOMATIC', 'AUTOMATIC']);
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'fill-empty-and-same', origin: 'semiautomatic' });
    let origins = await bridge.segmentOrigins(id);
    expect(origins.get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model, algorithms: [model, tool] });
    expect(origins.get(2)).toEqual({ type: 'AUTOMATIC', algorithm: model });
    // Replacing over the spleen changes it too: the tool edited that model output.
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 1 }, mask: MASK, mode: 'replace', origin: 'semiautomatic' });
    origins = await bridge.segmentOrigins(id);
    expect(origins.get(2)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model, algorithms: [model, tool] });
    // A plane written without an origin (a person's own drawing tool) is a person's edit.
    await bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 2, plane: { axis: 2, index: 2 }, mask: MASK, mode: 'fill-empty-and-same' });
    expect((await bridge.segmentOrigins(id)).get(2)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model, algorithms: [model, tool], edited: true });
  });
});

describe('OhifBridge: the measurement list', () => {
  /** A fake viewer on a 4 × 4 × 3 grid (1 × 1 × 2 mm, slices going down from z = 10) holding these measurements. */
  function withMeasurements(list: Array<Record<string, unknown>>) {
    const { win, ds } = fakeOhif([4, 4, 3]);
    win.services!.measurementService = { EVENTS: {}, subscribe: () => ({ unsubscribe: () => {} }), getMeasurements: () => list };
    return { bridge: bridgeWith(win).bridge, ds };
  }
  /** What OHIF 3.13 holds for a mark drawn on a slice (the parts the bridge reads, plus identifiers it must not pass on). */
  const onSlice = (k: number, more: Record<string, unknown> = {}) => ({
    uid: `m${k}`,
    toolName: 'Length',
    label: '',
    displaySetInstanceUID: 'DS1',
    SOPInstanceUID: '1.2.3.4',
    referenceSeriesUID: '1.2.3',
    referenceStudyUID: '1.2',
    referencedImageId: `img:${k}`,
    metadata: { viewPlaneNormal: [0, 0, -1], referencedImageId: `img:${k}`, FrameOfReferenceUID: '1.2.9' },
    points: [
      [0, 1, 10 - 2 * k],
      [3, 2, 10 - 2 * k],
    ],
    displayText: { primary: ['37.9 mm'], secondary: ['S: 1 I: 3'] },
    data: { [`imageId:img:${k}`]: { length: 37.93, unit: 'mm', statsArray: [{ name: 'length', value: 37.93 }] } },
    ...more,
  });

  it('gives the value text the viewer shows, whatever shape the viewer keeps it in', () => {
    const { bridge } = withMeasurements([
      onSlice(0),
      onSlice(0, { displayText: { primary: ['1104 mm²', 'Max: 236 HU'], secondary: [] } }),
      onSlice(0, { displayText: ['12.5 mm', '(axial)'] }),
      onSlice(0, { displayText: '8 mm' }),
      onSlice(0, { displayText: undefined }),
      onSlice(0, { displayText: { primary: '5 mm' } }),
      onSlice(0, { displayText: { primary: [{ nested: true }, '7 mm', 3] } }),
      onSlice(0, { displayText: {} }),
      onSlice(0, { displayText: [{ a: 1 }] }),
      onSlice(0, { displayText: null }),
    ]);
    const rows = bridge.listMeasurements();
    // An array of lines (older viewers) keeps its first line only: later lines named the series and image (#144 review).
    expect(rows.map((r) => r.text)).toEqual(['37.9 mm', '1104 mm² Max: 236 HU', '12.5 mm', '8 mm', '', '5 mm', '7 mm 3', '', '', '']);
    // The viewer's second line stays apart from the value.
    expect(rows[0]!.secondary).toEqual(['S: 1 I: 3']);
    expect(rows[1]!.secondary).toEqual([]);
    expect(rows[2]!.secondary).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('[object Object]');
    // The fields from before are unchanged.
    expect(rows[0]).toMatchObject({ uid: 'm0', toolName: 'Length', label: '', text: '37.9 mm' });
  });

  it('says which slice and plane a mark is on, counted like the current slice', () => {
    const { bridge } = withMeasurements([
      onSlice(2),
      // Drawn on a coronal view of the volume: the viewer names no image, only the view direction and the points.
      onSlice(0, { uid: 'cor', referencedImageId: undefined, metadata: { viewPlaneNormal: [0, -1, 0] }, points: [[1, 3, 8], [2, 3, 6]] }),
      onSlice(0, { uid: 'sag', referencedImageId: undefined, metadata: { viewPlaneNormal: [1, 0, 0] }, points: [[2, 1, 8], [2, 3, 6]] }),
      onSlice(0, { uid: 'obl', referencedImageId: undefined, metadata: { viewPlaneNormal: [0, Math.SQRT1_2, Math.SQRT1_2] }, points: [[2, 1, 8], [2, 3, 6]] }),
      // An older viewer build: an image but no view direction. A slice of the series is the plane.
      onSlice(1, { uid: 'bare', metadata: {} }),
    ]);
    const rows = bridge.listMeasurements();
    expect(rows.map((r) => [r.uid, r.sliceIndex, r.plane])).toEqual([
      ['m2', 2, 'axial'],
      ['cor', 3, 'coronal'],
      ['sag', 2, 'sagittal'],
      ['obl', undefined, 'oblique'],
      ['bare', 1, 'axial'],
    ]);
  });

  it('leaves slice and plane out when they cannot be told, and still lists the mark', () => {
    const { bridge } = withMeasurements([
      // On a series the viewer no longer has.
      onSlice(1, { uid: 'gone', displaySetInstanceUID: 'DS-old' }),
      // An image that is not in the series, and nothing else to go by.
      onSlice(1, { uid: 'lost', referencedImageId: 'img:99', metadata: {}, points: undefined }),
      // A point outside the volume.
      onSlice(0, { uid: 'out', referencedImageId: undefined, metadata: { viewPlaneNormal: [0, -1, 0] }, points: [[1, 40, 8]] }),
    ]);
    const rows = bridge.listMeasurements();
    expect(rows.map((r) => [r.uid, r.text, r.sliceIndex, r.plane])).toEqual([
      ['gone', '37.9 mm', undefined, undefined],
      ['lost', '37.9 mm', undefined, undefined],
      ['out', '37.9 mm', undefined, 'coronal'],
    ]);
  });

  it('gives the numbers behind the text, with their units', () => {
    const roi = { Modality: 'CT', area: 1103.94, mean: 3.52, max: 236.3, min: 0, stdDev: 20.13, areaUnit: 'mm²', modalityUnit: 'HU', pointsInShape: [] };
    const { bridge } = withMeasurements([
      onSlice(0),
      onSlice(0, { toolName: 'EllipticalROI', data: { 'imageId:img:0': roi } }),
      onSlice(0, { toolName: 'Bidirectional', data: { 'imageId:img:0': { length: 66.2, width: 44.1, unit: 'mm', widthUnit: 'mm' } } }),
      // Drawn on a reformatted view: the viewer files the numbers under the volume.
      onSlice(0, { referencedImageId: undefined, data: { 'volumeId:vol1': { length: 92.75, unit: 'mm' } } }),
      // Not worked out yet (the viewer shows "NaN"), no numbers at all, and a mark with no numbers kept.
      onSlice(0, { toolName: 'EllipticalROI', data: { 'volumeId:vol1': { Modality: 'CT', area: NaN, mean: null, max: undefined } } }),
      onSlice(0, { data: {} }),
      onSlice(0, { data: undefined }),
      // No unit from the viewer: none is made up.
      onSlice(0, { data: { 'imageId:img:0': { length: 12 } } }),
    ]);
    const rows = bridge.listMeasurements();
    expect(rows.map((r) => r.values)).toEqual([
      [{ name: 'Length', value: 37.93, unit: 'mm' }],
      [
        { name: 'Area', value: 1103.94, unit: 'mm²' },
        { name: 'Mean', value: 3.52, unit: 'HU' },
        { name: 'SD', value: 20.13, unit: 'HU' },
        { name: 'Max', value: 236.3, unit: 'HU' },
      ],
      [
        { name: 'Length', value: 66.2, unit: 'mm' },
        { name: 'Width', value: 44.1, unit: 'mm' },
      ],
      [{ name: 'Length', value: 92.75, unit: 'mm' }],
      [],
      [],
      [],
      [{ name: 'Length', value: 12, unit: '' }],
    ]);
  });

  it('passes on no identifier of the study, series or image', () => {
    const { bridge } = withMeasurements([onSlice(1)]);
    const [row] = bridge.listMeasurements();
    expect(Object.keys(row!).sort()).toEqual(['label', 'plane', 'readerSlice', 'secondary', 'sliceIndex', 'text', 'toolName', 'uid', 'values']);
    const text = JSON.stringify(row);
    for (const id of ['DS1', '1.2.3.4', '1.2.3', '1.2.9', 'img:1']) expect(text).not.toContain(id);
  });

  it('gives each mark the slice number the reader sees, and text without raw floating point or NaN', () => {
    const { bridge } = withMeasurements([
      onSlice(2, { displayText: { primary: ['Mean: 3.000000106112566 HU', 'SD: NaN HU', 'Max: 236 HU'], secondary: [] } }),
      onSlice(0, { uid: 'cor', referencedImageId: undefined, metadata: { viewPlaneNormal: [0, -1, 0] }, points: [[1, 3, 8], [2, 3, 6]] }),
    ]);
    const rows = bridge.listMeasurements();
    expect(rows[0]!.text).toBe('Mean: 3 HU Max: 236 HU');
    expect(rows[0]!.readerSlice).toEqual({ position: 3, count: 3, text: '3/3' });
    // Coronal row 3 of 4, counted the way the viewer's coronal view counts (against the rows here).
    expect(rows[1]!.readerSlice).toEqual({ position: 1, count: 4, text: '1/4' });
  });

  it('is an empty list when the viewer has no measurement service', () => {
    const { win } = fakeOhif();
    expect(bridgeWith(win).bridge.listMeasurements()).toEqual([]);
  });
});

describe('OhifBridge: what SAM annotate does in the viewer (#153)', () => {
  /** A fake viewer with a measurement service and annotation styles, as OHIF 3.13 has them. */
  function withAnnotations() {
    const fake = fakeOhif();
    const removed: string[] = [];
    const styles = new Map<string, Record<string, unknown>>();
    const renders: string[] = [];
    const annotations = new Map([
      ['p1', { annotationUID: 'p1', metadata: { toolName: 'Probe', referencedImageId: 'img:1' }, data: { handles: { points: [[2, 1, 8]] } } }],
      ['r1', { annotationUID: 'r1', metadata: { toolName: 'RectangleROI', referencedImageId: 'img:1' }, data: { handles: { points: [[0, 0, 8], [2, 0, 8], [0, 1, 8], [2, 1, 8]] } } }],
    ]);
    const services = fake.win.services as unknown as Record<string, unknown>;
    services.measurementService = {
      EVENTS: {},
      subscribe: () => ({ unsubscribe() {} }),
      getMeasurements: () => [...annotations.keys()].map((uid) => ({ uid })),
      remove: (uid: string) => {
        removed.push(uid);
        annotations.delete(uid);
      },
    };
    (fake.win.services!.cornerstoneViewportService as unknown as Record<string, unknown>).getCornerstoneViewport = () => ({
      getCurrentImageId: () => 'img:0',
      render: () => renders.push('render'),
    });
    const tools = fake.win.cornerstoneTools as unknown as Record<string, unknown>;
    tools.annotation = {
      state: { getAllAnnotations: () => [...annotations.values()] },
      config: { style: { setAnnotationStyles: (uid: string, s: Record<string, unknown>) => styles.set(uid, s) } },
    };
    return { ...fake, removed, styles, renders, annotations };
  }

  it('removes prompt marks from the viewer by their ids, and only those (F-09)', () => {
    const f = withAnnotations();
    const { bridge } = bridgeWith(f.win);
    expect(bridge.removeAnnotations(['p1', 'gone'])).toBe(1);
    expect(f.removed).toEqual(['p1']);
    expect([...f.annotations.keys()]).toEqual(['r1']);
    expect(bridge.removeAnnotations([])).toBe(0);
  });

  it('hides the statistics text of box prompts and redraws (F-36)', () => {
    const f = withAnnotations();
    const { bridge } = bridgeWith(f.win);
    bridge.hideAnnotationText(['r1']);
    expect(f.styles.get('r1')).toEqual({ textBoxVisibility: false });
    expect(f.renders.length).toBeGreaterThan(0);
  });

  it("runs the viewer's own undo and redo, and says whether there is something to take back (F-10)", () => {
    const f = withAnnotations();
    const { bridge } = bridgeWith(f.win);
    expect(bridge.undo()).toBe(false);
    const steps: string[] = [];
    const memo = { undoAvailable: 1, redoAvailable: 0 };
    (f.win.cornerstone as unknown as { utilities: unknown }).utilities = {
      HistoryMemo: {
        DefaultHistoryMemo: {
          push: () => undefined,
          get canUndo() {
            return memo.undoAvailable > 0;
          },
          get canRedo() {
            return memo.redoAvailable > 0;
          },
          undo: () => {
            steps.push('undo');
            memo.undoAvailable--;
            memo.redoAvailable++;
          },
          redo: () => {
            steps.push('redo');
            memo.undoAvailable++;
            memo.redoAvailable--;
          },
        },
      },
    };
    expect(bridge.historyState()).toEqual({ canUndo: true, canRedo: false });
    expect(bridge.undo()).toBe(true);
    expect(bridge.undo()).toBe(false);
    expect(bridge.historyState()).toEqual({ canUndo: false, canRedo: true });
    expect(bridge.redo()).toBe(true);
    expect(steps).toEqual(['undo', 'redo']);
  });

  it('renames a segment in place, and refuses an empty name or a segment that is not there', async () => {
    const f = withAnnotations();
    const { bridge } = bridgeWith(f.win);
    const labelled: string[] = [];
    (f.win.services!.segmentationService as unknown as Record<string, unknown>).setSegmentLabel = (id: string, index: number, label: string) => {
      labelled.push(`${id}:${index}:${label}`);
      f.segs.get(id)!.segments[String(index)]!.label = label;
    };
    const id = await bridge.writeLabelmap({ labels: new Uint8Array(12), dims: [3, 2, 2], name: 'SAM', segments: [{ index: 1, label: 'Structure 1' }] });
    expect(bridge.renameSegment(id, 1, '  Left kidney ')).toBe(true);
    expect(labelled).toEqual([`${id}:1:Left kidney`]);
    expect(bridge.listSegmentations()[0]!.segments).toEqual([{ index: 1, label: 'Left kidney' }]);
    expect(bridge.renameSegment(id, 1, '   ')).toBe(false);
    expect(bridge.renameSegment(id, 9, 'x')).toBe(false);
    expect(bridge.renameSegment('nope', 1, 'x')).toBe(false);
  });

  it('a segmentation made empty gets its segment from the first write, inside its undo step: undone, no empty segment and nothing to lose (L4)', async () => {
    const f = withAnnotations();
    const { bridge } = bridgeWith(f.win);
    const history: HistoryMemoItem[] = [];
    (f.win.cornerstone as unknown as { utilities: unknown }).utilities = { HistoryMemo: { DefaultHistoryMemo: { push: (m: HistoryMemoItem) => history.push(m) } } };
    const id = await bridge.writeLabelmap({ labels: new Uint8Array(12), dims: [3, 2, 2], name: 'SAM annotation', segments: [], empty: true });
    // OHIF made it with a "Segment 1"; the bridge took it out before anyone heard of it.
    expect(bridge.listSegmentations().find((x) => x.segmentationId === id)!.segments).toEqual([]);
    expect(bridge.segmentationWork(id)).toBeNull();
    const out = await bridge.writePlanesIntoSegmentation({
      segmentationId: id,
      segmentValue: 1,
      planes: [{ plane: { axis: 2, index: 1 }, mask: Uint8Array.from([1, 1, 0, 0, 0, 0]) }],
      mode: 'fill-empty-and-same',
      segment: { index: 1, label: 'Structure 1', color: '#e6194b' },
      origin: 'semiautomatic',
    });
    expect(out.addedSegment).toBe(true);
    expect(history).toHaveLength(1);
    expect(bridge.listSegmentations().find((x) => x.segmentationId === id)!.segments).toEqual([{ index: 1, label: 'Structure 1' }]);
    expect(bridge.segmentationWork(id)).not.toBeNull();
    // Undo of the first Keep: its voxels and its segment go, and there is nothing to lose.
    history[0]!.restoreMemo(true);
    expect(bridge.listSegmentations().find((x) => x.segmentationId === id)!.segments).toEqual([]);
    expect(bridge.segmentationWork(id)).toBeNull();
    // Redo brings both back.
    history[0]!.restoreMemo(false);
    expect(bridge.listSegmentations().find((x) => x.segmentationId === id)!.segments).toEqual([{ index: 1, label: 'Structure 1' }]);
    expect(bridge.segmentationWork(id)).not.toBeNull();
  });
});
