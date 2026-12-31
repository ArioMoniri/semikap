/**
 * The results gate's selectors (#258 P2; strict review T2; decision 1
 * acceptance 4-5): what the Product evaluation page may show for a study.
 *
 * - Before a plan is locked, only data-integrity facts are shown
 *   ({@link preLockChecklist} and the import's same-exams report). Result
 *   components are not rendered at all ({@link resultsVisible}); each of them
 *   carries `data-result`, so a test can check none is in the page.
 * - After the lock, results are shown only once they were opened, which
 *   records `results.opened` (`openResults` in study.ts). The engine refuses
 *   an unlocked study on its own (`lockedAnalysis` throws NotLockedError).
 * - {@link resultsView} orders the versions by decision 1's primacy rule and
 *   collects the red banners every result page shows.
 *
 * Pure module: no DOM, no storage.
 */
import { formWords } from './form-words';
import { validatePlan, type AnalysisPlan } from './plan';
import { NotLockedError, resultsOpened, versionStatus, type Study } from './study';

export type StudyPhase =
  /** The plan can still change freely. */
  | 'draft'
  /** Locked; results were not opened yet. */
  | 'locked'
  /** Locked, and results were opened at least once. */
  | 'results-open'
  /** Set aside: kept and listed, never deleted. */
  | 'set-aside';

export function studyPhase(study: Study): StudyPhase {
  if (study.tombstone) return 'set-aside';
  if (study.versions.length === 0) return 'draft';
  return resultsOpened(study) ? 'results-open' : 'locked';
}

/** May any result component render for this study? Only when it is locked and its results were opened. */
export function resultsVisible(study: Study | null | undefined): boolean {
  return !!study && study.versions.length > 0 && resultsOpened(study);
}

/** Results were asked for before they were opened. */
export class ResultsClosedError extends Error {
  constructor() {
    super('Open the results first: that records when they were first seen.');
    this.name = 'ResultsClosedError';
  }
}

export interface ResultsVersionView {
  version: number;
  label: string;
  /** Red banner text; null for a version made before results were seen. */
  banner: string | null;
  primary: boolean;
  /** Only the primary version's results may carry verdict text. */
  verdictAllowed: boolean;
  lockSha256: string;
  lockedAt: string;
  reason: string | null;
}

export interface ResultsView {
  /** Primary first, then the others by version number. */
  order: ResultsVersionView[];
  primaryVersion: number;
  /** Red banners every result page shows, in version order. */
  banners: string[];
}

/**
 * The versions in the order result pages show them. Throws
 * {@link NotLockedError} before the lock and {@link ResultsClosedError}
 * before the results were opened.
 */
export function resultsView(study: Study): ResultsView {
  if (study.versions.length === 0) throw new NotLockedError();
  if (!resultsOpened(study)) throw new ResultsClosedError();
  const views: ResultsVersionView[] = versionStatus(study).map((s, i) => {
    const v = study.versions[i]!;
    return {
      version: s.version,
      label: s.label,
      banner: s.banner,
      primary: s.primary,
      verdictAllowed: s.verdictAllowed,
      lockSha256: v.lockSha256,
      lockedAt: v.lockedAt,
      reason: v.reason,
    };
  });
  const primary = views.find((v) => v.primary)!;
  return {
    order: [primary, ...views.filter((v) => v !== primary)],
    primaryVersion: primary.version,
    banners: views.flatMap((v) => (v.banner ? [v.banner] : [])),
  };
}

/** The study the page opens: the newest that was neither set aside nor followed by another. */
export function currentStudy(studies: readonly Study[]): Study | null {
  const active = studies.filter((s) => !s.tombstone && !s.supersededBy);
  if (active.length === 0) return null;
  return active.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
}

const and = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * The sites the subgroup (when it is by the site column) or the site case mix
 * compares must be in the plan's Sites, which the results' scope line names
 * (UI test 2, finding 19): a plan listing site-a that compares site-a with
 * site-b would read "at site-a" over results from both. Only when Sites is
 * filled in; an empty list is asked for above.
 */
