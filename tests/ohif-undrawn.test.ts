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
function viewer({ draws = () => true, frames = () => true, visible = () => true, viewport = () => true, loaded = () => true }: Viewer) {
  const state = { restarts: 0, pushed: 0, fullReads: 0 };
  const ds = { displaySetInstanceUID: 'DS1', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SE', Modality: 'CT', imageIds: ['img:0'] };
  const pubsub = { subscribe: () => ({ unsubscribe: () => undefined }) };
  // Animation frames run while `frames()` says so, as in a visible tab.
  let queued: Array<() => void> = [];
  timers.push(
    setInterval(() => {
      if (!frames() || !visible()) return;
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
                getCurrentImageId: () => 'img:0',
                csImage: { imageId: loaded() ? 'img:0' : 'img:loading', rows: 64, columns: 64, getPixelData: () => ramp, preScale: { scaled: true } },
                getProperties: () => ({ voiRange: { lower: 0, upper: 255 } }),
                canvas: {
                  width: 64,
                  height: 64,
                  // What the canvas shows, for a copy made from it on the graphics side (#240).
                  grey: () => (draws() ? 120 : 0),
                  getContext: () => ({
                    getImageData: () => {
                      state.fullReads++;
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

  it('copies the canvas on the graphics side and reads it once that is done, never waiting for it in a task (#240)', async () => {
    const gl = fakeWebGl2();
    class SmallCanvas {
      constructor(
        public width: number,
        public height: number
      ) {}
      getContext(kind: string) {
        if (kind === 'webgl2') return gl.context();
        return { drawImage: () => void gl.stats.calls.push('2d drawImage'), getImageData: () => ({ data: canvasOf(120, this.width, this.height) }) };
      }
    }
    vi.stubGlobal('OffscreenCanvas', SmallCanvas);
    const { bridge, state } = viewer({});
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    expect(state).toMatchObject({ restarts: 0, fullReads: 0 });
    // The viewer's canvas went to the graphics side as is; nothing was copied on the page.
    expect(gl.stats.calls).not.toContain('2d drawImage');
    expect(gl.stats.uploads).toBeGreaterThan(0);
    // Pixels go into a buffer on the graphics side (an offset, not an array), and are fetched
    // only once the fence said the copy is done: it was asked again in later tasks.
    expect(gl.stats.readsIntoBuffer).toBe(gl.stats.uploads);
    expect(gl.stats.readsIntoArray).toBe(0);
    expect(gl.stats.fetchedBeforeDone).toBe(0);
    expect(gl.stats.polls).toBeGreaterThan(gl.stats.uploads);
  });

  it('still finds a canvas that stays black when the copy is made on the graphics side (#112, #240)', async () => {
    const gl = fakeWebGl2();
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        constructor(
          public width: number,
          public height: number
        ) {}
        getContext(kind: string) {
          return kind === 'webgl2' ? gl.context() : null;
        }
      }
    );
    const { bridge, state } = viewer({ draws: () => false });
    await expect(bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false })).rejects.toThrow(NOT_DRAWN);
    expect(state).toMatchObject({ restarts: 1, fullReads: 0 });
    expect(gl.stats.uploads).toBeGreaterThan(0);
  });
});

/**
 * A WebGL 2 context with what the copy uses: upload (texImage2D), a scaled
 * blit, a read into a pixel buffer, and a fence that is done after two asks.
 * The pixels it gives back are those of the canvas uploaded last (`grey`).
 */
function fakeWebGl2() {
  const out = { calls: [] as string[], uploads: 0, readsIntoBuffer: 0, readsIntoArray: 0, polls: 0, fetchedBeforeDone: 0 };
  let source: { grey(): number } | null = null;
  let asks = 0;
  const C = {
    TEXTURE_2D: 1, RGBA: 2, UNSIGNED_BYTE: 3, FRAMEBUFFER: 4, READ_FRAMEBUFFER: 5, DRAW_FRAMEBUFFER: 6, COLOR_ATTACHMENT0: 7,
    RENDERBUFFER: 8, RGBA8: 9, COLOR_BUFFER_BIT: 10, LINEAR: 11, PIXEL_PACK_BUFFER: 12, STREAM_READ: 13,
    SYNC_GPU_COMMANDS_COMPLETE: 14, SYNC_STATUS: 15, SIGNALED: 16, UNSIGNALED: 17, TEXTURE_MIN_FILTER: 18,
    TEXTURE_MAG_FILTER: 19, NEAREST: 20, FRAMEBUFFER_COMPLETE: 21,
  };
  const context = () => {
    return {
      ...C,
      isContextLost: () => false,
      createTexture: () => ({}),
      createFramebuffer: () => ({}),
      createRenderbuffer: () => ({}),
      createBuffer: () => ({}),
      bindTexture: () => undefined,
      bindFramebuffer: () => undefined,
      bindRenderbuffer: () => undefined,
      bindBuffer: () => undefined,
      texParameteri: () => undefined,
      renderbufferStorage: () => undefined,
      framebufferTexture2D: () => undefined,
      framebufferRenderbuffer: () => undefined,
      checkFramebufferStatus: () => C.FRAMEBUFFER_COMPLETE,
      bufferData: () => undefined,
      texImage2D: (...a: unknown[]) => {
        out.uploads++;
        source = a[a.length - 1] as { grey(): number };
      },
      blitFramebuffer: () => void out.calls.push('blit'),
      readPixels: (...a: unknown[]) => {
        if (typeof a[a.length - 1] === 'number') out.readsIntoBuffer++;
        else out.readsIntoArray++;
        asks = 0;
      },
      fenceSync: () => ({}),
      flush: () => undefined,
      deleteSync: () => undefined,
      getSyncParameter: () => {
        out.polls++;
        return ++asks > 2 ? C.SIGNALED : C.UNSIGNALED;
      },
      getBufferSubData: (_t: number, _o: number, dst: Uint8Array) => {
        if (asks <= 2) out.fetchedBeforeDone++;
        dst.set(canvasOf(source?.grey() ?? 0, dst.length / 4, 1));
      },
    };
  };
  return { stats: out, context };
}
