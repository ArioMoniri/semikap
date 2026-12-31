/**
 * Classical image operations for the built-in baselines (tissue and slide
 * QC, nuclei, stain work): thresholds, smoothing, binary morphology,
 * connected components, the Euclidean distance transform, local maxima and
 * a marker-controlled watershed. Textbook methods, written here from their
 * published descriptions (Otsu 1979; Felzenszwalb and Huttenlocher 2012 for
 * the distance transform; Beucher and Meyer 1993 for the watershed).
 *
 * Images are row-major arrays of `width × height` values. Masks are
 * Uint8Array with 1 inside and 0 outside. Pure: no DOM, no storage.
 */

export interface Size {
  width: number;
  height: number;
}

/**
 * Otsu's threshold of the values of `data` that `mask` keeps (all when no
 * mask), on 256 bins between `lo` and `hi`. Returns the value at the upper
 * edge of the bin that best splits the two classes, or null when every
 * value falls in one bin.
 */
export function otsuThreshold(data: ArrayLike<number>, lo: number, hi: number, mask?: Uint8Array): number | null {
  const bins = 256;
  const hist = new Float64Array(bins);
  const scale = (bins - 1) / (hi - lo || 1);
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    if (mask && !mask[i]) continue;
    const v = data[i]!;
    if (!Number.isFinite(v)) continue;
    const b = Math.min(bins - 1, Math.max(0, Math.round((v - lo) * scale)));
    hist[b]!++;
    n++;
  }
  if (n === 0) return null;
  let sumAll = 0;
  for (let b = 0; b < bins; b++) sumAll += b * hist[b]!;
  let w0 = 0;
  let sum0 = 0;
  let best = -1;
  let bestB = -1;
  for (let b = 0; b < bins - 1; b++) {
    w0 += hist[b]!;
    if (w0 === 0) continue;
    const w1 = n - w0;
    if (w1 === 0) break;
    sum0 += b * hist[b]!;
    const m0 = sum0 / w0;
    const m1 = (sumAll - sum0) / w1;
    const between = w0 * w1 * (m0 - m1) ** 2;
    if (between > best) {
      best = between;
      bestB = b;
    }
  }
  if (bestB < 0) return null;
  return lo + (bestB + 0.5) / scale;
}

/** The normalised 1-D Gaussian kernel of σ (in pixels), radius ceil(3σ). */
function gaussianKernel(sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i]! /= s;
  return k;
}

/** Separable Gaussian smoothing, σ per axis in pixels (0 leaves that axis), edges clamped. */
export function gaussianBlur(src: Float32Array, size: Size, sigmaX: number, sigmaY = sigmaX): Float32Array {
  const { width: w, height: h } = size;
  let cur = src;
  if (sigmaX > 0) {
    const k = gaussianKernel(sigmaX);
    const r = (k.length - 1) >> 1;
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -r; i <= r; i++) {
          const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
          s += k[i + r]! * cur[row + xx]!;
        }
        out[row + x] = s;
      }
    }
    cur = out;
  }
  if (sigmaY > 0) {
    const k = gaussianKernel(sigmaY);
    const r = (k.length - 1) >> 1;
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -r; i <= r; i++) {
          const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
          s += k[i + r]! * cur[yy * w + x]!;
        }
        out[y * w + x] = s;
      }
    }
    cur = out;
  }
  return cur === src ? src.slice() : cur;
}

/** Max (dilate) or min (erode) of a binary mask over a (2rx+1) × (2ry+1) rectangle, separably. */
function rectFilter(mask: Uint8Array, size: Size, rx: number, ry: number, max: boolean): Uint8Array {
  const { width: w, height: h } = size;
  const hit = max ? 1 : 0;
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    // Running count of `hit` pixels in the window.
    let count = 0;
    for (let x = 0; x <= Math.min(rx, w - 1); x++) if (mask[row + x] === hit) count++;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = max ? (count > 0 ? 1 : 0) : count > 0 ? 0 : 1;
      const add = x + rx + 1;
      const drop = x - rx;
      if (add < w && mask[row + add] === hit) count++;
      if (drop >= 0 && mask[row + drop] === hit) count--;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y <= Math.min(ry, h - 1); y++) if (tmp[y * w + x] === hit) count++;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = max ? (count > 0 ? 1 : 0) : count > 0 ? 0 : 1;
      const add = y + ry + 1;
      const drop = y - ry;
      if (add < h && tmp[add * w + x] === hit) count++;
      if (drop >= 0 && tmp[drop * w + x] === hit) count--;
    }
  }
  return out;
}

export function dilate(mask: Uint8Array, size: Size, rx: number, ry = rx): Uint8Array {
  return rectFilter(mask, size, rx, ry, true);
}

function erode(mask: Uint8Array, size: Size, rx: number, ry = rx): Uint8Array {
  return rectFilter(mask, size, rx, ry, false);
}

