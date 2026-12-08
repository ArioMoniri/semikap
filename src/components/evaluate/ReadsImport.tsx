/**
 * New comparison › Readers vs AI › step 2's tool: import a table of
 * case-level reads (one row per case, a column per reader, one for the AI,
 * optionally a reference). The file is read on this device. Its column
 * headers are shown here only, to pick the AI and the reference; what is
 * kept names the readers "Reader 1, 2…" and the cases by pseudonym
 * (lib/benchmark/reads.ts).
 */

import { useState } from 'react';
import { guessColumns, readsFromTable, saveReads, type ReadsTable } from '../../lib/benchmark/reads';
import { readTableFile, type Table } from '../../lib/stats/table-import';
import { profileSalt } from '../../lib/workspace/profiles';
import { downloadText } from '../../lib/ui/download';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Field, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';

/** A small table to start from: four readers and an AI, the readers' majority as the reference. */
const TEMPLATE = ['case,Reader 1,Reader 2,Reader 3,Reader 4,AI', 'case001,present,present,absent,present,present', 'case002,absent,absent,absent,present,absent', ''].join('\n');

export function ReadsImport({ profileId, onAdded }: { profileId: string | null; onAdded(t: ReadsTable): void }) {
  const [table, setTable] = useState<Table | null>(null);
  const [ai, setAi] = useState(-1);
  const [reference, setReference] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(files: File[]) {
    const f = files[0];
    if (!f) return;
    setError(null);
    try {
      const t = await readTableFile(f.name, new Uint8Array(await f.arrayBuffer()));
      const g = guessColumns(t.header);
      setTable(t);
      setAi(g.ai);
      setReference(g.reference);
    } catch (e) {
      setTable(null);
      setError((e as Error).message);
    }
  }

  async function add() {
    if (!table || !profileId) return;
    setBusy(true);
    setError(null);
    try {
      const t = await readsFromTable(table, { ai, reference }, profileSalt(profileId), new Date().toISOString());
      await saveReads(profileId, t);
      setTable(null);
      onAdded(t);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const columns = table ? table.header.map((h, i) => ({ i, h: h || `Column ${i + 1}` })).filter((c) => c.i > 0) : [];
  const readers = table ? columns.filter((c) => c.i !== ai && c.i !== reference).length : 0;

  return (
    <div className="space-y-3">
      <p className="text-body-sm text-muted">A row per case: the case id, a column per reader, one for the AI and an optional reference.</p>
      <div className="flex flex-wrap items-end gap-3">
        <FilePicker label="Table of reads (.csv, .tsv or .xlsx)" accept=".csv,.tsv,.txt,.xlsx" testId="reads-file" onFiles={(f) => void onFile(f)} />
        <Button variant="ghost" size="xs" onClick={() => downloadText('tamias-reads-template.csv', TEMPLATE, 'text/csv')}>
          Download template
        </Button>
      </div>
      {table && (
        <div className="space-y-2 rounded-sm border border-line bg-raised p-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="The AI's column">
              <Select value={String(ai)} onChange={(e) => {
                  const v = Number(e.target.value);
                  setAi(v);
                  if (reference === v) setReference(null);
                }}
              >
                {columns.map((c) => (
                  <option key={c.i} value={c.i}>
                    {c.h}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Reference">
              <Select value={reference === null ? '' : String(reference)} onChange={(e) => setReference(e.target.value === '' ? null : Number(e.target.value))}>
                <option value="">The readers' majority</option>
                {columns
                  .filter((c) => c.i !== ai)
                  .map((c) => (
                    <option key={c.i} value={c.i}>
                      {c.h}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
          <p className="text-body-sm text-muted">
            {count(table.rows.length, 'case')}, {count(readers, 'reader')}. Readers are kept as Reader 1, 2… and case ids as pseudonyms.
          </p>
          <Button variant="primary" size="xs" onClick={() => void add()} disabled={busy || !profileId}>
            {busy ? 'Adding…' : 'Add these reads'}
          </Button>
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </div>
  );
}
