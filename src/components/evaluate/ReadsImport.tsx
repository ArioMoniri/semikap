/**
 * New comparison › Readers vs AI › step 2's tool: import a table of
 * case-level reads (one row per case, a column per reader, one for the AI,
 * optionally a reference), or try the made-up example that comes with the
 * app. The file is read on this device. Its column headers are shown here
 * only, to pick the AI and the reference; what is kept names the readers
 * "Reader 1, 2…", the AI "AI" or what the person types, and the cases by
 * pseudonym (lib/benchmark/reads.ts). With no header that looks like an AI's
 * the person picks the AI's column; until then Next waits (`onPending`).
 */

import { useEffect, useState } from 'react';
import { exampleReads, guessColumns, listReads, readsFromTable, saveReads, type ReadsTable } from '../../lib/benchmark/reads';
import { readTableFile, type Table } from '../../lib/stats/table-import';
import { profileSalt } from '../../lib/workspace/profiles';
import { downloadText } from '../../lib/ui/download';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Field, Input, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { ADDING_READS_WAIT } from '../../lib/benchmark/comparison-setup';

/** A small table to start from: four readers and an AI, the readers' majority as the reference. */
const TEMPLATE = ['case,Reader 1,Reader 2,Reader 3,Reader 4,AI', 'case001,present,present,absent,present,present', 'case002,absent,absent,absent,present,absent', ''].join('\n');

/** Why Next waits while a table is open here. */
const CHOOSE_AI_WAIT = "Choose the AI's column, then add the reads.";

export function ReadsImport({
  profileId,
  onAdded,
  onPending,
}: {
  profileId: string | null;
  onAdded(t: ReadsTable): void;
  /** Why Next must wait (the AI's column is not chosen yet), or null. */
  onPending?(reason: string | null): void;
}) {
  const [table, setTable] = useState<Table | null>(null);
  const [ai, setAi] = useState<number | null>(null);
  const [reference, setReference] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // While the reads are converted and saved, Next waits too: pressed then, it would find no reads.
  const pending = busy ? ADDING_READS_WAIT : table && ai === null ? CHOOSE_AI_WAIT : null;
  useEffect(() => {
    onPending?.(pending);
    return () => onPending?.(null);
  }, [pending, onPending]);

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
      setName('');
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
      const t = await readsFromTable(table, { ai, reference, name }, profileSalt(profileId), new Date().toISOString());
      await saveReads(profileId, t);
      setTable(null);
      onAdded(t);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addExample() {
    if (!profileId) return;
    setBusy(true);
    setError(null);
    try {
      // One example per profile: added again, the one kept is chosen.
      const kept = (await listReads(profileId)).find((t) => t.example);
      const t = kept ?? (await exampleReads(profileSalt(profileId), new Date().toISOString()));
      if (!kept) await saveReads(profileId, t);
      // The example replaces a table still open here.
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
        <Button variant="ghost" size="xs" onClick={() => void addExample()} disabled={busy || !profileId}>
          Use the example reads
        </Button>
      </div>
      <p className="text-body-sm text-subtle">The example is 40 made-up cases read by 4 readers and an AI, to try this page.</p>
      {table && (
        <div className="space-y-2 rounded-sm border border-line bg-raised p-3">
          <div className="grid grid-cols-3 gap-3">
            <Field label="The AI's column" help={ai === null ? 'No column header looks like an AI. Choose its column.' : undefined}>
              <Select
                value={ai === null ? '' : String(ai)}
                onChange={(e) => {
                  const v = e.target.value === '' ? null : Number(e.target.value);
                  setAi(v);
                  if (v !== null && reference === v) setReference(null);
                }}
              >
                {ai === null && <option value="">Choose a column</option>}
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
            <Field label="The AI's name (optional)">
              <Input value={name} maxLength={60} placeholder="AI" onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
          <p className="text-body-sm text-muted">
            {count(table.rows.length, 'case')}, {count(readers, 'reader')}. Readers are kept as Reader 1, 2…, case ids as pseudonyms, and
            no column header.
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
