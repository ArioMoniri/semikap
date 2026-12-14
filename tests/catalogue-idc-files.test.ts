/**
 * Catalogue dataset downloads from the NCI Imaging Data Commons open-data
 * bucket (src/lib/catalogue/idc-files.ts; #192, S9): the series listing must
 * be the pinned one (count, total size and SHA-256 of names, sizes and
 * checksums) before any image is read; each file is checked against its size
 * (a longer stream is cut off) and the bucket's own checksum (MD5, or the
 * pinned SHA-256 for a file uploaded in parts) before it is kept. One host,
 * no credentials, no redirects; messages name no series or file.
 *
 * The bytes served are slices of a real example image (examples/real/chest_ct.nii.gz).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fetchSeries, IDC_BUCKET, listingDigest, type SeriesPin } from '../src/lib/catalogue/idc-files';

const real = new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz'));
const UUID = '0f198f98-6b02-4639-932c-1660791a1891';
const md5 = (b: Uint8Array) => createHash('md5').update(b).digest('hex');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

interface Obj {
  name: string;
  bytes: Uint8Array;
  etag?: string;
}

function objects(n = 5): Obj[] {
  const size = Math.floor(real.length / n);
  return Array.from({ length: n }, (_, i) => ({ name: `obj-${String.fromCharCode(97 + ((i * 7) % n))}.dcm`, bytes: real.subarray(i * size, (i + 1) * size) }));
}

function pinOf(objs: Obj[]): SeriesPin {
  const lines = objs.map((o) => `${o.name}\t${o.bytes.length}\t${o.etag ?? md5(o.bytes)}\n`).sort();
  const multi = objs.filter((o) => o.etag?.includes('-'));
  return {
    uuid: UUID,
    files: objs.length,
    bytes: objs.reduce((s, o) => s + o.bytes.length, 0),
    listing: sha(new TextEncoder().encode(lines.join(''))),
    ...(multi.length ? { sha256: Object.fromEntries(multi.map((o) => [o.name, sha(o.bytes)])) } : {}),
  };
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
function listingXml(objs: Obj[], opts: { marker?: boolean; token?: string; truncated?: boolean } = {}): string {
  const items = [...(opts.marker ? [{ key: `${UUID}/`, size: 0, etag: 'd41d8cd98f00b204e9800998ecf8427e' }] : []), ...objs.map((o) => ({ key: `${UUID}/${o.name}`, size: o.bytes.length, etag: o.etag ?? md5(o.bytes) }))];
  return (
    `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>idc-open-data</Name>` +
    (opts.token ? `<NextContinuationToken>${xmlEsc(opts.token)}</NextContinuationToken>` : '') +
    `<IsTruncated>${opts.truncated ? 'true' : 'false'}</IsTruncated>` +
    items.map((i) => `<Contents><Key>${xmlEsc(i.key)}</Key><ETag>&quot;${i.etag}&quot;</ETag><Size>${i.size}</Size></Contents>`).join('') +
    `</ListBucketResult>`
  );
}

interface Served {
  calls: Array<{ url: string; init: RequestInit }>;
  cancelled: string[];
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
}

function serve(
  listing: string[] | ((url: string) => string),
  bodies: Record<string, Uint8Array>,
  opts: { chunk?: number; lengthOf?: (name: string) => number | null; extra?: Record<string, Uint8Array>; delayMs?: number } = {}
): Served {
  const calls: Served['calls'] = [];
  const cancelled: string[] = [];
  let page = 0;
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const u = new URL(url);
    if (u.search.includes('list-type=2')) {
      const text = typeof listing === 'function' ? listing(url) : listing[page++]!;
      return new Response(text, { status: 200 });
    }
    const name = decodeURIComponent(u.pathname.split('/').pop()!);
    const body = opts.extra?.[name] ?? bodies[name];
    if (!body) return new Response('missing', { status: 404 });
    const chunk = opts.chunk ?? 65536;
    let off = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        if (off >= body.length) return c.close();
        c.enqueue(body.slice(off, off + chunk));
        off += chunk;
      },
      cancel() {
        cancelled.push(name);
      },
    });
    const len = opts.lengthOf ? opts.lengthOf(name) : body.length;
    return new Response(stream, { status: 200, headers: len === null ? {} : { 'content-length': String(len) } });
  };
  return { calls, cancelled, fetchImpl };
}

const bodiesOf = (objs: Obj[]) => Object.fromEntries(objs.map((o) => [o.name, o.bytes]));
const noNames = (msg: string, objs: Obj[]) => {
  expect(msg).not.toContain(UUID);
  for (const o of objs) expect(msg).not.toContain(o.name);
};

describe('listingDigest', () => {
  it('is the SHA-256 of the sorted name, size and checksum lines', () => {
    const objs = objects(3);
    const lines = objs.map((o) => `${o.name}\t${o.bytes.length}\t${md5(o.bytes)}\n`).sort().join('');
    expect(listingDigest(objs.map((o) => ({ name: o.name, size: o.bytes.length, etag: md5(o.bytes) })).reverse())).resolves.toBe(sha(new TextEncoder().encode(lines)));
  });
});

describe('fetchSeries', () => {
  it('lists the series, checks it against the pin, then reads every file, in name order', async () => {
    const objs = objects();
    const s = serve([listingXml(objs, { marker: true })], bodiesOf(objs));
    const got = await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl, concurrency: 2 });
    expect(got.map((f) => f.name)).toEqual(objs.map((o) => o.name).sort());
    for (const f of got) expect(sha(f.bytes)).toBe(sha(bodiesOf(objs)[f.name]!));
    // One host, no credentials, no redirects followed.
    for (const c of s.calls) {
      expect(new URL(c.url).origin).toBe(IDC_BUCKET);
      expect(c.init.credentials).toBe('omit');
      expect(c.init.redirect).toBe('error');
    }
    expect(s.calls[0]!.url).toBe(`${IDC_BUCKET}/?list-type=2&prefix=${encodeURIComponent(`${UUID}/`)}`);
  });

  it('follows the listing pages', async () => {
    const objs = objects(4);
    const s = serve([listingXml(objs.slice(0, 2), { truncated: true, token: 'a+b/c=' }), listingXml(objs.slice(2))], bodiesOf(objs));
    const got = await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl });
    expect(got).toHaveLength(4);
    expect(s.calls[1]!.url).toContain(`&continuation-token=${encodeURIComponent('a+b/c=')}`);
  });

  it.each([
    ['a file more', (o: Obj[]) => [...o, { name: 'z.dcm', bytes: real.subarray(0, 10) }]],
    ['a file less', (o: Obj[]) => o.slice(1)],
    ['another checksum', (o: Obj[]) => o.map((x, i) => (i === 0 ? { ...x, etag: '0'.repeat(32) } : x))],
    ['another size', (o: Obj[]) => o.map((x, i) => (i === 0 ? { ...x, bytes: x.bytes.subarray(1) } : x))],
  ])('refuses a listing with %s before reading any image', async (_what, change) => {
    const objs = objects();
    const s = serve([listingXml(change(objs))], bodiesOf(objs));
    const err = await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/not the one the catalogue pins/);
    noNames((err as Error).message, objs);
    expect(s.calls.filter((c) => !c.url.includes('list-type'))).toHaveLength(0);
  });

  it('refuses a file whose stated size is not the listed one, without reading it', async () => {
    const objs = objects(2);
    const big = objs[0]!.name;
    const s = serve([listingXml(objs)], bodiesOf(objs), { lengthOf: (n) => (n === big ? objs[0]!.bytes.length + 1 : null) });
    const err = (await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl, concurrency: 1 }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/not the size the catalogue pins; it was not kept/);
    expect(s.cancelled).toContain(big);
    noNames(err.message, objs);
  });

  it('cuts off a stream that runs past the listed size', async () => {
    const objs = objects(2);
    const name = objs[1]!.name;
    // The server sends more than the listing says, and no length header.
    const longer = real.subarray(0, objs[1]!.bytes.length + 70000);
    const s = serve([listingXml(objs)], bodiesOf(objs), { lengthOf: () => null, chunk: 32768, extra: { [name]: longer } });
    const err = (await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl, concurrency: 1 }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/more than the size the catalogue pins/);
    expect(s.cancelled).toContain(name);
  });

  it('refuses a file whose bytes do not match its checksum', async () => {
    const objs = objects(2);
    const swapped = new Uint8Array(objs[0]!.bytes);
    swapped[100] = swapped[100]! ^ 0xff;
    const s = serve([listingXml(objs)], bodiesOf(objs), { extra: { [objs[0]!.name]: swapped } });
    const err = (await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/does not match its checksum; it was not kept/);
    noNames(err.message, objs);
  });

  it('checks a file uploaded in parts against its pinned SHA-256', async () => {
    const objs = objects(2).map((o, i) => (i === 0 ? { ...o, etag: `${'a'.repeat(32)}-2` } : o));
    const pin = pinOf(objs);
    const ok = serve([listingXml(objs)], bodiesOf(objs));
    expect(await fetchSeries(pin, { fetchImpl: ok.fetchImpl })).toHaveLength(2);
    const swapped = new Uint8Array(objs[0]!.bytes);
    swapped[0] = swapped[0]! ^ 1;
    const bad = serve([listingXml(objs)], bodiesOf(objs), { extra: { [objs[0]!.name]: swapped } });
    expect(((await fetchSeries(pin, { fetchImpl: bad.fetchImpl }).catch((e: Error) => e)) as Error).message).toMatch(/does not match its checksum/);
    // No pinned SHA-256 for it: refused.
    const { sha256: _drop, ...unpinned } = pin;
    const none = serve([listingXml(objs)], bodiesOf(objs));
    expect(((await fetchSeries(unpinned, { fetchImpl: none.fetchImpl }).catch((e: Error) => e)) as Error).message).toMatch(/not the one the catalogue pins/);
  });

  it('stops when cancelled', async () => {
    const objs = objects(6);
    const ac = new AbortController();
    const s = serve([listingXml(objs)], bodiesOf(objs));
    let n = 0;
    const err = (await fetchSeries(pinOf(objs), {
      fetchImpl: s.fetchImpl,
      concurrency: 1,
      signal: ac.signal,
      onProgress: () => {
        if (++n === 1) ac.abort();
      },
    }).catch((e: Error) => e)) as Error;
    expect(err.name).toBe('AbortError');
    expect(s.calls.filter((c) => !c.url.includes('list-type')).length).toBeLessThan(objs.length);
  });

  it('reports bytes read', async () => {
    const objs = objects(3);
    const s = serve([listingXml(objs)], bodiesOf(objs));
    let last = 0;
    await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl, onProgress: (b) => (last = b) });
    expect(last).toBe(pinOf(objs).bytes);
  });

  it('a failed request names no series or file', async () => {
    const objs = objects(2);
    const s = serve([listingXml(objs)], {});
    const err = (await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/HTTP 404/);
    noNames(err.message, objs);
    const down = (await fetchSeries(pinOf(objs), { fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')) }).catch((e: Error) => e)) as Error;
    expect(down.message).toMatch(/network error/);
  });

  it('only reads series ids of the pinned form', async () => {
    const pin = { ...pinOf(objects(1)), uuid: '../x' };
    await expect(fetchSeries(pin, { fetchImpl: () => Promise.reject(new Error('no')) })).rejects.toThrow(/not a series id/);
  });

  it('stops reading a file mid-stream when cancelled, without reading the rest of it', async () => {
    const objs = objects(1);
    const ac = new AbortController();
    const s = serve([listingXml(objs)], bodiesOf(objs), { chunk: 4096 });
    let reports = 0;
    const err = (await fetchSeries(pinOf(objs), {
      fetchImpl: s.fetchImpl,
      signal: ac.signal,
      onProgress: () => {
        reports++;
        ac.abort();
      },
    }).catch((e: Error) => e)) as Error;
    expect(err.name).toBe('AbortError');
    // One chunk read, then the stream is cut off.
    expect(reports).toBe(1);
    expect(s.cancelled).toEqual([objs[0]!.name]);
  });

  it('the first failing file cuts off the files still being read', async () => {
    const objs = objects(2);
    const [missing, slow] = [...objs].sort((a, b) => (a.name < b.name ? -1 : 1));
    // The first file (by name) is not on the server; the other streams slowly.
    const s = serve([listingXml(objs)], { [slow!.name]: slow!.bytes }, { chunk: 1024, delayMs: 2 });
    const err = (await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl, concurrency: 2 }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/HTTP 404/);
    expect(missing).toBeDefined();
    expect(s.cancelled).toEqual([slow!.name]);
  });

  it('refuses a listing page larger than 4 MiB, without reading it all or any file', async () => {
    const objs = objects(2);
    const huge = listingXml(objs) + ' '.repeat(4 * 1024 * 1024);
    const s = serve([huge], bodiesOf(objs));
    const err = (await fetchSeries(pinOf(objs), { fetchImpl: s.fetchImpl }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/not the one the catalogue pins/);
    expect(s.calls.filter((c) => !c.url.includes('list-type'))).toHaveLength(0);
  });
});
