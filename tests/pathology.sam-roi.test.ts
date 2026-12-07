import { describe, expect, it } from 'vitest';
import { promptsToEncodedFrame, roiAround } from '../src/lib/pathology/sam-roi';

describe('roiAround', () => {
  it('centres a square ROI on the click when it fits', () => {
    expect(roiAround(5000, 6000, 2048, 20000, 20000)).toEqual({
      x: 3976,
      y: 4976,
      width: 2048,
      height: 2048,
    });
  });

  it('keeps the ROI inside the slide near an edge', () => {
    expect(roiAround(19900, 100, 2048, 20000, 20000)).toEqual({
      x: 17952,
      y: 0,
      width: 2048,
      height: 2048,
    });
  });

  it('shrinks the ROI to the slide when the slide is smaller', () => {
    expect(roiAround(256, 256, 4096, 512, 512)).toEqual({ x: 0, y: 0, width: 512, height: 512 });
  });
});

describe('promptsToEncodedFrame', () => {
  const roi = { x: 1000, y: 2000, width: 4096, height: 4096 };

  it('maps level-0 prompts into the 1024 px encoder frame', () => {
    expect(
      promptsToEncodedFrame(
        [
          { kind: 'point', xy: [3048, 4048], label: 1 },
          { kind: 'box', xyxy: [1000, 2000, 2024, 3024] },
        ],
        roi,
        1024
      )
    ).toEqual([
      { kind: 'point', xy: [512, 512], label: 1 },
      { kind: 'box', xyxy: [0, 0, 256, 256] },
    ]);
  });

  it('drops points outside the ROI and clips boxes to it', () => {
    expect(
      promptsToEncodedFrame(
        [
          { kind: 'point', xy: [500, 2500], label: 1 },
          { kind: 'box', xyxy: [0, 0, 1400, 2400] },
          { kind: 'box', xyxy: [0, 0, 10, 10] },
        ],
        roi,
        1024
      )
    ).toEqual([{ kind: 'box', xyxy: [0, 0, 100, 100] }]);
  });
});
