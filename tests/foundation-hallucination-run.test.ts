/**
 * The hallucination benchmark driver (src/lib/foundation/eval/hallucination.ts): captions
 * and POPE questions sent to a model backend, scored with CHAIR and POPE, and turned into
 * benchmark runs. The backends here are scripted fakes, so no weights are needed.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HALLUCINATION_SETTINGS,
  hallucinationExport,
  runHallucinationBenchmark,
  type HallucinationBackend,
} from '../src/lib/foundation/eval/hallucination';
import { COCO_VOCABULARY, MEDICAL_VOCABULARY, objectMatcher } from '../src/lib/foundation/eval/vocabulary';
import { parseYesNo } from '../src/lib/foundation/eval/pope';
import { comparePairedRuns, type FoundationModelRef } from '../src/lib/foundation/eval/records';
import type { FlorenceTask } from '../src/lib/foundation/florence';

const coco = objectMatcher(COCO_VOCABULARY);
const images = [
  { itemId: 'a.png', groundTruth: ['dog', 'couch'] },
  { itemId: 'b.png', groundTruth: ['person', 'bicycles'] },
  { itemId: 'c.png', groundTruth: ['car', 'unicorn'] },
];
const ref = (name: string): FoundationModelRef => ({ name, version: '1', sha256: name.padEnd(64, '0'), runtime: 'transformers.js', provider: 'wasm' });
const opts = { captionPrompt: 'Describe the image.', captionTask: '<DETAILED_CAPTION>' as FlorenceTask, strategies: ['random', 'adversarial'] as const, perImage: 2, seed: 7, answerSuffix: 'Answer yes or no.' };

/** A chat model that "sees" the listed objects and mentions them (plus a hallucinated one). */
function chatBackend(sees: Record<string, string[]>, extra: Record<string, string> = {}): HallucinationBackend & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    architecture: 'chat',
    prompts,
    async generate(i, prompt) {
      prompts.push(prompt);
      const id = images[i]!.itemId;
      if (prompt === opts.captionPrompt) return { text: `A photo with ${[...sees[id]!, ...(extra[id] ? [extra[id]] : [])].join(' and ')}.`, ms: 10 };
      const obj = /Is there an? (.+) in the image\?/.exec(prompt)![1]!;
      return { text: sees[id]!.includes(obj) || extra[id] === obj ? 'Yes, there is.' : 'No, there is not.', ms: 5 };
    },
  };
}

