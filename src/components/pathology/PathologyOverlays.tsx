import { useState } from 'react';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Checkbox } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Segmented } from '../ui/Tabs';
import type { VectorStyle } from '../../lib/pathology/osd-viewer';
import type { CoordinateUnits } from '../../lib/pathology/vector-load';
import { MAX_PRODUCTS, type OverlayLayerView, type SlideOverlays } from './useSlideOverlays';

const ACCEPT = '.geojson,.json,.csv,.tsv,.txt';

/** A short sample of a layer's line and point marker, for the key and the list. */
function Swatch({ style }: { style: VectorStyle }) {
  const marker = {
    circle: <circle cx="30" cy="6" r="3.5" />,
    square: <rect x="26.5" y="2.5" width="7" height="7" />,
    diamond: <path d="M30 1.5 L34.5 6 L30 10.5 L25.5 6 Z" />,
    triangle: <path d="M30 1.5 L34.5 9.5 L25.5 9.5 Z" />,
  }[style.marker];
  return (
    <svg width="38" height="12" viewBox="0 0 38 12" aria-hidden="true" className="shrink-0">
      <g fill="none" strokeLinejoin="round">
        <g stroke="rgba(0,0,0,0.6)" strokeWidth={style.lineWidth + 2}>
          <line x1="1" y1="6" x2="22" y2="6" />
          {marker}
        </g>
        <g stroke={style.color} strokeWidth={style.lineWidth}>
          <line x1="1" y1="6" x2="22" y2="6" strokeDasharray={style.lineDash || undefined} />
          {marker}
        </g>
      </g>
    </svg>
  );
}

/**
 * The overlays' key on the slide, with a check box per layer to show or hide
 * it (Tab to a box, Space to switch it). Layers are named by their place
 * only: "Reference", "Product 1", …
 */
export function PathologyOverlayLegend({ overlays }: { overlays: SlideOverlays }) {
  const shown = overlays.layers.filter((l) => l.status !== 'refused');
  if (shown.length === 0) return null;
  return (
    <fieldset
      className="pointer-events-auto rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-fg"
      data-testid="pathology-overlay-legend"
    >
      <legend className="sr-only">Overlays</legend>
      <ul className="flex flex-col gap-1" aria-label="Overlays">
        {shown.map((l) => (
          <li key={l.key}>
            <Checkbox
              className="min-h-6 text-caption"
              checked={l.visible}
              onChange={(e) => overlays.setVisible(l.key, e.target.checked)}
              label={
                <span className="inline-flex items-center gap-2">
                  <Swatch style={l.style} />
                  {l.name}
                  {l.status === 'reading' ? <span className="text-muted">(reading)</span> : null}
                </span>
              }
            />
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

function LayerRow({ layer, onRemove }: { layer: OverlayLayerView; onRemove(): void }) {
  return (
    <li className="space-y-1 rounded-sm border border-line px-2 py-1.5" data-testid="overlay-layer">
      <div className="flex items-center gap-2">
        <Swatch style={layer.style} />
        <span className="flex-1 font-medium text-fg">{layer.name}</span>
        <Button size="xs" variant="ghost" onClick={onRemove} aria-label={`Remove ${layer.name}`}>
          Remove
        </Button>
      </div>
      {layer.status === 'reading' ? <InlineMessage role="status">Reading the file…</InlineMessage> : null}
      {layer.status === 'refused' ? (
        <InlineMessage tone="danger">{`Not shown. ${layer.error ?? ''}`}</InlineMessage>
      ) : null}
      {layer.notShown > 0 ? (
        <InlineMessage tone="warning">
          {layer.notShown === 1
            ? '1 shape is not drawn here (a mask, a 3D shape or another image).'
            : `${layer.notShown} shapes are not drawn here (masks, 3D shapes or other images).`}
        </InlineMessage>
      ) : null}
      {layer.issues.map((i) => (
        <InlineMessage key={i.text} tone={i.severity === 'error' ? 'danger' : 'warning'} role="note">
          {i.text}
        </InlineMessage>
      ))}
    </li>
  );
}

/**
 * Overlays, in the Open step: the reference's and the products' outlines
 * from GeoJSON or TAMIAS box files, drawn over the open slide. Read-only:
 * they are not saved and are not work to lose.
 */
export function PathologyOverlaysPanel({ overlays, hasSlide }: { overlays: SlideOverlays; hasSlide: boolean }) {
  const [units, setUnits] = useState<CoordinateUnits>('px');
  const products = overlays.layers.filter((l) => l.key !== 'reference').length;
  if (!hasSlide) return <p className="text-body-sm text-muted">Open a slide first.</p>;
  return (
    <div className="space-y-2 text-body-sm">
      <p className="text-muted">
        Outlines of the reference and of up to {MAX_PRODUCTS} products, from GeoJSON or TAMIAS box files. They are
        read-only and are not saved.
      </p>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="text-muted">
          Coordinates in the file
        </span>
        <Segmented<CoordinateUnits>
          label="Coordinates in the file"
          items={[
            { id: 'px', label: 'Pixels' },
            { id: 'um', label: 'µm' },
          ]}
          value={units}
          onChange={setUnits}
        />
      </div>
      <p className="text-caption text-subtle">
        {units === 'px'
          ? 'Level-0 pixels of the slide, from its top-left corner.'
          : 'µm from the slide’s top-left corner, turned into pixels with its µm per pixel (GeoJSON only).'}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        {/* The chosen file's name is never shown (chosen={null}): a product's file
            name can identify it, and the legend says only "Product 1, 2…". */}
        <FilePicker
          label="Reference overlay file"
          hideLabel
          chosen={null}
          accept={ACCEPT}
          testId="overlay-reference-input"
          buttonLabel={overlays.layers.some((l) => l.key === 'reference') ? 'Replace reference' : 'Open reference'}
          onFiles={(files) => {
            const f = files[0];
            if (f) void overlays.open('reference', f, units);
          }}
        />
        <FilePicker
          label="Product overlay file"
          hideLabel
          chosen={null}
          accept={ACCEPT}
          testId="overlay-product-input"
          buttonLabel="Add product"
          disabled={products >= MAX_PRODUCTS}
          help={products >= MAX_PRODUCTS ? `At most ${MAX_PRODUCTS} products are shown at once.` : undefined}
          onFiles={(files) => {
            const f = files[0];
            if (f) void overlays.open('product', f, units);
          }}
        />
        {overlays.layers.some((l) => l.bounds) ? (
          <Button size="sm" variant="secondary" onClick={overlays.fitAll}>
            Fit to overlays
          </Button>
        ) : null}
      </div>
      {overlays.layers.length > 0 ? (
        <ul className="space-y-1.5" aria-label="Overlay files">
          {overlays.layers.map((l) => (
            <LayerRow key={l.key} layer={l} onRemove={() => overlays.remove(l.key)} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
