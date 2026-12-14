/**
 * A saved comparison's details ("About this comparison", UX spec §3.3, §5): folded under the header,
 * Properties says what it compares and where its cases came from. A
 * comparison made from a Library dataset names the dataset and the version
 * it used ("Liver set, version a1b2c3"), with a line when the dataset has a
 * newer version or was deleted since: the comparison keeps its own.
 */

import type { Comparison } from '../../lib/benchmark/comparisons';
import { COMPARISON_TYPE_LABELS } from '../../lib/benchmark/comparisons';
import { SOURCE_OPTIONS } from '../../lib/benchmark/comparison-setup';
import { datasetRefText, shortVersion } from '../../lib/datasets/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { count, formatDate } from '../../lib/ui/format';
import { CollapsibleSection } from '../ui/Collapsible';
import { KeyValue } from '../ui/Panel';
import { Term } from '../ui/Term';
import { useDatasets } from '../library/useDatasets';

export function ComparisonDetails({ comparison: c }: { comparison: Comparison }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const { list, ready } = useDatasets(c.datasetRef ? profileId : null);
  const used = c.datasetRef && ready ? datasetRefText(c.datasetRef, list) : null;
  const rows: Array<[React.ReactNode, React.ReactNode]> = [
    ['Comparing', COMPARISON_TYPE_LABELS[c.type]],
    ['Models', c.models.map((m) => m.name).join(', ')],
    ['Cases', count(c.cases, 'case')],
    ['Cases from', SOURCE_OPTIONS[c.source].title],
  ];
  if (c.datasetRef) {
    rows.push([
      'Dataset',
      <span title={used?.text ?? c.datasetRef.name}>
        {used?.text ?? `${c.datasetRef.name}, version ${shortVersion(c.datasetRef.version)}`}
      </span>,
    ]);
    rows.push([
      <Term id="fingerprint">Case list fingerprint</Term>,
      <span className="font-mono">{shortVersion(c.datasetRef.fingerprint)}</span>,
    ]);
  } else if (c.dataset) {
    rows.push(['Results', <span title={c.dataset}>{c.dataset}</span>]);
  }
  rows.push(['Saved', formatDate(c.createdAt)]);
  return (
    <CollapsibleSection
      title="About this comparison"
      // Said where it is seen with the section folded; the full sentence is inside.
      trailing={used?.flag ?? undefined}
      className="mb-3 rounded-sm border border-line bg-panel"
      contentClassName="px-3 pb-3"
    >
      <h3 className="pb-1 pt-2 text-body-sm font-semibold text-muted">Properties</h3>
      <KeyValue rows={rows} className="max-w-[560px]" />
      {used?.note && <p className="pt-2 text-body-sm text-muted">{used.note}</p>}
    </CollapsibleSection>
  );
}
