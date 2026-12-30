/**
 * Identifiers in a pathology study import (#258 slice D2): salted
 * pseudonyms for slide, part, block and patient ids, and the check that
 * refuses values that look like an accession number, a barcode or a name.
 *
 * A slide list is often keyed by what is printed on the glass: the accession
 * number and block (`S24-012345 A1`) or a barcode. Those must not enter
 * TAMIAS, even as the input to a pseudonym, so they are refused and the
 * site is asked for pseudonymous ids.
 *
 * Pure apart from Web Crypto; no network, no storage.
 */
import { hmacSha256Hex } from '../../crypto/hmac';
import { scanIdentifierText } from '../../benchmark/network-log';

/** What a pseudonym stands for. */
export type SlideIdKind = 'slide' | 'part' | 'block' | 'patient';

/**
 * Pseudonym of `value`: `<kind>-` plus the first 16 hex characters of
 * HMAC-SHA-256(salt, kind + NUL + value). The same rule as `pseudonym()` in
 * benchmark/export-privacy, so a patient id gives the same `patient-` key in
 * a radiology and a pathology import of one profile.
 */
export async function slidePseudonym(salt: string, kind: SlideIdKind, value: string): Promise<string> {
  return `${kind}-${(await hmacSha256Hex(salt, `${kind}\u0000${value}`)).slice(0, 16)}`;
}

/** Why an id value was refused. */
export type IdProblem = 'accession' | 'barcode' | 'name' | 'date' | 'record-number' | 'contact';

/** A surgical-pathology accession number: letters, a two-digit year, then a number (S24-012345, SP-24-1234). */
const ACCESSION = /(?:^|[^A-Za-z0-9])[A-Za-z]{1,4}[- ]?\d{2}[- ]\d{3,}/;
/** Six or more digits in a row: a barcode, a record or an accession number. */
const LONG_DIGITS = /\d{6,}/;
/** A barcode: ten or more capitals and digits, at least four digits, nothing else. */
const BARCODE = /^(?=(?:\D*\d){4})[A-Z0-9]{10,}$/;
/** A DICOM person name (DOE^JANE) or "Surname, Given". */
const PERSON = /[A-Za-z]\^[A-Za-z]|[A-Za-z]{2,},\s*[A-Za-z]{2,}/;
/** A labelled record number or birth date. */
const LABELLED = /\b(?:MRN|DOB)\b/i;

/** Why `value` cannot be an id here, or null when it can. */
export function idProblem(value: string): IdProblem | null {
  const v = value.trim();
  if (ACCESSION.test(v)) return 'accession';
  if (PERSON.test(v)) return 'name';
  if (BARCODE.test(v)) return 'barcode';
  if (LABELLED.test(v)) return 'record-number';
  // Dates, record numbers, e-mail and phone numbers, and capitalised name pairs.
  // "Labelled" hits (PT-01 reads as "patient 01") are not names, so they pass.
  const hit = scanIdentifierText([v], 'id', { freeText: true }).find((w) => w.kind !== 'labelled');
  if (hit) {
    if (hit.kind === 'date') return 'date';
    if (hit.kind === 'name-like') return 'name';
    if (hit.kind === 'email' || hit.kind === 'phone') return 'contact';
    return 'record-number';
  }
  if (LONG_DIGITS.test(v)) return 'barcode';
  return null;
}

/** Longest coded value (site, scanner, stain) accepted; longer reads as free text. */
const MAX_CODE_LENGTH = 40;

/**
 * Why a coded value (site, scanner, stain, specimen) cannot be kept, or null.
 * Coded values are stored as written, so they must be short and must not look
 * like a date, a record number, a name or contact details.
 */
export function codeProblem(value: string): IdProblem | 'free-text' | null {
  const v = value.trim();
  if (v.length > MAX_CODE_LENGTH || v.split(/\s+/).length > 4) return 'free-text';
  if (ACCESSION.test(v)) return 'accession';
  if (PERSON.test(v)) return 'name';
  if (LABELLED.test(v)) return 'record-number';
  const hit = scanIdentifierText([v], 'code').find((w) => w.kind !== 'labelled');
  if (hit) return hit.kind === 'date' ? 'date' : hit.kind === 'name-like' ? 'name' : 'record-number';
  if (LONG_DIGITS.test(v)) return 'barcode';
  return null;
}

/** The words for a refusal. */
export function problemWords(p: IdProblem | 'free-text'): string {
  switch (p) {
    case 'accession':
      return 'an accession number';
    case 'barcode':
      return 'a barcode or record number';
    case 'record-number':
      return 'a record number';
    case 'name':
      return 'a name';
    case 'date':
      return 'a date';
    case 'contact':
      return 'contact details';
    case 'free-text':
      return 'free text';
  }
}
