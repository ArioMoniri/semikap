/** µm/px with its objective equivalent (#263). */
import { describe, expect, it } from 'vitest';
import { mppText, objectiveEquivalent } from '../src/lib/pathology/magnification';

describe('objectiveEquivalent', () => {
  it('maps common scan resolutions to the objective they correspond to', () => {
    expect(objectiveEquivalent(0.25)).toBe('≈ 40× objective');
    expect(objectiveEquivalent(0.228)).toBe('≈ 40× objective');
    expect(objectiveEquivalent(0.499)).toBe('≈ 20× objective');
    expect(objectiveEquivalent(1)).toBe('≈ 10× objective');
    expect(objectiveEquivalent(4)).toBe('≈ 2.5× objective');
  });

  it('rounds a resolution far from any standard objective, and refuses nonsense', () => {
    expect(objectiveEquivalent(0.345)).toBe('≈ 29× objective');
    expect(objectiveEquivalent(0)).toBeNull();
    expect(objectiveEquivalent(Number.NaN)).toBeNull();
  });

  it('writes µm/px first, then the equivalent', () => {
    expect(mppText(4, 3)).toBe('4.000 µm/px (≈ 2.5× objective)');
    expect(mppText(0.25, 4)).toBe('0.2500 µm/px (≈ 40× objective)');
    expect(mppText(0.25, 3, 'from the slide file')).toBe('0.250 µm/px (≈ 40× objective, from the slide file)');
    expect(mppText(NaN, 3, 'not known')).toBe('NaN µm/px (not known)');
  });
});
