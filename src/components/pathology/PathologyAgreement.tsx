/**
 * The agreement map's switch and its key on the slide (#287 PV7); the map
 * itself is in useAgreementMap.ts.
 */
import { Checkbox, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import type { VectorStyle } from '../../lib/pathology/osd-viewer';
import { AGREEMENT_LAYERS, notCountedText, type AgreementKind, type AgreementMap } from '../../lib/pathology/agreement';
import type { AgreementState } from './useAgreementMap';

/** A sample of a kind's line and marker. */
function Swatch({ style }: { style: VectorStyle }) {
  const mark = { circle: <circle cx="30" cy="6" r="3.5" />, triangle: <path d="M30 1.5 L34.5 9.5 L25.5 9.5 Z" />, square: <rect x="26.5" y="2.5" width="7" height="7" /> }[style.marker as 'circle' | 'triangle' | 'square'];
  return (
    <svg width="38" height="12" viewBox="0 0 38 12" aria-hidden="true" className="shrink-0">
      <g fill="none" strokeLinejoin="round">
        <g stroke="rgba(0,0,0,0.6)" strokeWidth={style.lineWidth + 2}>
          <line x1="1" y1="6" x2="22" y2="6" />
          {mark}
        </g>
        <g stroke={style.color} strokeWidth={style.lineWidth}>
          <line x1="1" y1="6" x2="22" y2="6" strokeDasharray={style.lineDash || undefined} />
          {mark}
        </g>
      </g>
    </svg>
  );
}

const count = (map: AgreementMap, k: AgreementKind) => map.layers[k].length;

/** The map's switch and product, under Open › Layers. */
export function PathologyAgreementPanel({ state }: { state: AgreementState }) {
  const { source } = state;
  if (!source) {
    return (
      <p className="text-body-sm text-muted">
        Open a review item of a locked study on this slide to see where a product and the reference agree. The map uses the study’s locked match rule.
      </p>
    );
  }
  const products = source.plan.products;
  return (
    <div className="space-y-2 text-body-sm">
      <p className="text-muted">Where the product and the reference agree, under the study’s locked match rule at the product’s operating point.</p>
      {!source.shown ? (
        <InlineMessage role="status">Shown after the first look.</InlineMessage>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Checkbox className="min-h-6" checked={state.on} onChange={(e) => state.setOn(e.target.checked)} label="Show the agreement map" />
            {products.length > 1 ? (
              <Select aria-label="Product" value={state.product} onChange={(e) => state.setProduct(Number(e.target.value))} className="h-7 text-body-sm">
                {products.map((_, i) => (
                  <option key={i} value={i}>
                    Product {i + 1}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
          {state.status.kind === 'working' ? <InlineMessage role="status">Matching…</InlineMessage> : null}
          {state.status.kind === 'none' ? <InlineMessage tone="warning">{state.status.reason}</InlineMessage> : null}
        </>
      )}
    </div>
  );
}

/** The map's key on the slide: each kind's line, marker, name and count. */
export function PathologyAgreementLegend({ state }: { state: AgreementState }) {
  if (state.status.kind !== 'shown') return null;
  const map = state.status.map;
  const rest = notCountedText(map.notCounted);
  return (
    <div className="pointer-events-auto rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-fg" data-testid="agreement-legend">
      <div className="mb-1 font-medium">Agreement, Product {state.product + 1}</div>
      <ul className="flex flex-col gap-1" aria-label="Agreement map">
        {AGREEMENT_LAYERS.map((l) => (
          <li key={l.kind} className="flex items-center gap-2" title={l.note} data-kind={l.kind}>
            <Swatch style={l.style} />
            <span>{l.name}</span>
            <span className="ml-auto pl-3 tabular-nums" data-count={l.kind}>
              {count(map, l.kind)}
            </span>
          </li>
        ))}
      </ul>
      {rest ? <p className="mt-1 max-w-64 text-muted">{rest}</p> : null}
    </div>
  );
}
