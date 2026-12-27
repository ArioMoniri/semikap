/**
 * Issue #262, part 1: the resolution a person enters overrides every other
 * source, the model run uses it, and the screen says where the value came
 * from in plain words.
 */
import { describe, expect, it } from 'vitest';
import type { SlideMetadata, TileLoader } from '../src/types';
import { runSlideMpp } from '../src/lib/pathology/run-inputs';
import { withPlausibleMpp } from '../src/lib/pathology/tilesources/index';
import { mppIgnoredText, mppSourceText } from '../src/lib/pathology/mpp-source';

const meta = (over: Partial<SlideMetadata> = {}): SlideMetadata => ({
  width: 2560,
  height: 1024,
  mppX: 0.25,
  mppY: 0.25,
  levels: 1,
  downsamples: [1],
  levelDims: [[2560, 1024]],
  sourceName: 'slide.tif',
  ...over,
});

describe('the resolution a model run uses', () => {
  it('is the one entered, even when the file has its own', () => {
    expect(runSlideMpp(meta({ mppX: 0.25 }), { x: 4, y: 4 })).toEqual({ x: 4, y: 4 });
  });

  it('is the file value when nothing was entered', () => {
    expect(runSlideMpp(meta({ mppX: 0.25 }), undefined)).toEqual({ x: 0.25, y: 0.25 });
    expect(runSlideMpp(meta({ mppX: 0.25 }), null)).toEqual({ x: 0.25, y: 0.25 });
  });

  it('is unknown when neither gives one', () => {
    expect(runSlideMpp(meta({ mppX: null, mppY: null }), undefined)).toBeNull();
  });
});

describe('every reader goes through the same range check', () => {
  const loader = (m: SlideMetadata): TileLoader => ({
    meta: m,
    readRegion: async () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray(4) }),
    dispose() {},
  });

  it('drops a value outside 0.05 to 20 µm/px and says what the file gave', () => {
    const l = withPlausibleMpp(loader(meta({ mppX: 352.8, mppY: 352.8 })));
    expect(l.meta.mppX).toBeNull();
    expect(l.meta.mppY).toBeNull();
    expect(l.meta.mppIgnored).toEqual({ x: 352.8, y: 352.8, reason: 'out-of-range' });
  });

  it('keeps one inside it', () => {
    expect(withPlausibleMpp(loader(meta({ mppX: 0.2527, mppY: 0.2527 }))).meta.mppX).toBe(0.2527);
    expect(withPlausibleMpp(loader(meta({ mppX: 20, mppY: 20 }))).meta.mppX).toBe(20);
  });
});

describe('where the value came from, in words', () => {
  it('names each source', () => {
    expect(mppSourceText('file')).toBe('from the slide file');
    expect(mppSourceText('sidecar')).toBe('from the sidecar file');
    expect(mppSourceText('manual')).toBe('entered by you');
    expect(mppSourceText(null)).toBe('not known');
  });

  it('says why a file value was not used', () => {
    expect(mppIgnoredText({ x: 352.78, y: 352.78, reason: 'default-dpi' })).toBe(
      'The file says 72 dpi (352.8 µm/px). That is a default of the program that saved it, not a scan resolution.'
    );
    expect(mppIgnoredText({ x: 264.58, y: 264.58, reason: 'default-dpi' })).toMatch(/^The file says 96 dpi/);
    expect(mppIgnoredText({ x: 1000, y: 1000, reason: 'out-of-range' })).toBe(
      'The file says 1000 µm/px. Slide scanners give 0.05 to 20 µm/px, so it is not used.'
    );
    expect(mppIgnoredText({ x: 4, y: 4, reason: 'no-unit' })).toBe(
      'The file gives a resolution without a unit, so it is not used.'
    );
  });
});
