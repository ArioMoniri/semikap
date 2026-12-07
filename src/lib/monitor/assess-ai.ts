/**
 * How the `tamias.monitor.v2` fields map to the ACR Assess-AI data
 * dictionary, checked against the official documents:
 *
 * - Assess-AI Ingest Specification, version 2.1 (16 Oct 2024), Appendix B
 *   "Data Dictionary Mappings": the element keys (`exam.accessionNumber`,
 *   `aiResult.swVersion`, ...) and the CSV column each one maps to.
 * - Assess-AI Data Dictionary (Excel workbook, one sheet, no version number;
 *   file dated 28 May 2025): element names, value sets, required or optional,
 *   who provides each element, and the DICOM tag.
 * - Assess-AI Report User Guide, version 1.0 (21 Apr 2025): the DART reports
 *   that the Monitoring page mirrors (see `registry-reports.ts`).
 *
 * Every Assess-AI element is listed in {@link ASSESS_AI_ELEMENTS}. Every
 * TAMIAS field is listed in {@link ASSESS_AI_MAPPING} with the element it
 * fills (or null for TAMIAS-only fields) and how the value relates. Elements
 * TAMIAS does not hold are in {@link ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS} with
 * the reason. docs/MONITORING.md section 8 prints the same tables; a test
 * keeps the two in step.
 */

export interface AssessAiDocument {
  title: string;
  version: string;
  date: string;
  note: string;
}

export const ASSESS_AI_DOCUMENTS = {
  ingest: {
    title: 'Assess-AI Ingest Specification',
    version: '2.1',
    date: '2024-10-16',
    note: 'ACR NRDR. The designed PDF is labelled v3; its revision table ends at 2.1. Appendix B holds the data dictionary mappings.',
  },
  dictionary: {
    title: 'Assess-AI Data Dictionary',
    version: 'none stated',
    date: '2025-05-28',
    note: 'ACR NRDR Excel workbook with one sheet; the date is the file date.',
  },
  reportGuide: {
    title: 'Assess-AI Report User Guide',
    version: '1.0',
    date: '2025-04-21',
    note: 'ACR. Describes the National Registry, Accrual and Facility Concordance dashboards.',
  },
} as const satisfies Record<string, AssessAiDocument>;

export type AssessAiRequirement = 'required' | 'optional';

/** One element of the Assess-AI data dictionary. */
export interface AssessAiElement {
  /** Appendix B key path, e.g. "exam.accessionNumber". */
  element: string;
  /** Element name as the data dictionary writes it. */
  dictionaryName: string;
  requirement: AssessAiRequirement;
  /** Column in the AI Results or Radiology Report CSV, when the element has one. */
  csvColumn?: string;
  /** Who fills it in: the site, ACR Connect, or the site with ACR Connect replacing it. */
  providedBy: 'site' | 'ACR Connect' | 'site, replaced by ACR Connect';
  dicomTag?: string;
  /** In the dictionary sheet but without an Appendix B key. */
  dictionaryOnly?: true;
}

const el = (
  element: string,
  dictionaryName: string,
  requirement: AssessAiRequirement,
  extra: Partial<Omit<AssessAiElement, 'element' | 'dictionaryName' | 'requirement'>> = {},
): AssessAiElement => ({ element, dictionaryName, requirement, providedBy: 'site', ...extra });

const dicom = (key: string, name: string, tag: string): AssessAiElement =>
  el(`dicomSeriesIndex.${key}`, name, 'optional', { dicomTag: tag });

