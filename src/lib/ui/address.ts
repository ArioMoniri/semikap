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
  /**
   * Write the app's state (`navHash`) to the address, as `apply` does, unless
   * the state only repeats an address: one the app read (`read`), or the one
   * its last redirect wrote. Such a state can be shown after the address
   * moved on (a redirect replaced the address it was read from; a link or a
   * typed address came while the redirect's state was still to be shown), and
   * writing it then would undo that move: false, nothing written (#300 CI).
   */
  mirror(update: { mode: 'push' | 'replace'; hash: string } | null, navHash: string, read: boolean): boolean;
}

export function addressTracker(env: AddressEnv): AddressTracker {
  let known = env.hash();
  /** The address the last redirect wrote, until the app's state for it is mirrored. */
  let redirected: string | null = null;
  const movedOn = (navHash: string) => {
    const now = env.hash();
    return now !== known && now !== navHash;
  };
  const apply = (update: { mode: 'push' | 'replace'; hash: string } | null) => {
    if (update?.mode === 'push') env.push(update.hash);
    else if (update) env.replace(update.hash);
    known = env.hash();
  };
  return {
    apply,
    read() {
      known = env.hash();
    },
    movedOn,
    redirect(hash, navHash) {
      if (movedOn(navHash)) return false;
      env.replace(hash);
      known = env.hash();
      redirected = known;
      return true;
    },
    mirror(update, navHash, read) {
      const repeat = read || navHash === redirected;
      if (navHash === redirected) redirected = null;
      if (repeat && env.hash() !== navHash) return false;
      apply(update);
      return true;
    },
  };
}
