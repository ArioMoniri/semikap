/**
 * How the `tamias.monitor.v1` fields relate to what the ACR Assess-AI
 * registry collects, from public ACR sources (December 2026).
 *
 * The Assess-AI Data Dictionary (an Excel workbook) and the Ingest
 * Specification ("AssessAI_Ingest 1.17.docx") are listed on the NRDR support
 * site, but we have not been able to read either, so no Assess-AI element
 * name is confirmed: `assessAiElement` is null everywhere. What the public
 * sources do confirm is which kinds of data the registry takes; `evidence`
 * says, per field, whether that concept is confirmed by an ACR source,
 * inferred by us, or not collected by the registry.
 *
 * Once someone with the dictionary fills in `assessAiElement`, the names can
 * be swapped in one place (and docs/MONITORING.md, which a test keeps in
 * step with this table).
 */

export type AssessAiEvidence = 'confirmed' | 'inferred' | 'not-collected';

export type AssessAiCategory =
  | 'image study metadata'
  | 'AI result'
  | 'patient demographics'
  | 'radiology report'
  | 'facility'
  | 'identifiers';

interface AssessAiSource {
  title: string;
  publisher: string;
  url: string;
}

/** Public sources the mapping relies on. Search excerpts only; see docs/MONITORING.md. */
export const ASSESS_AI_SOURCES = {
  'acr-performance': {
    title: 'Assess-AI Algorithm Performance Monitoring',
    publisher: 'ACR Data Science Institute',
    url: 'https://www.acr.org/Data-Science-and-Informatics/AI-in-Your-Practice/Performance-Monitoring',
  },
  'acr-data': {
    title: 'What Data is Used For (Assess-AI)',
    publisher: 'ACR Data Science Institute',
    url: 'https://www.acr.org/Data-Science-and-Informatics/AI-in-Your-Practice/Performance-Monitoring/What-Data-is-Used',
  },
  'acr-reports': {
    title: 'Assess-AI Reports',
    publisher: 'ACR Data Science Institute',
    url: 'https://www.acr.org/Data-Science-and-Informatics/AI-in-Your-Practice/Performance-Monitoring/Reports',
  },
  'nrdr-faq': {
    title: 'Assess-AI FAQs',
    publisher: 'ACR NRDR support',
    url: 'https://nrdrsupport.acr.org/support/solutions/articles/11000129782-assess-ai-faqs',
  },
  'nrdr-dictionary': {
    title: 'Assess-AI Data Dictionary (Excel attachment; not read)',
    publisher: 'ACR NRDR support',
    url: 'https://nrdrsupport.acr.org/support/solutions/articles/11000129783-assess-ai-data-dictionary',
  },
  'nrdr-ingest': {
    title: 'Assess-AI Ingest Specification (AssessAI_Ingest 1.17.docx; not read)',
    publisher: 'ACR NRDR support',
    url: 'https://nrdrsupport.acr.org/support/solutions/articles/11000129784-assess-ai-ingest-specification',
  },
  'acr-connect': {
    title: 'ACR Connect overview',
    publisher: 'ACR Connect support',
    url: 'https://acrconnectsupport.acr.org/support/solutions/articles/11000129786-overview',
  },
  'jacr-2026': {
    title: "ACR's Assess-AI: A Registry for Real-World Performance Monitoring of Clinical Imaging AI (JACR 2026, DOI 10.1016/j.jacr.2026.04.024)",
    publisher: 'Journal of the American College of Radiology',
    url: 'https://www.jacr.org/article/S1546-1440(26)00231-0/fulltext',
  },
  'acr-fda-2024': {
    title: 'American College of Radiology Assess-AI (ACR slides, FDA Digital Health Advisory Committee)',
    publisher: 'ACR, hosted by FDA',
    url: 'https://www.fda.gov/media/184092/download',
  },
} as const satisfies Record<string, AssessAiSource>;

type SourceKey = keyof typeof ASSESS_AI_SOURCES;

export interface AssessAiFieldMapping {
  /** `tamias.monitor.v1` record path. */
  tamias: string;
  /** CSV column. */
  csv: string;
  category: AssessAiCategory;
  /** What the public sources call the concept (our wording). */
  concept: string;
  evidence: AssessAiEvidence;
  /** Official element name from the data dictionary; null until someone with access supplies it. */
  assessAiElement: string | null;
  sources: readonly SourceKey[];
  note?: string;
}

