/**
 * The slide list of a pathology study (#258 slice D2; pathology feature
 * report P1, strict review T3 and T6): one row per slide, tying the slide to
 * its part (case), block and patient, with its site, scanner, stain,
 * specimen type, resolution and SHA-256.
 *
 * Columns (header names matched ignoring case, spaces, `_` and `-`):
 * - required: slide id;
 * - patient id (required unless the plan lets a slide be its own cluster);
 * - optional: case or part id, block id, site, scanner, scanner model, stain,
 *   stain batch, specimen (biopsy, resection, cytology, excision, other),
 *   tissue, magnification, mpp (or mpp x and mpp y), slide SHA-256, size.
 * Other columns are not read. A column whose name reads as an identifier
 * (accession, barcode, name, birth date, file name or path) is listed as not
 * read, so the person importing it knows.
 *
 * Privacy rules:
 * - Every id is replaced by a salted pseudonym (`slide-…`, `part-…`,
 *   `block-…`, `patient-…`) before anything is kept. The raw ids exist only
 *   while the file is read.
 * - An id that looks like an accession number, a barcode, a name or a date is
 *   refused, and so is the whole file: nothing of it is kept, and the message
 *   names the column and rows, never the values.
 * - Coded values (site, scanner, stain) are kept as written, so they are
 *   checked the same way and refused when they look like free text.
 *
 * Patient ids follow the plan's {@link SlideIdPlan}: with `global` ids one
 * patient at two sites is one patient; with `per-site` ids the site is part
 * of the patient's pseudonym.
 */
import { PLAUSIBLE_MPP } from '../../../types/pathology';
import type { FileFingerprint } from '../../plan/fingerprint';
import type { SlideIdPlan } from '../../plan/plan';
import { PATIENT_ID_ALIASES } from '../../stats/results-import';
import { parseNumberCell, type Table } from '../../stats/table-import';
import { codeProblem, idProblem, problemWords, slidePseudonym, type IdProblem } from './ids';
import {
  cellText,
  findColumn,
  hashSlideTable,
  identifierHeader,
  readSlideTable,
  requireColumn,
  roleWords,
  rowList,
  SlideImportError,
  type PickedTable,
  type SlideFileRole,
} from './table';

export const SLIDE_ID_ALIASES = ['slideId', 'slide_id', 'slide', 'slide id', 'imageId', 'image_id'] as const;
const PART_ALIASES = ['caseId', 'case_id', 'case', 'partId', 'part_id', 'part', 'specimenId', 'specimen_id'];
const BLOCK_ALIASES = ['blockId', 'block_id', 'block'];
const SITE_ALIASES = ['site', 'siteId', 'site_id', 'centre', 'center', 'hospital', 'institution'];

const CODE_COLUMNS = {
  scanner: ['scanner', 'scannerVendor', 'scanner_vendor'],
  scannerModel: ['scannerModel', 'scanner_model'],
  stain: ['stain'],
  stainBatch: ['stainBatch', 'stain_batch', 'batch'],
  tissue: ['tissue', 'organ'],
  magnification: ['magnification', 'objective', 'mag'],
} as const;
type CodeField = keyof typeof CODE_COLUMNS;

const SPECIMEN_ALIASES = ['specimen', 'specimenType', 'specimen_type'];
const SPECIMENS = ['biopsy', 'resection', 'cytology', 'excision', 'other'] as const;
export type Specimen = (typeof SPECIMENS)[number];

const MPP_ALIASES = ['mpp', 'mppX', 'mpp_x', 'micronsPerPixel', 'um_per_px', 'umPerPx'];
const MPP_Y_ALIASES = ['mppY', 'mpp_y'];
const SHA_ALIASES = ['slideSha256', 'slide_sha256', 'sha256', 'sha-256', 'sha'];
const SIZE_ALIASES = ['size', 'bytes', 'fileSize', 'file_size', 'sizeBytes'];

/** One slide of the list. Every id is a pseudonym. */
export interface SlideRecord {
  /** Row in the file (header = 1), for messages. */
  row: number;
  slideKey: string;
  /** Pseudonymous patient key, or null when the row has no patient id. */
  patientKey: string | null;
  /** The cluster the slide is resampled with: the patient, or the slide itself when it has no patient. */
  clusterKey: string;
  /** Pseudonymous part (case) key within the patient, or null. */
  partKey: string | null;
  /** Pseudonymous block key within the part, or null. */
  blockKey: string | null;
  site: string | null;
  scanner: string | null;
  scannerModel: string | null;
  stain: string | null;
  stainBatch: string | null;
  specimen: Specimen | null;
  tissue: string | null;
  magnification: string | null;
  /** Resolution in µm per pixel, from the slide list. */
  mpp: { x: number; y: number } | null;
  /** SHA-256 of the slide file, lower-case hex, or null when the list has none. */
  sha256: string | null;
  /** Byte size of the slide file, or null. */
  size: number | null;
}

