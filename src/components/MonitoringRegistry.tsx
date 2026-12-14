/**
 * Assess-AI style reports on the Monitoring page: accrual and completeness,
 * concordance by use case and algorithm with 95% intervals, the concordant
 * and discordant case list, and exports in the Assess-AI file layouts. All
 * computed from the records on this device; downloads are local files.
 */

import { useMemo, useState } from 'react';
import { Download, FileJson } from 'lucide-react';
import { assessAiJson, assessAiResultsCsv } from '../lib/monitor/assess-ai-io';
import {
  accrualReport,
  accrualToCsv,
  casesToCsv,
  concordanceCases,
  concordanceDashboard,
  receiptText,
  type AccrualRow,
  type CaseFlag,
  type ConcordanceStat,
} from '../lib/monitor/registry-reports';
import type { MonitorRecord } from '../lib/monitor/schema';
import { count } from '../lib/ui/format';
import { Button } from './ui/Button';

const SELECT =
  'h-7 rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';
const TABLE = 'w-full border-collapse text-left text-caption';
const TH = 'py-1 pr-2 font-normal text-muted';
const TD = 'py-0.5 pr-2 tabular-nums';
const ROW_LIMIT = 50;

type ExportFn = (file: string, what: string, text: string, mime: string) => void;

function pctCi(s: ConcordanceStat): string {
  if (!Number.isFinite(s.rate)) return '—';
  const p = (x: number) => `${(100 * x).toFixed(1)}%`;
  return `${p(s.rate)} (${p(s.low)}–${p(s.high)})`;
}

function share(x: number, n: number): string {
  return n > 0 ? `${x} (${((100 * x) / n).toFixed(0)}%)` : '—';
}

type AccrualFilter = 'all' | 'partial' | 'complete' | 'ai-only';
const ACCRUAL_FILTERS: { key: AccrualFilter; label: string; keep: (r: AccrualRow) => boolean }[] = [
  { key: 'all', label: 'All', keep: () => true },
  { key: 'partial', label: 'Partial', keep: (r) => !r.complete },
  { key: 'complete', label: 'Complete', keep: (r) => r.complete },
  { key: 'ai-only', label: 'AI result only', keep: (r) => r.aiOnly },
];

