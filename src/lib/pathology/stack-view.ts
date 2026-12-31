// Channels and focal planes of a slide that holds more than one image (A1).
//
// A reader that can open each channel and focal plane on its own gives the
// loader `planes` (SlidePlanes). withStackView wraps such a loader so the
// slide view, the inference worker and SAM read what the channel panel
// chose:
//   - one channel or plane, as the file stores it (the slide opens this way,
//     with the channel or plane the reader picked);
//   - a composite of the channels turned on: each channel's intensity,
//     after its window, scales its colour, and the colours add up (clamped);
//   - an extended-focus image of a z-stack: for each pixel the plane where
//     the image is sharpest there, by the energy of the Laplacian of its
//     brightness over a small window.
// Each channel and plane is opened once, when first needed, and kept.

import type {
  ChannelView,
  DisplayRange,
  SlideDisplayWindow,
  SlideMetadata,
  SlidePlanes,
  SlideStackControl,
  StackView,
  TileBitmap,
  TileLoader,
} from '../../types';

const WHITE: [number, number, number] = [255, 255, 255];

/** Colours for channels the file gives none for: blue, green, red, magenta,
 *  cyan, yellow, orange, white. */
const CHANNEL_PALETTE: Array<[number, number, number]> = [
  [0, 0, 255],
  [0, 255, 0],
  [255, 0, 0],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 0],
  [255, 128, 0],
  [255, 255, 255],
];

/** Window radius of the focus measure, in target pixels (a 5 × 5 window). */
const FOCUS_RADIUS = 2;
/** Extra pixels read around an extended-focus tile, so the measure at its edge sees its neighbours. */
const FOCUS_MARGIN = FOCUS_RADIUS + 1;

/** The colour a channel gets when it is shown with others: the file's, else the palette's. */
function channelColour(meta: Pick<SlideMetadata, 'channels'>, i: number): [number, number, number] {
  const c = meta.channels?.colours?.[i];
  return c ? [c[0], c[1], c[2]] : CHANNEL_PALETTE[i % CHANNEL_PALETTE.length]!;
}

/** The view a slide opens with: what the reader shows. A channel shown alone
 *  is drawn as stored (white); channels the file stores together keep the
 *  file's colours. */
export function defaultStackView(meta: Pick<SlideMetadata, 'channels' | 'focalPlanes'>): StackView {
  const c = meta.channels;
  const alone = c?.shown.length === 1 ? c.shown[0] : -1;
  return {
    channels: (c?.names ?? []).map((name, i) => ({
      name,
      visible: c!.shown.includes(i),
      colour: i === alone ? [...WHITE] : channelColour(meta, i),
      range: null,
    })),
    plane: meta.focalPlanes?.shown ?? 0,
  };
}

/** Turn a channel on or off. When a second channel comes on next to one drawn
 *  white, that one takes its own colour, so the two can be told apart. */
export function withChannelVisible(
  view: StackView,
  meta: Pick<SlideMetadata, 'channels'>,
  i: number,
  visible: boolean
): StackView {
  const channels = view.channels.map((ch, k) => (k === i ? { ...ch, visible } : { ...ch }));
  const on = channels.filter((ch) => ch.visible);
  if (on.length > 1) {
    channels.forEach((ch, k) => {
      if (ch.visible && sameColour(ch.colour, WHITE)) ch.colour = channelColour(meta, k);
    });
  }
  return { ...view, channels };
}

/** The view a model is given: a channel shown alone is given as its
 *  intensities, whatever colour it is drawn in. */
export function modelStackView(view: StackView): StackView {
  const on = view.channels.filter((c) => c.visible);
  if (on.length !== 1) return view;
  return { ...view, channels: view.channels.map((c) => (c.visible ? { ...c, colour: [...WHITE] } : c)) };
}

const sameColour = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const sameRange = (a: DisplayRange | null, b: DisplayRange | null) =>
  a === b || (!!a && !!b && a.low === b.low && a.high === b.high);

function sameStackView(a: StackView, b: StackView): boolean {
  return (
    a.plane === b.plane &&
    a.channels.length === b.channels.length &&
    a.channels.every((c, i) => {
      const d = b.channels[i]!;
      return c.visible === d.visible && sameColour(c.colour, d.colour) && sameRange(c.range, d.range);
    })
  );
}

