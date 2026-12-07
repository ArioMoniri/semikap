# Annotate HQ compared with TAMIAS

Product research note, 2026-12-08. It covers three things:

- what Annotate HQ does;
- which of its features TAMIAS already has;
- which features are worth adding to TAMIAS, and how.

Sources:

- Annotate HQ: the read-only clone at commit `534c595` (2026-12-06). We read its `README.md`, `LICENSE`,
  `Documentation/01` to `18`, the frontend (`frontend/src/pages`, `components/editor`, `lib`,
  `hooks`) and the backend routes and services. None of its code was run or built.
- TAMIAS: `main` at `177d80d`. We read `README.md`, `docs/ROADMAP.md`, `docs/*.md`, `CHANGELOG.md`
  and `src/`.

The aim is to take ideas. We do not copy code, text or UI copy from Annotate HQ (see section 1).

## 1. Licence

Annotate HQ's own code is under the **Stanford Academic Software License** (Stanford Docket S26-507).
Its main terms:

- **Non-commercial only.** Use and distribution are allowed only for academic or personal,
  non-commercial purposes (clauses 5 and 11). Any use by or for a for-profit entity counts as
  commercial. So does putting the software into anything that is sold or licensed. Commercial use
  needs a separate licence from Stanford's Office of Technology Licensing (OTL).
- **Modifications stay under the same licence.** Changes and software that integrates it may be
  distributed only under this licence and only non-commercially (clause 7). Stanford also gets the
  right to use those changes commercially.
- **Changes must be published if you publish results.** Results published with modified versions
  oblige you to release the modifications within 90 days (clause 8).
- **What you make with it is yours.** Annotations, labels, data and trained weights made with the
  software belong to the user and are not restricted (clause 9).
- **Copyright only.** The licence covers Stanford's copyright and grants no patent licence
  (clause 15).
- **Accepted by access.** The licence states that accessing the software means accepting it
  (clause 2). Nothing in it restricts learning from the software or describing it.
- **Third-party parts keep their own licences.** SAM 2, YOLOX and TotalSegmentator are Apache-2.0.
  The SAM2 checkpoints and the TotalSegmentator "total" task are Apache-2.0 as well. SurgiSAM2 and
  MedSAM2 carry research-only or unclear terms.

TAMIAS is Apache-2.0 and may be used commercially. Copying any Annotate HQ code, documentation
text, UI copy or tests into TAMIAS would bring the non-commercial and share-alike terms with it.
Those terms cannot be combined with Apache-2.0. **Attribution alone does not make reuse possible
here.**

What applies:

- **Reimplement ideas only, clean-room.** Copyright protects expression, not ideas, workflows or
  well-known methods. This note is not legal advice.
  - Engineers who build these features work from this note and from the published methods (Fleiss
    1971, Gwet 2008, Krippendorff 2004, Shrout and Fleiss 1979, Warfield et al. 2004 for STAPLE).
    They do not work from Annotate HQ's source.
  - Thresholds, file layouts and wording are our own.
- **Third-party components come from upstream.** If TAMIAS wants any of the Apache-2.0
  third-party components, it takes them from their own projects, never from Annotate HQ's copies.
- **Acknowledgement is a courtesy.** A line in CHANGELOG or docs saying that Annotate HQ inspired
  a workflow is good practice. It does not create a licence obligation, because no code is used.

## 2. What Annotate HQ is

Annotate HQ is a multi-user annotation server for surgical video and CT scans. Its stack:

- a React single-page app;
- a FastAPI backend with Postgres and Redis;
- a Celery worker for transcoding;
- a tracking worker for long AI runs;
- two Flask AI services, for SAM2/YOLOX and for TotalSegmentator.

It is deployed with Docker Compose, on a laptop or on AWS.

Its central idea is a supervised, multi-rater workflow:

1. Managers assign several annotators and one or more reviewers to each sample.
2. Annotators work blind to each other.
3. Reviewers see every annotator's layer and raise issues pinned to frames.
4. Reviewers build a "final set" by majority, intersection or union.
5. Reviewers approve the sample.
6. The system reports inter-rater agreement.
7. Exports keep every rater's layer and the review decisions.

TAMIAS is a different kind of tool:

- single user and local-first;
- no accounts and no server (ROADMAP "Out of scope for v1");
- strong on viewing (OHIF), standards (DICOM-SEG, RTSTRUCT) and evaluation statistics;
- weak on organizing several people's annotation work.

So most of the value to take from Annotate HQ is in the workflow and quality layer. The drawing
tools matter less.

## 3. Feature inventory and comparison

Status values:

- **Have**: TAMIAS has it, often through OHIF.
- **Partial**: some of it exists.
- **Missing (local)**: TAMIAS lacks it, and it fits the local-first model.
- **Missing (server)**: it needs accounts or a shared backend. Section 4 gives the local-first
  equivalents.
