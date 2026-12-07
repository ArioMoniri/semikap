import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { detectBackend } from '../lib/diagnostics/gpu';
import { appendAudit } from '../lib/fs/audit';
import type { PanelId, View } from '../lib/ui/workspace';
import { PathologyShell } from './pathology/PathologyShell';
import { BenchmarkWorkspace } from './BenchmarkWorkspace';
import { ModelsWorkspace } from './ModelsWorkspace';
import { SettingsPage } from './SettingsPage';
import { Rail } from './shell/Rail';
import { RadiologyWorkspace } from './shell/RadiologyWorkspace';
import { StatusBar } from './shell/StatusBar';
import { StudyContext, TopBar } from './shell/TopBar';
import { useNav } from './shell/useNav';
import { usePanelWidth } from './shell/usePanelWidth';
import { Toaster } from './ui/Toast';

/**
 * The application shell (spec 3.2): top bar, workspace rail, one workspace
 * at a time, status bar. Radiology stays mounted while hidden so the OHIF
 * viewer keeps its study and segmentations; the other workspaces mount on
 * first visit and then stay, so their state survives switching.
 */
export function AppShell() {
  const setBackend = useAppStore((s) => s.setBackend);
  const pushError = useAppStore((s) => s.pushError);
  const { nav, select, exitSettings, openPanel } = useNav();
  const [width, setWidth] = usePanelWidth();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [visited, setVisited] = useState<Set<View>>(() => new Set([nav.view]));

  useEffect(() => {
    setVisited((v) => (v.has(nav.view) ? v : new Set(v).add(nav.view)));
  }, [nav.view]);

  useEffect(() => {
    detectBackend()
      .then((b) => {
        setBackend(b);
        void appendAudit({
          kind: 'app-start',
          message: `Booted on ${b.provider.toUpperCase()}${b.adapter ? ` (${b.adapter.vendor})` : ''}`,
          details: { provider: b.provider, isolated: b.crossOriginIsolated },
        });
      })
      .catch((e: Error) => pushError(`Could not detect the compute backend: ${e.message}`));
  }, [setBackend, pushError]);

  const openRadiology = useCallback((p: PanelId<'radiology'>) => openPanel('radiology', p), [openPanel]);
  const openBenchmark = useCallback((p: PanelId<'benchmark'>) => openPanel('benchmark', p), [openPanel]);
  const openModels = useCallback((p: PanelId<'models'>) => openPanel('models', p), [openPanel]);
  const togglePathologyPanel = useCallback(() => select('pathology'), [select]);

  const view = nav.view;
  const shown = (v: View) => view === v || visited.has(v);

  return (
    <div className="flex h-full w-full flex-col bg-canvas text-fg">
      <TopBar
        view={view}
        context={view === 'radiology' ? <StudyContext /> : undefined}
        inspector={view === 'radiology' ? { open: inspectorOpen, toggle: () => setInspectorOpen((o) => !o) } : undefined}
      />
      <div className="flex min-h-0 flex-1">
        <Rail nav={nav} onSelect={select} />
        <div className="flex min-h-0 min-w-0 flex-1">
          <RadiologyWorkspace
            nav={nav}
            hidden={view !== 'radiology'}
            width={width}
            onWidth={setWidth}
            inspectorOpen={inspectorOpen}
            onOpenPanel={openRadiology}
          />
          {shown('pathology') && (
            <div hidden={view !== 'pathology'} className="flex min-h-0 min-w-0 flex-1">
              <PathologyShell
                sidebarWidth={width}
                sidebarCollapsed={nav.collapsed.pathology}
                onToggleSidebar={togglePathologyPanel}
              />
            </div>
          )}
          {shown('benchmark') && (
            <BenchmarkWorkspace
              nav={nav}
              hidden={view !== 'benchmark'}
              width={width}
              onWidth={setWidth}
              onOpenPanel={openBenchmark}
            />
          )}
          {shown('models') && (
            <ModelsWorkspace nav={nav} hidden={view !== 'models'} width={width} onWidth={setWidth} onOpenPanel={openModels} />
          )}
          {view === 'settings' && <SettingsPage onExit={exitSettings} />}
        </div>
      </div>
      <StatusBar />
      <Toaster />
    </div>
  );
}
