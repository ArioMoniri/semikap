// DICOM exports for slides (A4): a Segmentation (SEG) of a mask, Microscopy
// Bulk Simple Annotations (ANN) of points and shapes, and a Comprehensive SR
// holding a TID 1500 Measurement Report of measurements. Written with dcmjs
// as Part-10 files, Explicit VR Little Endian.
//
// Coordinates: level-0 slide pixels, the top left corner of the top left
// pixel at (0, 0), so the centre of pixel (i, j) is (i + 0.5, j + 0.5). This
// is the frame SCOORD and 2D annotations use (PS3.3 C.18.6.1.2, C.37.1.2):
// columns first, rows second, of the slide's total pixel matrix.
//
// The source slide: when it is a DICOM whole-slide image, each object refers
// to it (study, frame of reference, series and the base level's SOP
// instance) and copies its patient and study modules as read from the file
// only when the caller passes them. Otherwise the objects refer to no image,
// carry new UIDs and an empty patient module, and say in the content
// description which slide (by its SHA-256) they were made on. Nothing is
// invented about the patient.

import * as dcmjsNs from 'dcmjs';
import { randomUid } from '../ohif/uids';

interface DcmjsWriter {
  data: {
    DicomMetaDictionary: { denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
  };
}
const dcmjs = ((dcmjsNs as unknown as { default?: DcmjsWriter }).default ?? dcmjsNs) as unknown as DcmjsWriter;

export const SOP_CLASSES = {
  seg: '1.2.840.10008.5.1.4.1.1.66.4',
  ann: '1.2.840.10008.5.1.4.1.1.91.1',
  sr: '1.2.840.10008.5.1.4.1.1.88.33',
  wsi: '1.2.840.10008.5.1.4.1.1.77.1.6',
} as const;
const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const IMPLEMENTATION_CLASS_UID = '2.25.80302813137786398554742050926734630921';
const MANUFACTURER = 'TAMIAS';

/** The slide an export is made on. */
export interface SlideDicomContext {
  /** Level-0 size in pixels. */
  width: number;
  height: number;
  /** µm per level-0 pixel. */
  mppX: number;
  mppY: number;
  /** SHA-256 of the slide file, recorded in the content description. */
  sha256: string | null;
  /** When the slide is a DICOM whole-slide image. */
  dicom?: {
    studyUid: string;
    seriesUid: string;
    /** The base level (VOLUME) instance. */
    sopInstanceUid: string;
    frameOfReferenceUid: string | null;
    /** Total Pixel Matrix Origin (mm) and Image Orientation (Slide), as the file gives them. */
    origin?: { x: number; y: number };
    orientation?: number[];
  };
  /** Software version, for the equipment module. */
  version: string;
}

export interface Code {
  value: string;
  scheme: string;
  meaning: string;
}

const code = (c: Code) => ({ CodeValue: c.value, CodingSchemeDesignator: c.scheme, CodeMeaning: c.meaning });

/** Codes used here (SCT: SNOMED CT, DCM: DICOM, UCUM units). */
export const CODES = {
  tissue: { value: '85756007', scheme: 'SCT', meaning: 'Tissue' },
  morphologicallyAbnormal: { value: '49755003', scheme: 'SCT', meaning: 'Morphologically abnormal structure' },
  cell: { value: '4421005', scheme: 'SCT', meaning: 'Cell' },
  nucleus: { value: '84640000', scheme: 'SCT', meaning: 'Nucleus' },
  finding: { value: '121071', scheme: 'DCM', meaning: 'Finding' },
  length: { value: '410668003', scheme: 'SCT', meaning: 'Length' },
  area: { value: '42798000', scheme: 'SCT', meaning: 'Area' },
  count: { value: '246205007', scheme: 'SCT', meaning: 'Quantity' },
  um: { value: 'um', scheme: 'UCUM', meaning: 'micrometer' },
  um2: { value: 'um2', scheme: 'UCUM', meaning: 'square micrometer' },
  one: { value: '1', scheme: 'UCUM', meaning: 'no units' },
} satisfies Record<string, Code>;

const now = () => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return {
    date: `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`,
  };
};

