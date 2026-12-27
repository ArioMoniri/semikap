/**
 * ChartFrame: the heading, the one-line caption and the "more" menu around a
 * chart. The menu shows the chart as a table and downloads it as an image
 * (PNG) or as data (CSV).
 *
 * Usage:
 *
 *   <ChartFrame
 *     title="Agreement between readers"
 *     caption="Mean overlap (Dice) for each pair of readers."
 *     table={heatGridTable(data)}        // or sliceStripTable / dotStripTable, or your own columns and rows
 *     fileName="reader-agreement"        // optional; default is made from the title
 *   >
 *     <HeatGrid {...data} summary="…" />
 *   </ChartFrame>
 *
 * - `table` must hold every value the chart plots: it is the chart's
 *   accessible alternative and what the CSV contains. A missing value (null,
 *   or a number that is not finite) reads "–" in the table and is an empty
 *   field in the CSV. Above 500 rows the table view shows 500 at a time,
 *   with First, Earlier rows, Later rows and Last under it. At either end
 *   the two that lead nowhere are marked unavailable and do nothing, but
 *   stay in the Tab order: the keyboard is never dropped out of the table.
 * - The CSV starts with a byte-order mark so spreadsheet programs read
 *   non-ASCII labels correctly. Text that a spreadsheet would run as a
 *   formula (it starts with =, +, - or @) gets a leading apostrophe; text
 *   that is only a number ("-3") is left as it is. Numbers are written in
 *   full (15 significant digits, which drops only the tail that arithmetic
 *   leaves: 183.42000000000004 is written 183.42). To round a column in the
 *   CSV, set `csvPrecision` (significant digits) on that column of `table`.
 * - The PNG is the first chart-kit drawing inside the frame (any `<svg>`
 *   otherwise), at twice its size on screen, painted in the page with the
 *   current theme's colours: the title above it, the caption under it and
 *   12 px of clear space around, so it can go into a report as it is.
 *   Nothing is sent anywhere. The caption on the image is `captionText`, or
 *   `caption` when that is a plain string.
 * - The title is printed on the image and the file name is made from it, so
 *   do not put a case or patient id in `title`. If a download should be told
 *   apart by case, set `fileName` where the user chooses to save it.
 * - With an empty `table` there is no menu and no caption: an empty chart has
 *   nothing to show as a table, to download or to explain. The chart's own
 *   `empty` line says what to do.
 * - `onDownload` makes the downloads from something other than the drawing
 *   on screen (Evaluate › Many models exports a pseudonymised copy of each
 *   chart): the menu then offers PNG, SVG and CSV, and each calls it.
 * - `actions` is for one or two controls that belong to the chart (a label
 *   chooser); they sit before the menu. Do not put a ChartFrame inside a card.
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import { Download, Image, LineChart, Table2 } from 'lucide-react';
import { CSV_TYPE, fileStem, svgToPng, tableToCsv } from '../../lib/plots/export';
import { formatCell, type ChartTable } from '../../lib/plots/kit';
import { downloadBlob, downloadText } from '../../lib/ui/download';
import { failureMessage } from '../../lib/ui/templates';
import { cn } from '../../lib/ui/cn';
import { Button } from '../ui/Button';
import { OverflowMenu, type MenuItem } from '../ui/Menu';
import { InlineMessage } from '../ui/Panel';
import { Td, Th, THead, Tr } from '../ui/Table';
import { ChartHintContext } from './useMarks';

export interface ChartFrameProps {
  /** The chart's heading. */
  title: string;
  /** One line under the chart that says what it shows. */
  caption?: ReactNode;
  /** The caption as plain text, for the image. Default: `caption`, when that is a string. */
  captionText?: string;
  /** Every plotted value, as rows: the table view and the CSV. */
  table: ChartTable;
  /** File name for the downloads, without extension. Default: made from the title. */
  fileName?: string;
  /** Controls that belong to this chart, before the menu. */
  actions?: ReactNode;
  /** Heading level of the title. Default 3. */
  level?: 2 | 3 | 4;
  /** Make the downloads elsewhere (PNG, SVG, CSV), instead of from the drawing and `table`. */
  onDownload?: (format: 'png' | 'svg' | 'csv') => void | Promise<void>;
  /** Start on the table. Default: the chart. */
  defaultView?: 'chart' | 'table';
  /** Told when the person switches between the chart and the table (to read what only the table needs). */
  onViewChange?: (view: 'chart' | 'table') => void;
  className?: string;
  /** The chart: a HeatGrid, SliceStrip or DotStrip, or any SVG chart. */
  children: ReactNode;
}

/** Rows of the table view shown at a time. */
const PAGE_ROWS = 500;
/** The look of a pager button that has nowhere to go: the shared Button's disabled look, on `aria-disabled`. */
const PAGER_OFF =
  'aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:text-subtle aria-disabled:hover:bg-raised aria-disabled:hover:text-subtle';
/** Clear space around the chart on the downloaded image, in CSS px. */
const IMAGE_PADDING = 12;

