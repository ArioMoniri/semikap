/**
 * Labels from reports on the Monitoring page: paste or import report text,
 * label each finding with the local rules (NegEx / pyConText style, CheXpert
 * outcomes), review each label with its trigger and finding highlighted,
 * override where the rules are wrong, export the labels with their
 * provenance, and use them as the radiologist read of the monitoring records.
 * Report text stays in this tab's memory: it is not saved, uploaded or
 * exported.
 */

import { useMemo, useState, type ReactNode } from 'react';
import { Check, Download, FileJson, FileText, RotateCcw, Tags } from 'lucide-react';
import { EXTRACTOR_VERSION, type Mention } from '../lib/monitor/report-extract';
import {
  DEFAULT_LEXICON,
  lexiconId,
  lexiconToJson,
  parseLexiconCsv,
  parseLexiconJson,
  type LabelValue,
  type Lexicon,
} from '../lib/monitor/report-lexicon';
import {
  labelReports,
  labelsToCsv,
  labelsToJson,
  overrideLabel,
  parseReportsCsv,
  type ApplyOptions,
  type ApplyResult,
  type LabelRow,
  type ReportText,
} from '../lib/monitor/report-labels';
import { downloadText } from '../lib/ui/download';
import { count } from '../lib/ui/format';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { Checkbox } from './ui/Input';

const SELECT = 'h-7 rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';
const LABELS: LabelValue[] = ['positive', 'negative', 'uncertain', 'not-mentioned'];
const LABEL_TEXT: Record<LabelValue, string> = {
  positive: 'positive',
  negative: 'negative',
  uncertain: 'uncertain',
  'not-mentioned': 'not mentioned',
};
const PAGE = 50;

/** The evidence sentence with the trigger and the finding marked. */
function Evidence({ text, e }: { text: string; e: Mention }) {
  const spans = [
    { start: e.start, end: e.end, cls: 'rounded-sm bg-accent-fill/25 px-0.5 font-medium text-fg', title: 'finding' },
    ...(e.trigger ? [{ start: e.trigger.start, end: e.trigger.end, cls: 'bg-transparent text-fg underline decoration-danger decoration-2 underline-offset-2', title: `${e.trigger.kind} trigger` }] : []),
  ].sort((a, b) => a.start - b.start);
  const parts: ReactNode[] = [];
  let at = e.sentenceStart;
  spans.forEach((s, i) => {
    if (s.start < at) return;
    parts.push(text.slice(at, s.start));
    parts.push(
      <mark key={i} className={s.cls} title={s.title}>
        {text.slice(s.start, s.end)}
      </mark>,
    );
    at = s.end;
  });
  parts.push(text.slice(at, e.sentenceEnd));
  return <span className="break-words">{parts}</span>;
}