export interface ParsedSlideManifest {
  file: FileFingerprint;
  slides: SlideRecord[];
  /** Data rows read. */
  rows: number;
  /** 1-based columns that were not read; `identifier` when the name reads as an identifier. */
  unreadColumns: { column: number; identifier: boolean }[];
}

interface Refusal {
  column: string;
  problem: IdProblem | 'free-text';
  rows: number[];
}

function refuse(role: SlideFileRole, refusals: Refusal[]): never {
  const lines = refusals.map((r) => `column "${r.column}", ${rowList(r.rows)}: this looks like ${problemWords(r.problem)}`);
  throw new SlideImportError(
    `${roleWords(role)}: ${lines.join('; ')}. Replace these with pseudonymous ids or codes and import again. Nothing from this file was kept.`,
  );
}

/** Collects refused values by column and problem, then throws them together. */
class RefusalList {
  private readonly items = new Map<string, Refusal>();
  add(column: string, problem: IdProblem | 'free-text' | null, row: number): void {
    if (!problem) return;
    const k = `${column}\u0000${problem}`;
    const r = this.items.get(k) ?? { column, problem, rows: [] };
    r.rows.push(row);
    this.items.set(k, r);
  }
  throwIfAny(role: SlideFileRole): void {
    if (this.items.size > 0) refuse(role, [...this.items.values()]);
  }
}

/** The patient key of a raw patient id under the plan's id scope. */
export async function patientKeyOf(salt: string, ids: SlideIdPlan, patientId: string, site: string | null): Promise<string> {
  if (ids.patientIdScope === 'per-site') return slidePseudonym(salt, 'patient', `${site ?? ''}\u0000${patientId}`);
  return slidePseudonym(salt, 'patient', patientId);
}

function unread(table: Table, used: Set<number>): ParsedSlideManifest['unreadColumns'] {
  return table.header.flatMap((h, i) => (used.has(i) || h.trim() === '' ? [] : [{ column: i + 1, identifier: identifierHeader(h) }]));
}

/**
 * Read a slide list. Throws {@link SlideImportError} for a missing column,
 * an id or code that looks like an identifier, an implausible mpp, a SHA-256
 * that is not 64 hex digits, an unknown specimen type, and (with per-site
 * patient ids) a patient without a site. Duplicate slide ids, shared slide
 * hashes and slides without a patient are not errors here: the data check
 * ({@link import('./slide-study').joinSlideStudy}) lists them.
 */
