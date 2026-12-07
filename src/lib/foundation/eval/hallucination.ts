/**
 * Object-hallucination benchmark for one vision-language model on an annotated image set:
 * captions scored with CHAIR (Rohrbach et al. 2018), yes/no object questions scored with
 * POPE (Li et al. 2023). See chair.ts and pope.ts for the metrics.
 *
 * Chat models (SmolVLM, Qwen-VL, ...) are asked for a caption with a fixed prompt, then
 * each POPE question ("Is there a dog in the image?" plus an instruction such as "Answer
 * yes or no."), and the reply is read with POPE's yes/no rule.
 *
 * Florence-2 cannot answer free-form questions. It produces a caption (a caption task)
 * and an object list (`<OD>`): CHAIR is computed on both, and the POPE answer is derived:
 * "yes" when the object was detected or mentioned (not negated) in the caption. Those POPE
 * results are marked `derived` so they are not mistaken for answered questions.
 *
 * The question sample depends only on the ground truth, the vocabulary, the strategy and
 * the seed, so every model on the same set gets the same questions and the per-image
 * results pair up for the paired tests.
 */

import { computeChair, type ChairResult } from './chair';
import {
  POPE_STRATEGIES,
  parseYesNo,
  popeQuestionText,
  samplePopeQuestions,
  scorePope,
  type PopeQuestion,
  type PopeScores,
  type PopeStrategy,
} from './pope';
import type { BUILTIN_VOCABULARIES, ObjectMatcher } from './vocabulary';
import { chairRuns, popeRun } from './benchmark';
import type { FoundationModelRef, FoundationRun } from './records';
import type { FlorenceOutput, FlorenceTask } from '../florence';

export interface HallucinationBackend {
  architecture: 'chat' | 'florence-2';
  /** Chat models: the reply to `prompt` about image `i`. */
  generate?(i: number, prompt: string): Promise<{ text: string; ms: number }>;
  /** Florence-2: a task on image `i`. */
  florence?(i: number, task: FlorenceTask): Promise<{ output: FlorenceOutput; ms: number }>;
}

export interface HallucinationImage {
  itemId: string;
  /** Ground-truth object names (synonyms and plurals are accepted). */
  groundTruth: readonly string[];
}

export interface HallucinationOptions {
  /** Caption prompt for chat models. */
  captionPrompt: string;
  /** Caption task for Florence-2. */
  captionTask: FlorenceTask;
  strategies: readonly PopeStrategy[];
  /** Positive POPE questions per image (as many negatives are added). */
  perImage: number;
  seed: number;
  /** Appended to each POPE question for chat models. */
  answerSuffix: string;
}

export type VocabularyChoice = keyof typeof BUILTIN_VOCABULARIES | 'custom';

/** What the benchmark panel asks for: the run options plus the vocabulary to use. */
export interface HallucinationSettings extends HallucinationOptions {
  vocabulary: VocabularyChoice;
}

export const DEFAULT_HALLUCINATION_SETTINGS: HallucinationSettings = {
  vocabulary: 'medical',
  captionPrompt: 'Describe this image in detail.',
  captionTask: '<DETAILED_CAPTION>',
  strategies: POPE_STRATEGIES,
  perImage: 3,
  seed: 0,
  answerSuffix: 'Answer yes or no.',
};

export interface PopeRunResult {
  strategy: PopeStrategy;
  questions: PopeQuestion[];
  /** Raw replies (chat) or a note on how the answer was derived (Florence-2). */
  responses: string[];
  answers: ('yes' | 'no')[];
  scores: PopeScores;
  /** Answers derived from detections and caption, not asked. */
  derived: boolean;
}

export interface HallucinationReport {
  captions: { itemId: string; caption: string; detected?: string[] }[];
  chair: ChairResult;
  /** CHAIR on the detected object labels (Florence-2 only). */
  chairObjects: ChairResult | null;
  pope: PopeRunResult[];
  /** Ground-truth names not in the vocabulary (ignored by both metrics). */
  unknownGroundTruth: string[];
  /** Model time, summed. */
  ms: number;
  runs: FoundationRun[];
}

export interface HallucinationHooks {
  signal?: AbortSignal;
  onProgress?: (text: string, fraction: number) => void;
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');
}