- **Not applicable**: video-only, or excluded by the roadmap.

### 3.1 Annotation tools, manual

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Polygon (click or freehand), rectangle, point, polyline per frame or slice | OHIF ROI and annotation tools (Rectangle, Ellipse, Circle ROI, Probe, Arrow, Length, Bidirectional; `ohif/app-config.js`). TAMIAS uses them as SAM prompts and measurements, and its annotation product is the labelmap. | Partial (by design) |
| Paint and Erase on any of the three views, brush size in mm, one undo step per stroke | OHIF labelmap brush, eraser, threshold, scissors and interpolation on MPR (CHANGELOG, "The radiology viewer is now OHIF") | Have |
| Outline editing: drag vertex, redraw part, cut in two, "fewer points" simplify slider | OHIF contour and scissors tools. No simplify slider. | Partial, low value for labelmaps |
| Delete a label or one object over a slice range | None | Missing (local), low |
| Group shapes into objects and instances; track ids | Labelmap segments only; no instance ids | Partial, low |
| Text labels and words on shapes; one free-text label per workspace | OHIF Arrow annotation text only | Missing (local), low |
| Slice marks: tag a slice or slice range with an event label | None | Missing (local). Better served by a case-level read form (recommendation 6) |
| Length, angle, ellipse with mean, SD, min, max and area; saved per person; others' shown to reviewers | OHIF measurement tools with ROI statistics. Not saved per reader or per project. | Partial |
| Per-label volume (mL) and slice count | Per-label voxel counts and volumes in the Export panel (`src/lib/export/stats.ts`) | Have (no slice count) |
| Window presets, typed centre and width, invert, MIP, MinIP and average slab, three-view and 2x2 layouts, crosshair lines | OHIF | Have |
| Undo and redo | OHIF's own undo and redo for its tools. TAMIAS adds none. | Have (via OHIF) |
| Autosave; saving before a status change; guard against leaving with unsaved work | Segmentations live in OHIF memory. Opening another study asks first. No draft is saved to disk. | Partial. Autosave is Missing (local) |
| Stale-save detection across tabs and devices (base version check, "load newer or overwrite") | Not applicable to a single user. Needed once a shared project folder exists. | Missing (local, with a project bundle) |

### 3.2 Annotation tools, AI-assisted

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| SAM2 click and box segmentation on the shown slice | SAM 2.1 Tiny and Base+, and MedSAM, with point and box prompts (`src/components/SamPanel.tsx`, `src/lib/sam/`). OHIF's AI labelmap tools with local SAM ViT-B (`src/lib/ohif/ai-models.ts`). | Have |
| Propagate one object forward and back (SAM2 video memory, up to 600 frames in the browser) | Best-effort 2.5D propagation to neighbouring slices (`SamPanel.tsx`, `handlePropagate`), and OHIF interpolation | Partial |
| Track: server-side SAM2 runs over a whole video in chunks; resumable; queued fairly between users | None | Not applicable (video) / Missing (server) |
| TotalSegmentator organs written into the person's layer; labels matched by name and synonyms | TotalSegmentator was removed in roadmap phase P0. Any ONNX segmentation model runs locally. No mapping of model labels to a label set. | Partial. Label matching is Missing (local) |
| YOLOX detector: train, run over frames, score threshold | Detection models run in pathology. Detection scored with FROC (`src/lib/metrics/detection.ts`). No training. | Partial. Training: Not applicable (roadmap) |
| Fine-tune SAM2 per label on the workspace's shapes; "beats base" verdict from a held-out video | Out of scope for v1 (ROADMAP). TAMIAS's paired comparison is a stronger test than a fixed IoU margin. | Missing (server/GPU); not planned |
| Per-label model routing (a tuned model per label) | One model per run. Per-profile registry (`src/lib/registry/`). | Missing (local), low |
| Model upload with weight-only check | ONNX validation before load, and SHA-256 in the manifest (`src/lib/registry/onnx-validate.ts`) | Have |
| Export for training: JPEG frames, YOLO text labels and COCO, validation split by whole video, deterministic | None. TAMIAS does not train. | Missing (local), low. An nnU-Net layout would serve TAMIAS users better than YOLO text. |
| Active learning | Neither tool has it | Missing in both. A local "rank cases by model uncertainty" fits (section 5.3). |

### 3.3 Label schemas and ontologies

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| A label set per workspace: name, colour, kind (shape, event, text), description used as the labelling guideline, drag order | Label names live in three separate places: the dataset manifest (`labels: {index: name}`, `src/lib/datasets/manifest.ts`), the model manifest `output.labels`, and OHIF segment names. Nothing joins them (`src/lib/benchmark/label-names.ts`). | Partial |
| An "Ontology" modal in the editor showing each label's guideline | None | Missing (local) |
| Stable category ids that are never reused, even after a label is deleted | Label values are whatever each file uses | Missing (local) |
| A label in use cannot be deleted (usage check) | Not applicable without a schema | Missing (local) |
| Hierarchy, coded terminology (SNOMED CT, RadLex, DICOM CIDs), per-label attributes | Annotate HQ has none of these. TAMIAS sets no segment property codes; OHIF writes its defaults. | Missing in both. Valuable for DICOM-SEG (recommendation 1). |

