/**
 * The glossary: one plain-language explanation per metric, method and term
 * (UX spec 9.1.6 and 9.2). `<Term>` popovers read it, and so will the command
 * palette's Help group. Keep each definition to one line; longer explanations
 * belong in the docs file named by `docs`.
 */

/** Which way a number is better. 'n/a' for methods and concepts. */
export type Direction = 'higher' | 'lower' | 'closer-to-0' | 'n/a';

export const DIRECTIONS: readonly Direction[] = ['higher', 'lower', 'closer-to-0', 'n/a'];

export interface GlossaryEntry {
  id: string;
  /** Plain words first (rule 9.1.1), without the technical name. */
  label: string;
  /** Shorter plain label for tight table headers; falls back to `label`. */
  short?: string;
  /** The name experts scan for; shown once in parentheses. */
  technical: string;
  /** One line: what it is. */
  definition: string;
  /** Optional one line: when to use it (spec 9.1.6). */
  whenToUse?: string;
  direction: Direction;
  /** Range of values, e.g. "0 to 1". */
  range?: string;
  /** Unit, shown in the header after the technical name, e.g. "mm". */
  unit?: string;
  /** Docs file and optional anchor under docs/, e.g. "EVALUATION.md#decision-curves". */
  docs?: string;
  /** Whether the technical name goes in the label's parentheses (default true). */
  showTechnical?: boolean;
}

