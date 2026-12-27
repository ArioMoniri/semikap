import { RotateCcw, SunMedium } from 'lucide-react';
import { Button } from '../ui/Button';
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
      <legend className="flex items-center gap-1 px-1 text-caption font-medium text-muted">
        <SunMedium className="h-3 w-3" />
        Display
      </legend>
      <label className={`flex items-start gap-2 ${hasProfile && !planLocked ? '' : 'text-muted'}`}>
        <input
          type="checkbox"
          role="switch"
          className="mt-0.5"
          checked={hasProfile && settings.colourProfile}
          disabled={!hasProfile || planLocked}
          aria-checked={hasProfile && settings.colourProfile}
          onChange={(e) => onChange({ ...settings, colourProfile: e.target.checked })}
        />
        <span>
          Apply the slide&apos;s colour profile
          <span className="block text-caption text-muted" data-testid="colour-profile-note">
            {!hasProfile
              ? 'This file has no colour profile.'
              : planLocked
                ? 'Set by the locked study plan.'
                : 'Converts the stored colours to sRGB with the profile in the file.'}
          </span>
        </span>
      </label>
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
              onChange={(e) => onChange({ ...settings, [key]: Number(e.target.value) })}
              className="w-full"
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