function siteProblems(plan: AnalysisPlan): string[] {
  const listed = plan.population.sites.map((s) => s.trim()).filter((s) => s !== '');
  if (listed.length === 0) return [];
  const has = (s: string) => listed.some((x) => x.normalize('NFC') === s.trim().normalize('NFC'));
  const out: string[] = [];
  const ask = (what: string, named: string[]) => {
    const missing = [...new Set(named.filter((s) => s.trim() !== '' && !has(s)))];
    if (missing.length > 0) out.push(`Sites lists ${and(listed)}, but ${what}. Add ${and(missing)} to Sites, or compare sites that are in the list.`);
  };
  const sg = plan.subgroup;
  const cm = plan.caseMix;
  if (sg && (sg.field.trim().toLowerCase() === 'site' || (cm !== null && sg.field === cm.siteField))) ask(`the subgroup compares ${sg.groupA} with ${sg.groupB}`, [sg.groupA, sg.groupB]);
  if (cm) {
    const parts = [...(cm.comparison ? [`compares ${cm.comparison.a} with ${cm.comparison.b}`] : []), ...(cm.standardSite ? [`standardises to ${cm.standardSite}`] : [])];
    if (parts.length > 0) ask(`the site case mix ${parts.join(' and ')}`, [...(cm.comparison ? [cm.comparison.a, cm.comparison.b] : []), ...(cm.standardSite ? [cm.standardSite] : [])]);
  }
  return out;
}

/**
 * What must be done before the draft can be locked, in words: the data
 * problems first, then each missing plan field. A problem with a field the
 * form shows is worded by its label and unit (`formWords`); problems the
 * editor has no words for are passed through as the schema states them. Empty when the
 * plan can be locked.
 */
export function preLockChecklist(input: { plan: AnalysisPlan; dataBlocking: readonly string[]; hasData: boolean }): string[] {
  const { plan } = input;
  const out: string[] = [];
  if (!input.hasData) out.push(plan.domain === 'pathology' ? 'Load the slide list, the reference and each product’s scores.' : 'Load the case list, the reference and each product’s outputs.');
  out.push(...input.dataBlocking);
  const covered = new Set<string>();
  const need = (ok: boolean, text: string, ...problems: RegExp[]) => {
    problems.forEach((p) => covered.add(p.source));
    if (!ok) out.push(text);
  };
  need(plan.title.trim() !== '', 'Give the plan a title.', /^title /);
  need(plan.intendedUse.trim() !== '', 'Describe the intended use.', /^intendedUse /);
  need(plan.population.description.trim() !== '', 'Describe the population.', /^population\.description /);
  need(plan.population.sites.some((s) => s.trim() !== '') && plan.population.sites.every((s) => s.trim() !== ''), 'List at least one site.', /^population\.sites/);
  plan.products.forEach((p, i) => need(p.name.trim() !== '', `Give product ${i + 1} a name.`, /^products\[\d+\]\.name /));
  plan.products.forEach((p) => need(p.version.trim() !== '', `Give the version of ${p.name}.`, /^products\[\d+\]\.version /));
  out.push(...siteProblems(plan));
  const withThreshold = new Set(plan.thresholds.map((t) => t.productId));
  const scored = new Set<string>();
  // The schema checks stop at the first field problems, so the cross-field
  // checks (thresholds) run on a copy with the text fields worded above filled in.
  const filled: AnalysisPlan = {
    ...plan,
    title: plan.title.trim() || 'x',
    intendedUse: plan.intendedUse.trim() || 'x',
    population: { ...plan.population, description: plan.population.description.trim() || 'x', sites: ['x'] },
    products: plan.products.map((p) => ({ ...p, name: p.name.trim() || `x${p.id}`, version: p.version.trim() || 'x' })),
  };
  const problems = validatePlan(filled);
  for (const m of problems) {
    const hit = /^thresholds: product "(.+)" needs a threshold$/.exec(m);
    if (hit) scored.add(hit[1]!);
  }
  for (const p of plan.products) {
    if (scored.has(p.id) && !withThreshold.has(p.id)) out.push(`Set the threshold for ${p.name}.`);
  }
  covered.add(/^thresholds: product ".+" needs a threshold$/.source);
  const words = [...covered].map((s) => new RegExp(s));
  // The rest by the form's label and unit where the form has the field (UI test 2, finding 4); as the validator states it otherwise.
  out.push(...formWords(plan, problems.filter((m) => !words.some((w) => w.test(m)))));
  return out;
}
