import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ask, useAsk, type Question } from '../src/lib/ui/ask';

/** #234: the in-app question that replaces window.confirm. */
const q: Question = { id: 'close-study', title: 'Close the open study?', description: 'It has 1 segmentation.', confirmLabel: 'Close study' };

describe('ask (#234)', () => {
  beforeEach(() => useAsk.setState({ pending: [], question: null, answer: null }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows the question until it is answered, then resolves to the answer', async () => {
    const yes = ask(q);
    expect(useAsk.getState().question).toEqual(q);
    useAsk.getState().answer!(true);
    await expect(yes).resolves.toBe(true);
    expect(useAsk.getState().question).toBeNull();
    const no = ask(q);
    useAsk.getState().answer!(false);
    await expect(no).resolves.toBe(false);
  });

  it('questions wait in turn, first in first out: each is answered by its own dialog (#234 review)', async () => {
    const order: string[] = [];
    const first = ask(q).then((a) => order.push(`first ${a}`));
    const second = ask({ ...q, id: 'delete-profile', title: 'Delete the profile Bob?' });
    void second.then((a) => order.push(`second ${a}`));
    // The second waits: the first is still on screen.
    expect(useAsk.getState().question?.id).toBe('close-study');
    const seq = useAsk.getState().seq;
    const answerFirst = useAsk.getState().answer!;
    answerFirst(true);
    await first;
    expect(useAsk.getState().question?.id).toBe('delete-profile');
    // A new dialog for the new question.
    expect(useAsk.getState().seq).toBe(seq + 1);
    // A late second answer from the first dialog does not answer the second question.
    answerFirst(true);
    expect(useAsk.getState().question?.id).toBe('delete-profile');
    useAsk.getState().answer!(false);
    await expect(second).resolves.toBe(false);
    expect(order).toEqual(['first true', 'second false']);
    expect(useAsk.getState().question).toBeNull();
  });

  it('gives focus back to what had it before the first question, once the last one closes', async () => {
    vi.useFakeTimers();
    const el = (name: string) => ({ name, isConnected: true, focus: vi.fn() });
    const trigger = el('trigger');
    const doc = { activeElement: trigger as unknown, body: { name: 'body' } };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('HTMLElement', Object);
    const first = ask(q);
    doc.activeElement = el('cancel of the first dialog');
    const second = ask({ ...q, id: 'delete-profile' });
    useAsk.getState().answer!(false);
    await first;
    vi.runAllTimers();
    expect(trigger.focus).not.toHaveBeenCalled(); // a question is still open
    doc.activeElement = doc.body; // the dialog went away with its focused button
    useAsk.getState().answer!(false);
    await second;
    vi.runAllTimers();
    expect(trigger.focus).toHaveBeenCalledTimes(1);
  });

  it('does not take focus from where the app put it meanwhile', async () => {
    vi.useFakeTimers();
    const trigger = { isConnected: true, focus: vi.fn() };
    const doc = { activeElement: trigger as unknown, body: {} };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('HTMLElement', Object);
    const answer = ask(q);
    doc.activeElement = { isConnected: true, focus: vi.fn() }; // e.g. the profile menu button
    useAsk.getState().answer!(true);
    await answer;
    vi.runAllTimers();
    expect(trigger.focus).not.toHaveBeenCalled();
  });
});
