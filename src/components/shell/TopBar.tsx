import type { ReactNode } from 'react';
import { PanelRight } from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { convertLocalStudyAs } from '../../lib/ohif/session';
import type { View } from '../../lib/ui/workspace';
import { Button } from '../ui/Button';
import { ThemeToggle } from '../ThemeToggle';
import { WorkspacePicker } from '../WorkspacePicker';
import { cn } from '../../lib/ui/cn';

const TITLES: Record<View, string> = {
  radiology: 'Radiology',
  pathology: 'Pathology',
  benchmark: 'Benchmark',
  models: 'Models',
  settings: 'Settings',
};

/** Study and series open in the viewer (centre of the top bar in Radiology). */
export function StudyContext() {
  const volume = useAppStore((s) => s.volume);
  const ready = useAppStore((s) => s.viewerReady);
  const pushError = useAppStore((s) => s.pushError);
  const meta = volume?.meta;
  // NIfTI / NRRD files carry no modality: the converter guesses CT or MR.
  const converted = volume?.origin === 'local' && volume.sourceFormat !== 'dicom';
  const convertedAs = meta?.modality === 'CT' || meta?.modality === 'MR' ? meta.modality : null;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div role="status" aria-label="Study" className="min-w-0 truncate text-body">
        {volume ? (
          <>
            <span className="text-fg">{volume.name}</span>
            {meta && (
              <span className="ml-2 text-body-sm text-muted tabular-nums">
                {meta.modality ? `${meta.modality} · ` : ''}
                {meta.dims.join(' × ')} · {meta.spacing.map((s) => s.toFixed(2)).join(' × ')} mm
              </span>
            )}
          </>
        ) : (
          <span className="text-muted">{ready ? 'No study open' : 'Starting viewer…'}</span>
        )}
      </div>
      {converted && convertedAs && (
        <label
          className="flex shrink-0 items-center gap-1.5 text-body-sm text-muted"
          title="NIfTI and NRRD files do not record the modality. Change it if the guess is wrong; the study is reopened."
        >
          Open as
          <select
            aria-label="Modality of the converted series"
            value={convertedAs}
            onChange={(e) => {
              convertLocalStudyAs(e.target.value as 'CT' | 'MR').catch((err: Error) => pushError(`Viewer: ${err.message}`, { kind: 'study' }));
            }}
            className="h-6 rounded-sm border border-line-control bg-raised px-1 text-body-sm text-fg"
          >
            <option value="CT">CT</option>
            <option value="MR">MR</option>
          </select>
        </label>
      )}
    </div>
  );
}

/**
 * 40px top bar: wordmark and current workspace on the left, the open study in
 * the centre (Radiology), profile and theme on the right. No version, badges
 * or links here; those live in the status bar and Settings.
 */
export function TopBar({
  view,
  context,
  inspector,
}: {
  view: View;
  context?: ReactNode;
  inspector?: { open: boolean; toggle(): void } | undefined;
}) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-panel pl-4 pr-2">
      <div className="flex shrink-0 items-center gap-3">
        <span className="text-body font-semibold tracking-[0.02em] text-fg">TAMIAS</span>
        <span aria-hidden="true" className="h-4 w-px bg-line" />
        <span className="text-body text-muted">{TITLES[view]}</span>
      </div>
      <div className="flex min-w-0 flex-1 justify-center">{context}</div>
      <div className="flex shrink-0 items-center gap-1">
        {inspector && (
          <Button
            variant="ghost"
            size="icon"
            onClick={inspector.toggle}
            aria-pressed={inspector.open}
            aria-label={inspector.open ? 'Hide inspector' : 'Show inspector'}
            title={inspector.open ? 'Hide inspector' : 'Show inspector'}
            className={cn(inspector.open && 'bg-accent-soft text-accent')}
          >
            <PanelRight />
          </Button>
        )}
        <ThemeToggle />
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
        <WorkspacePicker />
      </div>
    </header>
  );
}
