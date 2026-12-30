/**
 * The sanitised view every shareable benchmark export is built from (the
 * reproducibility bundle, the model card addendum, the CLAIM checklist, the
 * reference-set lock and the benchmark definition).
 *
 * Case ids, image and reference file names, dataset names, record ids and the
 * profile id come from file and folder names, which often carry a patient's
 * name, a record number or a birth date. They are replaced by salted pseudonyms
 * (HMAC-SHA-256 keyed by the profile's salt, see ../crypto/hmac), so the same
 * name maps to the same pseudonym in every export of a profile and to a
 * different one in another profile. Patient ids are dropped. Study dates keep
 * the year and month unless the caller opts in to full dates, station names are
 * pseudonymised, ages over 89 are reported as 90, the free-text
 * De-identification Method is reduced to its coded values (or "present" /
 * "absent"), and error messages lose file paths.
 */

import type { BenchmarkRecord } from './types';
import type { CaseMeta } from '../datasets/manifest';
import type { StoredDicomDataset } from '../datasets/dicom-manifest';
import { exportDeidentificationMethod, exportStudyDate } from '../datasets/dicom-manifest';
import { hmacSha256Hex } from '../crypto/hmac';
import { maskPaths, sanitizeErrorMessage } from './runtime-log';

export type PseudonymKind = 'case' | 'patient' | 'image' | 'ref' | 'dataset' | 'run' | 'profile' | 'station';

/** URLs: masked first, so the path rules below do not split one. */
const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]*/gi;
/**
 * An absolute or home path, to its end: folder names may hold spaces
 * ("/Volumes/PACS/Patients/John Smith 1234567/CT"), so the match runs to the
 * last "/" on the line and then to the end of that last name.
 */
