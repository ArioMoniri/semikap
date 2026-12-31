import { CollapsibleSection } from '../ui/Collapsible';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import type { PickedSlide, SlideMetadata } from '../../types';
import { BaselineQcSection } from './BaselineQcSection';

interface Props {
  viewer(): OsdViewer | null;
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: { x: number; y: number } | null;
}

/**
 * The built-in tools: classical, transparent methods that run on the device
 * without a model file. Research aids; every rule they use is shown.
 */
export function PathologyBaselinePanel(props: Props) {
  return (
    <div data-testid="pathology-builtin-tools">
      <CollapsibleSection title="Slide quality" keepMounted>
        <BaselineQcSection {...props} />
      </CollapsibleSection>
    </div>
  );
}
