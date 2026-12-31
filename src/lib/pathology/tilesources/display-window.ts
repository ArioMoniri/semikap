// The display window of a slide with more than 8 bits per sample (#284):
// one window for the whole slide, so neighbouring tiles match, computed from
// the coarsest level as the 0.5th to 99.5th percentile of its colour samples,
// as for 16-bit TIFF and CZI slides. Used by DICOM whole-slide images.

import type { DisplayRange, SlideDisplayWindow } from '../../../types';

/** Collects colour samples (every `step`th pixel) until it holds about a million. */
export class SampleCollector {
  private readonly values: number[] = [];
  get full(): boolean {
    return this.values.length >= 1_000_000;
  }
  add(data: ArrayLike<number>, components: number): void {
    const colour = Math.min(components, 3);
    const pixels = data.length / components;
    const step = Math.max(1, Math.floor(pixels / 65536)) * components;
    for (let i = 0; i + colour <= data.length && !this.full; i += step) {
      for (let c = 0; c < colour; c++) this.values.push(data[i + c]!);
    }
  }
  range(): DisplayRange {
    if (this.values.length === 0) return { low: 0, high: 65535 };
    const sorted = Float64Array.from(this.values).sort();
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]!;
    const low = at(0.005);
    let high = at(0.995);
    if (high <= low) high = low + 1;
    return { low, high };
  }
}

/** A window starting at `auto`; `changed` runs after every new window. */
export function createDisplayWindow(auto: DisplayRange, changed: () => void): SlideDisplayWindow {
  let range = { ...auto };
  return {
    auto,
    current: () => ({ ...range }),
    set(next) {
      if (!Number.isFinite(next.low) || !Number.isFinite(next.high) || next.high <= next.low) {
        throw new Error('The display window needs a finite minimum below its maximum.');
      }
      range = { low: next.low, high: next.high };
      changed();
    },
  };
}
