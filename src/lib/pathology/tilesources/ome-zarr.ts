// OME-Zarr (OME-NGFF 0.4 on Zarr v2, 0.5 on Zarr v3) opened from a local
// folder (A5). The folder's files are a Zarr store; zarrita (MIT) reads the
// arrays and their chunks: gzip and zlib with its own codecs, Blosc, LZ4 and
// Zstandard with zarr-codecs.ts (the WebAssembly builds zarrita would load need
// 'unsafe-eval', which the page's CSP does not allow). The image is the first multiscale of the root
// group; its datasets are the pyramid levels, their scale transformations give
// the µm per pixel (micrometer, nanometer or millimeter axes; another unit,
// or none, gives no resolution).
//
// Axes: x and y are the slide; c is the channel; t and z take index 0 (a z
// axis is reported as focal planes). Three 8-bit channels are one colour
// image (red, green, blue); otherwise the first channel is shown in grey,
// through one display window for samples over 8 bits, and the metadata lists
// the channels by their omero names.
//
// Each level is read chunk by chunk through the shared mosaic, which picks
// the level, resamples and caches decoded chunks.

import * as zarr from 'zarrita';
import type { DisplayRange, SlideChannels, SlideDisplayWindow, SlideFile, SlideFocalPlanes, SlideMetadata, TileLoader } from '../../../types';
import { SlideFormatError } from './errors';
import { createMosaic, type MosaicLevel, type MosaicPiece, type RgbaImage } from './mosaic';
import { installZarrCodecs } from './zarr-codecs';

// Blosc, LZ4 and Zstandard that run under the page's CSP (zarr-codecs.ts).
installZarrCodecs(zarr.registry as unknown as Map<string, () => Promise<unknown>>);

interface Axis {
  name: string;
  type?: string;
  unit?: string;
}
interface Multiscale {
  axes?: Array<Axis | string>;
  datasets: Array<{ path: string; coordinateTransformations?: Array<{ type: string; scale?: number[] }> }>;
  coordinateTransformations?: Array<{ type: string; scale?: number[] }>;
}

const UM: Record<string, number> = { micrometer: 1, micron: 1, um: 1, µm: 1, nanometer: 0.001, nm: 0.001, millimeter: 1000, mm: 1000 };

function multiscaleOf(attrs: Record<string, unknown>): { ms: Multiscale; omero: unknown } {
  const ome = (attrs.ome as Record<string, unknown> | undefined) ?? attrs;
  const list = ome.multiscales as Multiscale[] | undefined;
  if (!Array.isArray(list) || !list[0]?.datasets?.length) throw new Error('its root group has no multiscales');
  return { ms: list[0], omero: ome.omero };
}

const scaleOf = (t?: Array<{ type: string; scale?: number[] }>) => t?.find((x) => x.type === 'scale')?.scale;

