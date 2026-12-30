/**
 * What the three annotation readers (TAMIAS v2, COCO, GeoJSON) share: their
 * options, their result and small helpers. Slice G1 of #258.
 */
import type { GeometryIssue } from './issues';
import type { ImportedFinding, ValidateContext } from './validate';
import type { FindingFormat, MppSource } from './types';

/**
 * Turn a raw id into a pseudonymous key. Readers never keep a raw exam id,
 * image name or file name: they pass it through this at once.
 */
export type Pseudonymise = (kind: 'case' | 'image', raw: string) => Promise<string>;

export interface ReaderOptions extends ValidateContext {
  pseudonymise: Pseudonymise;
  /** Who made the findings: "reference", or a product name. */
  product: string;
  version: string;
  /** SHA-256 of the file's bytes, lower-case hex: findings are named after it. */
  fileSha256: string;
}

/**
 * The slide a pathology annotation file belongs to: its pseudonymous key,
 * level-0 size and µm per pixel as the study's slide list (D2) or the
 * opened slide records them, and its format.
 */
export interface SlideContext {
  slideKey: string;
  dims: readonly [number, number];
  mppX: number;
  mppY: number;
  mppSource: MppSource;
  /** The slide's file format ("svs", "ndpi", "scn", …). SCN, CZI and MRXS are refused for now. */
  format: string;
}

export interface GeometryImport {
  format: FindingFormat;
  /** Findings that can be used, in file order. */
  findings: ImportedFinding[];
  /** Every problem, errors and warnings, by row. */
  issues: GeometryIssue[];
  /** Rows, boxes, annotations or features read. */
  rows: number;
  /** Rows refused by an error, sorted. */
  refusedRows: number[];
  /** Rows with no exam id, sorted. */
  blankIds: number[];
}

/** A plain decimal number, or undefined. Strings are read as numbers only when they are written as one. */
export function num(v: unknown): number | undefined {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/.test(v)) return Number(v);
  return undefined;
}

/** Field names compared without case, spaces, `_`, `-` or `.`. */
const fieldKey = (s: string) => s.trim().toLowerCase().replace(/[\s_\-.()[\]]+/g, '');

/** The first present field of a record among the names, and the name it was found under. */
export function field(r: Record<string, unknown>, ...names: string[]): { value: unknown; name: string } | undefined {
  const keys = Object.keys(r);
  for (const n of names) {
    const k = keys.find((x) => fieldKey(x) === fieldKey(n));
    if (k !== undefined && r[k] !== null && r[k] !== undefined && r[k] !== '') return { value: r[k], name: k };
  }
  return undefined;
}

/** Sorted rows that carry an error. */
export function errorRows(issues: readonly GeometryIssue[]): number[] {
  return [...new Set(issues.filter((i) => i.severity === 'error' && i.row !== undefined).map((i) => i.row!))].sort((a, b) => a - b);
}

/** The name of a file without its folder and extension (used for an id only, in memory). */
export function fileStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.[A-Za-z0-9]+$/, '').trim().normalize('NFC');
}
