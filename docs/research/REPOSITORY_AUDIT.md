# Repository audit: deployment readiness of open radiology AI models

Status: data frozen on 2026-12-07. This audit implements the schema in section 3
of the article plan (model access, portability, clinical scope, input contract,
output contract, evaluation, operational readiness).

Files:

- `repository-audit.csv`: one row per audited entry (48 rows, 37 columns). This
  is the source of truth.
- `repository-audit.xlsx`: the same records (sheet `audit`) plus frequency
  tables (sheet `summary`), written with openpyxl.

## 1. Question

Can open radiology AI models be run and compared locally, in a browser, with
ONNX Runtime Web? The audit records for each model whether the weights can be
obtained, under which licence, whether an ONNX artefact or a documented export
path exists, and whether the input and output contracts are described well
enough to reproduce inference outside the original code base.

## 2. Method

### 2.1 Search strategy

1. Seed list: the models, hubs and templates named in sections 3, 7 and 8 of the
   article plan, plus the categories in the audit brief (chest X-ray classifiers,
   CT and MR segmentation, detection for nodule, haemorrhage, embolism and
   fracture, and foundation models).
2. Expansion: Hugging Face Hub search (`/api/models?search=`) for each seed name
   and for `onnx` variants; the Hugging Face MONAI organisation listing; the MHub
   `models` repository (`models/<name>/meta.json`); links from seed READMEs (for
   example SuPreM to AbdomenAtlas, MRSegmentator to MHub).
3. Evidence capture per entry:
   - GitHub repositories: README and LICENSE read from the default branch through
     the raw file host. The GitHub REST API (`gh api repos/...`) returned HTTP 403
     for repositories outside this session, so repository metadata (stars, last
     push, file tree, release assets) could not be read.
   - Hugging Face: `/api/models/<id>` for licence tag, gating, library, last
     modification and file list (used to detect `.onnx` files), plus the model
     card text where it is not gated.
   - MONAI bundles: `configs/metadata.json`, `LICENSE`, `docs/README.md` and
     `docs/data_license.txt` for each audited bundle.
   - MHub: `meta.json` for 12 models (licences for code and weights, intended
     use, evaluation text).
   - Web search for facts held on hosts that were not reachable (Azure AI
     Foundry, RSNA model card for RadImageNet, IDC portal, nnU-Net ONNX
     discussions, MHub paper).
4. Date checked: 2026-12-07 for every row (`date_checked`).

### 2.2 Inclusion criteria

- Radiology imaging model (CXR, CT, MR, PET) or a hub/framework that distributes
  such models.
- Code or weights publicly reachable without a commercial contract.
- Named in the plan or the brief, or a widely used counterpart in the same
  category found during expansion.

### 2.3 Exclusion criteria

- API-only or closed-weight services (for example Google CT Foundation API,
  MedImageInsight Premium).
- Pathology-only, ophthalmology-only and dermatology-only models.
- Datasets without a model (AbdomenAtlas is covered under SuPreM).
- Forks and mirrors, except where the derived artefact changes deployability (the
  third-party ONNX export of TotalSegmentator is kept as its own row because it
  is the only verified ONNX file for a whole-body CT model).
- Grand Challenge algorithms, EvalAI, MedPerf, MLPerf and MONAI Deploy App SDK
  (section 7 of the plan): these are design references for TAMIAS, not model
  sources, and are discussed in the plan rather than coded here.

### 2.4 Coding rules

General rules:

