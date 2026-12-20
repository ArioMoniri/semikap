/**
 * CLAIM 2024 helper (Checklist for Artificial Intelligence in Medical Imaging,
 * 2024 update; Tejani et al., Radiology: Artificial Intelligence 2024).
 *
 * Lists the checklist's topics by section and pre-fills what TAMIAS knows from
 * this benchmark: data sources and acquisition from the DICOM dataset manifest,
 * de-identification status, the reference standard objects, the model's
 * inputs and outputs, the software and environment, the metrics, case flow and
 * failures. Everything else is marked for the authors.
 *
 * The topic wording here is a paraphrase and the items are not numbered as in
 * the published checklist: authors must check each entry against the official
 * CLAIM 2024 document before submission. Pure: the caller passes the inputs.
 */

import type { BenchmarkRecord } from './types';
import type { RuntimeSummaryRow } from './runtime-log';
import type { StoredDicomDataset } from '../datasets/dicom-manifest';
import { exportDeidentificationMethod, exportStudyDate, summarizeDicomManifest } from '../datasets/dicom-manifest';
import type { DatasetLockV2 } from '../datasets/lock';
import type { ModelRecord } from '../registry/model-record';
import { pushTo } from '../collections/group';
import { maxOf, minOf } from '../stats/extent';

export type ClaimStatus = 'filled' | 'partial' | 'authors';

export interface ClaimItem {
  section: string;
  topic: string;
  status: ClaimStatus;
  /** What TAMIAS can say; empty for items only the authors can fill. */
  text: string;
}

export interface ClaimContext {
  models: readonly ModelRecord[];
  records: readonly BenchmarkRecord[];
  runtime: readonly RuntimeSummaryRow[];
  dataset?: StoredDicomDataset;
  lock?: DatasetLockV2;
  environment: ReadonlyArray<[string, string]>;
  appVersion: string;
  /** Give full study dates (YYYYMMDD); by default year and month only. */
  fullStudyDates?: boolean;
}

type Fill = (c: ClaimContext) => { status: ClaimStatus; text: string } | null;

const tally = (rec: Record<string, number>): string =>
  Object.entries(rec)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');

const range = (xs: number[]): string => (xs.length ? `${minOf(xs)} to ${maxOf(xs)}` : '');

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}

