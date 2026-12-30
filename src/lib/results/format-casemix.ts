/**
 * How the plan and the results page word the site case-mix standardisation
 * (#258 slice S5; evaluation review §2.4; strict review T10; medical review §4
 * and P6).
 *
 * The medical review's rules for the page: the crude and the standardised
 * values side by side; the stratum rows always shown, and first ("users read
 * the adjusted number as the number: lead with the stratum table"); a stratum
 * a site has none of is named as not estimable, never dropped; and a plain
 * statement that standardisation does not fix a product that fails in one
 * stratum. The Mantel-Haenszel risk difference is labelled as a cross-check
 * whose weights come from the data. There is no verdict: the plan sets no
 * target for the standardised values.
 *
 * Pure module: no DOM, no storage.
 */
import type { CaseMixPlan } from '../plan/plan';
import { count } from '../ui/format';
import type { BootstrapInterval, CaseMixAnalysis, CaseMixCell, CaseMixResults, CaseMixSite, ResultUnit } from './engine';
import { ciLevel, fixed, noSpread, type Shown } from './format';

const plural = (u: ResultUnit) => `${u}s`;
const fieldIs = (field: string, value: string) => `${field} = ${value}`;
const pct = (v: number) => `${fixed(v * 100, 1)}%`;
const points = (v: number) => `${fixed(v * 100, 1, true)} percentage points`;
const pointBounds = (lo: number, hi: number) => `${fixed(lo * 100, 1, true)} to ${fixed(hi * 100, 1, true)} percentage points`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "95 percent", for wording shown before the lock (where a percent sign would read as a result). */
const levelWords = (alpha: number) => ciLevel(alpha).replace('%', ' percent');

/** "the pooled case mix of all sites", or "the case mix of site = site-b". */
function standardWords(cm: Pick<CaseMixPlan, 'siteField' | 'standard' | 'standardSite'>): string {
  return cm.standard === 'site' && cm.standardSite !== null
    ? `the case mix of ${fieldIs(cm.siteField, cm.standardSite)}`
    : 'the pooled case mix of all sites';
}

const measureWord = (m: CaseMixPlan['metric']) => (m === 'sensitivity' ? 'sensitivity' : 'specificity');

/**
 * The plan in words, verbatim: the measure and the standard, the interval,
 * the comparison and cross-check, and how empty strata are treated. Shown in
 * the plan before the lock (no numbers from the data, no percent sign) and
 * printed with the results.
 */
export function caseMixPlanText(
  cm: CaseMixPlan,
  ctx: { product: string; alpha: number; unit: ResultUnit; resampled: 'patient' | 'unit' },
): string[] {
  const den = `reference-${cm.metric === 'sensitivity' ? 'positive' : 'negative'} ${plural(ctx.unit)}`;
  const who = ctx.resampled === 'patient' ? 'patient' : ctx.unit;
  const a = cm.comparison ? fieldIs(cm.siteField, cm.comparison.a) : '';
  const b = cm.comparison ? fieldIs(cm.siteField, cm.comparison.b) : '';
  return [
    `${capital(measureWord(cm.metric))} of ${ctx.product} at each value of ${cm.siteField}, standardised directly over ${cm.strata.join(' × ')} to ${standardWords(cm)} (counted in ${den}), with its crude value beside it.`,
    `Primary interval: two-sided ${levelWords(ctx.alpha)} ${who} bootstrap, ${who}s resampled within site and stratum (within site, or across sites, when one ${who} is in more than one; the result says which), the standard weights held fixed. The Wald (delta-method) interval is shown as secondary.`,
    cm.comparison
      ? `Compared: ${a} minus ${b}${cm.crossCheck === 'mantel-haenszel' ? ', with the Mantel-Haenszel risk difference (Sato variance) as a cross-check; its weights come from the data, so it is not the pre-specified analysis' : ''}.`
      : 'No two sites are compared.',
    'A stratum a site has none of is named, and that site’s standardised value is not estimable. Nothing is imputed or dropped.',
  ];
}

/** The section heading on the results page. */
export function caseMixHeading(s: CaseMixResults, product: string): string {
  return `Site case mix: ${measureWord(s.metric)} of ${product} by site, standardised to ${standardWords(s)}`;
}

/** The fixed caution line (medical review §4). */
export function caseMixCaution(s: CaseMixResults): string {
  return `Standardisation answers what each site’s ${measureWord(s.metric)} would be with the same case mix. It does not fix a product that fails in one stratum: read the stratum rows first.`;
}