/** Opening (erode then dilate): removes specks narrower than the window. */
export function open(mask: Uint8Array, size: Size, rx: number, ry = rx): Uint8Array {
  return dilate(erode(mask, size, rx, ry), size, rx, ry);
}

/** Closing (dilate then erode): bridges gaps narrower than the window. */
export function close(mask: Uint8Array, size: Size, rx: number, ry = rx): Uint8Array {
  return erode(dilate(mask, size, rx, ry), size, rx, ry);
}

export interface Components {
  /** 0 outside the mask, else the component's number from 1. */
  labels: Int32Array;
  count: number;
  /** Pixels per component, index = label (index 0 unused). */
  areas: Int32Array;
}

/** 8-connected components of a mask (4-connected with `four`). */
export function connectedComponents(mask: Uint8Array, size: Size, four = false): Components {
  const { width: w, height: h } = size;
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const areas: number[] = [0];
  let count = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    count++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = count;
    let area = 0;
    while (sp > 0) {
      const p = stack[--sp]!;
      area++;
      const px = p % w;
      const py = (p - px) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (four && dx !== 0 && dy !== 0) continue;
          const nx = px + dx;
          if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (mask[q] && !labels[q]) {
            labels[q] = count;
            stack[sp++] = q;
          }
        }
      }
    }
    areas.push(area);
  }
  return { labels, count, areas: Int32Array.from(areas) };
}

/** The mask without its components smaller than `minArea` pixels. */
export function removeSmall(mask: Uint8Array, size: Size, minArea: number): Uint8Array {
  const c = connectedComponents(mask, size);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    const l = c.labels[i]!;
    if (l && c.areas[l]! >= minArea) out[i] = 1;
  }
  return out;
}

/**
 * Fill the holes of a mask smaller than `maxArea` pixels (every hole when
 * omitted): background components that do not touch the image edge.
 */
export function fillHoles(mask: Uint8Array, size: Size, maxArea = Infinity): Uint8Array {
  const { width: w, height: h } = size;
  const bg = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) bg[i] = mask[i] ? 0 : 1;
  const c = connectedComponents(bg, size, true);
  const edge = new Uint8Array(c.count + 1);
  for (let x = 0; x < w; x++) {
    edge[c.labels[x]!] = 1;
    edge[c.labels[(h - 1) * w + x]!] = 1;
  }
  for (let y = 0; y < h; y++) {
    edge[c.labels[y * w]!] = 1;
    edge[c.labels[y * w + w - 1]!] = 1;
  }
  const out = mask.slice();
  for (let i = 0; i < mask.length; i++) {
    const l = c.labels[i]!;
    if (l && !edge[l] && c.areas[l]! <= maxArea) out[i] = 1;
  }
  return out;
}

/** Felzenszwalb's 1-D squared distance transform of `f` (n samples, spacing `step`), into `d`. */
function edt1d(f: Float64Array, n: number, step: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  const s2 = step * step;
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    if (f[q] === Infinity) continue;
    if (f[v[k]!] === Infinity) {
      v[k] = q;
      continue;
    }
    let s: number;
    for (;;) {
      const p = v[k]!;
      s = (f[q]! + s2 * q * q - (f[p]! + s2 * p * p)) / (2 * s2 * (q - p));
      if (s <= z[k]! && k > 0) k--;
      else break;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  if (f[v[0]!] === Infinity) {
    for (let q = 0; q < n; q++) d[q] = Infinity;
    return;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const p = v[k]!;
    d[q] = s2 * (q - p) * (q - p) + f[p]!;
  }
}

/**
 * Exact Euclidean distance from each mask pixel to the nearest pixel outside
 * the mask, with pixel spacing `sx` × `sy` (for example µm per pixel on each
 * axis). Outside pixels get 0. Pixels beyond the image edge count as inside,
 * so a mask touching the edge is not cut short there.
 */
export function distanceTransform(mask: Uint8Array, size: Size, sx = 1, sy = 1): Float32Array {
  const { width: w, height: h } = size;
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const tmp = new Float64Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = mask[y * w + x] ? Infinity : 0;
    edt1d(f, h, sy, d, v, z);
    for (let y = 0; y < h; y++) tmp[y * w + x] = d[y]!;
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = tmp[y * w + x]!;
    edt1d(f, w, sx, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = d[x] === Infinity ? Math.max(w * sx, h * sy) : Math.sqrt(d[x]!);
  }
  return out;
}

/** Max of `src` over a (2rx+1) × (2ry+1) rectangle, separably (edges clamped). */
function maxFilter(src: Float32Array, size: Size, rx: number, ry: number): Float32Array {
  const { width: w, height: h } = size;
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      const a = Math.max(0, x - rx);
      const b = Math.min(w - 1, x + rx);
      for (let i = a; i <= b; i++) if (src[row + i]! > m) m = src[row + i]!;
      tmp[row + x] = m;
    }
  }
  const out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let m = -Infinity;
      const a = Math.max(0, y - ry);
      const b = Math.min(h - 1, y + ry);
      for (let i = a; i <= b; i++) if (tmp[i * w + x]! > m) m = tmp[i * w + x]!;
      out[y * w + x] = m;
    }
  }
  return out;
}

