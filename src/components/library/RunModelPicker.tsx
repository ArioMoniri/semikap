/**
 * Review › Run's model picker (UX spec §3.5): the models in Library that the
 * viewer can run, most recently used first, with search and "Add a model…"
 * (the one Add model sheet). Choosing a model loads it; running it is
 * unchanged (InferencePanel, PathologyInferencePanel, FoundationRunner).
 *
 * Replaces the Model picker's drop zone and "Cached models" list: models
 * kept in browser storage are in Library (lib/registry/library.ts migrates
 * the ones it did not list yet), so none is lost.
 */

import { useState, type ReactNode } from 'react';
import { Check, Plus } from 'lucide-react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { openAddModel } from '../../lib/state/libraryStore';
import { useLibrary } from '../../lib/registry/useLibrary';
import { modelsForViewer, pickerModels, recentModelKeys, type LibraryModel, type LibraryViewer } from '../../lib/registry/library';
import { cn } from '../../lib/ui/cn';
import { Button } from '../ui/Button';
import { SearchInput } from '../ui/Input';
import { InlineMessage, Section } from '../ui/Panel';

/** Above this many models the picker shows a search box. */
const SEARCH_FROM = 5;

export function RunModelPicker({
  viewer,
  currentKey,
  loadingKey,
  onChoose,
  error,
  current,
}: {
  viewer: LibraryViewer;
  /** Key of the model loaded in the viewer. */
  currentKey: string | null;
  /** Key of the model being loaded. */
  loadingKey?: string | null;
  onChoose(m: LibraryModel): void;
  error?: string | null;
  /** The loaded model's facts, under the list. */
  current?: ReactNode;
}) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const { models, ready } = useLibrary();
  const [query, setQuery] = useState('');
  const own = modelsForViewer(models, viewer);
  const recent = profileId ? recentModelKeys(profileId) : [];
  const listed = pickerModels(own, { recent, query });
  // The loaded model is always listed.
  const loaded = own.find((m) => m.key === currentKey);
  const shown = loaded && !query && !listed.includes(loaded) ? [loaded, ...listed.slice(0, -1)] : listed;
  const more = own.length - shown.length;

  return (
    <Section
      title="Model"
      actions={
        <a href="#/library/models" className="inline-flex min-h-6 items-center rounded-sm text-caption text-accent underline-offset-2 hover:underline">
          Library
        </a>
      }
      data-testid={`${viewer}-run-picker`}
    >
      {own.length > SEARCH_FROM && (
        <SearchInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search models in Library"
          aria-label="Search models in Library"
        />
      )}
      {ready && own.length === 0 ? (
        <p className="text-body-sm text-muted">No models in Library yet. Add one to run it here.</p>
      ) : (
        <ul className="-mx-1 space-y-px" aria-label={query ? 'Matching models' : 'Recent models'}>
          {shown.map((m) => {
            const isCurrent = m.key === currentKey;
            const busy = m.key === loadingKey;
            return (
              <li key={`${m.family}:${m.key}`}>
                <button
                  type="button"
                  data-testid="run-picker-model"
                  aria-current={isCurrent || undefined}
                  disabled={busy}
                  onClick={() => onChoose(m)}
                  // The name and what it finds can be cut in a narrow panel: whole in the tooltip (#157).
                  title={`${m.name} ${m.version}\n${m.what}\nSHA-256 ${m.key}`}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-sm px-1 py-1 text-left',
                    isCurrent ? 'bg-accent-soft' : 'hover:bg-hover'
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body text-fg">
                      {m.name} <span className="text-muted">{m.version}</span>
                    </span>
                    <span className="block truncate text-caption text-subtle">
                      {m.what}
                      {m.check === 'failed' && <span className="text-danger"> · Problems found</span>}
                      {busy ? ' · Loading…' : isCurrent ? ' · Loaded' : ''}
                    </span>
                  </span>
                  {isCurrent && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </button>
              </li>
            );
          })}
          {query && shown.length === 0 && <li className="px-1 text-body-sm text-muted">No models match.</li>}
        </ul>
      )}
      {!query && more > 0 && (
        <p className="text-caption text-subtle">
          {more} more in Library. Search to find one.
        </p>
      )}
      <Button size="sm" onClick={() => openAddModel(viewer)} data-reopen={`${viewer}-model`} data-testid="run-add-model">
        <Plus /> Add a model…
      </Button>
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {current}
    </Section>
  );
}
