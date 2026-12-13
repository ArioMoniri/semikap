/**
 * Test page for the chart kit (e2e/chart-kit.spec.ts). It is built on its own
 * by the spec and never by `npm run build`, so it is not part of the app:
 * no route, no chunk, nothing in dist/.
 *
 * What it draws is measured from the real example CT (examples/CT_AVM.nii.gz)
 * by ./data.ts when the page is built, and handed over as `__KIT_DATA__`.
 *
 *   ?state=empty | one | many     how much of that data the charts get (default many)
 *   ?theme=light | dark           the theme class on <html> (default dark)
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/wght.css';
import '../../../src/index.css';
import { ChartFrame } from '../../../src/components/plots/ChartFrame';
import { DotStrip } from '../../../src/components/plots/DotStrip';
import { HeatGrid } from '../../../src/components/plots/HeatGrid';
import { SliceStrip } from '../../../src/components/plots/SliceStrip';
import { svgToPng } from '../../../src/lib/plots/export';
import { dotStripTable, heatGridTable, sliceStripTable } from '../../../src/lib/plots/kit';
import type { KitData, KitState } from './data';

/** Put in by the build (e2e/fixtures/chart-kit.ts): the data for each state. */
declare const __KIT_DATA__: Record<KitState, KitData>;

const params = new URLSearchParams(location.search);
const state = (params.get('state') ?? 'many') as KitState;
document.documentElement.classList.add(params.get('theme') === 'light' ? 'light' : 'dark');

/** What the page was asked to go to: the spec reads it after a click or Enter on a cell. */
const selected: string[] = [];
(window as unknown as { __kitSelected: string[] }).__kitSelected = selected;

/**
 * The image of one chart as it is right now (base64), made by the same
 * function the menu uses. The menu takes focus away from the chart; this lets
 * the spec make the image while a mark still has its focus ring and tooltip.
 */
(window as unknown as { __kitPng: (testId: string) => Promise<string> }).__kitPng = async (testId) => {
  const svg = document.querySelector<SVGSVGElement>(`[data-testid="${testId}"] svg[data-chart]`)!;
  const bytes = new Uint8Array(await (await svgToPng(svg, { scale: 2 })).arrayBuffer());
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

const { grid, sliceMap, share, volumes } = __KIT_DATA__[state];

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main style={{ background: 'rgb(var(--bg-panel))', minHeight: '100%', overflow: 'auto', height: '100vh' }}>
      <div style={{ display: 'grid', gap: 32, maxWidth: 760, padding: 24 }}>
        <div data-testid="kit-grid">
          <ChartFrame title={grid.title} caption={grid.caption} table={heatGridTable(grid.data)}>
            <HeatGrid {...grid.data} summary={grid.summary} empty={grid.empty} />
          </ChartFrame>
        </div>
        <div data-testid="kit-slice-map">
          <ChartFrame title={sliceMap.title} caption={sliceMap.caption} table={sliceStripTable(sliceMap.rows, sliceMap.titles)}>
            <SliceStrip
              rows={sliceMap.rows}
              range={sliceMap.range}
              current={sliceMap.current}
              {...sliceMap.titles}
              onSelect={(index, rowId) => selected.push(`${rowId}:${index}`)}
              summary={sliceMap.summary}
              empty={sliceMap.empty}
            />
          </ChartFrame>
        </div>
        <div data-testid="kit-share">
          <ChartFrame title={share.title} caption={share.caption} table={sliceStripTable(share.rows, share.titles)}>
            <SliceStrip
              rows={share.rows}
              range={share.range}
              {...share.titles}
              valueDomain={share.valueDomain}
              reference={share.reference}
              summary={share.summary}
              empty={share.empty}
            />
          </ChartFrame>
        </div>
        <div data-testid="kit-volumes">
          <ChartFrame title={volumes.title} caption={volumes.caption} table={dotStripTable(volumes.rows, volumes.titles)}>
            <DotStrip rows={volumes.rows} {...volumes.titles} scale="log" summary={volumes.summary} empty={volumes.empty} />
          </ChartFrame>
        </div>
      </div>
    </main>
  </StrictMode>
);