describe('runHallucinationBenchmark with a chat VLM', () => {
  const sees = { 'a.png': ['dog', 'couch'], 'b.png': ['person'], 'c.png': ['car'] };

  it('scores captions with CHAIR and answers with POPE', async () => {
    const be = chatBackend(sees, { 'a.png': 'cat' });
    const r = await runHallucinationBenchmark(be, images, coco, opts, { model: ref('A'), datasetName: 'toy' });
    expect(r.captions.map((c) => c.itemId)).toEqual(['a.png', 'b.png', 'c.png']);
    // a: dog, couch, cat (1 of 3 hallucinated); b: person; c: car.
    expect(r.chair.hallucinations).toBe(1);
    expect(r.chair.mentions).toBe(5);
    expect(r.chair.chairS).toBeCloseTo(1 / 3, 10);
    expect(r.chairObjects).toBeNull();
    expect(r.unknownGroundTruth).toEqual(['unicorn']);
    expect(r.pope.map((p) => p.strategy)).toEqual(['random', 'adversarial']);
    for (const p of r.pope) {
      expect(p.derived).toBe(false);
      expect(p.questions.length).toBe(p.responses.length);
      expect(p.answers).toEqual(p.responses.map(parseYesNo));
      expect(p.questions.filter((q) => q.label === 'yes').length).toBe(p.questions.filter((q) => q.label === 'no').length);
    }
    // Every POPE prompt is the question plus the instruction.
    expect(be.prompts.filter((x) => x !== opts.captionPrompt).every((x) => /^Is there an? .+ in the image\? Answer yes or no\.$/.test(x))).toBe(true);
    // The fake says yes to "cat" on a.png, a false positive when it is asked.
    const asked = r.pope.flatMap((p) => p.questions.map((q, i) => ({ q, a: p.answers[i] })));
    for (const { q, a } of asked) {
      const truth = sees[q.itemId as keyof typeof sees].includes(q.object) || (q.itemId === 'a.png' && q.object === 'cat');
      expect(a).toBe(truth ? 'yes' : 'no');
    }
  });

  it('builds CHAIR and POPE runs that pair across models', async () => {
    const a = await runHallucinationBenchmark(chatBackend(sees, { 'a.png': 'cat' }), images, coco, opts, { model: ref('A'), datasetName: 'toy' });
    const b = await runHallucinationBenchmark(chatBackend(sees), images, coco, opts, { model: ref('B'), datasetName: 'toy' });
    expect(a.runs.map((x) => `${x.kind}:${x.metric}`)).toEqual(['chair:CHAIRi', 'chair:CHAIRs', 'pope:accuracy (random)', 'pope:accuracy (adversarial)']);
    // Same seed and ground truth: the same questions for both models.
    expect(a.pope[1]!.questions).toEqual(b.pope[1]!.questions);
    const chairS = comparePairedRuns(a.runs[1]!, b.runs[1]!);
    expect(chairS.n).toBe(3);
    expect(chairS.diff).toBeCloseTo(1 / 3, 10);
    expect(a.runs.every((x) => x.datasetName === 'toy' && x.model.name === 'A')).toBe(true);
  });

  it('is deterministic for a seed and changes the sample with another seed', async () => {
    const one = await runHallucinationBenchmark(chatBackend(sees), images, coco, opts, { model: ref('A'), datasetName: 'toy' });
    const two = await runHallucinationBenchmark(chatBackend(sees), images, coco, opts, { model: ref('A'), datasetName: 'toy' });
    expect(two.pope[0]!.questions).toEqual(one.pope[0]!.questions);
    const other = await runHallucinationBenchmark(chatBackend(sees), images, coco, { ...opts, seed: 8 }, { model: ref('A'), datasetName: 'toy' });
    expect(other.pope[0]!.questions.map((q) => q.object)).not.toEqual(one.pope[0]!.questions.map((q) => q.object));
  });

  it('reports progress and stops when cancelled', async () => {
    const steps: number[] = [];
    const ctl = new AbortController();
    const be = chatBackend(sees);
    const gen = be.generate!.bind(be);
    be.generate = async (i, p) => {
      if (be.prompts.length === 4) ctl.abort();
      return gen(i, p);
    };
    await expect(
      runHallucinationBenchmark(be, images, coco, opts, { model: ref('A'), datasetName: 'toy' }, { signal: ctl.signal, onProgress: (_t, f) => steps.push(f) }),
    ).rejects.toThrow(/Cancelled/);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((f) => f >= 0 && f <= 1)).toBe(true);
  });

  it('skips negated findings with the medical vocabulary', async () => {
    const med = objectMatcher(MEDICAL_VOCABULARY);
    const be: HallucinationBackend = {
      architecture: 'chat',
      async generate(_i, prompt) {
        return { text: prompt.startsWith('Describe') ? 'Right pleural effusion. No pneumothorax.' : 'No.', ms: 1 };
      },
    };
    const r = await runHallucinationBenchmark(be, [{ itemId: 'x.png', groundTruth: ['pleural effusion'] }], med, { ...opts, strategies: ['random'] }, { model: ref('M'), datasetName: 'cxr' });
    expect(r.chair.perImage[0]!.negated).toEqual(['pneumothorax']);
    expect(r.chair.hallucinations).toBe(0);
  });
});

