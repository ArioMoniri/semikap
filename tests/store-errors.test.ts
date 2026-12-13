import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../src/lib/state/store';
import { mergeProblems } from '../src/lib/ui/notices';

/**
 * M5 (review of #138): the store keeps the latest 10 problems, but the counts
 * the status bar shows must be true: 15 identical errors are "15 times", and
 * 50 different ones are "50 problems".
 */
describe('error counts', () => {
  beforeEach(() => useAppStore.getState().clearErrors());

  it('keeps a true count for a message that happens more than 10 times', () => {
    for (let i = 0; i < 15; i++) useAppStore.getState().pushError('Export failed: disk full');
    const s = useAppStore.getState();
    expect(mergeProblems(s.errors)).toEqual([{ message: 'Export failed: disk full', count: 15 }]);
    expect(s.errorsEarlier).toBe(0);
  });

  it('keeps the latest 10 different problems and counts the earlier ones', () => {
    for (let i = 0; i < 50; i++) useAppStore.getState().pushError(`Problem ${i}`);
    const s = useAppStore.getState();
    expect(s.errors).toHaveLength(10);
    expect(s.errors.at(-1)!.message).toBe('Problem 49');
    expect(s.errors.length + s.errorsEarlier).toBe(50);
  });

  it('a repeat keeps its stack and kind, and moves to the end', () => {
    const { pushError } = useAppStore.getState();
    pushError('a', { stack: 'at a' });
    pushError('b');
    pushError('a', { kind: 'study' });
    const s = useAppStore.getState();
    expect(s.errors.map((e) => e.message)).toEqual(['b', 'a']);
    expect(s.errors[1]).toMatchObject({ message: 'a', count: 2, stack: 'at a', kind: 'study' });
  });

  it('a dropped problem that comes back is one problem, and keeps its count (N3)', () => {
    const { pushError } = useAppStore.getState();
    pushError('Disk full');
    pushError('Disk full');
    for (let i = 0; i < 10; i++) pushError(`Problem ${i}`);
    let s = useAppStore.getState();
    expect(s.errors.map((e) => e.message)).not.toContain('Disk full');
    expect(s.errors.length + s.errorsEarlier).toBe(11);
    pushError('Disk full');
    s = useAppStore.getState();
    // Still 11 different problems, and this one has happened 3 times.
    expect(s.errors.length + s.errorsEarlier).toBe(11);
    expect(s.errors.at(-1)).toMatchObject({ message: 'Disk full', count: 3 });
  });

  it('clearing every error forgets the earlier ones too', () => {
    for (let i = 0; i < 12; i++) useAppStore.getState().pushError(`Problem ${i}`);
    useAppStore.getState().clearErrors();
    expect(useAppStore.getState().errorsEarlier).toBe(0);
  });
});
