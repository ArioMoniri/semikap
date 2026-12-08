import { cn } from '../../lib/ui/cn';
import { CHIP_LABEL, RANK_CHIP_LABEL, type RankChip, type VerdictChip as Chip } from '../../lib/benchmark/verdict';

const DOT: Record<Chip, string> = {
  clear: 'bg-success',
  none: 'bg-subtle',
  equivalent: 'bg-accent',
  'too-few': 'bg-warning',
};

const RANK_DOT: Record<RankChip, string> = {
  best: 'bg-success',
  similar: 'bg-subtle',
  worse: 'bg-warning',
  'too-few': 'bg-subtle',
};

const TIP: Record<Chip, string> = {
  clear: 'The interval for the difference excludes 0 and the corrected test agrees.',
  none: 'The difference could be zero. This does not show the models are the same.',
  equivalent: 'The whole interval lies inside the equivalence margin you set.',
  'too-few': 'Fewer than 10 paired cases, or no interval could be computed.',
};

const RANK_TIP: Record<RankChip, string> = {
  best: 'Ranked first on this measure.',
  similar: 'No clear difference from the best model after correction.',
  worse: 'Clearly worse than the best model after correction.',
  'too-few': 'Too few shared cases with the best model to judge.',
};

const CHIP =
  'inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border border-line bg-raised px-1.5 text-caption font-medium text-fg';

function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', className)} />;
}

/** A verdict chip (spec §9.1 rule 3): a word, never colour alone; the dot only repeats it. */
export function VerdictChip({ chip, className }: { chip: Chip; className?: string }) {
  return (
    <span className={cn(CHIP, className)} title={TIP[chip]} data-chip={chip}>
      <Dot className={DOT[chip]} />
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
