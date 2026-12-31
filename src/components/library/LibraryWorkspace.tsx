/**
 * Library (UX spec §3.5): a page list on the left, like Monitor: Models,
 * Datasets and Label lists.
 *
 * Models: one list of the profile's models (task models for Radiology and
 * Pathology, encoders, world models and vision-language models), filtered by
 * kind and search text, with the selected model in Details. Every model is
 * added through the one Add model sheet. The kind filter is in the address
 * (`#/library/models?kind=…`).
 */

import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { openAddModel, useLibraryStore } from '../../lib/state/libraryStore';
import { useLibrary } from '../../lib/registry/useLibrary';
import { addExampleModels } from '../../lib/registry/library-actions';
import { filterLibrary, kindCounts, shownKinds, type LibraryModel } from '../../lib/registry/library';
import { KIND_LABELS, kindsSub, parseKinds, type LibraryKind } from '../../lib/ui/library-route';
import { panelNav, type NavTarget } from '../../lib/ui/commands';
import type { NavState, PanelId } from '../../lib/ui/workspace';
import { cn } from '../../lib/ui/cn';
import { count, formatDate } from '../../lib/ui/format';
import { InspectorFrame } from '../shell/Inspector';
import { LeftPanel } from '../shell/LeftPanel';
import { SideNav } from '../shell/SideNav';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { SearchInput } from '../ui/Input';
import { PageHeader } from '../ui/Panel';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { Tag } from '../ui/Tag';
import { CheckChip, ModelDetails } from './ModelDetails';
import { DatasetsPage } from './DatasetsPage';
import { LabelListsPage } from './LabelListsPage';
import { SlideLibraryPage } from './SlideLibraryPage';
import { NARROW_CONTENT, NARROW_MAIN } from '../../lib/ui/narrow';

/** Page titles and hints come from the command registry, so the palette names them alike. */
const NAV = panelNav('library');

/** A kind as a plural noun, for "No encoders or vision-language models yet". */
const KIND_PLURALS: Record<LibraryKind, string> = {
  segmentation: 'segmentation models',
  classification: 'classification models',
  detection: 'detection models',
  encoder: 'encoders',
  vlm: 'vision-language models',
};

const rowId = (m: LibraryModel) => `${m.family}:${m.viewer}:${m.key}`;

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-body-sm transition-colors motion-reduce:transition-none',
        pressed
          ? 'border-accent bg-accent-soft text-fg forced-colors:border-[Highlight]'
          : 'border-line-control text-muted hover:border-muted hover:text-fg'
      )}
    >
      {children}
    </button>
  );
}

/** Columns that Details also shows, left out of the table where it is narrow. */
const WIDE_ONLY = 'hidden xl:table-cell';

export function LibraryWorkspace({ nav, hidden, onGo }: { nav: NavState; hidden: boolean; onGo(to: NavTarget): void }) {
  const page = nav.panel.library ?? 'models';
  return (
    <main hidden={hidden} data-view="library" tabIndex={-1} className={cn('flex min-h-0 min-w-0 flex-1 outline-none', NARROW_MAIN)} aria-label="Library">
      <LeftPanel width={240} collapsed={nav.collapsed.library} label="Library navigation" stackWhenNarrow>
        <SideNav title="Library" items={NAV} value={page} onChange={(p: PanelId<'library'>) => onGo({ view: 'library', panel: p })} />
      </LeftPanel>
      {page === 'datasets' ? <DatasetsPage /> : page === 'slides' ? <SlideLibraryPage onGo={onGo} /> : page === 'labels' ? <LabelListsPage /> : <ModelsPage nav={nav} onGo={onGo} />}
    </main>
  );
}

