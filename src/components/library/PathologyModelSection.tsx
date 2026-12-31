/**
 * Review › Pathology › Run › Model: the patch models in Library, with
 * "Add a model…". Library's "Try on the open slide" and a model added from
 * here through the Add model sheet load at once.
 */

import { useCallback, useEffect, useState } from 'react';
import { openConfirmModel, useLibraryStore } from '../../lib/state/libraryStore';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { useLibrary } from '../../lib/registry/useLibrary';
import { CONFIRM_SETTINGS, loadPathologyModel } from '../../lib/registry/library-actions';
import type { LibraryModel } from '../../lib/registry/library';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import { RunModelPicker } from './RunModelPicker';
import { PathologyModelCatalog } from '../pathology/PathologyModelCatalog';

export function PathologyModelSection({
  current,
  onLoaded,
}: {
  current: PathologyModelRecord | null;
  onLoaded(m: PathologyModelRecord): void;
}) {
  const { models } = useLibrary();
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = useCallback(
    async (m: LibraryModel) => {
      setError(null);
      setLoading(m.key);
      try {
        const r = profileId ? await loadPathologyModel(profileId, m.key) : ({ kind: 'missing' } as const);
        if (r.kind === 'confirm') {
          setError(CONFIRM_SETTINGS);
          openConfirmModel('pathology', r.file, CONFIRM_SETTINGS);
        } else if (r.kind === 'missing') setError(`The file of ${m.name} is not in this browser any more. Add it again.`);
        else onLoaded(r.model);
      } catch (e) {
        setError(`Could not load ${m.name}: ${(e as Error).message}`);
      } finally {
        setLoading(null);
      }
    },
    [onLoaded, profileId]
  );

  // Library › Details › "Try on the open slide".
  const tryRequest = useLibraryStore((s) => s.tryRequest);
  const takeTry = useLibraryStore((s) => s.takeTry);
  useEffect(() => {
    if (!tryRequest || tryRequest.viewer !== 'pathology') return;
    const m = models.find((x) => x.key === tryRequest.key && x.viewer === 'pathology');
    if (!m) return;
    takeTry(tryRequest.seq);
    void choose(m);
  }, [tryRequest, models, takeTry, choose]);

  // A model added through the sheet opened from here.
  const added = useLibraryStore((s) => s.added);
  const [seenAdded, setSeenAdded] = useState(added?.seq ?? 0);
  useEffect(() => {
    if (!added || added.seq === seenAdded) return;
    setSeenAdded(added.seq);
    if (added.from === 'pathology' && added.family === 'task' && added.viewer === 'pathology') onLoaded(added.model);
  }, [added, seenAdded, onLoaded]);

  return (
    <>
    <RunModelPicker
      viewer="pathology"
      currentKey={current?.hash ?? null}
      loadingKey={loading}
      onChoose={(m) => void choose(m)}
      error={error}
      current={
        current && (
          <div className="space-y-0.5 pt-1 text-body-sm" data-testid="pathology-model-current">
            <div className="font-medium text-fg">
              {current.manifest.name} <span className="font-normal text-muted">{current.manifest.version}</span>
            </div>
            <div className="text-muted">
              {current.manifest.mpp} µm/px · patch {current.manifest.patch.join(' × ')} · stride {current.manifest.stride.join(' × ')} ·{' '}
              {current.manifest.output.type}
            </div>
          </div>
        )
      }
    />
    <PathologyModelCatalog onLoaded={onLoaded} />
    </>
  );
}
