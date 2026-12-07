/**
 * Export a VLM response as a `tamias.trace.v1` trace so the step-level trace scorer
 * (src/lib/eval/trace.ts, issue #11) can grade it.
 *
 * Mapping:
 *  - each reasoning line (numbered lines, otherwise sentences) becomes an ungraded
 *    `inference` step of type "reasoning";
 *  - the final line becomes the `committed-diagnosis` step. Its output is the closed
 *    answer extracted from it when options are given, else the line itself. When a
 *    reference answer is known it carries a categorical acceptable region, and the
 *    trace's `confirmedDiagnosis` is set to it.
 *
 * The interfaces below are the subset of the schema this exporter writes. They mirror
 * src/lib/eval/trace-schema.ts; once that module is on the integration branch these
 * should be replaced by imports from it.
 */

import { extractClosedAnswer } from './text';

export interface ExportedTraceStep {
  id: string;
  kind: 'inference';
  type: 'reasoning' | 'committed-diagnosis';
  output: string;
  acceptable?: { kind: 'categorical'; values: string[] };
  confidence?: number;
  note?: string;
}

export interface ExportedTrace {
  schema: 'tamias.trace.v1';
  caseId: string;
  modelId: string;
  condition: 'baseline' | `prompt-variant-${number}`;
  upstream: 'own';
  confirmedDiagnosis?: string;
  description?: string;
  steps: ExportedTraceStep[];
}

export interface VlmTraceInput {
  caseId: string;
  modelId: string;
  question: string;
  response: string;
  /** Closed-question options; enables answer extraction for the final step. */
  options?: readonly string[];
  /** Reference answer; enables grading of the final step. */
  answer?: string;
  /** Probability the model gave its final answer (likelihood scoring), if known. */
  confidence?: number;
  /** Index of the prompt variant; 0 or absent means the baseline prompt. */
  promptVariant?: number;
}

/** Numbered or bulleted lines when present, otherwise sentences. */
export function splitReasoningSteps(response: string): string[] {
  const lines = response
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const marker = /^(?:\d+[.)]|[-*•]|step\s+\d+[:.)]?)\s*/i;
  if (lines.length > 1) {
    return lines.map((l) => l.replace(marker, '').trim()).filter((l) => l.length > 0);
  }
  const one = (lines[0] ?? '').replace(marker, '');
  const sentences = one.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
  return sentences.map((s) => s.trim()).filter((s) => s.length > 0);
}

export function vlmResponseToTrace(input: VlmTraceInput): ExportedTrace {
  const parts = splitReasoningSteps(input.response);
  if (parts.length === 0) throw new Error(`Response for case "${input.caseId}" is empty.`);
  const steps: ExportedTraceStep[] = parts.slice(0, -1).map((text, i) => ({
    id: `s${i + 1}`,
    kind: 'inference',
    type: 'reasoning',
    output: text,
  }));
  const finalText = parts[parts.length - 1]!;
  const extracted = input.options ? extractClosedAnswer(finalText, input.options) ?? extractClosedAnswer(input.response, input.options) : null;
  const final: ExportedTraceStep = {
    id: `s${parts.length}`,
    kind: 'inference',
    type: 'committed-diagnosis',
    output: extracted ?? finalText,
  };
  if (extracted === null && input.options) final.note = 'No option could be extracted from the response.';
  if (input.answer !== undefined && input.answer.trim() !== '') {
    final.acceptable = { kind: 'categorical', values: [input.answer] };
  }
  if (input.confidence !== undefined) final.confidence = input.confidence;
  steps.push(final);
  const trace: ExportedTrace = {
    schema: 'tamias.trace.v1',
    caseId: input.caseId,
    modelId: input.modelId,
    condition: input.promptVariant ? `prompt-variant-${input.promptVariant}` : 'baseline',
    upstream: 'own',
    description: input.question,
    steps,
  };
  if (input.answer !== undefined && input.answer.trim() !== '') trace.confirmedDiagnosis = input.answer;
  return trace;
}

/** Wrap traces in the `{schema, traces}` file form. */
export function traceFile(traces: readonly ExportedTrace[], description?: string): string {
  const body: Record<string, unknown> = { schema: 'tamias.trace.v1' };
  if (description) body.description = description;
  body.traces = traces.map((t) => {
    const { schema: _schema, ...rest } = t;
    void _schema;
    return rest;
  });
  return JSON.stringify(body, null, 2);
}