/** Patient, study, series, equipment and SOP common modules. */
function common(ctx: SlideDicomContext, sopClass: string, modality: string, seriesDescription: string): Record<string, unknown> {
  const t = now();
  const ref = ctx.dicom;
  return {
    SOPClassUID: sopClass,
    SOPInstanceUID: randomUid(),
    SpecificCharacterSet: 'ISO_IR 192',
    InstanceCreationDate: t.date,
    InstanceCreationTime: t.time,
    ContentDate: t.date,
    ContentTime: t.time,
    // Empty patient and study identification: nothing is invented (type 2).
    PatientName: '',
    PatientID: '',
    PatientBirthDate: '',
    PatientSex: '',
    StudyInstanceUID: ref?.studyUid ?? randomUid(),
    StudyDate: '',
    StudyTime: '',
    StudyID: '',
    AccessionNumber: '',
    ReferringPhysicianName: '',
    Modality: modality,
    SeriesInstanceUID: randomUid(),
    SeriesNumber: 1,
    SeriesDescription: seriesDescription,
    InstanceNumber: 1,
    Manufacturer: MANUFACTURER,
    ManufacturerModelName: 'TAMIAS',
    SoftwareVersions: ctx.version,
    DeviceSerialNumber: 'none',
    ...(ref?.frameOfReferenceUid ? { FrameOfReferenceUID: ref.frameOfReferenceUid } : {}),
  };
}

/** Common Instance Reference: the slide's base level, when it is DICOM. */
function references(ctx: SlideDicomContext): Record<string, unknown> {
  const r = ctx.dicom;
  if (!r) return {};
  return {
    ReferencedSeriesSequence: [
      {
        SeriesInstanceUID: r.seriesUid,
        ReferencedInstanceSequence: [{ ReferencedSOPClassUID: SOP_CLASSES.wsi, ReferencedSOPInstanceUID: r.sopInstanceUid }],
      },
    ],
  };
}

/** Long Primitive Point Index List is OL in the standard; dcmjs's dictionary
 *  still has it as UL, so its elements are given the right VR here. */
function fixPointIndexVr(dict: Record<string, unknown>): void {
  const groups = (dict['006A0002'] as { Value?: Array<Record<string, { vr: string; Value: unknown[] }>> } | undefined)?.Value ?? [];
  for (const g of groups) {
    const el = g['00660040'];
    if (el) el.vr = 'OL';
  }
}

function write(attrs: Record<string, unknown>): Uint8Array {
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: attrs.SOPClassUID,
    MediaStorageSOPInstanceUID: attrs.SOPInstanceUID,
    TransferSyntaxUID: EXPLICIT_VR_LE,
    ImplementationClassUID: IMPLEMENTATION_CLASS_UID,
    ImplementationVersionName: 'TAMIAS',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(attrs);
  fixPointIndexVr(dict.dict);
  return new Uint8Array(dict.write());
}

const madeOn = (ctx: SlideDicomContext) => (ctx.sha256 ? `Made on the slide with SHA-256 ${ctx.sha256}.` : 'Made on a slide.');

/** Image Orientation (Slide) and the slide-coordinate position of a pixel. */
function slideFrame(ctx: SlideDicomContext) {
  const orientation = ctx.dicom?.orientation ?? [0, -1, 0, -1, 0, 0];
  const origin = ctx.dicom?.origin ?? { x: 0, y: 0 };
  /** mm in the slide coordinate system of the top left corner of a pixel at (column, row) (0-based) with the given spacing. */
  const at = (column: number, row: number, spacingX: number, spacingY: number) => ({
    x: origin.x + orientation[0]! * column * spacingX + orientation[3]! * row * spacingY,
    y: origin.y + orientation[1]! * column * spacingX + orientation[4]! * row * spacingY,
  });
  return { orientation, origin, at };
}

// ── SEG ─────────────────────────────────────────────────────────────────

