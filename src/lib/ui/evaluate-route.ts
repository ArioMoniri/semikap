/**
 * Addresses inside Evaluate (UX spec §3.3, §3.7):
 *
 *   #/evaluate                      the comparisons list
 *   #/evaluate/new/<step>           New comparison, one of four steps
 *   #/evaluate/new/cases?source=…   a step with a starting choice
 *   #/evaluate/<id>/<tab>           one saved comparison, on one of its tabs
 *   #/evaluate/<id>                 the same comparison's Summary
 *
 * Pure, so the step, id and tab rules are unit-tested (tests/evaluate-route.test.ts).
 * The router in workspace.ts keeps the part after `new/` (or the id and tab)
 * as the Evaluate workspace's sub-path.
 */

export const SETUP_STEPS = ['type', 'cases', 'models', 'review'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** Each step's heading, as the setup's step list shows it. */
/** The Next button's words for the step it opens (never the step's id). */
export const SETUP_STEP_NEXT: Record<Exclude<SetupStep, 'type'>, string> = {
  cases: 'Next: choose the cases',
  models: 'Next: choose the models',
  review: 'Next: review and run',
};

export const SETUP_STEP_TITLES: Record<SetupStep, string> = {
  type: 'What are you comparing?',
  cases: 'Cases',
  models: 'Models',
  review: 'Review and run',
};

function isSetupStep(v: unknown): v is SetupStep {
  return typeof v === 'string' && (SETUP_STEPS as readonly string[]).includes(v);
}

/** 1-based position of a step ("Step 3 of 4"). */
export function stepNumber(step: SetupStep): number {
  return SETUP_STEPS.indexOf(step) + 1;
}

const ID = /^cmp-[a-z0-9]{8,32}$/;

/** A saved comparison's id, as it appears in `#/evaluate/<id>`. */
export function isComparisonId(v: unknown): v is string {
  return typeof v === 'string' && ID.test(v);
}

/** A saved comparison's tabs (UX spec §3.3), in the order the page shows them. */
export const COMPARISON_TABS = ['summary', 'cases', 'statistics', 'subgroups', 'report'] as const;
export type ComparisonTab = (typeof COMPARISON_TABS)[number];

export const COMPARISON_TAB_TITLES: Record<ComparisonTab, string> = {
  summary: 'Summary',
  cases: 'Cases',
  statistics: 'Statistics',
  subgroups: 'Subgroups',
  report: 'Report',
};

function isComparisonTab(v: unknown): v is ComparisonTab {
  return typeof v === 'string' && (COMPARISON_TABS as readonly string[]).includes(v);
}

export interface ComparisonRoute {
  id: string;
  tab: ComparisonTab;
}

/**
 * The comparison and tab in a sub-path (`cmp-…/cases`). A bare id, or a tab
 * that does not exist, is the Summary. Null when there is no comparison id.
 */
export function parseComparisonPath(sub: string | null | undefined): ComparisonRoute | null {
  const [id, tab] = (sub ?? '').split('?', 1)[0]!.split('/').filter(Boolean).map((p) => p.toLowerCase());
  if (!isComparisonId(id)) return null;
  return { id, tab: isComparisonTab(tab) ? tab : 'summary' };
}

/** The sub-path for a comparison's tab: `cmp-…/statistics`. */
export function comparisonPath(id: string, tab: ComparisonTab = 'summary'): string {
  return `${id}/${tab}`;
}

/** A new comparison id: `cmp-` and 16 random lower-case hex digits. */
export function newComparisonId(random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(8))): string {
  return `cmp-${Array.from(random(), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Query keys a setup address may carry, with the values each accepts. */
const QUERY: Record<string, readonly string[] | RegExp> = {
  source: ['images', 'import', 'dataset'],
  /** A Library dataset's id (`ds-<uuid>`): Library › Datasets › "Compare models on it". */
  dataset: /^ds-[a-z0-9-]{1,64}$/,
  kind: ['segmentation', 'classification', 'traces', 'agent-workups', 'foundation', 'readers'],
  example: ['segmentation', 'chest-ct'],
};

export interface SetupRoute {
  step: SetupStep;
  /** Known keys with accepted values only; anything else is dropped. */
  query: Record<string, string>;
}

/**
 * The step and starting choices in a setup sub-path: `models`,
 * `cases?source=import`. An unknown or missing step is the first one.
 */
/** One part of the query; a malformed escape (`%E0%A4%A`) is ignored rather than thrown. */
function decodePart(s: string | undefined): string {
  try {
    return decodeURIComponent(s ?? '').toLowerCase();
  } catch {
    return '';
  }
}

export function parseSetupPath(sub: string | null | undefined): SetupRoute {
  const [path = '', search = ''] = (sub ?? '').split('?', 2);
  const head = path.split('/').filter(Boolean)[0]?.toLowerCase();
  const query: Record<string, string> = {};
  for (const pair of search.split('&')) {
    const [k, v] = pair.split('=', 2).map(decodePart);
    const allowed = k && Object.hasOwn(QUERY, k) ? QUERY[k]! : null;
    if (v && allowed && (allowed instanceof RegExp ? allowed.test(v) : allowed.includes(v))) query[k!] = v;
  }
  return { step: isSetupStep(head) ? head : 'type', query };
}

/** The sub-path for a step, with optional starting choices (`cases?source=import`). */
export function setupPath(step: SetupStep, query: Record<string, string> = {}): string {
  const q = Object.entries(query)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return q ? `${step}?${q}` : step;
}
