import { useEffect, useState } from 'react';
import { Contrast, RotateCcw } from 'lucide-react';
import { Button } from '../ui/Button';
import type { DisplayRange } from '../../types';

interface Props {
  /** Window computed from the slide when it opened. */
  auto: DisplayRange;
  current: DisplayRange;
  onApply(range: DisplayRange): void;
}

/** Intensity window for slides stored with more than 8 bits per sample
 *  (fluorescence, float exports). One window applies to the whole slide
 *  and to inference on it. */
export function DisplayWindowControls({ auto, current, onApply }: Props) {
  const [low, setLow] = useState(String(current.low));
  const [high, setHigh] = useState(String(current.high));
  useEffect(() => {
    setLow(String(current.low));
    setHigh(String(current.high));
  }, [current.low, current.high]);

  const lo = Number(low);
  const hi = Number(high);
  const valid = low !== '' && high !== '' && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
  const field =
    'w-20 rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-caption tabular-nums focus:border-line-strong';

  return (
    <fieldset
      className="mt-2 space-y-1.5 rounded-sm border border-line p-2 text-body-sm"
      aria-label="Display window"
    >
      <legend className="flex items-center gap-1 px-1 text-caption font-medium text-muted">
        <Contrast className="h-3 w-3" />
        Display window
      </legend>
      <p className="text-caption text-muted">
        This slide stores more than 8 bits per sample. Values from minimum to maximum are shown
        black to white. Inference uses the same window.
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor="pathology-window-low" className="text-caption">
          Minimum
        </label>
        <input
          id="pathology-window-low"
          type="number"
          value={low}
          onChange={(e) => setLow(e.target.value)}
          className={field}
        />
        <label htmlFor="pathology-window-high" className="text-caption">
          Maximum
        </label>
        <input
          id="pathology-window-high"
          type="number"
          value={high}
          onChange={(e) => setHigh(e.target.value)}
          className={field}
        />
      </div>
      <div className="flex gap-1.5">
        <Button
          size="sm"
          variant="outline"
          disabled={!valid}
          onClick={() => onApply({ low: lo, high: hi })}
        >
          Apply
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onApply(auto)}
          title="Window from the slide's histogram"
        >
          <RotateCcw className="mr-1 h-3 w-3" />
          Automatic
        </Button>
      </div>
      {!valid ? (
        <p className="text-caption text-danger">
          Enter numbers with the minimum below the maximum.
        </p>
      ) : null}
    </fieldset>
  );
}