function bootWords(b: BootstrapInterval, unit: ResultUnit, strata: 'site-and-stratum' | 'site' | 'none'): string {
  const who = b.resampled === 'patient' ? 'patient' : unit;
  const where = strata === 'site-and-stratum' ? 'resampled within site and stratum' : strata === 'site' ? 'resampled within site' : 'resampled across both sites';
  return `${who} bootstrap, ${where}, ${b.B} resamples`;
}

function bootShown(b: BootstrapInterval | null, unit: ResultUnit, strata: 'site-and-stratum' | 'site' | 'none', alpha: number, bounds: (lo: number, hi: number) => string): string {
  if (!b) return 'Bootstrap not run: the value is not estimable.';
  const words = bootWords(b, unit, strata);
  if (!b.estimable || b.low === null || b.high === null) return `${capital(words)}: not estimable. ${b.reason ?? ''}`.trim();
  return `${ciLevel(alpha)} CI ${bounds(b.low, b.high)} (${words}${noSpread(b)})`;
}

function cellShown(s: CaseMixResults, c: CaseMixCell, where: string, n: string, alpha: number): Shown {
  if (c.estimate === null || c.wilson.low === null || c.wilson.high === null) {
    return { value: 'Not estimable', interval: `Not estimable: no ${s.denominatorLabel} in ${where}.`, other: null, n, unit: s.unit };
  }
  return {
    value: pct(c.estimate),
    interval: `${ciLevel(alpha)} CI ${pct(c.wilson.low)} to ${pct(c.wilson.high)} (Wilson${c.wilson.note ? `, assumes independent ${plural(s.unit)}` : ''})`,
    other: null,
    n,
    unit: s.unit,
  };
}

/** One site's row for one stratum: the stratum table the page leads with. */
export function showCaseMixStratum(s: CaseMixResults, a: CaseMixAnalysis, site: CaseMixSite, k: number, alpha: number): Shown {
  const st = a.strata[k]!;
  const c = site.cells[k]!;
  const where = `${fieldIs(s.siteField, site.site)}, ${st.label}`;
  const n = `${c.denominator === 0 ? `0 ${s.denominatorLabel}` : `${c.numerator} of ${count(c.denominator, s.denominatorLabel.replace(/s$/, ''), s.denominatorLabel)}`} in ${where}; standard weight ${pct(st.weight)}`;
  return cellShown(s, c, where, n, alpha);
}

/** One site's crude measure. */
export function showCaseMixCrude(s: CaseMixResults, site: CaseMixSite, alpha: number): Shown {
  const name = fieldIs(s.siteField, site.site);
  const n = `${site.crude.numerator} of ${count(site.crude.denominator, s.denominatorLabel.replace(/s$/, ''), s.denominatorLabel)} at ${name}, from ${count(site.clusters, 'patient')}`;
  return cellShown(s, site.crude, name, n, alpha);
}

/** One site's standardised measure: the bootstrap first (the plan's interval), the Wald interval beside it. */
export function showCaseMixStandardised(s: CaseMixResults, a: CaseMixAnalysis, site: CaseMixSite, alpha: number): Shown {
  const st = site.standardised!;
  const name = fieldIs(s.siteField, site.site);
  const n = `${count(site.crude.denominator, s.denominatorLabel.replace(/s$/, ''), s.denominatorLabel)} at ${name} in ${count(a.strata.length, 'stratum', 'strata')}, from ${count(site.clusters, 'patient')}`;
  if (st.estimate === null) return { value: 'Not estimable', interval: st.reason ?? 'Not estimable.', other: null, n, unit: s.unit };
  const w = st.wald;
  return {
    value: pct(st.estimate),
    interval: bootShown(st.bootstrap, s.unit, st.bootstrapStrata, alpha, (lo, hi) => `${pct(lo)} to ${pct(hi)}`),
    other: w.low === null || w.high === null ? null : `${ciLevel(alpha)} CI ${pct(w.low)} to ${pct(w.high)} (Wald, delta method)`,
    n,
    unit: s.unit,
  };
}

