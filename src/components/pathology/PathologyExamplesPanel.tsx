import { useId } from 'react';
import { ArrowRight, Loader2, Play } from 'lucide-react';
import { BUNDLED_SLIDE } from '../../lib/fs/bundled-examples';
import { ExternalLink } from '../ExternalLink';
import { Button } from '../ui/Button';
import { InlineMessage } from '../ui/Panel';
import { RunProgress } from './PathologyInferencePanel';
import { usePathologyRun } from './run-state';

/** Where the example is: not open, being read, open and ready to run, or run. */
export type ExampleState = 'closed' | 'opening' | 'ready' | 'done';

/** `data-reopen` of the row's one button: Home and the palette put focus on it. */
const EXAMPLE_FOCUS = 'pathology-example';

interface Props {
  state: ExampleState;
  onOpen(): void;
  onRun(): void;
  onShowResult(): void;
}

/**
 * The pathology example as one row: a real H&E section (colon, CPTAC-COAD
 * collection of the public archive IDC, CC BY 4.0) and a tissue-mask model,
 * both part of the app (lib/fs/bundled-examples.ts). The row has one button.
 * Before the slide is open it is "Open"; once it is, the row shows the next
 * step, "Run on whole slide", which is where focus goes; after a run it leads
 * to the result. Source and licence are always in the row.
 */
export function PathologyExamplesPanel({ state, onOpen, onRun, onShowResult }: Props) {
  const run = usePathologyRun();
  const opened = state === 'ready' || state === 'done';
  const nextId = useId();

  return (
    <div className="space-y-2 rounded-sm border border-line p-2 text-body-sm" data-testid="example-row">
      <div className="space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h4 className="font-medium text-fg">{BUNDLED_SLIDE.title}</h4>
          <span className="text-caption text-subtle" data-testid="example-size">
            {BUNDLED_SLIDE.size}
          </span>
        </div>
        <p className="text-muted">{BUNDLED_SLIDE.summary}</p>
        <p className="text-caption text-muted" data-testid="example-source">
          Source: {BUNDLED_SLIDE.source}. Licence: <LicenceLink />.
        </p>
        <details className="text-caption text-muted">
          <summary className="cursor-pointer select-none rounded-sm py-0.5 hover:text-fg">Credit</summary>
          <p className="break-words pt-1">{BUNDLED_SLIDE.attribution}</p>
          <p className="pt-1">
            {BUNDLED_SLIDE.dimensions}. A public research image with no patient details. Not for diagnosis.
          </p>
        </details>
      </div>

      {!opened && (
        <Button
          variant="primary"
          size="sm"
          onClick={onOpen}
          // Not disabled while it opens, so focus put here by Home or the palette stays.
          aria-busy={state === 'opening' || undefined}
          data-reopen={EXAMPLE_FOCUS}
          className="w-full"
        >
          {state === 'opening' ? <Loader2 aria-hidden className="animate-spin" /> : null}
          {state === 'opening' ? 'Opening…' : 'Open'}
        </Button>
      )}

      {state === 'ready' && (
        <section aria-labelledby={nextId} className="space-y-1.5 border-t border-line pt-2">
          <h5 id={nextId} className="text-caption font-medium tracking-[0.02em] text-muted">
            Next step
          </h5>
          <Button
            variant="primary"
            size="sm"
            onClick={onRun}
            disabled={run.active}
            data-reopen={EXAMPLE_FOCUS}
            className="w-full"
          >
            {run.active ? <Loader2 aria-hidden className="animate-spin" /> : <Play aria-hidden />}
            Run on whole slide
          </Button>
          {run.active ? (
            <RunProgress />
          ) : (
            <p className="text-caption text-muted">
              Marks everything darker than bare glass as tissue. A few seconds. Not a clinical model.
            </p>
          )}
          {run.error && !run.active ? <InlineMessage tone="danger">{run.error}</InlineMessage> : null}
        </section>
      )}

      {state === 'done' && (
        <section aria-label="Next step" className="space-y-1.5 border-t border-line pt-2">
          <p className="text-muted">The tissue mask is drawn on the slide in green.</p>
          <Button size="sm" onClick={onShowResult} data-reopen={EXAMPLE_FOCUS} className="w-full">
            Show the result <ArrowRight aria-hidden />
          </Button>
        </section>
      )}
    </div>
  );
}

/**
 * The example's licence name as a link to the licence text (CC BY 4.0 asks
 * for its text or address to go with the image). A plain navigation in a new
 * tab, or the default browser in the desktop app; nothing is fetched.
 */
export function LicenceLink() {
  return (
    <ExternalLink href={BUNDLED_SLIDE.licenseUrl} className="text-accent underline underline-offset-2 hover:text-fg">
      {BUNDLED_SLIDE.license}
    </ExternalLink>
  );
}
