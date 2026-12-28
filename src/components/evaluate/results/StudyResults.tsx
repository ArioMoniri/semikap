/**
 * The results of a locked-plan study (#258 S3). Rendered only behind the
 * gate (`resultsVisible` in lib/plan/gate.ts): after the plan is locked and
 * its results were opened, which recorded `results.opened`.
 *
 * - The rows come from the import still on the page (checked against the
 *   locked data fingerprint), or, after a reload, from the same files loaded
 *   again ({@link ReloadFiles}); a file that differs is refused.
 * - Each version is opened through the store first (`openResults`, so
 *   `results.opened` is in the audit chain), then computed by the results
 *   engine (lib/results/engine.ts) from its own locked plan, in the results
 *   worker (lib/results/results-runner.ts), with a bar per bootstrap and
 *   Cancel. A cancelled run shows nothing of what it had computed; a reload
 *   ends the run with the page, and the page asks for the files again. Where
 *   no worker starts, the engine runs in the page, with a note.
 * - Versions are shown in decision 1's order: the primary version first, then
 *   each other version; one amended after results were seen has its red
 *   banner above its results, and no verdict.
 *
 * Every component in this folder carries `data-result`, so the e2e check
 * "no [data-result] before the lock" covers it (strict review T2; a unit
 * test fails when a component here forgets it).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ResultsView } from '../../../lib/plan/gate';
import { importFingerprint } from '../../../lib/plan/from-import';
import { ORDINAL_NOT_COMPUTED } from '../../../lib/plan/scoring';
import { BuildChangedError, headVersion, type Study, type StudyContext } from '../../../lib/plan/study';
import { pageVersion, type PageVersion } from '../../../lib/results/page';
import { fingerprintProblem, type LoadedRows } from '../../../lib/results/reload';
import { resultsJob, type ResultsProgress } from '../../../lib/results/results-job';
import { ResultsCancelled, runResults } from '../../../lib/results/results-runner';
import { studyStore } from '../../../lib/state/study-store';
import type { EvalUnit } from '../../../lib/study/eval-unit';
import type { StudyFileHash } from '../../../lib/study/import';
import { Button } from '../../ui/Button';
import { InlineMessage } from '../../ui/Panel';
import { ReloadFiles } from './ReloadFiles';
import { ReviewQueue } from './ReviewQueue';
import { VersionPending, VersionResults } from './VersionResults';

/** The import still on the page (radiology, the same visit as the lock). */
export interface LiveRows {
  files: StudyFileHash[];
  units: EvalUnit[];
}

/** Red banners for amendments made after results were seen. Every result page shows them. */
function AmendmentBanners({ banners }: { banners: readonly string[] }) {
  if (banners.length === 0) return null;
  return (
    <div className="space-y-1 rounded-sm border border-danger bg-danger/10 p-2" data-result="banners" data-testid="amendment-banners">
      {banners.map((b) => (
        <InlineMessage key={b} tone="danger" role="note">
          {b}
        </InlineMessage>
      ))}
    </div>
  );
}

type Computed = { page: PageVersion; digest: string };

/** "20 000": thousands set apart by a no-break space. */
const spaced = (n: number) => Math.round(n).toLocaleString('en').replace(/,/g, '\u00a0');

/** While the engine runs: how far the current bootstrap is, and Cancel. */
function Computing({ progress, onCancel }: { progress: ResultsProgress | null; onCancel(): void }) {
  return (
    <div className="space-y-1" data-result="progress" data-testid="results-progress">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-body-sm text-muted" role="status">
          Computing the results from the locked plan…
          {progress && progress.versions > 1 ? ` Version ${progress.version} of ${progress.versions}.` : ''}
        </p>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {progress ? (
        <>
          <progress className="h-1 w-full max-w-[320px] accent-accent" aria-label="Bootstrap progress" max={progress.total} value={progress.done} />
          <p className="text-body-sm text-muted" data-testid="results-bootstrap">
            Bootstrap {spaced(progress.done)} of {spaced(progress.total)} (interval {progress.interval})
          </p>
        </>
      ) : (
        <progress className="h-1 w-full max-w-[320px] accent-accent" aria-label="Bootstrap progress" />
      )}
    </div>
  );
}

/** The rows of the import still on the page, when its files are the locked files. */
function liveRows(study: Study, live: LiveRows | null): LoadedRows | null {
  const head = headVersion(study);
  if (!live || !head || head.plan.domain !== 'radiology') return null;
  try {
    return fingerprintProblem(head.data, importFingerprint(live.files, head.plan.products)) ? null : { units: live.units, slides: null };
  } catch {
    return null;
  }
}

