/**
 * Human names for the raw field keys the benchmark and analysis code uses
 * (record fields, case metadata, subgroup keys, sort keys), so the UI can show
 * "Body part" and "HD95 (mm)" instead of `bodyPart` and `hd95Mm`.
 */

export const FIELD_LABELS: Readonly<Record<string, string>> = {
  // Case and model
  caseId: 'Case',
  patientId: 'Patient',
  model: 'Model',
  datasetName: 'Dataset',
  // Case metadata / subgroup keys
  modality: 'Modality',
  bodyPart: 'Body part',
  contrast: 'Contrast',
  manufacturer: 'Manufacturer',
  scannerModel: 'Scanner model',
  sex: 'Sex',
  ageBand: 'Age band',
  ageYears: 'Age (years)',
  site: 'Site',
  sliceThicknessMm: 'Slice thickness (mm)',
  // Segmentation metrics
  dice: 'Dice',
  iou: 'IoU',
  hd95: 'HD95 (mm)',
  hd95Mm: 'HD95 (mm)',
  assd: 'ASSD (mm)',
  assdMm: 'ASSD (mm)',
  volumeDiffMl: 'Volume difference (ml)',
  // Classification metrics
  auroc: 'AUROC',
  auprc: 'AUPRC',
  brier: 'Brier score',
  ece: 'Calibration error (ECE)',
  sensitivity: 'Sensitivity',
  specificity: 'Specificity',
  // Runtime
  inferMs: 'Inference time (ms)',
  totalMs: 'Total time (ms)',
  metricMs: 'Scoring time (ms)',
};

/**
 * Human label for a field key. Unknown keys are split at camelCase boundaries
 * and sentence-cased ("somethingNew" → "Something new").
 */
export function fieldLabel(key: string): string {
  const known = FIELD_LABELS[key];
  if (known) return known;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