- Each value is coded only from the evidence listed in the `evidence` column.
- Where a field could not be checked, the value says so ("Unverified", "Not
  stated in README/model card") and the field is listed in `unverified_fields`.
  Licences and ONNX availability were never inferred.
- Evaluation is coded from the README or model card only. Papers were not read
  in full (see limitations).

| Column | Values | Rule |
|---|---|---|
| `weights_available` / `weights_class` | Yes / Gated / Unverified / Not applicable | Yes if a download location is named in README, card or package code. Gated if a click-through or login is required. |
| `model_card` | Yes / Partial / No | Yes: structured card (HF card, MONAI metadata.json, MHub meta.json). Partial: README with intended use or data, but no structured card. |
| `code_licence`, `weights_licence` | Text | Copied from the LICENSE file, HF tag or MHub meta.json. Weights licence is recorded separately whenever a source states one. |
| `licence_class` | Permissive / Non-commercial / Custom terms / Mixed / Conflicting / Not stated or unclear | Conflicting: two official channels state different licences for the same weights. Not stated or unclear: no LICENSE file, or weights terms not stated where training data or hosting make them uncertain. |
| `onnx_status` | ONNX native / convertible / not clear | ONNX native: an `.onnx` file is published (by the developer or, where stated, a third party). Convertible: a documented export command exists in the developer's code or framework, or a public third-party ONNX export of the same weights exists. Not clear: neither. Export that is merely feasible in principle does not count. |
| `export_difficulty_judgement` | Low / Moderate / High + reason | Analyst judgement of how hard a faithful export would be, including pre- and postprocessing that sits outside the graph. Not evidence of availability. |
| `container`, `container_class` | Yes / None found / Unverified | Yes if an official or hub Docker image, MONAI Deploy packaging, or managed endpoint is documented. |
| `monai_bundle` | Yes / No | Yes if distributed as a MONAI Bundle. |
| `preprocessing_clarity` | Clear / Incomplete / Absent | Clear: input format, intensity handling, resolution/spacing and (for 3D) orientation are stated or encoded in a config shipped with the weights. Incomplete: some of these only in code or missing. |
| `output_contract` | Segmentation / Detection / Classification / Embedding / Mixed | Primary output type. |
| `evaluation_class` | Complete / Partial / Absent | Complete: metrics, external validation and subgroup results all reported in README/card. Partial: metrics reported, one or both of the others missing. Absent: no metrics in README/card. |
| `operational_burden` | Low / Moderate / High | Low: pip install or single file, CPU practical. Moderate: GPU recommended or multi-step setup or externally hosted weights. High: large GPU memory, multi-stage pipelines, gated access, licence keys, or very large models. |
| `tamias_fit` | Text | Fit with the current TAMIAS runner and benchmark code at TAMIAS commit 0b641cc. |

## 3. Summary counts

Counts below use the 45 model-level rows. The three hub or framework rows
(MONAI Model Zoo, MHub.ai, nnU-Net) are excluded from the percentages but are
in the CSV.

Category: CT/MR segmentation 13, foundation models 10, CXR classification 6,
detection/prediction 6, promptable segmentation 4, brain MR segmentation 4, CXR
vision-language 2.

| Field | Result (n = 45) |
|---|---|
| ONNX native | 2 (one third-party conversion with a verified file; one official listing in the Azure catalog, file not downloaded) |
| Convertible | 11 (5 MONAI bundles via the MONAI `onnx_export` command; 6 via public third-party ONNX exports: TotalSegmentator, MedSAM, RAD-DINO, DINOv2 X-ray, BiomedCLIP, MedGemma) |
| Not clear | 32 |
| Weights obtainable | 39 yes, 3 gated, 3 unverified |
| Licence | 22 permissive, 6 non-commercial, 2 custom terms (Health AI Developer Foundations), 1 mixed by task, 3 conflicting, 11 not stated or unclear |
| Repositories with no LICENSE file | 5 |
| Container route documented | 14 yes, 29 none found, 2 unverified |
| Distributed as MONAI Bundle | 6 |
| Preprocessing clarity | 21 clear, 24 incomplete |
| Evaluation (README/card level) | 0 complete, 34 partial, 11 absent |
| External validation stated in README/card | 2 yes (CheXzero, PENet), 1 partial (TorchXRayVision) |
| Subgroup results stated in README/card | 0 |
| Operational burden | 10 low, 25 moderate, 10 high |

Including the hub rows, the totals are 48 entries: 2 ONNX native, 12
convertible, 34 not clear.

## 4. Key findings

1. **Almost no radiology model is published as ONNX by its developers.** No
   ONNX file published by an original developer could be verified among the 45
   models. The only verified ONNX file for a radiology segmentation model is a
   third-party export of TotalSegmentator `total_fast` (single fold, 3 mm), and
   its card states it was made with an export script from the Tamias repository.
   MedImageInsight has an ONNX variant listed in the Azure AI Foundry catalog,
   but the file could not be downloaded from this environment. Six models are
   ONNX-ready only through community exports on Hugging Face (TotalSegmentator,
   MedSAM, RAD-DINO, DINOv2 X-ray, BiomedCLIP, MedGemma). None of these exports
   reports a numerical equivalence check against the original weights, and two
   (RAD-DINO, DINOv2 X-ray) carry no licence tag on the mirror itself.
2. **The documented export path is concentrated in MONAI.** MONAI ships a
   generic `onnx_export` bundle command, and several bundle READMEs document an
   ONNX-TensorRT path. nnU-Net, the base of TotalSegmentator, MOOSE,
   MRSegmentator and STU-Net, has no official export; community work exports the
   network only.
3. **The barrier is the contract, not the graph.** For most 2D CNNs the network
   itself would export easily (export difficulty judged low for TorchXRayVision,
   CheXNet variants, lungmask, RAD-DINO). What is missing is a portable
   description of everything around the network: resampling target, intensity
   clipping and normalisation, body cropping, sliding-window size and overlap,
   test-time augmentation, ensembling and postprocessing such as
   largest-component filtering or non-maximum suppression. Only MONAI
   `metadata.json` (`network_data_format`) and the third-party TotalSegmentator
   ONNX `manifest.json` describe this in a machine-readable way.
4. **Licences are fragmented and sometimes contradictory.** Weights licences
   often differ from code licences (HD-BET, MOOSE, TotalSegmentator, VISTA3D,
   BiomedParse, MedSAM2). Three models have conflicting statements between the
   repository and the model hub (SuPreM, CheXagent, RadImageNet). For
   TotalSegmentator, the upstream README lists the main tasks as Apache-2.0,
   MHub lists the weights as CC BY-NC 4.0, and the ONNX export is tagged CC
   BY-NC 4.0. An evaluation must record the licence of the exact artefact used,
   not of the project.
5. **Five repositories have no licence at all**, including two frequently cited
   CXR models (the arnoweng CheXNet re-implementation and the JF Healthcare
   CheXpert solution) and the winning RSNA 2019 haemorrhage solution. These can
   be inspected but not redistributed or converted for publication without
   permission.
6. **Evaluation reporting at repository level is thin.** No README or model card
   reports subgroup results; 11 of 45 report no metrics at all; only two state
   external validation. Most MONAI bundles report a single validation Dice and
   state that they are examples not for diagnostic use. Reported performance is
   therefore rarely reusable as a benchmark reference without going back to the
   paper.
7. **Weights hosting is fragile for a sizeable minority.** Six models are hosted
   only on Google Drive, Box, Baidu or institutional SharePoint (CheXzero,
   STU-Net, SynthSeg, PENet, the RSNA 2019 haemorrhage solution, RadImageNet).
   These links cannot be pinned by checksum and are prone to disappearing.
   Hugging Face, GitHub releases and Zenodo allow stable URLs and hashes.
8. **Containers solve server-side reproducibility, not local browser use.** 14
   models have a container route (MHub, MONAI Deploy, vendor images). MHub's
   DICOM-in, DICOM SEG-out contract matches what TAMIAS can import, so MHub is a
   practical reference runner for checking a browser port against the original
   pipeline.
9. **Browser-native precedents exist outside ONNX.** BrainChop runs MeshNet brain
   models in the browser through its own WebGPU/WebGL2/WASM runtime. MedSAM runs
   in TAMIAS through a third-party ONNX export, and the TAMIAS
   foundation-model workspace runs the community ONNX exports of RAD-DINO,
   DINOv2 X-ray and the BiomedCLIP vision tower. These show that local,
   no-upload inference is feasible; the gap is packaging, not compute.
10. **Foundation encoders are the most ONNX-ready group; large VLMs are not.**
    The 2D image encoders (RAD-DINO, DINOv2 X-ray, BiomedCLIP) have community
    ONNX exports and can be evaluated by embedding-level protocols (kNN, linear
    probe, retrieval), but a diagnostic benchmark still needs a trained task
    head. CheXagent and Merlin are multi-billion-parameter or 3D models with
    GPU-only distribution. MedGemma has a community 4-bit ONNX export of about
    2.8 GB, which is at the edge of what a browser can load; its free-text
    output also falls outside standard classification or segmentation metrics.

## 5. Limitations

- **Access constraints.** The GitHub REST API, github.com pages, mhub.ai,
  Zenodo, PubMed Central, publisher sites, the IDC portal and Azure AI Foundry
  were not reachable from the audit environment. Repository file trees, release
  assets and star or activity counts could not be read. Facts from those hosts
  come from web search snippets and are flagged in `evidence` and
  `unverified_fields`.
- **README-level evaluation coding.** Evaluation fields reflect what a user sees
  in the README or card. Papers often report external validation and subgroup
  analyses that this coding does not capture. The evaluation counts are
  therefore a lower bound on what has been published, and an accurate statement
  of what is easy to find.
- **Single coder.** All rows were coded by one analyst in one pass. A second
  independent coding of a random subset is advisable before publication, with
  agreement reported.
- **Snapshot.** Licences, hosting and ONNX availability change. Re-check every
  row used in the article against its `source_url` before submission.
- **Selection.** The list is purposive (plan seeds plus expansion), not a
  systematic search. It over-represents well-known projects and under-represents
  small task-specific models, which are less likely to be deployable.
- **Conflict of interest.** The only verified whole-body CT ONNX file was
  produced with a script that its card attributes to the Tamias repository; that
  script is not present in the TAMIAS repository at commit 0b641cc. The
  relationship between its publisher and the TAMIAS authors was not verified and
  should be disclosed in the article if one exists.
- **Third-party exports not tested.** The existence of each community ONNX file
  was checked through the Hugging Face API. No file was downloaded or run, so
  numerical equivalence with the original weights is unverified for every
  "convertible via third-party export" row.

## 6. How to use this table in the article

- Table 1 of the article: a condensed version with name, category, licence
  class, ONNX status, preprocessing clarity, evaluation class and burden.
- Supplementary file: the full CSV/XLSX.
- Text: findings 1 to 4 support the central claim that portability of the
  inference contract, not of the network, is the bottleneck that TAMIAS
  addresses with its manifest, ONNX validator and model registry.
