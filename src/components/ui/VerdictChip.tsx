import { cn } from '../../lib/ui/cn';
import { CHIP_LABEL, RANK_CHIP_LABEL, type RankChip, type VerdictChip as Chip } from '../../lib/benchmark/verdict';

const DOT: Record<Chip, string> = {
  clear: 'bg-success',
  none: 'bg-subtle',
  equivalent: 'bg-accent',
  'too-few': 'bg-warning',
  'not-comparable': 'bg-warning',
};

const RANK_DOT: Record<RankChip, string> = {
  best: 'bg-success',
  'best-tied': 'bg-success',
  top: 'bg-subtle',
  similar: 'bg-subtle',
  worse: 'bg-warning',
  better: 'bg-success',
  'too-few': 'bg-subtle',
  'not-comparable': 'bg-subtle',
};

const TIP: Record<Chip, string> = {
  clear: 'The corrected test is clear, and the interval for the difference excludes 0.',
  none: 'The difference could be zero. This does not show the models are the same.',
  equivalent: 'The whole equivalence interval lies inside the margin you set.',
  'too-few': 'Fewer than 10 patients or paired cases, or no test could run.',
  'not-comparable': 'A model has no value on too many cases (for example an empty prediction).',
};

const RANK_TIP: Record<RankChip, string> = {
  best: 'Ranked first, clearly better than at least one other model, and no model is unjudged or better.',
  'best-tied': 'Shares rank 1 with no clear difference between them; clearly better than at least one other model.',
  top: 'Ranked first, but not shown better than every other: none is clearly worse, or some is unjudged or better.',
  similar: 'No clear difference from the top-ranked model after correction.',
  worse: 'Clearly worse than the top-ranked model after correction.',
  better: 'Clearly better than the top-ranked model on the cases the two share, after correction.',
  'too-few': 'Too few shared cases or patients with the top-ranked model to judge. Not ranked.',
  'not-comparable': 'A model has no value on too many of the shared cases.',
};

const CHIP =
  'inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border border-line bg-raised px-1.5 text-caption font-medium text-fg';

function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', className)} />;
}

/**
 * A verdict chip (spec §9.1 rule 3): a word, never colour alone; the dot only
 * repeats it. `muted` for a context measure that does not decide the verdict.
 */
export function VerdictChip({ chip, muted, className }: { chip: Chip; muted?: boolean; className?: string }) {
  return (
    <span
      className={cn(CHIP, muted && 'border-dashed bg-transparent font-normal text-muted', className)}
      title={TIP[chip]}
      data-chip={chip}
    >
      <Dot className={muted ? 'bg-subtle' : DOT[chip]} />
      {CHIP_LABEL[chip]}
    </span>
  );
}

/** A leaderboard row's chip against the top model; a dash when there is none. */
export function RankVerdictChip({ chip }: { chip: RankChip | null }) {
  if (!chip) return <span className="text-subtle">—</span>;
  return (
    <span className={CHIP} title={RANK_TIP[chip]} data-chip={chip}>
      <Dot className={RANK_DOT[chip]} />
      {RANK_CHIP_LABEL[chip]}
    </span>
  );
}
