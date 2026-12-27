/**
 * COCO annotation files (#258, decision 3, slice G1): `images`,
 * `annotations` and `categories`, as written by most labelling tools and
 * by COCO-style detectors (with a `score` per annotation for results).
 *
 * How they convert:
 * - `bbox` [x, y, w, h] in pixels becomes corners. COCO's pixel grid is the
 *   canonical one (pixel i covers [i, i + 1)), so nothing is shifted.
 * - `segmentation` as one polygon becomes a polygon; as several polygons
 *   (one object in parts) it is rasterised at pixel centres into a mask;
 *   as run lengths (plain or COCO's compressed string) it becomes a mask
 *   cropped to its pixels. Without a segmentation the box is used.
 * - `images[].file_name` is used only to find the exam, through the
 *   department's mapping when given, else the image's `exam_id` (or
 *   `case_id`), else the name without its extension. It is never kept:
 *   the image is named by a pseudonym of the file name, and the identifier
 *   scan runs on the names.
 * - `categories[].name` becomes the finding's label (checked against the
 *   plan's class map when there is one).
 */
import { scanIdentifierText } from '../benchmark/network-log';
import { GeometryImportError, type GeometryIssue } from './issues';
import { errorRows, field, fileStem, num, type GeometryImport, type ReaderOptions } from './reader';
import { cropMask, rasterisePolygons, rleToMask } from './shapes';
import type { Finding, Shape } from './types';
import { validateFindings, type ImportedFinding } from './validate';

export interface CocoOptions extends ReaderOptions {
  /** The department's mapping from `file_name` to exam id, when it has one. */
  examOf?: (fileName: string) => string | undefined;
}

export interface CocoImport extends GeometryImport {
  format: 'coco';
}

interface CocoImage {
  id: unknown;
  file_name?: unknown;
  width?: unknown;
  height?: unknown;
  [k: string]: unknown;
}

/** Is this parsed JSON a COCO file (images and annotations)? */
export function isCoco(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as { annotations?: unknown }).annotations) && 'images' in raw;
}

