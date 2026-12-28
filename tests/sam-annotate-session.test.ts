/*
 * Segment with SAM (#127, #153): what the panel does with the viewer and the
 * SAM worker, driven with a stand-in viewer and worker (no model needed), on
 * the real chest CT of examples/real (IDC, de-identified).
 *
 * - The preview is worked out again after every change of a prompt, and
 *   Keep and Propagate wait while it is (M1, M2).
 * - A decode that ends after Discard, Clear, Keep or Start shows nothing (L1).
 * - Clear and Keep read the prompts from the viewer again first (L2).
 * - Carrying the mask: the total drops when a direction stops (L3); Forget
 *   ends it at once and nothing decodes beside it (L6); it starts from what
 *   the label holds now, not from a mask taken back (L5).
 * - The first Keep makes its segment inside its own undo step (L4), and the
 *   note counts voxels that are not a segment as left alone (L7).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SamAnnotateSession, type SessionBridge, type SessionWorkerApi } from '../src/lib/sam/annotate-session';
import { useAppStore } from '../src/lib/state/store';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { readPlaneFromSlices, writePlaneIntoSlices, type PlaneWriteMode, type ViewPlane } from '../src/lib/ohif/planes';
import type { BridgeEvent } from '../src/lib/ohif/bridge';
import type { OhifVolume, SegmentSpec, VoxelPrompt } from '../src/lib/ohif/bridge-core';
import type { SamDecodeRequest, SamEncodeRequest, SamManifest, SamPrompt } from '../src/lib/sam/types';

type Vec3 = [number, number, number];

let vol: OhifVolume;
beforeAll(async () => {
  const v = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
  vol = { ...v, dims: v.dims as Vec3, displaySetInstanceUID: 'DS1', imageIds: [] } as unknown as OhifVolume;
});

/** The started slice: axial, the middle of the CT (41 slices of 256 x 196). */
const Z = 20;

/* ----------------------------- the stand-in viewer ----------------------------- */

interface FakeSeg {
  label: string;
  scratch: boolean;
  segments: Map<number, string>;
  slices: Uint8Array[];
}