/** The view as plain checked data, for a request that crossed a thread. Throws on a malformed one. */
export function checkStackView(v: unknown, meta: Pick<SlideMetadata, 'channels' | 'focalPlanes'>): StackView {
  const bad = (why: string) => new Error(`The channel and focal-plane view is not valid: ${why}.`);
  if (!v || typeof v !== 'object') throw bad('it is empty');
  const view = v as StackView;
  const n = meta.channels?.names.length ?? 0;
  if (!Array.isArray(view.channels) || view.channels.length !== n) throw bad(`the slide has ${n} channels`);
  const byte = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 255;
  for (const c of view.channels as ChannelView[]) {
    if (typeof c?.visible !== 'boolean') throw bad('a channel has no on or off');
    if (!Array.isArray(c.colour) || c.colour.length !== 3 || !c.colour.every(byte)) throw bad('a colour is not three values 0 to 255');
    if (c.range !== null && !(Number.isFinite(c.range?.low) && Number.isFinite(c.range?.high) && c.range.high > c.range.low)) {
      throw bad('a window needs a finite minimum below its maximum');
    }
  }
  if (n > 0 && !view.channels.some((c) => c.visible)) throw bad('no channel is on');
  const planes = meta.focalPlanes?.count ?? 1;
  if (view.plane !== 'extended-focus' && !(Number.isInteger(view.plane) && view.plane >= 0 && view.plane < planes)) {
    throw bad(`the slide has ${planes} focal planes`);
  }
  if (view.plane === 'extended-focus' && planes < 2) throw bad('extended focus needs more than one focal plane');
  return view;
}

const hexColour = (c: readonly number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** What is shown, in words, for the panel and the view export's caption:
 *  "Channels: DAPI #0000ff, CD8 #00ff00; focal plane 2 of 5". A channel shown
 *  alone in white is "as stored". */
export function stackLegend(view: StackView, meta: Pick<SlideMetadata, 'focalPlanes'>): string {
  const on = view.channels.filter((c) => c.visible);
  const parts: string[] = [];
  if (on.length === 1 && sameColour(on[0]!.colour, WHITE)) parts.push(`Channel: ${on[0]!.name}, as stored`);
  else if (on.length > 0) parts.push(`Channels: ${on.map((c) => `${c.name} ${hexColour(c.colour)}`).join(', ')}`);
  const p = meta.focalPlanes;
  if (p) {
    parts.push(
      view.plane === 'extended-focus' ? `extended focus of ${p.count} focal planes` : `focal plane ${view.plane + 1} of ${p.count}`
    );
  }
  const text = parts.join('; ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ── pixels ──────────────────────────────────────────────────────────────

/** Brightness of each pixel: the stored value of a greyscale image, else Rec. 709 luma. */
export function luminance(rgba: Uint8ClampedArray): Float32Array {
  const n = rgba.length >> 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4]!;
    const g = rgba[i * 4 + 1]!;
    const b = rgba[i * 4 + 2]!;
    out[i] = r === g && g === b ? r : 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return out;
}

/** Per pixel: the sum over a (2r+1)² window of the absolute Laplacian of
 *  brightness. Larger where the image is sharper. Edge pixels repeat. */
export function focusMeasure(lum: Float32Array, w: number, h: number, radius = FOCUS_RADIUS): Float64Array {
  const lap = new Float64Array(w * h);
  const at = (x: number, y: number) => lum[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      lap[y * w + x] = Math.abs(4 * at(x, y) - at(x - 1, y) - at(x + 1, y) - at(x, y - 1) - at(x, y + 1));
    }
  }
  // Box sum through a summed-area table.
  const W = w + 1;
  const sat = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += lap[y * w + x]!;
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1]! + row;
    }
  }
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w, x + radius + 1);
      out[y * w + x] = sat[y1 * W + x1]! - sat[y0 * W + x1]! - sat[y1 * W + x0]! + sat[y0 * W + x0]!;
    }
  }
  return out;
}

/** Extended focus: each pixel from the plane with the largest focus measure
 *  there (the first such plane on a tie). `choice` says which plane. */
export function extendedFocus(
  planes: Uint8ClampedArray[],
  w: number,
  h: number,
  radius = FOCUS_RADIUS
): { rgba: Uint8ClampedArray; choice: Uint8Array } {
  if (planes.length === 0) throw new Error('Extended focus needs at least one plane.');
  const n = w * h;
  const best = new Float64Array(n).fill(-1);
  const choice = new Uint8Array(n);
  planes.forEach((p, k) => {
    const f = focusMeasure(luminance(p), w, h, radius);
    for (let i = 0; i < n; i++) {
      if (f[i]! > best[i]!) {
        best[i] = f[i]!;
        choice[i] = k;
      }
    }
  });
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const src = planes[choice[i]!]!;
    const o = i * 4;
    rgba[o] = src[o]!;
    rgba[o + 1] = src[o + 1]!;
    rgba[o + 2] = src[o + 2]!;
    rgba[o + 3] = src[o + 3]!;
  }
  return { rgba, choice };
}

