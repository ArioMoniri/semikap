/** Open state of a `<Term>` popover (src/components/ui/Term.tsx). */

export interface OpenState {
  open: boolean;
  /** Opened or kept open by a click (or Enter/Space): pointer leave does not close it. */
  pinned: boolean;
}
export type OpenEvent = 'enter' | 'leave' | 'focus' | 'blur' | 'click' | 'escape';

/**
 * Open state of a Term popover. Hover and focus open it; a click pins it open
 * or, when already pinned, closes it, so aria-expanded always matches what is
 * shown. A tap (enter, focus, click) pins it open. Leave closes an unpinned
 * popover; blur and Esc close any.
 */
export function termOpenReducer(s: OpenState, e: OpenEvent): OpenState {
  switch (e) {
    case 'enter':
    case 'focus':
      return s.open ? s : { open: true, pinned: false };
    case 'click':
      return s.open && s.pinned ? { open: false, pinned: false } : { open: true, pinned: true };
    case 'leave':
      return s.pinned ? s : { open: false, pinned: false };
    case 'blur':
    case 'escape':
      return { open: false, pinned: false };
  }
}
