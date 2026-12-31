import { useCallback, useState } from 'react';
import { CollapsibleSection } from '../ui/Collapsible';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import type { CellsRun } from '../../lib/pathology/baseline/cells-run';
import type { PickedSlide, SlideMetadata } from '../../types';
import { BaselineCellsSection } from './BaselineCellsSection';
import { BaselineQcSection } from './BaselineQcSection';
import { BaselineScoresSection } from './BaselineScoresSection';
import { BaselineStainSection } from './BaselineStainSection';
import type { StainNorm } from '../../lib/pathology/baseline/stain-norm';

interface Props {
  viewer(): OsdViewer | null;
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: { x: number; y: number } | null;
  /** The stain normalisation on screen, and how to change it (a display setting). */
  stainNorm: StainNorm | null;
  onStainNorm(norm: StainNorm | null): void;
}

type Owner = 'qc' | 'cells' | 'scores';

/**
 * The built-in tools: classical, transparent methods that run on the device
 * without a model file. Research aids; every rule they use is shown. They
 * share one overlay layer: the tool run or shown last owns it.
 */
export function PathologyBaselinePanel({ stainNorm, onStainNorm, ...props }: Props) {
  const [owner, setOwner] = useState<Owner | null>(null);
  const [cells, setCells] = useState<CellsRun | null>(null);
  const toQc = useCallback(() => setOwner('qc'), []);
  const toCells = useCallback(() => setOwner('cells'), []);
  const toScores = useCallback(() => setOwner('scores'), []);
  return (
    <div data-testid="pathology-builtin-tools">
      <CollapsibleSection title="Slide quality" keepMounted>
        <BaselineQcSection {...props} active={owner === 'qc'} onActivate={toQc} />
      </CollapsibleSection>
      <CollapsibleSection title="Cells and IHC" keepMounted>
        <BaselineCellsSection {...props} active={owner === 'cells'} onActivate={toCells} onCells={setCells} />
      </CollapsibleSection>
      <CollapsibleSection title="Stain normalisation" keepMounted>
        <BaselineStainSection viewer={props.viewer} meta={props.meta} current={stainNorm} onChange={onStainNorm} />
      </CollapsibleSection>
      <CollapsibleSection title="Scores" keepMounted>
        <BaselineScoresSection {...props} cells={cells} active={owner === 'scores'} onActivate={toScores} />
      </CollapsibleSection>
    </div>
  );
}
