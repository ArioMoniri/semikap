/**
 * Network-activity audit + PHI leak heuristics (doc §4.10).
 *
 * TAMIAS is a browser-only, on-device medical-imaging app: image bytes and
 * patient identifiers must never leave the machine. This module offers two
 * pure helpers used by the privacy/export pipeline:
 *   - {@link auditNetwork} classifies observed network requests into
 *     same-origin vs external and flags whether any external upload occurred.
 *   - {@link scanForPhi} applies conservative regex heuristics to text that is
 *     about to be exported, warning about strings that look like protected
 *     health information (MRN, SSN, dates, names, phone numbers, emails).
 * Both functions are pure — no DOM, no network, no mutation of inputs.
 */

/** A single observed network request: URL, HTTP method, optional byte count. */
export interface NetEntry {
  url: string;
  method: string;
  bytes?: number;
}

/** Result of {@link auditNetwork}. */
export interface NetworkAudit {
  total: number;
  external: NetEntry[];
  externalHosts: string[];
  uploadedExternally: boolean;
}

/** HTTP methods that can carry a request body (i.e. upload data). */
const UPLOAD_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH']);

/** True when the host is a loopback/localhost address (never "external"). */
function isLocalhost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * Audit observed network requests for external activity and uploads.
 * @param entries observed requests (url + method + optional bytes).
 * @param selfOrigin the app's own origin, used to resolve relative URLs and to
 *   decide which host is "us"; e.g. "https://tamias.app".
 * @returns a {@link NetworkAudit}: total count, the external entries, the
 *   sorted unique external hosts, and whether any external upload (a request
 *   with method POST/PUT/PATCH) occurred. Unparseable URLs are treated as
 *   same-origin (never external).
 */
export function auditNetwork(
  entries: readonly NetEntry[],
  selfOrigin: string,
): NetworkAudit {
  let selfHost = '';
  try {
    selfHost = new URL(selfOrigin).hostname;
  } catch {
    selfHost = '';
  }

  const external: NetEntry[] = [];
  const hostSet = new Set<string>();
  let uploadedExternally = false;

  for (const entry of entries) {
    let host: string | null;
    try {
      host = new URL(entry.url, selfOrigin).hostname;
    } catch {
      host = null;
    }
    // Unparseable -> treated same-origin.
    if (host === null || host === selfHost || isLocalhost(host)) {
      continue;
    }
    external.push(entry);
    hostSet.add(host);
    if (UPLOAD_METHODS.has(entry.method.toUpperCase())) {
      uploadedExternally = true;
    }
  }

  return {
    total: entries.length,
    external,
    externalHosts: Array.from(hostSet).sort(),
    uploadedExternally,
  };
}

/** The kind of potential PHI a {@link PhiWarning} flags. */
export type PhiKind = 'mrn' | 'ssn' | 'date' | 'name-like' | 'phone' | 'email' | 'nhs' | 'labelled';

/** A single potential-PHI match found by {@link scanForPhi}. */
export interface PhiWarning {
  field: string;
  kind: PhiKind;
  sample: string;
}

/** Maximum number of warnings returned by {@link scanForPhi}. */
const MAX_WARNINGS = 20;

/**
 * Redact a matched sample by masking its middle characters, keeping only the
 * first and last character visible. Short strings (<=2 chars) are fully masked.
 */
function redact(sample: string): string {
  if (sample.length <= 2) {
    return '*'.repeat(sample.length);
  }
  const first = sample[0]!;
  const last = sample[sample.length - 1]!;
  return `${first}${'*'.repeat(sample.length - 2)}${last}`;
}

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;

/**
 * Capitalised words that start report and model names ("Monitoring Alert",
 * "Holm Bonferroni", "Model A"), so a first-last name pair made of them is not
 * flagged. Lower case.
 */
const NOT_NAMES = new Set(
  (
    'the this that these those a an and or but if when after before since during on in at by for from with to of ' +
    'monitoring monitor alert alarm drift model models holm bonferroni benjamini hochberg kolmogorov smirnov mann whitney ' +
    'wilcoxon dice jaccard hausdorff site sites reader readers case cases stop rule rules baseline window week weeks month ' +
    'months data dataset scanner scanners version release batch phase group arm type class grade stage table figure report ' +
    'review committee board team unit department hospital radiology pathology benchmark leaderboard test tests set score ' +
    'threshold north south east west general royal saint new old positive negative rate rates paused pause continue ' +
    'retrain checked confirmed reviewed seen noted total liver lung brain kidney tumour tumor lesion ct mri pet ' +
    'monday tuesday wednesday thursday friday saturday sunday january february march april may june july august ' +
    'september october november december quality safety clinical lead manager physicist ai'
  ).split(' '),
);

const notNames = (m: RegExpExecArray): boolean => !m.slice(1).some((w) => w !== undefined && NOT_NAMES.has(w.toLowerCase()));

/**
 * Ordered PHI heuristics. Order matters: more specific patterns (SSN, date)
 * come before broader numeric ones (MRN) so a distinct kind is preferred.
 * `freeText` rules are noisy on names (a capitalised word pair, a surname and
 * an initial) and only run on text a person typed; `accept` drops a match.
 */
