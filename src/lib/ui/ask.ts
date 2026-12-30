/**
 * Yes-or-no questions answered in the app (#234), in place of
 * `window.confirm`: the macOS desktop app's WebView answers confirm() with
 * Cancel at once without showing anything. `ask` shows the question
 * (components/AskDialog.tsx) and resolves to the answer; the caller waits
 * for it before it closes or deletes anything.
 *
 * Questions wait in turn, first in first out: one asked while another is
 * on screen is shown once that one is answered, so each answer goes to the
 * question it was given for (an IDC download that finishes never takes over
 * the question of a local open). Focus goes back to what had it before the
 * first question once the last one closes, unless the app moved it meanwhile.
 */

import { create } from 'zustand';

export interface Question {
  /** Names the question for tests and the e2e helper (data-question on the dialog). */
  id: string;
  title: string;
  description: string;
  /** The button that goes ahead; names the action ("Delete profile"). */
  confirmLabel: string;
}

interface Pending {
  question: Question;
  resolve(yes: boolean): void;
}

interface AskState {
  /** Questions not answered yet; the first is on screen. */
  pending: Pending[];
  question: Question | null;
  /** Answer the question on screen (true: go ahead). Only its own question: a late call does nothing. */
  answer: ((yes: boolean) => void) | null;
  /** Counts the questions shown: a new one gets a new dialog (focus on Cancel again). */
  seq: number;
}

/** The question on screen. */
export const useAsk = create<AskState>(() => ({ pending: [], question: null, answer: null, seq: 0 }));

interface Focusable {
  focus(): void;
  isConnected: boolean;
}

/** What had focus before the first question of a run. */
let returnTo: Focusable | null = null;

function focused(): Focusable | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement as unknown as Partial<Focusable> | null;
  return el && typeof el.focus === 'function' ? (el as Focusable) : null;
}

/** After the dialog has gone: give focus back, unless something else has it now. */
function giveFocusBack(): void {
  const el = returnTo;
  returnTo = null;
  if (!el) return;
  setTimeout(() => {
    if (useAsk.getState().question) return; // a new question came meanwhile
    const now = typeof document === 'undefined' ? null : (document.activeElement as unknown as Partial<Focusable> | null);
    const lost = !now || now === (document.body as unknown) || !now.isConnected;
    if (lost && el.isConnected) el.focus();
  }, 0);
}

/** Show the first waiting question, or nothing. */
function showNext(): void {
  const head = useAsk.getState().pending[0];
  if (!head) {
    useAsk.setState({ question: null, answer: null });
    giveFocusBack();
    return;
  }
  let answered = false;
  const answer = (yes: boolean) => {
    if (answered) return;
    answered = true;
    useAsk.setState((s) => ({ pending: s.pending.filter((p) => p !== head) }));
    head.resolve(yes);
    showNext();
  };
  useAsk.setState((s) => ({ question: head.question, answer, seq: s.seq + 1 }));
}

/** Ask in the app; resolves to the answer. Waits behind questions already asked. */
export function ask(question: Question): Promise<boolean> {
  return new Promise((resolve) => {
    const first = useAsk.getState().pending.length === 0;
    if (first) returnTo = focused();
    useAsk.setState((s) => ({ pending: [...s.pending, { question, resolve }] }));
    if (first) showNext();
  });
}
