// De-identify the instances of a DICOM whole-slide image for export (#378).
//
// A small writer of its own, not a parse and re-encode: each attribute is
// either copied byte for byte, emptied, replaced or dropped, so the pixel
// data (often hundreds of megabytes of encapsulated frames) is copied as it
// is and the copy decodes exactly like the original.
//
//   - LABEL and OVERVIEW instances (Image Type value 3) are not exported: a
//     label image shows what is written on the slide.
//   - Names (every PN), dates and times (every DA, TM, DT), patient, study and
//     request identifiers are emptied; the container and specimen identifiers
//     become the slide's neutral name; free-text descriptions, institution,
//     station, device serial number, label text and barcode, the clinical
//     trial attributes and every private attribute are dropped. Nested
//     sequences are walked with the same rules.
//   - Instance, series, study, frame of reference, pyramid and specimen UIDs
//     are replaced by `2.25` UIDs derived from the original with a random key
//     made per export, so the instances of one export still refer to each
//     other and nothing links them back to the source.
//   - Patient Identity Removed (0012,0062) is set to YES and De-identification
//     Method (0012,0063) says what was done.
//
// Explicit and implicit VR little endian. Nothing read from a header is
// logged or put in an error.

import { md5Hex } from '../../crypto/md5';

class DicomDeidError extends Error {}

export interface DicomDeidOptions {
  /** Written in place of the container and specimen identifiers: the slide's neutral name. */
  neutralName: string;
  /** Key for the UID map; one per export so the instances of one slide stay linked. */
  uidKey: string;
}

export interface DicomDeidResult {
  /** Null when the instance is a label or overview image, which is not exported. */
  bytes: Uint8Array | null;
  imageType: string | null;
}

const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const IMPLICIT_LE = '1.2.840.10008.1.2';
const DEFLATED = '1.2.840.10008.1.2.1.99';
const BIG_ENDIAN = '1.2.840.10008.1.2.2';

const t = (g: number, e: number) => ((g << 16) | e) >>> 0;
const ITEM = t(0xfffe, 0xe000);
const ITEM_END = t(0xfffe, 0xe00d);
const SEQ_END = t(0xfffe, 0xe0dd);
const UNDEFINED = 0xffffffff;

/** Emptied (kept, zero length): type 2 attributes of the patient and study. */
const EMPTY = new Set([
  t(0x0010, 0x0010), // Patient's Name
  t(0x0010, 0x0020), // Patient ID
  t(0x0010, 0x0030), // Patient's Birth Date
  t(0x0010, 0x0040), // Patient's Sex
  t(0x0008, 0x0050), // Accession Number
  t(0x0020, 0x0010), // Study ID
  t(0x0008, 0x0090), // Referring Physician's Name
  t(0x0008, 0x0020), // Study Date
  t(0x0008, 0x0030), // Study Time
  t(0x0008, 0x0021), // Series Date
  t(0x0008, 0x0022), // Acquisition Date
  t(0x0008, 0x0023), // Content Date
  t(0x0008, 0x0031), // Series Time
  t(0x0008, 0x0032), // Acquisition Time
  t(0x0008, 0x0033), // Content Time
  t(0x0008, 0x002a), // Acquisition DateTime
  t(0x0008, 0x0012), // Instance Creation Date
  t(0x0008, 0x0013), // Instance Creation Time
]);

