/**
 * The agreement map (#287 PV7): where a product and the reference agree on a
 * slide, and where they do not, under the study's locked match rule.
 *
 * - The matching is the study's own: the locked rule at the product's
 *   operating point (results/detection.ts `slideMatchInput`), run by the
 *   match worker (geometry/match-runner.ts), or for a plan that matches
 *   cells class by class, by the same cell matcher the results use. No new
 *   numbers: the map only colours the findings the matcher sorted.
 * - Three layers, each with its own colour, line and marker, so colour is
 *   never the only cue: Agree (a product finding matched to a reference
 *   finding), False alarm (a product finding that matched nothing), Missed
 *   (a reference finding nothing matched). Every two colours differ by
 *   ΔE ≥ 40 under deuteranopia and protanopia (Okabe–Ito hues).
 * - Findings the rule does not count (duplicates, below the operating point,
 *   absorbed by an ignored label, outside the region) are not drawn; the key
 *   says how many there are.
 */
import type { CaseOutcome } from '../geometry/match';
import { runMatch, type MatchRunOptions } from '../geometry/match-runner';
import type { Finding } from '../geometry/types';
import { matchCells } from '../results/cell-classes';
import type { SlideMatchInput } from '../results/detection';
import type { VectorStyle } from './osd-viewer';

export type AgreementKind = 'agree' | 'false-alarm' | 'missed';

export const AGREEMENT_LAYERS: readonly { kind: AgreementKind; name: string; note: string; style: VectorStyle }[] = [
  { kind: 'agree', name: 'Agree', note: 'Product finding matched to the reference', style: { color: '#009E73', lineDash: '', lineWidth: 2, marker: 'circle' } },
  { kind: 'false-alarm', name: 'False alarm', note: 'Product finding with no reference match', style: { color: '#E69F00', lineDash: '6,3', lineWidth: 2, marker: 'triangle' } },
  { kind: 'missed', name: 'Missed', note: 'Reference finding the product did not match', style: { color: '#56B4E9', lineDash: '2,3', lineWidth: 2, marker: 'square' } },
];

/** The viewer's layer key of each kind. */
export const agreementKey = (k: AgreementKind): string => `agreement-${k}`;

export interface AgreementMap {
  layers: Record<AgreementKind, Finding[]>;
  /** Findings the rule leaves out of the counts, by why. */
  notCounted: { duplicates: number; belowThreshold: number; ignored: number; outside: number };
}

type Ready = Extract<SlideMatchInput, { rule: unknown }>;

/** Match the slide's findings under the locked rule. */
export async function matchSlide(input: Ready, opts: MatchRunOptions = {}): Promise<CaseOutcome> {
  const { refs, preds, rule, cells } = input;
  if (cells && cells.matching !== 'class-blind') return matchCells('slide', refs, preds, rule, cells);
  const r = await runMatch({ cases: [{ caseId: 'slide', refs, preds }], rule, context: {} }, opts);
  return r.cases[0]!;
}

/** The findings of each kind, from the matcher's outcome. */
export function agreementMap(o: CaseOutcome, refs: readonly Finding[], preds: readonly Finding[]): AgreementMap {
  const ref = new Map(refs.map((f) => [f.id, f]));
  const pred = new Map(preds.map((f) => [f.id, f]));
  const pick = (ids: readonly string[], from: Map<string, Finding>) => ids.map((id) => from.get(id)).filter((f): f is Finding => !!f);
  return {
    layers: {
      agree: pick(
        o.tp.map((p) => p.pred),
        pred,
      ),
      'false-alarm': pick(o.fp, pred),
      missed: pick(o.fn, ref),
    },
    notCounted: {
      duplicates: o.duplicates.length,
      belowThreshold: o.belowThreshold.length,
      ignored: o.absorbed.length + o.ignoredRefs.length,
      outside: o.outside.refs.length + o.outside.preds.length,
    },
  };
}

/** "3 duplicates, 2 below the operating point": what is on the slide but not counted. */
export function notCountedText(n: AgreementMap['notCounted']): string {
  const parts: string[] = [];
  const add = (k: number, one: string, many: string) => k > 0 && parts.push(`${k} ${k === 1 ? one : many}`);
  add(n.duplicates, 'duplicate', 'duplicates');
  add(n.belowThreshold, 'below the operating point', 'below the operating point');
  add(n.ignored, 'with an ignored label', 'with an ignored label');
  add(n.outside, 'outside the region', 'outside the region');
  return parts.length ? `Not counted, as the plan says: ${parts.join(', ')}.` : '';
}
