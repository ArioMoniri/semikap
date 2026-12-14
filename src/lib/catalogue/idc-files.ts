/**
 * Catalogue dataset files from the NCI Imaging Data Commons open-data bucket
 * (ported from v0.16.2's src/lib/catalog/idc.ts and load.ts; issue #192, S9).
 *
 * The bucket (https://idc-open-data.s3.amazonaws.com) holds the public TCIA
 * collections as DICOM files under `<series id>/<instance id>.dcm`; it is
 * public, read-only, sends CORS headers and needs no account. It is the one
 * host these downloads use, allowed by both Content-Security-Policies for
 * this reason only (index.html, src-tauri/tauri.conf.json, tests/csp.test.ts).
 *
 * Every series is pinned (./idc-pins.json, scripts/pin-idc-series.mjs):
 * its number of files, their total size, and the SHA-256 of the sorted lines
 * "<name>\t<size>\t<checksum>" of its listing, the checksum being the
 * bucket's own MD5 of each file (its ETag). So:
 *   1. the series is listed (ListObjectsV2) and the listing must be the pinned
 *      one before any image is read;
 *   2. each file is read with its listed size as a cap (a stream that runs
 *      past it is cut off) and kept only when its MD5 is its listed checksum;
 *      a file uploaded in parts, whose ETag is not an MD5, has its SHA-256
 *      pinned and is checked against that.
 * Requests send no cookies or credentials and follow no redirect. Nothing
 * about this device or its images is sent. Messages name no series or file:
 * the caller names the case by its number.
 */

import { md5Hex } from '../crypto/md5';
import { asBytes, type Bytes } from '../../types';

export const IDC_BUCKET = 'https://idc-open-data.s3.amazonaws.com';

/** A pinned series (./idc-pins.json). */
export interface SeriesPin {
  /** The bucket's id of the series (its folder). */
  uuid: string;
  files: number;
  bytes: number;
  /** SHA-256 (hex) of the listing's sorted "<name>\t<size>\t<etag>\n" lines. */
  listing: string;
  /** SHA-256 of files uploaded in parts, by name. */
  sha256?: Record<string, string>;
}

export interface SeriesFile {
  name: string;
  bytes: Bytes;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchSeriesOptions {
  signal?: AbortSignal;
  /** Bytes of the series read so far. */
  onProgress?: (bytes: number) => void;
  /** Files read at once (default 6). */
  concurrency?: number;
  fetchImpl?: FetchLike;
}

interface Listed {
  name: string;
  size: number;
  etag: string;
}

const SERIES_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A listing page is a few hundred kB; anything far larger is not one. */
const MAX_LISTING_PAGE = 4 * 1024 * 1024;
const NOT_PINNED = 'The series listing on the Imaging Data Commons bucket is not the one the catalogue pins, so nothing was read from it.';

function abortError(): DOMException {
  return new DOMException('Download cancelled.', 'AbortError');
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

/** SHA-256 of a listing as the pins hash it: sorted "<name>\t<size>\t<etag>\n" lines. */
export async function listingDigest(items: readonly Listed[]): Promise<string> {
  const lines = items.map((i) => `${i.name}\t${i.size}\t${i.etag}\n`).sort();
  return sha256Hex(new TextEncoder().encode(lines.join('')));
}

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** A ListObjectsV2 page (no DOMParser: works in workers too). */
function parseListing(xml: string, prefix: string): { items: Listed[]; next: string | null } {
  const items: Listed[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const body = m[1]!;
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(body)?.[1];
    const size = /<Size>(\d+)<\/Size>/.exec(body)?.[1];
    const etag = /<ETag>([\s\S]*?)<\/ETag>/.exec(body)?.[1];
    if (key === undefined || size === undefined || etag === undefined) throw new Error(NOT_PINNED);
    const k = unescapeXml(key);
    // The folder marker (the bare prefix) is not a file.
    if (!k.startsWith(prefix) || k === prefix) continue;
    items.push({ name: k.slice(prefix.length), size: Number(size), etag: unescapeXml(etag).replace(/"/g, '') });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1];
  return { items, next: truncated && token ? unescapeXml(token) : null };
}

async function request(url: string, fetchImpl: FetchLike, signal?: AbortSignal): Promise<Response> {
  if (!url.startsWith(`${IDC_BUCKET}/`)) throw new Error('The catalogue reads from the Imaging Data Commons bucket only.');
  if (signal?.aborted) throw abortError();
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: 'omit', redirect: 'error', ...(signal ? { signal } : {}) });
  } catch (e) {
    if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw abortError();
    throw new Error('A download from the Imaging Data Commons bucket failed: network error (offline, or blocked by a proxy or firewall).');
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`A download from the Imaging Data Commons bucket failed (HTTP ${res.status}).`);
  }
  return res;
}

/** Reads the body into exactly `size` bytes; refused (and cut off) when it says or runs past another size. */
async function readCapped(res: Response, size: number, onBytes: (n: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  const body = res.body;
  const said = res.headers.get('content-length');
  if (said !== null && Number(said) !== size) {
    await body?.cancel().catch(() => undefined);
    throw new Error('A file of this case is not the size the catalogue pins; it was not kept.');
  }
  if (!body) throw new Error('A file of this case came without its bytes; it was not kept.');
  const out = new Uint8Array(new ArrayBuffer(size));
  const reader = body.getReader();
  let loaded = 0;
  for (;;) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      throw abortError();
    }
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      if (signal?.aborted) throw abortError();
      throw new Error('A download from the Imaging Data Commons bucket was cut off; it was not kept.');
    }
    if (chunk.done) break;
    const v = chunk.value;
    if (loaded + v.length > size) {
      await reader.cancel().catch(() => undefined);
      throw new Error('A file of this case is more than the size the catalogue pins; it was not kept.');
    }
    out.set(v, loaded);
    loaded += v.length;
    onBytes(v.length);
  }
  if (loaded !== size) throw new Error('A file of this case is not the size the catalogue pins; it was not kept.');
  return out;
}