export async function parseSlideManifest(file: PickedTable, salt: string, ids: SlideIdPlan): Promise<ParsedSlideManifest> {
  const role: SlideFileRole = 'slide-manifest';
  const table = await readSlideTable(file, role);
  const col = {
    slide: requireColumn(table, role, 'slide id', SLIDE_ID_ALIASES),
    patient: findColumn(table, PATIENT_ID_ALIASES),
    part: findColumn(table, PART_ALIASES),
    block: findColumn(table, BLOCK_ALIASES),
    site: findColumn(table, SITE_ALIASES),
    specimen: findColumn(table, SPECIMEN_ALIASES),
    mpp: findColumn(table, MPP_ALIASES),
    mppY: findColumn(table, MPP_Y_ALIASES),
    sha: findColumn(table, SHA_ALIASES),
    size: findColumn(table, SIZE_ALIASES),
  };
  const codes = Object.fromEntries((Object.keys(CODE_COLUMNS) as CodeField[]).map((k) => [k, findColumn(table, CODE_COLUMNS[k])])) as Record<CodeField, number>;
  if (col.patient < 0 && ids.slidesWithoutPatient === 'refuse') {
    throw new SlideImportError(`${roleWords(role)}: no patient id column. Accepted names: ${PATIENT_ID_ALIASES.join(', ')}. Slides of one patient are not independent, so the plan needs each slide's patient.`);
  }
  const used = new Set([...Object.values(col), ...Object.values(codes)].filter((i) => i >= 0));

  // First pass: refuse identifier-like values before any pseudonym is made.
  const refusals = new RefusalList();
  const bad: { column: string; rows: number[]; why: string }[] = [];
  const badRow = (column: string, why: string, row: number) => {
    const b = bad.find((x) => x.column === column && x.why === why) ?? bad[bad.push({ column, rows: [], why }) - 1]!;
    b.rows.push(row);
  };
  table.rows.forEach((r, i) => {
    const row = table.rowNumbers[i]!;
    const slide = cellText(r, col.slide);
    if (slide === null) badRow('slide id', 'is empty', row);
    else refusals.add('slide id', idProblem(slide), row);
    for (const [label, c] of [['patient id', col.patient], ['case id', col.part], ['block id', col.block]] as const) {
      const v = cellText(r, c);
      if (v !== null) refusals.add(label, idProblem(v), row);
    }
    const site = cellText(r, col.site);
    if (site !== null) refusals.add('site', codeProblem(site), row);
    for (const k of Object.keys(CODE_COLUMNS) as CodeField[]) {
      const v = cellText(r, codes[k]);
      if (v !== null) refusals.add(table.header[codes[k]]!.trim() || k, codeProblem(v), row);
    }
  });
  refusals.throwIfAny(role);

  const slides: SlideRecord[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i]!;
    const row = table.rowNumbers[i]!;
    const slide = cellText(r, col.slide);
    if (slide === null) continue;
    const patient = cellText(r, col.patient);
    const site = cellText(r, col.site);
    if (patient !== null && ids.patientIdScope === 'per-site' && site === null) badRow('site', 'is empty, and the plan says patient ids are only unique within a site', row);

    const specimenText = cellText(r, col.specimen);
    let specimen: Specimen | null = null;
    if (specimenText !== null) {
      const s = specimenText.toLowerCase() as Specimen;
      if (SPECIMENS.includes(s)) specimen = s;
      else badRow('specimen', `is not one of ${SPECIMENS.join(', ')}`, row);
    }

    let mpp: SlideRecord['mpp'] = null;
    const mx = col.mpp >= 0 ? parseNumberCell(r[col.mpp], table.decimalComma) : undefined;
    const my = col.mppY >= 0 ? parseNumberCell(r[col.mppY], table.decimalComma) : mx;
    if (mx !== undefined || my !== undefined) {
      const ok = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v >= PLAUSIBLE_MPP.min && v <= PLAUSIBLE_MPP.max;
      if (ok(mx) && ok(my)) mpp = { x: mx, y: my };
      else badRow('mpp', `is not a scan resolution (slide scanners give ${PLAUSIBLE_MPP.min} to ${PLAUSIBLE_MPP.max} µm/px)`, row);
    }

    let sha256: string | null = cellText(r, col.sha);
    if (sha256 !== null) {
      sha256 = sha256.toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha256)) badRow('slide SHA-256', 'is not 64 hexadecimal digits', row);
    }
    let size: number | null = null;
    if (col.size >= 0) {
      const n = parseNumberCell(r[col.size], false);
      if (n !== undefined) {
        if (Number.isSafeInteger(n) && n > 0) size = n;
        else badRow('size', 'is not a whole number of bytes', row);
      }
    }

    const slideKey = await slidePseudonym(salt, 'slide', slide);
    const patientKey = patient === null ? null : await patientKeyOf(salt, ids, patient, site);
    const part = cellText(r, col.part);
    const block = cellText(r, col.block);
    const partKey = part === null ? null : await slidePseudonym(salt, 'part', `${patientKey ?? slideKey}\u0000${part}`);
    const blockKey = block === null ? null : await slidePseudonym(salt, 'block', `${partKey ?? patientKey ?? slideKey}\u0000${block}`);
    const code = (k: CodeField) => cellText(r, codes[k]);
    slides.push({
      row,
      slideKey,
      patientKey,
      clusterKey: patientKey ?? slideKey,
      partKey,
      blockKey,
      site,
      scanner: code('scanner'),
      scannerModel: code('scannerModel'),
      stain: code('stain'),
      stainBatch: code('stainBatch'),
      specimen,
      tissue: code('tissue'),
      magnification: code('magnification'),
      mpp,
      sha256,
      size,
    });
  }
  if (bad.length > 0) {
    throw new SlideImportError(`${roleWords(role)}: ${bad.map((b) => `column "${b.column}", ${rowList(b.rows)}: the value ${b.why}`).join('; ')}. Nothing from this file was kept.`);
  }
  if (slides.length === 0) throw new SlideImportError(`${roleWords(role)}: the file lists no slides.`);
  return { file: await hashSlideTable(file, table, role, null), slides, rows: table.rows.length, unreadColumns: unread(table, used) };
}

/** Patients to leave out (for example a product's training patients), as pseudonymous keys. */
export interface ParsedExclusions {
  file: FileFingerprint;
  patientKeys: Set<string>;
}

/**
 * Read an exclusion list: one patient id per row (with a site column when
 * patient ids are per site). The ids are compared by pseudonym, never kept.
 */
export async function parseExclusions(file: PickedTable, salt: string, ids: SlideIdPlan): Promise<ParsedExclusions> {
  const role: SlideFileRole = 'exclusions';
  const table = await readSlideTable(file, role);
  const pc = requireColumn(table, role, 'patient id', PATIENT_ID_ALIASES);
  const sc = findColumn(table, SITE_ALIASES);
  const refusals = new RefusalList();
  table.rows.forEach((r, i) => {
    const v = cellText(r, pc);
    if (v !== null) refusals.add('patient id', idProblem(v), table.rowNumbers[i]!);
  });
  refusals.throwIfAny(role);
  const patientKeys = new Set<string>();
  const noSite: number[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i]!;
    const pid = cellText(r, pc);
    if (pid === null) continue;
    const site = cellText(r, sc);
    if (ids.patientIdScope === 'per-site' && site === null) noSite.push(table.rowNumbers[i]!);
    patientKeys.add(await patientKeyOf(salt, ids, pid, site));
  }
  if (noSite.length > 0) throw new SlideImportError(`${roleWords(role)}: ${rowList(noSite)} have no site, and the plan says patient ids are only unique within a site.`);
  return { file: await hashSlideTable(file, table, role, null), patientKeys };
}
