import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAsk } from '../src/lib/ui/ask';
import { askToForgetRecords } from '../src/lib/monitor/forget';

/**
 * #234: Monitoring's Forget records asks in the app (lib/ui/ask.ts), not
 * with window.confirm (the macOS desktop app answers that with Cancel
 * without showing it).
 */
async function asked() {
  await vi.waitFor(() => expect(useAsk.getState().question).not.toBeNull());
  return useAsk.getState().question!;
}

describe('Forget records asks in the app (#234)', () => {
  beforeEach(() => useAsk.setState({ pending: [], question: null, answer: null }));

  it('says how many records go and that the audit log keeps a note; the action button says Forget records', async () => {
    const answer = askToForgetRecords(2);
    const q = await asked();
    expect(q.id).toBe('forget-records');
    expect(q.title).toBe('Forget 2 records on this device?');
    expect(q.description).toContain('The audit log keeps a record that they were removed (count and hash, no content).');
    expect(q.confirmLabel).toBe('Forget records');
    useAsk.getState().answer!(true);
    await expect(answer).resolves.toBe(true);
  });

  it('Cancel answers no', async () => {
    const answer = askToForgetRecords(1);
    expect((await asked()).title).toBe('Forget 1 record on this device?');
    useAsk.getState().answer!(false);
    await expect(answer).resolves.toBe(false);
    expect(useAsk.getState().question).toBeNull();
  });

  it('nothing to forget: no question', async () => {
    await expect(askToForgetRecords(0)).resolves.toBe(true);
    expect(useAsk.getState().question).toBeNull();
  });
});
