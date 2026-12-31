// A small PDF writer for the evaluation report (#379): pages of text in the
// standard Helvetica fonts (WinAnsi encoding), lines, filled rectangles and
// JPEG images. Written here rather than taken from a library: no PDF library
// is in the repository, and this needs only a few hundred lines. PDF 1.4,
// ISO 32000-1 subset; nothing is fetched, fonts are the 14 standard ones that
// every reader has.
//
// Pure: no DOM. The output is the same bytes for the same calls.

export type Rgb = readonly [number, number, number];

/** A4 in points. */
export const A4 = { width: 595.28, height: 841.89 } as const;

// Helvetica advance widths (Adobe AFM), per 1000 em, for codes 32 to 126.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
// Helvetica-Bold, codes 32 to 126.
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** Unicode characters WinAnsi has at a code other than their own, and stand-ins for those it lacks. */
const WIN_ANSI: Record<string, number | string> = {
  '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x96, '™': 0x99,
  '−': '-', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', 'κ': 'kappa', 'Δ': 'Delta', 'δ': 'delta', 'α': 'alpha', 'β': 'beta', 'σ': 'sigma', 'χ': 'chi', 'μ': 'µ', '→': '->', '←': '<-', '·': 0xb7, '\u00a0': ' ', '\u2009': ' ', '\u202f': ' ',
};

/** The text as WinAnsi bytes: Latin-1 as is, a few mapped, the rest '?'. */
export function winAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize('NFC')) {
    const m = WIN_ANSI[ch];
    if (typeof m === 'number') out.push(m);
    else if (typeof m === 'string') for (const c of m) out.push(c.charCodeAt(0));
    else {
      const c = ch.codePointAt(0)!;
      out.push(c >= 32 && c <= 126 ? c : c >= 0xa0 && c <= 0xff ? c : 63);
    }
  }
  return out;
}

/** Width of the text in points. */
export function textWidth(text: string, size: number, bold = false): number {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  let w = 0;
  for (const c of winAnsi(text)) w += c >= 32 && c <= 126 ? table[c - 32]! : 556;
  return (w * size) / 1000;
}

/** Lines of at most `width` points, broken at spaces (a word longer than a line is broken where it must be). */
export function wrap(text: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width || !line) {
        line = next;
        while (textWidth(line, size, bold) > width && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && textWidth(line.slice(0, cut), size, bold) > width) cut--;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();

function escapeBytes(bytes: number[]): number[] {
  const out: number[] = [];
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c, b);
    else if (b === 0x0a) out.push(0x5c, 0x6e);
    else if (b === 0x0d) out.push(0x5c, 0x72);
    else out.push(b);
  }
  return out;
}

interface ImageRef {
  name: string;
  jpeg: Uint8Array;
  width: number;
  height: number;
}

class PageContent {
  readonly ops: number[] = [];
  readonly images: ImageRef[] = [];
  raw(s: string) {
    for (let i = 0; i < s.length; i++) this.ops.push(s.charCodeAt(i));
  }
}

export interface TextStyle {
  size?: number;
  bold?: boolean;
  color?: Rgb;
}

/** A PDF being written, page by page. */
export class PdfDocument {
  private pages: PageContent[] = [];
  private imageCount = 0;
  constructor(
    readonly info: { title: string; producer: string; creationDate?: string },
    readonly size: { width: number; height: number } = A4
  ) {}

  get pageCount() {
    return this.pages.length;
  }

  addPage(): number {
    this.pages.push(new PageContent());
    return this.pages.length - 1;
  }

  private page(i?: number): PageContent {
    const p = this.pages[i ?? this.pages.length - 1];
    if (!p) throw new Error('Add a page first.');
    return p;
  }

  /** Text with its baseline at (x, y), y from the top of the page. */
  text(x: number, y: number, text: string, style: TextStyle = {}, page?: number) {
    const p = this.page(page);
    const [r, g, b] = style.color ?? [0, 0, 0];
    p.raw(`BT /${style.bold ? 'F2' : 'F1'} ${n(style.size ?? 10)} Tf ${n(r)} ${n(g)} ${n(b)} rg ${n(x)} ${n(this.size.height - y)} Td (`);
    p.ops.push(...escapeBytes(winAnsi(text)));
    p.raw(') Tj ET\n');
  }