/** Every element in the dictionary, keyed as in Appendix B. */
export const ASSESS_AI_ELEMENTS: readonly AssessAiElement[] = [
  el('organization.facilityId', 'Facility ID', 'required', { providedBy: 'ACR Connect' }),
  el('organization.corporateID', 'Corporate ID', 'required', { providedBy: 'ACR Connect' }),
  el('organization.connectNodeID', 'Connect Node Id', 'required', { providedBy: 'ACR Connect' }),
  el('patient.acrId', 'ACR ID', 'required', { csvColumn: 'Patient Identifier', providedBy: 'site, replaced by ACR Connect', dicomTag: '(0010,0020)' }),
  el('patient.datavantId', 'datavantId', 'optional', { providedBy: 'site, replaced by ACR Connect' }),
  el('patient.age', 'Age', 'optional', { csvColumn: 'Age', dicomTag: '(0010,1010)' }),
  el('patient.sex', 'Sex', 'optional', { csvColumn: 'Sex', dicomTag: '(0010,0040)' }),
  el('patient.ethnicity', 'Ethnicity', 'optional', { csvColumn: 'Ethnicity', dicomTag: '(0010,2160)' }),
  el('patient.race', 'Race', 'optional', { csvColumn: 'Race' }),
  el('exam.accessionNumber', 'Accession Number', 'required', { csvColumn: 'Accession Number', dicomTag: '(0008,0050)' }),
  el('exam.name', 'Name', 'optional', { csvColumn: 'Exam Name', dicomTag: '(0008,1030)' }),
  el('exam.date', 'Date', 'required', { csvColumn: 'Study Date', dicomTag: '(0008,0020)' }),
  el('exam.modalitiesInStudy', 'Modalities in Study', 'optional', { csvColumn: 'Modality', dicomTag: '(0008,0061)' }),
  el('exam.bodyPartExamined', 'Body Part Examined', 'optional', { csvColumn: 'Body Part Examined', dicomTag: '(0018,0015)' }),
  el('exam.contrast', 'Contrast', 'optional', { csvColumn: 'Contrast Indication' }),
  el('aiResult.result', 'AI Result- Result', 'required', { csvColumn: 'AI Result' }),
  el('aiResult.platform', 'AI Result- platform', 'optional', { csvColumn: 'Platform' }),
  el('aiResult.manufacturer', 'AI Result- Manufacturer', 'required', { csvColumn: 'Manufacturer' }),
  el('aiResult.model', 'AI Result- model', 'required', { csvColumn: 'Model' }),
  el('aiResult.swVersion', 'AI Result- sw Version', 'required', { csvColumn: 'Software Version' }),
  el('aiResult.resultIndicator', 'AI Result- Result Indicator', 'required', { csvColumn: 'Result Indicator' }),
  el('aiResult.inferenceDate', 'AI Result- Inference Date', 'required', { csvColumn: 'Inference Date' }),
  el('radiologyReport.reportText', 'Report Text', 'required', { csvColumn: 'Report Text' }),
  el('radiologyReport.physicianId', 'Physician ID', 'optional', { csvColumn: 'Physician ID', dicomTag: '(0008,0100)' }),
  dicom('modality', 'Modality', '(0008,0060)'),
  dicom('stationName', 'Station Name', '(0008,1010)'),
  dicom('softwareVersion', 'Software Version', '(0018,1020)'),
  dicom('deviceSerialNumber', 'Device Serial Number', '(0018,1000)'),
  dicom('lastCalibration', 'Last Calibration', '(0018,1200)'),
  dicom('spatialResolution', 'Spatial Resolution', '(0018,1050)'),
  dicom('manufacturer', 'Manufacturer', '(0008,0070)'),
  dicom('modelName', 'Model Name', '(0008,1090)'),
  dicom('lossyImageCompression', 'Lossy Image Compression', '(0028,2110)'),
  dicom('imageType', 'Image Type', '(0008,0008)'),
  dicom('laterality', 'Laterality', '(0020,0060)'),
  dicom('imageLaterality', 'Image Laterality', '(0020,0062)'),
  dicom('contrastBolusAgent', 'Contrast Bolus Agent', '(0018,0010)'),
  dicom('sliceThickness', 'Slice Thickness', '(0018,0050)'),
  dicom('patientPosition', 'Patient Position', '(0018,5100)'),
  dicom('convolutionKernel', 'Convolution Kernel', '(0018,1210)'),
  dicom('scanningSequence', 'Scanning Sequence', '(0018,0021)'),
  dicom('acquisitionType', 'Acquisition Type', '(0018,0023)'),
  dicom('temporalResolution', 'Temporal Resolution', '(0020,0110)'),
  dicom('receiveCoilName', 'Receive Coil Name', '(0018,1250)'),
  dicom('transmitCoilName', 'Transmit Coil Name', '(0018,1251)'),
  dicom('magneticFieldStrength', 'Magnetic Field Strength', '(0018,0087)'),
  dicom('scanOptions', 'Scan Options', '(0018,0022)'),
  dicom('patientOrientation', 'Patient Orientation', '(0020,0020)'),
  dicom('outputPower', 'Output Power', '(0018,5000)'),
  dicom('transducerType', 'Transducer Type', '(0018,6031)'),
  dicom('transducerData', 'Transducer Data', '(0018,5010)'),
  dicom('viewPosition', 'View Position', '(0018,5101)'),
  dicom('radiopharmaceutical', 'Radiopharmaceutical', '(0018,0031)'),
  dicom('radionuclideTotalDose', 'Radionuclide Total Dose', '(0018,1074)'),
  { ...dicom('seriesDescription', 'Series Description', '(0008,103E)'), dictionaryOnly: true },
  { ...dicom('sopClassUid', 'SOP Class UID', '(0008,0016)'), dictionaryOnly: true },
];