const ENTRIES = [
  // Segmentation metrics
  {
    id: 'dice',
    label: 'Overlap with reference',
    short: 'Overlap',
    technical: 'Dice',
    definition:
      'How much the model mask and the reference mask overlap. 1 means the masks match exactly.',
    whenToUse:
      'The headline score for segmentation; read it with the boundary error for thin or small structures.',
    direction: 'higher',
    range: '0 to 1',
    docs: 'EVALUATION.md#which-metric-and-how-n-is-reported',
  },
  {
    id: 'iou',
    label: 'Overlap, strict',
    short: 'Strict overlap',
    technical: 'IoU',
    definition:
      'Shared area divided by combined area. Always lower than Dice for the same case; usually tells the same story.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'hd95',
    label: 'Boundary error',
    technical: 'HD95',
    unit: 'mm',
    definition:
      "Distance within which 95% of each mask's edge lies from the other mask's edge (the worse of the two directions).",
    whenToUse:
      'When the outline matters, e.g. margins for surgery or radiotherapy; Dice can hide a stray blob far away.',
    direction: 'lower',
    range: '0 mm and up',
  },
  {
    id: 'assd',
    label: 'Average boundary error',
    short: 'Mean boundary error',
    technical: 'ASSD',
    unit: 'mm',
    definition: 'Mean distance between the model edge and the reference edge, measured both ways.',
    direction: 'lower',
    range: '0 mm and up',
  },
  {
    id: 'volume-error',
    label: 'Volume error',
    technical: 'Volume difference',
    unit: 'mL',
    showTechnical: false,
    definition: 'Model volume minus reference volume. Positive means the model segments too much.',
    direction: 'closer-to-0',
    range: 'Any value',
  },
  {
    id: 'label-origin',
    label: 'Origin',
    technical: 'Segment Algorithm Type',
    definition: "tool: a model's result. tool, edited: changed by hand since. assisted: a tool a person steered; edits not tracked.",
    whenToUse: 'hand: recorded as drawn here. not recorded: drawn with a viewer tool or opened from a file, so TAMIAS has no record.',
    direction: 'n/a',
    docs: 'EVALUATION.md#labels-file',
  },
  {
    id: 'inference-time',
    label: 'Time per case',
    technical: 'Inference time',
    unit: 'ms',
    showTechnical: false,
    definition: 'How long the model took to run on one case on this computer.',
    direction: 'lower',
    range: '0 ms and up',
  },
  // Classification and detection metrics
  {
    id: 'auroc',
    label: 'Ranking quality',
    technical: 'AUROC',
    definition:
      'How well the scores separate positive from negative cases. 0.5 is chance, 1 is perfect.',
    whenToUse:
      'To compare classifiers before a threshold is chosen; it says nothing about calibration.',
    direction: 'higher',
    range: '0 to 1',
    docs: 'EVALUATION.md#comparing-two-aucs-delong-with-confidence-intervals',
  },
  {
    id: 'brier',
    label: 'Probability error',
    technical: 'Brier score',
    definition: 'Mean squared gap between the predicted probability and the true label (0 or 1).',
    direction: 'lower',
    range: '0 to 1',
    docs: 'EVALUATION.md#2-decision-aware-scoring',
  },
  {
    id: 'sensitivity',
    label: 'Sensitivity',
    technical: 'true positive rate',
    showTechnical: false,
    definition: 'Share of truly positive cases the model calls positive at this threshold.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'specificity',
    label: 'Specificity',
    technical: 'true negative rate',
    showTechnical: false,
    definition: 'Share of truly negative cases the model calls negative at this threshold.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'ppv',
    label: 'Positive predictive value',
    short: 'Precision',
    technical: 'PPV',
    definition:
      'Share of positive calls that are truly positive. Depends on how common the condition is.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'npv',
    label: 'Negative predictive value',
    technical: 'NPV',
    definition:
      'Share of negative calls that are truly negative. Depends on how common the condition is.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'f1',
    label: 'Balance of precision and sensitivity',
    technical: 'F1',
    definition: 'Harmonic mean of PPV and sensitivity; ignores true negatives.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'youden-j',
    label: 'Youden index',
    technical: 'J',
    definition:
      'Sensitivity plus specificity minus 1. The threshold with the highest J balances both.',
    direction: 'higher',
    range: '-1 to 1',
  },
  {
    id: 'froc',
    label: 'Detection: sensitivity vs false positives',
    short: 'Detection curve',
    technical: 'FROC',
    definition:
      'Share of lesions found against false positives per image, as the score threshold changes.',
    whenToUse:
      'For detectors that mark several findings per image, where one AUROC per image is not enough.',
    direction: 'n/a',
  },
  {
    id: 'decision-cost',
    label: 'Decision cost',
    technical: 'S_ν',
    definition: 'Which model’s probabilities lead to better decisions near your thresholds.',
    direction: 'lower',
    range: '0 and up',
    docs: 'EVALUATION.md#2-decision-aware-scoring',
  },
  {
    id: 'decision-curve',
    label: 'Net benefit',
    technical: 'decision curve',
    definition:
      'True positives minus weighted false positives per patient, per threshold, vs treat-all and treat-none. Can be negative.',
    whenToUse:
      'To ask whether acting on the model beats treating everyone or no one at the thresholds you would use.',
    direction: 'higher',
    range: 'Below 0 up to the prevalence',
    docs: 'EVALUATION.md#decision-curves',
  },
  // Statistical methods
  {
    id: 'paired-comparison',
    label: 'Is the difference real?',
    technical: 'paired comparison',
    definition: 'Compares the two models on the same cases, case by case.',
    direction: 'n/a',
    docs: 'EVALUATION.md#1-paired-comparison-on-the-same-cases',
  },
  {
    id: 'delong',
    label: 'Compare AUROC',
    technical: 'DeLong',
    definition: 'Tests whether two AUROCs measured on the same cases differ.',
    whenToUse: 'Two classifiers scored on the same cases, compared before a threshold is fixed.',
    direction: 'n/a',
    docs: 'EVALUATION.md#comparing-two-aucs-delong-with-confidence-intervals',
  },
  {
    id: 'mcnemar',
    label: 'Compare accuracy at a threshold',
    technical: 'McNemar',
    definition:
      "Tests whether two classifiers' accuracy differs at one threshold, using the cases where only one of them is right.",
    whenToUse:
      'Once an operating threshold is fixed and both models made yes/no calls on the same cases.',
    direction: 'n/a',
  },
  {
    id: 'holm',
    label: 'Correction for several comparisons',
    technical: 'Holm',
    definition:
      'Adjusts p-values when several pairs are tested, so one lucky result is not read as real.',
    whenToUse: 'Whenever more than two models, or more than one label, are compared at once.',
    direction: 'n/a',
    docs: 'EVALUATION.md#leaderboard',
  },
  {
    id: 'alpha',
    label: 'Significance level',
    technical: 'α',
    definition:
      'How unlikely a difference must be by chance before it is called clear. 0.05 by default.',
    direction: 'n/a',
  },
  // Monitoring
  {
    id: 'input-change',
    label: 'Input change',
    technical: 'embedding drift',
    definition: 'How different recent images look to the model compared with its reference period.',
    direction: 'lower',
    range: 'About 0 and up',
    docs: 'MONITORING.md#input-drift-has-what-the-model-sees-changed',
  },
  {
    id: 'concordance',
    label: 'Agreement with readers',
    technical: 'concordance',
    definition: 'How often the AI result agrees with the reader’s report on the same exam.',
    direction: 'higher',
    range: '0 to 1',
    docs: 'MONITORING.md#2-agreement-statistics',
  },
  {
    id: 'stop-rule',
    label: 'Stop rule',
    technical: 'stop rule',
    showTechnical: false,
    definition:
      'A condition that pauses trust in a model, for example agreement below 0.85 for 2 weeks.',
    direction: 'n/a',
    docs: 'MONITORING.md#3-drift-alarms',
  },
  {
    id: 'cusum',
    label: 'Running-total limit',
    technical: 'CUSUM',
    definition:
      'Adds up small changes exam by exam and fires once the running total passes the limit.',
    whenToUse: 'Catches a slow, steady drop that no single month shows on its own.',
    direction: 'n/a',
    docs: 'MONITORING.md#performance-drift-has-agreement-changed',
  },
  {
    id: 'page-hinkley',
    label: 'Gradual shift check',
    technical: 'Page-Hinkley',
    definition: 'Follows the running average of the AI scores and fires when it moves away from where it started.',
    direction: 'n/a',
    docs: 'MONITORING.md#output-drift-has-what-the-model-says-changed',
  },
  {
    id: 'psi',
    label: 'Mix shift',
    technical: 'PSI',
    definition:
      'How much the share of each value changed between two periods. 0.25 or more is usually a real shift.',
    direction: 'lower',
    range: '0 and up',
    docs: 'MONITORING.md#input-drift-has-what-the-model-sees-changed',
  },
  {
    id: 'chi-square',
    label: 'Mix test',
    technical: 'chi-square',
    definition: "Tests whether the shares of a field's values differ between two periods by more than chance.",
    direction: 'n/a',
    docs: 'MONITORING.md#input-drift-has-what-the-model-sees-changed',
  },
  {
    id: 'ks',
    label: 'Spread test',
    technical: 'KS',
    definition: 'Tests whether a number, such as slice thickness, is spread differently in two groups of exams or images.',
    direction: 'n/a',
    docs: 'MONITORING.md#input-drift-has-what-the-model-sees-changed',
  },
  {
    id: 'domain-classifier-auc',
    label: 'How well a classifier tells the sets apart',
    technical: 'AUC',
    definition: '0.5 means the two image sets cannot be told apart; 1 means they are fully separable.',
    direction: 'lower',
    range: '0.5 to 1',
    docs: 'MONITORING.md#embedding-drift-has-what-the-images-look-like-changed',
  },
  {
    id: 'mmd',
    label: 'Distance between the image sets',
    technical: 'MMD²',
    definition: 'How far apart the two sets sit as the encoder sees them. 0 means no difference.',
    direction: 'lower',
    range: '0 and up',
    docs: 'MONITORING.md#embedding-drift-has-what-the-images-look-like-changed',
  },
  // Foundation models
  {
    id: 'encoders-vlms',
    label: 'Encoders and vision-language models',
    technical: 'foundation models',
    definition:
      'Models that turn images into features (encoders) or answer questions about them (VLMs).',
    direction: 'n/a',
    docs: 'FOUNDATION_MODELS.md',
  },
  {
    id: 'knn-k',
    label: 'Neighbours',
    technical: 'k',
    definition: 'How many most-similar labelled images vote on each image’s label.',
    direction: 'n/a',
    docs: 'FOUNDATION_MODELS.md#evaluation',
  },
  {
    id: 'probe-folds',
    label: 'Cross-validation folds',
    technical: 'probe folds',
    definition: 'How many parts the labelled set is split into to train and test the linear probe.',
    direction: 'n/a',
    docs: 'FOUNDATION_MODELS.md#evaluation',
  },
  {
    id: 'jepa',
    label: 'World model',
    technical: 'JEPA',
    definition: 'Predicts the features (not pixels) of hidden or future parts of a scan or clip.',
    direction: 'n/a',
    docs: 'FOUNDATION_MODELS.md#world-models-a-clip-read-as-frames-in-path-order',
  },
  {
    id: 'opset',
    label: 'ONNX version',
    technical: 'opset',
    definition:
      'The set of ONNX operations the model file uses. The app checks it when a model is added.',
    direction: 'n/a',
    docs: 'MODEL_LOADING.md',
  },
  // Workflow
  {
    id: 'freeze',
    label: 'Freeze comparison',
    technical: 'lock',
    showTechnical: false,
    definition: "Pins a comparison's results, reference set, settings and verdict by their SHA-256, so it can be checked later.",
    direction: 'n/a',
  },
  {
    id: 'agent-workups',
    label: 'Agent work-ups',
    technical: 'agent traces',
    definition: 'Scores each step of a diagnostic agent’s reasoning.',
    direction: 'n/a',
    docs: 'EVALUATION.md#3-step-level-scoring-of-diagnostic-traces',
  },
  {
    id: 'idc',
    label: 'Public archive',
    technical: 'IDC',
    definition: 'NCI Imaging Data Commons: public cancer imaging, streamed, nothing uploaded.',
    direction: 'n/a',
  },
  {
    id: 'manifest',
    label: 'Manifest',
    technical: 'tamias.dataset.v1',
    showTechnical: false,
    definition: 'The list of cases in a dataset and what is known about each. No images, no file names.',
    direction: 'n/a',
  },
  {
    id: 'fingerprint',
    label: 'Case list fingerprint',
    technical: 'fingerprint',
    definition: 'A code computed from the case ids and reference names. It does not cover the files themselves.',
    direction: 'n/a',
  },
  {
    id: 'fleiss-kappa',
    label: 'Agreement beyond chance',
    technical: "Fleiss' kappa",
    definition: 'How much several readers agree, after removing the agreement expected by chance. 1 is perfect, 0 is chance.',
    direction: 'higher',
    range: '−1 to 1',
  },
  {
    id: 'gwet-ac1',
    label: 'Agreement beyond chance, robust',
    technical: "Gwet's AC1",
    definition: 'Like kappa, but it does not collapse when one answer is much more common than the others.',
    direction: 'higher',
    range: '−1 to 1',
  },
  {
    id: 'krippendorff-alpha',
    label: 'Reliability with missing reads',
    technical: "Krippendorff's alpha",
    definition: 'Agreement between readers that allows for cases some readers did not read. 1 is perfect, 0 is chance.',
    direction: 'higher',
    range: '−1 to 1',
  },
  {
    id: 'icc',
    label: 'Agreement on measurements',
    technical: 'ICC',
    definition: 'How closely readers agree on a number, such as a size, compared with how much cases differ.',
    direction: 'higher',
    range: '0 to 1',
  },
  {
    id: 'leave-one-out',
    label: 'Leave-one-out reference',
    technical: 'leave-one-out',
    showTechnical: false,
    definition: 'Each reader’s reference leaves that reader out, so no one is scored against their own reads.',
    direction: 'n/a',
  },
  {
    id: 'mrmc',
    label: 'Multi-reader multi-case analysis',
    technical: 'MRMC',
    definition: 'A study design and test that generalise to other readers and cases. Not done here.',
    direction: 'n/a',
  },
  {
    id: 'browser-storage',
    label: 'Browser storage',
    technical: 'OPFS',
    showTechnical: false,
    definition:
      'Private storage inside this browser. Files stay on this device and clear with site data.',
    direction: 'n/a',
  },
] as const satisfies readonly GlossaryEntry[];

