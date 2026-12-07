# CLAIM 2024 mapping for the TAMIAS article

Purpose: for each CLAIM 2024 item, state what TAMIAS records automatically, what
the authors must supply, and what does not apply to the planned article (a
retrospective technical feasibility study that evaluates existing open models
on public data, with no model training).

Source of item numbers and titles: the CLAIM 2024 Update (Tejani et al.,
Radiology: Artificial Intelligence 2024;6:e240300) as listed on the RSNA
companion site (repository `RSNA/claim`, `docs/claim-items.md`, read on
2026-12-07). Item wording below is paraphrased, not quoted. Use the official
Word checklist from RSNA for submission.

"Automatic" means captured by the TAMIAS code at commit 0b641cc without user
input. Where a function exists but is not yet wired into the
interface, this is stated, and the item is treated as author-supplied.

## TAMIAS artefacts referred to below

| Artefact | Contents (from source code) |
|---|---|
| Model registry entry | SHA-256 of the ONNX bytes, name, version, licence, modality, date added, optional source URL, intended use, limitations; ONNX validation (IR version, opsets, input/output names, input shape, precision, operator types, node count, error and warning counts) |
| Model manifest | Target spacing, orientation, intensity normalisation, whole-volume or sliding-window inference (patch, overlap), flip TTA, output labels |
| Dataset manifest (`tamias.dataset.v1`) | Case IDs, image and reference names, optional reference class, modality, body part, study date, contrast, ground-truth availability, notes |
| Benchmark record (`tamias.benchmark.v1`) | One record per model and case: model name, version and hash; case reference and optional metadata; runtime (load, inference, metric and total ms; execution provider); environment (provider, GPU adapter vendor and architecture, WASM threads, cross-origin isolation, user agent, app version); segmentation or classification metrics; timestamp |
| Analysis modules | Segmentation metrics (Dice, IoU, precision, recall, HD95, ASSD, volume difference); classification metrics (AUROC, AUPRC, threshold metrics, Brier, ECE); detection metrics; subgroup segmentation summaries; concordance; adjudication status; failure flags; worst-case review; paired tests (Wilcoxon, permutation, bootstrap CI of differences, McNemar, DeLong, corrected and Bayesian t-tests) |
| Foundation-model records | Same `tamias.benchmark.v1` schema, one record per model and image, with a `foundation` block (evaluation kind: kNN, linear probe, retrieval, VQA; metric; value); model reference with SHA-256 (or a file fingerprint for Transformers.js models), runtime, dtype, pooling and execution provider; paired A-vs-B comparison of two encoders (bootstrap CI, McNemar) |
| Privacy | Network request log, privacy report, PHI pattern scan |
| Export | CSV and JSON of records; HTML report |
| Not wired yet | `extractCaseMeta` (scanner manufacturer, model, software version, slice thickness, sex, age from DICOM tags) exists as a function but is not called from the interface at this commit |

## Item mapping

