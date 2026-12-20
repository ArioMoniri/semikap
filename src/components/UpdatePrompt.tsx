import { useState } from 'react';
import { Button } from './ui/Button';
import { StatusItem } from './ui/StatusItem';
import { useAppStore } from '../lib/state/store';
import { useNotices } from '../lib/ui/notice-store';
import { leaveWithoutAsking } from '../lib/state/unsaved-work';
import { ohifBridge } from '../lib/ohif/instance';
import { OUT_OF_DATE, displayVersion, plainReleaseNotes, reloadLoss, updateReadyText, type AtRisk } from '../lib/ui/notices';

/** What is open or under way now, read when the dialog is drawn (M3, N1). */
function useAtRisk(): AtRisk {
  const studyOpen = useAppStore((s) => s.volume !== null);
  const segmentations = useAppStore((s) => s.segmentations.length);
  const taskRunning = useAppStore((s) => s.progress.active);
  const slideWork = useNotices((s) => s.slideWork);
  return {
    studyOpen,
    segmentations,
    measurements: studyOpen ? ohifBridge.listMeasurements().length : 0,
    taskRunning,
    slideWork: slideWork?.() ?? false,
  };
}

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
 * "Update ready" in the status bar, when a new version is waiting. It stays
 * until the update is applied; "Not now" only closes the dialog.
 */
export function UpdateItem() {
  const reload = useNotices((s) => s.reloadForUpdate);
  const outOfDate = useNotices((s) => s.outOfDate);
  const desktop = useNotices((s) => s.desktopUpdate);
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);

  if (desktop?.available) {
    const version = desktop.version ?? '';
    const shown = displayVersion(version);
    const notes = desktop.notes ? plainReleaseNotes(desktop.notes) : '';
    const apply = async () => {
      if (!desktop.apply) return;
      setInstalling(true);
      setFailed(false);
      try {
        await desktop.apply();
      } catch (e) {
        console.error('[TAMIAS] Desktop update install failed:', e);
        setInstalling(false);
        setFailed(true);
      }
    };
    return (
      <StatusItem
        id="update"
        label="Update ready"
        status="running"
        help="A new version of TAMIAS can be installed"
        flashOnAppear
        say="Update ready."
        title={shown ? `TAMIAS ${shown} is ready to install` : 'A new version is ready to install'}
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
            {failed && (
              <p role="alert" className="mt-2 text-danger">
                The update could not be installed. Try again later.
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <Button variant="primary" size="xs" onClick={() => void apply()} disabled={installing}>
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
