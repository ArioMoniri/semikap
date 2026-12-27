// Colour handling shared by the on-screen overlay and the PNG export, so the
// exported image matches what the pathologist saw.

import type { PathologyManifest } from '../../types';

/** Colours for labels the manifest leaves uncoloured, indexed by label - 1. */
export const DEFAULT_LABEL_PALETTE = [
  '#ef4444',
  '#22c55e',
  '#3b82f6',
  '#eab308',
  '#06b6d4',
  '#d946ef',
] as const;

const HEX = /^#([0-9a-f]{6})$/i;

export function isHexColor(value: string): boolean {
  return HEX.test(value);
}

export function parseHex(hex: string): [number, number, number] {
  const m = HEX.exec(hex);
  if (!m) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1] as string, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** Overlay value drawn transparent for a manifest output: the background
 *  label for segmentation (default 0), "no detection" (255) for
 *  detection, none for classification unless the manifest names one. */
export function transparentLabelFor(output: PathologyManifest['output']): number | null {
  switch (output.type) {
    case 'segmentation':
      return output.transparentLabel === undefined ? 0 : output.transparentLabel;
    case 'classification':
      return output.transparentLabel ?? null;
    case 'detection':
    case 'instance-segmentation':
      return DETECTION_EMPTY;
    default:
      return null;
  }
}

/** Buffer value for "no detection here" in detection results. */
export const DETECTION_EMPTY = 255;

function paletteColor(label: number): string {
  const n = DEFAULT_LABEL_PALETTE.length;
  return DEFAULT_LABEL_PALETTE[(((label - 1) % n) + n) % n]!;
}

/** Label → colour for every label the manifest declares except the
 *  transparent one. For heatmaps, key 1 is the colour of a score of 1.0. */
export function resolveLabelColors(output: PathologyManifest['output']): Record<number, string> {
  if (output.type === 'heatmap') return { 1: output.color ?? '#ef4444' };
  const transparent = transparentLabelFor(output);
  const colors: Record<number, string> = {};
  for (const key of Object.keys(output.labels)) {
    const label = Number(key);
    if (label === transparent) continue;
    colors[label] = output.colors?.[label] ?? paletteColor(label);
  }
  return colors;
}

/**
 * Paint a one-byte-per-pixel result into RGBA. Label maps: `transparent`
 * (if not null) stays clear, other labels use `colors` at `alpha`.
 * Heatmaps: every pixel uses colours[1] with alpha = score (0..255).
 */
export function labelBufferToRgba(
  buffer: Uint8Array,
  colors: Record<number, string>,
  kind: 'labels' | 'heatmap',
  alpha = 200,
  transparent: number | null = 0
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(buffer.length * 4);
  if (kind === 'heatmap') {
    const [r, g, b] = parseHex(colors[1] ?? '#ef4444');
    for (let i = 0; i < buffer.length; i++) {
      out[i * 4] = r;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = b;
      out[i * 4 + 3] = buffer[i] as number;
    }
    return out;
  }
  const palette = new Map<number, [number, number, number]>();
  for (const [k, v] of Object.entries(colors)) palette.set(Number(k), parseHex(v));
  for (let i = 0; i < buffer.length; i++) {
    const label = buffer[i] as number;
    if (label === transparent) continue;
    let c = palette.get(label);
    if (!c) {
      c = parseHex(paletteColor(label));
      palette.set(label, c);
    }
    out[i * 4] = c[0];
    out[i * 4 + 1] = c[1];
    out[i * 4 + 2] = c[2];
    out[i * 4 + 3] = alpha;
  }
  return out;
}
