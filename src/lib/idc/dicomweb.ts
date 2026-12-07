/**
 * v0.9.0 — IDC (Imaging Data Commons) DICOMweb client.
 *
 * Talks to the IDC public proxy (https://proxy.imaging.datacommons.cancer.gov)
 * which exposes the standard QIDO-RS / WADO-RS DICOMweb endpoints with no
 * authentication required. The proxy mirrors 100% of IDC v24 data — every
 * collection, every series — at the cost of a per-IP daily quota suitable
 * for individual research / teaching use.
 *
 * Why DICOMweb instead of the idc-index Python package: idc-index needs
 * DuckDB + s5cmd + a 200 MB metadata parquet, none of which run in a
 * browser without Pyodide (5+ MB cold load) or a backend service. The
 * DICOMweb proxy gives us the same query + download capability via plain
 * HTTPS + JSON. TAMIAS uses it for search; series are then opened by the
 * OHIF viewer through its own `idc` DICOMweb data source (same proxy).
 *
 * Network surface: EVERY request hits the public proxy and ONLY the public
 * proxy. No tracking, no auth, no cookies. The CSP `connect-src` allowlist
 * in tauri.conf.json explicitly lists this host so the strict CSP doesn't
 * block the calls.
 *
 * Flow used by the IdcBrowser panel:
 *   1. searchStudies({ ...filters }) → list of studies (PatientID,
 *      StudyDescription, ModalitiesInStudy, NumberOfStudyRelatedSeries…)
 *   2. listSeries(StudyInstanceUID) → series in that study (Modality,
 *      SeriesDescription, NumberOfSeriesRelatedInstances)
 *   3. the chosen series opens in the OHIF viewer through its `idc`
 *      DICOMweb data source (same proxy); TAMIAS downloads nothing itself.
 */

const IDC_BASE =
  'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb';

/** Tag → display-name map for the row shape returned by QIDO-RS. */
const STUDY_TAGS = {
  StudyInstanceUID: '0020000D',
  StudyDate: '00080020',
  StudyDescription: '00081030',
  PatientID: '00100020',
  PatientName: '00100010',
  PatientBirthDate: '00100030',
  PatientSex: '00100040',
  ModalitiesInStudy: '00080061',
  NumberOfStudyRelatedSeries: '00201206',
  NumberOfStudyRelatedInstances: '00201208',
  AccessionNumber: '00080050',
} as const;

const SERIES_TAGS = {
  SeriesInstanceUID: '0020000E',
  SeriesNumber: '00200011',
  Modality: '00080060',
  SeriesDescription: '0008103E',
  BodyPartExamined: '00180015',
  NumberOfSeriesRelatedInstances: '00201209',
} as const;

