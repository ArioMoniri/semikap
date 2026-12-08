# TAMIAS UX simplification

Status: proposal, 2026-12-07. Nothing in `src/` has changed yet.
Scope: the whole app shell and every workspace, plus where the next ten features will live.

The problem to solve: "there are so many features in the app, it should not be overwhelming."
TAMIAS already does a lot well: tokens, one focus style, URL routing, a calm status bar, and honest privacy copy. The overwhelm comes from four things:

1. Features are organised by **method** (ROC, DeLong, governance), not by the **question** the user is asking.
2. **Configuration shows before there is any data.**
3. **Statistics are unexplained.**
4. **There is no starting point.**

This spec fixes those four without removing any capability.

Contents

1. [What we audited](#1-what-we-audited)
2. [Evidence: Mobbin research](#2-evidence-mobbin-research)
3. [Information architecture](#3-information-architecture)
4. [Task-first entry (Home)](#4-task-first-entry-home)
5. [Progressive disclosure rules](#5-progressive-disclosure-rules)
6. [Command palette](#6-command-palette)
7. [Panel and inspector conventions](#7-panel-and-inspector-conventions)
8. [Empty states and next-step guidance](#8-empty-states-and-next-step-guidance)
9. [Naming and jargon rules](#9-naming-and-jargon-rules)
10. [Density rules](#10-density-rules)
11. [Where every current screen goes](#11-where-every-current-screen-goes)
12. [Where the incoming features go](#12-where-the-incoming-features-go)
13. [Phased implementation plan](#13-phased-implementation-plan)
14. [Top 10 changes ranked by impact on overwhelm](#14-top-10-changes-ranked-by-impact-on-overwhelm)
15. [Mockups](#15-mockups)

---

## 1. What we audited

The before screenshots were taken from a production build (`npm run build`, `scripts/serve.mjs`) with Playwright Chromium at 1440 × 900, dark theme, empty profile (the first-run state). They are in [`screenshots/before/`](screenshots/before/). Files ending in `-full.png` capture the whole scroll height.

### 1.1 Counts

`stats.json` holds the raw numbers. "Controls" counts visible buttons, inputs, selects, tabs and links, including about 10 shell controls (rail, top bar, skip link).

| Screen | Controls | Scroll height | Notes |
|---|---|---|---|
| Radiology › Data (Local) | 21 | 1 screen | Clean. The viewer empty state offers 3 clear actions. |
| Radiology › Model | 18 | 1 | "Cached models" here duplicates Models › Task models. |
| Radiology › Segment (SAM) | 24 | 1 | 5 model downloads and a primary "Choose model files" before any image is open. |
| Pathology | 32 | 1.1 | 8 stacked accordion sections (Slide, Examples, Model, Inference, SAM, Tools, Export, Slide info), all open by default. |
| Benchmark › Score cases | 31 | 1 | **5 disabled actions**, each with its own "do X first" note; two empty model selects. |
| Benchmark › Leaderboard | 34 | 1.4 | **The worst screen.** It has no data, yet shows α, Holm, equivalence margin, threshold weighting, SD width, McNemar threshold, three file pickers and two "Load example" links. The "Statistical comparison" heading appears twice. |
| Benchmark › Classification and detection | 24 | 1 | Two unrelated tools on one page; JSON schema in the description. |
| Benchmark › Analysis and governance | 18 | 1 | 3 disabled actions. "Governance" is jargon for "document and freeze". |
| Benchmark › Monitoring | 18 | 1 | The empty state names a file format (`tamias.monitor.v1`) and a repo path instead of offering the sample. |
| Benchmark › Agent traces | 17 | 1 | Points to `examples/traces/pe-workup.json in the repository`. |
| Models › Task models | 11 | 1 | Good empty state ("No models yet" + Add model). An empty Model card inspector takes 320 px. |
| Models › Foundation models | 23 | 1 | Unexplained acronyms on first sight: JEPA, VLM, kNN, probe folds. |
| Settings | 33 | 2.3 | No search. The keyboard table takes a third of the page. |

### 1.2 Where it overwhelms

| # | Symptom | Where | Why it hurts |
|---|---|---|---|
| A | **No starting point.** The app opens to an empty Radiology viewer. Nothing says TAMIAS also compares and monitors models. | First run | Users learn the product by clicking icons. |
| B | **Icon-only rail.** Labels appear only as hover tooltips. The Benchmark and Models icons are ambiguous. | Rail | You have to recall what each icon means rather than read it, on every visit. |
| C | **Benchmark is 7 pages named after methods** (Leaderboard, Classification and detection, Analysis and governance, Monitoring, Agent traces). | Benchmark side nav | The user's question ("is B better than A?") maps onto 3–4 of those pages. |
| D | **Configuration before data.** Statistical settings are on screen with zero records. | Leaderboard, Foundation benchmark, Detection | It looks like expert homework. |
| E | **Walls of disabled buttons.** Each carries a different prerequisite. | Score cases, Governance, Batch, Foundation | The user has to read 5 sentences to learn "run a model first". |
| F | **Unexplained statistics and acronyms.** Dice, IoU, HD95, ASSD, DeLong, McNemar, S_v, Brier, Holm, α, FROC, JEPA, VLM, kNN, opset, OPFS, NDJSON. | Everywhere in Benchmark and Models | They block the users who most need the answer. |
| G | **Models live in 6 places:** Radiology › Model, Radiology › Segment (SAM), Pathology › Model, Models › Task models, Models › Foundation, Settings › Viewer (OHIF AI tools). | Several | "Where did my model go?" |
| H | **Four different workspace layouts:** tabs (Radiology), accordion (Pathology), side nav plus page (Benchmark), scrolling form (Settings). | Shell | Every workspace has to be learned anew. |
| I | **Monitoring is buried as page 6 of Benchmark.** It is a different job (ongoing, not one-off), and three incoming features belong with it. | Benchmark | It will grow into its own product inside the wrong container. |
| J | **Long helper paragraphs:** 7 lines on the example bundle, 3 lines above Batch, JSON schemas in descriptions. | Several | The text crowds out the action. |

Keep these: the status bar, the "No network uploads" promise, the viewer empty state with three actions, `InlineMessage` reasons, URL hash routing with aliases, the Alt+Shift shortcuts that work inside the OHIF iframe, the Okabe-Ito chart colours, and the 6-step type scale.

---

## 2. Evidence: Mobbin research

The Mobbin MCP was available. Searches were on the web platform. Each recommendation below cites the screens by app.

**Coverage limits:**

- Mobbin has **no medical imaging viewers**, and no Weights & Biases, Hugging Face, Labelbox or V7 screens. Searches by those names returned other products.
- The ML-platform evidence therefore comes from **Braintrust, OpenAI Platform, Snowflake, LangChain (LangSmith), n8n and Klaviyo experiments**. These are the closest analogues: they evaluate models, compare runs and monitor over time.
- Viewer conventions (OHIF) are justified from first principles and the existing spec.

| Pattern | App and screen | What it shows | Used in |
|---|---|---|---|
| Task-first home | [Obvious home](https://mobbin.com/screens/0ff79563-f85d-4452-bd59-286142c09bbe) | "What do you want to achieve?" with suggested starts below | §4 |
| | [Productboard home](https://mobbin.com/screens/c260ba74-7f9a-405c-967f-d95a6f408062) | "Start with a skill": 4 task cards, Recents in the sidebar, getting-started tips | §4 |
| | [Linear home](https://mobbin.com/screens/12fc9c16-9010-423f-9ea7-0b5a1567880e) | 3 dismissible "Get started" example cards; a "Try" section in the sidebar | §4 |
| | [Dropbox Dash home](https://mobbin.com/screens/824a3c3d-e26f-4916-9df1-963eb0eca8f5) | Verb chips (Analyze, Write, …) plus a "Get to know Dash 1 of 5" checklist | §4 |
| | [Sana home](https://mobbin.com/screens/eb1a7750-d1c0-4b4c-8fc0-2ec45ef08cfa) | "What would you like to do?" with task rows phrased as outcomes | §4 |
| | [Teachable home](https://mobbin.com/screens/c5ee32ed-ff6c-4f21-adfa-197b2194a290) | "Continue where you left off" above a checklist with one button per item | §4 |
| Onboarding checklist | [Plane](https://mobbin.com/screens/0d05e334-a15e-4d5f-9887-1479127103df), [Uxcel](https://mobbin.com/screens/e364eaf2-50f2-4c3f-8a48-a83d31d0ab34), [Langdock](https://mobbin.com/screens/79f9a652-a8b4-4e7a-afcc-f9a22153b2de), [Google Workspace](https://mobbin.com/screens/05a829a2-525b-4a6e-911a-f4d5e2e5b9ce), [Circle](https://mobbin.com/screens/509ed183-a8b9-4613-a2a4-0164192e5aba) | Progress count or ring, done items struck through, one action per step, "Mark as done", hideable | §4 |
| Labelled icon rail | [Plane](https://mobbin.com/screens/0d05e334-a15e-4d5f-9887-1479127103df) (Projects, Wiki, AI, Settings), [Productboard](https://mobbin.com/screens/c260ba74-7f9a-405c-967f-d95a6f408062) (Home, Agent, Library, Portals) | Icon with a short label underneath, 4–5 items | §3 |
| Grouped rail flyout | [Snowflake experiments](https://mobbin.com/screens/a948568e-ace5-4ab8-9504-29964513b062) | Rail item opens a grouped list ("Cortex AI", "Machine Learning") | §3 (rejected for TAMIAS: too few items to need it) |
| Command palette | [incident.io](https://mobbin.com/screens/907900ee-1dca-4726-ae50-9e043eecfbe4) | Groups "Actions" and "Navigation"; key hints in the footer | §6 |
| | [n8n](https://mobbin.com/screens/28338d7a-25d5-4fd0-8357-9a770b30ac00) | Groups by object type with verbs (Create project, Open workflow) | §6 |
| | [Braintrust](https://mobbin.com/screens/3e00d515-8889-43a1-9e72-63ddea29e634) | Individual **settings** are searchable from the palette | §6 |
| | [Luma](https://mobbin.com/screens/a2868ad5-6a82-4c3a-9a1c-c1dd091d1018) | "Recent" above "Quick actions" | §6 |
| | [Searchable](https://mobbin.com/screens/e2cb28e0-b07c-4dd3-a9d3-74f72061fce4) | Results phrased as tasks with a one-line description | §6 |
| | [Superhuman](https://mobbin.com/screens/3b2b8c5d-bf68-4252-acca-d49b0395e56d) | Shortcut shown next to each command | §6 |
| Guided multi-step setup | [OpenAI Platform: Creating an evaluation (flow)](https://mobbin.com/flows/a4fae8c2-66e3-4397-8199-16a049390dd6) | "Step 1/3" on the left, live data preview on the right, Back/Next pinned at the bottom, review step before Run | §3.3, mockup 2 |
| | [Braintrust: Creating an experiment (flow)](https://mobbin.com/flows/2f89029e-ed4f-4abb-b380-59ea1df3b0a7) | One form (Task, Dataset, Scorers) with **"Advanced" collapsed**; a code alternative beside it | §3.3, §5 |
| Experiment result, 3 panes | [Braintrust experiment](https://mobbin.com/screens/e5a09ab1-2c16-45ec-b85a-d3cf4e011d32) | Left: comparison config summary. Centre: per-row table. Right: trace inspector with tabs | §7, mockup 3 |
| Plain-language comparison | [Tripadvisor compare](https://mobbin.com/screens/821be7bd-8408-44ba-90a5-18caa5b88f3e) | Rows "Biggest pro", "Main tradeoff", "Best for"; the winning phrase highlighted | §9, mockup 3 |
| | [Klaviyo experiments](https://mobbin.com/screens/045e36a0-5e3c-4a67-869c-01771bd75531) | "Win probability" column instead of a raw test statistic | §9 |
| | [Semrush review](https://mobbin.com/screens/ed82aafc-c4dc-442d-87fc-359f7347f940) | Score with delta and benchmark above the detail | §9 |
| | [lululemon compare](https://mobbin.com/screens/764af7f5-67bf-4b76-92f6-9a85e654efbe) | Empty slot "Select another product" to add a third item | mockup 3 ("Add a model") |
| Leaderboard | [Uniswap top pools](https://mobbin.com/screens/b4082215-0ada-4c53-859f-28365ed54bfd) | Rank column, one sorted column marked, sub-label under the name, "See all" | §3.3 |
| | [Searchable topic rankings](https://mobbin.com/screens/5578a499-3917-4e39-b82c-5d7d421f21c3) | Status chips (Leading, Competitive, Needs work) as the verdict; expandable rows | §9 |
| | [Contra "How it works"](https://mobbin.com/screens/16fc6504-f665-432c-af12-33d6ac68ac8e) | A 3-step explainer for how the ranking is computed | §9 ("How we decided") |
| Settings with many options | [Shopify settings](https://mobbin.com/screens/3934c706-bf90-4abe-95fc-34e24e36d73e) | **Search box** at the top of the settings nav | §3.6 |
| | [Attio](https://mobbin.com/screens/0a791f8c-b118-47fd-86c7-b448949c8951), [Replit](https://mobbin.com/screens/3a7986b3-afc1-427e-9e25-cd1a71f3be1c) | Settings nav grouped under small headings; collapsed rows with one-line descriptions | §3.6 |
| | [Dialpad](https://mobbin.com/screens/6087e60e-1bc3-44dd-9f6b-252fb48706ab) | "Hide advanced options" link; **default written in the description** ("default 30s") | §5 |
| | [PlanetScale](https://mobbin.com/screens/39254e3c-5dc8-491e-9e31-63689f547a1b) | "Advanced settings" as its own card; Enabled/Disabled badge per row | §5 |
| | [Slack admin](https://mobbin.com/screens/ab47a2e4-77a1-4b9a-8daa-7cb0c3ae3088) | Each setting collapsed to title, sentence and "Expand" | §5 |
| Inspector | [Rive](https://mobbin.com/screens/b4736c80-15f7-4f1b-aec4-fc1120468704), [Framer](https://mobbin.com/screens/80ba48e4-86c2-42f2-bbad-190d3c3441d0), [Jitter](https://mobbin.com/screens/f9b378df-2fd8-493b-90ed-0683d39e403b), [Subframe](https://mobbin.com/screens/428c255a-04b1-4232-98b9-086d5f00988c) | Right inspector for the selection; **empty optional groups collapse to a header with "+"** (Effects, Stroke, Shadow) | §7 |
| | [WRITER agent builder](https://mobbin.com/screens/5c50b8b2-0ab5-450e-9ca0-e6b56138d820) | Inspector with Configure/Style tabs; "Default" chosen per property | §7 |
| | [incident.io activity](https://mobbin.com/screens/30db1df5-f778-44ad-8d87-8419e07c262d) | Side sheet over a list: run details, status, steps | §7 |
| Monitoring | [LangChain monitoring](https://mobbin.com/screens/b43a980d-6a77-48d5-b764-d697475a157c) | Tabs "Dashboards / Alerts"; each chart has a one-line plain description | §3.4 |
| | [Braintrust create alert](https://mobbin.com/screens/316e9c98-031a-4960-b53e-b0afee1f6a05) | Alert rule in a right-side sheet with example chips | §3.4 (stop rules) |
| | [Neon monitoring](https://mobbin.com/screens/a140f8f1-d12e-407f-81c8-e06186ce5350) | Segmented time range (Last hour, Last day, Other) | §3.4 |
| | [Vercel observability](https://mobbin.com/screens/38a44719-a4b0-482b-bb40-283eec56ebd4) | "Action Required" card pinned in the sidebar | §4 (alert card on Home) |
| | [Replit monitoring](https://mobbin.com/screens/7d1b5c18-4209-43e0-998e-3459f4fe5913) | "Suggested next tasks" with a Start button | §8 |
| Empty states | [Steep](https://mobbin.com/screens/befce3e9-03ba-47d4-b4bc-5ecd3b647d8c) | Primary "Connect data source" plus secondary **"Try demo data"** | §8 |
| | [Webflow CMS](https://mobbin.com/screens/7929daa6-f7ba-409e-822c-3e96b9cced25) | "Create sample items" with one click | §8 |
| | [Mixpanel board](https://mobbin.com/screens/194a56e8-d5e0-4349-8353-cf7a6cc25bbf) | Two choices (start blank or use a template), plus a demo link | §8 |
| | [OpenAI Platform evaluations](https://mobbin.com/flows/65c7b921-8b53-493b-ac78-92776d5c7763) | "Your evaluations will appear here" plus one Create button; no form | §8 |
| | [Snowflake experiments](https://mobbin.com/screens/a948568e-ace5-4ab8-9504-29964513b062) | "Get started with ML Experiments": one button plus "Learn more" | §8 |
| Audit log | [Square activity log](https://mobbin.com/screens/19fa49f6-7bb9-4b85-a43f-2251ba036b2f) | Grouped by day, one "All events" filter | §12 |
| | [Klaviyo activity log](https://mobbin.com/screens/1f44450b-8a6f-4d19-83e8-24addf2ca0e8) | Filter chips (Users, Action, Timeframe), Download report | §12 |
| | [Google Ads change history](https://mobbin.com/screens/9d1a56f8-9548-434d-a7c0-4ed5b2ab4a6b) | Category chips over the change list | §12 |
| | [Air audit logs](https://mobbin.com/screens/0c9f554a-1433-4f00-8546-bd6d067a0abe) | Export-only, no on-screen list (an **anti-pattern** to avoid) | §12 |
| Annotation and labels | [Figma annotation categories](https://mobbin.com/screens/18429e06-4371-4b39-abf7-fd366912771b) | Small coloured label list: add, rename, reorder, remove | §12 (label lists) |
| | [Magnific sketch](https://mobbin.com/screens/d1f41036-df3b-41c5-8c49-b72af5ed9f8c) | Floating tool bar under the canvas; tool settings pop up only for the active tool | §7.3 |
| | [OpenAI Platform annotate](https://mobbin.com/screens/736d1ded-64d4-479c-85d9-a63a8acba854) | Row list left, item centre, annotations right | §3.2 (Annotate) |
| Image detail | [Luma](https://mobbin.com/screens/0cc1fcfc-74de-4923-9c3a-a70327a4729e), [Midjourney](https://mobbin.com/screens/29a2e107-c4e5-461e-8ef5-054c4df1c2df) | Info panel toggled from the canvas corner; actions grouped by intent | §7 |

---

## 3. Information architecture

### 3.1 Principle: one destination per job

TAMIAS users have five jobs. Each gets one rail destination, and every feature, current or incoming, lives inside exactly one of them.

| Rail item (label shown) | The job | Absorbs |
|---|---|---|
| **Home** | "Where do I start, and what was I doing?" | New: task cards, recents, checklist, alerts |
| **Review** | Look at one study or slide: open, run a model, segment or annotate, export | Radiology, Pathology, SAM, IDC search, examples |
| **Evaluate** | Decide whether a model is good enough, or which of several is better, on a fixed set of cases | Score cases, Batch, Import results, Leaderboard, all statistics, Classification, Detection, Analysis, Governance, Agent traces, Foundation benchmark, *reader studies*, *reproducibility bundle* |
| **Monitor** | Watch a deployed model over time | Monitoring, *embedding drift*, *stop rules*, *report labels* |
| **Library** | Manage what you bring: models, datasets, label lists | Task models, Foundation models, *model registry*, *ONNX validator*, *dataset manifest*, *label schemas* |
| Settings (bottom) | Configure the app | Appearance, Compute, Storage, Viewer, Keyboard, Privacy, *audit log*, About |

The rail grows from 4 + Settings to 5 + Settings, and **then stops growing**: the 10 incoming features add no top-level items. Monitor is promoted because it is a recurring job with its own alerts. Burying it under Benchmark (finding I) would keep growing a second product in the wrong place.

**Rail spec:** 64 px wide with an icon and an 11 px label under it, following Plane and Productboard. This fixes finding B. The active item keeps the existing accent bar. A warning dot appears on Monitor when an alert is open. The Alt+Shift+digit shortcuts stay, and the tooltip keeps showing the shortcut.

Proposed `Alt+Shift` mapping: 1 Home, 2 Review, 3 Evaluate, 4 Monitor, 5 Library, 0 Settings. Open question: keep 1 = Review for muscle memory? See §13, PR 7.

### 3.2 Review (Radiology and Pathology)

There is one destination, with a **Radiology / Pathology** switch in the top bar breadcrumb (`Review › Radiology ▾`). Both viewers get **the same four-step left panel**:

| Step tab | Radiology (today) | Pathology (today) |
|---|---|---|
| **Open** | Data: Local / Examples / IDC | Slide, Examples |
| **Run** | Model (run + load) | Model, Inference |
| **Segment** | Segment (SAM) | SAM, Tools (pan, measure, brush, eraser) |
| **Export** | Export | Export |

- Pathology's eight-section accordion becomes these four tabs. This fixes finding H. Slide info moves to the Details inspector.
- **Annotate** is not a fifth place. It is Review with the Segment step open and a label list chosen. The Home task card deep-links there (`#/review/radiology/segment?annotate=1`), following the OpenAI Platform Annotate layout: items on the left, image in the centre, labels on the right.
- **Run** stops being a second model library. It shows a **model picker that reads from Library** (search plus recent models) and an "Add a model…" item that opens the same Add model sheet as Library. The "Cached models" list is removed. This fixes finding G.
- **Segment (SAM)** shows one recommended model ("SAM 2.1 Tiny, 59 MB, fast") with a Download button. "Other SAM models (4)" is collapsed beneath it. "Choose model files" becomes a secondary link.

### 3.3 Evaluate

Today there are 7 method-named pages. They become **one list, one guided setup and one result page**.

```
Evaluate
├── Comparisons (list)                  #/evaluate
│     empty state → "Compare two models" + "Try with the example models"
├── New comparison (guided, 4 steps)    #/evaluate/new/<step>
│     1 What are you comparing?  segmentation · classification · detection ·
│                                agent work-ups · foundation encoders · readers vs AI
│     2 Cases       run on images (Batch) or import results (spreadsheet)
│     3 Models      pick from Library (2+), checks shown inline
│     4 Review and run
└── A comparison                         #/evaluate/<id>/<tab>
      Summary · Cases · Statistics · Subgroups · Report
```

- **Summary** comes first and gives a verdict in plain words, as in mockup 3. It also shows one table of plain-named measures with "higher is better" cues, the 3 cases where the models disagree most ("Open in viewer"), and next steps. Precedent: Tripadvisor, Semrush, Klaviyo.
- **Cases** is today's per-case table and disagreement stepper (Batch), with a right inspector for the selected case. Precedent: Braintrust experiment.
- **Statistics** holds everything the current Leaderboard page shows: the paired test, multiplicity, α, equivalence margin, the corrected resampled t-test, Wilcoxon, Bayesian, DeLong, McNemar, decision-aware scoring (S_v) and decision curves. The current code moves here almost unchanged, under expert-level disclosure (§5).
- **Subgroups** is today's Analysis (completeness, subgroups, concordance, failures).
- **Report** is today's Governance: the model card, "Freeze comparison" (lock definition and reference set) and the reproducibility bundle export.

"Score the current result" (single case) stays as a **Review › Export** action: "Score against a reference…". It opens a small sheet and saves the result to a one-case comparison. Single-case scoring is part of reviewing a study, not a benchmark.

The **leaderboard** survives as the list view when a comparison has 3 or more models. It has a rank column, one sorted metric with its direction, and a verdict chip per row (Best, Similar, Worse), following Uniswap and Searchable.

### 3.4 Monitor

```
Monitor                 #/monitor/<tab>
  Overview    status per model: OK · Watch · Alert; last 30 days at a glance
  Agreement   AI vs reader over time (today's Monitoring page)
  Inputs      input change (embedding drift), scanner and protocol mix
  Alerts      stop rules: list, create in a side sheet, history
  Subgroups   site, scanner, sex, age band
```

- Every chart gets a one-line plain description under its title, following LangChain.
- A segmented time range sits top right (30 days / 90 days / All), following Neon.
- Stop rules are created in a right-side sheet with example chips, following Braintrust's create-alert sheet.

### 3.5 Library

```
Library                 #/library/<tab>
  Models       one list: task models and foundation models (filter chips: All · Segmentation ·
               Classification · Encoders · Vision-language). Add model → sheet with automatic
               ONNX check. Selecting a model opens its card in the Details inspector.
  Datasets     case sets with their manifest (counts, fingerprints, labels, source)
  Label lists  label schemas used by Annotate and by datasets
```

"Foundation models" stops being a separate page. The foundation-model **runs** (embed this series, ask the VLM) become actions on the model's Details panel ("Try on the open series"). The foundation **benchmark** becomes an Evaluate comparison type.

### 3.6 Settings

- Add a **search field** at the top of the settings nav, following Shopify.
- Group the nav under small headings, following Attio and Replit:
  - **General:** Appearance, Keyboard.
  - **This computer:** Compute, Storage, Viewer tools.
  - **Privacy:** Network, Activity log, Crash reports.
  - **About.**
- Move the keyboard table to a "Keyboard shortcuts" dialog (also opened with `?`). Settings keeps a one-line row with a "Show shortcuts" button.
- The Hugging Face token row collapses to "Not set · Add token". The input appears on demand.

### 3.7 URLs and old links

The hash router in `src/lib/ui/workspace.ts` already supports aliases, so every old link keeps working:

| Old | New |
|---|---|
| `#/radiology` | `#/review/radiology/<last-used step>` (Open the first time) |
| `#/radiology/data` | `#/review/radiology/open` |
| `#/radiology/idc` | `#/review/radiology/open`, with Public archive (IDC) selected |
| `#/radiology/model` | `#/review/radiology/run` |
| `#/radiology/segment`, `#/radiology/export` | `#/review/radiology/segment`, `…/export` |
| `#/pathology` | `#/review/pathology/<last-used step>` (Open the first time) |
| `#/review` | the last-used viewer, on its last-used step |
| `#/benchmark`, `#/benchmark/score` | `#/evaluate` (list), or `#/evaluate/new` if there are no comparisons |
| `#/benchmark/import` | `#/evaluate/new/cases?source=import` |
| `#/benchmark/leaderboard`, `…/compare`, `…/stats` | the most recent comparison's `statistics` tab, else `#/evaluate` |
| `#/benchmark/tasks` (`roc`, `froc`, …) | `#/evaluate/new/type` |
| `#/benchmark/analysis` | most recent comparison's `subgroups` tab |
| `#/benchmark/monitoring`, `…/drift` | `#/monitor/agreement`, `#/monitor/inputs` |
| `#/benchmark/traces` | `#/evaluate/new/type?kind=traces` |
| `#/models`, `#/models/registry` | `#/library/models` |
| `#/models/foundation`, `#/foundation` | `#/library/models?kind=foundation` |
| `#/settings` | `#/settings/general` |

---

## 4. Task-first entry (Home)

See [mockup 1](mockups/home.png).

**Layout** (main column up to 1120 px, with a 320 px right column):

1. **"What do you want to do?"** above four task cards (2 × 2), each with an icon, a title, one sentence and a footnote saying where it leads:
   - **Compare two models** → Evaluate › New comparison (4 steps)
   - **Check a model over time** → Monitor (import exam records, or use the sample)
   - **Review a study** → Review › Open
   - **Annotate** → Review › Segment with a label list
   - Below the cards, one line of smaller links: Import results from a spreadsheet · Score an agent's work-up · Try a foundation model · Search the public archive (IDC).

   Precedent: Obvious, Productboard, Linear, Sana.
2. **Continue where you left off.** The last 3 items across workspaces, each with a one-line *result*, not just a name ("nnU-Net overlaps the reference better on 41 of 50 cases"). Precedent: Teachable, Luma recents.
3. **Get started checklist** (right column). Five steps with a progress bar. Done items are struck through, and the next item has a Start button. It can be hidden and comes back from the palette ("Show getting started"). Precedent: Plane, Uxcel, Langdock, Google Workspace. The steps use the bundled examples, so the whole tour runs offline:
   1. Open an example study
   2. Run a model on it
   3. Compare two models (example pair)
   4. Set up monitoring with the sample records
   5. Choose where models are saved
4. **Alert card** when Monitor has an open alert. Precedent: Vercel's "Action Required" card.
5. **The privacy line**, kept from the status bar promise.

**When Home shows:**

- On first run, Home is the landing view.
- Returning users land where they left off. Today's `readNav` behaviour is kept: the hash wins, then localStorage.
- The wordmark and `Alt+Shift+1` always go Home.

---

## 5. Progressive disclosure rules

Four levels. Every control in the app is assigned to exactly one.

| Level | What it holds | How it is shown | Example |
|---|---|---|---|
| **0. Answer** | The verdict, the 1–4 headline numbers, the one primary action | Always visible | "nnU-Net matches the reference better" + Dice/HD95/volume/time table |
| **1. Choice** | Inputs the user must make for this task | Visible in the current step only | Model A, Model B, Cases |
| **2. Options** | Settings with a sensible default | **Collapsed row with a one-line summary of the defaults** and a "Defaults" chip; it expands in place | "Options: Overlap (Dice) per label · boundary distance off (faster) · paired test with Holm correction" |
| **3. Expert** | Alternative tests, raw tables, diagnostics, export formats | Its own tab (Statistics) or an "Advanced" settings group | DeLong, McNemar, Bayesian, corrected resampled t-test, S_v, α, equivalence margin |

Precedent: Braintrust's collapsed "Advanced" row in the experiment form; Dialpad's "Hide advanced options" with the default written out; PlanetScale's separate "Advanced settings" card.

**Rules:**

1. **No configuration before data.** If a section's inputs have no data to act on, show its empty state (§8), not its form. This alone removes about 20 controls from the empty Leaderboard.
2. **Every Level 2 setting has a written default.** The collapsed summary states it, and a changed value shows a "Changed" chip in place of "Defaults", plus a "Reset" link.
3. **One prerequisite list, not many disabled buttons.** When a primary action is blocked, show a short checklist of what is missing, with a link per item ("✓ Open a series · ○ Run a model · ○ Set a reference"), and hide the secondary actions that depend on it. At most one disabled button per region. Precedent: the checklist pattern from Plane and Google Workspace, applied locally.
4. **Optional groups collapse to a header with "+"**. This covers Notes, Tags and Subgroup filters. Precedent: the Framer, Rive and Jitter inspectors.
5. **Disclosure state is remembered** per section and profile, using the same storage as `tamias.nav.v1`.
6. **No global "expert mode" switch.** It hides features from people who need one of them and doubles the support surface. Disclosure is per section; a palette command, "Show all statistics", opens Level 3 directly.
7. **Secondary numbers are Level 3.** For one case IoU is a monotonic function of Dice, but mean IoU and mean Dice over cases can rank models differently, so IoU is not redundant. Show Dice first; IoU goes last in tables, and in the Statistics tab and exports.

**Defaults** (all already in the code; they move from visible to summarised):

| Setting | Default | Level |
|---|---|---|
| Paired comparison metric | Dice (per label, macro mean when there are several labels) | 2 |
| Comparisons | All pairs when ≤ 3 models; each vs the best otherwise | 2 |
| Multiplicity correction | Holm | 2 |
| α | 0.05 | 3 |
| Equivalence margin | Off | 3 |
| Surface distances (HD95, ASSD) | On for one case; off for a batch, with an "(adds ~2× time)" note | 2 |
| Decision-aware scoring (S_v), threshold weighting, SD | Shown only when the comparison is classification; "around clinical thresholds 0.1, 0.3, SD 0.03" | 3 |
| McNemar threshold | 0.5 | 3 |
| Detection match | IoU ≥ 0.30 | 2 |
| Foundation benchmark k (kNN), probe folds | 5, 5 | 3 |
| Monitor time window | Monthly | 2 |
| SAM model | SAM 2.1 Tiny | 2 |

---

## 6. Command palette

See [mockup 4](mockups/command-palette.png).

- **Open with** Ctrl K or ⌘ K, or the search field in the centre of the top bar. Today the bar's centre holds the study name, which moves into the breadcrumb.
- **Also works inside the OHIF iframe.** Reuse the frame-listener logic already in `useNav.ts`.

**Result groups, in this order** (precedent: incident.io, n8n, Luma):

1. **Tasks**: verbs phrased as outcomes, each with a one-line description. Examples: "Compare two models", "Compare two classifiers' AUROC (DeLong)", "Import results from a spreadsheet", "Open an example study", "Download a SAM model", "Freeze this comparison", "Export a reproducibility bundle". Precedent: Searchable, Sana.
2. **Recent**: studies, comparisons, monitored models.
3. **Go to**: every page and tab (Monitor › Inputs, Evaluate › comparison › Statistics…).
4. **Models and datasets**: Library items by name.
5. **Settings**: individual settings ("Hugging Face token", "Theme", "Model download folder"), which jump to and highlight the row. Precedent: Braintrust.
6. **Help**: glossary terms (§9) and docs pages ("What is HD95?").

**Behaviour:**

- Fuzzy match on title, synonyms and the alias table in `workspace.ts` ("roc" finds classification; "drift" finds Monitor › Inputs).
- The selected row shows ↵. Others show their destination on the right.
- The footer shows ↑ ↓ move · ↵ open · Tab filter · Esc close (incident.io). Commands with shortcuts show them (Superhuman).
- Empty query shows Recent plus the four Home tasks.
- `?` opens the keyboard shortcut dialog.
- **One registry** feeds both the palette and Home: `src/lib/ui/commands.ts`, entries of `{ id, title, description, group, keywords, run(nav) }`. The rail, Home and palette must not drift apart.

---

## 7. Panel and inspector conventions

Every workspace uses the same anatomy. This fixes finding H.

```
┌ top bar 40: wordmark · breadcrumb · search (Ctrl K) · theme · profile ┐
│ rail 64 │ left panel 280–420 │  centre: the object  │ Details 320 (opt) │
│         │ "what to do"       │  viewer/table/chart  │ "what is selected"│
└ status bar 24 ─────────────────────────────────────────────────────────┘
```

### 7.1 Left panel ("what to do")

- Steps or navigation only: Review's Open/Run/Segment/Export, the steps of a guided setup, the nav of Settings.
- Resizable in Review (existing `LeftPanel`); fixed elsewhere.
- **One primary button per panel**, pinned to the bottom in guided setups, as in the OpenAI Platform evaluation flow.

### 7.2 Details inspector ("what is selected")

- **Always titled "Details"**, never "Inspector" or "Model card".
- Opens when something is selected (a case, a model, a mask) and collapses when nothing is.
- Never shows an empty 320 px column ("Select a model to see its card"). When nothing is selected it is closed, and the toggle stays in the top bar.

**Fixed group order:**

| Group | Holds | Default |
|---|---|---|
| Summary | Name, status, the one key number | Open |
| Properties | Key–value rows (existing `KeyValue`) | Open |
| Checks | ONNX check, manifest match, completeness; collapsed to a chip ("All passed" or "2 warnings") | Collapsed |
| History | Audit events for this object | Collapsed |
| Notes | Optional; a header with "+" until used | Collapsed |

- Actions go at the bottom of a group, full-width and secondary ("Freeze comparison").
- Precedent: Braintrust's 3-pane experiment; Rive, Framer and Jitter inspectors; Luma's info toggle.

### 7.3 Centre

- The viewer, table or chart. Nothing else.
- Tool settings appear only for the active tool, as a popover under the floating tool bar, following Magnific. Pathology's tool grid (Pan, Measure, Brush, Eraser) becomes a floating bar over the slide.

### 7.4 Sheets and dialogs

- Create and edit flows that are not the page's main job use a **right-side sheet**, 480 px, with Cancel/Save in the footer. Examples: Add model, Score against a reference, Create stop rule, Add label list. Precedent: Braintrust create alert, incident.io run details.
- Dialogs are only for confirmation and short explainers ("How we decided", following Contra's "How it works").

---

## 8. Empty states and next-step guidance

### 8.1 Empty-state recipe

This extends the existing `EmptyState` (title, sentence, up to two actions):

1. **Title says what will be here**: "Your comparisons will appear here", following OpenAI Platform.
2. **One sentence on what to do.**
3. **Primary action:** the real task.
4. **Secondary action: "Try with example data".** Every empty state that needs files must offer the bundled sample. Precedent: Steep's "Try demo data", Webflow's "Create sample items".
5. **Tertiary link: "Download a template".** File imports never name an internal format (`tamias.monitor.v1`) or a repo path as the instruction; the template carries the format.
6. **No forms in an empty state.** The form appears after the user picks the primary action.

| Screen | Title | Primary | Try with example |
|---|---|---|---|
| Evaluate (no comparisons) | Your comparisons will appear here | Compare two models | Use the two example models |
| Comparison › Statistics (1 model) | Add a second model to test the difference | Add a model | n/a |
| Monitor | Track a model after it goes live | Import exam records | Use the sample records (`examples/monitoring/sample.ndjson`) |
| Monitor › Alerts | No stop rules yet | Create a stop rule | Add the suggested rule ("agreement below 0.85 for 2 weeks") |
| Evaluate › agent work-ups | Score an agent's step-by-step work-up | Import trace files | Use the PE work-up example |
| Library › Models | No models yet | Add model | Download the example models |
| Library › Datasets | No datasets yet | Add a folder of cases | Use the example liver set |
| Review › Export | Nothing to export yet | Run a model (link to Run) | n/a |
| Review (viewer) | No series open | Choose files | Open an example, plus Search IDC (keep as is) |

### 8.2 Next-step guidance

After each finished task, show **"Next steps"**: at most 3 rows, each a link or a Start button. Precedent: Replit "Suggested next tasks", Braintrust overview suggestions. The chain:

| Just finished | Next steps offered |
|---|---|
| Opened a study | Run a model · Segment with SAM |
| Ran a model | Review the mask · Export · Compare with another model |
| Comparison finished | Check subgroups · Freeze the comparison · Start monitoring the winner |
| Monitoring imported | Create a stop rule · Review input changes |
| Alert fired | Open the cases behind it · Compare with last month |

- Toasts for background work carry one action. The existing "Model run finished. Review and export it in Radiology" toast gains a "Review" button.
- **Long work announces its duration up front**, for example "About 6 minutes on WebGPU for 50 cases × 2 models" in mockup 2. It runs in the background with status-bar progress (existing `progress` store).

---

## 9. Naming and jargon rules

### 9.1 Rules

1. **Plain word first, technical name once in parentheses:** "Overlap with reference (Dice)", "Boundary error (HD95, mm)". The parenthesis is what experts scan for, so keep it.
2. **Every metric states direction and unit:** "Higher is better", "Lower is better", "Closer to 0 is better"; "mm", "mL", "s". Put this in the table header's second line or the row's caption.
3. **Lead with a sentence, then the number.** Results start with a verdict sentence, and statistical output is translated:

   | Instead of | Say |
   |---|---|
   | "p = 0.003, Holm" | "very unlikely to be chance", with the test and p in the "How we decided" line |
   | "95% CI [0.02, 0.06]" | "likely between 0.02 and 0.06" |
   | "not significant" | "no clear difference" |

   Verdict chips: **Clear difference · No clear difference · Equivalent within margin · Too few cases**. Precedent: Klaviyo "Win probability", Searchable chips.
4. **Verbs on buttons, nouns on pages:** "Compare two models" (button), "Comparisons" (page).
5. **No internal names in the UI**: format IDs, file paths in the repo, store names (OPFS), opset numbers. These go in Details › Checks or the docs.
6. **Explain on hover or focus, not in paragraphs.** A `<Term>` component renders a dotted underline. Its popover holds: what it is (one line), the direction and range, when to use it, and a docs link. Every term comes from one glossary file, `src/lib/ui/glossary.ts`, shared with the palette's Help group.
7. **Helper text is at most one line** (aim for about 90 characters; the copy lint in `tests/copy.test.ts` enforces at most 120). Longer goes behind "Learn more" (popover or docs).

### 9.2 Renames

| Today | New label | Inline explanation (`<Term>` popover) |
|---|---|---|
| Benchmark (workspace) | **Evaluate** | |
| Models (workspace) | **Library** | |
| Radiology / Pathology (workspaces) | **Review** › Radiology / Pathology | |
| Data / Model tabs | **Open / Run** | |
| Inspector, Model card (panel) | **Details** | |
| Score cases | Score against a reference (Review › Export) / Compare two models (Evaluate) | |
| Import results | Import results from a spreadsheet | |
| Leaderboard | Ranking (≥ 3 models) / Summary | |
| Paired model comparison | Is the difference real? | Compares the two models on the same cases, case by case. |
| Statistical comparison / AUROC comparison | Statistics › More tests | |
| Classification and detection | Comparison types: Classification, Detection | |
| Analysis and governance | Subgroups; Report | |
| Benchmark definition: Lock definition | Freeze comparison | Saves models, cases and settings so anyone can reproduce the result. |
| Reference set: Lock reference set | (part of Freeze comparison) | |
| Monitoring (page) | **Monitor › Agreement** | |
| Agent traces | Agent work-ups | Scores each step of a diagnostic agent's reasoning. |
| Foundation models | Encoders and vision-language models (filter in Library) | Models that turn images into features (encoders) or answer questions about them (VLMs). |
| IDC archive | Public archive (IDC) | NCI Imaging Data Commons: public cancer imaging, streamed, nothing uploaded. |
| OPFS:/sam/ (browser private storage) | Browser storage | |
| Dice | Overlap with reference (Dice) | 0–1, higher is better. 1 = masks match exactly. |
| IoU | (last column; Statistics tab) Overlap, strict (IoU) | 0–1, higher is better. Shared area divided by combined area. Always lower than Dice for the same case; usually tells the same story. |
| HD95 | Boundary error (HD95, mm) | Lower is better. 95% of the edge lies within this distance of the reference edge. |
| ASSD | Average boundary error (ASSD, mm) | Lower is better. Mean distance between the two edges. |
| Volume diff. | Volume error (mL) | Model minus reference. Closer to 0 is better. |
| AUROC | Ranking quality (AUROC) | 0.5 = chance, 1 = perfect. How well scores separate positive from negative cases. |
| DeLong test | Compare AUROC (DeLong) | Tests whether two AUROCs on the same cases differ. |
| McNemar | Compare accuracy at a threshold (McNemar) | |
| Decision-aware scoring, S_v | Decision cost (S_v) | Lower is better. Which model's probabilities lead to better decisions near your thresholds. |
| Decision curve | Net benefit (decision curve) | Benefit of acting on the model vs treating all or none. |
| FROC | Detection: sensitivity vs false positives (FROC) | |
| Holm | Correction for several comparisons (Holm) | |
| α | Significance level (α) | |
| Drift / embedding drift | Input change | How different recent images look to the model compared with its reference period. |
| Concordance | Agreement with readers | |
| Stop rule | Stop rule (keep) | A condition that pauses trust in a model, for example agreement below 0.85 for 2 weeks. |
| kNN k, Probe folds | (Options) Neighbours (k), Cross-validation folds | |
| JEPA world model | World model (JEPA) | Predicts how a scan changes over a clip. |
| Opset | (Details › Checks only) | |

---

## 10. Density rules

TAMIAS has two densities. The rules depend on which one a screen is.

| | **Tool density** (Review: viewer and its panels) | **Page density** (Home, Evaluate, Monitor, Library, Settings) |
|---|---|---|
| Body text | 13 / 20; captions 11 / 16 | 13 / 20; page title 18 / 24 (Home hero 22 / 28) |
| Control height | 24 px (`Button size=sm`) | 28 px, or 32 px for selects and inputs |
| Table rows | 28 px | 32 px |
| Panel width | Left 280–420 (resizable), Details 320 | Content max 1200 px; guided setup 440 px left plus preview |
| Gaps | 8 / 12 px | 12 / 16 / 24 px |

**Rules for both:**

1. **One primary button per region**, at most two secondary. Anything else goes in a "…" overflow menu.
2. **Control budget:** at most 12 controls beyond the shell in an empty state; at most 20 when the screen has data. Over budget means something belongs at Level 2 or 3. Today the Leaderboard has 34 (about 24 beyond the shell).
3. **No card inside a card.** A page uses sections with dividers. Cards are for independent objects (a task, a comparison, a KPI). This removes the nested "Statistical comparison" duplication.
4. **Two columns only when the columns are independent.** Reference and Score side by side looks parallel but is sequential, so it becomes steps.
5. **Numbers:** right-aligned, tabular, the unit in the header, the winner marked with a dot or weight. Colour is never the only cue.
6. **Helper text:** one line (§9, rule 7). No JSON or CSV schemas in descriptions; use "Download a template".
7. **Status bar:** keep it, but CPU threads move into the backend item's tooltip ("WebGPU · 4 CPU threads"). Fewer items means the job progress item stands out.

---

## 11. Where every current screen goes

| Current place (component) | New place | Change |
|---|---|---|
| Top bar: wordmark, workspace title (`TopBar`) | Top bar: wordmark (→ Home) + breadcrumb | The title becomes a breadcrumb |
| Top bar: study context, Open as CT/MR (`StudyContext`) | Breadcrumb in Review (`Review › Radiology › LIDC-0012 ▾`); Open-as in its menu | Frees the centre for search |
| Top bar: inspector toggle | Top bar: Details toggle (Review, Evaluate, Library) | Rename |
| Top bar: theme toggle (`ThemeToggle`) | Kept; also in Settings and the palette | |
| Top bar: profile picker (`WorkspacePicker`) | Kept | |
| Rail (`Rail`): Radiology, Pathology, Benchmark, Models, Settings | Rail with labels: Home, Review, Evaluate, Monitor, Library, Settings | §3.1 |
| Status bar (`StatusBar`) | Kept; threads go into a tooltip | §10 rule 7 |
| Storage notice (`StorageNotice`) | Kept | |
| Radiology › Data › Local (`LocalFilePicker`) | Review › Radiology › **Open** (Local) | |
| Radiology › Data › Examples (`ExamplesPanel`) | Review › Open (Examples); description cut to 1 line + "Learn more" | |
| Radiology › Data › IDC archive (`IdcBrowser`) | Review › Open (Public archive (IDC)); date and description fields under "More filters" | Level 2 |
| Radiology › Model: run (`InferencePanel`) | Review › **Run** | |
| Radiology › Model: load and cached (`ModelPicker`) | Review › Run model picker (reads Library); "Add a model…" opens the Library sheet | Merged into one library |
| Radiology › Segment (`SamPanel`) | Review › Segment; one recommended model, others collapsed | |
| Radiology › Export (`ExportPanel`) | Review › Export, plus "Score against a reference…" sheet | |
| Radiology inspector (`RadiologyInspector`) | Review › Details (Series, Model, Last run) | Rename only |
| Viewer (`OhifViewer`, `OhifAiModelSection`) | Review centre (unchanged) | |
| Pathology › Slide, Examples (`PathologySlidePicker`, `PathologyExamplesPanel`) | Review › Pathology › Open | Accordion → step tabs |
| Pathology › Model, Inference (`PathologyModelPicker`, `PathologyInferencePanel`) | Review › Pathology › Run | |
| Pathology › SAM, Tools (`PathologySamPanel`, `PathologyTools`) | Review › Pathology › Segment; tools as a floating bar | |
| Pathology › Export (`PathologyExportPanel`) | Review › Pathology › Export | |
| Pathology › Slide info, display window (`DisplayWindowControls`) | Review › Details (slide info); display window in the viewer's floating bar | |
| Benchmark › How to benchmark (`BenchmarkGuide`) | Removed; replaced by the guided setup and Home checklist | |
| Benchmark › Score cases › Reference + Score the current result | Review › Export › "Score against a reference…" (sheet) | Single-case scoring belongs to review |
| Benchmark › Score cases › Batch (`BenchmarkBatchPanel`) | Evaluate › New comparison (Cases: "Run on images") and comparison › **Cases** | |
| Benchmark › Import results (`BenchmarkResultsImportPanel`) | Evaluate › New comparison (Cases: "Import results from a spreadsheet") | |
| Benchmark › Leaderboard › Segmentation runs table | Comparison › Summary (2 models) / Ranking (≥ 3) | |
| Benchmark › Leaderboard › Paired model comparison (`ModelComparePanel`) | Comparison › Summary verdict (Level 0) + Statistics (Level 2–3) | |
| Benchmark › Leaderboard › Decision-aware scoring | Comparison (classification) › Statistics › Decision cost | Level 3 |
| Benchmark › Leaderboard › Statistical comparison (`BenchmarkStatsPanel`) | Comparison › Statistics › More tests | Level 3 |
| Benchmark › Leaderboard › AUROC comparison (`BenchmarkRocComparePanel`) | Comparison (classification) › Summary + Statistics | |
| Benchmark › Classification (`BenchmarkClassifyPanel`) | Evaluate › New comparison › type Classification | |
| Benchmark › Detection (`BenchmarkDetectionPanel`) | Evaluate › New comparison › type Detection; IoU match in Options | |
| Benchmark › Analysis (`BenchmarkAnalysisPanel`) | Comparison › **Subgroups** (completeness, subgroups, agreement, failures, case review) | |
| Benchmark › Governance (`BenchmarkGovernancePanel`) | Comparison › **Report** (model card, Freeze comparison) + Details actions | |
| Benchmark › Monitoring (`MonitoringPanel`) | **Monitor** › Agreement (+ Overview, Subgroups) | Promoted |
| Benchmark › Agent traces (`TraceEvalPanel`) | Evaluate › New comparison › type Agent work-ups | |
| Models › Task models (`ModelRegistry`) | **Library › Models** | |
| Models › Model card inspector (`ModelCardDetails`) | Library › Details (opens on selection only) | |
| Models › Foundation › Models and runs (`FoundationPanel`) | Library › Models (filter: encoders, VLMs) + Details › "Try on the open series" | |
| Models › Foundation › Benchmark (`FoundationBenchmarkPanel`) | Evaluate › New comparison › type Foundation encoders / VLM questions / World models | |
| Settings › Appearance | Settings › General › Appearance | |
| Settings › Compute | Settings › This computer › Compute | |
| Settings › Storage (folder, files, HF token) | Settings › This computer › Storage; token row collapsed | |
| Settings › Viewer (OHIF AI tools) | Settings › This computer › Viewer tools (also linked from Review › Segment) | |
| Settings › Keyboard | Settings › General › Keyboard (one row) + `?` shortcut dialog | |
| Settings › Privacy and audit | Settings › Privacy › Network, **Activity log** (full page), Crash reports | |
| Settings › About and updates (`AboutPanel`, `UpdatePrompt`) | Settings › About | |

---

## 12. Where the incoming features go

None of them adds a rail item.

| Feature | Place | Pattern and evidence |
|---|---|---|
| **Audit log** | Settings › Privacy › **Activity log** (full list, grouped by day, filter chips: All, Model runs, Exports, Errors, plus a date range; Export). Also each object's Details › History. Palette: "Show activity". | Square (grouped by day), Klaviyo (filter chips, Download report), Google Ads (category chips). Avoid Air's export-only log. |
| **Stop rules** | Monitor › **Alerts**: rule list, "Create stop rule" side sheet with example chips, history of firings. A warning dot on the rail and a card on Home when one fires. | Braintrust create-alert sheet; Vercel "Action Required" card |
| **Embedding drift** | Monitor › **Inputs** ("Input change"), with a one-line chart description and the reference period stated. | LangChain chart descriptions; Neon time range |
| **Report labels** | Library › Datasets: a dataset's reference can come from "Labels from reports". Monitor › Agreement uses it as the reader read, with the existing caveat ("Agreement with a report-derived read is not clinical accuracy") shown as a Term popover, not a paragraph. | §9 rule 6 |
| **Model registry** | Library › Models: the single list. Versions are shown in Details › Properties; "All versions" goes in History. | Snowflake Models list (name, versions, type, created) |
| **ONNX validator** | Runs automatically in the Add model sheet (step "Check", plain results: "Inputs, outputs and labels look right"). Full report in Details › Checks. Palette: "Check an ONNX file". | Inline "Checked" line in mockup 2; Framer and Rive collapsed groups |
| **Dataset manifest** | Library › **Datasets**: each dataset shows its manifest (cases, fingerprints, labels, source). Chosen in step 2 of New comparison. | OpenAI Platform "Import test data" step with a live preview |
| **Reproducibility bundle** | Comparison › Export menu and Details › "Freeze comparison". The bundle is the frozen comparison's export. | Mockup 3 inspector |
| **Reader studies** (possible) | Evaluate › New comparison › type **Readers vs AI**: the same 4 steps and the same Summary/Cases/Statistics layout. Reading sessions run in Review with a "Reader session" bar. | One comparison model for every kind of evaluation |
| **Label schemas** (possible) | Library › **Label lists**: small coloured list (name, colour, order, add, remove). Picked in Review › Segment (Annotate) and in datasets. | Figma annotation categories |

---

## 13. Phased implementation plan

The plan rules:

- Each PR is small and independently shippable, with no dead UI in between.
- Phase 0 is **additive**: new primitives and copy, so it does not collide with the engineers currently changing `src/components`.
- IA moves come later, behind the alias table, so URLs and e2e tests keep passing.

### Phase 0: copy and primitives (low risk, high relief)

| PR | Scope | Files (expected) | Done when |
|---|---|---|---|
| **1. Glossary + `<Term>`** | `src/lib/ui/glossary.ts` (terms from §9.2) and `ui/Term.tsx` (dotted underline, popover, keyboard accessible). Apply to metric headers in `ScoreTable`, `ModelComparePanel` and the stats panels. | new 2 files; header cells only | Every acronym on Evaluate pages has a Term; unit test checks every glossary entry has direction and definition |
| **2. `<Prerequisites>`** | Checklist primitive. Replace the disabled-button walls in Score cases, Governance, Batch and Foundation benchmark. | `ui/Prerequisites.tsx`; 4 call sites | Score cases has at most 1 disabled control |
| **3. `<OptionsSummary>`** | Collapsed Level 2 row with a defaults summary, a "Changed" chip and Reset. Wrap the paired-comparison, decision-aware, AUROC and detection settings. Remember open state. | `ui/OptionsSummary.tsx`; 4 call sites | Empty Leaderboard drops from 34 to about 16 controls |
| **4. Empty states with "Try with example data"** | Extend `EmptyState` with `example` and `template` actions; apply to Monitoring, Traces, Classification, Detection, Foundation benchmark, Analysis, Leaderboard. Remove repo paths and format names from copy. | `ui/EmptyState.tsx`; 7 call sites | No empty state shows a form; each file import has a template link |
| **5. Copy pass** | The renames in §9.2 that need no IA change: Details, Public archive (IDC), Freeze, helper text at most 1 line, IoU moved to the end of tables. | Strings only | Lint-style test: no helper text over 120 characters |

### Phase 1: findability

| PR | Scope | Done when |
|---|---|---|
| **6. Command palette** | `src/lib/ui/commands.ts` registry; `shell/CommandPalette.tsx`; Ctrl K / ⌘ K, including inside OHIF (reuse `useNav` frame listener); groups per §6; settings rows get anchor ids. | e2e: Ctrl K → "drift" → Enter lands on Monitoring; works with focus in the viewer |
| **7. Labelled rail + Home** | Rail 64 px with labels; new `home` view in `workspace.ts` (`WORKSPACES` + default for first run); `Home.tsx` with task cards, recents, checklist and alert card, all reading the command registry. Decide the Alt+Shift mapping (§3.1). | First run lands on Home; returning users land where they left off; `navigation.spec.ts` updated |

### Phase 2: information architecture

| PR | Scope | Done when |
|---|---|---|
| **8. Monitor out of Benchmark** | New `monitor` workspace (Overview, Agreement, Subgroups) wrapping `MonitoringPanel`; alias `#/benchmark/monitoring`. | Old links redirect; Monitor rail item live |
| **9. Rename Benchmark → Evaluate, Models → Library** | View ids, titles, aliases; no layout change yet. | All old hashes resolve (unit test over the §3.7 table) |
| **10. Evaluate: comparisons list + guided setup** | `EvaluateList`, `NewComparison` (4 steps, pinned footer, live preview), wrapping the existing Batch, Import, Classify, Detection and Trace panels as step content. | e2e: Compare two models with the examples, end to end, in 4 steps |
| **11. Comparison page** | Summary (verdict sentence generator in `lib/benchmark/verdict.ts`, unit-tested), Cases, Statistics (existing panels moved), Subgroups (Analysis), Report (Governance); Details inspector. | Verdict copy covers the four chip states; Statistics shows everything Leaderboard did |
| **12. Review: unify Radiology and Pathology** | `review` view with a Radiology/Pathology switch; Pathology accordion → Open/Run/Segment/Export; pathology tools as a floating bar; "Score against a reference" sheet in Export. | Same left-panel anatomy in both viewers |
| **13. Library** | One Models list with kind filters; Add model sheet with ONNX check; Run picker reads Library; remove "Cached models"; foundation runs move to Details. | One place to add a model; Review › Run lists Library models |
| **14. Settings** | Search, grouped nav, keyboard dialog, collapsed token row, Activity log page. | Settings fits in 1 screen per group; palette finds every setting |

### Phase 3: incoming features slot in

| PR | Scope |
|---|---|
| 15 | Monitor › Alerts (stop rules) with sheet and Home alert card |
| 16 | Monitor › Inputs (embedding drift) |
| 17 | Library › Datasets (manifest) + New comparison step 2 uses it |
| 18 | Report › reproducibility bundle export on frozen comparisons |
| 19 | Library › Label lists + Annotate entry |
| 20 | Evaluate type Readers vs AI (if reader studies go ahead) |

**Measures** (re-run `scripts` from this audit after each phase):

- Controls beyond the shell in each empty state: at most 12.
- Places to add a model: 6 → 1.
- Rail items: 5 + Settings, unchanged by Phase 3.
- First-run time to a finished example comparison: under 3 minutes.
- Unexplained acronyms on first sight: 0.

---

## 14. Top 10 changes ranked by impact on overwhelm

| # | Change | Fixes | Evidence |
|---|---|---|---|
| 1 | **Evaluate becomes one list + "Compare two models" guided setup + a result page whose Summary leads with a plain verdict.** The 7 method-named Benchmark pages disappear into types and tabs. | C, D, F | OpenAI Platform evaluation flow; Braintrust experiment; Tripadvisor; Klaviyo |
| 2 | **No configuration before data; defaults summarised in one collapsed "Options" row; expert statistics in their own tab.** | D | Braintrust "Advanced"; Dialpad; PlanetScale |
| 3 | **Home: "What do you want to do?"** with 4 task cards, Continue where you left off, and a 5-step example-driven checklist. | A | Obvious, Productboard, Linear, Dash; Plane, Uxcel, Langdock checklists |
| 4 | **Plain-language names, units and direction on every metric; a `<Term>` popover glossary; IoU kept, but last.** | F, J | Tripadvisor, Searchable chips, Semrush, Contra explainer |
| 5 | **One prerequisite checklist instead of walls of disabled buttons.** | E | Plane and Google Workspace checklists (local form) |
| 6 | **Labelled rail by job: Home, Review, Evaluate, Monitor, Library.** Monitor promoted; the 10 incoming features add no top-level items. | B, I | Plane and Productboard labelled rails; LangChain Monitoring/Alerts |
| 7 | **One model library**, with automatic ONNX check on add; Review › Run picks from it; SAM shows one recommended model. Six entry points become one. | G | Snowflake Models list; Framer/Rive inspector groups |
| 8 | **Command palette (Ctrl K)** covering tasks, recents, pages, individual settings and glossary help, working inside the viewer. | A, B, C | incident.io, n8n, Braintrust, Luma, Searchable, Superhuman |
| 9 | **Empty states offer "Try with example data" and templates, never forms, repo paths or format names.** | J, A | Steep, Webflow, Mixpanel, OpenAI Platform, Snowflake |
| 10 | **One workspace anatomy:** left = steps, centre = object, right = Details (opens on selection, never empty); Pathology's accordion becomes the same 4 step tabs as Radiology; Settings gets search. | H | Braintrust 3-pane; Rive, Framer, Jitter; Shopify settings search |

---

## 15. Mockups

These are built with the app's own tokens, copied from `src/index.css`, and its lucide icons. Open the HTML from a checkout: the font loads from `node_modules/@fontsource-variable/inter`. Data shown is illustrative.

| # | Screen | HTML | Screenshot |
|---|---|---|---|
| 1 | Home: task-first entry, recents, checklist, alert | [home.html](mockups/home.html) | ![Home](mockups/home.png) |
| 2 | Compare two models, step 3 of 4 (guided setup with live preview, Options collapsed) | [compare-setup.html](mockups/compare-setup.html) | ![Setup](mockups/compare-setup.png) |
| 3 | Comparison result: verdict first, plain measures, Details inspector | [compare-results.html](mockups/compare-results.html) | ![Result](mockups/compare-results.png) |
| 4 | Command palette over Review | [command-palette.html](mockups/command-palette.html) | ![Palette](mockups/command-palette.png) |

**Before** (same viewport) for comparison:

- [Benchmark › Leaderboard, full height](screenshots/before/benchmark-leaderboard-full.png)
- [Benchmark › Score cases](screenshots/before/benchmark-score.png)
- [Radiology › Data](screenshots/before/radiology-data-local.png)
- [Pathology](screenshots/before/pathology.png)
- [Models › Foundation](screenshots/before/models-foundation.png)
- [Settings, full height](screenshots/before/settings-full.png)
- All others are in [`screenshots/before/`](screenshots/before/).
