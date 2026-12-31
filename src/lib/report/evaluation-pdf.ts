// The PDF evaluation report of a locked study (#379), made on the device:
// the research-use-only statement on every page; the plan's SHA-256, each
// locked version's lock hash, the audit chain head and each version's results
// digest; every number of the results page with its interval and n, as the
// page words it (lib/results/page.ts); and the figures added from Pathology,
// each with a scale bar and a key to its overlay colours.
//
// Pure: it takes the results page model and returns bytes.

import type { PageVersion } from '../results/page';
import type { PageTable } from '../results/format';
import { A4, PdfDocument, textWidth, wrap, type Rgb } from './pdf';

export const REPORT_RUO =
  'Research use only. Not for diagnostic use. Generated on this device by TAMIAS; nothing was sent anywhere.';

export interface ReportFigure {
  /** Baseline JPEG, RGB. */
  jpeg: Uint8Array;
  width: number;
  height: number;
  /** Micrometres per image pixel; null: no scale bar (the slide has no calibration). */
  umPerPx: number | null;
  caption: string;
  /** The overlay's colours and what each means. */
  key: { color: string; label: string }[];
}

export interface EvaluationReportInput {
  title: string;
  generatedAt: string;
  appVersion: string;
  study: {
    id: string;
    versions: { version: number; planSha256: string; lockSha256: string; lockedAt: string }[];
    auditHead: { seq: number; hash: string } | null;
  };
  results: { page: PageVersion; digest: string | null }[];
  figures: ReportFigure[];
}

const MARGIN = 50;
const WIDTH = A4.width - 2 * MARGIN;
const FOOTER = 32;
const MUTED: Rgb = [0.35, 0.35, 0.38];
const LINE: Rgb = [0.8, 0.8, 0.82];

function hexRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex.trim());
  return m ? [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255] : [0.5, 0.5, 0.5];
}

/** A scale bar for a figure: a round length (1, 2 or 5 × 10^k µm) near a fifth of the drawn width. */
export function scaleBar(umPerPt: number, drawWidth: number): { um: number; pt: number; label: string } | null {
  if (!(umPerPt > 0) || !Number.isFinite(umPerPt)) return null;
  const target = (drawWidth / 5) * umPerPt;
  const p = 10 ** Math.floor(Math.log10(target));
  const um = [5, 2, 1].map((m) => m * p).find((v) => v <= target) ?? p;
  const label = um >= 1000 ? `${um / 1000} mm` : um >= 1 ? `${um} µm` : `${um.toPrecision(1)} µm`;
  return { um, pt: um / umPerPt, label };
}

class Layout {
  y = MARGIN;
  constructor(readonly doc: PdfDocument) {
    doc.addPage();
  }
  ensure(h: number) {
    if (this.y + h > A4.height - MARGIN - FOOTER) {
      this.doc.addPage();
      this.y = MARGIN;
    }
  }
  para(text: string, o: { size?: number; bold?: boolean; color?: Rgb; indent?: number; after?: number } = {}) {
    const size = o.size ?? 9.5;
    const lead = size * 1.3;
    for (const l of wrap(text, WIDTH - (o.indent ?? 0), size, o.bold)) {
      this.ensure(lead);
      this.y += lead;
      this.doc.text(MARGIN + (o.indent ?? 0), this.y - size * 0.25, l, { size, bold: o.bold, color: o.color });
    }
    this.y += o.after ?? 3;
  }
  heading(text: string, level: 1 | 2 | 3) {
    const size = level === 1 ? 15 : level === 2 ? 12 : 10.5;
    this.ensure(size * 3);
    this.y += level === 1 ? 6 : 4;
    this.para(text, { size, bold: true, after: level === 3 ? 2 : 4 });
  }
  rule() {
    this.ensure(8);
    this.y += 4;
    this.doc.line(MARGIN, this.y, MARGIN + WIDTH, this.y, 0.5, LINE);
    this.y += 4;
  }
  /** Label and value on one line, the interval, the other interval and n below, indented. */
  measure(label: string, shown: { value: string; interval: string; other: string | null; n: string }) {
    this.ensure(28);
    this.para(`${label}: ${shown.value}`, { bold: true, after: 0 });
    this.para(shown.interval, { indent: 12, after: 0 });
    if (shown.other) this.para(shown.other, { indent: 12, color: MUTED, after: 0 });
    if (shown.n) this.para(shown.n, { indent: 12, color: MUTED, after: 4 });
  }
  table(t: PageTable) {
    this.para(t.caption, { color: MUTED, after: 1 });
    const w = Math.min(90, WIDTH / (t.cols.length + 1));
    const row = (cells: string[], bold: boolean) => {
      this.ensure(14);
      this.y += 12;
      cells.forEach((c, i) => this.doc.text(MARGIN + 12 + i * w, this.y, c, { size: 9, bold: bold || i === 0 }));
    };
    row(['', ...t.cols], true);
    t.rows.forEach((r, i) => row([r, ...(t.counts[i] ?? []).map(String)], false));
    this.y += 6;
  }
}

