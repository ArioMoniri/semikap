/**
 * VLM answer metrics: normalised exact match, token F1, BLEU-n, ROUGE-L, closed-question
 * answer extraction and accuracy, and export of a VLM response as a tamias.trace.v1 trace.
 */
import { describe, expect, it } from 'vitest';
import {
  bleu,
  closedVqaSummary,
  exactMatch,
  extractClosedAnswer,
  normalizeAnswer,
  rougeL,
  tokenF1,
  tokenRecall,
} from '../src/lib/foundation/eval/text';
import { splitReasoningSteps, traceFile, vlmResponseToTrace } from '../src/lib/foundation/eval/trace-export';
import { parseTraceFile } from '../src/lib/eval/trace-schema';
import { scoreTrace } from '../src/lib/eval/trace';

describe('open-ended answers', () => {
  it('normalisation drops case, punctuation and articles', () => {
    expect(normalizeAnswer('The Left lung.')).toBe('left lung');
    expect(exactMatch('The Left lung.', 'left lung')).toBe(1);
    expect(exactMatch('Yes, there is.', 'yes')).toBe(0);
  });

  it('token F1 and recall over token multisets', () => {
    expect(tokenF1('small left pleural effusion', 'left pleural effusion is present')).toBeCloseTo(2 / 3, 10);
    expect(tokenRecall('small left pleural effusion', 'left pleural effusion is present')).toBeCloseTo(0.6, 10);
    expect(tokenF1('', '')).toBe(1);
    expect(tokenF1('effusion', '')).toBe(0);
  });

  it('BLEU-n with brevity penalty', () => {
    const c = 'no acute cardiopulmonary process is seen';
    const r = 'no acute cardiopulmonary process';
    expect(bleu(c, r, 2)).toBeCloseTo(0.632456, 6);
    expect(bleu(c, r, 4)).toBeCloseTo(0.508133, 6);
    const c2 = 'the heart is normal in size';
    const r2 = 'heart size is normal';
    expect(bleu(c2, r2, 1)).toBeCloseTo(2 / 3, 10);
    expect(bleu(c2, r2, 2)).toBeCloseTo(0.365148, 6);
    // brevity penalty when the candidate is shorter than the reference
    expect(bleu('heart normal', 'the heart is normal', 1)).toBeCloseTo(Math.exp(1 - 4 / 2), 10);
    // no 4-gram overlap and no smoothing → 0
    expect(bleu(c2, r2, 4)).toBe(0);
  });

  it('ROUGE-L F-measure (β = 1)', () => {
    expect(rougeL('the heart is normal in size', 'heart size is normal')).toBeCloseTo(0.6, 10);
    expect(rougeL('', 'heart')).toBe(0);
  });
});

describe('closed questions', () => {
  it('extracts yes/no from free text', () => {
    expect(extractClosedAnswer('Yes, there is a pneumothorax.', ['yes', 'no'])).toBe('yes');
    expect(extractClosedAnswer('Answer: No.', ['yes', 'no'])).toBe('no');
    expect(extractClosedAnswer('I cannot tell.', ['yes', 'no'])).toBeNull();
  });

  it('extracts option letters and option text', () => {
    expect(extractClosedAnswer('(B) Right upper lobe', ['A', 'B', 'C'])).toBe('B');
    expect(extractClosedAnswer('B. right upper lobe', ['A', 'B', 'C'])).toBe('B');
    expect(extractClosedAnswer('The finding is in the left lower lobe.', ['right upper lobe', 'left lower lobe'])).toBe(
      'left lower lobe',
    );
  });

  it('accuracy, yes-ratio and unparsed count', () => {
    const s = closedVqaSummary([
      { response: 'Yes.', answer: 'yes', options: ['yes', 'no'] },
      { response: 'No, it is not.', answer: 'yes', options: ['yes', 'no'] },
      { response: 'yes', answer: 'yes', options: ['yes', 'no'] },
      { response: 'unclear', answer: 'no', options: ['yes', 'no'] },
    ]);
    expect(s.accuracy).toBeCloseTo(0.5, 12);
    expect(s.correct).toEqual([1, 0, 1, 0]);
    expect(s.unparsed).toBe(1);
    expect(s.yesRatio).toBeCloseTo(2 / 3, 12);
  });
});