export interface SegSegment {
  label: string;
  /** What the segment shows: a tissue, cells, nuclei… */
  category: Code;
  type: Code;
  /** sRGB, for the recommended display colour (stored as CIELab). */
  colour?: [number, number, number];
}

export interface SlideSegInput {
  ctx: SlideDicomContext;
  /** One mask per segment, `width` × `height`, row-major: 0/1 for BINARY, 0..255 for FRACTIONAL. */
  masks: Uint8Array[];
  width: number;
  height: number;
  /** Level-0 pixels per mask pixel, and the level-0 position of the mask's top left corner. */
  scaleX: number;
  scaleY: number;
  x0: number;
  y0: number;
  segments: SegSegment[];
  kind: 'BINARY' | 'FRACTIONAL';
  algorithm: { name: string; version: string; type: 'AUTOMATIC' | 'SEMIAUTOMATIC' | 'MANUAL' };
  /** Tile size of the frames (default 256). */
  tile?: number;
}

/** sRGB 0..255 → DICOM CIELab (PS3.3 C.10.7.1.1), scaled to 0..65535. */
export function srgbToDicomLab([r, g, b]: [number, number, number]): [number, number, number] {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const L = 116 * f(Y) - 16;
  const a = 500 * (f(X) - f(Y));
  const bb = 200 * (f(Y) - f(Z));
  const clamp = (v: number) => Math.max(0, Math.min(65535, Math.round(v)));
  return [clamp((L * 65535) / 100), clamp(((a + 128) * 65535) / 255), clamp(((bb + 128) * 65535) / 255)];
}

/**
 * A Segmentation of the slide: its total pixel matrix is the whole slide at
 * the mask's resolution, stored TILED_SPARSE: only tiles where a segment has
 * pixels are frames, each with its segment and its position.
 */
