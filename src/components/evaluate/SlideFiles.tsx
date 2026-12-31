/**
 * The data of a pathology draft (#258 D2): the slide list, the reference,
 * each product's scores, and the files the plan's other sections take
 * (readers' scores, the scoring region, cell points, QC flags). Each file is
 * read on this device with the profile's salt, on the plan's scale, and the
 * files are joined into the data check and the data fingerprint the lock
 * records. Counts only are shown: no score, call or result before the lock.
 *
 * The rows are kept in memory only. After a reload the files are loaded
 * again; the plan keeps every setting.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { joinSlideFiles, parseSlideFile, slideFilesFor, type ParsedSlideFile } from '../../lib/pathology/eval/study-files';
import type { SlideStudy } from '../../lib/pathology/eval/slide-study';
import type { AnalysisPlan } from '../../lib/plan/plan';
import { count } from '../../lib/ui/format';
import { profileSalt } from '../../lib/workspace/profiles';
import { FilePicker } from '../ui/FilePicker';
import { InlineMessage } from '../ui/Panel';

const TABLES = '.csv,.tsv,.txt,.xlsx';
const POINTS = '.json,.geojson';

/** What the draft's slide files give: the joined study once every required file is read, and what is missing or refused. */
export interface SlideData {
  study: SlideStudy | null;
  /** Required files not loaded yet, by label. */
  missing: string[];
  /** Refused files and join problems, in words. */
  problems: string[];
}

type Read = { ok: ParsedSlideFile } | { error: string } | 'reading';

/** The plan fields a file is read with: a change reads every loaded file again. */
const readKey = (p: AnalysisPlan) =>
  JSON.stringify([p.slideIds, p.scoring?.scale ?? null, p.scoring?.region ?? null, p.detection?.cellClasses ?? null, p.slideQc ?? null, p.products.map((x) => x.id), p.scoring?.readers?.readers.map((r) => r.id) ?? []]);

export function SlideFiles({ plan, profileId, onData }: { plan: AnalysisPlan; profileId: string; onData(d: SlideData): void }) {
  const salt = profileSalt(profileId);
  const slots = useMemo(() => slideFilesFor(plan), [plan]);
  const [bytes, setBytes] = useState<Record<string, { name: string; bytes: Uint8Array }>>({});
  const [read, setRead] = useState<Record<string, Read>>({});
  const planRef = useRef(plan);
  planRef.current = plan;
  const key = readKey(plan);

  // Read (again) every loaded file whenever the plan fields it is read with change.
  useEffect(() => {
    let alive = true;
    for (const s of slideFilesFor(planRef.current)) {
      const b = bytes[s.key];
      if (!b) continue;
      setRead((r) => ({ ...r, [s.key]: 'reading' }));
      void parseSlideFile(s.role, s.productId, b, salt, planRef.current).then(
        (ok) => alive && setRead((r) => ({ ...r, [s.key]: { ok } })),
        (e: unknown) => alive && setRead((r) => ({ ...r, [s.key]: { error: `${s.label}: ${(e as Error).message}` } })),
      );
    }
    return () => {
      alive = false;
    };
  }, [bytes, key, salt]);

  const data = useMemo<SlideData>(() => {
    const missing: string[] = [];
    const problems: string[] = [];
    const parsed = new Map<string, ParsedSlideFile>();
    let pending = false;
    for (const s of slots) {
      const r = read[s.key];
      if (!r) {
        if (s.required) missing.push(s.label);
      } else if (r === 'reading') pending = true;
      else if ('error' in r) problems.push(r.error);
      else parsed.set(s.key, r.ok);
    }
    if (pending || missing.length > 0 || problems.length > 0) return { study: null, missing, problems };
    const joined = joinSlideFiles(plan, parsed);
    if ('problem' in joined) return { study: null, missing, problems: [joined.problem] };
    return { study: joined, missing, problems: joined.check.problems };
  }, [slots, read, plan]);

  const sent = useRef<string>('');
  useEffect(() => {
    const sig = `${data.study?.fingerprint ? JSON.stringify(data.study.fingerprint) : ''}|${data.missing.join('\n')}|${data.problems.join('\n')}|${data.study ? 'joined' : ''}`;
    if (sig === sent.current) return;
    sent.current = sig;
    onData(data);
  }, [data, onData]);

  async function pick(k: string, files: File[]) {
    const f = files[0];
    if (!f) return;
    const b = new Uint8Array(await f.arrayBuffer());
    setBytes((all) => ({ ...all, [k]: { name: f.name, bytes: b } }));
  }

  const c = data.study?.check;
  return (
    <div className="space-y-3" data-testid="slide-files">
      <p className="text-body-sm text-muted">
        Load the slide tables. They are read on this device; slide and patient ids are replaced by pseudonyms at once. Before the lock only counts are shown.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {slots.map((s) => {
          const r = read[s.key];
          return (
            <div key={s.key} className="space-y-1">
              <FilePicker
                label={`${s.label}${s.required ? '' : ' (optional)'}`}
                inputLabel={s.label}
                accept={s.points ? POINTS : TABLES}
                onFiles={(files) => void pick(s.key, files)}
                refused={!!r && r !== 'reading' && 'error' in r}
              />
              {r === 'reading' && <p className="text-body-sm text-muted">Reading…</p>}
              {r && r !== 'reading' && 'error' in r && (
                <InlineMessage tone="danger" role="alert">
                  {r.error}
                </InlineMessage>
              )}
            </div>
          );
        })}
      </div>
      {c && (
        <dl className="grid gap-x-6 gap-y-1 text-body-sm sm:grid-cols-[auto_1fr]" data-testid="slide-integrity">
          <dt className="text-muted">Data</dt>
          <dd className="text-fg tabular-nums">
            {count(c.slides, 'slide')}, {count(c.patients, 'patient')}
            {c.sites > 0 ? `, ${count(c.sites, 'site')}` : ''}
          </dd>
          <dt className="text-muted">Reference</dt>
          <dd className="text-fg tabular-nums">
            {c.reference.scored !== undefined ? `${c.reference.scored} with a score` : `${c.reference.positive} positive, ${c.reference.negative} negative`}, {c.reference.missing} without
          </dd>
          {c.products.map((p) => (
            <div key={p.productId} className="contents">
              <dt className="text-muted">{plan.products.find((x) => x.id === p.productId)?.name ?? p.productId}</dt>
              <dd className="text-fg tabular-nums">
                {p.slidesWithScore} of {c.slides} slides with an output
              </dd>
            </div>
          ))}
        </dl>
      )}
      {c && c.notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-body-sm text-muted">
          {c.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