### 3.4 Projects, datasets and task assignment

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Organization > workspace > dataset > sample hierarchy | Local profiles (`src/lib/workspace/profiles.ts`), dataset manifests and benchmark definitions (`src/lib/benchmark/definition.ts`) | Partial (no organizations: server) |
| Sample types: whole scan, slice range, sampled slices (random or even, as a percentage), samples built from slice marks | None. A case is a whole series. | Missing (local), low to medium |
| Several series in one upload: pick one, or one dataset per series | OHIF study browser with series thumbnails. TAMIAS opens one series at a time. | Have |
| Assign any number of annotators and reviewers per sample; a person is never both on one sample | None | Missing (server). Local equivalent: a project bundle (recommendation 2) |
| "My assignments" page; "sent back" notice; "waiting for N annotators" | None | Missing (local, with a bundle) |
| Each annotator marks their own part complete; the sample completes when the last one does | None | Missing (local, with a bundle) |

### 3.5 Review and QA

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Status workflow: pending, in progress, completed, review, approved; allowed moves differ by role; every change logged and never edited | None | Missing (local, with a bundle). Role enforcement needs a server. |
| Review lock: annotators cannot edit once review starts; nobody can edit an approved sample until it is reopened | None | Missing (local, procedural) |
| Issues pinned to a frame or slice and a region, with a comment thread, resolve and delete | None | Missing (local) |
| Final set: combine the assigned annotators' work by majority, intersection or union; the rule is set per workspace and per sample; objects matched per frame; the inputs are fingerprinted and approval is refused when they change | None. The dataset reference lock (`src/lib/datasets/lock.ts`) is the same fingerprint idea, applied to reference sets. | Missing (local) |
| Adjudication: accept, correct or reject an annotation; corrections stored as the reviewer's own linked shape; originals never rewritten | Per-case adjudication of AI-versus-reference disagreements: status, reason and note (`src/lib/benchmark/adjudication.ts`, `BenchmarkAnalysisPanel.tsx`) | Partial |
| Inter-rater agreement: matched-shape IoU per frame; Cohen's and Fleiss' kappa and Gwet's AC1 on frame-label presence; a per-frame agreement strip that jumps to frames; pairwise CSV; bulk computation with a work budget | Two-rater agreement only: Cohen's and weighted kappa, PABAK, PPA and NPA with Wilson CIs (`src/lib/monitor/concordance.ts`). Dice, IoU, HD95 and ASSD between two masks (`src/lib/metrics/segmentation.ts`). Mask-difference overlay (`src/lib/metrics/mask-diff.ts`, `MaskDiffCanvas.tsx`). Bland-Altman of volumes (`src/lib/plots/agreement.ts`). | Partial. Several raters is Missing (local). |
| Blind annotation: annotators see only their own layer; reviewers see all; agreement hidden from annotators | None. The monitoring schema records `aiShownToReader` (`src/lib/monitor/schema.ts`). | Missing (local, procedural). Enforcement needs a server or encryption (section 4). |
| Show or hide each annotator's layer | OHIF lists and toggles several segmentations | Partial (no idea of a "reader layer") |

### 3.6 Keyboard shortcuts and hanging protocols

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| A full fixed keymap with a help sheet (F1 or ?): tools, number keys pick a label, `[` and `]` mark ranges, A and D jump to the next annotation, Q and E step slices | OHIF's hotkeys inside the viewer. The shell uses Alt+Shift+digit for workspaces. No keys to pick a label, no "next case" key, no TAMIAS shortcut sheet. | Partial |
| Layouts (axial large, three views, 2x2) remembered per browser | OHIF layouts and OHIF's hanging-protocol engine (its default protocols) | Have (TAMIAS is ahead) |
| Hanging protocols for reading (prior and current, fixed series order) | Annotate HQ has none. TAMIAS opens one series at a time. | Missing in both, low |
| Deep links to a frame and mode (`?frame=`, `?mode=`) | Hash routes for workspaces and panels; no link to a case and slice | Missing (local) |

