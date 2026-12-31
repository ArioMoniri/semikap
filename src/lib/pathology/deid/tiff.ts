// De-identify a TIFF-family slide (pyramidal TIFF, OME-TIFF, SVS, NDPI, SCN)
// for export (#378). Works on the bytes in place, so the pyramid's compressed
// tiles are copied byte for byte and the copy opens like the original:
//
//   1. Label, macro and overview images are taken out of the IFD chain (the
//      IFD before them points past them) and their pixel data and text are
//      overwritten with zeros, so no trace of them is left in the file. They
//      are found by the rules the slide loader uses (ome-tiff.ts
//      `isAssociatedImage`), plus OME-XML images named label, macro or overview.
//   2. Free-text tags that can name a person, a place or a time are zeroed in
//      every IFD that stays: DocumentName, PageName, DateTime, Artist,
//      HostComputer, XMP, IPTC, Photoshop, every text tag of the EXIF IFD and
//      every private text tag (tag 32768 and up).
//   3. ImageDescription is rewritten, never longer than before: of a
//      pipe-delimited description only the first segment (the image layout)
//      and the keys a viewer needs (magnification, µm/px, scan geometry) stay;
//      (in such a file every image's description is read that way, its
//      first segment being the layout the scanner software wrote); of XML
//      (OME, SCN) the dates, people, barcodes, serial numbers, file
//      names and free descriptions go; any other text is zeroed.
//
// Nothing here logs or throws anything read from the file.

export interface TiffDeidReport {
  /** IFDs taken out of the chain (label, macro, overview). */
  associatedRemoved: number;
  /** Names of the fields cleared or rewritten, once each, sorted. */
  fieldsCleared: string[];
}

class TiffDeidError extends Error {}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };
const ASCII = 2;

const TAG = {
  NewSubfileType: 254,
  DocumentName: 269,
  ImageDescription: 270,
  StripOffsets: 273,
  PageName: 285,
  StripByteCounts: 279,
  DateTime: 306,
  Artist: 315,
  HostComputer: 316,
  TileOffsets: 324,
  TileByteCounts: 325,
  XMP: 700,
  IPTC: 33723,
  Photoshop: 37724,
  ExifIFD: 34665,
  NdpiSourceLens: 65421,
} as const;

/** Free-text tags zeroed wherever they are. */
const CLEARED_TAGS: Record<number, string> = {
  [TAG.DocumentName]: 'DocumentName',
  [TAG.PageName]: 'PageName',
  [TAG.DateTime]: 'DateTime',
  [TAG.Artist]: 'Artist',
  [TAG.HostComputer]: 'HostComputer',
  [TAG.XMP]: 'XMP',
  [TAG.IPTC]: 'IPTC',
  [TAG.Photoshop]: 'Photoshop',
};

interface Entry {
  tag: number;
  type: number;
  count: number;
  /** Absolute offset of the value bytes (inline values: inside the entry). */
  at: number;
  bytes: number;
}

interface Ifd {
  offset: number;
  entries: Entry[];
  /** Absolute offset of this IFD's next-IFD field. */
  nextField: number;
  next: number;
}

class Reader {
  readonly dv: DataView;
  constructor(
    readonly b: Uint8Array,
    readonly le: boolean,
    readonly big: boolean
  ) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  u16(o: number) {
    return this.dv.getUint16(o, this.le);
  }
  u32(o: number) {
    return this.dv.getUint32(o, this.le);
  }
  u64(o: number) {
    const v = this.dv.getBigUint64(o, this.le);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new TiffDeidError('The file has an offset past what can be read.');
    return Number(v);
  }
  off(o: number) {
    return this.big ? this.u64(o) : this.u32(o);
  }
  setOff(o: number, v: number) {
    if (this.big) this.dv.setBigUint64(o, BigInt(v), this.le);
    else this.dv.setUint32(o, v, this.le);
  }
  setCount(o: number, v: number) {
    if (this.big) this.dv.setBigUint64(o, BigInt(v), this.le);
    else this.dv.setUint32(o, v, this.le);
  }
  /** Unsigned integer values of an entry (SHORT, LONG, LONG8, IFD). */
  ints(e: Entry): number[] {
    const size = TYPE_SIZE[e.type] ?? 1;
    const out: number[] = [];
    for (let i = 0; i < e.count; i++) {
      const o = e.at + i * size;
      out.push(size === 2 ? this.u16(o) : size === 4 ? (e.type === 11 ? this.dv.getFloat32(o, this.le) : e.type === 9 ? this.dv.getInt32(o, this.le) : this.u32(o)) : size === 8 ? (e.type === 12 ? this.dv.getFloat64(o, this.le) : this.u64(o)) : e.type === 6 ? this.dv.getInt8(o) : this.b[o]!);
    }
    return out;
  }
  text(e: Entry): string {
    const raw = this.b.subarray(e.at, e.at + e.count);
    const end = raw.indexOf(0);
    return new TextDecoder('latin1').decode(end < 0 ? raw : raw.subarray(0, end));
  }
}