/**
 * How a TAMIAS value relates to the Assess-AI element it fills:
 * - same: same meaning and value set.
 * - pseudonymised: the identifier, hashed on this device with the profile's salt.
 * - banded: an age band instead of the age in years.
 * - binarised: the result reduced to positive, negative, indeterminate or failed.
 * - derived: a label extracted from the element (the report), not the element.
 * - nearest: the closest TAMIAS concept; Assess-AI fills the element another way.
 * - tamias-only: no Assess-AI element.
 */
export type AssessAiMatch = 'same' | 'pseudonymised' | 'banded' | 'binarised' | 'derived' | 'nearest' | 'tamias-only';

export interface AssessAiFieldMapping {
  /** `tamias.monitor.v2` record path. */
  tamias: string;
  /** TAMIAS CSV column. */
  csv: string;
  /** Appendix B element this field fills; null for TAMIAS-only fields. */
  assessAiElement: string | null;
  match: AssessAiMatch;
  note?: string;
}

const m = (tamias: string, csv: string, assessAiElement: string | null, match: AssessAiMatch, note?: string): AssessAiFieldMapping => ({
  tamias,
  csv,
  assessAiElement,
  match,
  ...(note ? { note } : {}),
});

export const ASSESS_AI_MAPPING: readonly AssessAiFieldMapping[] = [
  m('accessionNumber', 'accession_number', 'exam.accessionNumber', 'pseudonymised', 'Salted SHA-256 made on this device; raw accession numbers are refused.'),
  m('acrId', 'acr_id', 'patient.acrId', 'pseudonymised', 'Assess-AI derives the ACR ID from the patient ID with the ACR Connect MPI service; TAMIAS uses a local salted hash in the same place.'),
  m('examDate', 'exam_date', 'exam.date', 'same', 'ISO 8601 in TAMIAS; written as YYYYMMDD in the Assess-AI CSV.'),
  m('site', 'site', 'organization.facilityId', 'nearest', 'A free local label. Assess-AI sets the facility, corporate and Connect node IDs itself.'),
  m('examName', 'exam_name', 'exam.name', 'same'),
  m('modalitiesInStudy', 'modalities_in_study', 'exam.modalitiesInStudy', 'same'),
  m('modality', 'modality', 'dicomSeriesIndex.modality', 'same', 'Also written to the Modality CSV column when modalities_in_study is empty.'),
  m('bodyPartExamined', 'body_part_examined', 'exam.bodyPartExamined', 'same'),
  m('contrast', 'contrast', 'exam.contrast', 'same'),
  m('manufacturer', 'manufacturer', 'dicomSeriesIndex.manufacturer', 'same', 'The scanner manufacturer, not the AI vendor (ai_manufacturer).'),
  m('modelName', 'model_name', 'dicomSeriesIndex.modelName', 'same'),
  m('stationName', 'station_name', 'dicomSeriesIndex.stationName', 'same'),
  m('softwareVersion', 'software_version', 'dicomSeriesIndex.softwareVersion', 'same', 'The scanner software, not the AI version (ai_sw_version).'),
  m('kvp', 'kvp', null, 'tamias-only', 'Kept for CT drift checks; not in the dictionary.'),
  m('sliceThickness', 'slice_thickness', 'dicomSeriesIndex.sliceThickness', 'same'),
  m('convolutionKernel', 'convolution_kernel', 'dicomSeriesIndex.convolutionKernel', 'same'),
  m('ageBand', 'age_band', 'patient.age', 'banded', 'Assess-AI takes the age in years (0 to 125). TAMIAS stores the dashboard age group instead and leaves Age empty on export.'),
  m('sex', 'sex', 'patient.sex', 'same', 'M, F or O; TAMIAS also allows U (unknown), exported as empty.'),
  m('race', 'race', 'patient.race', 'same'),
  m('ethnicity', 'ethnicity', 'patient.ethnicity', 'same'),
  m('aiResult.model', 'ai_model', 'aiResult.model', 'same'),
  m('aiResult.swVersion', 'ai_sw_version', 'aiResult.swVersion', 'same'),
  m('aiResult.manufacturer', 'ai_manufacturer', 'aiResult.manufacturer', 'same'),
  m('aiResult.platform', 'ai_platform', 'aiResult.platform', 'same'),
  m('aiResult.resultIndicator', 'ai_result_indicator', 'aiResult.resultIndicator', 'same'),
  m('aiResult.result', 'ai_result', 'aiResult.result', 'binarised', 'Used for agreement. Exported when ai_raw_result is empty.'),
  m('aiResult.rawResult', 'ai_raw_result', 'aiResult.result', 'same', 'The value as the product reported it (a word, a RadElement code or a measurement).'),
  m('aiResult.score', 'ai_score', null, 'tamias-only'),
  m('aiResult.threshold', 'ai_threshold', null, 'tamias-only'),
  m('aiResult.outputClass', 'ai_class', null, 'tamias-only'),
  m('aiResult.ordinal', 'ai_ordinal', null, 'tamias-only'),
  m('aiResult.ordinalLevels', 'ai_ordinal_levels', null, 'tamias-only'),
  m('aiResult.inferenceDate', 'ai_inference_date', 'aiResult.inferenceDate', 'same', 'ISO 8601 in TAMIAS; YYYYMMDD in the Assess-AI CSV.'),
  m('aiShownToReader', 'ai_shown_to_reader', null, 'tamias-only'),
  m('read.result', 'read_result', 'radiologyReport.reportText', 'derived', 'The finding taken from the report. Assess-AI receives the text and labels it centrally; TAMIAS never stores the text.'),
  m('read.source', 'read_source', null, 'tamias-only'),
  m('read.physicianId', 'read_physician_id', 'radiologyReport.physicianId', 'pseudonymised', 'Hashed like the accession number.'),
  m('read.extractorVersion', 'read_extractor_version', null, 'tamias-only'),
  m('read.labelDateTime', 'read_label_datetime', null, 'tamias-only'),
  m('read.ordinal', 'read_ordinal', null, 'tamias-only'),
  m('truth.result', 'truth_result', null, 'tamias-only', 'Assess-AI compares against report labels only.'),
  m('truth.source', 'truth_source', null, 'tamias-only'),
  m('truth.labelDateTime', 'truth_label_datetime', null, 'tamias-only'),
];