/** Read a parsed COCO file. Throws a GeometryImportError for a whole-file problem. */
export async function readCoco(raw: unknown, o: CocoOptions): Promise<CocoImport> {
  const file = o.file;
  const top = (raw ?? {}) as { images?: unknown; annotations?: unknown; categories?: unknown };
  if (!Array.isArray(top.images)) {
    throw new GeometryImportError({
      code: 'image-not-found',
      severity: 'error',
      file,
      field: 'images',
      message: 'this COCO file has no "images" list, so its annotations name no image.',
      fix: 'Export the full COCO file (images, annotations, categories), not a results list only.',
    });
  }
  const issues: GeometryIssue[] = [];
  const err = (row: number, place: 'annotation' | 'image', code: GeometryIssue['code'], message: string, fix: string, f?: string) =>
    issues.push({ code, severity: 'error', file, row, place, ...(f ? { field: f } : {}), message, fix });

  const cats = new Map<string, string>();
  for (const c of Array.isArray(top.categories) ? top.categories : []) {
    if (c && typeof c === 'object' && 'id' in c) cats.set(String((c as { id: unknown }).id), String((c as { name?: unknown }).name ?? (c as { id: unknown }).id));
  }

  // Images: exam, pseudonymous image key and size.
  const images = new Map<string, { examId: string; key: string; dims?: [number, number]; index: number }>();
  const names: string[] = [];
  for (const [i, im] of (top.images as CocoImage[]).entries()) {
    const index = i + 1;
    if (!im || typeof im !== 'object' || im.id === undefined) {
      err(index, 'image', 'image-not-found', 'the image has no id.', 'Give each image an id.', 'id');
      continue;
    }
    const name = typeof im.file_name === 'string' ? im.file_name : '';
    if (name) names.push(name);
    const exam = o.examOf?.(name) ?? field(im, 'exam_id', 'examId', 'case_id', 'caseId')?.value;
    const examId = exam !== undefined && exam !== null ? String(exam).trim().normalize('NFC') : fileStem(name);
    const w = num(im.width);
    const h = num(im.height);
    images.set(String(im.id), {
      examId,
      key: await o.pseudonymise('image', name || `\u0000coco image ${String(im.id)}`),
      ...(w !== undefined && h !== undefined && w > 0 && h > 0 ? { dims: [w, h] as [number, number] } : {}),
      index,
    });
  }
  // The identifier scan runs on the file names; they are not kept either way.
  const flagged = names.filter((n) => scanIdentifierText([n], 'file name').some((w) => w.kind !== 'labelled')).length;
  if (flagged > 0) {
    issues.push({
      code: 'image-not-found',
      severity: 'warning',
      file,
      field: 'file_name',
      message: `${flagged} image file names look like they hold an identifier.`,
      fix: 'They were used to find the exam and not kept; check the export these files came from is pseudonymised.',
    });
  }

  const found: ImportedFinding[] = [];
  const blankIds: number[] = [];
  const anns = Array.isArray(top.annotations) ? top.annotations : [];
  for (const [i, a0] of anns.entries()) {
    const row = i + 1;
    const a = (a0 && typeof a0 === 'object' ? a0 : {}) as Record<string, unknown>;
    const img = images.get(String(a['image_id']));
    if (!img) {
      err(row, 'annotation', 'image-not-found', 'image not found: its image_id is not in this file’s images.', 'Add the image to "images", or fix image_id.', 'image_id');
      continue;
    }
    if (img.examId === '') {
      blankIds.push(row);
      continue;
    }
    if (!img.dims) {
      err(row, 'annotation', 'image-not-found', `image not found: image ${img.index} has no width and height.`, 'Give each image its width and height.', 'width');
      continue;
    }
    const bbox = a['bbox'];
    const seg = a['segmentation'];
    let shape: Shape | undefined;
    if (Array.isArray(seg) && seg.length > 0) {
      const parts = seg.map((p) => (Array.isArray(p) ? p.map((v) => num(v) ?? NaN) : []));
      if (parts.some((p) => p.some((v) => !Number.isFinite(v)))) {
        err(row, 'annotation', 'not-a-number', 'not a number: a segmentation coordinate.', 'Write coordinates as plain numbers.', 'segmentation');
        continue;
      }
      if (parts.some((p) => p.length < 6 || p.length % 2)) {
        err(row, 'annotation', 'polygon-invalid', 'polygon is invalid: a part has fewer than 3 corners.', 'Redraw the outline with at least 3 corners.', 'segmentation');
        continue;
      }
      shape = parts.length === 1 ? { kind: 'polygon', rings: [new Float32Array(parts[0]!)] } : rasterisePolygons(parts.map((p) => [p]));
    } else if (seg && typeof seg === 'object' && 'counts' in seg) {
      const r = seg as { size?: unknown; counts?: unknown };
      const size = Array.isArray(r.size) ? r.size.map(num) : [];
      const [h, w] = size;
      if (h === undefined || w === undefined) {
        err(row, 'annotation', 'not-a-number', 'not a number: the mask size.', 'Give the mask its size [height, width].', 'segmentation.size');
        continue;
      }
      if (w !== img.dims[0] || h !== img.dims[1]) {
        err(row, 'annotation', 'size-mismatch', `the file claims image size ${img.dims[0]} × ${img.dims[1]}, but the mask is ${w} × ${h}.`, 'Check the mask belongs to this image, or that the image was not resized.', 'segmentation.size');
        continue;
      }
      let m: Uint8Array;
      try {
        m = rleToMask({ size: [h, w], counts: typeof r.counts === 'string' ? r.counts : Array.isArray(r.counts) ? r.counts.map((c) => num(c) ?? NaN) : [] });
      } catch (e) {
        err(row, 'annotation', 'not-a-number', `the mask cannot be read: ${(e as Error).message}`, 'Export the mask again as COCO run lengths.', 'segmentation.counts');
        continue;
      }
      shape = cropMask(m, w, h);
    } else if (Array.isArray(bbox)) {
      const b = bbox.map((v) => num(v));
      if (b.length !== 4 || b.some((v) => v === undefined || !Number.isFinite(v))) {
        err(row, 'annotation', 'not-a-number', 'not a number: the bbox needs four numbers [x, y, w, h].', 'Write the box as [x, y, width, height] in pixels.', 'bbox');
        continue;
      }
      const [x, y, w, h] = b as number[];
      shape = { kind: 'box2d', x0: x!, y0: y!, x1: x! + w!, y1: y! + h! };
    } else {
      err(row, 'annotation', 'not-a-number', 'missing: the annotation has neither a bbox nor a segmentation.', 'Give each annotation a bbox [x, y, w, h].', 'bbox');
      continue;
    }
    const scoreRaw = a['score'];
    const score = scoreRaw === undefined ? undefined : num(scoreRaw);
    if (scoreRaw !== undefined && (score === undefined || !Number.isFinite(score))) {
      err(row, 'annotation', 'not-a-number', 'not a number: the score.', 'Write scores as plain numbers, such as 0.82.', 'score');
      continue;
    }
    const cat = a['category_id'];
    const label = cat === undefined ? undefined : (cats.get(String(cat)) ?? String(cat));
    const finding: Finding = {
      id: `${o.fileSha256.slice(0, 16)}:${row}`,
      image: { kind: 'image-file', imageKey: img.key, dims: img.dims },
      shape,
      ...(label !== undefined ? { label } : {}),
      ...(score !== undefined ? { score } : {}),
      product: o.product,
      version: o.version,
      source: { format: 'coco', fileSha256: o.fileSha256, index: i },
    };
    found.push({ finding, row, caseKey: await o.pseudonymise('case', img.examId), ...(a['id'] !== undefined ? { sourceId: String(a['id']) } : {}) });
  }
  const v = validateFindings(found, { ...o, place: 'annotation' });
  const all = [...issues, ...v.issues];
  return { format: 'coco', findings: v.findings, issues: all, rows: anns.length, refusedRows: errorRows(all.filter((x) => x.place !== 'image')), blankIds };
}
