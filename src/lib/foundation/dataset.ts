/**
 * Labelled image sets for foundation-model benchmarks.
 *
 *  - Encoder benchmarks: a folder of PNG/JPEG images and a CSV with a file column
 *    (file, filename, image or path) and a label column (label or class). Any number of
 *    classes; classes are indexed in sorted order.
 *  - VQA sets: a CSV with image, question, answer and an optional options column
 *    ("yes|no", "A|B|C|D").
 *  - Object annotations for the hallucination benchmark (CHAIR, POPE): JSON or CSV
 *    listing the objects present in each image (`parseObjectAnnotations`).
 *
 * Decoding of image files happens in the browser (`fileImageSource`); everything else
 * here is pure.
 */

import type { ImageItem, ImageSource } from './image-source';
import { sha256OfBlob } from './sha256';
import { pushTo } from '../collections/group';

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

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** file (name or path relative to the image folder) → label. */
export function parseImageLabels(text: string): Map<string, string> {
  const rows = parseCsvRows(text);
  if (rows.length === 0) throw new Error('The label CSV is empty.');
  const [header, ...body] = rows;
  const fi = column(header!, ['file', 'filename', 'image', 'path'], 'file');
  const li = column(header!, ['label', 'class'], 'label');
  const out = new Map<string, string>();
  body.forEach((r, i) => {
    const file = normPath(r[fi] ?? '');
    const label = r[li] ?? '';
    if (!file || !label) throw new Error(`Row ${i + 2} has no file name or label.`);
    if (out.has(file)) throw new Error(`"${file}" is listed twice.`);
    out.set(file, label);
  });
  return out;
}

export interface PickedImage {
  name: string;
  /** "folder/sub/file.png" for folder picks; empty for single-file picks. */
  webkitRelativePath?: string;
}

/** Path inside the picked folder (top folder dropped), or the file name for single picks. */
export function relativePath(f: PickedImage): string {
  const p = f.webkitRelativePath ?? '';
  return p.includes('/') ? p.slice(p.indexOf('/') + 1) : f.name;
}

export interface LabelledSet<F extends PickedImage> {
  /** Labelled images sorted by path; `id` is the path inside the folder (unique). */
  items: { id: string; file: F; label: string }[];
  /** Class index per item. */
  labels: number[];
  /** Class names, sorted; index = class id. */
  classes: string[];
  unlabelled: string[];
  missingImages: string[];
}

/** The picked image a CSV entry names (see pairImagesWithLabels), or null. */
export function matchImage<T extends { id: string; file: PickedImage }>(images: readonly T[], key: string): T | null {
  const hits = key.includes('/')
    ? images.filter((x) => x.id === key || x.id.endsWith(`/${key}`))
    : images.filter((x) => x.file.name === key);
  if (hits.length > 1) {
    throw new Error(`"${key}" matches images in several subfolders (${hits.map((h) => h.id).join(', ')}); give the path in the CSV.`);
  }
  return hits[0] ?? null;
}

/**
 * Match CSV rows to picked images. A row naming a path ("x/a.png") matches that path
 * (or a path ending in it); a bare file name matches by name and is refused when images
 * in several subfolders share it, since those are different cases.
 */
export function pairImagesWithLabels<F extends PickedImage>(
  files: readonly F[],
  labels: ReadonlyMap<string, string>,
): LabelledSet<F> {
  const sorted = [...files].map((file) => ({ file, id: relativePath(file) })).sort((a, b) => a.id.localeCompare(b.id));
  const assigned = new Map<string, string>();
  const missingImages: string[] = [];
  for (const [key, label] of labels) {
    const hit = matchImage(sorted, key);
    if (!hit) missingImages.push(key);
    else assigned.set(hit.id, label);
  }
  const items = sorted.filter((x) => assigned.has(x.id)).map((x) => ({ id: x.id, file: x.file, label: assigned.get(x.id)! }));
  const classes = [...new Set(items.map((i) => i.label))].sort();
  return {
    items,
    labels: items.map((i) => classes.indexOf(i.label)),
    classes,
    unlabelled: sorted.filter((x) => !assigned.has(x.id)).map((x) => x.id),
    missingImages,
  };
}

/**
 * Groups of images (by path) with byte-identical content. Duplicates inflate kNN and
 * retrieval scores (an image finds its own copy) and break the independence paired
 * tests assume.
 */
export async function findDuplicateImages(files: readonly (Blob & PickedImage)[]): Promise<string[][]> {
  const byHash = new Map<string, string[]>();
  for (const f of files) {
    const h = await sha256OfBlob(f);
    pushTo(byHash, h, relativePath(f));
  }
  return [...byHash.values()].filter((g) => g.length > 1).map((g) => g.sort());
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
    const item: VqaItem = { image: normPath(r[ii] ?? ''), question: r[qi] ?? '', answer: r[ai] ?? '' };
    if (!item.image || !item.question || !item.answer) throw new Error(`Row ${i + 2} needs an image, a question and an answer.`);
    const opts = oi >= 0 ? (r[oi] ?? '') : '';
    if (opts) item.options = opts.split('|').map((o) => o.trim()).filter((o) => o.length > 0);
    return item;
  });
}

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp)$/i;

