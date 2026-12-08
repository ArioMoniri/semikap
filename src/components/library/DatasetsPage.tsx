/**
 * Library › Datasets (UX spec §3.5, §8.1, §12 "Dataset manifest"): the
 * profile's datasets, one row each (Name · Cases · Reference · Source ·
 * Added), with the selected one in Details; Esc closes Details. One primary
 * action, "Add a folder of cases"; Import a manifest and Download a template
 * wait in the overflow menu. Empty, it offers the example set: the bundled
 * synthetic CT as a one-case dataset, nothing downloaded.
 */

import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { Download, FileJson, Plus } from 'lucide-react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import {
  addExampleDataset,
  DATASETS_EVENT,
  datasetFacts,
  listDatasets,
  SOURCE_LABELS,
  type DatasetEntry,
} from '../../lib/datasets/store';
import { REOPEN_EVENT, takeReopen } from '../../lib/ui/commands';
import { DATASET_MANIFEST_TEMPLATE } from '../../lib/ui/templates';
import { downloadText } from '../../lib/ui/download';
import { cn } from '../../lib/ui/cn';
import { count, formatDate } from '../../lib/ui/format';
import { InspectorFrame } from '../shell/Inspector';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { OverflowMenu } from '../ui/Menu';
import { PageHeader } from '../ui/Panel';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { Term } from '../ui/Term';
import { AddDatasetSheet, type AddDatasetMode } from './AddDatasetSheet';
import { DatasetCheckChip, DatasetDetails } from './DatasetDetails';

/** The profile's datasets, read again whenever they change. */
function useDatasets(profileId: string | null): { list: DatasetEntry[]; ready: boolean } {
  const [state, setState] = useState<{ profileId: string | null; list: DatasetEntry[] } | null>(null);
  useEffect(() => {
    if (!profileId) return;
    let live = true;
    const read = () =>
      void listDatasets(profileId)
        .catch(() => [])
        .then((list) => live && setState({ profileId, list }));
    read();
    globalThis.addEventListener(DATASETS_EVENT, read);
    return () => {
      live = false;
      globalThis.removeEventListener(DATASETS_EVENT, read);
    };
  }, [profileId]);
  const ready = !!state && state.profileId === profileId;
  return { list: ready ? state.list : [], ready };
}

const rowButton = (id: string) => document.querySelector<HTMLElement>(`[data-dataset-id="${CSS.escape(id)}"]`);

