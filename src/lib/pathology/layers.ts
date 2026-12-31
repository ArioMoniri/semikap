/**
 * The slide's layers as the layer panel lists them (#287, PV2): the
 * reference and products (vector outlines, useSlideOverlays.ts), then the
 * model result, the reviewer's brush and the SAM mask (rasters). Every
 * layer has show or hide and an opacity. Display only: opacity changes
 * what is drawn on screen and in the view PNG, never a saved mask or file.
 */

/** The raster layers, in the order they are drawn and listed. */
export type RasterLayerKey = 'model' | 'brush' | 'sam';

export interface LayerLook {
  visible: boolean;
  /** 0..1. */
  opacity: number;
}

export interface RasterLayerInfo {
  key: RasterLayerKey;
  /** Its name in the panel and on the slide's key. */
  name: string;
  /** The opacity it opens with. */
  opacity: number;
}

export const RASTER_LAYERS: readonly RasterLayerInfo[] = [
  { key: 'model', name: 'Model result', opacity: 0.55 },
  { key: 'brush', name: 'Reviewer', opacity: 0.7 },
  { key: 'sam', name: 'SAM', opacity: 1 },
];

/** Opacity of a vector layer when it opens. */
export const VECTOR_OPACITY = 1;

export const defaultRasterLooks = (): Record<RasterLayerKey, LayerLook> =>
  Object.fromEntries(RASTER_LAYERS.map((l) => [l.key, { visible: true, opacity: l.opacity }])) as Record<RasterLayerKey, LayerLook>;

/** An opacity in 0..1 from anything a slider or a caller gives; not a number reads as fully opaque. */
export function clampOpacity(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.min(1, Math.max(0, v));
}

/** "55 %": the opacity as the panel shows and a screen reader reads it. */
export function opacityText(v: number): string {
  return `${Math.round(clampOpacity(v) * 100)} %`;
}

/** The alpha a layer is drawn with: none when hidden. */
export function drawnAlpha(look: LayerLook): number {
  return look.visible ? clampOpacity(look.opacity) : 0;
}

// ── Brush labels by name ────────────────────────────────────────────────

/** Brush colours, the second cue after a label's name. Same six colours as the radiology brush. */
export const BRUSH_PALETTE: ReadonlyArray<{ label: number; name: string; hex: string }> = [
  { label: 1, name: 'red', hex: '#ef4444' },
  { label: 2, name: 'green', hex: '#22c55e' },
  { label: 3, name: 'blue', hex: '#3b82f6' },
  { label: 4, name: 'yellow', hex: '#eab308' },
  { label: 5, name: 'cyan', hex: '#06b6d4' },
  { label: 6, name: 'magenta', hex: '#d946ef' },
];

/** Longest brush label name. */
export const BRUSH_NAME_MAX = 40;

/** "Label 1" … "Label n": the names brush labels open with. */
export const defaultBrushNames = (n: number): string[] => Array.from({ length: n }, (_, i) => `Label ${i + 1}`);

/**
 * A brush label's name as typed, made safe to show and save: control
 * characters out, spaces collapsed, at most {@link BRUSH_NAME_MAX}
 * characters. Empty falls back to "Label n".
 */
export function cleanBrushName(raw: string, label: number): string {
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, BRUSH_NAME_MAX).join('').trim() || `Label ${label}`;
}

/**
 * The value names a brush mask's sidecar gives: 0 is unlabelled; each label
 * goes by its name, with its number and colour after it. Two labels with
 * the same name are told apart by the number.
 */
export function brushValueNames(
  palette: readonly { label: number; hex: string }[],
  names: readonly string[]
): Record<number, string> {
  const values: Record<number, string> = { 0: 'unlabelled' };
  for (const c of palette) values[c.label] = `${cleanBrushName(names[c.label - 1] ?? '', c.label)} (label ${c.label}, ${c.hex})`;
  return values;
}
