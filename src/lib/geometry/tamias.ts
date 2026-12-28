/**
 * TAMIAS box files, version 2 (#258, decision 3, slice G1): a declared frame,
 * then one box per row.
 *
 * CSV or TSV: the first line is the frame, `# frame units=px order=xywh`
 * (units `px` or `normalized`, order `xyxy` or `xywh`), then a header row.
 * JSON: `{"frame": {"units": "px", "order": "xywh"}, "boxes": [ … ]}`, with
 * optional `image_width` and `image_height` next to `frame` for boxes that
 * do not give their own. A file with no frame (version 1, or a bare list)
 * is refused with the lines to add.
 *
 * Each row names its exam and its image:
 * - `sop_instance_uid` (and `frame` for a multi-frame instance): a DICOM image;
 * - `image` with `image_width` and `image_height`: an image file;
 * - `z` (and `d` = 1): a slice of the exam's series, as TAMIAS's own box
 *   export writes it (boxes/coords.ts), with the image size; the slice index
 *   is kept on the image (`slice`), so the viewer can open there;
 * - `series_instance_uid` with `z` and `d` > 1: a 3D box, which needs the
 *   series' geometry loaded;
 * - for a slide ({@link SlideContext}): every row is on that slide, in its
 *   level-0 pixels; a row's `mpp` is checked against the slide's.
 * Corners are `x0,y0,x1,y1` or `x,y,w,h` as the frame says; `score`,
 * `label` and `id` are optional.
 */
import { parseDelimited, type Table } from '../stats/table-import';
import { denormalize, toCorners, type BoxFrame } from './frame';
import { GeometryImportError, type GeometryIssue } from './issues';
import { errorRows, field, num, type GeometryImport, type ReaderOptions, type SlideContext } from './reader';
import type { Finding, ImageRef, Shape } from './types';
import { refuseUnverifiedSlide, validateFindings, type ImportedFinding } from './validate';

const FRAME_HELP =
  'Declare the frame. In a CSV, make the first line "# frame units=px order=xywh" (units px or normalized, order xyxy or xywh). In a JSON file, add "frame": {"units": "px", "order": "xywh"}.';

const LIST_HELP = 'Add the frame around the list: {"frame": {"units": "px", "order": "xywh"}, "boxes": [ …the list as it is… ]}.';

const CORNERS: Record<'x0' | 'y0' | 'x1' | 'y1', string[]> = {
  x0: ['x0', 'xmin', 'x'],
  y0: ['y0', 'ymin', 'y'],
  x1: ['x1', 'xmax', 'w', 'width'],
  y1: ['y1', 'ymax', 'h', 'height'],
};

export interface TamiasOptions extends ReaderOptions {
  /** Column names that hold the exam id. */
  examFields: readonly string[];
  /** For pathology: the slide every box is on. */
  slide?: SlideContext;
}

export interface TamiasImport extends GeometryImport {
  format: 'tamias-json' | 'tamias-csv';
  frame: BoxFrame;
  /** What the file held, for its content hash: the CSV table, or the JSON frame and boxes. */
  content: { kind: 'csv'; table: Table } | { kind: 'json'; boxes: Record<string, unknown>[] };
}

function noFrame(file: string, fix = FRAME_HELP): never {
  throw new GeometryImportError({ code: 'no-frame', severity: 'error', file, message: 'no coordinate frame declared.', fix });
}

function parseFrame(units: unknown, order: unknown, file: string): BoxFrame {
  const u = typeof units === 'string' ? units.toLowerCase() : units;
  const o = typeof order === 'string' ? order.toLowerCase() : order;
  if ((u !== 'px' && u !== 'normalized') || (o !== 'xyxy' && o !== 'xywh')) noFrame(file);
  return { units: u, order: o };
}

/** The slide's image reference. */
export function slideImage(s: SlideContext): ImageRef {
  return { kind: 'slide-level0', slideKey: s.slideKey, dims: s.dims, mppX: s.mppX, mppY: s.mppY, mppSource: s.mppSource, reader: 'tamias' };
}