export function ReportLabelsPanel({
  recordCount,
  resultIndicators,
  onApply,
}: {
  /** Monitoring records loaded; labels can be applied when there are any. */
  recordCount: number;
  /** AI result indicators in the records (aiResult.resultIndicator: "ICH", "PE"), to suggest the finding. */
  resultIndicators: string[];
  onApply(rows: LabelRow[], opts: Omit<ApplyOptions, 'salt'>): Promise<ApplyResult>;
}) {
  const [reports, setReports] = useState<ReportText[]>([]);
  const [lexicon, setLexicon] = useState<Lexicon>(DEFAULT_LEXICON);
  const [lexiconSource, setLexiconSource] = useState('default lexicon');
  const [replaceFindings, setReplaceFindings] = useState(false);
  const [historicalAs, setHistoricalAs] = useState<'uncertain' | 'negative' | 'positive'>('uncertain');
  const [overrides, setOverrides] = useState<Map<string, LabelValue>>(new Map());
  const [finding, setFinding] = useState(DEFAULT_LEXICON.findings[0]!.id);
  const [filter, setFilter] = useState<LabelValue | 'all' | 'confirmed'>('all');
  const [shown, setShown] = useState(PAGE);
  const [pasteId, setPasteId] = useState('report-1');
  const [pasteText, setPasteText] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [notMentionedNegative, setNotMentionedNegative] = useState(true);

  const textById = useMemo(() => new Map(reports.map((r) => [r.id, r.text])), [reports]);
  const extracted = useMemo(() => labelReports(reports, lexicon, { historicalAs }), [reports, lexicon, historicalAs]);
  const rows = useMemo(() => {
    let out = extracted;
    for (const [key, label] of overrides) {
      const [reportId, findingId] = key.split('\u0000') as [string, string];
      out = overrideLabel(out, reportId, findingId, label);
    }
    return out;
  }, [extracted, overrides]);
  const findingRows = rows.filter((r) => r.findingId === finding);
  const visible = findingRows.filter((r) => (filter === 'all' ? true : filter === 'confirmed' ? r.provenance === 'confirmed' : r.label === filter));
  const tally = Object.fromEntries(LABELS.map((l) => [l, findingRows.filter((r) => r.label === l).length])) as Record<LabelValue, number>;
  const confirmed = rows.filter((r) => r.provenance === 'confirmed').length;
  const findingIds = lexicon.findings.map((f) => f.id);
  const activeFinding = findingIds.includes(finding) ? finding : findingIds[0]!;

  function addReports(add: ReportText[], from: string) {
    const ids = new Set(reports.map((r) => r.id));
    const dup = add.filter((r) => ids.has(r.id)).map((r) => r.id);
    const fresh = add.filter((r) => !ids.has(r.id));
    setReports([...reports, ...fresh]);
    setNotice(`${count(fresh.length, 'report')} added from ${from}${dup.length ? `; ${dup.length} with an id already loaded were skipped` : ''}.`);
  }

  async function onReportsFile(f: File | undefined) {
    if (!f) return;
    setNotice(null);
    const res = parseReportsCsv(await f.text());
    if (res.errors.length > 0) {
      setErrors(res.errors.slice(0, 5).map((e) => `${f.name}, line ${e.line}: ${e.message}`).concat(res.errors.length > 5 ? [`and ${res.errors.length - 5} more.`] : []));
      return;
    }
    setErrors([]);
    addReports(res.reports, f.name);
  }

  function onPaste() {
    const id = pasteId.trim();
    if (!id || !pasteText.trim()) return;
    if (textById.has(id)) {
      setErrors([`A report with id ${id} is already loaded.`]);
      return;
    }
    setErrors([]);
    addReports([{ id, text: pasteText }], 'the text box');
    setPasteText('');
    const m = /^(.*?)(\d+)$/.exec(id);
    setPasteId(m ? `${m[1]}${Number(m[2]) + 1}` : `${id}-2`);
  }

  async function onLexiconFile(f: File | undefined) {
    if (!f) return;
    try {
      const text = await f.text();
      const lex = /\.json$/i.test(f.name) ? parseLexiconJson(text) : parseLexiconCsv(text, DEFAULT_LEXICON, { replace: replaceFindings });
      setLexicon(lex);
      setLexiconSource(f.name);
      setErrors([]);
      setNotice(`Lexicon from ${f.name}: ${count(lex.findings.length, 'finding')}.`);
    } catch (e) {
      setErrors([`${f.name} was not loaded: ${(e as Error).message}`]);
    }
  }

  function setLabel(r: LabelRow, label: LabelValue) {
    const next = new Map(overrides);
    next.set(`${r.reportId}\u0000${r.findingId}`, label);
    setOverrides(next);
  }

  function onReset(r: LabelRow) {
    const next = new Map(overrides);
    next.delete(`${r.reportId}\u0000${r.findingId}`);
    setOverrides(next);
  }

  function onConfirmShown() {
    const next = new Map(overrides);
    for (const r of visible.slice(0, shown)) next.set(`${r.reportId}\u0000${r.findingId}`, r.label);
    setOverrides(next);
  }

  async function onUse() {
    const res = await onApply(rows, {
      findingId: activeFinding,
      notMentionedAs: notMentionedNegative ? 'negative' : 'skip',
      extractorVersion: `${EXTRACTOR_VERSION} ${lexiconId(lexicon)}`,
      labelDateTime: new Date().toISOString(),
    });
    const label = lexicon.findings.find((f) => f.id === activeFinding)?.label ?? activeFinding;
    setNotice(
      `${label}: the read of ${count(res.matched, 'exam')} now comes from the report labels` +
        `${res.skipped ? `; ${res.skipped} not mentioned left unchanged` : ''}` +
        `${res.unmatched.length ? `; ${count(res.unmatched.length, 'report')} matched no exam (ids are compared as given and after hashing with this profile's salt)` : ''}.`,
    );
  }

  const suggested = resultIndicators.map((u) => u.toLowerCase());

  return (
    <div data-testid="report-labels" className="space-y-2">
      <div className="font-medium text-fg">Labels from reports</div>
      <p className="text-caption text-subtle">
        Rule-based labels on this device: a finding lexicon with negation, uncertainty and history triggers (NegEx,
        pyConText) and CheXpert-style outcomes. The IMPRESSION decides when it mentions the finding. Report text stays in
        this tab; it is not saved or exported.
      </p>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <FilePicker
          label="Import reports"
          inputLabel="Import reports (CSV with an id and a report column)"
          help="CSV or TSV, one report per row: id and report columns."
          accept=".csv,.tsv,.txt"
          onFiles={(f) => void onReportsFile(f[0])}
        />
        <FilePicker
          label="Lexicon"
          inputLabel="Import a lexicon (JSON or CSV)"
          help={`In use: ${lexiconSource}, ${count(lexicon.findings.length, 'finding')}.`}
          accept=".json,.csv,.tsv,.txt"
          onFiles={(f) => void onLexiconFile(f[0])}
        />
        <div className="flex flex-col gap-1">
          <Checkbox checked={replaceFindings} onChange={(e) => setReplaceFindings(e.target.checked)} label="A CSV lexicon replaces the default findings" />
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => downloadText('tamias-lexicon.json', lexiconToJson(lexicon), 'application/json')}>
              <Download className="h-3 w-3" aria-hidden />
              Export lexicon (JSON)
            </Button>
            {lexicon !== DEFAULT_LEXICON && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setLexicon(DEFAULT_LEXICON);
                  setLexiconSource('default lexicon');
                }}
              >
                <RotateCcw className="h-3 w-3" aria-hidden />
                Default lexicon
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <label className="flex items-center gap-2 text-muted">
          Report id
          <input aria-label="Report id" className={`${SELECT} w-40`} value={pasteId} onChange={(e) => setPasteId(e.target.value)} />
        </label>
        <textarea
          aria-label="Report text"
          placeholder="Paste a report here, for example: FINDINGS: ... IMPRESSION: No pneumothorax."
          className="block h-20 w-full rounded-sm border border-line-control bg-raised p-2 text-body-sm"
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
        />
        <Button size="sm" variant="outline" disabled={!pasteText.trim() || !pasteId.trim()} onClick={onPaste}>
          <FileText className="h-3 w-3" aria-hidden />
          Add report
        </Button>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="space-y-0.5 text-danger">
          {errors.map((e, i) => (
            <div key={i} className="break-words">
              {e}
            </div>
          ))}
        </div>
      )}
      {notice && <div className="text-muted">{notice}</div>}

      {reports.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-muted">
            <span className="font-medium text-fg">{count(reports.length, 'report')}</span>
            <select aria-label="Finding to review" className={SELECT} value={activeFinding} onChange={(e) => setFinding(e.target.value)}>
              {lexicon.findings.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                  {suggested.some((u) => f.id.includes(u) || f.label.toLowerCase().includes(u)) ? ' (AI result indicator)' : ''}
                </option>
              ))}
            </select>
            <select aria-label="Show labels" className={SELECT} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
              <option value="all">all labels</option>
              {LABELS.map((l) => (
                <option key={l} value={l}>
                  {LABEL_TEXT[l]} ({tally[l]})
                </option>
              ))}
              <option value="confirmed">confirmed by you</option>
            </select>
            <label className="inline-flex items-center gap-1">
              History mentions count as
              <select aria-label="History mentions count as" className={SELECT} value={historicalAs} onChange={(e) => setHistoricalAs(e.target.value as typeof historicalAs)}>
                <option value="uncertain">uncertain</option>
                <option value="negative">negative</option>
                <option value="positive">positive</option>
              </select>
            </label>
          </div>
          <div className="text-caption text-subtle">
            {LABELS.map((l) => `${LABEL_TEXT[l]} ${tally[l]}`).join(', ')}. {confirmed} label{confirmed === 1 ? '' : 's'} confirmed by you; the rest are
            extracted. Finding words are highlighted, triggers underlined.
          </div>

          <div data-testid="report-labels-table" className="overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-left text-caption">
              <colgroup>
                <col className="w-[18%]" />
                <col className="w-[22%]" />
                <col />
              </colgroup>
              <thead>
                <tr className="text-muted">
                  <th className="py-1 pr-2">Report</th>
                  <th className="py-1 pr-2">Label</th>
                  <th className="py-1">Evidence</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, shown).map((r) => (
                  <tr key={r.reportId} className="border-t border-line align-top">
                    <td className="break-words py-1 pr-2 font-mono">{r.reportId}</td>
                    <td className="py-1 pr-2">
                      <select
                        aria-label={`Label for ${r.reportId}`}
                        className={SELECT}
                        value={r.label}
                        onChange={(e) => setLabel(r, e.target.value as LabelValue)}
                      >
                        {LABELS.map((l) => (
                          <option key={l} value={l}>
                            {LABEL_TEXT[l]}
                          </option>
                        ))}
                      </select>
                      <div className="mt-0.5 flex items-center gap-1">
                        <span className={r.provenance === 'confirmed' ? 'text-success' : 'text-subtle'}>{r.provenance}</span>
                        {r.provenance === 'confirmed' && r.label !== r.extracted && <span className="text-subtle">(rules: {LABEL_TEXT[r.extracted]})</span>}
                        {r.provenance === 'confirmed' ? (
                          <button type="button" className="text-muted underline" onClick={() => onReset(r)}>
                            undo
                          </button>
                        ) : (
                          <button type="button" className="text-muted underline" onClick={() => setLabel(r, r.label)}>
                            confirm
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-1">
                      {r.evidence ? (
                        <>
                          <Evidence text={textById.get(r.reportId) ?? ''} e={r.evidence} />
                          <div className="text-subtle">
                            {r.evidence.sectionName || 'no section header'}
                            {r.evidence.trigger ? ` · ${r.evidence.trigger.kind} trigger "${r.evidence.trigger.text}"` : ''}
                            {r.evidence.historical ? ' · history' : ''}
                            {r.evidence.stable ? ' · unchanged' : ''}
                          </div>
                        </>
                      ) : (
                        <span className="text-subtle">Not mentioned outside indication, history, comparison and technique.</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length > shown && (
            <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)}>
              Show {Math.min(PAGE, visible.length - shown)} more of {visible.length - shown}
            </Button>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={onConfirmShown} disabled={visible.length === 0}>
              <Check className="h-3 w-3" aria-hidden />
              Confirm the labels shown
            </Button>
            <Button size="sm" variant="outline" onClick={() => downloadText('tamias-report-labels.csv', labelsToCsv(rows, lexicon), 'text/csv')}>
              <Download className="h-3 w-3" aria-hidden />
              Export labels (CSV)
            </Button>
            <Button size="sm" variant="outline" onClick={() => downloadText('tamias-report-labels.json', labelsToJson(rows, lexicon), 'application/json')}>
              <FileJson className="h-3 w-3" aria-hidden />
              Export labels (JSON)
            </Button>
          </div>

          <div className="space-y-1 rounded-sm border border-line p-2">
            <div className="text-muted">
              Use the {lexicon.findings.find((f) => f.id === activeFinding)?.label ?? activeFinding} labels as the radiologist read of the monitoring
              records with the same id. Extracted labels are recorded as source report-rules, confirmed ones as manual.
            </div>
            <Checkbox
              checked={notMentionedNegative}
              onChange={(e) => setNotMentionedNegative(e.target.checked)}
              label="A report that does not mention the finding is a negative read"
            />
            <Button size="sm" disabled={recordCount === 0} onClick={() => void onUse()} title={recordCount === 0 ? 'Import monitoring records first.' : undefined}>
              <Tags className="h-3 w-3" aria-hidden />
              Use as the read in monitoring records
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
