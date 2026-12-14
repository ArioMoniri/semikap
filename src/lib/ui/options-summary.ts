/**
 * Level 2 options (UX spec §5): settings with a sensible default collapse to
 * one row that states the current values, shows "Changed" when any differs
 * from its default, and offers Reset. Pure, so the summaries and the
 * remembered open state are unit-tested (tests/options-summary.test.ts);
 * `ui/OptionsSummary.tsx` renders them.
 */

import { DEFAULT_PROFILE_ID, profileScope, type KVStore } from '../workspace/profiles';

export interface OptionSetting {
  /** Name shown in the "Changed" tooltip. */
  label: string;
  value: string | number | boolean;
  defaultValue: string | number | boolean;
  /** The current value as a phrase for the summary line ('' leaves it out). */
  text: string;
}

export interface OptionsSummaryState {
  /** "Dice · all pairs · Holm correction". */
  summary: string;
  /** Labels of the settings that differ from their default. */
  changed: string[];
  isDefault: boolean;
}

export function summarizeOptions(settings: readonly OptionSetting[]): OptionsSummaryState {
  const changed = settings.filter((s) => !Object.is(s.value, s.defaultValue)).map((s) => s.label);
  return {
    summary: settings
      .map((s) => s.text)
      .filter((t) => t.length > 0)
      .join(' · '),
    changed,
    isDefault: changed.length === 0,
  };
}

// --- Call sites -------------------------------------------------------------

const ADJUST_TEXT: Record<string, string> = {
  holm: 'Holm correction',
  bh: 'Benjamini–Hochberg',
  none: 'no correction',
};

/** Leaderboard › Paired model comparison. */
export function pairedOptions(s: {
  metric: string;
  metricLabel: string;
  /** The task's own metric (Dice for segmentation, Brier for classification). */
  defaultMetric: string;
  mode: 'all-pairs' | 'vs-baseline';
  /** The baseline model's name, used in "each vs <name>". */
  baseline?: string;
  adjust: string;
  alpha: number;
  margin: number;
}): OptionSetting[] {
  return [
    { label: 'Metric', value: s.metric, defaultValue: s.defaultMetric, text: s.metricLabel },
    {
      label: 'Comparisons',
      value: s.mode,
      defaultValue: 'all-pairs',
      text: s.mode === 'all-pairs' ? 'all pairs' : `each vs ${s.baseline || 'baseline'}`,
    },
    {
      label: 'Multiplicity',
      value: s.adjust,
      defaultValue: 'holm',
      text: ADJUST_TEXT[s.adjust] ?? s.adjust,
    },
    { label: 'α', value: s.alpha, defaultValue: 0.05, text: `α ${s.alpha}` },
    {
      label: 'Margin',
      value: s.margin,
      defaultValue: 0,
      text: s.margin > 0 ? `margin ±${s.margin}` : 'equivalence off',
    },
  ];
}

/** Threshold list as written, normalised so "0.1,0.3" equals "0.1, 0.3". */
function normCenters(centers: string): string {
  return centers
    .split(/[,\s]+/)
    .filter((c) => c.length > 0)
    .join(', ');
}

/** Leaderboard › Decision-aware scoring: the threshold weighting ν. */
export function decisionOptions(s: {
  nuKind: 'uniform' | 'beta' | 'kernels';
  centers: string;
  width: number;
  betaA: number;
  betaB: number;
}): OptionSetting[] {
  const kernels = s.nuKind === 'kernels';
  const beta = s.nuKind === 'beta';
  const kindText = kernels
    ? `Around clinical thresholds ${normCenters(s.centers)}`
    : beta
      ? `Beta(${s.betaA}, ${s.betaB})`
      : 'Uniform (Brier / 2)';
  return [
    { label: 'Threshold weighting', value: s.nuKind, defaultValue: 'kernels', text: kindText },
    // Parameters of a weighting that is not in use are not changes.
    {
      label: 'Thresholds',
      value: kernels ? normCenters(s.centers) : '0.1, 0.3',
      defaultValue: '0.1, 0.3',
      text: '',
    },
    {
      label: 'Width (SD)',
      value: kernels ? s.width : 0.03,
      defaultValue: 0.03,
      text: kernels ? `SD ${s.width}` : '',
    },
  ];
}

/** Significance level alone (Leaderboard › scores-file tools, before any run is stored). */
export function alphaOptions(s: { alpha: number }): OptionSetting[] {
  const level = Number(((1 - s.alpha) * 100).toFixed(2));
  return [{ label: 'α', value: s.alpha, defaultValue: 0.05, text: `α ${s.alpha} (${level}% CI)` }];
}

/** Leaderboard › AUROC comparison. */
export function aurocOptions(s: { threshold: number }): OptionSetting[] {
  return [
    {
      label: 'McNemar threshold',
      value: s.threshold,
      defaultValue: 0.5,
      text: `McNemar at threshold ${s.threshold}`,
    },
  ];
}

/** Classification and detection › Detection. */
export function detectionOptions(s: { iou: number }): OptionSetting[] {
  return [
    {
      label: 'IoU match',
      value: s.iou,
      defaultValue: 0.3,
      text: `Match at IoU ≥ ${s.iou.toFixed(2)}`,
    },
  ];
}

// --- Remembered open state --------------------------------------------------

const BASE_KEY = 'tamias.options.v1';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* access can throw in sandboxed contexts */
  }
  return null;
}

/** One key per panel, inside the profile's own namespace (`profileScope`). */
export function optionsOpenKey(panel: string, profileId: string | null): string {
  return profileScope(profileId ?? DEFAULT_PROFILE_ID).key(`${BASE_KEY}.${panel}`);
}

/** Whether the panel's options were left open (closed by default). */
export function readOptionsOpen(
  panel: string,
  profileId: string | null,
  store: KVStore | null = defaultStore()
): boolean {
  try {
    return store?.getItem(optionsOpenKey(panel, profileId)) === 'open';
  } catch {
    return false;
  }
}

export function writeOptionsOpen(
  panel: string,
  profileId: string | null,
  open: boolean,
  store: KVStore | null = defaultStore()
): void {
  try {
    const key = optionsOpenKey(panel, profileId);
    if (open) store?.setItem(key, 'open');
    else store?.removeItem(key);
  } catch {
    /* storage full or blocked: the row still works for this session */
  }
}
