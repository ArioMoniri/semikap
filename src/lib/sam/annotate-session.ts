/**
 * What Segment with SAM does with the viewer and the SAM worker (#127,
 * #153), apart from how the panel looks: the live preview of the prompts on
 * the started slice, Keep, Discard, Clear, Undo and Redo, carrying a mask to
 * the neighbouring slices, Cancel and Forget. The panel (SamPanel.tsx) shows
 * its state and calls it; tests drive it with a stand-in viewer and worker.
 */
import { useAppStore } from '../state/store';
import type { SamApi } from '../../workers/sam.worker';
import type { SamMaskResult, SamSliceEmbedding } from './types';
import type { BridgeEvent, OhifBridge } from '../ohif/bridge';
import type { OhifVolume, SegmentSpec } from '../ohif/bridge-core';
import { extractPlane, insertPlane, neighbourPlanes, planeSize, promptsOnPlane, type PlanePrompt, type ViewPlane } from '../ohif/planes';
import { previewColor } from './annotate';
import { KEEP_MODE, keptMask } from './overwrite';

/** The name of the one segmentation SAM annotate keeps its structures in, per series. */
const WORKING_NAME = 'SAM annotation';

/** Wait after the last change of a prompt in the viewer before the preview is worked out again. */
const PREVIEW_DEBOUNCE_MS = 250;

/** What the session uses of the viewer. */
export type SessionBridge = Pick<
  OhifBridge,
  | 'subscribe'
  | 'listPrompts'
  | 'hideAnnotationText'
  | 'removeAnnotations'
  | 'removeSegmentation'
  | 'writePlaneIntoSegmentation'
  | 'writePlanesIntoSegmentation'
  | 'writeLabelmap'
  | 'readSegmentationPlane'
  | 'listSegmentations'
  | 'undo'
  | 'redo'
  | 'renameSegment'
  | 'getViewPlane'
>;

/** What the session uses of the SAM worker. */
export type SessionWorkerApi = Pick<SamApi, 'encode' | 'decode'>;

export interface SessionDeps {
  bridge: SessionBridge;
  /** The SAM worker of the loaded model, started when first asked for. */
  api(): SessionWorkerApi;
  /** Stop the worker (a running call into it never answers then). */
  stopWorker(): void;
  /** Pixel data of the series shown (opens the study again when the viewer lost it). */
  loadVolume(): Promise<OhifVolume>;
  pushError(message: string, details?: { stack: string }): void;
  audit(message: string): void;
  /** The segment Keep writes into now. */
  target(): SegmentSpec;
  /** Colours on show or about to be: the preview takes another one. */
  usedColors(): string[];
  /** The annotation list chosen in Segment, or null. */
  labelListId(): string | null;
}

/** A mask kept on a plane, and the segment it went into. */
export interface KeptMask {
  plane: ViewPlane;
  mask: Uint8Array;
  width: number;
  height: number;
  spec: SegmentSpec;
}

export interface SessionState {
  /** The prompts on the started plane, with the ids of their marks in the viewer. */
  planePrompts: PlanePrompt[];
  /** A new preview is being worked out: Keep waits. */
  updating: boolean;
  /** The last mask kept, so Propagate can start from it after Keep. */
  lastKept: KeptMask | null;
  /** Something was kept: Undo and Redo are offered. */
  kept: boolean;
  note: string | null;
  /** Segments of the working segmentation, as the viewer lists them now. */
  structures: { index: number; label: string }[];
}

type Box = { x0: number; y0: number; x1: number; y1: number };

const STOPPED = Symbol('stopped');

/** A long run Cancel can stop: `stopped` settles at once on cancel, `cancelled` is read between steps. */
interface Run {
  cancelled: boolean;
  stopped: Promise<typeof STOPPED>;
  cancel(): void;
}

function newRun(): Run {
  let settle: (v: typeof STOPPED) => void = () => undefined;
  const run: Run = {
    cancelled: false,
    stopped: new Promise((r) => (settle = r)),
    cancel() {
      run.cancelled = true;
      settle(STOPPED);
    },
  };
  return run;
}