const PHI_RULES: ReadonlyArray<{ kind: PhiKind; re: RegExp; freeText?: true; accept?: (m: RegExpExecArray) => boolean }> = [
  { kind: 'ssn', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { kind: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'date', re: /\b\d{4}-\d{2}-\d{2}\b|\b\d{8}\b/g },
  // 3/4/1980, 03/04/80, 12.05.2023, 03-04-1980 (day-month or month-day).
  { kind: 'date', re: /(?<![\d./-])\d{1,2}(?:\/\d{1,2}\/(?:\d{4}|\d{2})|\.\d{1,2}\.\d{4}|-\d{1,2}-\d{4})(?![\d./-])/g },
  // 3 Apr 1980, 3rd April 1980, April 3, 1980.
  {
    kind: 'date',
    re: new RegExp(String.raw`\b(?:\d{1,2}(?:st|nd|rd|th)?\s+${MONTH}\.?,?\s+\d{2,4}|${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b`, 'gi'),
  },
  // NHS-style 943 476 5919 (before phone, which reads 3-3-4 with dashes).
  { kind: 'nhs', re: /(?<!\d)\d{3} \d{3} \d{4}(?!\d)/g },
  { kind: 'phone', re: /\(?\d{3}\)?[- ]?\d{3}-?\d{4}/g },
  { kind: 'mrn', re: /\b\d{7,}\b/g },
  { kind: 'name-like', re: /\b[A-Z][a-z]+,\s+[A-Z][a-z]+\b/g },
  // Mr Jones, Mrs. Smith, Dr Patel, Prof Lee.
  { kind: 'name-like', re: /\b(?:Mr|Mrs|Ms|Mx|Miss|Dr|Prof)\.?\s+[A-Z][a-z'-]+/g },
  // "patient John", "pt Smith", "name: Doe", "patient 0012", "DOB ...", "MRN: A12345".
  { kind: 'labelled', re: /\b(?:[Pp]atient|[Pp][Tt]|[Nn]ame)\b[\s:#=.-]*(?:[A-Z][a-z]+|[A-Za-z]*\d[\w-]*)/g },
  { kind: 'labelled', re: /\b(?:DOB|[Dd]ob|MRN|[Mm]rn)\b[\s:#=.-]*[\w/.-]+/g },
  // Free text only: Jane Doe, Doe J.
  { kind: 'name-like', re: /\b([A-Z][a-z]+)\s+([A-Z][a-z]+)\b/g, freeText: true, accept: notNames },
  { kind: 'name-like', re: /\b([A-Z][a-z]+),?\s+[A-Z]\.?(?![\w.])/g, freeText: true, accept: notNames },
];

/** True when [start,end) overlaps any already-claimed interval. */
function overlaps(
  claimed: ReadonlyArray<readonly [number, number]>,
  start: number,
  end: number,
): boolean {
  return claimed.some(([s, e]) => start < e && s < end);
}

/**
 * The identifier scan for names and short free text (case and file names,
 * reasons typed into the audit log): {@link scanForPhi} with underscores read
 * as spaces, since file names separate words with them and regex word
 * boundaries do not. Each warning names `field`.
 */
export function scanIdentifierText(texts: Iterable<string>, field: string, opts: PhiScanOptions = {}): PhiWarning[] {
  return scanForPhi([...texts].map((n) => n.replace(/_/g, ' ')).join('\n'), opts).map((w) => ({ ...w, field }));
}

/** Options for {@link scanForPhi}. */
export interface PhiScanOptions {
  /**
   * The text was typed by a person (a decision reason), so also flag a
   * capitalised first-last word pair and a surname with an initial. These
   * would flag many case and model names, so they are off by default.
   */
  freeText?: boolean;
}

/**
 * Scan free text for strings that look like protected health information.
 * @param text the text about to be exported.
 * @returns at most {@link MAX_WARNINGS} warnings, one per distinct matched
 *   {@link PhiKind}, each carrying a redacted sample of the first match. Rules
 *   are applied most-specific first; a broader rule (e.g. MRN) never re-flags a
 *   span already claimed by an earlier one (e.g. an 8-digit date). Clean text
 *   yields an empty array.
 */
export function scanForPhi(text: string, opts: PhiScanOptions = {}): PhiWarning[] {
  const warnings: PhiWarning[] = [];
  const claimed: Array<[number, number]> = [];

  for (const rule of PHI_RULES) {
    if (rule.freeText && !opts.freeText) continue;
    rule.re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.re.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      // Guard against zero-length matches causing an infinite loop.
      if (match[0].length === 0) {
        rule.re.lastIndex += 1;
        continue;
      }
      if (overlaps(claimed, start, end) || (rule.accept && !rule.accept(match))) {
        continue;
      }
      claimed.push([start, end]);
      warnings.push({ field: 'text', kind: rule.kind, sample: redact(match[0]) });
      break; // one warning per distinct kind (the first surviving match)
    }
    if (warnings.length >= MAX_WARNINGS) {
      break;
    }
  }

  return warnings;
}
