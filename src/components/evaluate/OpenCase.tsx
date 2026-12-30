import { useMemo, useState } from 'react';
import { caseMasksFor } from '../../lib/benchmark/case-masks';
import { openCaseInReview } from '../../lib/benchmark/open-case';
import { casePairing } from '../../lib/eval/compare-records';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { useAppStore } from '../../lib/state/store';
import { cn } from '../../lib/ui/cn';
import { toast } from '../ui/Toast';

const LINK = 'text-accent underline-offset-2 hover:underline';

/** Why a case cannot be opened, in a few words for the table and a sentence for its title. */
const NOT_KEPT = {
  short: 'Not kept',
  long: 'The image and masks of a run on images are kept until the page is reloaded. Run the comparison on the images again to open this case.',
};
const SCORES_ONLY = {
  short: 'Scores only',
  long: 'These scores were imported from a table: the app has no image or masks for this case.',
};

/** True for a record a run on this computer made ("Run on images", lib/benchmark/batch-pair.ts), not an imported score. */
const ranHere = (r: BenchmarkRecord) => r.datasetName.startsWith('batch (') && !!r.runtime && r.runtime.provider !== 'imported';

/**
 * "Open in Review" for one case of a comparison: opens the case's image with
 * both models' masks (two colours, named by model) when this session ran the
 * models on it, and says plainly why not otherwise (#155).
 */
export function OpenCase({ records, caseId, variant = 'table' }: { records: readonly BenchmarkRecord[]; caseId: string; variant?: 'table' | 'details' }) {
  const pushError = useAppStore((s) => s.pushError);
  const [opening, setOpening] = useState(false);
  const mine = useMemo(() => {
    const keyOf = casePairing([...records]);
    return records.filter((r) => keyOf(r, r.case.caseId) === caseId);
  }, [records, caseId]);
  const kept = caseMasksFor(mine.map((r) => r.id));
  if (!kept) {
    const why = mine.some(ranHere) ? NOT_KEPT : SCORES_ONLY;
    return variant === 'table' ? (
      <span className="text-caption text-muted" title={why.long}>
        {why.short}
        <span className="sr-only">: {why.long}</span>
      </span>
    ) : (
      <p className="text-caption text-muted">{why.long}</p>
    );
  }
  const open = async () => {
    setOpening(true);
    try {
      const opened = await openCaseInReview(kept, { href: location.hash, label: 'Back to comparison' });
      if (!opened) toast('The case was not opened. The study that was open is kept.');
    } catch (e) {
      pushError(`The case could not be opened: ${(e as Error).message}`);
    } finally {
      setOpening(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={cn(LINK, 'whitespace-nowrap text-left')}
        aria-label={`Open ${caseId} in Review with both masks`}
        title="Opens the image in Review with each model's mask in its own colour."
        disabled={opening}
        onClick={() => void open()}
      >
        {opening ? 'Opening…' : 'Open in Review'}
      </button>
      {variant === 'details' && <p className="text-caption text-muted">The image with each model&apos;s mask in its own colour, named by model.</p>}
    </>
  );
}
