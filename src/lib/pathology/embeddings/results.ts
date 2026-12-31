/**
 * Embedding results as pathology run outputs (issue #373), so the viewer's
 * overlay, legend and Export treat them like any model's:
 *
 *  - similarity to a marked region: a heatmap, one value per patch, the
 *    cosine similarity scaled to the slide's range (lowest 0, highest 1);
 *  - a linear probe: a patch classification, each patch its most likely
 *    class with that probability.
 *
 * Patches that were not embedded (bare glass) stay clear. The "model" of each
 * result is described by a manifest of its own: the encoder's µm/px and patch
 * size, a name that says what it is, and a SHA-256 over the encoder's and the
 * probe's numbers, so a result can be traced to what made it.
 */

import { DETECTION_EMPTY } from '../overlay';
import { parsePathologyManifest } from '../manifest';
import type { PathologyManifest, PathologyRunOutput } from '../../../types';
import type { PatchGrid } from './patch-grid';
import type { Probe } from './logreg';

export interface EncoderInfo {
  name: string;
  version: string;
  /** SHA-256 of the encoder file. */
  sha256: string;
  licence: string;
  mpp: number;
  size: number;
}

/** Grid extent at level 0 and the result's µm per pixel (one pixel per patch). */
function frame(grid: PatchGrid, enc: EncoderInfo) {
  return {
    roi: { x: grid.roi.x, y: grid.roi.y, width: grid.cols * grid.stepX, height: grid.rows * grid.stepY },
    mpp: enc.mpp * enc.size,
  };
}

/** Heatmap of similarity: `scores[k]` for the patch `embedded[k]` of the grid. */
export function similarityOutput(
  grid: PatchGrid,
  embedded: readonly number[],
  scores: Float32Array,
  enc: EncoderInfo,
  slideMpp: { x: number; y: number }
): Omit<PathologyRunOutput, 'provider' | 'attempted' | 'durationMs'> {
  const buffer = new Uint8Array(grid.cols * grid.rows);
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of scores) {
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  const span = hi - lo || 1;
  embedded.forEach((cell, k) => {
    buffer[cell] = Math.max(1, Math.round(((scores[k]! - lo) / span) * 255));
  });
  const f = frame(grid, enc);
  return { kind: 'heatmap', roi: f.roi, mpp: f.mpp, slideMpp, resultWidth: grid.cols, resultHeight: grid.rows, buffer, transparentLabel: 0 };
}

/** Patch classification from probe probabilities (`probs`: one row of C per embedded patch). */
export function probeOutput(
  grid: PatchGrid,
  embedded: readonly number[],
  probs: Float32Array,
  classes: number,
  enc: EncoderInfo,
  slideMpp: { x: number; y: number }
): Omit<PathologyRunOutput, 'provider' | 'attempted' | 'durationMs'> {
  const buffer = new Uint8Array(grid.cols * grid.rows).fill(DETECTION_EMPTY);
  const patches: NonNullable<PathologyRunOutput['patches']> = [];
  embedded.forEach((cell, k) => {
    let best = 0;
    for (let c = 1; c < classes; c++) if (probs[k * classes + c]! > probs[k * classes + best]!) best = c;
    buffer[cell] = best;
    const g = grid.cells[cell]!;
    patches.push({
      x: g.x,
      y: g.y,
      width: g.width,
      height: g.height,
      label: best,
      score: probs[k * classes + best]!,
      probs: Array.from(probs.subarray(k * classes, (k + 1) * classes)),
    });
  });
  const f = frame(grid, enc);
  return {
    kind: 'classification',
    roi: f.roi,
    mpp: f.mpp,
    slideMpp,
    resultWidth: grid.cols,
    resultHeight: grid.rows,
    buffer,
    transparentLabel: DETECTION_EMPTY,
    patches,
  };
}

const PALETTE = ['#22c55e', '#ef4444', '#3b82f6', '#f59e0b', '#a855f7', '#14b8a6', '#ec4899', '#84cc16'];

function base(enc: EncoderInfo) {
  return {
    license: enc.licence,
    mpp: enc.mpp,
    patch: [enc.size, enc.size],
    stride: [enc.size, enc.size],
    channelOrder: 'rgb',
    normalization: { type: 'minmax', min: 0, max: 1 },
    preferredEP: 'auto',
  };
}

export function similarityManifest(enc: EncoderInfo): PathologyManifest {
  return parsePathologyManifest({
    ...base(enc),
    name: `Similar regions (${enc.name})`,
    version: enc.version,
    output: { type: 'heatmap', label: 'similar to the marked region', color: '#f59e0b' },
  });
}

export function probeManifest(enc: EncoderInfo, probe: Probe): PathologyManifest {
  return parsePathologyManifest({
    ...base(enc),
    name: `Linear probe on ${enc.name}`,
    version: `${probe.counts.reduce((a, b) => a + b, 0)} patches`,
    output: {
      type: 'classification',
      labels: Object.fromEntries(probe.classes.map((c, i) => [String(i), c])),
      colors: Object.fromEntries(probe.classes.map((_, i) => [String(i), PALETTE[i % PALETTE.length]!])),
    },
  });
}

/** The bytes a probe result is traced by: the encoder's SHA-256 and the probe's numbers. */
export function probeBytes(enc: EncoderInfo, probe: Probe): Uint8Array {
  const head = new TextEncoder().encode(`${enc.sha256}\n${probe.classes.join('\t')}\n`);
  const w = new Uint8Array(probe.weights.buffer.slice(0));
  const b = new Uint8Array(probe.bias.buffer.slice(0));
  const out = new Uint8Array(head.length + w.length + b.length);
  out.set(head, 0);
  out.set(w, head.length);
  out.set(b, head.length + w.length);
  return out;
}
