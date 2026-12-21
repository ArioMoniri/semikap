/**
 * Yes-or-no questions answered in the app (#234), in place of
 * `window.confirm`: the macOS desktop app's WebView answers confirm() with
 * Cancel at once without showing anything. `ask` shows the question
 * (components/AskDialog.tsx) and resolves to the answer; the caller waits
 * for it before it closes or deletes anything.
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

interface AskState {
  question: Question | null;
  /** Answer the open question (true: go ahead). */
  answer: ((yes: boolean) => void) | null;
  /** Counts the questions asked: a new one gets a new dialog (focus on Cancel again). */
  seq: number;
}

/** The question on screen. */
export const useAsk = create<AskState>(() => ({ question: null, answer: null, seq: 0 }));

/** Ask in the app; resolves to the answer. A question still open is answered with Cancel. */
export function ask(question: Question): Promise<boolean> {
  useAsk.getState().answer?.(false);
  return new Promise((resolve) => {
    const answer = (yes: boolean) => {
      if (useAsk.getState().answer === answer) useAsk.setState({ question: null, answer: null });
      resolve(yes);
    };
    useAsk.setState((s) => ({ question, answer, seq: s.seq + 1 }));
  });
}
