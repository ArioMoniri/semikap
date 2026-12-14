#!/usr/bin/env node
/**
 * Generate examples/monitoring/sample.ndjson: 200 synthetic CT head exams
 * (Jan–Jun 2024) scored by a fictional intracranial-haemorrhage triage model,
 * with one injected, scanner-specific drift.
 *
 * Drift: from 2024-04-01 the "Revolution CT" scanner at site-a gets a software
 * update (revo_ct_22 -> revo_ct_23), switches to a sharp kernel (STANDARD ->
 * BONEPLUS) and thinner slices (5 -> 1.25 mm). On those exams the model's
 * specificity drops from 0.94 to 0.45, so its positive rate rises and its
 * agreement with the radiologist falls. Nothing else changes.
 *
 * Everything is synthetic and deterministic (seeded PRNG). No real patient,
 * scanner serial or report is involved. Run: node scripts/gen-monitoring-sample.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'examples', 'monitoring', 'sample.ndjson');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20240101);
const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
const pick = (items) => {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let u = rand() * total;
  for (const [v, w] of items) {
    if ((u -= w) < 0) return v;
  }
  return items[items.length - 1][0];
};
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

const N = 200;
const START = Date.UTC(2024, 0, 2);
const END = Date.UTC(2024, 5, 28);
const DRIFT = Date.UTC(2024, 3, 1);
const DAY = 86_400_000;

const SCANNERS = [
  { key: 'siemens', site: 'site-a', manufacturer: 'Siemens Healthineers', modelName: 'SOMATOM Force', stationName: 'CT-A1', w: 0.35 },
  { key: 'ge', site: 'site-a', manufacturer: 'GE MEDICAL SYSTEMS', modelName: 'Revolution CT', stationName: 'CT-A2', w: 0.35 },
  { key: 'canon', site: 'site-b', manufacturer: 'Canon Medical Systems', modelName: 'Aquilion ONE', stationName: 'CT-B1', w: 0.3 },
];

const times = Array.from({ length: N }, () => START + rand() * (END - START)).sort((a, b) => a - b);
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

const lines = times.map((t, i) => {
  const scanner = pick(SCANNERS.map((s) => [s, s.w]));
  const drifted = scanner.key === 'ge' && t >= DRIFT;
  const acq = {
    siemens: { softwareVersion: 'syngo CT VA50', convolutionKernel: 'Hr38', sliceThickness: 5 },
    ge: drifted
      ? { softwareVersion: 'revo_ct_23', convolutionKernel: 'BONEPLUS', sliceThickness: 1.25 }
      : { softwareVersion: 'revo_ct_22', convolutionKernel: 'STANDARD', sliceThickness: 5 },
    canon: { softwareVersion: 'V10.12', convolutionKernel: 'FC21', sliceThickness: 5 },
  }[scanner.key];
  const diseased = rand() < 0.15;
  const sens = drifted ? 0.92 : 0.9;
  const spec = drifted ? 0.45 : 0.94;
  const aiPositive = diseased ? rand() < sens : rand() > spec;
  const score = aiPositive ? 0.5 + 0.5 * rand() ** 0.7 : 0.5 * rand() ** 1.5;
  const pending = i >= N - 6;
  const readU = rand();
  const readResult = readU < 0.02 ? 'uncertain' : readU < 0.06 ? (diseased ? 'negative' : 'positive') : diseased ? 'positive' : 'negative';
  const adjudicated = !pending && rand() < 0.25 && t < END - 30 * DAY;
  const age = Math.floor(18 + rand() * 75);
  const ageBand = age < 40 ? '18-39' : age < 65 ? '40-64' : age < 80 ? '65-79' : '80+';
  // Pseudonyms: lowercase hex, as a salted hash would give. The patient key
  // reuses four characters of the exam id so it stays 16 hex characters long
  // without drawing more numbers from the PRNG.
  const accessionNumber = hex(24);
  const acrId = `pt-${hex(12)}${accessionNumber.slice(0, 4)}`;
  const rec = {
    schema: 'tamias.monitor.v2',
    accessionNumber,
    acrId,
    examDate: iso(t),
    site: scanner.site,
    modality: 'CT',
    bodyPartExamined: 'HEAD',
    manufacturer: scanner.manufacturer,
    modelName: scanner.modelName,
    stationName: scanner.stationName,
    softwareVersion: acq.softwareVersion,
    kvp: rand() < 0.15 ? 100 : 120,
    sliceThickness: acq.sliceThickness,
    convolutionKernel: acq.convolutionKernel,
    ageBand,
    sex: rand() < 0.5 ? 'F' : 'M',
    aiResult: {
      model: 'ich-triage',
      swVersion: '3.1.0',
      resultIndicator: 'ICH',
      result: aiPositive ? 'positive' : 'negative',
      score: round(score, 3),
      threshold: 0.5,
      inferenceDate: iso(t + 4 * 60_000),
    },
  };
  if (!pending) {
    rec.read = {
      result: readResult,
      source: 'report-rules',
      extractorVersion: 'ich-rules-1.0',
      labelDateTime: iso(t + (0.1 + rand() * 1.9) * DAY),
    };
  }
  // Exposure is logged at site-a only; site-b does not record it (unknown).
  if (scanner.site === 'site-a') rec.aiShownToReader = rand() < 0.8;
  if (adjudicated) {
    rec.truth = {
      result: diseased ? 'positive' : 'negative',
      source: 'adjudication',
      labelDateTime: iso(t + (10 + rand() * 20) * DAY),
    };
  }
  return JSON.stringify(rec);
});

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, lines.join('\n') + '\n');
console.log(`wrote ${lines.length} records to ${out}`);