/** One channel's contribution to a composite. `grey` is its brightness as
 *  read; `range` windows it unless the reader already did (null). */
export interface CompositeLayer {
  rgba: Uint8ClampedArray;
  colour: [number, number, number];
  range: DisplayRange | null;
}

/** Additive composite: brightness (windowed to 0..1) times colour, summed
 *  and clamped. A pixel is opaque where any channel has it. */
export function compositeChannels(layers: CompositeLayer[], n: number): Uint8ClampedArray {
  const acc = new Float32Array(n * 3);
  const alpha = new Uint8ClampedArray(n);
  for (const l of layers) {
    const lum = luminance(l.rgba);
    const lo = l.range?.low ?? 0;
    const span = l.range ? l.range.high - l.range.low : 255;
    const [cr, cg, cb] = l.colour;
    for (let i = 0; i < n; i++) {
      const v = Math.min(1, Math.max(0, (lum[i]! - lo) / span));
      acc[i * 3] += v * cr;
      acc[i * 3 + 1] += v * cg;
      acc[i * 3 + 2] += v * cb;
      if (l.rgba[i * 4 + 3]! > alpha[i]!) alpha[i] = l.rgba[i * 4 + 3]!;
    }
  }
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = Math.round(acc[i * 3]!);
    out[i * 4 + 1] = Math.round(acc[i * 3 + 1]!);
    out[i * 4 + 2] = Math.round(acc[i * 3 + 2]!);
    out[i * 4 + 3] = alpha[i]!;
  }
  return out;
}

function crop(rgba: Uint8ClampedArray, w: number, x0: number, y0: number, cw: number, ch: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) out.set(rgba.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x0 + cw) * 4), y * cw * 4);
  return out;
}

// ── loader ──────────────────────────────────────────────────────────────

type ReadOpts = Parameters<TileLoader['readRegion']>[6];

/**
 * The loader openSlide returns for a slide whose reader opens each channel
 * and focal plane (`planes`). Others are returned as they are.
 */
