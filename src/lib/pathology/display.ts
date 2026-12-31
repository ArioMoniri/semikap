// How a slide is shown on screen (#286): the slide's own colour profile, on
// or off, and brightness, contrast and gamma. All of it is display only.
// Model input, SAM input, the label mask, the overlay and the Result JSON are
// always made from the stored pixels; only tiles drawn in the slide view and
// the "Current view" figure go through these settings, and the figure's
// caption states them. A review decision records them, so a reviewer's view
// can be set up again.
//
// For slides with more than 8 bits per sample the display window comes
// first (one per slide, slide-display window); these settings apply after it.

import type { StainNorm } from './baseline/stain-norm';

export interface SlideDisplaySettings {
  /** Show the slide through its embedded colour profile, converted to sRGB. */
  colourProfile: boolean;
  /** Added after contrast, as a share of full scale: -0.5 to 0.5. */
  brightness: number;
  /** Scale about mid-grey: 0.5 to 2. */
  contrast: number;
  /** Display gamma: 0.5 to 2; above 1 lightens the mid-tones. */
  gamma: number;
  /**
   * Stain normalisation for display (#391): the slide's fit and the target,
   * applied to each tile before brightness, contrast and gamma. Absent: off.
   */
  stainNorm?: StainNorm;
}

export const DEFAULT_DISPLAY: Readonly<SlideDisplaySettings> = Object.freeze({
  colourProfile: false,
  brightness: 0,
  contrast: 1,
  gamma: 1,
});

export const DISPLAY_LIMITS = {
  brightness: { min: -0.5, max: 0.5, step: 0.01 },
  contrast: { min: 0.5, max: 2, step: 0.01 },
  gamma: { min: 0.5, max: 2, step: 0.01 },
} as const;

type Adjustment = keyof typeof DISPLAY_LIMITS;

/** Clamp each value into its range; anything not a finite number becomes its default. */
export function normaliseDisplay(s: Partial<SlideDisplaySettings>): SlideDisplaySettings {
  const pick = (k: Adjustment) => {
    const v = s[k];
    const { min, max } = DISPLAY_LIMITS[k];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : DEFAULT_DISPLAY[k];
  };
  return {
    colourProfile: s.colourProfile === true,
    brightness: pick('brightness'),
    contrast: pick('contrast'),
    gamma: pick('gamma'),
    ...(s.stainNorm ? { stainNorm: s.stainNorm } : {}),
  };
}

/** True when brightness, contrast and gamma are all at their defaults. */
export function adjustmentsAtDefault(s: SlideDisplaySettings): boolean {
  return s.brightness === 0 && s.contrast === 1 && s.gamma === 1;
}

/**
 * The 256-entry table for brightness, contrast and gamma, or null when they
 * are at their defaults (the tile is then left as it is). Per channel, with
 * x = value / 255: x^(1 / gamma), then (x - 0.5) * contrast + 0.5, then
 * + brightness, clamped to 0..1 and rounded.
 */
export function adjustmentTable(s: SlideDisplaySettings): Uint8Array | null {
  if (adjustmentsAtDefault(s)) return null;
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    let x = (v / 255) ** (1 / s.gamma);
    x = (x - 0.5) * s.contrast + 0.5 + s.brightness;
    lut[v] = Math.round(Math.min(1, Math.max(0, x)) * 255);
  }
  return lut;
}

/** Apply the table to the colour channels of RGBA pixels, in place; alpha is kept. */
export function applyAdjustmentTable(rgba: Uint8ClampedArray | Uint8Array, lut: Uint8Array): void {
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = lut[rgba[i]!]!;
    rgba[i + 1] = lut[rgba[i + 1]!]!;
    rgba[i + 2] = lut[rgba[i + 2]!]!;
  }
}

/** "+10 %", "-5 %", "0 %". */
export function brightnessText(b: number): string {
  const pct = Math.round(b * 100);
  return `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)} %`;
}

/** The values that are off their default, for next to the sliders: "Brightness +10 %, gamma 0.90". Empty at the defaults. */
export function adjustmentSummary(s: SlideDisplaySettings): string {
  const parts: string[] = [];
  if (s.brightness !== 0) parts.push(`brightness ${brightnessText(s.brightness)}`);
  if (s.contrast !== 1) parts.push(`contrast ${s.contrast.toFixed(2)}`);
  if (s.gamma !== 1) parts.push(`gamma ${s.gamma.toFixed(2)}`);
  const text = parts.join(', ');
  return text ? text[0]!.toUpperCase() + text.slice(1) : '';
}

/** What the slide's colour profile is doing, in words. */
function colourProfileText(hasProfile: boolean, s: SlideDisplaySettings): string {
  if (!hasProfile) return 'no colour profile in the file';
  return s.colourProfile ? "slide's colour profile applied" : "slide's colour profile not applied";
}

/**
 * The figure caption line: every display setting, whatever its value.
 * "Display: slide's colour profile applied; brightness +10 %, contrast 1.00, gamma 1.00."
 */
export function displayCaption(hasProfile: boolean, s: SlideDisplaySettings): string {
  return (
    `Display: ${colourProfileText(hasProfile, s)}; brightness ${brightnessText(s.brightness)}, ` +
    `contrast ${s.contrast.toFixed(2)}, gamma ${s.gamma.toFixed(2)}` +
    (s.stainNorm ? `; stains normalised (${s.stainNorm.source.method === 'macenko' ? 'Macenko' : 'Reinhard'}) for display.` : '.')
  );
}

/** The display settings in a review decision, so the view can be set up again. */
export interface DisplayRecord {
  colourProfile: 'applied' | 'not-applied' | 'none-in-file';
  brightness: number;
  contrast: number;
  gamma: number;
  /** The stain normalisation shown, when on. */
  stainNorm?: StainNorm['source']['method'];
}

export function displayRecord(hasProfile: boolean, s: SlideDisplaySettings): DisplayRecord {
  return {
    colourProfile: !hasProfile ? 'none-in-file' : s.colourProfile ? 'applied' : 'not-applied',
    brightness: s.brightness,
    contrast: s.contrast,
    gamma: s.gamma,
    ...(s.stainNorm ? { stainNorm: s.stainNorm.source.method } : {}),
  };
}
