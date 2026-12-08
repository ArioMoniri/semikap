import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../lib/state/store';
import { openLocalFiles } from '../../lib/ohif/session';
import type { PickedFile } from '../../lib/fs/filesystem';
import type { NavState, PanelId } from '../../lib/ui/workspace';
import { LocalFilePicker } from '../LocalFilePicker';
import { ExamplesPanel } from '../ExamplesPanel';
import { IdcBrowser } from '../IdcBrowser';
import { ModelPicker } from '../ModelPicker';
import { InferencePanel } from '../InferencePanel';
import { SamPanel } from '../SamPanel';
import { ExportPanel } from '../ExportPanel';
import { OhifViewer } from '../OhifViewer';
import { Segmented, Tabs, tabPanelProps } from '../ui/Tabs';
import { REOPEN_EVENT, panelNav, type ReopenPicker } from '../../lib/ui/commands';
import { LeftPanel } from './LeftPanel';
import { RadiologyInspector } from './Inspector';

const PANEL_TABS = panelNav('radiology').map(({ id, label }) => ({ id, label }));

type DataSource = 'local' | 'examples' | 'idc';

/**
 * Review › Radiology: the four steps (Open, Run, Segment, Export) in the left
 * panel, as in Pathology; OHIF in the centre; Details on the right (closed by
 * default so it does not stack with OHIF's own segmentation panel).
 */
export function RadiologyWorkspace({
  nav,
  hidden,
  width,
  onWidth,
  inspectorOpen,
  onOpenPanel,
  onResultReady,
}: {
  nav: NavState;
  hidden: boolean;
  width: number;
  onWidth(w: number): void;
  inspectorOpen: boolean;
  onOpenPanel(p: PanelId<'radiology'>): void;
  /** A model run finished (readies the Export panel without switching view). */
  onResultReady(): void;
}) {
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const setModel = useAppStore((s) => s.setModel);
  const result = useAppStore((s) => s.result);
  const pushError = useAppStore((s) => s.pushError);
  const [source, setSource] = useState<DataSource>('local');
  // A recent image opened again from Home or the palette is chosen from Local;
  // an example (and "Open an example study") from Examples; "Search the public
  // archive (IDC)" shows the IDC source.
  useEffect(() => {
    const onReopen = (e: Event) => {
      const picker = (e as CustomEvent<ReopenPicker>).detail;
      if (picker === 'radiology-data') setSource('local');
      else if (picker === 'radiology-examples') setSource('examples');
      else if (picker === 'radiology-idc') setSource('idc');
    };
    window.addEventListener(REOPEN_EVENT, onReopen);
    return () => window.removeEventListener(REOPEN_EVENT, onReopen);
  }, []);
  const panel = nav.panel.radiology ?? 'open';

  /** Open picked / dropped files (one volume or a DICOM series) in OHIF. */
  const openFiles = useCallback(
    async (files: PickedFile[]) => {
      try {
        const warnings = await openLocalFiles(files);
        for (const w of warnings) pushError(w, { kind: 'study' });
      } catch (e) {
        pushError(`Could not open the image: ${(e as Error).message}`, { kind: 'study' });
      }
    },
    [pushError]
  );

  // A finished run readies the Export panel, where the result can be saved.
  const lastResult = useRef(result);
  useEffect(() => {
    if (result && result !== lastResult.current) onResultReady();
    lastResult.current = result;
  }, [result, onResultReady]);

  return (
    <main hidden={hidden} data-view="radiology" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none" aria-label="Radiology">
      <LeftPanel width={width} onWidth={onWidth} collapsed={nav.collapsed.radiology} label="Radiology panel">
        <Tabs
          items={PANEL_TABS}
          value={panel}
          onChange={(id) => onOpenPanel(id)}
          label="Radiology steps"
          idBase="rad"
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div {...tabPanelProps('rad', 'open', panel === 'open')}>
            <div className="px-3 pt-3">
              <Segmented<DataSource>
                label="Data source"
                className="w-full [&>button]:flex-auto [&>button]:whitespace-nowrap"
                items={[
                  { id: 'local', label: 'Local' },
                  { id: 'examples', label: 'Examples' },
                  { id: 'idc', label: 'Public archive (IDC)' },
                ]}
                value={source}
                onChange={setSource}
              />
            </div>
            {source === 'local' && <LocalFilePicker onPicked={(f) => void openFiles(f)} current={volume} />}
            {source === 'examples' && <ExamplesPanel onOpenModel={() => onOpenPanel('run')} />}
            {source === 'idc' && <IdcBrowser />}
          </div>
          <div {...tabPanelProps('rad', 'run', panel === 'run')}>
            <InferencePanel onOpenData={() => onOpenPanel('open')} />
            <ModelPicker onLoaded={setModel} current={model} />
          </div>
          <div {...tabPanelProps('rad', 'segment', panel === 'segment')}>
            <SamPanel />
          </div>
          <div {...tabPanelProps('rad', 'export', panel === 'export')}>
            <ExportPanel />
          </div>
        </div>
      </LeftPanel>
      <OhifViewer
        onFilesDropped={(f) => void openFiles(f)}
        onOpenExamples={() => {
          setSource('examples');
          onOpenPanel('open');
        }}
        onSearchIdc={() => {
          setSource('idc');
          onOpenPanel('open');
        }}
      />
      {inspectorOpen && <RadiologyInspector />}
    </main>
  );
}