export function buildSlideSeg(i: SlideSegInput): Uint8Array {
  const { ctx } = i;
  const tile = i.tile ?? 256;
  if (i.masks.length !== i.segments.length || i.masks.length === 0) throw new Error('A segmentation needs one mask per segment.');
  for (const m of i.masks) if (m.length !== i.width * i.height) throw new Error('A mask does not have width × height pixels.');
  const totalColumns = Math.ceil(ctx.width / i.scaleX);
  const totalRows = Math.ceil(ctx.height / i.scaleY);
  const ox = Math.round(i.x0 / i.scaleX);
  const oy = Math.round(i.y0 / i.scaleY);
  const spacingX = (ctx.mppX * i.scaleX) / 1000;
  const spacingY = (ctx.mppY * i.scaleY) / 1000;
  const frame = slideFrame(ctx);
  const binary = i.kind === 'BINARY';
  const frameBytes = binary ? Math.ceil((tile * tile) / 8) : tile * tile;

  const perFrame: Record<string, unknown>[] = [];
  const chunks: Uint8Array[] = [];
  // Tiles of the total pixel matrix that the mask covers.
  const c0 = Math.floor(ox / tile);
  const r0 = Math.floor(oy / tile);
  const c1 = Math.floor((Math.min(totalColumns, ox + i.width) - 1) / tile);
  const r1 = Math.floor((Math.min(totalRows, oy + i.height) - 1) / tile);
  i.masks.forEach((mask, s) => {
    for (let tr = r0; tr <= r1; tr++) {
      for (let tc = c0; tc <= c1; tc++) {
        const px = new Uint8Array(tile * tile);
        let any = false;
        for (let y = 0; y < tile; y++) {
          const my = tr * tile + y - oy;
          if (my < 0 || my >= i.height) continue;
          for (let x = 0; x < tile; x++) {
            const mx = tc * tile + x - ox;
            if (mx < 0 || mx >= i.width) continue;
            const v = mask[my * i.width + mx]!;
            if (v) {
              px[y * tile + x] = binary ? 1 : v;
              any = true;
            }
          }
        }
        if (!any) continue;
        let out = px;
        if (binary) {
          out = new Uint8Array(frameBytes);
          for (let k = 0; k < px.length; k++) if (px[k]) out[k >> 3]! |= 1 << (k & 7);
        }
        chunks.push(out);
        const pos = frame.at(tc * tile, tr * tile, spacingX, spacingY);
        perFrame.push({
          FrameContentSequence: [{ DimensionIndexValues: [s + 1, tc * tile + 1, tr * tile + 1] }],
          SegmentIdentificationSequence: [{ ReferencedSegmentNumber: s + 1 }],
          PlanePositionSlideSequence: [
            {
              ColumnPositionInTotalImagePixelMatrix: tc * tile + 1,
              RowPositionInTotalImagePixelMatrix: tr * tile + 1,
              XOffsetInSlideCoordinateSystem: Number(pos.x.toFixed(9)),
              YOffsetInSlideCoordinateSystem: Number(pos.y.toFixed(9)),
              ZOffsetInSlideCoordinateSystem: 0,
            },
          ],
        });
      }
    }
  });
  if (chunks.length === 0) throw new Error('The mask is empty: there is nothing to export.');
  // 1-bit frames run on without padding between them (PS3.5 8.1.1); the whole
  // is padded to an even length.
  let pixel: Uint8Array;
  if (binary) {
    const bits = tile * tile;
    pixel = new Uint8Array(Math.ceil((bits * chunks.length) / 8) + 1 & ~1);
    let at = 0;
    for (const c of chunks) {
      for (let k = 0; k < bits; k++) if (c[k >> 3]! & (1 << (k & 7))) pixel[(at + k) >> 3]! |= 1 << ((at + k) & 7);
      at += bits;
    }
  } else {
    pixel = new Uint8Array((chunks.length * frameBytes + 1) & ~1);
    chunks.forEach((c, k) => pixel.set(c, k * frameBytes));
  }
  const dimensionUid = randomUid();
  const attrs: Record<string, unknown> = {
    ...common(ctx, SOP_CLASSES.seg, 'SEG', 'Segmentation'),
    ...(ctx.dicom?.frameOfReferenceUid ? {} : { FrameOfReferenceUID: randomUid() }),
    ImageType: ['DERIVED', 'PRIMARY'],
    ContentLabel: 'SEGMENTATION',
    ContentDescription: `${i.algorithm.name}. ${madeOn(ctx)}`,
    ContentCreatorName: '',
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    Rows: tile,
    Columns: tile,
    BitsAllocated: binary ? 1 : 8,
    BitsStored: binary ? 1 : 8,
    HighBit: binary ? 0 : 7,
    PixelRepresentation: 0,
    LossyImageCompression: '00',
    SegmentationType: i.kind,
    ...(binary ? {} : { SegmentationFractionalType: 'PROBABILITY', MaximumFractionalValue: 255 }),
    NumberOfFrames: chunks.length,
    DimensionOrganizationType: 'TILED_SPARSE',
    TotalPixelMatrixColumns: totalColumns,
    TotalPixelMatrixRows: totalRows,
    TotalPixelMatrixFocalPlanes: 1,
    TotalPixelMatrixOriginSequence: [{ XOffsetInSlideCoordinateSystem: frame.origin.x, YOffsetInSlideCoordinateSystem: frame.origin.y }],
    ImageOrientationSlide: frame.orientation,
    DimensionOrganizationSequence: [{ DimensionOrganizationUID: dimensionUid }],
    DimensionIndexSequence: [
      { DimensionOrganizationUID: dimensionUid, DimensionIndexPointer: 0x0062000b, FunctionalGroupPointer: 0x0062000a, DimensionDescriptionLabel: 'Segment Number' },
      { DimensionOrganizationUID: dimensionUid, DimensionIndexPointer: 0x0048021e, FunctionalGroupPointer: 0x0048021a, DimensionDescriptionLabel: 'Column Position In Total Image Pixel Matrix' },
      { DimensionOrganizationUID: dimensionUid, DimensionIndexPointer: 0x0048021f, FunctionalGroupPointer: 0x0048021a, DimensionDescriptionLabel: 'Row Position In Total Image Pixel Matrix' },
    ],
    SharedFunctionalGroupsSequence: [
      {
        PixelMeasuresSequence: [{ PixelSpacing: [Number(spacingY.toPrecision(12)), Number(spacingX.toPrecision(12))], SliceThickness: 0 }],
        ...(ctx.dicom
          ? {
              DerivationImageSequence: [
                {
                  SourceImageSequence: [
                    {
                      ReferencedSOPClassUID: SOP_CLASSES.wsi,
                      ReferencedSOPInstanceUID: ctx.dicom.sopInstanceUid,
                      PurposeOfReferenceCodeSequence: [code({ value: '121322', scheme: 'DCM', meaning: 'Source image for image processing operation' })],
                    },
                  ],
                  DerivationCodeSequence: [code({ value: '113076', scheme: 'DCM', meaning: 'Segmentation' })],
                },
              ],
            }
          : {}),
      },
    ],
    PerFrameFunctionalGroupsSequence: perFrame,
    SegmentSequence: i.segments.map((s, k) => ({
      SegmentNumber: k + 1,
      SegmentLabel: s.label.slice(0, 64),
      SegmentAlgorithmType: i.algorithm.type,
      ...(i.algorithm.type !== 'MANUAL' ? { SegmentAlgorithmName: i.algorithm.name.slice(0, 64) } : {}),
      SegmentedPropertyCategoryCodeSequence: [code(s.category)],
      SegmentedPropertyTypeCodeSequence: [code(s.type)],
      ...(s.colour ? { RecommendedDisplayCIELabValue: srgbToDicomLab(s.colour) } : {}),
    })),
    ...references(ctx),
    ContainerIdentifier: '',
    IssuerOfTheContainerIdentifierSequence: [],
    ContainerTypeCodeSequence: [code({ value: '433466003', scheme: 'SCT', meaning: 'Microscope slide' })],
    SpecimenDescriptionSequence: [],
    PixelData: pixel.buffer,
  };
  return write(attrs);
}

