/**
 * Label schema codes in a DICOM-SEG dataset (naturalized, as dcmjs and
 * OHIF's `generateSegmentation` produce it).
 *
 * For every segment whose label the schema knows (by name or synonym) this
 * writes the schema's name, its Segmented Property Category and Type Code
 * Sequences, the type modifier and anatomic region when set, and the
 * Recommended Display CIELab Value of its colour. Segments the schema does
 * not know keep what OHIF wrote, except that OHIF's retired SNOMED RT code
 * for tissue (SRT T-D0050) becomes the SNOMED CT one (SCT 85756007, checked
 * against pydicom 3.0.2's code dictionary).
 */
import * as dcmjsNs from 'dcmjs';
import { findLabel, type CodedConcept, type LabelSchema } from './schema';
import { sequenceItems, type CodeItem } from '../ohif/seg-provenance';

const dcmjs = dcmjsNs as unknown as { data: { Colors: { rgb2DICOMLAB(rgb: number[]): number[] } } };

const TISSUE: CodeItem = { CodeValue: '85756007', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Tissue' };

/**
 * A code sequence item. CodeValue is SH (at most 16 characters); a longer
 * code, such as a SNOMED CT id of 17 or 18 digits, goes in LongCodeValue
 * (0008,0119) instead, as PS3.3 section 8.8 requires.
 */
export function codeItem(c: CodedConcept): CodeItem {
  const value = c.value.trim();
  return {
    ...(value.length > 16 ? { LongCodeValue: value } : { CodeValue: value }),
    CodingSchemeDesignator: c.scheme,
    CodeMeaning: c.meaning,
  };
}

/** `#rrggbb` as DICOM's scaled CIELab triplet (Recommended Display CIELab Value), as OHIF computes it. */
export function hexToDicomLab(hex: string): number[] {
  const n = Number.parseInt(hex.slice(1), 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  return dcmjs.data.Colors.rgb2DICOMLAB(rgb).map((v) => Math.round(v));
}

function isRetiredTissue(seq: unknown): boolean {
  const c = sequenceItems(seq)[0];
  return !!c && c.CodingSchemeDesignator === 'SRT' && c.CodeValue === 'T-D0050';
}

export interface SchemaSegResult {
  /** Segment labels the schema matched, as the schema names them. */
  matched: string[];
  /** Segment labels the schema does not know. */
  unmatched: string[];
}

/** Write schema codes and colours into the dataset's SegmentSequence. `schema` may be null. */
export function applySchemaToSegDataset(dataset: Record<string, unknown>, schema: LabelSchema | null): SchemaSegResult {
  const out: SchemaSegResult = { matched: [], unmatched: [] };
  for (const item of sequenceItems(dataset.SegmentSequence)) {
    const name = typeof item.SegmentLabel === 'string' ? item.SegmentLabel : '';
    const hit = schema && name ? findLabel(schema, name) : null;
    if (!hit) {
      if (name) out.unmatched.push(name);
      if (isRetiredTissue(item.SegmentedPropertyCategoryCodeSequence)) item.SegmentedPropertyCategoryCodeSequence = [{ ...TISSUE }];
      if (isRetiredTissue(item.SegmentedPropertyTypeCodeSequence)) item.SegmentedPropertyTypeCodeSequence = [{ ...TISSUE }];
      continue;
    }
    const l = hit.label;
    out.matched.push(l.name);
    item.SegmentLabel = l.name;
    item.RecommendedDisplayCIELabValue = hexToDicomLab(l.color);
    // Category and Type are Type 1: without a schema code, OHIF's (tissue) stands.
    item.SegmentedPropertyCategoryCodeSequence = [l.category ? codeItem(l.category) : { ...TISSUE }];
    item.SegmentedPropertyTypeCodeSequence = [l.type ? codeItem(l.type) : { ...TISSUE }];
    if (l.typeModifier) {
      (item.SegmentedPropertyTypeCodeSequence as Record<string, unknown>[])[0]!.SegmentedPropertyTypeModifierCodeSequence = [codeItem(l.typeModifier)];
    }
    if (l.anatomicRegion) item.AnatomicRegionSequence = [codeItem(l.anatomicRegion)];
  }
  return out;
}
