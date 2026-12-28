import type { ReactNode } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';
import { StatusItem } from './ui/StatusItem';
import { useNotices } from '../lib/ui/notice-store';
import { leaveWithoutAsking } from '../lib/state/unsaved-work';
import { useAtRisk } from '../lib/ui/use-at-risk';
import { OUT_OF_DATE, displayVersion, plainReleaseNotes, reloadLoss, updateReadyText, type AtRisk } from '../lib/ui/notices';
import { installDesktopUpdate } from '../lib/offline/app-updates';
import { progressPercent, showBanner, storeLater } from '../lib/ui/update-flow';

/** What "Reload now" (or "Restart") loses; nothing at all when nothing is open (N1). */
function ReloadLoss({ verb = 'Reloading' }: { verb?: AtRisk['verb'] }) {
  const text = reloadLoss({ ...useAtRisk(), verb });
  return text ? <p className="mt-1 text-muted">{text}</p> : null;
}

/** The web dialog's first sentence: "when you are done with this study" only when one is open. */
function ReadyText() {
  const risk = useAtRisk();
  return <p className="text-fg">{updateReadyText({ studyOpen: risk.studyOpen, slideWork: risk.slideWork ?? false })}</p>;
}

/**
 * The status bar's update item. Desktop: "Update available" as soon as a
 * newer signed version is found (nothing is downloaded until Install). Web:
 * "Update ready" once the new build is downloaded and waiting. It stays
 * until the update is applied; "Not now" only closes the dialog.
 */
