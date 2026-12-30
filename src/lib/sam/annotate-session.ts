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
import { bboxOfMask, DEFAULT_AREA_FACTOR, directionText, pendingFrom, walkPropagation, withoutViewed, type ToCheck } from '../assist/propagate';
import { setSliceMarks } from '../review/slice-marks';

/** The name of the one segmentation SAM annotate keeps its structures in, per series. */
const WORKING_NAME = 'SAM annotation';

/** A slice to check leaves the list once it has been the slice shown this long (#130). */
const VIEWED_MS = 1000;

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
  /** Slices the last propagation wrote that are still to be looked at (#130), or null. */
  toCheck: ToCheck | null;
}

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

const sam = () => useAppStore.getState().sam;
const setSam = (patch: Parameters<ReturnType<typeof useAppStore.getState>['setSam']>[0]) => useAppStore.getState().setSam(patch);

export class SamAnnotateSession {
  private state: SessionState = { planePrompts: [], updating: false, lastKept: null, kept: false, note: null, structures: [], toCheck: null };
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
  /** Following the slice shown while there are slices to check. */
  private offSlices: (() => void) | null = null;
  private viewedTimer: ReturnType<typeof setTimeout> | undefined;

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
    this.showToCheck(null);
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
    else {
      this.set({ lastKept: null, note: null });
      this.pruneToCheck();
    }
  }

  redo(): void {
    if (!this.deps.bridge.redo()) this.set({ note: 'Nothing to redo.' });
    else this.set({ note: null });
  }

  /* ---------------------------- Propagate ----------------------------- */

  /**
   * Carry the last kept mask to the neighbouring slices of its plane (#130,
   * the walk in lib/assist/propagate.ts): each direction on its own, each
   * slice encoded and decoded with the outline of the mask before it as a
   * box prompt, stopping where the mask comes back empty or its area jumps
   * by more than `areaFactor`. Slices that already hold the label are left
   * as they are and prompt the slices after them. Starts from what the
   * label of the last Keep holds on its slice now (nothing once it was
   * undone); a preview is kept first (the panel offers Propagate only then).
   * Shows slices done of the total and the time left; Cancel stops within
   * the slice under way and keeps what is done; Forget stops at once.
   * Written into the same label, as one undo step; the slices written are
   * marked "to check" on the slice map. Refused while the view is oblique.
   */
  async propagate(radius: number, opts: { areaFactor?: number } = {}): Promise<void> {
    const s = sam();
    if (!s.modelLoaded || !s.manifest || !s.encoderBytes || !s.decoderBytes) {
      this.deps.pushError('Load a SAM model first.');
      return;
    }
    if (this.run) return;
    let vol: OhifVolume;
    try {
      vol = await this.deps.loadVolume();
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    // An oblique view gets the viewer's own refusal; another series or no slice shown does not stop a run on the kept plane.
    try {
      await this.deps.bridge.getViewPlane(vol.displaySetInstanceUID);
    } catch (e) {
      if (/oblique/i.test((e as Error).message)) {
        this.deps.pushError(`SAM: ${(e as Error).message}`);
        return;
      }
    }
    let start: StartMask | null = null;
    if (this.state.lastKept) {
      start = this.keptNow(vol, this.state.lastKept);
      if (!start) this.set({ lastKept: null });
    }
    if (!start || !this.working) {
      this.deps.pushError('Keep a mask first.');
      return;
    }
    if (!bboxOfMask(start.mask, start.width, start.height)) {
      this.deps.pushError('The mask is empty: nothing to carry to the next slices.');
      return;
    }
    const run = newRun();
    this.run = run;
    const origin = start.plane;
    const spec = start.spec;
    const segmentationId = this.working.id;
    const areaFactor = opts.areaFactor ?? DEFAULT_AREA_FACTOR;
    const count = vol.dims[origin.axis];
    const startedAt = Date.now();
    const label = 'Carrying the mask to the next slices';
    this.set({ note: null });
    setSam({ busy: { stage: 'encoding', label, done: 0, total: neighbourPlanes(vol.dims, origin, radius).length, startedAt } });
    const api = this.deps.api();
    const manifest = s.manifest;
    const result = await walkPropagation(
      { origin: origin.index, count, radius, width: start.width, height: start.height, start: start.mask, areaFactor },
      {
        existing: (index) => {
          try {
            const m = this.deps.bridge.readSegmentationPlane({ segmentationId, segmentValue: spec.index, plane: { ...origin, index } });
            return m.some((v) => v === 1) ? Uint8Array.from(m) : null;
          } catch {
            return null;
          }
        },
        segment: async (index, box) => {
          const slice = planeSlice(vol, { ...origin, index });
          if (!slice) return null;
          // Forget stops the worker: a call under way never answers, so each one also ends on Cancel / Forget.
          const enc = await Promise.race([
            api.encode({
              kind: 'encode',
              manifest,
              encoderBytes: s.encoderBytes!,
              ...(s.encoderExternalData ? { encoderExternalData: s.encoderExternalData } : {}),
              pixels: slice.pixels,
              inputMode: 'gray',
              width: slice.width,
              height: slice.height,
            }),
            run.stopped,
          ]);
          if (enc === STOPPED) return null;
          const dec = await Promise.race([
            api.decode({
              kind: 'decode',
              manifest,
              decoderBytes: s.decoderBytes!,
              ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
              embedding: enc.embedding,
              prompts: [{ kind: 'box', xyxy: [box.x0, box.y0, box.x1, box.y1] }],
              width: slice.width,
              height: slice.height,
            }),
            run.stopped,
          ]);
          return dec === STOPPED ? null : dec.mask;
        },
        cancelled: () => run.cancelled,
        progress: (done, total) => setSam({ busy: { stage: 'encoding', label, done, total, startedAt } }),
      }
    );
    let failed = result.failed;
    let skipped = 0;
    const planes = result.planes.map((p) => ({ plane: { ...origin, index: p.index }, mask: p.mask }));
    let written = false;
    try {
      if (planes.length) {
        skipped = (await this.keepPlanes(vol, spec, planes)).skipped;
        written = true;
      }
    } catch (e) {
      failed = failed ?? (e as Error).message;
    }
    setSam({ busy: null });
    const n = written ? planes.length : 0;
    if (n) {
      this.set({ kept: true });
      this.markToCheck({ segmentationId, segmentIndex: spec.index, axis: origin.axis, origin: origin.index, slices: planes.map((p) => p.plane.index) });
    }
    const what = `${n} ${n === 1 ? 'slice' : 'slices'} kept in ${spec.label}`;
    const drawn = result.directions.reduce((k, d) => k + d.drawn.length, 0);
    const extra =
      (drawn ? ` ${drawn} ${drawn === 1 ? 'slice' : 'slices'} that already held ${spec.label} ${drawn === 1 ? 'was' : 'were'} left as drawn.` : '') +
      (skipped ? ` ${skipped} voxels of another label were left as they are.` : '');
    if (failed) this.deps.pushError(`Carrying the mask stopped: ${failed}`);
    const ways = result.directions.map((d) => directionText(d, { count, radius, areaFactor })).join(' ');
    this.set({ note: run.cancelled ? `Stopped after ${result.done} of ${result.total} slices. ${what}.${extra}` : `${what}. ${ways}${extra}` });
    this.deps.audit(`SAM mask carried to ${n} slices`);
    this.endRun(run);
  }

  /* ------------------------- The slices to check ------------------------ */

  /** Slices a run wrote, marked "to check" on the slice map; a later run of the same label adds to them. */
  private markToCheck(next: ToCheck): void {
    const prev = this.state.toCheck;
    const same = prev && prev.segmentationId === next.segmentationId && prev.segmentIndex === next.segmentIndex && prev.axis === next.axis;
    if (prev && !same) this.showToCheck(null);
    const slices = [...new Set([...(same ? prev.slices : []), ...next.slices])].sort((a, b) => a - b);
    this.showToCheck({ ...next, slices });
  }

  /** The list, on the slice map and in the state; empty or null clears both. */
  private showToCheck(list: ToCheck | null): void {
    const prev = this.state.toCheck;
    if (prev && (!list || list.segmentationId !== prev.segmentationId || list.segmentIndex !== prev.segmentIndex || list.axis !== prev.axis)) {
      setSliceMarks({ segmentationId: prev.segmentationId, segmentIndex: prev.segmentIndex, axis: prev.axis, slices: [] });
    }
    const shown = list && list.slices.length ? list : null;
    if (shown) setSliceMarks({ segmentationId: shown.segmentationId, segmentIndex: shown.segmentIndex, axis: shown.axis, slices: shown.slices });
    else if (list) setSliceMarks({ segmentationId: list.segmentationId, segmentIndex: list.segmentIndex, axis: list.axis, slices: [] });
    this.set({ toCheck: shown });
    if (shown && !this.offSlices) {
      // A slice leaves the list once it has been the slice shown for VIEWED_MS.
      this.offSlices = this.deps.bridge.subscribe((e) => {
        // An undo in the viewer (its button, Ctrl+Z) can take a run back: its slices leave the list.
        if (e.type === 'segmentations-changed') {
          const l = this.state.toCheck;
          if (l && (!e.segmentationId || e.segmentationId === l.segmentationId)) this.pruneToCheck();
          return;
        }
        if (e.type !== 'slice-changed') return;
        clearTimeout(this.viewedTimer);
        const l = this.state.toCheck;
        if (!l || e.axis !== l.axis || !l.slices.includes(e.index)) return;
        this.viewedTimer = setTimeout(() => {
          const now = this.state.toCheck;
          if (now) this.showToCheck(withoutViewed(now, e.index));
        }, VIEWED_MS);
      });
    } else if (!shown) {
      this.stopWatchingSlices();
    }
  }

  /**
   * Keep on the list only the slices that still hold the label: an undo of a
   * run empties the slices it wrote, so they leave the list, and the slices
   * of an earlier run stay. The segmentation gone clears the list.
   */
  private pruneToCheck(): void {
    const l = this.state.toCheck;
    if (!l) return;
    let still: number[];
    try {
      still = l.slices.filter((index) =>
        this.deps.bridge
          .readSegmentationPlane({ segmentationId: l.segmentationId, segmentValue: l.segmentIndex, plane: { axis: l.axis, index } })
          .some((v) => v === 1),
      );
    } catch {
      still = [];
    }
    if (still.length !== l.slices.length) this.showToCheck({ ...l, slices: still });
  }

  private stopWatchingSlices(): void {
    clearTimeout(this.viewedTimer);
    this.offSlices?.();
    this.offSlices = null;
  }

  /** "Accept all": every slice to check is taken as it is. */
  acceptAll(): void {
    if (!this.state.toCheck) return;
    this.showToCheck(null);
    this.set({ note: null });
  }

  /**
   * "Remove from this slice on": the label leaves the slices still to check
   * from the slice shown outward, on that side of the slice it was carried
   * from (one undo step). Slices it had before the run are not among them.
   */
  async removeFromHere(): Promise<void> {
    const list = this.state.toCheck;
    if (!list) return;
    let vol: OhifVolume;
    let plane: ViewPlane;
    try {
      vol = await this.deps.loadVolume();
      plane = await this.deps.bridge.getViewPlane(vol.displaySetInstanceUID);
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    if (plane.axis !== list.axis) {
      this.set({ note: 'Show a slice of the plane the mask was carried along first.' });
      return;
    }
    const from = pendingFrom(list, plane.index);
    if (!from) {
      this.set({ note: `Go to a slice on one side of slice ${list.origin + 1} first.` });
      return;
    }
    if (!from.length) {
      this.set({ note: 'No slices to check from this slice on.' });
      return;
    }
    const { width, height } = planeSize(vol.dims, list.axis);
    try {
      // "replace" with an empty mask takes the label off the plane and leaves every other label as it is.
      await this.deps.bridge.writePlanesIntoSegmentation({
        segmentationId: list.segmentationId,
        segmentValue: list.segmentIndex,
        planes: from.map((index) => ({ plane: { axis: list.axis, index, orientation: plane.orientation }, mask: new Uint8Array(width * height) })),
        mode: 'replace',
      });
    } catch (e) {
      this.deps.pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    this.readStructures();
    this.showToCheck({ ...list, slices: list.slices.filter((x) => !from.includes(x)) });
    this.set({ note: `Removed from ${from.length} ${from.length === 1 ? 'slice' : 'slices'} (slices ${from[0]! + 1} to ${from.at(-1)! + 1}).` });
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
    this.showToCheck(null);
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
