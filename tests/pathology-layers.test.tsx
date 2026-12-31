/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * The layer panel (#287, PV2): every layer has show or hide and an opacity,
 * the reviewer's brush and the SAM mask are layers like the overlays, brush
 * labels go by name, and the reference is drawn as a double line.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  BRUSH_NAME_MAX,
  BRUSH_PALETTE,
  RASTER_LAYERS,
  brushValueNames,
  clampOpacity,
  cleanBrushName,
  defaultBrushNames,
  defaultRasterLooks,
  drawnAlpha,
  opacityText,
} from '../src/lib/pathology/layers';
import { PathologyOverlayLegend, PathologyOverlaysPanel, type RasterLayerView } from '../src/components/pathology/PathologyOverlays';
import { PathologyTools } from '../src/components/pathology/PathologyTools';
import type { OverlayLayerView, SlideOverlays } from '../src/components/pathology/useSlideOverlays';

const noop = () => undefined;

function overlaysOf(layers: OverlayLayerView[]): SlideOverlays {
  return { layers, open: async () => undefined, remove: noop, setVisible: noop, setLook: noop, fitAll: noop, showFindings: async () => ({}) };
}

const reference: OverlayLayerView = {
  key: 'reference',
  name: 'Reference',
  style: { color: '#F0E442', lineDash: '', lineWidth: 2, marker: 'circle', double: true },
  visible: true,
  opacity: 1,
  status: 'shown',
  issues: [],
  notShown: 0,
  bounds: null,
};
const product: OverlayLayerView = {
  ...reference,
  key: 'product-1',
  name: 'Product 1',
  style: { color: '#7FB2FF', lineDash: '8,4', lineWidth: 2, marker: 'square' },
  opacity: 0.4,
};

const rasters = (present: Partial<Record<'model' | 'brush' | 'sam', boolean>>): RasterLayerView[] => {
  const looks = defaultRasterLooks();
  return RASTER_LAYERS.map((l) => ({ key: l.key, name: l.name, look: looks[l.key], present: present[l.key] ?? false }));
};

describe('layer looks', () => {
  it('opens the model result at the 0.55 it was fixed at, the brush at 0.7 and SAM opaque, all shown', () => {
    expect(defaultRasterLooks()).toEqual({
      model: { visible: true, opacity: 0.55 },
      brush: { visible: true, opacity: 0.7 },
      sam: { visible: true, opacity: 1 },
    });
    expect(RASTER_LAYERS.map((l) => l.name)).toEqual(['Model result', 'Reviewer', 'SAM']);
  });

  it('keeps opacity in 0..1 and draws a hidden layer with no alpha', () => {
    expect(clampOpacity(-0.2)).toBe(0);
    expect(clampOpacity(1.7)).toBe(1);
    expect(clampOpacity(Number.NaN)).toBe(1);
    expect(drawnAlpha({ visible: false, opacity: 0.8 })).toBe(0);
    expect(drawnAlpha({ visible: true, opacity: 0.8 })).toBe(0.8);
    expect(opacityText(0.55)).toBe('55 %');
    expect(opacityText(2)).toBe('100 %');
  });
});

