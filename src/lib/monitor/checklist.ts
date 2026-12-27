/**
 * Checklist-ready export: maps what TAMIAS knows about a monitored deployment
 * (and, optionally, local benchmark runs) onto items of three reporting
 * guidelines: CLAIM 2024 (Tejani et al., Radiol Artif Intell 2024), STARD-AI
 * (Sounderajah et al., Nat Med 2025) and TRIPOD+AI (Collins et al., BMJ 2024).
 *
 * Each item carries a stable TAMIAS id ("<checklist>:<topic>"), the guideline
 * section, a short paraphrase of the topic, a status (filled / partial /
 * missing) and the evidence TAMIAS can show. The paraphrases are ours, not the
 * checklist text, and the ids are topical rather than the published item
 * numbers, which we could not verify; map them to the official numbering when
 * you complete the checklist.
 *
 * "partial" means TAMIAS has relevant evidence but the item needs the author's
 * judgement (for example, a report-derived reference standard is evidence
 * about the reference standard but is not ground truth). Items TAMIAS can
 * never evidence (ethics, funding, registration, intended use) are "manual".
 */

import type { BenchmarkRecord } from '../benchmark/types';
import { monitorConcordance, type ReferenceKind } from './concordance';
import type { MonitorDriftResult } from './drift';
import type { MonitorRecord } from './schema';
import { minMax } from './stats';
import { SUBGROUP_FIELDS } from './subgroups';
import { count } from '../ui/format';

export const CHECKLIST_NAMES = ['CLAIM 2024', 'STARD-AI', 'TRIPOD+AI'] as const;
export type ChecklistName = (typeof CHECKLIST_NAMES)[number];

export type ItemStatus = 'filled' | 'partial' | 'missing';

export interface ChecklistItem {
  checklist: ChecklistName;
  /** Stable TAMIAS id, "<checklist>:<topic>". Not the published item number. */
  id: string;
  section: string;
  /** Short paraphrase of what the item asks for. */
  topic: string;
  status: ItemStatus;
  evidence: string | null;
  /** Whether TAMIAS can ever supply evidence ("auto") or the author must ("manual"). */
  fillable: 'auto' | 'manual';
}

export interface Checklist {
  schema: 'tamias.checklist.v1';
  generatedAt: string;
  note: string;
  items: ChecklistItem[];
}

export interface ChecklistInput {
  monitorRecords: readonly MonitorRecord[];
  /** Reference the report compares the AI with. */
  reference: ReferenceKind;
  /**
   * The report's own drift result (same windows and parameters), or null when
   * drift was not computed. Passed in, never recomputed, so the checklist
   * quotes the same alarms as the report.
   */
  drift: MonitorDriftResult | null;
  benchmarkRecords?: readonly BenchmarkRecord[];
  generatedAt?: string;
}

const CHECKLIST_NOTE =
  'Item ids are TAMIAS topic keys and topics are short paraphrases, not the checklist text or official item numbers. ' +
  'Check each item against the published CLAIM 2024, STARD-AI and TRIPOD+AI checklists. ' +
  'Labels extracted from radiology reports are agreement with the report, not ground truth.';

/** Evidence a set of items draws on; null when TAMIAS has nothing to show. */
interface Evidence {
  dataSources: string | null;
  setting: string | null;
  acquisition: string | null;
  deidentification: string | null;
  demographics: string | null;
  missingData: string | null;
  referenceStandard: string | null;
  readerExposure: string | null;
  model: string | null;
  threshold: string | null;
  flow: string | null;
  crossTab: string | null;
  accuracy: string | null;
  uncertainty: string | null;
  indeterminate: string | null;
  subgroups: string | null;
  discordance: string | null;
  monitoring: string | null;
  labelLag: string | null;
  sampleSize: string | null;
  inputs: string | null;
}

function f3(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3) : 'n/a';
}

function ci(e: { estimate: number; low: number; high: number }): string {
  return `${f3(e.estimate)} (95% CI ${f3(e.low)}-${f3(e.high)})`;
}

function uniq(values: (string | undefined)[]): string[] {
  return [...new Set(values.filter((v): v is string => !!v))].sort();
}