/** Read a TAMIAS v2 box file (CSV, TSV or JSON text). Throws a GeometryImportError for a whole-file problem. */
export async function readTamiasBoxes(text: string, isJson: boolean, o: TamiasOptions): Promise<TamiasImport> {
  const file = o.file;
  if (o.slide) refuseUnverifiedSlide(o.slide.format, file);
  let frame: BoxFrame;
  let rows: { row: number; r: Record<string, unknown> }[];
  let content: TamiasImport['content'];
  let defaults: Record<string, unknown> = {};
  const src = text.replace(/^\uFEFF/, '');
  if (isJson) {
    let raw: unknown;
    try {
      raw = JSON.parse(src);
    } catch {
      throw new GeometryImportError({ code: 'no-frame', severity: 'error', file, message: 'the file is not valid JSON.', fix: 'Save it again as JSON, or as CSV with a frame line.' });
    }
    if (Array.isArray(raw)) noFrame(file, LIST_HELP);
    const j = (raw ?? {}) as { frame?: { units?: unknown; order?: unknown }; boxes?: unknown; image_width?: unknown; image_height?: unknown };
    frame = parseFrame(j.frame?.units, j.frame?.order, file);
    if (!Array.isArray(j.boxes)) {
      throw new GeometryImportError({ code: 'no-frame', severity: 'error', file, field: 'boxes', message: 'expected "boxes": [ … ] next to "frame".', fix: LIST_HELP });
    }
    defaults = { image_width: j.image_width, image_height: j.image_height };
    rows = j.boxes.map((r, i) => ({ row: i + 1, r: (r && typeof r === 'object' && !Array.isArray(r) ? r : {}) as Record<string, unknown> }));
    content = { kind: 'json', boxes: rows.map((x) => x.r) };
  } else {
    const lines = src.split(/\r\n|\r|\n/);
    const first = lines.findIndex((l) => l.trim() !== '');
    const m = /^\s*#\s*frame\b(.*)$/i.exec(lines[first] ?? '');
    if (!m) noFrame(file);
    const attrs = Object.fromEntries([...m[1]!.matchAll(/(\w+)\s*=\s*(\w+)/g)].map((x) => [x[1]!.toLowerCase(), x[2]!.toLowerCase()]));
    frame = parseFrame(attrs['units'], attrs['order'], file);
    let table: Table;
    try {
      table = parseDelimited(lines.slice(first + 1).join('\n'));
    } catch (e) {
      throw new GeometryImportError({ code: 'no-frame', severity: 'error', file, message: (e as Error).message, fix: 'Check the file is a CSV or TSV with a header row.' });
    }
    if (table.rows.length === 0) {
      throw new GeometryImportError({ code: 'no-frame', severity: 'error', file, message: 'the file has a header row but no data rows.', fix: 'Add one row per box.' });
    }
    rows = table.rows.map((cells, i) => ({
      row: table.rowNumbers[i]! + first + 1,
      r: Object.fromEntries(table.header.map((h, k) => [h, table.decimalComma ? (cells[k] ?? '').replace(/^([+-]?\d+),(\d+)$/, '$1.$2') : (cells[k] ?? '')])),
    }));
    content = { kind: 'csv', table };
  }

  const issues: GeometryIssue[] = [];
  const err = (row: number, code: GeometryIssue['code'], message: string, fix: string, f?: string) =>
    issues.push({ code, severity: 'error', file, row, place: isJson ? 'box' : 'row', ...(f ? { field: f } : {}), message, fix });
  const found: ImportedFinding[] = [];
  const blankIds: number[] = [];
  let rows3d = 0;
  const rows2d: number[] = [];
  const rows3dList: number[] = [];
  for (const { row, r } of rows) {
    const get = (...n: string[]) => field(r, ...n) ?? field(defaults, ...n);
    const exam = get(...o.examFields);
    const examId = exam === undefined ? '' : String(exam.value).trim().normalize('NFC');
    if (examId === '') {
      blankIds.push(row);
      continue;
    }
    // Corners: missing or not a number is error 7.
    const raw: number[] = [];
    let bad = false;
    for (const k of ['x0', 'y0', 'x1', 'y1'] as const) {
      const names = frame.order === 'xywh' && (k === 'x1' || k === 'y1') ? (k === 'x1' ? ['w', 'width', 'x1'] : ['h', 'height', 'y1']) : CORNERS[k];
      const f = get(...names);
      const v = f === undefined ? undefined : num(f.value);
      if (v === undefined || !Number.isFinite(v)) {
        err(row, 'not-a-number', `${f === undefined ? 'missing' : 'not a number'}: the box needs ${names[0]}.`, 'Write coordinates as plain numbers, such as 12.5.', f?.name ?? names[0]);
        bad = true;
        break;
      }
      raw.push(v);
    }
    if (bad) continue;
    const scoreF = get('score', 'confidence', 'probability');
    const score = scoreF === undefined ? undefined : num(scoreF.value);
    if (scoreF !== undefined && (score === undefined || !Number.isFinite(score))) {
      err(row, 'not-a-number', 'not a number: the score.', 'Write scores as plain numbers, such as 0.82.', scoreF.name);
      continue;
    }
    let [x0, y0, x1, y1] = toCorners(raw as [number, number, number, number], frame.order);
    const wF = get('image_width');
    const hF = get('image_height');
    const dims = [wF && num(wF.value), hF && num(hF.value)];
    const haveDims = dims.every((d) => d !== undefined && Number.isFinite(d) && d > 0);
    const slide = o.slide;
    if (frame.units === 'normalized') {
      const size = slide ? slide.dims : haveDims ? ([dims[0]!, dims[1]!] as const) : undefined;
      if (!size) {
        err(row, 'normalized-no-size', 'normalised coordinates without image size.', 'Add image_width and image_height, or write the box in pixels (units=px).', 'image_width');
        continue;
      }
      [x0, y0, x1, y1] = denormalize([x0!, y0!, x1!, y1!], size);
    }
    if (frame.order === 'xyxy' && !(x1! > x0!) && x1! > 0 && raw[2]! < raw[0]!) {
      err(row, 'box-size', 'box has zero or negative size: x1 < x0. Is this file x, y, w, h?', 'If so, declare order=xywh in the frame.', 'x1');
      continue;
    }
    const zF = get('z', 'slice');
    const dF = get('d', 'depth');
    const z = zF && num(zF.value);
    const d = dF && num(dF.value);
    const seriesF = get('series_instance_uid', 'seriesInstanceUid');
    const lab = get('label', 'class', 'category');
    const idF = get('finding_id', 'box_id');
    let image: ImageRef;
    let shape: Shape;
    if (d !== undefined && d > 1) {
      rows3d++;
      rows3dList.push(row);
      if (z === undefined) {
        err(row, 'not-a-number', 'missing: a 3D box needs z.', 'Write the first slice of the box as z.', 'z');
        continue;
      }
      const key = seriesF ? await o.pseudonymise('image', String(seriesF.value).trim()) : undefined;
      const ser = key ? o.series?.get(key) : undefined;
      if (!key || !ser) {
        err(row, 'needs-series-geometry', 'this 3D box needs its series’ geometry, which is not loaded.', 'Give series_instance_uid and open the series in the viewer first, then import again.', seriesF ? seriesF.name : 'series_instance_uid');
        continue;
      }
      image = { kind: 'dicom-series', seriesInstanceUid: key, affineIjkToLps: ser.affineIjkToLps, dims: ser.dims, ...(ser.frameOfReferenceUid ? { frameOfReferenceUid: ser.frameOfReferenceUid } : {}) };
      shape = { kind: 'box3d', i0: x0!, j0: y0!, k0: z, i1: x1!, j1: y1!, k1: z + d };
    } else {
      rows2d.push(row);
      shape = { kind: 'box2d', x0: x0!, y0: y0!, x1: x1!, y1: y1! };
      const sop = get('sop_instance_uid', 'sopInstanceUid');
      const img = get('image', 'image_id', 'imageId');
      if (slide) {
        image = slideImage(slide);
        const mppF = get('mpp', 'mpp_x', 'mppX');
        const mpp = mppF && num(mppF.value);
        if (mpp !== undefined && Math.abs(mpp - slide.mppX) / slide.mppX > 0.01) {
          err(row, 'mpp-differs', `the box was made at ${mpp} µm per pixel, but the slide is ${slide.mppX}: they differ by more than 1 %.`, 'Check the boxes belong to this slide, or export them again at its resolution.', mppF!.name);
          continue;
        }
      } else if (sop !== undefined) {
        const frameNo = num(get('frame')?.value);
        image = { kind: 'dicom-instance', sopInstanceUid: await o.pseudonymise('image', String(sop.value).trim()), ...(frameNo !== undefined ? { frame: frameNo } : {}) };
      } else if ((img !== undefined || z !== undefined) && haveDims) {
        const name = img !== undefined ? String(img.value).trim() : `${examId}\u0000slice ${z}`;
        const slice = z !== undefined && Number.isInteger(z) && z >= 0 ? { slice: z } : {};
        image = { kind: 'image-file', imageKey: await o.pseudonymise('image', name), dims: [dims[0]!, dims[1]!], ...slice };
      } else {
        err(
          row,
          'image-not-found',
          img !== undefined || z !== undefined ? 'image not found: the row gives an image but not its size.' : 'image not found: the row names no image.',
          'Give sop_instance_uid, or image (or z) with image_width and image_height.',
          img !== undefined || z !== undefined ? 'image_width' : 'image',
        );
        continue;
      }
    }
    const finding: Finding = {
      id: `${o.fileSha256.slice(0, 16)}:${row}`,
      image,
      shape,
      ...(lab !== undefined ? { label: String(lab.value).trim() } : {}),
      ...(score !== undefined ? { score } : {}),
      product: o.product,
      version: o.version,
      source: { format: isJson ? 'tamias-json' : 'tamias-csv', fileSha256: o.fileSha256, index: row - 1 },
    };
    found.push({ finding, row, caseKey: await o.pseudonymise('case', examId), ...(idF !== undefined ? { sourceId: String(idF.value) } : {}) });
  }
  if (rows3d > 0 && rows2d.length > 0) {
    const few = rows3dList.length <= rows2d.length ? rows3dList : rows2d;
    throw new GeometryImportError({
      code: 'mixed-dims',
      severity: 'error',
      file,
      message: `mixed 2D and 3D boxes in one file (${isJson ? 'boxes' : 'rows'} ${few.slice(0, 8).join(', ')}${few.length > 8 ? ' and more' : ''} differ from the rest).`,
      fix: 'Put 2D and 3D boxes in separate files.',
    });
  }
  const v = validateFindings(found, { ...o, place: isJson ? 'box' : 'row' });
  const all = [...issues, ...v.issues];
  return { format: isJson ? 'tamias-json' : 'tamias-csv', frame, content, findings: v.findings, issues: all, rows: rows.length, refusedRows: errorRows(all), blankIds };
}
