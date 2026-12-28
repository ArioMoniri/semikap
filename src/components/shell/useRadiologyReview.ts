/**
 * Opens review-queue items in the radiology viewer (#258 Q2): on the series
 * shown, at the slice or instance of the item's first box, with the
 * reference and each product as V1's read-only overlays
 * (`OhifBridge.showFindings`). In blind mode, before the first look, only the
 * slice is shown. What it did goes to the review bar.
 */
import { useEffect } from 'react';
import { pseudonym } from '../../lib/benchmark/export-privacy';
import { ohifBridge } from '../../lib/ohif/instance';
import { revealed, useReviewSession } from '../../lib/state/review-session';
import { useAppStore } from '../../lib/state/store';
import { radiologyOpen, withinTime } from '../../lib/study/review-open';
import { profileSalt } from '../../lib/workspace/profiles';

/** Open one item; exported for the unit test. Reports to the review bar within {@link withinTime}'s limit. */
export async function openRadiologyItem(req: { index: number; seq: number }): Promise<void> {
  const t0 = performance.now();
  const st = useReviewSession.getState();
  const report = (ok: boolean, text: string) => {
    // A newer request replaced this one.
    if (useReviewSession.getState().openRequest?.seq !== req.seq) return;
    useReviewSession.getState().report({ seq: req.seq, index: req.index, ok, text, ms: performance.now() - t0 });
  };
  const item = st.queue?.items[req.index];
  const unit = item ? st.units.get(item.unitId) : undefined;
  if (!item || !unit || !st.profileId) return report(false, 'This item’s exam is not loaded. Go back to the queue and load the study’s files again.');
  if (!useAppStore.getState().volume || !ohifBridge.tryActiveDisplaySet()) {
    return report(false, 'Open this exam’s images in Radiology first (Open, then Local or Examples), then open the item again.');
  }
  try {
    const salt = profileSalt(st.profileId);
    const r = await withinTime(
      (async () => {
        const sops = new Map<string, string>();
        for (const uid of ohifBridge.sopInstanceUids()) if (uid) sops.set(await pseudonym(salt, 'image', uid), uid);
        const shown = revealed(st.blind, st.done.get(item.id));
        const o = radiologyOpen(unit, st.findingKeys, sops, shown);
        return { o, shown, r: await ohifBridge.showFindings({ reference: o.reference, products: o.products, ...(o.at ? { at: o.at } : {}) }) };
      })(),
    );
    const { o, shown } = r;
    const shownAt = r.r;
    const where = shownAt.slice === null ? 'The image shown' : `Image ${shownAt.slice + 1}`;
    const marks = Object.values(shownAt.drawn).reduce((a, b) => a + b, 0);
    const hidden = shownAt.notShown.otherImage + shownAt.notShown.shape;
    if (!shown) return report(true, `${where}. Its marks are shown after the first look.`);
    if (o.reference.length + o.products.flat().length === 0) return report(true, `${where}. This exam has no boxes in the study.`);
    return report(true, `${where}: ${marks} ${marks === 1 ? 'finding' : 'findings'} shown${hidden ? `, ${hidden} on other images or not drawable here` : ''}.`);
  } catch (e) {
    return report(false, (e as Error).message);
  }
}

/** Take open requests for radiology queue items while the radiology workspace is mounted. */
export function useRadiologyReview(): void {
  useEffect(() => {
    // A request made before this workspace was first shown.
    const st = useReviewSession.getState();
    if (st.openRequest && st.queue?.domain === 'radiology' && st.opened?.seq !== st.openRequest.seq) void openRadiologyItem(st.openRequest);
    return useReviewSession.subscribe((s, prev) => {
      if (!s.openRequest || s.openRequest === prev.openRequest || s.queue?.domain !== 'radiology') return;
      void openRadiologyItem(s.openRequest);
    });
  }, []);
}
