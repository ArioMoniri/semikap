/**
 * Library › Datasets › Details (UX spec §3.5): the selected dataset's
 * summary, properties (modality, body part, scanner mix, study months), one
 * Checks chip (de-identification and references), and its history (added,
 * read again, renamed, with each version). Actions: export the manifest as
 * CSV (study year and month only, no dataset name), rename, read the folder
 * again (a new version; saved versions never change), compare models on it
 * (New comparison, step 2, with this dataset chosen), delete (asks first,
 * naming the comparisons made from it; they keep their results and the
 * version they used).
 */

import { useState } from 'react';
import { Download, GitCompareArrows, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react';
import { comparisonsUsingDataset } from '../../lib/benchmark/comparisons';
import { catalogueDataset } from '../../lib/catalogue/datasets';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { setupPath } from '../../lib/ui/evaluate-route';
import {
  currentVersion,
  datasetCsv,
  datasetFacts,
  deleteDataset,
  renameDataset,
  shortVersion,
  SOURCE_LABELS,
  type DatasetEntry,
  type DatasetEvent,
  type DatasetFacts,
  datasetCheck,
  deidSentence,
  tally,
} from '../../lib/datasets/store';
import { profileSalt } from '../../lib/workspace/profiles';
import { downloadText } from '../../lib/ui/download';
import { count, formatDate } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { ConfirmDialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { InlineMessage, KeyValue } from '../ui/Panel';
import { StatusDot } from '../ui/Tag';
import { Term } from '../ui/Term';
import { toast } from '../ui/Toast';
import { DatasetLicence } from './AddPublicDatasetSheet';

export function DatasetCheckChip({ facts }: { facts: DatasetFacts }) {
  const c = datasetCheck(facts);
  return <StatusDot status={c.status}>{c.word}</StatusDot>;
}

/** "Mar 2024 to Jun 2024", or one month. */
function months(m: DatasetFacts['studyMonths']): string {
  if (!m) return 'Not stated';
  const word = (ym: string) => {
    const [y, mo] = ym.split('-');
    return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(mo) - 1] ?? mo} ${y}`;
  };
  return m.first === m.last ? word(m.first) : `${word(m.first)} to ${word(m.last)}`;
}

function eventText(h: DatasetEvent): string {
  const v = h.version ? `, version ${shortVersion(h.version)}` : '';
  if (h.what === 'added') return `Added${v}`;
  if (h.what === 'rebuilt') return `Folder read again${v}`;
  if (h.what === 'renamed') return 'Renamed';
  return 'Moved here from Evaluate › Analysis';
}

/** Which comparisons use the dataset, for the delete confirmation. */
function usageText(names: readonly string[]): string {
  if (names.length === 0) return 'No comparison uses it.';
  const list = names.length <= 2 ? names.map((n) => `“${n}”`).join(' and ') : `“${names[0]}”, “${names[1]}” and ${names.length - 2} more`;
  return `Used by ${names.length === 1 ? 'comparison' : `${names.length} comparisons`} ${list}. They keep their results.`;
}

export function DatasetDetails({
  profileId,
  dataset: d,
  onRebuild,
  onRunModels,
  onDeleted,
}: {
  profileId: string;
  dataset: DatasetEntry;
  onRebuild(d: DatasetEntry): void;
  /** A public dataset: run Library models on its cases. */
  onRunModels?(d: DatasetEntry): void;
  onDeleted(): void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const comparisons = useComparisonStore((s) => s.list);
  const usedBy = comparisonsUsingDataset(comparisons, d.id);
  const facts = datasetFacts(d);
  const version = currentVersion(d);
  const check = datasetCheck(facts);
  const pub = d.source === 'catalogue' && d.catalogue ? catalogueDataset(d.catalogue) : undefined;

  async function rename() {
    if (renaming === null) return;
    try {
      await renameDataset(profileId, d.id, renaming);
      setRenaming(null);
      setRenameError(null);
    } catch (e) {
      setRenameError((e as Error).message);
    }
  }

  async function remove() {
    setConfirming(false);
    try {
      await deleteDataset(profileId, d.id);
      onDeleted();
      toast(`Deleted ${d.name} from Library.`, 'success');
    } catch (e) {
      toast(`Could not delete ${d.name}: ${(e as Error).message}`);
    }
  }

  async function exportCsv() {
    try {
      const csv = await datasetCsv(d, profileSalt(profileId));
      downloadText(`tamias-dataset-${shortVersion(version.id)}.csv`, csv, 'text/csv');
    } catch (e) {
      toast(`Could not export the manifest: ${(e as Error).message}`);
    }
  }

  return (
    <div data-testid="dataset-details">
      <div className="space-y-3 px-3 py-3">
        {renaming === null ? (
          <div>
            <h2 className="text-title font-semibold text-fg">{d.name}</h2>
            <div className="text-body-sm text-muted">
              Version {shortVersion(version.id)} · {count(facts.cases, 'case')}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Input
                aria-label="Dataset name"
                value={renaming}
                autoFocus
                maxLength={80}
                onChange={(e) => setRenaming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void rename();
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setRenaming(null);
                    setRenameError(null);
                  }
                }}
              />
              <Button size="xs" variant="primary" onClick={() => void rename()}>
                Save
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  setRenaming(null);
                  setRenameError(null);
                }}
              >
                Cancel
              </Button>
            </div>
            {renameError && <InlineMessage tone="danger">{renameError}</InlineMessage>}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {pub && onRunModels && (
            <Button size="xs" variant="primary" onClick={() => onRunModels(d)} data-testid="dataset-run-models">
              <Play /> Run models…
            </Button>
          )}
          <Button
            size="xs"
            variant={pub ? 'secondary' : 'primary'}
            onClick={() => {
              location.hash = `#/evaluate/new/${setupPath('cases', { source: 'dataset', dataset: d.id })}`;
            }}
          >
            <GitCompareArrows /> Compare models on it
          </Button>
          <Button size="xs" onClick={() => void exportCsv()} data-testid="dataset-export">
            <Download /> Export manifest (CSV)
          </Button>
          {renaming === null && (
            <Button size="xs" variant="ghost" onClick={() => setRenaming(d.name)}>
              <Pencil /> Rename
            </Button>
          )}
          {d.source === 'dicom-folder' && (
            <Button size="xs" variant="ghost" onClick={() => onRebuild(d)}>
              <RefreshCw /> Read the folder again…
            </Button>
          )}
        </div>
      </div>
      <div className="border-t border-line px-3 py-3">
        <KeyValue
          rows={[
            ['Cases', facts.cases],
            ['With a reference', facts.withReference === 0 ? 'None' : facts.withReference === facts.cases ? 'All' : `${facts.withReference} of ${facts.cases}`],
            ['Source', SOURCE_LABELS[d.source]],
            ['Added', formatDate(d.addedAt)],
            [<Term id="fingerprint">Case list fingerprint</Term>, <span className="font-mono">{shortVersion(version.fingerprint)}</span>],
          ]}
        />
      </div>
      {pub && (
        <CollapsibleSection title="Licence and citation" defaultOpen className="border-t">
          <div className="space-y-2" data-testid="dataset-licence">
            <DatasetLicence d={pub} />
            <p className="text-caption text-subtle">{pub.reference}</p>
          </div>
        </CollapsibleSection>
      )}
      <CollapsibleSection title="Properties" defaultOpen className="border-t">
        <KeyValue
          rows={[
            ['Modality', tally(facts.modalities)],
            ['Body part', <span title={tally(facts.bodyParts)}>{tally(facts.bodyParts)}</span>],
            ['Scanner', <span title={tally(facts.scanners)}>{tally(facts.scanners)}</span>],
            ['Study months', months(facts.studyMonths)],
          ]}
        />
      </CollapsibleSection>
      <CollapsibleSection title="Checks" trailing={<StatusDot status={check.status}>{check.word}</StatusDot>}>
        <div className="space-y-1 text-body-sm">
          <p className="text-fg">{deidSentence(facts)}</p>
          <p className="text-muted">
            {facts.withReference === facts.cases
              ? 'Every case has a reference.'
              : `${count(facts.cases - facts.withReference, 'case')} without a reference; they cannot be scored.`}
          </p>
        </div>
      </CollapsibleSection>
      <CollapsibleSection title="History">
        <ol className="space-y-1 text-body-sm" aria-label="History">
          {[...d.history].reverse().map((h, i) => (
            <li key={`${h.at}-${i}`} className="flex justify-between gap-2">
              <span className="text-fg">{eventText(h)}</span>
              <span className="shrink-0 tabular-nums text-muted">{formatDate(h.at)}</span>
            </li>
          ))}
        </ol>
        <p className="pt-2 text-caption text-subtle">
          A saved version never changes. Reading the folder again adds a version; a comparison keeps the one it used. The
          case list fingerprint covers case ids and references, not file contents.
        </p>
      </CollapsibleSection>
      <div className="px-3 py-3">
        <Button variant="danger" size="xs" onClick={() => setConfirming(true)} data-testid="dataset-delete">
          <Trash2 /> Delete from Library…
        </Button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={`Delete ${d.name}?`}
          confirmLabel="Delete"
          onConfirm={() => void remove()}
          onClose={() => setConfirming(false)}
          description={
            d.versions.length > 1
              ? `It goes from this profile’s Library with its ${d.versions.length} versions.`
              : 'It goes from this profile’s Library.'
          }
        >
          <p className="text-body-sm text-muted">{usageText(usedBy)} The files on your computer are not touched.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