/** Dropped. */
const REMOVE = new Set([
  t(0x0002, 0x0016), // Source Application Entity Title
  t(0x0008, 0x0080), // Institution Name
  t(0x0008, 0x0081), // Institution Address
  t(0x0008, 0x0092), // Referring Physician's Address
  t(0x0008, 0x0094), // Referring Physician's Telephone Numbers
  t(0x0008, 0x1010), // Station Name
  t(0x0008, 0x1030), // Study Description
  t(0x0008, 0x103e), // Series Description
  t(0x0008, 0x1040), // Institutional Department Name
  t(0x0008, 0x1048), // Physician(s) of Record
  t(0x0008, 0x1050), // Performing Physician's Name
  t(0x0008, 0x1060), // Name of Physician(s) Reading Study
  t(0x0008, 0x1070), // Operators' Name
  t(0x0008, 0x1110), // Referenced Study Sequence
  t(0x0008, 0x1111), // Referenced Performed Procedure Step Sequence
  t(0x0008, 0x4000), // Identifying Comments
  t(0x0010, 0x0021), // Issuer of Patient ID
  t(0x0010, 0x0032), // Patient's Birth Time
  t(0x0010, 0x1000), // Other Patient IDs
  t(0x0010, 0x1001), // Other Patient Names
  t(0x0010, 0x1002), // Other Patient IDs Sequence
  t(0x0010, 0x1005), // Patient's Birth Name
  t(0x0010, 0x1010), // Patient's Age
  t(0x0010, 0x1020), // Patient's Size
  t(0x0010, 0x1030), // Patient's Weight
  t(0x0010, 0x1040), // Patient's Address
  t(0x0010, 0x1060), // Patient's Mother's Birth Name
  t(0x0010, 0x2154), // Patient's Telephone Numbers
  t(0x0010, 0x2160), // Ethnic Group
  t(0x0010, 0x21b0), // Additional Patient History
  t(0x0010, 0x4000), // Patient Comments
  t(0x0018, 0x1000), // Device Serial Number
  t(0x0018, 0x4000), // Acquisition Comments
  t(0x0020, 0x4000), // Image Comments
  t(0x0032, 0x1032), // Requesting Physician
  t(0x0032, 0x1060), // Requested Procedure Description
  t(0x0038, 0x0010), // Admission ID
  t(0x0040, 0x0275), // Request Attributes Sequence
  t(0x0040, 0x0513), // Issuer of the Container Identifier Sequence
  t(0x0040, 0x0515), // Alternate Container Identifier Sequence
  t(0x0040, 0x0562), // Issuer of the Specimen Identifier Sequence
  t(0x0040, 0x0600), // Specimen Short Description
  t(0x0040, 0x0602), // Specimen Detailed Description
  t(0x2200, 0x0002), // Label Text
  t(0x2200, 0x0005), // Barcode Value
]);

/** Replaced with the neutral name. */
const NEUTRAL = new Set([
  t(0x0040, 0x0512), // Container Identifier
  t(0x0040, 0x0551), // Specimen Identifier
]);

/** Replaced with a derived UID. */
const UIDS = new Set([
  t(0x0002, 0x0003), // Media Storage SOP Instance UID
  t(0x0008, 0x0018), // SOP Instance UID
  t(0x0008, 0x0019), // Pyramid UID
  t(0x0008, 0x1155), // Referenced SOP Instance UID
  t(0x0020, 0x000d), // Study Instance UID
  t(0x0020, 0x000e), // Series Instance UID
  t(0x0020, 0x0052), // Frame of Reference UID
  t(0x0020, 0x0200), // Synchronization Frame of Reference UID
  t(0x0040, 0x0554), // Specimen UID
  t(0x0062, 0x0021), // Tracking UID
]);

/** Sequences an implicit VR file can hold with a defined length (it does not say which elements are sequences). */
const IMPLICIT_SQ = new Set([
  t(0x0040, 0x0560), // Specimen Description Sequence
  t(0x0040, 0x0610), // Specimen Preparation Sequence
  t(0x0040, 0x0612), // Specimen Preparation Step Content Item Sequence
  t(0x0048, 0x0105), // Optical Path Sequence
  t(0x5200, 0x9229), // Shared Functional Groups Sequence
  t(0x5200, 0x9230), // Per-frame Functional Groups Sequence
  t(0x0008, 0x1115), // Referenced Series Sequence
  t(0x0008, 0x114a), // Referenced Instance Sequence
  t(0x0008, 0x1140), // Referenced Image Sequence
  ...REMOVE,
]);

const PATIENT_IDENTITY_REMOVED = t(0x0012, 0x0062);
const DEID_METHOD = t(0x0012, 0x0063);
const IMAGE_TYPE = t(0x0008, 0x0008);
const TRANSFER_SYNTAX = t(0x0002, 0x0010);
const PIXEL_DATA = t(0x7fe0, 0x0010);

/** At most 64 characters (LO). */
export const DEID_METHOD_TEXT = 'TAMIAS: label, overview out; names, IDs, dates, UIDs replaced';

const LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT', 'SV', 'UV']);
const DATE_VRS = new Set(['DA', 'TM', 'DT']);

interface El {
  tag: number;
  vr: string | null;
  /** Value start and length (length UNDEFINED for undefined-length elements, whose value runs to `end`). */
  valueAt: number;
  length: number;
  start: number;
  end: number;
}

