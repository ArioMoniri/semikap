/**
 * Scale for the slide view and its figure (#287, PV4): how many µm one
 * screen pixel spans, a scale bar of a round length, and zoom presets in µm
 * per screen pixel. A zoom is named by what a pixel on screen covers, never
 * by an "×" that depends on the screen and the scanner.
 *
 * The µm per screen pixel is read off the view transform (level-0 px → CSS
 * px): a step of one CSS pixel along the screen's x axis maps back to a
 * level-0 vector, which is measured with the slide's µm per pixel along x
 * and y. So it is exact when the slide is turned, mirrored or has pixels that
 * are not square.
 */
import { maxOf } from '../stats/extent';
import { invertAffine, type Affine } from './view-transform';

export interface ScaleBar {
  /** Length on the slide. */
  um: number;
  /** Length on screen, CSS pixels (or figure pixels for a figure). */
  px: number;
  /** "500 µm", "1 mm", "2.5 mm". */
  label: string;
}

/** µm one CSS pixel spans along the screen's x axis, or null without a resolution. */
export function screenUmPerPx(m: Affine, mppX: number | null, mppY: number | null): number | null {
  if (!(mppX! > 0) || !(mppY! > 0)) return null;
  const inv = invertAffine(m);
  const u = Math.hypot(inv.a * mppX!, inv.b * mppY!);
  return Number.isFinite(u) && u > 0 ? u : null;
}

/** A length in µm as the bar says it: µm under 1 mm, mm from there. */
export function lengthLabel(um: number): string {
  if (um < 1000) return `${trim(um)} µm`;
  return `${trim(um / 1000)} mm`;
}

const trim = (v: number) => String(Number(v.toPrecision(6)));

/** Round lengths: 1, 2 and 5 times a power of ten. */
const STEPS = [1, 2, 5];

/**
 * The scale bar for `umPerPx`: the longest round length (1, 2 or 5 × 10ⁿ µm)
 * that is at most `maxPx` long. Null when there is no resolution.
 */
export function chooseScaleBar(umPerPx: number | null, maxPx = 160): ScaleBar | null {
  if (!(umPerPx! > 0) || !Number.isFinite(umPerPx!)) return null;
  const maxUm = umPerPx! * maxPx;
  // 1 × 10^⌊log₁₀ max⌋ always fits; 2× and 5× when they do.
  const exp = Math.floor(Math.log10(maxUm) + 1e-12);
  const best = maxOf(STEPS.map((s) => s * 10 ** exp).filter((um) => um <= maxUm * (1 + 1e-9)));
  const um = Number(best.toPrecision(6));
  return { um, px: um / umPerPx!, label: lengthLabel(um) };
}

/** Zoom presets, µm per screen pixel, coarse to fine. */
export const ZOOM_PRESETS_UM: readonly number[] = [16, 8, 4, 2, 1, 0.5, 0.25];

/**
 * The presets a slide can show: no finer than the viewer's limit
 * (`maxPixelRatio` screen pixels per slide pixel at most) and no coarser
 * than `coarsestUm` (the whole slide at half the view's size).
 */
export function zoomPresets(slideUmPerPx: number, coarsestUm: number, maxPixelRatio = 8): number[] {
  if (!(slideUmPerPx > 0)) return [];
  const finest = slideUmPerPx / maxPixelRatio;
  return ZOOM_PRESETS_UM.filter((u) => u >= finest * (1 - 1e-9) && u <= coarsestUm * (1 + 1e-9));
}

/** "2 µm", "0.25 µm", "2.37 µm": a zoom in µm per screen pixel, without the unit's "per pixel". */
export function zoomText(umPerPx: number): string {
  const v = umPerPx >= 10 ? umPerPx.toFixed(0) : umPerPx >= 1 ? umPerPx.toFixed(2) : umPerPx.toFixed(3);
  return `${String(Number(v))} µm`;
}

/** The preset a zoom is on, within 1 %, or null. */
export function presetAt(umPerPx: number, presets: readonly number[]): number | null {
  return presets.find((p) => Math.abs(umPerPx - p) / p <= 0.01) ?? null;
}
