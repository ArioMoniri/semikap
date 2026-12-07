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
    'w-20 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] tabular-nums focus:border-tamias-accent focus:outline-none dark:border-slate-700 dark:bg-slate-900';

  return (
    <fieldset
      className="mt-2 space-y-1.5 rounded-md border border-slate-200 p-2 text-xs dark:border-slate-800"
      aria-label="Display window"
    >
      <legend className="flex items-center gap-1 px-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
        <Contrast className="h-3 w-3" />
        Display window
      </legend>
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        This slide stores more than 8 bits per sample. Values from minimum to maximum are shown
        black to white. Inference uses the same window.
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor="pathology-window-low" className="text-[11px]">
          Minimum
        </label>
        <input
          id="pathology-window-low"
          type="number"
          value={low}
          onChange={(e) => setLow(e.target.value)}
          className={field}
        />
        <label htmlFor="pathology-window-high" className="text-[11px]">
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
        <p className="text-[11px] text-red-600 dark:text-red-400">
          Enter numbers with the minimum below the maximum.
        </p>
      ) : null}
    </fieldset>
  );
}
