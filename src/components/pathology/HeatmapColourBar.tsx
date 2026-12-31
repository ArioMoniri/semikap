import { colourBarGradient, scoreText } from '../../lib/pathology/heatmap';

interface Props {
  /** What the score is of: the manifest's label. */
  label: string;
  /** Scores under this (0..1) are hidden on screen. */
  threshold: number;
  onThreshold(t: number): void;
}

/**
 * The colour bar of a heatmap result on the slide (#287, PV5): what each
 * colour means, from 0 to 1, and a threshold that hides lower scores on
 * screen. Display only: the score map and its exports keep every score.
 */
export function HeatmapColourBar({ label, threshold, onThreshold }: Props) {
  return (
    <fieldset
      className="pointer-events-auto w-64 space-y-1 rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-fg"
      data-testid="heatmap-colour-bar"
    >
      <legend className="sr-only">Heatmap</legend>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium" title={label}>
          Score: {label}
        </span>
        <span className="text-muted">0 to 1</span>
      </div>
      <div className="relative h-3 rounded-sm" style={{ backgroundImage: colourBarGradient() }} role="img" aria-label="Colours from score 0 (dark purple) to 1 (yellow)">
        {threshold > 0 ? (
          // The hidden part of the scale, shaded.
          <span aria-hidden="true" className="absolute inset-y-0 left-0 rounded-l-sm bg-viewer/70" style={{ width: `${threshold * 100}%` }} />
        ) : null}
      </div>
      <div className="flex justify-between tabular-nums text-muted" aria-hidden="true">
        <span>0</span>
        <span>0.5</span>
        <span>1</span>
      </div>
      <div>
        <div className="flex items-center justify-between text-muted">
          <label htmlFor="pathology-heat-threshold">Show scores from</label>
          <span className="tabular-nums text-fg">{scoreText(threshold)}</span>
        </div>
        <input
          id="pathology-heat-threshold"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={threshold}
          aria-valuetext={scoreText(threshold)}
          onChange={(e) => onThreshold(Number(e.target.value))}
          className="h-6 w-full cursor-pointer"
        />
        <p className="text-muted">Display only. The score map and exports keep every score.</p>
      </div>
    </fieldset>
  );
}
