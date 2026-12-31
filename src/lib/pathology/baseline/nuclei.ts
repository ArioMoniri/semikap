/**
 * The built-in nuclei and per-cell stain intensity baseline (#C2): a
 * classical method, every step and threshold shown.
 *
 * 1. Colour deconvolution of the region (deconvolution.ts).
 * 2. The nuclear signal: haematoxylin for H&E; haematoxylin plus DAB for
 *    haematoxylin-DAB (a positive nucleus is brown, not blue).
 * 3. Smoothed with a Gaussian of σ = 1 µm, thresholded with Otsu's method on
 *    the tissue's pixels (never below a floor), opened, small holes filled.
 * 4. Touching nuclei split by a marker-controlled watershed of the distance
 *    transform (in µm), from its local maxima at least ~2 nuclear radii apart.
 * 5. Per nucleus: area, centroid, mean DAB in the nucleus and in a ring
 *    around it (the membrane and cytoplasm next to it), and how much of the
 *    ring is stained (completeness, for membrane scoring).
 * 6. Nuclei outside the area range are kept but excluded, with the reason.
 * 7. Intensity bins 0, 1+, 2+ and 3+ from the mean DAB of the chosen
 *    compartment against three thresholds.
 *
 * Coordinates of the results are pixels of the analysed picture; the caller
 * maps them to level 0. Pure: no DOM, no storage, no network.
 */
import { deconvolve, HDAB, HE, type StainSet } from './deconvolution';
import { connectedComponents, dilate, distanceTransform, fillHoles, gaussianBlur, localMaxima, open, otsuThreshold, watershed } from './morphology';

export type Compartment = 'nucleus' | 'membrane' | 'cell';

export interface NucleiSettings {
  /** The stains of the slide. */
  stain: 'he' | 'hdab';
  /** Least nuclear area kept as a cell, µm². */
  minAreaUm2: number;
  /** Most nuclear area kept as a cell, µm². */
  maxAreaUm2: number;
  /** Least smoothed nuclear OD a nucleus pixel may have, whatever Otsu's threshold. */
  minNuclearOd: number;
  /** Otsu's threshold of the nuclear signal times this (below 1 takes in paler nuclei and nuclear edges). */
  thresholdScale: number;
  /** Local contrast: a nucleus pixel also stands this far (OD) above the signal's mean over ~`localUm` around it; 0 turns the local test off. */
  localMargin: number;
  /** The width (Gaussian σ, µm) of the local mean. */
  localUm: number;
  /** How much of the DAB goes into the nuclear signal (haematoxylin-DAB only): 1 for nuclear markers, whose positive nuclei are brown; 0 for membrane markers, whose nuclei stay blue inside a brown ring. */
  dabWeight: number;
  /** Typical nuclear radius, µm: sets the smoothing of the distance map and the least spacing of seeds. */
  nucleusRadiusUm: number;
  /** Width of the ring around each nucleus read for membrane staining, µm. */
  ringUm: number;
  /** Where the DAB of a cell is read for its bin: the nucleus (nuclear markers), the ring around it (membrane markers), or the higher of the two (either). */
  compartment: Compartment;
  /** Mean DAB (OD) at which a cell is 1+, 2+ and 3+. */
  binThresholds: readonly [number, number, number];
}

export const NUCLEI_DEFAULTS: Readonly<NucleiSettings> = Object.freeze({
  stain: 'hdab',
  minAreaUm2: 10,
  maxAreaUm2: 250,
  minNuclearOd: 0.12,
  thresholdScale: 0.7,
  dabWeight: 0,
  localMargin: 0.02,
  localUm: 3,
  nucleusRadiusUm: 2.2,
  ringUm: 1.5,
  compartment: 'nucleus',
  binThresholds: [0.23, 0.45, 0.7] as const,
});

export interface Cell {
  /** 1-based, the cell's label in the label image. */
  id: number;
  /** Centroid, picture pixels. */
  x: number;
  y: number;
  areaUm2: number;
  /** Mean haematoxylin (OD units). */
  hematoxylin: number;
  /** Mean DAB in the nucleus (0 for H&E). */
  dabNucleus: number;
  /** Mean DAB in the ring around the nucleus (0 for H&E). */
  dabRing: number;
  /** Share of the ring with DAB at or above the 1+ threshold, 0..1. */
  ringComplete: number;
  /** 0, 1, 2 or 3 (for 0, 1+, 2+, 3+); null for an excluded cell. */
  bin: 0 | 1 | 2 | 3 | null;
  /** Why the cell is excluded, or null when counted. */
  excluded: 'too-small' | 'too-large' | null;
}

