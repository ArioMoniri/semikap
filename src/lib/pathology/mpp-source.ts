// Plain words for where a slide's scan resolution came from, and for why a
// value in the file was not used (#262). Shown next to the value.

import type { MppIgnored } from '../../types';

export type MppSource = 'file' | 'sidecar' | 'manual';

export function mppSourceText(source: MppSource | null): string {
  switch (source) {
    case 'file':
      return 'from the slide file';
    case 'sidecar':
      return 'from the sidecar file';
    case 'manual':
      return 'entered by you';
    default:
      return 'not known';
  }
}

const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toPrecision(3));

export function mppIgnoredText(m: MppIgnored): string {
  switch (m.reason) {
    case 'default-dpi': {
      const dpi = Math.round(25400 / m.x);
      return `The file says ${dpi} dpi (${m.x.toFixed(1)} µm/px). That is a default of the program that saved it, not a scan resolution.`;
    }
    case 'no-unit':
      return 'The file gives a resolution without a unit, so it is not used.';
    case 'out-of-range':
      return `The file says ${fmt(m.x)} µm/px. Slide scanners give 0.05 to 20 µm/px, so it is not used.`;
  }
}
