/**
 * The files of Evaluate › Many models figures: each {@link FigureSpec} drawn
 * off screen by ./ManyModelsFigure FigureChart, in the light theme on white,
 * and written as a 300-dpi PNG (the chart kit's painter, lib/plots/export
 * svgToPng, plus a pHYs tag), a standalone SVG (lib/ui/figure-export) or the
 * CSV of its table. The specs given are the export view's (pseudonymised);
 * nothing is sent anywhere.
 */
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { FigureSpec } from '../../lib/benchmark/many-models';
import { CSV_TYPE, svgToPng, tableToCsv } from '../../lib/plots/export';
import { EXPORT_SCALE, lightThemeStyle, setPngDpi, standaloneSvg } from '../../lib/ui/figure-export';
import { FigureChart } from './ManyModelsFigure';

export interface FigureFile {
  name: string;
  data: Uint8Array;
}

/** Exports are on white, whatever the theme on screen. */
const WHITE = 'rgb(255 255 255)';
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const utf8 = (text: string) => new TextEncoder().encode(text);
/** The CSV as ChartFrame writes it: with a byte-order mark, so spreadsheet programs read non-ASCII labels. */
const csvBytes = (spec: FigureSpec) => utf8(`\uFEFF${tableToCsv(spec.table)}`);

/**
 * The files of each figure (`<id>.png`, `<id>.svg`, `<id>.csv`, as asked),
 * drawn one at a time off screen in the light theme on white. `onEach` is
 * told how many are done, for a progress bar.
 */
export async function figureFiles(
  specs: readonly FigureSpec[],
  formats: readonly ('png' | 'svg' | 'csv')[],
  onEach?: (done: number) => void
): Promise<FigureFile[]> {
  const out: FigureFile[] = [];
  const drawn = formats.filter((f) => f !== 'csv');
  if (drawn.length === 0) {
    for (const spec of specs) out.push({ name: `${spec.id}.csv`, data: csvBytes(spec) });
    onEach?.(specs.length);
    return out;
  }
  const stage = document.createElement('div');
  stage.setAttribute('aria-hidden', 'true');
  stage.setAttribute('data-figure-stage', '');
  // Custom properties are set one by one: assigning them to the style object does nothing.
  for (const [name, value] of Object.entries(lightThemeStyle())) stage.style.setProperty(name, value);
  Object.assign(stage.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: '760px',
    background: WHITE,
    color: 'rgb(var(--fg))',
    pointerEvents: 'none',
  });
  document.body.appendChild(stage);
  const root = createRoot(stage);
  try {
    for (const [i, spec] of specs.entries()) {
      flushSync(() =>
        root.render(
          <div className="space-y-2 p-3">
            <h4 data-stage="title" className="text-title font-semibold text-fg">
              {spec.title}
            </h4>
            <div data-stage="chart">
              <FigureChart spec={spec} />
            </div>
            <p data-stage="caption" className="text-body-sm text-muted">
              {spec.caption}
            </p>
          </div>
        )
      );
      // The kit's charts measure their box and lay out again: give them two frames.
      await nextFrame();
      await nextFrame();
      const svg =
        stage.querySelector<SVGSVGElement>('[data-stage="chart"] svg[data-chart]') ??
        stage.querySelector<SVGSVGElement>('[data-stage="chart"] svg');
      if (!svg) throw new Error('A figure has no drawing.');
      const title = stage.querySelector('[data-stage="title"]')!;
      const caption = stage.querySelector('[data-stage="caption"]')!;
      for (const format of formats) {
        if (format === 'csv') out.push({ name: `${spec.id}.csv`, data: csvBytes(spec) });
        else if (format === 'svg') out.push({ name: `${spec.id}.svg`, data: utf8(standaloneSvg(svg, WHITE)) });
        else {
          const blob = await svgToPng(svg, {
            scale: EXPORT_SCALE,
            padding: 12,
            title: { text: spec.title, like: title },
            caption: { text: spec.caption, like: caption },
          });
          out.push({ name: `${spec.id}.png`, data: setPngDpi(new Uint8Array(await blob.arrayBuffer()), 300) });
        }
      }
      onEach?.(i + 1);
    }
  } finally {
    root.unmount();
    stage.remove();
  }
  return out;
}

export const FIGURE_TYPES: Record<'png' | 'svg' | 'csv', string> = {
  png: 'image/png',
  svg: 'image/svg+xml',
  csv: CSV_TYPE,
};
