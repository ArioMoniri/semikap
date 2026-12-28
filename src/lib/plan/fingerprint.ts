/**
 * The data fingerprint of a locked-plan study, `tamias.data-fingerprint.v1`
 * (#258, decision 1; strict review T1; pathology review T1).
 *
 * Each input file is hashed twice:
 * - `bytesSha256`: SHA-256 of the raw bytes, which anyone can check with
 *   `sha256sum`.
 * - `contentSha256`: SHA-256 of a documented canonical form of what the file
 *   says ({@link tableContent}), so a file saved again with CRLF line ends, a
 *   byte-order mark, reordered rows or reordered columns hashes the same.
 *
 * The fingerprint itself is a manifest of those hashes, without file names
 * (they can carry identifiers), and `dataSha256` is the SHA-256 of its
 * {@link canonicalV2} form.
 *
 * Pathology: the fingerprint covers the slide manifest, the labels and the
 * product outputs, not the slide pixels (the statistics do not read them, and
 * hashing every slide costs a full read of each). The manifest's per-slide
 * SHA-256 column is copied into `slides`, so it is locked too, and
 * {@link checkSlideSha256} compares a slide with it when the slide is opened.
 *
 * Hashing files runs in a worker (`fingerprint-runner.ts`); this module is
 * pure and runs anywhere.
 */
import { canonicalV2 } from './canonical';
import { parseCsvLines } from '../monitor/csv';
import { sha256OfBlob } from '../foundation/sha256';

export const FINGERPRINT_SCHEMA = 'tamias.data-fingerprint.v1' as const;

/**
 * What an input file is for. Box files come from the study import (D1): the
 * reference's boxes and a product's boxes. `slide-manifest` is the pathology
 * case list (slide, part, block, patient, site, scanner, stain); `exclusions`
 * lists patients left out of the study, for example a product's training
 * patients. A scored pathology plan (#288 E6) can add the annotation file of
 * its locked scoring region (`scoring-region`) and the positions the
 * reference or a product scored (`reference-positions`, `output-positions`).
 * A plan that evaluates a slide-QC product (#288 E7) adds the
 * study's QC reference file (`qc-reference`) and each QC product's flags
 * (`qc-output`).
 * An immunostain detection plan with cell classes (#288 E5) adds the
 * reference's cell points (`reference-cells`) and each product's
 * (`output-cells`).
 */
export type FileRole =
  | 'cases'
  | 'reference'
  | 'output'
  | 'reference-boxes'
  | 'output-boxes'
  | 'slide-manifest'
  | 'exclusions'
  | 'scoring-region'
  | 'reference-positions'
  | 'output-positions'
  | 'qc-reference'
  | 'qc-output'
  | 'reference-cells'
  | 'output-cells'
  /** A reader's scores on a scored pathology plan (#288 E4); its `productId` is the plan's reader id. */
  | 'reader-output';

/** Roles whose files belong to one product (for `qc-output`, a slide-QC product of the plan's `slideQc`; for `reader-output`, a reader of `scoring.readers`). */
export const PRODUCT_ROLES: ReadonlySet<FileRole> = new Set(['output', 'output-boxes', 'output-positions', 'qc-output', 'output-cells', 'reader-output']);

/**
 * How the content hash is formed. `csv` and `tsv` are tables, `json` any JSON
 * document, and `bytes` a file TAMIAS has no content form for (its content
 * hash is its byte hash, so any byte change is a data change).
 * `table-content-v1` and `boxes-content-v1` are the study import's content
 * forms (`src/lib/study/import.ts`: `tamias.table-content.v1` for a case
 * list, reference or output table, also from .xlsx, and
 * `tamias.boxes-content.v1` for a box file); the hash is taken there.
 */
export type ContentFormat = 'csv' | 'tsv' | 'json' | 'bytes' | 'table-content-v1' | 'boxes-content-v1';

export interface FileFingerprint {
  role: FileRole;
  /** The product an output or output-boxes file belongs to (a plan product id); null for other roles. */
  productId: string | null;
  format: ContentFormat;
  size: number;
  bytesSha256: string;
  contentSha256: string;
}

/** One slide as the slide manifest lists it (pathology). */
export interface SlideHash {
  /** Pseudonymous slide key, never the file name. */
  slideKey: string;
  /** Byte size from the manifest, when it has one. */
  size: number | null;
  /** SHA-256 of the slide file from the manifest's `slideSha256` column. */
  sha256: string;
}

