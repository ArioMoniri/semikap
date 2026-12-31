/**
 * PDF evaluation report (#379): the writer's structure, and the report of a
 * real locked study: the Ki-67 study with three readers (#288 E4, made-up
 * scores on the pathology-ki67 fixtures) with a figure of the real example
 * slide (CPTAC-COAD, CC BY 4.0) at its 4.0016 µm/px. The PDF is read back
 * with poppler (pdfinfo, pdftotext) when it is installed.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import { jpegSize, PdfDocument, textWidth, winAnsi, wrap } from '../src/lib/report/pdf';
import { buildEvaluationPdf, REPORT_RUO, scaleBar } from '../src/lib/report/evaluation-pdf';
import { viewUmPerPx } from '../src/lib/report/figure-shelf';

const KI = 'tests/fixtures/pathology-ki67';
const RD = 'tests/fixtures/pathology-ki67-readers';
const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'test', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const pick = (dir: string, name: string) => ({ name, bytes: new Uint8Array(readFileSync(`${dir}/${name}`)) });
const READERS = [
  { id: 'R1', name: 'Reader 1' },
  { id: 'R2', name: 'Reader 2' },
  { id: 'R3', name: 'Reader 3' },
];
const EXAMPLE = new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg'));
const BANNED = /\b(validated|approved|certified|pre-registered|proves|guarantees)\b/i;

function plan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Ki-67 in breast biopsies, product and readers',
      domain: 'pathology',
      intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
      population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring: {
      marker: 'ki67',
      antibody: { clone: 'MIB-1' },
      platform: 'Automated stainer, laboratory protocol 4',
      tissue: 'Breast, invasive carcinoma, core biopsy',
      method: 'global',
      guideline: { id: 'ikwg-ki67', year: 2021 },
      scale: {
        kind: 'continuous',
        measure: 'percent-positive-cells',
        min: 0,
        max: 100,
        cutoffs: [
          { value: 5, equalGoes: 'lower' },
          { value: 30, equalGoes: 'upper' },
        ],
        differences: { kind: 'absolute', logOffset: null },
      },
      primaryCutoff: 1,
      region: { source: 'whole-slide', label: null, annotationSha256: null },
      readers: { readers: READERS, comparison: 'ccc' },
    },
  };
}

async function lockedReport() {
  const p = plan();
  const sc = p.scoring!.scale;
  const s = await joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick(KI, 'slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick(KI, 'reference.csv'), SALT, sc),
      outputs: [await parseSlideScores(pick(KI, 'product-a.csv'), SALT, 'A', sc)],
      readerOutputs: await Promise.all(['reader-1.csv', 'reader-2.csv', 'reader-3.csv'].map((f, i) => parseSlideScores(pick(RD, f), SALT, READERS[i]!.id, sc, 'reader-output'))),
    },
    p
  );
  const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_pdf' }), s.fingerprint!, ctx);
  const opened = await openResults(locked, ctx);
  const page = pageVersion(computeResults(opened.analysis, s.units, { slides: s.slides }), p, resultsView(opened.study).order[0]!, 1);
  const head = opened.study.audit.at(-1)!;
  const v = opened.study.versions[0]!;
  const size = jpegSize(EXAMPLE)!;
  const bytes = buildEvaluationPdf({
    title: p.title,
    generatedAt: '2026-12-31T12:00:00.000Z',
    appVersion: pkg.version,
    study: { id: opened.study.id, versions: [{ version: 1, planSha256: v.planSha256, lockSha256: v.lockSha256, lockedAt: v.lockedAt }], auditHead: { seq: head.seq, hash: head.hash } },
    results: [{ page, digest: 'd'.repeat(64) }],
    figures: [
      { jpeg: EXAMPLE, ...size, umPerPx: 4.0016, caption: 'The example slide with the tissue mask (CPTAC-COAD, CC BY 4.0).', key: [{ color: '#22c55e', label: 'Tissue' }, { color: '#ffffff', label: 'Background' }] },
    ],
  });
  return { bytes, page, v, head };
}

const hasPoppler = (() => {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('the PDF writer', () => {
  it('writes a file whose cross-reference table points at every object', () => {
    const doc = new PdfDocument({ title: 'T (1)', producer: 'TAMIAS' });
    doc.addPage();
    doc.text(50, 60, 'Hello (world) \\ µm² ±0.5 × 2 – κ ≥ 1 − 2');
    doc.rect(50, 80, 20, 10, [1, 0, 0]);
    doc.image(EXAMPLE, jpegSize(EXAMPLE)!, 50, 100, 100, 75);
    doc.addPage();
    const b = doc.bytes();
    const text = new TextDecoder('latin1').decode(b);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const rows = text.slice(xref).split('\n').slice(3).filter((l) => / 00000 n $/.test(l));
    rows.forEach((r, i) => expect(text.slice(Number(r.slice(0, 10)), Number(r.slice(0, 10)) + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    expect(text).toContain('/Count 2');
    // TextDecoder's latin1 is windows-1252, so WinAnsi 0x96 reads back as the en dash.
    expect(text).toContain('(Hello \\(world\\) \\\\ µm² ±0.5 × 2 – kappa >= 1 - 2) Tj');
    // The JPEG is embedded as it is.
    expect(Buffer.from(b).includes(Buffer.from(EXAMPLE))).toBe(true);
  });

  it('measures and wraps Helvetica text', () => {
    expect(textWidth('Hello', 10)).toBeCloseTo((722 + 556 + 222 + 222 + 556) / 100, 10);
    expect(winAnsi('µ–')).toEqual([0xb5, 0x96]);
    const lines = wrap('one two three four five six seven eight nine ten', 60, 10);
    expect(lines.length).toBeGreaterThan(2);
    for (const l of lines) expect(textWidth(l, 10)).toBeLessThanOrEqual(60);
  });

  it('reads the size of a real JPEG', () => {
    const s = jpegSize(EXAMPLE)!;
    expect(s.width).toBeGreaterThan(100);
    expect(s.height).toBeGreaterThan(100);
  });

  it('picks a round scale bar near a fifth of the width', () => {
    // 4 µm per point, 500 pt wide: a fifth is 400 µm, so 200 µm (50 pt).
    expect(scaleBar(4, 500)).toEqual({ um: 200, pt: 50, label: '200 µm' });
    expect(scaleBar(20, 500)).toEqual({ um: 2000, pt: 100, label: '2 mm' });
    expect(scaleBar(0, 500)).toBeNull();
  });
});

describe('a view figure', () => {
  it('works out µm per image pixel from the view transform, turned or not', () => {
    // 0.5 µm/px slide shown at 1/4: 2 µm per CSS pixel; the image has 2 pixels per CSS pixel: 1 µm per image pixel.
    expect(viewUmPerPx(0.5, { a: 0.25, b: 0, c: 0, d: 0.25 }, 800, 1600)).toBeCloseTo(1, 12);
    expect(viewUmPerPx(0.5, { a: 0, b: 0.25, c: -0.25, d: 0 }, 800, 1600)).toBeCloseTo(1, 12);
    expect(viewUmPerPx(null, { a: 1, b: 0, c: 0, d: 1 }, 800, 800)).toBeNull();
  });
});

describe('the report of a locked study', () => {
  it('holds the statement, the hashes, the audit head, the numbers and the figure', async () => {
    const { bytes, v, head } = await lockedReport();
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, bytes);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(Buffer.from(bytes).includes(Buffer.from(EXAMPLE))).toBe(true);
    expect(text).toContain('/Title (Ki-67 in breast biopsies, product and readers)');
    if (!hasPoppler) return;
    const dir = mkdtempSync(join(tmpdir(), 'tamias-pdf-'));
    const file = join(dir, 'report.pdf');
    writeFileSync(file, bytes);
    const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
    const pages = Number(/Pages:\s+(\d+)/.exec(info)![1]);
    expect(pages).toBeGreaterThan(1);
    const all = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    for (const s of [v.planSha256, v.lockSha256, head.hash, 'd'.repeat(64), 'Readers against the product', 'Reader 1', 'Figure 1.', 'Scale bar', 'Tissue', 'Background']) expect(all, s).toContain(s);
    expect(all).toMatch(/95% CI/);
    expect(all).toMatch(/Verdict: /);
    expect(all).not.toMatch(BANNED);
    expect(all).not.toContain('—');
    for (let i = 1; i <= pages; i++) {
      const one = execFileSync('pdftotext', ['-f', String(i), '-l', String(i), '-raw', file, '-'], { encoding: 'utf8' });
      expect(one.replace(/\s+/g, ' '), `page ${i}`).toContain(REPORT_RUO);
      expect(one).toContain(`Page ${i} of ${pages}`);
    }
  });

  it('carries every measure on the results page, with its interval', async () => {
    const { bytes, page } = await lockedReport();
    if (!hasPoppler) return;
    const dir = mkdtempSync(join(tmpdir(), 'tamias-pdf-'));
    const file = join(dir, 'report.pdf');
    writeFileSync(file, bytes);
    const all = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
    const measures: { label: string; shown: { value: string; interval: string } }[] = [];
    const collect = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(collect);
      else if (x && typeof x === 'object') {
        const o = x as { label?: unknown; shown?: { value?: unknown; interval?: unknown } };
        if (typeof o.label === 'string' && o.shown && typeof o.shown.value === 'string') measures.push(o as never);
        else Object.values(x).forEach(collect);
      }
    };
    collect(page);
    expect(measures.length).toBeGreaterThan(10);
    const plain = (s: string) => s.replace(/[−–]/g, '-').replace(/κ/g, 'kappa').replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/Δ/g, 'Delta').replace(/\s+/g, ' ');
    for (const m of measures) {
      expect(all, m.label).toContain(plain(`${m.label}: ${m.shown.value}`));
      expect(all, `${m.label} interval`).toContain(plain(m.shown.interval).slice(0, 40));
    }
  });
});
