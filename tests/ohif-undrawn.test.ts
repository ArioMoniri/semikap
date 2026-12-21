/**
 * #112: under load OHIF could finish an open with the image loaded in the
 * viewport but nothing drawn (or the viewport gone), and the shell reported
 * the study as open over a black viewer. The bridge now checks the viewport
 * drew its image, restarts the viewer and opens the study again once, and
 * otherwise fails the open with a plain message. Blank time counts only while
 * the viewer produces frames: a background tab or a stalled thread draws
 * nothing and is waited out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { looksUndrawn } from '../src/lib/ohif/bridge-core';
import { OhifBridge, type OhifWindowLike } from '../src/lib/ohif/bridge';

/** A 64×64 grey ramp 0..255 and a canvas of `w`×`h` filled with `grey`. */
const ramp = Float32Array.from({ length: 64 * 64 }, (_, i) => i % 256);
const canvasOf = (grey: number, w = 64, h = 64) => {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([grey, grey, grey, 255], i * 4);
  return rgba;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NOT_DRAWN = 'The viewer loaded the study but did not draw it, even after restarting. Open it again, or reload the page.';

describe('looksUndrawn', () => {
  const base = { pixels: ramp, scaled: true, voi: { lower: 0, upper: 255 } };

  it('is true for a black canvas over an image that would show', () => {
    expect(looksUndrawn({ ...base, rgba: canvasOf(0) })).toBe(true);
    // A few overlay pixels (orientation letters) do not count as the image.
    const marks = canvasOf(0);
    for (let i = 0; i < 3; i++) marks.set([255, 255, 255, 255], i * 4);
    expect(looksUndrawn({ ...base, rgba: marks })).toBe(true);
  });

  it('is false once the image is drawn', () => {
    expect(looksUndrawn({ ...base, rgba: canvasOf(120) })).toBe(false);
  });

  it('does not judge a slice that is dark with its window', () => {
    expect(looksUndrawn({ ...base, voi: { lower: 2000, upper: 3000 }, rgba: canvasOf(0) })).toBe(false);
    expect(looksUndrawn({ ...base, voi: { lower: 10, upper: 10 }, rgba: canvasOf(0) })).toBe(false);
  });

  it('applies slope and intercept when the loader did not, and an inverted window', () => {
    // Stored 0..255, slope 1, intercept -1024: all below a soft-tissue window.
    const ct = { ...base, scaled: false, slope: 1, intercept: -1024, voi: { lower: -160, upper: 240 }, rgba: canvasOf(0) };
    expect(looksUndrawn(ct)).toBe(false);
    expect(looksUndrawn({ ...ct, invert: true })).toBe(true);
  });

  it('weighs what is drawn by how much of the canvas the image covers (a thin scout)', () => {
    // A 512×1 scout, every other pixel bright, drawn as one row of a 512×512 canvas.
    const scout = Float32Array.from({ length: 512 }, (_, i) => (i % 2 ? 200 : 0));
    const rgba = canvasOf(0, 512, 512);
    for (let i = 0; i < 512; i += 2) rgba.set([200, 200, 200, 255], (255 * 512 + i + 1) * 4);
    const input = { pixels: scout, scaled: true, voi: { lower: 0, upper: 255 }, coverage: 1 / 512 };
    expect(looksUndrawn({ ...input, rgba })).toBe(false);
    expect(looksUndrawn({ ...input, rgba: canvasOf(0, 512, 512) })).toBe(true);
  });
});

interface Viewer {
  /** The viewport says it drew (cornerstone's IMAGE_RENDERED on its element) on this animation frame. */
  renders?: () => boolean;
  /** The viewport draws its image. */
  draws?: () => boolean;
  /** The viewer document produces animation frames. */
  frames?: () => boolean;
  visible?: () => boolean;
  /** The viewport exists. */
  viewport?: () => boolean;
  /** The viewport has loaded the image of its slice. */
  loaded?: () => boolean;
}

const timers: ReturnType<typeof setInterval>[] = [];
afterEach(() => {
  for (const t of timers.splice(0)) clearInterval(t);
  vi.unstubAllGlobals();
});

/** The smallest OHIF window an IDC open needs, with a viewport whose canvas the test controls. */
function viewer({ renders, draws = () => true, frames = () => true, visible = () => true, viewport = () => true, loaded = () => true }: Viewer) {
  const state = { restarts: 0, pushed: 0, fullReads: 0, frame: 0, renderedOn: [] as number[], readOn: [] as number[] };
  // With `renders`, the viewport has an element that says when it drew.
  const element = renders ? new EventTarget() : undefined;
  const ds = { displaySetInstanceUID: 'DS1', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SE', Modality: 'CT', imageIds: ['img:0'] };
  const pubsub = { subscribe: () => ({ unsubscribe: () => undefined }) };
  // Animation frames run while `frames()` says so, as in a visible tab.
  let queued: Array<() => void> = [];
  timers.push(
    setInterval(() => {
      if (!frames() || !visible()) return;
      state.frame++;
      if (renders?.()) {
        state.renderedOn.push(state.frame);
        element!.dispatchEvent(new Event('CORNERSTONE_IMAGE_RENDERED'));
      }
      const run = queued;
      queued = [];
      for (const cb of run) cb();
    }, 16)
  );
  const win: OhifWindowLike = {
    history: { pushState: () => void state.pushed++ },
    location: {
      origin: 'http://app.test',
      pathname: '/ohif/',
      search: '',
      replace: () => {
        state.restarts++;
        delete win.__tamiasStudies;
      },
    },
    get document() {
      return { visibilityState: visible() ? 'visible' : 'hidden' };
    },
    requestAnimationFrame: (cb: () => void) => queued.push(cb),
    dispatchEvent: () => true,
    PopStateEvent: class extends Event {} as unknown as typeof PopStateEvent,
    commandsManager: { runCommand: () => undefined },
    services: {
      displaySetService: { ...pubsub, getDisplaySetByUID: () => ds, getActiveDisplaySets: () => [ds] },
      viewportGridService: { ...pubsub, getActiveViewportId: () => 'vp1', getDisplaySetsUIDsForViewport: () => ['DS1'] },
      segmentationService: {} as never,
      cornerstoneViewportService: {
        getCornerstoneViewport: () =>
          viewport()
            ? {
                ...(element ? { element } : {}),
                getCurrentImageId: () => 'img:0',
                csImage: { imageId: loaded() ? 'img:0' : 'img:loading', rows: 64, columns: 64, getPixelData: () => ramp, preScale: { scaled: true } },
                getProperties: () => ({ voiRange: { lower: 0, upper: 255 } }),
                canvas: {
                  width: 64,
                  height: 64,
                  getContext: () => ({
                    getImageData: () => {
                      state.fullReads++;
                      state.readOn.push(state.frame);
                      return { data: canvasOf(draws() ? 120 : 0) };
                    },
                  }),
                },
              }
            : undefined,
      },
    },
    cornerstone: { metaData: { get: () => undefined }, imageLoader: {} as never, cache: { getImage: () => undefined } },
    cornerstoneTools: {} as never,
  };
  const bridge = new OhifBridge(() => win, { manifests: new Map() }, 'http://app.test');
  bridge.undrawnMs = 50;
  return { bridge, state };
}

/** Whether `p` has settled, without waiting for it. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true)
  );
  await sleep(0);
  return done;
}

describe('OhifBridge: an opened study that is not drawn', () => {
  it('opens once when the viewport draws the image', async () => {
    const { bridge, state } = viewer({});
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    expect(state).toMatchObject({ restarts: 0, pushed: 1 });
  });

  it('restarts the viewer and opens the study again when the first open draws nothing', async () => {
    let opens = 0;
    const { bridge, state } = viewer({ draws: () => opens > 1 });
    const open = bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    // The second navigation is the open in the fresh document.
    const count = setInterval(() => (opens = state.pushed), 5);
    await open;
    clearInterval(count);
    expect(state).toMatchObject({ restarts: 1, pushed: 2 });
    expect(bridge.isOpening()).toBe(false);
  });

  it('fails with a plain message when the fresh document does not draw it either', async () => {
    const { bridge, state } = viewer({ draws: () => false });
    await expect(bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false })).rejects.toThrow(NOT_DRAWN);
    expect(state.restarts).toBe(1);
    expect(bridge.isOpening()).toBe(false);
  });

  it('waits while the tab is in the background, then opens once it is visible and draws', async () => {
    let visible = false;
    const { bridge, state } = viewer({ visible: () => visible, draws: () => visible });
    const open = bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    await sleep(600); // twelve times undrawnMs
    expect(await settled(open)).toBe(false);
    expect(state.restarts).toBe(0);
    visible = true;
    await open;
    expect(state).toMatchObject({ restarts: 0, pushed: 1 });
  });

  it('waits while the viewer produces no frames (animation frames stalled), then opens', async () => {
    let frames = false;
    const { bridge, state } = viewer({ frames: () => frames, draws: () => frames });
    const open = bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    await sleep(600);
    expect(await settled(open)).toBe(false);
    expect(state.restarts).toBe(0);
    frames = true;
    await open;
    expect(state).toMatchObject({ restarts: 0, pushed: 1 });
  });

  it('does not count a blocked main thread as blank time', async () => {
    const { bridge, state } = viewer({ draws: () => Date.now() > drawsFrom });
    let drawsFrom = Infinity;
    bridge.undrawnMs = 400;
    const open = bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    await sleep(50);
    const stop = Date.now() + 1_500;
    drawsFrom = stop + 100;
    while (Date.now() < stop) {
      // A long task: no timers and no frames run.
    }
    await open;
    expect(state.restarts).toBe(0);
  });

  it('gives a viewport OHIF is still building time, and restarts once that runs out', async () => {
    // OHIF shows the series, then rebuilds the viewport: none for a while.
    let phase: 'opening' | 'gone' | 'back' = 'opening';
    const slow = viewer({ viewport: () => phase !== 'gone', loaded: () => phase === 'back' });
    slow.bridge.drawLoadMs = 2_000;
    const open = slow.bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    while (slow.state.pushed < 1) await sleep(5);
    await sleep(50);
    phase = 'gone';
    await sleep(400); // eight times undrawnMs
    expect(await settled(open)).toBe(false);
    expect(slow.state.restarts).toBe(0);
    phase = 'back';
    await open;
    expect(slow.state.restarts).toBe(0);

    // The viewport never comes back: after drawLoadMs the viewer restarts, and the fresh one shows it.
    let opens = 0;
    let gone = false;
    const lost = viewer({ viewport: () => opens > 1 || !gone, loaded: () => opens > 1 });
    lost.bridge.drawLoadMs = 300;
    const count = setInterval(() => (opens = lost.state.pushed), 5);
    const again = lost.bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    while (lost.state.pushed < 1) await sleep(5);
    await sleep(50);
    gone = true;
    await again;
    clearInterval(count);
    expect(lost.state).toMatchObject({ restarts: 1, pushed: 2 });
  });

  it('reads a small copy of the canvas, not the whole canvas, where it can', async () => {
    const drawn: number[][] = [];
    class SmallCanvas {
      constructor(
        public width: number,
        public height: number
      ) {}
      getContext() {
        const { width, height } = this;
        return {
          drawImage: (_src: unknown, ...a: number[]) => void drawn.push([width, height, ...a]),
          getImageData: () => ({ data: canvasOf(120, width, height) }),
        };
      }
    }
    vi.stubGlobal('OffscreenCanvas', SmallCanvas);
    const { bridge, state } = viewer({});
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    expect(state.fullReads).toBe(0);
    expect(drawn.length).toBeGreaterThan(0);
    for (const [w, h] of drawn) expect(Math.max(w!, h!)).toBeLessThanOrEqual(128);
  });

  it('has the browser make the small copy off the page task, and draws from that copy (#240)', async () => {
    const sources: unknown[] = [];
    class SmallCanvas {
      constructor(
        public width: number,
        public height: number
      ) {}
      getContext() {
        const { width, height } = this;
        return {
          drawImage: (src: unknown) => void sources.push(src),
          getImageData: () => ({ data: canvasOf(120, width, height) }),
        };
      }
    }
    const made: { source: unknown; options: ImageBitmapOptions | undefined }[] = [];
    let closed = 0;
    vi.stubGlobal('OffscreenCanvas', SmallCanvas);
    vi.stubGlobal('createImageBitmap', async (source: unknown, options?: ImageBitmapOptions) => {
      made.push({ source, options });
      return { width: options?.resizeWidth, height: options?.resizeHeight, close: () => void closed++ };
    });
    const { bridge, state } = viewer({});
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    expect(state.fullReads).toBe(0);
    expect(made.length).toBeGreaterThan(0);
    expect(made[0]!.options).toMatchObject({ resizeWidth: 64, resizeHeight: 64 });
    // What is drawn on the small canvas is the browser's copy, not the viewer's canvas, and the copy is let go.
    expect(sources.length).toBe(made.length);
    expect(sources.every((s) => !made.some((m) => m.source === s))).toBe(true);
    expect(closed).toBe(made.length);
  });

  it('reads the canvas only once the viewer has not drawn for two of its frames (#240)', async () => {
    // The viewer draws on each frame for ~300 ms (images arriving), then stops.
    const until = Date.now() + 300;
    const { bridge, state } = viewer({ renders: () => Date.now() < until });
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    expect(state.renderedOn.length).toBeGreaterThan(5);
    expect(state.readOn.length).toBeGreaterThan(0);
    // No read while it was drawing: each read came two or more frames after the last draw before it.
    for (const at of state.readOn) {
      const lastDraw = Math.max(0, ...state.renderedOn.filter((f) => f <= at));
      expect(at - lastDraw).toBeGreaterThanOrEqual(2);
    }
    expect(state.restarts).toBe(0);
  });

  it('reads it anyway when the viewer never stops drawing, and still finds a black canvas (#112, #240)', async () => {
    const { bridge, state } = viewer({ renders: () => true, draws: () => false });
    bridge.drawLoadMs = 200;
    await expect(bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false })).rejects.toThrow(NOT_DRAWN);
    expect(state.fullReads).toBeGreaterThan(0);
    expect(state.restarts).toBe(1);
  });

  it('puts each step of its canvas read on the performance timeline, by step name only (#240)', async () => {
    performance.clearMeasures();
    const { bridge } = viewer({});
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    const steps = performance.getEntriesByType('measure').filter((e) => e.name.startsWith('tamias:draw-check:'));
    expect(steps.map((e) => e.name)).toContain('tamias:draw-check:read-canvas');
    for (const e of steps) expect(e.name).toMatch(/^tamias:draw-check:[a-z-]+$/);
  });
});
