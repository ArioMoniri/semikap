/**
 * Import already-computed results (the "Excel path").
 *
 * A user who scored two (or more) models offline exports a CSV/TSV — one row per
 * (case, model) with a `dice` column (and optionally `iou` / `hd95` / `assd`) —
 * and drops it here. Each row becomes a synthetic benchmark record, so the
 * existing comparison table and the statistical-comparison panel light up with
 * NO inference on this device. Nothing is uploaded.
 */

import { useState } from 'react';
import { FileSpreadsheet, Trash2 } from 'lucide-react';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { MetricRangeError, missingCellsNote, readSegResultsFile, type FractionMetric } from '../lib/stats/results-import';
import { exampleResultsFile } from '../lib/benchmark/example-results';
import { segRowsToRecords } from '../lib/benchmark/import-records';
import { RESULTS_TEMPLATE } from '../lib/ui/templates';
import { appendRecords } from '../lib/benchmark/store';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { count } from '../lib/ui/format';

const metricLabel = (k: FractionMetric): string => (k === 'dice' ? 'Dice' : 'IoU');

function download(name: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** `example`: offer the bundled example file (not where the results must name other cases). */
export function BenchmarkResultsImportPanel({ example = true }: { example?: boolean } = {}) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A file refused only because its Dice / IoU columns are in percent: offered "divide by 100". */
  const [percentRetry, setPercentRetry] = useState<{ file: { name: string; bytes: Uint8Array }; columns: FractionMetric[] } | null>(null);

  const importedCount = records.filter((r) => r.model.version === 'imported').length;

  async function onFile(file: File | { name: string; bytes: Uint8Array } | undefined, fromPercent: FractionMetric[] = []) {
    setNotice(null);
    setError(null);
    setPercentRetry(null);
    if (!file || !profileId) return;
    let bytes: Uint8Array | null = null;
    try {
      bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes;
      const { rows, missing } = await readSegResultsFile(file.name, bytes, { fromPercent });
      if (rows.length === 0) {
        setError('No data rows found in that file.');
        return;
      }
      const recs = segRowsToRecords(rows, {
        profileId,
        appVersion: __APP_VERSION__,
        datasetName: file.name,
        createdAt: new Date().toISOString(),
      });
      // Persist and add to the screen's list. Every import has its own ids
      // (lib/benchmark/import-records.ts), so the list matches what is stored.
      // The list is read after the write, not when the file was picked: another
      // file imported meanwhile is kept.
      await appendRecords(profileId, recs);
      const byId = new Map(useBenchmarkStore.getState().records.map((r) => [r.id, r]));
      for (const r of recs) byId.set(r.id, r);
      setRecords([...byId.values()]);
      const models = [...new Set(rows.map((r) => r.model))];
      const scaled = fromPercent.length
        ? `Divided the ${fromPercent.map(metricLabel).join(' and ')} values by 100 (the file gives them in percent). `
        : '';
      const gaps = missingCellsNote(missing);
      setNotice(
        `${scaled}Imported ${count(rows.length, 'row')} for ${count(models.length, 'model')}: ${models.join(', ')}. ` +
          (gaps ? `${gaps} ` : '') +
          `The comparison table and statistical panel now include them.`,
      );
    } catch (e) {
      setError(`Could not import results: ${(e as Error).message}`);
      if (e instanceof MetricRangeError && e.percentColumns.length && bytes) {
        setPercentRetry({ file: { name: file.name, bytes }, columns: e.percentColumns });
      }
    }
  }

  function clearImported() {
    setRecords(records.filter((r) => r.model.version !== 'imported'));
    setNotice('Cleared imported rows from this view. (Stored copies remain until you Clear all runs.)');
  }

  return (
    <section className="space-y-2 text-body-sm">
      <div className="text-muted">
        One row per case and model, with a <code>dice</code> column (optionally{' '}
        <code>iou</code>, <code>hd95</code>, <code>assd</code>, <code>patientId</code>). CSV with commas, semicolons or
        tabs (decimal commas are read in semicolon and tab files) or an .xlsx workbook (first sheet). No inference, no upload.
      </div>
      <FilePicker
        label="Results file (.csv, .tsv or .xlsx)"
        accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values"
        onFiles={(f) => void onFile(f[0])}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => download(RESULTS_TEMPLATE.name, RESULTS_TEMPLATE.text, RESULTS_TEMPLATE.type)}
        >
          <FileSpreadsheet className="h-3 w-3" /> Download template
        </Button>
        {example && (
          <Button size="sm" variant="ghost" onClick={() => void onFile(exampleResultsFile('segmentation'))}>
            Load example
          </Button>
        )}
        {importedCount > 0 && (
          <Button size="sm" variant="ghost" onClick={clearImported}>
            <Trash2 className="h-3 w-3" /> Remove imported ({importedCount})
          </Button>
        )}
      </div>
      {notice && <div className="text-success">{notice}</div>}
      {error && <div className="text-danger">{error}</div>}
      {percentRetry && (
        <Button size="sm" variant="secondary" onClick={() => void onFile(percentRetry.file, percentRetry.columns)}>
          These look like percentages — divide {percentRetry.columns.map(metricLabel).join(' and ')} by 100
        </Button>
      )}
    </section>
  );
}
