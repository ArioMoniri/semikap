/**
 * Library › Datasets › Add a dataset (UX spec §3.5, §12): pick a folder of
 * DICOM cases (or some files), read each header on this device, see a live
 * preview (cases, modality mix, references, de-identification), type a
 * name, save. Pixel data is not read; file and folder names are not kept,
 * and the name is never taken from the folder. The same sheet imports a
 * `tamias.dataset.v1` manifest, and reads a saved dataset's folder again
 * (a new version; the saved ones stay as they were).
 */

import { useEffect, useRef, useState } from 'react';
import { buildDicomManifest, readDicomHeader, type DicomManifestResult } from '../../lib/datasets/dicom-manifest';
import {
  addDicomDataset,
  currentVersion,
  dicomVersion,
  importDatasetManifest,
  manifestFacts,
  manifestVersion,
  rebuildDataset,
  shortVersion,
  type DatasetEntry,
  type DatasetVersion,
  deidSentence,
  tally,
} from '../../lib/datasets/store';
import { exportStudyDate } from '../../lib/datasets/dicom-manifest';
import { profileSalt } from '../../lib/workspace/profiles';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Field, Input } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Sheet } from '../ui/Sheet';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { toast } from '../ui/Toast';

export type AddDatasetMode = { kind: 'folder' } | { kind: 'manifest' } | { kind: 'rebuild'; entry: DatasetEntry };

const PREVIEW_ROWS = 5;

interface Preview {
  version: DatasetVersion;
  /** Headers as read, to save (folder and rebuild). */
  result?: DicomManifestResult;
  /** The manifest file as read, to save (import). */
  raw?: unknown;
}

