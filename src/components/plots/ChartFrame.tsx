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
 *   accessible alternative and what the CSV contains. The CSV starts with a
 *   byte-order mark so spreadsheet programs read non-ASCII labels correctly.
 * - The PNG is the first chart-kit drawing inside the frame (any `<svg>`
 *   otherwise), at twice its natural size, painted in the page with the
 *   current theme's colours. Nothing is sent anywhere.
 * - With an empty `table` there is no menu and no caption: an empty chart has
 *   nothing to show as a table, to download or to explain. The chart's own
 *   `empty` line says what to do.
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
import { OverflowMenu, type MenuItem } from '../ui/Menu';
import { InlineMessage } from '../ui/Panel';
import { Td, Th, THead, Tr } from '../ui/Table';

export interface ChartFrameProps {
  /** The chart's heading. */
  title: string;
  /** One line under the chart that says what it shows. */
  caption?: ReactNode;
  /** Every plotted value, as rows: the table view and the CSV. */
  table: ChartTable;
  /** File name for the downloads, without extension. Default: made from the title. */
  fileName?: string;
  /** Controls that belong to this chart, before the menu. */
  actions?: ReactNode;
  /** Heading level of the title. Default 3. */
  level?: 2 | 3 | 4;
  /** Start on the table. Default: the chart. */
  defaultView?: 'chart' | 'table';
  className?: string;
  /** The chart: a HeatGrid, SliceStrip or DotStrip, or any SVG chart. */
  children: ReactNode;
}

export function ChartFrame({
  title,
  caption,
  table,
  fileName,
  actions,
  level = 3,
  defaultView = 'chart',
  className,
  children,
}: ChartFrameProps) {
  const [view, setView] = useState(defaultView);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const Heading = `h${level}` as 'h2' | 'h3' | 'h4';
  const stem = fileName ?? fileStem(title);

  async function downloadPng() {
    setError(null);
    try {
      const svg = body.current?.querySelector<SVGSVGElement>('svg[data-chart]') ?? body.current?.querySelector('svg');
      if (!svg) throw new Error('This chart has no drawing.');
      downloadBlob(`${stem}.png`, await svgToPng(svg, { scale: 2 }));
    } catch (e) {
      setError(failureMessage('make the image', e));
    }
  }

  const items: MenuItem[] = [
    view === 'chart'
      ? { label: 'Show as table', icon: <Table2 aria-hidden />, onSelect: () => setView('table') }
      : { label: 'Show as chart', icon: <LineChart aria-hidden />, onSelect: () => setView('chart') },
    { label: 'Download image (PNG)', icon: <Image aria-hidden />, onSelect: () => void downloadPng() },
    {
      label: 'Download data (CSV)',
      icon: <Download aria-hidden />,
      onSelect: () => downloadText(`${stem}.csv`, tableToCsv(table), CSV_TYPE, { bom: true }),
    },
  ];
  const hasData = table.rows.length > 0;

  return (
    <section aria-labelledby={id} data-testid="chart-frame" data-view={view} className={cn('space-y-2', className)}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <Heading id={id} className="text-title font-semibold text-fg">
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
        {children}
      </div>
      {view === 'table' && (
        <div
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
              {table.rows.map((row, r) => (
                <Tr key={r}>
                  {row.map((cell, c) => (
                    <Td key={c} numeric={table.columns[c]?.numeric}>
                      {cell === null ? '–' : formatCell(cell, table.columns[c]?.digits)}
                    </Td>
                  ))}
                </Tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {caption && hasData && <p className="text-body-sm text-muted">{caption}</p>}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </section>
  );
}