function counts(values: (string | undefined)[]): string {
  const m = new Map<string, number>();
  for (const v of values) m.set(v ?? 'unknown', (m.get(v ?? 'unknown') ?? 0) + 1);
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, n]) => `${k} ${n}`).join(', ');
}

function range(nums: (number | undefined)[]): string | null {
  const v = nums.filter((n): n is number => n !== undefined);
  if (v.length === 0) return null;
  const { min: lo, max: hi } = minMax(v)!;
  return lo === hi ? String(lo) : `${lo}-${hi}`;
}

function gatherEvidence(input: ChecklistInput): Evidence {
  const recs = input.monitorRecords;
  const bench = input.benchmarkRecords ?? [];
  const none: Evidence = {
    dataSources: null,
    setting: null,
    acquisition: null,
    deidentification: null,
    demographics: null,
    missingData: null,
    referenceStandard: null,
    readerExposure: null,
    model: null,
    threshold: null,
    flow: null,
    crossTab: null,
    accuracy: null,
    uncertainty: null,
    indeterminate: null,
    subgroups: null,
    discordance: null,
    monitoring: null,
    labelLag: null,
    sampleSize: null,
    inputs: null,
  };
  if (recs.length === 0) {
    if (bench.length === 0) return none;
    const models = uniq(bench.map((b) => `${b.model.name} ${b.model.version} (sha256 ${b.model.sha256.slice(0, 12) || 'n/a'})`));
    return { ...none, model: `Benchmark runs: ${bench.length}; models: ${models.join('; ')}.` };
  }
  const sorted = [...recs].sort((a, b) => Date.parse(a.examDate) - Date.parse(b.examDate));
  const first = sorted[0]!.examDate.slice(0, 10);
  const last = sorted[sorted.length - 1]!.examDate.slice(0, 10);
  const sites = uniq(recs.map((r) => r.site));
  const scanners = uniq(recs.map((r) => [r.manufacturer, r.modelName].filter(Boolean).join(' ') || undefined));
  const software = uniq(recs.map((r) => r.softwareVersion));
  const kernels = uniq(recs.map((r) => r.convolutionKernel));
  const conc = monitorConcordance(recs, { reference: input.reference });
  const truth = monitorConcordance(recs, { reference: 'truth' });
  const ref = input.reference === 'truth' ? 'truth' : 'read';
  const ex = conc.excluded;
  const readSources = counts(recs.filter((r) => r.read).map((r) => r.read!.source));
  const extractors = uniq(recs.map((r) => r.read?.extractorVersion));
  const shownKnown = recs.filter((r) => r.aiShownToReader !== undefined);
  const shown = shownKnown.filter((r) => r.aiShownToReader).length;
  const models = uniq(recs.map((r) => `${r.aiResult.model} ${r.aiResult.swVersion}${r.aiResult.resultIndicator ? ` (${r.aiResult.resultIndicator})` : ''}`));
  const hashes = uniq(bench.map((b) => (b.model.sha256 ? `${b.model.name} ${b.model.version} sha256 ${b.model.sha256.slice(0, 12)}` : undefined)));
  const thresholds = uniq(recs.map((r) => (r.aiResult.threshold !== undefined ? String(r.aiResult.threshold) : undefined)));
  const withScore = recs.filter((r) => r.aiResult.score !== undefined).length;
  const dicomFields = ['manufacturer', 'modelName', 'softwareVersion', 'kvp', 'sliceThickness', 'convolutionKernel', 'ageBand', 'sex'] as const;
  const completeness = dicomFields
    .map((f) => `${f} ${Math.round((100 * recs.filter((r) => r[f] !== undefined).length) / recs.length)}%`)
    .join(', ');
  const drift = input.drift;
  const lag = drift?.performance.labelLag;
  const t = conc.table;

  return {
    dataSources: `${count(recs.length, 'exam')} from ${sites.length ? count(sites.length, 'site') : 'an unrecorded number of sites'}${sites.length ? ` (${sites.join(', ')})` : ''}, exam dates ${first} to ${last}; consecutive AI transactions as logged locally.`,
    setting: sites.length ? `Sites: ${sites.join(', ')}; exam dates ${first} to ${last}.` : `Exam dates ${first} to ${last}; site not recorded.`,
    acquisition: scanners.length
      ? `Scanners: ${scanners.join('; ')}. Software versions: ${software.join(', ') || 'not recorded'}. Kernels: ${kernels.join(', ') || 'not recorded'}. kVp ${range(recs.map((r) => r.kvp)) ?? 'not recorded'}; slice thickness ${range(recs.map((r) => r.sliceThickness)) ?? 'not recorded'} mm.`
      : null,
    deidentification:
      'Records hold pseudonymised accession, patient and physician keys, age bands, sex, race and ethnicity; no names, birth dates, exact ages, report text or device serial numbers. Fields named like direct identifiers are rejected. accessionNumber, acrId and read.physicianId must look like hashes (16-128 lowercase hex characters, optionally prefixed); raw accession numbers, MRNs and DICOM UIDs fail this check, but a format check cannot prove a value was hashed. In-app pseudonymisation is a SHA-256 with a per-profile random salt that stays on this device and is not exported. All processing is on the local device.',
    demographics: `Age bands: ${counts(recs.map((r) => r.ageBand))}. Sex: ${counts(recs.map((r) => r.sex))}.`,
    missingData: `Field completeness: ${completeness}. Reads missing for ${count(ex.referenceMissing, 'exam')}, uncertain for ${ex.referenceUncertain}; AI indeterminate ${ex.aiIndeterminate}, failed ${ex.aiFailed}. Exams with missing labels are excluded from agreement statistics, not imputed. Failed AI outputs count as negative calls (a miss when the reference is positive).`,
    referenceStandard: `${input.reference === 'truth' ? `Reference for concordance is adjudicated truth (n = ${truth.n}); radiologist reads are also recorded` : 'Reference for concordance is the radiologist read'} (${readSources || 'none recorded'}${extractors.length ? `; extractor versions ${extractors.join(', ')}` : ''}). Report-derived labels measure agreement with the report and are not ground truth. Adjudicated truth is available for ${count(truth.n, 'exam')}.`,
    readerExposure: shownKnown.length
      ? `Whether the AI output was shown to the reader is recorded for ${shownKnown.length} of ${count(recs.length, 'exam')} (shown in ${shown}). Where it was shown, agreement may be inflated by automation bias.`
      : null,
    model: `AI: ${models.join('; ')}.${hashes.length ? ` Benchmarked model files: ${hashes.join('; ')}.` : ''}`,
    threshold: thresholds.length
      ? `Operating ${thresholds.length === 1 ? 'threshold' : 'thresholds'} in force: ${thresholds.join(', ')}; raw scores present for ${withScore} of ${count(recs.length, 'exam')}.`
      : null,
    flow: `${count(recs.length, 'exam')} with an AI output; excluded from agreement: ${ex.aiIndeterminate} indeterminate AI results, ${ex.referenceUncertain} with an uncertain read, ${ex.referenceMissing} with no read yet; ${ex.aiFailed} failed AI results counted as negative; ${conc.n} analysed.`,
    crossTab: `AI+/${ref}+ ${t.a}, AI+/${ref}- ${t.b}, AI-/${ref}+ ${t.c}, AI-/${ref}- ${t.d} (n = ${conc.n}).`,
    accuracy: `Agreement ${ci(conc.agreement)}; PPA ${ci(conc.ppa)}; NPA ${ci(conc.npa)}; Cohen's kappa ${f3(conc.kappa.kappa)} (95% CI ${f3(conc.kappa.low)}-${f3(conc.kappa.high)}); PABAK ${f3(conc.pabak)}.${truth.n > 0 ? ` Against adjudicated truth (n = ${truth.n}): sensitivity ${ci(truth.ppa)}, specificity ${ci(truth.npa)}.` : ''}`,
    uncertainty: 'Wilson score 95% intervals for proportions; asymptotic standard error (Fleiss-Cohen-Everitt) for kappa, and the SAS/statsmodels variance for weighted kappa.',
    indeterminate: `AI indeterminate ${ex.aiIndeterminate}, AI failed ${ex.aiFailed}, uncertain reads ${ex.referenceUncertain}; all excluded from the 2x2 table and reported separately.`,
    subgroups: `Agreement, PPA, NPA and AI positive rate available by ${SUBGROUP_FIELDS.join(', ')} with Wilson CIs; subgroups below the minimum n are suppressed and subgroups whose CI excludes the overall estimate are flagged.`,
    discordance: `${conc.aiPositiveReferenceNegative.length} AI-positive/${ref}-negative and ${conc.aiNegativeReferencePositive.length} AI-negative/${ref}-positive exams listed for review.`,
    monitoring: drift
      ? `Baseline ${count(drift.windows.baseline, 'exam')} vs monitoring ${count(drift.windows.monitoring, 'exam')}. Input, output and performance drift checked (chi-square, PSI, KS, Bernoulli CUSUM, Page-Hinkley): ${count(drift.alarms.filter((a) => a.severity === 'alarm').length, 'alarm')}, ${count(drift.alarms.filter((a) => a.severity === 'warning').length, 'warning')}. Model versions seen: ${models.join('; ')}.`
      : null,
    labelLag: lag && lag.labelled > 0 ? `Read labels arrived a median ${lag.medianDays.toFixed(1)} days after the exam (90th percentile ${lag.p90Days.toFixed(1)} days); ${count(lag.pending, 'exam')} still without a read.` : null,
    sampleSize: `${count(recs.length, 'exam')} (${conc.n} with binary AI result and read); no sample-size calculation is made by TAMIAS.`,
    inputs: `Input metadata tracked per exam: ${dicomFields.join(', ')}.`,
  };
}

