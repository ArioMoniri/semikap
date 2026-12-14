/**
 * The maintainer script that pins the catalogue datasets' IDC series
 * (scripts/pin-idc-series.mjs; #192, S9): it lists a series the way the app
 * does (keys unescaped as the app unescapes them), follows no redirect, and in
 * check mode compares the listing only: an object uploaded in parts is
 * downloaded (to hash it) with --write alone.
 *
 * The bytes served are slices of a real example image (examples/real/chest_ct.nii.gz).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listingDigest } from '../src/lib/catalogue/idc-files';
import { pinSeries, seriesDiffers } from '../scripts/pin-idc-series.mjs';

const real = new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz'));
const UUID = '0f198f98-6b02-4639-932c-1660791a1891';
const md5 = (b: Uint8Array) => createHash('md5').update(b).digest('hex');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// One plain object, one uploaded in parts, and a name with an XML entity in it.
const objs = [
  { name: 'a&b.dcm', bytes: real.subarray(0, 4000), etag: md5(real.subarray(0, 4000)) },
  { name: 'c.dcm', bytes: real.subarray(4000, 9000), etag: `${'e'.repeat(32)}-2` },
];
const xml =
  '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>' +
  `<Contents><Key>${UUID}/</Key><ETag>&quot;d41d8cd98f00b204e9800998ecf8427e&quot;</ETag><Size>0</Size></Contents>` +
  objs.map((o) => `<Contents><Key>${UUID}/${o.name.replace(/&/g, '&amp;')}</Key><ETag>&quot;${o.etag}&quot;</ETag><Size>${o.bytes.length}</Size></Contents>`).join('') +
  '</ListBucketResult>';

function server() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('list-type=2')) return new Response(xml, { status: 200 });
    const o = objs.find((x) => url.endsWith(`/${encodeURIComponent(x.name)}`));
    return o ? new Response(o.bytes, { status: 200 }) : new Response('', { status: 404 });
  };
  return { calls, fetchImpl };
}

describe('pin-idc-series', () => {
  it('pins a series with --write: names unescaped as the app reads them, the multipart object hashed', async () => {
    const s = server();
    const pin = await pinSeries(UUID, { fetchImpl: s.fetchImpl, hashMultipart: true });
    expect(pin.files).toBe(2);
    expect(pin.bytes).toBe(9000);
    // The app's own digest of the same listing.
    expect(pin.listing).toBe(await listingDigest(objs.map((o) => ({ name: o.name, size: o.bytes.length, etag: o.etag }))));
    expect(pin.sha256).toEqual({ 'c.dcm': sha(objs[1]!.bytes) });
    for (const c of s.calls) {
      expect(c.init.credentials).toBe('omit');
      expect(c.init.redirect).toBe('error');
    }
  });

  it('checks a series against its pin from the listing alone, downloading nothing', async () => {
    const s = server();
    const pinned = await pinSeries(UUID, { fetchImpl: server().fetchImpl, hashMultipart: true });
    const got = await pinSeries(UUID, { fetchImpl: s.fetchImpl, hashMultipart: false });
    expect(s.calls.every((c) => c.url.includes('list-type=2'))).toBe(true);
    expect(seriesDiffers(got, pinned)).toBe(false);
    // A multipart object that is not pinned, or another listing, differs.
    expect(seriesDiffers(got, { ...pinned, sha256: {} })).toBe(true);
    expect(seriesDiffers(got, { ...pinned, listing: '0'.repeat(64) })).toBe(true);
    for (const c of s.calls) expect(c.init.redirect).toBe('error');
  });
});
