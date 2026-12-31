/**
 * The keyboard shortcuts the shell offers, as the Keyboard shortcuts dialog
 * lists them, and the `?` key that opens it (UX spec §3.6, §6). Pure, so the
 * key rules are unit-tested (tests/shortcuts.test.ts).
 */

export interface Shortcut {
  /** Keys pressed together, as labels ("Alt", "Shift", "1"). */
  keys: string[];
  what: string;
}

/** Shell shortcuts (src/lib/ui/workspace.ts viewForShortcut, commands.ts paletteKeyAction). */
export function shellShortcuts(isMac: boolean): Shortcut[] {
  const alt = isMac ? 'Option' : 'Alt';
  return [
    { keys: [isMac ? '⌘' : 'Ctrl', 'K'], what: 'Search or run a command (works in fields too)' },
    { keys: ['?'], what: 'Show this list (not while typing in a field)' },
    { keys: [alt, 'Shift', '1'], what: 'Review › Radiology' },
    { keys: [alt, 'Shift', '2'], what: 'Review › Pathology' },
    { keys: [alt, 'Shift', '3'], what: 'Evaluate' },
    { keys: [alt, 'Shift', '4'], what: 'Library' },
    { keys: [alt, 'Shift', '5'], what: 'Monitor' },
    { keys: [alt, 'Shift', '0'], what: 'Settings' },
    { keys: ['Up', 'Down'], what: 'Move between workspace buttons in the rail' },
    { keys: ['Left', 'Right'], what: 'Move between tabs and slide tools; resize a panel when its divider has focus' },
    { keys: ['[', ']'], what: 'Pathology, slide focused: turn the slide 90° left or right' },
    { keys: ['M'], what: 'Pathology, slide focused: mirror the slide left to right' },
    { keys: ['Z'], what: 'Pathology, slide focused: magnifier lens on or off' },
    { keys: ['Esc'], what: 'Close a dialog, sheet or the command palette' },
  ];
}

/**
 * Whether a key press opens the Keyboard shortcuts dialog: `?` with no
 * Ctrl, ⌘ or Alt (Shift is how most layouts type it). Never while typing in
 * a field, and never for keys from the viewer's frame: the shell hears those
 * only so Ctrl+K and Alt+Shift+digit work there, and the viewer keeps its own.
 */
export function opensShortcuts(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  targetIsEditable: boolean;
  fromFrame: boolean;
}): boolean {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return false;
  return !e.targetIsEditable && !e.fromFrame;
}

/** Roles of custom fields that take typed text, as an input does. */
const TEXT_ROLES = /^(textbox|combobox|searchbox|spinbutton)$/;

/**
 * Whether a key event's target takes typed text (an input, a text area, a
 * select, a contenteditable or an element with a text-entry role): typing in
 * a field never triggers a shortcut. Duck-typed rather than `instanceof
 * HTMLElement`, because events from the OHIF iframe carry that frame's own
 * element classes.
 */
export function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as {
    tagName?: unknown;
    isContentEditable?: boolean;
    getAttribute?(name: string): string | null;
  } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  return role !== null && TEXT_ROLES.test(role.trim().toLowerCase());
}