type EvidenceKey = keyof Evidence;

interface ItemSpec {
  checklist: ChecklistName;
  topicKey: string;
  section: string;
  topic: string;
  /** Evidence keys; absent = manual item. */
  from?: EvidenceKey[];
  /** Cap the status at "partial" even when evidence exists. */
  partial?: boolean;
}

const SPECS: readonly ItemSpec[] = [
  // CLAIM 2024
  { checklist: 'CLAIM 2024', topicKey: 'intended-use', section: 'Introduction', topic: 'Clinical role and intended use of the AI' },
  { checklist: 'CLAIM 2024', topicKey: 'study-design', section: 'Methods: study design', topic: 'Prospective or retrospective design and study goal' },
  { checklist: 'CLAIM 2024', topicKey: 'data-sources', section: 'Methods: data', topic: 'Data sources, sites and dates', from: ['dataSources'] },
  { checklist: 'CLAIM 2024', topicKey: 'eligibility', section: 'Methods: data', topic: 'Inclusion and exclusion criteria' },
  { checklist: 'CLAIM 2024', topicKey: 'acquisition', section: 'Methods: data', topic: 'Imaging equipment and acquisition parameters', from: ['acquisition'] },
  { checklist: 'CLAIM 2024', topicKey: 'de-identification', section: 'Methods: data', topic: 'De-identification', from: ['deidentification'] },
  { checklist: 'CLAIM 2024', topicKey: 'missing-data', section: 'Methods: data', topic: 'Handling of missing data', from: ['missingData'] },
  { checklist: 'CLAIM 2024', topicKey: 'reference-standard', section: 'Methods: reference standard', topic: 'Definition and source of the reference standard', from: ['referenceStandard'], partial: true },
  { checklist: 'CLAIM 2024', topicKey: 'reference-rationale', section: 'Methods: reference standard', topic: 'Rationale for the reference standard and annotator qualifications' },
  { checklist: 'CLAIM 2024', topicKey: 'model', section: 'Methods: model', topic: 'Model identity and version', from: ['model'], partial: true },
  { checklist: 'CLAIM 2024', topicKey: 'metrics', section: 'Methods: evaluation', topic: 'Performance metrics and operating point', from: ['accuracy', 'threshold'] },
  { checklist: 'CLAIM 2024', topicKey: 'uncertainty', section: 'Methods: evaluation', topic: 'Statistical measures of uncertainty', from: ['uncertainty'] },
  { checklist: 'CLAIM 2024', topicKey: 'robustness', section: 'Methods: evaluation', topic: 'Robustness, subgroup and drift analysis', from: ['subgroups', 'monitoring'] },
  { checklist: 'CLAIM 2024', topicKey: 'external-testing', section: 'Methods: evaluation', topic: 'Testing on data external to model development', from: ['dataSources'], partial: true },
  { checklist: 'CLAIM 2024', topicKey: 'case-flow', section: 'Results: data', topic: 'Flow of cases and exclusions', from: ['flow'] },
  { checklist: 'CLAIM 2024', topicKey: 'demographics', section: 'Results: data', topic: 'Demographic and technical characteristics', from: ['demographics', 'acquisition'] },
  { checklist: 'CLAIM 2024', topicKey: 'performance', section: 'Results: performance', topic: 'Performance estimates with precision', from: ['accuracy'] },
  { checklist: 'CLAIM 2024', topicKey: 'failure-analysis', section: 'Results: performance', topic: 'Analysis of misclassified cases', from: ['discordance'], partial: true },
  { checklist: 'CLAIM 2024', topicKey: 'limitations', section: 'Discussion', topic: 'Limitations, including reference-standard limitations' },
  { checklist: 'CLAIM 2024', topicKey: 'registration', section: 'Other information', topic: 'Registration and protocol access' },
  { checklist: 'CLAIM 2024', topicKey: 'funding', section: 'Other information', topic: 'Funding and conflicts of interest' },
  // STARD-AI
  { checklist: 'STARD-AI', topicKey: 'study-design', section: 'Methods: study design', topic: 'Study design and data collection plan' },
  { checklist: 'STARD-AI', topicKey: 'eligibility', section: 'Methods: participants', topic: 'Eligibility criteria and how participants were identified' },
  { checklist: 'STARD-AI', topicKey: 'setting', section: 'Methods: participants', topic: 'Setting, locations and dates', from: ['setting'] },
  { checklist: 'STARD-AI', topicKey: 'data-acquisition', section: 'Methods: data', topic: 'Devices and acquisition of the input data', from: ['acquisition'] },
  { checklist: 'STARD-AI', topicKey: 'index-test', section: 'Methods: test methods', topic: 'Index test (AI) identity, version and output', from: ['model'] },
  { checklist: 'STARD-AI', topicKey: 'index-threshold', section: 'Methods: test methods', topic: 'Positivity threshold of the index test', from: ['threshold'] },
  { checklist: 'STARD-AI', topicKey: 'reference-standard', section: 'Methods: test methods', topic: 'Reference standard and its rationale', from: ['referenceStandard'], partial: true },
  { checklist: 'STARD-AI', topicKey: 'blinding', section: 'Methods: test methods', topic: 'Whether readers of the reference saw the index test result', from: ['readerExposure'], partial: true },
  { checklist: 'STARD-AI', topicKey: 'statistics', section: 'Methods: analysis', topic: 'Accuracy measures and uncertainty methods', from: ['uncertainty'] },
  { checklist: 'STARD-AI', topicKey: 'missing-data', section: 'Methods: analysis', topic: 'Handling of indeterminate and missing results', from: ['indeterminate', 'missingData'] },
  { checklist: 'STARD-AI', topicKey: 'participant-flow', section: 'Results: participants', topic: 'Flow of participants (diagram counts)', from: ['flow'] },
  { checklist: 'STARD-AI', topicKey: 'baseline-characteristics', section: 'Results: participants', topic: 'Demographic and clinical characteristics', from: ['demographics'] },
  { checklist: 'STARD-AI', topicKey: 'test-reference-interval', section: 'Results: participants', topic: 'Time between index test and reference standard', from: ['labelLag'] },
  { checklist: 'STARD-AI', topicKey: 'cross-tabulation', section: 'Results: test results', topic: 'Cross tabulation of index test by reference', from: ['crossTab'] },
  { checklist: 'STARD-AI', topicKey: 'accuracy-estimates', section: 'Results: test results', topic: 'Estimates of diagnostic accuracy with precision', from: ['accuracy'] },
  { checklist: 'STARD-AI', topicKey: 'subgroups-fairness', section: 'Results: test results', topic: 'Performance across subgroups (bias and fairness)', from: ['subgroups'] },
  { checklist: 'STARD-AI', topicKey: 'limitations', section: 'Discussion', topic: 'Limitations and sources of bias' },
  { checklist: 'STARD-AI', topicKey: 'registration', section: 'Other information', topic: 'Registration and protocol' },
  { checklist: 'STARD-AI', topicKey: 'funding', section: 'Other information', topic: 'Funding and role of funders' },
  // TRIPOD+AI
  { checklist: 'TRIPOD+AI', topicKey: 'objectives', section: 'Introduction', topic: 'Objectives and intended use of the model' },
  { checklist: 'TRIPOD+AI', topicKey: 'data-sources', section: 'Methods: data', topic: 'Data sources and dates of data collection', from: ['dataSources'] },
  { checklist: 'TRIPOD+AI', topicKey: 'setting', section: 'Methods: participants', topic: 'Study setting and centres', from: ['setting'] },
  { checklist: 'TRIPOD+AI', topicKey: 'eligibility', section: 'Methods: participants', topic: 'Eligibility criteria' },
  { checklist: 'TRIPOD+AI', topicKey: 'outcome', section: 'Methods: outcome', topic: 'Outcome definition and how it was assessed', from: ['referenceStandard'], partial: true },
  { checklist: 'TRIPOD+AI', topicKey: 'predictors', section: 'Methods: predictors', topic: 'Inputs used by the model', from: ['inputs'], partial: true },
  { checklist: 'TRIPOD+AI', topicKey: 'sample-size', section: 'Methods: sample size', topic: 'Sample size and its justification', from: ['sampleSize'], partial: true },
  { checklist: 'TRIPOD+AI', topicKey: 'missing-data', section: 'Methods: missing data', topic: 'Handling of missing data', from: ['missingData'] },
  { checklist: 'TRIPOD+AI', topicKey: 'performance-measures', section: 'Methods: analysis', topic: 'Performance measures and uncertainty', from: ['uncertainty'] },
  { checklist: 'TRIPOD+AI', topicKey: 'fairness', section: 'Methods: fairness', topic: 'Methods to assess performance across groups', from: ['subgroups'] },
  { checklist: 'TRIPOD+AI', topicKey: 'model-output', section: 'Methods: model output', topic: 'Model output and operating threshold', from: ['threshold'] },
  { checklist: 'TRIPOD+AI', topicKey: 'ethics', section: 'Methods: ethics', topic: 'Ethical approval and consent' },
  { checklist: 'TRIPOD+AI', topicKey: 'participants', section: 'Results: participants', topic: 'Participant flow and characteristics', from: ['flow', 'demographics'] },
  { checklist: 'TRIPOD+AI', topicKey: 'model-performance', section: 'Results: performance', topic: 'Model performance with CIs, overall and by group', from: ['accuracy', 'subgroups'] },
  { checklist: 'TRIPOD+AI', topicKey: 'model-updating', section: 'Results: model updating', topic: 'Monitoring, model versions and updating', from: ['monitoring'] },
  { checklist: 'TRIPOD+AI', topicKey: 'open-science', section: 'Open science', topic: 'Funding, conflicts, protocol, registration, data and code sharing' },
  { checklist: 'TRIPOD+AI', topicKey: 'patient-involvement', section: 'Patient and public involvement', topic: 'Patient and public involvement' },
];

