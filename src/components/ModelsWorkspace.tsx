import { useState } from 'react';
import { useFoundationStore } from '../lib/foundation/store';
import { useCurrentSeriesSource } from '../lib/ohif/use-current-series';
import { useRegistry } from '../lib/registry/useRegistry';
import type { NavState, PanelId } from '../lib/ui/workspace';
import { FoundationPanel } from './FoundationPanel';
import { FoundationBenchmarkPanel } from './FoundationBenchmarkPanel';
import { ModelCardDetails, ModelRegistry } from './ModelRegistry';
import { InspectorFrame } from './shell/Inspector';
import { panelNav } from '../lib/ui/commands';
import { LeftPanel } from './shell/LeftPanel';
import { SideNav } from './shell/SideNav';
import { PageHeader } from './ui/Panel';

/** Page titles and hints come from the command registry, so the palette names them alike. */
const NAV = panelNav('library');

/**
 * Library workspace (was Models): the task-model registry (with the selected model's card in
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
  onOpenPanel(p: PanelId<'library'>): void;
}) {
  const panel = nav.panel.library ?? 'registry';
  const foundationProfile = useFoundationStore((s) => s.profileId);
  const entries = useRegistry();
  const [selected, setSelected] = useState<string | null>(null);
  const entry = entries.find((e) => e.hash === selected) ?? null;
  const imageSource = useCurrentSeriesSource();

  return (
    <main hidden={hidden} data-view="library" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none" aria-label="Library">
      <LeftPanel width={240} collapsed={nav.collapsed.library} label="Library navigation">
        <SideNav title="Library" items={NAV} value={panel} onChange={onOpenPanel} />
      </LeftPanel>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas">
        <div hidden={panel !== 'registry'} className="mx-auto max-w-[1200px] px-6 py-5">
          <PageHeader
            title="Task models"
            description="ONNX models to run in Radiology and compare in Evaluate. Each is checked when added."
          />
          <ModelRegistry entries={entries} selected={selected} onSelect={setSelected} />
        </div>
        {/* Foundation models stay mounted so loaded models and results survive tab switches.
            Keyed by profile: a profile change starts both panels afresh (no file picks,
            answers or results of the previous profile). */}
        <div hidden={panel !== 'foundation'} className="mx-auto max-w-[1400px] px-6 py-5">
          <PageHeader
            title="Foundation models"
            description="Encoders, world models and vision-language models that run on this device, on a series or a folder."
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
        <InspectorFrame label="Details">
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