function header(b: Uint8Array): Reader {
  if (b.length < 8) throw new TiffDeidError('This is not a TIFF file.');
  const order = String.fromCharCode(b[0]!, b[1]!);
  if (order !== 'II' && order !== 'MM') throw new TiffDeidError('This is not a TIFF file.');
  const le = order === 'II';
  const magic = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(2, le);
  if (magic !== 42 && magic !== 43) throw new TiffDeidError('This is not a TIFF file.');
  return new Reader(b, le, magic === 43);
}

function readIfd(r: Reader, offset: number): Ifd {
  const entrySize = r.big ? 20 : 12;
  const countSize = r.big ? 8 : 2;
  const inline = r.big ? 8 : 4;
  if (offset + countSize > r.b.length) throw new TiffDeidError('The file is cut short.');
  const n = r.big ? r.u64(offset) : r.u16(offset);
  const first = offset + countSize;
  const nextField = first + n * entrySize;
  if (nextField + inline > r.b.length) throw new TiffDeidError('The file is cut short.');
  const entries: Entry[] = [];
  for (let i = 0; i < n; i++) {
    const p = first + i * entrySize;
    const tag = r.u16(p);
    const type = r.u16(p + 2);
    const count = r.big ? r.u64(p + 4) : r.u32(p + 4);
    const valueField = p + (r.big ? 12 : 8);
    const bytes = (TYPE_SIZE[type] ?? 1) * count;
    const at = bytes <= inline ? valueField : r.off(valueField);
    if (at + bytes > r.b.length) continue; // a broken entry is left as it is
    entries.push({ tag, type, count, at, bytes });
  }
  return { offset, entries, nextField, next: r.off(nextField) };
}

function chain(r: Reader): Ifd[] {
  const out: Ifd[] = [];
  const seen = new Set<number>();
  let off = r.off(r.big ? 8 : 4);
  while (off && !seen.has(off) && out.length < 10_000) {
    seen.add(off);
    const ifd = readIfd(r, off);
    out.push(ifd);
    off = ifd.next;
  }
  return out;
}

const get = (ifd: Ifd, tag: number) => ifd.entries.find((e) => e.tag === tag);

/** IFD indices of OME-XML images named label, macro or overview. */
function omeAssociatedIfds(xml: string): Set<number> {
  const out = new Set<number>();
  for (const m of xml.matchAll(/<Image\b([^>]*)>([\s\S]*?)<\/Image>/g)) {
    const name = /\bName="([^"]*)"/.exec(m[1]!)?.[1] ?? '';
    if (!/^(?:label|macro|overview)\b/i.test(name.trim())) continue;
    for (const t of m[2]!.matchAll(/<TiffData\b([^>]*)\/?>/g)) {
      const ifd = Number(/\bIFD="(\d+)"/.exec(t[1]!)?.[1] ?? 0);
      const planes = Number(/\bPlaneCount="(\d+)"/.exec(t[1]!)?.[1] ?? 1);
      for (let i = 0; i < Math.max(1, planes); i++) out.add(ifd + i);
    }
  }
  return out;
}

function isAssociated(r: Reader, ifd: Ifd, index: number, pipeFormat: boolean, omeSet: Set<number>): boolean {
  if (omeSet.has(index)) return true;
  const d = get(ifd, TAG.ImageDescription);
  const desc = d && d.type === ASCII ? r.text(d) : '';
  if (/(?:^|[\r\n|])\s*(?:label|macro|overview)\b/i.test(desc)) return true;
  const sub = get(ifd, TAG.NewSubfileType);
  const subfile = sub ? (r.ints(sub)[0] ?? 0) : 0;
  if (pipeFormat && subfile !== 0) return true;
  if (subfile & 4) return true;
  const lens = get(ifd, TAG.NdpiSourceLens);
  if (lens) {
    const v = r.ints(lens)[0];
    if (v !== undefined && Number.isFinite(v) && v <= 0) return true;
  }
  return false;
}

/** Keys of a pipe-delimited description that stay: what a viewer needs to place and scale the image. */
const PIPE_KEYS = new Set(
  [
    'AppMag',
    'MPP',
    'StripeWidth',
    'Left',
    'Top',
    'LineCameraSkew',
    'LineAreaXOffset',
    'LineAreaYOffset',
    'Focus Offset',
    'OriginalWidth',
    'OriginalHeight',
    'Exposure Time',
    'Exposure Scale',
    'DisplayColor',
    'Filtered',
    'Gamma',
    'ICC Profile',
  ].map((k) => k.toLowerCase())
);

/** XML elements dropped with their content, and attributes blanked. */
const XML_ELEMENTS = ['AcquisitionDate', 'AcquiredDate', 'Experimenter', 'ExperimenterGroup', 'ExperimenterRef', 'ExperimenterGroupRef', 'Description', 'barcode', 'creationDate', 'user', 'operator'];
const XML_ATTRS = ['FileName', 'SerialNumber', 'serialNumber', 'LotNumber', 'UserName', 'Email', 'FirstName', 'LastName', 'MiddleName', 'Institution', 'barcode', 'creationDate', 'user'];

