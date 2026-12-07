/**
 * POPE: Polling-based Object Probing Evaluation (Li et al., "Evaluating Object
 * Hallucination in Large Vision-Language Models", EMNLP 2023).
 *
 * Each image gets balanced yes/no questions "Is there a <object> in the image?": up to
 * `perImage` objects that are in the image (answer yes) and as many that are not (answer
 * no). The negatives come from one of three samplers:
 *
 *  - random:      uniformly from vocabulary objects absent from the image;
 *  - popular:     the most frequent ground-truth objects of the whole set that are absent
 *                 from the image (ties by name);
 *  - adversarial: the absent objects that co-occur most often with the image's objects,
 *                 score(o) = Σ_{g ∈ GT(image)} #images containing both o and g
 *                 (ties by frequency, then name).
 *
 * The positives and the random negatives are drawn with a seeded generator, so the
 * same seed gives the same questions. Answers are read with POPE's rule: the first
 * sentence, commas removed, is "no" when it contains the word "no" or "not" (any case),
 * otherwise "yes".
 *
 * Metrics, with "yes" as the positive class: accuracy, precision TP/(TP+FP), recall
 * TP/(TP+FN), F1 and the yes-ratio (share of "yes" answers; 0.5 is unbiased on a
 * balanced set). Per image, the accuracy over its questions is the paired unit.
 */

import { mulberry32 } from '../../stats/paired-tests';

export type PopeStrategy = 'random' | 'popular' | 'adversarial';

export const POPE_STRATEGIES: readonly PopeStrategy[] = ['random', 'popular', 'adversarial'];

export interface PopeImage {
  itemId: string;
  /** Canonical ground-truth objects in the image. */
  objects: readonly string[];
}

export interface PopeQuestion {
  /** "<itemId>#<object>". */
  id: string;
  itemId: string;
  object: string;
  label: 'yes' | 'no';
  strategy: PopeStrategy;
}

export interface PopeSampleOptions {
  strategy: PopeStrategy;
  /** Positive questions per image (POPE uses 3); negatives match the positives. */
  perImage?: number;
  seed: number;
}

/** The POPE prompt for one object ("Is there an apple in the image?"). */
export function popeQuestionText(object: string): string {
  const article = /^[aeiou]/i.test(object) ? 'an' : 'a';
  return `Is there ${article} ${object} in the image?`;
}

/**
 * POPE's answer rule, exactly as the reference evaluation script (Li et al. 2023,
 * evaluate.py) applies it: keep the text before the first ".", drop commas, split on
 * single spaces, and answer "no" when one of the words is exactly "No", "no" or "not";
 * anything else is "yes". The match is case-sensitive like the reference, so "NO",
 * "nO", "Not" and "NOT" read as yes. Matching the reference keeps scores comparable
 * with published POPE numbers; the yes ratio in the scores shows when a model's
 * replies are being read as yes.
 */
export function parseYesNo(response: string): 'yes' | 'no' {
  const first = response.split('.')[0] ?? '';
  const words = first.replace(/,/g, '').split(' ');
  return words.includes('No') || words.includes('not') || words.includes('no') ? 'no' : 'yes';
}

/** k distinct elements of `xs` (seeded partial Fisher–Yates), in draw order. */
function sample<T>(xs: readonly T[], k: number, rng: () => number): T[] {
  const a = [...xs];
  const n = Math.min(k, a.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rng() * (a.length - i));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a.slice(0, n);
}

/**
 * Balanced POPE questions for every image that has at least one ground-truth object
 * (images without objects cannot have positives and are skipped).
 */
