/**
 * Load a locked study's files again (#258 S3). The study store keeps the plan
 * and the data fingerprint, never the rows, so after a reload the results
 * page asks for the same files. Each is checked against the locked
 * fingerprint as soon as it is read; one that differs is refused, with which
 * file and why. Nothing here is a result, but it sits on the results page,
 * so it carries `data-result` like every component in this folder.
 */
import { useEffect, useMemo, useState } from 'react';
import type { LockedVersion } from '../../../lib/plan/study';
import { expectedFiles, joinLockedFiles, readLockedFile, type LoadedRows, type ReadFile } from '../../../lib/results/reload';
import { profileSalt } from '../../../lib/workspace/profiles';
import { FilePicker } from '../../ui/FilePicker';
import { InlineMessage } from '../../ui/Panel';

const TABLES = '.csv,.tsv,.txt,.xlsx';
const BOXES = '.csv,.tsv,.txt,.json,.geojson';

export function ReloadFiles({ version, profileId, onRows }: { version: LockedVersion; profileId: string; onRows(rows: LoadedRows): void }) {
  const plan = version.plan;
  const expected = useMemo(() => expectedFiles(version.data, plan), [version.data, plan]);
  const [read, setRead] = useState<Record<string, ReadFile | 'reading'>>({});
  const [problem, setProblem] = useState<string | null>(null);

  async function pick(key: string, files: File[]) {
    const f = files[0];
    const e = expected.find((x) => x.key === key);
    if (!f || !e) return;
    setRead((r) => ({ ...r, [key]: 'reading' }));
    const bytes = new Uint8Array(await f.arrayBuffer());
    const result = await readLockedFile(e, { name: f.name, bytes }, profileSalt(profileId), plan);
    setRead((r) => ({ ...r, [key]: result }));
  }

  // Once every file is read and accepted: join them and check the whole fingerprint.
  useEffect(() => {
    const parsed = new Map<string, NonNullable<ReadFile['parsed']>>();
    for (const e of expected) {
      const r = read[e.key];
      if (!r || r === 'reading' || !r.check.ok || !r.parsed) return;
      parsed.set(e.key, r.parsed);
    }
    const joined = joinLockedFiles(plan, version.data, parsed);
    if ('rows' in joined) {
      setProblem(null);
      onRows(joined.rows);
    } else setProblem(joined.problem);
  }, [read, expected, plan, version.data, onRows]);

  return (
    <div className="space-y-3" data-result="reload" data-testid="results-reload">
      <InlineMessage role="note">
        The study keeps its plan and the fingerprint of its files, not their rows. Load the same files again: each one is checked
        against the fingerprint locked with the plan, and a different file is refused.
      </InlineMessage>
      <div className="grid gap-3 md:grid-cols-2">
        {expected.map((e) => {
          const r = read[e.key];
          return (
            <div key={e.key} className="space-y-1">
              <FilePicker
                label={e.label}
                inputLabel={`Load again: ${e.label}`}
                accept={e.role.endsWith('boxes') || e.role.endsWith('cells') ? BOXES : TABLES}
                onFiles={(files) => void pick(e.key, files)}
                refused={!!r && r !== 'reading' && !r.check.ok}
              />
              {r === 'reading' && <p className="text-body-sm text-muted">Reading…</p>}
              {r && r !== 'reading' && !r.check.ok && (
                <InlineMessage tone="danger" role="alert">
                  {r.check.message}
                </InlineMessage>
              )}
              {r && r !== 'reading' && r.check.ok && (
                <InlineMessage tone="success" role="status">
                  {r.check.note ?? 'Matches the locked file.'}
                </InlineMessage>
              )}
            </div>
          );
        })}
      </div>
      {problem && (
        <InlineMessage tone="danger" role="alert">
          {problem}
        </InlineMessage>
      )}
    </div>
  );
}
