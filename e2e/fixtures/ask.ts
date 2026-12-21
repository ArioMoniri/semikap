import type { Page } from '@playwright/test';

/**
 * Answers the app's own questions (lib/ui/ask.ts: Close the open study?,
 * Delete the profile …?, Forget … records?), as `page.on('dialog')` answers
 * the browser's. They replaced window.confirm (#234), which the macOS
 * desktop app answers with Cancel without showing it.
 *
 * Each question is recorded (`asked`, kept across reloads) and answered with
 * `state.answer` at the moment it appears: 'confirm' clicks its action button
 * (once it acts: it does nothing for a moment after the dialog opens),
 * 'cancel' clicks Cancel, null leaves it on screen for the test to answer.
 */
export interface Questions {
  asked: { id: string; text: string }[];
  answer: 'confirm' | 'cancel' | null;
}

const watched = new WeakMap<Page, Questions>();

/** Start answering the page's questions (idempotent per page: returns the same state). */
export async function answerQuestions(page: Page, answer: Questions['answer'] = 'confirm'): Promise<Questions> {
  const known = watched.get(page);
  if (known) {
    known.answer = answer;
    return known;
  }
  const state: Questions = { asked: [], answer };
  watched.set(page, state);
  await page.exposeFunction('__e2eQuestion', (id: string, text: string) => {
    state.asked.push({ id, text });
    return state.answer;
  });
  const watch = () => {
    const w = window as unknown as { __e2eQuestion(id: string, text: string): Promise<string | null>; __e2eWatching?: boolean };
    if (w.__e2eWatching) return;
    w.__e2eWatching = true;
    const seen = new WeakSet<Element>();
    const check = () => {
      for (const d of Array.from(document.querySelectorAll('[data-question]'))) {
        if (seen.has(d)) continue;
        seen.add(d);
        void w.__e2eQuestion(d.getAttribute('data-question') ?? '', d.textContent ?? '').then((a) => {
          if (!a) return;
          // The action button does nothing for a moment after the dialog opens (aria-disabled meanwhile).
          const press = () => {
            const b = d.querySelector(`[data-answer="${a}"]`) as HTMLElement | null;
            if (!b || !d.isConnected) return;
            if (b.getAttribute('aria-disabled') === 'true') return void setTimeout(press, 50);
            b.click();
          };
          press();
        });
      }
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
    check();
  };
  await page.addInitScript(watch);
  // Already on a page: watch it too.
  if (page.url() !== 'about:blank') await page.evaluate(watch);
  return state;
}