class Walker {
  readonly dv: DataView;
  constructor(
    readonly b: Uint8Array,
    readonly explicit: boolean
  ) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  tag(o: number) {
    return t(this.dv.getUint16(o, true), this.dv.getUint16(o + 2, true));
  }
  need(o: number) {
    if (o > this.b.length) throw new DicomDeidError('The file is cut short.');
  }
  /** One element at `o`. */
  element(o: number, explicit = this.explicit): El {
    this.need(o + 8);
    const tag = this.tag(o);
    if ((tag >>> 16) === 0xfffe) {
      const length = this.dv.getUint32(o + 4, true);
      const valueAt = o + 8;
      const end = length === UNDEFINED ? this.itemEnd(valueAt) : valueAt + length;
      this.need(end);
      return { tag, vr: null, valueAt, length, start: o, end };
    }
    let vr: string | null = null;
    let length: number;
    let valueAt: number;
    if (explicit) {
      vr = String.fromCharCode(this.b[o + 4]!, this.b[o + 5]!);
      if (LONG_VRS.has(vr)) {
        this.need(o + 12);
        length = this.dv.getUint32(o + 8, true);
        valueAt = o + 12;
      } else {
        length = this.dv.getUint16(o + 6, true);
        valueAt = o + 8;
      }
    } else {
      length = this.dv.getUint32(o + 4, true);
      valueAt = o + 8;
    }
    const end = length === UNDEFINED ? this.undefinedEnd(valueAt) : valueAt + length;
    this.need(end);
    return { tag, vr, valueAt, length, start: o, end };
  }
  /** End of an undefined-length sequence or encapsulated pixel data: past its delimiter. */
  undefinedEnd(o: number): number {
    while (o + 8 <= this.b.length) {
      const el = this.element(o);
      if (el.tag === SEQ_END) return el.end;
      o = el.end;
    }
    throw new DicomDeidError('The file is cut short.');
  }
  /** End of an undefined-length item: past its item delimiter. */
  itemEnd(o: number): number {
    while (o + 8 <= this.b.length) {
      const el = this.element(o);
      if (el.tag === ITEM_END) return el.end;
      o = el.end;
    }
    throw new DicomDeidError('The file is cut short.');
  }
  text(el: El): string {
    if (el.length === UNDEFINED) return '';
    return new TextDecoder('latin1').decode(this.b.subarray(el.valueAt, el.valueAt + el.length)).replace(/[\0 ]+$/, '');
  }
}