describe('brush labels by name', () => {
  it('names labels "Label 1" … until renamed', () => {
    expect(defaultBrushNames(3)).toEqual(['Label 1', 'Label 2', 'Label 3']);
  });

  it('cleans a typed name: control characters and runs of spaces out, at most 40 characters, empty falls back', () => {
    expect(cleanBrushName('  Tumour\tbed \n ', 1)).toBe('Tumour bed');
    expect(cleanBrushName('', 4)).toBe('Label 4');
    expect(cleanBrushName('   ', 2)).toBe('Label 2');
    expect([...cleanBrushName('x'.repeat(60), 1)]).toHaveLength(BRUSH_NAME_MAX);
  });

  it('gives the mask sidecar each value by its name, then its number and colour', () => {
    const v = brushValueNames(BRUSH_PALETTE, ['Tumour', '', 'Stroma']);
    expect(v[0]).toBe('unlabelled');
    expect(v[1]).toBe('Tumour (label 1, #ef4444)');
    expect(v[2]).toBe('Label 2 (label 2, #22c55e)');
    expect(v[3]).toBe('Stroma (label 3, #3b82f6)');
    expect(v[6]).toBe('Label 6 (label 6, #d946ef)');
    // No colour names: a label is never called "red".
    expect(Object.values(v).join(' ')).not.toMatch(/\b(red|green|blue|yellow|cyan|magenta)\b/);
  });

  it('shows each label by its name in the brush settings, with a field to rename the chosen one', () => {
    const html = renderToStaticMarkup(
      <PathologyTools
        viewer={() => null}
        dragMode="brush"
        onDragMode={noop}
        brushLabel={2}
        onBrushLabel={noop}
        brushNames={['Tumour', 'Stroma']}
        onBrushName={noop}
        brushRadius={24}
        onBrushRadius={noop}
      />
    );
    const buttons = [...html.matchAll(/<button[^>]*data-brush-label="(\d)"[^>]*>(.*?)<\/button>/g)];
    expect(buttons.map((b) => b[2]!.replace(/<[^>]+>/g, ''))).toEqual(['Tumour', 'Stroma', 'Label 3', 'Label 4', 'Label 5', 'Label 6']);
    // The button's name is its text: no aria-label naming a colour.
    for (const b of buttons) expect(b[0]).not.toMatch(/aria-label/);
    expect(buttons[1]![0]).toMatch(/aria-pressed="true"/);
    expect(html).toMatch(/Name of this label<\/span><input[^>]*value="Stroma"/);
  });
});

describe('layer panel', () => {
  it('gives every overlay file show or hide and an opacity slider', () => {
    const html = renderToStaticMarkup(<PathologyOverlaysPanel overlays={overlaysOf([reference, product])} hasSlide />);
    expect(html).toMatch(/aria-label="Show Reference"/);
    expect(html).toMatch(/aria-label="Show Product 1"/);
    const slider = (name: string) => new RegExp(`<input[^>]*aria-label="${name} opacity"[^>]*>`).exec(html)?.[0] ?? '';
    expect(slider('Reference')).toMatch(/type="range"/);
    expect(slider('Reference')).toMatch(/aria-valuetext="100 %"/);
    expect(slider('Reference')).toMatch(/value="100"/);
    expect(slider('Product 1')).toMatch(/aria-valuetext="40 %"/);
    expect(slider('Product 1')).toMatch(/value="40"/);
  });

  it('lists the model result, Reviewer and SAM after the files; a layer with nothing yet says so', () => {
    const html = renderToStaticMarkup(
      <PathologyOverlaysPanel overlays={overlaysOf([])} hasSlide rasters={rasters({ model: true })} onRasterLook={noop} />
    );
    const rows = [...html.matchAll(/data-testid="raster-layer">(.*?)<\/li>/g)].map((m) => m[1]!);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/Model result/);
    expect(rows[0]).toMatch(/aria-label="Model result opacity" aria-valuetext="55 %"/);
    expect(rows[1]).toMatch(/Reviewer/);
    expect(rows[1]).toMatch(/Nothing painted yet/);
    expect(rows[1]).not.toMatch(/type="range"/);
    expect(rows[2]).toMatch(/No mask yet/);
  });

  it('puts Reviewer and SAM in the key on the slide only when they hold something', () => {
    const none = renderToStaticMarkup(<PathologyOverlayLegend overlays={overlaysOf([])} rasters={rasters({})} />);
    expect(none).toBe('');
    const html = renderToStaticMarkup(
      <PathologyOverlayLegend overlays={overlaysOf([reference])} rasters={rasters({ brush: true, sam: true })} />
    );
    const items = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
    expect(items).toEqual(['Reference', 'Reviewer', 'SAM']);
  });

  it('draws the reference in the key as a double line and a product as one dashed line', () => {
    const html = renderToStaticMarkup(<PathologyOverlayLegend overlays={overlaysOf([reference, product])} />);
    const swatches = [...html.matchAll(/<svg width="38"[^>]*>(.*?)<\/svg>/g)].map((m) => m[1]!);
    const coloured = (svg: string, hex: string) => new RegExp(`<g stroke="${hex}"[^>]*>(.*?)</g>`).exec(svg)?.[1] ?? '';
    expect(coloured(swatches[0]!, '#F0E442').match(/<line/g)).toHaveLength(2);
    const p = coloured(swatches[1]!, '#7FB2FF');
    expect(p.match(/<line/g)).toHaveLength(1);
    expect(p).toMatch(/stroke-dasharray="8,4"/);
  });
});
