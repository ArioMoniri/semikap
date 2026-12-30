/**
 * Standalone printable HTML benchmark report (Phase 2).
 *
 * Renders a self-contained HTML document (no external stylesheets, scripts,
 * fonts, or images) summarizing one local profile's benchmark runs. The output
 * is safe to save to disk and open/print in any browser. All interpolated text
 * is HTML-escaped. Pure: no DOM, network, or filesystem access.
 */

import type { BenchmarkRecord } from './types';
import type { MonitoringReport } from '../monitor/report';
import { METRIC_LABELS } from '../monitor/subgroups';
import { minMax } from '../monitor/stats';
import { READER_BAND_NOTE, type ModelAgainstReaders, type ReaderBand } from '../agreement/reader-band';
import type { ModelRecord } from '../registry/model-record';
import type { StoredDicomDataset } from '../datasets/dicom-manifest';
import { exportStudyDate, summarizeDicomManifest } from '../datasets/dicom-manifest';
import type { RuntimeSummaryRow } from './runtime-log';
import { firingTitle, isCustomRuleKey } from '../monitor/alert-rules';
import type { AnswerReport } from './answer';
import { setAsideText, splitText } from './result-sets';
import { casePairing } from '../eval/compare-records';
import { comparedText, decisionLabel, type StopRuleEntry } from '../monitor/stop-rules';
import { formatP } from '../ui/format';
import { maxOf } from '../stats/extent';

/** One row of the model-comparison table, pre-aggregated by the caller. */
export interface ReportSummaryRow {
  modelName: string;
  modelVersion: string;
  cases: number;
  meanDice: number;
  meanIou: number;
  meanHd95Mm: number;
  meanAssdMm: number;
  meanInferMs: number;
}

/** Everything the report needs; records drive the count, summary the table. */
export interface ReportInput {
  profileName: string;
  generatedAt: string;
  records: BenchmarkRecord[];
  /** Repeated results for the same model and case left out of `records` (newestPerCase). */
  setAside?: number;
  /** Of `setAside`, those from an earlier file than the result that counts. */
  setAsideFromOtherFile?: number;
  /** Which results files count, when there was a choice ("Counting results from …"). */
  countedFrom?: string;
  summary: ReportSummaryRow[];
  /** Optional real-world monitoring section (concordance, drift, subgroups, checklist). */
  monitoring?: MonitoringReport;
  /** Optional: the comparison's verdict (the Leaderboard's answer), first in the report. */
  verdict?: AnswerReport;
  /** Optional: reader-to-reader agreement, and each model set against it. */
  readerVariability?: { band: ReaderBand; models: ModelAgainstReaders[] };
  /** Registered models (metadata section). */
  models?: ModelRecord[];
  /** Dataset manifest built from DICOM headers (data summary section). */
  dataset?: StoredDicomDataset;
  /** Runtime by model and environment. */
  runtime?: RuntimeSummaryRow[];
  /** Where this report was made: label/value rows (browser, OS, provider, app version). */
  environment?: Array<[string, string]>;
  /** List every case-level output (one row per record and label). */
  caseLevel?: boolean;
  /** Show full study dates (YYYYMMDD); by default the data section shows year and month. */
  fullStudyDates?: boolean;
}

/** The comparison's verdict: chip, sentence, how it was decided, headline measures. */
function verdictHtml(v: AnswerReport): string {
  const out = [
    '<h2>Answer</h2>',
    `<p><strong>${escapeHtml(v.chip)}.</strong> ${escapeHtml(v.sentence)}</p>`,
    `<p class="note">${escapeHtml(v.decidedLabel)}: ${escapeHtml(v.decided)}</p>`,
  ];
  const notes = [...v.caveats, ...v.notes];
  if (notes.length) out.push(`<ul class="note">${notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`);
  out.push(
    '<table>',
    `<thead><tr>${v.head.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>`,
    `<tbody>${v.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>`,
    '</table>',
  );
  return out.join('\n');
}

