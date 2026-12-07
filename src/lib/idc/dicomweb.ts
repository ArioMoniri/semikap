/**
 * IDC (NCI Imaging Data Commons) client: search, series lists, proxy check.
 *
 * Two IDC hosts, both public, read-only and without authentication:
 *
 *  - The IDC API (https://api.imaging.datacommons.cancer.gov/v3) answers
 *    the searches: the collection list (`GET /collections`) and study and
 *    series queries over the IDC index (`POST /sql`, read-only SQL with
 *    bound parameters). The index knows each series' collection, modality
 *    and image count, which the DICOMweb proxy cannot give: its QIDO-RS
 *    (Google Healthcare) ignores ModalitiesInStudy, cannot filter by
 *    collection and returns neither the modalities nor the series and
 *    image counts of a study (results read "0 series · 0 images").
 *  - The IDC DICOMweb proxy (https://proxy.imaging.datacommons.cancer.gov)
 *    serves the images. The OHIF viewer streams the series the user opens
 *    from it through its `idc` data source (ohif/app-config.js); TAMIAS
 *    itself only pings it ({@link pingProxy}). It has a per-IP daily quota.
 *
 * No cookies, identifiers or telemetry are sent; the search terms go to the
 * IDC API as query parameters. Both hosts are in the CSP `connect-src`
 * allowlist (index.html, src-tauri/tauri.conf.json, tests/csp.test.ts).
 */

import { proxyFailure } from './proxy-errors';

const IDC_BASE =
  'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb';

const IDC_API = 'https://api.imaging.datacommons.cancer.gov/v3';

export interface IdcStudy {
  StudyInstanceUID: string;
  /** DICOM DA form (YYYYMMDD), or '' when unknown. */
  StudyDate: string;
  StudyDescription: string;
  PatientID: string;
  /** IDC collection id, e.g. `lidc_idri`. */
  Collection: string;
  /** Modalities of the study's series, sorted, without empty entries. */
  Modalities: string[];
  NumberOfSeries: number;
  NumberOfInstances: number;
}

export interface IdcSeries {
  SeriesInstanceUID: string;
  StudyInstanceUID: string;
  SeriesNumber: number;
  Modality: string;
  SeriesDescription: string;
  BodyPart: string;
  NumberOfInstances: number;
}

export interface IdcCollection {
  /** Collection id used in filters, e.g. `lidc_idri`. */
  id: string;
  /** Display name, e.g. `LIDC-IDRI`. */
  name: string;
  cancerTypes: string;
  subjects: number;
}

export interface SearchFilters {
  /** IDC collection id (see {@link listCollections}). */
  collection?: string;
  /** Part of the patient identifier (case-insensitive). */
  PatientID?: string;
  /** Only studies with a series of this modality (CT, MR, SEG …). */
  ModalitiesInStudy?: string;
  /** Date or range as typed; see {@link parseStudyDate}. Invalid input throws. */
  StudyDate?: string;
  /** Part of the study description (case-insensitive). */
  StudyDescription?: string;
  /** Rows per page; default 50. */
  limit?: number;
  /** 0-based offset for pagination. */
  offset?: number;
}

/** Inclusive date range as ISO dates (YYYY-MM-DD); an open end is omitted. */
export interface StudyDateRange {
  from?: string;
  to?: string;
}

const DATE_HELP = 'Use a year (2010), a range (2010-2015), a month (2010-01) or a day (2010-01-15).';
// One end of a range: YYYY, YYYY-MM, YYYY-MM-DD, YYYYMM or YYYYMMDD.
const DATE_END = String.raw`(\d{4}(?:-\d{2}(?:-\d{2})?)?|\d{6}|\d{8})`;
const DATE_RE = new RegExp(String.raw`^${DATE_END}?\s*(?:(?:-|–|—|\bto\b)\s*${DATE_END}?)?$`, 'i');

function lastDay(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0');
}

