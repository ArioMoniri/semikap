/**
 * Real-world monitoring panel (G5): import monitoring records (CSV or NDJSON)
 * or build them from local benchmark runs, then review AI-versus-reader
 * agreement over time, drift alarms, subgroup performance, and export the
 * reporting checklist and an HTML report. Everything is computed on this
 * device; files are read locally and exports are local downloads.
 */

import { useMemo, useState } from 'react';
import { Activity, AlertTriangle, Download, FileJson, FileText, Info, Upload, Database } from 'lucide-react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { generateHtmlReport } from '../lib/benchmark/report';
import { checklistCounts, checklistToJson } from '../lib/monitor/checklist';
import type { PeriodPoint, PeriodUnit, ReferenceKind } from '../lib/monitor/concordance';
import { buildMonitoringReport } from '../lib/monitor/report';
import {
  benchmarkToMonitorRecords,
  monitorRecordsToNdjson,
  parseMonitorFile,
  type MonitorImportError,
  type MonitorRecord,
} from '../lib/monitor/schema';
import {
  DEFAULT_MIN_N,
  METRIC_LABELS,
  MONITOR_METRICS,
  SUBGROUP_FIELDS,
  monitorSubgroups,
  type MonitorMetric,
  type SubgroupField,
} from '../lib/monitor/subgroups';
import { downloadText } from '../lib/ui/download';
import { ForestPlot, LineChart } from './plots/Plots';
import { Button } from './ui/Button';

const SELECT =
  'h-6 rounded border border-slate-300 bg-white px-1 text-[11px] dark:border-slate-600 dark:bg-slate-800';
const SERIES_METRICS: { key: 'agreement' | 'ppa' | 'npa' | 'aiPositiveRate'; label: string }[] = [
  { key: 'agreement', label: 'Agreement' },
  { key: 'ppa', label: 'PPA' },
  { key: 'npa', label: 'NPA' },
  { key: 'aiPositiveRate', label: 'AI positive rate' },
];

function f3(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3) : '—';
}

function withCi(e: { estimate: number; low: number; high: number }): string {
  return Number.isFinite(e.estimate) ? `${f3(e.estimate)} (${f3(e.low)}–${f3(e.high)})` : '—';
}