### 3.7 Versioning and audit

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Per-shape source (manual, SAM2, propagated, detected, segmented) and score; a model shape becomes "manual" once a person edits it; the source carried into the final set and exports | Model-written DICOM-SEG segments get `SegmentAlgorithmName` and `SegmentAlgorithmType = AUTOMATIC` (`src/lib/ohif/bridge.ts`, `nameSegDataset`). They stay AUTOMATIC after a person edits them. | Partial, with a correctness gap (recommendation 10) |
| Sample status log; per-person time log (active time, paused when idle) | None | Missing (local) |
| Security audit log: sign-ins, role changes, deletions, AI runs started | Local NDJSON audit log of inference, export and model-cache events (`src/lib/fs/audit.ts`). Sign-in events are not applicable. | Have (local purpose); the security part needs a server |
| Final-set fingerprint so an approval matches what was reviewed | Dataset lock and benchmark definition lock (`src/lib/datasets/lock.ts`, `src/lib/benchmark/definition.ts`); reproducibility record (`src/lib/export/repro.ts`) | Have (for references and runs) |

### 3.8 Import and export

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Import a DICOM zip, a .dcm or NIfTI. It resamples uneven slices, reformats non-axial scans and lists each change in a note. | DICOM, NIfTI and NRRD through OHIF (NIfTI and NRRD converted to DICOM in the browser); IDC through DICOMweb | Have |
| Reference import from DICOM-SEG and RTSTRUCT | `src/lib/datasets/dicom-seg-import.ts`, `rtstruct-import.ts` | Have (Annotate HQ has neither) |
| 3D mask export (NIfTI on the scan's grid) with `labels.json` (values, mL, slices) and `measurements.json` | NIfTI on the source grid, DICOM-SEG, reproducibility JSON (`src/components/ExportPanel.tsx`). No labels or measurements sidecar. | Partial |
| COCO per sample and per dataset, "final set" or "all layers" (each rater attributed, corrections and rejections kept); a coordinate note in every file; COCO re-import with size checks | None | Missing (local). Low for radiology; medium for pathology and 2D work. |
| Statistics ZIP: per-sample, per-person time, members, agreement per frame and per pair, status transitions, README; CSV with a UTF-8 BOM for Excel | Benchmark and monitoring exports (NDJSON, CSV, XLSX, HTML report, checklist JSON) | Partial (nothing on annotation progress or raters) |

### 3.9 Reporting

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Statistics page: status distribution; "needs attention" (no assignee, sent back, waiting for review N days, idle N days); people table; average time in each status; per-member output | None for annotation work | Missing (local, coordinator view over a bundle) |
| Insights: per-label object counts and sizes, position heatmaps, co-occurrence, event durations and transitions, text search, CSV downloads | Benchmark-side summaries: subgroups, cohorts, failure modes, completeness (`src/lib/benchmark/subgroup.ts`, `cohort.ts`, `failure.ts`, `completeness.ts`) | Partial. Reference-set QA is Missing (local) |

### 3.10 User roles

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| Superuser; organization roles (owner, admin, manager, annotator) ranked; sample roles (annotator, reviewer, manager); a Roles tab that explains them | Local profiles with an optional passphrase. No roles. | Missing (server). Local equivalent: an advisory role per reader in the project file |
| Password re-check for destructive actions; password policy; rate limiting; token revocation | Not applicable | Missing (server), not needed |

### 3.11 Other

| Annotate HQ feature | TAMIAS today | Status |
|---|---|---|
| GPU and CPU use bar in the editor | Status bar showing the compute backend and threads | Have |
| Wording that follows the media kind (frames or slices) | Not applicable | Not applicable |
| Video features: HLS transcoding, reduced frame rate, clips, tracking, text on frames, event timelines | None | Not applicable (no video in TAMIAS) |
| Self-hosting guide (Docker, AWS), backups with `pg_dump` | Docker, Helm and systemd (`docs/DEPLOY.md`); desktop installers | Have (different shape) |

## 4. Features that need a server, and their local-first equivalents

| Server feature in Annotate HQ | Why it needs a server | Local-first equivalent for TAMIAS |
|---|---|---|
| Accounts, sign-in, sessions, password policy, rate limiting | Central identity | **Exists.** Local profiles. Each reader uses their own profile, which carries a reader id. |
| Organization, workspace and sample roles, with enforced permissions | Only a trusted server can refuse a request | **Advisory.** `project.json` lists readers with a role (reader, reviewer, coordinator). The app follows it, but anyone with write access to the folder can bypass it. Say so plainly in the UI. |
| Blind annotation, enforced | Readers must not be able to read each other's layers | **Procedural.** Blinding by convention: the worklist opens only your own files. **Enforced (optional).** Each reader encrypts their output to the coordinator's public key with WebCrypto (ECDH P-256 and AES-GCM), so other readers cannot open it. Effort M. |
| Several people annotating at once, with live assignment changes | Shared database and locking | **Shared folder.** A shared or synced folder (network drive, Syncthing, institutional share) holding a project bundle. Rule: one writer per file (each reader writes only under `readers/<id>/`; only the coordinator writes `project.json`). Use append-only NDJSON logs per author, and mtime plus hash checks before overwriting, like Annotate HQ's stale-save check. |
| Status workflow with role-checked moves, and the review lock | Enforcement | **File-based.** Status files per reader per case, plus an append-only status log. The app opens a reader's file read-only once its status is "in review". |
| Organization statistics and "needs attention" | Reads everyone's data | **Coordinator view.** The coordinator's TAMIAS reads the whole bundle and computes the same views locally. |
| Server AI runs that survive closing the browser (Track, Detect, TotalSegmentator); fair queueing between users; GPU | Long jobs, shared GPU | **Partial.** Batch runs exist (`src/lib/benchmark/batch-runner.ts`). The desktop app can keep running. Cross-user GPU queueing has no equivalent and is not needed. |
| Fine-tuning SAM2 and YOLOX | GPU training; out of scope for v1 | None. Export a training set (nnU-Net layout) and train elsewhere. |
| Security audit log (sign-ins and so on) | Identity events | **Partial.** The local audit log covers inference and export. Add status and assignment events to the project's own log. |
| Video transcoding (HLS) | ffmpeg on a server | Not applicable |

The takeaway: almost every workflow feature can work locally as a **file-based project bundle in a
shared folder**. The only thing lost is enforcement. That trade is acceptable for research reader
studies, which already depend on protocol and on trusted participants.

## 5. Recommendations

Effort scale, for one engineer following the roadmap's Definition of Done (tests first,
typecheck, lint, knip, docs and CHANGELOG):