/** One plane of a volume (voxel order), or null when it is outside the volume. */
function planeSlice(vol: OhifVolume, plane: ViewPlane) {
  if (plane.index < 0 || plane.index >= vol.dims[plane.axis]) return null;
  return { ...extractPlane(vol, plane), index: plane.index };
}

/** The plane an embedding / preview was computed on. */
function planeOf(p: { axis: ViewPlane['orientation']; voxelAxis?: ViewPlane['axis'] }, index: number): ViewPlane {
  return { axis: p.voxelAxis ?? 2, index, orientation: p.axis };
}

function bboxOfMask(mask: Uint8Array, width: number, height: number): Box | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x0: minX, y0: minY, x1: maxX, y1: maxY };
}

const sam = () => useAppStore.getState().sam;
const setSam = (patch: Parameters<ReturnType<typeof useAppStore.getState>['setSam']>[0]) => useAppStore.getState().setSam(patch);

export class SamAnnotateSession {
  private state: SessionState = { planePrompts: [], updating: false, lastKept: null, kept: false, note: null, structures: [] };
  private listeners = new Set<() => void>();
  /** The preview layer in the viewer (a scratch segmentation) and the plane it shows. */
  private preview: { id: string; axis: number; index: number } | null = null;
  /** Prompts the preview on show was made from, so an unchanged set is not decoded again. */
  private decodedKey: string | null = null;
  private decoding = false;
  private decodeAgain = false;
  /** The working segmentation of the series (one for all structures). */
  private working: { id: string; displaySetInstanceUID: string; listId: string | null } | null = null;
  /** The encode or propagation running now, so Cancel can stop it. */
  private run: Run | null = null;

  constructor(private readonly deps: SessionDeps) {}

  /* ------------------------------ state ------------------------------ */

