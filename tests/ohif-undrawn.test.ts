/**
 * #112: under load OHIF could finish an open with the image loaded in the
 * viewport but nothing drawn (or the viewport gone), and the shell reported
 * the study as open over a black viewer. The bridge now checks the viewport
 * drew its image, restarts the viewer and opens the study again once, and
 * otherwise fails the open with a plain message.
 */
import { describe, expect, it } from 'vitest';
import { looksUndrawn } from '../src/lib/ohif/bridge-core';
import { OhifBridge, type OhifWindowLike } from '../src/lib/ohif/bridge';

/** A 64×64 grey ramp 0..255 and a canvas of `w`×`h` filled with `grey`. */
const ramp = Float32Array.from({ length: 64 * 64 }, (_, i) => i % 256);
const canvasOf = (grey: number, w = 64, h = 64) => {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([grey, grey, grey, 255], i * 4);
  return rgba;
};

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
});

/** The smallest OHIF window an IDC open needs, with a viewport whose canvas the test controls. */
function viewer(draws: () => boolean) {
  const state = { restarts: 0, pushed: 0 };
  const ds = { displaySetInstanceUID: 'DS1', StudyInstanceUID: 'ST', SeriesInstanceUID: 'SE', Modality: 'CT', imageIds: ['img:0'] };
  const pubsub = { subscribe: () => ({ unsubscribe: () => undefined }) };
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
    dispatchEvent: () => true,
    PopStateEvent: class extends Event {} as unknown as typeof PopStateEvent,
    commandsManager: { runCommand: () => undefined },
    services: {
      displaySetService: { ...pubsub, getDisplaySetByUID: () => ds, getActiveDisplaySets: () => [ds] },
      viewportGridService: { ...pubsub, getActiveViewportId: () => 'vp1', getDisplaySetsUIDsForViewport: () => ['DS1'] },
      segmentationService: {} as never,
      cornerstoneViewportService: {
        getCornerstoneViewport: () => ({
          getCurrentImageId: () => 'img:0',
          csImage: { imageId: 'img:0', getPixelData: () => ramp, preScale: { scaled: true } },
          getProperties: () => ({ voiRange: { lower: 0, upper: 255 } }),
          canvas: { width: 64, height: 64, getContext: () => ({ getImageData: () => ({ data: canvasOf(draws() ? 120 : 0) }) }) },
        }),
      },
    },
    cornerstone: { metaData: { get: () => undefined }, imageLoader: {} as never, cache: { getImage: () => undefined } },
    cornerstoneTools: {} as never,
  };
  const bridge = new OhifBridge(() => win, { manifests: new Map() }, 'http://app.test');
  bridge.undrawnMs = 50;
  return { bridge, state };
}

describe('OhifBridge: an opened study that is not drawn', () => {
  it('opens once when the viewport draws the image', async () => {
    const { bridge, state } = viewer(() => true);
    await bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    expect(state).toEqual({ restarts: 0, pushed: 1 });
  });

  it('restarts the viewer and opens the study again when the first open draws nothing', async () => {
    let opens = 0;
    const { bridge, state } = viewer(() => opens > 1);
    const open = bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false });
    // The second navigation is the open in the fresh document.
    const count = setInterval(() => (opens = state.pushed), 5);
    await open;
    clearInterval(count);
    expect(state).toEqual({ restarts: 1, pushed: 2 });
    expect(bridge.isOpening()).toBe(false);
  });

  it('fails with a plain message when the fresh document does not draw it either', async () => {
    const { bridge, state } = viewer(() => false);
    await expect(bridge.openIdcStudy('ST', ['SE'], { jumpToMiddle: false })).rejects.toThrow(
      'The viewer loaded the study but did not draw it, even after restarting. Open it again, or reload the page.'
    );
    expect(state.restarts).toBe(1);
    expect(bridge.isOpening()).toBe(false);
  });
});