const isShown = (v: unknown): v is { value: string; interval: string; other: string | null; n: string } =>
  !!v && typeof v === 'object' && typeof (v as { value?: unknown }).value === 'string' && typeof (v as { interval?: unknown }).interval === 'string';
const isTable = (v: unknown): v is PageTable => !!v && typeof v === 'object' && Array.isArray((v as PageTable).rows) && Array.isArray((v as PageTable).counts);

/** Every block of a results page, in the page's order: headings, notes and measures. */
function walk(L: Layout, v: unknown, depth: number) {
  if (Array.isArray(v)) {
    for (const x of v) {
      if (typeof x === 'string') L.para(x);
      else walk(L, x, depth);
    }
    return;
  }
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if (typeof o.label === 'string' && isShown(o.shown)) {
    L.measure(o.label, o.shown);
    return;
  }
  if (isTable(v)) {
    L.table(v);
    return;
  }
  const head = typeof o.heading === 'string' ? o.heading : typeof o.title === 'string' ? o.title : null;
  if (head) L.heading(head, depth <= 1 ? 2 : 3);
  for (const k of ['rule', 'note', 'caution', 'threshold', 'failures', 'units', 'sentence', 'text', 'detail'] as const) {
    const s = o[k];
    if (typeof s === 'string' && s && !(k === 'rule' && s === head)) L.para(s, { color: k === 'caution' ? MUTED : undefined });
  }
  if (o.verdict && typeof o.verdict === 'object' && typeof (o.verdict as { headline?: unknown }).headline === 'string') {
    L.para(`Verdict: ${(o.verdict as { headline: string }).headline}`, { bold: true });
  }
  for (const [k, x] of Object.entries(o)) {
    if (k === 'verdict' || typeof x !== 'object' || x === null) continue;
    if (Array.isArray(x) && x.every((s) => typeof s === 'string')) {
      if (k === 'rule' || k === 'plan' || k === 'notes') x.forEach((s) => L.para(s as string));
      continue;
    }
    walk(L, x, depth + 1);
  }
}

function figure(L: Layout, f: ReportFigure, index: number) {
  const scale = Math.min(WIDTH / f.width, 320 / f.height);
  const w = f.width * scale;
  const h = f.height * scale;
  L.ensure(h + 60);
  L.y += 6;
  const top = L.y;
  L.doc.image(f.jpeg, { width: f.width, height: f.height }, MARGIN, top, w, h);
  for (const [x1, y1, x2, y2] of [
    [MARGIN, top, MARGIN + w, top],
    [MARGIN + w, top, MARGIN + w, top + h],
    [MARGIN + w, top + h, MARGIN, top + h],
    [MARGIN, top + h, MARGIN, top],
  ] as const)
    L.doc.line(x1, y1, x2, y2, 0.5, LINE);
  const bar = f.umPerPx ? scaleBar(f.umPerPx / scale, w) : null;
  if (bar) {
    const x = MARGIN + 10;
    const y = top + h - 16;
    L.doc.rect(x - 4, y - 12, Math.max(bar.pt, textWidth(bar.label, 8, true)) + 8, 20, [1, 1, 1]);
    L.doc.rect(x, y + 2, bar.pt, 3, [0, 0, 0]);
    L.doc.text(x, y - 2, bar.label, { size: 8, bold: true });
  }
  L.y = top + h + 4;
  L.para(`Figure ${index + 1}. ${f.caption}${bar ? ` Scale bar ${bar.label}.` : ' No scale bar: the slide has no µm/px.'}`, { size: 8.5, color: MUTED, after: 2 });
  if (f.key.length) {
    let x = MARGIN;
    L.ensure(16);
    L.y += 10;
    for (const k of f.key) {
      const tw = textWidth(k.label, 8.5);
      if (x + 14 + tw > MARGIN + WIDTH) {
        x = MARGIN;
        L.ensure(14);
        L.y += 13;
      }
      L.doc.rect(x, L.y - 8, 9, 9, hexRgb(k.color), [0.2, 0.2, 0.2]);
      L.doc.text(x + 13, L.y, k.label, { size: 8.5 });
      x += 13 + tw + 14;
    }
    L.y += 8;
  }
}

