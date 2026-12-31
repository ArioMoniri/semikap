// Two transfer syntaxes change how the whole data set is stored, not only
// the pixel data: Deflated Explicit VR Little Endian (the data set after the
// file meta group is deflated) and Explicit VR Big Endian (every number is
// big-endian). Both are turned here into the Explicit VR Little Endian file
// they encode, so the header reader and the frame index see the layout they
// know. The copy replaces the file in memory for as long as the slide is
// open; nothing is written anywhere.

export const DEFLATED_LE = '1.2.840.10008.1.2.1.99';
export const EXPLICIT_BE = '1.2.840.10008.1.2.2';
const EXPLICIT_LE = '1.2.840.10008.1.2.1';

/** VRs with a 4-byte length after two reserved bytes (explicit VR). */
const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV']);
/** Bytes per number of the VRs whose values are numbers. */
const SWAP: Record<string, number> = {
  US: 2,
  SS: 2,
  OW: 2,
  AT: 2,
  UL: 4,
  SL: 4,
  FL: 4,
  OL: 4,
  OF: 4,
  FD: 8,
  OD: 8,
  SV: 8,
  UV: 8,
  OV: 8,
};
const UNDEFINED = 0xffffffff;

/** The offset after the file meta group (group 0002, always explicit VR LE). */
function metaEnd(b: Uint8Array): number {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 132;
  while (p + 8 <= b.length && dv.getUint16(p, true) === 0x0002) {
    const vr = String.fromCharCode(b[p + 4]!, b[p + 5]!);
    if (LONG_VR.has(vr)) p += 12 + dv.getUint32(p + 8, true);
    else p += 8 + dv.getUint16(p + 6, true);
  }
  if (p > b.length) throw new Error('the file ends inside its file meta group');
  return p;
}

/** The preamble and file meta group with TransferSyntaxUID set to `ts` and
 *  the group length worked out again. */
function metaWith(b: Uint8Array, end: number, ts: string): Uint8Array {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [b.subarray(0, 132)];
  let p = 132;
  let lengthAt = -1;
  let size = 0;
  while (p < end) {
    const elem = dv.getUint16(p + 2, true);
    const vr = String.fromCharCode(b[p + 4]!, b[p + 5]!);
    const long = LONG_VR.has(vr);
    const head = long ? 12 : 8;
    const len = long ? dv.getUint32(p + 8, true) : dv.getUint16(p + 6, true);
    let el = b.subarray(p, p + head + len);
    if (elem === 0x0010) {
      const v = new TextEncoder().encode(ts.length % 2 ? `${ts}\0` : ts);
      el = new Uint8Array(8 + v.length);
      el.set(b.subarray(p, p + 6));
      new DataView(el.buffer).setUint16(6, v.length, true);
      el.set(v, 8);
    }
    if (elem === 0x0000) lengthAt = parts.length;
    else size += el.length;
    parts.push(el.slice());
    p += head + len;
  }
  if (lengthAt > 0) new DataView(parts[lengthAt]!.buffer).setUint32(8, size, true);
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

/** Inflate raw deflate data (RFC 1951) with the platform's decompressor. */
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('this browser cannot inflate a deflated data set');
  }
  const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Big-endian data set to little-endian, in a copy: the tags, lengths and
 *  numeric values of every element, inside sequences too. */
function swapDataSet(src: Uint8Array, start: number): Uint8Array {
  const out = src.slice();
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const w = new DataView(out.buffer);
  const flip = (p: number, width: number, n: number) => {
    for (let q = p; q + width <= p + n; q += width) {
      for (let k = 0; k < width; k++) out[q + k] = src[q + width - 1 - k]!;
    }
  };
  const need = (p: number, n: number) => {
    if (p + n > src.length) throw new Error('the big-endian data set ends inside an element');
  };
  /** Swap the elements from p up to `end`, or up to an item or sequence
   *  delimiter when `end` is undefined. Returns where it stopped. */
  const elements = (p: number, end: number | null): number => {
    while (end === null ? p + 8 <= src.length : p < end) {
      need(p, 8);
      const group = dv.getUint16(p, false);
      const elem = dv.getUint16(p + 2, false);
      w.setUint16(p, group, true);
      w.setUint16(p + 2, elem, true);
      if (group === 0xfffe) {
        const len = dv.getUint32(p + 4, false);
        w.setUint32(p + 4, len, true);
        p += 8;
        if (elem === 0xe00d || elem === 0xe0dd) return p; // item / sequence delimiter
        if (elem === 0xe000) p = len === UNDEFINED ? elements(p, null) : elements(p, p + len);
        continue;
      }
      const vr = String.fromCharCode(src[p + 4]!, src[p + 5]!);
      let len: number;
      let head: number;
      if (LONG_VR.has(vr)) {
        need(p, 12);
        len = dv.getUint32(p + 8, false);
        w.setUint32(p + 8, len, true);
        head = 12;
      } else {
        len = dv.getUint16(p + 6, false);
        w.setUint16(p + 6, len, true);
        head = 8;
      }
      p += head;
      if (vr === 'SQ') {
        p = len === UNDEFINED ? items(p) : (items(p, p + len), p + len);
        continue;
      }
      if (len === UNDEFINED) throw new Error('a big-endian element other than a sequence has no length');
      need(p, len);
      const width = SWAP[vr];
      if (width) flip(p, width, len);
      p += len;
    }
    return p;
  };
  const items = (p: number, end?: number): number => {
    while (end === undefined || p < end) {
      need(p, 8);
      const group = dv.getUint16(p, false);
      const elem = dv.getUint16(p + 2, false);
      const len = dv.getUint32(p + 4, false);
      w.setUint16(p, group, true);
      w.setUint16(p + 2, elem, true);
      w.setUint32(p + 4, len, true);
      p += 8;
      if (group !== 0xfffe) throw new Error('a big-endian sequence holds something that is not an item');
      if (elem === 0xe0dd) return p;
      p = len === UNDEFINED ? elements(p, null) : elements(p, p + len);
    }
    return p;
  };
  elements(start, src.length);
  return out;
}

/** The file as Explicit VR Little Endian, when it is deflated or big-endian;
 *  otherwise the file itself. */
export async function asExplicitLittleEndian(bytes: Uint8Array, transferSyntax: string): Promise<Uint8Array> {
  if (transferSyntax !== DEFLATED_LE && transferSyntax !== EXPLICIT_BE) return bytes;
  const end = metaEnd(bytes);
  const meta = metaWith(bytes, end, EXPLICIT_LE);
  let body: Uint8Array;
  if (transferSyntax === DEFLATED_LE) {
    try {
      body = await inflateRaw(bytes.subarray(end));
    } catch (e) {
      throw new Error(`its deflated data set could not be inflated (${(e as Error).message})`);
    }
  } else {
    body = swapDataSet(bytes, end).subarray(end);
  }
  const out = new Uint8Array(meta.length + body.length);
  out.set(meta);
  out.set(body, meta.length);
  return out;
}
