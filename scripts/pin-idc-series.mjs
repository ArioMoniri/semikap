#!/usr/bin/env node
/**
 * Pins of the catalogue datasets' IDC series (src/lib/catalogue/idc-pins.json).
 *
 * Run by hand: `node scripts/pin-idc-series.mjs [--write]`. For every
 * series in the pins file it lists the series on the NCI Imaging Data Commons
 * open-data bucket (S3 ListObjectsV2, no credentials, no redirects) and
 * computes what the app checks before it keeps a file
 * (src/lib/catalogue/idc-files.ts, whose listing parse this mirrors: keys and
 * checksums unescaped the same way, the folder marker left out):
 *   - files: the number of objects;
 *   - bytes: their total size;
 *   - listing: SHA-256 of the sorted lines "<object name>\t<size>\t<etag>\n",
 *     the etag being the bucket's own checksum of each object (its MD5, or
 *     "<md5 of parts>-<n>" for an object uploaded in parts);
 *   - sha256: for an object uploaded in parts, the SHA-256 of the object
 *     itself. With --write only, each such object is downloaded once to
 *     compute it.
 * Without --write it only says whether the bucket still matches the pins, from
 * the listings alone: the listing digest covers each object's name, size and
 * etag, so an unchanged multipart object needs no download. It sends nothing.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BUCKET = 'https://idc-open-data.s3.amazonaws.com';
const FILE = new URL('../src/lib/catalogue/idc-pins.json', import.meta.url);

/** As src/lib/catalogue/idc-files.ts unescapes them. */
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const get = (fetchImpl, url) => fetchImpl(url, { credentials: 'omit', redirect: 'error' });

/**
 * The pin of one series: files, bytes and listing digest from its listing.
 * With `hashMultipart`, the SHA-256 of each object uploaded in parts; without,
 * only their names (`multipart`), to compare with a pin.
 */
export async function pinSeries(uuid, { fetchImpl = fetch, hashMultipart = false } = {}) {
  const prefix = `${uuid}/`;
  const lines = [];
  const multipart = [];
  let bytes = 0;
  let token = null;
  for (let page = 0; page < 1000; page++) {
    let q = `${BUCKET}/?list-type=2&prefix=${encodeURIComponent(prefix)}`;
    if (token) q += `&continuation-token=${encodeURIComponent(token)}`;
    const res = await get(fetchImpl, q);
    if (!res.ok) throw new Error(`listing failed (HTTP ${res.status})`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = unescapeXml(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])[1]);
      const size = Number(/<Size>(\d+)<\/Size>/.exec(m[1])[1]);
      const etag = unescapeXml(/<ETag>([\s\S]*?)<\/ETag>/.exec(m[1])?.[1] ?? '').replace(/"/g, '');
      if (!/^[0-9a-f]{32}(-\d+)?$/.test(etag)) throw new Error('an object has no checksum');
      if (!key.startsWith(prefix) || key === prefix) continue;
      const name = key.slice(prefix.length);
      lines.push(`${name}\t${size}\t${etag}\n`);
      bytes += size;
      if (etag.includes('-')) multipart.push({ name, size });
    }
    if (!/<IsTruncated>true<\/IsTruncated>/.test(xml)) break;
    const next = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1];
    token = next === undefined ? null : unescapeXml(next);
    if (!token) break;
  }
  lines.sort();
  const out = { files: lines.length, bytes, listing: createHash('sha256').update(lines.join('')).digest('hex') };
  multipart.sort((a, b) => (a.name < b.name ? -1 : 1));
  if (!multipart.length) return out;
  if (!hashMultipart) return { ...out, multipart: multipart.map((o) => o.name) };
  out.sha256 = {};
  for (const o of multipart) {
    const res = await get(fetchImpl, `${BUCKET}/${encodeURIComponent(uuid)}/${encodeURIComponent(o.name)}`);
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length !== o.size) throw new Error('download is not the listed size');
    out.sha256[o.name] = createHash('sha256').update(buf).digest('hex');
  }
  return out;
}

/** Whether a series as listed (or pinned again) is not its pin. */
export function seriesDiffers(got, pin) {
  if (got.files !== pin.files || got.bytes !== pin.bytes || got.listing !== pin.listing) return true;
  if (got.sha256 || !got.multipart) return JSON.stringify(got.sha256 ?? null) !== JSON.stringify(pin.sha256 ?? null);
  // From the listing alone: the same objects are uploaded in parts, each with a pinned SHA-256.
  return JSON.stringify(got.multipart) !== JSON.stringify(Object.keys(pin.sha256 ?? {}).sort());
}

async function main() {
  const write = process.argv.includes('--write');
  const pins = JSON.parse(readFileSync(FILE, 'utf8'));
  let changed = 0;
  for (const ds of pins.datasets) {
    for (const [i, c] of ds.cases.entries()) {
      for (const part of ['ct', 'seg']) {
        const got = await pinSeries(c[part].uuid, { hashMultipart: write });
        if (!seriesDiffers(got, c[part])) continue;
        changed++;
        console.log(`${ds.id} case ${i + 1} ${part}: ${write ? 'pinned' : 'differs from the pin'}`);
        if (write) c[part] = { uuid: c[part].uuid, ...got };
      }
    }
  }
  if (write) writeFileSync(FILE, `${JSON.stringify(pins, null, 1)}\n`);
  console.log(changed ? `${changed} series ${write ? 'pinned' : 'differ'}.` : 'Every series matches its pin.');
  process.exitCode = !write && changed ? 1 : 0;
}

// Run as a script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