/** Case-level rows are capped so a very large run still opens and prints. */
const CASE_ROW_LIMIT = 2000;

/** Escape the five HTML-significant characters so `s` is safe in text/attributes. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Format a number for display, guarding NaN/Infinity as an em dash. */
function fmt(n: number, digits: number): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

/** Build one `<tr>` for the comparison table from a summary row. */
function summaryRowHtml(row: ReportSummaryRow): string {
  const cells = [
    escapeHtml(row.modelName),
    escapeHtml(row.modelVersion),
    String(row.cases),
    fmt(row.meanDice, 3),
    fmt(row.meanIou, 3),
    fmt(row.meanHd95Mm, 2),
    fmt(row.meanAssdMm, 2),
    fmt(row.meanInferMs, 1),
  ];
  return `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
}

function tr(cells: string[]): string {
  return `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
}

function thead(cells: string[]): string {
  return `<thead><tr>${cells.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`;
}

/** "0.801 (0.738–0.852)" or an em dash when there is no estimate. */
function est(e: { estimate: number; low: number; high: number }): string {
  return Number.isFinite(e.estimate) ? `${fmt(e.estimate, 3)} (${fmt(e.low, 3)}–${fmt(e.high, 3)})` : '—';
}

/** "15/20: 0.750 (0.531–0.888)" — numerator and denominator first. */
function estN(p: { x: number; n: number; estimate: number; low: number; high: number }): string {
  return p.n > 0 ? `${p.x}/${p.n}: ${est(p)}` : '—';
}

/**
 * Models against reader variability: the readers' band over all their cases,
 * then each model against the band on the cases it shares with the readers.
 */
function readerVariabilityHtml({ band, models }: { band: ReaderBand; models: ModelAgainstReaders[] }): string {
  const out: string[] = ['<h2>Models against reader variability</h2>'];
  out.push(
    `<p class="meta">${band.readers.length} readers (${escapeHtml(band.readers.join(', '))}) on ${band.cases} case${band.cases === 1 ? '' : 's'}; ` +
      `${band.pairs} reader pair${band.pairs === 1 ? '' : 's'}. Each pair's mean Dice over the cases: mean ${fmt(band.mean, 3)}, range ${fmt(band.min, 3)} to ${fmt(band.max, 3)}. ` +
      'Each model below is set against the reader pairs on the cases it shares with the readers.</p>',
  );
  out.push(
    '<table>',
    thead(['Model', 'Version', 'Shared cases', 'Mean Dice with reference', 'Reader-pair means: range (mean)', 'Model minus readers (95% CI)', 'Verdict']),
    '<tbody>',
  );
  const verdicts = { below: 'Below reader range', within: 'Within reader range', above: 'Above reader range', 'no-overlap': 'No shared cases' };
  for (const m of models) {
    const d = m.difference;
    out.push(
      tr([
        escapeHtml(m.modelName),
        escapeHtml(m.modelVersion),
        String(m.cases),
        m.band ? fmt(m.meanDice, 3) : '—',
        m.band ? `${fmt(m.band.min, 3)}–${fmt(m.band.max, 3)} (${fmt(m.band.mean, 3)})` : '—',
        d ? `${fmt(d.mean, 3)}${Number.isFinite(d.low) ? ` (${fmt(d.low, 3)} to ${fmt(d.high, 3)})` : ''}` : '—',
        verdicts[m.verdict],
      ]),
    );
  }
  if (models.length === 0) out.push('<tr><td colspan="7">No segmentation runs to compare.</td></tr>');
  out.push('</tbody></table>');
  for (const m of models) out.push(`<p>${escapeHtml(m.sentence)}</p>`);
  out.push(`<p class="note">${escapeHtml(READER_BAND_NOTE)}</p>`);
  return out.join('\n');
}

/**
 * Stop-rule events from the audit log: what fired (rule, statistic,
 * threshold, window, model version) and each decision with its reason and
 * who decided, followed by the audit log head hash.
 */