export interface DataFingerprint {
  schema: typeof FINGERPRINT_SCHEMA;
  /** Sorted by role, product id, then content hash and byte hash. */
  files: FileFingerprint[];
  /** Slides from the slide manifest, sorted by key; null when there is no slide manifest. */
  slides: SlideHash[] | null;
  /**
   * Whether slide pixels are part of the fingerprint. `manifest-hashes`: the
   * slides' SHA-256 values come from the manifest and are checked when each
   * slide opens; the slide bytes were not read at lock. `none`: no slides.
   */
  slideBytes: 'manifest-hashes' | 'none';
}

// ---------------------------------------------------------------------------
// Hashing helpers
// ---------------------------------------------------------------------------

/** Lowercase hex SHA-256 of a string's UTF-8 bytes (WebCrypto). */
export async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compare two strings by Unicode code point. */
function compareCodePoints(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

// ---------------------------------------------------------------------------
// Content form of a table
// ---------------------------------------------------------------------------

/**
 * A number cell: an optional sign, an integer part without leading zeros, an
 * optional fraction and an optional exponent. `0.10`, `1e-1` and `0.1` are
 * the same number. `007`, `.5` and `5.` stay text, so identifiers with leading
 * zeros never collide with plain numbers.
 */
const NUMBER = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** One cell's canonical value: null when empty, a number, or NFC text. */
export function cellValue(raw: string): string | number | null {
  const s = raw.trim().normalize('NFC');
  if (s === '') return null;
  if (NUMBER.test(s)) {
    const n = Number(s);
    // Whole numbers too large for a double keep their digits as text.
    const integral = !/[.eE]/.test(s);
    if (Number.isFinite(n) && (!integral || Number.isSafeInteger(n))) return n === 0 ? 0 : n;
  }
  return s;
}

export interface TableContent {
  /** Column names, NFC, sorted by code point. */
  columns: string[];
  /** One object per row (column name to cell value), sorted by canonical form. */
  rows: Record<string, string | number | null>[];
}

/**
 * The canonical content of a CSV or TSV table:
 * 1. a leading byte-order mark is dropped, and CRLF, CR and LF all end a line;
 * 2. the first non-blank line is the header; names are trimmed and NFC;
 * 3. each later non-blank line is a row; every cell is trimmed, then becomes
 *    null (empty), a number ({@link cellValue}) or NFC text; a short row is
 *    padded with null;
 * 4. each row becomes an object keyed by column name, and rows are sorted by
 *    their {@link canonicalV2} text, by code point.
 * The content hash is SHA-256 of `canonicalV2({columns, rows})`. Throws on an
 * empty file, a repeated column name, or a row longer than the header.
 */
export function tableContent(text: string, delimiter: ',' | '\t'): TableContent {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = parseCsvLines(body, delimiter);
  if (lines.length === 0) throw new Error('The table is empty: it has no header line.');
  const header = lines[0]!.cells.map((c) => c.trim().normalize('NFC'));
  if (header.some((h) => h === '')) throw new Error('The header has an empty column name.');
  if (new Set(header).size !== header.length) throw new Error('The header names a column twice.');
  const rows = lines.slice(1).map((l) => {
    if (l.cells.length > header.length) throw new Error(`Line ${l.line} has more cells than the header.`);
    const row: Record<string, string | number | null> = {};
    header.forEach((h, i) => {
      row[h] = cellValue(l.cells[i] ?? '');
    });
    return row;
  });
  const keyed = rows.map((r) => [canonicalV2(r), r] as const).sort((a, b) => compareCodePoints(a[0], b[0]));
  return { columns: [...header].sort(compareCodePoints), rows: keyed.map(([, r]) => r) };
}

/** The canonical text a file's content hash is taken over. */
export function contentText(text: string, format: Exclude<ContentFormat, 'bytes'>): string {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (format === 'json') {
    let v: unknown;
    try {
      v = JSON.parse(body);
    } catch {
      throw new Error('The file is not valid JSON.');
    }
    return canonicalV2(v);
  }
  return canonicalV2(tableContent(body, format === 'tsv' ? '\t' : ','));
}

// ---------------------------------------------------------------------------
// One file
// ---------------------------------------------------------------------------

export interface FingerprintInput {
  role: FileRole;
  productId: string | null;
  format: 'csv' | 'tsv' | 'json' | 'bytes';
  /** The file; its name is never read. */
  file: Blob;
}

/** Both hashes of one file. The bytes are streamed, never held twice. */
export async function fingerprintFile(input: FingerprintInput): Promise<FileFingerprint> {
  if (PRODUCT_ROLES.has(input.role) !== (input.productId !== null)) {
    throw new Error('An output file needs the product it belongs to, and only output files have one.');
  }
  const bytesSha256 = await sha256OfBlob(input.file);
  const contentSha256 = input.format === 'bytes' ? bytesSha256 : await sha256Text(contentText(await input.file.text(), input.format));
  return { role: input.role, productId: input.productId, format: input.format, size: input.file.size, bytesSha256, contentSha256 };
}

// ---------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------

const ROLE_ORDER: Record<FileRole, number> = {
  cases: 0,
  reference: 1,
  'reference-boxes': 2,
  output: 3,
  'output-boxes': 4,
  'slide-manifest': 5,
  exclusions: 6,
  'scoring-region': 7,
  'reference-positions': 8,
  'output-positions': 9,
  'qc-reference': 20,
  'qc-output': 21,
  // #288 E5, after E7's roles (no merged role is renumbered).
  'reference-cells': 22,
  'output-cells': 23,
  // #288 E4, after E5's roles.
  'reader-output': 24,
};
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The fingerprint of a study's files (and its slide manifest's slide hashes).
 * It needs a reference file, and a case list: a cases file or, for
 * pathology, the slide manifest.
 */
