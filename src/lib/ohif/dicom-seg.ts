/**
 * DICOM-SEG bytes from the dataset OHIF's `generateSegmentation` command
 * builds (@cornerstonejs/adapters: a naturalized dcmjs dataset that
 * references the source series). OHIF's own download command names the file
 * after the segmentation label and saves it from inside the viewer; TAMIAS
 * writes the Part-10 file itself so it can name and save it like its other
 * exports.
 */
import * as dcmjsNs from 'dcmjs';

interface DcmjsWriter {
  data: {
    DicomMetaDictionary: { denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
  };
}
const dcmjs = dcmjsNs as unknown as DcmjsWriter;

const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const IMPLEMENTATION_CLASS_UID = '2.25.80302813137786398554742050926734630921';

function transferSyntax(meta: unknown): string {
  const ts = (meta as { TransferSyntaxUID?: unknown } | undefined)?.TransferSyntaxUID;
  const v = typeof ts === 'object' && ts && 'Value' in ts ? (ts as { Value?: unknown[] }).Value?.[0] : ts;
  return typeof v === 'string' && v ? v : EXPLICIT_VR_LE;
}

/** Write a naturalized DICOM-SEG dataset as a Part-10 file. */
export function segDatasetToPart10(dataset: Record<string, unknown>): Uint8Array<ArrayBuffer> {
  const { _meta, ...attrs } = dataset;
  if (attrs.Modality !== 'SEG' || typeof attrs.SOPInstanceUID !== 'string') {
    throw new Error('The viewer did not produce a DICOM-SEG dataset');
  }
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: attrs.SOPClassUID,
    MediaStorageSOPInstanceUID: attrs.SOPInstanceUID,
    TransferSyntaxUID: transferSyntax(_meta),
    ImplementationClassUID: IMPLEMENTATION_CLASS_UID,
    ImplementationVersionName: 'TAMIAS',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(attrs);
  return new Uint8Array(dict.write());
}