| Item | Section | Topic (paraphrased) | TAMIAS records automatically | Authors must supply | Not applicable / notes |
|---|---|---|---|---|---|
| 1 | Title | Say the study concerns AI methods and name the type of technique | No | Title wording | |
| 2 | Abstract | Structured summary of design, methods, results and conclusions | No | Abstract | |
| 3 | Introduction | Scientific and clinical background, intended use and role of the AI | No | Background; intended use of TAMIAS and of each evaluated model (registry "intended use" field can hold the model part) | |
| 4 | Introduction | Aims, objectives, hypotheses | No | Aims, including the deployment-readiness question | |
| 5 | Methods: design | Prospective or retrospective | No | State retrospective | |
| 6 | Methods: design | Study goal and design; for classifiers the intended use; type of prediction | No | Technical feasibility and model comparison; prediction target per model | |
| 7 | Methods: data | Data sources | Partly: dataset name and case IDs in records; IDC series fetched through the app | Collection names, versions, DOIs, licences, access dates (e.g. IDC release, LCTSC) | |
| 8 | Methods: data | Inclusion and exclusion criteria | No | Case selection rules and counts | |
| 9 | Methods: data | Preprocessing steps | Yes, per model: manifest spacing, orientation, normalisation, patch, overlap, TTA; export manifest with results | Any preprocessing done outside TAMIAS (ONNX export wrappers, conversion of references, lobe merging) | |
| 10 | Methods: data | Selection of data subsets (cropping, excerpting) | Partly: cropping is in the manifest only where the runner supports it | Any manual or scripted subsetting, and lungmask-style crops if replicated outside the runner | |
| 11 | Methods: data | De-identification methods | Partly: network log, no-upload privacy report and PHI pattern scan document that data stayed local | De-identification status of the public collection (as provided by IDC/TCIA) and of any local data | |
| 12 | Methods: data | Handling of missing data | Partly: completeness summary (cases with and without reference); failure flags | Rules for cases with missing references or failed inference | |
| 13 | Methods: data | Image acquisition protocol | No (function to extract manufacturer, model, software version and slice thickness exists but is not wired) | Acquisition summary from DICOM headers or collection documentation | |
| 14 | Methods: reference standard | How the reference standard was obtained | No | Describe the RTSTRUCT or label source and its contouring guideline | |
| 15 | Methods: reference standard | Why this reference standard | No | Rationale and known differences between reference and model label definitions | |
| 16 | Methods: reference standard | Source of reference annotations and annotator qualifications | No | From the collection documentation | |
| 17 | Methods: reference standard | How the test set was annotated, tools and versions | No | From the collection documentation; for any new labels, annotation software and version | TAMIAS adjudication module can document added reader labels |
| 18 | Methods: reference standard | Inter- and intra-rater variability and how disagreements were handled | Partly: adjudication status per case if used | Variability data from the collection, or a statement that none exists | |
| 19 | Methods: partitions | How data were assigned to partitions | No | State that all cases are test cases; no training or tuning partition | Mostly not applicable (no training) |
| 20 | Methods: partitions | Level at which partitions are disjoint | No | Patient-level; state overlap checks against each model's training data | Training/test overlap check is required even without training |
| 21 | Methods: testing data | Size of the test set and how it was chosen | Partly: case counts in records | Justification (precision of Dice difference, or of AUROC CI) | |
| 22 | Methods: model | Detailed model description, inputs and outputs | Partly: ONNX validation captures inputs, outputs, shapes, opsets, operator types, node count | Architecture and source of each model (use `repository-audit.csv`) | |
| 23 | Methods: model | Software libraries, frameworks and versions | Partly: app version, execution provider, user agent | ONNX Runtime Web version, export tool versions (PyTorch, opset), converter scripts | |
| 24 | Methods: model | Initialisation of parameters | No | State that published weights were used unchanged; cite the weight files and hashes | Not applicable to TAMIAS itself |
| 25 | Methods: training | Training details | No | Not applicable unless a model is fine-tuned; cite original training from the model source | Not applicable |
| 26 | Methods: training | How the final model was chosen | No | Which released checkpoint or fold was used and why (e.g. single-fold `total_fast`) | Partly applicable |
| 27 | Methods: training | Ensembling | Partly: TTA flips recorded in manifest | State whether the upstream ensemble was replaced by a single model | |
| 28 | Methods: evaluation | Performance metrics | Yes: metric definitions are fixed in code and values are stored per record | Choice of primary metric and its justification | For an encoder comparison in the foundation workspace, kNN, linear-probe and retrieval metrics are representation measures, not diagnostic accuracy; say so |
| 29 | Methods: evaluation | Statistical significance and uncertainty | Partly: bootstrap CI of paired differences, Wilcoxon, permutation, McNemar, DeLong | Pre-specified primary comparison; CIs for single-model metrics if not produced by the app | Per-model classification metrics are point estimates in code |
| 30 | Methods: evaluation | Robustness or sensitivity analysis | Partly: subgroup segmentation summaries; cross-browser and cross-device runtime records | Which sensitivity analyses were planned (e.g. with and without postprocessing, browser vs Python reference) | |
| 31 | Methods: evaluation | Explainability or interpretability methods | Partly: mask-difference visualisations and worst-case review | How visual review was done | Saliency maps not applicable to segmentation case |
| 32 | Methods: evaluation | Evaluation on internal data | No | State that no internal test exists because no model was trained | Not applicable |
| 33 | Methods: evaluation | Testing on external data | Partly: records tie results to dataset and case | Argue that the test set is external to each model and document overlap checks | |
| 34 | Methods: evaluation | Clinical trial registration | No | | Not applicable to a retrospective technical study; consider registration if a prospective usability pilot is run |
| 35 | Results: data | Numbers of patients/examinations included and excluded, with a flow diagram | Partly: case counts, failures, completeness | Flow diagram | |
| 36 | Results: data | Demographic and clinical characteristics | No (age and sex extraction exists but is not wired) | Table of characteristics from DICOM headers or collection metadata | Public collections may lack these fields; state so |
| 37 | Results: performance | Final performance against the reference on all datasets, including subgroups | Yes: per-case and aggregate metrics; subgroup summaries where metadata exist | Interpretation; subgroup definitions | |
| 38 | Results: performance | Diagnostic performance estimates with precision | Partly | CIs where the app does not compute them | For segmentation, report Dice/HD95 with CIs rather than diagnostic accuracy |
| 39 | Results: performance | Failure analysis | Partly: failure flags, worst cases, discordant-case review, mask-difference overlays | Narrative of failure modes | |
| 40 | Discussion | Limitations, bias, uncertainty, generalisability | No | Limitations, including conversion fidelity and single-fold models | |
| 41 | Discussion | Implications for practice | No | Implications | |
| 42 | Other | Where the full protocol or technical details can be found | Partly: exportable records, manifests and HTML report can form the supplement | Link to the repository, manifests, export scripts and audit table | |
| 43 | Other | Availability of software, trained models and data | Partly: model hashes and source URLs in the registry | Statement with URLs, licences of each model file and dataset; for third-party ONNX exports, the mirror used and the upstream licence | |
| 44 | Other | Funding and role of funders | No | Funding statement | |