describe('runHallucinationBenchmark with Florence-2', () => {
  function florence(detect: Record<string, string[]>, caption: Record<string, string>): HallucinationBackend & { tasks: FlorenceTask[] } {
    const tasks: FlorenceTask[] = [];
    return {
      architecture: 'florence-2',
      tasks,
      async florence(i, task) {
        tasks.push(task);
        const id = images[i]!.itemId;
        if (task === '<OD>') return { output: { kind: 'boxes', labels: detect[id]!, boxes: detect[id]!.map(() => [0, 0, 1, 1] as [number, number, number, number]) }, ms: 3 };
        return { output: { kind: 'text', text: caption[id]! }, ms: 4 };
      },
    };
  }

  it('scores the caption and the detected objects, and derives POPE answers from them', async () => {
    const be = florence(
      { 'a.png': ['dog', 'cat'], 'b.png': ['person', 'bicycle'], 'c.png': ['car'] },
      { 'a.png': 'A dog lying on a couch.', 'b.png': 'A man riding a bike.', 'c.png': 'A car on a road with no bus.' },
    );
    const r = await runHallucinationBenchmark(be, images, coco, opts, { model: ref('F'), datasetName: 'toy' });
    expect(be.tasks).toEqual(['<DETAILED_CAPTION>', '<OD>', '<DETAILED_CAPTION>', '<OD>', '<DETAILED_CAPTION>', '<OD>']);
    expect(r.captions[0]).toEqual({ itemId: 'a.png', caption: 'A dog lying on a couch.', detected: ['dog', 'cat'] });
    expect(r.chair.hallucinations).toBe(1); // "bus" (COCO vocabulary has no negation handling)
    expect(r.chairObjects!.hallucinations).toBe(1); // detected "cat" on a.png
    expect(r.pope.every((p) => p.derived)).toBe(true);
    for (const p of r.pope) {
      p.questions.forEach((q, i) => {
        const id = q.itemId;
        const said =
          (id === 'a.png' && ['dog', 'cat', 'couch'].includes(q.object)) ||
          (id === 'b.png' && ['person', 'bicycle'].includes(q.object)) ||
          (id === 'c.png' && ['car', 'bus'].includes(q.object));
        expect(p.answers[i]).toBe(said ? 'yes' : 'no');
      });
    }
    expect(r.runs.map((x) => x.metric)).toEqual(['CHAIRi', 'CHAIRs', 'CHAIRi (objects)', 'CHAIRs (objects)', 'accuracy (random, derived)', 'accuracy (adversarial, derived)']);
  });

  it('rejects a backend that cannot run the model kind', async () => {
    await expect(
      runHallucinationBenchmark({ architecture: 'florence-2' }, images, coco, opts, { model: ref('F'), datasetName: 'toy' }),
    ).rejects.toThrow(/Florence-2/);
  });
});

describe('hallucinationExport', () => {
  it('writes captions, hallucinated objects and POPE answers, with NaN as null', async () => {
    const be: HallucinationBackend = { architecture: 'chat', generate: async (_i, p) => ({ text: p.startsWith('Describe') ? 'Nothing to see.' : 'Yes.', ms: 1 }) };
    const report = await runHallucinationBenchmark(be, images.slice(0, 1), coco, { ...opts, strategies: ['popular'] }, { model: ref('A'), datasetName: 'toy' });
    const out = JSON.parse(hallucinationExport([{ label: 'A', report, msPerImage: 1 }], 'toy', DEFAULT_HALLUCINATION_SETTINGS)) as {
      settings: { vocabulary: string; seed: number };
      models: { model: string; chair: { chairI: number | null }; captions: { caption: string; hallucinated: string[] }[]; pope: { answers: { answer: string }[] }[] }[];
    };
    expect(out.settings).toMatchObject({ vocabulary: 'medical', seed: 0 });
    expect(out.models[0]!.chair.chairI).toBeNull(); // no object mentioned: CHAIRi undefined
    expect(out.models[0]!.captions[0]).toMatchObject({ itemId: 'a.png', caption: 'Nothing to see.', hallucinated: [] });
    expect(out.models[0]!.pope[0]!.answers.every((a) => a.answer === 'yes')).toBe(true);
  });
});