/** One end of a range → ISO date, or an error message. */
function dateEnd(text: string, edge: 'from' | 'to'): string | { error: string } {
  const digits = text.replace(/-/g, '');
  const year = Number(digits.slice(0, 4));
  const month = digits.length >= 6 ? Number(digits.slice(4, 6)) : null;
  const day = digits.length === 8 ? Number(digits.slice(6, 8)) : null;
  if (month !== null && (month < 1 || month > 12)) return { error: `${text} has no month ${pad(month)}. ${DATE_HELP}` };
  const m = month ?? (edge === 'from' ? 1 : 12);
  const max = lastDay(year, m);
  if (day !== null && (day < 1 || day > max)) return { error: `${text} is not a date. ${DATE_HELP}` };
  const d = day ?? (edge === 'from' ? 1 : max);
  return `${pad(year, 4)}-${pad(m)}-${pad(d)}`;
}

/**
 * Parse the study-date filter as typed: `2010`, `2010-2015`, `2010-01`,
 * `2010-01-15`, `2010-01-15 to 2012-06`, DICOM `20100115-20120630`, or an
 * open range (`2010-`, `-2015`). Empty input means no filter (`range: null`).
 * Anything else returns a message for the user instead of a server 400.
 */
export function parseStudyDate(input: string): { range: StudyDateRange | null; error: string | null } {
  const raw = input.trim();
  if (!raw) return { range: null, error: null };
  const m = DATE_RE.exec(raw);
  if (!m || (!m[1] && !m[2])) return { range: null, error: `“${raw}” is not a date. ${DATE_HELP}` };
  const isRange = m[1] === undefined || m[2] !== undefined || /(?:-|–|—|to)\s*$/i.test(raw.slice(m[1].length));
  const range: StudyDateRange = {};
  if (m[1]) {
    const from = dateEnd(m[1], 'from');
    if (typeof from !== 'string') return { range: null, error: from.error };
    range.from = from;
    if (!isRange) {
      const to = dateEnd(m[1], 'to');
      if (typeof to !== 'string') return { range: null, error: to.error };
      range.to = to;
    }
  }
  if (m[2]) {
    const to = dateEnd(m[2], 'to');
    if (typeof to !== 'string') return { range: null, error: to.error };
    range.to = to;
  }
  if (range.from && range.to && range.from > range.to) {
    return { range: null, error: `The range ${raw} ends before it starts. ${DATE_HELP}` };
  }
  return { range, error: null };
}

/**
 * POST / GET against the IDC API with errors a user can act on. `what`
 * names the request ("study search", "series list").
 */