const SPACED_PATH = /(?<=^|[\s"'(=:])(?:~|\.{1,2})?\/(?:[^\n"'<>()]*\/)?[^\s,;"'<>()]*/g;
/** A word with a "/" in it; {@link looksLikePath} decides whether it is masked. */
const SLASHED_WORD = /[^\s"'<>(),;:/\\]+(?:\/[^\s"'<>(),;:/\\]*)+/g;
/** A file extension on a path's last name ("ct.nii.gz", "case.dcm"). */
const LAST_EXT = /\.[A-Za-z][A-Za-z0-9]{0,5}$/;
/** Two capitalised words joined by "_" or "-", as a person's name in a folder ("Jane_Doe_ct"). */
const NAME_LIKE = /\p{Lu}\p{Ll}+[_-]\p{Lu}\p{Ll}+/u;

/**
 * A relative path, as opposed to "Dice/HD95", "w/o", "1/2 dose", "MONAI/swin_unetr"
 * or "Liver/Tumour": three or more names, or a file extension on the last name,
 * or (to keep "export/Jane_Doe_ct" masked) a name that reads as a person's.
 * Paths that start with "/", "./", "../" or "~/" are masked by SPACED_PATH.
 */
function looksLikePath(word: string): boolean {
  const names = word.split('/').filter(Boolean);
  return names.length >= 3 || (names.length >= 2 && (LAST_EXT.test(names[names.length - 1]!) || names.some((n) => NAME_LIKE.test(n))));
}
/** A DICOM person name ("DOE^JANE", "DOE^JANE^M", "^JANE", "DOE ^ JANE"): components joined by carets. */
const CARET_NAME = /[^\s^,;:"'<>()[\]{}|]*(?:\s*\^\s*[^\s^,;:"'<>()[\]{}|]*)+/g;

/**
 * Free text an export prints (a note, a model name or version, a provider or
 * environment string, a label name): URLs, file paths (to their end, spaces
 * included), relative paths and file names become `<path>` / `<file>`, and
 * DICOM-style caret names become `<name>`. Other text reads as written. It is
 * applied when text is written out, never to a key the report groups by (two
 * models whose names mask alike stay two models).
 *
 * Only paths, file names and caret names are detected. A record number or a
 * name written as plain text ("MRN 1234567", "smith_john_19620301") is not, so
 * such identifiers must not be put in free-text fields.
 */
export function sanitizeFreeText(text: string): string {
  const paths = String(text).replace(URL_TEXT, '<path>').replace(SPACED_PATH, '<path>').replace(SLASHED_WORD, (w) => (looksLikePath(w) ? '<path>' : w));
  // Punctuation that ends a sentence stays outside the mask ("Reader: DOE^JANE." → "Reader: <name>.").
  return maskPaths(paths).replace(CARET_NAME, (m) => `<name>${/[.]*$/.exec(m)![0]}`);
}

/** Hex characters kept from the HMAC (64 bits: collisions are negligible at dataset sizes). */
const PSEUDONYM_HEX = 16;

/**
 * Pseudonym of `value`: `<kind>-` plus the first 16 hex characters of
 * HMAC-SHA-256(salt, kind + NUL + value). The kind is part of the message, so a
 * case id and a file name that happen to be equal do not share a pseudonym.
 */
export async function pseudonym(salt: string, kind: PseudonymKind, value: string): Promise<string> {
  return `${kind}-${(await hmacSha256Hex(salt, `${kind}\u0000${value}`)).slice(0, PSEUDONYM_HEX)}`;
}

export interface ExportPrivacyOptions {
  /** The profile's salt (`profileSalt(profileId)`). */
  salt: string;
  /** Keep full study dates (YYYYMMDD). Off by default: exports keep the year and month. */
  fullStudyDates?: boolean;
}

/** Ages above this are reported as this value (HIPAA Safe Harbor: "90 or older"). */
const AGE_CAP_YEARS = 90;

type Pseudo = (kind: PseudonymKind, value: string) => Promise<string>;

function memo(salt: string): Pseudo {
  const cache = new Map<string, Promise<string>>();
  return (kind, value) => {
    const k = `${kind}\u0000${value}`;
    let p = cache.get(k);
    if (!p) {
      p = pseudonym(salt, kind, value);
      cache.set(k, p);
    }
    return p;
  };
}

async function sanitizeMeta(meta: CaseMeta, p: Pseudo, opts: ExportPrivacyOptions): Promise<CaseMeta> {
  const { studyDate, stationName, ageYears, ...rest } = meta;
  const out: CaseMeta = { ...rest };
  const date = exportStudyDate(studyDate, opts.fullStudyDates);
  if (date) out.studyDate = date;
  if (stationName) out.stationName = await p('station', stationName);
  if (ageYears !== undefined) out.ageYears = Math.min(ageYears, AGE_CAP_YEARS);
  return out;
}

async function sanitizeRecord(r: BenchmarkRecord, p: Pseudo, opts: ExportPrivacyOptions): Promise<BenchmarkRecord> {
  // patientId is dropped by leaving it out of the destructured rest.
  const { patientId: _patientId, caseId, imageName, referenceName, meta, ...caseRest } = r.case;
  const out: BenchmarkRecord = {
    ...r,
    id: await p('run', r.id),
    profileId: await p('profile', r.profileId),
    datasetName: await p('dataset', r.datasetName),
    case: {
      ...caseRest,
      caseId: await p('case', caseId),
      imageName: await p('image', imageName),
      ...(referenceName ? { referenceName: await p('ref', referenceName) } : {}),
      ...(meta ? { meta: await sanitizeMeta(meta, p, opts) } : {}),
    },
  };
  if (r.classificationCases) {
    out.classificationCases = await Promise.all(
      r.classificationCases.map(async (c) => ({ caseId: await p('case', c.caseId), label: c.label, score: c.score }))
    );
  }
  return out;
}

async function sanitizeDataset(d: StoredDicomDataset, p: Pseudo, opts: ExportPrivacyOptions): Promise<StoredDicomDataset> {
  const skipped: Record<string, number> = {};
  for (const [reason, n] of Object.entries(d.skipped)) {
    const r = sanitizeErrorMessage(reason);
    skipped[r] = (skipped[r] ?? 0) + n;
  }
  return {
    ...d,
    manifest: {
      ...d.manifest,
      name: await p('dataset', d.manifest.name),
      cases: d.manifest.cases.map((c) => {
        const { studyDate, deidentification, ...rest } = c;
        const date = exportStudyDate(studyDate, opts.fullStudyDates);
        return {
          ...rest,
          ...(date ? { studyDate: date } : {}),
          ...(deidentification
            ? { deidentification: { ...deidentification, method: exportDeidentificationMethod(deidentification.method) } }
            : {}),
        };
      }),
    },
    skipped,
  };
}

/** The sanitised view of a profile's records and DICOM dataset manifest. */
export async function sanitizeForExport(
  records: readonly BenchmarkRecord[],
  dataset: StoredDicomDataset | undefined | null,
  opts: ExportPrivacyOptions
): Promise<{ records: BenchmarkRecord[]; dataset?: StoredDicomDataset }> {
  const p = memo(opts.salt);
  const out = await Promise.all(records.map((r) => sanitizeRecord(r, p, opts)));
  return { records: out, ...(dataset ? { dataset: await sanitizeDataset(dataset, p, opts) } : {}) };
}
