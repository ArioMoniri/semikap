import { describe, expect, it } from 'vitest';
import { parseNdjson, serializeNdjson } from '../src/lib/benchmark/store';
import { recordsToMatrix } from '../src/lib/benchmark/compare';
import { buildReportFiles, lesionDetectionRows, volumeAgreementRows } from '../src/lib/benchmark/report-tables';
import { summarizeSegmentation, type BenchmarkRecord } from '../src/lib/benchmark/types';

// The fields added for the multi-model report are optional: a record the current app wrote
// before them, and a record the released line (v0.16.2) wrote with them, both read unchanged.
// Made-up metric values.

/** A record as the current line writes it (Evaluate › Score cases), before this port. */
const CURRENT_LINE_LINE =
  '{"schema":"tamias.benchmark.v1","id":"run-1","profileId":"local-default","datasetName":"site-a","task":"segmentation",' +
  '"model":{"name":"Liver","version":"2","sha256":"' + 'a'.repeat(64) + '"},' +
  '"case":{"caseId":"case-001","imageName":"case-001.nii.gz","imageSha256":"' + 'b'.repeat(64) + '","referenceName":"case-001_seg.nii.gz","caseKey":"case-0123456789abcdef"},' +
  '"runtime":{"provider":"wasm","loadMs":120,"inferMs":900,"readMs":20,"preprocessMs":40,"postprocessMs":30,"totalMs":1200},' +
  '"segmentation":[{"label":1,"dice":0.91,"iou":0.83,"precision":0.9,"recall":0.92,"f1":0.91,"tp":910,"fp":100,"fn":80,"refVoxels":990,"predVoxels":1010,"volumeDiffMl":0.02,"refVolumeMl":0.99,"predVolumeMl":1.01,"volumetricSimilarity":0.99,"hd95Mm":2.5,"assdMm":0.8}],' +
  '"labelListId":null,"labelSchemaHash":"h1",' +
  '"env":{"provider":"wasm","wasmThreads":4,"crossOriginIsolated":true,"userAgent":"Mozilla/5.0","appVersion":"0.15.0"},' +
  '"importId":"0a1b2c3d","createdAt":"2026-12-10T10:00:00.000Z","appVersion":"0.15.0"}';

/** A record as the released line (v0.16.2) writes it, with the fields this port adds to the type. */
const RELEASED_LINE =
  '{"schema":"tamias.benchmark.v1","id":"r-2","profileId":"default","datasetName":"hcc_tace_seg","task":"segmentation",' +
  '"model":{"name":"nnU-Net","version":"1","sha256":"' + 'c'.repeat(64) + '","catalogId":"nnunet-liver"},' +
  '"case":{"caseId":"HCC_002","imageName":"HCC_002.nii.gz"},' +
  '"runtime":{"provider":"cpu (onnxruntime-node)","inferMs":5000,"totalMs":6000},' +
  '"segmentation":[{"label":1,"dice":0.95,"iou":0.9,"precision":0.95,"recall":0.95,"f1":0.95,"tp":1,"fp":0,"fn":0,"refVoxels":1000,"predVoxels":1100,"volumeDiffMl":100,"volumetricSimilarity":0.95,"hd95Mm":3,"assdMm":1,"nsd2Mm":0.8,"nsd5Mm":0.9,"refMl":1000,"predMl":1100}],' +
  '"postprocess":["lcc"],"tumourInclusion":0.97,' +
  '"lesions":{"minVolumeMl":0.5,"refLesions":2,"tp":1,"fn":1,"fpComponents":0,"refComponents":[{"volumeMl":3.2,"detected":true},{"volumeMl":0.7,"detected":false}]},' +
  '"env":{"provider":"cpu","appVersion":"headless-runner","runner":"headless","cpuCores":4,"cpuModel":"Example CPU","memoryGb":16,"os":"linux 6.1","ortVersion":"onnxruntime-node 1.22.0","peakRssMb":900},' +
  '"createdAt":"2026-09-01T00:00:00.000Z","appVersion":"0.16.2"}';

describe('stored records read unchanged', () => {
  it('a record the current line wrote round-trips through the store byte for byte', () => {
    const [r] = parseNdjson(CURRENT_LINE_LINE);
    expect(r).toEqual(JSON.parse(CURRENT_LINE_LINE));
    expect(serializeNdjson([r!]).trim()).toBe(CURRENT_LINE_LINE);
    // The existing summary is untouched by the new optional fields.
    expect(summarizeSegmentation([r!])[0]).toMatchObject({ cases: 1, meanDice: 0.91, meanHd95Mm: 2.5 });
  });

  it('the new statistics accept it: no NSD, no lesions, volumes from refVolumeMl / predVolumeMl', async () => {
    const [r] = parseNdjson(CURRENT_LINE_LINE);
    const other: BenchmarkRecord = { ...r!, id: 'run-2', model: { ...r!.model, name: 'Other' } };
    const second = (x: BenchmarkRecord, caseId: string, dice: number): BenchmarkRecord => ({
      ...x,
      id: `${x.id}-${caseId}`,
      case: { ...x.case, caseId },
      segmentation: [{ ...x.segmentation![0]!, dice, refVolumeMl: 1.2, predVolumeMl: 1.25 }],
    });
    const rs = [r!, other, second(r!, 'case-002', 0.8), second(other, 'case-002', 0.85)];
    expect(recordsToMatrix(rs, { dataset: 'site-a', label: 1, metric: 'dice' }).values).toEqual([
      [0.91, 0.91],
      [0.8, 0.85],
    ]); // columns Liver@2, Other@2
    expect(lesionDetectionRows(rs)).toEqual([]);
    const v = volumeAgreementRows(rs).find((x) => x.model === 'Liver@2')!;
    expect(v.meanRefMl).toBeCloseTo((0.99 + 1.2) / 2, 12);
    const files = await buildReportFiles(rs, { salt: 'x'.repeat(64) });
    expect(files['lesion_detection.csv']).toBeUndefined();
    expect(files['REPORT.md']).not.toContain('nsd2Mm');
  });

  it('a record the released line wrote reads unchanged and feeds the lesion and NSD tables', async () => {
    const [r] = parseNdjson(RELEASED_LINE);
    expect(r).toEqual(JSON.parse(RELEASED_LINE));
    expect(serializeNdjson([r!]).trim()).toBe(RELEASED_LINE);
    expect(r!.postprocess).toEqual(['lcc']);
    expect(r!.env?.cpuCores).toBe(4);
    const b: BenchmarkRecord = { ...r!, id: 'r-3', model: { ...r!.model, name: 'Other' } };
    expect(lesionDetectionRows([r!, b])[0]).toMatchObject({ dataset: 'hcc-tace-seg [lcc]', tp: 1, fn: 1 });
    // refMl / predMl are the released names; the current line reads refVolumeMl / predVolumeMl and
    // otherwise derives volumes from voxel counts and volumeDiffMl (1000 → 1100 voxels, 100 mL: 1 mL voxels).
    expect(volumeAgreementRows([r!, { ...r!, id: 'r-4', case: { ...r!.case, caseId: 'HCC_003' } }])[0]).toMatchObject({ meanRefMl: 1000, meanPredMl: 1100 });
    const files = await buildReportFiles([r!, b], { salt: 'x'.repeat(64) });
    expect(files['per_case.csv']!.split('\n')[0]).toContain('nsd2Mm,nsd5Mm');
    expect(files['lesion_detection.csv']).toBeDefined();
  });
});