export type TermId = (typeof ENTRIES)[number]['id'];

export const GLOSSARY: readonly GlossaryEntry[] = ENTRIES;

const BY_ID = new Map<string, GlossaryEntry>(GLOSSARY.map((t) => [t.id, t]));

/** The entry for `id`; throws on an unknown id so a typo fails loudly in tests. */
export function term(id: TermId): GlossaryEntry {
  const t = BY_ID.get(id);
  if (!t) throw new Error(`Unknown glossary term: ${id}`);
  return t;
}

/**
 * Visible label: plain words, then the technical name and unit once in
 * parentheses, e.g. "Boundary error (HD95, mm)" (rule 9.1.1).
 */
export function termLabel(t: GlossaryEntry, variant: 'full' | 'short' = 'full'): string {
  const plain = variant === 'short' ? (t.short ?? t.label) : t.label;
  const paren = [t.showTechnical === false ? undefined : t.technical, t.unit]
    .filter(Boolean)
    .join(', ');
  return paren ? `${plain} (${paren})` : plain;
}

/** "Higher is better" etc. (rule 9.1.2); empty for 'n/a'. */
export function directionText(d: Direction): string {
  switch (d) {
    case 'higher':
      return 'Higher is better';
    case 'lower':
      return 'Lower is better';
    case 'closer-to-0':
      return 'Closer to 0 is better';
    default:
      return '';
  }
}

/** Base for docs links in popovers; the same host the SAM panel already links to. */
export const DOCS_BASE = 'https://github.com/ArioMoniri/semikap/blob/main/docs/';