export function AddDatasetSheet({
  profileId,
  mode,
  onClose,
  onSaved,
}: {
  profileId: string;
  mode: AddDatasetMode;
  onClose(): void;
  onSaved(id: string): void;
}) {
  const [progress, setProgress] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const firstPicker = useRef<HTMLDivElement>(null);
  const reading = progress !== null;
  const rebuild = mode.kind === 'rebuild' ? mode.entry : null;

  // A newer pick replaces an older one still being read.
  const pickSeq = useRef(0);
  useEffect(() => () => void (pickSeq.current += 1), []);

  async function onFolder(files: File[]) {
    const seq = ++pickSeq.current;
    setError(null);
    setPreview(null);
    const headers = [];
    for (const [i, f] of files.entries()) {
      if (i % 25 === 0) setProgress(`Reading headers: ${i} of ${files.length}`);
      headers.push(await readDicomHeader(f));
      if (seq !== pickSeq.current) return;
    }
    setProgress(null);
    try {
      const result = await buildDicomManifest(headers, '', profileSalt(profileId));
      const version = await dicomVersion(result, rebuild?.name ?? '', new Date().toISOString());
      if (seq === pickSeq.current) setPreview({ version, result });
    } catch (e) {
      if (seq === pickSeq.current) setError((e as Error).message);
    }
  }

  async function onManifest(files: File[]) {
    const seq = ++pickSeq.current;
    setError(null);
    setPreview(null);
    try {
      const raw: unknown = JSON.parse(await files[0]!.text());
      const version = await manifestVersion(raw, '', profileSalt(profileId), new Date().toISOString());
      if (seq === pickSeq.current) setPreview({ version, raw });
    } catch (e) {
      if (seq === pickSeq.current) setError(e instanceof SyntaxError ? 'That file is not JSON. Choose a dataset manifest (.json).' : (e as Error).message);
    }
  }

  const unchanged = !!(rebuild && preview && preview.version.fingerprint === currentVersion(rebuild).fingerprint &&
    JSON.stringify(preview.version.manifest.cases) === JSON.stringify(currentVersion(rebuild).manifest.cases));
  const canSave = !!preview && !busy && !reading && !unchanged && (!!rebuild || name.trim().length > 0);

  async function save() {
    if (!preview || !canSave) return;
    setBusy(true);
    setError(null);
    try {
      if (rebuild) {
        const r = await rebuildDataset(profileId, rebuild.id, preview.result!);
        toast(r.changed ? `Saved version ${shortVersion(currentVersion(r.entry).fingerprint)} of ${r.entry.name}.` : 'Nothing changed.', 'success');
        onSaved(rebuild.id);
      } else {
        const e = preview.raw !== undefined
          ? await importDatasetManifest(profileId, name, preview.raw)
          : await addDicomDataset(profileId, name, preview.result!);
        toast(`Added ${e.name} to Library.`, 'success');
        onSaved(e.id);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const title = rebuild ? `Read ${rebuild.name} again` : mode.kind === 'manifest' ? 'Import a manifest' : 'Add a dataset';
  const facts = preview ? manifestFacts(preview.version.manifest) : null;
  const skipped = preview ? Object.values(preview.version.skipped).reduce((a, b) => a + b, 0) : 0;

  return (
    <Sheet
      title={title}
      description={
        mode.kind === 'manifest'
          ? 'Read on this device. Case ids and file names are replaced by pseudonyms.'
          : 'Headers are read on this device. Pixel data is not read; file and folder names are not kept.'
      }
      onClose={onClose}
      keepOnOutsideClick={!!preview || reading || busy}
      initialFocus={() => firstPicker.current?.querySelector<HTMLElement>('button')}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!canSave} onClick={() => void save()} data-testid="dataset-save">
            {busy ? 'Saving…' : rebuild ? 'Save as a new version' : 'Add to Library'}
          </Button>
        </>
      }
    >
      {mode.kind === 'manifest' ? (
        <div ref={firstPicker}>
          <FilePicker
            label="Dataset manifest (.json)"
            accept=".json,application/json"
            testId="dataset-manifest"
            onFiles={(f) => void onManifest(f)}
            help="A tamias.dataset.v1 file, such as the template."
          />
        </div>
      ) : (
        <div ref={firstPicker} className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <FilePicker
            label="Folder of cases"
            directory
            buttonLabel="Choose a folder…"
            testId="dataset-folder"
            reopen="library-dataset"
            chosen={null}
            disabled={reading}
            onFiles={(f) => void onFolder(f)}
          />
          <FilePicker
            label="Or some files"
            multiple
            buttonLabel="Choose files…"
            testId="dataset-files"
            chosen={null}
            disabled={reading}
            onFiles={(f) => void onFolder(f)}
          />
        </div>
      )}

      {progress && (
        <InlineMessage tone="neutral" role="status">
          {progress}
        </InlineMessage>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}

      {preview && facts && (
        <section aria-label="Preview" aria-live="polite" className="space-y-2 border-t border-line pt-3" data-testid="dataset-preview">
          <h3 className="text-caption font-medium text-muted">Preview</h3>
          <p className="text-body text-fg">
            {count(facts.cases, 'case')}, {facts.withReference === 0 ? 'none' : `${facts.withReference}`} with a reference.{' '}
            {tally(facts.modalities)}.
          </p>
          <p className="text-body-sm text-muted">{deidSentence(facts)}</p>
          {skipped > 0 && (
            <p className="text-body-sm text-muted">
              {count(skipped, 'file')} skipped ({tally(preview.version.skipped)}).
            </p>
          )}
          <Table aria-label="First cases">
            <THead>
              <tr>
                <Th>Case</Th>
                <Th>Modality</Th>
                <Th>Body part</Th>
                <Th>Study month</Th>
                <Th>Reference</Th>
              </tr>
            </THead>
            <tbody className="bg-panel">
              {preview.version.manifest.cases.slice(0, PREVIEW_ROWS).map((c) => (
                <Tr key={c.caseId}>
                  <Td className="font-mono text-caption">{c.caseId.slice(0, 14)}</Td>
                  <Td>{c.modality ?? '-'}</Td>
                  <Td>{c.bodyPart ?? '-'}</Td>
                  <Td>{exportStudyDate(c.studyDate) ?? '-'}</Td>
                  <Td>{c.groundTruthAvailable ? 'Yes' : 'No'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {facts.cases > PREVIEW_ROWS && (
            <p className="text-caption text-subtle">
              Showing {PREVIEW_ROWS} of {count(facts.cases, 'case')}.
            </p>
          )}
          <p className="text-caption text-subtle">
            {mode.kind === 'manifest'
              ? 'Notes are not kept. Case ids are pseudonyms of this profile.'
              : 'Pixel data is not read. Case ids are pseudonyms of the series, for this profile.'}
          </p>
          {unchanged && rebuild && (
            <InlineMessage role="status">
              Same cases as version {shortVersion(currentVersion(rebuild).fingerprint)}. Nothing to save.
            </InlineMessage>
          )}
          {rebuild && !unchanged && (
            <p className="text-body-sm text-fg">
              This becomes a new version. Version {shortVersion(currentVersion(rebuild).fingerprint)} stays as it is.
            </p>
          )}
        </section>
      )}

      {!rebuild && preview && (
        <Field label="Name" help="Type a name. The folder's name is not used.">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
            placeholder="For example: Liver CT, site A, 2024"
            maxLength={80}
            data-testid="dataset-name"
            autoComplete="off"
          />
        </Field>
      )}
    </Sheet>
  );
}