  line(x1: number, y1: number, x2: number, y2: number, width = 0.5, color: Rgb = [0, 0, 0], page?: number) {
    const p = this.page(page);
    p.raw(`${n(width)} w ${n(color[0])} ${n(color[1])} ${n(color[2])} RG ${n(x1)} ${n(this.size.height - y1)} m ${n(x2)} ${n(this.size.height - y2)} l S\n`);
  }

  /** A filled rectangle, top-left at (x, y). */
  rect(x: number, y: number, w: number, h: number, fill: Rgb, stroke: Rgb | null = null, page?: number) {
    const p = this.page(page);
    p.raw(`${n(fill[0])} ${n(fill[1])} ${n(fill[2])} rg `);
    if (stroke) p.raw(`0.5 w ${n(stroke[0])} ${n(stroke[1])} ${n(stroke[2])} RG `);
    p.raw(`${n(x)} ${n(this.size.height - y - h)} ${n(w)} ${n(h)} re ${stroke ? 'B' : 'f'}\n`);
  }

  /** A baseline JPEG (RGB), drawn top-left at (x, y), `w` × `h` points. */
  image(jpeg: Uint8Array, px: { width: number; height: number }, x: number, y: number, w: number, h: number, page?: number) {
    const p = this.page(page);
    const name = `Im${++this.imageCount}`;
    p.images.push({ name, jpeg, width: px.width, height: px.height });
    p.raw(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(this.size.height - y - h)} cm /${name} Do Q\n`);
  }

  /** The finished file. */
  bytes(): Uint8Array {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const offsets: number[] = [];
    const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
    const push = (b: Uint8Array) => {
      chunks.push(b);
      size += b.length;
    };
    const object = (id: number, body: Uint8Array[] | string) => {
      offsets[id] = size;
      push(enc(`${id} 0 obj\n`));
      if (typeof body === 'string') push(enc(body));
      else body.forEach(push);
      push(enc('\nendobj\n'));
    };
    push(enc('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'));

    // 1 catalog, 2 pages, 3 and 4 fonts, 5 info; then per page: page, content, its images.
    let next = 6;
    const pageIds: number[] = [];
    const later: (() => void)[] = [];
    for (const p of this.pages) {
      const pageId = next++;
      const contentId = next++;
      const imageIds = p.images.map(() => next++);
      pageIds.push(pageId);
      later.push(() => {
        const xobjects = p.images.map((im, i) => `/${im.name} ${imageIds[i]} 0 R`).join(' ');
        object(
          pageId,
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(this.size.width)} ${n(this.size.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects ? ` /XObject << ${xobjects} >>` : ''} >> /Contents ${contentId} 0 R >>`
        );
        const ops = Uint8Array.from(p.ops);
        object(contentId, [enc(`<< /Length ${ops.length} >>\nstream\n`), ops, enc('\nendstream')]);
        p.images.forEach((im, i) => {
          object(imageIds[i]!, [
            enc(`<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>\nstream\n`),
            im.jpeg,
            enc('\nendstream'),
          ]);
        });
      });
    }
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
    object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    object(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const str = (s: string) => `(${String.fromCharCode(...escapeBytes(winAnsi(s)))})`;
    const date = this.info.creationDate ? ` /CreationDate (D:${this.info.creationDate.replace(/[-:T]/g, '').slice(0, 14)}Z)` : '';
    object(5, `<< /Title ${str(this.info.title)} /Producer ${str(this.info.producer)}${date} >>`);
    later.forEach((f) => f());

    const xrefAt = size;
    let xref = `xref\n0 ${next}\n0000000000 65535 f \n`;
    for (let id = 1; id < next; id++) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    push(enc(`${xref}trailer\n<< /Size ${next} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`));

    const out = new Uint8Array(size);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

/** Width and height of a baseline or progressive JPEG, from its SOF marker; null when it is not a JPEG. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) return null;
    const m = b[o + 1]!;
    const len = (b[o + 2]! << 8) | b[o + 3]!;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { height: (b[o + 5]! << 8) | b[o + 6]!, width: (b[o + 7]! << 8) | b[o + 8]! };
    }
    o += 2 + len;
  }
  return null;
}
