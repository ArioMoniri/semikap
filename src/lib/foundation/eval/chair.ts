/**
 * CHAIR: Caption Hallucination Assessment with Image Relevance (Rohrbach et al., "Object
 * Hallucination in Image Captioning", EMNLP 2018).
 *
 * For each generated caption, the objects it mentions are found with a vocabulary
 * (synonyms and plurals mapped to canonical objects, ./vocabulary.ts) and compared with
 * the image's ground-truth objects. A mention of an object that is not in the image is a
 * hallucination.
 *
 *   CHAIR_i = |hallucinated mentions| / |object mentions|      (over all captions)
 *   CHAIR_s = |captions with at least one hallucination| / |captions|
 *
 * As in the reference implementation, every mention counts (a caption naming "cat"
 * twice has two mentions); `unique: true` counts each object once per caption. Lower is
 * better for both. Coverage (recall) is also reported: ground-truth objects the caption
 * mentions over ground-truth objects in the vocabulary.
 *
 * Per image, CHAIR_i is undefined (NaN) for a caption that mentions no object, and
 * CHAIR_s is 0 or 1. These per-image values feed the paired tests.
 *
 * An item may carry an object list instead of (or with) a caption, e.g. the labels of a
 * detector such as Florence-2's `<OD>` task; each label is matched like caption text.
 */

import type { ObjectMatcher } from './vocabulary';

export interface ChairItem {
  itemId: string;
  /** Generated caption. */
  caption?: string;
  /** Generated object labels (detector output). */
  objects?: readonly string[];
  /** Ground-truth object names for the image (any synonym or plural is accepted). */
  groundTruth: readonly string[];
}

export interface ChairOptions {
  /** Count each object once per caption (default false: every mention counts). */
  unique?: boolean;
  /** Ignore negated mentions ("no effusion"). Default: the vocabulary's `negation` setting. */
  skipNegated?: boolean;
}

export interface ChairImageResult {
  itemId: string;
  /** Canonical objects mentioned, one entry per counted mention. */
  mentioned: string[];
  hallucinated: string[];
  /** Negated mentions that were not counted. */
  negated: string[];
  /** Ground-truth names that are not in the vocabulary (cannot be matched). */
  unknownGroundTruth: string[];
  /** Object labels that are not in the vocabulary (ignored). */
  unmatched: string[];
  /** hallucinated / mentioned; NaN when nothing was mentioned. */
  chairI: number;
  /** 1 when the caption hallucinates at least one object. */
  chairS: number;
  /** Ground-truth objects (in the vocabulary) mentioned / all of them; NaN when there are none. */
  recall: number;
}

export interface ChairResult {
  chairI: number;
  chairS: number;
  recall: number;
  mentions: number;
  hallucinations: number;
  images: number;
  perImage: ChairImageResult[];
}

export function computeChair(items: readonly ChairItem[], matcher: ObjectMatcher, opts: ChairOptions = {}): ChairResult {
  const skipNegated = opts.skipNegated ?? matcher.vocabulary.negation;
  let mentions = 0;
  let hallucinations = 0;
  let captionsWithHallucination = 0;
  let gtTotal = 0;
  let gtHit = 0;
  const perImage = items.map((it): ChairImageResult => {
    const gt = new Set<string>();
    const unknownGroundTruth: string[] = [];
    for (const name of it.groundTruth) {
      const c = matcher.canonical(name);
      if (c) gt.add(c);
      else unknownGroundTruth.push(name);
    }
    const found: { object: string; negated: boolean }[] = [];
    const unmatched: string[] = [];
    if (it.caption) found.push(...matcher.mentions(it.caption));
    for (const label of it.objects ?? []) {
      const ms = matcher.mentions(label);
      if (ms.length === 0) unmatched.push(label);
      // A detector label is a positive statement: negation cues do not apply.
      found.push(...ms.map((m) => ({ object: m.object, negated: false })));
    }
    const negated = found.filter((m) => skipNegated && m.negated).map((m) => m.object);
    let mentioned = found.filter((m) => !(skipNegated && m.negated)).map((m) => m.object);
    if (opts.unique) mentioned = [...new Set(mentioned)];
    const hallucinated = mentioned.filter((o) => !gt.has(o));
    mentions += mentioned.length;
    hallucinations += hallucinated.length;
    if (hallucinated.length > 0) captionsWithHallucination++;
    const said = new Set(mentioned);
    const covered = [...gt].filter((o) => said.has(o)).length;
    gtTotal += gt.size;
    gtHit += covered;
    return {
      itemId: it.itemId,
      mentioned,
      hallucinated,
      negated,
      unknownGroundTruth,
      unmatched,
      chairI: mentioned.length === 0 ? NaN : hallucinated.length / mentioned.length,
      chairS: hallucinated.length > 0 ? 1 : 0,
      recall: gt.size === 0 ? NaN : covered / gt.size,
    };
  });
  return {
    chairI: mentions === 0 ? NaN : hallucinations / mentions,
    chairS: items.length === 0 ? NaN : captionsWithHallucination / items.length,
    recall: gtTotal === 0 ? NaN : gtHit / gtTotal,
    mentions,
    hallucinations,
    images: items.length,
    perImage,
  };
}