/** The report as PDF bytes. */
export function buildEvaluationPdf(r: EvaluationReportInput): Uint8Array {
  const doc = new PdfDocument({ title: r.title, producer: `TAMIAS ${r.appVersion}`, creationDate: r.generatedAt });
  const L = new Layout(doc);
  L.para('Evaluation report', { size: 18, bold: true, after: 2 });
  L.para(r.title, { size: 12, after: 4 });
  L.para(REPORT_RUO, { bold: true, after: 2 });
  L.para(`Generated ${r.generatedAt} by TAMIAS ${r.appVersion}, on this device.`, { color: MUTED });
  L.rule();

  L.heading('Plan, lock and audit chain', 2);
  for (const v of r.study.versions) {
    L.para(`Version ${v.version}, locked ${v.lockedAt}`, { bold: true, after: 0 });
    L.para(`Plan SHA-256 ${v.planSha256}`, { indent: 12, after: 0 });
    L.para(`Lock SHA-256 ${v.lockSha256}`, { indent: 12, after: 3 });
  }
  L.para(r.study.auditHead ? `Audit chain head: record ${r.study.auditHead.seq}, hash ${r.study.auditHead.hash}` : 'Audit chain head: none recorded.', { after: 2 });
  for (const x of r.results) if (x.digest) L.para(`Results digest, version ${x.page.version}: ${x.digest}`, { color: MUTED, after: 0 });
  L.rule();

  for (const { page } of r.results) {
    L.heading(page.label, 1);
    if (page.banner) L.para(page.banner, { color: MUTED });
    L.para(page.scope);
    L.para(page.endpoint);
    L.para(`Verdict: ${page.verdict.headline}`, { bold: true, after: 1 });
    if (page.verdict.detail) L.para(page.verdict.detail);
    if (page.intervalNote) L.para(page.intervalNote, { color: MUTED });
    if (page.tolerance) L.para(page.tolerance, { color: MUTED });
    const { version: _v, primary: _p, label: _l, banner: _b, scope: _s, endpoint: _e, verdict: _vd, intervalNote: _i, tolerance: _t, ...sections } = page;
    walk(L, sections, 1);
    L.rule();
  }

  if (r.figures.length) {
    const f = r.figures[0]!;
    L.ensure(Math.min(WIDTH / f.width, 320 / f.height) * f.height + 110);
    L.heading('Figures', 1);
    r.figures.forEach((f, i) => figure(L, f, i));
  }

  // Footer on every page: the statement and the page number.
  const total = doc.pageCount;
  for (let i = 0; i < total; i++) {
    doc.line(MARGIN, A4.height - MARGIN + 6, MARGIN + WIDTH, A4.height - MARGIN + 6, 0.5, LINE, i);
    doc.text(MARGIN, A4.height - MARGIN + 18, REPORT_RUO, { size: 7.5, color: MUTED }, i);
    const pn = `Page ${i + 1} of ${total}`;
    doc.text(MARGIN + WIDTH - textWidth(pn, 7.5), A4.height - MARGIN + 18, pn, { size: 7.5, color: MUTED }, i);
  }
  return doc.bytes();
}
