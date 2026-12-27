import { describe, expect, it } from 'vitest';
import { summarizePathologyRun } from '../src/lib/ui/pathology-summary';
import type { PathologyRunOutput } from '../src/types';

function out(partial: Partial<PathologyRunOutput>): PathologyRunOutput {
  return {
    kind: 'segmentation',
    roi: { x: 0, y: 0, width: 4, height: 2 },
    mpp: 1,
    resultWidth: 4,
    resultHeight: 2,
    buffer: new Uint8Array(8),
    transparentLabel: 0,
    provider: 'wasm',
    attempted: ['wasm'],
    durationMs: 1234,
    ...partial,
  };
}

describe('summarizePathologyRun', () => {
  it('segmentation: area per class in mm² (largest first) and the share of the analysed area, glass included', () => {
    // 8 pixels at 500 µm/px: each pixel is 0.25 mm².
    const s = summarizePathologyRun(
      out({ mpp: 500, buffer: new Uint8Array([0, 0, 1, 1, 1, 2, 0, 0]) }),
      { 0: 'Background', 1: 'Tumour', 2: 'Stroma' }
    );
    expect(s.kind).toBe('segmentation');
    expect(s.rows).toEqual([
      { label: 'Background', value: '1 mm²', share: 0.5 },
      { label: 'Tumour', value: '0.75 mm²', share: 0.375 },
      { label: 'Stroma', value: '0.25 mm²', share: 0.125 },
    ]);
    expect(s.duration).toBe('1.2 s');
    expect(s.headline).toBe('Analysed area 2 mm², 3 classes found');
    // #263: a "background" share counts glass; it is not a tissue property.
    expect(s.note).toBe('Shares are of the analysed area, glass included, not of the tissue.');
  });

  it('uses "Class N" for an index the manifest does not name and leaves out empty classes', () => {
    const s = summarizePathologyRun(out({ mpp: 1000, buffer: new Uint8Array([3, 3, 3, 3, 0, 0, 0, 0]) }), {
      0: 'Background',
      1: 'Tumour',
    });
    expect(s.rows.map((r) => r.label)).toEqual(['Background', 'Class 3']);
  });

  it('classification: patch counts per class', () => {
    const p = (label: number) => ({ x: 0, y: 0, width: 1, height: 1, label, score: 0.9 });
    const s = summarizePathologyRun(out({ kind: 'classification', patches: [p(1), p(0), p(1)] }), {
      0: 'Normal',
      1: 'Tumour',
    });
    expect(s.rows).toEqual([
      { label: 'Tumour', value: '2 patches', share: 2 / 3 },
      { label: 'Normal', value: '1 patch', share: 1 / 3 },
    ]);
    expect(s.headline).toBe('3 patches classified');
  });

  it('detection: detections per class', () => {
    const p = (label: number) => ({ x: 0, y: 0, width: 1, height: 1, label, score: 0.9 });
    const s = summarizePathologyRun(out({ kind: 'detection', patches: [p(0), p(0)] }), { 0: 'Mitosis' });
    expect(s.rows).toEqual([{ label: 'Mitosis', value: '2 detections', share: 1 }]);
    expect(s.headline).toBe('2 detections');
  });

  it('heatmap: share of the region at or above 0.5 and the mean score', () => {
    const s = summarizePathologyRun(
      out({ kind: 'heatmap', buffer: new Uint8Array([0, 0, 0, 0, 255, 255, 128, 127]) }),
      'Tumour probability'
    );
    expect(s.rows[0]).toEqual({ label: 'Tumour probability ≥ 0.5', value: '37.5%', share: 0.375 });
    expect(s.rows[1]?.label).toBe('Mean score');
    expect(s.rows[1]?.value).toBe('0.38');
    // #263: 0.5 is a fixed cut-off, never read as a calibrated probability.
    expect(s.headline).toBe('37.5% of the analysed area scored 0.5 or more');
    expect(s.note).toBe("Score 0.5 is a fixed cut-off, not a calibrated probability or the vendor's operating point.");
  });

  it('formats short and long durations', () => {
    expect(summarizePathologyRun(out({ durationMs: 420 }), {}).duration).toBe('420 ms');
    expect(summarizePathologyRun(out({ durationMs: 125_000 }), {}).duration).toBe('2 min 5 s');
  });
});
