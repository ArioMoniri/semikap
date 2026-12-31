/**
 * The agreement map on the slide (#287 PV7): for a review item of a locked
 * study open here, where the chosen product and the reference agree
 * (Agree), where the product marks something the reference does not (False
 * alarm) and where it misses a reference finding (Missed), under the
 * study's locked match rule at the product's operating point. The map is
 * drawn as three vector layers through the viewer's one view transform;
 * the reference and product layers are hidden while it is on and come back
 * after.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { runVectorJob } from '../../lib/pathology/vector-runner';
import type { OverlaySlide } from '../../lib/pathology/vector-load';
import { AGREEMENT_LAYERS, agreementKey, agreementMap, matchSlide, type AgreementMap } from '../../lib/pathology/agreement';
import { slideMatchInput } from '../../lib/results/detection';
import type { AnalysisPlan } from '../../lib/plan/plan';
import type { EvalUnit } from '../../lib/study/eval-unit';
import type { SlideOverlays } from './useSlideOverlays';

/** The review item open on the slide: its unit and the slide's key in the locked slide list. */
export interface AgreementSource {
  plan: AnalysisPlan;
  unit: EvalUnit;
  slideKey: string;
  findingKeys: readonly (string | null)[];
  /** The item's marks may be shown (after the blind first look). */
  shown: boolean;
}

export interface AgreementState {
  source: AgreementSource | null;
  /** Plan order: 0 is Product 1. */
  product: number;
  setProduct(i: number): void;
  on: boolean;
  setOn(on: boolean): void;
  status: { kind: 'idle' } | { kind: 'working' } | { kind: 'shown'; map: AgreementMap } | { kind: 'none'; reason: string };
}

const KINDS = AGREEMENT_LAYERS.map((l) => l.kind);

export function useAgreementMap(
  viewer: () => OsdViewer | null,
  source: AgreementSource | null,
  target: Omit<OverlaySlide, 'slideKey'> | null,
  overlays: SlideOverlays,
): AgreementState {
  const [product, setProduct] = useState(0);
  const [on, setOn] = useState(false);
  const [status, setStatus] = useState<AgreementState['status']>({ kind: 'idle' });
  const run = useRef(0);
  const targetRef = useRef(target);
  targetRef.current = target;
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;
  /** The layers hidden while the map is on, to show again after. */
  const hidden = useRef<string[]>([]);

  const clearLayers = useCallback(() => {
    const v = viewer();
    for (const k of KINDS) v?.setShapes(agreementKey(k), null);
    for (const key of hidden.current) overlaysRef.current.setVisible(key, true);
    hidden.current = [];
  }, [viewer]);

  // A new item, product or switch: match again.
  useEffect(() => {
    const id = ++run.current;
    clearLayers();
    if (!on || !source || !source.shown) {
      setStatus({ kind: 'idle' });
      return;
    }
    const p = source.plan.products[product];
    const t = targetRef.current;
    if (!p || !t) return;
    const input = slideMatchInput(source.plan, source.unit, p.id, source.findingKeys[product] ?? null);
    if ('reason' in input) {
      setStatus({ kind: 'none', reason: input.reason });
      return;
    }
    setStatus({ kind: 'working' });
    void (async () => {
      try {
        const map = agreementMap(await matchSlide(input), input.refs, input.preds);
        if (id !== run.current) return;
        const v = viewer();
        for (const l of AGREEMENT_LAYERS) {
          const findings = map.layers[l.kind];
          if (findings.length === 0) continue;
          const layer = await runVectorJob({ kind: 'findings', findings, slide: { ...t, slideKey: source.slideKey } });
          if (id !== run.current) return;
          v?.setShapes(agreementKey(l.kind), { packed: layer.packed, grid: layer.grid }, l.style);
        }
        // The map takes the place of the reference and product outlines while it is on.
        hidden.current = overlaysRef.current.layers.filter((l) => l.visible).map((l) => l.key);
        for (const key of hidden.current) overlaysRef.current.setVisible(key, false);
        setStatus({ kind: 'shown', map });
      } catch (e) {
        if (id === run.current) setStatus({ kind: 'none', reason: (e as Error).message });
      }
    })();
  }, [on, source, product, viewer, clearLayers]);

  // Off when the slide goes.
  useEffect(() => () => clearLayers(), [clearLayers]);

  return { source, product, setProduct, on, setOn, status };
}