- **S**: up to 3 days
- **M**: 1 to 2 weeks
- **L**: 3 weeks or more

The order puts annotation quality and the benchmarking story first:

- label schemas;
- reader studies;
- inter-rater agreement;
- review queues.

Each feature is reimplemented from the idea, not from Annotate HQ's code.

### 5.1 Top 10

| # | Feature | Effort | Depends on |
|---|---|---|---|
| 1 | Label schema file, with coded terms, guidelines and synonyms | M | none |
| 2 | Annotation project bundle (cases, readers, assignments) in a local or shared folder | L | 1 |
| 3 | Reading worklist and review queue, with per-case status and autosave | M | 2 |
| 4 | Agreement between several readers (segmentation and case-level reads) | M | 1 (2 for the bundle view) |
| 5 | Consensus reference builder (majority, intersection, union, STAPLE), fingerprinted and lockable | M | 4 |
| 6 | Blind reading, plus a structured case-level read form | M | 1, 2 |
| 7 | Review issues pinned to a slice, and reviewer corrections kept as a separate layer | M | 2, 3 |
| 8 | Models scored against inter-reader variability in Benchmark | S | 4 |
| 9 | Reading-time capture and a project statistics export | S | 2 |
| 10 | Correct segment provenance in exports (automatic, semi-automatic, manual) | S | none |

#### 1. Label schema file (M)

**User value.** One definition of "what we label", used everywhere:

- in the viewer's segments;
- in exports;
- in matching model output to references;
- in the guidelines readers see.

It removes label-index mismatches between models and references. It gives DICOM-SEG files proper
coded segment types, which TAMIAS does not set today. This goes beyond Annotate HQ, whose label
sets are flat and uncoded.

**Sketch.**

- **Module:** `src/lib/labels/schema.ts`.
  - New schema `tamias.labelschema.v1`, with a strict parser like `src/lib/inference/manifest.ts`.
  - Each label has `value` (stable, never reused once retired), `name`, `color`, `description` (the
    guideline), `synonyms[]`, and optional DICOM codes. The codes are category and type, plus
    anatomic region, taken from DICOM PS3.16 CID 7150/7151, as `{scheme, value, meaning}`.
  - Optional `questions[]` for case-level reads (used by recommendation 6).
- **Bridge:** in `src/lib/ohif/bridge.ts`, "Start segmentation from schema" creates an OHIF labelmap
  with every schema segment already named and coloured. `nameSegDataset` writes
  `SegmentedPropertyCategoryCodeSequence` and `TypeCodeSequence`, plus `RecommendedDisplayCIELabValue`.
- **Exports:**
  - NIfTI export writes a `labels.json` sidecar with values, names, codes and volumes; see
    `src/lib/export/nifti.ts` and `ExportPanel.tsx`.
  - DICOM-SEG export uses the codes.
- **Matching:** a `matchLabels(modelLabels, schema)` helper maps model `output.labels` and imported
  reference segments to schema values. It matches by exact name, then by synonym, then asks the
  user. `BenchmarkWorkspace.tsx` and `label-names.ts` use it before scoring.
- **UI:**
  - "Label schema" section in Settings, to import, view and export the schema.
  - "Guidelines" button in the Radiology left panel that opens a read-only list of labels with
    their descriptions.
- **Tests:** a parser test, a test that values are never reused, a SEG round-trip test, and a
  matching test.

#### 2. Annotation project bundle (L)