function stopRulesHtml(rules: readonly StopRuleEntry[], head: { seq: number; hash: string } | null): string {
  const out: string[] = ['<h3>Stop-rule decisions</h3>'];
  const day = (s: string | undefined) => (s ? s.slice(0, 10) : '?');
  if (rules.length === 0) {
    out.push('<p>No stop rule has fired.</p>');
  } else {
    out.push('<table>', thead(['Fired', 'Rule', 'What crossed the threshold', 'Window', 'Model', 'Decision', 'Reason', 'Decided by']), '<tbody>');
    for (const r of rules) {
      const t = r.trigger;
      const w = t.window;
      // A rule a person added compares with a threshold: it has no baseline window.
      const window =
        w.baseline.n > 0
          ? `baseline ${w.baseline.n} exams (${day(w.baseline.from)} to ${day(w.baseline.to)}); ` +
            `monitoring ${w.monitoring.n} exams (${day(w.monitoring.from)} to ${day(w.monitoring.to)})`
          : `${w.monitoring.n} exams (${day(w.monitoring.from)} to ${day(w.monitoring.to)})`;
      const models =
        t.models.map((x) => `${x.model} ${x.swVersion}`).join(', ') + (t.encoder ? `; computed with ${t.encoder.model} ${t.encoder.swVersion}` : '');
      // A built-in check keeps its method's technical name beside the plain title.
      const method = isCustomRuleKey(r.key) ? '' : ` (method: ${t.ruleLabel})`;
      const rule = `${firingTitle(t)}${method}${t.onsetAt ? `, onset ${day(t.onsetAt)}` : ''}`;
      const decisions = r.decisions.length ? r.decisions : [null];
      decisions.forEach((d, i) => {
        out.push(
          tr([
            i === 0 ? escapeHtml(r.raisedAt.slice(0, 16).replace('T', ' ')) : '',
            i === 0 ? escapeHtml(rule) : '',
            i === 0 ? escapeHtml(comparedText(t)) : '',
            i === 0 ? escapeHtml(window) : '',
            i === 0 ? escapeHtml(models) : '',
            d ? `${escapeHtml(decisionLabel(d.decision))} (${escapeHtml(d.at.slice(0, 16).replace('T', ' '))})` : decisionLabel('pending'),
            d ? escapeHtml(d.reason) : '—',
            d ? escapeHtml(d.decidedBy) : '—',
          ]),
        );
      });
    }
    out.push('</tbody></table>');
  }
  out.push(
    head
      ? `<p class="meta">Audit log head: record ${head.seq}, SHA-256 <code>${escapeHtml(head.hash)}</code>. ` +
          'Keep this hash outside TAMIAS to detect a log rewritten later.</p>'
      : '<p class="meta">The audit log is empty.</p>',
  );
  return out.join('\n');
}

/**
 * Monitoring section: agreement summary, period table, drift alarms, subgroup
 * tables and the reporting checklist. All record-derived text is escaped.
 */