/** The image files of a pick (single files or a folder), sorted by path inside the folder. */
export function imageFiles<F extends PickedImage>(files: Iterable<F> | null | undefined): F[] {
  return [...(files ?? [])]
    .filter((f) => IMAGE_EXT.test(f.name))
    .map((f) => ({ f, key: relativePath(f) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((x) => x.f);
}

/** Decode a PNG/JPEG file to RGBA pixels without colour-space conversion. */
async function decodeImageFile(file: Blob, id: string, name: string): Promise<ImageItem> {
  const bmp = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas is unavailable in this browser.');
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, bmp.width, bmp.height, { colorSpace: 'srgb' });
  bmp.close();
  return { id, name, width: img.width, height: img.height, channels: 4, data: img.data };
}

/** Image files as a lazily decoded source, in the given order; ids are paths inside the picked folder. */
export function fileImageSource(label: string, files: readonly File[]): ImageSource {
  return {
    label,
    count: files.length,
    get(i) {
      const f = files[i];
      if (!f) return Promise.reject(new Error(`Image ${i} is out of range.`));
      const id = relativePath(f);
      return decodeImageFile(f, id, id);
    },
  };
}

export interface ObjectAnnotation {
  /** File name or path inside the image folder. */
  image: string;
  /** Ground-truth object names (any synonym or plural of a vocabulary object). */
  objects: string[];
}

function objectList(v: unknown, where: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`${where}: "objects" must be a list of names.`);
  return (v as string[]).map((s) => s.trim()).filter((s) => s.length > 0);
}

function splitObjects(cell: string): string[] {
  return cell
    .split(/[;|]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Ground-truth objects per image for the hallucination benchmark (CHAIR, POPE).
 *
 * JSON: `[{ "image": "a.png", "objects": ["dog", "cat"] }, …]`, the same list under
 * `"images"`, or a map `{ "a.png": ["dog", "cat"], … }`.
 * CSV: `image,objects` with objects separated by ";" or "|", or `image,object` with one
 * row per object. An image with no objects is allowed (it still counts for CHAIR).
 */
export function parseObjectAnnotations(text: string, fileName: string): ObjectAnnotation[] {
  const out: ObjectAnnotation[] = [];
  const seen = new Set<string>();
  const add = (image: string, objects: string[], where: string) => {
    const img = normPath(image);
    if (!img) throw new Error(`${where} has no image name.`);
    if (seen.has(img)) throw new Error(`"${img}" is listed twice.`);
    seen.add(img);
    out.push({ image: img, objects });
  };
  if (/\.json$/i.test(fileName) || /^\s*[[{]/.test(text)) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`The annotations file is not valid JSON: ${(e as Error).message}`);
    }
    const list = Array.isArray(raw) ? raw : (raw as { images?: unknown } | null)?.images;
    if (Array.isArray(list)) {
      list.forEach((e, i) => {
        const o = (e ?? {}) as { image?: unknown; file?: unknown; objects?: unknown };
        const image = typeof o.image === 'string' ? o.image : typeof o.file === 'string' ? o.file : '';
        add(image, objectList(o.objects, `Entry ${i + 1}`), `Entry ${i + 1}`);
      });
    } else if (typeof raw === 'object' && raw !== null) {
      for (const [image, objs] of Object.entries(raw)) add(image, objectList(objs, `"${image}"`), `"${image}"`);
    } else {
      throw new Error('The annotations JSON must be a list of { image, objects } or a map from image to objects.');
    }
    if (out.length === 0) throw new Error('The annotations file lists no images.');
    return out;
  }
  const rows = parseCsvRows(text);
  if (rows.length === 0) throw new Error('The annotations CSV is empty.');
  const [header, ...body] = rows;
  const ii = column(header!, ['image', 'file', 'filename', 'path'], 'image');
  const lower = header!.map((h) => h.toLowerCase());
  const listCol = lower.indexOf('objects');
  const oneCol = lower.indexOf('object');
  if (listCol < 0 && oneCol < 0) {
    throw new Error('The CSV needs an objects column (names separated by ";") or an object column (one row per object).');
  }
  if (listCol >= 0) {
    body.forEach((r, i) => add(r[ii] ?? '', splitObjects(r[listCol] ?? ''), `Row ${i + 2}`));
  } else {
    const byImage = new Map<string, string[]>();
    body.forEach((r, i) => {
      const img = normPath(r[ii] ?? '');
      if (!img) throw new Error(`Row ${i + 2} has no image name.`);
      const obj = (r[oneCol] ?? '').trim();
      const list = byImage.get(img) ?? [];
      if (obj && !list.includes(obj)) list.push(obj);
      byImage.set(img, list);
    });
    for (const [img, objs] of byImage) add(img, objs, img);
  }
  if (out.length === 0) throw new Error('The annotations file lists no images.');
  return out;
}