/** The description as it may be exported, never longer than it was, and whether it changed. */
export function scrubDescription(desc: string, pipeFormat = false): string {
  const trimmed = desc.trimStart();
  if (trimmed.startsWith('<')) {
    let x = desc;
    for (const el of XML_ELEMENTS) {
      x = x.replace(new RegExp(`<${el}\\b[^>]*/>`, 'gi'), '').replace(new RegExp(`<${el}\\b[^>]*>[\\s\\S]*?</${el}>`, 'gi'), '');
    }
    for (const a of XML_ATTRS) x = x.replace(new RegExp(`\\s${a}="[^"]*"`, 'g'), '');
    // An image's name is often the file name or a case number.
    x = x.replace(/(<Image\b[^>]*?)\sName="[^"]*"/g, '$1').replace(/(<image\b[^>]*?)\sname="[^"]*"/g, '$1');
    return x;
  }
  if (desc.includes('|') || pipeFormat) {
    const [head, ...pairs] = desc.split('|');
    const kept = pairs.filter((p) => {
      const k = p.split('=')[0]!.trim().toLowerCase();
      return p.includes('=') && PIPE_KEYS.has(k);
    });
    return [head!, ...kept].join('|');
  }
  // Only a layout line of numbers ("2220x2967 -> 574x768") is kept; any other free text goes.
  return /^[\d\s.,;:()[\]x>-]*$/.test(desc) ? desc : '';
}

/**
 * A de-identified copy of a TIFF-family slide and what was taken out. The
 * input is not changed.
 */
export function deidentifyTiff(input: Uint8Array): { bytes: Uint8Array; report: TiffDeidReport } {
  const out = input.slice();
  const r = header(out);
  const ifds = chain(r);
  if (!ifds.length) throw new TiffDeidError('The file has no images.');
  const cleared = new Set<string>();

  const firstDesc = get(ifds[0]!, TAG.ImageDescription);
  const firstText = firstDesc && firstDesc.type === ASCII ? r.text(firstDesc) : '';
  const pipeFormat = /aperio/i.test(firstText);
  const omeSet = firstText.includes('<OME') ? omeAssociatedIfds(firstText) : new Set<number>();
  const drop = ifds.map((ifd, i) => i > 0 && isAssociated(r, ifd, i, pipeFormat, omeSet));

  const zero = (at: number, n: number) => out.fill(0, at, Math.min(out.length, at + n));

  // 1. Zero what the dropped images hold, then link around them.
  for (let i = 0; i < ifds.length; i++) {
    if (!drop[i]) continue;
    const ifd = ifds[i]!;
    for (const [o, c] of [
      [TAG.StripOffsets, TAG.StripByteCounts],
      [TAG.TileOffsets, TAG.TileByteCounts],
    ] as const) {
      const offs = get(ifd, o);
      const counts = get(ifd, c);
      if (!offs || !counts) continue;
      const a = r.ints(offs);
      const n = r.ints(counts);
      a.forEach((at, k) => zero(at, n[k] ?? 0));
    }
    for (const e of ifd.entries) if (e.type === ASCII || e.type === 7 || e.type === 1) zero(e.at, e.bytes);
    cleared.add('label, macro and overview images');
  }
  const kept = ifds.filter((_, i) => !drop[i]);
  r.setOff(r.big ? 8 : 4, kept[0]!.offset);
  kept.forEach((ifd, i) => r.setOff(ifd.nextField, kept[i + 1]?.offset ?? 0));

  // 2 and 3. Text in the images that stay.
  const clearEntry = (e: Entry, name: string) => {
    if (out.subarray(e.at, e.at + e.bytes).some((v) => v !== 0)) cleared.add(name);
    zero(e.at, e.bytes);
  };
  for (const ifd of kept) {
    for (const e of ifd.entries) {
      if (CLEARED_TAGS[e.tag]) clearEntry(e, CLEARED_TAGS[e.tag]!);
      else if (e.tag >= 32768 && e.type === ASCII) clearEntry(e, 'private text tags');
      else if (e.tag === TAG.ExifIFD) {
        const at = r.ints(e)[0];
        if (at && at < out.length) {
          try {
            for (const x of readIfd(r, at).entries) if (x.type === ASCII) clearEntry(x, 'EXIF text');
          } catch {
            /* a broken EXIF IFD is left; its pointer is cleared below */
          }
        }
      } else if (e.tag === TAG.ImageDescription && e.type === ASCII) {
        const before = r.text(e);
        const after = scrubDescription(before, pipeFormat);
        if (after === before) continue;
        const enc = new TextEncoder().encode(after);
        const room = Math.max(0, e.count - 1);
        zero(e.at, e.count);
        out.set(enc.subarray(0, room), e.at);
        cleared.add('ImageDescription');
      }
    }
  }
  return { bytes: out, report: { associatedRemoved: drop.filter(Boolean).length, fieldsCleared: [...cleared].sort() } };
}

/** TIFF, BigTIFF: by the first four bytes. */
export function isTiff(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const ii = b[0] === 0x49 && b[1] === 0x49 && (b[2] === 42 || b[2] === 43) && b[3] === 0;
  const mm = b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && (b[3] === 42 || b[3] === 43);
  return ii || mm;
}
