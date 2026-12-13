import { useCallback, useEffect, useRef } from 'react';
import { useAppStore } from '../../lib/state/store';
import { openLocalFiles } from '../../lib/ohif/session';
import type { PickedFile } from '../../lib/fs/filesystem';
import type { NavState, PanelId } from '../../lib/ui/workspace';
import { LocalFilePicker } from '../LocalFilePicker';
import { ExamplesPanel } from '../ExamplesPanel';
import { IdcBrowser } from '../IdcBrowser';
import { RadiologyRun } from '../library/RadiologyRun';
import { SamPanel } from '../SamPanel';
import { ExportPanel } from '../ExportPanel';
import { OhifViewer } from '../OhifViewer';
import { Segmented, Tabs, tabPanelProps } from '../ui/Tabs';
import {
  REOPEN_EVENT,
  exampleOfPicker,
  examplePicker,
  panelNav,
  pendingReopenPicker,
  requestReopen,
  takeReopen,
  type ReopenPicker,
} from '../../lib/ui/commands';
import { SHIPPED_EXAMPLE } from '../../lib/fs/shipped-example';
import type { OpenSource } from '../../lib/ui/open-source';
import { useOpenSource } from './useOpenSource';
import { LeftPanel } from './LeftPanel';
import { RadiologyInspector } from './Inspector';

const PANEL_TABS = panelNav('radiology').map(({ id, label }) => ({ id, label }));

type DataSource = OpenSource;

const SOURCE_PICKERS = ['radiology-data', 'radiology-examples', 'radiology-idc'] as const;
const SOURCE_OF: Record<(typeof SOURCE_PICKERS)[number], DataSource> = {
  'radiology-data': 'local',
  'radiology-examples': 'examples',
  'radiology-idc': 'idc',
};
function sourceFor(picker: ReopenPicker | null): DataSource | null {
  // One example asked for by name: Examples shows it; the list itself takes the request and opens it.
  if (exampleOfPicker(picker) !== null) return 'examples';
  return picker && Object.hasOwn(SOURCE_OF, picker) ? SOURCE_OF[picker as keyof typeof SOURCE_OF] : null;
}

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
  const result = useAppStore((s) => s.result);
  const pushError = useAppStore((s) => s.pushError);
  // A recent image opened again from Home or the palette is chosen from Local;
  // an example (and "Open an example study") from Examples; "Search the public
  // archive (IDC)" and `#/radiology/idc` show the IDC source. On a first visit
  // the request came before this mounted, so it is taken here.
  // Otherwise the source used last comes back (kept for the profile).
  const [source, setSource] = useOpenSource(() => sourceFor(takeReopen(SOURCE_PICKERS) ?? pendingReopenPicker()));
  useEffect(() => {
    const onReopen = (e: Event) => {
      const s = sourceFor((e as CustomEvent<ReopenPicker>).detail);
      if (!s) return;
      takeReopen(SOURCE_PICKERS);
      setSource(s);
    };
    window.addEventListener(REOPEN_EVENT, onReopen);
    return () => window.removeEventListener(REOPEN_EVENT, onReopen);
  }, [setSource]);
  const panel = nav.panel.radiology ?? 'open';
  /** Open › Examples, with focus on the list. */
  const showExamples = useCallback(() => {
    requestReopen('radiology-examples');
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[data-reopen="radiology-examples"]')?.focus({ preventScroll: true })
      )
    );
  }, []);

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
            {source === 'examples' && <ExamplesPanel onOpenPanel={onOpenPanel} />}
            {source === 'idc' && <IdcBrowser />}
          </div>
          <div {...tabPanelProps('rad', 'run', panel === 'run')}>
            <RadiologyRun onOpenData={() => onOpenPanel('open')} />
          </div>
          <div {...tabPanelProps('rad', 'segment', panel === 'segment')}>
            <SamPanel />
          </div>
          <div {...tabPanelProps('rad', 'export', panel === 'export')}>
            <ExportPanel
              onOpenAnotherExample={() => {
                onOpenPanel('open');
                showExamples();
              }}
            />
          </div>
        </div>
      </LeftPanel>
      <OhifViewer
        onFilesDropped={(f) => void openFiles(f)}
        onOpenExample={() => {
          onOpenPanel('open');
          requestReopen(examplePicker(SHIPPED_EXAMPLE.id));
        }}
        onMoreExamples={() => {
          onOpenPanel('open');
          showExamples();
        }}
        examplesListShown={panel === 'open' && source === 'examples' && !nav.collapsed.radiology}
      />
      {inspectorOpen && <RadiologyInspector />}
    </main>
  );
}
