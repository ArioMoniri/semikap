/**
 * Download a frozen comparison's reproducibility bundle (UX spec §12, issue
 * #97). The names are checked for identifiers first; then the bundle is
 * built on the device and every file is listed with what it is and its size
 * (read-only: every file is needed to check the result). One option, Full
 * study dates, shows when there is a DICOM manifest. Download saves the ZIP
 * from the browser; nothing is sent anywhere.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { FileArchive } from 'lucide-react';
import {
  buildBenchmarkBundle,
  bundleFileNotes,
  bundleZip,
  frozenTexts,
  scanIdentifiers,
  type BenchmarkBundle,
} from '../../lib/benchmark/bundle';
import type { Comparison } from '../../lib/benchmark/comparisons';
import type { FrozenState } from '../../lib/benchmark/freeze';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { auditNetwork } from '../../lib/benchmark/network-log';
import { environmentRows, listRuntimeSamples, runtimeEnvironment } from '../../lib/benchmark/runtime-log';
import { reportDataset } from '../../lib/datasets/store';
import type { RegistryEntry } from '../../lib/registry/registry';
import { useAppStore } from '../../lib/state/store';
import { count, formatBytes } from '../../lib/ui/format';
import { identifierKinds } from '../../lib/ui/identifiers';
import { profileSalt } from '../../lib/workspace/profiles';
import { useDatasets } from '../library/useDatasets';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Sheet } from '../ui/Sheet';
import { Table, THead, Td, Th, Tr } from '../ui/Table';

type Stage = { kind: 'checking' } | { kind: 'confirm'; samples: string[]; kinds: string } | { kind: 'building' } | { kind: 'ready'; bundle: BenchmarkBundle; zip: Uint8Array } | { kind: 'error'; message: string };

export function BundleSheet({
  comparison: c,
  frozen,
  records,
  profileId,
  entries,
  onClose,
}: {
  comparison: Comparison;
  frozen: FrozenState;
  /** The results that count (each model's newest per case). */
  records: BenchmarkRecord[];
  profileId: string;
  entries: readonly RegistryEntry[];
  onClose(): void;
}) {
  const backend = useAppStore((s) => s.backend);
  const [stage, setStage] = useState<Stage>({ kind: 'checking' });
  const [confirmed, setConfirmed] = useState(false);
  const [fullDates, setFullDates] = useState(false);
  // From Library, as the report downloads: the comparison's own dataset at the
  // version it used, or the one moved from Evaluate.
  const library = useDatasets(profileId);
  const dataset = useMemo(
    () => (library.ready ? reportDataset(library.list, c.datasetRef) : null),
    [library.ready, library.list, c.datasetRef]
  );
  const when = useRef(new Date()).current;

  useEffect(() => {
    let live = true;
    if (!library.ready) return;
    // The identifier check runs first; nothing is built until the names are cleared.
    const warnings = scanIdentifiers(records, frozenTexts(frozen));
    if (warnings.length > 0 && !confirmed) {
      setStage({ kind: 'confirm', samples: warnings.map((w) => w.sample).slice(0, 3), kinds: identifierKinds(warnings) });
      return;
    }
    setStage({ kind: 'building' });
    void (async () => {
      try {
        const bundle = await buildBenchmarkBundle({
          profileName: profileId,
          records,
          entries,
          runtimeSamples: await listRuntimeSamples(profileId),
          ...(dataset ? { dataset } : {}),
          environment: environmentRows(runtimeEnvironment(backend, navigator), backend?.provider ?? 'not resolved', __APP_VERSION__),
          appVersion: __APP_VERSION__,
          generatedAt: when.toISOString(),
          definitionId: frozen.definitionId,
          surface: true,
          network: auditNetwork(
            performance.getEntriesByType('resource').map((e) => ({ url: e.name, method: 'GET' })),
            location.origin
          ),
          salt: profileSalt(profileId),
          identifiersConfirmed: confirmed,
          ...(fullDates ? { fullStudyDates: true } : {}),
          comparison: { id: c.id, frozen },
        });
        if (live) setStage({ kind: 'ready', bundle, zip: bundleZip(bundle, when) });
      } catch (e) {
        if (live) setStage({ kind: 'error', message: (e as Error).message });
      }
    })();
    return () => {
      live = false;
    };
  }, [records, confirmed, fullDates, profileId, entries, dataset, library.ready, backend, frozen, c.id, when]);

  function save() {
    if (stage.kind !== 'ready') return;
    const url = URL.createObjectURL(new Blob([stage.zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `tamias-comparison-bundle-${frozen.at.slice(0, 10)}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    onClose();
  }

  const ready = stage.kind === 'ready' ? stage : null;
  const total = ready ? ready.bundle.files.reduce((s, f) => s + f.data.length, 0) : 0;

  return (
    <Sheet
      title="Reproducibility bundle"
      description="Everything needed to check this comparison's result. Built on this device; no images and no patient ids."
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-body-sm text-muted" data-testid="bundle-total">
            {ready ? `${count(ready.bundle.files.length, 'file')} · ${formatBytes(total)}` : ''}
          </span>
          <div className="flex gap-2">
            <Button onClick={onClose}>Cancel</Button>
            {ready && (
              <Button variant="primary" onClick={save}>
                <FileArchive /> Download
              </Button>
            )}
          </div>
        </div>
      }
    >
      {stage.kind === 'confirm' && (
        <InlineMessage tone="warning" role="alert">
          <p>
            Some case, image or dataset names look like {stage.kinds} (for example {stage.samples.join(', ')}). The bundle
            replaces every name with a pseudonym of this profile and leaves patient ids out, but check the names before
            sharing it.
          </p>
          <div className="mt-2">
            <Button size="xs" onClick={() => setConfirmed(true)}>
              Continue with pseudonyms
            </Button>
          </div>
        </InlineMessage>
      )}
      {(stage.kind === 'checking' || stage.kind === 'building') && (
        <p className="text-body text-muted" role="status">
          Building the bundle…
        </p>
      )}
      {stage.kind === 'error' && <InlineMessage tone="danger">{stage.message}</InlineMessage>}
      {ready && (
        <>
          <Table aria-label="Files in the bundle">
            <THead>
              <tr>
                <Th>File</Th>
                <Th numeric>Size</Th>
              </tr>
            </THead>
            <tbody>
              {ready.bundle.files.map((f) => (
                <Tr key={f.name}>
                  <Td className="whitespace-normal">
                    <span className="font-medium">{f.name}</span>
                    <span className="block text-body-sm text-muted">{bundleFileNotes[f.name] ?? ''}</span>
                  </Td>
                  <Td numeric className="align-top">
                    {formatBytes(f.data.length)}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <p className="text-body-sm text-muted">Every file is needed to check the result, so none can be left out.</p>
          {dataset && (
            <Checkbox
              label="Full study dates (otherwise year and month)"
              checked={fullDates}
              onChange={(e) => setFullDates(e.target.checked)}
            />
          )}
        </>
      )}
    </Sheet>
  );
}
