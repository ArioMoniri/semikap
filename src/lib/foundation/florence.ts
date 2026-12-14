/**
 * Florence-2 (Xiao et al., 2024): an encoder-decoder vision-language model that is
 * driven by task tokens instead of chat prompts. Transformers.js runs it
 * (Florence2ForConditionalGeneration); this module holds the parts that do not need the
 * library: the task list, the prompt for a task and the parsing of the generated text,
 * which follows Florence2Processor.post_process_generation in Transformers.js:
 *
 *  - pure-text tasks (captions): the text without <s> and </s>;
 *  - box tasks (<OD>, <DENSE_REGION_CAPTION>, <CAPTION_TO_PHRASE_GROUNDING>): repeated
 *    "label<loc_x1><loc_y1><loc_x2><loc_y2>", each location a bin k of 1000 mapped to
 *    pixels as (k + 0.5) / 1000 × width (x) or × height (y); a box without its own label
 *    takes the previous one (a phrase grounded to several regions).
 */

export type FlorenceTask =
  | '<CAPTION>'
  | '<DETAILED_CAPTION>'
  | '<MORE_DETAILED_CAPTION>'
  | '<OD>'
  | '<DENSE_REGION_CAPTION>'
  | '<CAPTION_TO_PHRASE_GROUNDING>';

export interface FlorenceTaskInfo {
  token: FlorenceTask;
  label: string;
  output: 'text' | 'boxes';
  /** The task needs a text input (the phrase or caption to ground). */
  needsText: boolean;
}

export const FLORENCE_TASKS: readonly FlorenceTaskInfo[] = [
  { token: '<CAPTION>', label: 'Caption', output: 'text', needsText: false },
  { token: '<DETAILED_CAPTION>', label: 'Detailed caption', output: 'text', needsText: false },
  { token: '<MORE_DETAILED_CAPTION>', label: 'Paragraph caption', output: 'text', needsText: false },
  { token: '<OD>', label: 'Object detection', output: 'boxes', needsText: false },
  { token: '<DENSE_REGION_CAPTION>', label: 'Region captions', output: 'boxes', needsText: false },
  { token: '<CAPTION_TO_PHRASE_GROUNDING>', label: 'Phrase grounding', output: 'boxes', needsText: true },
];

function info(task: FlorenceTask): FlorenceTaskInfo {
  const t = FLORENCE_TASKS.find((x) => x.token === task);
  if (!t) throw new Error(`Unknown Florence-2 task ${task}.`);
  return t;
}

/**
 * The text handed to the processor's `construct_prompts`: the task token, followed by
 * the phrase for grounding. The processor expands it to the model's own prompt.
 */
export function florencePrompt(task: FlorenceTask, text?: string): string {
  if (!info(task).needsText) return task;
  const t = (text ?? '').trim();
  if (!t) throw new Error('Phrase grounding needs a phrase or caption to locate.');
  return `${task}${t}`;
}

export type FlorenceOutput =
  | { kind: 'text'; text: string }
  /** Boxes are [x1, y1, x2, y2] in pixels of the input image. */
  | { kind: 'boxes'; labels: string[]; boxes: [number, number, number, number][] };

const BOX_RE = /([^<]+)?<loc_(\d+)><loc_(\d+)><loc_(\d+)><loc_(\d+)>/g;

/** Parse generated text (special tokens kept) for a task; `size` is [width, height]. */
export function parseFlorenceOutput(task: FlorenceTask, raw: string, size: [number, number]): FlorenceOutput {
  const text = raw.replaceAll('<s>', '').replaceAll('</s>', '').replaceAll('<pad>', '');
  if (info(task).output === 'text') return { kind: 'text', text: text.trim() };
  const labels: string[] = [];
  const boxes: [number, number, number, number][] = [];
  for (const m of text.matchAll(BOX_RE)) {
    labels.push(m[1] ? m[1].trim() : (labels.at(-1) ?? ''));
    const loc = [m[2], m[3], m[4], m[5]].map((k, i) => ((Number(k) + 0.5) / 1000) * size[i % 2]!);
    boxes.push(loc as [number, number, number, number]);
  }
  return { kind: 'boxes', labels, boxes };
}

/** Object labels of a box output (detections), empty for text output. */
export function florenceObjectLabels(out: FlorenceOutput): string[] {
  return out.kind === 'boxes' ? out.labels.filter((l) => l.length > 0) : [];
}
