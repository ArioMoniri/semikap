import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, PanelRight, Search } from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { selectVolume, useAppStoreLater } from '../../lib/state/use-app-store-later';
import { convertLocalStudyAs } from '../../lib/ohif/session';
import { ohifBridge } from '../../lib/ohif/instance';
import { VIEW_TITLES, paletteShortcutLabel } from '../../lib/ui/commands';
import { isReviewMode, type ReviewMode, type View } from '../../lib/ui/workspace';
import { Button } from '../ui/Button';
import { StatusDot, Tag } from '../ui/Tag';
import { isExampleStudy } from '../../lib/fs/bundled-examples';
import { IS_MAC } from './useNav';
import { ThemeToggle } from '../ThemeToggle';
import { WorkspacePicker } from '../WorkspacePicker';
import { ReviewSwitch } from './ReviewSwitch';
import { BrandMark } from './BrandMark';
import { cn } from '../../lib/ui/cn';


type VolumeMeta = NonNullable<ReturnType<typeof useAppStore.getState>['volume']>['meta'];

/** ["CT", "256 × 242 × 154", "0.80 × 0.80 × 1.00 mm"], or [] with no series open. */
function studyDetailParts(meta: VolumeMeta | undefined): string[] {
  if (!meta) return [];
  return [
    ...(meta.modality ? [meta.modality] : []),
    meta.dims.join(' × '),
    `${meta.spacing.map((s) => s.toFixed(2)).join(' × ')} mm`,
  ];
}

/** "CT · 256 × 242 × 154 · 0.80 × 0.80 × 1.00 mm", or '' with no series open. */
function studyDetails(meta: VolumeMeta | undefined): string {
  return studyDetailParts(meta).join(' · ');
}

/** Study and series open in the viewer (centre of the top bar in Radiology). */
export function StudyContext() {
  const volume = useAppStore((s) => s.volume);
  const ready = useAppStore((s) => s.viewerReady);
  const unavailable = useAppStore((s) => s.viewerUnavailable);
  const startFailed = useAppStore((s) => s.viewerStartFailed);
  const studyProgress = useAppStore((s) => s.studyProgress);
  const returnTo = useAppStore((s) => s.returnTo);
  const parts = studyDetailParts(volume?.meta);
  const details = parts.join(' · ');
  return (
    <div className="flex min-w-0 items-center gap-3">
      {returnTo && volume?.name === returnTo.study && (
        // In a narrow window only the arrow is shown; it keeps its name for screen readers and on hover.
        <a
          href={returnTo.href}
          aria-label={returnTo.label}
          title={returnTo.label}
          className="-mx-1 flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-sm px-1 text-body-sm text-accent underline-offset-2 hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{returnTo.label}</span>
        </a>
      )}
      {/*
        The file name comes first and is the last thing to be cut. The
        details sit on the same line while they fit whole; when they do not
        they wrap to a second, smaller line, still on screen (#270). A value
        with no room there goes whole (the spacing first), so a size is never
        cut mid-number. The title
        keeps the whole text for a mouse; the patient note beside it shows
        the study and its details too, by keyboard and touch.
      */}
      <div
        role="status"
        aria-label="Study"
        title={volume ? (details ? `${volume.name} · ${details}` : volume.name) : undefined}
        className="flex max-h-9 min-w-0 flex-wrap content-center items-baseline gap-x-2 overflow-hidden text-body leading-5"
      >
        {volume ? (
          <>
            <span data-study-name="" className="min-w-0 max-w-full truncate text-fg">
              {volume.name}
            </span>
            {isExampleStudy(volume) && <Tag className="shrink-0 self-center">Example</Tag>}
            {details && (
              // One piece per value: a piece that has no room goes whole to a line that is not shown.
              <span
                data-study-details=""
                className="flex max-h-4 max-w-full shrink-0 flex-wrap gap-x-1 overflow-hidden text-body-sm leading-4 text-muted tabular-nums"
              >
                {parts.map((p, i) => (
                  // The space is read out and copied; in the flex row it takes no room (the gap does).
                  <Fragment key={i}>
                    {i > 0 && ' '}
                    <span className="whitespace-nowrap">{i > 0 ? `· ${p}` : p}</span>
                  </Fragment>
                ))}
              </span>
            )}
          </>
        ) : (
          <span className="min-w-0 max-w-full truncate text-muted">
            {ready
              ? 'No study open'
              : unavailable
                ? 'Viewer not available offline'
                : startFailed
                  ? 'Viewer did not start'
                  : 'Starting viewer…'}
          </span>
        )}
      </div>
      {studyProgress && (
        <span role="status" aria-label="Opening" data-study-progress="" className="min-w-0 shrink truncate text-body-sm text-muted tabular-nums">
          {studyProgress}
        </span>
      )}
      {/*
        Words only on a wide bar; narrower it is the dot alone (the note in
        full in its title and name), so the study, patient text and Open-as
        selector keep their room.
      */}
      {volume?.orientationWarning && (
        <span
          role="note"
          aria-label={volume.orientationWarning}
          title={volume.orientationWarning}
          tabIndex={0}
          data-orientation-warning=""
          className="flex h-5 shrink-0 items-center rounded-sm px-0.5 text-body-sm text-fg outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <StatusDot status="warning">
            <span className="hidden whitespace-nowrap min-[1440px]:inline">Orientation not in file</span>
          </StatusDot>
        </span>
      )}
      <StudySource />
    </div>
  );
}

