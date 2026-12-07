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
import { parseSegResultsFile } from '../lib/stats/results-import';
import { exampleResultsFile } from '../lib/benchmark/example-results';
import { segRowsToRecords } from '../lib/benchmark/import-records';
import { appendRecord } from '../lib/benchmark/store';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { count } from '../lib/ui/format';

const TEMPLATE = 'caseId,model,dice,iou,hd95,assd\ncase001,ModelA,0.91,0.83,3.4,0.9\ncase001,ModelB,0.74,0.60,7.1,2.2\ncase002,ModelA,0.88,0.79,4.1,1.1\ncase002,ModelB,0.69,0.53,9.0,3.0\n';

function download(name: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function BenchmarkResultsImportPanel() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const importedCount = records.filter((r) => r.model.version === 'imported').length;

  async function onFile(file: File | { name: string; bytes: Uint8Array } | undefined) {
    setNotice(null);
    setError(null);
    if (!file || !profileId) return;
    try {
      const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes;
      const rows = await parseSegResultsFile(file.name, bytes);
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
      // Persist + merge into the store, de-duplicating by record id so a
      // re-import of the same file replaces rather than doubles.
      for (const r of recs) await appendRecord(profileId, r);
      const byId = new Map(records.map((r) => [r.id, r]));
      for (const r of recs) byId.set(r.id, r);
      setRecords([...byId.values()]);
      const models = [...new Set(rows.map((r) => r.model))];
      setNotice(
        `Imported ${count(rows.length, 'row')} for ${count(models.length, 'model')}: ${models.join(', ')}. ` +
          `The comparison table and statistical panel now include them.`,
      );
    } catch (e) {
      setError(`Could not import results: ${(e as Error).message}`);
    }
  }

  function clearImported() {
    setRecords(records.filter((r) => r.model.version !== 'imported'));
    setNotice('Cleared imported rows from this view. (Stored copies remain until you Clear all runs.)');
  }

  return (
    <section className="space-y-2 text-body-sm">
      <div className="text-muted">
        One row per <em>case, model</em> with a <code>dice</code> column (optionally{' '}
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
          onClick={() => download('tamias-results-template.csv', TEMPLATE, 'text/csv')}
        >
          <FileSpreadsheet className="h-3 w-3" /> Download template
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void onFile(exampleResultsFile('segmentation'))}>
          Load example
        </Button>
        {importedCount > 0 && (
          <Button size="sm" variant="ghost" onClick={clearImported}>
            <Trash2 className="h-3 w-3" /> Remove imported ({importedCount})
          </Button>
        )}
      </div>
      {notice && <div className="text-success">{notice}</div>}
      {error && <div className="text-danger">{error}</div>}
    </section>
  );
}
