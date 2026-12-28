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
import { KEEP_MODE, keptAfterWrite } from './overwrite';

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

/** What the session uses of the SAM worker (prepareDecoder when it has it). */
export type SessionWorkerApi = Pick<SamApi, 'encode' | 'decode'> & Partial<Pick<SamApi, 'prepareDecoder'>>;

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

/** Where the last mask was kept: Propagate starts from what that label holds there now (undone, it holds nothing). */
export interface KeptMask {
  plane: ViewPlane;
  spec: SegmentSpec;
  segmentationId: string;
}

/** The mask a propagation starts from. */
interface StartMask {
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
  /** The wait after the last change of a prompt, while it runs: the preview on show may be of older prompts. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Bumped by Discard, Clear, Keep and Start: a decode that started before
   * shows nothing when it ends (its prompts were thrown away or used up).
   */
  private generation = 0;
  /** A change of a prompt came while a run used the worker: the preview is worked out once it ends. */
  private refreshAfterRun = false;
  /** Settles when the worker is stopped: a call into it then never answers. */
  private workerStop = newRun();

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
    const gen = this.generation;
    const plane = planeOf(emb, emb.index);
    let vol: OhifVolume;
    let on: PlanePrompt[];
    try {
      vol = await this.deps.loadVolume();
      on = promptsOnPlane(await this.deps.bridge.listPrompts(vol.displaySetInstanceUID), plane);
    } catch {
      return; // the viewer is restarting; the next change reads again
    }
    if (sam().embedding !== emb || this.generation !== gen) return;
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
      const res = await Promise.race([
        this.deps.api().decode({
          kind: 'decode',
          manifest: s.manifest,
          decoderBytes: s.decoderBytes,
          ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
          embedding: emb.bytes,
          prompts: on.map((p) => p.prompt),
          width: slice.width,
          height: slice.height,
        }) as Promise<SamMaskResult>,
        this.workerStop.stopped,
      ]);
      if (res === STOPPED) return;
      // Started again on another slice, or the prompts were discarded, cleared or kept meanwhile: this mask is not wanted.
      if (sam().embedding !== emb || this.generation !== gen) return;
      await this.showPreview(vol, plane, res.mask);
      if (this.generation !== gen) {
        this.dropPreview();
        return;
      }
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
   * more after it. Not beside a propagation (one worker): once it ends.
   */
  refreshPreview = async (): Promise<void> => {
    // Until the preview matches the prompts again, Keep and Propagate wait (they would use an older mask).
    this.set({ updating: true });
    if (this.run) {
      this.refreshAfterRun = true;
      return;
    }
    if (this.decoding) {
      this.decodeAgain = true;
      return;
    }
    this.decoding = true;
    try {
      await this.updatePreview();
    } finally {
      this.decoding = false;
      if (this.decodeAgain) {
        this.decodeAgain = false;
        void this.refreshPreview();
      } else if (this.timer === undefined && !this.refreshAfterRun) this.set({ updating: false });
      // A change heard during the decode waits out its timer: the preview stays "updating" until then.
    }
  };

