/**
 * The address bar, as the app writes and reads it (shell/useNav.ts).
 *
 * User moves (a click, a shortcut, the palette) and normalisations are always
 * written, as before. Only a redirect, a page correcting the step it shows
 * (New comparison's "this step needs an earlier choice"), checks first
 * whether the address moved on outside the app: a link opened, Back, a typed
 * hash, whose hashchange is still to come. Then that address wins and the
 * redirect is dropped; the page checks again once the address is shown.
 *
 * Pure apart from the environment it is given; tests/address.test.ts.
 */

export interface AddressEnv {
  /** The current hash (`#/evaluate/new/cases`). */
  hash(): string;
  push(hash: string): void;
  replace(hash: string): void;
}

export interface AddressTracker {
  /** Write a user move or a normalisation (`historyUpdate`'s result): never skipped. */
  apply(update: { mode: 'push' | 'replace'; hash: string } | null): void;
  /** The app has read the address (its hashchange was handled). */
  read(): void;
  /**
   * The address changed outside the app and the app has not read it yet. An
   * address that already names `navHash` (what the app shows) has not moved
   * on, so a write that bypassed the tracker cannot leave this stuck on true.
   */
  movedOn(navHash: string): boolean;
  /** A redirect: replace the address with `hash` unless it moved on (then false, nothing written). */
  redirect(hash: string, navHash: string): boolean;
}

export function addressTracker(env: AddressEnv): AddressTracker {
  let known = env.hash();
  const movedOn = (navHash: string) => {
    const now = env.hash();
    return now !== known && now !== navHash;
  };
  return {
    apply(update) {
      if (update?.mode === 'push') env.push(update.hash);
      else if (update) env.replace(update.hash);
      known = env.hash();
    },
    read() {
      known = env.hash();
    },
    movedOn,
    redirect(hash, navHash) {
      if (movedOn(navHash)) return false;
      env.replace(hash);
      known = env.hash();
      return true;
    },
  };
}
