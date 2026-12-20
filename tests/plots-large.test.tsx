/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SCATTER_DOT_LIMIT, SCATTER_DOTS_PER_PATH, Scatter } from '../src/components/plots/Plots';

/**
 * #184: Evaluate › Analysis crashed with "Maximum call stack size exceeded" on a
 * large result set (the scatter spread every point into Math.min / Math.max).
 */
const N = 200_000;

describe('charts with 200,000 values', () => {
  it('the scatter draws every point without throwing, in paths of 500 dots that take turns by colour', () => {
    const points = Array.from({ length: N }, (_, i) => ({ x: (i % 1000) / 10, y: Math.sin(i) * 5, color: (i % 2 ? 1 : 2) as 1 | 2 }));
    let html = '';
    expect(() => {
      html = renderToStaticMarkup(<Scatter points={points} xLabel="Mean" yLabel="Difference" refLines={[{ y: 0, color: 2, label: 'Bias' }]} />);
    }).not.toThrow();
    const paths = [...html.matchAll(/<path data-testid="scatter-dots" d="([^"]*)" fill-opacity="0.75" style="fill:rgb\(var\(--data-(\d)\)\)"><\/path>/g)];
    // 100,000 points per colour, 500 per path: 200 paths each, alternating colours.
    expect(SCATTER_DOTS_PER_PATH).toBe(500);
    expect(paths).toHaveLength(400);
    expect(paths.slice(0, 4).map((m) => m[2])).toEqual(['2', '1', '2', '1']);
    // Every dot is a circle of radius 2.5 around its centre, exactly as the circles drew it.
    const dot = /M-?[\d.e+-]+,-?[\d.e+-]+m-2\.5,0a2\.5,2\.5 0 1,0 5,0a2\.5,2\.5 0 1,0 -5,0/g;
    for (const [, d] of paths) {
      expect(d!.replace(dot, '')).toBe('');
      expect(d!.match(dot)).toHaveLength(500);
    }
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
