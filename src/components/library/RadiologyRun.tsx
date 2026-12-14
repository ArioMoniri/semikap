/**
 * Review › Radiology › Run: choose a model from Library, then run it. A task
 * model runs as before (InferencePanel); a foundation model (encoder, world
 * model, vision-language model) runs on the open series or a folder of
 * images (FoundationRunner, which replaced the stand-alone Foundation page).
 *
 * Library's "Try on the open series" and a model added from here through
 * the Add model sheet arrive through lib/state/libraryStore.ts.
 */

import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { openAddModel, openConfirmModel, useLibraryStore } from '../../lib/state/libraryStore';
import { useFoundationStore } from '../../lib/foundation/store';
import { useCurrentSeriesSource } from '../../lib/ohif/use-current-series';
import { useLibrary } from '../../lib/registry/useLibrary';
import { CONFIRM_SETTINGS, ensureFoundationLoaded, loadTaskModel, noteModelUsed } from '../../lib/registry/library-actions';
import type { LibraryModel } from '../../lib/registry/library';
import { RUN_MODEL_EVENT } from '../../lib/ui/commands';
import { InferencePanel } from '../InferencePanel';
import { KeyValue } from '../ui/Panel';
import { FoundationRunner } from './FoundationRunner';
import { RunModelPicker } from './RunModelPicker';

export function RadiologyRun({ onOpenData }: { onOpenData(): void }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const model = useAppStore((s) => s.model);
  const setModel = useAppStore((s) => s.setModel);
  const runModel = useFoundationStore((s) => s.settings.runModel);
  const foundationProfile = useFoundationStore((s) => s.profileId);
  const setSettings = useFoundationStore((s) => s.setSettings);
  const imageSource = useCurrentSeriesSource();
  const { models } = useLibrary();
  // A foundation model was chosen last (rather than a task model).
  const [foundation, setFoundation] = useState(false);
  const [example, setExample] = useState<File[] | null>(null);
  const [runOnSeries, setRunOnSeries] = useState(0);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A profile switch starts the runner afresh.
  useEffect(() => {
    setFoundation(false);
    setExample(null);
    setError(null);
  }, [foundationProfile]);

  const choose = useCallback(
    async (m: LibraryModel, opts: { run?: boolean } = {}) => {
      setError(null);
      setLoading(m.key);
      try {
        if (m.family === 'task') {
          const r = profileId ? await loadTaskModel(profileId, m.key) : ({ kind: 'missing' } as const);
          if (r.kind === 'confirm') {
            setError(CONFIRM_SETTINGS);
            openConfirmModel('radiology', r.file, CONFIRM_SETTINGS);
            return;
          }
          if (r.kind === 'missing') {
            setError(`The file of ${m.name} is not in this browser any more. Add it again.`);
            openAddModel('radiology');
            return;
          }
          setModel(r.model);
          setFoundation(false);
          noteModelUsed(profileId, m.key);
          // "Try on the open series": run it at once, as "Run the example model" does.
          if (opts.run) requestAnimationFrame(() => window.dispatchEvent(new Event(RUN_MODEL_EVENT)));
          return;
        }
        const r = await ensureFoundationLoaded(m, useFoundationStore.getState().settings.device);
        if (r.kind === 'needs-files') {
          setError(`${m.name} is not loaded and no copy is kept here. Choose its files again.`);
          openAddModel('radiology', r.manifest ?? undefined);
          return;
        }
        setSettings({ runModel: r.model.info.sha256 });
        setFoundation(true);
        noteModelUsed(profileId, m.key);
        if (r.images && !(opts.run && useAppStore.getState().volume)) setExample(r.images);
        else if (opts.run) setRunOnSeries((n) => n + 1);
      } catch (e) {
        setError(`Could not load ${m.name}: ${(e as Error).message}`);
      } finally {
        setLoading(null);
      }
    },
    [profileId, setModel, setSettings]
  );

  // Library › Details › "Try on the open series".
  const tryRequest = useLibraryStore((s) => s.tryRequest);
  const takeTry = useLibraryStore((s) => s.takeTry);
  useEffect(() => {
    if (!tryRequest || tryRequest.viewer !== 'radiology') return;
    const m = models.find((x) => x.key === tryRequest.key && x.family === tryRequest.family);
    if (!m) return;
    takeTry(tryRequest.seq);
    void choose(m, { run: !!useAppStore.getState().volume || m.toyDemo });
  }, [tryRequest, models, takeTry, choose]);

  // A model added through the sheet opened from here is loaded at once.
  const added = useLibraryStore((s) => s.added);
  const [seenAdded, setSeenAdded] = useState(added?.seq ?? 0);
  useEffect(() => {
    if (!added || added.seq === seenAdded) return;
    setSeenAdded(added.seq);
    if (added.from !== 'radiology') return;
    if (added.family === 'task' && added.viewer === 'radiology') {
      setModel(added.model);
      setFoundation(false);
      noteModelUsed(profileId, added.key);
    } else if (added.family === 'foundation') {
      setSettings({ runModel: added.key });
      setFoundation(true);
      noteModelUsed(profileId, added.key);
    }
  }, [added, seenAdded, profileId, setModel, setSettings]);

  const currentKey = foundation ? runModel : (model?.hash ?? null);

  return (
    <>
      <RunModelPicker
        viewer="radiology"
        currentKey={currentKey}
        loadingKey={loading}
        onChoose={(m) => void choose(m)}
        error={error}
        current={
          !foundation &&
          model && (
            <KeyValue
              className="pt-1"
              rows={[
                ['Modality', model.manifest.modality],
                ['Spacing', `${model.manifest.spacing.join(' × ')} mm`],
                ['Inference', model.manifest.inference.type.replace('_', ' ')],
              ]}
            />
          )
        }
      />
      {foundation ? (
        <FoundationRunner key={foundationProfile ?? ''} imageSource={imageSource} example={example} runOnSeries={runOnSeries} />
      ) : (
        <InferencePanel onOpenData={onOpenData} />
      )}
    </>
  );
}