**User value.** Turns TAMIAS from one person's workbench into a tool that can run a small
annotation or reader study, with no server. It is the base for recommendations 3, 5, 6, 7 and 9.

**Sketch.**

- **Module:** `src/lib/project/` (new).
- **Folder:** chosen with the File System Access API (`showDirectoryPicker`, retained through
  `src/lib/fs/idb-handle.ts`).
  - On the desktop app, use the Tauri dialog and fs plugins, because WKWebView lacks the directory
    picker.
  - Safari gets import and export of the bundle as a zip (`src/lib/export/zip.ts`).
- **Layout** (our own design):

  ```text
  <project>/
    project.json        tamias.project.v1: name, readers [{id, name, role}], assignments
                        {caseId: {readers: [...], reviewers: [...]}}, consensus rule, blinding mode
    labels.json         tamias.labelschema.v1 (recommendation 1)
    cases.json          tamias.dataset.v1 manifest (reuse src/lib/datasets/manifest.ts)
    readers/<readerId>/<caseId>/  seg.nii.gz or seg.dcm, read.json, status.json, time.json
    review/<caseId>/    issues/<authorId>.ndjson, consensus.nii.gz, consensus.json
    log/<authorId>.ndjson         append-only status and assignment events
  ```

- **Rules:**
  - One writer per file.
  - Logs are append-only.
  - A writer checks the mtime and hash before overwriting and refuses a stale write, offering
    "load newer or keep mine".
- **Readers:** a profile is linked to a reader id the first time it opens the project.
- **UI:**
  - Project chooser in the Radiology left panel: open, create, recent.
  - Coordinator "Project" page in the Benchmark workspace for assignments: a table of cases by
    readers, with bulk assign that gives every case K readers, balanced.
- **Tests:** layout, stale-write and concurrent-append tests with an in-memory filesystem; an e2e
  test with two profiles on one folder.

#### 3. Reading worklist and review queue (M)

**User value.** Readers and reviewers know what to do next and step through cases without
hunting for files. Unsaved work is never lost. The review queue is how the quality-control loop
actually gets used.

**Sketch.**

- **UI:** a "Worklist" panel in the Radiology left panel.
  - Lists the active reader's assigned cases, with status, a filter, and an open-issue count.
  - Opening a case loads its images and the reader's draft segmentation through the bridge.
  - Next and previous buttons.
- **Statuses:** not started, in progress, completed, in review, approved, sent back.
  - Readers may move a case to "completed", or back to "in progress" before review.
  - Reviewers may approve a case or send it back with a note.
  - The coordinator may reopen a case.
  - The app checks these moves from the roles in `project.json`.
- **Autosave:** every 60 s and before switching case, the reader's segmentation is read from OHIF
  and written to `readers/<id>/<caseId>/`. A status change first saves and is cancelled if the save
  fails (an idea taken from Annotate HQ).
- **Review queue:** a reviewer's view of the same panel, listing cases waiting for review.
- **Needs attention:** the coordinator's view adds a list: cases with no reader, cases sent back,
  cases waiting for review N days, and readers idle N days. N is set in `project.json`.
- **Module:** `src/lib/project/workflow.ts`, a pure state machine with transition tests.

#### 4. Agreement between several readers (M)

**User value.** Measures label quality directly. It tells you which cases and which labels need
adjudication. It supplies the inter-reader variability that recommendation 8 uses to judge
models. TAMIAS today handles only two raters.

**Sketch.**

- **Module:** `src/lib/agreement/` (new). It reuses `src/lib/metrics/segmentation.ts` and runs in
  `src/workers/metrics.worker.ts`.
- **Segmentation, per label:**
  - a pairwise Dice, IoU, HD95 and ASSD matrix;
  - mean pairwise Dice;
  - each reader against the leave-one-out consensus;
  - per-slice presence agreement (label present or absent on a slice): Fleiss' kappa and Gwet's
    AC1;
  - a per-slice minimum pairwise Dice, for navigation.
- **Case-level reads** (recommendation 6):
  - Fleiss' kappa and Gwet's AC1 for nominal answers;
  - Krippendorff's alpha (ordinal) for graded answers;
  - ICC(2,1) for continuous values such as volumes or diameters.
  - Extends `src/lib/monitor/concordance.ts`, which already has Cohen's, weighted kappa and PABAK.
- Reference values are checked against R `irr`, `irrCAC` and statsmodels, as the Definition of Done
  requires (`docs/benchmark/STATS.md`).
- **UI:**
  - An "Agreement" page in the Benchmark workspace: a matrix per label, a sortable case list with
    the worst cases first, and CSV export.
  - In Radiology, for reviewers only, a disagreement strip under the viewer: one bar per slice,
    coloured by minimum pairwise Dice. Clicking a bar moves OHIF to that slice through the bridge.
  - The existing mask-diff overlay shows any two readers.