function ModelsPage({ nav, onGo }: { nav: NavState; onGo(to: NavTarget): void }) {
  const titleId = useId();
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const bump = useBenchmarkStore((s) => s.bump);
  const requestTry = useLibraryStore((s) => s.requestTry);
  const { models, sizes, ready } = useLibrary();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const kinds = parseKinds(nav.sub.library);
  const counts = kindCounts(models);
  // Only kinds that have models get a chip; a kind asked for by the address stays (with 0).
  const chips = [...new Set<LibraryKind>([...shownKinds(models), ...kinds])];
  const rows = filterLibrary(models, kinds, query);
  const current = models.find((m) => rowId(m) === selected) ?? null;

  const setKinds = (next: LibraryKind[]) => onGo({ view: 'library', panel: 'models', sub: kindsSub(next) });
  const toggle = (k: LibraryKind) => setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k]);

  function tryModel(m: LibraryModel) {
    requestTry({ key: m.key, family: m.family, viewer: m.viewer });
    onGo({ view: m.viewer, panel: 'run' });
  }

  const empty = ready && models.length === 0;
  // The threshold demo, the tissue mask and the two toy encoders: all come with the app, nothing is downloaded.
  const addExamples = {
    label: 'Add the example models',
    onLoad: async () => {
      if (!profileId) throw new Error('Open a profile first.');
      await addExampleModels(profileId);
      bump();
    },
    focusTarget: () => document.querySelector<HTMLElement>('[aria-label="Models"] tbody button'),
  };

  return (
    <>
      <div className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas', NARROW_CONTENT)}>
        <div role="region" aria-labelledby={titleId} className="max-w-page px-6 py-5">
          <PageHeader
            titleId={titleId}
            title="Models"
            description="Task models, encoders and vision-language models on this device. Each one is checked when it is added."
            actions={
              !empty && (
                <Button variant="primary" onClick={() => openAddModel('library')} data-testid="library-add">
                  <Plus /> Add a model…
                </Button>
              )
            }
          />
          {empty ? (
            <div className="border-t border-line">
              <EmptyState
                title="No models yet"
                actions={
                  <Button variant="primary" onClick={() => openAddModel('library')} data-testid="library-add">
                    <Plus /> Add a model…
                  </Button>
                }
                example={addExamples}
              >
                Add an ONNX model and its manifest, or a foundation model, to run it in Review and compare it in Evaluate.
              </EmptyState>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div role="group" aria-label="Kind" className="flex flex-wrap gap-1.5">
                  <Chip pressed={kinds.length === 0} onClick={() => setKinds([])}>
                    All <span className="tabular-nums text-subtle">{models.length}</span>
                  </Chip>
                  {chips.map((k) => (
                    <Chip key={k} pressed={kinds.includes(k)} onClick={() => toggle(k)}>
                      {KIND_LABELS[k]} <span className="tabular-nums text-subtle">{counts[k]}</span>
                    </Chip>
                  ))}
                </div>
                <SearchInput
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search models"
                  aria-label="Search models"
                  className="w-64"
                />
              </div>
              {rows.length === 0 ? (
                query || kinds.length === 0 ? (
                  <p className="py-6 text-center text-body text-muted" role="status">
                    No models match.{' '}
                    <button
                      type="button"
                      className="text-accent underline-offset-2 hover:underline"
                      onClick={() => {
                        setQuery('');
                        setKinds([]);
                      }}
                    >
                      Show all models
                    </button>
                  </p>
                ) : (
                  // A kind with no models yet (`#/library/models?kind=foundation` from Home): how to get one.
                  <div className="border-t border-line">
                    <EmptyState
                      title={`No ${kinds.map((k) => KIND_PLURALS[k]).join(' or ')} yet`}
                      actions={
                        <Button variant="primary" onClick={() => openAddModel('library')}>
                          <Plus /> Add a model…
                        </Button>
                      }
                      example={addExamples}
                    >
                      Add one from files or a download, or add the example models that come with the app.
                    </EmptyState>
                  </div>
                )
              ) : (
                <Table aria-label="Models">
                  <THead>
                    <tr>
                      <Th>Name</Th>
                      <Th>Kind</Th>
                      <Th>Licence</Th>
                      {/* Below xl the table shares the row with Details, which shows both; the caption says so. */}
                      <Th className={WIDE_ONLY}>Source</Th>
                      <Th className={WIDE_ONLY}>Added</Th>
                      <Th>Check</Th>
                    </tr>
                  </THead>
                  <tbody className="bg-panel">
                    {rows.map((m) => {
                      const id = rowId(m);
                      const on = id === selected;
                      return (
                        <Tr
                          key={id}
                          aria-selected={on}
                          data-testid="library-row"
                          onClick={() => setSelected(on ? null : id)}
                          className={cn('cursor-pointer hover:bg-hover', on && 'bg-accent-soft')}
                        >
                          <Td className="font-medium">
                            <button
                              type="button"
                              className="min-h-6 text-left hover:underline"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelected(id);
                              }}
                            >
                              {m.name}
                            </button>{' '}
                            <span className="font-normal text-muted">{m.version}</span>
                          </Td>
                          <Td className="text-muted">{m.what}</Td>
                          <Td>
                            <span className="inline-flex flex-wrap items-center gap-1">
                              {/* A licence id ("CC0-1.0") never breaks at its hyphen. */}
                              <span className="whitespace-nowrap text-muted" data-testid="library-licence">
                                {m.license || 'Not stated'}
                              </span>
                              {m.licenseFlags.map((f) => (
                                <Tag key={f} className="text-warning">
                                  {f}
                                </Tag>
                              ))}
                            </span>
                          </Td>
                          <Td className={cn('text-muted', WIDE_ONLY)}>{m.sourceLabel}</Td>
                          <Td className={cn('whitespace-nowrap text-muted', WIDE_ONLY)}>{formatDate(m.addedAt)}</Td>
                          <Td className="whitespace-nowrap">
                            <CheckChip check={m.check} />
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
              <p className="text-caption text-subtle">
                {count(rows.length, 'model')} shown.{' '}
                <span className="xl:hidden" data-testid="library-hidden-columns">
                  Source and date added are in Details.
                </span>{' '}
                Models stay on this device; nothing is uploaded.
              </p>
            </div>
          )}
        </div>
      </div>
      {!empty && (
        <InspectorFrame label="Details" stackWhenNarrow>
          {current ? (
            <ModelDetails
              key={selected}
              model={current}
              size={sizes.get(current.key)}
              onTry={tryModel}
              onRemoved={() => setSelected(null)}
            />
          ) : (
            <p className="px-3 py-3 text-body text-muted">Select a model to see its details.</p>
          )}
        </InspectorFrame>
      )}
    </>
  );
}
