/**
 * Open a case of a "Run on images" comparison in Review with both models'
 * masks (#155): the image the person picked is opened as any local file,
 * then each model's mask is drawn as its own segmentation, named by the
 * model, in its own colour. A "Back to comparison" link is offered beside the
 * study name.
 */
import { resampleLabelsToGeometry } from '../ohif/bridge-core';
import { ohifBridge } from '../ohif/instance';
import { ensureStudyDisplayed, openLocalStudy } from '../ohif/session';
import { useAppStore } from '../state/store';
import { asBytes } from '../../types';
import { caseMaskLabels, type CaseMasks } from './case-masks';

/** One colour per model, A then B: apart from each other and from the CT's greys. */
const CASE_MODEL_COLORS = ['#2563eb', '#f97316'] as const;

/** The case {@link openCaseInReview} last opened, while its way back is still set (any other open clears it). */
let shown: CaseMasks | null = null;

/** True while the viewer shows this case as {@link openCaseInReview} opened it. */
function caseIsOpen(c: CaseMasks): boolean {
  const s = useAppStore.getState();
  return (
    shown === c &&
    s.returnTo !== null &&
    s.returnTo.study === c.image.name &&
    s.volume?.name === c.image.name
  );
}

/**
 * Open the case in Review; false when it did not open (the person kept the
 * study that was open, or a newer open replaced it). A case already open is
 * not opened again: only a model segmentation that is gone is added back,
 * so the masks are never there twice.
 */
export async function openCaseInReview(
  c: CaseMasks,
  back: { href: string; label: string }
): Promise<boolean> {
  const store = useAppStore.getState();
  location.hash = '#/review/radiology';
  const again = caseIsOpen(c);
  if (!again) {
    const bytes = asBytes(new Uint8Array(await c.image.arrayBuffer()));
    const { opened, warnings } = await openLocalStudy([
      { name: c.image.name, hint: c.image.name, bytes },
    ]);
    for (const w of warnings) store.pushError(w, { kind: 'study' });
    if (!opened || useAppStore.getState().volume?.name !== c.image.name) return false;
  }
  const shownStudy = await ensureStudyDisplayed();
  const have = new Set(again ? ohifBridge.listSegmentations().map((s) => s.label) : []);
  const display = await ohifBridge.displaySetGeometry(shownStudy.displaySetInstanceUID);
  for (const [k, m] of c.models.entries()) {
    if (have.has(m.name)) continue;
    const labels = resampleLabelsToGeometry(
      { labels: await caseMaskLabels(m), dims: c.dims, affineRas: c.affineRas },
      display
    );
    const values = [...new Set(labels)].filter((v) => v !== 0).sort((a, b) => a - b);
    await ohifBridge.writeLabelmap({
      labels,
      dims: display.dims,
      name: m.name,
      algorithm: { name: m.name, version: m.id.slice(m.id.lastIndexOf('@') + 1) },
      segments: (values.length ? values : [1]).map((v) => ({
        index: v,
        label: `${m.name}: ${m.names[v] ?? `label ${v}`}`,
        color: CASE_MODEL_COLORS[k % 2],
      })),
      displaySetInstanceUID: shownStudy.displaySetInstanceUID,
    });
  }
  shown = c;
  useAppStore.getState().setReturnTo({ ...back, study: c.image.name });
  return true;
}
