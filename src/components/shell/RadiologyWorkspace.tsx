import { useCallback, useEffect, useRef, useState } from 'react';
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
import { REOPEN_EVENT, panelNav, takeReopen, type ReopenPicker } from '../../lib/ui/commands';
import { cn } from '../../lib/ui/cn';
import { LeftPanel } from './LeftPanel';
import { RadiologyInspector } from './Inspector';

const PANEL_TABS = panelNav('radiology').map(({ id, label }) => ({ id, label }));

type DataSource = 'local' | 'examples' | 'idc';

const SOURCE_PICKERS = ['radiology-data', 'radiology-examples', 'radiology-idc'] as const;
const SOURCE_OF: Record<(typeof SOURCE_PICKERS)[number], DataSource> = {
  'radiology-data': 'local',
  'radiology-examples': 'examples',
  'radiology-idc': 'idc',
};
function sourceFor(picker: ReopenPicker | null): DataSource | null {
  return picker && Object.hasOwn(SOURCE_OF, picker) ? SOURCE_OF[picker as keyof typeof SOURCE_OF] : null;
}

/**
 * `inert` (React 18 has no prop for it) with `aria-hidden`: nothing inside
 * can be focused, clicked or read, and that reaches into the viewer's frame.
 */
const inertProps = (on: boolean): Record<string, unknown> => (on ? { inert: '', 'aria-hidden': true } : {});

/**
 * A hidden workspace keeps its place and size under the view on screen
 * (#139). OHIF measures its panels in px: hidden with `display: none` its
 * frame has no layout, the panel group measures 0 wide, and the layout it
 * computes from that (a 787 px left panel, a 9 px right one) stays after the
 * workspace is shown again. So the workspace is only made invisible, which
 * also takes it out of the tab order, hit testing and the accessibility
 * tree; `aria-hidden` says the same. (Not `inert` here: the modal layers
 * count on no element of the page being inert once they close.) The viewer's
 * own document is made inert, below. The panels' own content is not laid out (as before), only their
 * columns, so the viewer keeps exactly the width it has on screen.
 */
const HIDDEN_LAID_OUT = 'invisible pointer-events-none absolute inset-0 [&_aside>*]:hidden';

/**
 * Review › Radiology: the four steps (Open, Run, Segment, Export) in the left
 * panel, as in Pathology; OHIF in the centre; Details on the right (closed by
 * default so it does not stack with OHIF's own segmentation panel).
 *
 * In a narrow window (`drawer`) the side panel and Details open over the
 * viewer instead of beside it, with a scrim: a click on it, or Escape,
 * closes the one that is open. The viewer under the scrim is inert.
 */
export function RadiologyWorkspace({
  nav,
  hidden,
  width,
  onWidth,
  drawer,
  onClosePanel,
  inspectorOpen,
  onCloseDetails,
  onOpenPanel,
  onResultReady,
}: {
  nav: NavState;
  hidden: boolean;
  width: number;
  onWidth(w: number): void;
  /** The side panel and Details open over the viewer (lib/ui/review-layout.ts). */
  drawer: boolean;
  /** Close the side panel (the drawer's scrim and Escape). */
  onClosePanel(): void;
  inspectorOpen: boolean;
  onCloseDetails(): void;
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
  const [source, setSource] = useState<DataSource>(() => sourceFor(takeReopen(SOURCE_PICKERS)) ?? 'local');
  useEffect(() => {
    const onReopen = (e: Event) => {
      const s = sourceFor((e as CustomEvent<ReopenPicker>).detail);
      if (!s) return;
      takeReopen(SOURCE_PICKERS);
      setSource(s);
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

  const mainRef = useRef<HTMLElement>(null);
  const collapsed = nav.collapsed.radiology;
  // A drawer is open over the viewer.
  const over = drawer && !hidden && (!collapsed || inspectorOpen);
  const closeDrawer = useCallback(() => {
    if (inspectorOpen) onCloseDetails();
    else onClosePanel();
    // Focus was in the drawer or on the scrim: it goes to the workspace, not to the page body.
    mainRef.current?.focus({ preventScroll: true });
  }, [inspectorOpen, onCloseDetails, onClosePanel]);

  // Neither `visibility: hidden` nor `inert` on an ancestor reaches into a
  // frame's document: a script in the viewer could still take
  // focus (OHIF focuses its viewport after an open), and keys would then go
  // to a viewer nobody sees. So the viewer's own document is made inert too,
  // again on each load (a viewer restart replaces the document).
  const columnRef = useRef<HTMLDivElement>(null);
  const viewerInert = hidden || over;
  useEffect(() => {
    const column = columnRef.current;
    if (!column) return;
    const apply = () => {
      try {
        column.querySelector('iframe')?.contentDocument?.documentElement.toggleAttribute('inert', viewerInert);
      } catch {
        /* not our document (the browser's error page): nothing to focus in it */
      }
    };
    apply();
    // load does not bubble; catch it on the way down.
    column.addEventListener('load', apply, true);
    return () => column.removeEventListener('load', apply, true);
  }, [viewerInert]);

  return (
    <main
      ref={mainRef}
      data-view="radiology"
      data-layout={drawer ? 'drawer' : 'docked'}
      tabIndex={-1}
      className={cn('relative flex min-h-0 min-w-0 flex-1 outline-none', hidden && HIDDEN_LAID_OUT)}
      aria-label="Radiology"
      onKeyDown={(e) => {
        if (over && e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          closeDrawer();
        }
      }}
      {...(hidden ? { 'aria-hidden': true } : {})}
    >
      <LeftPanel
        width={width}
        // A drawer has one width: no resize handle.
        {...(drawer ? {} : { onWidth })}
        collapsed={collapsed}
        // Kept while collapsed: the shell can close this panel to make room, and reopening shows it as it was.
        keepMounted
        label="Radiology panel"
        {...(drawer ? { className: 'absolute inset-y-0 left-0 z-20 shadow-overlay' } : {})}
      >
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
            <RadiologyRun onOpenData={() => onOpenPanel('open')} />
          </div>
          <div {...tabPanelProps('rad', 'segment', panel === 'segment')}>
            <SamPanel />
          </div>
          <div {...tabPanelProps('rad', 'export', panel === 'export')}>
            <ExportPanel />
          </div>
        </div>
      </LeftPanel>
      <div ref={columnRef} className="relative flex min-h-0 min-w-0 flex-1" data-testid="viewer-column" {...inertProps(over)}>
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
      </div>
      {over && (
        // Not a control for assistive technology: Escape and the panel's own toggle do the same.
        <div aria-hidden="true" data-testid="drawer-scrim" onClick={closeDrawer} className="absolute inset-0 z-10 bg-canvas/60" />
      )}
      {inspectorOpen &&
        (drawer ? (
          <div className="absolute inset-y-0 right-0 z-20 flex shadow-overlay">
            <RadiologyInspector />
          </div>
        ) : (
          <RadiologyInspector />
        ))}
    </main>
  );
}
