/**
 * The "Scoring region" check of a scored endpoint on the results page
 * (#288 E6), as plain data: one plain line when every checked item is inside
 * the locked region, otherwise a table of the slides outside it, per reader
 * or product; a source with no positions says it is not checked. It is a
 * reported check: it says whether the results were computed as planned, or
 * which slides the plan's rule left out of a product's results.
 *
 * Pure module.
 */
import { outsideWords } from '../plan/scoring';
import { count } from '../ui/format';
import { fixed } from './format';
import type { RegionCheck } from './region-check';

export interface PageRegionRow {
  slideKey: string;
  items: string;
  inside: string;
  outside: string;
  distance: string;
  /** Left out of this product's results by the plan's rule. */
  excluded: boolean;
}

export interface PageRegionSource {
  name: string;
  /** `inside`: every item inside; `outside`: some slide breaks the rule; `within-rule`: items outside, within the rule; `not-checked`: no positions. */
  status: 'inside' | 'outside' | 'within-rule' | 'not-checked';
  line: string;
  /** The slides that break the rule; empty unless `status` is `outside`. */
  rows: PageRegionRow[];
}

export interface PageRegionCheck {
  heading: 'Scoring region';
  /** The region and the plan's rule, in a sentence or two. */
  rule: string;
  /** True when every source with positions is inside on every slide. */
  allInside: boolean;
  sources: PageRegionSource[];
}

const pct = (v: number) => `${fixed(v * 100, 1)}%`;
const items = (n: number) => count(n, 'item');

/** The region check of a version's scored results, worded for the page. */
export function regionPage(c: RegionCheck): PageRegionCheck {
  if (c.region === 'whole-slide') {
    return {
      heading: 'Scoring region',
      rule: 'The plan scores the whole slide, so there is no region to check scoring against.',
      allInside: false,
      sources: [],
    };
  }
  const rule = `The plan locks the annotated region “${c.label ?? ''}”. ${outsideWords({ source: 'annotated-region', label: c.label, annotationSha256: null, ...(c.ruleStated ? { outside: c.rule } : {}) })}`;
  const sources: PageRegionSource[] = c.sources.map((s) => {
    if (s.positions === 'none') return { name: s.name, status: 'not-checked', line: `${s.name}: no positions file was given, so where it scored is not checked.`, rows: [] };
    const total = s.slides.reduce((n, x) => n + x.items, 0);
    const out = s.slides.reduce((n, x) => n + x.outside, 0);
    if (out === 0) {
      return { name: s.name, status: 'inside', line: `${s.name}: every scored item is inside the region (${items(total)} on ${count(s.slides.length, 'slide')}).`, rows: [] };
    }
    const breaking = s.slides.filter((x) => x.breaksRule);
    if (breaking.length === 0) {
      return {
        name: s.name,
        status: 'within-rule',
        line: `${s.name}: ${out} of ${items(total)} lie outside the region, within the plan’s rule on every slide.`,
        rows: [],
      };
    }
    const excluded = new Set(s.excludedFromResults);
    const what =
      excluded.size > 0
        ? `by the plan’s rule ${excluded.size === 1 ? 'it is' : 'they are'} left out of ${s.name}’s results`
        : 'reported as a deviation; the results are computed as planned';
    return {
      name: s.name,
      status: 'outside',
      line: `${s.name}: ${count(breaking.length, 'slide')} of ${s.slides.length} ${breaking.length === 1 ? 'breaks' : 'break'} the rule (${out} of ${items(total)} outside the region); ${what}.`,
      rows: breaking.map((x) => ({
        slideKey: x.slideKey,
        items: String(x.items),
        inside: x.shareInside === null ? '—' : `${x.inside} (${pct(x.shareInside)})`,
        outside: String(x.outside),
        distance:
          x.region === 'none'
            ? 'No region drawn on this slide'
            : x.maxDistanceOutside === null
              ? '—'
              : `${fixed(x.maxDistanceOutside, x.distanceUnit === 'um' ? 1 : 0)} ${x.distanceUnit === 'um' ? 'µm' : 'px (no µm per pixel in the slide list)'}`,
        excluded: excluded.has(x.slideKey),
      })),
    };
  });
  const checked = sources.filter((s) => s.status !== 'not-checked');
  return { heading: 'Scoring region', rule, allInside: checked.length > 0 && checked.every((s) => s.status === 'inside'), sources };
}
