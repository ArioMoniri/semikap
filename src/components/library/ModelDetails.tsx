/**
 * Library › Details (UX spec §3.5, §4): the selected model's summary, what it
 * takes and gives, where it is kept, its licence and source, and its ONNX
 * check. Actions: try it in Review, label a folder with it (a radiology
 * segmentation model: PrelabelSheet), download its model record, compare
 * encoders in Evaluate, and remove it (the confirmation names the
 * comparisons and monitored models that use it; they keep their results).
 */

import { useEffect, useState } from 'react';
import { Download, FolderOpen, Play, Trash2 } from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { useLibraryStore } from '../../lib/state/libraryStore';
import { useFoundationStore } from '../../lib/foundation/store';
import { storedFoundationModels } from '../../lib/foundation/profile-state';
import { cacheKey } from '../../lib/foundation/cache';
import { loadMonitorRecords } from '../../lib/state/profile-data';
import { listRecords } from '../../lib/benchmark/store';
import { buildModelRecord, modelRecordFileName } from '../../lib/registry/model-record';
import { foundationManifestOf, removeLibraryModel } from '../../lib/registry/library-actions';
import {
  modelIO,
  modelUsage,
  storedWhere,
  tryLabel,
  usageSentence,
  type CheckState,
  type LibraryModel,
  type ModelUsage,
} from '../../lib/registry/library';
import type { RegistryEntry } from '../../lib/registry/registry';
import type { CompatStatus } from '../../lib/registry/onnx-compat';
import { downloadText } from '../../lib/ui/download';
import { formatBytes, formatDate } from '../../lib/ui/format';
import { KIND_LABELS } from '../../lib/ui/library-route';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/Dialog';
import { isBundledModelHash } from '../../lib/fs/bundled-examples';
import { KeyValue } from '../ui/Panel';
import { StatusDot, Tag } from '../ui/Tag';
import { CollapsibleSection } from '../ui/Collapsible';
import { toast } from '../ui/Toast';
import { canLabelFolder } from '../../lib/prelabel/cases';
import { PrelabelSheet } from './PrelabelSheet';

const CHECK: Record<CheckState, { status: 'success' | 'warning' | 'danger' | 'neutral'; word: string }> = {
  passed: { status: 'success', word: 'Passed' },
  warnings: { status: 'warning', word: 'Passed with warnings' },
  failed: { status: 'danger', word: 'Problems found' },
  'not-checked': { status: 'neutral', word: 'Checked as it loads' },
};

/** The ONNX check result as one dot and word. */
export function CheckChip({ check }: { check: CheckState }) {
  return <StatusDot status={CHECK[check].status}>{CHECK[check].word}</StatusDot>;
}

const COMPAT_WORD: Record<CompatStatus, string> = { ok: 'runs', warn: 'runs with warnings', fail: 'will not load' };
const COMPAT_DOT: Record<CompatStatus, 'success' | 'warning' | 'danger'> = { ok: 'success', warn: 'warning', fail: 'danger' };

function describePreprocessing(p: NonNullable<RegistryEntry['preprocessing']>): string {
  const n = p.normalization;
  const norm =
    n.type === 'window'
      ? `window ${n.level}/${n.width}`
      : n.type === 'zscore'
        ? `z-score (mean ${n.mean}, sd ${n.std})`
        : n.type === 'zscore_volume'
          ? `z-score per volume${n.clip ? ` (clipped to ${n.clip[0]} to ${n.clip[1]})` : ''}`
          : n.type === 'minmax'
            ? `min-max ${n.min} to ${n.max}`
            : 'no normalisation';
  const inf = p.inference;
  // A box detector: each slice as shown, resized to the model's input.
  if (inf.type === 'slice') return `each slice, ${norm}, resized (${inf.resize}) to ${inf.inputSize.join(' × ')} px`;
  const how = inf.type === 'whole' ? 'whole volume' : `sliding window ${inf.patch.join('×')}, overlap ${inf.overlap}`;
  return `${p.spacing.join(' × ')} mm, ${p.orientation}, ${norm}, ${how}`;
}