Summary: TAMIAS supplies the evidence in full for 3 items (9, 28, 37) and in
part for 18 items (7, 10, 11, 12, 18, 21, 22, 23, 27, 29, 30, 31, 33, 35, 38,
39, 42, 43). Items 24, 25, 32 and 34 are largely not applicable to a study
without training or a prospective arm. The remaining items are author-supplied
text.

Gaps that TAMIAS could close with small changes (for the roadmap, not done
here): wire `extractCaseMeta` into dataset loading (items 13 and 36); add
confidence intervals for single-model metrics (items 29 and 38); record the ONNX
Runtime Web version and export-tool provenance in the environment capture
(item 23); generate a flow-diagram count table (item 35).

## DECIDE-AI items relevant to a usability pilot

DECIDE-AI (Vasey et al., BMJ and Nature Medicine, 2022) covers early-stage
live clinical evaluation of AI decision support. It has 17 AI-specific items
(28 sub-items, Arabic numerals) and 10 generic items (Roman numerals). The
checklist text could not be retrieved from this environment, so items are
listed by topic; map them to numbers from the published checklist before
submission.

It applies only if the article adds a pilot in which clinicians use TAMIAS on
cases (the plan mentions about five users). It does not apply to the
retrospective model comparison itself, which falls under CLAIM.

| DECIDE-AI topic | Applies to a TAMIAS usability pilot? | What to report |
|---|---|---|
| Intended use, users and position in the workflow | Yes | TAMIAS as a local evaluation tool, not a decision aid for patient care; who the users are |
| Participants: user selection and characteristics | Yes | Number, role, experience, prior AI exposure of the users |
| Participants: patient or case selection | Yes | Which cases users saw and how they were chosen |
| Description of the AI system and version | Yes | TAMIAS version, model files and hashes, manifests |
| Implementation: setting, integration, user training | Yes | Hardware, browser, training given, time on task |
| Human factors and usability evaluation methods | Yes (main focus) | Instruments (e.g. SUS, task completion, think-aloud), observation protocol |
| Safety and errors: identification and reporting | Partly | Software failures, incorrect overlays noticed by users; no patient harm pathway if not used for care |
| Modifications to the AI system during the study | Yes | Any app or model changes between sessions |
| Human-AI interaction: agreement, overrides, reliance | Partly | Whether users accepted or rejected model outputs during review, if measured |
| Usability results, learning curves | Yes | Results of the instruments above |
| Generic items (ethics approval, consent, registration, funding, conflicts, data availability) | Yes | Ethics status of the pilot, consent of participating users, funding, conflicts, availability |
