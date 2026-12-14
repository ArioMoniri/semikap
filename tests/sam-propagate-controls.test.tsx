/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * Segment › Propagate to neighbours. In the narrow review sidebar three
 * buttons in one row did not fit: "Whole volume" ran past the panel's edge
 * and covered the next button's icon. The two small steps now share a row
 * and "Whole volume" has a row of its own, and each button says what it
 * spreads over.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PropagateControls } from '../src/components/SamPanel';

function buttons(html: string): { cls: string; text: string; title: string }[] {
  const out: { cls: string; text: string; title: string }[] = [];
  const re = /<button([^>]*)>([\s\S]*?)<\/button>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const attrs = m[1];
    out.push({
      cls: /class="([^"]*)"/.exec(attrs)?.[1] ?? '',
      title: /title="([^"]*)"/.exec(attrs)?.[1] ?? '',
      text: m[2].replace(/<[^>]+>/g, '').trim(),
    });
  }
  return out;
}

describe('PropagateControls', () => {
  const html = renderToStaticMarkup(<PropagateControls onPropagate={() => {}} />);
  const bs = buttons(html);

  it('labels each button with what it spreads over', () => {
    expect(bs.map((b) => b.text)).toEqual(['±5 slices', '±15 slices', 'Whole volume']);
  });

  it('puts the two steps in a two-column row and gives "Whole volume" a full row', () => {
    expect(html).toMatch(/class="grid grid-cols-2 gap-1\.5"/);
    expect(html).not.toMatch(/grid-cols-3/);
    expect(bs[2].cls.split(/\s+/)).toContain('col-span-2');
  });

  it('lets a button shrink with the panel instead of pushing past its edge', () => {
    for (const b of bs) expect(b.cls.split(/\s+/)).toContain('min-w-0');
  });

  it('keeps the explanation in body text colour, not the success colour', () => {
    expect(html).toMatch(/text-muted[^"]*">\s*SAM works on one slice at a time/);
  });
});
