/**
 * The built-in tissue detection and slide QC (#C1).
 *
 * - The classical operations on tiny arrays worked by hand.
 * - Tissue detection on the real example section (CPTAC-COAD via NCI IDC,
 *   CC BY 4.0): glass is not tissue, the section is.
 * - Blur on the slide-QC blur test (e2e/fixtures/qc-blur.ts): blurred copies
 *   of real regions of that section with the blurred tiles known by
 *   construction. The baseline's flags file is read by the slide-QC
 *   evaluation as a QC product's output, and the evaluation gives the
 *   per-tile sensitivity and specificity of the baseline against the
 *   construction.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QC_SLIDES, QC_TILE, QC_WINDOW, blurredSlide, decode, exampleSection, type Rgba } from '../e2e/fixtures/qc-blur';
import { connectedComponents, distanceTransform, fillHoles, gaussianBlur, localMaxima, otsuThreshold, removeSmall, watershed } from '../src/lib/pathology/baseline/morphology';
import { QC_COMPUTE, QC_DEFAULTS, qcFlagsCsv, qcMasks, qcOverlay, qcReport, tileSharpness } from '../src/lib/pathology/baseline/qc';
import { runSlideQc, type RegionReader } from '../src/lib/pathology/baseline/qc-run';
import { parseQcFlags } from '../src/lib/pathology/eval/slide-qc';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';


/** An in-memory slide: level-0 crop resampled by box averaging (what a tile loader does). */
function reader(img: Rgba): RegionReader {
  return async (x, y, w, h, tw, th) => {
    const out = new Uint8ClampedArray(tw * th * 4);
    for (let j = 0; j < th; j++)
      for (let i = 0; i < tw; i++) {
        const xa = x + (i * w) / tw;
        const xb = x + ((i + 1) * w) / tw;
        const ya = y + (j * h) / th;
        const yb = y + ((j + 1) * h) / th;
        const s = [0, 0, 0, 0];
        let n = 0;
        for (let yy = Math.floor(ya); yy < Math.max(Math.floor(ya) + 1, Math.ceil(yb)); yy++)
          for (let xx = Math.floor(xa); xx < Math.max(Math.floor(xa) + 1, Math.ceil(xb)); xx++) {
            if (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height) continue;
            for (let c = 0; c < 4; c++) s[c]! += img.data[(yy * img.width + xx) * 4 + c]!;
            n++;
          }
        for (let c = 0; c < 4; c++) out[(j * tw + i) * 4 + c] = n ? Math.round(s[c]! / n) : 0;
      }
    return { rgba: out, width: tw, height: th };
  };
}