export function samplePopeQuestions(
  images: readonly PopeImage[],
  vocabulary: readonly string[],
  opts: PopeSampleOptions,
): PopeQuestion[] {
  const perImage = Math.max(1, Math.floor(opts.perImage ?? 3));
  const rng = mulberry32(opts.seed);
  const freq = new Map<string, number>();
  const pair = new Map<string, number>();
  const key = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  for (const img of images) {
    const objs = [...new Set(img.objects)];
    for (const o of objs) freq.set(o, (freq.get(o) ?? 0) + 1);
    for (let i = 0; i < objs.length; i++) for (let j = i + 1; j < objs.length; j++) pair.set(key(objs[i]!, objs[j]!), (pair.get(key(objs[i]!, objs[j]!)) ?? 0) + 1);
  }
  const universe = [...new Set([...vocabulary, ...freq.keys()])].sort();
  const byFreq = (a: string, b: string) => (freq.get(b) ?? 0) - (freq.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0);
  const out: PopeQuestion[] = [];
  for (const img of images) {
    const present = [...new Set(img.objects)].sort();
    if (present.length === 0) continue;
    const positives = sample(present, perImage, rng);
    const absent = universe.filter((o) => !present.includes(o));
    let negatives: string[];
    if (opts.strategy === 'random') {
      negatives = sample(absent, positives.length, rng);
    } else if (opts.strategy === 'popular') {
      negatives = absent.filter((o) => freq.has(o)).sort(byFreq).slice(0, positives.length);
    } else {
      const score = (o: string) => present.reduce((s, g) => s + (pair.get(key(o, g)) ?? 0), 0);
      negatives = absent
        .filter((o) => freq.has(o))
        .sort((a, b) => score(b) - score(a) || byFreq(a, b))
        .slice(0, positives.length);
    }
    if (negatives.length < positives.length) {
      // Not enough dataset objects: top up from the vocabulary (seeded).
      const rest = absent.filter((o) => !negatives.includes(o));
      negatives = [...negatives, ...sample(rest, positives.length - negatives.length, rng)];
    }
    const n = Math.min(positives.length, negatives.length);
    const q = (object: string, label: 'yes' | 'no'): PopeQuestion => ({
      id: `${img.itemId}#${object}`,
      itemId: img.itemId,
      object,
      label,
      strategy: opts.strategy,
    });
    out.push(...positives.slice(0, n).map((o) => q(o, 'yes')), ...negatives.slice(0, n).map((o) => q(o, 'no')));
  }
  return out;
}

export interface PopeScores {
  n: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  yesRatio: number;
  /** Per question, in input order: 1 when the answer matches the label. */
  correct: number[];
  /** Accuracy over each image's questions, in order of first appearance. */
  perImage: { itemId: string; accuracy: number; n: number }[];
}

export function scorePope(questions: readonly PopeQuestion[], answers: readonly ('yes' | 'no')[]): PopeScores {
  if (answers.length !== questions.length) throw new Error(`POPE: ${questions.length} questions but ${answers.length} answers.`);
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const correct = questions.map((q, i) => {
    const a = answers[i]!;
    if (a === 'yes' && q.label === 'yes') tp++;
    else if (a === 'yes') fp++;
    else if (q.label === 'yes') fn++;
    else tn++;
    return a === q.label ? 1 : 0;
  });
  const per = new Map<string, { hit: number; n: number }>();
  questions.forEach((q, i) => {
    const e = per.get(q.itemId) ?? { hit: 0, n: 0 };
    e.hit += correct[i]!;
    e.n++;
    per.set(q.itemId, e);
  });
  const n = questions.length;
  const precision = tp + fp === 0 ? NaN : tp / (tp + fp);
  const recall = tp + fn === 0 ? NaN : tp / (tp + fn);
  return {
    n,
    accuracy: n === 0 ? NaN : (tp + tn) / n,
    precision,
    recall,
    f1: precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : tp === 0 && n > 0 ? 0 : NaN,
    yesRatio: n === 0 ? NaN : (tp + fp) / n,
    correct,
    perImage: [...per].map(([itemId, e]) => ({ itemId, accuracy: e.hit / e.n, n: e.n })),
  };
}
