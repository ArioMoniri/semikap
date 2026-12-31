/**
 * A review decision records the display settings of the open slide (#286):
 * the slide's colour profile, on or off, and brightness, contrast and gamma,
 * so a reviewer's view can be set up again (docs/PATHOLOGY.md). The results
 * page's queue and the viewer's review bar record through the same callback,
 * which builds its item with `decisionItem`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { displayRecord } from '../src/lib/pathology/display';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, recordReviewDecision, type Study } from '../src/lib/plan/study';
import { decisionItem, useReviewSession } from '../src/lib/state/review-session';

const ctx = { actor: 'Dr P', now: '2026-12-30T10:00:00.000Z' };

function plan(domain: 'radiology' | 'pathology'): AnalysisPlan {
  return draftPlan({
    title: 'Display record',
    domain,
    intendedUse: 'Record how the slide was shown.',
    population: { description: 'Made-up', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
}

/** A study with one locked version, as far as recordReviewDecision reads it. */
async function locked(domain: 'radiology' | 'pathology'): Promise<Study> {
  const s = await createStudy(plan(domain), { ...ctx, id: `study_display_${domain}` });
  return { ...s, versions: [{ version: 1, plan: plan(domain), lockSha256: 'a'.repeat(64) } as Study['versions'][number]] };
}

afterEach(() => useReviewSession.getState().setDisplay(null));

describe('review decisions record the display settings (#286)', () => {
  it('a pathology decision carries the open slide’s colour profile, brightness, contrast and gamma', async () => {
    const shown = displayRecord(true, { colourProfile: true, brightness: 0.1, contrast: 1.25, gamma: 0.8 });
    useReviewSession.getState().setDisplay(shown);
    const study = await locked('pathology');
    const item = decisionItem(study, 1, 'unit:control:-:slide-1', 'category', 'reference-correct');
    expect(item).toEqual({
      itemId: 'unit:control:-:slide-1',
      version: 1,
      decision: 'category',
      category: 'reference-correct',
      display: { colourProfile: 'applied', brightness: 0.1, contrast: 1.25, gamma: 0.8 },
    });
    const s = await recordReviewDecision(study, item, ctx);
    const r = s.audit.at(-1)!;
    expect(r.kind).toBe('review.decided');
    expect(r.data.display).toEqual({ colourProfile: 'applied', brightness: 0.1, contrast: 1.25, gamma: 0.8 });
  });

  it('a slide without a profile records "none-in-file"; the profile switched off records "not-applied"', async () => {
    const study = await locked('pathology');
    useReviewSession.getState().setDisplay(displayRecord(false, { colourProfile: true, brightness: 0, contrast: 1, gamma: 1 }));
    expect(decisionItem(study, 1, 'x', 'first-look', 'finding').display).toEqual({ colourProfile: 'none-in-file', brightness: 0, contrast: 1, gamma: 1 });
    useReviewSession.getState().setDisplay(displayRecord(true, { colourProfile: false, brightness: -0.2, contrast: 1, gamma: 1 }));
    expect(decisionItem(study, 1, 'x', 'first-look', 'finding').display).toEqual({ colourProfile: 'not-applied', brightness: -0.2, contrast: 1, gamma: 1 });
  });

  it('records a copy: moving a slider after the decision does not change it', async () => {
    const study = await locked('pathology');
    useReviewSession.getState().setDisplay(displayRecord(true, { colourProfile: true, brightness: 0, contrast: 1, gamma: 1 }));
    const item = decisionItem(study, 1, 'x', 'category', 'subtle');
    useReviewSession.getState().setDisplay(displayRecord(true, { colourProfile: false, brightness: 0.3, contrast: 1, gamma: 1 }));
    expect(item.display).toEqual({ colourProfile: 'applied', brightness: 0, contrast: 1, gamma: 1 });
  });

  it('with no slide open, or for a radiology study, the display is null', async () => {
    expect(decisionItem(await locked('pathology'), 1, 'x', 'category', 'subtle').display).toBeNull();
    useReviewSession.getState().setDisplay(displayRecord(true, { colourProfile: true, brightness: 0.1, contrast: 1, gamma: 1 }));
    expect(decisionItem(await locked('radiology'), 1, 'x', 'category', 'subtle').display).toBeNull();
  });

  it('clearing the queue keeps the open slide’s display: it belongs to the viewer', () => {
    const shown = displayRecord(true, { colourProfile: true, brightness: 0, contrast: 1, gamma: 1 });
    useReviewSession.getState().setDisplay(shown);
    useReviewSession.getState().clear();
    expect(useReviewSession.getState().display).toEqual(shown);
  });
});