describe('classical operations, by hand', () => {
  it('Otsu splits two clusters between them', () => {
    const t = otsuThreshold([10, 11, 12, 10, 200, 201, 199, 202], 0, 255)!;
    expect(t).toBeGreaterThan(12);
    expect(t).toBeLessThan(199);
    expect(otsuThreshold([5, 5, 5], 0, 255)).toBeNull();
  });

  it('labels components, removes the small one and fills an enclosed hole', () => {
    // 6 × 4: a ring of 8 around one hole on the left, a single pixel on the right.
    const m = Uint8Array.from([
      1, 1, 1, 0, 0, 0,
      1, 0, 1, 0, 0, 1,
      1, 1, 1, 0, 0, 0,
      0, 0, 0, 0, 0, 0,
    ]);
    const size = { width: 6, height: 4 };
    const c = connectedComponents(m, size);
    expect(c.count).toBe(2);
    expect([...c.areas].slice(1)).toEqual([8, 1]);
    expect([...removeSmall(m, size, 2)].reduce((a, b) => a + b, 0)).toBe(8);
    expect(fillHoles(m, size)[7]).toBe(1);
  });

  it('gives exact Euclidean distances, with pixel spacing', () => {
    const size = { width: 5, height: 1 };
    const d = distanceTransform(Uint8Array.from([0, 1, 1, 1, 0]), size);
    expect([...d]).toEqual([0, 1, 2, 1, 0]);
    const d2 = distanceTransform(Uint8Array.from([0, 1, 1, 1, 0]), size, 0.5, 0.5);
    expect([...d2]).toEqual([0, 0.5, 1, 0.5, 0]);
    // A diagonal: the outside pixel at (0, 0), the rest inside.
    const sq = distanceTransform(Uint8Array.from([0, 1, 1, 1]), { width: 2, height: 2 });
    expect(sq[3]).toBeCloseTo(Math.SQRT2, 6);
  });

  it('smooths without changing a flat image, and spreads a spike evenly', () => {
    const size = { width: 9, height: 9 };
    expect([...gaussianBlur(new Float32Array(81).fill(3), size, 1.5)].every((v) => Math.abs(v - 3) < 1e-5)).toBe(true);
    const spike = new Float32Array(81);
    spike[40] = 1;
    const b = gaussianBlur(spike, size, 1);
    expect(b.reduce((a, v) => a + v, 0)).toBeCloseTo(1, 5);
    expect(b[39]).toBeCloseTo(b[41]!, 7);
    expect(b[31]).toBeCloseTo(b[39]!, 7);
  });

  it('splits two touching discs with a watershed from their distance peaks', () => {
    const w = 21;
    const h = 11;
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) if ((x - 5) ** 2 + (y - 5) ** 2 <= 25 || (x - 14) ** 2 + (y - 5) ** 2 <= 25) m[y * w + x] = 1;
    const size = { width: w, height: h };
    const d = distanceTransform(m, size);
    const peaks = localMaxima(d, size, 2, 2, 2, m);
    expect(peaks.count).toBe(2);
    const neg = Float32Array.from(d, (v) => -v);
    const l = watershed(neg, peaks.labels, m, size);
    expect(l[5 * w + 2]).not.toBe(l[5 * w + 18]);
    expect(l[5 * w + 2]).toBeGreaterThan(0);
    expect([...l].filter((v, i) => m[i] && v === 0)).toEqual([]);
  });
});

describe('tissue on the real example section', () => {
  it('finds the section and leaves the glass', () => {
    const img = exampleSection();
    const masks = qcMasks({ rgba: img.data, width: img.width, height: img.height, mppX: 4, mppY: 4 });
    let t = 0;
    for (const v of masks.tissue) t += v;
    const share = t / masks.tissue.length;
    // The section fills most of the 2560 × 1024 crop, with glass around it.
    expect(share).toBeGreaterThan(0.35);
    expect(share).toBeLessThan(0.9);
    // Bright, grey pixels are glass: few are tissue (only small lumens and gaps inside the section, which tissue detection fills).
    let bright = 0;
    let brightTissue = 0;
    for (let i = 0; i < masks.tissue.length; i++) {
      if (Math.min(img.data[i * 4]!, img.data[i * 4 + 1]!, img.data[i * 4 + 2]!) <= 235) continue;
      bright++;
      brightTissue += masks.tissue[i]!;
    }
    expect(bright).toBeGreaterThan(100_000);
    expect(brightTissue / bright).toBeLessThan(0.1);
    // No ink on this section.
    expect(masks.pen.reduce((a, b) => a + b, 0)).toBe(0);
  }, 60_000);
});

