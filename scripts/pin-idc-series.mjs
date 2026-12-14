#!/usr/bin/env node
/**
 * Pins of the catalogue datasets' IDC series (src/lib/catalogue/idc-pins.json).
 *
 * Run by hand: `node scripts/pin-idc-series.mjs [--write]`. For every
 * series in the pins file it lists the series on the NCI Imaging Data Commons
 * open-data bucket (S3 ListObjectsV2, no credentials) and computes what the app
 * checks before it keeps a file (src/lib/catalogue/idc-files.ts):
 *   - files: the number of objects;
 *   - bytes: their total size;
 *   - listing: SHA-256 of the sorted lines "<object name>\t<size>\t<md5>\n",
 *     md5 being the bucket's own checksum of each object (its ETag);
 *   - sha256: for an object uploaded in parts, whose ETag is not its MD5, the
 *     SHA-256 of the object itself (downloaded once here to compute it).
 * A folder marker (the bare prefix, no bytes) is not a file and is left out.
 * Without --write it only says whether the bucket still matches the pins.
 * It reads only the listing, never an image, and sends nothing else.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const BUCKET = 'https://idc-open-data.s3.amazonaws.com';
const FILE = new URL('../src/lib/catalogue/idc-pins.json', import.meta.url);

async function list(uuid) {
  const prefix = `${uuid}/`;
  const lines = [];
  const multipart = [];
  let bytes = 0;
  let token = null;
  for (let page = 0; page < 1000; page++) {
    let q = `${BUCKET}/?list-type=2&prefix=${encodeURIComponent(prefix)}`;
    if (token) q += `&continuation-token=${encodeURIComponent(token)}`;
    const res = await fetch(q, { credentials: 'omit' });
    if (!res.ok) throw new Error(`listing failed (HTTP ${res.status})`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = /<Key>([\s\S]*?)<\/Key>/.exec(m[1])[1];
      const size = Number(/<Size>(\d+)<\/Size>/.exec(m[1])[1]);
      const etag = /<ETag>(?:&quot;|")?([0-9a-f]{32}(?:-\d+)?)(?:&quot;|")?<\/ETag>/.exec(m[1])?.[1];
      if (!etag) throw new Error('an object has no checksum');
      if (!key.startsWith(prefix) || key === prefix) continue;
      const name = key.slice(prefix.length);
      lines.push(`${name}\t${size}\t${etag}\n`);
      bytes += size;
      if (etag.includes('-')) multipart.push({ key, name, size });
    }
    if (!/<IsTruncated>true<\/IsTruncated>/.test(xml)) break;
    token = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null;
    if (!token) break;
  }
  lines.sort();
  const out = { files: lines.length, bytes, listing: createHash('sha256').update(lines.join('')).digest('hex') };
  if (multipart.length) {
    out.sha256 = {};
    for (const o of multipart.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const res = await fetch(`${BUCKET}/${o.key}`, { credentials: 'omit' });
      if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length !== o.size) throw new Error('download is not the listed size');
      out.sha256[o.name] = createHash('sha256').update(buf).digest('hex');
    }
  }
  return out;
}

const write = process.argv.includes('--write');
const pins = JSON.parse(readFileSync(FILE, 'utf8'));
let changed = 0;
for (const ds of pins.datasets) {
  for (const [i, c] of ds.cases.entries()) {
    for (const part of ['ct', 'seg']) {
      const got = await list(c[part].uuid);
      const same =
        got.files === c[part].files && got.bytes === c[part].bytes && got.listing === c[part].listing &&
        JSON.stringify(got.sha256 ?? null) === JSON.stringify(c[part].sha256 ?? null);
      if (!same) {
        changed++;
        console.log(`${ds.id} case ${i + 1} ${part}: ${write ? 'pinned' : 'differs from the pin'}`);
        if (write) c[part] = { uuid: c[part].uuid, ...got };
      }
    }
  }
}
if (write) writeFileSync(FILE, `${JSON.stringify(pins, null, 1)}\n`);
console.log(changed ? `${changed} series ${write ? 'pinned' : 'differ'}.` : 'Every series matches its pin.');
process.exitCode = !write && changed ? 1 : 0;