- **Without a bundle:** agreement also works on a plain folder of masks named
  `<caseId>__<reader>.nii.gz`. Pairing works as in `src/lib/benchmark/batch.ts`.

#### 5. Consensus reference builder (M)

**User value.** Builds an adjudicated reference from several readers in a reproducible way. In
benchmarking, a model is only as trustworthy as its reference.

**Sketch.**

- **Module:** `src/lib/consensus/`.
- **Rules:** voxel-wise majority, intersection, union and STAPLE (EM, per label; Warfield et al.
  2004). The rule is set per project, with an optional override per case.
- **Fingerprint:** each output stores the rule, the reader list and the SHA-256 of every input mask
  in `consensus.json`, like `src/lib/datasets/lock.ts`.
  - "Approve" is refused when the inputs changed since the build.
  - Labels that too few readers drew are named, so the reviewer sees what the rule dropped.
- **Output:** the approved consensus becomes the case's reference in `cases.json`. The coordinator
  locks the reference set with the existing dataset lock, and benchmark runs record that lock.
- **UI:** "Build consensus" in the reviewer's worklist row. "Consensus" settings on the project
  page.

#### 6. Blind reading and a structured case-level read form (M)

**User value.**

- Supports proper reader studies: unaided against aided reads, the AI shown or hidden, readers
  blind to each other.
- Gives per-case confidence scores, which ROC and MRMC analysis need.
- Gives ordinal answers (for example BI-RADS or Lung-RADS categories) for kappa.

Annotate HQ's event and text labels are a rough version of this. A schema-driven form fits
radiology better.

**Sketch.**

- **Blinding:** a mode in `project.json`.
  - Under blinding, the worklist opens only the reader's own files.
  - It hides other segmentations and model outputs unless the session is "aided".
  - Each read records `aiShown`, `aiModel` and the session type. These fields match
    `aiShownToReader` in `src/lib/monitor/schema.ts`, so reads can also go to monitoring.
- **Read form:** a "Read" panel in the Radiology left panel, built from `questions[]` in the label
  schema.
  - Question types: yes or no, a category list, an ordinal scale, a 0 to 100 confidence slider,
    and a number with a unit.
  - Answers are saved to `read.json`.
- **Optional enforced blinding:** encrypt to the coordinator's public key (section 4).

#### 7. Review issues and reviewer corrections (M)

**User value.** Reviewers can point at a problem ("the margin is missed on slice 42") instead of
silently fixing it. Readers learn from the feedback, and the record of who drew what stays
intact. That matters both for audit and for honest agreement figures.

**Sketch.**

- **Module:** `src/lib/project/issues.ts`.
- **Issues:** each issue has a case, a slice index, a plane, a point in patient coordinates, the
  text, a thread, and a resolved flag. It is stored append-only in
  `review/<caseId>/issues/<author>.ndjson`.
  - A reviewer pins an issue with an OHIF Arrow annotation, read through the bridge, or with a
    "pin at crosshair" action.
  - Readers see issues from reviewers but never from other readers.
- **Corrections:**
  - A reviewer's edits are saved as a separate `review` layer. Reader files are never rewritten.
  - A per-reader, per-label verdict (accept, correct or reject) extends the types in
    `src/lib/benchmark/adjudication.ts`. Today that module handles only AI-versus-reference
    disagreement.
  - Agreement (recommendation 4) always uses the readers' original files.
- **UI:** an "Issues" section in the worklist row and in a side panel. Clicking an issue jumps to
  its slice.

#### 8. Models against inter-reader variability (S)

**User value.** Answers the question a clinical reader cares about: "is the model within the range
of disagreement between our readers?" This ties the annotation work directly to TAMIAS's
benchmarking.

**Sketch.**

- For each case, score the model against each reader, and each reader against the leave-others-out
  consensus.
- Report the model's mean Dice to the readers against the distribution of reader-to-reader Dice.
- Run a paired comparison, model against consensus versus reader against consensus, with the
  existing paired t-test and bootstrap (`src/lib/stats/paired-t.ts`, `pairedClusterBootstrap`).
- **UI:** a "Reader band" overlay on the Benchmark leaderboard and the per-case plot (the existing
  `src/lib/plots/distributions.ts`).
- Documented in `docs/EVALUATION.md`.

#### 9. Reading time and a project statistics export (S)

**User value.** Reading time is a standard reader-study endpoint: does aided reading save time?
The export gives coordinators and statisticians one file with everything in it.

**Sketch.**

- **Time:**
  - Count active time per reader per case. Pause on window blur and after a short idle period.
  - Flush every minute and on case switch to `readers/<id>/<caseId>/time.json`.
  - Use a hook in the worklist; the module is `src/lib/project/timer.ts`.
