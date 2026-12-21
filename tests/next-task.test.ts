import { describe, expect, it, vi } from 'vitest';

/**
 * nextTask (#240): resolves in a later task, through one message channel
 * for every call. Making a channel per call once took 105 ms on a busy
 * machine, inside the open it was meant to split up.
 */
describe('nextTask', () => {
  it('uses one channel for every call, and resolves in the order asked', async () => {
    vi.resetModules();
    const Real = MessageChannel;
    let made = 0;
    vi.stubGlobal(
      'MessageChannel',
      class extends Real {
        constructor() {
          super();
          made++;
        }
      }
    );
    try {
      const { nextTask } = await import('../src/lib/ohif/next-task');
      const order: number[] = [];
      await Promise.all([1, 2, 3, 4].map((i) => nextTask().then(() => order.push(i))));
      await nextTask();
      expect(order).toEqual([1, 2, 3, 4]);
      expect(made).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves after the current task, not in it', async () => {
    const { nextTask } = await import('../src/lib/ohif/next-task');
    let after = false;
    const p = nextTask().then(() => (after = true));
    await Promise.resolve();
    expect(after).toBe(false);
    await p;
    expect(after).toBe(true);
  });
});