/** The difference of two sites' standardised measures. */
export function showCaseMixDifference(s: CaseMixResults, a: CaseMixAnalysis, alpha: number): Shown {
  const d = a.difference!;
  const sa = a.sites.find((x) => x.site === d.a.normalize('NFC'))!;
  const sb = a.sites.find((x) => x.site === d.b.normalize('NFC'))!;
  const n = `${sa.crude.denominator} and ${sb.crude.denominator} ${s.denominatorLabel} at ${fieldIs(s.siteField, d.a)} and ${fieldIs(s.siteField, d.b)}, from ${count(d.bootstrap?.clusters ?? sa.clusters + sb.clusters, 'patient')}`;
  if (d.estimate === null) return { value: 'Not estimable', interval: d.reason ?? 'Not estimable.', other: null, n, unit: s.unit };
  const w = d.wald;
  return {
    value: points(d.estimate),
    interval: bootShown(d.bootstrap, s.unit, d.bootstrapStrata, alpha, pointBounds),
    other: w.low === null || w.high === null ? null : `${ciLevel(alpha)} CI ${pointBounds(w.low, w.high)} (Wald, delta method)`,
    n,
    unit: s.unit,
  };
}

/** The Mantel-Haenszel cross-check of the comparison. */
export function showCaseMixMantelHaenszel(s: CaseMixResults, a: CaseMixAnalysis, alpha: number): Shown {
  const d = a.difference!;
  const m = a.mantelHaenszel!;
  const sa = a.sites.find((x) => x.site === d.a.normalize('NFC'))!;
  const sb = a.sites.find((x) => x.site === d.b.normalize('NFC'))!;
  const n = `${sa.crude.denominator} and ${sb.crude.denominator} ${s.denominatorLabel} at ${fieldIs(s.siteField, d.a)} and ${fieldIs(s.siteField, d.b)}, over ${count(m.strataUsed.length, 'stratum', 'strata')}`;
  if (m.estimate === null || m.low === null || m.high === null) return { value: 'Not estimable', interval: m.reason ?? 'Not estimable.', other: null, n, unit: s.unit };
  return {
    value: points(m.estimate),
    interval: `${ciLevel(alpha)} CI ${pointBounds(m.low, m.high)} (Mantel-Haenszel, Sato variance; weights from the data, not pre-specified)`,
    other: null,
    n,
    unit: s.unit,
  };
}

/** What is left out, not estimable or adds nothing, named: never dropped silently. */
export function caseMixNotes(s: CaseMixResults, a: CaseMixAnalysis): string[] {
  const out: string[] = [];
  const one = s.denominatorLabel.replace(/s$/, '');
  if (a.leftOut > 0) {
    const fields = [s.siteField, ...s.strata];
    const list = fields.length === 2 ? `${fields[0]} or ${fields[1]}` : `${fields.slice(0, -1).join(', ')} or ${fields[fields.length - 1]}`;
    out.push(`${count(a.leftOut, one, s.denominatorLabel)} without a ${list} value left out.`);
  }
  if (a.reason) out.push(a.reason);
  for (const st of a.strata)
    if (st.weight === 0 && a.standardTotal > 0) out.push(`${st.label} is not in the standard case mix (weight 0), so it adds nothing to the standardised values.`);
  for (const site of a.sites) {
    const e = site.standardised?.emptyStrata ?? [];
    if (e.length === 0) continue;
    const weights = e.map((label) => pct(a.strata.find((x) => x.label === label)!.weight));
    out.push(`${fieldIs(s.siteField, site.site)}: not estimable, no ${s.denominatorLabel} in ${e.map((l, i) => `${l} (weight ${weights[i]})`).join(' or ')}.`);
  }
  for (const site of a.sites) {
    if (site.standardised?.estimate === null || !site.standardised) continue;
    const edge = a.strata.filter((st, k) => st.weight > 0 && (site.cells[k]!.estimate === 0 || site.cells[k]!.estimate === 1)).map((st) => st.label);
    if (edge.length > 0)
      out.push(`${fieldIs(s.siteField, site.site)}: ${measureWord(s.metric)} is 0% or 100% in ${edge.join(', ')}, so ${edge.length === 1 ? 'that stratum adds' : 'those strata add'} no Wald variance; the bootstrap interval is the primary one.`);
  }
  const m = a.mantelHaenszel;
  if (m && m.oneSidedStrata.length > 0)
    out.push(`Mantel-Haenszel: ${m.oneSidedStrata.join(', ')} ${m.oneSidedStrata.length === 1 ? 'has' : 'have'} ${s.denominatorLabel} from one of the two sites only, so ${m.oneSidedStrata.length === 1 ? 'it adds' : 'they add'} nothing to the cross-check.`);
  return out;
}
