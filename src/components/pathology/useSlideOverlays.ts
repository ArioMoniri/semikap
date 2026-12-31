/**
 * The reference and product overlays on the open slide (#258, slice V2):
 * which files are shown, in which style, and whether each layer is on.
 *
 * - Files are read, packed and indexed in the vector worker; the viewer gets
 *   the typed arrays and draws them through the view transform.
 * - Layers are named "Reference", "Product 1", "Product 2", "Product 3", in
 *   the order the files were added: never by a product's own name or the
 *   file's name, which may carry it.
 * - Overlays are read-only. They are not work: nothing here registers with
 *   the unsaved-work probe, so they never ask before a reload, and they go
 *   with the slide when another one opens.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LevelRect, OsdViewer, VectorShapes, VectorStyle } from '../../lib/pathology/osd-viewer';
import { PRODUCT_STYLES, REFERENCE_STYLE } from '../../lib/overlays/styles';
import type { Marker } from '../../lib/pathology/vector-layer';
import type { CoordinateUnits, OverlaySlide } from '../../lib/pathology/vector-load';
import type { Finding } from '../../lib/geometry/types';
import { runVectorJob } from '../../lib/pathology/vector-runner';
import type { MppSource } from '../../lib/pathology/mpp-source';
import { VECTOR_OPACITY, type LayerLook } from '../../lib/pathology/layers';
import type { PickedSlide, SlideMetadata } from '../../types';

/** The point marker of each layer, so colour and dash are never the only cue. */
const MARKERS: readonly Marker[] = ['circle', 'square', 'diamond', 'triangle'];

export const MAX_PRODUCTS = PRODUCT_STYLES.length;

export interface OverlayLayerView {
  key: string;
  /** "Reference", "Product 1", … */
  name: string;
  style: VectorStyle;
  visible: boolean;
  /** 0..1 (#287 PV2). */
  opacity: number;
  status: 'reading' | 'shown' | 'refused';
  /** Why the file is refused. */
  error?: string;
  /** The reader's messages. */
  issues: { severity: 'error' | 'warning'; text: string }[];
  /** Shapes in the file that are not drawn here (masks, 3D, another image). */
  notShown: number;
  /** Level-0 box around the layer's shapes. */
  bounds: LevelRect | null;
}

interface LayerFile {
  /** The file as chosen: read again for each job, so its bytes can be handed to the worker. */
  file: File;
  units: CoordinateUnits;
}

const styleFor = (index: number): VectorStyle => {
  const base = index === 0 ? REFERENCE_STYLE : PRODUCT_STYLES[index - 1]!;
  // The reference is a double line (#287 PV2): told from every product by its shape as well as its colour.
  return { color: base.color, lineDash: base.lineDash, lineWidth: base.lineWidth, marker: MARKERS[index]!, ...(index === 0 ? { double: true } : {}) };
};