export function DatasetsPage() {
  const titleId = useId();
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const { list, ready } = useDatasets(profileId);
  const [selected, setSelected] = useState<string | null>(null);
  const [sheet, setSheet] = useState<AddDatasetMode | null>(null);
  const current = list.find((d) => d.id === selected) ?? null;
  const empty = ready && list.length === 0;

  // "Add a dataset…" from the palette opens the sheet (now, or once the page mounts).
  useEffect(() => {
    const take = () => {
      if (takeReopen(['library-dataset'])) setSheet({ kind: 'folder' });
    };
    take();
    window.addEventListener(REOPEN_EVENT, take);
    return () => window.removeEventListener(REOPEN_EVENT, take);
  }, []);

  /** Esc closes Details and puts focus back on the row. */
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Escape' || e.defaultPrevented || !selected) return;
    const id = selected;
    setSelected(null);
    requestAnimationFrame(() => rowButton(id)?.focus());
  }

  const addFolder = (testId?: string) => (
    <Button variant="primary" onClick={() => setSheet({ kind: 'folder' })} data-testid={testId}>
      <Plus /> Add a folder of cases…
    </Button>
  );

  const example = {
    label: 'Use the example set',
    onLoad: async () => {
      if (!profileId) throw new Error('Open a profile first.');
      await addExampleDataset(profileId);
    },
    focusTarget: () => document.querySelector<HTMLElement>('[aria-label="Datasets"] tbody button'),
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1" onKeyDown={onKey}>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas">
        <div role="region" aria-labelledby={titleId} className="mx-auto max-w-[1200px] px-6 py-5">
          <PageHeader
            titleId={titleId}
            title="Datasets"
            description="Case lists read on this device. Pixel data and file names are not kept."
            actions={
              !empty && (
                <>
                  {addFolder('datasets-add')}
                  <OverflowMenu
                    items={[
                      { label: 'Import a manifest…', icon: <FileJson aria-hidden />, onSelect: () => setSheet({ kind: 'manifest' }) },
                      {
                        label: 'Download a template',
                        icon: <Download aria-hidden />,
                        onSelect: () => downloadText(DATASET_MANIFEST_TEMPLATE.name, DATASET_MANIFEST_TEMPLATE.text, DATASET_MANIFEST_TEMPLATE.type),
                      },
                    ]}
                  />
                </>
              )
            }
          />
          {empty ? (
            <div className="rounded-sm border border-line bg-panel">
              <EmptyState
                title="No datasets yet"
                actions={
                  <>
                    {addFolder('datasets-add')}
                    <Button variant="ghost" onClick={() => setSheet({ kind: 'manifest' })}>
                      <FileJson aria-hidden /> Import a manifest…
                    </Button>
                  </>
                }
                example={example}
                template={{ file: DATASET_MANIFEST_TEMPLATE }}
              >
                Add a folder of DICOM cases to compare models on the same cases. Only the headers are read.
              </EmptyState>
            </div>
          ) : (
            ready && (
              <div className="space-y-3">
                <Table aria-label="Datasets">
                  <THead>
                    <tr>
                      <Th>Name</Th>
                      <Th numeric>Cases</Th>
                      <Th>Reference</Th>
                      <Th className="hidden xl:table-cell">Source</Th>
                      <Th>Added</Th>
                      <Th className="hidden xl:table-cell">Check</Th>
                    </tr>
                  </THead>
                  <tbody className="bg-panel">
                    {[...list].reverse().map((d) => {
                      const on = d.id === selected;
                      const f = datasetFacts(d);
                      return (
                        <Tr
                          key={d.id}
                          aria-selected={on}
                          data-testid="dataset-row"
                          onClick={() => setSelected(on ? null : d.id)}
                          className={cn('cursor-pointer hover:bg-hover', on && 'bg-accent-soft')}
                        >
                          <Td className="font-medium">
                            <button
                              type="button"
                              data-dataset-id={d.id}
                              className="text-left hover:underline"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelected(d.id);
                              }}
                            >
                              {d.name}
                            </button>
                          </Td>
                          <Td numeric>{f.cases}</Td>
                          <Td className="text-muted">
                            {f.withReference === 0 ? 'None' : f.withReference === f.cases ? 'All' : `${f.withReference} of ${f.cases}`}
                          </Td>
                          <Td className="hidden text-muted xl:table-cell">{SOURCE_LABELS[d.source]}</Td>
                          <Td className="whitespace-nowrap text-muted">{formatDate(d.addedAt)}</Td>
                          <Td className="hidden whitespace-nowrap xl:table-cell">
                            <DatasetCheckChip facts={f} />
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
                <p className="text-caption text-subtle">
                  {count(list.length, 'dataset')}. Each <Term id="manifest">manifest</Term> stays on this device; nothing is uploaded.
                </p>
              </div>
            )
          )}
        </div>
      </div>
      {!empty && ready && (
        <InspectorFrame label="Details">
          {current && profileId ? (
            <DatasetDetails
              key={current.id}
              profileId={profileId}
              dataset={current}
              onRebuild={(d) => setSheet({ kind: 'rebuild', entry: d })}
              onDeleted={() => setSelected(null)}
            />
          ) : (
            <p className="px-3 py-3 text-body text-muted">Select a dataset to see its details.</p>
          )}
        </InspectorFrame>
      )}
      {sheet && profileId && (
        <AddDatasetSheet
          profileId={profileId}
          mode={sheet}
          onClose={() => setSheet(null)}
          onSaved={(id) => {
            setSheet(null);
            setSelected(id);
          }}
        />
      )}
    </div>
  );
}