async function idcApi<T>(path: string, what: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${IDC_API}${path}`, {
      ...(body === undefined
        ? {}
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(
      `Could not reach the IDC search service (api.imaging.datacommons.cancer.gov) for the ${what}. Check the network connection and try again.`
    );
  }
  if (res.status === 429) {
    throw new Error(`The IDC search service refused the ${what}: too many requests. Wait a minute and try again.`);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const err = (await res.json()) as { error?: { message?: string }; detail?: unknown };
      detail = err.error?.message ?? (typeof err.detail === 'string' ? err.detail : '');
    } catch {
      /* not JSON */
    }
    throw new Error(`IDC ${what} failed: ${res.status}${detail ? ` — ${detail}` : ` ${res.statusText}`}`);
  }
  return (await res.json()) as T;
}

interface SqlResult {
  rows: Array<Record<string, unknown>>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const int = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number.parseInt(str(v), 10);
  return Number.isFinite(n) ? n : 0;
};

/** Display name of an IDC series, with its image count when known. */
export function seriesLabel(s: Pick<IdcSeries, 'SeriesDescription' | 'Modality' | 'NumberOfInstances'>): string {
  const name = s.SeriesDescription || s.Modality || 'IDC series';
  if (!s.NumberOfInstances) return name;
  return `${name} (${s.NumberOfInstances} image${s.NumberOfInstances === 1 ? '' : 's'})`;
}

/** Characters kept visible at the end of a long description. */
const TAIL = 14;

/**
 * A description split for a narrow list: the head is cut with an ellipsis
 * when it does not fit, the tail (its last word or two) stays visible.
 * Series of one study often differ only at the end ("… Annotation Nodule
 * 001", "… Nodule 002"). `head + tail` is the whole text.
 */
export function descriptionParts(text: string): { head: string; tail: string } {
  if (text.length <= TAIL + 10) return { head: text, tail: '' };
  const start = text.length - TAIL;
  const space = text.indexOf(' ', start);
  const cut = space >= 0 && space < text.length - 1 ? space : start;
  return { head: text.slice(0, cut), tail: text.slice(cut) };
}

let collections: Promise<IdcCollection[]> | null = null;

/** IDC's collections, sorted by name (fetched once per session). */
export function listCollections(): Promise<IdcCollection[]> {
  collections ??= idcApi<Array<Record<string, unknown>>>('/collections', 'collection list')
    .then((rows) =>
      rows
        .map((r) => ({
          id: str(r.collection_id),
          name: str(r.collection_name) || str(r.collection_id),
          cancerTypes: str(r.cancer_types),
          subjects: int(r.subjects),
        }))
        .filter((c) => c.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
    )
    .catch((e: unknown) => {
      collections = null;
      throw e;
    });
  return collections;
}

/** Study search over the IDC index, one row per study with real counts. */
function studyQuery(filters: SearchFilters, range: StudyDateRange | null): { sql: string; params: Array<string | number> } {
  const where: string[] = [];
  const having: string[] = [];
  const params: Array<string | number> = [];
  if (filters.collection) {
    where.push('collection_id = ?');
    params.push(filters.collection);
  }
  if (filters.PatientID?.trim()) {
    where.push('contains(lower(PatientID), lower(?))');
    params.push(filters.PatientID.trim());
  }
  if (filters.StudyDescription?.trim()) {
    where.push("contains(lower(coalesce(StudyDescription, '')), lower(?))");
    params.push(filters.StudyDescription.trim());
  }
  if (range?.from) {
    where.push('StudyDate >= ?');
    params.push(range.from);
  }
  if (range?.to) {
    where.push('StudyDate <= ?');
    params.push(range.to);
  }
  const modality = filters.ModalitiesInStudy?.trim().toUpperCase();
  if (modality) having.push('list_contains(list(Modality), ?)');
  const sql = [
    'SELECT StudyInstanceUID, any_value(PatientID) AS PatientID, any_value(collection_id) AS collection_id,',
    'any_value(StudyDate) AS StudyDate, any_value(StudyDescription) AS StudyDescription,',
    'list(DISTINCT Modality ORDER BY Modality) AS Modalities, count(*) AS series, sum(instanceCount) AS instances',
    'FROM index',
    where.length ? `WHERE ${where.join(' AND ')}` : '',
    'GROUP BY StudyInstanceUID',
    having.length ? `HAVING ${having.join(' AND ')}` : '',
    'ORDER BY collection_id, PatientID, StudyDate, StudyInstanceUID',
    'LIMIT ? OFFSET ?',
  ]
    .filter(Boolean)
    .join(' ');
  if (modality) params.push(modality);
  params.push(filters.limit ?? 50, filters.offset ?? 0);
  return { sql, params };
}

/**
 * Search IDC studies by collection, patient, modality, date and
 * description. Each study carries its modalities and its series and image
 * counts. Throws the date parser's message on an invalid date.
 */
export async function searchStudies(filters: SearchFilters): Promise<IdcStudy[]> {
  const { range, error } = parseStudyDate(filters.StudyDate ?? '');
  if (error) throw new Error(error);
  const { sql, params } = studyQuery(filters, range);
  const res = await idcApi<SqlResult>('/sql', 'study search', { sql, params, max_rows: filters.limit ?? 50 });
  return res.rows.map((r) => ({
    StudyInstanceUID: str(r.StudyInstanceUID),
    StudyDate: str(r.StudyDate).replace(/-/g, ''),
    StudyDescription: str(r.StudyDescription),
    PatientID: str(r.PatientID),
    Collection: str(r.collection_id),
    Modalities: (Array.isArray(r.Modalities) ? r.Modalities : []).map(str).filter((m) => m.trim() !== ''),
    NumberOfSeries: int(r.series),
    NumberOfInstances: int(r.instances),
  }));
}

/** The series of a study with their image counts, by series number. */
export async function listSeries(StudyInstanceUID: string): Promise<IdcSeries[]> {
  const sql =
    'SELECT SeriesInstanceUID, SeriesNumber, Modality, SeriesDescription, BodyPartExamined, instanceCount FROM index WHERE StudyInstanceUID = ?';
  const res = await idcApi<SqlResult>('/sql', 'series list', { sql, params: [StudyInstanceUID], max_rows: 2000 });
  return res.rows
    .map((r) => ({
      SeriesInstanceUID: str(r.SeriesInstanceUID),
      StudyInstanceUID,
      SeriesNumber: int(r.SeriesNumber),
      Modality: str(r.Modality),
      SeriesDescription: str(r.SeriesDescription),
      BodyPart: str(r.BodyPartExamined),
      NumberOfInstances: int(r.instanceCount),
    }))
    .sort((a, b) => a.SeriesNumber - b.SeriesNumber);
}

/** OPFS root, or null where OPFS is unavailable. The `idc/` directory holds
 *  series cached by earlier versions (before series opened through OHIF). */
async function getOPFSRoot(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const nav = navigator as Navigator & {
      storage?: { getDirectory?(): Promise<FileSystemDirectoryHandle> };
    };
    if (!nav.storage?.getDirectory) return null;
    return await nav.storage.getDirectory();
  } catch {
    return null;
  }
}

/**
 * Best-effort estimate of how much OPFS space the IDC cache is using,
 * for the Settings panel. Returns `{ bytes, count }` or `{0,0}` on
 * unsupported browsers / error.
 */
export async function getCacheUsage(): Promise<{ bytes: number; series: number }> {
  const root = await getOPFSRoot();
  if (!root) return { bytes: 0, series: 0 };
  try {
    const idcDir = await root.getDirectoryHandle('idc', { create: false });
    let bytes = 0;
    let series = 0;
    // OPFS gives us an async-iterable — Chromium 120+ exposes `.values()`.
    for await (const entry of (
      idcDir as FileSystemDirectoryHandle & {
        values(): AsyncIterable<FileSystemHandle>;
      }
    ).values()) {
      if (entry.kind === 'directory') {
        series += 1;
        for await (const inner of (
          entry as FileSystemDirectoryHandle & {
            values(): AsyncIterable<FileSystemHandle>;
          }
        ).values()) {
          if (inner.kind === 'file') {
            const f = await (inner as FileSystemFileHandle).getFile();
            bytes += f.size;
          }
        }
      }
    }
    return { bytes, series };
  } catch {
    return { bytes: 0, series: 0 };
  }
}

/** Wipe the entire IDC cache. Used by Settings → Clear IDC cache. */
export async function clearCache(): Promise<void> {
  const root = await getOPFSRoot();
  if (!root) return;
  try {
    await (root as FileSystemDirectoryHandle & {
      removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
    }).removeEntry('idc', { recursive: true });
  } catch {
    /* nothing to clear */
  }
}

/**
 * Check, before the viewer opens it, that the image proxy serves the study
 * (and, for one series, that series): one small QIDO-RS request. Fails fast
 * with an {@link IdcProxyError} that says why (refused / quota, server
 * error, offline, timeout, not found) instead of the viewer waiting for
 * images that never come.
 */
export async function preflightIdcSeries(
  studyInstanceUID: string,
  seriesInstanceUIDs: readonly string[],
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; online?: boolean } = {}
): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const online = opts.online ?? (typeof navigator === 'undefined' ? true : navigator.onLine);
  const one = seriesInstanceUIDs.length === 1 ? `?SeriesInstanceUID=${encodeURIComponent(seriesInstanceUIDs[0]!)}` : '';
  const url = `${IDC_BASE}/studies/${encodeURIComponent(studyInstanceUID)}/series${one}`;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { Accept: 'application/dicom+json' }, signal: ctrl.signal });
  } catch {
    throw timedOut ? proxyFailure('timeout', { seconds: Math.round(timeoutMs / 1000) }) : proxyFailure('network', { online });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok || res.status === 204) throw proxyFailure(res.status, { online });
}

/**
 * Quick status check for the IDC proxy — ping the studies endpoint with
 * a 1-row limit. Used by the IdcBrowser to render an "online" / "down"
 * pill before the user submits a query.
 */
export async function pingProxy(): Promise<boolean> {
  try {
    // v0.9.2 — switched from HEAD to GET. The IDC proxy returns 404
    // for HEAD requests on /studies, so the badge always read
    // "offline" even when the proxy was perfectly healthy. GET with
    // limit=1 is cheap (one tiny JSON envelope) and definitive.
    // User report: badge said "offline" while the user was online.
    const url = `${IDC_BASE}/studies?limit=1`;
    const res = await fetch(url, {
      headers: { Accept: 'application/dicom+json' },
    });
    return res.ok || res.status === 204;
  } catch {
    return false;
  }
}
