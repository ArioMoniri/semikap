import { describe, expect, it } from 'vitest';
import { opensShortcuts, shellShortcuts } from '../src/lib/ui/shortcuts';

const key = { key: '?', ctrlKey: false, metaKey: false, altKey: false, targetIsEditable: false, fromFrame: false };

describe('the ? key', () => {
  it('opens Keyboard shortcuts', () => {
    expect(opensShortcuts(key)).toBe(true);
  });

  it('is typed, not acted on, in a field', () => {
    expect(opensShortcuts({ ...key, targetIsEditable: true })).toBe(false);
  });

  it('is left to the viewer when it comes from the viewer frame', () => {
    expect(opensShortcuts({ ...key, fromFrame: true })).toBe(false);
  });

  it('ignores other keys, modifiers and key repeat', () => {
    expect(opensShortcuts({ ...key, key: '/' })).toBe(false);
    expect(opensShortcuts({ ...key, ctrlKey: true })).toBe(false);
    expect(opensShortcuts({ ...key, metaKey: true })).toBe(false);
    expect(opensShortcuts({ ...key, altKey: true })).toBe(false);
    expect(opensShortcuts({ ...key, repeat: true })).toBe(false);
  });
});

describe('the shortcut list', () => {
  it('names Option on a Mac and Alt elsewhere, and lists ?', () => {
    const mac = shellShortcuts(true);
    const pc = shellShortcuts(false);
    expect(mac.find((s) => s.what === 'Settings')?.keys).toEqual(['Option', 'Shift', '0']);
    expect(pc.find((s) => s.what === 'Settings')?.keys).toEqual(['Alt', 'Shift', '0']);
    expect(mac[0]?.keys).toEqual(['⌘', 'K']);
    expect(pc[0]?.keys).toEqual(['Ctrl', 'K']);
    expect(pc.some((s) => s.keys.join() === '?')).toBe(true);
    for (const s of pc) expect(s.what.length).toBeLessThanOrEqual(120);
  });
});