function fakeViewer(dims: Vec3) {
  const listeners = new Set<(e: BridgeEvent) => void>();
  const emit = (e: BridgeEvent) => [...listeners].forEach((cb) => cb(e));
  const prompts = new Map<string, VoxelPrompt>();
  const segs = new Map<string, FakeSeg>();
  const history: { id: string; before: { segments: Map<number, string>; slices: Uint8Array[] } }[] = [];
  const redoStack: typeof history = [];
  const calls: string[] = [];
  let n = 0;
  const snapshot = (s: FakeSeg) => ({ segments: new Map(s.segments), slices: s.slices.map((x) => x.slice()) });
  const seg = (id: string) => {
    const s = segs.get(id);
    if (!s) throw new Error('This segmentation is not in the viewer any more');
    return s;
  };
  const bridge: SessionBridge = {
    subscribe(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    async listPrompts() {
      return [...prompts.values()];
    },
    hideAnnotationText: () => undefined,
    removeAnnotations(uids) {
      let k = 0;
      for (const u of uids) if (prompts.delete(u)) k++;
      calls.push(`removeAnnotations:${uids.join(',')}`);
      if (k) emit({ type: 'measurements-changed' });
      return k;
    },
    removeSegmentation(id) {
      calls.push(`removeSegmentation:${segs.get(id)?.scratch ? 'preview' : id}`);
      return segs.delete(id);
    },
    async writeLabelmap(input) {
      const id = `seg${++n}`;
      const per = dims[0] * dims[1];
      const slices = Array.from({ length: dims[2] }, (_, k) => Uint8Array.from((input.labels as Uint8Array).subarray(k * per, (k + 1) * per)));
      // As OHIF 3.13: a segmentation always comes with a segment; one made empty loses it at once (bridge.ts).
      const segments = new Map<number, string>(input.segments.length ? input.segments.map((x) => [x.index, x.label]) : [[1, 'Segment 1']]);
      if ((input as { empty?: boolean }).empty) segments.clear();
      segs.set(id, { label: input.name, scratch: !!input.scratch, segments, slices });
      calls.push(`writeLabelmap:${input.scratch ? 'preview' : input.name}:${[...segments.keys()].join(',')}`);
      return id;
    },
    async writePlaneIntoSegmentation(input) {
      const s = seg(input.segmentationId);
      writePlaneIntoSlices(s.slices, dims, input.plane, input.mask, input.segmentValue, input.mode as PlaneWriteMode);
      return { segmentationId: input.segmentationId, changedVoxels: 1, addedSegment: false, token: 't', undoable: false };
    },
    async writePlanesIntoSegmentation(input) {
      const s = seg(input.segmentationId);
      const before = snapshot(s);
      const exists = s.segments.has(input.segmentValue);
      if (!exists) s.segments.set(input.segmentValue, input.segment?.label ?? `Segment ${input.segmentValue}`);
      const perPlane = input.planes.map((p) => writePlaneIntoSlices(s.slices, dims, p.plane, p.mask, input.segmentValue, input.mode));
      calls.push(`writePlanes:${input.planes.map((p) => p.plane.index).join(',')}`);
      if (!s.scratch) {
        history.push({ id: input.segmentationId, before });
        redoStack.length = 0;
      }
      emit({ type: 'segmentations-changed', source: 'bridge', token: 't', segmentationId: input.segmentationId } as BridgeEvent);
      return { segmentationId: input.segmentationId, changedVoxels: perPlane.reduce((a, b) => a + b, 0), addedSegment: !exists, token: 't', undoable: !s.scratch, perPlane };
    },
    readSegmentationPlane({ segmentationId, segmentValue, plane }) {
      const s = seg(segmentationId);
      return readPlaneFromSlices(s.slices, dims, plane, segmentValue, (v) => s.segments.has(v));
    },
    listSegmentations() {
      return [...segs.entries()]
        .filter(([, s]) => !s.scratch)
        .map(([id, s]) => ({ segmentationId: id, label: s.label, segments: [...s.segments].map(([index, label]) => ({ index, label })), displaySetInstanceUID: 'DS1' }));
    },
    /** The viewer's own undo (its button, Ctrl+Z in the viewer): the panel is not asked. */
    undo() {
      const h = history.pop();
      if (!h) return false;
      const s = seg(h.id);
      redoStack.push({ id: h.id, before: snapshot(s) });
      s.segments = h.before.segments;
      s.slices.forEach((x, k) => x.set(h.before.slices[k]!));
      emit({ type: 'segmentations-changed', segmentationId: h.id } as BridgeEvent);
      return true;
    },
    redo() {
      const h = redoStack.pop();
      if (!h) return false;
      const s = seg(h.id);
      history.push({ id: h.id, before: snapshot(s) });
      s.segments = h.before.segments;
      s.slices.forEach((x, k) => x.set(h.before.slices[k]!));
      return true;
    },
    renameSegment: () => false,
    async getViewPlane(): Promise<ViewPlane> {
      return { axis: 2, index: Z, orientation: 'axial' };
    },
  };
  return {
    bridge,
    calls,
    segs,
    history,
    /** A Probe placed (or moved) in the viewer at (x, y) of the started slice; the viewer tells of it. */
    probe(uid: string, x: number, y: number, opts: { quiet?: boolean } = {}) {
      prompts.set(uid, { uid, toolName: 'Probe', kind: 'point', points: [[x, y, Z]] });
      if (!opts.quiet) emit({ type: 'measurements-changed' });
    },
    /** The working segmentation (not the preview). */
    working(): FakeSeg | undefined {
      return [...segs.values()].find((s) => !s.scratch);
    },
    preview(): FakeSeg | undefined {
      return [...segs.values()].find((s) => s.scratch);
    },
    hasPrompt: (uid: string) => prompts.has(uid),
  };
}

/* ----------------------------- the stand-in worker ----------------------------- */

/** The mask SAM gives here: a 21 x 21 square around each positive point, a box filled. */
function maskFor(prompts: SamPrompt[], width: number, height: number): Uint8Array {
  const m = new Uint8Array(width * height);
  for (const p of prompts) {
    const [x0, y0, x1, y1] =
      p.kind === 'point' ? [p.xy[0] - 10, p.xy[1] - 10, p.xy[0] + 10, p.xy[1] + 10] : p.kind === 'box' ? p.xyxy : [0, 0, -1, -1];
    for (let y = Math.max(0, y0); y <= Math.min(height - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(width - 1, x1); x++) m[x + width * y] = 1;
  }
  return m;
}

interface Held<T> {
  req: T;
  resolve(): void;
  reject(e: Error): void;
}

function fakeWorker() {
  const decodes: Held<SamDecodeRequest>[] = [];
  const encodes: Held<SamEncodeRequest>[] = [];
  const w = {
    /** While true, each call waits for resolve() (a slow model). */
    hold: false,
    /** Masks are empty on planes below this index (the structure ends there). */
    emptyBelow: -1,
    decodes,
    encodes,
    stopped: 0,
    /** Answer every call held so far, and the ones to come. */
    async release() {
      w.hold = false;
      for (let i = 0; i < 50; i++) {
        [...encodes, ...decodes].forEach((h) => h.resolve());
        await Promise.resolve();
      }
    },
    api: {
      decode(req: SamDecodeRequest) {
        return new Promise((resolve, reject) => {
          const done = () => {
            const emb = req.embedding as unknown as { z?: number };
            const empty = emb.z !== undefined && emb.z < w.emptyBelow;
            resolve({ mask: empty ? new Uint8Array(req.width * req.height) : maskFor(req.prompts, req.width, req.height), width: req.width, height: req.height, score: 0.9, decodeMs: 1, provider: 'wasm' });
          };
          decodes.push({ req, resolve: done, reject });
          if (!w.hold) done();
        });
      },
      encode(req: SamEncodeRequest) {
        return new Promise((resolve, reject) => {
          // The slice an embedding is of, read back from its pixels' place in the volume.
          const z = zOf(req.pixels as Float32Array);
          const done = () => resolve({ embedding: Object.assign(new Float32Array(4), { z }), volumeHash: 'h', axis: 'axial', sliceIndex: z, encodeMs: 1, provider: 'wasm' } as never);
          encodes.push({ req, resolve: done, reject });
          if (!w.hold) done();
        });
      },
    } as unknown as SessionWorkerApi,
  };
  return w;
}

/** Which axial slice of the CT these pixels are. */
function zOf(pixels: Float32Array): number {
  const per = vol.dims[0] * vol.dims[1];
  for (let z = 0; z < vol.dims[2]; z++) {
    let same = true;
    for (let i = 0; i < per && same; i += 97) same = vol.voxels[z * per + i] === pixels[i];
    if (same) return z;
  }
  return -1;
}

/* ------------------------------------ setup ------------------------------------ */

const MANIFEST = { kind: 'sam', name: 'SAM test', version: '1', family: 'sam' } as unknown as SamManifest;
const SPEC: SegmentSpec = { index: 1, label: 'Structure 1', color: '#e6194b' };

function setup() {
  const viewer = fakeViewer(vol.dims as Vec3);
  const worker = fakeWorker();
  const errors: string[] = [];
  let spec = SPEC;
  const session = new SamAnnotateSession({
    bridge: viewer.bridge,
    api: () => worker.api,
    stopWorker: () => void worker.stopped++,
    loadVolume: async () => vol,
    pushError: (m) => void errors.push(m),
    audit: () => undefined,
    target: () => spec,
    usedColors: () => [],
    labelListId: () => null,
  });
  useAppStore.getState().setSam({
    modelLoaded: true,
    modelName: 'SAM test',
    manifest: MANIFEST,
    encoderBytes: new Uint8Array(1),
    decoderBytes: new Uint8Array(1),
    embedding: { axis: 'axial', voxelAxis: 2, index: Z, bytes: Object.assign(new Float32Array(4), { z: Z }) },
    preview: null,
    prompts: [],
    busy: null,
  });
  const offPrompts = session.watchPrompts();
  const offStructures = session.watchStructures();
  return {
    viewer,
    worker,
    errors,
    session,
    setSpec: (s: SegmentSpec) => (spec = s),
    off() {
      offPrompts();
      offStructures();
    },
  };
}

/** Let promises settle (no timers). */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
/** Past the wait after the last change of a prompt. */
const pastDebounce = async () => {
  await vi.advanceTimersByTimeAsync(300);
  await settle();
};
const preview = () => useAppStore.getState().sam.preview;
/** Voxels of label `value` on axial slice z of a segmentation. */
const countOn = (s: { slices: Uint8Array[] } | undefined, z: number, value = 1) => (s ? s.slices[z]!.reduce((a, v) => a + (v === value ? 1 : 0), 0) : 0);

let t: ReturnType<typeof setup>;
beforeEach(() => {
  vi.useFakeTimers();
  t = setup();
});
afterEach(() => {
  t.off();
  vi.useRealTimers();
});

/** A preview of one probe at (x, y), shown and settled. */
async function previewOf(uid: string, x: number, y: number) {
  t.viewer.probe(uid, x, y);
  await pastDebounce();
  expect(preview()).not.toBeNull();
  expect(t.session.getState().updating).toBe(false);
}

/* ------------------------------------ tests ------------------------------------ */

describe('the preview follows the prompts, and Keep waits while it is worked out (M2)', () => {
  it('a prompt moved while a decode runs keeps "updating" until the new preview is there', async () => {
    t.worker.hold = true;
    t.viewer.probe('p1', 100, 100);
    expect(t.session.getState().updating).toBe(true);
    await pastDebounce();
    expect(t.worker.decodes).toHaveLength(1);
    // Moved during the decode: the viewer tells, the wait starts again.
    t.viewer.probe('p1', 140, 120);
    t.worker.decodes[0]!.resolve();
    await settle();
    // The preview on show is of the old place: Keep must still wait.
    expect(t.session.getState().updating).toBe(true);
    await pastDebounce();
    expect(t.worker.decodes).toHaveLength(2);
    t.worker.decodes[1]!.resolve();
    await settle();
    expect(t.session.getState().updating).toBe(false);
    const p = preview()!;
    // The preview is of the probe's new place.
    expect(p.mask[140 + p.width * 120]).toBe(1);
    expect(p.mask[100 + p.width * 100]).toBe(0);
  });

  it('Keep reads the prompts again and keeps nothing when the preview is of other prompts', async () => {
    await previewOf('p1', 100, 100);
    // Moved in the viewer; its change is not heard yet.
    t.viewer.probe('p1', 160, 60, { quiet: true });
    const kept = await t.session.keep();
    expect(kept).toBeNull();
    expect(t.viewer.calls.some((c) => c.startsWith('writePlanes'))).toBe(false);
    expect(t.viewer.hasPrompt('p1')).toBe(true);
    expect(t.session.getState().kept).toBe(false);
  });

  it('Keep keeps exactly the preview of the prompts in the viewer', async () => {
    await previewOf('p1', 100, 100);
    expect(await t.session.keep()).toEqual(SPEC);
    const w = t.viewer.working()!;
    expect(countOn(w, Z)).toBe(21 * 21);
    expect(w.slices[Z]![100 + 256 * 100]).toBe(1);
    expect(t.viewer.hasPrompt('p1')).toBe(false);
  });
});

describe('Propagate carries what was kept, never a preview (M1, #127)', () => {
  it('a preview is not carried, while it is worked out or once it is there: Keep it first', async () => {
    await previewOf('p1', 100, 100);
    await t.session.propagate(5);
    expect(t.errors.at(-1)).toMatch(/Keep a mask first/);
    t.worker.hold = true;
    t.viewer.probe('p1', 150, 90);
    expect(t.session.getState().updating).toBe(true);
    const run = t.session.propagate(5);
    await settle();
    expect(t.worker.encodes).toHaveLength(0);
    expect(t.viewer.working()).toBeUndefined();
    // The prompts stay for the preview that is coming.
    expect(t.viewer.hasPrompt('p1')).toBe(true);
    await t.worker.release();
    await run;
  });

  it('starts from the last mask kept when there is no preview to wait for', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    await t.session.propagate(2);
    // Slices 21, 19, 22, 18: all four carried.
    expect(t.worker.encodes.map((e) => zOf(e.req.pixels as Float32Array))).toEqual([21, 19, 22, 18]);
    for (const z of [18, 19, 21, 22]) expect(countOn(t.viewer.working(), z)).toBe(21 * 21);
  });
});

describe('a decode that ends after Discard, Clear, Keep or Start shows nothing (L1)', () => {
  it('Discard during a decode: the mask that arrives is not shown', async () => {
    t.worker.hold = true;
    t.viewer.probe('p1', 100, 100);
    await pastDebounce();
    t.session.discard();
    t.worker.decodes[0]!.resolve();
    await settle();
    expect(preview()).toBeNull();
    // Not drawn and taken away again: never drawn.
    expect(t.viewer.calls.filter((c) => c.startsWith('writeLabelmap:preview'))).toEqual([]);
    await pastDebounce();
    expect(preview()).toBeNull();
  });

  it('Clear during a decode: the mask that arrives is not shown', async () => {
    t.worker.hold = true;
    t.viewer.probe('p1', 100, 100);
    await pastDebounce();
    await t.session.clear();
    t.worker.decodes[0]!.resolve();
    await settle();
    expect(preview()).toBeNull();
    expect(t.viewer.calls.filter((c) => c.startsWith('writeLabelmap:preview'))).toEqual([]);
  });
});

describe('Clear and Keep read the prompts from the viewer again (L2)', () => {
  it('Clear removes a prompt placed a moment ago too', async () => {
    await previewOf('p1', 100, 100);
    t.viewer.probe('p2', 60, 60, { quiet: true });
    await t.session.clear();
    expect(t.viewer.hasPrompt('p1')).toBe(false);
    expect(t.viewer.hasPrompt('p2')).toBe(false);
  });
});

describe('carrying the mask to the next slices', () => {
  it('the total drops by the slices left in a direction once it stops (L3)', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    // The structure ends below slice 19: going down stops at 18.
    t.worker.emptyBelow = 19;
    const totals: number[] = [];
    const off = useAppStore.subscribe((s) => {
      const b = s.sam.busy;
      if (b?.stage === 'encoding' && b.total !== undefined) totals.push(b.total);
    });
    await t.session.propagate(5);
    off();
    // 10 planes at first (21..25 and 19..15); 18 comes back empty, so 17, 16 and 15 are not looked at.
    expect(totals[0]).toBe(10);
    expect(totals.at(-1)).toBe(7);
    expect(t.worker.encodes).toHaveLength(7);
  });

  it('Forget during a propagation ends it at once (L6)', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    t.worker.hold = true;
    let ended = false;
    const run = t.session.propagate(5).then(() => (ended = true));
    await settle();
    expect(t.worker.encodes).toHaveLength(1);
    // The worker is stopped: the encode under way never answers.
    const decodes = t.worker.decodes.length;
    t.session.forget();
    await settle();
    expect(ended).toBe(true);
    // Nothing more is asked of the stopped worker.
    expect(t.worker.decodes).toHaveLength(decodes);
    expect(t.worker.encodes).toHaveLength(1);
    await run;
    expect(useAppStore.getState().sam.busy).toBeNull();
  });

  it('a prompt changed during a propagation is not decoded beside it (L6)', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    t.worker.hold = true;
    const run = t.session.propagate(1);
    await settle();
    expect(t.worker.encodes).toHaveLength(1);
    const before = t.worker.decodes.length;
    t.viewer.probe('p2', 50, 50);
    await pastDebounce();
    expect(t.worker.decodes.length).toBe(before);
    await t.worker.release();
    await run;
    await pastDebounce();
    // Once it is done, the prompt placed meanwhile gets its preview.
    expect(preview()).not.toBeNull();
  });

  it('after the viewer took the kept mask back, Propagate does not carry it (L5)', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    // Ctrl+Z in the viewer (not the panel's Undo).
    expect(t.viewer.bridge.undo()).toBe(true);
    await settle();
    await t.session.propagate(2);
    expect(t.worker.encodes).toHaveLength(0);
    for (const z of [18, 19, 21, 22]) expect(countOn(t.viewer.working(), z)).toBe(0);
    expect(t.errors.at(-1)).toMatch(/Keep a mask first/);
  });
});

