/**
 * Evaluate › a comparison's Summary: one plain note when its results were
 * scored with a label list other than the one in use, or with several
 * (lib/labels/stamp.ts). Results from before stamps existed say nothing.
 */
import { activeList } from '../lib/labels/lists';
import { labelListStamp, scoredUnderOtherList } from '../lib/labels/stamp';
import { useLabelSchemaStore } from '../lib/labels/store';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { InlineMessage } from './ui/Panel';

export function LabelListNote({ records }: { records: readonly BenchmarkRecord[] }) {
  const list = useLabelSchemaStore((s) => activeList(s.record));
  if (!scoredUnderOtherList(records, labelListStamp(list))) return null;
  return <InlineMessage role="note">Some results were scored with a different label list.</InlineMessage>;
}
