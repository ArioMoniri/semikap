# Benchmark plan: status against the code

This file checks the TAMIAS benchmarking and article plan (sections 4, 5 and 9) against
what the code does. Each row gives the status on the base branch, the status after this
branch, where the code lives, and what is still missing.

Base: branch `claude/modest-meitner-wf8k6h` at 0b641cc. Branch:
`claude/modest-meitner-wf8k6h-benchmark-plan`.

Out of scope for this branch (other people own them): the Assess-AI monitoring fields,
audit log and stop rules (`src/lib/monitor`), embedding drift, report-label extraction,
foundation models and VLMs, pathology slide formats and profile state. Rows that depend
on them say so.

## Section 4: feature roadmap

| Feature | Before | Now | Where | What is still missing |
|---|---|---|---|---|
| Model registry | partial | done | `registry/registry.ts`, `registry/model-record.ts`, `ModelRegistry.tsx` | Entries now keep the task, every input and output tensor, producer, pre- and post-processing profile and the browser runtime check. "Download model record" exports `tamias.modelrecord.v1`; fields an older entry did not record are listed under `missing`, not guessed. |
| ONNX validator | partial | done | `registry/onnx-validate.ts`, `registry/onnx-compat.ts`, `registry/webgpu-ops.ts` | Checks custom domains, external data, opset range, `ai.onnx.ml`, operators without a WebGPU kernel (table generated from onnxruntime-web's `docs/webgpu-operators.md` by `scripts/gen-webgpu-ops.mjs`), Conv3D on WebGPU, input and weight precision, quantisation, layout and normalisation hints, whether the volume pipeline fits. Shown in the Models inspector. The WASM side is checked by domain and opset only: there is no machine-readable WASM kernel list to check operators against. |
| Dataset manifest | partial | done | `datasets/dicom-manifest.ts`, `datasets/manifest.ts`, `BenchmarkDatasetPanel.tsx` | Built from DICOM headers on the device: one case per image series with modality, anatomy, study date, scanner, size, slice thickness, contrast, ground truth (a SEG or RTSTRUCT that refers to the series) and de-identification status. Case metadata goes through `extractCaseMeta`. Case ids are hashes of the series UID; file names and identifying values are not kept; ages over 89 read as 90. Study date is kept as the plan asks; it is itself an identifier under PS3.15, so the de-identification count should be read with that in mind. |
| Reference-label import | done | done | `datasets/` | |
| Metric engine | partial | done | `metrics/`, `tests/metrics.reference.test.ts` | Threshold table with the Youden point, FROC score (CPM), missed lesions, volumes in mL. Classification checked against scikit-learn, segmentation against MONAI and SimpleITK, Bland-Altman against NumPy; the expected numbers are hard-coded in the test with how they were computed. |
| Comparison dashboard | done | done | `BenchmarkWorkspace.tsx` and panels | |
| Assess-AI style completeness | done | done | `benchmark/completeness.ts` | Segmentations scored on a study opened from a local DICOM file now carry case metadata, so completeness and subgroups see it. |
| Concordance module | done | done | `benchmark/concordance.ts`, `adjudication.ts` | Report and reader concordance over time is in `src/lib/monitor` (out of scope). |
| Report export | partial | done | `benchmark/report.ts`, `lib/ui/print.ts`, `registry/model-card-addendum.ts` | The HTML report has models, data summary, segmentation and classification results, every case-level output, runtime per model and environment, and the environment it was made on. "Print or save as PDF" uses the browser's print dialog. No DOCX (the plan accepts print-to-PDF). |
| Local privacy checks | partial | partial | `benchmark/network-log.ts`, `benchmark/bundle.ts`, `BenchmarkAnalysisPanel.tsx` | The bundle carries `privacy-check.json` (network audit, PHI-like case and file names) and the Governance block warns about PHI-like names. `privacy.ts` (`buildPrivacyReport`) still has no UI, and the PHI scan is not run on the other exports (CSV, JSON, report). |

## Section 5: metrics

| Task | Item | Before | Now | Where | Notes |
|---|---|---|---|---|---|
| Classification | AUROC, AUPRC, accuracy, sensitivity, specificity, PPV, NPV, F1, Brier, ECE | done | done | `metrics/classification.ts` | Checked against scikit-learn 1.9.1. |
| Classification | ROC, PR, calibration plot, confusion matrix | done | done | `plots/curves.ts`, `BenchmarkClassifyPanel.tsx` | |
| Classification | Threshold table | missing | done | `thresholdTable`, `youdenOptimal` | 0.1 to 0.9 and the Youden point; "Use" moves the threshold. |
| Detection | Lesion sensitivity, FP per image, mAP, FROC, localisation error | done | done | `metrics/detection.ts` | FROC score (mean sensitivity at 1/8 to 8 FP per image); hand-checked case in the reference test. |
| Detection | Confidence-threshold table, missed-lesion list | missing | done | `BenchmarkDetectionPanel.tsx` | A table of missed lesions; there are no image crops, because detection results are imported as boxes without images. |
| Segmentation | Dice, IoU, HD95, ASSD, volume difference | done | done | `metrics/segmentation.ts` | HD95 and ASSD checked against MONAI's surface-distance algorithm written out in SciPy (MONAI itself was not installed); Dice, IoU and volume similarity against SimpleITK 2.5.8. |
| Segmentation | Volume correlation, Bland-Altman | partial | done | `plots/agreement.ts` | In mL when every label carries volumes, voxel counts otherwise. |
| Segmentation | Overlay review, per-structure table | done | done | | |
| Platform | Load, inference, render, total time, memory, failure rate | partial | done | `benchmark/runtime-log.ts`, `inference.worker.ts`, `InferencePanel.tsx`, `BenchmarkBatchPanel.tsx` | Every run, failed ones included, is logged per profile with read, pre-processing, load, inference, post-processing, render and total time, JS heap and device memory. Memory is the page's heap only (Chromium); the worker's and the GPU's memory are not visible to the page. |
| Platform | Runtime distribution | done | done | | |
| Platform | Browser and hardware comparison | missing | done | `BenchmarkRuntimePanel.tsx` | Runs grouped by model, browser, OS, execution provider and GPU adapter: medians, 95th percentile, failure rate, peak heap; CSV export. |
| Robustness | Metrics by vendor, body part, age, sex, contrast | done | done | `benchmark/subgroup.ts` | No protocol or image-size subgroup yet. |
| Robustness | Subgroup forest plot | done | done | | |
| Concordance | AI-reference, model-model, discordance, adjudication | done | done | | Over-time agreement is in `src/lib/monitor`. |

## Section 9: phases

| Phase | Item | Before | Now | Notes |
|---|---|---|---|---|
| 1 | Model registry | partial | done | |
| 1 | ONNX validator | partial | done | |
| 1 | Classification and segmentation metrics | partial | done | Reference-checked. |
| 1 | Runtime logging | partial | done | |
| 1 | CSV/JSON export | done | done | Also runtime CSV, dataset manifest JSON and CSV. |
| 2 | DICOM metadata extraction | partial | done | Dataset manifest and scored runs. |
| 2 | Completeness dashboard | done | done | |
| 2 | Concordance module, discordance review | done | done | |
| 2 | Report export | partial | done | HTML and print-to-PDF; model card addendum. |
| 3 | Cohort builder | partial | partial | `benchmark/cohort.ts` filters records; still no UI. |
| 3 | Subgroup analysis | done | done | |
| 3 | Browser and hardware reproducibility | missing | done | |
| 3 | Offline privacy report | partial | partial | See section 4, local privacy checks. |
| 3 | Model comparison dashboard | done | done | |
| 4 | Versioned benchmarks | partial | done | A locked definition is bound to the reference-set lock of the scored cases. |
| 4 | Model cards | done | done | Plus a local-results addendum per scored model. |
| 4 | Audit trails | done | done | Monitoring audit log out of scope. |
| 4 | Reference-set locking | partial | done | Lock v2: case list, labels (classification classes included) and files, each hashed; says which changed. v1 locks still verify. |
| 4 | Reproducibility bundle | missing | done | One ZIP: definition, lock, scored cases, model records, dataset manifest, records, case-level CSV, runtime log, environment, privacy check, report, SHA256SUMS. |
| 4 | Optional local network deployment | done | done | |
| 4 | CLAIM 2024 checklist helper | missing | done | Markdown draft by section, pre-filled where TAMIAS knows the answer. Topic wording is paraphrased and not numbered as in the published checklist; the file says to check it against the official document. |

## Left for later

- Cohort builder UI on top of `benchmark/cohort.ts`.
- A privacy report view (`buildPrivacyReport`) and a PHI scan before every export, not only the bundle.
- Joining the DICOM dataset manifest to scored runs: batch scoring reads NIfTI only, so batch records do not yet carry DICOM metadata or the manifest's case ids.
- Protocol and image-size subgroups.
- An operator-level WASM check, if onnxruntime-web publishes a kernel list.
- DOCX report export.
