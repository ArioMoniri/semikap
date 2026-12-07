# Benchmark plan: status against the code

This file checks the TAMIAS benchmarking and article plan (sections 4, 5 and 9) against
what the code does. Each row says whether the item is **done**, **partial** or
**missing**, where it lives, and what is still missing.

Base: branch `claude/modest-meitner-wf8k6h` at 0b641cc. Status as found on that base,
before any work on this branch.

Out of scope for this branch (other people own them): the Assess-AI monitoring fields,
audit log and stop rules (`src/lib/monitor`), embedding drift, report-label extraction,
foundation models and VLMs, pathology slide formats and profile state. Rows that depend
on them say so.

## Section 4: feature roadmap

| Feature | Status | Where | What is missing |
|---|---|---|---|
| Model registry | partial | `src/lib/registry/registry.ts`, `components/ModelRegistry.tsx` | Stores name, version, licence, modality, SHA-256, source URL, intended use, limitations, opsets, first input shape and precision. No task, no output shapes, no pre- or post-processing profile, no exportable record. |
| ONNX validator | partial | `src/lib/registry/onnx-validate.ts` | Parses the protobuf locally: IR version, opsets, input and output tensors, operator types. Opset limit is a fixed 21. No check of operators against the WebGPU and WASM execution providers, no external-data or custom-domain check, no initializer precision, no normalisation or layout hints. |
| Dataset manifest | partial | `src/lib/datasets/manifest.ts`, `dicom-meta.ts` | Schema `tamias.dataset.v1` with case id, modality, body part, study date, contrast, ground truth. No vendor, image size, slice thickness or de-identification status in the manifest. No builder from DICOM headers and nothing in the UI uses it. |
| Reference-label import | done | `src/lib/datasets/` (`dicom-seg-import.ts`, `rtstruct-import.ts`, `nifti-mask.ts`, `labels.ts`, `boxes.ts`), `stats/table-import.ts` | Reader labels come in as label CSVs or as monitoring records. |
| Metric engine | partial | `src/lib/metrics/`, `src/lib/eval/`, `src/lib/stats/` | Classification, detection, segmentation, calibration, agreement, subgroup and failure metrics exist. Missing: threshold table, FROC summary score, volumes in mL for agreement, runtime metrics beyond inference time. No metric is checked against a reference implementation. |
| Comparison dashboard | done | `BenchmarkWorkspace.tsx`, `ModelComparePanel.tsx`, `BenchmarkBatchPanel.tsx`, `BenchmarkClassifyPanel.tsx` | Side-by-side masks, metric tables, threshold slider, runtime histogram, Bland-Altman, case review. |
| Assess-AI style completeness | done | `src/lib/benchmark/completeness.ts` | |
| Concordance module | done | `src/lib/benchmark/concordance.ts`, `adjudication.ts` | Report and reader concordance over time lives in `src/lib/monitor` (out of scope). |
| Report export | partial | `src/lib/benchmark/report.ts`, `export.ts`, `export/repro.ts` | HTML report with a model table only; CSV and JSON of records. No model metadata, data summary, case-level outputs or runtime in the report, no print-to-PDF, no model card addendum, no benchmark-level reproducibility bundle (the existing bundle covers one inference). |
| Local privacy checks | partial | `src/lib/benchmark/network-log.ts`, `privacy.ts` | Network audit is shown. The PHI scan and privacy report have no UI. |

## Section 5: metrics

| Task | Item | Status | Where | What is missing |
|---|---|---|---|---|
| Classification | AUROC, AUPRC, accuracy, sensitivity, specificity, PPV, NPV, F1, Brier, ECE | done | `metrics/classification.ts` | Not checked against scikit-learn. |
| Classification | ROC, PR, calibration plot, confusion matrix | done | `plots/curves.ts`, `BenchmarkClassifyPanel.tsx` | |
| Classification | Threshold table | missing | | Sensitivity, specificity, PPV, NPV, F1 over a grid of thresholds and at the Youden point. |
| Detection | Lesion sensitivity, FP per image, mAP, FROC, localisation error | done | `metrics/detection.ts` | No FROC summary (mean sensitivity at fixed FP rates). Not checked against a reference. |
| Detection | FROC curve | done | `BenchmarkDetectionPanel.tsx` | |
| Detection | Confidence-threshold table, missed-lesion gallery | missing | | |
| Segmentation | Dice, IoU, HD95, ASSD, volume difference | done | `metrics/segmentation.ts` | Not checked against MONAI or SimpleITK. |
| Segmentation | Volume correlation, Bland-Altman | partial | `plots/agreement.ts`, `BenchmarkAnalysisPanel.tsx` | Computed on voxel counts, not volumes in mL. |
| Segmentation | Overlay review, per-structure table | done | `MaskDiffCanvas.tsx`, `BenchmarkWorkspace.tsx` | |
| Platform | Inference time, total time | partial | `benchmark/types.ts` (`BenchmarkRuntime`) | Load, render and pre/post-processing times are not measured; no memory; failed runs are not logged so there is no failure rate. |
| Platform | Runtime distribution | done | `BenchmarkAnalysisPanel.tsx` | |
| Platform | Browser and hardware comparison | missing | `benchmark/env.ts` captures the EP and adapter | No grouping of runs by browser, device and EP. |
| Robustness | Metrics by vendor, body part, age, sex, contrast | done | `benchmark/subgroup.ts` | No protocol or image-size subgroup. |
| Robustness | Subgroup forest plot | done | `plots/distributions.ts` | Drift belongs to `src/lib/monitor`. |
| Concordance | AI-reference, model-model, discordance rate, discordant cases, adjudication, reasons | done | `benchmark/concordance.ts`, `adjudication.ts`, `BenchmarkBatchPanel.tsx` | AI-report and AI-reader agreement over time live in `src/lib/monitor`. |

## Section 9: phases

| Phase | Item | Status | Notes |
|---|---|---|---|
| 1 | Model registry | partial | See section 4. |
| 1 | ONNX validator | partial | See section 4. |
| 1 | Classification and segmentation metrics | partial | Present, not checked against reference implementations; threshold table missing. |
| 1 | Runtime logging | partial | See section 5, platform. |
| 1 | CSV/JSON export | done | `benchmark/export.ts` |
| 2 | DICOM metadata extraction | partial | `datasets/dicom-meta.ts` maps tags to case metadata; nothing reads DICOM headers into it in the UI. |
| 2 | Completeness dashboard | done | |
| 2 | Concordance module, discordance review | done | |
| 2 | Report export | partial | See section 4. |
| 3 | Cohort builder | partial | `benchmark/cohort.ts` filters records; no UI. |
| 3 | Subgroup analysis | done | |
| 3 | Browser and hardware reproducibility | missing | See section 5, platform. |
| 3 | Offline privacy report | partial | See section 4. |
| 3 | Model comparison dashboard | done | |
| 4 | Versioned benchmarks | partial | `benchmark/definition.ts` has a version and a lock flag but does not pin the reference set. |
| 4 | Model cards | done | `registry/model-card.ts`; no addendum with local results. |
| 4 | Audit trails | done | `fs/audit.ts`; the monitoring audit log is out of scope. |
| 4 | Reference-set locking | partial | `datasets/lock.ts` hashes case ids and file hashes, but not classification labels. |
| 4 | Optional local network deployment | done | `docs/DEPLOY.md`, `scripts/serve.mjs`, Docker and Helm. |
| 4 | CLAIM 2024 checklist helper | missing | |