class Out {
  private parts: Uint8Array[] = [];
  size = 0;
  push(p: Uint8Array) {
    this.parts.push(p);
    this.size += p.length;
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

function headerBytes(tag: number, vr: string | null, length: number): Uint8Array {
  const long = vr === null || LONG_VRS.has(vr);
  const h = new Uint8Array(vr === null ? 8 : long ? 12 : 8);
  const dv = new DataView(h.buffer);
  dv.setUint16(0, tag >>> 16, true);
  dv.setUint16(2, tag & 0xffff, true);
  if (vr === null) dv.setUint32(4, length, true);
  else {
    h[4] = vr.charCodeAt(0);
    h[5] = vr.charCodeAt(1);
    if (long) dv.setUint32(8, length, true);
    else dv.setUint16(6, length, true);
  }
  return h;
}

/** A text value, padded to even length (UIDs with NUL, other text with a space). */
function valueBytes(text: string, vr: string | null): Uint8Array {
  const enc = new TextEncoder().encode(text);
  if (enc.length % 2 === 0) return enc;
  const out = new Uint8Array(enc.length + 1);
  out.set(enc);
  out[enc.length] = vr === 'UI' ? 0 : 0x20;
  return out;
}

function writeElement(out: Out, tag: number, vr: string | null, value: Uint8Array) {
  out.push(headerBytes(tag, vr, value.length));
  out.push(value);
}

/** `2.25.` and a 128-bit number from the original UID and the export key. */
export function derivedUid(uid: string, key: string): string {
  return `2.25.${BigInt(`0x${md5Hex(new TextEncoder().encode(`${key}|${uid}`))}`).toString(10)}`;
}

interface Ctx {
  w: Walker;
  opts: DicomDeidOptions;
}

/** Copy a run of elements from `o` to `end` with the rules applied. `top`: also add the de-identification attributes. */
function copyDataset(ctx: Ctx, o: number, end: number, out: Out, top: boolean) {
  let added = !top;
  const addOurs = () => {
    if (added) return;
    added = true;
    writeElement(out, PATIENT_IDENTITY_REMOVED, ctx.w.explicit ? 'CS' : null, valueBytes('YES', 'CS'));
    writeElement(out, DEID_METHOD, ctx.w.explicit ? 'LO' : null, valueBytes(DEID_METHOD_TEXT, 'LO'));
  };
  while (o < end) {
    const el = ctx.w.element(o);
    o = el.end;
    if (el.tag === ITEM_END || el.tag === SEQ_END) continue;
    if (el.tag > PATIENT_IDENTITY_REMOVED) addOurs();
    const group = el.tag >>> 16;
    if (group & 1) continue; // private
    if (group === 0x0012) continue; // clinical trial attributes; ours are added above
    if (REMOVE.has(el.tag)) continue;
    if (EMPTY.has(el.tag) || (el.vr !== null && (el.vr === 'PN' || DATE_VRS.has(el.vr)))) {
      writeElement(out, el.tag, el.vr, new Uint8Array(0));
      continue;
    }
    if (NEUTRAL.has(el.tag)) {
      writeElement(out, el.tag, el.vr, valueBytes(ctx.opts.neutralName.slice(0, 64), el.vr));
      continue;
    }
    if (UIDS.has(el.tag)) {
      const uids = ctx.w
        .text(el)
        .split('\\')
        .map((u) => (u ? derivedUid(u, ctx.opts.uidKey) : u));
      writeElement(out, el.tag, el.vr, valueBytes(uids.join('\\'), 'UI'));
      continue;
    }
    const isSeq = el.vr === 'SQ' || (el.vr === null && (el.length === UNDEFINED ? el.tag !== PIXEL_DATA : IMPLICIT_SQ.has(el.tag)));
    if (isSeq) {
      out.push(headerBytes(el.tag, el.vr, UNDEFINED));
      const seqEnd = el.length === UNDEFINED ? el.end : el.valueAt + el.length;
      let p = el.valueAt;
      while (p < seqEnd) {
        const item = ctx.w.element(p);
        p = item.end;
        if (item.tag !== ITEM) continue;
        out.push(headerBytes(ITEM, null, UNDEFINED));
        const itemEnd = item.length === UNDEFINED ? item.end : item.valueAt + item.length;
        copyDataset(ctx, item.valueAt, itemEnd, out, false);
        out.push(headerBytes(ITEM_END, null, 0));
      }
      out.push(headerBytes(SEQ_END, null, 0));
      continue;
    }
    out.push(ctx.w.b.subarray(el.start, el.end));
  }
  addOurs();
}

function preambleEnd(b: Uint8Array): number {
  if (b.length >= 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d) return 132;
  throw new DicomDeidError('This is not a DICOM file.');
}

/** A de-identified copy of one DICOM instance; null bytes for a label or overview image. */
export function deidentifyDicom(input: Uint8Array, opts: DicomDeidOptions): DicomDeidResult {
  const start = preambleEnd(input);
  const meta = new Walker(input, true);
  // File meta information: explicit VR little endian, group 0002.
  let o = start;
  const metaEls: El[] = [];
  while (o + 8 <= input.length && meta.tag(o) >>> 16 === 0x0002) {
    const el = meta.element(o);
    metaEls.push(el);
    o = el.end;
  }
  const tsEl = metaEls.find((e) => e.tag === TRANSFER_SYNTAX);
  const ts = tsEl ? meta.text(tsEl) : EXPLICIT_LE;
  if (ts === DEFLATED || ts === BIG_ENDIAN) throw new DicomDeidError('This transfer syntax cannot be de-identified here.');
  const w = new Walker(input, ts !== IMPLICIT_LE);
  const ctx: Ctx = { w, opts };

  // Image Type: LABEL and OVERVIEW images are left out.
  let imageType: string | null = null;
  for (let p = o; p < input.length; ) {
    const el = w.element(p);
    if (el.tag === IMAGE_TYPE) {
      imageType = w.text(el).split('\\')[2]?.trim().toUpperCase() ?? null;
      break;
    }
    if (el.tag > IMAGE_TYPE) break;
    p = el.end;
  }
  if (imageType === 'LABEL' || imageType === 'OVERVIEW') return { bytes: null, imageType };

  const metaOut = new Out();
  const metaCtx: Ctx = { w: meta, opts };
  for (const el of metaEls) {
    if (el.tag === t(0x0002, 0x0000)) continue;
    if (REMOVE.has(el.tag)) continue;
    if (UIDS.has(el.tag)) {
      writeElement(metaOut, el.tag, el.vr, valueBytes(derivedUid(meta.text(el), metaCtx.opts.uidKey), 'UI'));
      continue;
    }
    metaOut.push(input.subarray(el.start, el.end));
  }
  const body = new Out();
  copyDataset(ctx, o, input.length, body, true);

  const groupLength = new Uint8Array(12);
  const gl = new DataView(groupLength.buffer);
  groupLength.set([0x02, 0x00, 0x00, 0x00, 0x55, 0x4c, 0x04, 0x00]);
  gl.setUint32(8, metaOut.size, true);

  const out = new Out();
  const preamble = new Uint8Array(132);
  preamble.set([0x44, 0x49, 0x43, 0x4d], 128);
  out.push(preamble);
  out.push(groupLength);
  out.push(metaOut.bytes());
  out.push(body.bytes());
  return { bytes: out.bytes(), imageType };
}

/** DICOM Part 10: "DICM" at byte 128. */
export function isDicom(b: Uint8Array): boolean {
  return b.length >= 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;
}
