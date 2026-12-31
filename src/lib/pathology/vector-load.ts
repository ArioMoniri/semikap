/**
 * Read a reference or product annotation file for the open slide into a
 * packed, indexed vector layer (#258, slice V2). Runs in the vector worker
 * (workers/vector-layer.worker.ts), or in the page where no worker starts.
 *
 * - GeoJSON (QuPath and others) and TAMIAS box files (JSON, CSV, TSV) go
 *   through the shared G1 readers and their validator, on the slide's
 *   level-0 frame. Their messages are returned as they are.
 * - A GeoJSON file in µm from the slide's top-left corner is turned into
 *   level-0 pixels first, x by mppX and y by mppY (vector-layer.ts).
 * - No id, file name or product name is kept: the layer holds coordinates.
 */
import { GeometryImportError, summarizeIssues } from '../geometry/issues';
import { isGeoJson, readGeoJson } from '../geometry/geojson';
import type { GeometryImport, SlideContext } from '../geometry/reader';
import { readTamiasBoxes } from '../geometry/tamias';
import type { Finding } from '../geometry/types';
import type { BoxGridParts } from '../geometry/grid';
import { ShapeIndex, packFindings, scaleGeoJson, type PackedShapes } from './vector-layer';
import { cellPart, cellTransfer, type CellPart } from './cell-markers';

/** How a file writes its coordinates: level-0 pixels, or µm from the slide's top-left corner. */
export type CoordinateUnits = 'px' | 'um';

/** The slide the file is drawn on. mpp is null when the slide's resolution is not known. */
export interface OverlaySlide {
  slideKey: string;
  width: number;
  height: number;
  mppX: number | null;
  mppY: number | null;
  mppSource: SlideContext['mppSource'];
  /** The slide's format, lower case ("svs", "jpg", …). */
  format: string;
}

export type VectorJob =
  | { kind: 'file'; bytes: Uint8Array; name: string; units: CoordinateUnits; reference: boolean; slide: OverlaySlide }
  | { kind: 'findings'; findings: readonly Finding[]; slide: OverlaySlide };

/** A layer ready to draw, with the reader's messages. */
export interface VectorLayerData {
  packed: PackedShapes;
  grid: BoxGridParts;
  /** The reader's messages, grouped (no ids, no file names). */
  issues: { severity: 'error' | 'warning'; text: string }[];
  /** With many points: the points sorted for the GPU, and the other shapes for the 2D layer (#369). */
  cells: CellPart | null;
}

export type VectorMessage = { type: 'done'; layer: VectorLayerData } | { type: 'error'; message: string };

const hex = (d: ArrayBuffer) => Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');

/** A key for an id, used for the reader's bookkeeping only; never kept. */
const pseudonymise = async (kind: 'case' | 'image', raw: string) =>
  `${kind}-${hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))).slice(0, 16)}`;

const EXAM_FIELDS = ['slide id', 'slide', 'exam id', 'exam', 'case id', 'case', 'id'];

function slideContext(s: OverlaySlide): SlideContext {
  return { slideKey: s.slideKey, dims: [s.width, s.height], mppX: s.mppX ?? Number.NaN, mppY: s.mppY ?? Number.NaN, mppSource: s.mppSource, format: s.format };
}

function layer(findings: readonly Finding[], s: OverlaySlide, issues: VectorLayerData['issues']): VectorLayerData {
  const packed = packFindings(findings, s);
  return { packed, grid: new ShapeIndex(packed).parts(), issues, cells: cellPart(packed) };
}

/** The file named "the file" in messages: its name may carry a product's name. */
const FILE = 'The file';

/** A file to read for the open slide. */
export type FileJob = Extract<VectorJob, { kind: 'file' }>;

/**
 * Read and check one annotation file on the slide's level-0 frame, through
 * the shared G1 readers: the findings it gives, and the reader's messages.
 * Throws an Error with the reason the file cannot be read.
 */
export async function readOverlayFile(job: FileJob): Promise<{ findings: Finding[]; issues: VectorLayerData['issues'] }> {
  const { bytes, units, slide } = job;
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  const isJson = /\.(geo)?json$/i.test(job.name) || /^\s*[{[]/.test(text.slice(0, 64));
  const options = {
    file: FILE,
    pseudonymise,
    product: job.reference ? 'reference' : 'product',
    version: '',
    fileSha256: hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)),
    reference: job.reference,
    slide: slideContext(slide),
  };
  let read: GeometryImport;
  try {
    let raw: unknown;
    if (isJson) {
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error('The file is not valid JSON.');
      }
    }
    if (isJson && isGeoJson(raw)) {
      if (units === 'um') {
        if (slide.mppX === null || slide.mppY === null) throw new Error('Coordinates in µm need the slide’s µm per pixel, which is not known. Enter it in Run › Resolution, or read the file in pixels.');
        raw = scaleGeoJson(raw, 1 / slide.mppX, 1 / slide.mppY);
      }
      read = await readGeoJson(raw, { ...options, fileName: 'overlay' });
    } else {
      if (units === 'um') throw new Error('Coordinates in µm can be read from GeoJSON files only. Box files give their frame in pixels.');
      read = await readTamiasBoxes(text, isJson, { ...options, examFields: EXAM_FIELDS });
    }
  } catch (e) {
    if (e instanceof GeometryImportError) throw new Error(e.message);
    throw e;
  }
  // The slide's resolution matters to overlays only for a file in µm, which
  // is refused above when it is not known. A file in pixels lines up without
  // it, so the reader's resolution warning is not shown for one.
  const shown = units === 'px' ? read.issues.filter((i) => i.code !== 'mpp-implausible') : read.issues;
  const issues = summarizeIssues(shown).map(({ severity, text }) => ({ severity, text }));
  return { findings: read.findings.map((f) => f.finding), issues };
}

/** Read, check, pack and index one layer. Throws an Error with the reason the file cannot be shown. */
export async function loadVectorLayer(job: VectorJob): Promise<VectorLayerData> {
  if (job.kind === 'findings') return layer(job.findings, job.slide, []);
  const read = await readOverlayFile(job);
  return layer(read.findings, job.slide, read.issues);
}

/** The transferable buffers of a layer, so the worker hands them over without a copy. */
export function layerTransfer(l: VectorLayerData): ArrayBuffer[] {
  const p = l.packed;
  const g = l.grid;
  const all = [p.boxes, p.points, p.polyRings, p.ringStart, p.coords, p.bounds, g.start, g.items, g.big, g.boxes].map((a) => a.buffer as ArrayBuffer);
  if (l.cells) all.push(...cellTransfer(l.cells));
  return [...new Set(all)];
}
