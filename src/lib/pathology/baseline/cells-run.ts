/**
 * How the nuclei baseline reads a region of a slide (#C2): the region at
 * the finest resolution the size cap allows (never finer than 0.25 µm per
 * pixel, the resolution the settings were chosen at), the arithmetic passed
 * in (a worker in the app), and the cells taken to level-0 pixels.
 */
import type { RegionReader } from './qc-run';
import type { Cell, NucleiResult, NucleiSettings, Picture } from './nuclei';

/** Longest side of the analysed picture, pixels. */
export const CELLS_MAX_SIDE = 2048;
/** Coarsest resolution nuclei are looked for at, µm per pixel. */
export const CELLS_MAX_MPP = 1;
/** Finest resolution used, µm per pixel. */
const CELLS_MIN_MPP = 0.25;

export interface LevelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A cell in level-0 pixels of the slide. */
export interface SlideCell extends Omit<Cell, 'x' | 'y'> {
  x: number;
  y: number;
}

export interface CellsRun {
  region: LevelRect;
  /** µm per analysed pixel, each axis. */
  mpp: { x: number; y: number };
  cells: SlideCell[];
  /** The bin colours of the cells over the region, RGBA at the analysed size. */
  overlay: { rgba: Uint8ClampedArray; width: number; height: number };
  settings: NucleiSettings;
  /** Area of the region, mm². */
  areaMm2: number;
}

export interface CellsCompute {
  segment(p: Picture, settings: NucleiSettings): Promise<{ result: Omit<NucleiResult, 'labels'>; overlay: Uint8ClampedArray }> | { result: Omit<NucleiResult, 'labels'>; overlay: Uint8ClampedArray };
}

/** The analysed size of a region, or why it cannot be analysed. */
export function cellsPlan(region: LevelRect, slideMpp: { x: number; y: number }): { ok: true; width: number; height: number; mpp: number } | { ok: false; why: string } {
  const um = Math.max(region.width * slideMpp.x, region.height * slideMpp.y);
  const mpp = Math.max(CELLS_MIN_MPP, slideMpp.x, slideMpp.y, um / CELLS_MAX_SIDE);
  if (mpp > CELLS_MAX_MPP + 1e-9) {
    if (Math.max(slideMpp.x, slideMpp.y) > CELLS_MAX_MPP) return { ok: false, why: `Nuclei need ${CELLS_MAX_MPP} µm per pixel or finer; this slide has ${Math.max(slideMpp.x, slideMpp.y).toFixed(2)}.` };
    return { ok: false, why: `The view is too large for cells (${(um / 1000).toFixed(2)} mm across). Zoom in to ${((CELLS_MAX_SIDE * CELLS_MAX_MPP) / 1000).toFixed(2)} mm or less.` };
  }
  return { ok: true, width: Math.max(1, Math.round((region.width * slideMpp.x) / mpp)), height: Math.max(1, Math.round((region.height * slideMpp.y) / mpp)), mpp };
}

export async function runCells(read: RegionReader, region: LevelRect, slideMpp: { x: number; y: number }, settings: NucleiSettings, compute: CellsCompute): Promise<CellsRun> {
  const plan = cellsPlan(region, slideMpp);
  if (!plan.ok) throw new Error(plan.why);
  const img = await read(region.x, region.y, region.width, region.height, plan.width, plan.height);
  const mpp = { x: (region.width * slideMpp.x) / img.width, y: (region.height * slideMpp.y) / img.height };
  const { result, overlay } = await compute.segment({ rgba: img.rgba, width: img.width, height: img.height, mppX: mpp.x, mppY: mpp.y }, settings);
  const kx = region.width / img.width;
  const ky = region.height / img.height;
  return {
    region: { ...region },
    mpp,
    cells: result.cells.map((c) => ({ ...c, x: region.x + (c.x + 0.5) * kx, y: region.y + (c.y + 0.5) * ky })),
    overlay: { rgba: overlay, width: img.width, height: img.height },
    settings: result.settings,
    areaMm2: (region.width * slideMpp.x * region.height * slideMpp.y) / 1e6,
  };
}

/** The bin as written: "0", "1+", "2+", "3+". */
export const binText = (b: 0 | 1 | 2 | 3) => (b === 0 ? '0' : `${b}+`);

/**
 * The cells as a GeoJSON FeatureCollection of points in level-0 pixels: the
 * class in `properties.classification.name` (Positive for 1+ or more,
 * Negative for 0, Excluded), the bin in `properties.bin`, and the
 * measurements. `slideId`, when given, goes in each feature's
 * `properties.slide_id`, as the cell-detection evaluation reads it.
 */
export function cellsGeoJson(run: CellsRun, slideId?: string): string {
  const features = run.cells.map((c) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [Number(c.x.toFixed(2)), Number(c.y.toFixed(2))] },
    properties: {
      ...(slideId ? { slide_id: slideId } : {}),
      classification: { name: c.excluded ? 'Excluded' : c.bin! >= 1 ? 'Positive' : 'Negative' },
      bin: c.excluded ? null : binText(c.bin!),
      ...(c.excluded ? { excluded: c.excluded } : {}),
      measurements: {
        'Nucleus: Area µm^2': Number(c.areaUm2.toFixed(2)),
        'Nucleus: Hematoxylin OD mean': Number(c.hematoxylin.toFixed(4)),
        'Nucleus: DAB OD mean': Number(c.dabNucleus.toFixed(4)),
        'Ring: DAB OD mean': Number(c.dabRing.toFixed(4)),
        'Ring: DAB complete': Number(c.ringComplete.toFixed(4)),
      },
    },
  }));
  return `${JSON.stringify({ type: 'FeatureCollection', features })}\n`;
}