function boundsOf(b: Float64Array, count: number): LevelRect | null {
  if (count === 0) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < count; k++) {
    x0 = Math.min(x0, b[4 * k]!);
    y0 = Math.min(y0, b[4 * k + 1]!);
    x1 = Math.max(x1, b[4 * k + 2]!);
    y1 = Math.max(y1, b[4 * k + 3]!);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export interface SlideOverlays {
  layers: OverlayLayerView[];
  /** Read a file as the reference (replacing the one shown) or as the next product. */
  open(role: 'reference' | 'product', file: File, units: CoordinateUnits): Promise<void>;
  remove(key: string): void;
  setVisible(key: string, visible: boolean): void;
  /** Show or hide a layer and set its opacity, 0..1. */
  setLook(key: string, look: Partial<LayerLook>): void;
  /** Fit the view to every layer that is on. */
  fitAll(): void;
  /**
   * Show a review item's findings (#258 Q2) in place of the layers open: the
   * reference and each product, in plan order, as "Reference", "Product 1", …
   * Findings name the slide by `slideKey`; those on another slide are not
   * drawn. Resolves with the shapes drawn per layer.
   */
  showFindings(reference: readonly Finding[], products: readonly (readonly Finding[])[], slideKey: string): Promise<Record<string, number>>;
  /** A layer's shapes, as their level-0 boxes (x0, y0, x1, y1 each), for the detection review (#370); null for a layer not shown. */
  items(key: string): Float64Array | null;
}

export function useSlideOverlays(
  viewer: () => OsdViewer | null,
  slide: PickedSlide | null,
  meta: SlideMetadata | null,
  mpp: { x: number; y: number; source: MppSource } | null,
): SlideOverlays {
  const [layers, setLayers] = useState<OverlayLayerView[]>([]);
  const files = useRef(new Map<string, LayerFile>());
  /** Each shown layer's item boxes (#370). */
  const itemBoxes = useRef(new Map<string, Float64Array>());
  /** Bumped when the slide changes, so a file read for the last one is dropped. */
  const generation = useRef(0);
  const target = useRef<OverlaySlide | null>(null);

  target.current =
    slide && meta
      ? {
          slideKey: `open-slide-${generation.current}`,
          width: meta.width,
          height: meta.height,
          mppX: mpp?.x ?? null,
          mppY: mpp?.y ?? null,
          mppSource: mpp?.source ?? 'manual',
          format: slide.format,
        }
      : null;

  // A new slide: the viewer was rebuilt without the layers.
  useEffect(() => {
    generation.current++;
    files.current.clear();
    itemBoxes.current.clear();
    setLayers([]);
  }, [slide]);

  const patch = useCallback((key: string, change: Partial<OverlayLayerView>) => {
    setLayers((ls) => ls.map((l) => (l.key === key ? { ...l, ...change } : l)));
  }, []);

  const read = useCallback(
    async (key: string, file: LayerFile) => {
      const slideNow = target.current;
      const gen = generation.current;
      if (!slideNow) return;
      try {
        const bytes = new Uint8Array(await file.file.arrayBuffer());
        const layer = await runVectorJob({ kind: 'file', bytes, name: file.file.name, units: file.units, reference: key === 'reference', slide: slideNow });
        if (gen !== generation.current || files.current.get(key) !== file) return;
        const shapes: VectorShapes = { packed: layer.packed, grid: layer.grid };
        const v = viewer();
        const index = key === 'reference' ? 0 : Number(key.slice('product-'.length));
        v?.setShapes(key, shapes, styleFor(index));
        itemBoxes.current.set(key, layer.packed.bounds.subarray(0, 4 * layer.packed.count));
        const n = layer.packed.notShown;
        patch(key, {
          status: 'shown',
          issues: layer.issues,
          notShown: n.otherImage + n.shape,
          bounds: boundsOf(layer.packed.bounds, layer.packed.count),
        });
      } catch (e) {
        if (gen !== generation.current || files.current.get(key) !== file) return;
        viewer()?.setShapes(key, null);
        patch(key, { status: 'refused', error: (e as Error).message, issues: [], bounds: null });
      }
    },
    [patch, viewer],
  );

  const open = useCallback(
    async (role: 'reference' | 'product', f: File, units: CoordinateUnits) => {
      const file: LayerFile = { file: f, units };
      let key = 'reference';
      if (role === 'product') {
        // The lowest free product number.
        let i = 1;
        while (files.current.has(`product-${i}`)) i++;
        if (i > MAX_PRODUCTS) return;
        key = `product-${i}`;
      }
      const index = key === 'reference' ? 0 : Number(key.slice('product-'.length));
      files.current.set(key, file);
      const view: OverlayLayerView = {
        key,
        name: index === 0 ? 'Reference' : `Product ${index}`,
        style: styleFor(index),
        visible: true,
        opacity: VECTOR_OPACITY,
        status: 'reading',
        issues: [],
        notShown: 0,
        bounds: null,
      };
      setLayers((ls) => [...ls.filter((l) => l.key !== key), view].sort((a, b) => order(a.key) - order(b.key)));
      // A file in place of another starts shown and opaque, as the panel says.
      viewer()?.setLayerLook(key, { visible: true, opacity: VECTOR_OPACITY });
      await read(key, file);
    },
    [read, viewer],
  );

  // A µm file depends on the slide's resolution: read it again when that changes.
  const mppKey = mpp ? `${mpp.x}:${mpp.y}` : '';
  const lastMpp = useRef(mppKey);
  useEffect(() => {
    if (lastMpp.current === mppKey) return;
    lastMpp.current = mppKey;
    for (const [key, file] of files.current) {
      if (file.units === 'um') void read(key, file);
    }
  }, [mppKey, read]);

  const remove = useCallback(
    (key: string) => {
      files.current.delete(key);
      itemBoxes.current.delete(key);
      viewer()?.setShapes(key, null);
      setLayers((ls) => ls.filter((l) => l.key !== key));
    },
    [viewer],
  );

  const setLook = useCallback(
    (key: string, look: Partial<LayerLook>) => {
      viewer()?.setLayerLook(key, look);
      patch(key, look);
    },
    [patch, viewer],
  );
  const setVisible = useCallback((key: string, visible: boolean) => setLook(key, { visible }), [setLook]);

  const fitAll = useCallback(() => {
    const on = layers.filter((l) => l.visible && l.bounds).map((l) => l.bounds!);
    if (on.length === 0) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const b of on) {
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.width);
      y1 = Math.max(y1, b.y + b.height);
    }
    viewer()?.goToRegion({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, 0.05);
  }, [layers, viewer]);

  const layersRef = useRef(layers);
  layersRef.current = layers;
  const showFindings = useCallback(
    async (reference: readonly Finding[], products: readonly (readonly Finding[])[], slideKey: string) => {
      const slideNow = target.current;
      if (!slideNow) return {};
      const gen = ++generation.current;
      files.current.clear();
      for (const l of layersRef.current) viewer()?.setShapes(l.key, null);
      const all = [
        { key: 'reference', index: 0, findings: reference },
        ...products.map((f, i) => ({ key: `product-${i + 1}`, index: i + 1, findings: f })),
      ].filter((x) => x.findings.length > 0 && x.index <= MAX_PRODUCTS);
      setLayers(
        all.map((x) => ({ key: x.key, name: x.index === 0 ? 'Reference' : `Product ${x.index}`, style: styleFor(x.index), visible: true, opacity: VECTOR_OPACITY, status: 'reading', issues: [], notShown: 0, bounds: null })),
      );
      const drawn: Record<string, number> = {};
      for (const x of all) {
        try {
          const layer = await runVectorJob({ kind: 'findings', findings: x.findings, slide: { ...slideNow, slideKey } });
          if (gen !== generation.current) return drawn;
          viewer()?.setShapes(x.key, { packed: layer.packed, grid: layer.grid }, styleFor(x.index));
          drawn[x.key] = layer.packed.count;
          const n = layer.packed.notShown;
          patch(x.key, { status: 'shown', notShown: n.otherImage + n.shape, bounds: boundsOf(layer.packed.bounds, layer.packed.count) });
        } catch (e) {
          if (gen !== generation.current) return drawn;
          patch(x.key, { status: 'refused', error: (e as Error).message, bounds: null });
        }
      }
      return drawn;
    },
    [patch, viewer],
  );

  const items = useCallback((key: string) => itemBoxes.current.get(key) ?? null, []);
  return { layers, open, remove, setVisible, setLook, fitAll, showFindings, items };
}

const order = (key: string) => (key === 'reference' ? 0 : Number(key.slice('product-'.length)));