// ── Bulk Simple Annotations ─────────────────────────────────────────────

export interface AnnotationGroup {
  label: string;
  category: Code;
  type: Code;
  graphicType: 'POINT' | 'POLYLINE' | 'POLYGON' | 'RECTANGLE' | 'ELLIPSE';
  /** One list of level-0 (x, y) points per annotation. */
  annotations: Array<Array<[number, number]>>;
  manual: boolean;
  algorithm?: { name: string; version: string };
  /** One value per annotation (for example a detection score, a length in µm). */
  measurement?: { name: Code; unit: Code; values: number[] };
}

const POINTS_PER: Partial<Record<AnnotationGroup['graphicType'], number>> = { POINT: 1, RECTANGLE: 4, ELLIPSE: 4 };

/** Microscopy Bulk Simple Annotations of the slide, in its 2D pixel frame. */
export function buildSlideAnnotations(ctx: SlideDicomContext, groups: AnnotationGroup[]): Uint8Array {
  if (groups.length === 0) throw new Error('There are no annotations to export.');
  const items = groups.map((g, k) => {
    const fixed = POINTS_PER[g.graphicType];
    for (const a of g.annotations) {
      if (fixed !== undefined ? a.length !== fixed : a.length < (g.graphicType === 'POLYGON' ? 3 : 2)) {
        throw new Error(`A ${g.graphicType.toLowerCase()} annotation of "${g.label}" has ${a.length} points.`);
      }
    }
    const coords = new Float32Array(g.annotations.reduce((n, a) => n + a.length * 2, 0));
    const index: number[] = [];
    let at = 0;
    for (const a of g.annotations) {
      index.push(at + 1); // 1-based, the first value of the annotation's first point
      for (const [x, y] of a) {
        coords[at++] = x;
        coords[at++] = y;
      }
    }
    const variable = fixed === undefined;
    return {
      AnnotationGroupNumber: k + 1,
      AnnotationGroupUID: randomUid(),
      AnnotationGroupLabel: g.label.slice(0, 64),
      AnnotationGroupGenerationType: g.manual ? 'MANUAL' : 'AUTOMATIC',
      ...(g.algorithm
        ? {
            AnnotationGroupAlgorithmIdentificationSequence: [
              {
                AlgorithmFamilyCodeSequence: [code({ value: '123109', scheme: 'DCM', meaning: 'Artificial Intelligence' })],
                AlgorithmName: g.algorithm.name.slice(0, 64),
                AlgorithmVersion: g.algorithm.version.slice(0, 64),
              },
            ],
          }
        : {}),
      AnnotationPropertyCategoryCodeSequence: [code(g.category)],
      AnnotationPropertyTypeCodeSequence: [code(g.type)],
      NumberOfAnnotations: g.annotations.length,
      AnnotationAppliesToAllOpticalPaths: 'YES',
      AnnotationAppliesToAllZPlanes: 'YES',
      GraphicType: g.graphicType,
      PointCoordinatesData: coords.buffer,
      ...(variable ? { LongPrimitivePointIndexList: new Uint32Array(index).buffer } : {}),
      ...(g.measurement
        ? {
            MeasurementsSequence: [
              {
                ConceptNameCodeSequence: [code(g.measurement.name)],
                MeasurementUnitsCodeSequence: [code(g.measurement.unit)],
                MeasurementValuesSequence: [{ FloatingPointValues: new Float32Array(g.measurement.values).buffer }],
              },
            ],
          }
        : {}),
    };
  });
  const attrs: Record<string, unknown> = {
    ...common(ctx, SOP_CLASSES.ann, 'ANN', 'Annotations'),
    ContentLabel: 'ANNOTATIONS',
    ContentDescription: madeOn(ctx),
    ContentCreatorName: '',
    AnnotationCoordinateType: '2D',
    PixelOriginInterpretation: 'VOLUME',
    AnnotationGroupSequence: items,
    ...references(ctx),
  };
  return write(attrs);
}