- **Export:** "Export project statistics" writes a zip (`src/lib/export/zip.ts`) containing:
  - `cases.csv`: status, readers, reviewer, consensus state, lock;
  - `reads.csv`: one row per reader per case, with answers, time and whether the AI was shown;
  - `agreement_pairs.csv`;
  - `status_log.csv`;
  - `README.txt` describing every column.
  - CSV files are UTF-8 with a byte-order mark, so Excel opens them correctly.

#### 10. Correct segment provenance in exports (S)

**User value.** A DICOM-SEG must say truthfully whether a segment is the model's output or was
edited by a person. Benchmark references and audits depend on it.

Today `nameSegDataset` in `src/lib/ohif/bridge.ts` marks model segments AUTOMATIC even after a
person has edited them.

**Sketch.**

- In the bridge, subscribe to OHIF segmentation-modified events for segments TAMIAS wrote from a
  model, and keep a per-segment `edited` flag in the session.
- At export, write `SegmentAlgorithmType`:
  - SEMIAUTOMATIC for a model segment that was edited;
  - AUTOMATIC for an untouched model segment;
  - MANUAL for a segment drawn from scratch.
- Keep the model in `SegmentAlgorithmName`.
- Add the same flags to the reproducibility record (`src/lib/export/repro.ts`) and the NIfTI
  `labels.json` sidecar.
- Annotate HQ's equivalent: a model-made shape becomes "manual" once edited.
- **Tests:** a unit test on the flag logic, and an e2e test that edits a model segment and checks
  the exported SEG.

### 5.2 Further candidates

| Feature | Value | Effort | Where |
|---|---|---|---|
| MRMC analysis (Obuchowski-Rockette, and Dorfman-Berbaum-Metz) of AUC across readers and cases, aided against unaided | Completes reader studies for classification. Annotate HQ has no equivalent. | L | `src/lib/stats/mrmc.ts`; Benchmark page; needs recommendation 6 |
| Keyboard-first labelling: number keys pick a schema label, keys for next and previous case, "complete and next"; a TAMIAS shortcut sheet (F1 or ?) | Throughput for readers | S | Shell keydown handler (`AppShell.tsx`, `src/lib/ui/workspace.ts`) and the bridge for focus inside OHIF |
| Deep link to a case and slice (`#/radiology?case=...&slice=...`) | Issues, agreement lists and reports can link to an exact place | S | `src/components/shell/useNav.ts`, bridge |
| `measurements.json` sidecar: OHIF measurements with reader, plane, slice and values | Measurement studies; inter-reader ICC on diameters | S | `ExportPanel.tsx`, bridge |
| Reference-set QA view: per-label volume distribution and outliers, slice extent, empty references, label co-occurrence | Catches labelling errors before they bias a benchmark | M | Benchmark "Datasets" page; reuses `src/lib/export/stats.ts` |
| Worklist ordered by model uncertainty or by disagreement between models | Active learning without training: read the most informative cases first | M | `src/lib/project/prioritise.ts`; uses batch-run outputs |
| Sparse-slice cases: annotate every Nth slice, or a random share, then interpolate | Faster reference creation on long series | S | Worklist option; OHIF interpolation |
| Encrypted reader outputs (enforced blinding) | Stronger blinding on shared folders | M | `src/lib/project/crypto.ts` |
| COCO, and GeoJSON for pathology polygons | Interoperability for 2D and slide work | M | `src/lib/pathology/export.ts` |
| Training-set export in the nnU-Net raw layout, split by patient | Hand-off to training elsewhere (in line with the roadmap) | M | `src/lib/export/` |

### 5.3 Not recommended

- **Video features** (HLS, tracking, clips, reduced frame rate, text on frames, event timelines):
  TAMIAS has no video.
- **Accounts, organizations, enforced roles, a server job queue, rate limiting:** out of scope for
  v1. The project bundle covers the need locally.
- **SAM2 and YOLOX fine-tuning in the app:** out of scope for v1 (ROADMAP). TAMIAS's paired
  comparison is already a stronger "is the tuned model better" test.
- **Bringing TotalSegmentator back as a built-in:** removed on purpose in roadmap phase P0. The
  idea of matching labels by synonym is kept, inside recommendation 1.
- **YOLO text-label export:** of little use to TAMIAS users. nnU-Net and DICOM-SEG matter more.

## 6. Suggested order

1. **Standalone, ship first:** recommendations 10 (provenance) and 1 (label schema). Both improve
   exports and benchmarking at once.
2. **Two-rater-plus value without projects:** recommendation 4 (agreement on a folder of reader
   masks), then 8 (reader band) and 5 (consensus).
3. **The workflow:** recommendation 2 (bundle), then 3 (worklist and review queue), 7 (issues),
   6 (blind reads and read form) and 9 (time and statistics export).
4. **Later:** MRMC, keyboard-first labelling and the rest of section 5.2.

Each step is a roadmap-style phase, with its own issue, tests first, and the on-premises invariant
unchanged. No step adds network egress.