/** Open the OME-Zarr image held by `files` (paths relative to the pick; `rootDir` the image folder). */
export async function createOmeZarrTileLoader(files: SlideFile[], rootDir: string, filename: string): Promise<TileLoader> {
  const fail = (why: string) => new SlideFormatError(`OME-Zarr image ${filename} could not be opened: ${why}.`);
  const prefix = rootDir ? `${rootDir}/` : '';
  const store = new Map<string, Uint8Array>();
  for (const f of files) if (f.path.startsWith(prefix)) store.set(`/${f.path.slice(prefix.length)}`, f.bytes);
  let group;
  try {
    group = await zarr.open(zarr.root(store), { kind: 'group' });
  } catch (e) {
    throw fail(`the folder is not a Zarr group (${(e as Error).message})`);
  }
  let ms: Multiscale;
  let omero: unknown;
  try {
    ({ ms, omero } = multiscaleOf(group.attrs as Record<string, unknown>));
  } catch (e) {
    throw fail((e as Error).message);
  }
  const axes: Axis[] = (ms.axes ?? ['t', 'c', 'z', 'y', 'x'].slice(-5)).map((a) => (typeof a === 'string' ? { name: a } : a));
  const at = (n: string) => axes.findIndex((a) => a.name.toLowerCase() === n);
  const ix = at('x');
  const iy = at('y');
  const ic = at('c');
  const iz = at('z');
  if (ix < 0 || iy < 0) throw fail('its axes have no x and y');

  const arrays = [];
  for (const d of ms.datasets) {
    try {
      arrays.push(await zarr.open(group.resolve(d.path), { kind: 'array' }));
    } catch (e) {
      throw fail(`level ${d.path} could not be read (${(e as Error).message})`);
    }
  }
  const base = arrays[0]!;
  if (base.shape.length !== axes.length) throw fail('its arrays do not have one dimension per axis');
  const width = base.shape[ix]!;
  const height = base.shape[iy]!;
  const channelsN = ic >= 0 ? base.shape[ic]! : 1;
  const dtype = base.dtype as string;
  if (!/^u?int(8|16|32)$|^float(32|64)$/.test(dtype)) throw fail(`its samples are ${dtype}, which TAMIAS does not display`);
  const rgb = channelsN === 3 && dtype === 'uint8';

  // µm per pixel from the level-0 scale (dataset, then multiscale), along x and y.
  const s = scaleOf(ms.datasets[0]!.coordinateTransformations);
  const outer = scaleOf(ms.coordinateTransformations);
  const um = (i: number) => {
    const f = UM[(axes[i]!.unit ?? '').toLowerCase()];
    const v = (s?.[i] ?? 1) * (outer?.[i] ?? 1);
    return f !== undefined && Number.isFinite(v) && v > 0 ? Number((v * f).toPrecision(12)) : null;
  };
  const mppX = um(ix);
  const mppY = um(iy);

  const names = channelNames(omero, channelsN);
  const channels: SlideChannels | undefined = channelsN > 1 && !rgb ? { names, shown: [0] } : undefined;
  const focalPlanes: SlideFocalPlanes | undefined = iz >= 0 && base.shape[iz]! > 1 ? { count: base.shape[iz]!, shown: 0 } : undefined;

  /** The selection of one chunk window: every axis at index 0 but c (all, for colour), y and x. */
  const selection = (y0: number, y1: number, x0: number, x1: number) =>
    axes.map((_, i) => (i === iy ? zarr.slice(y0, y1) : i === ix ? zarr.slice(x0, x1) : i === ic && rgb ? null : 0));

  let display: SlideDisplayWindow | undefined;
  let windowRange: DisplayRange | null = null;
  const mosaicRef: { clear?: () => void } = {};
  if (dtype !== 'uint8') {
    const coarse = arrays[arrays.length - 1]!;
    const all = await zarr.get(coarse, axes.map((_, i) => (i === iy || i === ix ? null : 0)));
    const auto = percentiles(all.data as ArrayLike<number>);
    windowRange = { ...auto };
    display = {
      auto,
      current: () => ({ ...windowRange! }),
      set(next) {
        if (!Number.isFinite(next.low) || !Number.isFinite(next.high) || next.high <= next.low) {
          throw new Error('The display window needs a finite minimum below its maximum.');
        }
        windowRange = { low: next.low, high: next.high };
        mosaicRef.clear?.();
      },
    };
  }

  const levels: MosaicLevel[] = arrays.map((arr, li) => {
    const w = arr.shape[ix]!;
    const h = arr.shape[iy]!;
    const cw = arr.chunks[ix]!;
    const ch = arr.chunks[iy]!;
    const pieces: MosaicPiece[] = [];
    for (let y = 0; y < h; y += ch) {
      for (let x = 0; x < w; x += cw) {
        const pw = Math.min(cw, w - x);
        const ph = Math.min(ch, h - y);
        pieces.push({
          x,
          y,
          w: pw,
          h: ph,
          srcX: 0,
          srcY: 0,
          image: {
            key: `zarr:${li}:${x}:${y}`,
            decode: async (): Promise<RgbaImage> => {
              let chunk;
              try {
                chunk = await zarr.get(arr, selection(y, y + ph, x, x + pw));
              } catch (e) {
                // zarrita names the codec; its cause says what went wrong.
                const cause = (e as { cause?: unknown }).cause;
                throw new Error(`${(e as Error).message}${cause instanceof Error ? ` (${cause.message})` : ''}`);
              }
              return toRgba(chunk.data as ArrayLike<number>, pw, ph, rgb, windowRange);
            },
          },
        });
      }
    }
    return { width: w, height: h, downsample: width / w, pieces };
  });
  const mosaic = createMosaic(levels);
  mosaicRef.clear = () => mosaic.clearCache();

  const meta: SlideMetadata = {
    width,
    height,
    mppX: mppX ?? null,
    mppY: mppY ?? mppX ?? null,
    ...mosaic.levelMeta(),
    sourceName: filename,
    vendor: 'OME-Zarr',
    ...(channels ? { channels } : {}),
    ...(focalPlanes ? { focalPlanes } : {}),
  };
  return {
    meta,
    ...(display ? { display } : {}),
    readRegion: (x0, y0, w, h, tw, th) => mosaic.readRegion(x0, y0, w, h, tw, th),
    dispose: () => mosaic.clearCache(),
  };
}

function channelNames(omero: unknown, n: number): string[] {
  const list = (omero as { channels?: Array<{ label?: string }> } | undefined)?.channels ?? [];
  return Array.from({ length: n }, (_, i) => list[i]?.label?.trim() || `Channel ${i + 1}`);
}

/** C-order chunk samples (c, y, x for colour; y, x otherwise) as RGBA. */
function toRgba(data: ArrayLike<number>, w: number, h: number, rgb: boolean, range: DisplayRange | null): RgbaImage {
  const n = w * h;
  const rgba = new Uint8ClampedArray(n * 4);
  const lo = range?.low ?? 0;
  const scale = range ? 255 / (range.high - range.low || 1) : 1;
  for (let i = 0; i < n; i++) {
    if (rgb) {
      rgba[i * 4] = data[i]!;
      rgba[i * 4 + 1] = data[n + i]!;
      rgba[i * 4 + 2] = data[2 * n + i]!;
    } else {
      const v = (data[i]! - lo) * scale;
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
    }
    rgba[i * 4 + 3] = 255;
  }
  return { width: w, height: h, rgba };
}

function percentiles(values: ArrayLike<number>): DisplayRange {
  const step = Math.max(1, Math.floor(values.length / 200_000));
  const sample: number[] = [];
  for (let i = 0; i < values.length; i += step) sample.push(values[i]!);
  if (sample.length === 0) return { low: 0, high: 65535 };
  const sorted = Float64Array.from(sample).sort();
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]!;
  const low = q(0.005);
  let high = q(0.995);
  if (high <= low) high = low + 1;
  return { low, high };
}
