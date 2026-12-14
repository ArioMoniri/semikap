/**
 * Evaluate › a comparison's Summary notes results scored with a label list
 * other than the one in use (#94 review). The logic is in
 * tests/label-lists.test.ts; this checks the note itself.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: {} }));

const { LabelListNote } = await import('../src/components/LabelListNote');

const rec = (stamp: Partial<BenchmarkRecord>) => ({ id: crypto.randomUUID(), ...stamp }) as BenchmarkRecord;

describe('the label list note', () => {
  it('says once that some results were scored with a different label list', () => {
    // No list is in use here; these were scored with one.
    const html = renderToStaticMarkup(createElement(LabelListNote, { records: [rec({ labelListId: 'a', labelSchemaHash: '0000abcd' }), rec({})] }));
    expect(html.match(/Some results were scored with a different label list\./g)).toHaveLength(1);
  });

  it('says nothing for results scored with the list in use, or for older results alone', () => {
    expect(renderToStaticMarkup(createElement(LabelListNote, { records: [rec({ labelListId: null }), rec({})] }))).toBe('');
    expect(renderToStaticMarkup(createElement(LabelListNote, { records: [rec({}), rec({})] }))).toBe('');
  });
});