/**
 * Markers at the local maxima of `src`: pixels equal to the maximum within
 * `rx` × `ry` pixels and at least `min`, grouped by 8-connectivity (a flat
 * top is one marker). Returns the marker labels (0 elsewhere) and their count.
 */
export function localMaxima(src: Float32Array, size: Size, rx: number, ry: number, min: number, mask?: Uint8Array): { labels: Int32Array; count: number } {
  const m = maxFilter(src, size, rx, ry);
  const peak = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) if ((!mask || mask[i]) && src[i]! >= min && src[i]! >= m[i]! - 1e-6) peak[i] = 1;
  const c = connectedComponents(peak, size);
  return { labels: c.labels, count: c.count };
}

/** A binary min-heap of pixel indices by priority, first in first out on ties. */
class PixelHeap {
  private pri: Float64Array;
  private ord: Float64Array;
  private idx: Int32Array;
  private n = 0;
  private seq = 0;
  constructor(cap: number) {
    this.pri = new Float64Array(cap);
    this.ord = new Float64Array(cap);
    this.idx = new Int32Array(cap);
  }
  get size(): number {
    return this.n;
  }
  private less(a: number, b: number): boolean {
    return this.pri[a]! < this.pri[b]! || (this.pri[a] === this.pri[b] && this.ord[a]! < this.ord[b]!);
  }
  private swap(a: number, b: number): void {
    const p = this.pri[a]!, o = this.ord[a]!, i = this.idx[a]!;
    this.pri[a] = this.pri[b]!;
    this.ord[a] = this.ord[b]!;
    this.idx[a] = this.idx[b]!;
    this.pri[b] = p;
    this.ord[b] = o;
    this.idx[b] = i;
  }
  push(index: number, priority: number): void {
    if (this.n === this.idx.length) {
      const grow = (a: Float64Array | Int32Array) => {
        const b = new (a.constructor as Float64ArrayConstructor)(a.length * 2);
        b.set(a);
        return b;
      };
      this.pri = grow(this.pri) as Float64Array;
      this.ord = grow(this.ord) as Float64Array;
      const ni = new Int32Array(this.idx.length * 2);
      ni.set(this.idx);
      this.idx = ni;
    }
    let i = this.n++;
    this.pri[i] = priority;
    this.ord[i] = this.seq++;
    this.idx[i] = index;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.idx[0]!;
    this.n--;
    if (this.n > 0) {
      this.pri[0] = this.pri[this.n]!;
      this.ord[0] = this.ord[this.n]!;
      this.idx[0] = this.idx[this.n]!;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.n && this.less(l, m)) m = l;
        if (r < this.n && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
}

/**
 * Marker-controlled watershed of `relief` (flooded from low to high), from
 * the labelled `markers`, within `mask`. Every mask pixel reached from a
 * marker gets that marker's label; 4-connected flooding. Pixels outside the
 * mask stay 0. Markers outside the mask are ignored.
 */
export function watershed(relief: Float32Array, markers: Int32Array, mask: Uint8Array, size: Size): Int32Array {
  const { width: w, height: h } = size;
  const out = new Int32Array(w * h);
  const queued = new Uint8Array(w * h);
  const heap = new PixelHeap(Math.max(16, w * h >> 2));
  for (let i = 0; i < w * h; i++) {
    if (markers[i] && mask[i]) {
      out[i] = markers[i]!;
      queued[i] = 1;
    }
  }
  const enqueueAround = (p: number) => {
    const x = p % w;
    const y = (p - x) / w;
    const n = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
    for (const q of n) {
      if (q < 0 || queued[q] || !mask[q]) continue;
      queued[q] = 1;
      heap.push(q, relief[q]!);
    }
  };
  for (let i = 0; i < w * h; i++) if (out[i]) enqueueAround(i);
  while (heap.size > 0) {
    const p = heap.pop();
    // The label of the first labelled neighbour, in a fixed order.
    const x = p % w;
    const y = (p - x) / w;
    let l = 0;
    if (x > 0 && out[p - 1]) l = out[p - 1]!;
    else if (x < w - 1 && out[p + 1]) l = out[p + 1]!;
    else if (y > 0 && out[p - w]) l = out[p - w]!;
    else if (y < h - 1 && out[p + w]) l = out[p + w]!;
    out[p] = l;
    enqueueAround(p);
  }
  return out;
}
