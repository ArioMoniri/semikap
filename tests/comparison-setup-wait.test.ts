/**
 * New comparison's Next and Run wait until the setup has settled (#106): a
 * press before the stored results are read, or before the address's starting
 * choices are applied, would be judged against a draft about to change and
 * be lost. The button stays disabled with a reason instead.
 */
import { describe, expect, it } from 'vitest';
import { nextWait } from '../src/lib/benchmark/comparison-setup';

const settled = { ready: true, pendingQuery: false, busy: null };

describe('nextWait', () => {
  it('lets Run be pressed once the results are read and the starting choices applied', () => {
    expect(nextWait('review', settled)).toBeNull();
    expect(nextWait('cases', settled)).toBeNull();
  });

  it('holds Run while the stored results are still being read', () => {
    expect(nextWait('review', { ...settled, ready: false })).toBe('Run is available once your results are read.');
    expect(nextWait('models', { ...settled, ready: false })).toBe('Next is available once your results are read.');
  });

  it('holds Run between the read and the starting choices from the address being applied', () => {
    // `#/evaluate/new/review?example=segmentation`: ready, but the example is not in the draft yet.
    expect(nextWait('review', { ...settled, pendingQuery: true })).toBe('Run is available once your results are read.');
  });

  it('says what is being done while the example is added', () => {
    expect(nextWait('review', { ready: true, pendingQuery: true, busy: 'Adding the example results…' })).toBe(
      'Adding the example results…'
    );
    expect(nextWait('review', { ...settled, busy: 'Adding the example results…' })).toBe('Adding the example results…');
  });
});
