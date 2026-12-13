/**
 * Issue #161: helpers for the golden tests that pin today's outputs before the
 * group-bys, the Evaluate analysis, the Readers vs AI bootstrap and the
 * permutation test were made faster. Made-up data: these are seeded tables
 * whose only purpose is to compare a function's output with itself before and
 * after a change, bit for bit (no image or patient is involved).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mulberry32 } from '../../src/lib/stats/paired-tests';
import type { BenchmarkRecord } from '../../src/lib/benchmark/types';
import type { SegMetrics } from '../../src/lib/metrics/segmentation';
import type { ReaderCaseAgreement, ReadsInput } from '../../src/lib/agreement/reader-band';
import { parseMonitorNdjson, type MonitorRecord } from '../../src/lib/monitor/schema';
import type { RuntimeSample } from '../../src/lib/benchmark/runtime-log';

/**
 * A canonical text of any value: numbers by their shortest round-trip text
 * (so two doubles are equal here only when they are the same double, -0 and
 * NaN included), objects with their keys in insertion order, Maps and Sets in
 * iteration order. Order is part of the value, so a group that moved shows.
 */
export function canon(x: unknown): string {
  if (x === undefined) return 'u';
  if (x === null) return 'n';
  if (typeof x === 'number') return Object.is(x, -0) ? '-0' : String(x);
  if (typeof x === 'string') return JSON.stringify(x);
  if (typeof x === 'boolean' || typeof x === 'bigint') return String(x);
  if (typeof x === 'function') return 'fn';
  if (x instanceof Map) return `M{${[...x].map(([k, v]) => `${canon(k)}=>${canon(v)}`).join(',')}}`;
  if (x instanceof Set) return `S{${[...x].map(canon).join(',')}}`;
  if (ArrayBuffer.isView(x)) return `T[${Array.from(x as unknown as ArrayLike<number>, canon).join(',')}]`;
  if (Array.isArray(x)) return `[${x.map(canon).join(',')}]`;
  return `{${Object.entries(x as Record<string, unknown>)
    .map(([k, v]) => `${JSON.stringify(k)}:${canon(v)}`)
    .join(',')}}`;
}

export const digest = (x: unknown): string => createHash('sha256').update(canon(x)).digest('hex');

export type Rng = () => number;
export const rngOf = (seed: number): Rng => mulberry32(seed);
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[(r() * xs.length) | 0]!;
const hex = (r: Rng, n: number) => Array.from({ length: n }, () => ((r() * 16) | 0).toString(16)).join('');

function seg(r: Rng, label: number, dice: number): SegMetrics {
  const hd = r() < 0.03 ? NaN : 1 + r() * 9;
  return {
    label,
    dice,
    iou: dice / (2 - dice),
    precision: Math.min(1, dice + r() * 0.05),
    recall: Math.min(1, dice + r() * 0.05),
    f1: dice,
    tp: (r() * 5000) | 0,
    fp: (r() * 300) | 0,
    fn: (r() * 300) | 0,
    refVoxels: (r() * 6000) | 0,
    predVoxels: (r() * 6000) | 0,
    volumeDiffMl: (r() - 0.5) * 4,
    volumetricSimilarity: 1 - r() * 0.2,
    hd95Mm: hd,
    assdMm: Number.isFinite(hd) ? hd / 4 : NaN,
  };
}

export const MODELS = [
  { name: 'nnUNet-3d', version: '2.1', sha256: 'a'.repeat(64) },
  { name: 'UNet-baseline', version: '1', sha256: 'b'.repeat(64) },
  { name: 'SwinUNETR', version: '0.9', sha256: 'c'.repeat(64) },
];

/**
 * About `n` segmentation records: cases scored by two or three models, some
 * cases scored twice (a re-run), two files, case metadata for every subgroup
 * key, patients with one or two cases, and a few missing values.
 */
export function segRecords(n: number, seed: number): BenchmarkRecord[] {
  const r = rngOf(seed);
  const out: BenchmarkRecord[] = [];
  let i = 0;
  for (let c = 0; out.length < n; c++) {
    const caseId = `case${String(c).padStart(6, '0')}`;
    const meta = {
      ...(r() < 0.9 ? { modality: pick(r, ['CT', 'MR'] as const) } : {}),
      ...(r() < 0.8 ? { manufacturer: pick(r, ['Siemens', 'GE', 'Philips', 'Canon']) } : {}),
      ...(r() < 0.7 ? { contrast: r() < 0.5 } : {}),
      ...(r() < 0.85 ? { sex: pick(r, ['M', 'F', 'O'] as const) } : {}),
      ...(r() < 0.8 ? { ageYears: 18 + ((r() * 72) | 0) } : {}),
      ...(r() < 0.5 ? { sliceThicknessMm: pick(r, [0.625, 1, 2.5, 5]) } : {}),
      ...(r() < 0.6 ? { studyDate: `202${(r() * 5) | 0}0${1 + ((r() * 9) | 0)}1${(r() * 9) | 0}` } : {}),
    };
    const base = 0.7 + r() * 0.25;
    const models = r() < 0.2 ? MODELS : MODELS.slice(0, 2);
    const file = r() < 0.7 ? { datasetName: 'siteA.csv', importId: 'imp-a' } : { datasetName: 'siteB.csv', importId: 'imp-b' };
    for (const model of models) {
      const runs = r() < 0.05 ? 2 : 1;
      for (let run = 0; run < runs; run++) {
        const labels = r() < 0.3 ? [1, 2] : [1];
        const dice = Math.min(0.999, Math.max(0.01, base + (r() - 0.5) * 0.12));
        out.push({
          schema: 'tamias.benchmark.v1',
          id: `imported:${model.name}:${caseId}:${run}`,
          profileId: 'p',
          datasetName: file.datasetName,
          importId: file.importId,
          task: 'segmentation',
          model,
          case: {
            caseId,
            imageName: `${caseId}.nii.gz`,
            caseKey: `case-${hex(r, 16)}`,
            patientId: `P${String(c >> 1).padStart(6, '0')}`,
            ...(Object.keys(meta).length ? { meta } : {}),
          },
          runtime: { provider: pick(r, ['wasm', 'webgpu']), inferMs: r() < 0.02 ? NaN : 50 + r() * 900, totalMs: 100 + r() * 1500 },
          segmentation: labels.map((l) => seg(r, l, l === 1 ? dice : Math.max(0.01, dice - r() * 0.2))),
          createdAt: new Date(Date.UTC(2026, 0, 1) + i++ * 60_000).toISOString(),
          appVersion: '0.15.0',
        });
      }
    }
  }
  return out;
}

