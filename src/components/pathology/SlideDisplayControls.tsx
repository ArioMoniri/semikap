import { RotateCcw } from 'lucide-react';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Input';
import {
  adjustmentsAtDefault,
  adjustmentSummary,
  brightnessText,
  DISPLAY_LIMITS,
  type SlideDisplaySettings,
} from '../../lib/pathology/display';

interface Props {
  settings: SlideDisplaySettings;
  /** The slide has an embedded colour profile. */
  hasProfile: boolean;
  /** A locked study plan sets the colour profile; the switch follows it. */
  planLocked: boolean;
  onChange(next: SlideDisplaySettings): void;
}

const SLIDERS = [
  { key: 'brightness', label: 'Brightness', text: brightnessText },
  { key: 'contrast', label: 'Contrast', text: (v: number) => v.toFixed(2) },
  { key: 'gamma', label: 'Gamma', text: (v: number) => v.toFixed(2) },
] as const;

/** How the slide is shown (#286): its colour profile, and brightness,
 *  contrast and gamma. Display only; model input and exports use the stored
 *  pixels. For slides with more than 8 bits these apply after the display
 *  window. */
export function SlideDisplayControls({ settings, hasProfile, planLocked, onChange }: Props) {
  const atDefault = adjustmentsAtDefault(settings);
  const summary = adjustmentSummary(settings);
  return (
    <fieldset className="mt-2 space-y-2 rounded-sm border border-line p-2 text-body-sm" aria-label="Slide display">
      {/* The section above is headed "Display": the legend names the group for screen readers only. */}
      <legend className="sr-only">Display</legend>
      <div>
        <Checkbox
          role="switch"
          className="min-h-6 text-body-sm"
          label="Apply the slide's colour profile"
          checked={hasProfile && settings.colourProfile}
          aria-checked={hasProfile && settings.colourProfile}
          aria-describedby="pathology-colour-profile-note"
          disabled={!hasProfile || planLocked}
          onChange={(e) => onChange({ ...settings, colourProfile: e.target.checked })}
        />
        <p id="pathology-colour-profile-note" className="ml-6 text-caption text-muted" data-testid="colour-profile-note">
          {!hasProfile
            ? 'This file has no colour profile.'
            : planLocked
              ? 'Set by the locked study plan.'
              : 'Converts the stored colours to sRGB with the profile in the file.'}
        </p>
      </div>
      {SLIDERS.map(({ key, label, text }) => {
        const { min, max, step } = DISPLAY_LIMITS[key];
        const id = `pathology-display-${key}`;
        return (
          <div key={key}>
            <div className="mb-0.5 flex items-center justify-between text-caption text-muted">
              <label htmlFor={id}>{label}</label>
              <span className="tabular-nums text-fg">{text(settings[key])}</span>
            </div>
            <input
              id={id}
              type="range"
              min={min}
              max={max}
              step={step}
              value={settings[key]}
              aria-valuetext={text(settings[key])}
              onChange={(e) => onChange({ ...settings, [key]: Number(e.target.value) })}
              // A 24 px tall target; the thumb is drawn in its middle.
              className="h-6 w-full cursor-pointer"
            />
          </div>
        );
      })}
      {!atDefault ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-caption text-warning" role="status" data-testid="display-adjusted">
            {summary}
          </p>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onChange({ ...settings, brightness: 0, contrast: 1, gamma: 1 })}
          >
            <RotateCcw className="mr-1 h-3 w-3" />
            Reset
          </Button>
        </div>
      ) : null}
      <p className="text-caption text-muted">
        Display only. Models and exports use the stored pixels. The figure caption states these settings.
      </p>
    </fieldset>
  );
}