// ── SR (TID 1500) ───────────────────────────────────────────────────────

export interface SrMeasurementGroup {
  /** Tracking identifier, shown by readers. */
  label: string;
  finding: Code;
  /** The region measured, in level-0 pixels. */
  region?: { graphicType: 'POINT' | 'POLYLINE' | 'POLYGON'; points: Array<[number, number]> };
  measurements: Array<{ name: Code; unit: Code; value: number }>;
}

const concept = (c: Code) => ({ ConceptNameCodeSequence: [code(c)] });
const dcm = (value: string, meaning: string): Code => ({ value, scheme: 'DCM', meaning });

/**
 * A Comprehensive SR with a TID 1500 Measurement Report: one measurement
 * group (TID 1410 style) per finding, its region as SCOORD on the slide's
 * base level when the slide is DICOM, and its numeric measurements.
 */
export function buildSlideSr(ctx: SlideDicomContext, groups: SrMeasurementGroup[], observer: { device: string }): Uint8Array {
  if (groups.length === 0) throw new Error('There are no measurements to export.');
  const ref = ctx.dicom;
  const group = (g: SrMeasurementGroup) => {
    const content: Record<string, unknown>[] = [
      { RelationshipType: 'HAS OBS CONTEXT', ValueType: 'TEXT', ...concept(dcm('112039', 'Tracking Identifier')), TextValue: g.label.slice(0, 64) },
      { RelationshipType: 'HAS OBS CONTEXT', ValueType: 'UIDREF', ...concept(dcm('112040', 'Tracking Unique Identifier')), UID: randomUid() },
      { RelationshipType: 'CONTAINS', ValueType: 'CODE', ...concept(CODES.finding), ConceptCodeSequence: [code(g.finding)] },
    ];
    if (g.region && ref) {
      content.push({
        RelationshipType: 'CONTAINS',
        ValueType: 'SCOORD',
        ...concept(dcm('111030', 'Image Region')),
        GraphicType: g.region.graphicType,
        GraphicData: g.region.points.flat().map((v) => Number(v.toFixed(3))),
        ContentSequence: [
          {
            RelationshipType: 'SELECTED FROM',
            ValueType: 'IMAGE',
            ReferencedSOPSequence: [{ ReferencedSOPClassUID: SOP_CLASSES.wsi, ReferencedSOPInstanceUID: ref.sopInstanceUid }],
          },
        ],
      });
    }
    for (const m of g.measurements) {
      content.push({
        RelationshipType: 'CONTAINS',
        ValueType: 'NUM',
        ...concept(m.name),
        MeasuredValueSequence: [{ MeasurementUnitsCodeSequence: [code(m.unit)], NumericValue: Number(m.value.toPrecision(10)) }],
      });
    }
    return { RelationshipType: 'CONTAINS', ValueType: 'CONTAINER', ...concept(dcm('125007', 'Measurement Group')), ContinuityOfContent: 'SEPARATE', ContentSequence: content };
  };
  const tree: Record<string, unknown>[] = [
    {
      RelationshipType: 'HAS CONCEPT MOD',
      ValueType: 'CODE',
      ...concept({ value: '121049', scheme: 'DCM', meaning: 'Language of Content Item and Descendants' }),
      ConceptCodeSequence: [code({ value: 'en-US', scheme: 'RFC5646', meaning: 'English (United States)' })],
    },
    { RelationshipType: 'HAS OBS CONTEXT', ValueType: 'CODE', ...concept(dcm('121005', 'Observer Type')), ConceptCodeSequence: [code(dcm('121007', 'Device'))] },
    { RelationshipType: 'HAS OBS CONTEXT', ValueType: 'UIDREF', ...concept(dcm('121012', 'Device Observer UID')), UID: randomUid() },
    { RelationshipType: 'HAS OBS CONTEXT', ValueType: 'TEXT', ...concept(dcm('121013', 'Device Observer Name')), TextValue: observer.device.slice(0, 64) },
    {
      RelationshipType: 'HAS CONCEPT MOD',
      ValueType: 'CODE',
      ...concept(dcm('121058', 'Procedure reported')),
      ConceptCodeSequence: [code({ value: '112703', scheme: 'DCM', meaning: 'Whole Slide Imaging' })],
    },
    ...(ref
      ? [
          {
            RelationshipType: 'CONTAINS',
            ValueType: 'CONTAINER',
            ...concept(dcm('111028', 'Image Library')),
            ContinuityOfContent: 'SEPARATE',
            ContentSequence: [
              {
                RelationshipType: 'CONTAINS',
                ValueType: 'CONTAINER',
                ...concept(dcm('126200', 'Image Library Group')),
                ContinuityOfContent: 'SEPARATE',
                ContentSequence: [
                  {
                    RelationshipType: 'CONTAINS',
                    ValueType: 'IMAGE',
                    ReferencedSOPSequence: [{ ReferencedSOPClassUID: SOP_CLASSES.wsi, ReferencedSOPInstanceUID: ref.sopInstanceUid }],
                  },
                ],
              },
            ],
          },
        ]
      : []),
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'CONTAINER',
      ...concept(dcm('126010', 'Imaging Measurements')),
      ContinuityOfContent: 'SEPARATE',
      ContentSequence: groups.map(group),
    },
  ];
  const attrs: Record<string, unknown> = {
    ...common(ctx, SOP_CLASSES.sr, 'SR', 'Measurement report'),
    ValueType: 'CONTAINER',
    ...concept(dcm('126000', 'Imaging Measurement Report')),
    ContinuityOfContent: 'SEPARATE',
    ContentTemplateSequence: [{ MappingResource: 'DCMR', TemplateIdentifier: '1500' }],
    CompletionFlag: 'PARTIAL',
    VerificationFlag: 'UNVERIFIED',
    PreliminaryFlag: 'PRELIMINARY',
    ContentSequence: tree,
    ...(ref
      ? {
          CurrentRequestedProcedureEvidenceSequence: [
            {
              StudyInstanceUID: ref.studyUid,
              ReferencedSeriesSequence: [
                { SeriesInstanceUID: ref.seriesUid, ReferencedSOPSequence: [{ ReferencedSOPClassUID: SOP_CLASSES.wsi, ReferencedSOPInstanceUID: ref.sopInstanceUid }] },
              ],
            },
          ],
        }
      : {}),
  };
  return write(attrs);
}
