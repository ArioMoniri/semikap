/**
 * Read-only overlay layers in the viewer (#258, slice V1): the reference and
 * each product, each with its own colour and its own dash pattern, so that
 * telling them apart never rests on colour alone (viewer review M5).
 *
 * - The reference is a solid yellow line. Products are dashed, each with
 *   another pattern, in light blue, vermilion and purple (Okabe–Ito hues,
 *   lightened to read on a dark CT). The red and green pair is never used.
 * - Under simulated deuteranopia and protanopia every two layers differ by
 *   at least {@link MIN_CVD_DELTA_E} (ΔE*ab, src/lib/overlays/cvd.ts), the
 *   value the viewer review asked for (tests/overlay-styles.test.ts).
 * - Products are named "Product 1", "Product 2", … in the order given (the
 *   plan's blind order): never by the product's own name.
 */
import type { Finding } from '../geometry/types';

export interface LayerStyle {
  /** "#rrggbb". */
  color: string;
  /** SVG stroke-dasharray in screen pixels; "" for a solid line. */
  lineDash: string;
  lineWidth: number;
}

/** The smallest ΔE*ab between any two layers under deuteranopia or protanopia (viewer review, overlays acceptance). */
export const MIN_CVD_DELTA_E = 20;

export const REFERENCE_STYLE: LayerStyle = { color: '#F0E442', lineDash: '', lineWidth: 2 };

/** One style per product, in order. Their number is the most products shown at once. */
export const PRODUCT_STYLES: readonly LayerStyle[] = [
  { color: '#7FB2FF', lineDash: '8,4', lineWidth: 2 },
  { color: '#E0703A', lineDash: '2,3', lineWidth: 2 },
  { color: '#CC79A7', lineDash: '10,3,2,3', lineWidth: 2 },
];

/** One layer of overlays: who drew it, as the legend names it, its style and its findings. */
export interface OverlayLayer {
  /** "reference", "product-1", … (used in annotation ids; never a product's own name). */
  key: string;
  /** "Reference", "Product 1", … */
  name: string;
  style: LayerStyle;
  findings: readonly Finding[];
}

/**
 * The layers for a reference and products, in the legend's order: the
 * reference first, then the products as given. Throws when there are more
 * products than styles.
 */
export function overlayLayers(reference: readonly Finding[], products: readonly (readonly Finding[])[]): OverlayLayer[] {
  if (products.length > PRODUCT_STYLES.length) {
    throw new Error(`At most ${PRODUCT_STYLES.length} products can be shown at once; ${products.length} were given.`);
  }
  return [
    { key: 'reference', name: 'Reference', style: REFERENCE_STYLE, findings: reference },
    ...products.map((findings, i) => ({ key: `product-${i + 1}`, name: `Product ${i + 1}`, style: PRODUCT_STYLES[i]!, findings })),
  ];
}