/** The results area: banners first, then the primary version, then the others. */
export function StudyResults({
  study,
  view,
  profileId,
  ctx,
  live,
  onStudy,
}: {
  study: Study;
  view: ResultsView;
  profileId: string;
  ctx: StudyContext;
  live: LiveRows | null;
  onStudy(s: Study): void;
}) {
  const [loaded, setLoaded] = useState<LoadedRows | null>(null);
  const fromLive = useMemo(() => liveRows(study, live), [live, study.versions.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = loaded ?? fromLive;
  const [computed, setComputed] = useState<Computed[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [buildChanged, setBuildChanged] = useState<string | null>(null);
  const [accept, setAccept] = useState(false);
  const [progress, setProgress] = useState<ResultsProgress | null>(null);
  const [inPage, setInPage] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const cancelRun = useRef<() => void>(() => undefined);
  const onRows = useCallback((r: LoadedRows) => setLoaded(r), []);
  const order = view.order.map((v) => v.version).join(',');
  const primary = view.order.find((v) => v.primary) ?? null;

  // An ordinal scored endpoint (#288 E1): the files are checked against the lock, but nothing is computed yet (E3).
  // A continuous one is computed like a yes/no endpoint (E2).
  const ordinal = study.versions.some((v) => v.plan.scoring?.scale.kind === 'ordinal');

  useEffect(() => {
    if (!rows || ordinal) return;
    let alive = true;
    let stop: () => void = () => undefined;
    setError(null);
    setBuildChanged(null);
    setComputed(null);
    setProgress(null);
    setInPage(false);
    setCancelled(false);
    // Opened under this build before (with "Open results anyway" if it differs from the lock's).
    const accepted =
      accept || study.audit.some((r) => r.kind === 'results.opened' && r.data.appVersion === ctx.appVersion && r.data.statsVersion === ctx.statsVersion);
    let s = study;
    const recorded = () => {
      if (alive && s.audit.length !== study.audit.length) onStudy(s);
    };
    void (async () => {
      for (const v of view.order) {
        const opened = await studyStore().openResults(profileId, s.id, { ...ctx, version: v.version, acceptBuildChange: accepted });
        s = opened.study;
      }
      if (!alive) return;
      const job = resultsJob(s, rows, {
        appVersion: ctx.appVersion,
        statsVersion: ctx.statsVersion,
        versions: view.order.map((v) => v.version),
        acceptBuildChange: accepted,
      });
      const run = runResults(job, {
        onProgress: (p) => alive && setProgress(p),
        onInPage: () => alive && setInPage(true),
      });
      stop = run.cancel;
      cancelRun.current = run.cancel;
      const done = await run.result;
      if (!alive) return;
      setComputed(done.map((c, i) => ({ page: pageVersion(c.results, s.versions[view.order[i]!.version - 1]!.plan, view.order[i]!, s.versions.length), digest: c.digest })));
      recorded();
    })().catch((e: unknown) => {
      if (!alive) return;
      recorded();
      if (e instanceof ResultsCancelled) setCancelled(true);
      else if (e instanceof BuildChangedError) setBuildChanged(e.message);
      else setError((e as Error).message);
    });
    return () => {
      alive = false;
      stop();
    };
    // The study object changes when an opening is recorded; recompute only when its versions or the rows change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, order, study.versions.length, accept, attempt]);

  return (
    <div className="space-y-3" data-result="results" data-testid="study-results">
      <AmendmentBanners banners={view.banners} />
      {!rows && <ReloadFiles version={headVersion(study)!} profileId={profileId} onRows={onRows} />}
      {buildChanged && (
        <div className="space-y-1">
          <InlineMessage tone="warning">{buildChanged}</InlineMessage>
          <Button size="xs" onClick={() => setAccept(true)}>
            Open results anyway
          </Button>
        </div>
      )}
      {rows && ordinal && (
        <p className="text-body-sm text-muted" role="status" data-testid="scored-not-computed">
          Every file matches the locked study. {ORDINAL_NOT_COMPUTED}
        </p>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {rows && !ordinal && !computed && !error && !buildChanged && !cancelled && <Computing progress={progress} onCancel={() => cancelRun.current()} />}
      {inPage && (
        <p className="text-body-sm text-muted" data-testid="results-in-page">
          This browser could not start a background worker, so the results are computed in the page, which may pause while they are.
        </p>
      )}
      {cancelled && (
        <div className="flex flex-wrap items-center gap-3" data-testid="results-cancelled">
          <p className="text-body-sm text-muted" role="status">
            Stopped. No results are shown.
          </p>
          <Button size="xs" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Compute the results
          </Button>
        </div>
      )}
      {computed
        ? computed.map((c) => <VersionResults key={c.page.version} page={c.page} digest={c.digest} />)
        : view.order.map((v) => <VersionPending key={v.version} version={v.version} label={v.label} banner={v.banner} primary={v.primary} />)}
      {/* The review queue of the primary version (#258 Q1): a separate layer, below the locked results. */}
      {rows && computed && primary && <ReviewQueue study={study} version={primary.version} rows={rows} profileId={profileId} ctx={ctx} onStudy={onStudy} />}
    </div>
  );
}
