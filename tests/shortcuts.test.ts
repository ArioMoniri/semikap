import { describe, expect, it } from 'vitest';
import { isEditableTarget, opensShortcuts, shellShortcuts } from '../src/lib/ui/shortcuts';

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

describe('the slide turn and mirror keys (#287 PV1)', () => {
  it('lists [ ] and M for the focused slide, and never R, F, J or K', () => {
    const list = shellShortcuts(false);
    const turnKeys = list.find((s) => s.keys.join() === '[,]');
    const mirrorKeys = list.find((s) => s.keys.join() === 'M');
    expect(turnKeys?.what).toMatch(/turn the slide/i);
    expect(mirrorKeys?.what).toMatch(/mirror the slide/i);
    // The lens is Z (#368); L is the Freehand mark tool.
    expect(list.find((s) => s.keys.join() === 'Z')?.what).toMatch(/magnifier lens/i);
    for (const s of list) {
      for (const k of ['R', 'F', 'J', 'K']) {
        // Ctrl/Cmd+K is the command palette; a bare K is reserved.
        if (s.keys.length === 1) expect(s.keys[0], s.what).not.toBe(k);
      }
    }
  });
});

describe('isEditableTarget', () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) => ({
    tagName,
    isContentEditable,
    getAttribute: (n: string) => attrs[n] ?? null,
  });

  it('counts inputs, text areas, selects and contenteditable', () => {
    for (const t of ['INPUT', 'TEXTAREA', 'SELECT'])
      expect(isEditableTarget(el(t) as never), t).toBe(true);
    expect(isEditableTarget(el('DIV', {}, true) as never)).toBe(true);
  });

  it('counts custom fields by their text-entry role', () => {
    for (const role of ['textbox', 'combobox', 'searchbox', 'Searchbox ']) {
      expect(isEditableTarget(el('DIV', { role }) as never), role).toBe(true);
    }
  });

  it('does not count buttons, links or the page', () => {
    expect(isEditableTarget(el('BUTTON') as never)).toBe(false);
    expect(isEditableTarget(el('DIV', { role: 'button' }) as never)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({} as never)).toBe(false);
  });
});
