import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CSV_TYPE, fileStem, tableToCsv } from '../src/lib/plots/export';
import type { ChartTable } from '../src/lib/plots/kit';
import { parseCsvLines } from '../src/lib/monitor/csv';
import { downloadBlob, downloadText } from '../src/lib/ui/download';

/**
 * Chart downloads (#126): the CSV text of a chart's table, the byte-order
 * mark `downloadText` adds when asked, and the file name made from a title.
 * The PNG painter needs a browser; e2e/chart-kit.spec.ts covers it.
 */

const table: ChartTable = {
  columns: [{ label: 'Label' }, { label: 'Slice', numeric: true }, { label: 'Lowest overlap (Dice)', numeric: true }, { label: 'Note' }],
  rows: [
    ['Böbrek (sağ)', 41, 0.8125, ''],
    ['Liver, left "lobe"', 42, null, 'one reader\nonly'],
    ['肝臓', 43, 1 / 3, 'gap'],
  ],
};

describe('tableToCsv', () => {
  const csv = tableToCsv(table);

  it('writes a header line and one line per row, ended with CRLF', () => {
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.split('\r\n')[0]).toBe('Label,Slice,Lowest overlap (Dice),Note');
    expect(parseCsvLines(csv)).toHaveLength(1 + table.rows.length);
  });

  it('quotes commas, quotes and line breaks', () => {
    expect(csv).toContain('"Liver, left ""lobe"""');
    expect(csv).toContain('"one reader\nonly"');
  });

  it('keeps numbers in full and leaves a missing value empty', () => {
    const rows = parseCsvLines(csv).map((r) => r.cells);
    expect(rows[1]).toEqual(['Böbrek (sağ)', '41', '0.8125', '']);
    expect(rows[2]![2]).toBe('');
    expect(Number(rows[3]![2])).toBe(1 / 3);
  });

  it('writes nothing for a value that is not a finite number', () => {
    expect(tableToCsv({ columns: [{ label: 'v' }], rows: [[Number.NaN], [Number.POSITIVE_INFINITY]] })).toBe('v\r\n\r\n\r\n');
  });
});

/** Stand-ins for the three browser calls a download makes; returns what was saved. */
function captureDownload() {
  const saved: { name: string; blob: Blob | null } = { name: '', blob: null };
  const anchor = { href: '', download: '', click: vi.fn(() => (saved.name = anchor.download)) };
  vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn((b: Blob) => {
      saved.blob = b;
      return 'blob:test';
    }),
    revokeObjectURL: vi.fn(),
  });
  return { saved, anchor };
}

describe('downloadText', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts a CSV with a byte-order mark when asked, and a non-ASCII label reads back unchanged', async () => {
    const { saved } = captureDownload();
    downloadText('chart.csv', tableToCsv(table), CSV_TYPE, { bom: true });
    expect(saved.name).toBe('chart.csv');
    const bytes = new Uint8Array(await saved.blob!.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    // A reader that honours the mark (as spreadsheet programs do) decodes UTF-8 and drops it.
    const text = new TextDecoder('utf-8').decode(bytes);
    const rows = parseCsvLines(text).map((r) => r.cells);
    expect(rows[0]![0]).toBe('Label');
    expect(rows.slice(1).map((r) => r[0])).toEqual(['Böbrek (sağ)', 'Liver, left "lobe"', '肝臓']);
    expect(saved.blob!.type).toBe(CSV_TYPE);
  });

  it('adds no mark unless asked: existing callers get the same bytes as before', async () => {
    const { saved } = captureDownload();
    downloadText('records.json', '{"a":"ü"}', 'application/json');
    const bytes = new Uint8Array(await saved.blob!.arrayBuffer());
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)).toBe('{"a":"ü"}');
    expect(bytes[0]).toBe(0x7b);
    downloadText('records.json', 'x', 'text/plain', {});
    expect(new Uint8Array(await saved.blob!.arrayBuffer())).toEqual(new Uint8Array([0x78]));
  });

  it('only the chart frame asks for the mark', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
      });
    const asking = walk('src').filter((f) => /downloadText\([^;]*bom:\s*true/s.test(readFileSync(f, 'utf8')));
    expect(asking.map((f) => f.replace(/\\/g, '/'))).toEqual(['src/components/plots/ChartFrame.tsx']);
  });
});

describe('downloadBlob', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves the blob under the given name and releases its address', () => {
    const { saved, anchor } = captureDownload();
    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    downloadBlob('chart.png', blob);
    expect(saved.blob).toBe(blob);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  });
});

describe('fileStem', () => {
  it('makes a plain file name from a chart title', () => {
    expect(fileStem('Agreement between readers')).toBe('agreement-between-readers');
    expect(fileStem('Volume (mL), by label')).toBe('volume-ml-by-label');
    expect(fileStem('Étiquettes')).toBe('etiquettes');
    expect(fileStem('肝臓')).toBe('chart');
  });
});