export function MonitoringPanel({ records }: { records: BenchmarkRecord[] }) {
  const [monitor, setMonitor] = useState<MonitorRecord[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [errors, setErrors] = useState<MonitorImportError[]>([]);
  const [errorFile, setErrorFile] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reference, setReference] = useState<ReferenceKind>('read');
  const [period, setPeriod] = useState<PeriodUnit>('month');
  const [seriesMetric, setSeriesMetric] = useState<(typeof SERIES_METRICS)[number]['key']>('agreement');
  const [baselineEnd, setBaselineEnd] = useState('');
  const [subField, setSubField] = useState<SubgroupField>('scanner');
  const [subMetric, setSubMetric] = useState<MonitorMetric>('agreement');
  const [minN, setMinN] = useState(DEFAULT_MIN_N);

  const report = useMemo(
    () =>
      monitor.length === 0
        ? null
        : buildMonitoringReport(monitor, {
            reference,
            period,
            stratifyBy: 'scannerModel',
            minN,
            benchmarkRecords: records,
            ...(baselineEnd ? { windows: { baseline: { to: baselineEnd } } } : {}),
          }),
    [monitor, reference, period, minN, records, baselineEnd],
  );
  const subgroups = useMemo(
    () => (monitor.length === 0 ? null : monitorSubgroups(monitor, subField, subMetric, { reference, minN })),
    [monitor, subField, subMetric, reference, minN],
  );

  async function onFile(file: File | undefined) {
    if (!file) return;
    setNotice(null);
    const res = parseMonitorFile(file.name, await file.text());
    if (res.errors.length > 0) {
      // Strict: a file with any invalid row is not loaded, so results never
      // silently depend on which rows happened to parse.
      setErrors(res.errors);
      setErrorFile(file.name);
      return;
    }
    setErrors([]);
    setErrorFile(null);
    setMonitor(res.records);
    setSource(file.name);
  }

  async function onFromBenchmark() {
    setNotice(null);
    const res = await benchmarkToMonitorRecords(records);
    setErrors([]);
    setErrorFile(null);
    setMonitor(res.records);
    setSource('local benchmark runs');
    if (res.skipped.length > 0) {
      setNotice(`${res.records.length} runs converted; ${res.skipped.length} skipped (no binary AI result).`);
    }
  }

  function onExportChecklist() {
    if (!report) return;
    downloadText('tamias-checklist.json', checklistToJson(report.checklist), 'application/json');
  }

  function onExportHtml() {
    if (!report) return;
    const html = generateHtmlReport({
      profileName: source ?? 'Monitoring',
      generatedAt: report.generatedAt,
      records: [],
      summary: [],
      monitoring: report,
    });
    downloadText('tamias-monitoring-report.html', html, 'text/html');
  }

  const c = report?.concordance;
  const series = report?.series ?? [];
  const metricOf = (p: PeriodPoint) => p[seriesMetric];
  const xs = (i: number) => (series.length > 1 ? i / (series.length - 1) : 0.5);
  const seriesLabel = SERIES_METRICS.find((m) => m.key === seriesMetric)!.label;
  const periodWord = period === 'month' ? 'month' : 'ISO week';
  const counts = report ? checklistCounts(report.checklist) : null;

  return (
    <section data-testid="monitoring-panel" className="space-y-3 border-t border-slate-100 pt-3 dark:border-slate-800">
      <div className="flex items-center gap-1.5 font-semibold text-tamias-ink dark:text-slate-100">
        <Activity className="h-3.5 w-3.5" aria-hidden />
        Real-world monitoring
      </div>
      <p className="text-slate-500 dark:text-slate-400">
        One record per exam: scanner fields from the DICOM header, the AI output, and the radiologist read. Agreement with
        a report-derived read is not clinical accuracy.
      </p>

      {/* Inputs */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800">
          <Upload className="h-3 w-3" aria-hidden />
          <span>Import monitoring records</span>
          <input
            type="file"
            accept=".csv,.tsv,.txt,.ndjson,.jsonl,.json"
            aria-label="Import monitoring records (CSV or NDJSON)"
            className="sr-only"
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <Button size="sm" variant="outline" disabled={records.length === 0} onClick={() => void onFromBenchmark()}>
          <Database className="h-3 w-3" aria-hidden />
          Build from local benchmark runs
        </Button>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="space-y-0.5 rounded border border-red-300 p-2 text-red-700 dark:border-red-900 dark:text-red-300">
          <div className="font-medium">
            {errorFile} was not loaded: {errors.length} problem{errors.length === 1 ? '' : 's'}.
          </div>
          {errors.slice(0, 5).map((e, i) => (
            <div key={i}>
              line {e.line}: {e.message}
            </div>
          ))}
          {errors.length > 5 && <div>and {errors.length - 5} more.</div>}
        </div>
      )}
      {notice && <div className="text-slate-500 dark:text-slate-400">{notice}</div>}

      {!report || !c ? (
        <div className="text-slate-400">
          Import a CSV or NDJSON file in the tamias.monitor.v1 format (a synthetic example is in
          examples/monitoring/sample.ndjson), or build records from local benchmark runs that carry an AI result.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-500 dark:text-slate-400">
            <span className="font-medium text-tamias-ink dark:text-slate-100">
              {report.nRecords} exams
            </span>
            <span>
              {report.firstExam?.slice(0, 10)} to {report.lastExam?.slice(0, 10)}
            </span>
            <span>from {source}</span>
            <label className="inline-flex items-center gap-1">
              Compare AI with
              <select aria-label="Reference" value={reference} onChange={(e) => setReference(e.target.value as ReferenceKind)} className={SELECT}>
                <option value="read">radiologist read</option>
                <option value="truth">adjudicated truth</option>
              </select>
            </label>
          </div>

          {/* Summary */}
          <div data-testid="monitoring-summary" className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[11px]">
              <tbody>
                <tr className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-0.5 pr-2 text-slate-500 dark:text-slate-400">Exams analysed</td>
                  <td className="py-0.5 tabular-nums">
                    {c.n} (AI+/ref+ {c.table.a}, AI+/ref− {c.table.b}, AI−/ref+ {c.table.c}, AI−/ref− {c.table.d})
                  </td>
                </tr>
                {(
                  [
                    ['Overall agreement (95% CI)', withCi(c.agreement)],
                    ['PPA (95% CI)', withCi(c.ppa)],
                    ['NPA (95% CI)', withCi(c.npa)],
                    ["Cohen's kappa (95% CI)", withCi({ estimate: c.kappa.kappa, low: c.kappa.low, high: c.kappa.high })],
                    ['PABAK', f3(c.pabak)],
                    ['AI / reference positive rate', `${f3(c.aiPositiveRate.estimate)} / ${f3(c.referencePositiveRate.estimate)}`],
                    [
                      'Excluded',
                      `AI indeterminate ${c.excluded.aiIndeterminate}, failed ${c.excluded.aiFailed}; reference uncertain ${c.excluded.referenceUncertain}, missing ${c.excluded.referenceMissing}`,
                    ],
                  ] as const
                ).map(([k, v]) => (
                  <tr key={k} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-0.5 pr-2 text-slate-500 dark:text-slate-400">{k}</td>
                    <td className="py-0.5 tabular-nums">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details>
            <summary className="cursor-pointer text-slate-500 dark:text-slate-400">
              Discordant exams: AI positive / reference negative {c.aiPositiveReferenceNegative.length}, AI negative /
              reference positive {c.aiNegativeReferencePositive.length}
            </summary>
            <div className="mt-1 grid grid-cols-2 gap-2 font-mono text-[10px]">
              <div>
                <div className="mb-0.5 font-sans text-slate-500">AI+ / ref−</div>
                {c.aiPositiveReferenceNegative.slice(0, 50).map((id) => (
                  <div key={id}>{id}</div>
                ))}
              </div>
              <div>
                <div className="mb-0.5 font-sans text-slate-500">AI− / ref+</div>
                {c.aiNegativeReferencePositive.slice(0, 50).map((id) => (
                  <div key={id}>{id}</div>
                ))}
              </div>
            </div>
          </details>

          {/* Time series */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
              <span>Over time</span>
              <select aria-label="Series metric" value={seriesMetric} onChange={(e) => setSeriesMetric(e.target.value as typeof seriesMetric)} className={SELECT}>
                {SERIES_METRICS.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as PeriodUnit)} className={SELECT}>
                <option value="month">by month</option>
                <option value="week">by ISO week</option>
              </select>
            </div>
            {series.length > 0 && (
              <>
                <LineChart
                  size={220}
                  xLabel={periodWord}
                  yLabel={seriesLabel}
                  series={[
                    { label: 'high', color: '#cbd5e1', points: series.map((p, i) => ({ x: xs(i), y: metricOf(p).high || 0 })) },
                    { label: 'low', color: '#cbd5e1', points: series.map((p, i) => ({ x: xs(i), y: metricOf(p).low || 0 })) },
                    { label: 'estimate', color: '#2563eb', points: series.map((p, i) => ({ x: xs(i), y: metricOf(p).estimate || 0 })) },
                  ]}
                />
                <div className="text-[10px] text-slate-400">
                  Blue: estimate; grey: Wilson 95% CI. {series[0]!.period} to {series[series.length - 1]!.period}.
                </div>
              </>
            )}
            <div data-testid="monitoring-periods" className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="text-slate-500 dark:text-slate-400">
                    <th className="py-1 pr-2">{period === 'month' ? 'Month' : 'Week'}</th>
                    <th className="py-1 pr-2">n</th>
                    <th className="py-1 pr-2">{seriesLabel} (95% CI)</th>
                  </tr>
                </thead>
                <tbody>
                  {series.map((p) => (
                    <tr key={p.period} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="py-0.5 pr-2">{p.period}</td>
                      <td className="py-0.5 pr-2 tabular-nums">{p.n}</td>
                      <td className="py-0.5 pr-2 tabular-nums">{withCi(metricOf(p))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Drift */}
          <div data-testid="monitoring-alarms" className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
              <span>Drift alarms</span>
              <label className="inline-flex items-center gap-1">
                baseline ends
                <input
                  type="date"
                  aria-label="Baseline window end date"
                  value={baselineEnd}
                  onChange={(e) => setBaselineEnd(e.target.value)}
                  className={SELECT}
                />
              </label>
            </div>
            {report.drift && (
              <div className="text-[10px] text-slate-400">
                Baseline {report.drift.windows.baseline} exams
                {report.drift.windows.baselineEnd ? ` to ${report.drift.windows.baselineEnd.slice(0, 10)}` : ''}
                {baselineEnd ? '' : ' (earliest third)'}; monitoring {report.drift.windows.monitoring} exams. Bernoulli CUSUM h{' '}
                {report.drift.parameters.cusumH}, shift ×{report.drift.parameters.shiftRatio}; chi-square and KS at alpha{' '}
                {report.drift.parameters.alpha}; PSI alarm {report.drift.parameters.psiAlarm}.
              </div>
            )}
            {!report.drift || report.drift.alarms.length === 0 ? (
              <div className="text-slate-400">No drift alarms with the current windows and parameters.</div>
            ) : (
              <ul className="space-y-0.5">
                {report.drift.alarms.map((a, i) => (
                  <li key={i} className="flex items-start gap-1">
                    {a.severity === 'alarm' ? (
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-red-600 dark:text-red-400" aria-label="Alarm" />
                    ) : (
                      <Info className="mt-0.5 h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Warning" />
                    )}
                    <span>
                      <span className="text-slate-400">{a.layer}: </span>
                      {a.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Subgroups */}
          {subgroups && (
            <div data-testid="monitoring-subgroups" className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
                <span>Subgroups</span>
                <select aria-label="Subgroup field" value={subField} onChange={(e) => setSubField(e.target.value as SubgroupField)} className={SELECT}>
                  {SUBGROUP_FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select aria-label="Subgroup metric" value={subMetric} onChange={(e) => setSubMetric(e.target.value as MonitorMetric)} className={SELECT}>
                  {MONITOR_METRICS.map((m) => (
                    <option key={m} value={m}>
                      {METRIC_LABELS[m]}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1">
                  min n
                  <input
                    type="number"
                    min={1}
                    aria-label="Minimum subgroup size"
                    value={minN}
                    onChange={(e) => setMinN(Math.max(1, Number(e.target.value) || 1))}
                    className={`${SELECT} w-12`}
                  />
                </label>
              </div>
              <div className="text-[10px] text-slate-400">
                Overall {withCi(subgroups.overall)}, n {subgroups.overall.n}. Flagged when the subgroup's 95% CI excludes the
                overall estimate; {subgroups.tested} subgroups estimated, so some flags are expected by chance.
              </div>
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="text-slate-500 dark:text-slate-400">
                    <th className="py-1 pr-2">{subField}</th>
                    <th className="py-1 pr-2">n</th>
                    <th className="py-1 pr-2">Estimate (95% CI)</th>
                    <th className="py-1 pr-2">Flag</th>
                  </tr>
                </thead>
                <tbody>
                  {subgroups.rows.map((r) => (
                    <tr key={r.key} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="py-0.5 pr-2">{r.key}</td>
                      <td className="py-0.5 pr-2 tabular-nums">{r.n}</td>
                      <td className="py-0.5 pr-2 tabular-nums">{r.suppressed ? 'n below minimum' : withCi(r)}</td>
                      <td className={`py-0.5 pr-2 ${r.flag ? 'font-medium text-red-600 dark:text-red-400' : ''}`}>
                        {r.flag === 'below' ? 'CI below overall' : r.flag === 'above' ? 'CI above overall' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ForestPlot
                rows={subgroups.rows
                  .filter((r) => !r.suppressed)
                  .map((r) => ({ label: r.key, value: r.estimate, low: r.low, high: r.high, n: r.n }))}
              />
            </div>
          )}

          {/* Exports */}
          <div className="space-y-1">
            {counts && (
              <div className="text-slate-500 dark:text-slate-400">
                Reporting checklist (CLAIM 2024, STARD-AI, TRIPOD+AI): {counts.filled} filled, {counts.partial} partial,{' '}
                {counts.missing} for the author to complete.
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={onExportChecklist}>
                <FileJson className="h-3 w-3" aria-hidden />
                Export checklist (JSON)
              </Button>
              <Button size="sm" variant="outline" onClick={onExportHtml}>
                <FileText className="h-3 w-3" aria-hidden />
                Export HTML report
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => downloadText('tamias-monitor.ndjson', monitorRecordsToNdjson(monitor), 'application/x-ndjson')}
              >
                <Download className="h-3 w-3" aria-hidden />
                Export records (NDJSON)
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
