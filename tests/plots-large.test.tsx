/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SCATTER_DOT_LIMIT, Scatter } from '../src/components/plots/Plots';

/**
 * #184: Evaluate › Analysis crashed with "Maximum call stack size exceeded" on a
 * large result set (the scatter spread every point into Math.min / Math.max).
 */
const N = 200_000;

describe('charts with 200,000 values', () => {
  it('the scatter draws every point without throwing, as one path per colour', () => {
    const points = Array.from({ length: N }, (_, i) => ({ x: (i % 1000) / 10, y: Math.sin(i) * 5, color: (i % 2 ? 1 : 2) as 1 | 2 }));
    let html = '';
    expect(() => {
      html = renderToStaticMarkup(<Scatter points={points} xLabel="Mean" yLabel="Difference" refLines={[{ y: 0, color: 2, label: 'Bias' }]} />);
    }).not.toThrow();
    expect(html.match(/data-testid="scatter-dots"/g)).toHaveLength(2);
    expect(html).not.toContain('<circle');
    // The axes still cover the data.
    expect(html).toContain('100');
  });

  it('a small scatter still draws one dot per point', () => {
    const points = Array.from({ length: SCATTER_DOT_LIMIT }, (_, i) => ({ x: i, y: i % 7 }));
    const html = renderToStaticMarkup(<Scatter points={points} xLabel="x" yLabel="y" />);
    expect(html.match(/<circle/g)).toHaveLength(SCATTER_DOT_LIMIT);
  });
});