  /** The prompts were changed in the viewer: the preview is worked out again once they rest. */
  private promptsChanged(): void {
    this.set({ updating: true });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refreshPreview();
    }, PREVIEW_DEBOUNCE_MS);
  }

  /** Once a slice is started: every change of a mark in the viewer updates the preview. Returns the stop. */
  watchPrompts(): () => void {
    const off = this.deps.bridge.subscribe((e: BridgeEvent) => {
      if (e.type === 'measurements-changed') this.promptsChanged();
    });
    void this.refreshPreview();
    return () => {
      clearTimeout(this.timer);
      this.timer = undefined;
      off();
    };
  }

  /** A change of the prompts is waiting or being worked out: the preview on show may be of older prompts. */
  private pending(): boolean {
    return this.state.updating || this.timer !== undefined || this.decoding;
  }

  /** The prompts on `plane` as the viewer has them now (not as last heard). */
  private async promptsNow(vol: OhifVolume, plane: ViewPlane): Promise<PlanePrompt[]> {
    return promptsOnPlane(await this.deps.bridge.listPrompts(vol.displaySetInstanceUID), plane);
  }

  /** The run under way ended: a change of the prompts heard meanwhile is worked out now. */
  private endRun(run: Run): void {
    if (this.run === run) this.run = null;
    if (!this.run && this.refreshAfterRun) {
      this.refreshAfterRun = false;
      void this.refreshPreview();
    }
  }

  /** The panel goes away: its preview layer and the worker go with it. */
  dispose(): void {
    this.dropPreview();
    this.stopWorker();
  }

  /** Stop the worker; whatever waits on it is told. */
  private stopWorker(): void {
    this.deps.stopWorker();
    this.workerStop.cancel();
    this.workerStop = newRun();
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
    this.generation++;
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
      // The decoder is made while the first prompt is placed, so the first preview does not wait for it.
      // A failure here is left to that decode, which says why.
      if (s.decoderBytes) {
        this.deps
          .api()
          .prepareDecoder?.({ manifest: s.manifest, decoderBytes: s.decoderBytes, ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}) })
          ?.catch(() => undefined);
      }
    } catch (e) {
      const err = e as Error;
      this.deps.pushError(`SAM encode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
    } finally {
      this.endRun(run);
      if (sam().busy?.stage === 'encoding') setSam({ busy: null });
    }
  }

  /* ------------------------------- Keep ------------------------------- */

  /** The working segmentation of the series (one for all structures), made on the first Keep. */
  private async ensureWorking(vol: OhifVolume): Promise<string> {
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
      // No segment yet: the first Keep adds it inside its own undo step, so undoing it leaves no empty segment.
      segments: [],
      empty: true,
      ...(manifest ? { algorithm: { name: manifest.name, version: manifest.version, type: 'SEMIAUTOMATIC' as const } } : {}),
      displaySetInstanceUID: vol.displaySetInstanceUID,
    });
    this.working = { id, displaySetInstanceUID: vol.displaySetInstanceUID, listId };
    return id;
  }

  /**
   * Write masks into the target label of the working segmentation, as one
   * step of the viewer's undo history. Voxels of another label, or of a
   * value that is no segment, are left as they are (overwrite.ts); returns
   * the segmentation and how many voxels were left so, read back after the
   * write.
   */
  private async keepPlanes(vol: OhifVolume, spec: SegmentSpec, planes: { plane: ViewPlane; mask: Uint8Array }[]): Promise<{ id: string; skipped: number }> {
    const id = await this.ensureWorking(vol);
    const manifest = sam().manifest;
    await this.deps.bridge.writePlanesIntoSegmentation({
      segmentationId: id,
      segmentValue: spec.index,
      planes,
      mode: KEEP_MODE,
      segment: spec,
      origin: 'semiautomatic',
      ...(manifest ? { algorithm: { name: manifest.name, version: manifest.version } } : {}),
    });
    let skipped = 0;
    for (const { plane, mask } of planes) {
      skipped += keptAfterWrite(this.deps.bridge.readSegmentationPlane({ segmentationId: id, segmentValue: spec.index, plane }), mask).skipped;
    }
    this.readStructures();
    return { id, skipped };
  }

  /**
   * Keep the preview in the target segment. Only a preview of the prompts
   * in the viewer now: while a new one is worked out, or when the prompts
   * changed since, nothing is kept (the new preview is worked out). Returns
   * the segment it went into, or null when nothing was kept.
   */
  async keep(): Promise<SegmentSpec | null> {
    const p = sam().preview;
    if (!p) return null;
    let vol: OhifVolume;
    let on: PlanePrompt[];
    const plane = planeOf({ axis: p.orientation ?? 'axial', voxelAxis: p.voxelAxis ?? 2 }, p.sliceIndex);
    try {
      vol = await this.deps.loadVolume();
      on = await this.promptsNow(vol, plane);
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return null;
    }
    if (!this.previewIsOf(p, on)) {
      this.set({ note: 'The prompts changed. Keep the new preview once it is shown.' });
      void this.refreshPreview();
      return null;
    }
    const { width: W, height: H } = planeSize(vol.dims, plane.axis);
    if (p.width !== W || p.height !== H) {
      this.deps.pushError(`The preview (${p.width}×${p.height}) does not match the slice (${W}×${H}). Start on the slice again.`);
      return null;
    }
    const spec = this.deps.target();
    // Used up: a decode of these prompts that is still running shows nothing.
    this.generation++;
    // The prompts are used up: their marks leave the viewer first, so undo takes back the mask before them.
    this.deps.bridge.removeAnnotations(on.map((x) => x.uid));
    let kept: { id: string; skipped: number };
    try {
      kept = await this.keepPlanes(vol, spec, [{ plane, mask: p.mask }]);
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return null;
    }
    this.dropPreview();
    setSam({ preview: null, prompts: [] });
    this.set({
      planePrompts: [],
      lastKept: { plane, spec, segmentationId: kept.id },
      kept: true,
      note:
        `Kept in ${spec.label} on ${plane.orientation} slice ${plane.index + 1}.` +
        (kept.skipped ? ` ${kept.skipped} voxels of another label were left as they are.` : ''),
    });
    this.deps.audit('SAM mask kept in the working segmentation');
    return spec;
  }

  /** The preview on show is the one of these prompts, worked out since their last change. */
  private previewIsOf(p: NonNullable<ReturnType<typeof sam>['preview']>, on: PlanePrompt[]): boolean {
    return !this.pending() && sam().preview === p && JSON.stringify(on.map((x) => x.prompt)) === this.decodedKey;
  }

  /* ------------------------- Discard and Clear ------------------------ */

  discard(): void {
    this.generation++;
    this.dropPreview();
    // The same prompts would draw it again: Discard leaves them for an edit, and waits for one.
    this.decodedKey = JSON.stringify(this.state.planePrompts.map((p) => p.prompt));
    setSam({ preview: null });
  }

  /** Clear: the prompts leave the viewer too, not only this list (F-09), as the viewer has them now. */
  async clear(): Promise<void> {
    const uids = new Set(this.state.planePrompts.map((p) => p.uid));
    const emb = sam().embedding;
    if (emb) {
      try {
        const vol = await this.deps.loadVolume();
        for (const p of await this.promptsNow(vol, planeOf(emb, emb.index))) uids.add(p.uid);
      } catch {
        /* the viewer is restarting: the marks heard of go */
      }
    }
    // Thrown away: a decode of these prompts that is still running shows nothing (one shown meanwhile goes below).
    this.generation++;
    this.deps.bridge.removeAnnotations([...uids]);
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
   * prompt, and stops in a direction once the mask is empty (the slices left
   * that way leave the total). Starts from the preview (kept with it), only
   * once it matches the prompts in the viewer, or else from what the label
   * of the last Keep holds on its slice now (nothing once it was undone).
   * Shows slices done of the total and the time left; Cancel stops after the
   * slice under way and keeps what is done; Forget stops at once. Written
   * into the same label, as one undo step. Returns the segment written into
   * when it started from the preview.
   */
  async propagate(radius: number): Promise<SegmentSpec | null> {
    const s = sam();
    if (!s.modelLoaded || !s.manifest || !s.encoderBytes || !s.decoderBytes) {
      this.deps.pushError('Load a SAM model first.');
      return null;
    }
    if (this.run) return null;
    let vol: OhifVolume;
    try {
      vol = await this.deps.loadVolume();
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return null;
    }
    let start: StartMask | null = null;
    let fromPreview = false;
    let on: PlanePrompt[] = [];
    const p = s.preview;
    if (p) {
      // A preview of older prompts is not carried: wait for the one of the prompts in the viewer.
      const plane = planeOf({ axis: p.orientation ?? 'axial', voxelAxis: p.voxelAxis ?? 2 }, p.sliceIndex);
      if (this.pending()) {
        this.set({ note: 'Wait for the preview to match the prompts.' });
        return null;
      }
      try {
        on = await this.promptsNow(vol, plane);
      } catch (e) {
        this.deps.pushError(`SAM: ${(e as Error).message}`);
        return null;
      }
      if (!this.previewIsOf(p, on)) {
        this.set({ note: 'Wait for the preview to match the prompts.' });
        void this.refreshPreview();
        return null;
      }
      start = { plane, mask: p.mask, width: p.width, height: p.height, spec: this.deps.target() };
      fromPreview = true;
    } else if (this.state.lastKept) {
      start = this.keptNow(vol, this.state.lastKept);
      if (!start) this.set({ lastKept: null });
    }
    if (!start) {
      this.deps.pushError('Keep a mask first.');
      return null;
    }
    const initialBox = bboxOfMask(start.mask, start.width, start.height);
    if (!initialBox) {
      this.deps.pushError('The mask is empty: nothing to carry to the next slices.');
      return null;
    }
    const run = newRun();
    this.run = run;
    if (fromPreview) {
      this.generation++;
      this.deps.bridge.removeAnnotations(on.map((x) => x.uid));
      this.dropPreview();
      this.set({ planePrompts: [] });
      setSam({ preview: null, prompts: [] });
    }
    const origin = start.plane;
    const order = neighbourPlanes(vol.dims, origin, radius);
    const dirOf = (z: number) => (z > origin.index ? 1 : -1);
    const planes: { plane: ViewPlane; mask: Uint8Array }[] = fromPreview ? [{ plane: origin, mask: start.mask }] : [];
    const startedAt = Date.now();
    const label = 'Carrying the mask to the next slices';
    let total = order.length;
    this.set({ note: null });
    setSam({ busy: { stage: 'encoding', label, done: 0, total, startedAt } });
    // Each direction goes on from its own last mask, and stops at its own end.
    const boxes = new Map<number, Box | null>([
      [1, initialBox],
      [-1, initialBox],
    ]);
    let done = 0;
    let failed: string | null = null;
    try {
      const api = this.deps.api();
      for (let i = 0; i < order.length; i++) {
        if (run.cancelled) break;
        const z = order[i]!;
        const dir = dirOf(z);
        const box = boxes.get(dir);
        // That way already ended: its slices left the total when it did.
        if (!box) continue;
        const slice = planeSlice(vol, { ...origin, index: z });
        if (slice) {
          // Forget stops the worker: a call under way never answers, so each one also ends on Cancel / Forget.
          const enc = await Promise.race([
            api.encode({
              kind: 'encode',
              manifest: s.manifest,
              encoderBytes: s.encoderBytes,
              ...(s.encoderExternalData ? { encoderExternalData: s.encoderExternalData } : {}),
              pixels: slice.pixels,
              inputMode: 'gray',
              width: slice.width,
              height: slice.height,
            }),
            run.stopped,
          ]);
          if (enc === STOPPED) break;
          const dec = await Promise.race([
            api.decode({
              kind: 'decode',
              manifest: s.manifest,
              decoderBytes: s.decoderBytes,
              ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
              embedding: enc.embedding,
              prompts: [{ kind: 'box', xyxy: [box.x0, box.y0, box.x1, box.y1] }],
              width: slice.width,
              height: slice.height,
            }),
            run.stopped,
          ]);
          if (dec === STOPPED) break;
          const next = bboxOfMask(dec.mask, dec.width, dec.height);
          boxes.set(dir, next);
          if (next) planes.push({ plane: { ...origin, index: z }, mask: dec.mask });
          // The structure ended this way: the slices further on are not looked at.
          else total -= order.slice(i + 1).filter((x) => dirOf(x) === dir).length;
        }
        done++;
        setSam({ busy: { stage: 'encoding', label, done, total, startedAt } });
      }
    } catch (e) {
      failed = (e as Error).message;
    }
    let skipped = 0;
    let keptIn: string | null = null;
    try {
      if (planes.length) {
        const k = await this.keepPlanes(vol, start.spec, planes);
        skipped = k.skipped;
        keptIn = k.id;
      }
    } catch (e) {
      failed = failed ?? (e as Error).message;
    }
    setSam({ busy: null });
    if (fromPreview && keptIn) this.set({ lastKept: { plane: origin, spec: start.spec, segmentationId: keptIn }, kept: true });
    if (planes.length) this.set({ kept: true });
    const what = `${planes.length} ${planes.length === 1 ? 'slice' : 'slices'} kept in ${start.spec.label}`;
    const extra = skipped ? ` ${skipped} voxels of another label were left as they are.` : '';
    if (failed) this.deps.pushError(`Carrying the mask stopped: ${failed}`);
    this.set({
      note: run.cancelled
        ? `Stopped after ${done} of ${total} slices. ${what}.${extra}`
        : `${what} (${done} of ${total} slices looked at).${extra}`,
    });
    this.deps.audit(`SAM mask carried to ${planes.length} slices`);
    this.endRun(run);
    return fromPreview ? start.spec : null;
  }

  /** What the label of a Keep holds on its slice now, or null when nothing (undone, erased, or the segmentation is gone). */
  private keptNow(vol: OhifVolume, k: KeptMask): StartMask | null {
    const w = this.working;
    if (!w || w.id !== k.segmentationId) return null;
    let mask: Uint8Array;
    try {
      mask = Uint8Array.from(this.deps.bridge.readSegmentationPlane({ segmentationId: k.segmentationId, segmentValue: k.spec.index, plane: k.plane }));
    } catch {
      return null;
    }
    if (!mask.some((v) => v === 1)) return null;
    const { width, height } = planeSize(vol.dims, k.plane.axis);
    return { plane: k.plane, mask, width, height, spec: k.spec };
  }

  /* -------------------------- Cancel and Forget ----------------------- */

  cancel(): void {
    const run = this.run;
    if (!run) return;
    run.cancel();
    // An encode is one long call into the worker: stop the worker. A propagation stops after its slice.
    const busy = sam().busy;
    if (busy?.stage === 'encoding' && busy.total === undefined) {
      this.stopWorker();
      setSam({ busy: null });
    }
  }

  /** Unload the model: what runs stops, the preview and the worker go. */
  forget(): void {
    this.run?.cancel();
    this.generation++;
    this.dropPreview();
    this.stopWorker();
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
