import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #234: deleting a profile asks in the app (lib/ui/ask.ts), not with
 * window.confirm (the macOS desktop app answers that with Cancel without
 * showing it). Nothing is left or deleted before the answer; Cancel changes nothing.
 */
const calls = vi.hoisted(() => ({ deleted: [] as string[], leaveAnswer: true, leaveAsked: [] as string[] }));
vi.mock('../src/lib/state/profile-delete', () => ({
  deleteProfileAndData: async (id: string) => void calls.deleted.push(id),
}));
vi.mock('../src/lib/ohif/session', () => ({
  confirmCloseStudy: async (action: string) => {
    calls.leaveAsked.push(action);
    return calls.leaveAnswer;
  },
}));

const { useAsk } = await import('../src/lib/ui/ask');
const { deleteProfileWhenAsked } = await import('../src/lib/workspace/delete-profile');

const bob = { id: 'u_bob', name: 'Bob' };

async function asked() {
  await vi.waitFor(() => expect(useAsk.getState().question).not.toBeNull());
  return useAsk.getState().question!;
}

describe('deleting a profile asks in the app (#234)', () => {
  beforeEach(() => {
    useAsk.setState({ question: null, answer: null });
    calls.deleted = [];
    calls.leaveAsked = [];
    calls.leaveAnswer = true;
  });

  it('names the profile and what goes; the action button says Delete profile', async () => {
    const leave = vi.fn();
    const done = deleteProfileWhenAsked(bob, { active: false, leave });
    const q = await asked();
    expect(q.id).toBe('delete-profile');
    expect(q.title).toBe('Delete the profile Bob?');
    expect(q.description).toContain('This cannot be undone.');
    expect(q.confirmLabel).toBe('Delete profile');
    expect(calls.deleted).toEqual([]);
    useAsk.getState().answer!(true);
    await expect(done).resolves.toBe(true);
    expect(calls.deleted).toEqual(['u_bob']);
    // Not the active profile: nothing is left, no study question.
    expect(leave).not.toHaveBeenCalled();
    expect(calls.leaveAsked).toEqual([]);
  });

  it('Cancel deletes nothing and keeps the active profile', async () => {
    const leave = vi.fn();
    const done = deleteProfileWhenAsked(bob, { active: true, leave });
    await asked();
    useAsk.getState().answer!(false);
    await expect(done).resolves.toBe(false);
    expect(calls.deleted).toEqual([]);
    expect(leave).not.toHaveBeenCalled();
  });

  it('the active profile: the study question comes first; keeping the study deletes nothing and asks nothing more', async () => {
    calls.leaveAnswer = false;
    const leave = vi.fn();
    await expect(deleteProfileWhenAsked(bob, { active: true, leave })).resolves.toBe(false);
    expect(calls.leaveAsked).toEqual(['Deleting the active profile']);
    expect(useAsk.getState().question).toBeNull();
    expect(calls.deleted).toEqual([]);
    expect(leave).not.toHaveBeenCalled();
  });

  it('the active profile, Delete profile: it is left first, then deleted', async () => {
    const order: string[] = [];
    const leave = vi.fn(() => void order.push(`leave (deleted: ${calls.deleted.length})`));
    const done = deleteProfileWhenAsked(bob, { active: true, leave });
    await asked();
    expect(leave).not.toHaveBeenCalled();
    useAsk.getState().answer!(true);
    await expect(done).resolves.toBe(true);
    expect(order).toEqual(['leave (deleted: 0)']);
    expect(calls.deleted).toEqual(['u_bob']);
  });
});