function monitoringHtml(m: MonitoringReport): string {
  const c = m.concordance;
  const refLabel = m.reference === 'read' ? 'radiologist read' : 'adjudicated truth';
  const out: string[] = [];
  out.push('<h2>Real-world monitoring</h2>');
  const span = m.firstExam ? ` &middot; ${escapeHtml(m.firstExam.slice(0, 10))} to ${escapeHtml((m.lastExam ?? '').slice(0, 10))}` : '';
  out.push(`<p class="meta">${m.nRecords} exams${span} &middot; AI: ${escapeHtml(m.models.join(', ') || 'none')}</p>`);

  out.push(`<h3>Agreement with ${refLabel}</h3>`, '<table class="kv"><tbody>');
  out.push(tr(['Exams analysed', String(c.n)]));
  out.push(tr(['2×2: AI+/ref+, AI+/ref−, AI−/ref+, AI−/ref−', `${c.table.a}, ${c.table.b}, ${c.table.c}, ${c.table.d}`]));
  out.push(tr(['Overall agreement (95% CI)', est(c.agreement)]));
  out.push(tr(['Positive percent agreement, PPA (95% CI)', est(c.ppa)]));
  out.push(tr(['Negative percent agreement, NPA (95% CI)', est(c.npa)]));
  out.push(tr(["Cohen's kappa (95% CI)", est({ estimate: c.kappa.kappa, low: c.kappa.low, high: c.kappa.high })]));
  out.push(tr(['Prevalence- and bias-adjusted kappa (PABAK)', fmt(c.pabak, 3)]));
  out.push(tr(['AI positive rate / reference positive rate', `${fmt(c.aiPositiveRate.estimate, 3)} / ${fmt(c.referencePositiveRate.estimate, 3)}`]));
  const ex = c.excluded;
  out.push(tr(['Failed AI outputs', `${ex.aiFailed}, ${c.failures === 'exclude' ? 'excluded' : 'counted as negative (a miss when the reference is positive)'}`]));
  out.push(
    tr([
      'Excluded',
      `AI indeterminate ${ex.aiIndeterminate}${c.failures === 'exclude' ? `, AI failed ${ex.aiFailed}` : ''}, reference uncertain ${ex.referenceUncertain}, reference missing ${ex.referenceMissing}`,
    ]),
  );
  out.push(tr(['Discordant exams', `AI+/ref− ${c.aiPositiveReferenceNegative.length}, AI−/ref+ ${c.aiNegativeReferencePositive.length}`]));
  const o = m.ordinal;
  if (o) {
    const k = (r: { kappa: number; low: number; high: number }) => est({ estimate: r.kappa, low: r.low, high: r.high });
    out.push(tr(['Graded outputs', `${o.n} exams with an AI grade and a read grade; scale 0–${o.grades.length - 1}${o.declaredLevels ? ' (declared)' : ' (highest grade seen)'}`]));
    out.push(tr(['Weighted kappa, linear (95% CI)', k(o.linear)]));
    out.push(tr(['Weighted kappa, quadratic (95% CI)', k(o.quadratic)]));
  }
  out.push('</tbody></table>');
  if (m.reference === 'read') {
    out.push(
      '<p class="note">Labels taken from the radiology report: concordance means agreement with the report, not clinical accuracy. ' +
        'Where readers saw the AI output, agreement can be inflated by automation bias.</p>',
    );
  }

  out.push(`<h3>Agreement by ${m.period === 'month' ? 'month' : 'ISO week'}</h3>`, '<table>');
  out.push(thead(['Period', 'Pairs', 'Agreement, x/n (95% CI)', 'PPA, x/n (95% CI)', 'NPA, x/n (95% CI)', 'AI positive rate', 'Kappa']), '<tbody>');
  for (const p of m.series) {
    out.push(tr([escapeHtml(p.period), String(p.n), estN(p.agreement), estN(p.ppa), estN(p.npa), fmt(p.aiPositiveRate.estimate, 3), fmt(p.kappa.kappa, 3)]));
  }
  if (m.series.length === 0) out.push('<tr><td colspan="7">No exams with both an AI result and a reference label.</td></tr>');
  out.push('</tbody></table>');

  out.push('<h3>Drift alarms</h3>');
  if (!m.drift) {
    out.push('<p>Not enough exams to compare a baseline with a monitoring window.</p>');
  } else {
    const d = m.drift;
    const w = d.windows;
    const pr = d.parameters;
    out.push(
      `<p class="meta">Baseline ${w.baseline} exams${w.baselineEnd ? ` (to ${escapeHtml(w.baselineEnd.slice(0, 10))})` : ''}; ` +
        `monitoring ${w.monitoring} exams${w.monitoringStart ? ` (from ${escapeHtml(w.monitoringStart.slice(0, 10))})` : ''}. ` +
        `Parameters: alpha ${pr.alpha}, mix-shift limit (PSI) ${pr.psiAlarm}, running-total limit (CUSUM h) ${pr.cusumH}, shift ratio ${pr.shiftRatio}, ` +
        `Page-Hinkley lambda ${pr.phLambdaSigmas} SD.</p>`,
      '<table>',
      thead(['Severity', 'Layer', 'Method', 'Field / stratum', 'Date', 'Finding']),
      '<tbody>',
    );
    for (const a of d.alarms) {
      const where = [a.field, a.stratum].filter(Boolean).join(' / ') || '—';
      out.push(tr([a.severity, a.layer, escapeHtml(a.method), escapeHtml(where), escapeHtml(a.at ? a.at.slice(0, 10) : '—'), escapeHtml(a.message)]));
    }
    if (d.alarms.length === 0) out.push('<tr><td colspan="6">No drift alarms with the current parameters.</td></tr>');
    out.push('</tbody></table>');
  }

  const e = m.embeddingDrift;
  if (e) {
    const p = e.parameters;
    const pv = (x: number) => escapeHtml(formatP(x));
    out.push(
      '<h3>Embedding drift</h3>',
      `<p class="meta">${escapeHtml(e.model ?? 'Image encoder')}: ${escapeHtml(e.current)} (${e.nCurrent} of ${e.totalCurrent} images) against ` +
        `${escapeHtml(e.reference)} (${e.nReference} of ${e.totalReference}), embedding width ${e.d}. Seed ${p.seed}, alpha ${p.alpha}.</p>`,
      '<table>',
      thead(['Test', 'Statistic', 'p-value', 'Settings']),
      '<tbody>',
      tr(['MMD² (RBF kernel)', fmt(e.mmd.mmd2, 4), pv(e.mmd.pValue), `median-heuristic bandwidth ${fmt(e.mmd.sigma, 4)}; ${e.mmd.permutations} permutations`]),
      tr([
        'Domain classifier AUC (95% CI)',
        `${fmt(e.classifier.auc, 3)} (${fmt(e.classifier.low, 3)}–${fmt(e.classifier.high, 3)})`,
        pv(e.classifier.pValue),
        `logistic regression on ${e.classifier.components} principal components, ${e.classifier.folds}-fold cross-validation`,
      ]),
      tr([
        'KS per principal component (smallest adjusted p)',
        fmt(maxOf(e.ks.components.map((c) => c.d)), 3),
        pv(e.ks.minPAdjusted),
        `${e.ks.components.length} components, Bonferroni`,
      ]),
      '</tbody></table>',
    );
  }

  if (m.stopRules) out.push(stopRulesHtml(m.stopRules, m.auditHead ?? null));

  out.push('<h3>Subgroups</h3>');
  for (const s of m.subgroups) {
    const t = s.table;
    out.push(
      `<p class="meta">${escapeHtml(METRIC_LABELS[s.metric])} by ${escapeHtml(s.field)}: overall ${est(t.overall)}, n ${t.overall.n}. ` +
        `Subgroups with n &lt; ${t.minN} are suppressed; ${t.tested} estimated.</p>`,
      '<table>',
      thead(['Subgroup', 'n', 'Estimate (95% CI)', 'Flag']),
      '<tbody>',
    );
    for (const r of t.rows) {
      const flag = r.suppressed ? 'n below minimum' : r.flag === 'below' ? 'CI below overall' : r.flag === 'above' ? 'CI above overall' : '';
      out.push(tr([escapeHtml(r.key), String(r.n), r.suppressed ? '—' : est(r), flag]));
    }
    out.push('</tbody></table>');
  }

  const cl = m.checklist;
  out.push('<h3>Reporting checklist (CLAIM 2024, STARD-AI, TRIPOD+AI)</h3>', `<p class="note">${escapeHtml(cl.note)}</p>`);
  out.push('<table class="checklist">', thead(['Checklist', 'Item', 'Section', 'Topic', 'Status', 'Evidence']), '<tbody>');
  for (const i of cl.items) {
    out.push(
      tr([
        escapeHtml(i.checklist),
        escapeHtml(i.id.slice(i.checklist.length + 1)),
        escapeHtml(i.section),
        escapeHtml(i.topic),
        i.status + (i.status === 'missing' && i.fillable === 'manual' ? ' (author)' : ''),
        i.evidence ? escapeHtml(i.evidence) : '—',
      ]),
    );
  }
  out.push('</tbody></table>');
  return out.join('\n');
}