function Accrual({ records, onExport }: { records: readonly MonitorRecord[]; onExport: ExportFn }) {
  const report = useMemo(() => accrualReport(records), [records]);
  const [filter, setFilter] = useState<AccrualFilter>('partial');
  const keep = ACCRUAL_FILTERS.find((f) => f.key === filter)!.keep;
  const rows = report.rows.filter(keep);
  const t = report.totals;
  return (
    <div data-testid="monitoring-accrual" className="space-y-1">
      <div className="font-medium">Accrual and completeness</div>
      <div className="text-muted">
        {count(t.accessions, 'accession')}: {t.complete} complete, {t.partial} partial. AI results {t.aiResults}, radiology
        reads {t.reports}, DICOM studies {t.dicom}; {t.aiOnly} with only an AI result.
      </div>
      <div className="text-caption text-subtle">
        Complete means the AI result, the report label and the DICOM scanner fields are all present for the accession.
        Daily counts use the date on each item (inference, label and study dates), as TAMIAS has no submission time.
      </div>
      {report.daily.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted">Daily counts ({count(report.daily.length, 'day')})</summary>
          <div className="max-h-48 overflow-auto">
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>Date</th>
                  <th className={TH}>AI results</th>
                  <th className={TH}>Reads</th>
                  <th className={TH}>DICOM studies</th>
                </tr>
              </thead>
              <tbody>
                {report.daily.map((d) => (
                  <tr key={d.date} className="border-t border-line">
                    <td className={TD}>{d.date}</td>
                    <td className={TD}>{d.aiResults}</td>
                    <td className={TD}>{d.reports}</td>
                    <td className={TD}>{d.dicom}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-2 text-muted">
        <select aria-label="Accrual filter" value={filter} onChange={(e) => setFilter(e.target.value as AccrualFilter)} className={SELECT}>
          {ACCRUAL_FILTERS.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
        <span>{count(rows.length, 'accession')}</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onExport('tamias-monitor-accrual.csv', 'accrual-csv', accrualToCsv({ ...report, rows }), 'text/csv')}
        >
          <Download className="h-3 w-3" aria-hidden />
          Download table (CSV)
        </Button>
      </div>
      {rows.length > 0 && (
        <div className="max-h-64 overflow-auto">
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>Accession</th>
                <th className={TH}>Data</th>
                <th className={TH}>Report</th>
                <th className={TH}>DICOM</th>
                <th className={TH}>AI result</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, ROW_LIMIT).map((r) => (
                <tr key={r.accessionNumber} className="border-t border-line">
                  <td className={`${TD} max-w-[10rem] truncate font-mono`} title={r.accessionNumber}>
                    {r.accessionNumber}
                  </td>
                  <td className={TD}>{r.complete ? 'Complete' : 'Partial'}</td>
                  <td className={TD}>{receiptText(r.report)}</td>
                  <td className={TD}>{receiptText(r.dicom)}</td>
                  <td className={TD}>{receiptText(r.aiResult)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > ROW_LIMIT && <div className="text-caption text-subtle">First {ROW_LIMIT} shown; the download has all.</div>}
        </div>
      )}
    </div>
  );
}

const FLAGS: { key: CaseFlag; label: string }[] = [
  { key: 'discordant', label: 'Discordant' },
  { key: 'concordant', label: 'Concordant' },
  { key: 'all', label: 'All' },
];

function Concordance({ records, onExport }: { records: readonly MonitorRecord[]; onExport: ExportFn }) {
  const groups = useMemo(() => concordanceDashboard(records), [records]);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [month, setMonth] = useState('');
  const [flag, setFlag] = useState<CaseFlag>('discordant');
  const group = groups.find((g) => g.key === groupKey) ?? groups[0];
  const cases = useMemo(
    () => (group ? concordanceCases(records, { group: group.key, flag, ...(month ? { month } : {}) }) : []),
    [records, group, flag, month],
  );
  if (!group) return null;
  const ex = group.excluded;
  const excluded = ex.aiIndeterminate + ex.aiFailed + ex.referenceUncertain + ex.referenceMissing;
  return (
    <div data-testid="monitoring-concordance" className="space-y-1">
      <div className="font-medium">Concordance by use case and algorithm</div>
      <div className="flex flex-wrap items-center gap-2 text-muted">
        <select
          aria-label="Use case and algorithm"
          value={group.key}
          onChange={(e) => {
            setGroupKey(e.target.value);
            setMonth('');
          }}
          className={SELECT}
        >
          {groups.map((g) => (
            <option key={g.key} value={g.key}>
              {g.key}
            </option>
          ))}
        </select>
        <span>
          versions {group.versions.join(', ')}; overall {pctCi(group.overall)}, n {group.overall.n}
        </span>
      </div>
      <div className="text-caption text-subtle">
        Concordance is the share of exams where the AI result and the report label agree, with a Wilson 95% interval.
        The Assess-AI guide does not state how its interval is computed. {count(excluded, 'exam')} left out (AI indeterminate or
        failed, or the read uncertain or missing). National rates need other sites' data and are not shown.
      </div>
      <div className="overflow-x-auto">
        <table className={TABLE}>
          <thead>
            <tr>
              <th className={TH}>Month</th>
              <th className={TH}>Exams</th>
              <th className={TH}>Concordant</th>
              <th className={TH}>Discordant</th>
              <th className={TH}>Concordance (95% CI)</th>
              <th className={TH}>AI positive</th>
              <th className={TH}>Report positive</th>
            </tr>
          </thead>
          <tbody>
            {group.months.map((m) => (
              <tr key={m.month} className="border-t border-line">
                <td className={TD}>{m.month}</td>
                <td className={TD}>{m.n}</td>
                <td className={TD}>{share(m.concordant, m.n)}</td>
                <td className={TD}>{share(m.discordant, m.n)}</td>
                <td className={TD}>{pctCi(m)}</td>
                <td className={TD}>{share(m.aiPositive, m.n)}</td>
                <td className={TD}>{share(m.reportPositive, m.n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div data-testid="monitoring-cases" className="space-y-1 pt-1">
        <div className="flex flex-wrap items-center gap-2 text-muted">
          <span>Cases</span>
          <select aria-label="Case filter" value={flag} onChange={(e) => setFlag(e.target.value as CaseFlag)} className={SELECT}>
            {FLAGS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <select aria-label="Case month" value={month} onChange={(e) => setMonth(e.target.value)} className={SELECT}>
            <option value="">All months</option>
            {group.months.map((m) => (
              <option key={m.month} value={m.month}>
                {m.month}
              </option>
            ))}
          </select>
          <span>{count(cases.length, 'case')}</span>
          <Button size="sm" variant="outline" onClick={() => onExport('tamias-monitor-cases.csv', 'cases-csv', casesToCsv(cases), 'text/csv')}>
            <Download className="h-3 w-3" aria-hidden />
            Download cases (CSV)
          </Button>
        </div>
        <div className="text-caption text-subtle">
          Ids are this profile's pseudonyms. To review a case, look the pseudonym up on site, where the salt is kept.
        </div>
        {cases.length > 0 && (
          <div className="max-h-64 overflow-auto">
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>Accession</th>
                  <th className={TH}>Study date</th>
                  <th className={TH}>Result</th>
                  <th className={TH}>Scanner</th>
                  <th className={TH}>Age group</th>
                  <th className={TH}>Sex</th>
                </tr>
              </thead>
              <tbody>
                {cases.slice(0, ROW_LIMIT).map((c, i) => (
                  <tr key={`${c.accessionNumber}-${i}`} className="border-t border-line">
                    <td className={`${TD} max-w-[10rem] truncate font-mono`} title={c.accessionNumber}>
                      {c.accessionNumber}
                    </td>
                    <td className={TD}>{c.studyDate}</td>
                    <td className={TD}>{c.detail}</td>
                    <td className={TD}>
                      {[c.scannerManufacturer, c.scannerStationName, c.scannerSoftwareVersion].filter(Boolean).join(', ') || '—'}
                    </td>
                    <td className={TD}>{c.ageBand ?? '—'}</td>
                    <td className={TD}>{c.sex ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {cases.length > ROW_LIMIT && <div className="text-caption text-subtle">First {ROW_LIMIT} shown; the download has all.</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function AssessAiExport({ records, onExport }: { records: readonly MonitorRecord[]; onExport: ExportFn }) {
  const csv = useMemo(() => assessAiResultsCsv(records), [records]);
  return (
    <div data-testid="monitoring-assess-ai-export" className="space-y-1">
      <div className="font-medium">Assess-AI file layout</div>
      <div className="text-caption text-subtle">
        AI Results CSV as in the Assess-AI Ingest Specification v2.1, or the same records as Assess-AI data dictionary
        objects (JSON). These are files on this device; TAMIAS does not send them anywhere. Ids stay pseudonymised, Age is
        left empty and report text is never included.
      </div>
      {csv.gaps.length > 0 && (
        <div data-testid="assess-ai-gaps" className="text-warning">
          Required values missing: {csv.gaps.map((g) => `${g.column} (${count(g.missing, 'row')})`).join(', ')}.
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => onExport('assess-ai-results.csv', 'assess-ai-csv', csv.text, 'text/csv')}>
          <Download className="h-3 w-3" aria-hidden />
          Export AI Results CSV (Assess-AI)
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onExport('assess-ai-objects.json', 'assess-ai-json', JSON.stringify(assessAiJson(records), null, 2), 'application/json')}
        >
          <FileJson className="h-3 w-3" aria-hidden />
          Export data dictionary objects (JSON)
        </Button>
      </div>
    </div>
  );
}

/** The Assess-AI style reports and exports for the loaded records. */
export function MonitoringRegistry({ records, onExport }: { records: readonly MonitorRecord[]; onExport: ExportFn }) {
  if (records.length === 0) return null;
  return (
    <div data-testid="monitoring-registry" className="space-y-3">
      <Accrual records={records} onExport={onExport} />
      <Concordance records={records} onExport={onExport} />
      <AssessAiExport records={records} onExport={onExport} />
    </div>
  );
}
