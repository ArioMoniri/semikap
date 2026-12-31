// A DICOM whole-slide image streamed from a DICOMweb server (A3). The series'
// instance metadata (WADO-RS, DICOM JSON) describes the levels as a file
// header would; each frame is fetched (WADO-RS frames, as stored) only when
// the slide view, a model or SAM reads the part of the slide it covers, then
// decoded by the same decoders as a local DICOM slide (dicom-wsi.ts).
//
// It is opened from a small reference instead of a file (dicomweb-ref.ts).

import * as dcmjsNs from 'dcmjs';
import type { TileLoader } from '../../../types';
import { fetchFrame, seriesMetadata } from '../dicomweb/client';
import { assertDicomwebServerAllowed, hostOf } from '../dicomweb/servers';
import { SlideFormatError } from './errors';
import { wsiInstanceFromDataset, wsiLoaderFromInstances, type Ds, type WsiInstance } from './dicom-wsi';
import { sharedTiffDecodePool, type TiffDecodePool } from './tiff-decode-pool';
import type { DicomwebSlideRef } from './dicomweb-ref';

const dcmjs = ((dcmjsNs as unknown as { default?: typeof dcmjsNs }).default ?? dcmjsNs) as typeof dcmjsNs;

const WSI_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.77.1.6';
/** Opens the slide a reference names. Only the frames read are fetched. */
export async function createDicomwebWsiTileLoader(
  ref: DicomwebSlideRef,
  name: string,
  opts: { decodePool?: TiffDecodePool | null; signal?: AbortSignal } = {}
): Promise<TileLoader> {
  assertDicomwebServerAllowed(ref.server);
  const pool = opts.decodePool === undefined ? sharedTiffDecodePool() : opts.decodePool;
  const host = hostOf(ref.server);
  const json = await seriesMetadata(ref.server, ref.study, ref.series, opts.signal);
  const instances: WsiInstance[] = [];
  for (const item of json) {
    const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(item as never) as Ds;
    if (ds.SOPClassUID !== WSI_SOP_CLASS && (ds.SOPClassUID as unknown[] | undefined)?.[0] !== WSI_SOP_CLASS) continue;
    const sop = String(Array.isArray(ds.SOPInstanceUID) ? ds.SOPInstanceUID[0] : ds.SOPInstanceUID);
    let ts = String((Array.isArray(ds.TransferSyntaxUID) ? ds.TransferSyntaxUID[0] : ds.TransferSyntaxUID) ?? '');
    const flavour = Array.isArray(ds.ImageType) ? String(ds.ImageType[2] ?? '').toUpperCase() : '';
    // Without the stored transfer syntax in the metadata, the first frame says it.
    if (!ts && flavour === 'VOLUME') ts = (await fetchFrame(ref.server, ref.study, ref.series, sop, 1, opts.signal)).transferSyntax ?? '';
    let inst: WsiInstance;
    try {
      inst = wsiInstanceFromDataset(ds, ts || '1.2.840.10008.1.2.1');
    } catch (e) {
      throw new SlideFormatError(`A slide image on ${host} could not be read: ${(e as Error).message}.`);
    }
    const expected = inst.transferSyntax;
    inst.frame = async (k) => {
      const f = await fetchFrame(ref.server, ref.study, ref.series, sop, k + 1);
      if (f.transferSyntax && f.transferSyntax !== expected) {
        throw new SlideFormatError(`The DICOMweb server ${host} sent a frame in ${f.transferSyntax} instead of ${expected}.`);
      }
      return f.bytes;
    };
    instances.push(inst);
  }
  if (instances.length === 0) {
    throw new SlideFormatError(`The series on ${host} holds no whole-slide image (VL Whole Slide Microscopy).`);
  }
  return wsiLoaderFromInstances(instances, name, pool);
}
