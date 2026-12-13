/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * The open "Agreement by slice" section (#132), rendered on the server from
 * tiny made-up masks whose values are worked out by hand: one bar per drawn
 * slice, a dot for a slice one reader drew, the pair grid with its numbers,
 * and a ranked table above 8 readers. Pointer, keyboard and downloads are in
 * e2e/benchmark-readers.spec.ts, on masks drawn from a real CT.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SliceAgreementView } from '../src/components/BenchmarkReadersPanel';
import {
  pairMacro,
  segmentationAgreement,
  type ReaderMask,
} from '../src/lib/agreement/segmentation';
import { sliceAgreementAll } from '../src/lib/agreement/slice-agreement';

const m = (reader: string, mask: number[]): ReaderMask => ({ reader, mask: Uint8Array.from(mask) });
const D: [number, number, number] = [2, 2, 4];
const count = (html: string, re: RegExp) => [...html.matchAll(re)].length;

function view(readers: ReaderMask[], label: number | null = null) {
  const slices = sliceAgreementAll(readers, D, 2);
  const pairs = pairMacro(segmentationAgreement(readers, { dims: D, spacing: [1, 1, 1] }));
  return renderToStaticMarkup(
    <SliceAgreementView
      data={{ slices, pairs, names: [], orientation: 'axial' }}
      label={label}
      onLabel={() => {}}
    />
  );
}

describe('the open section', () => {
  // z0 both {0,1} (Dice 1); z1 A {4}, B {4,5} (2·1/3); z2 nobody; z3 A alone {12}.
  const readers = [
    m('Reader 1', [1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]),
    m('Reader 2', [1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  ];

  it('draws one mark per drawn slice: bars for two readers, a dot for one reader only, nothing for an empty slice', () => {
    const html = view(readers);
    expect(count(html, /data-kind="solid"/g)).toBe(2);
    expect(count(html, /data-kind="dot"/g)).toBe(1);
    // The dot's name carries the words; slices are numbered from 1.
    expect(html).toMatch(
      /aria-label="All labels: Slice 4, one reader only \(Reader 1\)"[^>]*data-kind="dot"/
    );
    // Slice 3, which nobody drew, has no mark: with one slice a column the track shows through.
    expect(count(html, /data-kind="outline"/g)).toBe(0);
    expect(count(html, /data-kind="(solid|outline|hatch|dot)"/g)).toBe(3);
    // The key names the dot in words, not by colour.
    expect(html).toContain('One reader only');
    // Slice numbers are the viewer's position; the axis is named.
    expect(html).toContain('Slice numbers are the viewer&#x27;s position (n of 4), axial.');
    // The dashed line is the same mean pairwise Dice the panel reports, and the caption says so.
    expect(html).toContain('dashed line: the mean pairwise Dice of the whole volume');
    // A bar's tooltip names the lowest pair.
    expect(html).toMatch(/aria-label="All labels · Slice 2: 0\.67, lowest: Reader 1 and Reader 2"/);
  });

  it('draws a slice where the lowest pair does not overlap at all as a hatched mark, not an empty-looking bar', () => {
    // z0: A {0}, B {1}: Dice 0 with both drawing.
    const html = view([
      m('Reader 1', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      m('Reader 2', [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ]);
    expect(count(html, /data-kind="hatch"/g)).toBe(1);
    expect(html).toMatch(
      /aria-label="All labels: Slice 1, no overlap \(Dice 0\), lowest: Reader 1 and Reader 2"[^>]*data-kind="hatch"/
    );
    expect(html).toContain('No overlap (Dice 0)');
  });

  it('prints mean pairwise Dice in the pair grid, the value pairMacro gives', () => {
    // Whole volume: A 4 voxels, B 4, shared 3: 2·3 / 8 = 0.75.
    const html = view(readers);
    expect(html).toContain('Agreement between readers');
    expect(html).toMatch(/>0\.75</);
  });

  it(`shows a ranked table of pairs above 8 readers, not a grid`, () => {
    const base = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const nine = Array.from({ length: 9 }, (_, i) => {
      const mask = [...base];
      if (i === 8) mask[1] = 0; // Reader 9 drew one voxel of two: 2·1/3 with each other reader.
      return m(`Reader ${i + 1}`, mask);
    });
    const html = view(nine);
    expect(html).toContain('aria-label="Reader pairs ranked by mean Dice"');
    expect(html).not.toContain('Other reader');
    // Lowest first: the 8 pairs with Reader 9 (0.667), then the 28 perfect ones.
    const values = [...html.matchAll(/<td[^>]*>(\d\.\d{3})<\/td>/g)].map((x) => x[1]);
    expect(values).toHaveLength(36);
    expect(values.slice(0, 8)).toEqual(Array(8).fill('0.667'));
    expect(values.slice(8)).toEqual(Array(28).fill('1.000'));
    expect(html).toContain('Reader 9 agrees least with the others.');
  });
});
