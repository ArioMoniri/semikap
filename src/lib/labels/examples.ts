/**
 * Example label schemas. Every code was looked up in the code dictionary of
 * pydicom 3.0.2 (built from DICOM PS3.16): categories from CID 7150, types
 * from CID 7151, 7159 and 7168, laterality from CID 244. A code no CID gives
 * for the concept is marked `check: true` with a note, never made up.
 *
 * The same schemas are in examples/label-schemas/ as JSON files
 * (tests/label-schema.test.ts keeps the two in step).
 */
import type { CodedConcept, LabelSchema } from './schema';

const sct = (value: string, meaning: string): CodedConcept => ({ scheme: 'SCT', value, meaning });

// CID 7150, Segmentation Property Categories.
const ANATOMICAL_STRUCTURE = sct('91723000', 'Anatomical Structure');
const ABNORMAL = sct('49755003', 'Morphologically Abnormal Structure');

// Anatomic regions (CID 7151 members).
const BRAIN = sct('12738006', 'Brain');
const LUNG = sct('39607008', 'Lung');
const LIVER = sct('10200004', 'Liver');

export const EXAMPLE_LABEL_SCHEMAS: readonly LabelSchema[] = [
  {
    schema: 'tamias.labelschema.v1',
    name: 'Abdominal organs (CT)',
    version: '1',
    description: 'Solid abdominal organs and the hepatic vessels on portal venous CT.',
    labels: [
      {
        value: 1,
        name: 'Liver',
        color: '#d55e00',
        description: 'Liver parenchyma. Include intrahepatic vessels narrower than 3 mm; exclude the gallbladder and the IVC.',
        synonyms: ['liver mask', 'hepar'],
        category: ANATOMICAL_STRUCTURE,
        type: LIVER,
      },
      {
        value: 2,
        name: 'Spleen',
        color: '#0072b2',
        description: 'Whole spleen, including splenules that touch it; exclude the hilar vessels.',
        category: ANATOMICAL_STRUCTURE,
        type: sct('78961009', 'Spleen'),
      },
      {
        value: 3,
        name: 'Right kidney',
        color: '#009e73',
        description: 'Cortex, medulla and renal sinus fat inside the hilum; exclude the ureter outside the hilum.',
        synonyms: ['kidney right', 'kidney r', 'r kidney'],
        category: ANATOMICAL_STRUCTURE,
        type: sct('64033007', 'Kidney'),
        typeModifier: sct('24028007', 'Right'),
      },
      {
        value: 4,
        name: 'Left kidney',
        color: '#56b4e9',
        description: 'As for the right kidney.',
        synonyms: ['kidney left', 'kidney l', 'l kidney'],
        category: ANATOMICAL_STRUCTURE,
        type: sct('64033007', 'Kidney'),
        typeModifier: sct('7771000', 'Left'),
      },
      {
        value: 5,
        name: 'Pancreas',
        color: '#e69f00',
        description: 'Head, uncinate process, body and tail; exclude the splenic vein and peripancreatic fat.',
        category: ANATOMICAL_STRUCTURE,
        type: sct('15776009', 'Pancreas'),
      },
      {
        value: 6,
        name: 'Hepatic vessels',
        color: '#cc79a7',
        description: 'Portal and hepatic veins inside the liver, from the first branching onwards.',
        synonyms: ['liver vessels', 'hepatic vessel'],
        category: ANATOMICAL_STRUCTURE,
        type: sct('59820001', 'Blood Vessel'),
        anatomicRegion: LIVER,
      },
    ],
  },
  {
    schema: 'tamias.labelschema.v1',
    name: 'Brain tumour (MRI)',
    version: '1',
    description: 'Glioma sub-regions on multi-parametric MRI. Values follow recent BraTS releases (enhancing tumour 3; older releases used 4).',
    labels: [
      {
        value: 1,
        name: 'Necrotic core',
        color: '#d55e00',
        description: 'Necrotic and non-enhancing tumour core inside the enhancing rim.',
        synonyms: ['ncr', 'necrosis', 'necrotic tumor core', 'ncr net'],
        category: ABNORMAL,
        type: sct('6574001', 'Necrosis'),
        anatomicRegion: BRAIN,
      },
      {
        value: 2,
        name: 'Oedema',
        color: '#009e73',
        description: 'Peritumoural FLAIR hyperintensity outside the tumour core.',
        synonyms: ['ed', 'edema', 'peritumoral edema'],
        category: ABNORMAL,
        type: sct('79654002', 'Edema'),
        anatomicRegion: BRAIN,
      },
      {
        value: 3,
        name: 'Enhancing tumour',
        color: '#f0e442',
        description: 'Tissue that enhances on T1 after contrast, compared with T1 before contrast.',
        synonyms: ['et', 'enhancing tumor', 'enhancing lesion'],
        category: ABNORMAL,
        type: { scheme: 'NCIt', value: 'C113842', meaning: 'Enhancing Lesion' },
        anatomicRegion: BRAIN,
      },
    ],
  },
  {
    schema: 'tamias.labelschema.v1',
    name: 'Brain AVM (CT angiography)',
    version: '1',
    description: 'Arteriovenous malformation work-up on CT angiography, as in the CT_AVM example.',
    labels: [
      {
        value: 1,
        name: 'Vessels',
        color: '#e69f00',
        description: 'Contrast-filled arteries and veins, including feeders and draining veins.',
        synonyms: ['vessel bandpass', 'vessel', 'vasculature'],
        category: ANATOMICAL_STRUCTURE,
        type: sct('59820001', 'Blood Vessel'),
        anatomicRegion: BRAIN,
      },
      {
        value: 2,
        name: 'AVM nidus',
        color: '#d55e00',
        description: 'The tangle of abnormal vessels between feeding arteries and draining veins; exclude the feeders and draining veins.',
        synonyms: ['nidus'],
        category: ABNORMAL,
        type: {
          ...sct('52988006', 'Lesion'),
          check: true,
          note: 'No CID in PS3.16 lists an AVM nidus. Lesion is a broader concept; replace it with a more specific SNOMED CT code if your site uses one.',
        },
        anatomicRegion: BRAIN,
      },
      {
        value: 3,
        name: 'Haemorrhage',
        color: '#cc79a7',
        description: 'Acute intracranial blood.',
        synonyms: ['hemorrhage', 'bleed', 'ich'],
        category: ABNORMAL,
        type: sct('50960005', 'Hemorrhage'),
        anatomicRegion: BRAIN,
      },
    ],
  },
  {
    schema: 'tamias.labelschema.v1',
    name: 'Lung nodules (CT)',
    version: '1',
    description: 'Solid and part-solid pulmonary nodules up to 30 mm.',
    labels: [
      {
        value: 1,
        name: 'Nodule',
        color: '#0072b2',
        description: 'The whole nodule, solid and ground-glass parts; exclude vessels that touch it.',
        synonyms: ['lung nodule', 'pulmonary nodule'],
        category: ABNORMAL,
        type: sct('27925004', 'Nodule'),
        anatomicRegion: LUNG,
      },
    ],
  },
];
