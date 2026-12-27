import type { ReactNode } from 'react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { CollapsibleSection } from '../ui/Collapsible';
import { KeyValue, PanelHeader } from '../ui/Panel';
import { MeasurementsList } from '../review/MeasurementsList';
import { providerLabel } from '../../lib/inference/where-models-run';
import { runModelOf } from '../../lib/inference/run-inputs';
import { cn } from '../../lib/ui/cn';

/** Right-hand detail panel (spec 3.2), 320px. */
export function InspectorFrame({
  children,
  label = 'Details',
  stackWhenNarrow = false,
}: {
  children: ReactNode;
  label?: string;
  /** Below 1024 px, come under the page at full width (see lib/ui/narrow). */
  stackWhenNarrow?: boolean;
}) {
  return (
    <aside
      aria-label={label}
      className={cn(
        'flex w-80 min-h-0 shrink-0 flex-col border-l border-line bg-panel',
        stackWhenNarrow && 'max-lg:w-full max-lg:flex-none max-lg:border-l-0 max-lg:border-t'
      )}
    >
      <PanelHeader title={label} />
      <div className={cn('min-h-0 flex-1 overflow-y-auto', stackWhenNarrow && 'max-lg:overflow-visible')}>{children}</div>
    </aside>
  );
}

function mm(v: readonly number[], digits = 2) {
  return `${v.map((x) => x.toFixed(digits)).join(' × ')} mm`;
}

/** Radiology inspector: the open series, its measurements, the loaded model and its last run. */
export function RadiologyInspector() {
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const result = useAppStore((s) => s.result);
  const runMeta = useAppStore((s) => s.runMeta);
  const records = useBenchmarkStore((s) => s.records);

  if (!volume && !model) {
    return (
      <InspectorFrame>
        <p className="px-3 py-3 text-body text-muted">Open a series and run a model to see details here.</p>
      </InspectorFrame>
    );
  }

  const labels = model?.manifest.output.labels ?? {};
  const scored = records
    .filter((r) => r.case.caseId === volume?.name && r.model.sha256 === runModelOf(model, runMeta?.model)?.sha256)
    .slice(-1)[0];

  return (
    <InspectorFrame>
      {volume && (
        <CollapsibleSection title="Series" defaultOpen>
          <KeyValue
            rows={[
              ['Name', <span title={volume.name}>{volume.name}</span>],
              ['Modality', volume.meta.modality ?? 'Unknown'],
              ['Dimensions', volume.meta.dims.join(' × ')],
              ['Voxel size', mm(volume.meta.spacing)],
              ['Source', volume.origin === 'idc' ? 'Public archive (IDC)' : volume.sourceFormat.toUpperCase()],
            ]}
          />
        </CollapsibleSection>
      )}
      {volume && <MeasurementsList />}
      {model && (
        <CollapsibleSection title="Model" defaultOpen>
          <KeyValue
            rows={[
              ['Name', model.manifest.name],
              ['Version', model.manifest.version],
              ['Modality', model.manifest.modality],
              model.manifest.inference.type === 'slice'
                ? ['Input', `each image, ${model.manifest.inference.inputSize.join(' × ')} px`]
                : ['Input spacing', mm(model.manifest.spacing)],
              ['Labels', Object.values(labels).join(', ') || 'None'],
              ['SHA-256', <span className="font-mono" title={model.hash}>{model.hash.slice(0, 12)}</span>],
            ]}
          />
        </CollapsibleSection>
      )}
      <CollapsibleSection title="Last run" defaultOpen>
        {result ? (
          <KeyValue
            rows={[
              ['Backend', runMeta ? providerLabel(runMeta.provider) : 'Unknown'],
              ['Time', `${(result.elapsedMs / 1000).toFixed(1)} s`],
              ...Object.entries(result.labelCounts)
                .filter(([k]) => k !== '0')
                .map(([k, n]): [ReactNode, ReactNode] => [labels[Number(k)] ?? `Label ${k}`, `${n.toLocaleString('en')} voxels`]),
              ...(scored?.segmentation
                ? scored.segmentation
                    .slice(0, 4)
                    .map((m): [ReactNode, ReactNode] => [`Dice, label ${m.label}`, m.dice.toFixed(3)])
                : []),
            ]}
          />
        ) : (
          <p className="text-body-sm text-muted">Run the model on this series to see results here.</p>
        )}
      </CollapsibleSection>
    </InspectorFrame>
  );
}