  getState = (): SessionState => this.state;

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const cb of this.listeners) cb();
  }

  setNote(note: string | null): void {
    this.set({ note });
  }

  /* --------------------------- the structures ------------------------ */

  readStructures(): void {
    const w = this.working;
    const seg = w ? this.deps.bridge.listSegmentations().find((s) => s.segmentationId === w.id) : undefined;
    if (w && !seg) this.working = null;
    this.set({ structures: seg ? seg.segments : [] });
  }

  /** Follow the working segmentation's segments as the viewer changes them. */
  watchStructures(): () => void {
    this.readStructures();
    return this.deps.bridge.subscribe((e) => {
      if (e.type === 'segmentations-changed') this.readStructures();
    });
  }

  /** Another label list chosen in Segment: its values mean other labels, so a new working segmentation. */
  labelListChanged(listId: string | null): void {
    if (this.working && this.working.listId !== listId) {
      this.working = null;
      this.set({ structures: [], lastKept: null, kept: false });
    }
  }

  rename(index: number, name: string): void {
    const w = this.working;
    if (w && this.deps.bridge.renameSegment(w.id, index, name)) this.readStructures();
  }

  /* ---------------------------- the preview -------------------------- */

  private dropPreview(): void {
    const cur = this.preview;
    this.preview = null;
    this.decodedKey = null;
    if (!cur) return;
    try {
      this.deps.bridge.removeSegmentation(cur.id);
    } catch {
      /* the viewer restarted: the layer went with it */
    }
  }

  /** Draw `mask` on `plane` as the preview layer: the same layer while the plane is the same. */
  private async showPreview(vol: OhifVolume, plane: ViewPlane, mask: Uint8Array): Promise<void> {
    const cur = this.preview;
    if (cur && cur.axis === plane.axis && cur.index === plane.index) {
      try {
        await this.deps.bridge.writePlaneIntoSegmentation({ segmentationId: cur.id, segmentValue: 1, plane, mask, mode: 'replace' });
        return;
      } catch {
        /* removed in the viewer: drawn again below */
      }
    }
    this.dropPreview();
    const full = new Uint8Array(vol.dims[0] * vol.dims[1] * vol.dims[2]);
    insertPlane(full, vol.dims, plane, mask);
    const id = await this.deps.bridge.writeLabelmap({
      labels: full,
      dims: vol.dims,
      name: 'Preview',
      segments: [{ index: 1, label: 'Preview', color: previewColor(this.deps.usedColors()) }],
      scratch: true,
      displaySetInstanceUID: vol.displaySetInstanceUID,
    });
    this.preview = { id, axis: plane.axis, index: plane.index };
  }

  private async updatePreview(): Promise<void> {
    const s = sam();
    const emb = s.embedding;
    if (!emb || !s.manifest || !s.decoderBytes) return;
    const plane = planeOf(emb, emb.index);
    let vol: OhifVolume;
    let on: PlanePrompt[];
    try {
      vol = await this.deps.loadVolume();
      on = promptsOnPlane(await this.deps.bridge.listPrompts(vol.displaySetInstanceUID), plane);
    } catch {
      return; // the viewer is restarting; the next change reads again
    }
    if (sam().embedding !== emb) return;
    this.set({ planePrompts: on });
    setSam({ prompts: on.map((p) => p.prompt) });
    // A box prompt is a prompt, not a measurement: no statistics over the image (F-36).
    const boxes = on.filter((p) => p.kind === 'box').map((p) => p.uid);
    if (boxes.length) this.deps.bridge.hideAnnotationText(boxes);
    const key = JSON.stringify(on.map((p) => p.prompt));
    if (key === this.decodedKey) return;
    if (on.length === 0) {
      this.dropPreview();
      this.decodedKey = key;
      setSam({ preview: null });
      return;
    }
    const slice = planeSlice(vol, plane);
    if (!slice) return;
    try {
      const res = (await this.deps.api().decode({
        kind: 'decode',
        manifest: s.manifest,
        decoderBytes: s.decoderBytes,
        ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
        embedding: emb.bytes,
        prompts: on.map((p) => p.prompt),
        width: slice.width,
        height: slice.height,
      })) as SamMaskResult;
      // Started again on another slice in the meantime: this mask is for the old one.
      if (sam().embedding !== emb) return;
      await this.showPreview(vol, plane, res.mask);
      this.decodedKey = key;
      setSam({
        preview: {
          mask: res.mask,
          width: res.width,
          height: res.height,
          score: res.score,
          sliceIndex: slice.index,
          voxelAxis: plane.axis,
          orientation: plane.orientation,
        },
      });
    } catch (e) {
      const err = e as Error;
      this.deps.pushError(`SAM decode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
    }
  }

  /**
   * Read the prompts on the started plane from the viewer and, when they
   * changed, decode them and draw the preview. Runs on every
   * `measurements-changed` (debounced); a change during a decode runs once
   * more after it.
   */
  refreshPreview = async (): Promise<void> => {
    if (this.decoding) {
      this.decodeAgain = true;
      return;
    }
    // Until the preview matches the prompts again, Keep waits (it would keep an older mask).
    this.set({ updating: true });
    this.decoding = true;
    try {
      await this.updatePreview();
    } finally {
      this.decoding = false;
      if (this.decodeAgain) {
        this.decodeAgain = false;
        void this.refreshPreview();
      } else this.set({ updating: false });
    }
  };

  /** Once a slice is started: every change of a mark in the viewer updates the preview. Returns the stop. */
  watchPrompts(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = this.deps.bridge.subscribe((e: BridgeEvent) => {
      if (e.type !== 'measurements-changed') return;
      this.set({ updating: true });
      clearTimeout(timer);
      timer = setTimeout(() => void this.refreshPreview(), PREVIEW_DEBOUNCE_MS);
    });
    void this.refreshPreview();
    return () => {
      clearTimeout(timer);
      off();
    };
  }

  /** The panel goes away: its preview layer and the worker go with it. */
  dispose(): void {
    this.dropPreview();
    this.deps.stopWorker();
  }

  /* ------------------------------- Start ------------------------------ */

  async start(): Promise<void> {
    const s = sam();
    if (!s.modelLoaded || !s.manifest || !s.encoderBytes) return;
    let slice: ReturnType<typeof planeSlice> = null;
    let plane: ViewPlane;
    try {
      const vol = await this.deps.loadVolume();
      plane = await this.deps.bridge.getViewPlane(vol.displaySetInstanceUID);
      slice = planeSlice(vol, plane);
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    if (!slice) {
      this.deps.pushError('No slice is displayed in the viewer.');
      return;
    }
    this.dropPreview();
    this.set({ planePrompts: [], note: null });
    const run = newRun();
    this.run = run;
    setSam({
      embedding: null,
      preview: null,
      prompts: [],
      busy: { stage: 'encoding', label: `Encoding ${plane.orientation} slice ${slice.index + 1}…`, startedAt: Date.now() },
    });
    try {
      const res = await Promise.race([
        this.deps.api().encode({
          kind: 'encode',
          manifest: s.manifest,
          encoderBytes: s.encoderBytes,
          ...(s.encoderExternalData ? { encoderExternalData: s.encoderExternalData } : {}),
          // Raw values: the worker windows CT, MR and PET itself (1st to 99th percentile).
          pixels: slice.pixels,
          inputMode: 'gray',
          width: slice.width,
          height: slice.height,
        }) as Promise<SamSliceEmbedding>,
        run.stopped,
      ]);
      if (res === STOPPED) {
        this.set({ note: 'Stopped. Nothing was encoded.' });
        return;
      }
      setSam({ embedding: { axis: plane.orientation, voxelAxis: plane.axis, index: slice.index, bytes: res.embedding }, busy: null });
      this.deps.audit(`SAM encode: ${plane.orientation} slice in ${res.encodeMs.toFixed(0)}ms`);
    } catch (e) {
      const err = e as Error;
      this.deps.pushError(`SAM encode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
    } finally {
      if (this.run === run) this.run = null;
      if (sam().busy?.stage === 'encoding') setSam({ busy: null });
    }
  }

  /* ------------------------------- Keep ------------------------------- */

  /** The working segmentation of the series (one for all structures), made on the first Keep. */
  private async ensureWorking(vol: OhifVolume, spec: SegmentSpec): Promise<string> {
    const w = this.working;
    const listId = this.deps.labelListId();
    if (w && w.displaySetInstanceUID === vol.displaySetInstanceUID && w.listId === listId && this.deps.bridge.listSegmentations().some((s) => s.segmentationId === w.id)) {
      return w.id;
    }
    const manifest = sam().manifest;
    const id = await this.deps.bridge.writeLabelmap({
      labels: new Uint8Array(vol.dims[0] * vol.dims[1] * vol.dims[2]),
      dims: vol.dims,
      name: WORKING_NAME,
      segments: [spec],
      ...(manifest ? { algorithm: { name: manifest.name, version: manifest.version, type: 'SEMIAUTOMATIC' as const } } : {}),
      displaySetInstanceUID: vol.displaySetInstanceUID,
    });
    this.working = { id, displaySetInstanceUID: vol.displaySetInstanceUID, listId };
    return id;
  }

  /**
   * Write masks into the target label of the working segmentation, as one
   * step of the viewer's undo history. Voxels of another label are left as
   * they are (overwrite.ts); returns how many were.
   */
  private async keepPlanes(vol: OhifVolume, spec: SegmentSpec, planes: { plane: ViewPlane; mask: Uint8Array }[]): Promise<number> {
    const id = await this.ensureWorking(vol, spec);
    let skipped = 0;
    const masks = planes.map(({ plane, mask }) => {
      const current = this.deps.bridge.readSegmentationPlane({ segmentationId: id, plane });
      const k = keptMask(current, mask, spec.index);
      skipped += k.skipped;
      return { plane, mask: k.mask };
    });
    const manifest = sam().manifest;
    await this.deps.bridge.writePlanesIntoSegmentation({
      segmentationId: id,
      segmentValue: spec.index,
      planes: masks,
      mode: KEEP_MODE,
      segment: spec,
      origin: 'semiautomatic',
      ...(manifest ? { algorithm: { name: manifest.name, version: manifest.version } } : {}),
    });
    this.readStructures();
    return skipped;
  }

  /** Keep the preview in the target segment. Returns the segment it went into, or null when nothing was kept. */
  async keep(): Promise<SegmentSpec | null> {
    const p = sam().preview;
    if (!p) return null;
    let vol: OhifVolume;
    try {
      vol = await this.deps.loadVolume();
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return null;
    }
    const plane = planeOf({ axis: p.orientation ?? 'axial', voxelAxis: p.voxelAxis ?? 2 }, p.sliceIndex);
    const { width: W, height: H } = planeSize(vol.dims, plane.axis);
    if (p.width !== W || p.height !== H) {
      this.deps.pushError(`The preview (${p.width}×${p.height}) does not match the slice (${W}×${H}). Start on the slice again.`);
      return null;
    }
    const spec = this.deps.target();
    // The prompts are used up: their marks leave the viewer first, so undo takes back the mask before them.
    this.deps.bridge.removeAnnotations(this.state.planePrompts.map((x) => x.uid));
    let skipped: number;
    try {
      skipped = await this.keepPlanes(vol, spec, [{ plane, mask: p.mask }]);
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return null;
    }
    this.dropPreview();
    setSam({ preview: null, prompts: [] });
    this.set({
      planePrompts: [],
      lastKept: { plane, mask: p.mask, width: p.width, height: p.height, spec },
      kept: true,
      note:
        `Kept in ${spec.label} on ${plane.orientation} slice ${plane.index + 1}.` +
        (skipped ? ` ${skipped} voxels of another label were left as they are.` : ''),
    });
    this.deps.audit('SAM mask kept in the working segmentation');
    return spec;
  }

  /* ------------------------- Discard and Clear ------------------------ */

  discard(): void {
    this.dropPreview();
    // The same prompts would draw it again: Discard leaves them for an edit, and waits for one.
    this.decodedKey = JSON.stringify(this.state.planePrompts.map((p) => p.prompt));
    setSam({ preview: null });
  }

  /** Clear: the prompts leave the viewer too, not only this list (F-09). */
  clear(): void {
    this.deps.bridge.removeAnnotations(this.state.planePrompts.map((p) => p.uid));
    this.set({ planePrompts: [] });
    this.dropPreview();
    setSam({ prompts: [], preview: null });
  }

  removePrompt(i: number): void {
    const p = this.state.planePrompts[i];
    if (p) this.deps.bridge.removeAnnotations([p.uid]);
  }

  /* --------------------------- Undo and Redo -------------------------- */

  undo(): void {
    if (!this.deps.bridge.undo()) this.set({ note: 'Nothing to undo.' });
    else this.set({ lastKept: null, note: null });
  }

  redo(): void {
    if (!this.deps.bridge.redo()) this.set({ note: 'Nothing to redo.' });
    else this.set({ note: null });
  }

  /* ---------------------------- Propagate ----------------------------- */

  /**
   * Carry a mask to the neighbouring slices of its plane: each slice is
   * encoded and decoded with the previous slice's mask outline as a box
   * prompt, and stops in a direction once the mask is empty. Starts from
   * the preview (kept with it) or from the last mask kept. Shows slices done
   * of the total and the time left; Cancel stops after the slice under way
   * and keeps what is done. Written into the same label, as one undo step.
   * Returns the segment written into when it started from the preview.
   */
  async propagate(radius: number): Promise<SegmentSpec | null> {
    const s = sam();
    if (!s.modelLoaded || !s.manifest || !s.encoderBytes || !s.decoderBytes) {
      this.deps.pushError('Load a SAM model first.');
      return null;
    }
    const fromPreview: KeptMask | null = s.preview
      ? {
          plane: planeOf({ axis: s.preview.orientation ?? 'axial', voxelAxis: s.preview.voxelAxis ?? 2 }, s.preview.sliceIndex),
          mask: s.preview.mask,
          width: s.preview.width,
          height: s.preview.height,
          spec: this.deps.target(),
        }
      : null;
    const start = fromPreview ?? this.state.lastKept;
    if (!start) {
      this.deps.pushError('Keep a mask first.');
      return null;
    }
    let vol: OhifVolume;
    try {
      vol = await this.deps.loadVolume();
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return null;
    }
    const initialBox = bboxOfMask(start.mask, start.width, start.height);
    if (!initialBox) {
      this.deps.pushError('The mask is empty: nothing to carry to the next slices.');
      return null;
    }
    if (fromPreview) {
      this.deps.bridge.removeAnnotations(this.state.planePrompts.map((x) => x.uid));
      this.dropPreview();
      this.set({ planePrompts: [] });
      setSam({ preview: null, prompts: [] });
    }
    const order = neighbourPlanes(vol.dims, start.plane, radius);
    const planes: { plane: ViewPlane; mask: Uint8Array }[] = fromPreview ? [{ plane: start.plane, mask: start.mask }] : [];
    const run = newRun();
    this.run = run;
    const startedAt = Date.now();
    const label = 'Carrying the mask to the next slices';
    this.set({ note: null });
    setSam({ busy: { stage: 'encoding', label, done: 0, total: order.length, startedAt } });
    // Each direction goes on from its own last mask, and stops at its own end.
    const boxes = new Map<number, Box | null>([
      [1, initialBox],
      [-1, initialBox],
    ]);
    let done = 0;
    let failed: string | null = null;
    try {
      const api = this.deps.api();
      for (const z of order) {
        if (run.cancelled) break;
        const dir = z > start.plane.index ? 1 : -1;
        const box = boxes.get(dir);
        if (box) {
          const slice = planeSlice(vol, { ...start.plane, index: z });
          if (slice) {
            const enc = await api.encode({
              kind: 'encode',
              manifest: s.manifest,
              encoderBytes: s.encoderBytes,
              ...(s.encoderExternalData ? { encoderExternalData: s.encoderExternalData } : {}),
              pixels: slice.pixels,
              inputMode: 'gray',
              width: slice.width,
              height: slice.height,
            });
            const dec = await api.decode({
              kind: 'decode',
              manifest: s.manifest,
              decoderBytes: s.decoderBytes,
              ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
              embedding: enc.embedding,
              prompts: [{ kind: 'box', xyxy: [box.x0, box.y0, box.x1, box.y1] }],
              width: slice.width,
              height: slice.height,
            });
            const next = bboxOfMask(dec.mask, dec.width, dec.height);
            boxes.set(dir, next);
            if (next) planes.push({ plane: { ...start.plane, index: z }, mask: dec.mask });
          }
        }
        done++;
        setSam({ busy: { stage: 'encoding', label, done, total: order.length, startedAt } });
      }
    } catch (e) {
      failed = (e as Error).message;
    } finally {
      if (this.run === run) this.run = null;
    }
    let skipped = 0;
    try {
      if (planes.length) skipped = await this.keepPlanes(vol, start.spec, planes);
    } catch (e) {
      failed = failed ?? (e as Error).message;
    }
    setSam({ busy: null });
    if (fromPreview) this.set({ lastKept: start, kept: true });
    if (planes.length) this.set({ kept: true });
    const what = `${planes.length} ${planes.length === 1 ? 'slice' : 'slices'} kept in ${start.spec.label}`;
    const extra = skipped ? ` ${skipped} voxels of another label were left as they are.` : '';
    if (failed) this.deps.pushError(`Carrying the mask stopped: ${failed}`);
    this.set({
      note: run.cancelled
        ? `Stopped after ${done} of ${order.length} slices. ${what}.${extra}`
        : `${what} (${done} of ${order.length} slices looked at).${extra}`,
    });
    this.deps.audit(`SAM mask carried to ${planes.length} slices`);
    return fromPreview ? start.spec : null;
  }

  /* -------------------------- Cancel and Forget ----------------------- */

  cancel(): void {
    const run = this.run;
    if (!run) return;
    run.cancel();
    // An encode is one long call into the worker: stop the worker. A propagation stops after its slice.
    const busy = sam().busy;
    if (busy?.stage === 'encoding' && busy.total === undefined) {
      this.deps.stopWorker();
      setSam({ busy: null });
    }
  }

  /** Unload the model: what runs stops, the preview and the worker go. */
  forget(): void {
    this.run?.cancel();
    this.dropPreview();
    this.deps.stopWorker();
    this.set({ planePrompts: [], lastKept: null, kept: false, note: null });
    setSam({
      modelLoaded: false,
      modelName: null,
      manifest: null,
      encoderBytes: null,
      decoderBytes: null,
      encoderExternalData: null,
      decoderExternalData: null,
      embedding: null,
      preview: null,
      prompts: [],
      busy: null,
    });
  }
}