/** Build the checklist from local records; pure and deterministic given `generatedAt`. */
export function buildChecklist(input: ChecklistInput): Checklist {
  const ev = gatherEvidence(input);
  const items: ChecklistItem[] = SPECS.map((s) => {
    const base = { checklist: s.checklist, id: `${s.checklist}:${s.topicKey}`, section: s.section, topic: s.topic };
    if (!s.from) return { ...base, status: 'missing', evidence: null, fillable: 'manual' };
    const parts = s.from.map((k) => ev[k]).filter((v): v is string => v !== null);
    if (parts.length === 0) return { ...base, status: 'missing', evidence: null, fillable: 'auto' };
    const complete = parts.length === s.from.length && !s.partial;
    return { ...base, status: complete ? 'filled' : 'partial', evidence: parts.join(' '), fillable: 'auto' };
  });
  return { schema: 'tamias.checklist.v1', generatedAt: input.generatedAt ?? new Date().toISOString(), note: CHECKLIST_NOTE, items };
}

/** Status counts for a checklist. */
export function checklistCounts(c: Checklist): Record<ItemStatus, number> {
  const out: Record<ItemStatus, number> = { filled: 0, partial: 0, missing: 0 };
  for (const i of c.items) out[i.status]++;
  return out;
}

/** JSON export with status counts. */
export function checklistToJson(c: Checklist): string {
  return JSON.stringify({ ...c, counts: checklistCounts(c) }, null, 2);
}