export interface NucleiResult {
  width: number;
  height: number;
  /** 0 outside nuclei, else the cell's id. */
  labels: Int32Array;
  cells: Cell[];
  /** The threshold on the smoothed nuclear signal that was used (OD). */
  threshold: number;
  settings: NucleiSettings;
}

export interface Picture {
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  /** µm per picture pixel, each axis. */
  mppX: number;
  mppY: number;
}

/** The bin of a mean DAB value against the thresholds. */
export function binOf(dab: number, t: readonly [number, number, number]): 0 | 1 | 2 | 3 {
  return dab >= t[2] ? 3 : dab >= t[1] ? 2 : dab >= t[0] ? 1 : 0;
}

/** Segment nuclei and read each cell's stain intensity. */
export function segmentNuclei(p: Picture, settings: NucleiSettings = NUCLEI_DEFAULTS, stains?: StainSet): NucleiResult {
  const size = { width: p.width, height: p.height };
  const n = p.width * p.height;
  const set = stains ?? (settings.stain === 'he' ? HE : HDAB);
  const d = deconvolve(p.rgba, p.width, p.height, set);
  const h = d.stains[0];
  const dab = settings.stain === 'hdab' ? d.stains[1] : null;
  const signal = new Float32Array(n);
  for (let i = 0; i < n; i++) signal[i] = Math.max(0, h[i]!) + (dab ? settings.dabWeight * Math.max(0, dab[i]!) : 0);
  const smooth = gaussianBlur(signal, size, 1 / p.mppX, 1 / p.mppY);
  // Otsu on tissue only: glass (total OD under 0.15) would pull the threshold down.
  const tissue = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (d.total[i]! >= 0.15) tissue[i] = 1;
  const t = Math.max(settings.minNuclearOd, (otsuThreshold(smooth, 0, 2, tissue) ?? settings.minNuclearOd) * settings.thresholdScale);
  let mask: Uint8Array = new Uint8Array(n);
  const local = settings.localMargin > 0 ? gaussianBlur(signal, size, settings.localUm / p.mppX, settings.localUm / p.mppY) : null;
  for (let i = 0; i < n; i++) if (local ? smooth[i]! >= settings.minNuclearOd && smooth[i]! >= local[i]! + settings.localMargin && smooth[i]! >= t : smooth[i]! >= t) mask[i] = 1;
  const rx = Math.max(1, Math.round(0.75 / p.mppX));
  const ry = Math.max(1, Math.round(0.75 / p.mppY));
  mask = open(mask, size, rx, ry);
  mask = fillHoles(mask, size, Math.round(settings.minAreaUm2 / (p.mppX * p.mppY)));

  // Seeds: maxima of the smoothed distance map, ~one nuclear radius apart.
  const dist = distanceTransform(mask, size, p.mppX, p.mppY);
  const r = settings.nucleusRadiusUm;
  const ds = gaussianBlur(dist, size, (0.35 * r) / p.mppX, (0.35 * r) / p.mppY);
  const seeds = localMaxima(ds, size, Math.max(1, Math.round((0.8 * r) / p.mppX)), Math.max(1, Math.round((0.8 * r) / p.mppY)), 0.3 * r * 0.5, mask);
  // Mask parts with no seed (small round bits) become their own cells.
  const comps = connectedComponents(mask, size);
  const seeded = new Uint8Array(comps.count + 1);
  for (let i = 0; i < n; i++) if (seeds.labels[i]) seeded[comps.labels[i]!] = 1;
  const markers = seeds.labels.slice();
  let next = seeds.count;
  const extra = new Int32Array(comps.count + 1);
  for (let i = 0; i < n; i++) {
    const c = comps.labels[i]!;
    if (!c || seeded[c]) continue;
    if (!extra[c]) extra[c] = ++next;
    markers[i] = extra[c]!;
  }
  const neg = new Float32Array(n);
  for (let i = 0; i < n; i++) neg[i] = -ds[i]!;
  const raw = watershed(neg, markers, mask, size);

  // Renumber 1..k in scan order, and measure.
  const map = new Int32Array(next + 1);
  let k = 0;
  const labels = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const l = raw[i]!;
    if (!l) continue;
    if (!map[l]) map[l] = ++k;
    labels[i] = map[l]!;
  }
  const area = new Float64Array(k + 1);
  const sx = new Float64Array(k + 1);
  const sy = new Float64Array(k + 1);
  const sh = new Float64Array(k + 1);
  const sd = new Float64Array(k + 1);
  for (let i = 0; i < n; i++) {
    const l = labels[i]!;
    if (!l) continue;
    const x = i % p.width;
    area[l]!++;
    sx[l]! += x;
    sy[l]! += (i - x) / p.width;
    sh[l]! += h[i]!;
    if (dab) sd[l]! += dab[i]!;
  }
  // The ring: pixels within ringUm of a nucleus and in no nucleus, given to the nearest nucleus by a second flood.
  const ringR = { x: Math.max(1, Math.round(settings.ringUm / p.mppX)), y: Math.max(1, Math.round(settings.ringUm / p.mppY)) };
  const nuclei = new Uint8Array(n);
  for (let i = 0; i < n; i++) nuclei[i] = labels[i] ? 1 : 0;
  const around = dilate(nuclei, size, ringR.x, ringR.y);
  const ringOwner = watershed(new Float32Array(n), labels, around, size);
  const rn = new Float64Array(k + 1);
  const rd = new Float64Array(k + 1);
  const rs = new Float64Array(k + 1);
  const t1 = settings.binThresholds[0];
  if (dab) {
    for (let i = 0; i < n; i++) {
      if (labels[i] || !around[i] || d.total[i]! < 0.05) continue;
      const l = ringOwner[i]!;
      if (!l) continue;
      rn[l]!++;
      rd[l]! += dab[i]!;
      if (dab[i]! >= t1) rs[l]!++;
    }
  }
  const pxArea = p.mppX * p.mppY;
  const cells: Cell[] = [];
  for (let l = 1; l <= k; l++) {
    const a = area[l]! * pxArea;
    const excluded = a < settings.minAreaUm2 ? 'too-small' : a > settings.maxAreaUm2 ? 'too-large' : null;
    const dn = dab ? sd[l]! / area[l]! : 0;
    const dr = dab && rn[l] ? rd[l]! / rn[l]! : 0;
    const v = settings.compartment === 'membrane' ? dr : settings.compartment === 'cell' ? Math.max(dn, dr) : dn;
    cells.push({
      id: l,
      x: sx[l]! / area[l]!,
      y: sy[l]! / area[l]!,
      areaUm2: a,
      hematoxylin: sh[l]! / area[l]!,
      dabNucleus: dn,
      dabRing: dr,
      ringComplete: rn[l] ? rs[l]! / rn[l]! : 0,
      bin: excluded || !dab ? (excluded ? null : 0) : binOf(v, settings.binThresholds),
      excluded,
    });
  }
  return { width: p.width, height: p.height, labels, cells, threshold: t, settings: { ...settings, binThresholds: [...settings.binThresholds] as [number, number, number] } };
}