export function ChartFrame({
  title,
  caption,
  captionText,
  table,
  fileName,
  actions,
  level = 3,
  defaultView = 'chart',
  onViewChange,
  onDownload,
  className,
  children,
}: ChartFrameProps) {
  const [view, setView] = useState(defaultView);
  const [error, setError] = useState<string | null>(null);
  const [pageRaw, setPage] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const captionEl = useRef<HTMLParagraphElement>(null);
  const tableBox = useRef<HTMLDivElement>(null);
  const id = useId();
  const Heading = `h${level}` as 'h2' | 'h3' | 'h4';
  const stem = fileName ?? fileStem(title);

  async function downloadPng() {
    setError(null);
    try {
      const svg = body.current?.querySelector<SVGSVGElement>('svg[data-chart]') ?? body.current?.querySelector('svg');
      if (!svg) throw new Error('This chart has no drawing.');
      const words = captionText ?? (typeof caption === 'string' ? caption : '');
      const png = await svgToPng(svg, {
        scale: 2,
        padding: IMAGE_PADDING,
        title: heading.current ? { text: title, like: heading.current } : undefined,
        caption: words && captionEl.current ? { text: words, like: captionEl.current } : undefined,
      });
      downloadBlob(`${stem}.png`, png);
    } catch (e) {
      setError(failureMessage('make the image', e));
    }
  }

  async function delegated(format: 'png' | 'svg' | 'csv') {
    setError(null);
    try {
      await onDownload?.(format);
    } catch (e) {
      setError(failureMessage(format === 'csv' ? 'make the file' : 'make the image', e));
    }
  }

  const toggle: MenuItem =
    view === 'chart'
      ? { label: 'Show as table', icon: <Table2 aria-hidden />, onSelect: () => (setPage(0), setView('table'), onViewChange?.('table')) }
      : { label: 'Show as chart', icon: <LineChart aria-hidden />, onSelect: () => (setView('chart'), onViewChange?.('chart')) };
  const items: MenuItem[] = onDownload
    ? [
        toggle,
        { label: 'Download image (PNG)', icon: <Image aria-hidden />, onSelect: () => void delegated('png') },
        { label: 'Download vector image (SVG)', icon: <Image aria-hidden />, onSelect: () => void delegated('svg') },
        { label: 'Download data (CSV)', icon: <Download aria-hidden />, onSelect: () => void delegated('csv') },
      ]
    : [
        toggle,
        { label: 'Download image (PNG)', icon: <Image aria-hidden />, onSelect: () => void downloadPng() },
        {
          label: 'Download data (CSV)',
          icon: <Download aria-hidden />,
          onSelect: () => downloadText(`${stem}.csv`, tableToCsv(table), CSV_TYPE, { bom: true }),
        },
      ];
  const hasData = table.rows.length > 0;
  // A long table is shown a page at a time: thousands of rows at once make the page slow to draw and to read.
  const pages = Math.max(1, Math.ceil(table.rows.length / PAGE_ROWS));
  const page = Math.min(pageRaw, pages - 1);
  const from = page * PAGE_ROWS;
  const shownRows = pages > 1 ? table.rows.slice(from, from + PAGE_ROWS) : table.rows;
  const turn = (to: number) => {
    setPage(to);
    tableBox.current?.scrollTo({ top: 0 });
  };
  const [atStart, atEnd] = [page === 0, page === pages - 1];
  const pager = [
    { label: 'First', to: 0, off: atStart },
    { label: 'Earlier rows', to: page - 1, off: atStart },
    { label: 'Later rows', to: page + 1, off: atEnd },
    { label: 'Last', to: pages - 1, off: atEnd },
  ];

  return (
    <section aria-labelledby={id} data-testid="chart-frame" data-view={view} className={cn('space-y-2', className)}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <Heading id={id} ref={heading} className="text-title font-semibold text-fg">
          {title}
        </Heading>
        {(actions || hasData) && (
          <div className="flex shrink-0 items-center gap-1">
            {actions}
            {hasData && <OverflowMenu label={`More for ${title}`} items={items} />}
          </div>
        )}
      </div>
      {/* The chart stays mounted under the table so the image can still be made. */}
      <div ref={body} hidden={view === 'table'}>
        <ChartHintContext.Provider value={hasData ? 'Table view in the menu.' : ''}>{children}</ChartHintContext.Provider>
      </div>
      {view === 'table' && (
        <div
          ref={tableBox}
          className="max-h-80 w-fit max-w-full overflow-auto rounded-sm border border-line"
          tabIndex={0}
          role="region"
          aria-label={`${title}, as a table`}
        >
          <table className="min-w-[320px] border-collapse text-left text-body-sm tabular-nums">
            <THead>
              <tr>
                {table.columns.map((c, i) => (
                  <Th key={i} numeric={c.numeric}>
                    {c.label}
                  </Th>
                ))}
              </tr>
            </THead>
            <tbody>
              {shownRows.map((row, r) => (
                <Tr key={from + r}>
                  {row.map((cell, c) => (
                    <Td key={c} numeric={table.columns[c]?.numeric}>
                      {formatCell(cell, table.columns[c]?.digits)}
                    </Td>
                  ))}
                </Tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view === 'table' && pages > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted" data-testid="chart-table-pages">
          {/* A button with nowhere to go is marked unavailable, not switched off: switched off while it has focus, it would drop the keyboard to the top of the page. */}
          {pager.map((b) => (
            <Button key={b.label} size="xs" aria-disabled={b.off || undefined} className={PAGER_OFF} onClick={() => b.off || turn(b.to)}>
              {b.label}
            </Button>
          ))}
          <span aria-live="polite" className="tabular-nums">
            Rows {from + 1} to {from + shownRows.length} of {table.rows.length}
          </span>
        </div>
      )}
      {(caption ?? captionText) && hasData && (
        <p ref={captionEl} className="text-body-sm text-muted">
          {caption ?? captionText}
        </p>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </section>
  );
}
