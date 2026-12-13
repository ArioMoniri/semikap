import type { ReactNode } from 'react';
import { PanelRight, Search } from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { convertLocalStudyAs } from '../../lib/ohif/session';
import { VIEW_TITLES, paletteShortcutLabel } from '../../lib/ui/commands';
import { isReviewMode, type ReviewMode, type View } from '../../lib/ui/workspace';
import { Button } from '../ui/Button';
import { Tag } from '../ui/Tag';
import { isExampleStudy } from '../../lib/fs/bundled-examples';
import { IS_MAC } from './useNav';
import { ThemeToggle } from '../ThemeToggle';
import { WorkspacePicker } from '../WorkspacePicker';
import { ReviewSwitch } from './ReviewSwitch';
import { cn } from '../../lib/ui/cn';


/** Study and series open in the viewer (centre of the top bar in Radiology). */
export function StudyContext() {
  const volume = useAppStore((s) => s.volume);
  const ready = useAppStore((s) => s.viewerReady);
  const unavailable = useAppStore((s) => s.viewerUnavailable);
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
            {isExampleStudy(volume) && <Tag className="ml-2 align-middle">Example</Tag>}
            {meta && (
              <span className="ml-2 text-body-sm text-muted tabular-nums">
                {meta.modality ? `${meta.modality} · ` : ''}
                {meta.dims.join(' × ')} · {meta.spacing.map((s) => s.toFixed(2)).join(' × ')} mm
              </span>
            )}
          </>
        ) : (
          <span className="text-muted">
            {ready ? 'No study open' : unavailable ? 'Viewer not available offline' : 'Starting viewer…'}
          </span>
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
 * 40px top bar: wordmark (a link to Home) and current view on the left (in
 * Review, a breadcrumb whose viewer name switches between Radiology and
 * Pathology), the open study in the centre (Radiology), search, Details,
 * profile and theme on the right. No version, badges or links here; those
 * live in the status bar and Settings.
 */
export function TopBar({
  view,
  onHome,
  onSearch,
  onReview,
  context,
  inspector,
}: {
  view: View;
  /** The wordmark goes Home. */
  onHome(): void;
  /** Opens the command palette. */
  onSearch(): void;
  /** Switches Review between its viewers (the breadcrumb menu). */
  onReview?(mode: ReviewMode): void;
  context?: ReactNode;
  inspector?: { open: boolean; toggle(): void } | undefined;
}) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-panel pl-4 pr-2">
      <div className="flex shrink-0 items-center gap-3">
        <button
          type="button"
          onClick={onHome}
          aria-label="TAMIAS Home"
          title="Home"
          className="-mx-1 rounded-sm px-1 text-body font-semibold tracking-[0.02em] text-fg transition-colors hover:text-accent motion-reduce:transition-none"
        >
          TAMIAS
        </button>
        <span aria-hidden="true" className="h-4 w-px bg-line" />
        {isReviewMode(view) && onReview ? (
          <ReviewSwitch mode={view} onSwitch={onReview} />
        ) : (
          <span className="text-body text-muted">{VIEW_TITLES[view]}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 justify-center">{context}</div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onSearch}
          aria-label="Search or run a command"
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
          aria-haspopup="dialog"
          title="Search or run a command"
          className="mr-1 inline-flex h-7 items-center gap-2 rounded-sm border border-line-control bg-raised pl-2 pr-1 text-body-sm text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          <Search aria-hidden="true" className="h-3.5 w-3.5" />
          Search
          <kbd className="rounded-sm border border-line px-1 font-sans text-caption text-subtle">
            {paletteShortcutLabel(IS_MAC)}
          </kbd>
        </button>
        {inspector && (
          <Button
            variant="ghost"
            size="icon"
            onClick={inspector.toggle}
            aria-pressed={inspector.open}
            aria-label={inspector.open ? 'Hide details' : 'Show details'}
            title={inspector.open ? 'Hide details' : 'Show details'}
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
