import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #234: deleting a profile asks in the app (lib/ui/ask.ts), not with
 * window.confirm (the macOS desktop app answers that with Cancel without
 * showing it). One question, also for the active profile with an open study
 * (two in a row let a double-click answer both, #234 review). Nothing is
 * left or deleted before the answer; Cancel changes nothing.
 */
const calls = vi.hoisted(() => ({ deleted: [] as string[] }));
vi.mock('../src/lib/state/profile-delete', () => ({
  deleteProfileAndData: async (id: string) => void calls.deleted.push(id),
}));

const { useAsk } = await import('../src/lib/ui/ask');
const { useAppStore } = await import('../src/lib/state/store');
const { deleteProfileWhenAsked } = await import('../src/lib/workspace/delete-profile');

const bob = { id: 'u_bob', name: 'Bob' };
const DESCRIPTION =
  'Its recent files, model lists, foundation-model settings and saved results are removed from this computer, with the stored models no other profile uses. This cannot be undone.';

async function asked() {
  await vi.waitFor(() => expect(useAsk.getState().question).not.toBeNull());
  return useAsk.getState().question!;
}

describe('deleting a profile asks in the app (#234)', () => {
  beforeEach(() => {
    useAsk.setState({ pending: [], question: null, answer: null });
    useAppStore.getState().setSegmentations([]);
    calls.deleted = [];
  });

  it('names the profile and what goes; the action button says Delete profile', async () => {
    const leave = vi.fn();
    const done = deleteProfileWhenAsked(bob, { active: false, leave });
    const q = await asked();
    expect(q.id).toBe('delete-profile');
    expect(q.title).toBe('Delete the profile Bob?');
    expect(q.description).toBe(DESCRIPTION);
    expect(q.confirmLabel).toBe('Delete profile');
    expect(calls.deleted).toEqual([]);
    useAsk.getState().answer!(true);
    await expect(done).resolves.toBe(true);
    expect(calls.deleted).toEqual(['u_bob']);
    expect(leave).not.toHaveBeenCalled();
  });

  it('a profile that is not active does not mention the open study', async () => {
    useAppStore.getState().setSegmentations([{ id: 'a' }] as never);
    const done = deleteProfileWhenAsked(bob, { active: false, leave: vi.fn() });
    expect((await asked()).description).toBe(DESCRIPTION);
    useAsk.getState().answer!(false);
    await done;
  });

  it('the active profile with segmentations: one question, which says the study is closed', async () => {
    useAppStore.getState().setSegmentations([{ id: 'a' }, { id: 'b' }] as never);
    const leave = vi.fn();
    const done = deleteProfileWhenAsked(bob, { active: true, leave });
    const q = await asked();
    expect(q.title).toBe('Delete the profile Bob?');
    expect(q.description).toBe(`${DESCRIPTION} The open study has 2 segmentations; they are closed.`);
    useAsk.getState().answer!(true);
    await expect(done).resolves.toBe(true);
    // No second question.
    expect(useAsk.getState().question).toBeNull();
    expect(calls.deleted).toEqual(['u_bob']);
  });

  it('one segmentation is said in the singular', async () => {
    useAppStore.getState().setSegmentations([{ id: 'a' }] as never);
    const done = deleteProfileWhenAsked(bob, { active: true, leave: vi.fn() });
    expect((await asked()).description).toBe(`${DESCRIPTION} The open study has 1 segmentation; it is closed.`);
    useAsk.getState().answer!(false);
    await done;
  });

  it('Cancel deletes nothing and keeps the active profile', async () => {
    useAppStore.getState().setSegmentations([{ id: 'a' }] as never);
    const leave = vi.fn();
    const done = deleteProfileWhenAsked(bob, { active: true, leave });
    await asked();
    useAsk.getState().answer!(false);
    await expect(done).resolves.toBe(false);
    expect(calls.deleted).toEqual([]);
    expect(leave).not.toHaveBeenCalled();
    expect(useAppStore.getState().segmentations).toHaveLength(1);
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
