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
import { READER_BAND_NOTE, type ModelAgainstReaders, type ReaderBand } from '../agreement/reader-band';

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
  summary: ReportSummaryRow[];
  /** Optional real-world monitoring section (concordance, drift, subgroups, checklist). */
  monitoring?: MonitoringReport;
  /** Optional: reader-to-reader agreement, and each model set against it. */
  readerVariability?: { band: ReaderBand; models: ModelAgainstReaders[] };
}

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

/** Models against reader variability: the readers' band, each model's Dice next to it, and a verdict. */
function readerVariabilityHtml({ band, models }: { band: ReaderBand; models: ModelAgainstReaders[] }): string {
  const out: string[] = ['<h2>Models against reader variability</h2>'];
  out.push(
    `<p class="meta">${band.readers.length} readers (${escapeHtml(band.readers.join(', '))}) on ${band.cases} case${band.cases === 1 ? '' : 's'}; ` +
      `${band.pairs} reader pair${band.pairs === 1 ? '' : 's'}. Pairwise Dice between readers: mean ${fmt(band.mean, 3)}, range ${fmt(band.min, 3)} to ${fmt(band.max, 3)}.</p>`,
  );
  out.push('<table>', thead(['Model', 'Version', 'Cases', 'Mean Dice with reference', 'Readers: mean pairwise Dice', 'Readers: range', 'Verdict']), '<tbody>');
  for (const m of models) {
    const verdict = { below: 'Below reader range', within: 'Within reader range', above: 'Above reader range' }[m.verdict];
    out.push(
      tr([
        escapeHtml(m.modelName),
        escapeHtml(m.modelVersion),
        `${m.cases}${m.sameCases ? '' : ' (not the readers\u2019 cases)'}`,
        fmt(m.meanDice, 3),
        fmt(band.mean, 3),
        `${fmt(band.min, 3)}–${fmt(band.max, 3)}`,
        verdict,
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
  out.push(
    tr([
      'Excluded',
      `AI indeterminate ${ex.aiIndeterminate}, AI failed ${ex.aiFailed}, reference uncertain ${ex.referenceUncertain}, reference missing ${ex.referenceMissing}`,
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
        `Parameters: alpha ${pr.alpha}, PSI alarm ${pr.psiAlarm}, CUSUM h ${pr.cusumH}, shift ratio ${pr.shiftRatio}, ` +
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

/**
 * Render a full standalone HTML document summarizing a profile's benchmark runs:
 * a heading (profile name + generation time), a per-model comparison table, the
 * total run count, and a research-use-only disclaimer footer.
 */
export function generateHtmlReport(input: ReportInput): string {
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
    ...(showBenchmark
      ? [
          `<p class="runs">Runs: ${input.records.length}</p>`,
          '<table>',
          '<thead><tr>',
          '<th>Model</th><th>Version</th><th>Cases</th><th>Mean Dice</th>',
          '<th>Mean IoU</th><th>Mean HD95 (mm)</th><th>Mean ASSD (mm)</th>',
          '<th>Mean Infer (ms)</th>',
          '</tr></thead>',
          `<tbody>${rows}</tbody>`,
          '</table>',
        ]
      : []),
    ...(input.readerVariability ? [readerVariabilityHtml(input.readerVariability)] : []),
    ...(input.monitoring ? [monitoringHtml(input.monitoring)] : []),
    '<footer>For Research Use Only (RUO). Not for diagnostic or clinical use.</footer>',
    '</body>',
    '</html>',
  ].join('\n');
}
