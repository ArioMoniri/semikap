/**
 * Labelled image sets for foundation-model benchmarks.
 *
 *  - Encoder benchmarks: a folder of PNG/JPEG images and a CSV with a file column
 *    (file, filename, image or path) and a label column (label or class). Any number of
 *    classes; classes are indexed in sorted order.
 *  - VQA sets: a CSV with image, question, answer and an optional options column
 *    ("yes|no", "A|B|C|D").
 *
 * Decoding of image files happens in the browser (`fileImageSource`); everything else
 * here is pure.
 */

import type { ImageItem, ImageSource } from './image-source';

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

function column(header: string[], names: readonly string[], what: string): number {
  const idx = header.findIndex((h) => names.includes(h.toLowerCase()));
  if (idx < 0) throw new Error(`The CSV needs a ${what} column (${names.join(', ')}).`);
  return idx;
}

/** file name → label. */
export function parseImageLabels(text: string): Map<string, string> {
  const rows = parseCsvRows(text);
  if (rows.length === 0) throw new Error('The label CSV is empty.');
  const [header, ...body] = rows;
  const fi = column(header!, ['file', 'filename', 'image', 'path'], 'file');
  const li = column(header!, ['label', 'class'], 'label');
  const out = new Map<string, string>();
  body.forEach((r, i) => {
    const file = (r[fi] ?? '').split('/').pop()!;
    const label = r[li] ?? '';
    if (!file || !label) throw new Error(`Row ${i + 2} has no file name or label.`);
    if (out.has(file)) throw new Error(`"${file}" is listed twice.`);
    out.set(file, label);
  });
  return out;
}

export interface LabelledSet<F extends { name: string }> {
  /** Labelled images sorted by file name. */
  items: { file: F; label: string }[];
  /** Class index per item. */
  labels: number[];
  /** Class names, sorted; index = class id. */
  classes: string[];
  unlabelled: string[];
  missingImages: string[];
}

export function pairImagesWithLabels<F extends { name: string }>(
  files: readonly F[],
  labels: ReadonlyMap<string, string>,
): LabelledSet<F> {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const items = sorted.filter((f) => labels.has(f.name)).map((f) => ({ file: f, label: labels.get(f.name)! }));
  const classes = [...new Set(items.map((i) => i.label))].sort();
  const names = new Set(files.map((f) => f.name));
  return {
    items,
    labels: items.map((i) => classes.indexOf(i.label)),
    classes,
    unlabelled: sorted.filter((f) => !labels.has(f.name)).map((f) => f.name),
    missingImages: [...labels.keys()].filter((k) => !names.has(k)),
  };
}

export interface VqaItem {
  image: string;
  question: string;
  answer: string;
  options?: string[];
}

export function parseVqaCsv(text: string): VqaItem[] {
  const rows = parseCsvRows(text);
  if (rows.length === 0) throw new Error('The VQA CSV is empty.');
  const [header, ...body] = rows;
  const ii = column(header!, ['image', 'file', 'filename'], 'image');
  const qi = column(header!, ['question'], 'question');
  const ai = column(header!, ['answer'], 'answer');
  const oi = header!.findIndex((h) => h.toLowerCase() === 'options');
  return body.map((r, i) => {
    const item: VqaItem = { image: (r[ii] ?? '').split('/').pop()!, question: r[qi] ?? '', answer: r[ai] ?? '' };
    if (!item.image || !item.question || !item.answer) throw new Error(`Row ${i + 2} needs an image, a question and an answer.`);
    const opts = oi >= 0 ? (r[oi] ?? '') : '';
    if (opts) item.options = opts.split('|').map((o) => o.trim()).filter((o) => o.length > 0);
    return item;
  });
}

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp)$/i;

/** The image files of a pick (single files or a folder), sorted by name. */
export function imageFiles<F extends { name: string }>(files: Iterable<F> | null | undefined): F[] {
  return [...(files ?? [])].filter((f) => IMAGE_EXT.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
}

/** Decode a PNG/JPEG file to RGBA pixels without colour-space conversion. */
export async function decodeImageFile(file: Blob, id: string, name: string): Promise<ImageItem> {
  const bmp = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas is unavailable in this browser.');
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, bmp.width, bmp.height, { colorSpace: 'srgb' });
  bmp.close();
  return { id, name, width: img.width, height: img.height, channels: 4, data: img.data };
}

/** Image files as a lazily decoded source, in the given order. */
export function fileImageSource(label: string, files: readonly File[]): ImageSource {
  return {
    label,
    count: files.length,
    get(i) {
      const f = files[i];
      if (!f) return Promise.reject(new Error(`Image ${i} is out of range.`));
      return decodeImageFile(f, f.name, f.name);
    },
  };
}
