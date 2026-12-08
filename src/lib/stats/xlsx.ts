/**
 * Minimal .xlsx reader: the first worksheet as a grid of strings.
 *
 * An .xlsx file is a ZIP of SpreadsheetML XML parts. We read the ZIP central
 * directory, inflate the few parts we need with the platform's
 * `DecompressionStream('deflate-raw')` (Chrome/Edge 103+, Firefox 113+,
 * Safari 16.4+, Node 21.2+), and pull cell values out of the XML. No
 * dependency is added and nothing leaves the device.
 *
 * Supported: shared strings (including rich text runs), inline strings,
 * formula string results, numbers, booleans. Numbers are returned with
 * JavaScript's shortest round-trip formatting, so 0.91 stays "0.91" whatever
 * the sheet's display locale. Dates come back as serial numbers. Not
 * supported: encrypted workbooks, ZIP64, legacy .xls.
 */

/** Error message when the browser has no deflate-raw decompressor. */
export const XLSX_UNSUPPORTED = 'deflate-raw decompression is not available';

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function u16(b: Uint8Array, o: number): number {
  return b[o]! | (b[o + 1]! << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}

/** `unique`: refuse a ZIP that names one entry twice (a later entry would hide the first). */
export function readCentralDirectory(b: Uint8Array, opts: { unique?: boolean } = {}): Map<string, ZipEntry> {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (u32(b, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a ZIP file (no end-of-central-directory record)');
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const dec = new TextDecoder();
  const out = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('corrupt ZIP central directory');
    const method = u16(b, p + 10);
    const compressedSize = u32(b, p + 20);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const localOffset = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    if (opts.unique && out.has(name)) throw new Error(`the ZIP holds ${name} twice`);
    out.set(name, { name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function inflateRaw(data: Uint8Array, name: string, limit = Infinity): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error(XLSX_UNSUPPORTED);
  let ds: DecompressionStream;
  try {
    ds = new DecompressionStream('deflate-raw' as CompressionFormat);
  } catch {
    throw new Error(XLSX_UNSUPPORTED);
  }
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  if (limit === Infinity) return new Uint8Array(await new Response(stream).arrayBuffer());
  // Read chunk by chunk and stop past the limit, so a ZIP bomb never fills memory.
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error(tooLarge(name));
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

const tooLarge = (name: string) => `ZIP entry ${name} is too large to read`;

/** An entry's bytes: stored, or deflated (inflated with the platform's decompressor), at most `limit` bytes. */
export async function readEntryBytes(b: Uint8Array, e: ZipEntry, limit = Infinity): Promise<Uint8Array> {
  if (u32(b, e.localOffset) !== 0x04034b50) throw new Error(`corrupt ZIP entry ${e.name}`);
  const start = e.localOffset + 30 + u16(b, e.localOffset + 26) + u16(b, e.localOffset + 28);
  const raw = b.subarray(start, start + e.compressedSize);
  if (e.method === 0) {
    if (raw.length > limit) throw new Error(tooLarge(e.name));
    return raw;
  }
  if (e.method === 8) return inflateRaw(raw, e.name, limit);
  throw new Error(`unsupported ZIP compression method ${e.method}`);
}

async function readEntry(b: Uint8Array, e: ZipEntry): Promise<string> {
  return new TextDecoder('utf-8').decode(await readEntryBytes(b, e));
}

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, g: string) => {
    if (g === 'amp') return '&';
    if (g === 'lt') return '<';
    if (g === 'gt') return '>';
    if (g === 'quot') return '"';
    if (g === 'apos') return "'";
    return String.fromCodePoint(g[1] === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10));
  });
}

/** Concatenated text of every <t> element in a fragment (plain and rich-text runs). */
function textOf(fragment: string): string {
  let s = '';
  for (const m of fragment.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += m[1]!;
  return decodeXml(s);
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decodeXml(m[1]!) : undefined;
}

/** "B12" → column index 1. */
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

async function firstSheetPath(b: Uint8Array, entries: Map<string, ZipEntry>): Promise<string> {
  const wb = entries.get('xl/workbook.xml');
  const rels = entries.get('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const wbXml = await readEntry(b, wb);
    const sheetTag = /<(?:\w+:)?sheet\s[^>]*>/.exec(wbXml)?.[0];
    const rid = sheetTag ? (attr(sheetTag, 'r:id') ?? attr(sheetTag, 'id')) : undefined;
    if (rid) {
      const relXml = await readEntry(b, rels);
      for (const m of relXml.matchAll(/<Relationship\s[^>]*>/g)) {
        if (attr(m[0], 'Id') === rid) {
          const target = attr(m[0], 'Target');
          if (target) return resolvePath('xl/workbook.xml', target);
        }
      }
    }
  }
  const fallback = [...entries.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
  if (!fallback) throw new Error('the workbook has no worksheet');
  return fallback;
}

/** Cell values of the first worksheet, row by row (empty cells are ""). */
export async function readXlsxFirstSheet(bytes: Uint8Array): Promise<string[][]> {
  const entries = readCentralDirectory(bytes);
  const sheetEntry = entries.get(await firstSheetPath(bytes, entries));
  if (!sheetEntry) throw new Error('worksheet part missing');
  const shared: string[] = [];
  const sst = entries.get('xl/sharedStrings.xml');
  if (sst) {
    const xml = await readEntry(bytes, sst);
    for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] === undefined ? '' : textOf(m[1]));
  }
  const xml = await readEntry(bytes, sheetEntry);
  const rows: string[][] = [];
  for (const rm of xml.matchAll(/<row(\s[^>]*)?>([\s\S]*?)<\/row>|<row(\s[^>]*)?\/>/g)) {
    const rowAttr = rm[1] ?? rm[3] ?? '';
    const rIdx = Number(attr(rowAttr, 'r') ?? rows.length + 1) - 1;
    while (rows.length < rIdx) rows.push([]);
    const cells: string[] = [];
    const body = rm[2] ?? '';
    for (const cm of body.matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = cm[1] ?? '';
      const inner = cm[2] ?? '';
      const ref = attr(tag, 'r');
      const col = ref ? columnIndex(ref) : cells.length;
      const type = attr(tag, 't');
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(inner);
      else if (type === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
      else if (type === 'str' || type === 'e') value = v === undefined ? '' : decodeXml(v);
      else if (v !== undefined) {
        const n = Number(v);
        value = Number.isFinite(n) ? String(n) : decodeXml(v);
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    rows[rIdx] = cells;
  }
  return rows;
}
