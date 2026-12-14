/**
 * The Library's models as New comparison's Models step reads them: name,
 * version, task, modality and input shape, whether the ONNX check passed and
 * whether the file is in this browser. The one place the setup reads the
 * model registry, so a change of where Library keeps its models (UX spec
 * §3.5, one Models list) is a change here only.
 */

import { useEffect, useMemo, useState } from 'react';
import type { RegistryModel } from '../../lib/benchmark/comparison-setup';
import { listCachedModels } from '../../lib/fs/opfs';
import { isBundledModelHash } from '../../lib/fs/bundled-examples';
import { useRegistry } from '../../lib/registry/useRegistry';

export function useLibraryModels(): RegistryModel[] {
  const entries = useRegistry();
  const [cached, setCached] = useState<Set<string> | null>(null);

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

  return useMemo<RegistryModel[]>(
    () =>
      entries.map((e) => ({
        hash: e.hash,
        name: e.name,
        version: e.version,
        ...(e.task ? { task: e.task } : {}),
        ...(e.modality ? { modality: e.modality } : {}),
        ...(e.validation.inputShape ? { inputShape: e.validation.inputShape } : {}),
        validationOk: e.validation.ok,
        // The example model that comes with the app loads from the app when
        // browser storage does not have it (loadTaskModel), so it is never missing.
        // An ensemble has no file of its own: it is here when every member is.
        ...(cached
          ? {
              cached: e.manifest?.ensemble
                ? e.manifest.ensemble.members.every((m) => cached.has(m.sha256))
                : cached.has(e.hash) || isBundledModelHash(e.hash),
            }
          : {}),
      })),
    [entries, cached]
  );
}