function modelsHtml(models: ModelRecord[]): string {
  const out = ['<h2>Models</h2>', '<table class="left">'];
  out.push(thead(['Model', 'Version', 'Task', 'Modality', 'SHA-256', 'ONNX opset', 'Precision', 'WASM', 'WebGPU', 'Licence', 'Intended use']));
  out.push('<tbody>');
  for (const m of models) {
    out.push(
      tr([
        escapeHtml(m.name),
        escapeHtml(m.version),
        escapeHtml(m.task ?? '—'),
        escapeHtml(m.modality),
        `<code>${escapeHtml(m.sha256.slice(0, 16))}</code>`,
        m.onnx.opset !== undefined ? String(m.onnx.opset) : '—',
        escapeHtml(m.runtime?.precision ?? '—'),
        escapeHtml(m.runtime?.wasm ?? '—'),
        escapeHtml(m.runtime?.webgpu ?? '—'),
        escapeHtml(m.licence),
        escapeHtml(m.intendedUse ?? '—'),
      ])
    );
  }
  out.push('</tbody></table>');
  return out.join('\n');
}

function tally(rec: Record<string, number>): string {
  const parts = Object.entries(rec).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${escapeHtml(k)} ${n}`);
  return parts.length ? parts.join(', ') : '—';
}

function datasetHtml(d: StoredDicomDataset, fullStudyDates = false): string {
  const s = summarizeDicomManifest(d.manifest);
  const dates = d.manifest.cases
    .map((c) => exportStudyDate(c.studyDate, fullStudyDates))
    .filter((x): x is string => !!x)
    .sort();
  const thick = d.manifest.cases.map((c) => c.sliceThicknessMm).filter((x): x is number => x !== undefined);
  const out = ['<h2>Data</h2>', '<table class="kv"><tbody>'];
  out.push(tr(['Dataset', escapeHtml(d.manifest.name)]));
  out.push(tr(['Cases (image series)', String(s.cases)]));
  out.push(tr(['With ground truth (SEG or RTSTRUCT)', String(s.withGroundTruth)]));
  out.push(tr(['Modality', tally(s.byModality)]));
  out.push(tr(['Scanner manufacturer', tally(s.byManufacturer)]));
  out.push(tr(['Study dates', dates.length ? `${escapeHtml(dates[0]!)} to ${escapeHtml(dates[dates.length - 1]!)}` : '—']));
  const thickRange = minMax(thick);
  out.push(tr(['Slice thickness (mm)', thickRange ? `${thickRange.min} to ${thickRange.max}` : '—']));
  out.push(
    tr([
      'De-identification',
      `de-identified ${s.deidentification['de-identified']}, identifiable ${s.deidentification.identifiable}, not stated ${s.deidentification.unknown}`,
    ])
  );
  out.push(tr(['Manifest built', escapeHtml(d.builtAt)]));
  out.push('</tbody></table>');
  return out.join('\n');
}

function classificationHtml(records: BenchmarkRecord[]): string {
  const cls = records.filter((r) => r.classification);
  if (cls.length === 0) return '';
  const out = ['<h2>Classification runs</h2>', '<table>'];
  out.push(thead(['Model', 'Version', 'Dataset', 'n', 'Positives', 'AUROC', 'AUPRC', 'Sensitivity', 'Specificity', 'Brier', 'ECE']));
  out.push('<tbody>');
  for (const r of cls) {
    const c = r.classification!;
    out.push(
      tr([
        escapeHtml(r.model.name),
        escapeHtml(r.model.version),
        escapeHtml(r.datasetName),
        String(c.n),
        String(c.positives),
        fmt(c.auroc, 3),
        fmt(c.auprc, 3),
        fmt(c.sensitivity, 3),
        fmt(c.specificity, 3),
        fmt(c.brier, 3),
        fmt(c.ece, 3),
      ])
    );
  }
  out.push('</tbody></table>');
  return out.join('\n');
}

function caseLevelHtml(records: BenchmarkRecord[]): string {
  const rows: string[] = [];
  for (const r of records) {
    if (r.segmentation) {
      for (const m of r.segmentation) {
        rows.push(
          tr([
            escapeHtml(r.model.name),
            escapeHtml(r.case.caseId),
            String(m.label),
            fmt(m.dice, 3),
            fmt(m.iou, 3),
            fmt(m.hd95Mm, 2),
            fmt(m.assdMm, 2),
            fmt(m.volumeDiffMl, 2),
            fmt(r.runtime.inferMs, 0),
          ])
        );
      }
    }
  }
  const cls = records.flatMap((r) => (r.classificationCases ?? []).map((c) => ({ r, c })));
  if (rows.length === 0 && cls.length === 0) return '';
  const out = ['<h2>Case-level outputs</h2>'];
  if (rows.length) {
    out.push('<h3>Segmentation</h3>', '<table>');
    out.push(thead(['Model', 'Case', 'Label', 'Dice', 'IoU', 'HD95 (mm)', 'ASSD (mm)', 'Volume diff (mL)', 'Inference (ms)']));
    out.push(`<tbody>${rows.slice(0, CASE_ROW_LIMIT).join('')}</tbody></table>`);
    if (rows.length > CASE_ROW_LIMIT) out.push(`<p class="note">First ${CASE_ROW_LIMIT} of ${rows.length} rows; the CSV export has all of them.</p>`);
  }
  if (cls.length) {
    out.push('<h3>Classification</h3>', '<table>');
    out.push(thead(['Model', 'Dataset', 'Case', 'Label', 'Score']));
    const body = cls
      .slice(0, CASE_ROW_LIMIT)
      .map(({ r, c }) => tr([escapeHtml(r.model.name), escapeHtml(r.datasetName), escapeHtml(c.caseId), String(c.label), fmt(c.score, 3)]));
    out.push(`<tbody>${body.join('')}</tbody></table>`);
    if (cls.length > CASE_ROW_LIMIT) out.push(`<p class="note">First ${CASE_ROW_LIMIT} of ${cls.length} rows; the JSON export has all of them.</p>`);
  }
  return out.join('\n');
}

function runtimeHtml(rows: RuntimeSummaryRow[], env?: Array<[string, string]>): string {
  const out = ['<h2>Runtime and environment</h2>'];
  if (rows.length) {
    out.push('<table>');
    out.push(thead(['Model', 'Environment', 'Runs', 'Failed', 'Load (ms)', 'Inference (ms)', 'Render (ms)', 'Total (ms)', 'Total, 95th pct (ms)', 'Peak heap (MB)']));
    out.push('<tbody>');
    for (const r of rows) {
      out.push(
        tr([
          escapeHtml(r.model),
          escapeHtml(r.environment),
          String(r.runs),
          r.failures ? `${r.failures} (${Math.round(r.failureRate * 100)}%)` : '0',
          fmt(r.median.loadMs, 0),
          fmt(r.median.inferMs, 0),
          fmt(r.median.renderMs, 0),
          fmt(r.median.totalMs, 0),
          fmt(r.p95.totalMs, 0),
          fmt(r.peakHeapMb, 0),
        ])
      );
    }
    out.push('</tbody></table>', '<p class="note">Medians over successful runs logged on this device.</p>');
  } else {
    out.push('<p class="note">No model runs logged on this profile.</p>');
  }
  if (env?.length) {
    out.push('<h3>This report was made on</h3>', '<table class="kv"><tbody>');
    for (const [k, v] of env) out.push(tr([escapeHtml(k), escapeHtml(v)]));
    out.push('</tbody></table>');
  }
  return out.join('\n');
}

/**
 * Render a full standalone HTML document summarizing a profile's benchmark runs:
 * a heading (profile name + generation time), a per-model comparison table, the
 * total run count, and a research-use-only disclaimer footer.
 */
export function generateHtmlReport(input: ReportInput): string {
  // Files that share case ids are counted separately (as on the page).
  const splitFiles = casePairing(input.records).files;
  // A monitoring-only report omits the empty model-comparison table.
  const showBenchmark = input.summary.length > 0 || !input.monitoring;
  const title = `TAMIAS ${showBenchmark ? 'Benchmark' : 'Monitoring'} Report — ${escapeHtml(input.profileName)}`;
  const rows =
    input.summary.length > 0
      ? input.summary.map(summaryRowHtml).join('')
      : '<tr><td colspan="8">No summary rows.</td></tr>';

  const style = [
    'body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;',
    'margin:2rem;color:#111;background:#fff;line-height:1.4}',
    'h1{font-size:1.4rem;margin:0 0 .25rem}',
    '.meta{color:#555;font-size:.85rem;margin-bottom:1rem}',
    'table{border-collapse:collapse;width:100%;font-size:.85rem}',
    'th,td{border:1px solid #ccc;padding:.35rem .5rem;text-align:right}',
    'th:first-child,td:first-child,th:nth-child(2),td:nth-child(2)',
    '{text-align:left}',
    'thead{background:#f2f2f2}',
    'h2{font-size:1.2rem;margin:2rem 0 .25rem}h3{font-size:1rem;margin:1.25rem 0 .35rem}',
    '.note{color:#444;font-size:.8rem}table{margin-bottom:.5rem}',
    '.kv td{text-align:left}.kv td:first-child{width:22rem}',
    '.checklist td{text-align:left;vertical-align:top}',
    'footer{margin-top:1.5rem;color:#a00;font-size:.8rem;border-top:1px solid #ccc;padding-top:.75rem}',
    '.left td,.left th{text-align:left}code{font-size:.8rem}',
    '@media print{body{margin:0}h2{break-after:avoid}tr{break-inside:avoid}thead{display:table-header-group}}',
  ].join('');

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${style}</style>`,
    '</head>',
    '<body>',
    `<h1>${title}</h1>`,
    `<p class="meta">Profile: ${escapeHtml(input.profileName)} &middot; Generated: ${escapeHtml(input.generatedAt)}</p>`,
    ...(input.verdict ? [verdictHtml(input.verdict)] : []),
    ...(input.models?.length ? [modelsHtml(input.models)] : []),
    ...(input.dataset ? [datasetHtml(input.dataset, input.fullStudyDates)] : []),
    ...(showBenchmark
      ? [
          `<p class="runs">Runs: ${input.records.length}</p>`,
          ...(input.countedFrom ? [`<p class="note">${escapeHtml(input.countedFrom)}</p>`] : []),
          ...(input.setAside
            ? [`<p class="note">${escapeHtml(setAsideText(input.setAside, input.setAsideFromOtherFile ?? 0))}</p>`]
            : []),
          ...(splitFiles.length > 0 ? [`<p class="note">${escapeHtml(splitText(splitFiles))}</p>`] : []),
          '<table>',
          '<thead><tr>',
          '<th>Model</th><th>Version</th><th>Cases</th><th>Mean Dice</th>',
          '<th>Mean IoU</th><th>Mean HD95 (mm)</th><th>Mean ASSD (mm)</th>',
          '<th>Mean Infer (ms)</th>',
          '</tr></thead>',
          `<tbody>${rows}</tbody>`,
          '</table>',
          classificationHtml(input.records),
        ]
      : []),
    ...(input.readerVariability ? [readerVariabilityHtml(input.readerVariability)] : []),
    ...(input.caseLevel ? [caseLevelHtml(input.records)] : []),
    ...(input.runtime || input.environment ? [runtimeHtml(input.runtime ?? [], input.environment)] : []),
    ...(input.monitoring ? [monitoringHtml(input.monitoring)] : []),
    '<footer>For Research Use Only (RUO). Not for diagnostic or clinical use.</footer>',
    '</body>',
    '</html>',
  ].join('\n');
}
