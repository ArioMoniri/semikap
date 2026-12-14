/**
 * Library › Datasets › Add a public dataset (#192, S9): the dataset
 * catalogue (lib/catalogue/datasets.ts), each with what it is, its licence
 * and citation, "Research only" where it applies, its cases, download size
 * and how its reference is read. Adding one saves its case list to the
 * profile's Library (cases numbered, no patient id); nothing is downloaded
 * until a run (Details › Run models).
 */

import { useState, type ReactNode } from 'react';
import { ExternalLink, Plus } from 'lucide-react';
import { DATASET_CATALOGUE, datasetBytes, type CatalogueDataset } from '../../lib/catalogue/datasets';
import { addCatalogueDataset, type DatasetEntry } from '../../lib/datasets/store';
import { count, formatBytes } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { InlineMessage, KeyValue } from '../ui/Panel';
import { Sheet } from '../ui/Sheet';
import { Tag } from '../ui/Tag';

/** The citation as written, each DOI in it a link to doi.org. */
function Citation({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(/doi:(10\.\S+?)(?=\.?(?:\s|$))/g)) {
    parts.push(text.slice(at, m.index));
    parts.push(
      <a key={m.index} href={`https://doi.org/${m[1]}`} target="_blank" rel="noreferrer noopener" className="underline">
        {m[0]}
      </a>
    );
    at = m.index + m[0].length;
  }
  parts.push(text.slice(at));
  return (
    <p className="whitespace-normal break-words text-body-sm text-fg [overflow-wrap:anywhere]" data-testid="dataset-citation">
      {parts}
    </p>
  );
}

export function DatasetLicence({ d }: { d: CatalogueDataset }) {
  return (
    <div className="space-y-2">
      <KeyValue
        rows={[
          [
            'Licence',
            <span>
              <a href={d.licenseUrl} target="_blank" rel="noreferrer noopener" className="underline">
                {d.license}
              </a>
              {d.researchOnly && <span className="ml-1 text-warning">Research only</span>}
            </span>,
          ],
          [
            'Source',
            <a href={d.pageUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline">
              The Cancer Imaging Archive <ExternalLink aria-hidden className="h-3 w-3" />
            </a>,
          ],
          ['Downloaded from', <span className="font-mono text-caption">{d.host}</span>],
        ]}
      />
      <div>
        <div className="text-body-sm text-muted">Cite</div>
        <Citation text={d.citation} />
      </div>
    </div>
  );
}

export function AddPublicDatasetSheet({
  profileId,
  present,
  onClose,
  onSaved,
}: {
  profileId: string;
  /** Library datasets already added, to say so. */
  present: readonly DatasetEntry[];
  onClose(): void;
  onSaved(id: string): void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function add(d: CatalogueDataset) {
    setBusy(d.id);
    setError(null);
    try {
      const entry = await addCatalogueDataset(profileId, d);
      onSaved(entry.id);
    } catch (e) {
      setError(`Could not add ${d.name}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Sheet
      title="Add a public dataset"
      description="De-identified public CT with expert reference segmentations. Nothing is downloaded until you run models on it."
      onClose={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      <ul className="space-y-4" aria-label="Public datasets">
        {DATASET_CATALOGUE.map((d) => {
          const added = present.some((e) => e.source === 'catalogue' && e.catalogue === d.id);
          return (
            <li key={d.id} className="space-y-2 rounded-sm border border-line p-3" data-testid="public-dataset">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-body font-semibold text-fg">{d.name}</h3>
                  <p className="text-body-sm text-muted">{d.summary}</p>
                </div>
                <Tag>{d.modality}</Tag>
              </div>
              <p className="text-body-sm text-fg">
                {count(d.cases.length, 'case')} · about {formatBytes(datasetBytes(d))} to download for all of them
              </p>
              <DatasetLicence d={d} />
              <p className="text-caption text-subtle">{d.reference}</p>
              <div className="flex justify-end">
                {added ? (
                  <span className="text-body-sm text-muted" role="status">
                    In Library
                  </span>
                ) : (
                  <Button size="xs" variant="primary" disabled={busy !== null} onClick={() => void add(d)} data-testid="public-dataset-add">
                    <Plus /> Add to Library
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-caption text-subtle">
        Cases are numbered in the catalogue’s order; no patient id is kept. Each file is checked against the size and checksum the
        catalogue pins before it is used. Nothing is uploaded.
      </p>
    </Sheet>
  );
}
