import { beforeEach, describe, expect, it } from 'vitest';
import { ask, useAsk, type Question } from '../src/lib/ui/ask';

/** #234: the in-app question that replaces window.confirm. */
const q: Question = { id: 'close-study', title: 'Close the open study?', description: 'It has 1 segmentation.', confirmLabel: 'Close study' };

describe('ask (#234)', () => {
  beforeEach(() => useAsk.setState({ question: null, answer: null }));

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

  it('a new question answers the one still open with Cancel', async () => {
    const first = ask(q);
    const second = ask({ ...q, id: 'delete-profile' });
    await expect(first).resolves.toBe(false);
    expect(useAsk.getState().question?.id).toBe('delete-profile');
    useAsk.getState().answer!(true);
    await expect(second).resolves.toBe(true);
  });
});
