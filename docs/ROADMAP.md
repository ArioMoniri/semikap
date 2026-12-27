# TAMIAS roadmap (v1 line)

Shipped history up to v0.15.0 lives in [CHANGELOG.md](../CHANGELOG.md). This file covers the
v1 rebuild: what we're aiming for, how we work, and what "done" means.

## Goal

TAMIAS is a local-first workbench for evaluating medical imaging AI. A radiologist,
pathologist or ML engineer opens it, loads their own images and models, looks at the
results in a standard viewer, edits masks, and gets a statistically sound comparison of
models on the same cases. Nothing is uploaded.

Concretely, v1 is done when all of these hold:

| # | Outcome | How we check it |
|---|---|---|
| G1 | The radiology viewer is OHIF (Cornerstone3D underneath). The bespoke NiiVue viewer and its hand-rolled overlays are gone. | No `@niivue/niivue` in `package.json`; e2e test loads DICOM and NIfTI into OHIF. |
| G2 | Local DICOM, NIfTI and NRRD open in OHIF without leaving the device. IDC studies open through DICOMweb. | e2e: local CT_AVM.nii.gz renders; IDC search returns results and opens a series. |
| G3 | An ONNX model runs on the displayed volume and its output appears as an OHIF segmentation that can be edited with OHIF's brush/eraser/threshold tools and exported as DICOM-SEG or NIfTI. | e2e: run threshold_seg.onnx, segment appears in OHIF segmentation panel, export round-trips. |
| G4 | Benchmarking compares two or more models on the same cases with paired statistics: per-case paired t, corrected resampled t, Wilcoxon, bootstrap CIs, DeLong, plus decision-aware scoring (threshold-weighted Brier, net benefit). | Unit tests against SciPy/R reference values. |
| G5 | Real-world monitoring in the spirit of ACR Assess-AI: AI vs. radiologist concordance, drift over time, subgroup performance, exportable registry records. | Unit tests + a report that renders from fixture records. |
| G6 | Foundation models: embedding / world models (JEPA family) and vision-language models run locally and can be benchmarked against each other and against task models (linear probe, kNN, retrieval, VQA accuracy, report metrics, step-level trace scoring). | Unit tests for metrics; e2e with a tiny ONNX embedding model. |
| G7 | Pathology mode works end to end: open slide, run tile model, SAM, measure, export. | e2e on the synthetic H&E sample. |
| G8 | No dead code. Every module is reachable from the UI or a test of a public API. | `knip` in CI with zero unused files/exports. |
| G9 | The UI and README read like a tool built by people for clinicians, not a generated landing page. | Design review checklist (below) signed off by the tester agent. |

## Principles

1. **Local only.** Patient bytes never leave the device. The only network calls are user-initiated
   downloads (models, example data, IDC searches and DICOMweb reads). `tests/onprem-invariant.test.ts` guards this.
2. **Use the standard tools.** OHIF and Cornerstone3D for viewing and annotation, OpenSeadragon for
   non-DICOM slides, ONNX Runtime Web and transformers.js for inference, dcmjs for DICOM writing.
   We write glue and evaluation logic, not viewers.
3. **Statistics before charts.** Every comparison reports an effect size, a confidence interval and
   the test used, with the paired structure of the data respected.
4. **Research use only.** Every export carries the RUO stamp.

## Architecture (v1)

```
┌──────────────── TAMIAS shell (React + Vite) ─────────────────┐
│ Study / model / benchmark side panels                         │
│                                                               │
│  ┌──────── OHIF viewer (same-origin iframe, /ohif/) ───────┐  │
│  │ Cornerstone3D viewports, measurements, segmentation      │  │
│  │ tools, DICOM-SEG / RTSTRUCT / SR, DICOMweb (IDC)         │  │
│  └──────────────▲───────────────────────────┬───────────────┘  │
│                 │ src/lib/ohif/bridge.ts     │                 │
│   load study (DICOM JSON + blob URLs)        │ read volume,    │
│   push labelmaps                             │ read segments   │
│                                              ▼                 │
│ Inference worker (ORT Web) · Foundation worker (transformers.js)│
│ Evaluation library (metrics, stats, monitoring, trace scoring) │
└───────────────────────────────────────────────────────────────┘
Pathology: OpenSeadragon (OME-TIFF, SVS, NDPI, SCN, MRXS, CZI, JPEG 2000, PNG). DICOM WSI: not supported yet.
```

OHIF is the prebuilt `@ohif/app` distribution, copied into the build by `scripts/vendor-ohif.mjs`
and configured by `ohif/app-config.js`. It is not committed.

## Phases

Each phase has a GitHub issue. Work happens on short-lived branches off the integration branch and
lands through a PR that passes the watchdog gate.

| Phase | Scope | Depends on |
|---|---|---|
| P0 | Remove TotalSegmentator; this roadmap; issues | – |
| P1 | OHIF viewer integration and NiiVue removal (G1–G3) | P0 |
| P2 | Evaluation science: paired comparison, decision-aware scores, trace scoring from the step-level framework (G4) | P0 |
| P3 | Assess-AI style monitoring (G5) | P2 |
| P4 | Foundation models: JEPA / embedding / VLM runtime and benchmarks (G6) | P2 |
| P5 | Pathology audit and fixes (G7) | P1 |
| P6 | Dead-code sweep with knip (G8) | P1–P5 |
| P7 | UI design pass and README rewrite (G9) | P1 |
| P8 | End-to-end user testing, feedback loop, fixes | all |

## Definition of Done

A change is done when all of these are true:

1. A failing test was written first (unit for logic, Playwright for UI flows), and it now passes.
2. `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` are green.
3. `npm run knip` reports nothing unused that the change introduced.
4. The feature is reachable from the UI or is a documented public function.
5. No new network egress beyond the allowed list; the on-prem invariant test passes.
6. Docs are updated where behaviour changed, and CHANGELOG has an `[Unreleased]` entry.
7. The tester agent exercised it in a real browser and the reviewer agent found no blocking issues.

## Working loop

```
spec → red test → green → refactor → watchdog gate → review → user test → merge
```

- **Orchestrator** splits work into issues with non-overlapping file ownership.
- **Engineers** work in isolated worktrees, TDD, one PR per issue.
- **Watchdog** runs the gate (typecheck, lint, test, build, knip, on-prem invariant) on each PR.
- **Reviewer** reads the diff for correctness and dead code.
- **User tester** drives the built app with Playwright and files feedback.
- Feedback goes back to the engineer who owns the files; the loop repeats until the tester passes it.

## Design review checklist (G9)

- No emoji in UI labels or headings. Icons come from one set (lucide) at one stroke width.
- One accent colour. Neutral greys carry the hierarchy. Dark viewer chrome matches OHIF.
- Copy says what a control does in clinical terms ("Run model on this series"), not marketing.
- Dense, aligned panels with consistent 4/8 px spacing; no gradient cards, no glow.
- Every empty state says what to do next.
- Keyboard reachable; WCAG AA contrast.

## Out of scope for v1

- Cloud sync, accounts, public leaderboards.
- Training or fine-tuning models (the step-level framework's "retrain" rung produces a training
  specification; training happens elsewhere).
- Running nnU-Net ensembles in the browser.