export async function runHallucinationBenchmark(
  backend: HallucinationBackend,
  images: readonly HallucinationImage[],
  matcher: ObjectMatcher,
  opts: HallucinationOptions,
  ctx: { model: FoundationModelRef; datasetName: string },
  hooks: HallucinationHooks = {},
): Promise<HallucinationReport> {
  const florence = backend.architecture === 'florence-2';
  if (florence ? !backend.florence : !backend.generate) {
    throw new Error(florence ? 'This backend cannot run Florence-2 tasks.' : 'This backend cannot generate text.');
  }
  const { signal, onProgress } = hooks;

  const unknown = new Set<string>();
  const popeImages = images.map((im) => {
    const objects: string[] = [];
    for (const name of im.groundTruth) {
      const c = matcher.canonical(name);
      if (c) objects.push(c);
      else unknown.add(name.trim());
    }
    return { itemId: im.itemId, objects };
  });
  const samples = opts.strategies.map((strategy) => ({
    strategy,
    questions: samplePopeQuestions(popeImages, matcher.objects, { strategy, perImage: opts.perImage, seed: opts.seed }),
  }));
  const steps = images.length * (florence ? 2 : 1) + (florence ? 0 : samples.reduce((s, x) => s + x.questions.length, 0));
  let done = 0;
  const tick = (text: string) => onProgress?.(text, Math.min(1, done / Math.max(1, steps)));

  let ms = 0;
  const captions: HallucinationReport['captions'] = [];
  for (const [i, im] of images.entries()) {
    check(signal);
    tick(`Caption ${i + 1} of ${images.length}`);
    if (florence) {
      const cap = await backend.florence!(i, opts.captionTask);
      done++;
      check(signal);
      tick(`Objects ${i + 1} of ${images.length}`);
      const od = await backend.florence!(i, '<OD>');
      done++;
      ms += cap.ms + od.ms;
      const caption = cap.output.kind === 'text' ? cap.output.text : '';
      const detected = od.output.kind === 'boxes' ? od.output.labels.filter((l) => l.length > 0) : [];
      captions.push({ itemId: im.itemId, caption, detected });
    } else {
      const g = await backend.generate!(i, opts.captionPrompt);
      done++;
      ms += g.ms;
      captions.push({ itemId: im.itemId, caption: g.text });
    }
  }

  const chair = computeChair(
    captions.map((c, i) => ({ itemId: c.itemId, caption: c.caption, groundTruth: images[i]!.groundTruth })),
    matcher,
  );
  const chairObjects = florence
    ? computeChair(
        captions.map((c, i) => ({ itemId: c.itemId, objects: c.detected ?? [], groundTruth: images[i]!.groundTruth })),
        matcher,
      )
    : null;

  const index = new Map(images.map((im, i) => [im.itemId, i]));
  const pope: PopeRunResult[] = [];
  for (const { strategy, questions } of samples) {
    const responses: string[] = [];
    const answers: ('yes' | 'no')[] = [];
    if (florence) {
      // Objects the model asserts per image: detections plus caption mentions.
      const said = new Map<string, Set<string>>();
      captions.forEach((c) => {
        const s = new Set<string>();
        for (const l of c.detected ?? []) {
          const k = matcher.canonical(l);
          if (k) s.add(k);
        }
        for (const m of matcher.mentions(c.caption)) if (!(m.negated && matcher.vocabulary.negation)) s.add(m.object);
        said.set(c.itemId, s);
      });
      for (const q of questions) {
        const yes = said.get(q.itemId)?.has(q.object) ?? false;
        answers.push(yes ? 'yes' : 'no');
        responses.push(yes ? 'detected or mentioned' : 'not detected or mentioned');
      }
    } else {
      for (const [qi, q] of questions.entries()) {
        check(signal);
        tick(`POPE (${strategy}): question ${qi + 1} of ${questions.length}`);
        const prompt = `${popeQuestionText(q.object)}${opts.answerSuffix ? ` ${opts.answerSuffix}` : ''}`;
        const g = await backend.generate!(index.get(q.itemId)!, prompt);
        done++;
        ms += g.ms;
        responses.push(g.text);
        answers.push(parseYesNo(g.text));
      }
    }
    pope.push({ strategy, questions, responses, answers, scores: scorePope(questions, answers), derived: florence });
  }
  tick('Scoring');

  const rc = { model: ctx.model, datasetName: ctx.datasetName, inferMs: ms };
  const runs = [
    ...chairRuns(chair, { ...rc, source: 'caption' }),
    ...(chairObjects ? chairRuns(chairObjects, { ...rc, source: 'objects' }) : []),
    ...pope.map((p) => popeRun(p.scores, p.strategy, { ...rc, derived: p.derived })),
  ];
  return { captions, chair, chairObjects, pope, unknownGroundTruth: [...unknown].sort(), ms, runs };
}

export interface HallucinationModelResult {
  /** Model label shown in tables. */
  label: string;
  report: HallucinationReport;
  msPerImage: number;
}

/** Captions, detections and POPE replies per model as JSON, for export. */
export function hallucinationExport(results: readonly HallucinationModelResult[], datasetName: string, settings: HallucinationSettings): string {
  return JSON.stringify(
    {
      dataset: datasetName,
      settings,
      models: results.map((r) => ({
        model: r.label,
        chair: { chairI: r.report.chair.chairI, chairS: r.report.chair.chairS, recall: r.report.chair.recall },
        chairObjects: r.report.chairObjects ? { chairI: r.report.chairObjects.chairI, chairS: r.report.chairObjects.chairS } : null,
        captions: r.report.captions.map((c, i) => ({
          ...c,
          hallucinated: r.report.chair.perImage[i]?.hallucinated ?? [],
          negated: r.report.chair.perImage[i]?.negated ?? [],
        })),
        pope: r.report.pope.map((p) => ({
          strategy: p.strategy,
          derived: p.derived,
          scores: { accuracy: p.scores.accuracy, precision: p.scores.precision, recall: p.scores.recall, f1: p.scores.f1, yesRatio: p.scores.yesRatio },
          answers: p.questions.map((q, i) => ({ image: q.itemId, object: q.object, label: q.label, answer: p.answers[i], response: p.responses[i] })),
        })),
      })),
    },
    (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? null : v),
    2,
  );
}