function mean(xs: number[]): number {
  const v = xs.filter(Number.isFinite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

const segRecords = (c: ClaimContext) => c.records.filter((r) => r.segmentation?.length);
const clsRecords = (c: ClaimContext) => c.records.filter((r) => r.classification);

const dataSources: Fill = (c) => {
  if (!c.dataset) return null;
  const s = summarizeDicomManifest(c.dataset.manifest);
  const dates = c.dataset.manifest.cases
    .map((x) => exportStudyDate(x.studyDate, c.fullStudyDates))
    .filter((x): x is string => !!x)
    .sort();
  return {
    status: 'partial',
    text:
      `${s.cases} image series (DICOM). Modality: ${tally(s.byModality)}. ` +
      (dates.length ? `Study dates ${dates[0]} to ${dates[dates.length - 1]}. ` : '') +
      'Add the institution(s), how cases were identified, and the time period of collection.',
  };
};

const deidentification: Fill = (c) => {
  if (!c.dataset) return null;
  const s = summarizeDicomManifest(c.dataset.manifest);
  // Coded CID 7050 methods only; free text (which can name people or sites) is reduced to "present".
  const methods = [
    ...new Set(
      c.dataset.manifest.cases
        .map((x) => exportDeidentificationMethod(x.deidentification?.method))
        .filter((m) => m !== 'absent')
    ),
  ];
  return {
    status: s.deidentification.identifiable > 0 || s.deidentification.unknown > 0 ? 'partial' : 'filled',
    text:
      `De-identified per DICOM header: ${s.deidentification['de-identified']} of ${s.cases} series; ` +
      `identifiable attributes present: ${s.deidentification.identifiable}; not stated: ${s.deidentification.unknown}.` +
      (methods.length ? ` Method recorded: ${methods.join('; ')}.` : '') +
      ' All processing ran on the local device; no images left it.',
  };
};

const acquisition: Fill = (c) => {
  if (!c.dataset) return null;
  const cases = c.dataset.manifest.cases;
  const s = summarizeDicomManifest(c.dataset.manifest);
  const scanners = [...new Set(cases.map((x) => [x.manufacturer, x.modelName].filter(Boolean).join(' ')).filter(Boolean))];
  const thick = range(cases.map((x) => x.sliceThicknessMm).filter((x): x is number => x !== undefined));
  const contrast = cases.filter((x) => x.contrast === true).length;
  return {
    status: 'partial',
    text:
      `Manufacturers: ${tally(s.byManufacturer)}. Scanners: ${scanners.join(', ') || 'not recorded'}. ` +
      (thick ? `Slice thickness ${thick} mm. ` : '') +
      `Contrast recorded in ${contrast} of ${cases.length} series. Add the acquisition protocol(s).`,
  };
};

const missingData: Fill = (c) => {
  const failed = c.runtime.reduce((n, r) => n + r.failures, 0);
  const parts: string[] = [];
  if (c.dataset) {
    const s = summarizeDicomManifest(c.dataset.manifest);
    parts.push(`${s.cases - s.withGroundTruth} of ${s.cases} series have no ground truth in the dataset.`);
    const skipped = Object.values(c.dataset.skipped).reduce((a, b) => a + b, 0);
    if (skipped) parts.push(`${skipped} files could not be read as images and were left out.`);
  }
  if (c.runtime.length) parts.push(`${failed} model runs failed (see the runtime log).`);
  return parts.length ? { status: 'partial', text: `${parts.join(' ')} Say how missing data were handled.` } : null;
};

const referenceStandard: Fill = (c) => {
  if (!c.dataset) return null;
  const gt = c.dataset.manifest.cases.filter((x) => x.groundTruthAvailable);
  const kinds = tally(gt.reduce<Record<string, number>>((acc, x) => {
    const k = x.referenceLabelName?.split('-').pop() ?? 'reference';
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {}));
  return {
    status: 'partial',
    text: `Reference standard objects in the dataset: ${kinds || 'none'}. Define the reference standard and why it was chosen.`,
  };
};

const partitions: Fill = (c) => {
  if (!c.lock) return null;
  return {
    status: 'partial',
    text:
      `The evaluation set is locked: ${c.lock.caseCount} cases, case list SHA-256 ${c.lock.caseListSha256.slice(0, 16)}, ` +
      `labels SHA-256 ${c.lock.labelsSha256.slice(0, 16)}. Cases are image series; state whether partitions are disjoint by patient.`,
  };
};

const modelDescription: Fill = (c) => {
  if (!c.models.length) return null;
  return {
    status: 'partial',
    text: c.models
      .map((m) => {
        const io = (t: { name: string; elemTypeName: string; shape: (number | string)[] }[]) =>
          t.map((x) => `${x.name} [${x.shape.join('x')}] ${x.elemTypeName}`.trim()).join('; ') || 'not recorded';
        return `${m.name} ${m.version} (${m.task ?? 'task not recorded'}, ONNX opset ${m.onnx.opset ?? '?'}, SHA-256 ${m.sha256.slice(0, 16)}): inputs ${io(m.onnx.inputs)}; outputs ${io(m.onnx.outputs)}.`;
      })
      .join(' ') + ' Describe the architecture.',
  };
};

const software: Fill = (c) => ({
  status: 'filled',
  text:
    `Evaluated with TAMIAS ${c.appVersion} (onnxruntime-web in the browser). ` +
    c.environment.map(([k, v]) => `${k}: ${v}`).join('; ') +
    '.',
});

const preprocessing: Fill = (c) => {
  const pre = c.models.filter((m) => m.preprocessing);
  if (!pre.length) return null;
  return {
    status: 'partial',
    text: pre.map((m) => `${m.name}: ${JSON.stringify(m.preprocessing)}`).join(' ') + ' Add any preprocessing done before TAMIAS.',
  };
};

const metrics: Fill = (c) => {
  const parts: string[] = [];
  if (segRecords(c).length) parts.push('segmentation: Dice, IoU, HD95, ASSD, volume difference (per label, per case)');
  if (clsRecords(c).length) parts.push('classification: AUROC, AUPRC, sensitivity, specificity, PPV, NPV, Brier score, ECE');
  if (!parts.length) return null;
  return { status: 'filled', text: `Metrics: ${parts.join('; ')}. Surface distances use voxel spacing in mm.` };
};

const flow: Fill = (c) => {
  if (!c.records.length) return null;
  const models = new Map<string, Set<string>>();
  for (const r of c.records) {
    const k = `${r.model.name} ${r.model.version}`;
    const set = models.get(k) ?? new Set<string>();
    for (const id of r.classificationCases?.map((x) => x.caseId) ?? [r.case.caseId]) set.add(id);
    models.set(k, set);
  }
  return {
    status: 'partial',
    text: `Cases scored per model: ${[...models].map(([k, s]) => `${k} ${s.size}`).join(', ')}. Add a flow diagram with exclusions.`,
  };
};

const demographics: Fill = (c) => {
  if (!c.dataset) return null;
  const cases = c.dataset.manifest.cases;
  const sex = tally(cases.reduce<Record<string, number>>((a, x) => ((a[x.sex ?? 'not recorded'] = (a[x.sex ?? 'not recorded'] ?? 0) + 1), a), {}));
  const ages = cases.map((x) => x.ageYears).filter((x): x is number => x !== undefined);
  return {
    status: 'partial',
    text: `Sex: ${sex}. Age: ${ages.length ? `${range(ages)} years (ages over 89 shown as 90)` : 'not recorded'}. Add clinical characteristics.`,
  };
};

const performance: Fill = (c) => {
  const lines: string[] = [];
  const byModel = new Map<string, number[]>();
  for (const r of segRecords(c)) {
    const k = `${r.model.name} ${r.model.version}`;
    pushTo(byModel, k, mean(r.segmentation!.map((s) => s.dice)));
  }
  for (const [k, d] of byModel) lines.push(`${k}: mean Dice ${fmt(mean(d))} over ${d.length} cases`);
  for (const r of clsRecords(c)) {
    lines.push(`${r.model.name} ${r.model.version} on ${r.datasetName}: AUROC ${fmt(r.classification!.auroc)}, n=${r.classification!.n}`);
  }
  if (!lines.length) return null;
  return { status: 'partial', text: `${lines.join('; ')}. Add confidence intervals (TAMIAS reports bootstrap and DeLong intervals in the Leaderboard).` };
};

const failures: Fill = (c) => {
  const seg = segRecords(c)
    .map((r) => ({ r, d: mean(r.segmentation!.map((s) => s.dice)) }))
    .filter((x) => Number.isFinite(x.d))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3);
  const errors = [...new Set(c.runtime.flatMap((r) => r.errors))];
  if (!seg.length && !errors.length) return null;
  const parts: string[] = [];
  if (seg.length) parts.push(`Lowest Dice: ${seg.map((x) => `${x.r.case.caseId} (${x.r.model.name}, ${fmt(x.d)})`).join(', ')}`);
  if (errors.length) parts.push(`run failures: ${errors.join('; ')}`);
  return { status: 'partial', text: `${parts.join('; ')}. Review these cases (Case review in Analysis) and describe the failure modes.` };
};

const ITEMS: ReadonlyArray<{ section: string; topic: string; fill?: Fill }> = [
  { section: 'Title and abstract', topic: 'Identify the study as using AI methods, and name the category of technology' },
  { section: 'Title and abstract', topic: 'Structured summary of design, methods, results and conclusions' },
  { section: 'Introduction', topic: 'Scientific and clinical background, including the intended use and role of the AI' },
  { section: 'Introduction', topic: 'Study objectives and hypotheses' },
  { section: 'Methods: study design', topic: 'Prospective or retrospective study' },
  { section: 'Methods: study design', topic: 'Study goal (model creation, exploratory, feasibility, non-inferiority)' },
  { section: 'Methods: data', topic: 'Data sources', fill: dataSources },
  { section: 'Methods: data', topic: 'Eligibility criteria' },
  { section: 'Methods: data', topic: 'Data preprocessing steps', fill: preprocessing },
  { section: 'Methods: data', topic: 'Selection of data subsets, if applicable' },
  { section: 'Methods: data', topic: 'De-identification methods', fill: deidentification },
  { section: 'Methods: data', topic: 'How missing data were handled', fill: missingData },
  { section: 'Methods: data', topic: 'Image acquisition protocol', fill: acquisition },
  { section: 'Methods: reference standard', topic: 'Definition of the reference standard', fill: referenceStandard },
  { section: 'Methods: reference standard', topic: 'Rationale for choosing the reference standard' },
  { section: 'Methods: reference standard', topic: 'Source of annotations; qualifications and preparation of annotators' },
  { section: 'Methods: reference standard', topic: 'Annotation tools' },
  { section: 'Methods: reference standard', topic: 'Inter- and intra-rater variability, and how it was mitigated' },
  { section: 'Methods: data partitions', topic: 'How data were assigned to partitions; their sizes', fill: partitions },
  { section: 'Methods: data partitions', topic: 'Level at which partitions are disjoint (patient, study, series, image)' },
  { section: 'Methods: model', topic: 'Model description: inputs, outputs, architecture', fill: modelDescription },
  { section: 'Methods: model', topic: 'Software libraries, frameworks and versions', fill: software },
  { section: 'Methods: model', topic: 'Initialisation of model parameters' },
  { section: 'Methods: training', topic: 'Training approach: augmentation, hyperparameters, number of models trained' },
  { section: 'Methods: training', topic: 'How the final model was selected' },
  { section: 'Methods: training', topic: 'Ensembling, if used' },
  { section: 'Methods: evaluation', topic: 'Performance metrics', fill: metrics },
  { section: 'Methods: evaluation', topic: 'Statistical measures of significance and uncertainty' },
  { section: 'Methods: evaluation', topic: 'Robustness or sensitivity analysis' },
  { section: 'Methods: evaluation', topic: 'Methods for explainability or interpretability' },
  { section: 'Methods: evaluation', topic: 'Evaluation on internal and external data; how they differ from training data' },
  { section: 'Results: data', topic: 'Flow of cases, with numbers included and excluded', fill: flow },
  { section: 'Results: data', topic: 'Demographic and clinical characteristics of each partition', fill: demographics },
  { section: 'Results: model performance', topic: 'Performance on every partition, with uncertainty', fill: performance },
  { section: 'Results: model performance', topic: 'Failure analysis of incorrect results', fill: failures },
  { section: 'Discussion', topic: 'Limitations, including potential bias and generalisability' },
  { section: 'Discussion', topic: 'Implications for practice, including intended use and clinical role' },
  { section: 'Other information', topic: 'Registration number and registry' },
  { section: 'Other information', topic: 'Where the full protocol can be accessed' },
  { section: 'Other information', topic: 'Sources of funding and the role of funders' },
  { section: 'Other information', topic: 'Availability of data, code and models', fill: () => ({
    status: 'partial',
    text: 'A TAMIAS reproducibility bundle (definition, reference lock, model records, results, runtime log, checksums) can accompany the paper. State where data and code are available.',
  }) },
];

export function buildClaimChecklist(c: ClaimContext): ClaimItem[] {
  return ITEMS.map((it) => {
    const f = it.fill?.(c) ?? null;
    return { section: it.section, topic: it.topic, status: f?.status ?? 'authors', text: f?.text ?? '' };
  });
}

const STATUS_LABEL: Record<ClaimStatus, string> = {
  filled: 'Filled by TAMIAS',
  partial: 'Partly filled',
  authors: 'For the authors',
};

export function claimChecklistToMarkdown(items: readonly ClaimItem[], generatedAt: string): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const counts = items.reduce<Record<ClaimStatus, number>>((a, i) => ((a[i.status] += 1), a), { filled: 0, partial: 0, authors: 0 });
  const out = [
    '# CLAIM 2024 checklist: draft from TAMIAS',
    '',
    `Generated ${generatedAt}. ${counts.filled} filled, ${counts.partial} partly filled, ${counts.authors} for the authors.`,
    '',
    'Topics paraphrase the Checklist for Artificial Intelligence in Medical Imaging, 2024 update (Tejani et al.,',
    'Radiology: Artificial Intelligence 2024), and are not numbered as in the published checklist. Check every entry',
    'against the official CLAIM 2024 document before submission. TAMIAS fills only what it measured on this device.',
    '',
  ];
  items.forEach((i, k) => {
    if (i.section !== items[k - 1]?.section) {
      out.push(`## ${i.section}`, '', '| Done | Topic | Status | Draft text |', '|---|---|---|---|');
    }
    out.push(`| [${i.status === 'filled' ? 'x' : ' '}] | ${cell(i.topic)} | ${STATUS_LABEL[i.status]} | ${cell(i.text)} |`);
    if (i.section !== items[k + 1]?.section) out.push('');
  });
  return out.join('\n');
}