export function UpdateItem() {
  const reload = useNotices((s) => s.reloadForUpdate);
  const outOfDate = useNotices((s) => s.outOfDate);
  const desktop = useNotices((s) => s.desktopUpdate);
  const install = useNotices((s) => s.updateInstall);

  if (desktop?.available) {
    const version = desktop.version ?? '';
    const shown = displayVersion(version);
    const notes = desktop.notes ? plainReleaseNotes(desktop.notes) : '';
    const installing = install.phase === 'downloading';
    return (
      <StatusItem
        id="update"
        label="Update available"
        status="running"
        help="A new version of TAMIAS can be installed"
        flashOnAppear
        say="Update available."
        title={shown ? `TAMIAS ${shown} is available` : 'A new version is available'}
        titleTooltip={shown !== version ? `TAMIAS ${version}` : undefined}
      >
        {(close) => (
          <>
            <ReloadLoss verb="Restarting" />
            {notes && (
              <details className="mt-2">
                <summary className="cursor-pointer select-none text-fg hover:underline">What changed</summary>
                <p className="mt-1 max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words text-muted">{notes}</p>
              </details>
            )}
            {install.phase === 'failed' && (
              <p role="alert" className="mt-2 text-danger">
                {install.message}
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <Button variant="primary" size="xs" onClick={() => void installDesktopUpdate()} disabled={installing}>
                {installing ? 'Installing' : 'Restart to update'}
              </Button>
              <Button size="xs" variant="ghost" onClick={close} disabled={installing}>
                Not now
              </Button>
            </div>
          </>
        )}
      </StatusItem>
    );
  }

  // Another tab let a new version take over, or a part of the app could not be loaded (M2).
  if (outOfDate) {
    return (
      <StatusItem
        id="update"
        label="Out of date"
        status="warning"
        help={OUT_OF_DATE}
        flashOnAppear
        say={OUT_OF_DATE}
        title="Out of date"
      >
        {(close) => (
          <>
            <p className="text-fg">{OUT_OF_DATE}</p>
            <ReloadLoss />
            <div className="mt-3 flex gap-2">
              <Button variant="primary" size="xs" onClick={() => {
                  // The dialog has said what a reload loses: the browser does not ask again.
                  leaveWithoutAsking();
                  window.location.reload();
                }}>
                Reload now
              </Button>
              <Button size="xs" variant="ghost" onClick={close}>
                Not now
              </Button>
            </div>
          </>
        )}
      </StatusItem>
    );
  }

  if (!reload) return null;
  return (
    <StatusItem
      id="update"
      label="Update ready"
      status="running"
      help="A new version of TAMIAS is ready"
      flashOnAppear
      say="Update ready."
      title="Update ready"
    >
      {(close) => (
        <>
          <ReadyText />
          <ReloadLoss />
          <div className="mt-3 flex gap-2">
            <Button variant="primary" size="xs" onClick={reload}>
              Reload now
            </Button>
            <Button size="xs" variant="ghost" onClick={close}>
              Not now
            </Button>
          </div>
        </>
      )}
    </StatusItem>
  );
}

/**
 * The update banner: one calm line above the status bar, in the frame's glass.
 * Desktop: "TAMIAS 0.22.0 is available" with What's new, Install and restart
 * and Later; "Later" puts off that version only, and a newer one brings the
 * banner back. Web: "A new version of the web app is ready" with Reload. When
 * restarting or reloading would close open work, the button opens the status
 * bar's dialog, which says what would close. The update page does not repeat it.
 */
export function UpdateBanner({ onOpenUpdates, onUpdatesPage }: { onOpenUpdates(): void; onUpdatesPage: boolean }) {
  const desktop = useNotices((s) => s.desktopUpdate);
  const later = useNotices((s) => s.updateLater);
  const install = useNotices((s) => s.updateInstall);
  const reload = useNotices((s) => s.reloadForUpdate);
  const webLater = useNotices((s) => s.webUpdateLater);
  const outOfDate = useNotices((s) => s.outOfDate);
  const risk = useAtRisk();
  if (onUpdatesPage) return null;

  const strip = (children: ReactNode) => (
    <div
      role="region"
      aria-label="Update"
      data-notice="update-banner"
      className="glass flex shrink-0 items-center gap-2 border-t border-line px-3 py-1 text-body-sm text-fg forced-colors:border-[color:CanvasText]"
    >
      <ArrowDownToLine aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
      {children}
    </div>
  );

  if (desktop?.available) {
    const version = desktop.version ?? '';
    const busy = install.phase === 'downloading';
    if (!busy && !showBanner(version, later)) return null;
    const name = `TAMIAS ${displayVersion(version)}`;
    const restart = () => {
      if (reloadLoss({ ...risk, verb: 'Restarting' })) useNotices.getState().openPopover('update');
      else void installDesktopUpdate();
    };
    const putOff = () => {
      storeLater(version);
      useNotices.setState({ updateLater: version, updateInstall: { phase: 'idle' } });
    };
    if (busy) {
      const pct = progressPercent(install.progress);
      return strip(
        <>
          <span className="min-w-0 flex-1 truncate">
            Downloading {name}
            {pct !== null && <span className="tabular-nums text-muted"> {pct}%</span>}
          </span>
          <Progress value={pct ?? undefined} aria-label="Download" className="w-32 shrink-0" />
          <Button size="xs" variant="ghost" onClick={onOpenUpdates}>
            Details
          </Button>
        </>
      );
    }
    return strip(
      <>
        <span className="min-w-0 flex-1 truncate">
          {install.phase === 'failed' ? <span className="text-danger">{install.message}</span> : `${name} is available`}
        </span>
        <Button size="xs" variant="ghost" onClick={onOpenUpdates}>
          What&apos;s new
        </Button>
        <Button size="xs" variant="primary" onClick={restart}>
          {install.phase === 'failed' ? 'Try again' : 'Install and restart'}
        </Button>
        <Button size="xs" variant="ghost" onClick={putOff}>
          Later
        </Button>
      </>
    );
  }

  if (!reload || webLater || outOfDate) return null;
  const doReload = () => {
    if (reloadLoss(risk)) useNotices.getState().openPopover('update');
    else reload();
  };
  return strip(
    <>
      <span className="min-w-0 flex-1 truncate">A new version of the web app is ready.</span>
      <Button size="xs" variant="primary" onClick={doReload}>
        Reload
      </Button>
      <Button size="xs" variant="ghost" onClick={() => useNotices.setState({ webUpdateLater: true })}>
        Later
      </Button>
    </>
  );
}
