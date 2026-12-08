/**
 * Dataset manifest from DICOM headers (plan §4, data layer): pick a folder or
 * files, read each header on this device, and list one case per image series
 * with modality, anatomy, study date, vendor, size, slice thickness, contrast,
 * ground-truth availability and de-identification status. The manifest is kept
 * per profile for the report and the reproducibility bundle. Pixel data is not
 * read and file names are not kept. Downloads are the export view: the dataset
 * name is a salted pseudonym and study dates keep the year and month.
 */

import { useEffect, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import {
  buildDicomManifest,
  clearDicomDataset,
  DICOM_DATASET_EVENT,
  dicomManifestToCsv,
  loadDicomDataset,
  readDicomHeader,
  saveDicomDataset,
  summarizeDicomManifest,
  toStoredDicomDataset,
  type StoredDicomDataset,
} from '../lib/datasets/dicom-manifest';
import { downloadText } from '../lib/ui/download';
import { sanitizeForExport } from '../lib/benchmark/export-privacy';
import { profileSalt } from '../lib/workspace/profiles';
import { count } from '../lib/ui/format';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { FilePicker } from './ui/FilePicker';
import { InlineMessage } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';

const DEID_LABEL = { 'de-identified': 'De-identified', identifiable: 'Identifiable', unknown: 'Not stated' } as const;

function tally(rec: Record<string, number>): string {
  return Object.entries(rec)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
}

export function BenchmarkDatasetPanel({ profileId }: { profileId: string | null }) {
  const [stored, setStored] = useState<StoredDicomDataset | null>(() => (profileId ? loadDicomDataset(profileId) : null));
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setStored(profileId ? loadDicomDataset(profileId) : null);
    refresh();
    globalThis.addEventListener(DICOM_DATASET_EVENT, refresh);
    return () => globalThis.removeEventListener(DICOM_DATASET_EVENT, refresh);
  }, [profileId]);

  if (!profileId) return null;

  async function onFiles(files: File[]) {
    setError(null);
    const headers = [];
    for (const [i, f] of files.entries()) {
      if (i % 25 === 0) setProgress(`Reading headers: ${i} of ${files.length}`);
      headers.push(await readDicomHeader(f));
    }
    setProgress(null);
    const folder = files[0]?.webkitRelativePath.split('/')[0];
    try {
      const result = await buildDicomManifest(headers, folder || 'dicom-dataset', profileSalt(profileId!));
      saveDicomDataset(profileId!, toStoredDicomDataset(result, new Date().toISOString()));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const picker = (
    <div className="flex flex-wrap items-end gap-4">
      <FilePicker label="DICOM folder" directory onFiles={(f) => void onFiles(f)} disabled={progress !== null} />
      <FilePicker
        label="DICOM files"
        multiple
        onFiles={(f) => void onFiles(f)}
        disabled={progress !== null}
        testId="dicom-dataset-files"
        help="Headers only; pixel data and file names are not kept."
      />
    </div>
  );

  const messages = (
    <>
      {progress && (
        <InlineMessage tone="neutral" role="status">
          {progress}
        </InlineMessage>
      )}
      {error && (
        <InlineMessage tone="danger" role="alert">
          {error}
        </InlineMessage>
      )}
    </>
  );

  if (!stored) {
    return (
      <section className="space-y-3">
        {picker}
        {messages}
        <EmptyState compact title="No dataset manifest yet">
          Pick a DICOM folder. One case is listed per image series; a SEG or RTSTRUCT in the folder that refers to a
          series counts as its ground truth.
        </EmptyState>
      </section>
    );
  }

  const m = stored.manifest;
  const s = summarizeDicomManifest(m);
  /** The manifest as exported: pseudonymised name, year-month dates, coded de-identification methods. */
  const exported = async () => (await sanitizeForExport([], stored, { salt: profileSalt(profileId) })).dataset!.manifest;
  const skipped = Object.values(stored.skipped).reduce((a, b) => a + b, 0);
  return (
    <section className="space-y-3 text-body">
      {picker}
      {messages}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted">
          {count(s.cases, 'case')}, {s.withGroundTruth} with ground truth. {tally(s.byModality)}.{' '}
          {s.deidentification.identifiable > 0
            ? `${count(s.deidentification.identifiable, 'case')} not flagged as de-identified and carrying identifying attributes.`
            : 'No case carries identifying attributes without a de-identification flag.'}
          {skipped > 0 && ` ${count(skipped, 'file')} skipped (${tally(stored.skipped)}).`}
        </p>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={() =>
              void exported().then((e) => downloadText('tamias-dataset-manifest.json', JSON.stringify(e, null, 2), 'application/json'))
            }
          >
            <Download /> JSON
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void exported().then((e) => downloadText('tamias-dataset-manifest.csv', dicomManifestToCsv(e), 'text/csv'))}
          >
            <Download /> CSV
          </Button>
          <Button variant="ghost" size="xs" onClick={() => clearDicomDataset(profileId)}>
            <Trash2 /> Clear
          </Button>
        </div>
      </div>
      <Table aria-label="Dataset manifest">
        <THead>
          <tr>
            <Th>Case</Th>
            <Th>Modality</Th>
            <Th>Anatomy</Th>
            <Th>Study date</Th>
            <Th>Scanner</Th>
            <Th numeric>Size</Th>
            <Th numeric>Slice (mm)</Th>
            <Th>Contrast</Th>
            <Th>Ground truth</Th>
            <Th>De-identification</Th>
          </tr>
        </THead>
        <tbody>
          {m.cases.map((c) => (
            <Tr key={c.caseId}>
              <Td className="font-mono">{c.caseId}</Td>
              <Td>{c.modality ?? '-'}</Td>
              <Td>{c.bodyPart ?? '-'}</Td>
              <Td>{c.studyDate ?? '-'}</Td>
              <Td>{[c.manufacturer, c.modelName].filter(Boolean).join(' ') || '-'}</Td>
              <Td numeric>{c.dims ? c.dims.join(' x ') : '-'}</Td>
              <Td numeric>{c.sliceThicknessMm ?? '-'}</Td>
              <Td>{c.contrast === undefined ? '-' : c.contrast ? 'Yes' : 'No'}</Td>
              <Td>{c.groundTruthAvailable ? (c.referenceLabelName?.split('-').pop() ?? 'Yes') : 'No'}</Td>
              <Td
                title={
                  c.deidentification?.identifyingFields.length
                    ? `Identifying attributes with a value: ${c.deidentification.identifyingFields.join(', ')}`
                    : undefined
                }
              >
                {DEID_LABEL[c.deidentification?.status ?? 'unknown']}
                {c.deidentification?.identifyingFields.length ? ` (${c.deidentification.identifyingFields.length})` : ''}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}
