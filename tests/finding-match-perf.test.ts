/**
 * The finding matcher at scale (#258, slice G2): 50 000 reference and 50 000
 * product findings on one slide are matched in under a second, in a worker.
 *
 * The worker is the app's own src/workers/match.worker.ts, bundled with
 * esbuild and started as a Node worker thread, with `self` mapped to the
 * thread's port (the same postMessage / onmessage contract a browser worker
 * has). The worker times the matching itself (under 1 s); the page times the
 * whole job, with the copies of the findings and of the result (under 2 s).
 *
 * Seeded made-up positions (pure numbers, no image): nuclei-like points and
 * cell-sized boxes spread over a 40 000 × 40 000 px slide at 0.25 µm/px.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MatchJob, MatchMessage, MatchRule } from '../src/lib/geometry/match';
import { matchCases } from '../src/lib/geometry/match';
import type { Finding, ImageRef } from '../src/lib/geometry/types';

const N = 50_000;
const SLIDE: ImageRef = { kind: 'slide-level0', slideKey: 'perf', dims: [40_000, 40_000], mppX: 0.25, mppY: 0.25, mppSource: 'file', reader: 'tamias' };
const SRC = { format: 'geojson' as const, fileSha256: 'f'.repeat(64), index: 0 };

function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function job(kind: 'points' | 'boxes', assignment: MatchRule['assignment']): MatchJob {
  const r = rand(kind === 'points' ? 50 : 51);
  const refs: Finding[] = [];
  const preds: Finding[] = [];
  for (let k = 0; k < N; k++) {
    const x = r() * 40_000;
    const y = r() * 40_000;
    // Most products find the object near where it is; some miss it and report something elsewhere.
    const hit = r() < 0.8;
    const jitter = kind === 'points' ? 40 : 10;
    const px = hit ? x + (r() - 0.5) * jitter : r() * 40_000;
    const py = hit ? y + (r() - 0.5) * jitter : r() * 40_000;
    const s = 20 + r() * 20;
    const shape = (cx: number, cy: number) => (kind === 'points' ? { kind: 'point' as const, x: cx, y: cy } : { kind: 'box2d' as const, x0: cx - s / 2, y0: cy - s / 2, x1: cx + s / 2, y1: cy + s / 2 });
    refs.push({ id: `r${k}`, image: SLIDE, shape: shape(x, y), product: 'reference', version: '1', source: SRC });
    preds.push({ id: `p${k}`, image: SLIDE, shape: shape(px, py), score: r(), product: 'A', version: '1', source: SRC });
  }
  const rule: MatchRule = {
    criterion: kind === 'points' ? 'centre-distance' : 'iou',
    threshold: kind === 'points' ? 7.5 : 0.3,
    unit: kind === 'points' ? 'um' : 'ratio',
    assignment,
    duplicates: 'false-alarm',
    mpp: kind === 'points' ? { x: 0.25, y: 0.25 } : null,
    ignoreLabels: [],
    region: 'whole-image',
    operatingPoint: null,
    unitFromFindings: null,
  };
  return { cases: [{ caseId: 'slide', refs, preds }], rule, context: {} };
}

let dir = '';
let bundle = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tamias-match-'));
  const shim = join(dir, 'shim.mjs');
  // `self` for the worker module: postMessage goes to the parent, the parent's messages call self.onmessage.
  writeFileSync(
    shim,
    "import { parentPort } from 'node:worker_threads';\n" +
      'globalThis.self = { postMessage: (m) => parentPort.postMessage(m) };\n' +
      "parentPort.on('message', (data) => globalThis.self.onmessage({ data }));\n",
  );
  const entry = join(dir, 'entry.mjs');
  writeFileSync(entry, `import ${JSON.stringify(shim)};\nimport ${JSON.stringify(resolve('src/workers/match.worker.ts'))};\n`);
  bundle = join(dir, 'match-worker.mjs');
  await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'silent' });
}, 60_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function inWorker(j: MatchJob): Promise<{ ms: number; total: number; result: ReturnType<typeof matchCases> }> {
  const w = new Worker(bundle);
  try {
    // One small job first, so the time below is the matching, not the thread starting.
    const run = (x: MatchJob) =>
      new Promise<MatchMessage>((res, rej) => {
        w.once('message', res);
        w.once('error', rej);
        w.postMessage(x);
      });
    await run({ ...j, cases: [{ caseId: 'warm', refs: j.cases[0]!.refs.slice(0, 100), preds: j.cases[0]!.preds.slice(0, 100) }] });
    const t0 = performance.now();
    const m = await run(j);
    const total = performance.now() - t0;
    if (m.type !== 'done') throw new Error(m.message);
    return { ms: m.ms, total, result: m.result };
  } finally {
    await w.terminate();
  }
}

describe('50 000 × 50 000 findings on one slide, in a worker', () => {
  for (const kind of ['points', 'boxes'] as const) {
    for (const assignment of ['greedy-score', 'max-cardinality'] as const) {
      it(`${kind}, ${assignment}: under 1 s, and the same result as in the page`, async () => {
        const j = job(kind, assignment);
        const { ms, total, result } = await inWorker(j);
        expect(result.totals.tp + result.totals.fn).toBe(N);
        expect(result.totals.tp).toBeGreaterThan(N * 0.7);
        expect(result).toEqual(matchCases(j.cases, j.rule, j.context));
        // eslint-disable-next-line no-console
        console.log(`match ${kind} ${assignment}: ${ms.toFixed(0)} ms matching in the worker, ${total.toFixed(0)} ms with the copies to and from it`);
        expect(ms).toBeLessThan(1000);
        // Copying 100 000 findings into the worker and the result back is not the matcher's time, but bound it too.
        expect(total).toBeLessThan(2000);
      }, 60_000);
    }
  }
});
