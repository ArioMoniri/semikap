# UX Phase 3 plan: incoming features slot in

Status: plan, 2026-12-08. Base: `claude/modest-meitner-wf8k6h` at 000b7ba. Nothing in `src/` changes in this PR.
Spec: [UX_SIMPLIFICATION.md](UX_SIMPLIFICATION.md) §3.4, §3.5, §8, §12 and §13 (PRs 15 to 20).

Phase 3 is mostly moving features that already work into the places the spec gives them, and finishing the parts that make them calm to use. Most of the logic exists. What's missing is mainly the page shape, the empty states, plain names, and a few data-model changes: several datasets and label lists per profile, and a frozen comparison record.

Contents

1. [Audit](#1-audit)
2. [Mobbin references](#2-mobbin-references)
3. [The PRs, in order](#3-the-prs-in-order)
4. [Measures](#4-measures)
5. [Open issues folded in](#5-open-issues-folded-in)
6. [Decisions needed](#6-decisions-needed)

---

## 1. Audit

Method: read the code at 000b7ba, then built and served the app (`scripts/serve.mjs`, port 5790). I opened Monitor, Home, Library, Evaluate › New comparison and Settings, empty and with the sample monitoring records, at 1440 × 900, device scale factor 1. No request left the origin during the walk-through: 0 external requests were logged.

PR #90 (comparison page) is still open. It edits `src/components/evaluate/*`, `BenchmarkWorkspace.tsx`, `BenchmarkGovernancePanel.tsx`, `BenchmarkAnalysisPanel.tsx`, `ComparisonAnswer.tsx`, `usePairedComparison.ts`, `lib/benchmark/{verdict,subgroup,definition,completeness}.ts`, and also the shared `lib/ui/commands.ts`, `lib/ui/workspace.ts` and `shell/useNav.ts`. A PR below that needs any of the first group is marked **after #90**. PRs that only add a line to `commands.ts` or `workspace.ts` can go first, but expect a small merge.

### 1.1 Audit table

| # | Feature | What exists now (files, route, where in the UI) | Missing against the spec | Risks: data · privacy · statistics | Depends on |
|---|---|---|---|---|---|
| 15 | Monitor › Alerts (stop rules), sheet, Home alert card | `MonitorAlerts.tsx` (rule table, "Create stop rule" sheet with presets and a live "Fires when" sentence, "Add the suggested rule"), `MonitoringAudit.tsx` (`StopRuleHistory`, audit log), `lib/monitor/{alert-rules,stop-rules,audit-log}.ts`, `usePendingAlarms.ts`. Route `#/monitor/alerts`. Rail dot on Monitor (`Rail.tsx`). Home alert card with a count and "Review in Monitor › Alerts" (`Home.tsx`). | (a) With no records, the 4 built-in rules show **OK**: that reads as "all fine" when nothing was checked. (b) No §8.1 empty state: History and Audit log render empty sections. (c) "Fires when" uses CUSUM, Page–Hinkley, PSI and Holm with no explanation; "Export audit log (NDJSON)" names a format. (d) History shows when an alarm was *detected* (today), not the period it covers. (e) Home card says "10 alerts need a decision" but not which model, which rule, or since when; one link for all. (f) No §8.2 next steps after an alert ("Open the exams behind it · Compare with last month"). (g) Alarms are raised only while Monitor is mounted; this is fine today, because records change only in Monitor, but the rule lives in an effect, so it has no unit test. | Data: the audit log is a hash chain in IndexedDB, profile-scoped; changing what is written breaks nothing if the record kinds stay. Privacy: rule names are free text and go into the log; the existing "Don't type patient names" hint stays. Statistics: built-in rules use CUSUM and window tests with Holm across fields; a person-added rule uses a run of periods below a value with a minimum n. Showing "No data" instead of OK removes a false reassurance. | Nothing. Can start now. |
| 16 | Monitor › Inputs (input change) | `MonitoringPanel.tsx` `inputs` tab: "Scanner and protocol mix" (alarms as sentences from `lib/monitor/drift.ts`) and "Input change (images)" (`EmbeddingDriftPanel.tsx`, `lib/monitor/{embedding-drift,embedding-sets}.ts`, worker in `lib/foundation/eval-client`). Route `#/monitor/inputs`. | (a) No chart: the spec asks for a chart with a one-line description and the reference period stated. (b) No 30 days / 90 days / All range. (c) The caption is one dense line: "Bernoulli CUSUM h 4, shift ×1.5 … chi-square and KS at alpha 0.01 after Holm … PSI alarm 0.25". (d) No verdict sentence per check. (e) The image check shows MMD², KS on principal components and permutations and seed at once (Level 3 next to Level 1). (f) No list of earlier image checks. (g) Empty image check offers "Open encoders in Library" only, with no example, though a toy encoder and images ship in `examples/foundation/`. | Data: embedding sets are vectors plus the model name, in profile data (`tamias.data.embeddingSets.v1`), swept on profile delete. Privacy: no pixels or file names are kept. Station names can identify a site, but not a patient; they stay on the device. Statistics: with hundreds of images, tiny shifts are "significant", so lead with effect sizes (how well a classifier tells the sets apart). Many DICOM fields are tested, so the Holm adjustment must stay. A display range must not move the baseline window silently. | Starts after 15 merges: both edit `MonitoringPanel.tsx`. #40 (desktop WebGPU) makes the image check slow on macOS desktop; the duration must be stated up front (§8.2). |
| 17 | Library › Datasets (manifest), New comparison step 2 uses it | `BenchmarkDatasetPanel.tsx` (one DICOM-header manifest per profile, in Evaluate › Analysis, a legacy page), `lib/datasets/{manifest,dicom-manifest,lock}.ts` (strict manifest parser, header reader that never reads pixels, salted case ids, v2 fingerprint over case list and labels). Library has one page, Models (`library/LibraryWorkspace.tsx`, `PANELS.library = ['models']`). New comparison step 2 picks a **results file** (`comparison-setup.ts` `datasetsFor`, `result-sets.ts`), not a dataset. | (a) No Datasets page and no page list in Library. (b) Only **one** stored dataset per profile (`loadDicomDataset`), so there is no "library" to choose from. (c) No example dataset: the spec's "example liver set" does not exist in `examples/`. (d) Step 2 cannot pick cases from a dataset, so a comparison has no dataset fingerprint. (e) The manifest block still sits in Evaluate › Analysis. | Data: moving from one stored dataset to a list needs a migration that keeps the existing one. A dataset used by a frozen comparison must not change under it (keep its fingerprint; editing makes a new version). Privacy: headers only, salted case ids, names of identifying attributes but not their values: keep all of that. The dataset name is typed by the person, never a folder name. Statistics: none directly. Pairing cases by dataset rather than by file removes a source of cross-site pairing (see #87). | Page: nothing (can start now). Step 2: **after #90** (`NewComparison.tsx`, `BenchmarkWorkspace.tsx`) and after #87's file chooser. |
| 18 | Report › reproducibility bundle on frozen comparisons | `lib/benchmark/bundle.ts` (ZIP: locked definition bound to a reference-set lock, case list, model records, dataset manifest, results JSON and CSV, runtime log, environment, report, `SHA256SUMS`; pseudonyms; identifier check before build). `lib/benchmark/definition.ts` (lock). UI in `BenchmarkGovernancePanel.tsx` ("Freeze comparison", "Freeze reference set", "Download bundle"), shown by #90 on Comparison › Report. Single-run `lib/export/repro.ts` in Review › Export. | (a) A saved `Comparison` has no frozen state: freezing writes a definition, but the comparison does not record it, so the page cannot say "Frozen on …" or lock its settings. (b) The bundle can be downloaded without freezing. (c) No list of what the bundle holds before downloading. (d) No way to check a bundle later (re-hash and compare) inside the app. (e) No history of freezes. | Data: the frozen record must hold model hashes, the dataset fingerprint and a settings hash; editing after freeze must make a copy. Privacy: the bundle is a file the person saves; it must keep pseudonyms and the identifier check; no network. Statistics: the bundle must hold the settings that produced the verdict (α, correction, margin), or the result is not reproducible. | **After #90** (`ComparisonPage.tsx`, `BenchmarkGovernancePanel.tsx`, `definition.ts`). Better after 17's step 2 (dataset fingerprint), but not blocked by it. |
| 19 | Library › Label lists + Annotate entry | `lib/labels/{schema,store,examples,dicom}.ts` (strict `tamias.labelschema.v1`, values never reused, colours, guidelines, synonyms, coded concepts), `LabelSchemaSection.tsx` under **Settings › Labels**, 4 example schemas in `examples/label-schemas/`. Used by inference label matching, DICOM-SEG export and the Readers panel. Home "Annotate" card opens Review › Segment; `?annotate=1` is ignored (`workspace.ts`). | (a) Label lists live in Settings, not Library. (b) One active schema per profile, not a list. (c) Review › Segment (SAM) does not use any label list: there is no "Annotate" entry. (d) No "used by" count, so deleting is blind. | Data: migration from one active schema to a list plus an active id; values must stay unique within a list after edits. Privacy: label names are free text; same hint as rule names. Statistics: label alignment in scoring uses the active list; switching lists mid-comparison changes which labels match, so a comparison must store the list it used. | Library page list from 17 (or whichever lands first adds it). Not blocked by #90. |
| 20 | Evaluate type Readers vs AI | `BenchmarkReadersPanel.tsx` (reader masks for the open case, consensus reference, case-level reads from a table) inside Evaluate › Score; `lib/agreement/{reader-band,case-reads,categorical,icc,segmentation}.ts` (AI Dice against the range of reader-pair Dice, paired difference with a t interval; Fleiss' kappa, Gwet's AC1, Krippendorff's alpha, ICC); `lib/consensus/*`. `COMPARISON_TYPES` already lists `readers`, and step 1 shows it as "Not available yet". | (a) The type is disabled. (b) Reader work sits in a collapsed section of Score, not in the comparison model (Summary, Cases, Statistics). (c) No multi-reader multi-case (MRMC) analysis: results apply to these readers only. (d) No reader session in Review (spec: "Reading sessions run in Review"). | Statistics (highest): if the consensus built from the readers is also the reference, each reader is compared with a reference they helped make, so the reference must leave that reader out. A band from 2 or 3 readers is wide and unstable. Without MRMC the result must not be worded as a general reader-vs-AI claim. Privacy: reader names identify staff; exports must use "Reader 1, 2…" (`readerLabels`). | **After #90** (`NewComparison.tsx`, `ComparisonPage.tsx`, `BenchmarkWorkspace.tsx`), after 17's step 2, and after the decision in §6. |

### 1.2 Screens looked at

Saved under the scratch folder of this session, not committed:

- `monitor-alerts-empty.png`: built-in rules read "OK" with no records; empty History and Audit log sections; CUSUM, Page–Hinkley, PSI and Holm unexplained.
- `monitor-alerts-sample.png`: 10 firings, all "detected 2026-12-08" (the day of import), "Decide all 5".
- `home-with-alert.png`: "10 alerts need a decision" with no model or rule named.
- `monitor-inputs-sample.png`: alarms as five long sentences with chi-square, df, KS D, Holm-adjusted p and PSI; no chart.
- `library-models.png`: Library has no page list.
- `evaluate-new-type.png`: "Readers vs AI. Not available yet."

---

## 2. Mobbin references

Patterns only. No wording or code is copied from any of these, and nothing from Annotate HQ (non-commercial licence).

### 2.1 Stop-rule sheet and Home alert card

| App | Screen | Pattern to borrow | Why it reduces overwhelm |
|---|---|---|---|
| Stripe | [Usage alerts: empty state and "New alert" sheet](https://mobbin.com/screens/3b7adccc-a527-4c37-b52f-5cd5ff9d7bea) | Empty tab with one line and one "Create alert" button; the sheet has 5 fields and a note on what happens when it fires. | The page shows nothing to configure until the person asks to create. |
| Airwallex | [New rate alert sheet](https://mobbin.com/screens/7f3ba377-d5f1-49ae-83f3-896c98c85dce) | The condition reads as one sentence with the live value next to it ("Notify me one time when … reaches …"). | Already half there ("Fires when: …"). Put the current value of the metric beside the threshold, so the person sees how close it is. |
| Braintrust | [Create alert sheet](https://mobbin.com/screens/316e9c98-031a-4960-b53e-b0afee1f6a05) | "Examples" chips under the condition. | Already used for presets; keep chips above the fields, not in a select. |
| Deel | [Home with "Action required" rows](https://mobbin.com/screens/b7666365-02d3-4fdf-b801-031b472a4f6b) | Each waiting item is a row: what, how long it has waited, one button. | Home names *which* model and rule, so the person knows if it is urgent without opening Monitor. |
| Vercel | [Alert rules with "Action Required" card](https://mobbin.com/screens/4ce2a89d-261a-458d-84da-b505b131be6c) | A small persistent card with one action. | Already the spec's precedent; keep the card to 3 rows plus "and N more". |

### 2.2 Input change (drift) monitoring

| App | Screen | Pattern to borrow | Why it reduces overwhelm |
|---|---|---|---|
| Churnkey | [Trends with a verdict sentence and a share table](https://mobbin.com/screens/99635b4d-5aff-462a-85b4-bc6ec40f55a2) | A sentence beside the chart ("… is trending down, based on … over the last 12 months") and a table of categories with overall share, a bar and the recent change. | Replaces the five statistic sentences: one sentence answers "did it change?", the table shows where. |
| Steep | [Metric chart with reference lines and range](https://mobbin.com/screens/0c187a6f-00fc-418c-8fac-ae9839a5bc21) | Reference line on the chart; period control under the chart. | The baseline is drawn, not described in a caption. |
| LangChain | [Monitoring dashboard](https://mobbin.com/screens/b43a980d-6a77-48d5-b764-d697475a157c) | One-line description under each chart title; a range control top right. | Already in the spec (§3.4); applied here to both checks. |

### 2.3 Dataset library

| App | Screen or flow | Pattern to borrow | Why it reduces overwhelm |
|---|---|---|---|
| Retool | [Datasets list](https://mobbin.com/screens/596ab95b-a48b-4a5b-98d3-e4a4a7b3e503) | Five columns (name, description, rows, created, updated) and one "Add dataset" button. | A short list; the manifest detail waits for selection. |
| Braintrust | [Dataset with a version and a right inspector](https://mobbin.com/screens/3d6dd62f-d82d-46d1-9f21-48efbf61bf66), [Creating a dataset (flow)](https://mobbin.com/flows/e6460ff9-d07f-4702-bce0-9babf4134ea6) | A short version id in the header; the import shows a live preview before saving. | The fingerprint becomes a short "Version a1b2c3" label instead of a 64-character hash. |
| Databricks | [Creating a table from a file (flow)](https://mobbin.com/flows/3b2b6bce-c5ea-4b49-ac26-a789f8d5853f) | Preview of the first rows with a count ("Previewing 50 rows"), then "About this table" key–value rows. | Matches the Add dataset sheet (preview, then save) and Details › Properties. |
| OpenAI Platform | [Creating a dataset (flow)](https://mobbin.com/flows/8e2a7aa0-767c-4cf6-9d54-d814e8428cc9) | Empty state "Your datasets will appear here" with one Create button; name field first. | Matches §8.1. |

### 2.4 Reproducibility or export bundle

| App | Screen | Pattern to borrow | Why it reduces overwhelm |
|---|---|---|---|
| Obvious | [Download project](https://mobbin.com/screens/4a8c6ffb-553e-4d2f-92ab-4b3c66d8457f) | A list of the files in the download, each with its type, and a button that says what it will do ("Download 4 selected"). | The person sees what leaves the app before it does. For a bundle the list is fixed (all files are needed), so it is read-only. |
| Squarespace | [Choose what to include](https://mobbin.com/screens/e61c74a4-d86b-474f-b37d-aac8828783ca) | Two or three grouped choices, with the defaults already set. | The one real choice (full study dates, off by default) sits alone. |
| Zaro (site) | [Version history section](https://mobbin.com/sites/sections/8d56ef67-97a3-4273-bafe-43dcfdbb7f0b) | A timeline of versions with dates, "current" marked, and a small diff between two versions. | Details › History for freezes: what changed between freeze 1 and freeze 2. |

### 2.5 Label list management

| App | Screen | Pattern to borrow | Why it reduces overwhelm |
|---|---|---|---|
| Linear | [Issue labels](https://mobbin.com/screens/41d11ba6-cd2f-46ee-a9bd-a23e045101e5) | A table with name, description, usage count and last applied; a new row is added in place; "New group". | Usage count tells the person what a delete would affect. Groups map to lists. |
| Gorgias | [Manage tags](https://mobbin.com/screens/de545845-0963-469c-869f-3ea9a9256191) | Edit a row in place: name, description, colour, Save, Cancel. | No separate form page for one label. |
| Braintrust | [Tags with drag handles](https://mobbin.com/screens/c6e9568b-6382-4cc9-bbe9-28bbf8d99a8e) | Order is changed in the list itself. | Keep order editing in place. Add Move up and Move down buttons as the keyboard path. |

### 2.6 Reader study (readers vs AI)

| App | Screen or flow | Pattern to borrow | Why it reduces overwhelm |
|---|---|---|---|
| Midjourney | [A score on a range with the middle of people marked](https://mobbin.com/screens/b6f84f72-28a4-49ab-8f4f-ba9e3a9b32e1) | One value placed on a bar showing where most people fall, with one sentence ("more … than 80% of people"). | "The AI agrees with the reference about as well as the readers agree with each other" shown as a dot on the readers' range. |
| Pinterest | [Audience compare](https://mobbin.com/screens/eddd7e37-bc02-436e-aaa4-031b14631452) | Two series as paired bars per row, each series explained in one line above. | Per-reader rows with the AI row alongside, without a wide statistics table. |
| Braintrust | [Reviewing a project (flow)](https://mobbin.com/flows/6e47ae28-2f08-43d2-923f-34c4a0e83f19) | Row N of M with Previous and Next; the score choices on the left, the item on the right. | The later reader session in Review; recorded here for the deferred part. |
| LangChain | [Completing a review (flow)](https://mobbin.com/flows/e1a71435-7bff-4c41-9659-7902dd00d04a) | "Needs review" and "Completed" queues; an "all caught up" end state with the next step. | Same deferred reader session; the end state gives next steps (§8.2). |

---

## 3. The PRs, in order

Eight PRs. P3-1 to P3-4 can start now. P3-5 to P3-8 wait for #90. Each PR is shippable alone and leaves no dead UI. Each follows the common rules: test first, the gate at the final head (typecheck, lint, knip, vitest, build, the full Playwright suite), screenshots at 1440 × 900 in light and dark, and a CHANGELOG line.

| Order | PR | Spec PR | Issue | Can start | Main files |
|---|---|---|---|---|---|
| P3-1 | Monitor › Alerts: honest status, empty state, plain names, Home card per alert | 15 | #91 | now | `MonitorAlerts.tsx`, `MonitoringAudit.tsx`, `Home.tsx`, `lib/monitor/alert-rules.ts` |
| P3-2 | Monitor › Inputs: verdict, chart, range, simpler image check | 16 | #92 | after P3-1 | `MonitoringPanel.tsx` (inputs tab), `EmbeddingDriftPanel.tsx`, new `components/monitor/InputMix.tsx`, `lib/monitor/drift.ts` |
| P3-3 | Library › Datasets page (several datasets per profile) | 17 (page) | #93 | now | new `components/library/DatasetsPage.tsx`, new `lib/datasets/store.ts`, `LibraryWorkspace.tsx`, `workspace.ts` (one line) |
| P3-4 | Library › Label lists + Annotate entry in Review › Segment | 19 | #94 | after P3-3 | new `components/library/LabelListsPage.tsx`, `lib/labels/store.ts`, `SamPanel.tsx`, `settings-pages.ts` |
| P3-5 | Leaderboard: choose which files count (#87) | #87 | #95 | **after #90** | `lib/benchmark/result-sets.ts`, `BenchmarkWorkspace.tsx`, new `components/evaluate/ResultFilesChooser.tsx` |
| P3-6 | New comparison step 2: cases from a dataset | 17 (step 2) | #96 | **after #90**, P3-3, P3-5 | `NewComparison.tsx`, `comparison-setup.ts`, `comparisons.ts`, `BenchmarkWorkspace.tsx` |
| P3-7 | Freeze a comparison and download its reproducibility bundle | 18 | #97 | **after #90** | `ComparisonPage.tsx`, `BenchmarkGovernancePanel.tsx`, `comparisons.ts`, `bundle.ts`, new `components/evaluate/BundleSheet.tsx` |
| P3-8 | Evaluate type Readers vs AI (import-based first cut) | 20 | #98 | **after #90**, P3-6, decision 1 | `comparison-setup.ts`, `NewComparison.tsx`, `ComparisonPage.tsx`, `BenchmarkReadersPanel.tsx`, new `lib/benchmark/readers-verdict.ts` |

P3-1 and P3-3 can run in parallel. P3-2 waits for P3-1 because both edit `MonitoringPanel.tsx`. P3-4 waits for P3-3, which adds Library's page list.

### P3-1. Monitor › Alerts: honest status, empty state, plain names, Home card per alert (spec PR 15)

Issue: #91.

**Scope**

1. Rule status "No data" (neutral dot) when a rule has nothing to check: no records for the metric rules and scanner checks, and no image check run for input change. Never "OK" without data.
2. No records: Alerts shows the §8.1 empty state ("Stop rules need exam records", Import exam records, Use the sample records, Download a template). The built-in rules collapse to one line, "4 built-in rules are ready", that expands in place. History and Audit log are hidden until there is something in them.
3. Plain "Fires when" text, with the technical name once in a `<Term>`: "Falls from the baseline (early-warning limit 4 (CUSUM))". New glossary entries: `cusum`, `page-hinkley`, `psi`, `chi-square`, `ks`. The button becomes "Export audit log"; the format goes in its tooltip.
4. History groups show the **period** that fired ("Feb to Mar 2024"), then "found on <date>".
5. After a firing, up to 3 next steps (§8.2): "Open the exams behind it" (Agreement filtered to that period) and "Compare with the period before".
6. Home alert card (Deel pattern): up to 3 rows, each with rule, model, "waiting since <date>" and a Decide button that opens Alerts with that firing expanded and focused. Then "and N more". No router change: Home hands the firing key to Monitor through a small in-memory request, the same way `term-open.ts` works.
7. The sheet shows the metric's latest value beside the threshold (Airwallex pattern): "Latest month: 0.88".
8. The alarm-raising rule moves from the effect in `MonitoringPanel.tsx` to a pure `newAlarmEvents(log, triggers)` in `lib/monitor/stop-rules.ts`, so it is unit-tested. Behaviour unchanged.

**Out of scope:** new rule kinds, notifications outside the app (there are none, by design).

**Definition of Done**

- With no records, no rule reads "OK", and the Alerts page has at most 12 controls (control-budget e2e).
- Every acronym on Alerts has a Term; the copy test covers `MonitorAlerts.tsx` and `MonitoringAudit.tsx`.
- Home lists each waiting alert with model, rule and date; Decide lands on that firing with focus on its decision control.
- The audit log's record kinds and hash chain are unchanged (the existing audit verification tests pass untouched).
- No new network calls, storage keys outside `profileScope`, or CSP hosts.

**Tests first**

- Unit `tests/monitor.alert-rules.test.ts`: `ruleStatus` returns `no-data` with no records; the period label for a firing; next steps for a firing.
- Unit `tests/monitor.stop-rules.test.ts`: `newAlarmEvents` returns nothing for keys already in the log and one event per new key.
- Unit `tests/getting-started.test.ts`: `pendingAlarmSummaries(log)` gives rule, model and first-waiting date, newest first, capped at 3, with the rest counted.
- e2e `e2e/monitor.spec.ts`: empty Alerts shows the empty state and "No data"; with the sample, a history group shows the period; Decide from Home focuses the firing.
- e2e `e2e/home.spec.ts`: the alert card lists rows and the "and N more" line.
- e2e `e2e/control-budget.spec.ts`: no change needed; it already walks Monitor's pages.

**Files touched:** `src/components/MonitorAlerts.tsx`, `src/components/MonitoringAudit.tsx`, `src/components/MonitoringPanel.tsx` (alerts tab only, plus the effect moved to the lib), `src/components/Home.tsx`, `src/lib/monitor/{alert-rules,stop-rules,usePendingAlarms}.ts`, `src/lib/ui/{getting-started,glossary}.ts`, new `src/lib/monitor/focus-firing.ts`, tests above, `CHANGELOG.md`.

**Depends on:** nothing.

### P3-2. Monitor › Inputs: verdict, chart, range, simpler image check (spec PR 16)

Issue: #92.

**Scope**

1. Each check starts with a verdict sentence: "Scanner and protocol mix changed from 5 April 2024: 2 new values" or "No clear change since the reference period".
2. "Scanner and protocol mix" becomes a table per field (Churnkey pattern): value · share in the reference period · share since · change. The statistic for each row (chi-square, KS, PSI, Holm-adjusted p) goes in a "How we decided" popover. Fields with no alarm collapse under "N fields unchanged".
3. A chart of the share of each field's main values per period, with the reference period shaded and named under the title ("Reference: 1 Jan to 22 Feb 2024, 66 exams").
4. A 30 days / 90 days / All range control, top right, remembered per profile. It changes what is **shown** only. The reference and monitoring windows used by the tests stay in Agreement › Options, and the page says so.
5. Image check: Level 1 is encoder, reference set, current set and Run. Permutations and seed move into an `OptionsSummary`. The result leads with one sentence and "How well a classifier tells the two sets apart (AUC)". MMD² and the per-component KS table go under "Details". The run states its expected duration before it starts (§8.2; matters for #40 on macOS desktop).
6. Earlier image checks are listed from the audit log's run events: date, set names, verdict.
7. Empty image check: "Use the example encoder and images" (the bundled `examples/foundation/toy_encoder` and `examples/foundation/images`), next to "Open encoders in Library".

**Out of scope:** new drift statistics; changing the baseline rules.

**Definition of Done**

- Inputs never shows a statistic name without a Term; the caption with CUSUM, KS and PSI is gone.
- Changing the range does not change any test result or alarm (unit test over the same records with different ranges).
- The image check's empty state has at most 12 controls and offers the example.
- The example encoder runs offline from bundled files: no new network calls or CSP hosts.

**Tests first**

- Unit `tests/monitor.drift.test.ts`: new `fieldSharesByPeriod(records, field, unit)`; shares sum to 1 per period; reference period bounds match `splitWindows`.
- Unit new `tests/input-verdict.test.ts`: sentence for new value, distribution change, no change and too few exams; at most 120 characters.
- Unit: `alarmsFor(records, range)` returns the same alarms for every range.
- e2e `e2e/monitoring-drift-labels.spec.ts`: with the sample, Inputs shows the verdict, the table and the chart caption with the reference period. The range control changes the chart, not the verdict.
- e2e `e2e/foundation.spec.ts` (or a new `e2e/monitor-inputs.spec.ts`): "Use the example encoder and images" runs and lists the run.

**Files touched:** `src/components/MonitoringPanel.tsx` (inputs tab), `src/components/EmbeddingDriftPanel.tsx`, new `src/components/monitor/InputMix.tsx`, `src/lib/monitor/drift.ts`, new `src/lib/monitor/input-verdict.ts`, `src/lib/ui/glossary.ts`, plots as needed, tests, `CHANGELOG.md`.

**Depends on:** P3-1 (both edit `MonitoringPanel.tsx`).

### P3-3. Library › Datasets page (spec PR 17, page part)

Issue: #93.

**Scope**

1. Library gets a page list on the left, like Monitor: **Models · Datasets** (Label lists comes in P3-4). `PANELS.library` gains `datasets`; `#/library/datasets` and the alias `#/library/manifest` resolve.
2. Several datasets per profile: new `lib/datasets/store.ts` in profile data (IndexedDB, `profileScope`), holding name, source (DICOM folder or manifest JSON), case count, modality mix, whether references exist, de-identification status, fingerprint (when references are hashed), and dates. The one stored DICOM manifest migrates into the list on first read, and stays readable by the old key until P3-6 removes it.
3. List (Retool pattern): Name · Cases · Reference · Source · Added. One primary button, "Add a folder of cases". Overflow menu: Import a manifest, Download a template.
4. Add dataset sheet (Databricks and Braintrust pattern): pick a folder → headers read on the device → live preview (cases, modality mix, de-identification, "Pixel data is not read") → name (typed, never the folder name) → Save.
5. Details on selection: Summary (cases, reference), Properties (modality, body part, scanner mix, study months), Checks (de-identification and completeness as one chip), History (added, rebuilt, version as a short fingerprint). Actions: Export manifest (CSV, study year and month only), Delete (asks first, and names the comparisons that use it once P3-6 lands).
6. Empty state: "No datasets yet", Add a folder of cases, "Use the example set". The example is the bundled synthetic CT as a one-case set (see decision 2).
7. Palette: "Add a dataset", "Open datasets".

**Out of scope:** step 2 of New comparison (P3-6); "Labels from reports" (§12) stays in Monitor › Agreement for now.

**Definition of Done**

- An existing profile's stored DICOM manifest appears in the list after upgrade, unchanged (migration test).
- Profile delete removes every dataset (profile-delete test).
- Empty Datasets page: at most 12 controls, 0 disabled; `e2e/control-budget.spec.ts` walks Library by its page list.
- No file or folder names are stored. Case ids stay salted pseudonyms.

**Tests first**

- Unit new `tests/dataset-store.test.ts`: add, list, rename, delete; migration from `loadDicomDataset`; profile scoping; a dataset with references has a fingerprint equal to `computeDatasetLockV2`.
- Unit `tests/library.test.ts` and `tests/legacy-links.test.ts`: `#/library/datasets` and aliases.
- e2e `e2e/library.spec.ts`: empty state; the example set appears with 1 case; Details opens on selection and closes with Esc.
- e2e `e2e/control-budget.spec.ts`: switch Library to `checkPages(page, 'Library', '/#/library/models', 2)`.

**Files touched:** `src/components/library/LibraryWorkspace.tsx`, new `src/components/library/{DatasetsPage,AddDatasetSheet,DatasetDetails}.tsx`, new `src/lib/datasets/store.ts`, `src/lib/state/profile-delete.ts`, `src/lib/ui/{library-route,workspace,commands}.ts` (additive lines; #90 also edits the last two, so expect a small merge), tests, `CHANGELOG.md`.

**Depends on:** nothing. Reuses `BenchmarkDatasetPanel`'s reader code through `lib/datasets/dicom-manifest.ts`; the old panel stays where it is until P3-6.

### P3-4. Library › Label lists + Annotate entry (spec PR 19)

Issue: #94.

**Scope**

1. Library page list gains **Label lists** (`#/library/labels`). `#/settings/labels` and the palette's "Label schema" now open it; Settings keeps a one-line row, "Label lists are in Library", with a link.
2. Several label lists per profile with one active: `lib/labels/store.ts` becomes a list plus an active id. The current active schema migrates as the first list and stays active.
3. List (Linear pattern): Name · Labels · Used by · Updated. Primary "Add label list". The 4 bundled lists are offered as "Add an example list" chips in the empty state.
4. A list opens in Details. Labels are edited in place (Gorgias pattern): colour, name, guideline. Order changes in place with drag, or with Move up and Move down for keyboard users. Retire, not delete (values are never reused). Coded concepts sit in Details › Checks as a chip ("2 codes to check").
5. Annotate entry: Review › Segment gets one "Label list" select and a "Manage in Library" link. The chosen list's names and colours are used for new SAM segments. Home's Annotate card opens `#/review/radiology/segment?annotate=1`, which focuses the select. With no list, Segment shows one prerequisite line: "Choose a label list, or add an example list".

**Out of scope:** label lists per dataset; editing coded concepts beyond what `LabelSchemaSection` does today (it moves, it is not rebuilt).

**Definition of Done**

- Upgrading keeps the active schema, active, with the same values.
- Values stay unique within a list after any sequence of edits (property test).
- Segment uses the active list's names and colours for new segments; DICOM-SEG export still applies the list's codes.
- Empty Label lists page: at most 12 controls.
- Every Settings link and palette entry for labels lands on Library › Label lists.

**Tests first**

- Unit `tests/label-schema.test.ts` and new `tests/label-lists.test.ts`: list CRUD, active id, migration from `tamias.labelschema.active.v1`, unique values after add, retire and reorder, profile scoping.
- Unit `tests/settings-search.test.ts` and `tests/legacy-links.test.ts`: label rows and links resolve to Library.
- e2e `e2e/label-schema.spec.ts`: moved to Library; add an example list; reorder with the keyboard.
- e2e `e2e/radiology-sam.spec.ts`: `?annotate=1` focuses the Label list select; a new segment takes the first label's name and colour.

**Files touched:** `src/lib/labels/store.ts`, new `src/lib/labels/lists.ts`, `src/components/LabelSchemaSection.tsx` → `src/components/library/LabelListsPage.tsx`, `src/components/SamPanel.tsx`, `src/components/SettingsPage.tsx`, `src/lib/ui/{settings-pages,commands,workspace}.ts`, `src/lib/state/profile-switch.ts`, tests, `CHANGELOG.md`.

**Depends on:** P3-3 (Library page list).

### P3-5. Leaderboard: choose which files count (issue #87)

Issue: #95.

**Scope**

1. A pure rule in `lib/benchmark/result-sets.ts`: `defaultFiles(sets)` picks the newest file with two or more models for the task, and `countedRecords(records, chosen)` uses only the chosen files. Files are never paired unless both are chosen.
2. The Leaderboard shows "Counting results from: study_v2.csv (2 models)" with a Change button. The chooser is the same one New comparison step 2 uses (`ResultFilesChooser`). A file with a single model can be added only by choosing it.
3. After an import, if the default would change, the Leaderboard keeps the current choice and says "A newer file was imported. Use it?" It never changes the verdict silently.

**Definition of Done:** the three scenarios in #87 are tests; summary, case-mean table and verdict counts agree; importing never changes the verdict without a visible notice.

**Tests first**

- Unit `tests/result-sets.test.ts`: #87 scenarios 1 (siteA A+B, siteB A only: no cross-file pairing), 2 (a third file does not flip the verdict), 3 (`study.csv` then `study_v2.csv` is not counted twice).
- e2e `e2e/benchmark-compare.spec.ts`: import two files; the chooser shows the default; changing it updates the verdict and every count.

**Files touched:** `src/lib/benchmark/result-sets.ts`, `src/components/BenchmarkWorkspace.tsx` (Leaderboard), new `src/components/evaluate/ResultFilesChooser.tsx`, `src/lib/benchmark/comparison-setup.ts` (shares the chooser), tests, `CHANGELOG.md`.

**Depends on:** **after #90** (`BenchmarkWorkspace.tsx`, `components/evaluate/*`).

### P3-6. New comparison step 2: cases from a dataset (spec PR 17, step 2)

Issue: #96.

**Scope**

1. Step 2 (Cases) offers three sources: Run on images, Import results from a spreadsheet, **Cases from a dataset** (Library). Choosing a dataset shows a live preview: cases, how many each model covers, cases with a reference.
2. The saved `Comparison` stores the dataset id and its fingerprint. The comparison page's Details › Properties shows "Dataset: name, version a1b2c3".
3. Evaluate › Analysis's "Dataset manifest" block is replaced by one line, "Datasets are in Library", with a link. `BenchmarkDatasetPanel.tsx` is removed. Governance reads the dataset from the Library store.
4. Deleting a dataset in Library names the comparisons that use it and asks first.

**Definition of Done:** a comparison made from a dataset reopens with the same dataset and fingerprint; the old stored-dataset key is no longer read (migration done in P3-3); step 2 stays within the control budget; New comparison e2e passes end to end with the example set.

**Tests first**

- Unit `tests/comparison-setup.test.ts`: the dataset source, validation, preview counts.
- Unit `tests/comparisons.test.ts`: `dataset` id and fingerprint round-trip; old comparisons without them still parse.
- e2e `e2e/evaluate-setup.spec.ts`: compare two example models on the example set in 4 steps.

**Files touched:** `src/components/evaluate/NewComparison.tsx`, `src/components/evaluate/useSetupContext.ts`, `src/lib/benchmark/{comparison-setup,comparisons}.ts`, `src/components/BenchmarkWorkspace.tsx`, `src/components/BenchmarkGovernancePanel.tsx`, delete `src/components/BenchmarkDatasetPanel.tsx`, `src/components/library/DatasetDetails.tsx`, tests, `CHANGELOG.md`.

**Depends on:** **after #90**, P3-3, P3-5.

**Note from P3-3 (#93):** a Library dataset has two hashes. The version id is the SHA-256 of the whole stored case list; the case list fingerprint (`computeDatasetLockV2(manifest, {})`) covers case ids and reference names only. Neither hashes file contents, and for an imported manifest both are over pseudonymised ids, so neither equals the governance or bundle reference lock. Store the version id here, and do not present either as a lock of the files.

### P3-7. Freeze a comparison and download its reproducibility bundle (spec PR 18)

Issue: #97.

**Scope**

1. `Comparison` gains `frozen?: { at, definitionId, modelHashes, datasetFingerprint?, settingsSha256 }`. "Freeze comparison" (Report and Details) writes it. A frozen comparison shows a "Frozen 8 Dec 2026" chip; its models, cases and settings are read-only. "Make a copy to change" makes a new, unfrozen comparison.
2. "Download reproducibility bundle" appears on frozen comparisons only. Before freezing, Report shows one prerequisite line, "Freeze the comparison first", not a disabled button.
3. The Download sheet (Obvious pattern) lists every file in the bundle with what it is and its size. It is read-only, because every file is needed to check the result. One option, "Full study dates", is off by default. A footer line gives the file count and total size. The identifier check runs before the sheet's Download button is active.
4. The bundle adds `settings.json`: α, correction, equivalence margin, the metric and the analysis settings that produced the verdict.
5. Details › Checks: "Check a bundle" takes a bundle file, re-hashes it against `SHA256SUMS` and against this comparison's freeze, and says what matches. This runs on the device.
6. Details › History lists freezes, and what changed between two of them (Zaro pattern).
7. Review › Export's single-run file (`lib/export/repro.ts`) is renamed "Save run details (JSON)", so the two are not confused.

**Definition of Done:** an unfrozen comparison cannot produce a bundle; a frozen one's bundle passes `sha256sum -c SHA256SUMS` and "Check a bundle"; a modified bundle fails with the name of the file that changed; no new network calls; pseudonyms and the identifier check are unchanged.

**Tests first**

- Unit `tests/comparisons.test.ts`: freeze, read-only, copy; `frozen` round-trip; old records parse.
- Unit `tests/benchmark-bundle.test.ts`: `settings.json` present and in `SHA256SUMS`; `checkBundle` passes for an intact bundle, fails and names the file for a changed one, fails for another comparison's bundle.
- e2e `e2e/comparison-page.spec.ts`: Report shows the prerequisite; after Freeze, the sheet lists the files; Download yields a ZIP whose `SHA256SUMS` verifies.

**Files touched:** `src/components/evaluate/ComparisonPage.tsx`, new `src/components/evaluate/BundleSheet.tsx`, `src/components/BenchmarkGovernancePanel.tsx`, `src/lib/benchmark/{comparisons,bundle,definition}.ts`, `src/components/ExportPanel.tsx` (one label), `src/lib/ui/{glossary,commands}.ts`, tests, `CHANGELOG.md`.

**Depends on:** **after #90**. Better after P3-6 (dataset fingerprint in the freeze), but not blocked by it.

**Note from P3-3 (#93):** the dataset's version id and case list fingerprint hash no file contents (see P3-6). A frozen comparison must also pin the reference and image file hashes (the governance reference lock with its per-file SHA-256), so that a changed mask under the same case list is caught. Not built in #93.

### P3-8. Evaluate type Readers vs AI (spec PR 20; import-based first cut)

Issue: #98.

**Scope** (subject to decision 1)

1. Step 1 enables **Readers vs AI**. Step 2: reader reads come from reader masks per case (today's Readers panel, moved here) or from a table of case-level reads (case, Reader 1…n). Step 3: the AI from Library, or an AI column in the same table. Step 4: review and run.
2. Summary (Midjourney pattern): the AI's agreement with the reference shown as a dot on the readers' range, with one sentence: "The AI agrees with the reference within the range of the 4 readers". Chips: Within the readers' range; Above or Below the readers' range only when the AI is outside the range **and** the interval of the difference leaves out 0, else "Not clearly different from the readers" (neutral colour); Too few cases or readers. The sentence matches the chip.
3. Reference: when it is a consensus of the readers, each reader j is scored against the majority of the **other** readers (ref₋ⱼ, leave-one-out), and the AI is scored against **that same ref₋ⱼ on the same cases** (cases where reader j and the AI both read and ref₋ⱼ is not a tie; ties are left out for both). δⱼ is the AI's agreement minus reader j's on those cases; the difference is the mean of δⱼ over the readers, with a 95% BCa case bootstrap interval (cases resampled, everything recomputed, seeded; BCa because the plain percentile interval was liberal with 3 readers, #116). The readers' range is each reader's agreement with their ref₋ⱼ; the AI's dot is its mean agreement over the ref₋ⱼ, and the page says so. (An earlier version of this plan scored the AI against the full consensus. That is biased in the AI's favour: on cases where ref₋ⱼ ties the reader is dropped but the AI is not, and the two are scored on different references. An AI as good as the readers came out ahead.) With a reference column, everyone is scored against it on the same cases, and the difference is per case: the AI right minus the share right of the readers with a read there, with a t interval. A missing read is never counted as wrong.
4. Statistics: reader-pair agreement and the paired difference with its interval (existing `reader-band.ts`), and Fleiss' kappa, Gwet's AC1, Krippendorff's alpha and ICC (existing `case-reads.ts`), each with a Term. One fixed line: "These readers only. This is not a multi-reader multi-case (MRMC) analysis."
5. Exports name readers "Reader 1, 2…".
6. Evaluate › Score loses its "Readers" section; a palette entry and a Home link point to the new type.

**Out of scope:** MRMC (Obuchowski–Rockette) and reader sessions in Review. Both are listed as follow-ups.

**Definition of Done:** fewer than 3 readers, or any reader with fewer than 10 cases in their comparison, gives "Too few cases or readers" and names the reader; leave-one-out is used whenever the reference is a reader consensus, for the readers and the AI alike; an AI exchangeable with the readers comes out level (seeded null simulation); no reader name, and no column header, appears in storage or an export; step 1 no longer says "Not available yet".

**Tests first**

- Unit new `tests/readers-verdict.test.ts`: chip for each band verdict, Above/Below only with an interval that leaves out 0; too few readers or cases per reader, named; sentence length at most 120 characters.
- Unit `tests/reader-band.test.ts`: hand-worked δⱼ, the AI's point and the bootstrap interval (recomputed the slow way) for the readers' majority; hand-worked per-case difference and t interval for a reference column; a missing read is not counted as wrong.
- Unit new `tests/readers-null-sim.test.ts`: an AI exchangeable with 3, 4 and 5 readers, 300 seeded tables each: mean difference about 0, interval leaves out 0 in at most 10%.
- Unit `tests/comparison-setup.test.ts`: readers type is available and validates its steps.
- e2e new `e2e/readers-vs-ai.spec.ts`: a 4-reader table with an AI column, end to end in 4 steps; the Summary dot and chip; export uses "Reader N".

**Files touched:** `src/lib/benchmark/{comparison-setup,comparisons}.ts`, new `src/lib/benchmark/readers-verdict.ts`, `src/lib/agreement/reader-band.ts`, `src/lib/consensus/record.ts`, `src/components/evaluate/{NewComparison,ComparisonPage}.tsx`, `src/components/BenchmarkReadersPanel.tsx`, `src/components/BenchmarkWorkspace.tsx`, `src/lib/ui/{glossary,commands}.ts`, tests, `CHANGELOG.md`.

**Depends on:** **after #90**, P3-6, decision 1.

---

## 4. Measures

From §13. Each PR is checked against these at its final head.

| Measure | Target | How Phase 3 keeps to it |
|---|---|---|
| Rail items | 5 + Settings, unchanged | No PR adds a rail item. Datasets and Label lists are pages inside Library; Alerts and Inputs already exist in Monitor. The `Rail` test (`tests/workspace-nav.test.ts`) and `e2e/navigation.spec.ts` stay as they are. |
| Controls beyond the shell in an empty state | at most 12, at most 1 disabled | `e2e/control-budget.spec.ts` already walks every Monitor page. P3-3 changes the Library test to walk Library's page list, so Datasets and Label lists are counted the day they ship. P3-6 and P3-8 keep the setup steps under the same check. P3-7 uses a prerequisite line, not a disabled button. |
| Unexplained acronyms on first sight | 0 | Glossary entries added per PR: P3-1 `cusum`, `page-hinkley`, `psi`, `chi-square`, `ks`; P3-2 `domain-classifier-auc`, `mmd`; P3-3 `manifest`, `fingerprint`; P3-7 `sha256sums`; P3-8 `fleiss-kappa`, `gwet-ac1`, `krippendorff-alpha`, `icc`, `mrmc`. Each PR adds its new files to the Term checks in `tests/copy.test.ts`. |
| Places to add a model | 1 | Unchanged. No Phase 3 PR adds a model entry point. |
| First-run time to a finished example comparison | under 3 minutes | Unchanged by P3-1 to P3-5. P3-6 adds "Use the example set" to step 2; the e2e run is timed. |
| Helper text | one line, at most 120 characters | `tests/copy.test.ts` covers every new `.tsx` file. |
| Privacy | nothing leaves the device | No PR adds a network call, CSP host, font, image or telemetry. New storage goes through `profileScope` and profile data, and each PR adds its keys to the profile-delete test. |

---

## 5. Open issues folded in

- **#87 (Leaderboard file choice):** P3-5. It shares its file chooser with New comparison step 2, so P3-6 builds on it. It is a correctness fix (a cross-site pairing can change a verdict), so it goes first after #90.
- **#40 (desktop WebGPU on macOS):** not in Phase 3. P3-2 states the image check's expected duration before it runs, which is what the person needs while WASM is the only backend there.

---

## 6. Decisions needed

1. **Do reader studies go ahead (P3-8)?** Recommended default: yes, as an import-based first cut (reader masks or a reads table) with the "these readers only, not MRMC" line. MRMC and reader sessions in Review become separate follow-ups.
2. **Which example dataset?** The spec names an "example liver set" that does not exist. Recommended default: use the bundled synthetic CT as a one-case example set, with no new download and no new asset.
3. **Where does the monitoring audit log live?** It is its own hash chain, shown at the bottom of Alerts. Recommended default: keep it on Alerts, collapsed, and link it from Settings › Activity log.
4. **Several label lists per profile?** Recommended default: yes, with one active list chosen in Review › Segment, and the current schema migrated as the first list.
5. **Bundle only for frozen comparisons?** Recommended default: yes. Before freezing, Report shows "Freeze the comparison first" instead of a download.
