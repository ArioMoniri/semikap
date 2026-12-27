/**
 * The results of a locked-plan study (#258 P2). Rendered only behind the
 * gate (`resultsVisible` in lib/plan/gate.ts): after the plan is locked and
 * its results were opened, which recorded `results.opened`.
 *
 * Every component in this folder carries `data-result`, so the e2e check
 * "no [data-result] before the lock" covers it (strict review T2; a unit
 * test fails when a component here forgets it).
 *
 * The results engine (#258 S2) is not in this build: each version shows a
 * placeholder and no outcome number. S2 replaces {@link VersionResults}.
 */
import type { ResultsView, ResultsVersionView } from '../../../lib/plan/gate';
import { formatLocalMinute } from '../../../lib/ui/format';
import { InlineMessage } from '../../ui/Panel';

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

/** One version's results. Placeholder until the results engine (S2) lands. */
function VersionResults({ version }: { version: ResultsVersionView }) {
  return (
    <section
      className="space-y-1 rounded-sm border border-line bg-raised p-3"
      data-result="version"
      data-version={version.version}
      data-primary={version.primary ? 'true' : 'false'}
      aria-label={`Results of version ${version.version}`}
    >
      <h3 className="text-body font-medium text-fg">
        {version.label.startsWith('Version ') ? version.label : `Version ${version.version}: ${version.label}`}
      </h3>
      <p className="text-body-sm text-muted">
        Locked {formatLocalMinute(version.lockedAt)}. Lock hash <code className="break-all font-mono text-caption">{version.lockSha256.slice(0, 16)}</code>
      </p>
      <p className="text-body-sm text-muted">
        The results engine is not part of this build yet. Results for this version will appear here, computed from the
        locked plan only.
      </p>
    </section>
  );
}

/** The results area: banners first, then the primary version, then the others. */
export function StudyResults({ view }: { view: ResultsView }) {
  return (
    <div className="space-y-3" data-result="results" data-testid="study-results">
      <AmendmentBanners banners={view.banners} />
      {view.order.map((v) => (
        <VersionResults key={v.version} version={v} />
      ))}
    </div>
  );
}