describe('the working segmentation', () => {
  it('the first Keep makes its segment inside its undo step: undo leaves no empty segment (L4)', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    expect(t.viewer.calls).toContain('writeLabelmap:SAM annotation:');
    expect(t.viewer.working()!.segments.size).toBe(1);
    t.session.undo();
    await settle();
    expect(t.viewer.working()!.segments.size).toBe(0);
    expect(t.session.getState().structures).toEqual([]);
  });

  it('voxels that are not a segment count as left alone in the note (L7)', async () => {
    await previewOf('p1', 100, 100);
    await t.session.keep();
    await settle();
    // A value no segment has (as an unaccepted preview of the viewer's own tools leaves), under the next mask.
    const w = t.viewer.working()!;
    for (let x = 160; x < 165; x++) w.slices[Z]![x + 256 * 100] = 9;
    // Into a second structure, away from the first.
    t.setSpec({ index: 2, label: 'Structure 2', color: '#3cb44b' });
    t.viewer.probe('p2', 160, 100);
    await pastDebounce();
    expect(await t.session.keep()).toMatchObject({ index: 2 });
    const note = t.session.getState().note!;
    expect(note).toMatch(/Kept in Structure 2 .* 5 voxels of another label were left as they are/);
    expect(w.slices[Z]![161 + 256 * 100]).toBe(9);
    expect(countOn(w, Z, 2)).toBe(21 * 21 - 5);
  });
});

describe('the first preview does not wait for the decoder to be made (#127)', () => {
  it('Start asks the worker to make the decoder once the slice is encoded, before any prompt', async () => {
    const prepared: Array<{ manifest: unknown; decoderBytes: unknown }> = [];
    Object.assign(t.worker.api, {
      prepareDecoder: (req: { manifest: unknown; decoderBytes: unknown }) => {
        prepared.push(req);
        return Promise.resolve();
      },
    });
    await t.session.start();
    await settle();
    expect(t.worker.encodes).toHaveLength(1);
    expect(prepared).toHaveLength(1);
    expect(prepared[0]!.manifest).toBe(MANIFEST);
    expect(prepared[0]!.decoderBytes).toBe(useAppStore.getState().sam.decoderBytes);
    expect(t.worker.decodes).toHaveLength(0);
  });

  it('a decoder that fails to be made is not an error at Start (the first decode says why)', async () => {
    Object.assign(t.worker.api, { prepareDecoder: () => Promise.reject(new Error('no provider')) });
    await t.session.start();
    await settle();
    expect(t.errors).toEqual([]);
    expect(useAppStore.getState().sam.embedding).not.toBeNull();
  });
});
