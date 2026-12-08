/**
 * What the New comparison steps read: the profile's stored results, its
 * imported trace files, the Library's models (from useLibraryModels, the one
 * place the setup reads the model registry), its Library datasets with the
 * pseudonyms that match results to their cases, and the images picked for a
 * run in this session. `ready` turns true once the stored results, traces and
 * datasets have been read, so a step is never judged against a list that has
 * not loaded yet.
 */

import { useEffect, useMemo, useState } from 'react';
import { libraryChoice, type SetupContext, type TraceCase } from '../../lib/benchmark/comparison-setup';
import { pseudonym } from '../../lib/benchmark/export-privacy';
import { seriesCaseId } from '../../lib/datasets/dicom-manifest';
import { profileSalt } from '../../lib/workspace/profiles';
import { useDatasets } from '../library/useDatasets';
import { useReads } from './useReads';
import { listRecords } from '../../lib/benchmark/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { loadTraceFiles, TRACES_SAVED_EVENT } from '../../lib/state/profile-data';
import type { Trace } from '../../lib/eval/trace-schema';
import { useLibraryModels } from './useLibraryModels';

export function useSetupContext(
  profileId: string | null,
  files: SetupContext['files']
): { ctx: SetupContext; ready: boolean } {
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const registry = useLibraryModels();
  const [recordsRead, setRecordsRead] = useState(false);
  const [traces, setTraces] = useState<TraceCase[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRecordsRead(false);
    if (!profileId) {
      setRecordsRead(true);
      return;
    }
    void listRecords(profileId)
      .then((r) => {
        if (!cancelled) setRecords(r);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setRecordsRead(true);
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, setRecords]);

  useEffect(() => {
    let cancelled = false;
    const read = () => {
      if (!profileId) {
        setTraces([]);
        return;
      }
      void loadTraceFiles<Trace>(profileId)
        .then((saved) => {
          if (cancelled) return;
          setTraces(saved.flatMap((f) => f.traces.map((t) => ({ modelId: t.modelId, caseId: t.caseId, file: f.key }))));
        })
        .catch(() => {
          if (!cancelled) setTraces([]);
        });
    };
    read();
    const onSaved = (e: Event) => {
      if ((e as CustomEvent<string>).detail === profileId) read();
    };
    globalThis.addEventListener(TRACES_SAVED_EVENT, onSaved);
    return () => {
      cancelled = true;
      globalThis.removeEventListener(TRACES_SAVED_EVENT, onSaved);
    };
  }, [profileId]);

  const reads = useReads(profileId);
  const library = useDatasets(profileId);
  const datasets = useMemo(() => library.list.map(libraryChoice), [library.list]);
  const { caseKeys, seriesKeys, done: keysDone } = useCaseKeys(profileId, records, datasets.length > 0);

  const ctx = useMemo<SetupContext>(
    () => ({ records, traces: traces ?? [], registry, files, datasets, caseKeys, seriesKeys, reads: reads ?? [] }),
    [records, traces, registry, files, datasets, caseKeys, seriesKeys, reads]
  );
  return { ctx, ready: recordsRead && traces !== null && library.ready && keysDone && reads !== null };
}

/**
 * Each stored result's case id with this profile's keys of it: the pseudonym
 * an imported manifest keeps (lib/datasets/store.ts), and the case id a DICOM
 * folder gives the series with that UID (lib/datasets/dicom-manifest.ts).
 * Worked out only while Library has a dataset; `done` is false until the first
 * keys are in, so step 2 does not flash "no results" on opening (later
 * results get theirs a moment after they arrive).
 */
function useCaseKeys(
  profileId: string | null,
  records: SetupContext['records'],
  needed: boolean
): { caseKeys: ReadonlyMap<string, string>; seriesKeys: ReadonlyMap<string, string>; done: boolean } {
  const [state, setState] = useState<{ of: SetupContext['records'] | null; caseKeys: ReadonlyMap<string, string>; seriesKeys: ReadonlyMap<string, string> }>(
    () => ({ of: null, caseKeys: new Map(), seriesKeys: new Map() })
  );
  useEffect(() => {
    if (!profileId || !needed) return;
    let live = true;
    const salt = profileSalt(profileId);
    const ids = [...new Set(records.map((r) => r.case.caseId))];
    void Promise.all(ids.map(async (id) => [id, await pseudonym(salt, 'case', id), await seriesCaseId(id, salt)] as const))
      .then((rows) => {
        if (live) setState({ of: records, caseKeys: new Map(rows.map(([id, p]) => [id, p])), seriesKeys: new Map(rows.map(([id, , s]) => [id, s])) });
      })
      .catch(() => live && setState({ of: records, caseKeys: new Map(), seriesKeys: new Map() }));
    return () => {
      live = false;
    };
  }, [profileId, records, needed]);
  return { caseKeys: state.caseKeys, seriesKeys: state.seriesKeys, done: !needed || !profileId || state.of !== null };
}
