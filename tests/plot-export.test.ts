import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CSV_TYPE, csvNumber, csvText, fileStem, tableToCsv } from '../src/lib/plots/export';
import type { ChartTable } from '../src/lib/plots/kit';
import { csvCell, parseCsvLines } from '../src/lib/monitor/csv';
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

  it('writes numbers with every digit they have, without the noise of floating point, and leaves a missing value empty', () => {
    const rows = parseCsvLines(csv).map((r) => r.cells);
    expect(rows[1]).toEqual(['Böbrek (sağ)', '41', '0.8125', '']);
    expect(rows[2]![2]).toBe('');
    // 15 significant digits: more than any measurement has, and what a 64-bit number holds exactly.
    expect(rows[3]![2]).toBe('0.333333333333333');
    // Rounding to fewer would change the data: a Dice of 0.9999996 must not read as a perfect 1.
    expect(csvNumber(0.9999996)).toBe('0.9999996');
    expect(csvNumber(1234567.8)).toBe('1234567.8');
    expect(csvNumber(123456789.123)).toBe('123456789.123');
    expect(csvNumber(0.000123456789)).toBe('0.000123456789');
    // What it does remove is the tail arithmetic leaves behind.
    expect(csvNumber(183.42000000000004)).toBe('183.42');
    expect(csvNumber(412.53000000000003)).toBe('412.53');
    expect(csvNumber(0.1 + 0.2)).toBe('0.3');
    // A whole number keeps every digit, however long.
    expect(csvNumber(12345678)).toBe('12345678');
    expect(csvNumber(-3)).toBe('-3');
    expect(csvNumber(0)).toBe('0');
  });

  it('rounds a column only when its caller asks, to the significant digits it names', () => {
    const rounded = { columns: [{ label: 'Case' }, { label: 'Dice', csvPrecision: 3 }, { label: 'Volume' }], rows: [['c1', 1 / 3, 1 / 3], ['c2', 1234.5678, 1234.5678], ['c3', 12345678, null]] };
    expect(parseCsvLines(tableToCsv(rounded)).map((r) => r.cells)).toEqual([
      ['Case', 'Dice', 'Volume'],
      ['c1', '0.333', '0.333333333333333'],
      ['c2', '1230', '1234.5678'],
      // A whole number is not rounded.
      ['c3', '12345678', ''],
    ]);
    expect(csvNumber(0.9999996, 3)).toBe('1');
  });

  it('writes nothing for a value that is not a finite number', () => {
    expect(tableToCsv({ columns: [{ label: 'v' }], rows: [[Number.NaN], [Number.POSITIVE_INFINITY]] })).toBe('v\r\n\r\n\r\n');
    expect(csvNumber(null)).toBe('');
    expect(csvNumber(Number.NEGATIVE_INFINITY, 3)).toBe('');
  });

  it('makes text a spreadsheet would run as a formula into plain text, and leaves numbers alone', () => {
    // A leading =, +, -, @, tab or carriage return starts a formula in spreadsheet programs.
    expect(csvText('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)");
    expect(csvText('+1+2')).toBe("'+1+2");
    expect(csvText('-2+3')).toBe("'-2+3");
    expect(csvText('@cmd')).toBe("'@cmd");
    expect(csvText('\t=1+1')).toBe('"\'\t=1+1"');
    expect(csvText('\r=1+1')).toBe('"\'\r=1+1"');
    // Quoting still applies after the apostrophe.
    expect(csvText('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
    // Ordinary text is untouched, also when one of those characters is not first.
    expect(csvText('Liver')).toBe('Liver');
    expect(csvText('a=b')).toBe('a=b');
    expect(csvText('10 - 20')).toBe('10 - 20');
    expect(csvText('')).toBe('');
    // Text that is only a number stays that number: a slice label "-3" is not a formula.
    expect(csvText('-3')).toBe('-3');
    expect(csvText('-0.25')).toBe('-0.25');
    expect(csvText('+7')).toBe('+7');
    expect(csvText('-1e-3')).toBe('-1e-3');
    // Anything after the number makes it text a spreadsheet could run.
    expect(csvText('-3+cmd')).toBe("'-3+cmd");
    expect(csvText('-3 ')).toBe("'-3 ");
    expect(csvText('--3')).toBe("'--3");

    const risky: ChartTable = {
      columns: [{ label: '=cmd|x' }, { label: 'Value', numeric: true }],
      rows: [
        ['=1+1', -5],
        ['@SUM(1)', -0.25],
        ['-case 7', 3],
      ],
    };
    // Labels in the header and in the rows are made safe; -5 and -0.25 are numbers and stay numbers.
    expect(tableToCsv(risky)).toBe("'=cmd|x,Value\r\n'=1+1,-5\r\n'@SUM(1),-0.25\r\n'-case 7,3\r\n");
    const back = parseCsvLines(tableToCsv(risky)).map((r) => r.cells);
    expect(back.slice(1).map((r) => Number(r[1]))).toEqual([-5, -0.25, 3]);
  });

  it('quotes with the shared csvCell of src/lib/monitor/csv.ts, not a copy of it', () => {
    for (const text of ['plain', 'a,b', 'say "hi"', 'two\nlines', 'tab\there']) expect(csvText(text)).toBe(csvCell(text));
    expect(readFileSync('src/lib/plots/export.ts', 'utf8')).toMatch(/import \{ csvCell \} from '\.\.\/monitor\/csv';/);
    expect(readFileSync('src/lib/plots/export.ts', 'utf8')).not.toMatch(/function csvCell/);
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

  it('only the files that make a CSV for spreadsheet programs ask for the mark', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
      });
    const asking = walk('src').filter((f) => /downloadText\([^;]*bom:\s*true/s.test(readFileSync(f, 'utf8')));
    expect(asking.map((f) => f.replace(/\\/g, '/')).sort()).toEqual([
      'src/components/evaluate/LabelInsights.tsx',
      'src/components/plots/ChartFrame.tsx',
      // Review › Details › "Download for spreadsheets (CSV)" (#136): a CSV for spreadsheet programs.
      'src/lib/review/measurements.ts',
    ]);
  });
});

describe('downloadBlob', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves the blob under the given name and releases its address', () => {
    // The address is released a minute after the click, not at once: WebKit cancels the
    // download otherwise (tests/ui-download.test.ts).
    vi.useFakeTimers();
    try {
      const { saved, anchor } = captureDownload();
      const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
      downloadBlob('chart.png', blob);
      expect(saved.blob).toBe(blob);
      expect(anchor.click).toHaveBeenCalledOnce();
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
    } finally {
      vi.useRealTimers();
    }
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
