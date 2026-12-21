import { describe, expect, it } from 'vitest';
import { confirmArmed, CONFIRM_ARM_MS, holdInert } from '../src/components/ui/modal';

/** A stand-in element with the attribute calls holdInert uses. */
function el() {
  const attrs = new Set<string>();
  return {
    hasAttribute: (a: string) => attrs.has(a),
    setAttribute: (a: string) => void attrs.add(a),
    removeAttribute: (a: string) => void attrs.delete(a),
    inert: () => attrs.has('inert'),
  };
}

describe('modal layers (#234 review)', () => {
  it('the app stays inert while any layer is up, whichever closes first', () => {
    const app = el();
    const lower = holdInert([app as never]);
    const upper = holdInert([app as never]);
    lower(); // the lower dialog closes first
    expect(app.inert()).toBe(true);
    upper();
    expect(app.inert()).toBe(false);
  });

  it('an element made inert by someone else stays inert', () => {
    const other = el();
    other.setAttribute('inert');
    const release = holdInert([other as never]);
    release();
    expect(other.inert()).toBe(true);
  });

  it('releasing twice does not undo another layer', () => {
    const app = el();
    const a = holdInert([app as never]);
    const b = holdInert([app as never]);
    a();
    a();
    expect(app.inert()).toBe(true);
    b();
    expect(app.inert()).toBe(false);
  });

  it('a confirm button does nothing for 400 ms after its dialog opens (a click meant for the dialog before)', () => {
    expect(CONFIRM_ARM_MS).toBe(400);
    expect(confirmArmed(1000, 1000)).toBe(false);
    expect(confirmArmed(1000, 1399)).toBe(false);
    expect(confirmArmed(1000, 1400)).toBe(true);
  });
});
