/**
 * One figure of Evaluate › Many models: a {@link FigureSpec} drawn with the
 * chart kit (DotStrip, HeatGrid, LineChart, Scatter, RankDiagram) inside a
 * ChartFrame, and the files it is exported to.
 *
 * Exports are never made from the drawing on screen, which names the
 * datasets, models and cases as they are on this device. Each download asks
 * the page for the same figure built from the pseudonymised records
 * (lib/benchmark/many-models exportView), draws that one off screen in the
 * light theme on white, and writes it as a 300-dpi PNG, a standalone SVG or
 * the CSV of its table (./figure-files). Nothing is sent anywhere.
 */
import type { FigureSpec } from '../../lib/benchmark/many-models';
import { pCellText } from '../../lib/benchmark/many-models';
import { ChartFrame } from '../plots/ChartFrame';
import { DotStrip } from '../plots/DotStrip';
import { HeatGrid } from '../plots/HeatGrid';
import { LineChart, Scatter } from '../plots/Plots';
import { RankDiagram } from '../plots/RankDiagram';

/** The chart of a figure, without its frame. */
export function FigureChart({ spec }: { spec: FigureSpec }) {
  switch (spec.kind) {
    case 'ranks':
      return <RankDiagram models={spec.models} cd={spec.cd} cliques={spec.cliques} summary={spec.summary} />;
    case 'dots':
      return <DotStrip summary={spec.summary} rows={spec.rows} scale={spec.scale} domain={spec.domain} {...spec.titles} />;
    case 'heat':
      return (
        <HeatGrid
          summary={spec.summary}
          {...spec.data}
          domain={spec.domain}
          digits={spec.digits}
          format={spec.pValues ? pCellText : undefined}
        />
      );
    case 'line':
      return (
        <LineChart
          series={spec.series}
          xLabel={spec.xLabel}
          yLabel={spec.yLabel}
          xDomain={spec.xDomain}
          yDomain={spec.yDomain}
          width={480}
          height={280}
        />
      );
    case 'scatter':
      return <Scatter points={spec.points} groups={spec.groups} xLabel={spec.xLabel} yLabel={spec.yLabel} width={480} height={300} />;
  }
}

/** A figure on the page, with its menu; `onDownload` makes the files from the export view. */
export function ManyModelsFigure({
  spec,
  onDownload,
}: {
  spec: FigureSpec;
  onDownload: (spec: FigureSpec, format: 'png' | 'svg' | 'csv') => Promise<void>;
}) {
  return (
    <ChartFrame
      title={spec.title}
      caption={spec.caption}
      table={spec.table}
      level={3}
      onDownload={(format) => onDownload(spec, format)}
    >
      <FigureChart spec={spec} />
    </ChartFrame>
  );
}