export interface AssessAiElementWithoutField extends AssessAiElement {
  why: string;
}

const NOT_HELD_WHY: Readonly<Record<string, string>> = {
  'organization.facilityId': 'Filled by ACR Connect from NRDR; left empty on export.',
  'organization.corporateID': 'Filled by ACR Connect; left empty on export.',
  'organization.connectNodeID': 'Filled by ACR Connect; left empty on export.',
  'patient.datavantId': 'Tokens are attached by ACR Connect; TAMIAS does not collect them.',
  'radiologyReport.reportText': 'Never stored: report text can identify the patient. TAMIAS keeps the extracted label (read_result).',
  'dicomSeriesIndex.deviceSerialNumber': 'Not collected on purpose: it identifies a single device. Station name and model name are enough to follow a scanner.',
};

const DEFAULT_NOT_HELD =
  'Optional; not held yet. TAMIAS keeps the scanner fields its drift checks use.';

const mapped = new Set(ASSESS_AI_MAPPING.map((x) => x.assessAiElement).filter((x): x is string => x !== null));

/** Assess-AI elements that no TAMIAS field fills, with the reason. */
export const ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS: readonly AssessAiElementWithoutField[] = ASSESS_AI_ELEMENTS.filter(
  (e) => !mapped.has(e.element),
).map((e) => ({ ...e, why: NOT_HELD_WHY[e.element] ?? DEFAULT_NOT_HELD }));

/** The element entry for an Appendix B key. */
export function assessAiElement(key: string): AssessAiElement | undefined {
  return ASSESS_AI_ELEMENTS.find((e) => e.element === key);
}