/** The series listing, once it is the pinned one. */
async function pinnedListing(pin: SeriesPin, fetchImpl: FetchLike, signal?: AbortSignal): Promise<Listed[]> {
  const prefix = `${pin.uuid}/`;
  const items: Listed[] = [];
  let token: string | null = null;
  for (let page = 0; page < 100; page++) {
    let url = `${IDC_BUCKET}/?list-type=2&prefix=${encodeURIComponent(prefix)}`;
    if (token) url += `&continuation-token=${encodeURIComponent(token)}`;
    const res = await request(url, fetchImpl, signal);
    const p = parseListing(await readListingPage(res, signal), prefix);
    items.push(...p.items);
    if (items.length > pin.files) break;
    if (!p.next) break;
    token = p.next;
  }
  const multipart = items.filter((i) => !/^[0-9a-f]{32}$/.test(i.etag));
  const ok =
    items.length === pin.files &&
    items.reduce((s, i) => s + i.size, 0) === pin.bytes &&
    multipart.every((i) => /^[0-9a-f]{32}-\d+$/.test(i.etag) && /^[0-9a-f]{64}$/.test(pin.sha256?.[i.name] ?? '')) &&
    (await listingDigest(items)) === pin.listing;
  if (!ok) throw new Error(NOT_PINNED);
  return items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A listing page as text, refused (and cut off) past {@link MAX_LISTING_PAGE}. */
async function readListingPage(res: Response, signal?: AbortSignal): Promise<string> {
  if (!res.body) throw new Error(NOT_PINNED);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      if (signal?.aborted) throw abortError();
      throw new Error(NOT_PINNED);
    }
    if (chunk.done) break;
    n += chunk.value.length;
    if (n > MAX_LISTING_PAGE) {
      await reader.cancel().catch(() => undefined);
      throw new Error(NOT_PINNED);
    }
    parts.push(chunk.value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const part of parts) {
    all.set(part, o);
    o += part.length;
  }
  return new TextDecoder().decode(all);
}

/**
 * Every file of a pinned series, each checked against its size and checksum
 * before it is kept, in name order. The first failure, or a cancel, stops the
 * rest (files being read are cut off).
 */
export async function fetchSeries(pin: SeriesPin, opts: FetchSeriesOptions = {}): Promise<SeriesFile[]> {
  if (!SERIES_ID.test(pin.uuid)) throw new Error('The catalogue entry is not a series id of the Imaging Data Commons bucket.');
  const fetchImpl = opts.fetchImpl ?? ((u, i) => fetch(u, i));
  const signal = opts.signal;
  const listed = await pinnedListing(pin, fetchImpl, signal);

  // One failure (or the caller's cancel) stops every file still being read.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  signal?.addEventListener('abort', onAbort);
  const out: SeriesFile[] = new Array(listed.length);
  let next = 0;
  let read = 0;
  let failure: unknown = null;
  const worker = async () => {
    while (next < listed.length && failure === null) {
      const i = next++;
      const item = listed[i]!;
      try {
        const res = await request(`${IDC_BUCKET}/${encodeURIComponent(pin.uuid)}/${encodeURIComponent(item.name)}`, fetchImpl, stop.signal);
        const bytes = await readCapped(res, item.size, (n) => {
          read += n;
          opts.onProgress?.(read);
        }, stop.signal);
        const sha = pin.sha256?.[item.name];
        const ok = sha ? (await sha256Hex(bytes)) === sha : md5Hex(bytes) === item.etag;
        if (!ok) throw new Error('A file of this case does not match its checksum; it was not kept.');
        out[i] = { name: item.name, bytes: asBytes(bytes) };
      } catch (e) {
        if (failure === null) failure = signal?.aborted ? abortError() : e;
        stop.abort();
        return;
      }
    }
  };
  try {
    const n = Math.max(1, Math.min(opts.concurrency ?? 6, listed.length));
    await Promise.all(Array.from({ length: n }, worker));
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  if (failure !== null) throw failure;
  if (signal?.aborted) throw abortError();
  return out;
}
