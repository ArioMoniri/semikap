// What a slide is called outside the screen (#262). Its file name is often
// the accession number and block (S24-012345_A1.svs), and its folder can
// hold a patient's name. The name is shown only while the slide is open;
// export file names, the result and mask JSON, the audit log and the
// recent-files list use a neutral name instead: `slide-` and the first 12
// hex digits of the slide's SHA-256, which the JSON carries in full anyway.
// The public example keeps its own name. Free text that goes into the audit
// log passes through the crash log's scrubbing rule (diagnostics/scrub.ts).

import type { AuditEntry } from '../fs/audit';
import { scrub } from '../diagnostics/scrub';
import { neutralSlideLabel, type RecentFile } from '../state/recent-files';
import type { PathologyROI, PickedSlide, SlideMetadata } from '../../types';
import type { MppSource } from './mpp-source';

/** `slide-<first 12 hex of the SHA-256>`, or `slide` while it is not known. */
export function neutralSlideName(sha256: string | null): string {
  return sha256 && /^[0-9a-f]{12}/i.test(sha256) ? `slide-${sha256.slice(0, 12).toLowerCase()}` : 'slide';
}

/** The name a slide gets in exports: neutral, except for the public example. */
export function slideExportName(slide: { name: string }, sha256: string | null, opts: { example: boolean }): string {
  return opts.example ? slide.name : neutralSlideName(sha256);
}

const FORMAT_LABEL: Record<string, string> = {
  'ome-tiff': 'OME-TIFF',
  svs: 'SVS',
  ndpi: 'NDPI',
  scn: 'SCN',
  mrxs: 'MRXS',
  czi: 'CZI',
  jp2: 'JPEG 2000',
  dicom: 'DICOM',
  tiff: 'TIFF',
  png: 'PNG',
  jpeg: 'JPEG',
};

/** The recent-files entry of an opened slide: its format and size, no name or path. */
export function slideRecentFile(
  slide: PickedSlide,
  meta: Pick<SlideMetadata, 'width' | 'height'>,
  opts: { example: boolean; now?: Date }
): RecentFile {
  const now = opts.now ?? new Date();
  const name = opts.example
    ? slide.name
    : neutralSlideLabel(FORMAT_LABEL[slide.format] ?? 'Image', meta.width, meta.height);
  return {
    // `-slide-` marks a pathology entry for lists saved before `workspace` existed (recent-files.ts).
    id: `${now.getTime()}-slide-${opts.example ? slide.name.slice(-12) : slide.format}`,
    kind: 'image',
    name,
    path: opts.example ? slide.hint : name,
    bytes: slide.bytes.byteLength,
    loadedAt: now.toISOString(),
    workspace: 'pathology',
  };
}

/** The audit entry of a finished model run: the slide by its neutral name and hash. */
export function pathologyRunAudit(i: {
  slide: { name: string };
  sha256: string | null;
  example: boolean;
  model: { name: string; hash: string };
  kind: string;
  roi: PathologyROI;
  calibration: { x: number; y: number; source: MppSource };
  provider: string;
  durationMs: number;
}): Omit<AuditEntry, 'ts'> {
  return {
    kind: 'inference',
    message: scrub(`Pathology inference completed (${i.kind})`),
    details: {
      slide: slideExportName(i.slide, i.sha256, { example: i.example }),
      slideSha256: i.sha256,
      model: scrub(i.model.name, 200),
      modelHash: i.model.hash,
      roi: i.roi,
      slideMpp: i.calibration.x,
      slideMppY: i.calibration.y,
      mppSource: i.calibration.source,
      provider: i.provider,
      durationMs: Math.round(i.durationMs),
    },
  };
}
