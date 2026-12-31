import { useState } from 'react';
import { Field, Select } from '../ui/Input';
import { KeyValue } from '../ui/Panel';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { baselineWorker } from '../../lib/pathology/baseline/client';
import { EXAMPLE_TARGETS, stainNormRecord, type StainMethod, type StainNorm } from '../../lib/pathology/baseline/stain-norm';
import type { SlideMetadata } from '../../types';

interface Props {
  viewer(): OsdViewer | null;
  meta: SlideMetadata | null;
  /** The normalisation shown now, or null when off. */
  current: StainNorm | null;
  onChange(norm: StainNorm | null): void;
}

const fmt = (v: readonly number[]) => v.map((x) => x.toFixed(3)).join(', ');

/**
 * Stain normalisation as a view option (#391): Macenko or Reinhard, fitted
 * on a low-power picture of the slide's tissue and mapped to the example
 * section's fit. Display only.
 */
export function BaselineStainSection({ viewer, meta, current, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const method: StainMethod | 'off' = current ? current.source.method : 'off';

  const choose = async (m: StainMethod | 'off') => {
    setError(null);
    if (m === 'off') {
      onChange(null);
      return;
    }
    const v = viewer();
    if (!v || !meta) return;
    setBusy(true);
    try {
      const k = Math.min(1, 1024 / Math.max(meta.width, meta.height));
      const pic = await v.readLevel0Region(0, 0, meta.width, meta.height, Math.max(1, Math.round(meta.width * k)), Math.max(1, Math.round(meta.height * k)));
      const source = await baselineWorker().fitStains(pic.rgba, m);
      onChange({ source, target: EXAMPLE_TARGETS[m] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const rec = current ? stainNormRecord(current) : null;
  return (
    <div className="space-y-2 text-body-sm" data-testid="baseline-stain">
      <Field label="Normalise the stains on screen" help="Display only: models and exports use the stored pixels, unless a model’s manifest asks for stain normalisation (then the result records it).">
        <Select value={method} disabled={!meta || busy} aria-label="Stain normalisation" onChange={(e) => void choose(e.target.value as StainMethod | 'off')}>
          <option value="off">Off</option>
          <option value="macenko">Macenko (stain vectors)</option>
          <option value="reinhard">Reinhard (colour statistics)</option>
        </Select>
      </Field>
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
      {rec ? (
        <div data-testid="stain-fit">
          <p className="text-caption text-muted">Fitted on this slide’s tissue at low power and mapped to the example section’s fit. The figure caption says so.</p>
          <KeyValue
            rows={
              rec.fit.method === 'macenko' && rec.target.method === 'macenko'
                ? [
                    ['Haematoxylin vector', fmt(rec.fit.vectors[0])],
                    ['Eosin vector', fmt(rec.fit.vectors[1])],
                    ['Stain maxima (99th percentile)', `${fmt(rec.fit.maxC)} to ${fmt(rec.target.maxC)}`],
                  ]
                : rec.fit.method === 'reinhard' && rec.target.method === 'reinhard'
                  ? [
                      ['lαβ mean', `${fmt(rec.fit.mean)} to ${fmt(rec.target.mean)}`],
                      ['lαβ std', `${fmt(rec.fit.std)} to ${fmt(rec.target.std)}`],
                    ]
                  : []
            }
          />
        </div>
      ) : null}
    </div>
  );
}
