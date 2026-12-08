/**
 * What the New comparison steps read: the profile's stored results, its
 * imported trace files, the Library's models (with whether each file is in
 * this browser) and the images picked for a run in this session. `ready`
 * turns true once the stored results and traces have been read, so a step
 * is never judged against a list that has not loaded yet.
 */

import { useEffect, useMemo, useState } from 'react';
import type { SetupContext, RegistryModel, TraceCase } from '../../lib/benchmark/comparison-setup';
import { listRecords } from '../../lib/benchmark/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { loadTraceFiles, TRACES_SAVED_EVENT } from '../../lib/state/profile-data';
import type { Trace } from '../../lib/eval/trace-schema';
import { listCachedModels } from '../../lib/fs/opfs';
import { useRegistry } from '../../lib/registry/useRegistry';

export function useSetupContext(
  profileId: string | null,
  files: SetupContext['files']
): { ctx: SetupContext; ready: boolean } {
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const entries = useRegistry();
  const [recordsRead, setRecordsRead] = useState(false);
  const [traces, setTraces] = useState<TraceCase[] | null>(null);
  const [cached, setCached] = useState<Set<string> | null>(null);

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

  useEffect(() => {
    let cancelled = false;
    void listCachedModels()
      .then((list) => {
        if (!cancelled) setCached(new Set(list.map((m) => m.hash)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [entries]);

  const registry = useMemo<RegistryModel[]>(
    () =>
      entries.map((e) => ({
        hash: e.hash,
        name: e.name,
        version: e.version,
        ...(e.task ? { task: e.task } : {}),
        ...(e.modality ? { modality: e.modality } : {}),
        ...(e.validation.inputShape ? { inputShape: e.validation.inputShape } : {}),
        validationOk: e.validation.ok,
        ...(cached ? { cached: cached.has(e.hash) } : {}),
      })),
    [entries, cached]
  );

  const ctx = useMemo<SetupContext>(
    () => ({ records, traces: traces ?? [], registry, files }),
    [records, traces, registry, files]
  );
  return { ctx, ready: recordsRead && traces !== null };
}