/**
 * The patient and study text and the Open-as choice, beside the study name.
 * They follow the study in a render after the one that names it, so opening
 * a study does not read the viewer's metadata and build these in that task
 * (#240).
 */
function StudySource() {
  const volume = useAppStoreLater(selectVolume);
  // The study open now: until `volume` follows it, nothing is shown, so a
  // new name never sits beside the patient or series text of the last one.
  const openNow = useAppStore((s) => s.volume?.displaySetInstanceUID ?? null);
  const pushError = useAppStore((s) => s.pushError);
  const meta = volume?.meta;
  // NIfTI / NRRD files carry no modality: the converter guesses CT or MR.
  const convertedAs = meta?.modality === 'CT' || meta?.modality === 'MR' ? meta.modality : null;
  // Patient ID, study and series description: on screen only (#154), read
  // from the viewer each time, never kept in the store, logs or files.
  const converted = volume?.origin === 'local' && volume.sourceFormat !== 'dicom';
  const text = useMemo(
    () => (volume ? ohifBridge.studyText(volume.displaySetInstanceUID, converted) : null),
    [volume, converted]
  );
  // The patient ID part is never cut; the study and series part gives way.
  const [patientPart, studyPart] = text
    ? converted
      ? ['Patient ID not in the file', 'Study and series not in the file']
      : [`Patient ${text.patientId}`, `Study ${text.studyDescription} · Series ${text.seriesDescription}`]
    : ['', ''];
  const patient = patientPart ? `${patientPart} · ${studyPart}` : '';
  // Open by a click or tap too, not only on hover or focus (#270): touch has neither.
  // 'auto': shown on hover or focus; 'open' and 'closed' are what a click, tap or key asked for.
  const [shown, setShown] = useState<'auto' | 'open' | 'closed'>('auto');
  const noteRef = useRef<HTMLDivElement>(null);
  useEffect(() => setShown('auto'), [openNow]);
  useEffect(() => {
    if (shown !== 'open') return;
    const away = (e: PointerEvent) => {
      if (!noteRef.current?.contains(e.target as Node)) setShown('auto');
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [shown]);
  // A click or tap opens it (hover may have shown it already); Enter or Space puts away what focus showed.
  const onClickToggle = () => setShown((v) => (v === 'open' ? 'closed' : 'open'));
  const onKeyToggle = () => setShown((v) => (v === 'closed' ? 'open' : 'closed'));
  if ((volume?.displaySetInstanceUID ?? null) !== openNow) return null;
  const series = volume ? [volume.name, studyDetails(volume.meta)].filter(Boolean).join(' · ') : '';
  return (
    <>
      {/*
        Gives way first when the bar is narrow, down to the patient ID,
        which stays whole. Hover, keyboard focus, a click or a tap shows the
        whole text: the patient and study, and the series with its size and
        spacing, which the bar may have had to drop.
      */}
      {patient && (
        <div
          ref={noteRef}
          role="note"
          aria-label="Patient and study"
          aria-description={patient}
          title={patient}
          tabIndex={0}
          data-study-patient=""
          onClick={onClickToggle}
          onBlur={() => setShown('auto')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onKeyToggle();
            } else if (e.key === 'Escape' && shown !== 'closed') {
              e.stopPropagation();
              setShown('closed');
            }
          }}
          className={cn(
            'group relative flex shrink-[10] cursor-default items-baseline overflow-visible whitespace-nowrap rounded-sm text-body-sm text-muted outline-none focus-visible:ring-1 focus-visible:ring-accent',
            // A converted file has no patient ID to keep whole: the note gives way before the file name,
            // down to a few words that stay on screen to tap or click from 1024 px up (#270).
            converted && 'min-w-0 lg:min-w-24'
          )}
        >
          <span data-patient-id="" className={converted ? 'min-w-0 truncate' : 'shrink-0'}>
            {patientPart}
          </span>
          <span className="min-w-0 truncate">&nbsp;· {studyPart}</span>
          <span
            data-study-popover=""
            aria-hidden
            className={cn(
              'pointer-events-none absolute left-0 top-full z-50 mt-1 w-max max-w-[min(36rem,90vw)] space-y-0.5 whitespace-normal rounded-sm border border-line bg-raised px-2 py-1 text-body-sm text-fg shadow-overlay',
              shown === 'open' ? 'block' : shown === 'closed' ? 'hidden' : 'hidden group-hover:block group-focus:block'
            )}
          >
            <span data-study-full="" className="block">
              {patient}
            </span>
            {series && (
              <span data-study-series="" className="block text-muted tabular-nums">
                {series}
              </span>
            )}
          </span>
        </div>
      )}
      {converted && convertedAs && (
        <label
          className="flex shrink-0 items-center gap-1.5 text-body-sm text-muted"
          title="NIfTI and NRRD files do not record the modality. Change it if the guess is wrong; the study is reopened."
        >
          <span className="hidden min-[1100px]:inline">Open as</span>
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
    </>
  );
}

/**
 * 40px top bar: wordmark (a link to Home) and current view on the left (in
 * Review, a breadcrumb whose viewer name switches between Radiology and
 * Pathology), the open study in the centre (Radiology), search, Details,
 * profile and theme on the right. No version, badges or links here; those
 * live in the status bar and Settings.
 */
// Memoised: the shell re-renders for its own state; the top bar's props rarely change (#240).
export const TopBar = memo(function TopBar({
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
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-panel pl-3 pr-2 sm:gap-3 sm:pl-4">
      <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={onHome}
          aria-label="TAMIAS Home"
          title="Home"
          className="-mx-1 flex items-center rounded-sm px-1 text-body font-semibold tracking-[0.02em] text-fg transition-colors hover:text-accent motion-reduce:transition-none sm:gap-2"
        >
          {/* From 640 px up: on a phone the 24 px it takes pushed the profile chip off screen. */}
          <BrandMark className="hidden h-4 w-4 shrink-0 text-accent sm:block" />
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
          className="mr-1 inline-flex h-7 items-center gap-2 rounded-sm border border-line-control bg-raised px-1.5 text-body-sm text-muted transition-colors hover:bg-hover hover:text-fg sm:pl-2 sm:pr-1"
        >
          <Search aria-hidden="true" className="h-3.5 w-3.5" />
          {/* A narrow window shows the magnifier only: the way back and the study name need the room. */}
          <span className="hidden sm:inline">Search</span>
          <kbd className="hidden rounded-sm border border-line px-1 font-sans text-caption text-subtle sm:inline">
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
});
