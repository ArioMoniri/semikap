import { useMemo, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { useFoundationStore } from '../lib/foundation/store';
import { ohifBridge } from '../lib/ohif/instance';
import { sourceVolumeFor } from '../lib/ohif/session';
import { lazySeriesSource } from '../lib/ohif/series-source';
import { useRegistry } from '../lib/registry/useRegistry';
import type { ImageSource } from '../lib/foundation/image-source';
import type { NavState, PanelId } from '../lib/ui/workspace';
import { FoundationPanel } from './FoundationPanel';
import { FoundationBenchmarkPanel } from './FoundationBenchmarkPanel';
import { ModelCardDetails, ModelRegistry } from './ModelRegistry';
import { InspectorFrame } from './shell/Inspector';
import { LeftPanel } from './shell/LeftPanel';
import { SideNav } from './shell/SideNav';
import { PageHeader } from './ui/Panel';

const NAV = [
  { id: 'registry', label: 'Task models', hint: 'ONNX segmentation models' },
  { id: 'foundation', label: 'Foundation models', hint: 'Encoders, JEPA, VLMs' },
] as const;

/** The series open in Radiology, as axial slices for the foundation models. */
function useCurrentSeriesSource(): ImageSource | null {
  const volume = useAppStore((s) => s.volume);
  return useMemo(() => {
    if (!volume) return null;
    const { seriesInstanceUID, displaySetInstanceUID } = volume;
    return lazySeriesSource(volume.name, volume.meta.dims[2], async () => {
      const local = sourceVolumeFor(seriesInstanceUID);
      if (local) return { voxels: local.voxels, dims: local.dims };
      const v = await ohifBridge.getVolume(displaySetInstanceUID);
      return { voxels: v.voxels, dims: v.dims };
    });
  }, [volume]);
}

/**
 * Models workspace: the task-model registry (with the selected model's card in
 * the inspector) and the foundation models (encoders, world models, VLMs) with
 * their benchmark. Foundation models run on the series open in Radiology or on
 * a folder of images.
 */
export function ModelsWorkspace({
  nav,
  hidden,
  onOpenPanel,
}: {
  nav: NavState;
  hidden: boolean;
  onOpenPanel(p: PanelId<'models'>): void;
}) {
  const panel = nav.panel.models ?? 'registry';
  const foundationProfile = useFoundationStore((s) => s.profileId);
  const entries = useRegistry();
  const [selected, setSelected] = useState<string | null>(null);
  const entry = entries.find((e) => e.hash === selected) ?? null;
  const imageSource = useCurrentSeriesSource();

  return (
    <main hidden={hidden} data-view="models" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none" aria-label="Models">
      <LeftPanel width={240} collapsed={nav.collapsed.models} label="Models navigation">
        <SideNav title="Models" items={NAV} value={panel} onChange={onOpenPanel} />
      </LeftPanel>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas">
        <div hidden={panel !== 'registry'} className="mx-auto max-w-[1200px] px-6 py-5">
          <PageHeader
            title="Task models"
            description="ONNX models you can run on a series in Radiology and compare in Benchmark. Each is checked for opset, inputs and outputs when added."
          />
          <ModelRegistry entries={entries} selected={selected} onSelect={setSelected} />
        </div>
        {/* Foundation models stay mounted so loaded models and results survive tab switches.
            Keyed by profile: a profile change starts both panels afresh (no file picks,
            answers or results of the previous profile). */}
        <div hidden={panel !== 'foundation'} className="mx-auto max-w-[1400px] px-6 py-5">
          <PageHeader
            title="Foundation models"
            description="Image encoders, JEPA world models and vision-language models, run on this device. Use them on the series open in Radiology or on a folder of images, and compare them on a labelled set."
          />
          <div className="grid gap-4 xl:grid-cols-2">
            <section aria-labelledby="fm-models" className="min-w-0 rounded-sm border border-line bg-panel">
              <h2 id="fm-models" className="border-b border-line px-3 py-2 text-title font-semibold text-fg">
                Models and runs
              </h2>
              <div className="p-3">
                <FoundationPanel key={foundationProfile ?? ''} imageSource={imageSource} />
              </div>
            </section>
            <section aria-labelledby="fm-bench" className="min-w-0 rounded-sm border border-line bg-panel">
              <h2 id="fm-bench" className="border-b border-line px-3 py-2 text-title font-semibold text-fg">
                Benchmark
              </h2>
              <div className="p-3">
                <FoundationBenchmarkPanel key={foundationProfile ?? ''} />
              </div>
            </section>
          </div>
        </div>
      </div>
      {panel === 'registry' && (
        <InspectorFrame label="Model card">
          {entry ? (
            <ModelCardDetails entry={entry} />
          ) : (
            <p className="px-3 py-3 text-body text-muted">Select a model to see its card.</p>
          )}
        </InspectorFrame>
      )}
    </main>
  );
}
