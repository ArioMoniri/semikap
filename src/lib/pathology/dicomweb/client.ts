// WADO-RS and QIDO-RS requests for slide streaming (A3): the series list of
// a server (QIDO-RS, Modality SM), a series' instance metadata (WADO-RS
// metadata, DICOM JSON) and single frames (WADO-RS frames, multipart/related,
// as stored: transfer-syntax=*). Requests carry no cookies and no
// credentials. Errors name the server's host and the HTTP status, never a
// UID, a name or anything else from the request or the answer.

import { assertDicomwebServerAllowed, hostOf } from './servers';

export interface MultipartPart {
  headers: Record<string, string>;
  body: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

function indexOf(hay: Uint8Array, needle: Uint8Array, from: number): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** The boundary of a multipart Content-Type, unquoted. */
export function multipartBoundary(contentType: string): string | null {
  const m = /boundary=("([^"]+)"|[^;\s]+)/i.exec(contentType);
  return m ? (m[2] ?? m[1]!) : null;
}

/** Split a multipart/related body (RFC 2046) into its parts. */
export function parseMultipart(body: Uint8Array, contentType: string): MultipartPart[] {
  const boundary = multipartBoundary(contentType);
  if (!boundary) throw new Error('the answer is multipart without a boundary');
  const delim = enc.encode(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let at = indexOf(body, delim, 0);
  if (at < 0) throw new Error('the answer has no multipart part');
  while (at >= 0) {
    let p = at + delim.length;
    if (body[p] === 0x2d && body[p + 1] === 0x2d) break; // closing "--"
    if (body[p] === 0x0d && body[p + 1] === 0x0a) p += 2;
    else if (body[p] === 0x0a) p += 1;
    const headEnd = indexOf(body, enc.encode('\r\n\r\n'), p);
    if (headEnd < 0) throw new Error('a multipart part has no end of headers');
    const headers: Record<string, string> = {};
    for (const line of dec.decode(body.subarray(p, headEnd)).split('\r\n')) {
      const c = line.indexOf(':');
      if (c > 0) headers[line.slice(0, c).trim().toLowerCase()] = line.slice(c + 1).trim();
    }
    const start = headEnd + 4;
    const next = indexOf(body, delim, start);
    if (next < 0) throw new Error('a multipart part is not closed');
    // The CRLF before the next delimiter belongs to the delimiter.
    let end = next;
    if (body[end - 2] === 0x0d && body[end - 1] === 0x0a) end -= 2;
    else if (body[end - 1] === 0x0a) end -= 1;
    parts.push({ headers, body: body.subarray(start, end) });
    at = next;
  }
  return parts;
}

/** transfer-syntax= of a Content-Type, if any. */
export function transferSyntaxOf(contentType: string | undefined): string | null {
  const m = contentType ? /transfer-syntax=("?)([0-9.]+|\*)\1/i.exec(contentType) : null;
  return m && m[2] !== '*' ? m[2]! : null;
}

class DicomwebError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
    this.name = 'DicomwebError';
  }
}

async function get(url: string, server: string, accept: string, signal?: AbortSignal): Promise<Response> {
  assertDicomwebServerAllowed(server);
  let r: Response;
  try {
    r = await fetch(url, { headers: { Accept: accept }, credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new DicomwebError(`The DICOMweb server ${hostOf(server)} could not be reached (offline, or it does not allow this app's origin).`, null);
  }
  if (!r.ok) {
    const hint = r.status === 401 || r.status === 403 ? ' It asks for sign-in, which TAMIAS does not do yet.' : r.status === 429 ? ' Its request quota is used up for now.' : '';
    throw new DicomwebError(`The DICOMweb server ${hostOf(server)} answered HTTP ${r.status}.${hint}`, r.status);
  }
  return r;
}

const seg = (uid: string) => {
  if (!/^[0-9.]{1,64}$/.test(uid)) throw new Error('A study, series or instance UID holds only digits and dots.');
  return uid;
};

/** Instance metadata of a series (DICOM JSON), one object per instance. */
export async function seriesMetadata(server: string, study: string, series: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const r = await get(`${server}/studies/${seg(study)}/series/${seg(series)}/metadata`, server, 'application/dicom+json', signal);
  const json = (await r.json()) as unknown;
  if (!Array.isArray(json)) throw new DicomwebError(`The DICOMweb server ${hostOf(server)} sent metadata that is not a list.`, null);
  return json as Record<string, unknown>[];
}

/** One frame (1-based), as stored, with the transfer syntax the server gives. */
export async function fetchFrame(
  server: string,
  study: string,
  series: string,
  instance: string,
  frame: number,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; transferSyntax: string | null }> {
  const r = await get(
    `${server}/studies/${seg(study)}/series/${seg(series)}/instances/${seg(instance)}/frames/${frame}`,
    server,
    'multipart/related; type="application/octet-stream"; transfer-syntax=*',
    signal
  );
  const type = r.headers.get('content-type') ?? '';
  const body = new Uint8Array(await r.arrayBuffer());
  if (!/^multipart\//i.test(type)) return { bytes: body, transferSyntax: transferSyntaxOf(type) };
  const parts = parseMultipart(body, type);
  if (parts.length !== 1) throw new DicomwebError(`The DICOMweb server ${hostOf(server)} sent ${parts.length} parts for one frame.`, null);
  return { bytes: parts[0]!.body, transferSyntax: transferSyntaxOf(parts[0]!.headers['content-type']) ?? transferSyntaxOf(type) };
}

export interface SlideSeries {
  study: string;
  series: string;
  description: string;
  /** DA form, or ''. */
  date: string;
  instances: number | null;
}

const val = (o: Record<string, unknown>, tag: string): unknown => {
  const e = o[tag] as { Value?: unknown[] } | undefined;
  return e?.Value?.[0];
};

/** Slide series (Modality SM) of a server, newest first as it lists them. Only
 *  the study and series UIDs, description, date and image count are kept:
 *  nothing that names the patient. */
export async function searchSlideSeries(
  server: string,
  opts: { limit?: number; offset?: number; study?: string } = {},
  signal?: AbortSignal
): Promise<SlideSeries[]> {
  const q = new URLSearchParams({ Modality: 'SM', limit: String(opts.limit ?? 25), offset: String(opts.offset ?? 0) });
  q.append('includefield', '0008103E');
  q.append('includefield', '00080020');
  q.append('includefield', '00201209');
  const path = opts.study ? `/studies/${seg(opts.study)}/series` : '/series';
  const r = await get(`${server}${path}?${q}`, server, 'application/dicom+json', signal);
  const text = await r.text();
  if (!text.trim()) return [];
  const json = JSON.parse(text) as Record<string, unknown>[];
  return json.map((o) => ({
    // A study's series list may leave the study UID out.
    study: String(val(o, '0020000D') ?? opts.study ?? ''),
    series: String(val(o, '0020000E') ?? ''),
    description: String(val(o, '0008103E') ?? ''),
    date: String(val(o, '00080020') ?? ''),
    instances: typeof val(o, '00201209') === 'number' ? (val(o, '00201209') as number) : null,
  })).filter((s) => s.study && s.series);
}