/** Bin colours of the per-cell display: 0 blue, 1+ yellow, 2+ orange, 3+ red, excluded grey. */
export const BIN_COLOURS: Readonly<Record<'0' | '1' | '2' | '3' | 'excluded', readonly [number, number, number]>> = {
  '0': [60, 110, 230],
  '1': [245, 200, 0],
  '2': [245, 120, 0],
  '3': [215, 25, 30],
  excluded: [150, 150, 150],
};

/**
 * The cells as an RGBA picture of the result's size: each nucleus filled in
 * its bin's colour, its outline stronger, excluded cells grey.
 */
export function cellsOverlay(r: NucleiResult): Uint8ClampedArray {
  const { width: w, height: h, labels } = r;
  const out = new Uint8ClampedArray(w * h * 4);
  const colour: (readonly number[])[] = [[0, 0, 0]];
  for (const c of r.cells) colour[c.id] = c.excluded ? BIN_COLOURS.excluded : BIN_COLOURS[String(c.bin ?? 0) as '0'];
  for (let i = 0; i < w * h; i++) {
    const l = labels[i]!;
    if (!l) continue;
    const x = i % w;
    const edge = x === 0 || x === w - 1 || i < w || i >= w * (h - 1) || labels[i - 1] !== l || labels[i + 1] !== l || labels[i - w] !== l || labels[i + w] !== l;
    const c = colour[l]!;
    out[i * 4] = c[0]!;
    out[i * 4 + 1] = c[1]!;
    out[i * 4 + 2] = c[2]!;
    out[i * 4 + 3] = edge ? 255 : 90;
  }
  return out;
}
