/**
 * Dataset catalogue: public CT collections with expert reference
 * segmentations that the app can download and run Library models on in one
 * batch (ported from v0.16.2's src/lib/catalog/catalog.ts; issue #192, S9).
 *
 * Both collections are published by The Cancer Imaging Archive under
 * CC BY 4.0 (checked against the IDC index's licence of every series), are
 * de-identified by TCIA, and are served by the NCI Imaging Data Commons
 * open-data bucket (./idc-files.ts), the one host these downloads use. The
 * cases are those v0.16.2 shipped (its pre-specified quality checks), each
 * with its CT series (and the contrast phase that was annotated) and its
 * expert DICOM-SEG, pinned by ./idc-pins.json.
 *
 * Cases are numbered 1..n in the catalogue's order and named that way in
 * results and messages; no patient id, series UID or file name is kept or shown.
 *
 * Left out (see the pull request for #192, S9):
 *   - MSD Task03 Liver (CC BY-SA 4.0): served only as a 29 GB archive from a
 *     host that is not allowed;
 *   - BTCV (Synapse data-use terms, an account): not an open licence;
 *   - local NIfTI or DICOM cases and Zenodo records: S11.
 */

import pins from './idc-pins.json';
import type { SeriesPin } from './idc-files';

export interface CatalogueCase {
  /** 1-based number in the dataset. */
  index: number;
  ct: SeriesPin;
  seg: SeriesPin;
  /** The annotated acquisition of a multi-phase CT series. */
  acquisition?: number;
}

export interface CatalogueDataset {
  id: string;
  name: string;
  /** One line: what it is. */
  summary: string;
  modality: 'CT';
  license: string;
  licenseUrl: string;
  /** Use limited to research (shown when true). */
  researchOnly: boolean;
  citation: string;
  doi: string;
  pageUrl: string;
  /** Where the files are read from. */
  host: string;
  /** How the reference is read, and its caveats. */
  reference: string;
  cases: readonly CatalogueCase[];
}

/** The catalogue's reference labels: the name of each value. */
export const REFERENCE_LABELS: Readonly<Record<number, string>> = Object.freeze({ 1: 'liver', 2: 'liver tumour' });

interface PinsFile {
  schema: 'tamias.idc-pins.v1';
  datasets: Array<{ id: string; cases: Array<{ ct: SeriesPin; seg: SeriesPin; acquisition?: number }> }>;
}

function casesOf(id: string): CatalogueCase[] {
  const ds = (pins as PinsFile).datasets.find((d) => d.id === id);
  if (!ds) throw new Error(`No pins for catalogue dataset ${id}.`);
  return ds.cases.map((c, i) => ({ index: i + 1, ct: c.ct, seg: c.seg, ...(c.acquisition !== undefined ? { acquisition: c.acquisition } : {}) }));
}

const IDC_HOST = 'idc-open-data.s3.amazonaws.com';
const CC_BY = { license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', researchOnly: false };

export const DATASET_CATALOGUE: readonly CatalogueDataset[] = [
  {
    id: 'hcc-tace-seg',
    name: 'HCC-TACE-Seg',
    summary: 'Contrast CT of the liver of patients with hepatocellular carcinoma, with expert liver and tumour segmentations.',
    modality: 'CT',
    ...CC_BY,
    citation:
      'Moawad AW, Fuentes D, Morshid A, et al. Multimodality annotated HCC cases with and without advanced imaging ' +
      'segmentation [Data set]. The Cancer Imaging Archive, 2021. doi:10.7937/TCIA.5FNA-0924',
    doi: '10.7937/TCIA.5FNA-0924',
    pageUrl: 'https://www.cancerimagingarchive.net/collection/hcc-tace-seg/',
    host: IDC_HOST,
    reference:
      'Expert DICOM-SEG: liver, mass, portal vein and aorta. Liver here is liver and mass together, tumour is the mass; ' +
      'vessels are left out, so intrahepatic portal vein is not liver. The annotated contrast phase of each CT is used. ' +
      '82 of the 105 patients: those that passed the quality checks of the earlier release (one annotated grid, not ' +
      'arterial only, the segmentation inside the CT).',
    cases: casesOf('hcc-tace-seg'),
  },
  {
    id: 'crlm',
    name: 'Colorectal-Liver-Metastases',
    summary: 'Portal venous CT before liver resection for colorectal metastases, with expert liver and tumour segmentations.',
    modality: 'CT',
    ...CC_BY,
    citation:
      'Simpson AL, Peoples J, Creasy JM, et al. Preoperative CT and survival data for patients undergoing resection of ' +
      'colorectal liver metastases. Sci Data 11, 172 (2024). doi:10.1038/s41597-024-02981-2. Data: ' +
      'Colorectal-Liver-Metastases, The Cancer Imaging Archive. doi:10.7937/QXK2-QG03',
    doi: '10.7937/QXK2-QG03',
    pageUrl: 'https://www.cancerimagingarchive.net/collection/colorectal-liver-metastases/',
    host: IDC_HOST,
    reference:
      'Expert DICOM-SEG: liver, planned liver remnant, hepatic and portal veins, tumours. Liver here is liver (with its ' +
      'remnant) and all tumours, tumour is all tumours together; veins are left out. 50 of the 197 patients: the first ' +
      '50 that passed the quality checks of the earlier release (slices of 5 mm or less, the segmentation on the CT grid).',
    cases: casesOf('crlm'),
  },
];

export function catalogueDataset(id: string): CatalogueDataset | undefined {
  return DATASET_CATALOGUE.find((d) => d.id === id);
}

/** Bytes a case's download takes: its CT series and its SEG. */
export function caseBytes(c: CatalogueCase): number {
  return c.ct.bytes + c.seg.bytes;
}

/** Bytes the whole dataset takes. */
export function datasetBytes(d: CatalogueDataset): number {
  return d.cases.reduce((s, c) => s + caseBytes(c), 0);
}

/** The case id results keep for a case: the dataset and its number, nothing about the patient. */
export function catalogueCaseId(d: Pick<CatalogueDataset, 'id'>, index: number): string {
  return `${d.id}-${String(index).padStart(3, '0')}`;
}
