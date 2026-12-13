/**
 * Model card addendum: the local results of one model on this device, as
 * Markdown to append to the developer's model card. It reports what was
 * measured here (segmentation and classification scores, results by subgroup,
 * runtime per environment, the data it was run on) and says plainly what was
 * not measured. Pure: the caller passes `generatedAt`.
 */

import type { StoredDicomDataset } from '../datasets/dicom-manifest';
import { summarizeDicomManifest } from '../datasets/dicom-manifest';
import type { RuntimeSummaryRow } from '../benchmark/runtime-log';
import type { BenchmarkModelRef, BenchmarkRecord } from '../benchmark/types';
import { pushTo } from '../collections/group';

export interface AddendumInput {
  model: BenchmarkModelRef;
  /** All records; only this model's (same SHA-256, or same name and version) are used. */
  records: readonly BenchmarkRecord[];
  runtime?: readonly RuntimeSummaryRow[];
  dataset?: StoredDicomDataset;
  generatedAt: string;
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : 'n/a';
}

function mean(xs: number[]): number {
  const v = xs.filter(Number.isFinite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

function median(xs: number[]): number {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function table(head: string[], rows: string[][]): string[] {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)];
}

/** Records of one model: same hash, or same name and version when no hash was recorded. */
export function recordsOfModel(records: readonly BenchmarkRecord[], m: BenchmarkModelRef): BenchmarkRecord[] {
  return records.filter((r) =>
    m.sha256 && r.model.sha256 ? r.model.sha256 === m.sha256 : r.model.name === m.name && r.model.version === m.version
  );
}

export function modelCardAddendum(input: AddendumInput): string {
  const { model } = input;
  const recs = recordsOfModel(input.records, model);
  const seg = recs.filter((r) => r.task === 'segmentation' && r.segmentation?.length);
  const cls = recs.filter((r) => r.classification);
  const runtime = (input.runtime ?? []).filter((r) => r.model === `${model.name} ${model.version}`);
  const notMeasured: string[] = [];

  const out: string[] = [
    `# Local results addendum: ${model.name} ${model.version}`,
    '',
    `- **Model SHA-256:** ${model.sha256 || 'not recorded'}`,
    `- **Generated:** ${input.generatedAt}`,
    `- **Scored runs:** ${recs.length}`,
    '',
    'These results were measured with TAMIAS on this device, on local data. They describe how this model',
    'behaved here; they are not a claim of clinical performance. For research use only.',
    '',
  ];

  if (seg.length) {
    const perCase = seg.map((r) => ({
      r,
      dice: mean(r.segmentation!.map((s) => s.dice)),
      hd95: mean(r.segmentation!.map((s) => s.hd95Mm)),
      assd: mean(r.segmentation!.map((s) => s.assdMm)),
      vol: mean(r.segmentation!.map((s) => s.volumeDiffMl)),
    }));
    const datasets = [...new Set(seg.map((r) => r.datasetName))];
    out.push('## Segmentation', '');
    out.push(`${seg.length} case${seg.length === 1 ? '' : 's'} on ${datasets.map(cell).join(', ')}. Per-case means over labels, then over cases.`, '');
    out.push(
      ...table(
        ['Metric', 'Mean', 'Median'],
        [
          ['Dice', fmt(mean(perCase.map((c) => c.dice))), fmt(median(perCase.map((c) => c.dice)))],
          ['HD95 (mm)', fmt(mean(perCase.map((c) => c.hd95)), 2), fmt(median(perCase.map((c) => c.hd95)), 2)],
          ['ASSD (mm)', fmt(mean(perCase.map((c) => c.assd)), 2), fmt(median(perCase.map((c) => c.assd)), 2)],
          ['Volume difference (mL)', fmt(mean(perCase.map((c) => c.vol)), 2), fmt(median(perCase.map((c) => c.vol)), 2)],
        ]
      ),
      ''
    );
    const worst = [...perCase].filter((c) => Number.isFinite(c.dice)).sort((a, b) => a.dice - b.dice).slice(0, 3);
    if (worst.length) {
      out.push(`Lowest Dice: ${worst.map((c) => `${cell(c.r.case.caseId)} (${fmt(c.dice)})`).join(', ')}.`, '');
    }

    const groups = new Map<string, number[]>();
    for (const c of perCase) {
      const m = c.r.case.meta;
      if (!m) continue;
      const keys = [
        m.modality && `Modality: ${m.modality}`,
        m.manufacturer && `Manufacturer: ${m.manufacturer}`,
        m.contrast !== undefined && `Contrast: ${m.contrast ? 'yes' : 'no'}`,
        m.sex && `Sex: ${m.sex}`,
      ].filter((k): k is string => !!k);
      for (const k of keys) pushTo(groups, k, c.dice);
    }
    if (groups.size) {
      out.push('### By subgroup', '');
      out.push(...table(['Subgroup', 'Cases', 'Mean Dice'], [...groups].sort().map(([k, v]) => [k, String(v.length), fmt(mean(v))])), '');
    } else {
      notMeasured.push('results by subgroup (no case carries DICOM metadata)');
    }
  }

  if (cls.length) {
    out.push('## Classification', '');
    out.push(
      ...table(
        ['Dataset', 'n', 'Positives', 'AUROC', 'AUPRC', 'Threshold', 'Sensitivity', 'Specificity', 'ECE'],
        cls.map((r) => {
          const c = r.classification!;
          return [r.datasetName, String(c.n), String(c.positives), fmt(c.auroc), fmt(c.auprc), fmt(c.threshold, 2), fmt(c.sensitivity), fmt(c.specificity), fmt(c.ece)];
        })
      ),
      ''
    );
  }
  if (!seg.length && !cls.length) notMeasured.push('accuracy (no scored segmentation or classification runs)');

  if (runtime.length) {
    out.push('## Runtime', '');
    out.push(
      ...table(
        ['Environment', 'Runs', 'Failed', 'Load (ms)', 'Inference (ms)', 'Total (ms)', 'Total, 95th pct (ms)'],
        runtime.map((r) => [
          r.environment,
          String(r.runs),
          r.failures ? `${r.failures} (${Math.round(r.failureRate * 100)}%)` : '0',
          fmt(r.median.loadMs, 0),
          fmt(r.median.inferMs, 0),
          fmt(r.median.totalMs, 0),
          fmt(r.p95.totalMs, 0),
        ])
      ),
      ''
    );
    const errors = [...new Set(runtime.flatMap((r) => r.errors))];
    if (errors.length) out.push(`Failures: ${errors.map(cell).join('; ')}.`, '');
  } else {
    notMeasured.push('runtime (no logged runs of this model)');
  }

  if (input.dataset) {
    const s = summarizeDicomManifest(input.dataset.manifest);
    const tally = (rec: Record<string, number>) => Object.entries(rec).map(([k, n]) => `${k} ${n}`).join(', ');
    out.push('## Local data', '');
    out.push(
      `Dataset manifest "${cell(input.dataset.manifest.name)}": ${s.cases} series, ${s.withGroundTruth} with ground truth;`,
      `modality ${tally(s.byModality)}; manufacturer ${tally(s.byManufacturer)}.`,
      ''
    );
  }

  if (notMeasured.length) {
    out.push('## Not measured here', '');
    for (const n of notMeasured) out.push(`- ${n[0]!.toUpperCase()}${n.slice(1)}.`);
    out.push('');
  }
  return out.join('\n');
}
