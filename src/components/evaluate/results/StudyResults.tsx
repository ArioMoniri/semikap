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
 *   engine (lib/results/engine.ts) from its own locked plan.
 * - Versions are shown in decision 1's order: the primary version first, then
 *   each other version; one amended after results were seen has its red
 *   banner above its results, and no verdict.
 *
 * Every component in this folder carries `data-result`, so the e2e check
 * "no [data-result] before the lock" covers it (strict review T2; a unit
 * test fails when a component here forgets it).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ResultsView } from '../../../lib/plan/gate';
import { importFingerprint } from '../../../lib/plan/from-import';
import { BuildChangedError, headVersion, type Study, type StudyContext } from '../../../lib/plan/study';
import { computeResults, resultsDigest } from '../../../lib/results/engine';
import { pageVersion, type PageVersion } from '../../../lib/results/page';
import { fingerprintProblem, type LoadedRows } from '../../../lib/results/reload';
import { studyStore } from '../../../lib/state/study-store';
import type { EvalUnit } from '../../../lib/study/eval-unit';
import type { StudyFileHash } from '../../../lib/study/import';
import { Button } from '../../ui/Button';
import { InlineMessage } from '../../ui/Panel';
import { ReloadFiles } from './ReloadFiles';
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
  const onRows = useCallback((r: LoadedRows) => setLoaded(r), []);
  const order = view.order.map((v) => v.version).join(',');

  useEffect(() => {
    if (!rows) return;
    let alive = true;
    setError(null);
    setBuildChanged(null);
    setComputed(null);
    // Opened under this build before (with "Open results anyway" if it differs from the lock's).
    const accepted =
      accept || study.audit.some((r) => r.kind === 'results.opened' && r.data.appVersion === ctx.appVersion && r.data.statsVersion === ctx.statsVersion);
    void (async () => {
      // Let the page say "Computing" before the bootstraps run.
      await new Promise((r) => setTimeout(r, 0));
      let s = study;
      const out: Computed[] = [];
      for (const v of view.order) {
        const opened = await studyStore().openResults(profileId, s.id, { ...ctx, version: v.version, acceptBuildChange: accepted });
        s = opened.study;
        const results = computeResults(opened.analysis, rows.units, { acceptBuildChange: accepted, slides: rows.slides ?? undefined });
        const plan = s.versions[v.version - 1]!.plan;
        out.push({ page: pageVersion(results, plan, v, s.versions.length), digest: await resultsDigest(results) });
      }
      if (!alive) return;
      setComputed(out);
      if (s.audit.length !== study.audit.length) onStudy(s);
    })().catch((e: unknown) => {
      if (!alive) return;
      if (e instanceof BuildChangedError) setBuildChanged(e.message);
      else setError((e as Error).message);
    });
    return () => {
      alive = false;
    };
    // The study object changes when an opening is recorded; recompute only when its versions or the rows change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, order, study.versions.length, accept]);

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
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {rows && !computed && !error && !buildChanged && <p className="text-body-sm text-muted">Computing the results from the locked plan…</p>}
      {computed
        ? computed.map((c) => <VersionResults key={c.page.version} page={c.page} digest={c.digest} />)
        : view.order.map((v) => <VersionPending key={v.version} version={v.version} label={v.label} banner={v.banner} primary={v.primary} />)}
    </div>
  );
}