export function buildDataFingerprint(files: readonly FileFingerprint[], slides: readonly SlideHash[] | null = null): DataFingerprint {
  if (files.length === 0) throw new Error('A data fingerprint needs at least one file.');
  const hasManifest = files.some((x) => x.role === 'slide-manifest');
  for (const r of ['cases', 'reference'] as const) {
    if (r === 'cases' && hasManifest) continue;
    if (!files.some((x) => x.role === r)) throw new Error(`A data fingerprint needs a ${r} file.`);
  }
  if (hasManifest !== (slides !== null)) throw new Error('Slide hashes come with a slide manifest, and a slide manifest needs its slide hashes.');
  const sortedFiles = [...files].sort(
    (a, b) =>
      ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
      compareCodePoints(a.productId ?? '', b.productId ?? '') ||
      compareCodePoints(a.contentSha256, b.contentSha256) ||
      compareCodePoints(a.bytesSha256, b.bytesSha256),
  );
  let sortedSlides: SlideHash[] | null = null;
  if (slides) {
    sortedSlides = slides
      .map((s) => ({ slideKey: s.slideKey.normalize('NFC'), size: s.size, sha256: s.sha256.toLowerCase() }))
      .sort((a, b) => compareCodePoints(a.slideKey, b.slideKey));
    sortedSlides.forEach((s, i) => {
      if (!SHA256.test(s.sha256)) throw new Error(`Slide manifest row ${i + 1}: slideSha256 is not a SHA-256 hex digest.`);
      if (i > 0 && sortedSlides![i - 1]!.slideKey === s.slideKey) throw new Error(`Slide manifest: a slide key is listed twice (row ${i + 1} after sorting).`);
    });
  }
  return { schema: FINGERPRINT_SCHEMA, files: sortedFiles, slides: sortedSlides, slideBytes: sortedSlides ? 'manifest-hashes' : 'none' };
}

/** `dataSha256`: SHA-256 of the fingerprint's canonical form. */
export function dataSha256(fp: DataFingerprint): Promise<string> {
  return sha256Text(canonicalV2(fp));
}

/**
 * True when two fingerprints say the same thing: the same files by role,
 * product and content, and the same slides. Byte hashes may differ (a file
 * saved again with other line ends). Decision 1: such a replacement is not a
 * data change.
 */
export function sameContent(a: DataFingerprint, b: DataFingerprint): boolean {
  const key = (fp: DataFingerprint) =>
    canonicalV2({
      files: fp.files.map((x) => ({ role: x.role, productId: x.productId, format: x.format, contentSha256: x.contentSha256 })).sort((p, q) => compareCodePoints(canonicalV2(p), canonicalV2(q))),
      slides: fp.slides,
    });
  return key(a) === key(b);
}

export type SlideCheck =
  /** The slide's bytes match the locked manifest. */
  | 'match'
  /** The slide is in the manifest with a different SHA-256: it is not the slide the study was locked with. */
  | 'mismatch'
  /** The slide is not in the locked manifest. */
  | 'not-in-manifest'
  /** The study has no slide manifest. */
  | 'no-slides';

/** Compare an opened slide's SHA-256 with the locked slide manifest. */
export function checkSlideSha256(fp: DataFingerprint, slideKey: string, sha256: string): SlideCheck {
  if (!fp.slides) return 'no-slides';
  const s = fp.slides.find((x) => x.slideKey === slideKey.normalize('NFC'));
  if (!s) return 'not-in-manifest';
  return s.sha256 === sha256.toLowerCase() ? 'match' : 'mismatch';
}
