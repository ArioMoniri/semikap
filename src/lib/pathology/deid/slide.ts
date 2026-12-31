// A de-identified copy of the open slide, for export (#378). The files are
// named by the slide's neutral name (`slide-<sha>`), never by the picked file
// names, and every file goes through the derived-file check last.

import type { PickedSlide } from '../../../types';
import { zipStored } from '../../export/zip';
import { deidentifyDicom, isDicom } from './dicom';
import { isJpeg, isPng, scrubDerived } from './derived';
import { deidentifyTiff, isTiff } from './tiff';
import { count } from '../../ui/format';

export interface DeidSlideFile {
  name: string;
  bytes: Uint8Array;
}

export interface DeidSlideReport {
  /** Label, macro and overview images left out (TIFF IFDs or DICOM instances). */
  associatedRemoved: number;
  fieldsCleared: string[];
  /** Files written: one, or a ZIP of a DICOM slide's instances. */
  files: number;
}

class DeidUnsupportedError extends Error {}

/** Formats a copy can be made of. */
export function canDeidentify(slide: Pick<PickedSlide, 'format' | 'bytes'>): boolean {
  return slide.format === 'dicom' || isTiff(slide.bytes) || isPng(slide.bytes) || isJpeg(slide.bytes);
}

function randomKey(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/**
 * The de-identified copy: one file for TIFF-based slides, PNG and JPEG; a
 * ZIP of the instances for a DICOM slide. `neutralName` names the files.
 */
export function deidentifySlide(
  slide: Pick<PickedSlide, 'format' | 'bytes' | 'files'>,
  neutralName: string,
  uidKey: string = randomKey()
): { file: DeidSlideFile; report: DeidSlideReport } {
  if (slide.format === 'dicom' || isDicom(slide.bytes)) {
    const inputs = [slide.bytes, ...(slide.files ?? []).map((f) => f.bytes).filter(isDicom)];
    const out: { name: string; data: Uint8Array }[] = [];
    let removed = 0;
    for (const bytes of inputs) {
      const r = deidentifyDicom(bytes, { neutralName, uidKey });
      if (!r.bytes) {
        removed += 1;
        continue;
      }
      out.push({ name: `${neutralName}/instance-${String(out.length + 1).padStart(3, '0')}.dcm`, data: r.bytes });
    }
    if (!out.length) throw new DeidUnsupportedError('The slide has no image left once its label and overview are taken out.');
    return {
      file: { name: `${neutralName}__deidentified.zip`, bytes: zipStored(out, new Date(0)) },
      report: {
        associatedRemoved: removed,
        fieldsCleared: ['names, identifiers and dates', 'UIDs', 'descriptions and private attributes'],
        files: out.length,
      },
    };
  }
  if (isTiff(slide.bytes)) {
    const { bytes, report } = deidentifyTiff(slide.bytes);
    const ext = slide.format === 'svs' ? 'svs' : slide.format === 'ndpi' ? 'ndpi' : slide.format === 'ome-tiff' ? 'ome.tif' : slide.format === 'scn' ? 'scn' : 'tif';
    return { file: { name: `${neutralName}__deidentified.${ext}`, bytes }, report: { ...report, files: 1 } };
  }
  if (isPng(slide.bytes) || isJpeg(slide.bytes)) {
    const ext = isPng(slide.bytes) ? 'png' : 'jpg';
    return {
      file: { name: `${neutralName}__deidentified.${ext}`, bytes: scrubDerived(slide.bytes, `x.${ext}`) },
      report: { associatedRemoved: 0, fieldsCleared: ['image metadata'], files: 1 },
    };
  }
  throw new DeidUnsupportedError('A de-identified copy can be made of TIFF-based, DICOM, PNG and JPEG slides.');
}

/** What the copy left out, in a line: no file name, no value from the slide. */
export function deidSummary(r: DeidSlideReport): string {
  const images =
    r.associatedRemoved > 0
      ? `${count(r.associatedRemoved, 'label, macro or overview image')} left out`
      : 'No label, macro or overview image was in the file';
  const fields = r.fieldsCleared.filter((f) => f !== 'label, macro and overview images');
  return `${images}; ${fields.length ? `cleared: ${fields.join(', ')}` : 'no identifying text was found'}.`;
}