/** Reader-to-reader agreement on the records' cases (matched on the case key). */
export function readerCasesFor(records: readonly BenchmarkRecord[], seed: number): ReaderCaseAgreement[] {
  const r = rngOf(seed);
  const keys = [...new Set(records.map((x) => x.case.caseKey!))];
  return keys
    .filter(() => r() < 0.8)
    .map((caseId) => {
      const readers = ['Reader 1', 'Reader 2', 'Reader 3'].filter(() => r() < 0.85);
      const pairDice: ReaderCaseAgreement['pairDice'] = [];
      for (let a = 0; a < readers.length; a++) for (let b = a + 1; b < readers.length; b++) pairDice.push({ a: readers[a]!, b: readers[b]!, value: 0.6 + r() * 0.35 });
      return { caseId, readers, pairDice };
    })
    .filter((c) => c.pairDice.length > 0);
}

/** A table of categorical reads: `k` readers, an AI column, some missing reads, optionally a reference column. */
export function readsTable(n: number, k: number, seed: number, opts: { cats?: string[]; missing?: number; reference?: boolean } = {}): ReadsInput {
  const r = rngOf(seed);
  const cats = opts.cats ?? ['present', 'absent'];
  const miss = opts.missing ?? 0.05;
  const values: (string | null)[][] = [];
  const ai: (string | null)[] = [];
  const reference: (string | null)[] = [];
  for (let i = 0; i < n; i++) {
    const truth = (r() * cats.length) | 0;
    const read = (p: number) => (r() < p ? cats[truth]! : cats[(r() * cats.length) | 0]!);
    values.push(Array.from({ length: k }, () => (r() < miss ? null : read(0.8))));
    ai.push(r() < miss / 2 ? null : read(0.85));
    reference.push(r() < miss / 4 ? null : cats[truth]!);
  }
  return { readers: Array.from({ length: k }, (_, j) => `Reader ${j + 1}`), values, ai, ...(opts.reference ? { reference } : {}) };
}

/** Paired differences like a Dice comparison's. */
export function diffs(n: number, seed: number): number[] {
  const r = rngOf(seed);
  return Array.from({ length: n }, () => (r() - 0.48) * 0.2);
}

const SAMPLE = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

/** `n` monitoring records from the bundled sample, spread over 24 months, two thirds of them on the sample's first model. */
export function monitorRecords(n: number, seed: number): MonitorRecord[] {
  const r = rngOf(seed);
  const out: MonitorRecord[] = [];
  for (let i = 0; i < n; i++) {
    const s = SAMPLE[i % SAMPLE.length]!;
    const t = new Date(Date.UTC(2023, 0, 1) + Math.floor((i / n) * 730 * 86400e3) + ((r() * 86400e3) | 0));
    const iso = t.toISOString().replace(/\.\d+Z$/, 'Z');
    out.push({
      ...s,
      accessionNumber: hex(r, 24),
      examDate: iso,
      aiResult: { ...s.aiResult, ...(r() < 0.66 ? { model: SAMPLE[0]!.aiResult.model } : {}), inferenceDate: iso },
      ...(s.read ? { read: { ...s.read, labelDateTime: iso } } : {}),
    } as MonitorRecord);
  }
  return out;
}

export function runtimeSamples(n: number, seed: number): RuntimeSample[] {
  const r = rngOf(seed);
  return Array.from({ length: n }, (_, i): RuntimeSample => {
    const ok = r() < 0.9;
    return {
      schema: 'tamias.runtime.v1',
      id: `s${i}`,
      at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      model: pick(r, MODELS),
      ok,
      ...(ok ? {} : { error: pick(r, ['out of memory', 'session failed', 'bad input']) }),
      provider: pick(r, ['webgpu', 'wasm']),
      timings: { loadMs: r() * 900, inferMs: r() * 2000, renderMs: r() * 80, totalMs: r() * 3000 },
      env: pick(r, [
        { browser: 'Chrome', browserVersion: '131', os: 'macOS', adapter: 'apple metal-3' },
        { browser: 'Firefox', browserVersion: '133', os: 'Linux' },
        { browser: 'Safari', browserVersion: '18', os: 'iOS' },
      ]),
    } as RuntimeSample;
  });
}
