/**
 * Did scoring stay inside the locked scoring region? (#288 E6)
 *
 * For a scored pathology plan with an annotated region, each slide's scored
 * positions (one point per scored item: a cell, a point, the centre of an
 * outline or a tile) from the reference and from each product are checked
 * against that slide's region from the locked annotation file:
 * - per slide and per source: the items, how many are inside, the share
 *   inside, and the largest distance outside the region, in µm when the
 *   slide list gives the slide's µm per pixel, else in level-0 pixels;
 * - a slide breaks the plan when more items lie outside than the plan's
 *   rule allows (`scoring.region.outside`, by default none).
 *
 * Inside means at distance 0 from the region: a point on the boundary is
 * inside, a point in a hole is outside (at its distance from the hole's
 * edge), and a slide's region is the union of its polygons. Distances come
 * from the matcher's `pointPolygonDistance` (`geometry/match.ts`), the same
 * code that decides point-in-region matches.
 *
 * This is a reported check: it never drops anything on its own. Only when
 * the plan says `exclude-slide` does the scored engine leave a breaking slide
 * out of that product's results, and the check names it.
 *
 * A source with no positions file is listed as not checked, never as a pass.
 * Pure: no DOM, no storage, no network.
 */
import { pointPolygonDistance } from '../geometry/match';
import { byCodePoint } from '../plan/canonical';
import type { AnalysisPlan } from '../plan/plan';
import { DEFAULT_OUTSIDE, type RegionOutsideRule } from '../plan/scoring';
import type { EvalUnit } from '../study/eval-unit';

export interface RegionSlideCheck {
  /** The slide's pseudonymous key, as the slide list's pseudonyms give it. */
  slideKey: string;
  /** `drawn`: the region file draws a region on this slide; `none`: it does not, so every item is outside. */
  region: 'drawn' | 'none';
  items: number;
  inside: number;
  outside: number;
  /** inside / items; null with no items. */
  shareInside: number | null;
  /** The largest distance outside the region; null when nothing is outside, or the slide has no region. */
  maxDistanceOutside: number | null;
  /** The unit of the distance: µm with the slide's µm per pixel, else level-0 pixels. */
  distanceUnit: 'um' | 'px';
  /** More items outside than the plan's rule allows. */
  breaksRule: boolean;
}

export interface RegionSourceCheck {
  /** `reference`, or a plan product id. */
  source: 'reference' | { productId: string };
  name: string;
  /** `none`: no positions file was given, so this source is not checked. */
  positions: 'given' | 'none';
  /** One line per slide that has a region line (every slide of the study), in slide key order. */
  slides: RegionSlideCheck[];
  /** Slides that break the rule. */
  breaking: number;
  /** Slides left out of this product's results by the plan's `exclude-slide` rule (keys); empty otherwise. */
  excludedFromResults: string[];
}

export interface RegionCheck {
  region: 'whole-slide' | 'annotated-region';
  label: string | null;
  rule: RegionOutsideRule;
  /** False when the plan states no rule and the default is used. */
  ruleStated: boolean;
  /** Slides checked (every slide unit given). */
  slides: number;
  sources: RegionSourceCheck[];
}

function slideCheck(u: EvalUnit, points: readonly { x: number; y: number }[], rule: RegionOutsideRule): RegionSlideCheck {
  const reg = u.scoringRegion!;
  const mpp = reg.mpp;
  const sx = mpp ? mpp.x : 1;
  const sy = mpp ? mpp.y : 1;
  let inside = 0;
  let far = 0;
  for (const p of points) {
    let d = Infinity;
    for (const poly of reg.polygons) d = Math.min(d, pointPolygonDistance(p.x, p.y, poly.rings, sx, sy));
    if (d === 0) inside++;
    else if (Number.isFinite(d)) far = Math.max(far, d);
  }
  const items = points.length;
  const outside = items - inside;
  return {
    slideKey: u.unitId.normalize('NFC'),
    region: reg.polygons.length > 0 ? 'drawn' : 'none',
    items,
    inside,
    outside,
    shareInside: items === 0 ? null : inside / items,
    maxDistanceOutside: outside > 0 && reg.polygons.length > 0 ? far : null,
    distanceUnit: mpp ? 'um' : 'px',
    breaksRule: outside > rule.maxItems,
  };
}

/** The region check of a scored plan on its slide units. */
export function regionCheck(plan: AnalysisPlan, units: readonly EvalUnit[]): RegionCheck {
  const region = plan.scoring!.region;
  // `in`, not a read: a plan that states no rule has no `outside` key, and the strict plan view throws on a read of a key it lacks.
  const stated = 'outside' in region ? region.outside : undefined;
  const rule = stated ?? DEFAULT_OUTSIDE;
  const sorted = [...units].sort((a, b) => byCodePoint(a.unitId.normalize('NFC'), b.unitId.normalize('NFC')));
  const annotated = region.source === 'annotated-region';
  const sourceOf = (source: RegionSourceCheck['source'], name: string, pointsOf: (u: EvalUnit) => readonly { x: number; y: number }[] | undefined): RegionSourceCheck => {
    const given = sorted.some((u) => pointsOf(u) !== undefined);
    const slides = annotated && given ? sorted.filter((u) => u.scoringRegion).map((u) => slideCheck(u, pointsOf(u) ?? [], rule)) : [];
    const breaking = slides.filter((s) => s.breaksRule);
    return {
      source,
      name,
      positions: given ? 'given' : 'none',
      slides,
      breaking: breaking.length,
      excludedFromResults: source !== 'reference' && rule.handling === 'exclude-slide' ? breaking.map((s) => s.slideKey) : [],
    };
  };
  const reference = sorted.some((u) => u.scoredPositions?.reference !== undefined) ? [sourceOf('reference', 'Reference', (u) => u.scoredPositions?.reference)] : [];
  return {
    region: region.source,
    label: region.label,
    rule: { maxItems: rule.maxItems, handling: rule.handling },
    ruleStated: stated !== undefined,
    slides: sorted.length,
    sources: [...reference, ...plan.products.map((p) => sourceOf({ productId: p.id }, p.name, (u) => u.scoredPositions?.products[p.id]))],
  };
}