describe('blur on the slide-QC blur test, through the slide-QC evaluation', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const ctx: StudyContext = { actor: 'test', now: '2026-12-31T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const DIR = 'tests/fixtures/pathology-qc';
  const picked = (name: string) => ({ name, bytes: new Uint8Array(readFileSync(`${DIR}/${name}`)) });

  function plan(): AnalysisPlan {
    return {
      ...draftPlan({
        title: 'Tumour detection with the built-in slide QC, local check',
        domain: 'pathology',
        intendedUse: 'Detect tumour on H&E resection slides; the built-in QC flags blurred tiles.',
        population: { description: 'Made-up resections', sites: ['site-1', 'site-2'] },
        products: [{ id: 'A', name: 'Product A', version: '1.0' }],
        productUnderTest: 'A',
      }),
      thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
      slideQc: {
        products: [{ id: 'B', name: 'Built-in slide QC', version: '1' }],
        flagClasses: ['blur', 'fold'],
        unit: 'tile',
        tileSizePx: QC_TILE,
        reference: { description: 'blurred tiles known by construction' },
        mainEndpoint: { primary: 'all-slides' },
      },
    };
  }

  it('flags every blurred tile and no sharp tile, and the evaluation reads its file', async () => {
    const csv: string[] = [];
    const sharpOn: number[] = [];
    const sharpOff: number[] = [];
    for (const s of QC_SLIDES) {
      const img = decode(blurredSlide(s));
      const run = await runSlideQc(reader(img), { width: img.width, height: img.height, mppX: 4, mppY: 4 }, QC_COMPUTE, { tileSizePx: QC_TILE });
      expect(run.report.tiles).toHaveLength((QC_WINDOW.w / QC_TILE) * (QC_WINDOW.h / QC_TILE));
      for (const t of run.report.tiles) {
        const isBlurred = s.blurred.some(([cx, cy]) => cx * QC_TILE === t.x && cy * QC_TILE === t.y);
        if (t.sharpness !== null) (isBlurred ? sharpOn : sharpOff).push(t.sharpness);
        expect(t.flags.includes('blur'), `${s.slideId} ${t.x},${t.y}`).toBe(isBlurred);
      }
      const file = qcFlagsCsv(run.report, { slideId: s.slideId, unit: 'tile', flagClasses: ['blur', 'fold'], productId: 'B' });
      csv.push(csv.length ? file.split('\n').slice(1).join('\n') : file);
      expect(run.report.evaluable, s.slideId).toBe(true);
    }
    // Clear separation: every blurred tile below the threshold, the least sharp other tile far above it.
    expect(Math.max(...sharpOn)).toBeLessThan(QC_DEFAULTS.blurBelow);
    expect(Math.min(...sharpOff)).toBeGreaterThan(QC_DEFAULTS.blurBelow * 5);

    const p = plan();
    expect(validatePlan(p)).toEqual([]);
    const qc = p.slideQc!;
    const flags = { name: 'qc-builtin.csv', bytes: new TextEncoder().encode(csv.join('')) };
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), SALT, p.slideIds!),
        reference: await parseSlideReference(picked('reference.csv'), SALT),
        outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A')],
        qcReference: await parseQcFlags(picked('qc-reference.csv'), SALT, qc, null),
        qcOutputs: [await parseQcFlags(flags, SALT, qc, 'B')],
      },
      p,
    );
    expect(s.check.problems).toEqual([]);
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_builtin_qc' }), s.fingerprint!, ctx);
    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const tile = results.slideQc!.products[0]!.levels.find((l) => l.level === 'tile')!;
    const blur = tile.classes.find((c) => c.flagClass === 'blur')!;
    // Every assessed tile has the baseline's output; the 9 blurred tiles of the slides in the study.
    expect(tile.noOutput).toBe(0);
    expect(`${blur.sensitivity.numerator}/${blur.sensitivity.denominator}`).toMatch(/^(\d+)\/\1$/);
    expect(blur.specificity.numerator).toBe(blur.specificity.denominator);
    expect(blur.sensitivity.denominator).toBeGreaterThan(0);
  }, 120_000);

  it('writes slide-level flags and leaves out classes the plan does not list', () => {
    const img = decode(blurredSlide(QC_SLIDES[0]!));
    const masks = qcMasks({ rgba: img.data, width: img.width, height: img.height, mppX: 4, mppY: 4 });
    const r = qcReport(masks, { width: img.width, height: img.height, mppX: 4, mppY: 4 }, QC_TILE, new Map([['256,256', 0.001]]));
    expect(r.flags).toContain('blur');
    expect(qcFlagsCsv(r, { slideId: 'SL-1', unit: 'slide', flagClasses: ['blur'] })).toBe('slide_id,flag\nSL-1,blur\n');
    expect(qcFlagsCsv(r, { slideId: 'SL-1', unit: 'slide', flagClasses: ['fold'] })).toBe('slide_id,flag\nSL-1,\n');
    const o = qcOverlay(masks, r, { width: img.width, height: img.height, mppX: 4, mppY: 4 });
    expect(o.length).toBe(masks.width * masks.height * 4);
  }, 60_000);

  it('is not evaluable with too little tissue, and says why', () => {
    const glass = new Uint8ClampedArray(64 * 64 * 4).fill(245);
    const masks = qcMasks({ rgba: glass, width: 64, height: 64, mppX: 4, mppY: 4 });
    const r = qcReport(masks, { width: 64, height: 64, mppX: 4, mppY: 4 }, 32, new Map());
    expect(r.evaluable).toBe(false);
    expect(r.flags).toEqual(['no-tissue']);
    expect(r.reasons[0]).toMatch(/^Too little tissue/);
    expect(tileSharpness({ rgba: glass, width: 64, height: 64 })).toBeNull();
  });
});