export function withStackView(base: TileLoader): TileLoader {
  const planes: SlidePlanes | undefined = base.planes;
  const meta = base.meta;
  if (!planes || (!meta.channels && !meta.focalPlanes)) return base;
  const initial = defaultStackView(meta);
  const together = (meta.channels?.shown.length ?? 0) > 1;
  const startChannel = meta.channels?.shown[0] ?? 0;
  const startPlane = meta.focalPlanes?.shown ?? 0;
  const opened = new Map<string, Promise<TileLoader>>();
  // The loader the reader opened is the start channel and plane, unless the
  // file stores its channels together (then it is their colour image).
  if (!together) opened.set(`${startChannel}:${startPlane}`, Promise.resolve(base));
  /** A display window set on a z-stack without channels applies to every plane. */
  let planeWindow: DisplayRange | null = null;
  const open = (c: number, z: number): Promise<TileLoader> => {
    const key = `${c}:${z}`;
    let p = opened.get(key);
    if (!p) {
      p = planes.open(c, z).then((l) => {
        if (planeWindow && l.display) l.display.set(planeWindow);
        return l;
      });
      p.catch(() => opened.delete(key));
      opened.set(key, p);
    }
    return p;
  };
  let view: StackView = initial;

  const planeList = (v: StackView): number[] =>
    v.plane === 'extended-focus' ? Array.from({ length: meta.focalPlanes!.count }, (_, k) => k) : [v.plane];

  /** The loaders a view reads, opened. */
  async function loadersFor(v: StackView): Promise<void> {
    const zs = planeList(v);
    const cs = meta.channels ? v.channels.flatMap((c, i) => (c.visible ? [i] : [])) : [0];
    if (sameStackView(v, initial)) return;
    await Promise.all(cs.flatMap((c) => zs.map((z) => open(c, z))));
  }

  /** One channel at one plane, or fused over every plane. */
  async function readChannel(
    c: number,
    v: StackView,
    rect: [number, number, number, number, number, number],
    read: ReadOpts
  ): Promise<TileBitmap> {
    const [x, y, w, h, tw, th] = rect;
    const range = meta.channels ? v.channels[c]!.range : null;
    const readOne = async (z: number) => {
      const l = await open(c, z);
      if (l.display) l.display.set(range ?? l.display.auto);
      return l.readRegion(x, y, w, h, tw, th, read);
    };
    if (v.plane !== 'extended-focus') return readOne(v.plane);
    const tiles = await Promise.all(planeList(v).map(readOne));
    return { width: tw, height: th, rgba: extendedFocus(tiles.map((t) => t.rgba), tw, th).rgba };
  }

  async function readView(
    v: StackView,
    x: number,
    y: number,
    w: number,
    h: number,
    tw: number,
    th: number,
    read: ReadOpts
  ): Promise<TileBitmap> {
    const rect: [number, number, number, number, number, number] = [x, y, w, h, tw, th];
    if (!meta.channels) return readChannel(0, v, rect, read);
    const on = v.channels.flatMap((c, i) => (c.visible ? [i] : []));
    // A channel alone, drawn white in its own window: as stored.
    if (on.length === 1) {
      const ch = v.channels[on[0]!]!;
      if (sameColour(ch.colour, WHITE)) {
        const tile = await readChannel(on[0]!, v, rect, read);
        const l = await open(on[0]!, v.plane === 'extended-focus' ? startPlane : v.plane);
        // A reader that windows the channel itself has applied the range already.
        if (ch.range === null || l.display) return tile;
        return { ...tile, rgba: compositeChannels([{ rgba: tile.rgba, colour: WHITE, range: ch.range }], tw * th) };
      }
    }
    const layers = await Promise.all(
      on.map(async (i) => {
        const ch = v.channels[i]!;
        const tile = await readChannel(i, v, rect, read);
        const l = await open(i, v.plane === 'extended-focus' ? startPlane : v.plane);
        return { rgba: tile.rgba, colour: ch.colour, range: l.display ? null : ch.range };
      })
    );
    return { width: tw, height: th, rgba: compositeChannels(layers, tw * th) };
  }

  const control: SlideStackControl = {
    initial,
    current: () => structuredClone(view),
    async set(next) {
      const v = checkStackView(structuredClone(next), meta);
      await loadersFor(v);
      view = v;
      if (meta.channels) {
        meta.channels.shown = v.channels.flatMap((c, i) => (c.visible ? [i] : []));
      }
      if (meta.focalPlanes) {
        if (v.plane === 'extended-focus') meta.focalPlanes.projection = 'extended-focus';
        else {
          delete meta.focalPlanes.projection;
          meta.focalPlanes.shown = v.plane;
        }
      }
    },
    async channelRange(c) {
      const l = await open(c, startPlane);
      if (l.display) return { auto: l.display.auto, max: Math.max(65535, l.display.auto.high) };
      return { auto: { low: 0, high: 255 }, max: 255 };
    },
    readable: (c, z) => planes.readable(c, z),
  };

  // A z-stack without channels keeps one display window for every plane.
  let display: SlideDisplayWindow | undefined;
  if (!meta.channels && base.display) {
    const first = base.display;
    display = {
      auto: first.auto,
      current: () => planeWindow ?? first.current(),
      set(range) {
        first.set(range);
        planeWindow = { ...range };
        for (const p of opened.values()) void p.then((l) => l.display?.set(range));
      },
    };
  }

  return {
    meta,
    ...(display ? { display } : {}),
    planes,
    stack: control,
    async readRegion(x, y, w, h, tw, th, read) {
      const v = view;
      if (sameStackView(v, initial)) return base.readRegion(x, y, w, h, tw, th, read);
      if (v.plane !== 'extended-focus') return readView(v, x, y, w, h, tw, th, read);
      // Extended focus: read a margin around the tile so the focus measure at
      // its edge sees the pixels next to it, then cut the tile out.
      const m = FOCUS_MARGIN;
      const sx = w / tw;
      const sy = h / th;
      const out = await readView(v, x - m * sx, y - m * sy, w + 2 * m * sx, h + 2 * m * sy, tw + 2 * m, th + 2 * m, read);
      return { width: tw, height: th, rgba: crop(out.rgba, tw + 2 * m, m, m, tw, th) };
    },
    dispose() {
      for (const p of opened.values()) void p.then((l) => l !== base && l.dispose(), () => undefined);
      opened.clear();
      base.dispose();
    },
  };
}
