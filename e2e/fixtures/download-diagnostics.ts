import type { Page } from '@playwright/test';

/**
 * What a test can say when a download it started never comes (#274: twice on
 * CI the measurements "Download (JSON)" button took focus and no download
 * came; never in about 60 runs here, with CPU throttling and two workers).
 * The page side is recorded from before the app loads, only for the failure
 * message:
 *  - each pointer and mouse event of the click (type, target, whether it
 *    reached the window again after the page handled it, whether it was
 *    cancelled), so a click that never reached the button shows;
 *  - each download link the page clicked (`a.download` and the address
 *    scheme only) and each object URL it made and revoked, so a handler that
 *    never ran, or a link the browser dropped, shows;
 *  - page errors, and at failure what has focus, what is inert and which
 *    dialogs are open.
 * Element names are the app's own labels (button text, test ids), never the
 * text of a table, a file name or anything about a study.
 */

declare global {
  interface Window {
    /** "<ms since the page loaded> <what happened>", the latest 200. */
    __downloadNotes?: string[];
  }
}

/** Start recording; call before the page is opened. Returns `explain(err)` for the failure message. */
export async function watchDownloads(page: Page): Promise<{
  explain(err: unknown, step: string): Promise<never>;
}> {
  const errors: string[] = [];
  const downloads: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message.split('\n')[0]!.slice(0, 200)));
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  await page.addInitScript(() => {
    if (window.__downloadNotes) return;
    const notes: string[] = [];
    window.__downloadNotes = notes;
    const note = (what: string) => {
      notes.push(`${Math.round(performance.now())} ${what}`);
      if (notes.length > 200) notes.shift();
    };
    const name = (el: EventTarget | null): string => {
      if (!(el instanceof Element)) return el === window ? 'window' : el === document ? 'document' : String(el);
      const tag = el.tagName.toLowerCase();
      const button = el.closest('button, [role="menuitem"], a');
      const label = button ? (button.getAttribute('aria-label') ?? button.textContent ?? '').trim().slice(0, 40) : '';
      const testid = el.closest('[data-testid]')?.getAttribute('data-testid');
      return `${tag}${button && button !== el ? ` in ${button.tagName.toLowerCase()}` : ''}${label ? ` "${label}"` : ''}${testid ? ` [${testid}]` : ''}`;
    };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const seen = new WeakSet<Event>();
      window.addEventListener(
        type,
        (e) => {
          seen.add(e);
          note(`${type} on ${name(e.target)}${e.isTrusted ? '' : ' (synthetic)'}`);
        },
        true
      );
      window.addEventListener(type, (e) => {
        if (seen.has(e)) note(`${type} back at window${e.defaultPrevented ? ', cancelled' : ''}`);
      });
    }
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.hasAttribute('download'))
        note(`download link clicked: ${this.download} (${this.href.split(':')[0]}, ${this.isConnected ? 'in' : 'not in'} the page)`);
      return click.call(this);
    };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    let made = 0;
    URL.createObjectURL = (o: Blob | MediaSource) => {
      made++;
      if (o instanceof Blob && o.type && !o.type.startsWith('image/') && !o.type.includes('dicom'))
        note(`object URL ${made} made for ${o.type}, ${o.size} bytes`);
      return create(o);
    };
    URL.revokeObjectURL = (u: string) => {
      note('object URL revoked');
      revoke(u);
    };
    window.addEventListener('error', (e) => note(`error: ${String(e.message).slice(0, 120)}`));
    window.addEventListener('unhandledrejection', (e) => note(`unhandled rejection: ${String(e.reason).slice(0, 120)}`));
  });

  return {
    async explain(err: unknown, step: string): Promise<never> {
      const e = err instanceof Error ? err : new Error(String(err));
      const page_ = await page
        .evaluate(() => {
          const describe = (el: Element | null) =>
            !el ? 'nothing' : `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? ` "${el.getAttribute('aria-label')}"` : el.tagName === 'BUTTON' ? ` "${(el.textContent ?? '').trim().slice(0, 40)}"` : ''}`;
          return {
            focus: describe(document.activeElement),
            inert: Array.from(document.querySelectorAll('[inert]')).map(describe),
            dialogs: Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')).map(describe),
            bodyPointerEvents: getComputedStyle(document.body).pointerEvents,
            now: Math.round(performance.now()),
            notes: (window.__downloadNotes ?? []).slice(-60),
          };
        })
        .catch((x) => `could not be read (${(x as Error).message.split('\n')[0]})`);
      e.message += `\ndownload diagnostics (${step}): ${JSON.stringify({ downloadsSeen: downloads, pageErrors: errors, page: page_ }, null, 1)}`;
      throw e;
    },
  };
}