/**
 * Real defocus (FOCUS_DIR, from scripts/fetch_tcga_focus_sample.py): centre
 * crops of TCGA@Focus patches (CC BY 4.0) labelled in focus or out of focus.
 * TCGA@Focus does not give each patch's µm per pixel; the scans are at 20× or
 * 40×, so each crop is halved (box average) as the slide QC would read a
 * 0.25 µm per pixel slide at 0.5. Reported, with loose bounds: a classical
 * sharpness measure separates these only in part.
 */
const FOCUS = process.env.FOCUS_DIR;
describe.skipIf(!FOCUS)('real defocus: a TCGA@Focus sample (FOCUS_DIR)', () => {
  it('flags out-of-focus patches more often than in-focus ones', async () => {
    const { readdirSync } = await import('node:fs');
    const { gunzipSync } = await import('node:zlib');
    const files = readdirSync(FOCUS!).filter((f) => /^c?(in|out)_.*\.rgb\.gz$/.test(f));
    const ins: number[] = [];
    const outs: number[] = [];
    for (const f of files) {
      const rgb = new Uint8Array(gunzipSync(readFileSync(`${FOCUS}/${f}`)));
      const s = Math.round(Math.sqrt(rgb.length / 3));
      const n = Math.floor(s / 2);
      const rgba = new Uint8ClampedArray(n * n * 4);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          for (let c = 0; c < 3; c++) {
            let a = 0;
            for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) a += rgb[((2 * y + j) * s + 2 * x + i) * 3 + c]!;
            rgba[(y * n + x) * 4 + c] = Math.round(a / 4);
          }
          rgba[(y * n + x) * 4 + 3] = 255;
        }
      const v = tileSharpness({ rgba, width: n, height: n });
      if (v === null) continue;
      (/^c?out_/.test(f) ? outs : ins).push(v);
    }
    let auc = 0;
    for (const a of ins) for (const b of outs) auc += a > b ? 1 : a === b ? 0.5 : 0;
    auc /= ins.length * outs.length;
    const sensitivity = outs.filter((v) => v < QC_DEFAULTS.blurBelow).length / outs.length;
    const specificity = ins.filter((v) => v >= QC_DEFAULTS.blurBelow).length / ins.length;
    console.log(JSON.stringify({ inFocus: ins.length, outOfFocus: outs.length, auc: Number(auc.toFixed(3)), sensitivity: Number(sensitivity.toFixed(3)), specificity: Number(specificity.toFixed(3)) }));
    expect(auc).toBeGreaterThan(0.7);
    expect(specificity).toBeGreaterThan(0.9);
  }, 300_000);
});
