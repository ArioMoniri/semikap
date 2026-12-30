/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SlideDisplayControls } from '../src/components/pathology/SlideDisplayControls';

// UI test round 2, finding 11: a screen reader heard "0.2", "1.5" and "0.6"
// while the screen showed "+20 %", "1.50" and "0.60", and the group read
// "Display" twice (the section heading, then a legend). Finding 10: the
// sliders and the colour-profile row were 16 px tall (the e2e measures them;
// here the classes that make them 24 px).
const settings = { colourProfile: true, brightness: 0.2, contrast: 1.5, gamma: 0.6 };
const html = renderToStaticMarkup(<SlideDisplayControls settings={settings} hasProfile planLocked={false} onChange={() => undefined} />);

const inputs = [...html.matchAll(/<input[^>]*type="range"[^>]*>/g)].map((m) => m[0]);

describe('slide display controls', () => {
  it('gives each slider the value the screen shows, as aria-valuetext', () => {
    expect(inputs).toHaveLength(3);
    const text = inputs.map((i) => /aria-valuetext="([^"]*)"/.exec(i)?.[1]);
    expect(text).toEqual(['+20 %', '1.50', '0.60']);
  });

  it('does not name the group "Display" a second time on screen', () => {
    expect(html).toMatch(/<legend class="sr-only">/);
    expect(html.match(/>Display</g) ?? []).toHaveLength(1);
  });

  it('makes the sliders and the colour-profile row at least 24 px tall', () => {
    for (const i of inputs) expect(i).toMatch(/class="[^"]*\bh-6\b/);
    expect(html).toMatch(/<label class="[^"]*\bmin-h-6\b[^"]*"[^>]*>.*Apply the slide/);
  });
});