describe('VLM response → tamias.trace.v1', () => {
  const response = [
    '1. The image is a frontal chest radiograph.',
    '2. There is a visible pleural line at the right apex.',
    '3. No lung markings are seen beyond it.',
    'Answer: yes',
  ].join('\n');

  it('splits numbered reasoning lines into steps', () => {
    expect(splitReasoningSteps(response)).toEqual([
      'The image is a frontal chest radiograph.',
      'There is a visible pleural line at the right apex.',
      'No lung markings are seen beyond it.',
      'Answer: yes',
    ]);
    expect(splitReasoningSteps('First sentence. Second one? Third!')).toEqual([
      'First sentence.',
      'Second one?',
      'Third!',
    ]);
  });

  it('builds a trace whose final step is graded against the reference answer', () => {
    const t = vlmResponseToTrace({
      caseId: 'case-001',
      modelId: 'SmolVLM-256M@q4f16',
      question: 'Is there a pneumothorax?',
      response,
      options: ['yes', 'no'],
      answer: 'yes',
    });
    expect(t.schema).toBe('tamias.trace.v1');
    expect(t.condition).toBe('baseline');
    expect(t.upstream).toBe('own');
    expect(t.confirmedDiagnosis).toBe('yes');
    expect(t.steps).toHaveLength(4);
    expect(t.steps.slice(0, 3).every((s) => s.kind === 'inference' && s.type === 'reasoning' && !s.acceptable)).toBe(
      true,
    );
    const last = t.steps[3]!;
    expect(last).toMatchObject({
      id: 's4',
      kind: 'inference',
      type: 'committed-diagnosis',
      output: 'yes',
      acceptable: { kind: 'categorical', values: ['yes'] },
    });
    // JSON round trip keeps only schema fields
    expect(Object.keys(JSON.parse(JSON.stringify(t))).sort()).toEqual(
      ['caseId', 'condition', 'confirmedDiagnosis', 'description', 'modelId', 'schema', 'steps', 'upstream'].sort(),
    );
  });

  it('uses the raw final text when no answer can be extracted and omits grading without a reference', () => {
    const t = vlmResponseToTrace({ caseId: 'c', modelId: 'm', question: 'Describe.', response: 'Normal study.' });
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0]).toMatchObject({ type: 'committed-diagnosis', output: 'Normal study.' });
    expect(t.steps[0]!.acceptable).toBeUndefined();
    expect(t.confirmedDiagnosis).toBeUndefined();
  });

  it('rejects an empty response', () => {
    expect(() => vlmResponseToTrace({ caseId: 'c', modelId: 'm', question: 'q', response: '   ' })).toThrow(/empty/);
  });

  it('exported files parse with the trace schema and score with the trace scorer', () => {
    const right = vlmResponseToTrace({ caseId: 'a', modelId: 'm', question: 'Pneumothorax?', response, options: ['yes', 'no'], answer: 'yes' });
    const wrong = vlmResponseToTrace({ caseId: 'b', modelId: 'm', question: 'Effusion?', response: 'No.', options: ['yes', 'no'], answer: 'yes' });
    const parsed = parseTraceFile(traceFile([right, wrong], 'VQA answers'));
    expect(parsed.map((t) => t.caseId)).toEqual(['a', 'b']);
    const [sa, sb] = parsed.map((t) => scoreTrace(t));
    expect(sa!.final).toMatchObject({ stepId: 's4', output: 'yes', reasonable: true, confirmed: true });
    expect(sb!.final).toMatchObject({ output: 'no', reasonable: false, confirmed: false });
    expect(sb!.loss).toBeGreaterThan(sa!.loss);
  });
});