export interface IdcStudy {
  StudyInstanceUID: string;
  StudyDate: string;
  StudyDescription: string;
  PatientID: string;
  PatientName: string;
  PatientSex: string;
  Modalities: string[];
  NumberOfSeries: number;
  NumberOfInstances: number;
  AccessionNumber: string;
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

export interface SearchFilters {
  /** Patient identifier, partial match supported by QIDO. */
  PatientID?: string;
  /** Patient name, free-text. */
  PatientName?: string;
  /** Modality 2-letter code (CT / MR / PT / CR …). */
  ModalitiesInStudy?: string;
  /** YYYYMMDD-YYYYMMDD or single YYYYMMDD. */
  StudyDate?: string;
  /** Free-text against StudyDescription (substring match). */
  StudyDescription?: string;
  /** Hard cap on returned rows; default 50, server caps at 1000. */
  limit?: number;
  /** 0-based offset for pagination. */
  offset?: number;
}

/**
 * Read a single VR-Value out of a QIDO-RS row. Each row keys by tag and
 * each tag has shape `{ vr: 'XX', Value: [..] }` (Value missing for empty).
 * For PN (PersonName) the inner item is `{ Alphabetic: '…' }` — we flatten
 * that to a string so the UI doesn't have to learn DICOM JSON quirks.
 */
function readTag(row: Record<string, unknown>, tag: string): string {
  const cell = row[tag] as { vr?: string; Value?: unknown[] } | undefined;
  if (!cell?.Value || cell.Value.length === 0) return '';
  const v = cell.Value[0];
  if (cell.vr === 'PN' && typeof v === 'object' && v !== null) {
    const pn = v as { Alphabetic?: string };
    return pn.Alphabetic ?? '';
  }
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

function readTagArray(row: Record<string, unknown>, tag: string): string[] {
  const cell = row[tag] as { Value?: unknown[] } | undefined;
  if (!cell?.Value) return [];
  return cell.Value.map((v) => (typeof v === 'string' ? v : String(v)));
}

/**
 * fetch() against the IDC proxy with errors a user can act on: a network
 * failure says what was being done and to retry; 429 names the daily quota.
 */
async function idcFetch(url: string, what: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/dicom+json' } });
  } catch {
    throw new Error(
      `Could not reach the IDC proxy (proxy.imaging.datacommons.cancer.gov) while ${what}. Check the network connection and try again.`
    );
  }
  if (res.status === 429) {
    throw new Error(`The IDC proxy refused the request while ${what}: its daily request quota for this network is used up. Try again tomorrow.`);
  }
  return res;
}

/** Display name of an IDC series, with its image count when known. */
export function seriesLabel(s: Pick<IdcSeries, 'SeriesDescription' | 'Modality' | 'NumberOfInstances'>): string {
  const name = s.SeriesDescription || s.Modality || 'IDC series';
  if (!s.NumberOfInstances) return name;
  return `${name} (${s.NumberOfInstances} image${s.NumberOfInstances === 1 ? '' : 's'})`;
}

/** Instance count of a series from a QIDO-RS instance query (one UID per row). */
async function countInstances(StudyInstanceUID: string, SeriesInstanceUID: string): Promise<number> {
  try {
    const url = `${IDC_BASE}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}/instances?includefield=00080018`;
    const res = await idcFetch(url, 'counting the images of a series');
    if (!res.ok) return 0;
    const rows = (await res.json()) as unknown[];
    return Array.isArray(rows) ? rows.length : 0;
  } catch {
    return 0;
  }
}

function readTagInt(row: Record<string, unknown>, tag: string): number {
  const v = readTag(row, tag);
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Build the QIDO-RS query string. DICOMweb wants `&00100020=PAT1` style
 * tag-keyed parameters; we translate from human-readable filter names
 * (PatientID, ModalitiesInStudy) so the caller doesn't have to know
 * the hex tags.
 */
function buildStudyQuery(filters: SearchFilters): string {
  const params = new URLSearchParams();
  if (filters.PatientID) params.set(STUDY_TAGS.PatientID, filters.PatientID);
  if (filters.PatientName)
    params.set(STUDY_TAGS.PatientName, `*${filters.PatientName}*`);
  if (filters.ModalitiesInStudy)
    params.set(STUDY_TAGS.ModalitiesInStudy, filters.ModalitiesInStudy.toUpperCase());
  if (filters.StudyDate) params.set(STUDY_TAGS.StudyDate, filters.StudyDate);
  // v0.9.2 — DO NOT pass StudyDescription as a server-side filter.
  // The IDC public proxy (Google Healthcare DICOM store) returns 400
  // "StudyDescription is not a supported study level attribute" when
  // we include it. We still ask for it via includefield so the
  // searchStudies caller can post-filter on the client. User report:
  // "IDC search failed: 400" — this was the cause.
  params.set('limit', String(filters.limit ?? 50));
  if (filters.offset) params.set('offset', String(filters.offset));
  // Ask the server to include all the tags we display so we don't have to
  // round-trip per study.
  params.set(
    'includefield',
    [
      STUDY_TAGS.PatientName,
      STUDY_TAGS.ModalitiesInStudy,
      STUDY_TAGS.StudyDescription,
      STUDY_TAGS.NumberOfStudyRelatedSeries,
      STUDY_TAGS.NumberOfStudyRelatedInstances,
    ].join(',')
  );
  return params.toString();
}

/**
 * QIDO-RS study search. Returns an empty array on 204 No Content (a
 * legitimate "no matches" response per the spec) so the UI can render
 * an empty-state message instead of throwing.
 */
export async function searchStudies(filters: SearchFilters): Promise<IdcStudy[]> {
  const url = `${IDC_BASE}/studies?${buildStudyQuery(filters)}`;
  const res = await idcFetch(url, 'searching studies');
  if (res.status === 204) return [];
  if (!res.ok) {
    // v0.9.2 — surface the server's actual error message (Google
    // Healthcare returns a JSON envelope with the reason, not just
    // the HTTP status). Helps diagnose query problems faster than
    // a bare "400 Bad Request".
    let detail = '';
    try {
      const body = (await res.json()) as Array<{ error?: { message?: string } }> | { error?: { message?: string } };
      const arr = Array.isArray(body) ? body : [body];
      detail = arr.map((b) => b.error?.message).filter(Boolean).join('; ');
    } catch {
      /* response wasn't JSON; fall through to bare status */
    }
    throw new Error(
      `IDC search failed: ${res.status}${detail ? ` — ${detail}` : ` ${res.statusText}`}`
    );
  }
  const rows = (await res.json()) as Array<Record<string, unknown>>;
  let mapped = rows.map((r) => ({
    StudyInstanceUID: readTag(r, STUDY_TAGS.StudyInstanceUID),
    StudyDate: readTag(r, STUDY_TAGS.StudyDate),
    StudyDescription: readTag(r, STUDY_TAGS.StudyDescription),
    PatientID: readTag(r, STUDY_TAGS.PatientID),
    PatientName: readTag(r, STUDY_TAGS.PatientName),
    PatientSex: readTag(r, STUDY_TAGS.PatientSex),
    Modalities: readTagArray(r, STUDY_TAGS.ModalitiesInStudy),
    NumberOfSeries: readTagInt(r, STUDY_TAGS.NumberOfStudyRelatedSeries),
    NumberOfInstances: readTagInt(r, STUDY_TAGS.NumberOfStudyRelatedInstances),
    AccessionNumber: readTag(r, STUDY_TAGS.AccessionNumber),
  }));
  // v0.9.2 — client-side StudyDescription filter (the IDC proxy doesn't
  // accept it server-side; see buildStudyQuery comment).
  if (filters.StudyDescription) {
    const needle = filters.StudyDescription.toLowerCase();
    mapped = mapped.filter((s) => s.StudyDescription.toLowerCase().includes(needle));
  }
  return mapped;
}

/** QIDO-RS series-in-study list. */
export async function listSeries(StudyInstanceUID: string): Promise<IdcSeries[]> {
  const params = new URLSearchParams();
  params.set(
    'includefield',
    [
      SERIES_TAGS.SeriesNumber,
      SERIES_TAGS.SeriesDescription,
      SERIES_TAGS.BodyPartExamined,
      SERIES_TAGS.NumberOfSeriesRelatedInstances,
    ].join(',')
  );
  const url = `${IDC_BASE}/studies/${StudyInstanceUID}/series?${params}`;
  const res = await idcFetch(url, 'listing series');
  if (res.status === 204) return [];
  if (!res.ok) {
    throw new Error(`IDC series list failed: ${res.status} ${res.statusText}. Try again.`);
  }
  const rows = (await res.json()) as Array<Record<string, unknown>>;
  const series = rows.map((r) => ({
    SeriesInstanceUID: readTag(r, SERIES_TAGS.SeriesInstanceUID),
    StudyInstanceUID,
    SeriesNumber: readTagInt(r, SERIES_TAGS.SeriesNumber),
    Modality: readTag(r, SERIES_TAGS.Modality),
    SeriesDescription: readTag(r, SERIES_TAGS.SeriesDescription),
    BodyPart: readTag(r, SERIES_TAGS.BodyPartExamined),
    NumberOfInstances: readTagInt(r, SERIES_TAGS.NumberOfSeriesRelatedInstances),
  }));
  // The proxy does not always return NumberOfSeriesRelatedInstances: count
  // the instances of those series instead (a few at a time).
  const missing = series.filter((x) => !x.NumberOfInstances);
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(
      missing.slice(i, i + 4).map(async (x) => {
        x.NumberOfInstances = await countInstances(StudyInstanceUID, x.SeriesInstanceUID);
      })
    );
  }
  return series;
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