/** The check's details: ONNX structure and the browser runtimes. */
function CheckDetails({ m }: { m: LibraryModel }) {
  const v = m.entry?.validation ?? m.pathology?.validation;
  const runtime = m.entry?.runtime;
  if (!v) {
    return (
      <p className="text-body-sm text-muted">
        {m.toyDemo ? 'A small made-up encoder that comes with the app.' : 'Foundation models are checked when their files load.'}
      </p>
    );
  }
  return (
    <div className="space-y-2 text-body-sm">
      <KeyValue
        rows={[
          ['IR version', v.irVersion ?? 'n/a'],
          ['Opsets', v.opsets.map((o) => `${o.domain || 'ai.onnx'} ${o.version}`).join(', ') || 'n/a'],
          ['Operators', v.opTypes?.length ?? 'n/a'],
          ['Nodes', v.nodeCount ?? 'n/a'],
          ['Problems', `${v.errorCount} errors, ${v.warningCount} warnings`],
        ]}
      />
      {runtime && (
        <div className="space-y-1" aria-label="Browser runtime check">
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            <StatusDot status={COMPAT_DOT[runtime.wasm]}>WASM {COMPAT_WORD[runtime.wasm]}</StatusDot>
            <StatusDot status={COMPAT_DOT[runtime.webgpu]}>WebGPU {COMPAT_WORD[runtime.webgpu]}</StatusDot>
          </div>
          <div className="text-fg">
            Precision {runtime.precision}
            {runtime.quantized ? ' (quantized)' : ''}
          </div>
          {runtime.notes.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-muted">
              {runtime.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function ModelDetails({
  model: m,
  size,
  onTry,
  onRemoved,
}: {
  model: LibraryModel;
  /** Size of its kept file, when known. */
  size?: number;
  onTry(m: LibraryModel): void;
  onRemoved(): void;
}) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const bump = useBenchmarkStore((s) => s.bump);
  const comparisons = useComparisonStore((s) => s.list);
  const comparisonsLoaded = useComparisonStore((s) => s.loaded && s.profileId === profileId);
  const seriesOpen = useAppStore((s) => !!s.volume);
  const slideOpen = useLibraryStore((s) => s.slideOpen);
  const loaded = useFoundationStore((s) => s.models.some((x) => x.info.sha256 === m.key));
  const [confirming, setConfirming] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const [usage, setUsage] = useState<ModelUsage | null>(null);

  // What uses the model is read when the confirmation opens: monitoring and
  // benchmark records from storage, comparisons once their list is read.
  // Remove stays off until all of it is known.
  useEffect(() => {
    if (!confirming || !profileId) return;
    setUsage(null);
    if (!comparisonsLoaded) return;
    let cancelled = false;
    void Promise.all([loadMonitorRecords(profileId).catch(() => null), listRecords(profileId).catch(() => [])]).then(([r, stored]) => {
      if (cancelled) return;
      // Benchmark records name the file they ran (SHA-256), whatever the model was called then.
      const recordHashes = new Map([...stored, ...useBenchmarkStore.getState().records].map((x) => [x.id, x.model.sha256]));
      setUsage(modelUsage(m, comparisons, (r?.records ?? []).map((x) => x.aiResult.model), recordHashes));
    });
    return () => {
      cancelled = true;
    };
  }, [confirming, profileId, m, comparisons, comparisonsLoaded]);

  const manifest = m.family === 'foundation' ? foundationManifestOf(m) : null;
  const inBrowser =
    m.family === 'task'
      ? m.viewer === 'pathology' || size !== undefined
      : !!(manifest && profileId && storedFoundationModels(profileId).includes(cacheKey(manifest)));
  const io = modelIO(m);
  const bytes = size ?? m.pathology?.sizeBytes;
  const entry = m.entry;

  async function remove() {
    if (!profileId) return;
    setConfirming(false);
    try {
      await removeLibraryModel(profileId, m);
      bump();
      onRemoved();
      toast(`Removed ${m.name} from Library.`, 'success');
    } catch (e) {
      toast(`Could not remove ${m.name}: ${(e as Error).message}`);
    }
  }

  return (
    <div data-testid="model-details">
      <div className="space-y-3 px-3 py-3">
        <div>
          <h2 className="text-title font-semibold text-fg">{m.name}</h2>
          <div className="text-body-sm text-muted">
            {m.version ? `Version ${m.version} · ` : ''}
            {m.what}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="xs" onClick={() => onTry(m)} data-testid="library-try">
            <Play /> {tryLabel(m, { series: seriesOpen, slide: slideOpen })}
          </Button>
          {canLabelFolder(m) && (
            <Button size="xs" onClick={() => setLabelling(true)} data-testid="library-label-folder">
              <FolderOpen /> Label a folder
            </Button>
          )}
          {entry && (
            <Button
              size="xs"
              onClick={() =>
                downloadText(
                  modelRecordFileName(entry),
                  JSON.stringify(buildModelRecord(entry, new Date().toISOString()), null, 2),
                  'application/json'
                )
              }
            >
              <Download /> Download model record
            </Button>
          )}
        </div>
        {m.kind === 'encoder' && (
          <p className="text-body-sm text-muted">
            <a href="#/evaluate/new/cases?kind=foundation" className="text-accent underline-offset-2 hover:underline">
              Compare encoders in Evaluate
            </a>{' '}
            to see which one separates your images best.
          </p>
        )}
      </div>
      <div className="border-t border-line px-3 py-3">
        <KeyValue
          rows={[
            ['Kind', KIND_LABELS[m.kind]],
            ...(entry ? ([['Modality', entry.modality]] as [string, string][]) : []),
            ...(m.pathology
              ? ([['Patch', `${m.pathology.patch.join(' × ')} px at ${m.pathology.mpp} µm/px`]] as [string, string][])
              : []),
            ['Inputs', io?.inputs ?? 'Not recorded'],
            ['Outputs', io?.outputs ?? 'Not recorded'],
            ['Size', bytes ? formatBytes(bytes) : 'Not known'],
            ['Stored', storedWhere(m, { inBrowser, loaded, bundled: m.family === 'task' && isBundledModelHash(m.key) })],
            [
              'Licence',
              <span className="inline-flex flex-wrap justify-end gap-1">
                <span>{m.license || 'Not stated'}</span>
                {m.licenseFlags.map((f) => (
                  <Tag key={f} className="text-warning">
                    {f}
                  </Tag>
                ))}
              </span>,
            ],
            [
              'Source',
              m.hfRepo ? (
                <span className="break-all font-mono text-caption">{m.hfRepo}</span>
              ) : m.sourceUrl ? (
                <span className="break-all font-mono text-caption">{m.sourceUrl}</span>
              ) : (
                m.sourceLabel
              ),
            ],
            ['Added', formatDate(m.addedAt)],
            ['SHA-256', <span className="font-mono" title={m.key}>{m.key.slice(0, 16)}</span>],
          ]}
        />
      </div>
      <CollapsibleSection title="ONNX check" trailing={<CheckChip check={m.check} />} className="border-t">
        <CheckDetails m={m} />
      </CollapsibleSection>
      {entry?.preprocessing && (
        <CollapsibleSection title="Pre- and post-processing">
          <div className="space-y-1 text-body-sm">
            <div className="text-fg">{describePreprocessing(entry.preprocessing)}</div>
            {entry.postprocessing && <div className="text-muted">{entry.postprocessing.steps}</div>}
          </div>
        </CollapsibleSection>
      )}
      {(entry?.intendedUse || entry?.limitations) && (
        <CollapsibleSection title="Intended use and limitations">
          <div className="space-y-2 text-body-sm">
            {entry.intendedUse && <p className="text-fg">{entry.intendedUse}</p>}
            {entry.limitations && <p className="text-muted">{entry.limitations}</p>}
          </div>
        </CollapsibleSection>
      )}
      <div className="px-3 py-3">
        <Button variant="danger" size="xs" onClick={() => setConfirming(true)} data-testid="library-remove">
          <Trash2 /> Remove from Library…
        </Button>
      </div>
      {labelling && <PrelabelSheet model={m} onClose={() => setLabelling(false)} />}
      {confirming && (
        <ConfirmDialog
          title={`Remove ${m.name}?`}
          confirmLabel="Remove"
          onConfirm={() => void remove()}
          onClose={() => setConfirming(false)}
          confirmDisabled={!usage}
          description={
            <span data-testid="library-remove-usage">
              {usage ? usageSentence(usage) : 'Checking what uses it…'}
            </span>
          }
        >
          <p className="text-body-sm text-muted">
            {m.toyDemo
              ? 'It goes from this profile’s Library. The app keeps the demo, so you can add it again.'
              : 'It goes from this profile’s Library. Its file is deleted from this browser unless another profile uses it.'}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
