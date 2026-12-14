/**
 * "How to benchmark": the two ways in (run models on cases, or import
 * results from a spreadsheet), as two short numbered lists.
 */

import { CollapsibleSection } from './ui/Collapsible';

const IMAGE_STEPS = [
  'Add two models in Library, or open an example that ships a model.',
  'One case: open a series, run a model, set a reference (a ground-truth mask or another model’s output), then score the result.',
  'Many cases: under Batch, choose the images (and ground-truth masks with matching names), Model A and Model B, then run the batch.',
  'Step through cases to see where the models disagree, then read the leaderboard and the paired statistics.',
];

const IMPORT_STEPS = [
  'Prepare a CSV or TSV with one row per case and model and a dice column (iou, hd95 and assd are optional). Download the template for the exact headers.',
  'Import the file under Import results. Each row becomes a record; no model runs and nothing leaves this device.',
  'The leaderboard and the paired statistics now include the imported models.',
];

function Steps({ title, steps }: { title: string; steps: string[] }) {
  return (
    <div className="space-y-1">
      <div className="text-body font-medium text-fg">{title}</div>
      <ol className="ml-4 list-decimal space-y-1 text-body-sm text-muted">
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </div>
  );
}

export function BenchmarkGuide() {
  return (
    <CollapsibleSection title="How to benchmark" className="rounded-sm border border-line" contentClassName="space-y-3">
      <Steps title="Run models on cases" steps={IMAGE_STEPS} />
      <Steps title="Import results from a spreadsheet" steps={IMPORT_STEPS} />
      <p className="text-body-sm text-subtle">
        Results are saved to the active profile on this computer. Create a named profile if several people use it.
      </p>
    </CollapsibleSection>
  );
}