const DICOM: readonly SourceKey[] = ['acr-data', 'jacr-2026'];

export const ASSESS_AI_MAPPING: readonly AssessAiFieldMapping[] = [
  { tamias: 'examId', csv: 'exam_id', category: 'identifiers', concept: 'Accession number, de-identified by the ACR Connect master patient index', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq', 'acr-connect'], note: 'TAMIAS uses a salted SHA-256 made on this device instead.' },
  { tamias: 'patientKey', csv: 'patient_key', category: 'identifiers', concept: 'Patient ID, de-identified by the ACR Connect master patient index', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq', 'acr-connect'] },
  { tamias: 'examDateTime', csv: 'exam_datetime', category: 'image study metadata', concept: 'Study date and time', evidence: 'inferred', assessAiElement: null, sources: [], note: 'Needed for the monthly concordance trend; not named in the public sources.' },
  { tamias: 'site', csv: 'site', category: 'facility', concept: 'Facility', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq', 'acr-fda-2024'] },
  { tamias: 'modality', csv: 'modality', category: 'image study metadata', concept: 'DICOM header metadata: modality', evidence: 'inferred', assessAiElement: null, sources: DICOM },
  { tamias: 'bodyPart', csv: 'body_part', category: 'image study metadata', concept: 'DICOM header metadata: body part', evidence: 'inferred', assessAiElement: null, sources: DICOM },
  { tamias: 'manufacturer', csv: 'manufacturer', category: 'image study metadata', concept: 'Scanner manufacturer, mapped to standard values', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026', 'acr-reports'] },
  { tamias: 'scannerModel', csv: 'scanner_model', category: 'image study metadata', concept: 'Scanner model, mapped to standard values', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026'] },
  { tamias: 'stationName', csv: 'station_name', category: 'image study metadata', concept: 'DICOM header metadata: station name', evidence: 'inferred', assessAiElement: null, sources: DICOM },
  { tamias: 'softwareVersion', csv: 'software_version', category: 'image study metadata', concept: 'DICOM header metadata: scanner software version', evidence: 'inferred', assessAiElement: null, sources: DICOM },
  { tamias: 'kvp', csv: 'kvp', category: 'image study metadata', concept: 'Technical parameters from the DICOM header: kVp', evidence: 'inferred', assessAiElement: null, sources: ['acr-fda-2024'], note: 'The slides name "technical parameters" as a dashboard subgroup, not the tags.' },
  { tamias: 'sliceThicknessMm', csv: 'slice_thickness_mm', category: 'image study metadata', concept: 'Technical parameters from the DICOM header: slice thickness', evidence: 'inferred', assessAiElement: null, sources: ['acr-fda-2024'] },
  { tamias: 'convolutionKernel', csv: 'convolution_kernel', category: 'image study metadata', concept: 'Technical parameters from the DICOM header: reconstruction kernel', evidence: 'inferred', assessAiElement: null, sources: ['acr-fda-2024'] },
  { tamias: 'ageBand', csv: 'age_band', category: 'patient demographics', concept: 'Patient age (from the DICOM header)', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026', 'acr-fda-2024'], note: 'TAMIAS keeps a band of at least 5 years, never the exact age.' },
  { tamias: 'sex', csv: 'sex', category: 'patient demographics', concept: 'Sex at birth (from the DICOM header)', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026', 'acr-fda-2024'] },
  { tamias: 'ai.modelId', csv: 'ai_model_id', category: 'AI result', concept: 'AI model, mapped to standard values', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026'], note: 'Assess-AI also records the AI manufacturer; TAMIAS has no separate field for it.' },
  { tamias: 'ai.modelVersion', csv: 'ai_model_version', category: 'AI result', concept: 'Model version', evidence: 'confirmed', assessAiElement: null, sources: ['acr-performance'], note: 'ACR says the registry tracks versioning; the element is not named.' },
  { tamias: 'ai.useCase', csv: 'use_case', category: 'AI result', concept: 'Use case (ICH, PE, pneumothorax, LVO, bone age, cervical spine fracture)', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026', 'acr-reports'] },
  { tamias: 'ai.result', csv: 'ai_result', category: 'AI result', concept: 'AI output, normalised to RadElement values (for example RDE1287 for ICH absent or present)', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026'] },
  { tamias: 'ai.score', csv: 'ai_score', category: 'AI result', concept: 'Raw AI score', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'ai.threshold', csv: 'ai_threshold', category: 'AI result', concept: 'Operating threshold', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'ai.outputClass', csv: 'ai_class', category: 'AI result', concept: 'Output class for multi-class products', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'ai.ordinal', csv: 'ai_ordinal', category: 'AI result', concept: 'Graded output', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'ai.ordinalLevels', csv: 'ai_ordinal_levels', category: 'AI result', concept: 'Size of the grade scale', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'ai.resultDateTime', csv: 'ai_result_datetime', category: 'AI result', concept: 'Time the AI result was produced', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'aiShownToReader', csv: 'ai_shown_to_reader', category: 'radiology report', concept: 'Whether the reader saw the AI output', evidence: 'not-collected', assessAiElement: null, sources: ['jacr-2026'] },
  { tamias: 'read.result', csv: 'read_result', category: 'radiology report', concept: 'Finding extracted from the de-identified report text by an LLM ("surrogate ground truth")', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq', 'jacr-2026'], note: 'Assess-AI receives the report text and extracts the label centrally; TAMIAS takes only the label and never the text.' },
  { tamias: 'read.source', csv: 'read_source', category: 'radiology report', concept: 'How the label was obtained (Assess-AI: always an LLM)', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq'] },
  { tamias: 'read.extractorVersion', csv: 'read_extractor_version', category: 'radiology report', concept: 'Version of the use-case prompt', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'read.labelDateTime', csv: 'read_label_datetime', category: 'radiology report', concept: 'Time the report was signed or the label extracted', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'read.ordinal', csv: 'read_ordinal', category: 'radiology report', concept: 'Graded read', evidence: 'inferred', assessAiElement: null, sources: [] },
  { tamias: 'truth.result', csv: 'truth_result', category: 'radiology report', concept: 'Adjudicated truth (the registry uses report labels only)', evidence: 'not-collected', assessAiElement: null, sources: ['nrdr-faq', 'jacr-2026'] },
  { tamias: 'truth.source', csv: 'truth_source', category: 'radiology report', concept: 'Source of adjudicated truth', evidence: 'not-collected', assessAiElement: null, sources: ['nrdr-faq'] },
  { tamias: 'truth.labelDateTime', csv: 'truth_label_datetime', category: 'radiology report', concept: 'Time of adjudication', evidence: 'not-collected', assessAiElement: null, sources: ['nrdr-faq'] },
];

export interface AssessAiElementWithoutField {
  concept: string;
  category: AssessAiCategory;
  evidence: AssessAiEvidence;
  assessAiElement: string | null;
  sources: readonly SourceKey[];
  why: string;
}

/** What Assess-AI collects that a TAMIAS record does not hold. */
export const ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS: readonly AssessAiElementWithoutField[] = [
  { concept: 'Radiology report text, de-identified', category: 'radiology report', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026', 'acr-data'], why: 'Report text can identify the patient; TAMIAS keeps only the extracted label.' },
  { concept: 'AI manufacturer, mapped to standard values', category: 'AI result', evidence: 'confirmed', assessAiElement: null, sources: ['jacr-2026'], why: 'No separate field yet; include the vendor in ai_model_id.' },
  { concept: 'Patient ethnicity', category: 'patient demographics', evidence: 'confirmed', assessAiElement: null, sources: ['acr-fda-2024'], why: 'Not collected by TAMIAS.' },
  { concept: 'Reading physician, de-identified (reports can be filtered by clinician)', category: 'identifiers', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq', 'acr-reports'], why: 'TAMIAS does not track individual readers.' },
  { concept: 'Facility characteristics for peer comparison: region, facility type, trauma level, urban or rural', category: 'facility', evidence: 'confirmed', assessAiElement: null, sources: ['nrdr-faq'], why: 'TAMIAS has no national benchmark to compare with.' },
];
