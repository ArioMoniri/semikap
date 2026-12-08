/**
 * Removes what could identify a patient or a user from error text before it
 * is stored in the crash log. A crash report is meant to be attached to a bug
 * report, so it must hold the shape of the failure, not the data.
 *
 * Replaced: DICOM UIDs, DICOM person names (DOE^JANE), e-mail addresses, home
 * directories, names of image, table and archive files, dates, runs of six or
 * more digits (MRNs, accession numbers, DICOM dates), query strings and
 * fragments, blob: URLs, and tokens. Kept: error names, the app's own script
 * paths, line and column numbers, and short numbers.
 */

const DATA_EXTENSIONS = [
  'ome\\.tiff?',
  'nii\\.gz',
  'nii',
  'dcm',
  'dicom',
  'nrrd',
  'nhdr',
  'mha',
  'mhd',
  'svs',
  'ndpi',
  'tiff?',
  'png',
  'jpe?g',
  'bmp',
  'jp2',
  'czi',
  'mrxs',
  'scn',
  'csv',
  'tsv',
  'xlsx?',
  'ndjson',
  'zip',
];

const RULES: Array<[RegExp, string | ((m: string, ...g: string[]) => string)]> = [
  // Tokens first, before anything else can split them.
  [/\bhf_[A-Za-z0-9]{10,}\b/g, '<token>'],
  [/\b(Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <token>'],
  // blob: and data: URLs carry nothing useful and can be long.
  [/\bblob:[^\s"'`)]+/g, 'blob:<url>'],
  [/\bdata:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'data:<data>'],
  // Query strings and fragments of URLs (tokens, study ids, file names).
  [/(\bhttps?:\/\/[^\s"'`?#)]*)[?#][^\s"'`)]*/g, '$1?<query>'],
  // E-mail, but not `fn@http://host/a.js` frames in Safari and Firefox stacks.
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b(?![/:])/g, '<email>'],
  // Anything under a home directory: /Users/jane/…, /home/jane/…, C:\Users\jane\….
  [/(?:\/Users|\/home)\/[^\s"'`)]+/g, '~/<path>'],
  [/\b[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\s"'`)]+/gi, '~/<path>'],
  // DICOM UIDs: five or more dotted components (versions and IPs have fewer).
  [/\b\d+(?:\.\d+){4,}\b/g, '<uid>'],
  // Paths and names of images, tables and archives (folder names can hold a
  // patient's name too). Script names (.js, .wasm) stay.
  [
    new RegExp(`[^\\s"'\`()<>:,;=]+\\.(${DATA_EXTENSIONS.join('|')})(?![A-Za-z0-9])`, 'gi'),
    (_m, ext: string) => `<file>.${ext.toLowerCase()}`,
  ],
  // DICOM person names: FAMILY^GIVEN.
  [/[A-Za-z'-]+\^[A-Za-z'^-]*/g, '<name>'],
  // Dates: 1980-01-31, 31/01/1980, 31.01.1980.
  [/\b(?:19|20)\d\d-[01]\d-[0-3]\d\b/g, '<date>'],
  [/\b[0-3]?\d[./][01]?\d[./](?:19|20)\d\d\b/g, '<date>'],
  // Long digit runs (MRN, accession, DICOM DA). Not line:column numbers.
  [/(?<![:\d.])\d{6,}(?![\d])/g, '<number>'],
];

export function scrub(text: string, maxLength = 1000): string {
  let out = text;
  for (const [re, by] of RULES) out = out.replace(re, by as string);
  if (out.length > maxLength) out = `${out.slice(0, maxLength)}…`;
  return out;
}

/**
 * A stack trace: scrubbed line by line, with the page's own origin dropped so
 * frames read `/assets/index-abc.js:1:2345`.
 */
export function scrubStack(stack: string, origin: string | undefined, maxLength = 8000): string {
  let s = stack;
  if (origin) s = s.split(origin).join('');
  return scrub(s, maxLength);
}
