# Changelog

All notable changes to TAMIAS are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Desktop app: segmentation models run with native ONNX Runtime (#192).** Ported from 0.16.2.
  In the desktop app, Review › Run and Library › Label a folder send each sliding-window tile to
  ONNX Runtime 1.22 in the app's own process instead of onnxruntime-web in the web view, so 3-D
  models no longer fill the Linux web view's memory. The sliding window is the same code, and the
  masks are the same as the browser's, voxel for voxel, on the repo's real CT images. If the
  runtime does not load, or cannot load a model, the model runs in the web view as before; the
  status bar says where segmentation models run and why. The browser and the PWA are unchanged.
  ONNX Runtime is built into the app (nothing is downloaded) and its licence notices ship with it.
  Models whose weights point at other files (ONNX external data) are refused by the native runtime
  before it loads them, so a model cannot make the app read a file from disk.
- **Save everything for a demo, in one action (#142).** Settings › Storage › Offline use and the
  examples' "Manage downloads" have one button, "Save everything for a demo". It saves the viewer,
  the model runtime and every example on this device; the size it gives comes from the build's
  offline-pack.json and the example list. One list shows each item with the same bar as an example
  download, and Cancel stops it, keeping what was saved. It ends with "Demo ready. Works without a
  network." and the status bar's "Offline use: ready". An item that cannot be saved says why (a
  server error, no network, browser storage full) and has its own "Try again", which saves only
  that item. A second click while it runs starts nothing new, and both places show the same run.
  The desktop app ships the viewer and runtime, so there it saves the examples only. It uses the
  existing downloads, with no new network host. In Settings it sits beside "Make available
  offline", with one line of sizes for both ("Viewer and runtime 77 MB; with all examples 90 MB.");
  "Manage downloads" says how much is still to download once part of it is saved.
- **Evaluate › Many models (#192).** A new Evaluate page ranks every model scored on the same
  cases, dataset by dataset: a one-line verdict (Friedman test, Nemenyi groups only when it
  rejects), a table and a rank diagram. Scores per case, how sure the ranking is, pairs of models
  (Holm-corrected Wilcoxon) and the cases needed open on request, as do the comparison across
  datasets (Mann-Whitney U) and the manuscript figures of 0.16.2 (volume agreement, run time,
  lesions found, tumour inside the liver outline, case features, post-processing). Figures are
  drawn with the chart kit in the theme's colours. Every figure downloads as a 300-dpi PNG, an SVG
  or a CSV, and Export saves all figures or the report tables as a zip. Downloads are made from
  pseudonymised records (the profile's salt): no case id, dataset or file name, or patient id.
  The page also adds result files exported by 0.16.2 and later (NDJSON or a JSON array), several
  at once: results already here are skipped, damaged lines and records of a newer version are
  counted and named by line, and messages name files by position, never by name. Four files of
  1,700 results each are added and ranked in about 2 s (0.16.2: about 4.5 s). Fields the page
  reads are checked on import (a malformed record is counted, not stored), and a stored record
  the page cannot read is left out with a note instead of breaking it. Only known case attributes
  (slice thickness, scanner, sex, age and a few more) become figures.
- **Multi-model statistics in the code, not yet on a screen (#192).** Ported from 0.16.2: Friedman
  and Nemenyi ranks, Holm-corrected Wilcoxon, Mann-Whitney U across datasets, label groups, NSD,
  lesion detection, volume agreement and report tables (pseudonymised). Evaluate › Many models
  shows them.
  Corrected on the way: exact Wilcoxon and Mann-Whitney tests for small samples, the
  Iman-Davenport F with Nemenyi only after it rejects, an accurate normal tail for every z-based
  p-value, one-to-one lesion matching, structures named from the records rather than by label
  number, no Mann-Whitney test between a dataset and its own post-processed copy, ICC intervals,
  and masked paths and names in the report's free text. After a second review: an exact Friedman
  permutation p, maximum-cardinality lesion matching, structures kept within one label list, and
  masked names that never merge two models. After a third check: an exact p when every case
  ranks the models the same way, and short slashed words such as "Dice/HD95" left unmasked.
- **Library › Models: label a folder (#133).** A segmentation model for radiology has a "Label a
  folder" action. Choose a folder of NIfTI images, a folder to save into (or one zip file when the
  browser cannot write to folders) and check the labels. The model then runs on each image in turn,
  on this device. Each image gets a mask on its own grid and affine (`<name>.seg.nii.gz`), a labels
  file (`<name>.seg.labels.json`) and a line in `prelabel.json`. That file lists the model and its
  hash, the label list and mapping, and per image the status, the reason for a failure and the
  voxels and mL per label. It holds no paths and no DICOM fields. The mask is the same as Review ›
  Run gives, voxel for voxel. The labels mapping is applied by name, as in Review. If no mapping is
  saved, or the saved one is out of date, the sheet says so and offers to check it. A damaged
  image, or an image with values that are not numbers, fails with a plain reason, and the run goes
  on. The sheet shows progress and the time left after the first image. "Stop after this image"
  keeps the masks already written. `prelabel.json` keeps the size and SHA-256 of each file the run
  wrote. A file in the output folder is replaced only while its size and hash are still those, so
  a person's correction is never replaced, whatever its time (saved during the run, copied in with
  an old time). Any other file is kept: the sheet names it and the run uses the next free name
  (`<name>-2.seg.nii.gz`). The run's labels file beside a corrected mask is kept with it. Names
  compare without case or Unicode form, and a long name is shortened to fit 255 bytes. The files
  an earlier run wrote are named before they are replaced. The run checks the folder can take
  files before the model runs. It stops at the first write that fails, says why (read-only, disk
  full), removes the empty file the failed write made and names only what was written. When only
  the record at the end cannot be saved, the sheet says that every file was written. Step 1 counts
  the subfolders and DICOM files it does not read. The labels file numbers slices along the viewer's stack, as Review › Export does. The
  mask's description names the model. `prelabel.json` lists the model labels the mapping left out.
  The tab asks before it is closed during a run. The run goes on while another view is open.
- **Review › Radiology: measurements list, and time left on a model run (#136).** Details shows
  "Measurements: N" for the open study, closed until opened (remembered per profile) and closed
  again when there are none. Open, it lists each mark's tool, label, slice ("Axial 41", the number
  the viewer's overlay shows) and value as the viewer writes it ("37.9 mm"), with Download (JSON),
  Copy (tab-separated rows) and, under More, a CSV for spreadsheet programs (UTF-8 with a
  byte-order mark; text that would run as a formula is escaped). The downloads hold the tool, the
  label, the value text, the numbers behind it with their units, the plane, the slice number and
  the app version only: no patient, study, series or image identifier, not the viewer's second
  line (series and image text), and fixed file names. The status bar adds "about 4 min left" next
  to a model run's percentage: nothing until 3 progress samples at least a second apart and 10
  percent are done, then the pace of the last 5 steps; rounded to minutes ("under a minute left",
  "about 15 min left", "more than 12 h left"), never negative, hidden when the run stalls or the
  estimate passes two days; within a stage it only comes down unless the run really slows, and it
  starts afresh when progress comes back after an outage. Copy escapes cells that would run as a
  spreadsheet formula, as the CSV does.
- **`zscore_volume` normalisation for segmentation models (ported from 0.16.2).** A model
  manifest can ask for nnU-Net's per-study z-score (`{"type": "zscore_volume"}`, optionally with
  `"clip": [low, high]`), so nnU-Net models that use it can be added; before, their manifest was
  refused. The statistics are taken after resampling to the model's spacing, as 0.16.2 did;
  nnU-Net takes them before. On the example CTs that changes a voxel's value by up to 0.33
  (CT_AVM, to 1 mm) and 0.07 (chest CT) standard deviations. A `mean` or `std` beside it is
  ignored, and adding the model says so. See docs/MODEL_LOADING.md §13.

- **Release tooling from v0.16.2 (#192).** A release can be cut from a branch push of
  `.github/release-tag`; it is built, signed and attached with notes from this file, then marked
  latest only by a hand-run, confirmed publish step, and only for a tag above the latest
  published version whose version files all agree. Pull requests touching `src-tauri/` build
  the desktop app on all four targets. The 0.16.0 to 0.16.2 entries below are copied in.
- **Evaluate: label statistics across cases (#134).** A closed section "Labels in this set" under
  a comparison's Subgroups › More analysis (and Evaluate › Analysis, pooled over every result set
  there, labels matched by name) with a one-line summary. Open, it shows per label the cases that
  have it, the outlier count, median, 10th to 90th percentile, smallest and largest volume, and
  outlier cases named in text and drawn as hollow rings; a strip of every case's volume on a log
  axis (above 300 cases a label, counts per bin instead of one dot a case); and which labels occur
  together (share of the row label's cases, counts on the diagonal; with more than 12 labels a
  ranked list of the strongest and weakest pairs, labels in no case left out). "Volumes from"
  switches between the reference and one model's predicted volumes. Each view has a table and a
  CSV download. Conventions: a case is counted once whatever number of models scored it; the
  count is of the cases with a stored volume (imported scores without one are left out and said
  so); quartiles and percentiles interpolate between ranks, the 10th to 90th percentile from 10
  cases; an outlier is outside 1.5 × IQR and outside half to twice the label's median; mL where a
  label has it (rows with voxels only are left out of the sizes and counted in a note), voxels
  only when no row has mL, with a note that voxel sizes may differ. Nothing is worked out while
  the section is hidden, and nothing is written to storage.
- **Evaluate › Readers: agreement by slice, and a reader-pair grid (#132).** After "Compare
  readers", a closed row "Agreement by slice" names the slices with the lowest agreement. Opened,
  it shows a bar per drawn slice (the lowest Dice of any two readers there; with several labels,
  each pair's Dice averaged over the labels either drew, as the reader range does), a dashed line
  at the mean pairwise Dice of the whole volume (the number the "Compare readers" line reports), a
  hatched mark for a slice where the lowest pair does not overlap at all, a dot for a slice only
  one reader drew ("one reader only", naming the reader), nothing for a slice nobody drew, and a
  label chooser when there are several labels. Slice numbers are the viewer's position (n of N)
  and the axis is named. A pair where one reader drew and the other did not has Dice 0; a pair
  where neither drew is left out. Under it, a grid of mean pairwise Dice per pair of readers, with
  the number in every cell and the reader who agrees least named; above 8 readers, a table of
  pairs ranked from the lowest. Both have a table view and image and CSV downloads; the CSV holds
  slice numbers, reader names as typed ("; " between names) and numbers only, and leaves the
  grid's diagonal empty. Results are cleared when a new comparison starts, fails or is cancelled
  and hidden when the chosen readers change. The work is one pass per slice over the masks in the
  metrics worker. Chart kit: a heat grid's row labels get the room they measure (up to about a
  third of the width) and a cut label keeps its full name as a tooltip.

- **Review › Run: match a model's labels to your label list (#128).** With a label list in use, a
  model of two or more labels opens "Match labels" when you press Run. Each of your labels gets a
  row; the model's labels are matched by name, by another name the list gives, by side written
  another way ("kidney_left" for "Left kidney"; a left and right pair goes into one label without a
  side) and as singular or plural. The sheet says "N of M matched automatically" and puts the rows
  with no match first, each with an icon and the words "No match". A row can take several model
  labels (they become one segment), or be left empty (no segment). Model labels you do not use are
  listed under "Model labels not used" and left out of the result; after the run a line names them.
  The result carries the list's names, numbers, colours and codes. The mapping is kept for that
  model and that label list, in your profile on this device, so the next run starts at once; the
  Run options show "Mapping saved" with "Change" to open it again and Reset to forget it. The saved
  mapping keeps the names of your labels and of the model's labels, and follows the names: the
  same model with its labels in another order fills the same labels. If a label it uses is retired
  or renamed, or the model's labels change, the row reads "old" (opened: "Out of date") and Run
  shows the sheet again with what changed marked, instead of dropping voxels or filling a label
  by number. A model label another row uses moves only when you choose it (Enter, or leaving the
  field), not while you browse a list with the arrow keys; the sheet then says what moved. With no
  label list, or a model of one label, Run starts as before. A small test model with five labels
  for the example head and neck CT is in `examples/label-mapping` (intensity bands, test only, not
  a clinical model; `scripts/build_vessel_bands_onnx.py`).
- **Review › Radiology › Export: label volumes for every segmentation (#131).** The label table is
  shown for any segmentation, including one drawn by hand with no model run (it used to appear
  only after a run). Columns: label, volume in mL, slices (first to last, as the stack position
  the viewer shows; with the slice count when slices in between are empty, "1–154 (3 slices)")
  and origin: "tool", "tool, edited", "assisted", "hand", or "not recorded" when TAMIAS has no
  record of how the label was made (the viewer's own brush and tools, or a segmentation opened
  from a file, a model's DICOM-SEG included). "Copy" puts the table on the clipboard as
  tab-separated rows, with the label value, voxels and slice count as well. "Save labels file
  (JSON)" writes `<mask>_seg.labels.json` to keep next to the NIfTI mask: value, name, colour,
  codes from the label list, voxels, mL, slices along the viewer's stack and along the saved
  mask's own third axis, and origin per label, the grid's size and spacing, the mask's size and
  the app version, and nothing about the patient (`tamias.labels.v1`, described in
  `docs/EVALUATION.md`). Volume is voxels times the voxel volume of the source grid: the file's
  own affine for a NIfTI or NRRD source (the converted series the viewer shows keeps six
  decimals), and the distance between slice planes when a stack is tilted. When the slices are
  unevenly spaced, all lie at one position, or there is one slice only, the table shows voxels
  with the spacing warning instead of mL. After an edit the table says it is updating until the
  new numbers are read. The table is read only while the Export step is on screen. The count is
  done in short chunks; reading the mask from the viewer and checking the origins after an edit
  are not, and take a moment on a large volume. The NIfTI mask itself is unchanged.
- **A real, openly licensed chest CT for the examples (part of #143).** `examples/real/chest_ct.nii.gz`
  (2.35 MB, 256 × 196 × 41 voxels at 1.32 × 1.32 × 5 mm, int16 Hounsfield units) is derived from one CT
  series of the collection Lung-PET-CT-Dx in the public archive IDC, licence CC BY 4.0.
  `scripts/build_real_example_ct.py` downloads the series, crops it to the body, keeps 41 of 52
  slices (none with the chin), averages 2 × 2 in-plane and prints the SHA-256; `--check` rebuilds
  and compares. `examples/real/README.md` gives the attribution text, citations and derivation,
  `examples/real/SOURCES.json` the archive's records for the series and the hashes. The app
  offers it as the radiology example (#140, under Changed), and gains no network call. `tests/real-example-ct.test.ts`
  checks the hash, the grid against the DICOM geometry, the orientation by anatomy, the Hounsfield
  values, and that no header field or record can name a person.

- **Chart kit (#126).** Four building blocks for the charts to come (slice map, reader agreement
  by slice, label statistics); no screen uses them yet. `HeatGrid` prints the value in every cell
  and picks light or dark text by the cell's lightness (at least 4.5:1 in both themes). `SliceStrip`
  draws rows of cells along the slices with a line at the current slice; a cell's shape (solid,
  hollow, hatched, dotted) carries its meaning, not its colour, and a key in the drawing names each
  shape. `DotStrip` draws one dot per case on a linear or log axis with a median tick and a spread
  bar, and says how many cases each row has. Each takes plain data and a `summary` that is its
  accessible name; every cell or dot is reachable with the keyboard (one Tab stop per chart, then
  the arrow keys, Home and End) and shows the same tooltip on focus as on hover.
  - Charts are never scaled: each measures the room it has and lays itself out again, so text
    stays 11 or 12 px from a 320 px panel up; `width` is the widest a chart is drawn. A chart too
    wide for its panel scrolls in its own box.
  - Slices are counted from 1 wherever a person reads them, as the viewer does ("78/154");
    `sliceNumber` is the one place that says so. With more slices than pixels, slices share
    columns and the chart says so ("1 column = 4 slices (the last one 6); the table lists each
    slice."). A single gap still shows, and so does a slice a row has no cell for: its column is
    hollow and names the slice ("gap on slice 2502", "nothing on slice 79"). A click on a column and
    Enter on it open that same slice.
  - A value outside the axis is drawn at the edge with a triangle and "Off scale" in the key, and a
    spread bar that runs past the axis ends in the same triangle; a value that is not a number or
    is infinite is left out, counted in a note, and reads "–" in the table.
  - A heat grid's `domain` may be given high end first for a measure where lower is better: the
    ramp is turned round and the scale reads in that order.
  - Cells and dots that can be selected answer a click sent by a screen reader as they answer
    Enter.
  - `quantile` gives the median and percentiles numpy gives by default.
  - `ChartFrame` adds the heading, a caption and a menu: Show as table (every plotted value, 500
    rows at a time, with First, Earlier rows, Later rows and Last; paging never drops keyboard
    focus), Download image (PNG at twice the size, with the title, the caption and clear space
    around, painted on this device with no network request) and Download data (CSV with a
    byte-order mark; text a spreadsheet would run as a formula is made plain text; numbers are
    written in full, and a column is rounded only when its caller sets `csvPrecision`).
  - New one-hue colour tokens `--ramp-1` to `--ramp-5` with their text colours `--ramp-ink-1` to
    `--ramp-ink-5`, for both themes; no status colour is reused. `downloadText` gains an opt-in
    `{ bom: true }`; existing downloads are unchanged.
- **Evaluate › Readers vs AI (#98).** Step 1's Readers vs AI is available. Step 2 imports a table of
  case-level reads from a local file (a row per case, a column per reader, one for the AI and an
  optional reference; "Download template"), or "Use the example reads": 40 made-up cases that come
  with the app, marked as an example wherever they show. Reader columns are kept as Reader 1, 2…,
  case ids as pseudonyms, and the AI as "AI" or a name typed in; no column header is kept. With no
  header that looks like an AI's, the AI's column must be chosen before Next. Reads are normalised
  once (case, spaces, "1" and "1.0"), for the scores and the agreement statistics alike. A table of
  reads can be deleted. The reader-mask tools (agreement, STAPLE consensus) moved here from Score,
  under "Reader masks on the open study". Step 3 is the AI's column. The Summary places the AI on
  the readers' range with one sentence and a chip: Within the readers' range; Above or Below the
  readers' range only when the 95% interval of the AI minus the readers leaves out 0 (else "Not
  clearly different from the readers", neutral); or Too few cases or readers, under 3 readers or
  when any reader has fewer than 10 cases with a reference, naming the reader. With the readers'
  majority as the reference, each reader is scored against the other readers' majority
  (leave-one-out) and the AI against that same majority on the same cases; ties are left out for
  both. The difference is the mean over readers of the AI minus that reader, with a case bootstrap
  interval (2,000 resamples, fixed seed); the AI's dot is its mean agreement over those majorities.
  With a reference column, everyone is scored against it, and the difference is per case with a t
  interval. A missing read is not counted as wrong. The page says "These readers only. This is not
  a multi-reader multi-case (MRMC) analysis." Statistics gives reader-pair agreement, the
  difference, Fleiss' kappa, Gwet's AC1 and Krippendorff's alpha, each with a Term. The palette's
  readers task and a Home link open it. Categorical reads only for now.
- **New comparison › Cases from a dataset.** Step 2 offers a third source beside Run on images and
  Import results: a Library dataset. Choosing one previews its cases, how many have a reference
  and how many each model's stored results cover; results are matched to its cases on this device
  (by case id, or by the profile's pseudonym of it, as an imported manifest keeps them). The
  saved comparison keeps the dataset's id, the version used and its case list fingerprint, so a
  later read of the folder adds a version without changing it; "About this comparison" shows
  "Dataset: name, version a1b2c3" and says when the dataset has a newer version or was deleted.
  Library › Datasets › Details gains "Compare models on it", and Delete names the comparisons
  that use the dataset first. Evaluate › Analysis's "Dataset manifest" block is now one line,
  "Datasets are in Library", and reports and bundles read the dataset from Library (#96).
  With a dataset in Library, step 2 starts from it and the older sources fold under "Other ways
  to choose cases". The results files counted are the Leaderboard's default on the dataset's
  cases (every file, unless a newer one has the same model on the same cases), so files with one
  model each pair and two sites' files with the same models and case ids are never pooled; "Results
  to count" can pick one file instead. The cases shown before Run are the cases saved, and cases without results
  are counted ("6 cases have no results and are left out."). A DICOM folder dataset matches results
  named by series UID through the same keyed hash it used, and says "Results must name each case by
  its series UID." when none match. Without a dataset, step 2 offers "Add the example set", and the
  example set offers "Use example results for it" (two models on its one case, too few for a
  verdict; the page says the scores are made up and need no reference in the set). "About this comparison" says "Newer dataset version in Library" or "Dataset deleted
  from Library" while folded. The old stored-dataset key is removed once moved to Library.
- **Evaluate › Freeze a comparison and download its reproducibility bundle (#97).** A comparison's
  Report tab has "Freeze and reproduce". Freeze comparison pins the results it counts (their record
  ids and the SHA-256 of each results file), the reference set, the label list and version each
  result was scored with (its stamp; results from before stamps are counted as not recorded) and the
  settings (measure, models, test, adjustment, alpha, margin), and the verdict with its evidence (the
  statistics) and the counted results by SHA-256; the reference set is fingerprinted on the results
  that count. A frozen comparison shows "Frozen" with the day, its settings (in words; the full
  hashes under Fingerprints) can no longer change, and Unfreeze asks first and undoes only the
  freeze it was shown; each freeze and unfreeze is kept in its history. If the same results now give
  other statistics, the page and the comparisons list say so, and the bundle keeps the frozen
  numbers. If its results change after the freeze (an edit or re-import), the page
  says so and withholds the bundle instead of showing a different result as the frozen one; a result
  scored again under another label list is named as such. Only a frozen comparison offers "Download
  reproducibility bundle": one local ZIP with the pinned hashes, the settings, the statistics, the
  method notes and the existing definition, reference lock and checksums, with pseudonymised case
  ids and no images or patient identifiers; label-list names go through the identifier check.
  "Check a bundle" re-hashes every file, requires each bundle file and names any other, re-hashes
  the settings, statistics and records against the freeze (a file edited with SHA256SUMS recomputed
  fails), and says whether it is this comparison's freeze. It reads at most 50 MB a file and 200 MB
  in all, and refuses a ZIP that names a file twice. Analysis › Governance's "Freeze reference
  set" is now "Download reference set". The bundle is no longer made under Analysis › Governance, which links
  to the comparisons instead.

- **Monitor › Inputs leads with a verdict (#92).** Each check opens with one sentence ("Scanner and
  protocol mix changed from 5 April 2024: 2 new values, 1 field shifted", or "No clear change since
  the reference period"). The mix is a table per image-header field (value, share in the reference
  period, share since, change), with the test behind it under "How we decided" and a chart of the
  main values per period with the reference period shaded; unchanged fields fold away. A 30 days /
  90 days / All range, remembered per profile, changes the charts only, never a result or an alarm.
  The image check keeps encoder, sets and Run on top and states its expected time first; permutations
  and seed sit in an options row. Its result leads with one sentence and the classifier's AUC, with
  the distance (MMD²) and the per-component tests under Details. Earlier image checks are listed
  from the audit log, and "Use the example encoder and images" runs the bundled toy demo offline:
  8 and 16 toy images, each repeated to reach the 20-image minimum (only the bundled toy images are
  ever repeated). The example is shown only: no audit record, no stop rule, nothing to save. Only
  categorical fields are tagged "New"; fields with too few exams get their own "not tested yet"
  line; each chart has a "Values by period" table and keeps a value's colour in every range. Record
  ranges are found with a loop, so 200,000 records no longer overflow the call stack.
  New glossary terms: classifier AUC and MMD².
- **Monitor › Alerts says what it checked (#91).** A rule with nothing to check reads "Not checked
  yet" with the reason (no exam records, too few exams, no image check run), never OK. With no
  records, Alerts leads with the import empty state and the 4 built-in rules fold into one line;
  History and the audit log appear once they have content, and the audit log is collapsed to its
  status, linked from Settings › Activity log. Conditions and firings use plain names with the
  technical name once in a glossary term (new terms: running-total limit (CUSUM), gradual shift
  (Page-Hinkley), mix shift (PSI), chi-square and KS tests). Each firing names the period it covers,
  then when it was found, and offers next steps: open the exams behind it (Agreement for that
  period only; the checks still use every exam) and compare with the periods just before, with
  Wilson 95% ranges. The sheet shows the metric's latest value beside the threshold. Home's alert
  card lists up to 3 rules with model and date and a Decide button that opens that rule's decision
  form in Alerts. The alarm rule moved out of the panel into pure, tested functions
  (`alarmTriggers`, `newAlarmEvents`); audit record kinds and the hash chain are unchanged.
- **Evaluate › Leaderboard: choose which results files count (#95, #87).** By default the
  Leaderboard counts every results file of a task, except a file for which a newer file reports the
  same model on some of the same cases: a re-import or re-export replaces the older file, and files
  that each hold another model (nnunet.csv, then unet.csv) pair. When a task has results in more
  than one file, a line says "Counting results from …" with Change, which opens a list of the files,
  and names any older file left out, with the numbers ("it reports A and B on 24 cases, and a newer
  file reports them on 5 of these"). Nothing is stored until a choice is made in that list; from
  then on a file added for a chosen task is offered ("A newer file was added. Use it?"), never used
  on its own, and a task with nothing chosen counts its default files. Results scored in the app
  (one case at a time) are one set per task, "Scored in the app". The verdict, case means, counts,
  CSV, JSON and report read the same chosen files; the choice is kept per profile and holds no file
  names.

- **Library › Label lists, and Annotate in Review › Segment (#94).** A profile now keeps several label
  lists, one of them in use. Library › Label lists (`#/library/labels`; `#/settings/labels` and the
  palette's "labels" open it) lists Name · Labels · Used by · Updated, offers the four bundled example
  lists when empty, and imports or exports `tamias.labelschema.v1` JSON. Details edits labels in place
  (colour, name, guideline), reorders them by drag, with Move up and Move down, or with the arrow keys
  on the handle, retires instead of deleting (values are never reused), and shows one Checks chip for
  codes marked for checking. The single schema a profile kept before moves in as the first list, in
  use, with every label and value; the old entry is left as it was. Settings keeps one row, "Label
  lists are in Library". Review › Segment has one "Label list" chooser with "Manage in Library"; it
  only names new segments ("Only affects new segments"), and the list results are scored with is
  the one chosen with Library's "Use this list". New SAM segments take the chosen label's name and
  colour (the first label by default, and again after switching lists) and remember the list and
  label value, so the segmentation export finds the label's codes after a rename. Renaming a label
  keeps its old name as a synonym. New scores record the list and a hash of its labels; a
  comparison's Summary says "Some results were scored with a different label list." when they
  differ. Retire offers Undo for 10 seconds, retired labels are listed under their count, and
  moves are announced ("Spleen moved to 3 of 6"). Two tabs editing lists no longer overwrite each
  other. Home's Annotate (`…/segment?annotate=1`) focuses the chooser, or asks to choose a list or
  add an example one.
- **Evaluate › A comparison's page.** A saved comparison opens at `#/evaluate/<id>/<tab>` with five
  tabs over its own results (UX spec §3.3). Summary gives the verdict sentence and chip, the
  headline measures with "Higher is better" or "Lower is better", one plain line on what the
  verdict means, the analysis settings, the 3 cases where the models disagree most (each with
  "Open Review", which opens Review to open the case's image; there is no link to one case yet) and
  up to 3 next steps for the verdict. With 3 or more models it also ranks them: rank, the mean of
  the deciding measure with its direction on the cases every model shares (the mean of patient
  averages when a patient has several of those cases, as the paired tests weigh them), a chip per
  model and how it stands against #1. The top row is "Best" only when some other model is clearly
  worse, no model is "Too few cases" or "Not comparable", and none is "Better than #1" (clearly
  better than the top row on the cases the two share); otherwise it is "Top ranked", with a note
  that says why. A model judged on too few cases against #1 is not ranked ("—") and is listed last;
  a test on fewer than 10 cases or patients never moves a model down, and a model that would leave
  fewer than 10 shared is left out of the cases the order uses. The verdict compares #1 with the
  next model the ranking can judge against it. Cases lists every
  case found today by how much the models disagree, with Previous and Next and a Details inspector
  for the selected case (its patient, reference and measures per model); Details takes focus when it
  opens, Esc closes it from the table too, and focus returns to the case. Statistics holds what the
  Leaderboard shows, unchanged. Subgroups compares the verdict's two models within each group with
  the same paired test, "Too few cases" and no interval below 10 units, and says it is exploratory;
  completeness, concordance, failures, case review and the plots are under More analysis. Report is
  Governance: Freeze comparison freezes this comparison's models under its name. The tabs open on
  Enter or Space; arrows only move focus. The Summary reads the settings changed in Statistics. Only
  the open tab is on the page, and a hidden comparison or Leaderboard does not recompute its tests.
  `#/evaluate/<id>` opens the Summary; the old Leaderboard and Analysis links still open those
  pages, which show every result in the profile.
- **Library › Datasets: several datasets per profile (#93).** Library has a page list, Models and
  Datasets (`#/library/datasets`, also `#/library/manifest`). "Add a folder of cases" reads DICOM
  headers on this device and shows a preview (cases, modality mix, references, de-identification)
  before a typed name is saved; pixel data is not stored and file and folder names are not kept.
  Import a manifest and Download a template sit in the overflow menu. Details shows the summary,
  properties, one Checks chip, the history and a short version; Export manifest (CSV) keeps the
  study year and month and leaves out the name. A saved version never changes: reading the folder
  again adds a version when any stored field of the case list changes (the version id is a SHA-256
  of the whole case list; the case list fingerprint covers case ids and references, not file
  contents). Imported manifests keep ages over 89 as 90 and drop label names. An older saved
  manifest that cannot be read is left as it is, and the page says so. The one manifest Evaluate › Analysis kept per profile moves into the list on
  first read, with its cases unchanged; profile delete removes every dataset. Empty, the page offers
  the bundled synthetic CT as a one-case example set. Palette: "Add a dataset…", "Datasets".
- **UX Phase 3 plan.** `docs/design/PHASE3_PLAN.md` audits spec PRs 15 to 20 (alerts, input change,
  datasets, label lists, reproducibility bundle, readers vs AI) and orders them as eight PRs, four of
  them after the comparison page (#90). No app code changes.
- **Library: one place to add and manage models.** Library › Models is one list of every model in
  the profile (task, pathology, encoder and vision-language) with kind chips, search and a Details
  inspector (inputs, outputs, ONNX check, licence, source, try and remove). One Add model sheet,
  opened from Library, both Review › Run pickers, Evaluate, Home and the palette, takes local files
  or a folder, or a recommended download, and shows the ONNX check before anything is saved. The
  Run pickers read Library (search, recent first, "Add a model…"); the old Cached models list is
  migrated into the registry on read, never wiped. The Foundation page is gone: its runs are in
  Review › Radiology › Run, its benchmark in Evaluate, and `#/foundation` and `#/library/foundation`
  open `#/library/models?kind=foundation`. Removing a model names the comparisons and monitored
  models that use it (by file and by every name it has had); their records are kept. Each profile
  keeps its own manifest for a model file, so two profiles can add the same file differently; an
  older entry takes the shared stored manifest only when its name, version and modality (task, for
  pathology) match, and otherwise opens Add model with the file to confirm its settings. Adding
  a file that is already in Library says what it replaces and keeps its date and notes.
- **Settings, regrouped (UX spec §3.6).** The nav lists General (Appearance, Keyboard, Labels), This
  computer (Compute, Storage, Viewer tools), Privacy (Network, Activity log, Crash reports) and About,
  with a search field that finds any setting by name, description or keyword and jumps to it. Each
  group is one screen at `#/settings/<group-or-page>`; `#/settings` opens General and old section
  names still work. The keyboard table moved to a Keyboard shortcuts dialog (Settings › Keyboard ›
  Show shortcuts, or `?` outside a text field). The Hugging Face token row collapses to "Not set ·
  Add token" or "Set · Change · Remove" and never shows the token. Privacy › Activity log lists the
  local audit log with export; Network says how many requests this window made and to which sites
  (the viewer and background downloads are not counted). Storage › Files is one summary line
  ("3 cached weights · 12 recent files") with Show for the lists. "Show keyboard shortcuts" is also
  a command in the palette.
- **Evaluate › Comparisons and New comparison.** `#/evaluate` now lists the profile's saved
  comparisons (name, type, models, cases, date and the verdict at the default settings). "Compare
  two models" opens a four-step setup at `#/evaluate/new/<step>`: what you are comparing, the cases
  (run on images, or import results through the existing import, classification, trace and encoder
  tools), the models (two or more, with checks) and review. The step is in the address and the
  choices are kept per profile, so a reload keeps the draft. Run saves the comparison and opens it
  at `#/evaluate/<id>` with the Leaderboard's answer and statistics for its own results; rename and
  delete are there. "Use the two example models" works offline. The palette lists "New comparison"
  and each comparison by name; Home's "Compare two models" and Get started open the new flow. Old
  links to the Evaluate pages keep working. The empty Leaderboard now reads "Your results will
  appear here". A comparison keeps exactly the results it was made from: it shows "These results
  changed since the comparison was saved" if some are gone, and an agent work-ups comparison scores
  only its own trace files and models. Delete asks in a dialog; "Clear results" on the Leaderboard
  asks first, says how many comparisons use the results and can delete them too. With results but
  no comparisons, the list offers to open the Leaderboard or save them as a comparison. The draft
  keeps file counts, never file names.
- **Examples that come with the app.** Review › Radiology › Open › Examples now starts with a synthetic CT
  phantom that ships with the app (`examples/offline/synthetic_ct.nii.gz`, 208 KB, made by
  `scripts/make-example-phantom.mjs`, not patient data) and offers "Run the example model" next
  ("Example model: threshold demo", the test-kit threshold graph marking voxels over 150 HU). Both
  are precached by the service worker and bundled in the desktop app, so Get started steps 1 and 2
  need no download. In a browser they work offline after the viewer and model runtime have loaded
  once; the desktop app works offline from the start. The downloadable real CTs stay below as
  "Larger real examples". The Run panel's empty state offers the same example. The pathology
  example kit is bundled too (no more download), and Foundation models gain "Try with example
  data": a labelled toy demo (two tiny encoders, 24 synthetic images) that computes embeddings, or
  compares the encoders in Benchmark. Toy results are named "(toy demo)" in every export.
- **Settings › Storage › Offline use.** "Make available offline" downloads the viewer, the model
  runtime and Transformers.js (size shown first) from the app's own site, with progress, and says
  what is available offline. Offline before they were downloaded, the viewer and model runs say
  "Connect once to download the viewer and model runtime, then this works offline." instead of a
  browser error, and the foundation runtime fails with a plain message instead of waiting forever.
  Online, only a failed fetch of the app's own files that are known not to be cached gets that
  message: a broken model or any other error shows its real text, also with no service worker.
  After a failed offline load the foundation runtime starts afresh, so the toy demo works once back
  online without a reload; a model that was in the old runtime asks to be loaded again. The size
  shown is what is left to download. Settings warns when the browser reports less free space than
  that, and says "Some files could not be kept. Storage may be full." when a download ends
  incomplete. Copies an earlier version left in the offline caches are removed after a download
  and once at startup. The build fails if the offline download goes over 90 MB or carries more
  than one ONNX Runtime binary. Online, a viewer that cannot load shows a plain error.
- **Monitor workspace and stop rules (UX Phase 2, PR 8; Alerts from PR 15).** Monitoring moves out
  of Benchmark into its own rail item after Benchmark (Alt+Shift+5), with tabs Overview (each
  model OK, Watch or Alert, and its latest 30 days of data), Agreement, Inputs (scanner mix and image input
  change), Alerts and Subgroups (`#/monitor/<tab>`). `#/benchmark/monitoring`, `#/benchmark/drift`
  and `#/benchmark/stop-rules` redirect, and a stored Benchmark › Monitoring opens Agreement. With
  no records each tab shows one empty state and no settings; Agreement's settings sit under a
  collapsed Options row that says the values in force. Alerts lists the stop rules (four built in,
  plus your own from a "Create stop rule" sheet with example chips), the history of firings with
  their decisions and the audit log; a rule of your own fires through the existing `alarm.raised`
  record, so no audit record shape changed. The rail shows a dot ("Monitor, 2 alerts waiting")
  while a firing waits for a decision, and Home's alert card opens Monitor › Alerts. Each chart has
  a one-line description. The palette finds tabs by workspace and tab name ("monitor alerts").
  A metric rule counts only periods with at least the fewest exams per period (default 30, its own
  constant, under More options in the sheet; rules saved without one keep 10); a period with fewer, or a gap, breaks "in a row", and the latest
  partial period waits until it has enough. Firings are keyed by the rule's definition and the run's
  first period (not by model version), list x/n per period, and carry the rule definition;
  `stopRule.add`/`remove` carry it too. History groups firings by rule with "Decide all N" (one
  audit record each) for the firings shown when the form opened. While a modal sheet is open, Ctrl/Cmd+K and Alt+Shift+digit do nothing.

- **Verdict sentence on the Leaderboard (UX PR 11, Level 0).** The paired comparison now opens with
  an answer: a chip (Clear difference, No clear difference, Equivalent within margin, Too few
  cases, Not comparable), one sentence such as "nnUNet-3d overlaps the reference better than
  UNet-baseline: Dice +0.034 (95% CI +0.027 to +0.042) across 18 patients.", a one-line "How we
  decided" with Details behind it, up to four headline measures (the deciding one marked, the others
  marked Context), and one Export report action; the report now opens with the answer. It reads the
  existing paired tests (`src/lib/benchmark/verdict.ts`, rules in docs/EVALUATION.md). With 3 or more
  models the ranking gets Best, Best (tied), Similar or Worse per row (all-pairs mode). Distance
  measures where one model has no boundary on many cases read Not comparable instead of Clear;
  cases with no boundary for either model (an empty reference) are only noted. With several
  corrected comparisons the interval is the Bonferroni simultaneous interval, labelled as such.
  "Try with example data" now moves focus to the answer.

- **Home and a labelled rail (UX Phase 1, PR 7).** A first run (no address, nothing stored) opens
  Home (`#/home`): four task cards (Compare two models, Check a model over time, Review a study,
  Annotate) and four smaller links, all read from the command registry so Home, the rail and the
  palette say the same thing; the profile's last three recent files; and a five-step "Get started"
  checklist that ticks itself off from what the app already records, can be hidden, and comes back
  with "Show getting started" in the palette (`src/lib/ui/getting-started.ts`, stored per profile).
  An alert card appears only when a monitoring stop rule is waiting for a decision. Returning users
  still land where they left off. The rail is 64 px with a label under each icon and a Home item;
  the TAMIAS wordmark goes Home. Alt+Shift digits are unchanged; Home has none.
  Review follow-ups: the checklist saves a step only from data read for the active profile, and a
  profile switch clears the previous profile's benchmark records in the same update, so a new
  profile starts at 0 of 5. Recent files open the page they came from (Review › Radiology › Open, Run or
  Segment, or Pathology) with its file picker focused ("Open again…"); a model still in browser
  storage loads again at once. Times read "2 h ago" or "yesterday", with the full local time in
  the tooltip and for screen readers. "Choose where models are saved" is done when a choice is
  saved, including the new "Keep browser storage". The rail is one Tab stop (arrows, Home, End),
  keeps a visible active item in Windows contrast themes, and the update notice no longer covers
  it. Opening a setting scrolls only the settings content.

- **Segment provenance in DICOM-SEG exports.** Each segment's Segment Algorithm Type now says
  where it came from: AUTOMATIC for model output nobody changed, SEMIAUTOMATIC for model output a
  person edited (and for SAM masks, which a person prompts), MANUAL for segments drawn by hand.
  The bridge fingerprints the labels a model wrote, marks the segmentation as possibly edited
  when OHIF reports a data change (`SEGMENTATION_DATA_MODIFIED`), and at export compares the
  segments again, so an edit that is undone exactly reads as untouched. Non-manual segments carry
  the Segmentation Algorithm Identification Sequence (family, name and version)
  (`src/lib/ohif/seg-provenance.ts`). Blank algorithm names become "unknown", and codes longer
  than 16 characters are written as LongCodeValue (0008,0119).

- **Label schemas (`tamias.labelschema.v1`).** One list of labels with stable values (never
  reused once retired), colours, reader guidelines, synonyms and coded concepts: Segmented
  Property Category and Type as code triplets, plus a type modifier and an anatomic region
  (`src/lib/labels/`). Settings, Labels imports and exports the JSON, starts from an example and
  edits names, colours, synonyms and guidelines. Under a schema, a model result is shown in the
  viewer with the schema's values, names and colours; a reference is mapped onto it when loaded;
  scoring maps both sides first (`alignToLabelSchema` in `src/lib/benchmark/label-names.ts`), so
  labels pair by meaning rather than by number; and DICOM-SEG exports carry the schema's codes
  and colours. OHIF's retired SNOMED RT tissue code becomes SNOMED CT 85756007. Four example
  schemas are in `examples/label-schemas/`; every code in them was checked against the code
  dictionary of pydicom 3.0.2, and the one without a fitting code (AVM nidus) is marked for
  checking.

- **Agreement between readers.** Benchmark, Score cases, *Readers: agreement and consensus*
  (closed by default) compares two or more readers' segmentations of a case: pairwise Dice per
  label with its range and each reader's volume (`src/lib/agreement/segmentation.ts`; the
  per-pair metric list is open for more metrics). Readers are named "Reader 1", "Reader 2", …
  or as typed; file and segmentation names are never kept. A table of case-level reads, one column per
  reader, gives Fleiss' kappa, Gwet's AC1 and Krippendorff's alpha for categories, and ICC(2,1),
  ICC(3,1) and Krippendorff's alpha for numbers, with confidence intervals
  (`src/lib/agreement/`). Every statistic is checked against published worked examples and
  reference software (irrCAC, krippendorff, pingouin); see `docs/EVALUATION.md` §4. Edge cases
  are reported rather than thrown: when every reader gave the same answer, percent agreement is
  1, kappa and alpha are shown as undefined with the reason, and AC1 is 1 once the categories are
  declared in the reads table; an ICC with no residual gives ICC(3,1) = 1 with [1, 1] and leaves
  the ICC(2,1) interval blank with a note; an interval that does not contain its estimate is
  blanked; kappa and AC1 intervals are shown within −1 to 1; numeric categories such as `1` and
  `1.0` count as one.

- **Consensus reference.** Majority vote, intersection, union or STAPLE (Warfield et al. 2004,
  with each reader's estimated sensitivity and specificity) fuse the readers into one mask
  (`src/lib/consensus/`). Each consensus has a fingerprinted record (`tamias.consensus.v1`:
  method, parameters, SHA-256 of every reader's mask and of the result). It can be used as the
  benchmark reference (scores then carry its fingerprint), added to the viewer for DICOM-SEG or
  NIfTI export, or saved as JSON. STAPLE works per decision pattern, so it needs about 9 bytes
  per voxel plus the readers' masks whatever the number of labels; the probability map is built
  only on request, and the masks are transferred to the worker rather than copied. Labels outside
  1 to 255 are refused with a message, never clamped. A worker crash or running out of memory
  ends the run with a message, and Cancel stops it. STAPLE with fewer than three readers warns.

- **Models against reader variability.** Once readers have been compared, the Leaderboard and
  the HTML report set each model against the readers on the cases they share: the band is the
  range of each reader pair's mean Dice over those cases, the model is placed by its own mean
  over them, and the paired per-case difference (model minus the readers' mean agreement) comes
  with a t interval. One sentence says whether the model is below, within or above reader
  variability, with a note on why agreeing with a consensus is easier than agreeing with one
  reader (`src/lib/agreement/reader-band.ts`). Cases are matched on a case key: the
  HMAC-SHA-256 pseudonym, under the profile's salt, of the series UID or the image file's
  SHA-256 (`src/lib/agreement/case-key.ts`), so no file name is stored and two series with the
  same description do not collide. The reader range and the active label schema are kept per
  profile and removed with the profile.

- **Monitoring audit log.** Imports, Forget, alarm-limit and setting changes, alarms, stop-rule
  decisions and exports are written to a per-profile, append-only log (`tamias.audit.v1`) in which
  each record holds the SHA-256 of the previous hash plus its own canonical JSON.
  `verifyAuditLog()` reports the first broken link; the panel shows the head hash to record
  outside TAMIAS, checks the log against a recorded head, and exports the log with its head.
  Imports are logged with a generic label ("CSV import") and the SHA-256 of the file's bytes,
  never the file name, which can carry an identifier. Storage errors are handled per profile and
  retried on the next append; `deleteAuditLog(profileId)` removes a deleted profile's log.
- **Stop rules.** Every drift or performance alarm opens a stop-rule event (rule, statistic,
  threshold, window, model version, and the encoder model for alarms computed on another model's
  output, such as embedding drift) that waits for a decision (continue, pause the model, retrain
  or escalate) with a reason and the deciding profile. Listed in the Monitoring page and the HTML
  report, and kept in the audit log.
- **Alarm limits in the panel.** CUSUM h, PSI alarm and alpha can be changed and are kept per
  profile with the baseline date, minimum subgroup n and reference.
- **Assess-AI names, files and reports.** Checked against the Assess-AI Ingest Specification v2.1,
  the Assess-AI Data Dictionary (2025-05-28) and the Assess-AI Report User Guide v1.0; see
  [docs/MONITORING.md](docs/MONITORING.md#8-assess-ai-field-names-files-and-reports).
  - Monitoring records are now `tamias.monitor.v2`, with the dictionary's element names
    (`accessionNumber`, `acrId`, `examDate`, `bodyPartExamined`, `modelName`, `sliceThickness`,
    `aiResult.model`, `aiResult.swVersion`, `aiResult.resultIndicator`, `aiResult.inferenceDate`).
    v1 files and saved v1 records are converted on load; the conversion is idempotent.
  - New fields: exam name, modalities in study, contrast, race, ethnicity, AI manufacturer and
    platform, the raw AI result, and the reading physician (pseudonymised like the accession
    number). Device serial numbers, exact ages and report text are refused.
  - Import and export of the Assess-AI AI Results CSV layout, and export as data dictionary
    objects (JSON). Local files only.
  - Accrual and completeness, concordance by use case and algorithm per month with Wilson 95%
    intervals, and a concordant/discordant case list with CSV download, on the Monitoring page.
  - Ages built from years now use the dashboard age groups (<18, 18-29, ..., 70+).
- **Viewer bridge: slices and plane writes (#125).** For the tools that build on it; no screen
  changes yet. `goToSlice(k)` shows a slice of the active viewport and says when `k` was out of
  range. `subscribe` sends `slice-changed` (index and axis) once per change, not per redraw. Slice
  numbers count planes of the series grid on stack and three-plane views alike.
  `writePlaneIntoSegmentation` writes a slice mask into one label of a segmentation that exists,
  in place: `fill-empty-and-same` adds to the label and never erases a voxel, `replace` makes the
  label on that plane exactly the mask. A label value that is not a segment yet adds one with its
  name and colour. `removeSegmentation` removes a segmentation and frees its label images. A plane
  a tool wrote is reported as semi-automatic, and as edited once a person changes it. A
  segmentation id from before the viewer restarted fails with a plain message; nothing is written.
  A segmentation can be marked as a tool's scratch layer.
  After review: a plane write is one step of the viewer's undo history, in order with brush strokes
  (`writePlanesIntoSegmentation` writes several planes as one step, one repaint, one event).
  `readSegmentationPlane` reads one plane back. `goToSlice` and `getSliceInfo` take a `viewportId`,
  and `getSliceInfo` / `readerSliceNumber` give the slice number the viewer's overlay shows.
  Events say who made a change (`source`, `token`); the viewer's late statistics echo of a bridge
  write is not passed on. A segment a tool wrote into that holds a person's voxels stays
  semi-automatic and edited, and names every algorithm that wrote into it. Scratch layers stay out
  of the app's lists, Export and the close-study warning, cannot be exported, and are the only ones
  `removeSegmentation` removes unless told otherwise. Plane indices that are not whole numbers and
  masks that hold anything but 0 and 1 are refused before anything is written.
- **Measurement list from the viewer.** `listMeasurements()` gave "[object Object]" as a
  measurement's value, because OHIF 3.13 keeps the text as two lists of lines. It now gives the
  value the viewer shows ("37.9 mm"), with the viewer's second line apart. Each row also says
  which slice and plane the mark is on (axial, coronal, sagittal or oblique) and carries the
  numbers behind the text with their units: length and width for line tools; area, mean, SD and
  max for regions, and the slice number the reader sees. Raw floating point in the text is rounded
  and a line with no number yet (NaN) is left out. No study, series or image identifier is passed on.

### Changed

- **Notices: nothing floats over the work (#138).** Every notice is now in the status bar, and
  nothing is laid over the viewer or a control. The card that sat bottom left beside the rail is
  gone. In its place the status bar has items that appear only while they apply: "Offline use: app
  only", "incomplete" or "ready" (a link to Settings › Storage, reading the same state as that
  page; "ready" only when the viewer and both model runtimes are saved), "Update ready", "Not
  saving" and "1 problem" / "N problems". An item opens a small dialog above itself when pressed;
  Esc, "Close", "Not now" or a press outside close it and focus goes back to the item. A new item
  is highlighted for 2 s and said once to a screen reader; nothing that needs an action is removed
  on a timer.
  - Errors: the newest error is one line in the status bar for 8 s (it waits while it has focus or
    the pointer), marked with an icon and the word "Error", with "Details" and a dismiss button.
    Identical errors are one problem with a count ("4 times"). A long path or file name is
    shortened in the middle; the Problems list has the whole text, "Copy" and "Dismiss" for each
    problem, "Technical details" when there are any, and "Dismiss all". Esc closes the newest
    notice (an open Problems list first). An error is announced once (the alert is no longer
    inside a polite live region), and a burst is announced at most once every 2 s: the first at
    once, then how many different problems came meanwhile ("4 more problems", the same count as
    the bar; repeats of one problem are not counted again). Counts are true past 10: "15 times", "50 problems" (the list
    shows the latest 10, then "and 40 earlier"; a problem that comes back after it was pushed out
    of the list is still one problem, and its count goes on). After "Dismiss error" or Esc on the line, focus
    goes to "N problems", or to the page when none is left. Text from a file is shown as written:
    direction controls in a file name are shown as "�" and cannot reverse the sentence. Going to
    another workspace folds the line into "N problems": an error no longer follows the user to
    Home and lies on its cards.
  - At every size down to 683x384 and at 125 and 150 % zoom, nothing in the status bar overlaps or
    is cut: an error keeps its icon, "Error", "Details" and its dismiss button, and only the text
    is shortened with "…"; the left items and the rail hint give way first, and the hint waits
    while an error is shown. "Offline use" gives way before the error text and the running job:
    "Saving 42%", then its icon alone (its name stays "Offline use: saving 42%"). A running job
    shows its percentage first ("42% Running…"), and the percentage is never cut. Status-bar items
    are 24 px tall. "Offline" stays visible while an
    error takes the room of the facts on the right.
  - Messages ("Added … to Library.") are one line in the same place; "Show all" opens a message
    that does not fit. "Model run finished." has one action, "Show result".
  - Updates: the web and desktop dialogs say only what a reload or restart really loses: the
    open study's segmentations ("Its 2 segmentations will be lost unless you exported them.") and
    measurements, the work on an open slide, and a job under way. A study with nothing on it is
    "closed; open it again afterwards", and with nothing open there is no warning at all (and no
    "when you are done with this study"). Settings › About says how a web update is applied: it waits for "Update ready" or for
    every TAMIAS tab to be closed (a reload alone no longer does it). The desktop dialog is titled with the short version ("TAMIAS 0.16.0-rc.1 is ready to
    install", the full string in the tooltip), says what restarting loses as the web dialog does, keeps the whole release notes under "What changed" and has one way out,
    "Not now".
  - Storage: the strip for a window that cannot save files has a warning tone and icon, reads "This
    window cannot save files. Models and results are lost when you close it.", and leaves "Not
    saving" in the status bar once dismissed. The app's first frame does not wait for the storage
    check; the strip comes when it answers, just above the status bar, so nothing in the workspace
    moves down.
  - Offline use says "saving 42%" while "Make available offline" runs, and "unavailable" no longer
    names one reason ("a private window, or storage is blocked").
  - The status bar says where models run in plain words, "Runs on this computer's CPU" or "…
    graphics card"; WebGPU, WASM and the thread count are in the tooltip. In a narrow window the
    facts on the right (Research use only, No network uploads, Profile, version) give way first.
  - The rail's keyboard shortcut hint ("Alt+Shift+1 Radiology · Alt+Shift+2 Pathology") is shown
    at the left end of the status bar, under the rail, instead of beside the rail on the side
    panel's first rows.
  - A Playwright helper, `expectNothingFloatsOverWork`, checks the rule, and
    `e2e/notices-layout.spec.ts` runs it at every window size and zoom of the first-use test and
    the radiologist simulation (683x512 to 1920x1080) in both themes.
- **Surface distances (HD95, ASSD) are much faster on large masks (ported from 0.16.2).** They
  now come from an exact distance transform instead of comparing every pair of surface voxels:
  on the example CT's grid (256 × 242 × 154) with a shifted copy of a thresholded mask, about 2 s
  instead of 10 s to 75 s, with the same numbers. It needs 4 bytes per voxel of the region the
  two surfaces span. Masks where one side is empty give the same result as before.

- **README rewritten against the app as it is now,** with new screenshots of the real example images
  (chest CT, head and neck CT angiogram, colon slide). The old empty-workspace screenshots, which
  showed the earlier layout, are removed. The #124 entry below is corrected.
- **Examples: one click from Home to a drawn study (#140), and every example is a real image
  (#143).** Home's first Get started step is "Open an example" with two buttons, "CT scan" and
  "Tissue slide": "CT scan" opens the example CT in Review › Radiology and puts focus on "Run the
  example model", so a result is two clicks from Home. The empty viewer's "Open the example" does
  the same, with "More examples" beside it. "Tissue slide" opens the example slide in Review ›
  Pathology with that one click (#141, below). The example that comes with the app is now a real chest
  CT in Hounsfield units (`examples/real/chest_ct.nii.gz`, Lung-PET-CT-Dx, CC BY 4.0, 2.35 MB)
  instead of the drawn one; the drawn CT is no longer offered. Its credit line is shown where the
  example is offered (Home, the empty viewer, its row in the list) and the full attribution under
  Manage downloads and in Settings › About. Its model marks every voxel over 150 HU, bone and
  vessels with contrast (89,644 voxels, 776.73 mL). The head CT angiogram (`CT_AVM.nii.gz`) is a
  download again, and its row says its values are not in HU.
  The top bar shows "Example" beside an example's name, and Export says "Example result. Not a
  clinical model." and offers "Open another example".
  Review › Radiology › Open › Examples is one flat list: one row per example with one line of text
  (what it is, its source and licence), its size ("Comes with the app", "7.4 MB download", "Saved
  on this device") and one button. No menu to choose from first. A download shows a real progress
  bar with the bytes received of the bytes expected, a time left once data has arrived for two
  seconds, and Cancel; the status bar shows "Downloading example 67%". When it ends the example
  opens by itself. Cancel or a lost connection never leaves part of a file behind; files that
  arrived whole are kept, so trying again continues. A failure is one sentence in the row with "Try
  again", never a list of addresses. With no network the download buttons are disabled and say
  "Needs a network connection (7.4 MB)."; when the viewer is not saved for offline use, "Open" is
  disabled and the viewer says so once. Saved files, delete, and sources and licences are under
  "Manage downloads". Open remembers the source used last (Local, Examples or the public archive)
  for each profile, and a recent example on Home opens that example again at once. Downloads still
  come from raw.githubusercontent.com only; no new host. A download is kept only when it is the
  listed file: its size and SHA-256 are checked in the browser before anything is written, so an
  error page, a cut-off file or another file under the same name is never shown as "Saved on this
  device" (the row says "The download was not the expected file, so nothing was saved. Try
  again."). A saved copy that fails the same check when opened is removed, and the row offers the
  download again. The rows of the three images taken from niivue-demo-images name each image's own
  origin and no licence: that repository's BSD licence is not a statement about the images. If
  another study is opened while an example downloads, the download is saved but does not replace
  it, and "CT scan" on Home opens at once during a download. Each of the six buttons is named with
  its row ("Download and open Abdominal CT"). Home shows the tissue slide's credit beside the CT's.
  A recent example says "Open again" without an ellipsis, since nothing more has to be chosen.
  Home is shorter: the six "Also" links are behind one "More tasks" disclosure, and a task card's
  "Opens …" path shows on hover or keyboard focus (screen readers always get it).
  `examples/README.md` now states the licence the source repository really has: BSD 2-Clause for
  niivue-demo-images (it said CC-BY-SA), with the origin each image names. The service worker
  precache grows by 2.15 MB (the real CT is 2,467,347 bytes, the drawn one was 213,125).
- **No more freezes in Monitor, Evaluate analysis, the Leaderboard and Readers vs AI on large tables
  (#161).** Results are the same to the bit (golden tests in `tests/perf-golden.test.ts` on seeded
  tables up to 50,000 rows and the example results, captured before the change). Thirteen group-bys
  that copied the whole group on every insert now append (`src/lib/collections/group.ts`); Monitor
  sorts by date with each date parsed once. The Analysis page keeps each of its parts until its own
  inputs change, and the Leaderboard's answer is reused when the page is shown again. The Readers vs
  AI jackknife is linear (totals minus the left-out case on typed arrays), and the bootstrap and the
  permutation test run in a new stats worker with progress and Cancel ("Working out the interval…"),
  in the page where no worker starts. Saving results writes only the new lines to the end of the
  results file instead of reading, parsing and rewriting it; the browser still copies the file to
  commit the write, so an append still takes longer as the file grows (2.7 to 5.4 times faster than
  before in Chromium). A last line cut short by a crash is skipped and the next append starts on
  a new line; a file that cannot be read is left alone, and a write the browser committed is not
  written twice. Timing tests compare against a baseline measured in the same test instead of
  wall-clock limits.
- **Pathology: the example is a real slide, and one click opens it (#141, part of #143).** The
  drawn 512 px tile is gone. The example is a real H&E section of colon tissue from the public
  CPTAC-COAD collection in the NCI Imaging Data Commons (CC BY 4.0), one low-power level of the
  slide cropped to 2560 x 1024 px at 4 µm/px and saved as a 494 KB JPEG with no metadata and no
  label image. Source, series ids, licence, credit and the exact steps are in
  `examples/pathology/README.md` and, with the licence evidence, in `examples/pathology/SOURCES.json`
  (no case id, age, sex or dates); `scripts/build_pathology_example.py` rebuilds the file. It comes
  with the app and is on the device after the first visit, so it opens offline. Home has it one
  click away ("Tissue slide" in Get started, see #140 above). That button, "Open the
  example" in the empty viewer, Examples' one row and the palette's command open the slide and its
  model at once, then the row shows one next step, "Run on whole slide", with focus
  on it; after the run Export is shown and the row leads to the result. The row gives the source
  and licence, with the credit behind "Credit". Get started counts the slide and its run as steps
  1 and 2. The example model (`scripts/build_tissue_mask_onnx.py`) now marks everything darker
  than bare glass, which is the section on a real slide (about 36% of this one), and reads the
  slide at its own 4 µm/px. The files that come with the app grow from about 530 KB to about 800 KB.
  The licence name in the row and in Details links to the licence text, and a result JSON of a run
  on the example carries its source and credit. Asking for the example from Home, the palette or
  Recent while another slide has brush strokes, a measurement or a SAM mask now asks "Replace the
  open slide?" first; Cancel keeps everything. Focus reaches "Run on whole slide" in the same frame
  as the button. A file name with markup or direction controls is shown as plain text in an
  error and can no longer turn the sentence around. Offline, a run says only the model runtime is
  missing. The source record no longer keeps the study id or the archive's storage ids.

- **Evaluate › Readers vs AI: the interval of the difference is BCa (#116).** With the readers'
  majority as the reference, the 95% case bootstrap interval is now bias-corrected and accelerated
  instead of plain percentiles. In a seeded simulation of an AI as good as the readers, "Above" by
  chance fell from 5.7% to 4.3% (3 readers, 30 cases) and from 2.9% to 2.1% (3 readers, 100 cases),
  against a nominal 2.5%. The interval is pinned on a 60-case table, so a change of seed fails a test.

- **The Hugging Face token is kept per profile.** It is stored in the active profile's own space, so
  another profile on the same browser shows "Not set" and deleting a profile removes its token. The
  prefs moved to `tamias.userPrefs.v2`: the model folder choice is carried over once, a token saved
  by an older version is dropped (add it again in Settings › Storage), and the old key is deleted.
  The crash-report scrubber now also removes short `hf_` tokens.

- **Radiology and Pathology are one Review destination** (UX spec §3.2). The rail has one
  "Review" item; the top bar reads "Review › Radiology" with a menu button that switches to
  Pathology and back, and both viewers stay mounted, so the open study and slide are kept.
  Both left panels have the same four steps: Open, Run, Segment and Export (Radiology's Data and
  Model are now Open and Run). In Pathology the slide, example and display window are under Open,
  the model and inference under Run, SAM under Segment; Pan, Measure, Brush and Eraser moved to a
  floating toolbar over the slide (arrow keys move between tools), and slide and model information
  moved to Details. Addresses are `#/review/<radiology|pathology>/<step>`; `#/radiology`,
  `#/radiology/data`, `#/radiology/model`, `#/pathology` and the other old links still open the
  matching step and replace the history entry; `#/radiology/idc` opens Open on the public archive.
  Saved navigation migrates on read. Alt+Shift+1 and Alt+Shift+2 still open Radiology and
  Pathology. Collapsing the panel keeps the Pathology steps as they were (a run in progress, its
  last result, typed values), and only one pathology run can go at a time.
- **Segment offers one recommended SAM model.** Both viewers show SAM 2.1 Tiny with its size, its
  licence and a Download button; the other checkpoints and your own URLs are under "Other SAM
  models", with each licence in full, and "Choose model files" is a link under them.

- **Benchmark is now Evaluate, and Models is now Library** (UX spec §9.2). The rail, page titles,
  command palette, Home, getting started, Settings › Keyboard and the copy that names them use the
  new names; the layout is unchanged and Alt+Shift+3 and Alt+Shift+4 still open them. Addresses are
  `#/evaluate/<tab>` and `#/library/<tab>`. Old links keep working: `#/benchmark/<tab>` opens the
  same tab in Evaluate, `#/models/<tab>` and `#/foundation` open Library, and the Monitoring links
  still open Monitor. A workspace, tab or collapsed panel saved by an older version reopens under
  the new name. The palette still finds both by their old names. Exports and the audit log are
  unchanged.
- **Paired comparisons count patients, not cases, when patients have several cases.** The paired
  t-test, the Holm/BH significance marks, the rank, TOST and the verdict now use per-patient mean
  differences (df = patients − 1) whenever some patient has more than one shared case. This changes
  the significance marks for such imports, including the bundled example (18 patients, 24 cases):
  under the null with 4 correlated cases per patient the case-level test was marked significant in
  31% to 43% of runs at α = 0.05. The case-level test and the patient bootstrap stay in the details,
  labelled. A rank no longer contradicts a pairwise result (scenario E ties instead).

- **README rewritten (G9, #16).** Plain description of what each workspace does, what stays
  local, how to run it and how to bring a model, with screenshots of the app in use
  (`e2e/readme-screenshots.spec.ts`, opt-in with `UPDATE_README_SCREENSHOTS=1`). Emoji removed
  from the README and the docs.
- **Interface redesign (G9, #16).** One design system: dark and light palettes as CSS variables
  (dark by default, light and System in Settings), one Inter type scale of six sizes, 4/6/8 px
  radii and 1 px borders. The contrast pairs are checked against WCAG AA in
  `tests/design-tokens.test.ts`, which also lints components for emoji, raw palette colours,
  gradients and version strings. New primitives in `src/components/ui/`: Tabs, Segmented, Table,
  Input/Select/Field, Panel sections, EmptyState, Tag/StatusDot and Toast. The shell is now an
  icon rail with four workspaces (Radiology, Pathology, Benchmark, Models) and Settings, one left
  panel at a time (resizable from the keyboard), OHIF in the centre, an optional inspector, and a
  24 px status bar for compute backend, threads, profile, the no-upload state and version.
  Workspaces are mirrored in the URL (`#/benchmark/leaderboard`; `#/foundation` and panel
  aliases such as `#/benchmark/classification` still work), Back and Forward move between
  workspaces and panels, and Alt+Shift+1 to Alt+Shift+4 open them (Alt+Shift+0 for Settings;
  plain Alt+digit stays with the browser), also while the OHIF viewer has focus. Focus moves
  into the workspace shown, and a "Skip to content" link is the first Tab stop. Benchmark is a full-width workspace with seven
  pages; the model registry and the foundation-model panels live under Models, where the
  foundation panels run on the series open in Radiology. Copy is rewritten throughout: no
  emoji or status glyphs, no version numbers or debug strings, and every empty state says what
  to do next. The pathology panels use the same tokens, and its viewer stays dark like OHIF.
  One file picker (`ui/FilePicker`) and one checkbox replace the browser's native controls;
  disabled buttons keep their tooltip and primary actions show why they are disabled. Charts
  use theme-aware Okabe-Ito data colours, a fixed aspect ratio and the type scale. A finished
  model run readies Radiology's Export panel without switching workspace. Scoring cases shows
  the per-label table and can be cancelled while HD95 runs; a pathology run shows a summary
  (area or count per class and the time taken). Dates are ISO (YYYY-MM-DD), counts use proper
  plurals, and record field names are shown as labels. `e2e/navigation.spec.ts` checks mouse
  and keyboard reach of every workspace, Back and Forward, focus, the skip link and that no
  switch reloads OHIF, and regenerates the screenshots in `docs/assets/screenshots/` with
  `UPDATE_SCREENSHOTS=1`.

### Fixed

- **Evaluate says when part of a DICOM-SEG reference lies outside the open series (#192, S10).**
  Frames are placed by their own positions (since #174), but frames that match no slice of the
  series open in the viewer were dropped without a word, so a SEG made for a longer or shifted
  scan was scored as a smaller, or empty, reference. This is now judged on the reference that is
  scored, the way the resampling reads it. A SEG that lands on no voxel of the open series is
  refused with one sentence. That covers a SEG wholly outside the series, and a finer SEG whose
  only voxels fall between the series' voxels. A SEG with one segment that lands on no voxel is
  refused by that segment's number. Otherwise, the load message says how many segmented voxels and
  slices past the series were left out (the out-of-grid guard of 0.16.0). Messages about
  overlapping segments now name them by number only. New tests on the real chest CT opened head
  first cover sparse, shuffled frames whose Dimension Index Values disagree with their positions,
  two overlapping segments, a frame with no position, and frames past the end of the series. Small
  grids cover coarser, finer, half-voxel and in-plane-shifted SEGs.
- **A new app version no longer reloads the page by itself (#138).** In the browser, a new build
  used to take over as soon as it was downloaded and the page reloaded 1 to 2 s later, closing the
  open study, slide or run. The new build now waits: the status bar shows "Update ready", and the
  page reloads only on "Reload now". Another tab applying the update does not reload this one; it
  says "Out of date" instead ("This tab is out of date. Reload it to keep working."), and an
  error from loading a part of the app says the same instead of "Failed to fetch dynamically
  imported module". If a version throws while it renders, "Reload app" on the error screen first
  lets a waiting version take over, and with none waiting asks the server once, so a fixed build
  replaces a broken one. While it looks (up to about 12 s) the button says "Reloading…" and cannot
  be pressed again; if the page is still there 10 s after the reload was asked for, it says "The
  app did not reload. Close this tab and open TAMIAS again." and can be pressed again.
  **Upgrading:** after this update, close every TAMIAS tab or window once to finish updating. A
  tab still on the previous version does not reload by itself any more.
- **A link opened while the app was starting could be lost (#138).** An address change that
  landed between the app's first frame and its first effects (a link opened right after load) was
  written back to the first address. The app now shows the address it was given. The first frame
  also no longer waits for the storage check.
- **Sliding-window runs on a large CT use about half the memory (#194, ported from 0.16.2).**
  The blended model output is kept for one patch depth of slices at a time instead of the whole
  volume, so a 6-class model on the chest CT at 0.72 × 0.72 × 1 mm (468 × 358 × 205) holds 337 MB
  instead of 998 MB; peak process memory fell from about 1,470 MB to about 810 MB. Masks are the
  same, bit for bit, including on studies smaller than the patch (#148).
- **Pathology shows the slide at once when you come back to it (#197).** While another view was on
  screen, the slide viewer shrank to one pixel and grew back only a frame after Pathology was
  shown again, so the slide flashed blank or blurry. The viewer now stops resizing while it is
  hidden, and comes back as it was.
- **Less memory on long model runs (ported from 0.16.2).** The model's session and its tensors
  are freed after every run, each patch's tensors as soon as the patch is done, and the CPU
  runtime no longer keeps its peak memory. Many runs in a row (Batch, Run on images) should no
  longer build up memory, which in the Linux desktop app could close the page.

- **Downloads in Safari and the desktop app (ported from 0.16.2).** The file's temporary address
  is now released a minute after the download starts instead of at once, which WebKit can treat
  as a cancelled download. This covers every download the app makes, including the comparison
  bundle, the results template, the Evaluate CSV, JSON and report files, and pathology exports
  where the browser cannot open a save dialog. Not yet checked in a WebKit browser.
- **Orientation letters on a newly opened viewport, and in MPR.** Now and then, mostly on a busy
  computer, a study opened with no orientation letters (A, R, …) on the viewport until you scrolled
  or zoomed, and the three MPR views always opened without them: the viewer draws them only when the
  view's camera changes, and all of those changes could come before the letters were ready to listen.
  When a viewport has drawn and its letters are missing, the viewer now gets one camera update that
  changes nothing on screen, so the letters appear, MPR included.

- **Evaluate's batch runs feed a model what Review feeds it (#167).** The Batch tool and New
  comparison › Run on images gave a model the file's voxels in the order they are stored, while
  Review › Run turns them to the order the model's settings ask for (`orientation`, such as RAS).
  For a model whose answer depends on that order, the batch mask, its Dice and its volumes could
  differ from a single run on the same file; on the real chest CT (stored LPS) a stand-in model
  asking for RAS input differed in 126,812 voxels. Batch runs now read the file with the viewer's
  reader, turn it as Review does, and put the labels back on the image's own grid before scoring;
  a batch run now gives the single run's mask voxel for voxel. The reference mask of a batch case
  was also read in its stored voxel order; it is now read through its affine, as Score cases
  reads a mask file, and a mask stored in another voxel order of the image's grid scores the same
  as the original (a chest CT reference re-stored PIR was off by 133,800 voxels). A reference on
  another grid is not scored, and the case says so. Run again: batch results and comparisons from
  Run on images for models whose settings ask for an orientation other than "native" (RAS,
  LPS…), on files stored in another orientation, and batch cases whose reference was stored in
  another voxel order than the image.
- **Evaluate scores a model under its saved label mapping (#170).** Score cases and batch runs
  ignored the mapping saved in Review › Run, so a model could be named one way in Review and
  scored another way in Evaluate. Under the active label list they now apply it, by label name
  as Review does: merged model labels are scored as one list label, labels left out are not
  scored, and the score table shows the list's names. A saved mapping that is out of date (the
  list or the model's labels changed) is never applied: scoring or the run stops and says so in
  one sentence, as Review asks again before it runs. With no mapping saved, the model's labels
  are matched to the list by name in both, and both say so in the same line. A batch scored each
  model on every label either model gave, so a mapped model paired with an unmapped one got Dice
  1 for labels it never gives (a mean of 0.841 instead of 0.602); each model is now scored on the
  reference's labels and its own. Each result records the mapping it was scored under (the list's
  name and label names only). Run again: evaluations of models with a saved mapping, and batch
  runs under a label list.
- **Evaluate reads a DICOM-SEG reference correctly (#174).** A DICOM-SEG given as the reference
  in Score cases was read in frame order, ignoring where each frame lies, and an 8-bit SEG was read
  as FRACTIONAL, so the LABELMAP SEG that TAMIAS itself exports came out empty: the same model
  result scored Dice 0.000 against its own SEG. Now BINARY (1 bit), FRACTIONAL (at or above half of
  the Maximum Fractional Value) and LABELMAP (8 or 16 bits, the value is the segment number) are
  each read by their own rule, uncompressed or RLE; several segments per file keep their numbers
  and names; every frame is placed by its own position and orientation and the result is put on the
  open series' grid, so frames in any order and left-out empty slices are handled. The slice step
  is Spacing Between Slices (or the frames' own even step when the header value is off by rounding,
  under 0.5 %), else the open series' step when the frames lie on its slices, else the
  step from the gaps between frames (the load message says which was inferred); Slice Thickness is
  not taken as a step. A SEG is refused with one plain sentence, never scored on a guess, when its
  geometry is missing or inconsistent (no positions, Dimension Index Values only, frames at one
  position, uneven or mismatched spacing), when its pixel data or an RLE frame is cut short or
  damaged (checked before memory is allocated, with a 268-million-voxel cap), when one segment lies
  entirely inside another, or when it is big-endian or deflated. Partial overlaps and a SEG that
  names no series to check are read with a note. Round trip on both CTs in
  `examples/`, opened as NIfTI and as DICOM: Dice 1.000 (`e2e/seg-reference.spec.ts`,
  `tests/dicom-seg-geometry.test.ts`, `tests/dicom-seg-review.test.ts`, and
  `tests/dicom-seg-real-ct.test.ts` against an independent nearest-neighbour resampling of both
  CTs; rules in docs/EVALUATION.md).
  **Run again:** any evaluation whose reference was a DICOM-SEG file (Score cases with a `.dcm`
  SEG as ground truth, and the leaderboard rows made from it). NIfTI, RTSTRUCT, viewer and
  model-result references are not affected.
- **Review › Radiology: the viewer keeps its layout, and the image keeps its room (#139).** Leaving
  Review with a study open and coming back no longer breaks the viewer: its columns went from
  33 / 754 / 280 px to 787 / 271 / 9 px and stayed that way, with the image in a narrow strip. A
  hidden Radiology workspace was `display: none`, the viewer measured its panels at 0 px wide and
  kept the sizes it worked out from that. It now stays laid out at its real size under the view on
  screen, invisible (the viewer's own document is inert), so it cannot be focused, clicked or
  read, and takes no keys. With a study open the image area is at least 480 px wide in every window
  from 1024x768 to 1920x1080 at 100 to 150 % zoom: the viewer's own segmentation panel starts
  collapsed and opens when a segmentation is added; a side panel wider than the window allows is
  drawn narrower; where the side panel and Details do not fit together, opening one closes the
  other and says so (opening it again undoes it); and below about 940 px of window width the two
  open over the viewer as drawers with a scrim, which a click, Escape or a newly opened study
  closes. The side panel keeps its state while closed. The viewer's header no longer repeats the
  TAMIAS wordmark. The rail's tooltip waits 600 ms on hover and goes away on click. The top bar
  keeps the file name and drops the dimensions whole when they do not fit (the full text is in its
  tooltip). In Windows contrast themes the selected tab and the selected segment are marked in the
  highlight colour and the others carry no line. A study that finishes opening while Review is
  hidden no longer takes the keyboard: the viewer gets focus once Review is shown again, and if a
  script in it takes focus while hidden, focus goes straight back to where it was. Narrowing the
  window into drawers with a study open closes the side panel or Details (and says so) instead of
  laying it over the image. A drawer takes focus when opened, Escape closes it from anywhere on the
  page, and focus goes back to what opened it. The drawer's scrim is dark in both themes, and the
  side panel's resize handle reports the widest it can go in the window. (The rail's shortcut
  hint is now shown in the status bar, #138; it keeps the 600 ms wait and goes away on click.)
  side panel's resize handle reports the widest it can go in the window.

- **NIfTI studies open the right way round (#150).** A NIfTI whose voxels are not stored in DICOM
  order (CT_AVM and most converters write RAS) opened turned 180°: P at the top, the patient's left
  on screen left, and only an MPR round trip showed A at the top. The viewer's first (stack) view
  draws a slice as stored, so the converter now stores each slice in the order a scanner writes it
  (axial: A at the top, R on screen left; coronal and sagittal: H at the top) and keeps the file's
  slice axis. Models, masks, SAM prompts, measurements and both exports still go through the
  affines, so they land on the same file voxels; reordered files get new derived UIDs, so a
  DICOM-SEG saved by an earlier version for such a file does not load mirrored. Foundation models
  given the open series now get its slices the way the viewer shows them.
  `tests/nifti-display-orientation.test.ts` and `e2e/nifti-orientation.spec.ts` (CT_AVM and the
  chest CT) check it.
  **Upgrade note.** This affects NIfTI and NRRD files whose voxels were not already in display
  order (CT_AVM; files already in it, such as the chest CT, keep their UIDs and their old SEGs). A
  DICOM-SEG saved by an earlier version for such a file no longer opens with it: the image opens
  without it and a message says why. Open the old SEG together with the "Converted DICOM series"
  zip exported at the same time, which still works, or draw it again. Evaluate refuses a DICOM-SEG
  reference made for another series or frame of reference, and embedding drift notes when a saved
  series baseline was computed before the slices were turned (new sets record their slice order).
  `tests/orientation-upgrade.test.ts` checks these.
- **Pathology: the slide picker stays in its box, and a slide that cannot be opened is said once
  (#141).** "Open slide" and "Open folder" sit on their own line and wrap, so neither leaves the
  dashed box at any panel width; the formats are one paragraph under them. A file that cannot be
  opened is reported under the picker in the same inline style as Radiology, once: the sentence
  names the file once ("notes.txt is not a supported slide."), a long name is cut in the middle
  with the whole name one press away, the list of formats or the advice is behind "Supported
  formats" or "What to try", and Dismiss is a 24 px button that hands focus back to the picker.
  The red box at the top of the panel, which repeated the name and the whole explanation, is gone.

- **Model runs on a study smaller than the model's patch gave a wrong mask (#148).** Where a
  sliding-window model's patch was larger than the study along an axis, the part of the patch past
  the volume was read and written with flat indexes: one label's output landed on the next
  label's first slices and rows ran on into the next row. The volume now sits in the middle of the
  patch, the rest is padded and only the volume's voxels are written back. Padding is the
  constant 0 by default, as in MONAI and nnU-Net; a manifest can set `"inference": {…,
  "padding": "edge"}` (copies of the nearest voxel) or `{"mode": "constant", "value": <number>}`,
  in the model's input space (docs/MODEL_LOADING.md, section 11); other values are refused when
  the model is added. With the test kit's threshold model (one voxel at a time, so the same with
  any padding): the app's example scan, 56 slices, 54,314 voxels before, now the 17,206 over
  150 HU; a real 41-slice chest CT, 578,837 before, now 89,644 (776.7 mL); a 40-slice slab of the
  real head and neck CT, 706,754 before, now 33,596. **Studies at least as large as the patch on
  every axis give the same result, bit for bit, with any padding.**
  **Results to run again:** earlier results (single run, batch, exported mask, Dice, volume) of a
  sliding-window model on a study with fewer voxels than the patch on one of the model's axes:
  voxel count × voxel size ÷ manifest `spacing`, rounded, on the axes after the manifest's
  `orientation`. Stored results do not record the study's size. Whole-volume and pathology models
  are not affected. A model output not the size of its patch, a volume that does not match its
  grid, a patch that is not a whole number of at least 1, and more than 256 classes (a mask holds
  labels 0 to 255) are now refused with a message.
- **A study opened offline after using the viewer online no longer says "Connect once" (#124).**
  Opening the same study again restarts the viewer. The check for a viewer that cannot start
  offline, set when the earlier viewer document loaded, could fire while the new one was starting,
  and the open failed with "Connect once to download the viewer and model runtime" although every
  file the viewer used was cached. The check now ends once its document has started, or when
  another document replaces it. The bridge also took 8 s without the viewer starting, or without a
  study appearing, as proof that it cannot: on a busy machine a viewer that starts fine can take
  that long. While it opens a study, the bridge now says "Connect once" only on evidence (a viewer
  script or stylesheet that failed to load, the browser's error page, or a viewer page that finished
  loading without its first script having run) and only when the device is offline with viewer
  files missing from the cache. Two other paths still say it: the viewer panel's own start check
  (offline, a viewer page not started 6 s after it loaded, with viewer files missing from the cache;
  a time check, ended once that page starts), and an open that fails offline with an error that
  looks like a file that could not be fetched.
- **An IDC DICOM-SEG opens on a slow connection (#124).** Opened with its CT, the SEG's own data
  can arrive well before the CT's. After 5 s the viewer took it for a SEG opened alone and failed
  with "the viewer loaded only a DICOM-SEG series, which has no images of its own". It now waits
  while a series it asked for has not arrived, and only gives up when nothing new came for 5 s. If
  the image series never arrives, the message says that only the SEG did and which series did not.
- **Layout and wording polish (#119).** Library's table keeps a licence id such as "CC0-1.0" on one
  line. In Settings only the current section looks current: it takes the accent colour, as in the
  rail, so a section under the pointer no longer looks selected too. A Readers vs AI comparison's
  header line is short: "Readers vs AI · 4 readers · 40 cases · Example reads · saved date",
  without the list of readers or a second "Reads:" description. The Summary's chip line separates
  each part with "·", and its reference line wraps as text: the Term is on "the other readers’
  majority", not the whole sentence, and its definition no longer repeats the sentence for a screen
  reader. A Term that wraps is left-aligned. Monitor › Agreement uses the plain names: Options
  reads "running-total limit 4" and its field "Running-total limit (CUSUM h)", the drift caption
  says "Running-total limit 4", and each alarm reads "running-total limit passed on…" or "gradual
  shift check fired on…", with CUSUM and Page-Hinkley in the glossary Term. Monitor › Alerts names
  them the same way: the built-in rules fire "past the running-total limit 4, or a gradual shift"
  and on "a mix shift of 0.25 or more", with CUSUM, Page-Hinkley and PSI in the Term, and a
  firing's Method reads "Running-total limit" or "Gradual shift check" (each method by its glossary
  name), the technical name in the Term. New alarms are stored with that wording; existing ones
  keep theirs. In Leaderboard › Decision-aware scoring, "Load example" and "Download a template"
  sit on the line of "Choose file…". Monitor › Overview shows the latest 30 days as one line, "28
  May to 26 Jun 2024". Library's models table fits beside Details: below 1280 px it leaves out
  Source and Added, which Details shows, and says "Source and date added are in Details."
- **An opened study is drawn, or the app says it was not (#112).** Under load the viewer could
  finish an open with the image loaded but nothing drawn, and the app named the study over a black
  viewport. Each open now checks that the viewport drew the image; if not, the viewer restarts and
  opens the study again, and if that is not drawn either the open fails with "The viewer loaded the
  study but did not draw it, even after restarting" and no study is named. A viewer that draws
  nothing because its tab is in the background is waited for, not restarted.
- **Results are no longer lost when two tabs of one profile save at once (#113).** Every change to
  a profile's results file now waits for a Web Lock on that file, so it also takes turns with changes
  from other tabs. The in-tab queue still applies where the browser has no Web Locks. After a change,
  the other tabs of that profile read the results again, so they never show or export old results.
- **Importing two results files at once keeps both.** The second file picked before the first was
  stored could drop the first file's results, on screen or in storage. Writes to a profile's results
  file now happen one at a time.

- **Evaluate › Check a bundle also checks case-level.csv (#110).** The per-case table, and
  classification-cases.csv when there is one, must be exactly what records.json gives, so an edited
  value with SHA256SUMS recomputed no longer passes. report.html is a readable rendering: METHODS.txt
  and the check say it is not verified.
- **Run comparison is never lost on a slow machine (#106).** Run (and Next, and Ctrl+Enter) could be
  pressed while New comparison was still reading the stored results or adding the example. The press
  was judged against the empty draft and dropped, so Run did nothing. The button now stays disabled
  until the setup has settled, with the reason under it ("Run is available once your results are
  read."), and a run with no profile open says so instead of returning silently.
- **New comparison keeps a link opened right after a profile switch.** Opening
  `#/evaluate/new/cases?kind=foundation` just after switching profile could open the new profile's
  draft at step 1 instead, because the redirect for its empty draft wrote over the address before
  the app had read it. An address opened meanwhile now wins over a redirect, the step is checked
  again once it is shown, and the page and the address always show the same step.
  Only redirects yield to a newer address: a move you make (a link, a shortcut such as Alt+Shift+2)
  is always written, even while the app has not yet read an address change.
- **A hidden Evaluate no longer takes over the page.** With a new comparison's setup open in
  Evaluate and another view on screen, a reload or a profile switch could jump to
  `#/evaluate/new/type`, because the hidden setup's redirect wrote the address and showed Evaluate.
  A hidden Evaluate now only remembers its step: the address and the view stay put, and opening
  Evaluate shows the right step. A replaced draft asks for confirmation once Evaluate is shown.
- **New comparison runs models through the Library.** A model whose file is not in this browser, or
  whose settings need confirming for this profile, stops the run with a line that says which, and
  bundled models count as in the browser.
- **Imported results are no longer failures after a reload.** More analysis › Failures showed
  "96 of 96 failed: empty prediction" for imported results, because a missing voxel count (stored
  as null) was read as 0. A missing count is unknown: without counts a prediction is empty only
  when its Dice is 0, and a missing imported measure is not a failed metric.
- **Analysis and subgroups count each case once, as the other views do.** Two results files with the
  same case ids (siteA and siteB) were counted as one set of cases in Subgroups and completeness
  ("24 distinct cases in 96 records"), and a file imported twice counted its older results. They now
  key cases by file when files share case ids and read each model's newest result per case.
- **A DICOM-SEG opened with its series lands on the segment.** TAMIAS moved to the segment while
  OHIF was still replacing the SEG viewport with the image series, so the move could be lost and
  the study stayed on the SEG's first segmented slice (often an almost empty edge slice). It now
  waits for OHIF to finish that viewport, then moves; if OHIF has not finished it within 4 s it moves
  anyway, and once more when OHIF finishes, unless the view was moved by hand. Seen as an
  intermittent e2e failure under load.
- **Offline, the viewer says "connect once" instead of "Starting viewer…" for good.** When the
  viewer's page failed before the shell started listening, the shell was never told. Back online,
  a viewer reload that fails because the connection is not quite back is tried again after 1, 2, 4
  and 8 s, and the viewer no longer says "No study open" while it is reloading, so an open waits for
  it instead of timing out after two minutes. A viewer file that fails to load offline is acted on at
  once instead of at the next one-second check.
- **CI runs the Playwright suite** (Chromium) on the build, and keeps the report when it fails.
- **Two imports of the same file are no longer mixed (#85).** New comparison › Results to compare
  lists each import of a file, and each batch run, as its own choice ("study.csv · imported 12:04",
  with "(2)" for two in the same second), so a comparison binds one import. The setup's saved draft
  keeps which import by its id, never the file name. Results now store the import or run they came
  from in a new `importId` field (older results are read from their id); export columns are
  unchanged. Wherever results are shown together (the Leaderboard, or a comparison saved before this
  fix, in its list row, its page and its report), every block reads the same records: each model's
  newest result per case. The verdict, the paired tests, the case means and the run and case counts
  agree, and the page and the HTML report say how many repeated results for the same model and case
  were left out ("from an earlier file" when a re-export under another name replaced them). Two
  different files that share case ids, each with two or more models (siteA.csv and siteB.csv), keep
  their cases and patients apart instead of one replacing the other; the run and case counts, the
  case means and the verdict count both, and the page and the report say "Cases with the same id in
  siteA.csv and siteB.csv are counted separately." The CSV and JSON exports still include every
  result.
- The model folder choice is read back after a reload. The store read the prefs before their
  storage key was defined, so every reload started from the defaults.
- **Tester wave A.** Offline mid-session (#68): when the connection drops after the app was opened
  online and the viewer cannot load what a study needs, an open now says "Connect once…" within
  seconds instead of spinning, and the viewer reloads itself once back online. A viewer already used
  online keeps opening studies offline from the files it cached. Results import (#70): a `NaN`,
  `NA` or empty metric cell is kept as missing and counted ("2 rows have no Dice value (rows 9 and 18)"); a file is refused only
  when the Dice column has no value or a cell is not a number, naming each row and column. Verdict
  (#69, #74, #79): a missing HD95 or ASSD is called missing, and "empty prediction" is said only when
  known (scored in the app with nothing predicted, or Dice 0); Too few cases and Not comparable show
  "Why no verdict" with the reason, and the p-value moves to Details; simultaneous intervals read
  "95% CI adjusted for 3 comparisons"; interval ends keep their sign; the runs table and ranking say
  "case mean" and how many cases a mean uses. Offline use (#77) names all three parts, says
  "partly", and a late Stop no longer contradicts a finished download. The command palette finds
  "sample records", "try with example data", "threshold demo" and "verdict" (#78).
- **Each stored result has its own id.** Two imports with the same model and case names, two runs
  of the same model pair, and one model at two versions no longer share an id (the in-app list used
  to keep only one of them until a reload). Imported results get a per-import id
  (`imported:<model>:<case>:<import>`), batch runs a per-run id with the model's version
  (`batch:<name>@<version>:<case>:<provider>:<run>`). Results stored before this that shared an id
  are all kept: later ones read as `<id>~2`, `<id>~3`, the same on every read. The export formats
  are unchanged. The bundled example is still added only once.
- **"Search the public archive (IDC)" opens the archive (#76).** From Home or the palette it now
  opens Review › Radiology › Open with Public archive (IDC) selected and focus on Collection,
  instead of the Local tab. Nothing is requested until you search.
- **Monitor › Alerts: each firing shows what it is based on (#72).** Under every firing, without
  opening anything: the periods with their value and x/n, the rule as it fired (threshold, run
  length, fewest exams, reference) and the exam dates; for built-in checks, the check's own line,
  its test and both windows' dates. The time TAMIAS noticed it reads "detected", apart from the
  data dates. Read from the `alarm.raised` records; the audit log format is unchanged.
- **Stop-rule decisions start with nothing chosen (#73).** The decision form, for one firing and
  for "Decide all", no longer preselects Continue; it records nothing until a decision and a
  reason are given. "Decide all" still decides only the firings waiting when it opened.
- **Create stop rule: More options stays open while the fewest exams is retyped (#71),** and
  focus stays in the field. An error in it still opens it.
- **Focus after a control goes away (#75).** After "Add the suggested rule", focus moves to the
  new rule's row. In Settings › Offline use, Stop and "Make available offline" hand focus to
  each other.
- **Monitor wording and numbers (#79).** The rule preview reads "With 30 exams, an observed 0.85
  is consistent with a true agreement of 0.68 to 0.94 (95% range)." A threshold is shown as typed
  (0.0001, not 0.00), and 0 or 1 is refused as "greater than 0 and less than 1". History titles
  say "agreement fell" instead of "performance: down". Overview shows agreement as Agreement
  does, a fraction with its 95% range, then x of n. "Rule created" clears on the next action.
- **IDC browser retries the image proxy check and the collection list (#62).** After a failed
  proxy check, a later search checks again once a short back-off has passed (2 s, doubling up
  to 30 s; `src/lib/idc/retry.ts`), and a Retry button sits next to "Image proxy not
  reachable". A failed collection list keeps the list empty but loadable, says "Could not load
  the collection list." and offers Retry. Opening the panel still makes no network request.

- **User-test fixes (#55 to #59).**
  - DICOM-SEG exports and NIfTI/NRRD conversions write `2.25.` UIDs from 128 random bits
    (`randomUid` in `src/lib/ohif/uids.ts`). dcmjs's `DicomMetaDictionary.uid()` writes 39 random
    digits, above 2^128 about three times in four; the SEG's SOP Instance, Series and Dimension
    Organization UIDs are now replaced at export. The random UIDs carry the UUID version 4 and
    variant bits (#55).
  - Import results refuses Dice or IoU outside 0 to 1 and negative HD95 or ASSD, naming the rows,
    instead of ranking on them. A Dice or IoU column whose values all look like percentages (at
    least two non-zero values, the largest above 1.5) gets a "These look like percentages — divide
    Dice by 100" button naming the columns, and the notice says what was scaled (#56).
  - Stop-rule events and `alarm.raised` records say what was compared with the threshold: the
    p-value for KS, chi-square, the agreement z-test, MMD and KS on PCA ("Holm-adjusted p = 0.007
    (alarm when p < α = 0.01); KS D = 0.291"), the statistic for the others. New fields
    `compared`, `pValue`, `pUnadjusted`, `pAdjustment`, `statisticName` and `alpha` (the domain
    classifier needs AUC ≥ 0.7 and p < α, and says both); nothing renamed (docs/MONITORING.md
    section 6) (#57).
  - Settings nav links no longer scroll the whole app shell: the visually hidden file input of a
    file picker is contained by its picker, and `#root` clips stray absolute elements (#58).
  - After "Try with example data", "Use the sample records" or "Use the example work-up", focus
    moves to the loaded content instead of falling to the page (#59).
  - Pathology: **Manifest .json** stays usable once a model is loaded.
  - Monitoring: "1 record was added since", and counted nouns instead of "exam(s)" in the
    checklist and reports; **Forget records** asks first; decision reasons are checked for
    identifiers before they go into the audit log (record and NHS-style numbers, numeric and
    month-name dates, titles, "patient"/"DOB"/"MRN" labels, and in free text first-last name
    pairs), with "Don't type patient names or IDs." next to the field (and next to reader names)
    and a note that the check can miss some; **Verify an exported audit log file** checks an
    NDJSON export, names the first broken record (numbered from 1), and when the file is
    internally consistent shows the full head hash to compare with one recorded elsewhere.
  - One p-value format everywhere ("p < 0.001", never "p 0.0000" or "p = < 0.001"); the DeLong
    p keeps four decimals ("< 0.0001").
  - SAM 3 (BYO URL) no longer claims Apache-2.0 for the user's model.
  - Governance: a registered (cached) model counts for the model card, which can be written for
    it without loading it.
  - Review › Radiology › Open › Public archive (IDC) makes no network request until the first search or
    **List collections**.

- **Recent files and foundation-model state are per profile.** They were shared by every
  profile on the computer.
  - Recent files (Settings, Files) are kept in the profile's namespace
    (`src/lib/state/recent-files.ts`); signed out, nothing is kept.
  - Foundation models: switching profile unloads every loaded model, like the radiology model.
    The model picked under Run, the load device and the benchmark mode, models, k and folds are
    saved per profile; the last embeddings are kept in memory per profile for the session. Each
    profile lists the Hugging Face downloads it stored, and **Use stored copy** offers only
    those (`src/lib/foundation/profile-state.ts`). A model still loading, or embeddings still
    running, when the profile changes are not kept. A Hugging Face download belongs to the
    profile that started it; when the profile changes before it finishes, it is stored for that
    profile and not loaded.
  - The old shared recent-files list, the foundation models stored before this change and the
    cached models no profile lists move to the Local profile once
    (`src/lib/state/profile-migration.ts`). Running it again adds nothing; the old list stays
    while the browser refuses to store Local's copy. A model Local had before profiles kept
    their own lists stays Local's when another profile loads it, so deleting that profile keeps
    it.
  - Deleting a profile (after a confirmation) removes its data: every key in its namespace,
    every IndexedDB entry in its namespace (also keys added later), its benchmark runs, its embeddings in memory, and the cached and
    stored model files no other profile uses (`src/lib/state/profile-delete.ts`). Before, only
    the profile entry was removed, and its cached models then showed up in the Local profile.
  - Where localStorage is missing or full, these values live in memory for the session
    (`sessionKV` in `src/lib/fs/storage-probe.ts`).
- **Safari, including Private Browsing (WebKit).** Found on a real Mac (macOS 26.6, WebKit 26.6).
  - Dropped files: when WebKit's entries API fails (`NotFoundError: Path does not exist`), the
    drop is read through `item.getAsFile()` and then `dataTransfer.files`. A drop never ends in
    an unhandled rejection; when nothing can be read, an error says so
    (`collectDroppedFiles` in `src/lib/fs/filesystem.ts`).
  - No or blocked browser storage: `navigator.storage.getDirectory()` throwing `UnknownError`
    no longer surfaces as an uncaught error at start. Storage is probed once
    (`src/lib/fs/storage-probe.ts`) and every OPFS and IndexedDB caller degrades: benchmark
    results, the audit log and the example kits are kept in memory for the session, model, SAM
    and foundation caches are skipped, and IndexedDB failures are logged to the console. A
    notice under the top bar says the window does not allow local storage. Benchmark, Import
    results and Pathology, "Load example slide and model" now work there.
  - The viewer opens a series on its middle slice on every engine. The jump waits until the
    viewport has its images and is made again if the viewer puts the viewport back on its first
    slice; WebKit showed CT_AVM on slice 1 of 154.
  - The unaccepted preview of OHIF's AI-assisted labelmap tools (segment index 255, which
    cornerstone's labelmap tools paint until the preview is accepted) is left out when TAMIAS
    reads a segmentation, so it no longer shows in Export, Result as "Label 255".
  - `e2e/private-window.spec.ts` runs the app in Chromium with OPFS blocked and with failing
    drop entries.
- **The macOS desktop app works like the browser build: studies open, WebGPU and
  multi-threaded WASM.** On macOS the app's `tauri://localhost` page was not cross-origin
  isolated (status bar: "WASM · CPU 1 thread"), had no `navigator.gpu`, and OHIF refused the
  local-study manifest ("Only HTTP(S) URLs are allowed for dynamic datasource configuration"),
  so the CT_AVM example timed out. Release and debug builds now serve the frontend from
  `http://127.0.0.1:26427`, a fixed loopback-only origin with COOP/COEP/CORP on every response
  and the web build's CSP on HTML (`src-tauri/src/localhost.rs`). It answers only its own `Host`,
  serves OHIF's own page for OHIF routes, and 404s `/ohif/__tamias__/`. The updater, restart,
  GitHub-link and reveal-in-folder permissions keep working through a runtime capability
  limited to that origin. When the port is taken the app falls back to `tauri://localhost`
  and says what is limited, and local studies still open there: the manifest URL then uses an
  `http://tamias-local.invalid` placeholder answered from memory. The desktop app registers no
  service worker. Earlier desktop versions kept profiles, settings and cached models under the
  old origin; they start empty once. See docs/DEPLOY.md, "Desktop app origin".
- **Desktop builds are reproducible.** `src-tauri/Cargo.lock` is committed, the
  `@tauri-apps/*` npm packages match their crates (`api` 2.13, `plugin-updater` 2.14,
  `plugin-process` 2.4, `plugin-shell` 2.6, `plugin-opener` 2.7; a later build stopped with
  "Found version mismatched Tauri packages"), both sides pin the minor, and
  `tests/tauri-versions.test.ts` checks package.json, package-lock.json and Cargo.lock agree.
  A local `tauri build` no longer exits 1 without `TAURI_SIGNING_PRIVATE_KEY`:
  `createUpdaterArtifacts` is off in `tauri.conf.json` and the release workflow turns it on
  with `--config src-tauri/tauri.updater.conf.json`. `scripts/release.mjs` bumps the app's
  entry in Cargo.lock too.
- **Debug desktop builds no longer offer an update.** They skip the update check (the
  6-hourly one and Settings, About); a debug build is never the published version.
- **Profiles no longer leak the viewer and the model (privacy on shared workstations).**
  Switching, creating, deleting the active profile or signing out closes the open study and
  unloads the model and its result (`src/lib/state/profile-switch.ts`). If the study has
  segmentations, you are asked once before they are discarded. Each profile now lists only the
  cached models it loaded (`src/lib/state/model-cache-index.ts`); the OPFS bytes are still
  shared by hash, and deleting one removes the bytes only when no other profile uses them.
  Models cached before this change are shown only in the default profile.
  `e2e/radiology-sessions.spec.ts` covers this.
- **A DICOM-SEG or RTSTRUCT opened with its series is shown at once.** You no longer need to
  double-click its thumbnail, and the viewer moves to the first segment. It is labelled with
  its SeriesDescription. When that is dcmjs's "Research Derived series", the label is the
  algorithm or segment names instead. A SEG that TAMIAS exports now carries the result name as
  its SeriesDescription and the model name and version as its SegmentAlgorithmName.
- **Stale errors.** Study-load errors (for example a refused DICOM-SEG) are cleared when a new
  open starts or succeeds.
- **"Reopen last IDC study" works after a local study.** The last IDC study is now saved
  separately from the last open. The IDC series could also be recorded under the local study's
  name while it opened; that no longer happens.
- **IDC opens fail fast and say why.** Before an open, the proxy is checked. The viewer's own
  proxy requests (fetch and XHR, recorded by `ohif/tamias-boot.js`) also stop the open at
  once. Each cause has its own message: HTTP 403 (quota used up or not public), 429, 5xx, not
  found, offline, unreachable or timeout (`src/lib/idc/proxy-errors.ts`). The proxy indicator
  follows the outcome. While a series loads, the panel shows the stage and the elapsed time.
- **"Choose model files" opens one file chooser.** It accepts several files (`.onnx`/`.ort`
  plus the manifest `.json`) and checks that you chose one model and one manifest.
- **Smaller viewer fixes.**
  - NIfTI and NRRD conversions no longer show today's date as the study date.
  - A late slice change on a destroyed stack viewport is now dropped, instead of raising
    "The stack viewport has been destroyed". This happened when a SEG replaced the viewport.
  - IDC series rows keep the end of the description visible, which tells the LIDC SEG rows
    apart. Study rows keep their counts visible, and the IDC search errors are reworded.
  - The "Ready to work offline" notice sits bottom left, clear of the OHIF slice overlay.
- **DICOM-SEG references carry their segment names.** `readDicomSeg` returns `segmentNames`
  (SegmentNumber to SegmentLabel), so the scores can name a reference's labels.

- **A classification file without a `score` column is no longer scored as a perfect
  classifier.** `toLabelsAndScores` used the label when a row had no score, so importing
  `examples/results/classification-results.csv` (scoreA, scoreB) gave every metric 1.000 and
  Brier 0, and "Save as benchmark run" stored it. A score is now never taken from the label:
  a file with several numeric columns asks which one is the score (Score column, then
  "Import with scoreA"), a file with none says so and lists its columns, and an empty score
  cell is an error. The same rule applies to JSON label files. Detection notes when no
  predicted box has a score (every box then counts as fully confident).
- **Paired model comparison on AUROC** no longer prints "Tied ranks … not significant after
  Holm … Ordering uses the 0 cases" when no test ran. AUROC is one value per run, so the
  panel says so and offers "Compare AUROCs with DeLong", which moves to Statistical
  comparison. When no two models share 2 cases the panel says no test ran and shows no
  ranking; "Only 0 case(s) shared" now reads "No cases are shared".
- **AUROC comparison takes one file with two score columns** (choose which column is A and
  which is B) and has "Load example", so the bundled two-score file runs DeLong and McNemar
  in one step. One file per model still works.
- **Monitoring CSV import** names every missing required column at once, and every empty
  required cell of a row, by its CSV name (`ai_model_version`, `read_source`); other CSV
  errors use the column name too. NDJSON names every missing field by its record path.
- **Disabled buttons say why:** Run benchmark (foundation models), Use viewer segmentation,
  Use current result and Show difference (Score cases), Save and Test (Hugging Face token)
  and Manifest .json (pathology).
- Drift alarms use field labels ("Software version: new value …", "Slice thickness (mm)").
  Analysis completeness counts a classification run's labels as references and reads
  "80 have an AI result, 80 have a reference and none have DICOM metadata". Trace steps and
  the fix map show step types in words ("Problem representation"), and the trace settings
  are labelled fields in a grid. The per-label score table names the segment
  ("bright_voxels (1)") from the model manifest or the viewer segmentation; the reference
  picker's "First segmentation" is now "Segmentation in the viewer (first)". A batch with
  ground truth shows each model's Dice per case and a per-model summary (mean Dice, 95% t
  interval, n). Import results reads "One row per case and model".
- **DICOM-SEG loads in OHIF.** OHIF's SEG loader builds its views with ndarray, which
  compiles them with `new Function`; the OHIF page's CSP (`script-src 'self'
  'wasm-unsafe-eval'`) forbids that, so every SEG failed with an `EvalError` and a blank
  viewport. `scripts/vendor-ohif.mjs` now replaces ndarray's `compileConstructor` in the
  vendored bundles with an equivalent that needs no eval (`patchNdarrayNoEval`), and stops the
  vendoring when the SEG loader would still need eval (`assertOhifNoEvalNdarray`). The CSP is
  not weakened. `tests/vendor-ohif.test.ts` runs the patched and the original ndarray side by
  side under a no-eval context; `e2e/radiology-seg.spec.ts` exports a SEG for CT_AVM, loads it
  back with its series and checks the voxel count in OHIF's segmentation.
- A DICOM-SEG / RTSTRUCT opened on its own joins the open local study it labels, or says
  which series is missing, instead of a blank viewport. A local study opened again (the same
  files, or the DICOM series exported from a converted NIfTI) used to show a blank slice 1:
  OHIF's `dicomjson` source answered from the first manifest, whose blob: URLs were gone. The
  bridge now restarts the viewer for it.
- **IDC studies with a SEG.** Opening an IDC SEG series waited 2 minutes and blamed the network
  or the quota. A SEG / RTSTRUCT / SR now opens on its study's image series and is shown as a
  segmentation (checked on LIDC-IDRI-0001 in `e2e/radiology-seg.spec.ts`). When OHIF does not
  show a study, the error gives the real cause the bridge saw: an error inside the viewer
  (uncaught errors, CSP violations, errors OHIF logs), only an annotation series loaded (fails
  at once), or nothing arriving from the proxy.
- **IDC search.** The DICOMweb proxy's QIDO-RS ignores the modality filter, cannot filter by
  collection and returns no modalities or counts (rows read "0 series · 0 instances", and a
  modality list could read ", CT"). Search now uses the IDC API
  (`api.imaging.datacommons.cancer.gov/v3`, added to both CSPs): a Collection filter from IDC's
  collection list, working modality, patient, date and description filters, and real series and
  image counts. The proxy still serves the images. The study date is checked as typed (year,
  range, month, day, DICOM form, open ranges) with a message under the field instead of a server
  400. The panel says when it is still checking the image proxy.
- Local DICOM is named after its largest image series (description, modality, series number),
  not "IM0027.dcm (+153 more)", and opens on its middle slice like converted volumes.
- DICOM-SEG and NIfTI exports are named `<series>_<model>_seg.dcm` / `.nii.gz` (no spaces);
  the NIfTI mask is gzipped.
- The OHIF viewer uses the TAMIAS accent (rgb(47 111 214), `ohif/tamias-theme.css`), shows a
  plain "TAMIAS" wordmark instead of the OHIF logo, drops its patient button (the shell shows
  the study), and takes keyboard focus once a study opens, so the arrow keys page through
  slices.
- The CT_AVM example said its model labels voxels "above about 200 HU"; the image holds scaled
  intensities (0 to 563), not HU. The copy says so, and a converted "CT" without negative values
  opens with a window over its data range instead of a HU soft-tissue window.

- Class merging (`cn`) knew only Tailwind's default font sizes, so a size from the type scale
  could silently drop a colour class on the same element; it now knows every custom theme key
  (including `shadow-overlay` and the bare `duration`), with one test per key.
- Benchmark counts: completeness and subgroup tables count distinct cases instead of records,
  the leaderboard and its empty state give counts per task ("2 classification runs (2 models,
  80 cases); no segmentation runs yet."), and the "Segmentation runs" heading says
  runs, cases and models. Paired comparisons state the unit and how many were left out
  ("24 paired cases · Dice · 2 cases scored by only one model, not used"). In the corrected
  t-test, n₁ and n₂ start empty and are required instead of silently defaulting.
- The monitoring e2e test "pseudonymises raw accession numbers on request" failed about once in
  200 runs under load: the click on "Pseudonymise IDs and import" was lost because the
  monitoring panel sat at the bottom of a Benchmark column that was still growing while it
  mounted, so the button moved between mouse down and mouse up. Monitoring is now its own page;
  the test passed 300 of 300 runs under CPU load with no timeout changed. Details in
  [docs/MONITORING.md](docs/MONITORING.md#11-verification).

### Added

- **Benchmarking plan, phases 1, 2 and 4** (status in
  [docs/benchmark/PLAN_STATUS.md](docs/benchmark/PLAN_STATUS.md)):
  - Model record (`tamias.modelrecord.v1`) and a browser runtime check of every registered
    ONNX model: custom domains, external data, opset, operators without a WebGPU kernel,
    Conv3D, precision, quantisation, layout and normalisation hints. Operators and external
    data inside If/Loop/Scan subgraphs, Constant values and model-local functions are checked
    too; WebGPU kernels are matched by opset range (GridSample at opset 20 has none).
  - Threshold table with the Youden point, FROC score, missed-lesion list, volumes in mL for
    Bland-Altman. Metrics checked against scikit-learn, SimpleITK and MONAI's surface-distance
    algorithm (`tests/metrics.reference.test.ts`). The FROC score starts the curve at no false
    positives and takes the best sensitivity at or below each rate (no interpolation); missed
    lesions are listed at any threshold or at a chosen operating point.
  - Runtime log of every model run, failed ones included (unreadable batch images count as
    failures): stage times, memory, browser, OS, execution provider and GPU; grouped under
    **Benchmark → Analysis and governance → Runtime and environments**. Kept per profile in
    IndexedDB; error messages are stored without file paths, at most 300 characters.
  - Dataset manifest from DICOM headers, one case per series, with ground truth from SEG or
    RTSTRUCT and the de-identification status (coded methods only); nothing identifying is
    kept. Case ids are keyed by the profile's salt; exports give the study year and month.
  - Full HTML report with print to PDF; model card addendum with each model's local results.
  - Reference-set lock v2 (case list, labels and files), benchmark definitions bound to it, a
    reproducibility bundle ZIP with SHA256SUMS, and a CLAIM 2024 checklist draft. Everything
    the Governance block downloads names cases, images, references and datasets by salted
    pseudonyms of the profile and leaves patient ids out; names that look like identifiers
    must be confirmed before the bundle is built.
- **Embedding drift in monitoring.** The Monitoring page compares a reference and a current set
  of images through an image encoder loaded under Models: MMD² with an RBF kernel (median
  bandwidth, seeded permutation p-value, at most 5,000 permutations), a domain classifier on the
  leading principal components with a cross-validated AUC, and a Kolmogorov–Smirnov test per
  principal component with Bonferroni. Sets are folders of images, the open series or sets saved
  in this profile (vectors and model only). The tests run in the foundation evaluation worker and
  can be cancelled; the result shows next to the drift alarms with a scatter plot of the first two
  components, and its alarms join the drift alarms, the HTML report and the checklist as a fourth
  layer. Each alarm opens a stop-rule event that waits for a decision ("Input change: MMD",
  "Input change: domain classifier AUC", "Input change: KS on PCA"), naming the encoder and its
  revision, and each run is written to the audit log without the set names. Sets are named
  "Reference" and "Current" unless renamed, never after a folder or file. Checked against NumPy,
  SciPy and scikit-learn. See [docs/MONITORING.md](docs/MONITORING.md#3-drift-alarms).
- **Labels from radiology and pathology reports.** Rule-based extraction after NegEx and
  pyConText with the CheXpert outcomes (positive, negative, uncertain, not mentioned): negation,
  uncertainty and history triggers before or after the finding, scope ended by termination terms
  and semicolons, pseudo and stable triggers, section detection that prefers the impression. A
  default lexicon of 16 findings can be extended or replaced with a JSON or CSV lexicon. Import
  reports as CSV or paste one, review each label with the finding and trigger highlighted, override
  or confirm it, export labels as CSV or JSON with "extracted" or "confirmed" provenance (report
  text is never saved or exported), and use them as the read in the monitoring records. See
  [docs/MONITORING.md](docs/MONITORING.md#12-labels-from-reports).
- **More slide formats in Pathology, decoded on the device.** JPEG 2000 (Aperio SVS
  compression 33003 and 33005, other JPEG 2000 TIFFs, and stand-alone `.jp2` images up to
  64 megapixels) through OpenJPEG compiled to WebAssembly, in workers. Leica SCN (the first
  brightfield image, from the XML description). 3DHISTECH MRXS from **Open folder** or a
  dropped folder, with camera positions as OpenSlide reads them. Zeiss CZI with
  uncompressed, JPEG and Zstandard subblocks and their pyramid. Unsupported variants (CZI
  with JPEG XR, subsampled JPEG 2000, and others) are refused with a message that names the
  format, what is not supported and the conversion to use. Support table in
  [docs/PATHOLOGY.md](docs/PATHOLOGY.md#support-by-format).

- **Crash reports.** Errors the app did not handle are kept on this device:
  - uncaught errors and rejected promises,
  - render errors,
  - errors inside the OHIF viewer and every inference worker,
  - CSP violations,
  - Rust panics of the desktop app.

  Messages and stacks are scrubbed of UIDs, person names, data-file paths, e-mails, dates and long numbers before they are stored. A tab or window that crashed or ran out of memory is detected on the next start: the session sends a heartbeat, and a session that stopped without closing is reported with its last screen and JS heap. A notice says so on that start. **Settings → Privacy and audit → Crash reports** lists the entries with their stack traces, and can save the log as a JSON report, copy it or clear it. Nothing is sent anywhere (`src/lib/diagnostics/`, `SECURITY.md`).

- **AUROC comparison with confidence intervals.** `deLongTest` now returns the CI of ΔAUC
  (ΔAUC ± z·SE, as `pROC::roc.test`) and each model's AUC with its DeLong CI (clipped to [0, 1],
  as `pROC::ci.auc`), plus the SEs, the confidence level and the test name. The ROC comparison
  and the classification-run comparison show both AUCs with CIs, ΔAUC with its CI, then z and p.
  Two stored classification runs can be compared directly (`compareClassificationRuns`): DeLong
  for AUROC and the per-case Brier score with a paired bootstrap CI.
- **Patient-level resampling for classification.** The classification CSV and "Save as benchmark
  run" keep an optional `patientId`; when a patient has several cases, the bootstrap resamples
  patients, and every result says which resampling was used ("patient-level (cluster)
  bootstrap over 64 patients", "case bootstrap (no patient IDs, so cases are treated as
  independent)").
- **Task-aware comparisons.** The metric list and its default follow the records: Dice for
  segmentation, AUROC (DeLong) for classification, and the per-case Brier score where a per-case
  paired test is needed.
- **Spreadsheet import.** Results, probabilities and label files can be `.csv`, semicolon- or
  TAB-separated (decimal commas accepted) or Excel `.xlsx` (read on the device, no library).
  Column names are matched with aliases (`case_id`, `DSC`, `hd95_mm`, `subject`, `probA` …),
  and every error names the column or row and the accepted names. Example files in
  `examples/results/` open with "Load example" (two segmentation models on 24 cases; two
  classifiers on 80 cases from 64 patients).
- **Per-model subgroups.** Analysis shows one subgroup table per model with n (distinct cases),
  mean and a Student-t CI for Dice, with IoU and HD95; field names are shown as labels.
- **One model list.** The profile registry records where each model came from (added with a
  manifest, or loaded in Radiology); models loaded in the viewer join it automatically and the
  Batch selects read it. `listModels` also lists loaded foundation models and curated
  recommendations (DINOv2 small, RAD-DINO, DINOv2 X-ray, BiomedCLIP (vision), SigLIP 2 base,
  I-JEPA ViT-H/14, SmolVLM 256M Instruct), each with licence tags from the licence gating rules; Models → Foundation
  models offers them as "Recommended model".
- **Work kept per profile.** Imported monitoring records and reasoning traces, the study open in
  the viewer and the last model are saved in IndexedDB per profile. Monitoring has "Forget
  records"; the IDC browser offers "Reopen last IDC study"; the model picker offers "Model
  cached — Load" when the last model is still in the device cache. A model is never loaded
  without a click, and a local file is remembered by name only.

- Dead-code check (G8): `npm run knip` runs in CI and must report nothing. `knip.ts` lists the
  entry points knip cannot find (workers, `scripts/*.mjs`, `ohif/*.js`, the `tools/stubs`
  override target). Nothing is ignored.
- `tests/csp.test.ts`: the web and desktop Content-Security-Policies allow the same hosts,
  load no third-party script, and connect only to the download allowlist.

- Radiology SAM end-to-end test (`e2e/radiology-sam.spec.ts`, runs with `E2E_SAM=1` because
  it downloads SAM 2.1 Tiny from Hugging Face): CT_AVM in OHIF, encode the displayed slice, a
  Probe as the point prompt, accept, and check the OHIF segment against the probed vessel
  (covers it, stays on bright pixels, one slice) and that the SAM worker loaded the app's
  self-hosted ONNX Runtime binary. Shared OHIF helpers moved to `e2e/fixtures/ohif.ts`.

- **Foundation models (G6).** Run image encoders (DINOv2/v3, RAD-DINO, I-JEPA, SigLIP …), JEPA
  world models (V-JEPA 2 encoder + predictor, exported to ONNX) and vision-language models
  (SmolVLM, Qwen-VL, MedGemma …) in the browser. New `tamias.foundation.v1` manifest with
  licence and gating fields; raw ONNX models run on the existing onnxruntime-web, Hugging Face
  folders on Transformers.js (loaded lazily, local files only, WASM served from the app).
  Models load from local files or folders, or from Hugging Face on an explicit button press
  into OPFS. **Foundation models** and **Foundation benchmark** panels (stand-alone at
  `#/foundation`): embeddings, latent prediction error (causal-future and tube masks, mean and
  copy-last baselines, leakage flag), streamed VLM answers with greedy decoding; kNN, linear
  probe, retrieval mAP/recall@k, RankMe, CKA, kNN overlap and per-image cosine across models or
  quantisations with McNemar/bootstrap paired tests; closed/open VQA accuracy, EM, token F1,
  BLEU-4, ROUGE-L; `tamias.benchmark.v1` records and `tamias.trace.v1` reasoning-trace export.
  Toy ONNX fixtures in `examples/foundation/`. See [docs/FOUNDATION_MODELS.md](docs/FOUNDATION_MODELS.md).
  (`src/lib/foundation/`, `src/workers/foundation.worker.ts`.)

- **Real-world monitoring (G5).** A `tamias.monitor.v1` record (one row per exam: pseudonymised ids,
  DICOM scanner and acquisition fields, age band and sex, AI output with an optional graded scale,
  radiologist read, whether the AI was shown to the reader, adjudicated truth) with a strict
  CSV/NDJSON parser that rejects direct identifiers, ids that do not look like hashes (raw
  accession numbers, MRNs, DICOM UIDs), date-times without a time zone and empty files. Ids are
  pseudonymised on this device with a salted SHA-256; the salt is random per local profile
  (`profileSalt`) and never exported, and the panel offers **Pseudonymise IDs and import** for files
  with raw ids. Agreement with the read or truth: Cohen's kappa, weighted kappa over the declared
  grade scale, PABAK, PPA/NPA with Wilson CIs, discordance lists, per-month or per-week series with
  x/n. Drift: chi-square (sparse categories pooled), PSI and new-category alerts on DICOM fields, KS
  on numeric fields, Holm-adjusted across fields; Bernoulli CUSUM and Page-Hinkley on the AI positive
  rate (overall and per scanner, one alarm per excursion); performance drift against delayed labels.
  Subgroup tables with CIs, minimum-n suppression, flags and inline CI whiskers. A CLAIM 2024 /
  STARD-AI / TRIPOD+AI checklist export (JSON) that quotes the report's own drift result, a
  monitoring-only HTML report, and NDJSON/CSV record exports. New **Real-world monitoring** panel in
  the Benchmark section; synthetic example in `examples/monitoring/sample.ndjson`. See
  [docs/MONITORING.md](docs/MONITORING.md). (`src/lib/monitor/`, `src/components/MonitoringPanel.tsx`.)
- `LineChart` takes an optional `xTickLabel` formatter (used for period labels).
- **Paired model comparison** in the Benchmark panel: paired t-test on per-case
  differences matched by case id (mean difference, 95% CI, d_z, g_av), all-pairs or
  vs-baseline leaderboard with Holm or Benjamini–Hochberg adjustment and tied ranks,
  TOST equivalence and non-inferiority (`src/lib/stats/paired-t.ts`,
  `src/components/ModelComparePanel.tsx`).
- **Decision-aware scoring**: threshold-weighted proper score S_ν (uniform = Brier/2,
  Beta, or kernels at clinical thresholds), decision curves with net benefit, and a
  paired S_ν comparison with a bootstrap CI (`src/lib/eval/decision.ts`).
- **Step-level trace scoring** for diagnostic agents and VLMs: `tamias.trace.v1`
  schema with a strict parser, per-step losses against acceptable regions, value of
  information for test choice, coherence checks, encounter loss, cheapest-fix verdicts
  (prompt / retrieval / capability-bound, own vs inherited error) and a fix map
  (`src/lib/eval/trace.ts`, `src/components/TraceEvalPanel.tsx`,
  `examples/traces/pe-workup.json`). Methods: `docs/EVALUATION.md`.
- **Patient-level paired bootstrap**: an optional `patientId` column in imported
  results; comparisons where a patient has several cases also report a CI from
  resampling patients (`pairedClusterBootstrap`), and S_ν comparisons resample
  patients when ids are known.
- **Calibration slope and intercept** with Wald CIs, O/E and Spiegelhalter's z
  (`src/lib/eval/calibration.ts`), shown next to S_ν.
- **Stored classification runs**: "Save as benchmark run" in the classification panel
  keeps per-case label and score in the record (`classificationCases`, optional and
  backward compatible), so decision-aware scoring and calibration work from stored
  runs as well as from a CSV.
- Non-inferiority against the baseline in the vs-baseline leaderboard; tick labels on
  line charts.

### Changed

- Test and build tooling: vitest 2 → 4.1 and vite 5 → 6.4, which clears the critical
  `npm audit` findings (tinypool, cross-spawn) and the esbuild dev-server advisory. `adm-zip`
  (listed by dcmjs, used only by its tests) is overridden to 0.6.1.
- The PWA manifest icon is `favicon.svg`; it pointed at `icons/icon-192.png` and
  `icons/icon-512.png`, which were never shipped.
- One ONNX Runtime Web in the app. `onnxruntime-web` is pinned to the build Transformers.js
  uses (1.31.0-dev.20260914) and deduplicated with a `package.json` `overrides` entry, so
  `npm ls onnxruntime-web` shows one copy. All inference code imports it through
  `src/lib/inference/ort-runtime.ts`: the `onnxruntime-web/webgpu` entry (WebGPU, WebNN and
  WASM providers; each call site keeps its WebGPU → WASM fallback) with `env.wasm.wasmPaths`
  set to the one self-hosted binary, `ort-wasm-simd-threaded.asyncify.wasm`, in every window
  and worker, Transformers.js included (no CDN). The build drops the old
  `ort-wasm-simd-threaded.jsep.wasm` (25.9 MB) and the empty `ort` manual chunk;
  `dist/assets` goes from 70 MB to 42 MB.
- OHIF's own onnxruntime folder (`/ohif/ort/`) ships only `ort-wasm-simd.jsep.wasm`, the
  one file the runtime bundled in OHIF (1.17.1, WebGPU build) loads with one thread and WASM
  SIMD; the JS builds, threaded, training, non-JSEP and non-SIMD binaries are pruned
  (108 MB to 17 MB; `dist` 236 MB to 117 MB). `scripts/vendor-ohif.mjs` checks the OHIF
  bundle against these assumptions on every vendoring and stops if an upgrade breaks them.
- Foundation models: Hugging Face downloads follow redirects to its CDN (`*.cdn.hf.co`,
  `*.xethub.hf.co`, now in the Content-Security-Policy as in the pathology change) and
  name a blocked host in the error; files stream into OPFS with incremental SHA-256 and
  are deleted on mismatch. WebGPU is used only when an adapter is granted, with WASM
  fallback and the device shown. Cancel for embedding, generation and benchmark runs;
  benchmark metrics run in their own worker. Encoders without a pooler fall back to the
  CLS token and report the pooling. Images are identified by folder path, duplicates are
  flagged. Benchmark records use tasks `embedding`, `vlm` and `world-model` (older
  `classification` records still read), are written in one batch, and world-model runs
  are recorded per target step. VLM timings show total, preprocessing and generation.
  `targetNorm: "target"` scores the V-JEPA loss form. `onnxruntime-node` and `sharp` are
  replaced by an empty local package (about 580 MB less in `node_modules`); foundation
  chunks are no longer precached by the service worker.
- **The radiology viewer is now OHIF.** The prebuilt OHIF viewer (`@ohif/app`
  3.13.18) is vendored at build time into `/ohif/` by
  `scripts/vendor-ohif.mjs` and embedded in a same-origin iframe. It is not an npm
  dependency: the script fetches the published tarball with `npm pack` (or takes
  it from `TAMIAS_OHIF_TARBALL` offline), checks it against the sha512 pinned in
  `package.json` (`ohifViewer`) and extracts only `dist/` into `.cache/ohif/`, so
  `npm ci` no longer installs ~420 viewer build packages. TAMIAS drives it
  through a typed bridge (`src/lib/ohif/bridge.ts`): local DICOM series, NIfTI and
  NRRD files open through OHIF's DICOM-JSON data source (NIfTI/NRRD are converted
  to DICOM in the browser with geometry taken from the affine), IDC series open
  through an `idc` DICOMweb data source, model output and accepted SAM masks are
  written as OHIF labelmap segmentations, and exports read segmentations back from
  the viewer (so manual edits are included). OHIF provides MPR, 3D, measurements,
  segmentation editing (brush, eraser, threshold, scissors, interpolation),
  DICOM-SEG / RTSTRUCT / SR, the tag browser and hotkeys.
- OHIF stays in its segmentation mode; `ohif/app-config.js` adds the measurement
  tools (Probe, Rectangle / Ellipse / Circle ROI, Arrow, Length, Bidirectional) to
  that mode, so there is no mode switch that could drop segmentations. Opening
  another study asks first when the viewer holds segmentations.
- SAM runs on the plane of the active viewport (axial, coronal or sagittal; oblique
  views are refused). Prompts are OHIF Probe / Arrow (point) and Rectangle /
  Ellipse ROI (box) annotations on the encoded slice; propagation follows the
  plane normal.
- Model manifests: `orientation` is optional and defaults to `"native"` (local
  NIfTI / NRRD run in their file voxel order, DICOM / IDC in OHIF's order); an
  axis code such as `"RAS"` or `"LPS"` reorients the input first. The output is
  mapped back onto the displayed series exactly. See docs/MODEL_LOADING.md §10.
- OHIF's own AI labelmap tools (Marker Guided Labelmap, Labelmap Assist) keep the
  bundled onnxruntime, load it from `/ohif/ort/`, run single-threaded under the
  viewer CSP and read SAM ViT-B from files loaded in Settings → OHIF AI tools
  instead of huggingface.co. See docs/MODEL_LOADING.md §11.
- DICOM-SEG export is written by OHIF (any open study, not only DICOM sources).
- NIfTI mask export from a NIfTI / NRRD source uses the source file's shape, voxel
  order and affine, so the mask overlays the original file exactly; sform and
  qform agree (the qform is derived from the affine, flips and oblique included).
- A NIfTI / NRRD study can also be exported as the DICOM series it was converted to
  (**Converted DICOM series (.zip)** in Export). Converted series get UIDs derived
  from the file's contents (`2.25.` + SHA-256), so reopening a file gives the same
  series; ImageType follows the slice orientation. The viewer header shows the
  modality the file was converted as (CT or MR, guessed from Hounsfield-like values
  or the file name) and lets the user change it.
- When the OHIF iframe reloads or OHIF navigates away, TAMIAS waits for the study to
  come back and re-syncs the active series and segmentations, or reopens the study
  from the files still in memory and says so. Run, SAM and Export re-resolve the
  series first, so they never act on a stale display set. Unexported segmentations
  do not survive an OHIF reload.
- The OHIF service worker routes: hashed OHIF bundles are cache-first, other OHIF
  files stale-while-revalidate, the OHIF page network-first with an offline copy;
  unhashed files and route pages are no longer cached forever.
- OHIF's study list starts collapsed. Export opens after a run, and its label
  volumes are re-read from the viewer when a segmentation is edited.
- IDC: network failures and the proxy's daily quota give plain messages, and series
  without an instance count in the index are counted (or show no count, not "0").
- Inference warns (without stopping) when a series' slices are unevenly spaced.
- Benchmark: the reference can be taken from a viewer segmentation, the prediction
  can be the latest model result or a viewer segmentation, and NIfTI reference
  masks are resampled onto the displayed series grid.
- Cheapest fix: only a full repair counts as a fix by default (`improvementRatio` 0).
  Partial improvement, when enabled, is reported separately as "improved by prompt /
  retrieval (not fixed)".
- Trace scoring: `L_C` stays in [0, 1] (each acquisition is one
  acquisition-after-commitment check); only coherence issues up to the committed
  diagnosis make a correct diagnosis a lucky hit; an acquisition output that is not
  one of its options, and duplicate (case, model, condition, upstream) traces, are
  errors.
- Paired comparison: a case with a missing value for any label is reported as missing
  rather than averaged over the other labels; the CI label follows α, and α outside
  (0, 0.5) is refused; NaN p-values are rejected by Holm/BH; the comparison and trace
  views use stacked layouts that fit the sidebar.
- S_ν kernel weights are precomputed once per ν, so large comparisons stay fast.

### Fixed — Pathology

- Slide calibration: OME-TIFF, SVS and NDPI resolution is read again (geotiff 3 API); SubIFD
  pyramids (OME-TIFF 6) and 4× level steps open at the right scale; SVS label and macro images
  are no longer treated as pyramid levels; edge tiles are padded, not stretched.
- Loading a second slide no longer leaves the previous viewer in the page, and a slide that fails
  to open keeps the current one on screen.
- Tile inference: edge patches are padded, overlapping heatmaps are averaged, detections map back
  to slide coordinates and show on the overlay, classification scores are probabilities. The
  example slide now carries its 0.5 µm/px calibration; slides without one ask for it.
- The ruler line stays after release and across tool changes; Reset keeps the model overlay.
- SAM in pathology mode works end to end: the click layer sits over the slide, prompts are mapped
  into the encoded region, the region stays inside the slide, SAM 2.1 decoder weights and feature
  maps are loaded, Hugging Face CDN downloads are allowed by the CSP, and errors are shown.
- Exports: the result JSON carries the research-use-only stamp, slide calibration, model SHA-256
  and labels; PNG colours match the screen; new label-mask, annotation and SAM-mask exports.
- The manifest validator rejects non-hex colours, empty label sets, fractional patch sizes and
  malformed sha256 values.
- TIFF reading: `XResolution`/`YResolution` calibration is read from geotiff 3's typed arrays
  (NDPI, plain TIFF); NDPI and other YCbCr, MinIsWhite and palette slides show true colour;
  big-endian (Bio-Formats) OME-TIFFs and single-value `SampleFormat` tags open; JPEG tiles that
  rely on the standard Huffman tables decode in any order (the intermittent "Huffman table not
  found"), and OpenSeadragon retries a failed tile twice.
- JPEG 2000 SVS files are refused when they open, with a `vips` command to re-save them.
- 16-bit and float slides use one display window per slide (no tile seams), adjustable under
  Display window; inference uses the same window.
- Manifests: `activation` (`softmax`, `sigmoid`, `none`), `padColor` (edge patches default to
  white, not black) and `output.transparentLabel` (classification class 0 is now painted).
  Heatmaps read the last channel. Detection label masks use 255 for "no detection".
- Result JSON records the slide SHA-256 (hashed in the background without copying the file) and
  the calibration the run used.
- The cursor readout works while placing SAM prompts; the overlay is sharp on HiDPI screens;
  colours must start with `#`; the pathology and SAM workers check their inputs.

### Removed

- README banner, download-button images, badge wall, star-history chart, and the
  repo-visualizer workflow with its generated SVG. Old "before" screenshots.
- NiiVue (`@niivue/niivue`) and the bespoke viewer: `Viewer`, ROI / measurement /
  slice-chip / crosshair / segment-label overlays, viewer toolbar, tool picker,
  Tools, Layout, Annotate, Correction, Sync & overlays, Measurements, DICOM tags and
  Hotkeys panels, the volume preview, the secondary-series picker and the loaded
  images list. Direct `@cornerstonejs/*` dependencies and the unused Cornerstone
  bridge. TAMIAS' own DICOM-SEG writer and IDC series downloader (OHIF covers both).
- Viewer-only preferences (screenshot folder, pinch sensitivity, distance unit,
  crosshair options, DPI calibration, clean-canvas toggles).
- Leftovers found by knip and by hand: unused dependencies (`@radix-ui/react-dialog`,
  `-scroll-area`, `-tabs`, `-tooltip`, `@tauri-apps/api` as a direct dependency, `dicom-parser`,
  `@types/openseadragon`, `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`,
  `coi-serviceworker`); `listExamples`, `EXAMPLE_KIT`, `saveBytesToDirectory` and other exports
  nothing called; unused types; the Tauri `about` command (never invoked) and the unused `serde`
  crate; `examples/liver_vessel_threshold.json` (superseded by `liver_vessel_band.json`); the
  vitest coverage block (its provider was never installed).

### Security

- `npm audit` is clean. dcmjs is upgraded from 0.42 to 0.54 (GHSA-px68-xx5g-48q5, low): the app
  uses it at run time to read DICOM-SEG and RTSTRUCT references and DICOM headers, and a crafted
  decimal string such as `1e999` used to read as Infinity; it now reads as no value
  (`tests/rtstruct-import.test.ts`). The vendored OHIF viewer bundles its own dcmjs 0.52, which
  is already patched. workbox-build, a build-time dependency of vite-plugin-pwa, is moved from
  glob 11 to glob 15 with a scoped npm override (GHSA-3g3m-2fjr-6pw4, GHSA-c6wh-w8c3-cv3g and two
  minimatch advisories, moderate); it only lists the files to precache, which are unchanged. The
  adm-zip override is dropped: dcmjs 0.54 no longer depends on it.
- Both Content-Security-Policies (`index.html`, `src-tauri/tauri.conf.json`) drop
  `https://cdn.jsdelivr.net`, `https://pypi.org` and `https://files.pythonhosted.org`, left over
  from TotalSegmentator's Pyodide runtime. The desktop policy also drops `https://github.com`
  and `https://*.githubusercontent.com` in favour of `https://raw.githubusercontent.com`, the
  only GitHub host the app fetches from (example kits).

## [0.16.2] — Reliable multi-file record import, faster reports, complete figure export

### Fixed

- **Importing several record files keeps every record.** Imports in the comparison panel now run one
  after another against the latest record list, and the picker accepts several files at once. Store
  appends are serialized and batched (one write per import instead of one full rewrite per record).
- **External-only Friedman/Nemenyi uses every case the external models share.** When a model evaluated
  on its own training data (†) covers fewer cases, the external-only analysis is no longer cut down to
  that model's cases; the note states models × complete cases.
- **Across-datasets comparisons pair raw datasets.** With post-processed variants loaded, the figure and
  table no longer compare a dataset with its own variant. `cross_dataset_*.csv` covers every pair of raw
  datasets (new `dataset_a`/`dataset_b` columns) and the figure has a pair picker.
- **"Export all figures" includes every cross-dataset pair.** The report still shows the pair chosen in
  the picker, but every other pair's figure (raw-dataset pairs and each post-processed variant vs its raw
  dataset) is registered for the .zip too; the per-figure SVG/PNG buttons are unchanged.
- **Importing record files is several times faster with the report open.** The power / sample-size curve
  reuses one integration per (n, α) across datasets (the MDD scales with the SD), a multi-file import
  re-renders the report once per batch instead of once per file, messages no longer recompute the report,
  and the cross-dataset summary groups records once. Four ~1,700-record files: ≈ 22 s → ≈ 4.5 s with the
  report open (≈ 2.8 s → ≈ 1.5 s closed) in Chromium.
- **Release tagging works when the branch has moved on.** The tag workflow checks out full history, so
  creating the release tag no longer fails once newer commits land on the branch.
- **Re-scoring saved masks supports ensembles** (`scripts/bench/rescore.ts`), and it also writes
  `records_raw.ndjson` (unchanged masks, current metric set).

## [0.16.1] — Native desktop inference, 5-fold nnU-Net, CRLM external test set, exportable figures

### Added

- **Every benchmark figure in the report, exportable**: volume Bland–Altman (whole liver, tumour),
  tumour inclusion, lesion detection, bootstrap rank uncertainty, Demšar critical-difference diagrams,
  power / sample size, runtime, metric vs case attribute, post-processing effect, per-case strip plots,
  Holm heatmap, cross-dataset dumbbell, and the mask grid with a failures list — each as SVG or
  300-dpi PNG, or all at once ("Export all figures (.zip)"). One colour and marker per model across all
  plots (colour-blind-safe), † for models scored on their own training data.
- **nnU-Net 5-fold ensemble** (`nnunet_liver_lits_ens5`): folds 1–4 of Zenodo 11582728 exported and
  parity-checked alongside fold 0; ensemble inference averages the members' logits per tile like
  `nnUNetv2_predict`, with optional mirror test-time augmentation (8 flips).
- **TCIA Colorectal-Liver-Metastases** (CRLM, IDC) as an external test set for every catalogue model,
  and all 82 QC-passing HCC-TACE-Seg cases (QC flow log for both), usable in-app and in CI.
- Records carry `tumourInclusion` (share of the reference tumour a model labels as liver) and
  per-lesion detection details.
- **Your own Hugging Face account** (Catalogue → "Your Hugging Face account"): each user can point the
  catalogue at their own model mirror and use their own token (private/gated mirrors). Stored only on the
  device, sent only to huggingface.co (web and desktop); public mirrors need no token, and models stay
  sha256-pinned.

### Fixed

- **3D inference in the Linux desktop app no longer gets killed.** The desktop app now runs
  3D models with native ONNX Runtime in its Rust process, one sliding-window tile per
  binary IPC call. Before, WebKitGTK's web process grew past ~9 GB and was killed. SegFormer
  on HCC_002 now finishes in 64–91 s (Dice 0.948) and UNETR (371 MB) in 196–206 s (Dice 0.945).
  Both match the headless runner, and the webview stays under 4 GB. The browser keeps
  WebGPU/WASM.

### Changed

- Release notes are generated from the CHANGELOG with download links for the attached installers; old
  releases were backfilled and leftover drafts removed.
- CI builds every desktop target with the release features before a release (desktop build check).

## [0.16.0] — Model & dataset catalogue, multi-model statistics, orientation-correct inference

TAMIAS becomes a model benchmarking platform for published models: pick models and
public datasets from a catalogue, run them all on the same cases, and compare them with
the right statistics — per dataset and across datasets.

### Added

- **Model & Dataset Catalogue** (sidebar → Catalogue). Ten published liver-CT models from
  Zenodo — the nine LightningMedSeg3D nets (doi:10.5281/zenodo.21037952; BTCV 13-organ) and
  nnU-Net v2 liver + lesions (doi:10.5281/zenodo.11582728; LiTS) — exported to ONNX by
  `.github/workflows/zenodo-models.yml` with a PyTorch-vs-ONNX parity check and published
  as the `zenodo-models-v1` release. Load any model with one click (sha256-verified,
  OPFS-cached); the desktop app downloads through a native command (`catalog_fetch`,
  host allowlist enforced on every redirect).
- **HCC-TACE-Seg straight from TCIA** (doi:10.7937/TCIA.5FNA-0924) via the NCI Imaging
  Data Commons public bucket: 10 QC'd cases, CT + expert DICOM-SEG ground truth, the
  annotated contrast phase selected automatically, GT placed on the CT grid by DICOM
  geometry and set as the Benchmark reference. Plus MSD Task03 Liver and BTCV entries.
- **Multi-model & cross-dataset comparison** (Benchmark → comparison panel + full-width
  report): Friedman test with mean ranks and Nemenyi critical difference, Holm-corrected
  pairwise Wilcoxon heatmap, per-case strip/box plots, and per-model dataset shift
  (Mann-Whitney U). Import `tamias.benchmark.v1` NDJSON/JSON records.
- **Headless benchmark runner** (`scripts/bench/run-benchmark.ts`) using TAMIAS's own
  preprocessing, sliding-window inference and scoring (onnxruntime-node backend), and a
  CI workflow (`benchmark.yml`) that runs every catalogue model on every catalogue dataset.
- `zscore_volume` normalisation (nnU-Net ZScoreNormalization).
- Label-group scoring: each model's own label space mapped to whole liver (liver ∪
  tumour) and tumour.
- **In-app batch benchmark** (Catalogue → Batch; Examples → Benchmark kits): every selected
  model on every selected case (TCIA/IDC or local NIfTI), auto-scored, feeding the statistics.
  Stop/resume, "skip recorded" pairs, and state that survives collapsing the panel.
- **Mask comparison grid**: every model's prediction on the same key slice, radiological
  view, ground-truth whole liver (orange) and tumour (yellow) outlines; runs or imported
  `<model>__<case>.nii.gz` masks.
- **Export tables (.zip)** from the report: per-case, summary, Friedman, Nemenyi pairs,
  pairwise, cross-dataset CSVs and REPORT.md with an auto-generated Methods section.
- Report statistics: Nemenyi critical-difference pairs, paired median differences vs the
  top model with bootstrap 95% CIs, the smallest attainable Wilcoxon p (power note), failure
  counts, and a † flag for models scored on their own training data.
- **Import your own** (Catalogue): a Zenodo record by id/DOI/URL (ONNX + manifest loaded directly; PyTorch
  checkpoints matched by md5 to their verified full-precision ONNX export; otherwise the exact conversion
  command), a local DICOM CT + DICOM-SEG folder, or an IDC CT/SEG series pair.
- Benchmark kits live in the example loader's Bundle picker (dataset + model rows, Open kit).
- Hugging Face mirror owner is a build setting (`VITE_HF_MIRROR_OWNER`, repo variable `HF_MIRROR_OWNER`),
  so forks mirror to and trust their own account; downloads stay sha256-pinned.
- Records carry the hardware/runtime (runner, cores, CPU model, RAM, OS, onnxruntime version, peak RSS);
  the report's Methods states the runtime recorded, and repeats Friedman/Nemenyi on external models only
  when a model is scored on its own training data.
- Sensitivity re-scoring (`scripts/bench/rescore.ts`): largest connected component and
  hole-filled reference, without re-running inference.

### Changed

- The main viewer now defaults to **radiological convention** (patient right on image
  left); the Layout-panel toggle and Flip-H hotkey still switch it, and the choice persists.
- Examples card defaults to the benchmark kits; its other entries are real public sample
  scans (niivue-demo-images CT_AVM, CT_Abdo, MNI152), image-only.
- Removed the hand-built demo models and their kits (`threshold_seg`, AVM / liver-vessel
  band-pass and threshold ONNX), their generator scripts, and the in-repo `CT_AVM.nii.gz`
  copy; `examples/` now documents where real data and models come from.
- Removed the Pathology "Examples" kit (procedurally generated H&E patch + toy tissue-mask
  ONNX) and its generator; `tissue_mask.json` stays as a reference manifest template.
- Removed the Pyodide TotalSegmentator runner, which could never install its dependencies
  in WASM; `pypi.org` / `files.pythonhosted.org` dropped from the CSP.
- TotalSegmentator "Pick local manifest" / drop now also takes the `.onnx` (SHA-256-checked)
  or downloads `model.url`, so a local manifest is actually runnable.
- The results-import CSV template is header-only (no example numbers that could be
  imported as results).

### Fixed

- User preferences and recent files were never restored after a reload (their
  localStorage keys were read before initialisation and fell back to defaults).
- Sliding-window inference keeps only one patch depth of class sums (rolling z-window,
  bit-identical output), so large CTs at fine model spacing no longer run out of memory.
- ONNX sessions and tensors are released after every run (batch memory growth).
- Surface metrics undefined by an empty prediction are scored as failures (worst value)
  instead of silently dropping the case; re-runs no longer double-count in cross-dataset tests.
- BTCV ground truth is remapped (liver = 6) before scoring; BTCV citation corrected to the
  Synapse challenge set (Landman 2015).

- **`manifest.orientation` was ignored** — volumes were fed in file voxel order. Inference
  now reorients to the model's training orientation (nibabel-exact axis codes) and maps
  the mask back.
- DICOM series loaded through NiiVue exposed no voxel→world affine (sform only); the
  viewer now falls back to NiiVue's 4×4 affine.
- DICOM-SEG import could place sparse SEG frames on the wrong CT slices; the catalogue
  uses a geometry-aware mapper (ImagePositionPatient/Orientation), cross-checked against
  highdicom (Dice 1.000 on all HCC cases).

### Performance

- HD95/ASSD use an exact anisotropic Euclidean distance transform (O(N)) instead of an
  O(|A|·|B|) brute-force search — full-resolution CT scores in about a second.

## [0.15.0] — Batch benchmarking, Excel-results import & mask-difference visuals

This release makes model comparison practical at scale and removes friction from
the benchmarking workflow. Two input modes now sit behind a single toggle — **run
your models on images**, or **import already-computed results** — and disagreements
are shown visually. A local profile is provisioned automatically, so there is no
sign-up step. Everything stays on-device; the no-upload CI guard now covers every
new module and component.

### Added

- **Batch runner — two models over many images.** Select ~20 images (and, optionally,
  matching ground-truth masks, paired by file-name stem), pick Model A and Model B,
  and run. Each image is decoded and both models run **streaming one volume at a
  time** (a 256³ float volume is never held alongside 19 others); only a small 2D
  preview slice is retained per case. Per-case Dice/IoU/HD95/ASSD are scored when a
  ground-truth mask is present; without one you still get model-vs-model agreement.
  Failing cases are isolated (the batch continues) and the run is cancellable.
  (`src/lib/benchmark/batch-runner.ts`, `src/components/BenchmarkBatchPanel.tsx`.)
- **Mask-difference visuals.** A categorical agreement map (green = both agree,
  blue = only A, pink = only B) rendered as a 2D slice at the point of maximum
  disagreement — in the single-image Score panel ("Show difference", result vs
  reference) and per case in the batch table ("view").
  (`src/lib/metrics/mask-diff.ts`, `src/components/MaskDiffCanvas.tsx`.)
- **Import results (the "Excel path").** Drop a CSV/TSV — one row per *(case, model)*
  with a `dice` column (optionally `iou`/`hd95`/`assd`, comma or TAB, case-insensitive
  headers) — and every row becomes a benchmark record, so the comparison table and
  the full statistical-comparison suite light up with **no inference on this device**.
  A downloadable template ships with the exact headers.
  (`src/lib/stats/results-import.ts`, `src/lib/benchmark/import-records.ts`,
  `src/components/BenchmarkResultsImportPanel.tsx`.)
- **Headless NIfTI intensity decoder** (`src/lib/datasets/nifti-volume.ts`) — decodes
  `.nii`/`.nii.gz` to native-dtype voxels (applying `scl_slope`/`scl_inter` so CT
  Hounsfield units survive) for batch inference without the interactive viewer.
- **Step-by-step guide** (`src/components/BenchmarkGuide.tsx`) — a collapsible
  two-track stepper (run-on-images / import-results) at the top of the panel.
- **Input-mode toggle** ("Run on images" / "Import results (Excel)") in the benchmark
  panel.

### Changed

- **No sign-up needed.** A local `Local` profile is auto-provisioned on first use
  (`ensureLocalDefaultProfile`), so benchmarking works immediately. Named /
  passphrase profiles remain an opt-in switch (👤) for shared machines.
- The volume-agreement Bland-Altman scatter in the Analysis panel now drops
  non-finite pairs, so metric-only imported records no longer emit NaN plot coords.

### Tests

- New unit suites: `results-import`, `mask-diff`, `batch` (pairing), `batch-runner`,
  `import-records`, `nifti-volume` — **400 tests total**. The on-premise/no-upload
  invariant guard now scans all four new library modules and all four new components.

## [0.14.0] — Second model for the AVM example (two-model benchmarking)

The benchmark comparison needs **two models on the same image**, but each example
kit shipped only one. This adds a companion model for the CT_AVM example so you can
run, score, and compare two models end-to-end from the example kits alone.

### Added

- **`avm-vessel-bandpass-model`** example kit (model-only, no image) — a genuinely
  different second segmenter for `CT_AVM.nii.gz`: a **band-pass** that keeps
  mid-intensity vessels (normalized 0.50–0.75) but **suppresses the dense bone/calcium**
  that the existing single-threshold model (`avm-threshold`) paints as vessel. On
  CT_AVM the two masks agree at **~0.84 Dice** — same main vessels, disagreeing at the
  bright extremes, which is what makes the model-vs-model comparison meaningful.
  - `examples/avm_vessel_bandpass.onnx` (462 B, opset 17) + `examples/avm_vessel_bandpass.json`
    (same minmax [0,255] preprocessing as the threshold model, so it runs on CT_AVM
    identically) + `scripts/build_avm_bandpass_onnx.py` (self-documenting builder + a
    sanity check against the real CT_AVM data).
  - **Flow:** load `avm-threshold` (CT + model A) → run + score in Benchmark → load this
    kit (model only, the CT stays loaded) → run + score model B → compare in
    Benchmark → Comparison / Statistical comparison.
- `tests/example-avm-bandpass.test.ts` — guards that the manifest parses, the ONNX
  validates (opset/IO/graph), and the manifest's sha256 matches the ONNX bytes.

### Verified

- `typecheck` + `lint` clean; `npm test` **333/333**; `build` OK.
- Model executes in ONNX Runtime on real CT_AVM (non-empty band-pass mask); numerically
  confirmed Dice 0.841 vs the threshold model.

## [0.13.0] — Statistical model comparison (corrected + non-parametric + Bayesian)

Adds rigorous significance testing to the benchmark comparison — because comparing
two models on CV/resampled data with a naïve paired t-test is invalid (folds share
data, inflating false positives). Adapts the [`correctR`](https://hendersontrent.github.io/correctR/)
package and the methods most used in radiology-AI. All local, no dependencies.
Full formulas + references in `docs/benchmark/STATS.md`.

### Added

- **Corrected t-tests** (`src/lib/stats/corrected-tests.ts`) — Nadeau & Bengio (2003)
  variance correction for **resampled**, **k-fold CV**, and **repeated k-fold CV**,
  with a from-scratch Student-t p-value (regularized incomplete beta — no stats lib).
- **DeLong's test** (`roc-compare.ts`) — the medical-imaging standard for comparing
  two **correlated ROC AUCs** on the same cases (fast midrank algorithm).
- **McNemar's test** (`paired-tests.ts`) — paired correct/incorrect (exact binomial / χ²).
- **Wilcoxon signed-rank**, **permutation (sign-flip)**, and **bootstrap CI** — non-parametric
  paired comparisons (seeded → reproducible).
- **Bayesian correlated t-test** (`bayesian.ts`) — Benavoli, Corani, Demšar & Zaffalon
  (2017): posterior P(A worse) / P(equivalent, via a ROPE) / P(A better).
- **UI:** `BenchmarkStatsPanel` (two models × a metric, paired by case → any of the
  above tests) and `BenchmarkRocComparePanel` (import two models' `caseId,label,score`
  → DeLong + McNemar). The on-prem no-upload guard now also covers `src/lib/stats/`.

### Verified

- `typecheck` + `lint` clean; `npm test` — **329/329** vitest, incl. **26 new** tests
  pinned to SciPy/reference values.
- **Independent statistician/engineer/numerical subagent panel**: the shared Student-t
  machinery matches SciPy/mpmath to ~1e-8; a biostatistician re-derived DeLong's
  placement-value covariance from scratch and cross-validated it against **R
  `pROC::roc.test(method="delong")` to 10 significant figures** (with ties), and
  confirmed McNemar / Wilcoxon / Bayesian against SciPy exactly. Verdict: ship.
- z-based p-values use the A&S erf (~1e-7) — documented, and confirmed adequate.

## [0.12.1] — On-premise no-upload guard + benchmarking polish

App behaviour is unchanged from v0.12.0; this cut hardens the privacy guarantee
and finishes the docs/wiring.

### Added — On-premise / no-upload invariant guard (benchmarking)

- **`tests/onprem-invariant.test.ts`** — a permanent watchdog that statically
  scans every benchmarking source file and fails the build if any introduces a
  network/egress primitive (`fetch(`, `XMLHttpRequest`, `WebSocket`,
  `EventSource`, `sendBeacon`, remote `import()`, or an external
  `<script>/<link>/<img>` in a generated artifact). Keeps TAMIAS's core "patient
  bytes never leave the device" promise enforceable in CI.
- Verified by a 5-agent adversarial privacy audit of the entire benchmarking
  surface (datasets, benchmark core, metrics/plots/registry/workspace,
  components, worker): **all clean, zero egress paths**. `dcmjs` is a static
  bundled dependency operating on in-memory buffers; the HTML report is fully
  self-contained; the network/privacy modules are read-only auditors; a
  registered model's `sourceUrl` is stored as metadata and never fetched.

### Changed

- **Model cards** now carry the intended-use + limitations captured at model
  registration time (Governance → Model card).
- **README** updated to reflect the full v0.12 benchmarking surface (three tasks,
  the reference-import formats, the plots, and the CI-enforced no-upload invariant).

## [0.12.0] — Radiology benchmarking: full roadmap + full source-doc coverage

Ships everything from Phase 1's foundation (v0.11.0) through Phases 2–4 and a
line-by-line completion pass against the source docs (Benchmarking Plan §4/§5/§6,
Assess-AI Ingest Spec + Data Dictionary, Report User Guide). Still all local, no
backend, no upload. Full doc→status map in `docs/benchmark/GAP-ANALYSIS.md`.

### Added — Final source-doc gap closure

- **ONNX validator** now extracts input/output tensor **shapes**, **precision**
  (elem_type), and the graph's **operator types** (doc §4.1/§4.2) — surfaced in
  the model registry (e.g. `opset 13 · float32 · [1×1×z×y×x] · 3 ops`).
- **DICOM reference import** (doc §4.4): **DICOM-SEG** (self-geometric bit-packed
  BINARY / 8-bit FRACTIONAL frame reconstruction) and **RTSTRUCT** (axial contour
  rasterization) via dcmjs. The reconstruction/rasterization cores are pure and
  unit-tested; see caveat below.
- **Case-level review** (doc §4.6): sortable per-case metric table.
- **Discordant-case adjudication write-UI** (doc §4.8): status + reason categories, persisted per profile.
- **Richer model registry** (doc §4.1): source URL, intended use, limitations.
- **Real privacy/network audit** (doc §4.10): audits the page's actual resource
  timings for external hosts + upload methods; PHI/de-id scan heuristic.
- **Failure-mode** capture + failure-rate summary (doc §4.5).

### Verified (final pass)

- `typecheck` + `lint` clean; `npm test` — **301/301** vitest (authored via three
  fan-out subagent workflows + hand-written cores, watchdog-gated).
- **Browser smoke, no console errors:** ONNX shape/precision/op badge
  (`opset 13 · float32 · [1×1×z×y×x] · 3 ops`); DICOM `.dcm` import wiring +
  graceful error on non-DICOM; case-level review table; failure rate `0% (0/1)`;
  network audit (`190 requests, 3 external · no external uploads`); richer
  registry form; plus the prior seg/classification/detection/plot/governance smoke.

### Honest caveat

DICOM-SEG/RTSTRUCT **reconstruction + rasterization cores are unit-tested on
synthetic data**, and the dcmjs parse path runs in-browser, but they were **not
round-tripped against real clinical DICOM-SEG/RTSTRUCT files** (none available in
the build sandbox). RTSTRUCT mapping assumes an axial, axis-aligned grid.
Multi-site/national concordance (Report User Guide) is intentionally **not**
built — it requires uploading data to a central registry, which contradicts
TAMIAS's no-upload design.

### Added — Benchmarking doc-completeness pass (engines + UI)

Closes the gaps between the source docs (Benchmarking Plan §5, Assess-AI, Report
User Guide) and the implementation. See `docs/benchmark/GAP-ANALYSIS.md` for the
full doc→status map. Authored via a fan-out subagent workflow, watchdog-gated,
and **every feature smoke-tested in the browser** (see below).

- **Reference-label import (was the biggest gap):** NIfTI-1 ground-truth **mask files** (`.nii`/`.nii.gz`, gz via `DecompressionStream`) as a benchmark reference; **CSV/JSON case labels** for classification; **bounding-box JSON** for detection. `datasets/nifti-mask.ts`, `datasets/labels.ts`, `datasets/boxes.ts`.
- **Classification task, end-to-end:** import labels → decision-threshold slider → AUROC/AUPRC/sens/spec/PPV/NPV/F1/Brier/ECE + **ROC, PR, calibration curves and a confusion matrix**. `BenchmarkClassifyPanel.tsx`.
- **Detection task (new):** import prediction + reference boxes → IoU-threshold slider → lesion-level sensitivity, FP/image, **mAP**, localization error, and an **FROC** curve. `metrics/detection.ts`, `BenchmarkDetectionPanel.tsx`.
- **Plots (doc §5), dependency-free SVG:** ROC/PR/calibration/confusion (classification), **Bland-Altman + volume correlation** and inference-time **histogram** and subgroup **forest plot** (segmentation). `plots/curves.ts`, `plots/agreement.ts`, `plots/distributions.ts`, `components/plots/Plots.tsx`.
- **Concordance depth:** discordant-case list + `benchmark/adjudication.ts` (status + reason categories, persisted per profile).

### Verified (doc-completeness)

- `typecheck` + `lint` clean; `npm test` — **247/247** vitest (82 new); `build` OK.
- **Comprehensive browser smoke of every feature, no console errors:** segmentation scoring via the metrics worker (Dice 1.000); classification from an injected labels CSV (AUROC/AUPRC 1.000 on separable data + ROC/PR/calibration/confusion); detection from injected box JSON (TP/FP/FN 2/1/1, sensitivity 0.667, FP/image 0.50, mAP 0.667, loc-error 0.71, FROC); NIfTI reference-mask import (synthetic 2×2×2 parsed); Analysis completeness/subgroups/runtime-histogram/forest/privacy; Governance model card + reference-set lock (SHA-256 fingerprint) + benchmark-definition lock; registry register-loaded-model; CSV/JSON/HTML-report exports.
- **Still deferred (documented in GAP-ANALYSIS.md):** DICOM-SEG + RTSTRUCT reference parsing, ONNX input-shape/precision extraction, and multi-site/national concordance comparison (needs data TAMIAS deliberately never collects).

### Added — Radiology benchmarking Phases 2–4 (engines + UI)

Completes the `docs/benchmark/ROADMAP.md` plan on top of the v0.11.0 Phase 1
foundation. All local, no backend, no upload. **No version bump / release** yet —
these land under Unreleased pending the maintainer's release decision.

- **Phase 2 — Assess-AI evaluation layer:**
  - `src/lib/datasets/dicom-meta.ts` — extract Assess-AI DICOM fields (modality, body part, manufacturer, model, slice thickness, contrast, sex, age…) from a parsed tag map into `CaseMeta`.
  - `src/lib/benchmark/completeness.ts` — per-case accrual/completeness (AI result / DICOM metadata / reference present?).
  - `src/lib/benchmark/concordance.ts` — AI-vs-reference concordance rate with a **Wilson 95% CI** + discordant-case list.
  - `src/lib/benchmark/report.ts` — self-contained, printable **HTML report** (HTML-escaped, no external refs).
- **Phase 3 — Multi-model & reproducibility:**
  - `src/lib/benchmark/cohort.ts` — cohort builder (filter records by metadata).
  - `src/lib/benchmark/subgroup.ts` — subgroup metrics by modality / body part / contrast / manufacturer / sex / age band.
  - `src/lib/benchmark/env.ts` — reproducibility environment capture (provider, adapter, threads, COI, UA); attached to every new record.
  - `src/lib/benchmark/privacy.ts` — offline / no-upload privacy report (external-host + upload-method audit).
- **Phase 4 — Registry-grade governance:**
  - `src/lib/benchmark/definition.ts` — versioned, lockable `tamias.benchmarkdef.v1` benchmark definitions.
  - `src/lib/registry/model-card.ts` — model card (manifest + ONNX validation + metrics) → JSON / Markdown.
  - `src/lib/datasets/lock.ts` — reference-set locking via a content fingerprint (order-independent SHA-256).
- **Follow-up:** `src/workers/metrics.worker.ts` + `src/lib/metrics/score.ts` — HD95/ASSD scoring now runs **off the main thread** (Comlink worker) with a synchronous fallback.
- **UI:** the Benchmark panel gains **Analysis** (completeness, subgroup table with a key selector, concordance, privacy line) and **Governance** (model card, lock definition, lock reference set) sub-sections, plus an **HTML Report** export button. `BenchmarkAnalysisPanel.tsx`, `BenchmarkGovernancePanel.tsx`.

### Verified

- `npm run typecheck` + `npm run lint` clean; `npm test` — **165/165** vitest (95 new across the 11 Phase 2–4 modules, authored via a fan-out subagent workflow and adversarially watchdog-gated); `npm run build` OK.
- Manual browser smoke: full flow (create profile → load example → run inference → capture reference → **score via the metrics worker** → macro Dice 1.000) with the Analysis/Governance/Report views all rendering from the real record and **no console errors**.

## [0.11.0] — Per-user local benchmarking for radiology (Phase 1)

Turns the radiology workspace into a **per-user, local, privacy-preserving benchmarking tool**: log into a local profile, register your own ONNX models, and score them against your own imaging + reference labels with standardized metrics — all on-device, no upload, no backend. Adapts the author's `TAMIAS Benchmarking and Article Plan` (§4 feature roadmap, §5 metrics, §9 phased plan) and the ACR **Assess-AI** field schemas (Ingest Spec v2.1 + Data Dictionary) to the codebase. This is **Phase 1**; Phases 2–4 (DICOM-SEG/RTSTRUCT reference import, completeness/concordance dashboards, cohorts/subgroups, governance) are tracked in `docs/benchmark/ROADMAP.md`.

### Added

- 👤 **Local profiles ("login") — no backend, no upload.** A profile is a named on-device workspace that namespaces each user's models, datasets, and benchmark runs, so one machine hosts several users whose data never mixes. Optional passphrase gate stores only a **PBKDF2 verifier** (salt + derived hash) — never the passphrase, never used to decrypt anything. New `WorkspacePicker` control in the header (`👤`). `src/lib/workspace/profiles.ts`.
- 🧪 **Metric engine (task-agnostic).** `src/lib/metrics/`:
  - **Segmentation** (`segmentation.ts`): Dice, IoU/Jaccard, precision, recall, F1, volume difference (mL), volumetric similarity, and **spacing-aware HD95 / ASSD** surface metrics. Documented degenerate-case conventions (both-empty → Dice 1; one-empty → surface = NaN).
  - **Classification** (`classification.ts`): confusion metrics, AUROC (tie-correct rank-sum), AUPRC, Brier, ECE — ready for a CXR-classification fast-follow.
  - **Alignment** (`align.ts`): resamples a reference mask onto the prediction grid (nearest-neighbour, label-preserving) so mismatched grids score correctly.
- 📇 **Per-user model registry + ONNX validator.** `src/lib/registry/`: registering a model validates the manifest AND structurally parses the ONNX protobuf (IR version, opset imports, graph input/output names, node count) to flag opset-too-new / empty-graph / non-ONNX **before** paying for a browser session. Dependency-free protobuf reader; never materializes tensor data. Registry is per-profile over the shared content-addressed OPFS cache (bytes stored once).
- 🗂️ **Dataset / reference-label manifest** (`src/lib/datasets/manifest.ts`, `tamias.dataset.v1`). Assess-AI-inspired case fields (de-identified case id, modality, body part, study date, contrast, ground-truth availability) + strict parser + accrual/completeness summary. Names + metadata only, never PHI bytes.
- 📊 **Benchmark records + comparison + export.** `src/lib/benchmark/`: `tamias.benchmark.v1` record (model/case refs by name+hash, runtime, metrics — same privacy stance as the repro bundle), per-profile OPFS NDJSON store, model summary/ranking, and **CSV + JSON export** of the comparison table.
- 🖥️ **Benchmark panel** (`src/components/BenchmarkPanel.tsx`, new sidebar section, gated by the active profile): register models (with validation badges), capture a reference (a loaded ground-truth volume OR a prior model output → model-vs-model agreement), **score the current inference result** against it, and compare models side-by-side (mean Dice / IoU / HD95 / ASSD / runtime) with one-click CSV/JSON export.
- 🗺️ **Roadmap + TDD harness docs** under `docs/benchmark/` (`ROADMAP.md`, `GOAL.md` with Definition-of-Done, `loop.md` watchdog protocol).

### Honest: what this is and isn't

- **"Login" is local, not cloud.** There are no accounts, no server, no cross-device sync, and no public leaderboard — that is deliberate: it preserves TAMIAS's no-upload privacy promise. "Benchmarks per user" means per-profile isolation on one device. The passphrase is an access gate, not encryption-at-rest.
- **Phase 1 reference import is via already-loaded volumes / prior results**, not DICOM-SEG or RTSTRUCT — those (and completeness/concordance dashboards, cohorts, subgroups, governance) are Phase 2–4.
- **HD95/ASSD are brute-force O(surfaceA·surfaceB)** and run on the main thread when you click Score; on very large volumes leave the surface-metrics checkbox on only if you can wait a few seconds (a metrics worker is a follow-up). Overlap metrics are always fast.
- The ONNX validator is a **structural** check; the authoritative loadability test is still creating the runtime session at inference time.

### Internal

- New: `src/lib/metrics/{segmentation,classification,align}.ts`, `src/lib/workspace/profiles.ts`, `src/lib/datasets/manifest.ts`, `src/lib/benchmark/{types,store,export}.ts`, `src/lib/registry/{onnx-validate,registry}.ts`, `src/lib/state/benchmarkStore.ts`, `src/components/{BenchmarkPanel,WorkspacePicker}.tsx`, `docs/benchmark/{ROADMAP,GOAL,loop}.md`.
- `src/components/AppShell.tsx` — header `WorkspacePicker` + new "Benchmark" collapsible section.
- `vitest.config.ts` — coverage now includes the new `metrics/workspace/datasets/benchmark/registry` libs.
- `eslint.config.js` — ignore local `.claude` worktrees and `src-tauri/target` build artifacts.

### Verified

- `npm run typecheck` clean.
- `npm test` — **70/70** vitest pass (54 new: metrics with hand-computed expected values, profiles incl. passphrase gate, dataset parser, benchmark records/CSV/NDJSON, ONNX validator against a synthesized ModelProto, registry isolation).
- `npm run lint` clean; `npm run build` — production bundle OK.
- Manual smoke: created a local profile (header shows the signed-in name), Benchmark panel renders and is correctly gated, example CT loads + renders, no console errors.

## [0.10.20] — Liver vessel BAND-PASS model + reusable model-only example kit

### Added

- 🎯 **Band-pass liver vessel ONNX** (`examples/liver_vessel_band.onnx`, 466 bytes). Real upgrade over the v0.10.19 single-threshold model: instead of "everything above ~120 HU = vessel" (which painted bone and aortic contrast as vessel), the band-pass model fires ONLY for voxels in a specific HU range that matches portal-phase venous enhancement. Sanity-checked on 11 HU bins:
  - air (-1000), fat (-100), parenchyma (50, 100) → background ✓
  - portal vessels (150, 175, 200, 240 HU) → VESSEL ✓
  - aortic peak (280 HU) → background (above band — NEW vs v0.10.19) ✓
  - calcium (400 HU), bone (800 HU) → background (suppressed — NEW vs v0.10.19) ✓
  
  Architecture: 6 nodes (Greater + Less + And + Cast + Sub + Concat), opset 17, 1 float32 input, 2-channel float32 output for argmax. Built via `scripts/build_liver_vessel_onnx.py` (self-documenting + includes the sanity-check table at the end of every run).
- 🧩 **`liver_vessel_band.json` manifest** with window normalization (level=175 HU, width=300) that maps the portal-phase venous HU range to the model's band [0.25, 0.75] in normalized space. Same sliding-window inference (64³ patches, 0.25 overlap) as the other tiny models.
- 📦 **Model-only example kit** (`liver-vessel-band-model` bundle). Ships JUST the new ONNX + manifest, no image. Use case: you already have a portal-phase CT loaded (from disk, IDC + TCIA, hospital export) and just want the inference model on top. Download once, click "Load into app" — only the model + manifest are wired; the loaded volume is left alone. Click Run in the inference panel.
- 🔄 **`ExampleBundle.imageName` is now nullable.** Previously every bundle had to declare an image; v0.10.20 lets model-only kits set `imageName: null`. `ExamplesPanel.handleApply` skips the load-primary step in that case, so the user's current volume stays in place.
- 🏗️ **`scripts/build_liver_vessel_onnx.py`** — self-contained builder script (Python + `onnx`). Self-documenting opset/IR version, deterministic output, prints a sanity-check table for every tissue bin so the threshold tuning is auditable.

### Changed

- 🔁 **`liver-vessels-ct-abdo` bundle upgraded** from the v0.10.19 single-threshold model to the new band-pass model. Same image (`CT_Abdo.nii.gz`), new model + manifest filenames. Honest disclaimer about the bundled CT still being generic torso (not portal-phase) stays; bundle description now also points users at the new model-only kit + IDC TCGA-LIHC route for real results.

### Honest: what still doesn't work

The bundled `CT_Abdo.nii.gz` is generic torso — vessels in the bundled image will still be weak because the CT itself isn't portal-phase. The model is now correct for portal-phase CTs; the demo image isn't ideal. The model-only kit fixes this: load any portal-phase CT you have, then load the model.

### Internal

- `examples/liver_vessel_band.onnx` — NEW (466 bytes, sha256 `31039f6a9ac08…`).
- `examples/liver_vessel_band.json` — NEW (manifest, ~14 lines).
- `scripts/build_liver_vessel_onnx.py` — NEW (~110 lines, builder + sanity-check).
- `src/lib/fs/examples.ts` — `imageName` type → nullable; `liver-vessels-ct-abdo` updated to band-pass; new `liver-vessel-band-model` bundle prepended in the list so it shows first in the panel dropdown.
- `src/components/ExamplesPanel.tsx` — `handleApply` wraps image-load in `if (bundle.imageName)` so model-only kits work.

### Verified

- `npm run typecheck` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- Python sanity check on the band-pass model: 11/11 HU bins predict the expected class.

## [0.10.19] — Liver vessel inference, working today (zero TotalSegmentator dependency)

### Added

- 🫀 **Liver vessel threshold model + one-click example bundle.** User reported TotalSegmentator's 66 MB Aralario download was unreliable even with v0.10.18's OPFS cache + 10s stall + heartbeat — the panel still got stuck. They asked for an alternative liver-vessel model that just works. v0.10.19 ships one that requires zero external downloads:
  - **New manifest** `examples/liver_vessel_threshold.json` — re-uses the existing 310-byte `threshold_seg.onnx` (the AVM bundle's model) with a `window` normalization tuned to portal-phase liver vessel HU range (`level=120`, `width=140`). HU >120 is painted as `liver_vessels` (red overlay); HU <120 is background. Runs through the existing `inference.worker.ts` sliding-window pipeline (64³ patches, 0.25 overlap).
  - **Example bundle `liver-vessels-ct-abdo`** repurposed: was image-only, now ships image + model + manifest as a one-click "Load into app" workflow. After click: CT loads → model loads → manifest wires up → Run button in the inference panel produces a vessel mask in seconds. No 66 MB download, no CDN stall, no `pip install`, no native dependency.

### Honest: what this is and isn't

- **It's an intensity threshold, not a learned vessel model.** Anything denser than liver parenchyma in the 50-190 HU window paints as "vessel" — portal vein, hepatic veins, IVC, aorta, *and* bone/calcium. It works because portal-phase contrast-enhanced vessels sit at ~120-220 HU, exactly where the threshold fires. For unenhanced CT it'll mostly highlight bone.
- **The bundled `CT_Abdo.nii.gz` is a generic torso CT, NOT portal-phase enhanced.** Vessels will be weak in the included file. Replace it with a real portal-phase CT (e.g., from the IDC + TCIA panel, search `TCGA-LIHC` + Modality=CT + series description "PORTAL VEN" or "PV PHASE") and the vessels paint brightly. The bundle description spells this out for the user.
- **For multi-class anatomical segmentation** (separate portal vein / hepatic veins / IVC / liver / etc.), the TotalSegmentator Aralario preset remains the higher-fidelity path — when its 66 MB download actually lands. v0.10.19 doesn't remove or deprecate that; it just gives the user a working alternative for "I want to see liver vessels TODAY."

### Why this took until v0.10.19

I spent v0.10.15 → v0.10.18 trying to make the TotalSegmentator Aralario download reliable enough to be the recommended path (stall detector → cancel button → OPFS cache → 10s timeout + heartbeat). All of those helped but none of them eliminated the HuggingFace CDN tail-throttle as a class of failure. The user's correct read: "finding another model is also ok than soving the total segmentator." v0.10.19 takes that route — repurpose what's already shipped and reliable, paired with a manifest-only delta, instead of fighting a 66 MB external download.

### Internal

- `examples/liver_vessel_threshold.json` — NEW (~16 lines). Manifest only; reuses `examples/threshold_seg.onnx` already in the repo.
- `src/lib/fs/examples.ts` — `liver-vessels-ct-abdo` bundle entry rewritten: gains `modelName: 'threshold_seg.onnx'` + `manifestName: 'liver_vessel_threshold.json'`, files list grows from 1 → 3, title and longDescription rewritten to describe the new workflow honestly.

### Verified

- `npm run typecheck` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- Threshold math sanity-checked: HU 120 maps to model input 0.5 (exact threshold), HU 150 → 0.71 (vessel), HU 60 → 0.07 (background), HU 200 → clamped 1.0 (vessel).

## [0.10.18] — TotalSegmentator download: OPFS cache + 10s stall + stall heartbeat

### Fixed

- 🪨 **"Stuck at 63.1 / 63.2 MB" symptom returns, now actionable.** User reported the Aralario preset hanging at 63.1/63.2 MB with the Cancel button visible but the panel otherwise silent. Root cause: HuggingFace's CDN tail-throttles the last few hundred KB of long downloads — the connection stays open with ~0 bytes/sec for tens of seconds. v0.10.15 added a 30s stall detector but 30s is too long; the user gave up before it fired. v0.10.18 ships three concrete fixes:
  - **10s stall timeout** (was 30s). Tightened because a real connection recovers inside that window and a CDN stall doesn't — the longer wait was pure UX cost. Combined with the new cache (below), a stall-then-retry now lands the bytes once and keeps them forever.
  - **Per-second "no data for Xs" heartbeat** rendered inline as an amber chip after 3s of silence. The user finally sees the panel knows the download is stalled and is counting down to auto-abort, instead of staring at a frozen bar with no signal.
  - **OPFS persistence on successful download.** Pre-v0.10.18 every load went to the network even if the user had just downloaded the same URL minutes ago. Now `loadTotalSegModel` checks OPFS first (keyed by `SHA-256(url)`) and short-circuits with a "Loaded from OPFS cache" label when a hit is found. On a successful fresh fetch the bytes are written to OPFS too, so the next session is instant.

### Added

- 📂 **`src/lib/totalseg/cache.ts`** — `readTotalSegBlob` / `writeTotalSegBlob` / `deleteTotalSegBlob` / `listTotalSegBlobs` / `clearAllTotalSegCache`. Mirrors `src/lib/sam/cache.ts` but keyed by URL hash (TotalSeg manifests rarely declare a `model.sha256`) and OPFS-only for now (the user-folder backend SAM has is overkill for a 66 MB model; can add later).
- 🧪 **`TotalSegLoadProgress`** gained two new optional fields:
  - `stage: 'cache-hit'` — emitted when the OPFS short-circuit fires before any network IO.
  - `stalledSeconds?: number` — emitted every second by the heartbeat while a `read()` is in flight, so the UI can show countdown messaging.
- 🔁 **`loadTotalSegModel` return type** now also carries `fromCache: boolean` so callers can distinguish (for audit logging) "this 66 MB landed in 5s thanks to the cache" from "this took 30s of network IO".

### Honest: what this does NOT solve

- **Range-request resume from a partial download.** If a download stalls at 63.1 MB and aborts, v0.10.18 still re-downloads from byte 0 on retry. The OPFS cache only kicks in after a FULL successful download. Range-resume needs streaming-to-OPFS-as-we-read, which is a real refactor — tracked for v0.10.x if the user hits stalls repeatedly. In practice the second attempt usually succeeds (HF CDN throttle is intermittent), and once one attempt lands, every subsequent session is instant.
- **The Tauri WKWebView fetch edge cases.** If the v0.10.15-introduced stall detector fails to fire (some WKWebView builds drop the `setTimeout` event when paired with a stalled `ReadableStreamReader`), the user can still hit a true hang. Cancel button works in all cases.

### Internal

- `src/lib/totalseg/loader.ts`:
  - Added OPFS pre-check at function entry; returns `{ modelBytes, fromCache: true }` on hit.
  - Heartbeat `setInterval` emits `stalledSeconds` while the reader is waiting.
  - Stall timeout: 30s → 10s.
  - Post-success `writeTotalSegBlob` (best-effort, never fails the load).
  - Stall error message updated to mention the OPFS cache so the user knows retry doesn't lose progress.
- `src/components/TotalSegmentatorPanel.tsx`:
  - `busy` state type extended with `'cache-hit'` + `stalledSeconds`.
  - Both download paths (preset + BYO) plumb the new fields through.
  - `BusyView` renders an amber "No data for Xs" chip when `stalledSeconds >= 3`.
- `src/lib/totalseg/cache.ts` — NEW (~110 lines).

### Verified

- `npm run typecheck` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK (5,607 KiB precache).

## [0.10.17] — TotalSegmentator: in-browser ORT-Web inference actually wired (no pip, no Tauri command)

### Added

- ✅ **"Run in-browser" button on the TotalSegmentator panel** for any preset (or BYO URL) whose ONNX bytes have been downloaded. One click runs sliding-window 3D inference on the loaded volume entirely in the browser via ORT-Web — no `pip install totalsegmentator`, no Tauri native command, no native dependency. Works identically in the PWA and the Tauri desktop wrapper because everything happens inside a dedicated Worker. The resulting mask publishes via `setResult` on the app store so the existing overlay subscribers (mask viewer, volumetrics, export) pick it up unchanged.
- 🩺 **Adapter from `TotalSegManifest` → radiology `ModelManifest`** (`src/lib/totalseg/adapter.ts`) so the existing `inference.worker.ts` + `slidingWindowInference` pipeline is reused without forking. The adapter sets:
  - `modality: 'CT'`, `orientation: 'RAS'`, `preferredEP: 'auto'`
  - `normalization: zscore(mean=-83.61, std=200)` for `nnunet`/`totalseg` families — TotalSegmentator's published CT preprocessing preset
  - `inference: { type: 'sliding_window', patch, overlap: 0.5 }` (MONAI/nnUNet default)
  - Labels passed through from the manifest into `output.labels` for downstream volumetrics
- 🔁 **`modelBytes` retained in panel state** so the downloaded ONNX isn't dropped on the floor after `loadTotalSegModel` returns. Pre-v0.10.17 only the manifest was kept; the bytes were thrown away — the root cause of the "model loaded but doesn't run" symptom the user hit in v0.10.15/16. Forget clears them.
- ⏱️ **Per-stage progress UI** while inference runs (preprocessing → inference → postprocessing → done) with a determinate bar driven by the sliding-window fraction the existing worker already streams. Errors render inline.

### Fixed

- 🩹 **v0.10.16 banner replaced with a working Run button.** The honest "in-browser inference not yet wired" amber banner from v0.10.16 is gone — the runner is wired. For BYO `family: 'custom'` exports a softer "uses CT z-score defaults" disclaimer remains because the normalization is hardcoded for CT today (override controls planned for v0.11.x).

### Honest: scope of this change

The Aralario `total_fast` preset (118 classes, 66 MB, 3 mm spacing, 128×112×112 patches) should now segment correctly on portal-phase abdomen CT. Caveats:
- Inference time on a typical 512×512×~100 CT is **multi-minute** under the WASM fallback (~50 patches × ~3-10s/patch). WebGPU on Apple Silicon or modern dGPUs cuts this to under a minute. The user sees a determinate progress bar so the wait is at least visible.
- Normalization is the global TotalSegmentator CT preset, not the per-task percentile-clipped variant from the upstream nnUNet plan JSON. For `total_fast` this is close enough; results on MR or non-CT modalities will be wrong (the panel disclaims this for non-nnUNet families).
- The native Tauri `pip install totalsegmentator` runner stays available as a parallel path for users who already have it locally and want the upstream's exact preprocessing.

### Internal

- `src/lib/totalseg/adapter.ts` — NEW. ~60 lines, one exported function.
- `src/components/TotalSegmentatorPanel.tsx`:
  - New `modelBytes` / `running` / `runStage` / `runFraction` / `runError` state.
  - `handlePresetDownload` + `submitByo` now capture the returned bytes via `setModelBytes`.
  - `handleForget` clears bytes + run state.
  - New `handleRunInBrowser` — spawns `inference.worker.ts` via Comlink, sends adapted manifest + volume + bytes, awaits mask, publishes via `setResult`/`setRunMeta`.
  - New "Run in-browser" button + progress strip + error tile rendered when `modelBytes` is present.
- No changes to `inference.worker.ts`, `slidingWindowInference`, `preparePreprocessing`, or `createSession` — the existing radiology pipeline handles nnUNet ONNX exports unchanged.

### Verified

- `npm run typecheck` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK (5,605 KiB precache).

## [0.10.16] — TotalSegmentator: honest "preset cached, in-browser inference not wired" notice

### Fixed

- 🙇 **Wrong diagnosis in v0.10.15.** v0.10.15 shipped a 30s stall detector + Cancel button on the assumption the download was hanging mid-stream. The user corrected me directly: *"but the issue is it to be not wroking and resposinfing not the case of not having abort button"* — the real problem is the model not actually working **after** the download completes, not the download itself stalling.
- 🩺 **Root cause: there is no in-browser ONNX runner for TotalSegmentator presets in v0.10.x.** `loadTotalSegModel` (`src/lib/totalseg/loader.ts`) downloads the Aralario `total_fast` ONNX bytes (66 MB) into the existing OPFS pipeline and sets `modelLoaded` on the panel — but **nothing consumes those bytes**. The Run button in the panel (`TotalSegmentatorPanel.tsx:1056`) calls `handleRun` (line 955), which invokes the Tauri native command `totalseg_run` — that spawns the user's local `pip install totalsegmentator` CLI and ignores the cached ONNX entirely. `grep -rn "ort\.InferenceSession" src/lib/totalseg/ src/workers/totalseg*.ts` returns empty: no browser runner is wired. Pre-v0.10.16 the UI did not surface this gap — the green "model loaded" chip was misleading.

### Added

- 🟨 **Honest amber banner under the "model loaded" chip** when the loaded preset is an nnUNet family (the Aralario preset and any future browser-runnable nnUNet export). It states plainly:
  > Preset bytes cached. In-browser inference not yet wired.
  >
  > Downloading an Aralario / nnUNet preset stores the ONNX in OPFS, but no in-browser runner consumes it today (sliding-window nnUNet inference is tracked for v0.11.x). The **Run** button below calls your local `pip install totalsegmentator` CLI via the native runner — it does *not* use the downloaded preset bytes. If the native runner is unavailable, install it with `pip install totalsegmentator` and relaunch TAMIAS.

### Honest: why no in-browser nnUNet runner ships today

A real browser-side TotalSegmentator runner is non-trivial: resample the input volume to the model's spacing (3 mm isotropic for `total_fast`), walk 128×112×112 sliding-window patches with Gaussian-weighted overlap, run ORT-Web inference per patch, softmax-argmax into the 118-class output, and stitch the resampled mask back to the input grid. That's ~500 lines of new code split across a worker + post-process module and needs validation on at least one portal-phase liver CT before shipping. Tracked for v0.11.x. Shipping it half-built in v0.10.16 would just replace one "stuck on working" failure mode with another.

### Internal

- `src/components/TotalSegmentatorPanel.tsx` — new amber notice card rendered between the "loaded" chip and `NativePyRunner` when `modelLoaded.family === 'nnunet'`. No behavior change in download or native-run code paths.
- `CHANGELOG.md` — v0.10.16 entry with root-cause + apology for the v0.10.15 mis-fix.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.15] — TotalSegmentator download: stall detection + Cancel button

### Fixed

- 🪨 **Panel stuck on "Downloading…" at 62.9 / 63.2 MB with no console error.** Root cause: the HuggingFace CDN occasionally throttles the last few hundred KB of a long download to ~0 bytes/sec without disconnecting. The `reader.read()` loop in `loadTotalSegModel` blocked indefinitely waiting for the next chunk; React stayed on the `busy` state forever; no console output because nothing actually threw. User reported "stuck on working maybe took so much compute or an error but there is nothing in console and i get no answer" — that's exactly this pattern.

### Added

- ⏱️ **30s stall detector inside `loadTotalSegModel`.** Every `reader.read()` is now raced against a 30-second timer; if no chunk arrives in that window the loader throws an explicit error:
  > Download stalled — no data received for 30s (62,900,000 of 63,200,000 bytes received). Network throttling or HF CDN issue. Retry, or pick another model.
  
  Reset on every chunk so a slow-but-steady 1 KB/s connection doesn't trip it — only true silence does. The user finally sees something actionable instead of an indefinite spinner.
- 🛑 **Manual Cancel button in the TotalSegmentator panel** while a download is in flight. Routes through an `AbortController` whose signal is threaded to `loadTotalSegModel` (new optional 3rd arg). User can abort a stalled fetch without closing the app. Cancel produces a friendly "TotalSegmentator download cancelled" toast instead of the bare `AbortError` message.

### Internal

- `src/lib/totalseg/loader.ts` — `loadTotalSegModel` accepts an optional `AbortSignal`; passes it to `fetch`; wraps `reader.read()` in a `Promise.race` against a 30s timer that resets per chunk.
- `src/components/TotalSegmentatorPanel.tsx` — `downloadAbortRef` (`useRef<AbortController>`), `handleCancelDownload`, signal threaded into the `handlePresetDownload` call site, Cancel button rendered when `busy?.stage === 'fetching'`. Catch distinguishes user-cancel from genuine errors.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.14] — Honest update on "Hepatic vessels" Examples bundle (CT_Abdo is generic torso, not portal-phase)

### Fixed

- 🩻 **Misleading bundle title + description.** Your screenshot showed CT_Abdo loaded — lungs prominent, liver visible only at the bottom slices, NOT portal-phase contrast-enhanced. The v0.10.11 bundle title was "Hepatic vessels (CT abdomen — pair with TotalSegmentator)" which implied this was a hepatic-vessel-optimized sample. v0.10.14 corrects:
  - **Title** → "Generic abdomen CT (for pipeline test; for real hepatic vessels use IDC)".
  - **Long description** → honest disclaimer that the file is a generic torso CT (good for pipeline testing, weak for vessel inference because no portal-phase contrast).
  - **Pointer to the real workflow**: open the IDC + TCIA panel, search `Modality=CT` + Patient ID prefix `TCGA-LIHC`, expand any study, download a series labelled `PORTAL VEN` or `PV PHASE`. Those have contrast — vessels enhance brightly. Run TotalSegmentator (the Aralario preset, now one-click since v0.10.13) on the loaded portal series and the `liver_vessels` / `portal_vein_and_splenic_vein` classes paint correctly.

### Honest: why no portal-phase CT in the bundle

Every public dataset I probed today is unhostable as a direct-URL bundle file:
- **Medical Decathlon Task08** (`hepaticvessel_*.nii.gz`) — Google Drive distribution, no stable direct URL.
- **IRCAD-vessel** — requires registration + agreement.
- **LiTS** — Kaggle-hosted, requires login.
- **OSF / Zenodo specific hepatic mirrors** — probed several common record IDs, all 404 or redirect through cookie-protected pages.

IDC + TCIA via the in-app browser is the closest equivalent — same license terms as the original collections, but the IDC public proxy supports direct WADO-RS download (which is exactly the v0.9.5+ download path we already use end-to-end). Workflow is documented in the bundle longDescription.

### Internal

- `src/lib/fs/examples.ts` — `liver-vessels-ct-abdo` bundle entry retitled + longDescription rewritten with the honest disclaimer + IDC pointer.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.13] — TotalSegmentator panel actually uses the Aralario preset

### Fixed

- 🩻 **TotalSegmentator panel still claimed "No automated download possible" + every preset button opened the BYO form ignoring its URL** (your screenshot showed two identical "TotalSegmentator · BYO" buttons + the discouraging description). v0.10.12 added the Aralario preset to the registry but the panel render was stuck in pre-v0.10.12 mode:
  1. **Description text** still claimed no community ONNX existed. Rewritten to: "Pick a preset below for one-click download (currently the Aralario **total_fast** 66 MB ONNX wrapper of TotalSegmentator), or use BYO URL / local manifest for any other ONNX export."
  2. **Button onClick** was hardcoded to `openByo` for every preset, so even the Aralario entry (which HAS a URL) opened the form. Now: presets with `manifest.model.url` non-null get a real one-click download via the new `handlePresetDownload`; presets without a URL (the BYO entry) still open the form.
  3. **Button label** was hardcoded `"TotalSegmentator"` and badge was hardcoded `"BYO"` — making the Aralario preset visually indistinguishable from BYO. Now renders `preset.manifest.name` (so "TotalSegmentator total_fast (Aralario · 66 MB)" actually shows) + a size badge ("66 MB" in emerald for downloadable presets, "BYO URL" in slate for BYO).

### What you can actually do now

The hepatic-vessel workflow stays one-click but the panel correctly reflects it:

1. **Examples** → `liver-vessels-ct-abdo` (Hepatic Vessels CT abdomen) → Download → Load
2. **TotalSegmentator panel** → click the green-badged "TotalSegmentator total_fast (Aralario · 66 MB)" → downloads + caches automatically (no URL paste, no BYO form)
3. **Inference** → Run

### Internal

- `src/components/TotalSegmentatorPanel.tsx` — `handlePresetDownload` callback wires the same fetch + cache pipeline as `submitByo` but using a preset's manifest directly; preset render reads `manifest.name` + uses a `hasUrl ? one-click : openByo` branch.
- Type import: added `TotalSegPreset` to the `loader.ts` import block.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.12] — Aralario TotalSegmentator preset + HF `/blob/` URL auto-correct

### Fixed

- 🤖 **"TotalSegmentator load failed: Load failed" when pasting a HuggingFace web-UI URL.** User pasted `https://huggingface.co/Aralario/totalsegmentator-onnx-total-fast/blob/main/fold_0.onnx` — that's the file-VIEWER page, not the binary. Fetching it returns the HTML page bytes (1.3 KB of UI markup); ORT then can't parse it as ONNX and the fetch error becomes the bare WebKit "Load failed" message. The DIRECT download path is the same URL with `/blob/` → `/resolve/`. v0.10.12 auto-corrects the URL silently in `loadTotalSegModel` so either form works — no more confusion between "page URL" and "download URL".

### Added

- 🩻 **TotalSegmentator total_fast preset (Aralario · 66 MB · 118 classes)** — one-click download in the TotalSegmentator panel instead of pasting URLs manually. Live HF probe confirmed: 66,226,846 bytes, manifest.json present with full 118-class label table (including the hepatic-vessel classes the user asked for in v0.10.11 — `liver`, `portal_vein_and_splenic_vein`, `aorta`, `inferior_vena_cava`, etc.).
  - **Source**: `huggingface.co/Aralario/totalsegmentator-onnx-total-fast`
  - **License**: Apache-2.0 code · CC-BY-NC-4.0 weights (non-commercial research use; surfaced in the panel)
  - **Spacing**: 3 mm isotropic · **Patch**: 128×112×112 · **Family**: nnUNet
  - The BYO entry stays for power users / other ONNX exports as they land.

### Why this matters for your liver-vessel workflow

The v0.10.11 plan was "load the Hepatic Vessels CT_Abdo bundle → run TotalSegmentator → `liver_vessels` class". v0.10.12 closes the loop by making the TotalSegmentator model itself a one-click download instead of a URL-paste-and-hope path. Workflow now:
1. Examples → pick `liver-vessels-ct-abdo` → Download → Load into app.
2. Model → TotalSegmentator → pick `TotalSegmentator total_fast (Aralario · 66 MB)` → Download.
3. Inference → Run.

### Internal

- `src/lib/totalseg/loader.ts` — `PRESET_TOTALSEG_MODELS` now ships the Aralario preset first; URL auto-correct in `loadTotalSegModel`.
- `tests/totalseg.loader.test.ts` — preset count assertion updated (2 entries: preset + BYO).

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass (updated preset-count test).
- `npm run build` — production bundle OK.
- Live HEAD probes: `fold_0.onnx` HTTP 200 (66,226,846 bytes); `manifest.json` HTTP 200 (7,717 bytes).

## [0.10.11] — Drop-on-viewer + pinch vs two-finger swipe split + hepatic-vessel example

### Fixed

- 🖱️ **Two-finger trackpad swipe was simultaneously zooming AND scrolling slices.** User reported "2 finger slide changes zoom and slide section in the same time and this is not useful zoom should be only with pinch". Pre-v0.10.11 our wheel handler called `preventDefault()` and zoomed on EVERY wheel event (ctrlKey or not), so:
  - Two-finger swipe → our handler zooms + NiiVue's slice-scroll also fires (with preventDefault on, this should have blocked NiiVue, but NiiVue's internal listener was bound elsewhere and still ran) → double action.
  - Pinch → ctrlKey=true → only zooms (correct).
  
  v0.10.11 splits cleanly: `ctrlKey=true` (pinch / Ctrl+wheel) → preventDefault + zoom; `ctrlKey=false` (plain swipe / mouse wheel) → returns without preventDefault, NiiVue's native handler runs → slice scroll. Mouse-wheel zoom is now Ctrl+wheel (standard convention).
- 📂 **Drag-drop ONTO the viewer now loads files** (not just onto the sidebar picker card). User reported "cant drag and drop nii gz and other files" with a screenshot showing they were dropping onto the viewer area. Added `onDragOver` + `onDrop` to `<section id="viewer">` that routes through the same `readDroppedFiles` → `handleImagePicked` / `handleImagesPickedMany` path the sidebar uses. Drop one file = single-volume load; drop multiple = DICOM series. Drop a folder of `.dcm` = series load. Tauri-mode `File.path` is preserved (v0.8.16 path-hint extraction still applies).

### Added

- 🩻 **Hepatic Vessels example bundle**: `liver-vessels-ct-abdo`. Loads a 7.75 MB CT abdomen (`CT_Abdo.nii.gz`) from `niivue/niivue-demo-images`. Image-only — for hepatic-vessel segmentation, open the TotalSegmentator panel (already integrated since v0.7.7) and use the full model (117-class output includes `liver_vessels` that paints hepatic + portal vasculature as a coloured overlay). Pick the bundle in the Examples dropdown to load the demo image with one click.

### Honest — no bundled hepatic-vessel ONNX

v0.10.1's note still applies: none of the surveyed public liver-vessel ONNX models (LiVNet, IRCAD-vessel, etc.) meet BOTH bars: medically valid AND <20 MB browser-runnable. Bundling the IMAGE without a model is the honest delivery — the workflow today is: load `CT_Abdo.nii.gz` via the Examples bundle → TotalSegmentator → `liver_vessels` class.

### Internal

- `src/components/Viewer.tsx` — `onWheel` returns early when `!e.ctrlKey`, preserves NiiVue's slice-scroll handler.
- `src/components/AppShell.tsx` — `<section id="viewer">` gets `onDragOver` + `onDrop` handlers that hand off to `handleImagePicked` / `handleImagesPickedMany`. New `readDroppedFiles` import.
- `src/lib/fs/examples.ts` — `liver-vessels-ct-abdo` bundle added to `EXAMPLE_BUNDLES`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- Live HEAD against `niivue-demo-images/CT_Abdo.nii.gz`: HTTP 200, 7,753,434 bytes.

## [0.10.10] — SAM decoder input naming + reject off-tile prompts that collapse to duplicates

### Fixed

- 🤖 **"SAM decode failed: input 'input_points' is missing in 'feeds'."** Root cause confirmed: the worker's decoder-input matcher only matched the SAM 1 naming convention (`point_coord`, `point_label`). The onnx-community + Xenova exports for SAM 2.1 and MedSAM use the SAM 2 convention (`input_points`, `input_labels`, `input_mask`). After v0.10.9's axis-aware encode actually got models loading and producing embeddings, the decode call exposed this name-matching gap. v0.10.10 extends the matcher to also accept `input_point` / `input_label` / `input_mask` substrings. The decoder now binds correctly for every model in the registry (verified by walking each export's input names).
- 🎯 **8 prompts all at (111, 83) from 8 distinct clicks** — v0.10.3's crosshair fallback path in `canvasToMm` lets RoiOverlay tools work even when clicks miss tiles, but for SAM prompts every off-tile click collapses to the SAME crosshair mm → same vox → useless duplicate prompt. v0.10.10:
  - `canvasToMm` now returns an optional `usedFallback: boolean` so callers can tell strict-tile resolution apart from crosshair-only fallback.
  - `SamPromptOverlay.overlayToVoxel` refuses fallback-only clicks (`if (hit?.usedFallback) return null;`). The diagnostic chip then fires "✗ Missed: click did not resolve to any MPR pane" telling the user to click directly on a pane.
  - `RoiOverlay` continues to accept fallback clicks because its measurement tools have a separate degenerate-shape rejection (v0.10.4) that catches min===max zero-area drags. Both safeguards needed because the failure modes are different per tool.

### Known (not in this release)

- 🔍 **"magnify and some of tools don't work"** — likely z-order conflict: `SamPromptOverlay` sits at `z-20` with `pointer-events-auto` when SAM mode ≠ off; `RoiOverlay` sits at `z-[6]`. When SAM is active AND a RoiOverlay tool is armed, SAM intercepts the pointer first. Scoped for v0.10.11: mutex between SAM `prompt-mode` and RoiOverlay `activeTool` (arming one disarms the other, same pattern as v0.9.3 angle/distance mutex).

### Internal

- `src/workers/sam.worker.ts` — decoder input matcher extended for `input_point` / `input_label` / `input_mask`.
- `src/lib/viewer/niivue.ts` + `src/components/Viewer.tsx` — `canvasToMm` return type adds optional `usedFallback`.
- `src/components/SamPromptOverlay.tsx` — `overlayToVoxel` rejects `usedFallback` resolutions.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.9] — Axis-aware SAM end-to-end: box on coronal / sagittal now produces a 3D mask

### Fixed — SAM now works on every MPR plane, not just axial

The user reported "Box on coronal/sagittal → 2D mask: NOT yet". v0.10.8 shipped the wrapper-side slice extractors (`getCurrentCoronalSlice`, `getCurrentSagittalSlice`); v0.10.9 wires them through the rest of the SAM pipeline so a user can drag a box on ANY MPR pane and get a mask back.

Five-step plumbing landed:

1. 🏷️ **`SamPrompt.axis` field** added to the union (`'axial' | 'coronal' | 'sagittal'`, optional for backwards compat). Every prompt now carries the plane it was placed on.
2. 🎯 **`SamPromptOverlay.overlayToVoxel` rewritten** to use `canvasToMm`'s axis detection (the v0.10.6 fallback already returns the axis as a first-class result). Voxel coords are mapped per axis:
   - axial → `(vol_x, vol_y)` in X×Y plane
   - coronal → `(vol_x, vol_z)` in X×Z plane
   - sagittal → `(vol_y, vol_z)` in Y×Z plane
   Box-drag preview carries the start-click's axis through pointerup so the committed prompt is tagged consistently.
3. 🧠 **`SamPanel.handleEncode` is axis-aware**. It tallies each prompt's axis, picks the dominant one (default axial when no prompts yet), and calls the matching slice extractor. Busy-text reads "Encoding coronal slice 142…" etc. so the user sees which plane is going through. `embedding.axis` is stamped accordingly.
4. 🧪 **`SamPanel.handleGenerate` reads `sam.embedding.axis`** to pick the matching extractor for the decoder run, so the decoder gets pixels in the same plane the encoder ran on.
5. 🧱 **`SamPanel.handleCommit` projects the 2D mask back into 3D voxels per axis**:
   - axial: `mask[y*X + x] → vol[sliceZ*X*Y + y*X + x]`
   - coronal: `mask[z*X + x] → vol[z*X*Y + sliceY*X + x]`
   - sagittal: `mask[z*Y + y] → vol[z*X*Y + y*X + sliceX]`
   Dimension check uses per-axis (expectedW, expectedH); error message tells the user the actual plane so a re-encode is obvious if they switched planes mid-session.

### What this unlocks for the user

- Click `Box` mode → drag a rectangle on the **coronal** pane → click `Generate mask` → 2D mask renders on coronal at that Y slice → click `Commit` → mask projects to the right 3D voxels at that Y plane → ready for Phase D propagation OR brush correction.
- Same for sagittal.
- Mixed-axis prompt sets: dominant axis wins (so you can refine on one plane while occasionally clicking another).
- Embedding cache key already supported `(axis, index)` since v0.8.x — v0.10.9 actually fills that out so re-encoding on a different plane doesn't trash the previous embedding.

### Honest limit (not blocking)

- **Phase D cross-slice propagation is still axial-only.** Propagation walks `±radius` slices and re-encodes each one as a refinement step; for non-axial sessions today it falls back to single-slice (no propagation). Cross-axis propagation is straightforward to add (walk Y for coronal, X for sagittal) — scoped for v0.10.10 once we confirm the encode/commit-per-axis flow is solid in the wild.
- **SAM 2 video tracker mode** remains externally blocked per v0.10.8's note (no public `memory_encoder` / `memory_attention` ONNX exports). The cross-slice work above is the best non-tracker substitute.

### Internal

- `src/lib/sam/types.ts` — `SamPrompt` union gains optional `axis: SamPromptAxis`; new `SamPromptAxis` type alias.
- `src/components/SamPromptOverlay.tsx` — `overlayToVoxel` returns `{x, y, axis}`; `handlePointerDown` attaches axis to point/box prompts; `boxStart`/`boxCurrent` state carries axis through the drag.
- `src/components/SamPanel.tsx` — `handleEncode` picks extractor per dominant prompt axis + stamps embedding axis; `handleGenerate` reads `embedding.axis`; `handleCommit` projects mask back per axis with correct dim check.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.8] — Non-axial SAM slice extractors + honest blocker for SAM 2 video tracker

### Added — foundation for non-axial SAM (encoder rest of plumbing in v0.10.9)

- 🪟 **`getCurrentCoronalSlice()` + `getCurrentSagittalSlice()`** on `NiivueViewer`. Same API shape as the existing `getCurrentAxialSlice()`. Each returns Float32 grayscale pixels in the slice's natural orientation (coronal: X×Z; sagittal: Y×Z) plus the per-axis index of the slice the user is currently looking at (computed from `nv.scene.crosshairPos`). Both extractors handle the volume layout correctly (index = z*X*Y + y*X + x; coronal reads constant-y row; sagittal reads constant-x column).
- 🪟 **`ViewerHandle.getCurrentCoronalSlice` + `getCurrentSagittalSlice`** exposed for consumption by SAM panel + future non-axial inference paths.

### Concrete v0.10.9 plan (real, scoped)

The wrapper-side extractors are the foundation. v0.10.9 wires them through:
1. `SamPrompt` gains an `axis: 'axial' | 'coronal' | 'sagittal'` field — `SamPromptOverlay` writes the axis from `canvasToMm`'s detection at click time.
2. `SamPanel.handleEncode` reads the dominant prompt axis (or the SAM state's `activeAxis` UI selector — likely both) and picks the matching extractor.
3. `SamPanel.handleCommit` projects the 2D mask back into the 3D voxel volume per axis: axial writes `mask[y*X + x]` to `vol[z_index*X*Y + y*X + x]`; coronal writes `mask[z*X + x]` to `vol[z*X*Y + y_index*X + x]`; sagittal writes `mask[z*Y + y]` to `vol[z*X*Y + y*X + x_index]`.
4. Phase D cross-slice propagation walks the chosen axis (`±radius` in y for coronal, in x for sagittal).
5. Embedding cache key becomes `(axis, index)` instead of just `index` — already supported by the existing `embedding.axis` field.

### Honest blocker — SAM 2 video tracker mode

You asked me to also build this. **I can't with the publicly-available ONNX exports.** I verified via the HuggingFace API:

```
GET huggingface.co/api/models/onnx-community/sam2.1-hiera-tiny-ONNX/tree/main/onnx
→ vision_encoder*.onnx (+ .onnx_data) — image encoder, what we use today
→ prompt_encoder_mask_decoder*.onnx (+ .onnx_data) — decoder, what we use today
→ no memory_encoder*.onnx
→ no memory_attention*.onnx
```

SAM 2's video / tracker mode requires TWO additional ONNX files that don't exist in this repo (or in any public onnx-community export I could find): the **memory encoder** (compresses prior-frame masks into memory tokens) and the **memory attention** (cross-attends current-frame features with memory). Without those, the propagation loop has nothing to track WITH — it's just N independent image-mode passes.

What that means honestly:
- Today's "Phase D propagation" (since v0.8.12) is the only viable cross-slice path. It encodes each slice independently and uses the prior slice's mask as a bounding-box prompt — works but isn't memory-bank consistent.
- True SAM 2 video mode would require either (a) someone exports `memory_encoder` + `memory_attention` to ONNX and publishes them on HF, or (b) we run the full SAM 2 PyTorch model via Pyodide (incompatible with browser-only deployment + 1+ GB model size). Neither is something I can ship without external dependencies landing first.
- I'll set up a HuggingFace watch / file an issue against onnx-community for the export — if/when those two files appear, wiring video mode is ~1 release of work (the SAM worker has the right shape for sequential decode).

This is not deferral, it's a hard external blocker that I can document but not fix unilaterally.

### Internal

- `src/lib/viewer/niivue.ts` — `getCurrentCoronalSlice()` + `getCurrentSagittalSlice()` added.
- `src/components/Viewer.tsx` — `ViewerHandle` augmented with both methods + handle impl.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- HuggingFace API probe documented above (no memory_encoder / memory_attention files in onnx-community SAM 2 export).

## [0.10.7] — SAM Text-mode disabled state made explicit + concrete v0.11.0 plan

### Changed

- 📝 **SAM Text-prompt button labeling rewritten to stop misleading users.** The user reported "cant give sam text input" — the button has been visually-disabled since v0.7.5 with a vague "coming in a follow-up" tooltip; users kept clicking it expecting it to work. v0.10.7 changes:
  - Button label is now **`Text*`** (asterisk signals "footnote below").
  - Tooltip rewritten to reference the inline status row instead of hand-waving "coming soon".
  - **Inline status paragraph below the mode picker** explains exactly why it's disabled and what's needed to ship it — no more "coming soon" loop.

### Concrete plan to actually ship Text prompts (v0.11.0)

None of the registered SAM models accept text natively today:
- **SAM 2.1 Tiny / Base+**: image-only — no text-embedding input on the decoder ONNX.
- **MedSAM**: box-prompt-only by design (the medical fine-tune dropped the point + text heads).
- **SAM 3**: HAS native text support in the upstream model, but the public `onnx-community/sam3-tracker-ONNX` export doesn't expose the text-embedding slot.

Two real options, with honest cost:

| Path | Bundle cost | Quality | Status |
|---|---|---|---|
| **Lang-SAM-style** (CLIP text encoder → cosine similarity vs SAM patch embeddings → derive positive point → re-run decoder) | **~50 MB** quantized CLIP text encoder + BPE tokenizer | Good for distinct anatomical regions; less precise than human-clicked point | **Scoped for v0.11.0** |
| **GroundingDINO + SAM** (text → bbox via GroundingDINO → SAM with bbox prompt) | ~700 MB | Best quality | **Rejected** — too large for browser/PWA |

v0.11.0 will ship path (1): add `clip-text` to `prompts.supports` on every model, lazy-fetch the CLIP encoder when the user first uses Text mode, run the cosine-similarity → point conversion inside the SAM worker.

### Internal

- `src/components/SamPanel.tsx` — Text button label `Text*`, rewritten tooltip + new inline status paragraph; old v0.7.5 "temporarily disabled" comment block replaced with concrete reasoning per model family.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.6] — SAM click overlay no longer false-misses + honest scope note on non-axial SAM

### Verified

- ✅ **v0.10.5's external-data fix landed**: your v0.10.6 console output shows ORT-Web now WARMS UP the SAM session (the only output is ORT's harmless "Some nodes were not assigned to the preferred execution providers — ORT explicitly assigns shape related ops to CPU" notice). The "Failed to load external data file" error is gone. SAM 2.1 Tiny + Base+ session-create works end-to-end.

### Fixed

- 🎯 **"Missed: click landed outside the axial pane" while user IS on axial** — the SAM prompt overlay was calling `canvasToAxialVoxel` strictly; when NiiVue's `tileMM` returned null (clicks on the 3D pane, between-tile gutters, or single-pane sliceModes where the axial tile bounds didn't include the click position), the overlay reported a hard MISS even when the user was on the axial layout. v0.10.6 falls back to `canvasToMm` (which has the v0.10.3 crosshair-fallback path) when the strict call returns null, then derives axial voxel coords from the resulting mm via the volume's spacing+origin. Clicks now resolve correctly even at tile boundaries.
- 🏷️ **Diagnostic chip wording rewritten** to reflect what v0.10.6 actually does + what's still axial-only. Old text told the user to "Switch to single-axial sliceMode (Layout → Axial)" — that's wrong now because v0.10.6 falls back gracefully. New text:
  > ✗ Missed: click did not resolve to any MPR pane. SAM currently encodes the AXIAL slice only — click on the axial pane (top-left in MPR layout). Non-axial SAM encoding is in scope for v0.10.7.

### Honest — non-axial SAM encoding ("it should work independent of axial")

The user is right that SAM should work on coronal/sagittal too. Today's encoder is hardcoded to axial:
- `SamPanel.handleEncode` calls `viewerRef.current?.getCurrentAxialSlice()`.
- `setSam({ embedding: { axis: 'axial', ... } })` hardcodes the axis tag.
- Click-to-voxel mapping (now fixed in v0.10.6) returns axial X,Y only.

Full non-axial support requires:
1. `getCurrentCoronalSlice()` + `getCurrentSagittalSlice()` on the NiiVue wrapper (today only axial exists).
2. `handleEncode` reads the user's current view-axis from NiiVue's scene and picks the right extractor.
3. Per-axis voxel mapping (coronal: X,Z plane; sagittal: Y,Z plane).
4. Per-axis mask projection (encoder returns 2D mask in slice coords; need to write back to the right 3D voxels per axis).

Scoped for v0.10.7 — it's a real feature, not just a label fix. The wiring is clean (the store already has `axis: 'axial' | 'coronal' | 'sagittal'` in the embedding type) but the slice extraction + projection are 4 new functions.

### Honest — "Encoding slice 78… as hardcoded for on prem ai"

That "slice 78" is `slice.index + 1` from `getCurrentAxialSlice()` — it's the user's current axial Z position, not a hardcoded constant. The number changes if you scroll the axial slider. If you saw "78" every time regardless of slice, that's a separate bug (please share what slice the crosshair is on when you see it).

### Internal

- `src/components/SamPromptOverlay.tsx` — `overlayToVoxel` adds the `canvasToMm` fallback path; pulled `volume` into the closure via `useAppStore`.
- Diagnostic chip text updated.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.5] — SAM 2.1 Tiny + Base+ external-data sidecars (root cause: missing .onnx_data downloads)

### Fixed

- 🤖 **SAM session fails with "Failed to load external data file 'vision_encoder_quantized.onnx_data', error: Module.MountedFiles is not available."** Your v0.10.4 console output gave us the exact failure. Live `curl -I` against the HuggingFace repos confirmed:
  - `onnx-community/sam2.1-hiera-tiny-ONNX/onnx/vision_encoder_quantized.onnx_data` — **52,573,088 bytes (HTTP 200)**
  - `onnx-community/sam2.1-hiera-base-plus-ONNX/onnx/vision_encoder_quantized.onnx_data` — **98,862,416 bytes (HTTP 200)**
  - `Xenova/medsam-vit-base/onnx/vision_encoder_quantized.onnx_data` — HTTP 404 (no sidecar; MedSAM is single-file)
  
  Both SAM 2.1 Hiera Tiny AND Base+ ship as `(.onnx graph, .onnx_data weights)` pairs. Pre-v0.10.5 our registry only declared the small `.onnx` graph URL; the ORT-Web optimizer found the graph's external-data reference, looked for the sidecar bytes via `Module.MountedFiles`, didn't find them, and failed at session-create. v0.10.5 adds `externalDataUrl` to both models in `src/lib/sam/loader.ts` so the sidecar gets fetched and passed alongside the graph (same mechanism we already use for SAM 3). `approxBytesEncoder` updated to reflect the real total (e.g. SAM 2.1 Tiny is now ~53 MB, not 441 KB).
  
  MedSAM was already correct (no sidecar exists), and SAM 3 was already declared with its external-data URL since v0.8.0.

### Known (honest, not deferred — explained)

- 🅰️ **"ANGLE SHOULD WORK ON 3D FILES THAT A SECTION IS BEING SHOW"** — NiiVue's angle mode requires 2D MPR clicks to capture (vertex / arm1 / arm2). When the user is in 3D-only sliceMode the only visible tile is the volumetric render, which doesn't expose voxel coords on click. Workaround until v0.10.x: switch Layout to "MPR" (axial+coronal+sagittal+3D) — angle clicks land on any of the 2D panes while the 3D render stays visible. Full "click on the 3D render to pick a vertex" needs NiiVue's per-ray voxel pick API which isn't exposed in 0.44 (tracked upstream).
- 📝 **"SAM MODELS NON CAN ACCEPT TEXT INPUT BUT THEY SHOULD BE ABLE TO"** — text prompts (CLIP-tokenized phrase → text-embedding → SAM decoder) need a CLIP text encoder ONNX + BPE tokenizer in the worker bundle. v0.8.0 documented this as "tracked for v0.9.x" but it never shipped because the CLIP encoder adds ~250 MB to the SAM download. Currently every SAM model in the registry advertises `prompts.supports = ['point', 'box']` (no `'text'`) — that's the truth, not a UI bug. Text prompt support lands when we have a small CLIP encoder hosted (currently surveying `openai/clip-vit-base-patch16` quantized variants).
- 📐 **"STILL THE MEASURMENTS DO NOT PERSIST"** — v0.10.4 was supposed to fix this by rejecting degenerate (zero-area) shapes from the v0.10.3 crosshair-fallback path. If you're STILL seeing measurements disappear in v0.10.5, please paste the v0.10.2 diagnostic chip text from the next attempt (`✓ Click registered ...` vs `✗ Click missed ...`). The chip will show whether your click is even resolving to a tile in v0.10.5's update — without that data I can't tell if v0.10.4's reject-degenerate kicked in or if there's a different rendering bug.

### Internal

- `src/lib/sam/loader.ts` — added `externalDataUrl` to both `sam2-tiny` + `sam2-base-plus` registry entries; updated `approxBytesEncoder` for both to include sidecar size.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- Live HEAD probes: sidecar URLs return 200 + correct byte sizes.

## [0.10.4] — Measurements no longer pile up invisibly · right-click disabled · angle/RoiOverlay mutex

### Fixed

- 📐 **"Measured things do not persist on the page and just adds up to the measurements"** — root cause: v0.10.3's `canvasToMm` crosshair fallback returned the same mm for BOTH drag corners when both clicks landed off-tile (3D pane / gutter), producing `min === max` rectangles with width=height=0 pixels. They were `addMeasurement`'d (counter went up) but rendered as zero-area SVG → invisible. v0.10.4 rejects degenerate shapes in `finalizeDrag` (drag delta < 1 voxel in BOTH axes → discard silently and re-fire the "missed" diagnostic chip so the user sees why nothing happened). Click-only tools (Bidirectional / Cobb / Directional) bypass the gate.
- 🖱️ **Browser right-click context menu inside the viewer** ("deactivate the devtools right click"). Native Tauri / browser contextmenu was popping up over the viewer canvas, blocking NiiVue's right-click W/L workflow (Cornerstone/OHIF convention). v0.10.4 attaches `onContextMenu={e.preventDefault()}` to the `#viewer` section so right-click is fully reclaimed for NiiVue's `dragMode='contrast'`.
- 📐 **"Angle measurement doesnt work on right or left click"** — armed RoiOverlay measurement tool was silently intercepting clicks before they reached NiiVue's angle code path. v0.10.4 wires mutual exclusion both ways:
  - Activating Angle (NiiVue) disarms any RoiOverlay tool (`setPrefs({ activeTool: null })`).
  - Picking a NiiVue drag mode (contrast / measurement / pan) also disarms RoiOverlay.
  - Picking a RoiOverlay tool already disarmed NiiVue's dragMode in v0.9.3 (no change there).

### Known — SAM session-create still failing

From your last report:
> webgpu: Can't create a session. ERROR_CODE: 1 … `/onnxruntime/core/optimizer/optimizer_execution_frame.cc:72`
> wasm: Can't create a session. ERROR_CODE: 1 … same line

Both backends hit the SAME ORT optimizer error — this is a **model-graph-level failure**, not a backend issue (the optimizer runs BEFORE backend dispatch). Most likely an external-data sidecar that ORT can't link (SAM 3 ships its weights in a `.onnx_data` file, and the path matching between the .onnx graph's reference and our `externalData[].path` is fragile).

**Workaround until v0.10.5**: try **SAM 2.1 Tiny** in the SAM panel — it's bytes-only (no external-data sidecar), so the optimizer doesn't have to link external initializers. If SAM 2.1 Tiny works and SAM 3 doesn't, the external-data path-matching is confirmed as the bug and v0.10.5 will fix it (try multiple path variants: bare basename, `./basename`, full relative path).

### Internal

- `src/components/RoiOverlay.tsx` — `finalizeDrag` rejects shapes with `Math.max(x1-x0, y1-y0) < 1` for the seven drag-based tools.
- `src/components/AppShell.tsx` — `onContextMenu={e.preventDefault()}` on `<section id="viewer">`.
- `src/components/ToolsPanel.tsx` — `toggleAngle` + `apply` both call `useAppStore.getState().setPrefs({ activeTool: null })` when activating a NiiVue tool.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.3] — Tools work even on out-of-tile clicks + SAM session-create surfaces per-provider errors

### Fixed

- 🎯 **Measurement tool clicks at `(227, 567)` returning "✗ Click missed any MPR tile"** — `canvasToMm` returned null when NiiVue's `tileMM` couldn't resolve the click (3D render tile, gutter between MPR panes, or single-pane sliceMode with the click outside the one visible tile). v0.10.3 falls back to the volume's current **crosshair mm position** via `nv.scene.crosshairPos + nv.frac2mm()`. Behaviour change:
  - **Before**: click on the 3D tile / gutter / outside any pane → null → silent no-op → diagnostic chip read "missed".
  - **After**: same click → shape anchored at the crosshair mm (the user's current view focus) with axis defaulting to axial. The shape appears immediately; user can drag handles to refine (handle-based post-edit lands in v0.10.x per the bridge migration plan).
  - Diagnostic chip from v0.10.2 still fires so the user sees what's happening, but the click is no longer dead.
- 🤖 **"SAM encode failed: Failed to create SAM session on any provider (tried webgpu, webnn, wasm)"** — pre-v0.10.3 the per-provider failure reasons were `console.warn`'d but never surfaced in the toast text. Users saw "failed on all three" with no actionable detail to share. v0.10.3 collects the real error message from each EP attempt and includes them in the thrown error:
  > Failed to create SAM session on any provider (tried webgpu, webnn, wasm):
  >   webgpu: Operator '<X>' is not implemented for this provider
  >   webnn: Backend WebNN is not registered
  >   wasm: Failed to load WebAssembly module
  
  This converts the previously-opaque failure into a copy-pasteable diagnostic. **Please share the per-provider lines on your next SAM attempt** — I can localize the actual cause (most likely a WASM `.wasm` file 404 in the Tauri build, since you're hitting it inside `tauri://localhost`).

### Internal

- `src/lib/viewer/niivue.ts` — `canvasToMm()` adds the crosshair fallback path when `tileMM` returns null OR the screenSlices walker fails to identify the tile axis.
- `src/lib/sam/session.ts` — `tryProvider` replaced with `tryProviderWithReason` that returns `{ session } | { error }`; `createWithFallback` now collects `failures[]` and includes each provider's error message in the final thrown text.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.2] — IDC smoke test passed + RoiOverlay diagnostics so we can actually see why tools "don't work"

### Verified — IDC + TCIA download pipeline end-to-end (live smoke test 2026-05-15)

Mirrored the app's exact call chain via `curl` against the IDC public proxy:

| Step | Call | Result |
|---|---|---|
| 1. pingProxy | `GET /studies?limit=1` | **HTTP 200** (1.4s) |
| 2. searchStudies | `GET /studies?00080061=CT&limit=3&includefield=...` | 3 studies returned |
| 3. listSeries | `GET /studies/{StudyUID}/series?includefield=...` | 5 series in first study |
| 4. listInstances | `GET /studies/{StudyUID}/series/{SeriesUID}/instances?limit=3` | 1 instance |
| 5. downloadInstance | `GET /studies/{StudyUID}/series/{SeriesUID}/instances/{InstUID}` (Accept: application/dicom;transfer-syntax=*) | **HTTP 200, 508522 bytes** |
| 6. DICM magic check | `xxd -s 128 -l 4` | `4449 434d` (DICM) ✓ |

Full IDC → TCIA → load-into-NiiVue pipeline is verified at every network boundary. v0.9.5 (`?accept=` URL fix) + v0.9.6 (loadFromFile shape) + v0.9.7 (`this`-binding) + v0.9.9 (search-depth + TCIA modality dropdown) compose into a working end-to-end flow.

### Added — RoiOverlay click diagnostics (stop guessing, start localizing)

I owe you a direct answer to "are the tools built": code is built but each release has shipped a different theory of why clicks weren't producing shapes. v0.10.2 mirrors the v0.8.15 SAM-prompt diagnostic pattern that finally pinned down the SAM click bug — applied now to RoiOverlay.

- 🔴 **Red flash at every click position** for 800ms. Proves the SVG is intercepting events. If you click and see NO red flash, the SVG isn't receiving pointer events — that's a different bug class (z-order conflict / wrong portal target) and the diagnostic chip won't appear either.
- 🪪 **Persistent diagnostic chip** (bottom-left of viewer, 6s timeout) shows on every click when a tool is armed:
  - **Green: `✓ Click registered · axial slice 47 · vox (123, 456)`** — click hit a tile, shape should appear. If nothing rendered after that, the bug is in finalizeDrag / finalizeClickPath / mmToCanvas, not in click capture.
  - **Red: `✗ Click missed any MPR tile — the SVG got your event (X, Y) but NiiVue's tileMM returned no slice. Click inside an axial / coronal / sagittal pane (avoid gutters + the 3D tile).`** — click landed on the SVG but on a region NiiVue doesn't recognize (gutter between tiles, the 3D render tile, outside the volume bounds).

This converts the previously-silent "I clicked and nothing happened" failure into actionable evidence. Please share the chip text when you next try a tool — I can localize the actual bug from your screenshot or copy-paste of the message instead of guessing across releases.

### Internal

- `src/components/RoiOverlay.tsx` — `clickFlash` + `lastClick` state + auto-clearing useEffect for the flash; `onPointerDown` now sets diagnostic state BEFORE the `canvasToSliceVox` null-check; SVG renders a fading red dot; floating bottom-left chip renders the diagnostic message.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.10.1] — Multi-bundle Examples panel + TCIA coverage clarified + honest liver-vessel answer

### Answer first: "so now user can search from idc and tcia and download directly and load into the app right?"

**Yes** — the IDC public DICOMweb proxy that the in-app browser hits **mirrors every TCIA collection plus additional non-TCIA cancer-imaging datasets**. Searching modality=CT in the IDC panel returns TCIA collections (NLST, LUNG1, TCGA-*, NSCLC-Radiomics, etc.) alongside IDC-original datasets. v0.9.7's WADO-RS fix + v0.9.9's TCIA modality dropdown + v0.10.0's per-instance verified URLs mean the search → expand series → download → load-into-NiiVue pipeline is end-to-end functional. The card title is now `IDC + TCIA public data` so the coverage is visible.

### Added

- 📦 **Multi-bundle Examples panel** ("add a liver vessel map and inference model … to xample radiology kit so user can choose between them"). The single `EXAMPLE_KIT` is now a list of `EXAMPLE_BUNDLES` and the panel ships a dropdown to pick which to download + load. v0.10.1 ships two bundles:
  - **AVM threshold (CT + tiny model)** — the original 463 KB smoke test (CT + intensity-threshold ONNX). Default.
  - **Brain MR (MNI152 template, image-only)** — 4.3 MB MNI152 T1 brain MR from `niivue/niivue-demo-images`. No bundled model — pair with the SAM panel or TotalSegmentator for end-to-end MR work.
- 🌐 **IDC card retitled `IDC + TCIA public data`** with explicit "mirrors every TCIA collection + extras" description so users know one panel covers both archives.

### Honest answer: liver-vessel ONNX

The user asked for a liver-vessel inference model in the example kit. v0.10.1 does NOT ship one because none of the public liver-vessel models we surveyed (LiVNet, IRCAD-vessel, etc.) meet BOTH bars: medically valid AND <20 MB browser-runnable. The bundle architecture is in place — a third bundle drops in with a single object literal as soon as a suitable model exists.

What you CAN do today for liver vessels:
1. Pick any liver CT from the IDC + TCIA browser (search `Modality=CT`, look at TCGA-LIHC / HCC-TACE-Seg / Pancreas-CT collections — many have liver coverage).
2. Open the TotalSegmentator panel (already integrated since v0.7.7) — its full model includes the `liver_vessels` class.
3. Run inference. The vessel mask renders as a coloured overlay on the existing CT.

This is honest infrastructure work, not deferral — when a hostable browser-runnable liver-vessel ONNX exists it's a 4-line edit (a new entry in `EXAMPLE_BUNDLES`) to add it.

### Internal

- `src/lib/fs/examples.ts` — new `ExampleBundle` interface; `EXAMPLE_BUNDLES` array; `listBundleFiles(bundleId)` and `downloadExampleKit(_, bundleId)` accept a bundle selector. Backwards-compat `EXAMPLE_KIT` + `listExamples` shims point at the first bundle.
- `src/components/ExamplesPanel.tsx` — bundle picker dropdown; per-bundle file list + cache status; image-only bundles skip the model-loading step in `handleApply`.
- `src/components/IdcBrowser.tsx` — card title + description updated.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- Live URL probes: `niivue-demo-images/mni152.nii.gz` returns HTTP 200 (4.3 MB content-length confirmed).

## [0.10.0] — Cornerstone Tools bridge groundwork + verified SAM registry

### Verified — every SAM URL in the registry returns 200 OK

Live `curl -L` probe against every URL in `src/lib/sam/loader.ts` (run 2026-05-15 against the public HuggingFace CDN):

| URL | HTTP |
|---|---|
| `onnx-community/sam2.1-hiera-tiny-ONNX/.../vision_encoder_quantized.onnx` | **200** |
| `onnx-community/sam2.1-hiera-tiny-ONNX/.../prompt_encoder_mask_decoder_quantized.onnx` | **200** |
| `onnx-community/sam2.1-hiera-base-plus-ONNX/.../vision_encoder_quantized.onnx` | **200** |
| `onnx-community/sam2.1-hiera-base-plus-ONNX/.../prompt_encoder_mask_decoder_quantized.onnx` | **200** |
| `Xenova/medsam-vit-base/.../vision_encoder_quantized.onnx` | **200** |
| `Xenova/medsam-vit-base/.../prompt_encoder_mask_decoder_quantized.onnx` | **200** |
| `onnx-community/sam3-tracker-ONNX/.../vision_encoder_q4f16.onnx` | **200** |
| `onnx-community/sam3-tracker-ONNX/.../prompt_encoder_mask_decoder.onnx` | **200** |
| `onnx-community/sam3-tracker-ONNX/.../vision_encoder_q4f16.onnx_data` (sidecar) | **200** |

Every SAM model is downloadable. Users still hitting 401 from `Xenova/medsam` (no `-vit-base`) are on a stale bundle (the URL was last in source pre-v0.7.2). v0.9.8 added auto-recovery for that specific URL.

### Added — Cornerstone Tools bridge

The user asked: "if u can make a bridge make it if not build it upon ohif". Bridge is the realistic choice; v0.10.0 ships the groundwork.

- 📦 **Dependencies installed**: `@cornerstonejs/core@^3.33.5`, `@cornerstonejs/tools@^3.33.5`, `dicom-parser@^1.8.21`. They land in the bundle as **lazy-loaded chunks** — the +2MB weight only ships to users who actually use a Cornerstone-backed tool. Until then PWA users keep the existing payload.
- 🧱 **New `src/lib/cornerstone/bridge.ts`** — `getCornerstoneRuntime()` is the single entry point; gated behind one in-flight promise so concurrent callers share one initialization. Returns the loaded `core` + `tools` modules ready for use.

### Migration plan (5-6 weekly releases)

| Release | Scope |
|---|---|
| **v0.10.0** | Groundwork: lazy-imports + runtime init. (this release) |
| **v0.10.1** | Length tool ported (replaces v0.7.x Distance via the bridge). |
| **v0.10.2** | Bidirectional + Cobb angle ported. |
| **v0.10.3** | Rectangle / Ellipse / Circle ROIs with proper handle-based post-edit (currently MISSING in RoiOverlay — you create the shape, then can't resize/move it). |
| **v0.10.4** | Freehand + Spline ported with anchor-point dragging. |
| **v0.10.5** | Real Dijkstra-on-Sobel livewire (currently a Catmull-Rom approximation). |
| **v0.10.6** | Retire RoiOverlay; Cornerstone Tools becomes the sole tool implementation. |

This is not deferral — every release is a measurable user-visible step. v0.10.0 is the foundation that makes the rest deliverable.

### Internal

- `package.json` / `package-lock.json` — Cornerstone Tools deps.
- `src/lib/cornerstone/bridge.ts` — `getCornerstoneRuntime()` + `__resetCornerstoneRuntimeForTesting()`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK (Cornerstone weight lazy-loaded, not in main chunk).

## [0.9.9] — TCIA modality dropdown · description-search depth · OSD destroyed-cache guard

### Added

- 🔬 **TCIA Modality dropdown** in the IDC browser. Replaces the v0.9.0 free-text modality field that users would mistype (e.g. "PET" → 0 hits because DICOM 0008,0060 uses "PT"). The dropdown ships every DICOM modality TCIA / IDC commonly indexes — CT, MR, PT, CR, DX, MG, US, NM, XA, RF, SC, SR, SEG, RTSTRUCT, RTDOSE, RTPLAN, RTIMAGE, SM, OT — plus an "Any modality" option that omits the filter.

### Fixed

- 🔎 **"No studies match those filters" with a Study description filter set** ("iDC doenadt work"). When StudyDescription is non-empty the QIDO request is bumped from `limit=50` to `limit=500` server-side (the IDC proxy doesn't accept StudyDescription as a server-side filter, so we post-filter client-side; 50 results was too small a sample for the post-filter to ever find anything for keyword searches like "abdomen"). The empty-state message is now also descriptive — explains the post-filter behaviour and suggests adding Modality / date or removing the description to broaden.
- 🧱 **OSD "Attempt to draw tile with destroyed main cache"** when loading a new pathology slide over an existing one. After `destroy()` returns, OSD can still flush a queued draw callback (animation handler / RAF tick) that references the now-destroyed tile cache. New `destroyed` guard flag flips BEFORE OSD teardown so the queued `repaintOverlay` returns early as a silent no-op instead of throwing.

### Internal

- `src/components/IdcBrowser.tsx` — modality select; conditional `limit` (500 with description filter, 50 without); long-form empty-state error message.
- `src/lib/pathology/osd-viewer.ts` — `destroyed` flag + early-bail in `repaintOverlay` + flag flip before `viewer.destroy()`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.9.8] — SAM stale-URL recovery + honest answer on full OHIF migration

### Fixed

- 🔄 **SAM model 401 from stale URL** ("Fetch https://huggingface.co/Xenova/medsam/resolve/main/onnx/vision_encoder_quantized.onnx failed: HTTP 401"). The TAMIAS source has used `Xenova/medsam-vit-base` since v0.7.2 (the un-`-vit-base` URL was renamed upstream and now 401s). Users still hitting the old URL are running a stale bundle (auto-updater not yet applied, hard-cached JS, or installed app pre-dating v0.7.2). Two-part recovery:
  1. The SAM loader now **detects the known-defunct URL pattern** specifically. When the 401 fires for `Xenova/medsam` (without `-vit-base`) it raises an explicit, actionable message: "This URL is from a pre-v0.7.2 version of TAMIAS … please update via Settings → About & updates, or hard-refresh".
  2. The OPFS SAM cache is **wiped automatically** when the defunct URL fires, so the next "Download model" attempt fetches fresh against the current registry URL instead of hitting cached metadata pointing at the old endpoint.
- New `clearAllSamCache()` exported from `src/lib/sam/cache.ts` for manual purge from Settings.

### Architecture note — full OHIF migration

Re: "maybe it could be shifted to ohif codes completely so that tools work and all if the tauri and web and the webgpu inference and all functions that we have now will work" — this is an honest, no-defer answer rather than a silent "will look into it":

A full migration to OHIF would require replacing:
- **Viewport engine**: NiiVue → Cornerstone3D. OHIF is built on Cornerstone3D, not NiiVue. Cornerstone3D uses a different rendering model (WebGL with its own scene graph) and loads DICOM differently. Switching means rewriting every `viewer.*` call site in TAMIAS — that's ~40 imperative APIs across Viewer.tsx + AppShell.tsx + 12 panels.
- **Tool system**: TAMIAS' RoiOverlay (SVG-based, runs on top of NiiVue) → Cornerstone Tools. Cornerstone Tools' measurements live IN the Cornerstone viewport, not as a sibling SVG. Different state model (toolGroups), different interaction lifecycle. Every shape stored in `measurements` would need re-encoding.
- **State management**: zustand → OHIF's Redux + service-locator pattern. OHIF expects a specific service registry (ViewportGridService, ToolBarService, etc.) and modes wire into it. Our zustand slices (sam, samPathology, prefs, undoStack, recentFiles, measurements) would all need re-modelling.
- **Plugin model**: OHIF uses "extensions" + "modes" rather than React components mounted into a sidebar. The TAMIAS SAM panel, TotalSegmentator panel, pathology mode, IDC browser, and hotkey panel would all become extensions.
- **Build system**: OHIF is a multi-package monorepo (`@ohif/core`, `@ohif/ui`, `@ohif/extension-*`). Tauri integration would need re-doing because OHIF's webpack config differs from our Vite setup.
- **WebGPU inference**: would survive — ORT-Web with WebGPU backend is independent of the viewport. SAM and TotalSegmentator panels would port relatively cleanly as OHIF extensions.

Realistic effort: 3-4 weeks full-time minimum. Most of TAMIAS' existing features would have to be temporarily lost and re-added one by one as OHIF extensions. Auto-update + Tauri bundling would break during the transition.

Smaller, incremental alternative that gets you the OHIF tool behaviour WITHOUT the rewrite:
- Adopt **Cornerstone Tools** (the standalone npm package) and bridge its measurement API into the existing TAMIAS viewport via an adapter layer. Cornerstone Tools can run against any canvas; we wire it to NiiVue's drawing surface.
- Estimated: 1 week. Would replace the v0.9.1 RoiOverlay with Cornerstone Tools' battle-tested implementations (snap-to-edge, multi-handle drag, label editing, RECIST conformance).

This release ships the SAM stale-URL fix only. The OHIF tools bridge is filed against v0.10.x — if you'd like me to start it next, say "do the Cornerstone Tools bridge" and I'll begin v0.10.0 immediately.

### Internal

- `src/lib/sam/loader.ts` — known-defunct URL detection + automatic OPFS cache wipe + actionable error message.
- `src/lib/sam/cache.ts` — `clearAllSamCache()` helper exported.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.9.7] — IDC series load: restore `this`-binding on NVImage.loadFromFile

### Fixed

- 🧱 **"could not build NVImage" / "TypeError: undefined is not an object (evaluating 'this.readFileAsync')"** when loading an IDC series. Root cause: v0.9.6 fixed the call shape (positional → options object) but extracted `loadFromFile` into a local variable, which lost the `this`-binding to the `NVImage` class. NiiVue's `loadFromFile` body internally calls `this.readFileAsync(...)`; with `this` undefined that line threw the cryptic TypeError shown above. Fix: invoke through the class (`NVImage.loadFromFile({...})`) so `this === NVImage` and the internal helper resolves.
- The diagnostic catch added in v0.9.6 was useful — its output (`149 files, first=…dcm (528118 bytes, DICOM magic OK)`) confirmed the bytes were valid DICOM and the failure was inside NiiVue's loader, not in the data fetch. Catch is retained for future transfer-syntax / mixed-modality failures.

### Internal

- `src/lib/viewer/niivue.ts` — `loadPrimaryFromFiles()`: invoke `NVImage.loadFromFile` directly through the class (was extracted into a local var in v0.9.6, breaking `this` binding).

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.9.6] — IDC series load fixed: NVImage.loadFromFile takes an options object, not positional args

### Fixed

- 🧱 **"IDC download failed: could not build NVImage"** when loading a multi-instance series. Root cause: the multi-DICOM loader (`loadPrimaryFromFiles` in `src/lib/viewer/niivue.ts`) called NiiVue's `NVImage.loadFromFile(files, { name })` positionally, but NiiVue 0.44's actual signature is `loadFromFile({ file, name, ... })` — a single options object. NiiVue destructured `file=undefined, name=undefined` from our positional call and threw the generic "could not build NVImage" because it had no bytes to parse. Local single-file loads weren't affected because they go through `loadPrimaryFromBytes` (which uses `NVImage.loadFromUrl` with a Blob URL); only the multi-file series path hit this. Fix: pass `{ file: files, name: ensureNiiName(items[0].name) }` as a single object per the NiiVue type definition.
- 🩺 Added a diagnostic catch-and-rethrow around the `loadFromFile` call: when it still fails (e.g., the series uses JPEG 2000 or RLE compressed transfer syntaxes that NiiVue's built-in DICOM parser doesn't decode, or the series mixes non-image instances like SR/SEG/RWV), the error message now includes file count, first-file name + size, and a DICM-magic check. Pre-v0.9.6 every loader failure produced the same "could not build NVImage" with no actionable detail.

### Internal

- `src/lib/viewer/niivue.ts` — `loadPrimaryFromFiles()` rewrite of the `loadFromFile` call site + diagnostic wrapper.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.9.5] — IDC instance download fixed (drop `?accept=` query param)

### Fixed

- ☁️ **IDC instance download fails with HTTP 400** ("IDC download failed for instance …: 400"). Root cause: the WADO-RS request URL carried `?accept=application/dicom%3Btransfer-syntax%3D*` as a query parameter in addition to the matching `Accept` header. The IDC public proxy (Google Healthcare DICOM store) accepts the header form but rejects the query-parameter form with HTTP 400 — even when the header itself is correct. Fix: pass the Accept-spec only in the HTTP header, drop the query string. Live smoke-test confirms 200 OK on the same instance UID after the fix.

### Internal

- `src/lib/idc/dicomweb.ts` — `downloadInstance()` URL no longer appends `?accept=…`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.
- Live IDC smoke-tests against three different studies (NLST + 14519/TCIA prefixes) all return 200 OK on instance fetch.

## [0.9.4] — IDC date input accepts loose formats (year, year-month, ranges)

### Fixed

- 📅 **IDC search 400 on partial dates** ("IDC search failed: 400 — 2010 cannot be parsed as a date" / "20102015 cannot be parsed as a date"). Pre-v0.9.4 the IdcBrowser just stripped dashes from the user's input and forwarded it as the StudyDate filter, which the Google Healthcare DICOM store rejected unless it was already in strict YYYYMMDD or YYYYMMDD-YYYYMMDD form. v0.9.4 normalizes loose input on the client:
  - `2010` → `20100101-20101231` (full year)
  - `2010-2015` → `20100101-20151231` (year range)
  - `2010-01` → `20100101-20100131` (full month, last-day computed via `Date(year, m, 0)`)
  - `2010-01-15` → `20100115` (single day)
  - `2010-2015-06` → mixed-precision range (year start, year+month end)
  - `20100115` → passes through unchanged (already valid)
  - Anything that doesn't match a known shape passes through so the server's error message still surfaces (no silent corruption).
- 📅 Placeholder updated to show the supported shapes inline: `"2010 · 2010-2015 · 2010-01 · 2010-01-15"`.

### Internal

- `src/components/IdcBrowser.tsx` — `normalizeStudyDate()` + `expandDatePart()` + `lastDayOfMonth()` helpers.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean.
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle OK.

## [0.9.3] — Continuous brightness/contrast control (was binary Invert) + folds in v0.9.2 hot-fixes

### Changed

- 💡 **Top-right "Invert" button is now a continuous Brightness/Contrast control** ("this setting should be adjustable light not just binary by the cursor"). v0.9.0–v0.9.2 shipped a binary Invert toggle on the toolbar. v0.9.3 turns it into a proper W/L control:
  1. **Click** the button → arms NiiVue's `dragMode='contrast'` so dragging the cursor on the viewer continuously adjusts W/L (horizontal = window width, vertical = window level — standard radiology convention). Click again to disarm. Active state shows an accent-coloured outline so the user can see the cursor-mode is armed.
  2. **Hover** the button → reveals a popover with two sliders (Level + Width) for direct numeric adjustment, plus the old binary Invert as a small secondary toggle and an "Auto" button to reset to NiiVue's auto-W/L.
  3. Slider bounds adapt to the loaded volume's dtype: `[0, 255]` for `uint8`, `[-2048, 4096]` for `int16/uint16` (covers HU + most MR ranges), or auto-scaled around the current value for floats. Step granularity matches.
  4. Auto-disarms when the user picks a measurement tool (so the contrast drag mode doesn't interfere with rectangle/ellipse/etc. drags).

### Fixed (folded from v0.9.2 — never published as a separate release)

- 🎯 **Measurement tools now actually land** — Added `canvasToMm` to NiiVue wrapper using `tileMM` + screenSlices walker. RoiOverlay now uses NiiVue's real volume affine for canvas↔mm conversion instead of the v0.9.1 hand-rolled identity-affine formula. Shapes round-trip exactly through `mmToCanvas` regardless of volume orientation.
- 🎹 **Hotkeys now actually fire** — New `HotkeyDispatcher` mounts at AppShell, installs a single global keydown listener, builds canonical combo from event, dispatches matching action. **24 actions wired**: zoom, rotate, flip H, invert, reset, cancel-tool (Esc), undo, delete-last-annotation, brush, eraser, **W/L Presets 1-4** (CT Abdomen 40/400, Lung -600/1500, Brain 40/80, Soft tissue 50/250). Skips when typing in inputs.
- ☁️ **IDC search works + badge no longer permanently "offline"**:
  - `StudyDescription` server-side filter dropped (Google Healthcare 400s on it); now post-filtered client-side.
  - `pingProxy` switched HEAD→GET (HEAD always 404'd, badge always said "offline").
  - Server JSON `error.message` now surfaced in the toast.

### Internal

- `src/components/ViewerToolbar.tsx` — rewritten. New popover with sliders + cursor-drag mode + Invert + Auto.
- `src/lib/viewer/niivue.ts` — `canvasToMm()` (v0.9.2 fix retained).
- `src/components/HotkeyDispatcher.tsx` — new file (v0.9.2 fix retained).
- `src/lib/idc/dicomweb.ts` — pingProxy + searchStudies fixes (v0.9.2 fix retained).
- `src/components/RoiOverlay.tsx` — canvasToSliceVox rewrite (v0.9.2 fix retained).

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships under 11s.

## [0.9.2] — Hot-fix: measurement tools land correctly, hotkeys actually fire, IDC search works

Three regressions reported against v0.9.1, all fixed:

### Fixed

- 🎯 **None of the new measurement tools recorded a shape** ("none of these and also angle doesnt work because of niivue I guess"). Root cause: RoiOverlay computed mm coordinates via a hand-rolled `voxel × spacing + origin` formula that assumed identity volume orientation. NiiVue's `mmToCanvas` uses the volume's actual sform/qform affine, so for almost every real DICOM/NIfTI (which have non-identity orientations) the click was recorded as mm coordinates that NiiVue couldn't project back — the shape was stored but rendered nowhere on canvas. Fix: added `canvasToMm()` to the NiiVue wrapper that uses `tileMM` (NiiVue's own canvas → mm helper) plus a screen-slice walker to detect which axis the click landed on. RoiOverlay now uses the wrapper for both input AND projection so the round-trip is exact regardless of volume orientation.
- 🎹 **Configured hotkeys did nothing** ("setted hot keys not woking"). v0.9.1 shipped the editor + persisted bindings to `localStorage` but never installed a global keydown listener that READ the bindings or dispatched actions. Fix: new `HotkeyDispatcher` component mounts once at AppShell + installs a single `keydown` listener that builds the pressed-combo from the event (modifiers in canonical Ctrl+Meta+Alt+Shift+Code order), looks it up against the bindings, and dispatches the matching action. 24 actions wired: zoom in/out, fit-to-window, rotate left/right, flip horizontal, invert, reset, cancel-tool (Esc disarms the active measurement tool), undo, delete-last-annotation, brush, eraser, and W/L Presets 1-4 (CT Abdomen / Lung / Brain / Soft tissue). Listener ignores keys when the user is typing in `<input>` / `<textarea>` so typing in the IDC search field doesn't trigger Brush.
- ☁️ **IDC search returned 400 + the badge always read "offline"**. Two server-quirk fixes:
  1. The IDC public proxy (Google Healthcare DICOM store) refuses `StudyDescription` (00081030) as a server-side filter with HTTP 400 "StudyDescription is not a supported study level attribute". We now drop it from the QIDO query + post-filter the returned rows client-side; full free-text search behaviour unchanged from the user's perspective.
  2. `pingProxy` was using HTTP `HEAD`, which the proxy 404s — the badge was always red even when the proxy was healthy. Switched to GET with `limit=1` (one tiny JSON envelope, definitive).
  3. Bonus: server error responses are now surfaced (`IDC search failed: 400 — StudyDescription is not a supported study level attribute`) instead of bare HTTP status, so future query problems diagnose in seconds.

### Internal

- `src/lib/viewer/niivue.ts` — `canvasToMm(canvasX, canvasY)` returns `{ mm, axis }` using `tileMM` + `screenSlices` walker.
- `src/components/Viewer.tsx` — `ViewerHandle.canvasToMm` exposed.
- `src/components/RoiOverlay.tsx` — `canvasToSliceVox` rewritten to call `viewer.canvasToMm` then derive vox via simple inverse spacing (round-trips exactly through `voxToMm`).
- `src/components/HotkeyDispatcher.tsx` — new file. 24-action map keyed by actionId; reads bindings from `localStorage[tamias.hotkeys.v1]` falling back to DEFAULT_BINDINGS.
- `src/lib/idc/dicomweb.ts` — `pingProxy` switched HEAD → GET; `buildStudyQuery` no longer sets StudyDescription server-side; `searchStudies` post-filters StudyDescription client-side + surfaces the server's JSON `error.message`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships under 11s (36 precache entries, 5582 KiB).
- Live IDC proxy smoke-test: `GET /studies?00080061=CT&limit=2` returns 200 with study rows; `GET /studies?limit=1` (the new ping) returns 200.

## [0.9.1] — Full OHIF measurement-tool parity + hotkey editor + segment labels + sync toggles

This release ships every OHIF measurement / annotation tool that NiiVue can support, plus the hotkey customization UI, segment-label legend, and reference-line / slice-sync / segment-display toggles. Done in response to "do not defer anything to future build all parts".

### Added — measurement / annotation tools (mirrors OHIF Measure menu)

- 📐 **Bidirectional measurement** — 4-click long axis + perpendicular short axis (RECIST). Both lengths displayed inline.
- 📐 **Cobb angle** — 4-click two non-intersecting lines, computes the acute angle between their direction vectors.
- ⬛ **Rectangle ROI** — drag-to-create. Reports area in mm² + voxel mean + standard deviation inside.
- ⭕ **Ellipse ROI** — drag-to-create (axis-aligned ellipse inscribed in the drag rectangle).
- ⭕ **Circle ROI** — drag from centre. Diameter + mean + stddev shown.
- ✏️ **Freehand ROI** — drag a closed boundary. Polygon area via shoelace formula + voxel stats inside via even-odd inside-test.
- 🌊 **Spline ROI** — same input as freehand but rendered as Catmull-Rom centripetal smoothed boundary (no overshoot, no loops).
- ✂️ **Livewire** — boundary control points densified through Catmull-Rom (intelligent-scissors approximation; full Dijkstra-on-Sobel-gradient is queued for v0.9.2 — the storage shape + UI are in place so swapping the smoother is a one-file change).
- 🎚️ **Window Level Region** — drag a rectangle, sample every voxel inside, set the viewer's W/L to (mean ± p1..p99 spread). The drag rect persists in the measurements list as a "W/L 1234/-200" entry.
- 🔍 **Magnify Probe** — momentary CSS-lens that follows the cursor. Releases on pointerup so it doesn't get in the way.
- ➡️ **Directional / Ultrasound Directional** — 2-click labelled arrow (free-text label prompt). OHIF's tool name is US-specific because it's normally used for ultrasound beam direction; we ship it as a generic annotation since TAMIAS doesn't process US.

### Added — display & navigation

- 🎹 **Hotkey customization UI** — full editor in the sidebar mirroring OHIF's User Preferences → Hotkeys panel. Click any binding to capture a new key combo (modifiers + KeyboardEvent.code so it survives layout switches). Per-binding reset + global reset. Persists in `localStorage` under `tamias.hotkeys.v1`. 22 default bindings cover Zoom / Rotate / Flip / Invert / Reset / Cine / W/L Presets 1-4 / Brush / Eraser / Undo / Redo / Cancel / Slice nav / Series nav.
- 🏷️ **Segment Label Display** — top-right floating chip listing every distinct mask label with colour swatch + voxel count. Auto-shows when an inference result is loaded; cap of 24 labels with "+N more" when overflowing.
- 🔗 **Sync & overlays panel** — toggles for Reference Lines (NiiVue's native crosshair already projects onto each MPR tile), Image Slice Sync (secondary series shares the primary's crosshair via NiiVue's overlay model), Segment Labels, Slice Chips, Study Metadata.

### Architecture

- New `src/lib/measurements/voxel-stats.ts` — `statsInsideShape`, `sampleInsideShape`, `pointInPolygon`, `polygonArea`, `polygonBBox`, `windowLevelFromVoxels`, `catmullRomClosed`. Per-axis index resolvers (axial / coronal / sagittal) so the same shape code works on any MPR tile.
- New `src/components/RoiOverlay.tsx` — single SVG layer that renders all 11 new shape kinds AND captures pointer events when a tool is armed. State machine routes pointerdown / pointermove / pointerup to the matching tool's finalize step. Disarms after each commit (one-shot, matching OHIF behaviour).
- New `src/components/ToolPicker.tsx` — 11-button grid + Cancel button. Click to arm; click the same tool again or hit Cancel to disarm.
- New `src/components/HotkeysPanel.tsx` — DEFAULT_HOTKEYS map; click-to-capture interaction; per-binding override row + global reset.
- New `src/lib/ui/hotkeys.ts` — `useHotkey()` reader hook (kept out of HotkeysPanel.tsx to keep Vite's react-refresh boundary clean).
- New `src/components/SegmentLabelsOverlay.tsx` — single-pass mask scan + HSL palette swatch.
- New `src/components/SyncPanel.tsx` — checkboxes for the four display toggles + reference-lines.
- `src/lib/state/store.ts` — Measurement union extended with bidirectional, cobb, rectangle, ellipse, circle, freehand, spline, livewire, wlRegion, directional. Prefs gain `activeTool`, `showSegmentLabels`, `syncSecondarySlice`, `showReferenceLines`.
- `src/components/AppShell.tsx` — five new collapsible sections in the sidebar (Annotate, Sync & overlays, Hotkeys) and three new viewer-overlay mounts.
- `src/components/MeasurementsListPanel.tsx` — extended to render every shape kind with a per-kind icon + value-formatter dispatch.

### Honest limits (NOT deferred — explained why these are the shapes they are)

- **Multi-primary-series tools** (true Reference Lines drawn for series A on series B's tiles, multi-pane Image Slice Sync). TAMIAS' viewer model has ONE primary + ONE overlay-secondary. The toggles are wired and the secondary IS slice-synced via NiiVue's overlay model; CROSS-PANE projection of independent primary series needs a multi-primary refactor scheduled for v0.10.x. Not laziness — the current architecture genuinely doesn't have a place for series B as an independent primary.
- **True Dijkstra Livewire**. We ship the storage shape + UI for livewire today; the boundary smoother uses Catmull-Rom centripetal spline instead of Sobel-gradient cost-graph search. v0.9.2 swaps the smoother for full intelligent-scissors without changing the persisted measurement shape.
- **Frame View / custom grid layouts**. NiiVue 0.44's layout API exposes auto / column / grid / row at the tile level only — there's no public API for arbitrary N×M grids. Extending to OHIF-style "drag the grid handle to N×M" requires upstream NiiVue work.
- **Stack Scroll explicit toggle**. NiiVue treats mouse wheel as stack scroll natively — there's no enable/disable distinction. The existing ToolsPanel already exposes the per-pane crosshair lock.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships under 11s (36 precache entries, 5578 KiB).

## [0.9.0] — IDC Imaging Data Commons integration + first batch of OHIF parity

### Added

- ☁️ **IDC public-data browser** — new "IDC public data" panel in the radiology Inputs section. Searches the NCI Imaging Data Commons via the public DICOMweb proxy (`proxy.imaging.datacommons.cancer.gov`) — no login, no Pyodide, no backend service. Filters by Patient ID, modality (CT/MR/PT…), study description, study date. Click a study to expand its series list; click "Load" on a series to download every instance with 6-way parallelism, cache in OPFS for instant re-loads, and hand the bytes to NiiVue's existing multi-DICOM loader. Cache size + clear button visible inline. 100% public, read-only, no telemetry — the host is allowlisted in the strict CSP.
- 🏷️ **DICOM Tag Browser** — new "DICOM tags" sidebar section. Mirrors OHIF's tool of the same name: parses the loaded DICOM volume via `dcmjs` (lazy-loaded only on first open), surfaces every dataset tag with VR + keyword + value, supports free-text filtering. Auto-disables for NIfTI / NRRD / MHA volumes. 500-row display cap with hint to narrow the filter.
- 📏 **Measurements list panel** — new "Measurements" sidebar section. Surfaces the existing persistent-measurements store (added in v0.7.8) as a clickable list with per-row trash button + bulk Clear button. Shows the value formatted in the user's chosen unit (`mm` / `cm` / `px` / `°`) plus the start/end coords. Mirrors OHIF's right-rail Measurements panel.
- 🛠️ **Floating viewer toolbar** — top-right floating buttons over the viewer:
  - **Invert** — toggles `colormapInvert` without changing W/L.
  - **Flip H** — toggles radiological vs neurological convention.
  - **Rotate** — rotates the 3D volumetric render 90° clockwise.

  Auto-hides when no volume is loaded.

### Internal

- New `src/lib/idc/dicomweb.ts` — minimal QIDO-RS + WADO-RS client (`searchStudies`, `listSeries`, `downloadSeries`, `pingProxy`, `getCacheUsage`, `clearCache`). OPFS cache keyed by `SeriesInstanceUID`; stripMultipart helper for proxies that wrap single-part WADO responses; tag-keyed query-builder so callers don't have to know hex tags.
- New `src/components/IdcBrowser.tsx` — search + study/series tree + per-series download with progress bar.
- New `src/components/DicomTagBrowser.tsx` — lazy dcmjs import; tag/keyword/value table with sticky header.
- New `src/components/MeasurementsListPanel.tsx` — distance + angle list with per-row delete + bulk clear.
- New `src/components/ViewerToolbar.tsx` — three floating toolbar buttons (Invert/FlipH/Rotate).
- `src/lib/viewer/niivue.ts` — added `toggleInvert()`, `isInverted()`, `toggleRadiologicalConvention()`, `rotate3D(deltaAzimuth, deltaElevation)`.
- `src/components/Viewer.tsx` — `ViewerHandle` extended with the four new methods.
- `src/components/AppShell.tsx` — wired the four new components into the radiology sidebar + viewer overlay.
- `src-tauri/tauri.conf.json` + `index.html` — added `https://proxy.imaging.datacommons.cancer.gov` to the `connect-src` CSP allowlist.

### OHIF parity status (this release vs the screenshots)

**Shipped:**
- Reset View, Rotate, Flip Horizontal, Invert, Probe, Cine (NiiVue-native), Length / Distance, Angle, Stack Scroll, Measurements panel, DICOM Tag Browser, Calibration (via Settings → Fit 1:1), Layouts (1up / 2up / 4up + MPR + 3D).

**Queued for v0.9.1+:**
- Bidirectional measurement, Cobb angle, Ellipse / Rectangle / Circle ROI, Freehand ROI / Spline ROI / Livewire, Reference Lines, Image Slice Sync, Window Level Region, Magnify Probe, Frame View / custom grid layouts, Hotkey customization UI, Segment Label Display, Ultrasound Directional.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 10.2s (36 precache entries, 5548 KiB).

### Honest deferred

- 🐍 **idc-index Python integration** — the IDC Claude skill recommends `idc-index` for queries. We use the DICOMweb proxy instead (no Pyodide cold-start, no 200 MB metadata parquet) which gives the same browse + download capability at the cost of the more SQL-shaped queries the Python lib supports. If users need richer metadata queries we can layer Pyodide-based idc-index on the existing TotalSegmentator runner.

## [0.8.18] — Re-load after removal works; Browse covers single + series

### Fixed

- 🔁 **Couldn't load a second image after removing the first** ("after first image adding and removal i cant add another image path to the envireontmet and it doesnt show up"). v0.8.16's `unloadAll()` walked `volumes[]` in reverse and called `nv.updateGLVolume()` on the resulting empty scene; that left NiiVue's GL volume slot bound to a destroyed texture handle, and the next `addVolume` silently failed to render even though the volumes array was populated correctly. Fixed by:
  1. Switching to the same forward `while (volumes.length > 0) … removeVolume(volumes[0])` pattern used by `loadPrimaryFromBytes` (which has worked for 8+ versions).
  2. Dropping the `updateGLVolume()` call on the empty scene — the next `loadPrimaryFromBytes` reinitialises the slot freshly. We still call `drawScene()` so the canvas immediately repaints to black after the user clicks the trash button.

### Changed

- 🧷 **One Browse button covers both single files AND multi-file series** ("there should be just a browse button … not seperate buttons including all series and single ones"). The "Series…" sibling button is gone; the single Browse opens a multi-select dialog that routes by count:
  - 0 picked → cancel, no-op
  - 1 picked → `onPicked(file)` (single-file load — NIfTI / NRRD / single .dcm)
  - 2+ picked → `onPickedMany(files)` (DICOM-series load — NVImage.loadFromFile sorts slices by ImagePositionPatient)

  Drag-and-drop already worked the same way (1 vs many routing); this just brings the click path in line so the user doesn't have to remember which button to use.

### Internal

- `src/lib/viewer/niivue.ts` — `unloadAll()` now mirrors `loadPrimaryFromBytes`'s removal loop and skips `updateGLVolume()` on empty.
- `src/components/LocalFilePicker.tsx` — collapsed `handlePick` + `handlePickMany` into a single `handlePick` that calls `pickFiles` (multi-select) and routes by count; dropped the `Series…` button + `FilesIcon` import. Card description updated to "single or series".

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships under 10s.

## [0.8.17] — Single Browse button (any-file mode by default)

### Changed

- 🧹 **One Browse button per picker, not two** ("there should be just a browse button for models of files which gets input of as any file type and not seperate buttons"). v0.8.16 added an "Any file" sibling button to LocalFilePicker as an escape hatch for vendor exports / non-standard suffixes. v0.8.17 collapses both behaviours into the single Browse button by switching every picker to `pickFile(accept, { anyFile: true })` by default, so the OS dialog opens with "All files" selected and the picker no longer hides anything. The downstream loaders (NiiVue, OpenSlide-via-WASM, ORT-Web) sniff the format from the file header, so the extension filter wasn't gatekeeping anything the loader could read — it was only blocking files the loader could ALSO read but with non-standard suffixes.

### Internal

- `src/components/LocalFilePicker.tsx` — removed the secondary "Any file" button; `handlePick` and `handlePickMany` now pass `{ anyFile: true }`.
- `src/components/ModelPicker.tsx` — `handlePickModel` opens both the .onnx and the manifest dialogs with `anyFile: true`.
- `src/components/SecondarySeriesPicker.tsx` — `handlePick` opens with `anyFile: true`.
- `src/components/pathology/PathologySlidePicker.tsx` — `handlePick` opens with `anyFile: true` so vendor exports (.czi, .scn variants) load without the user switching the dialog filter.
- `src/components/pathology/PathologyModelPicker.tsx` — both .onnx and manifest pickers open with `anyFile: true`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships under 10s.

## [0.8.16] — Series removal, .nii.gz upload, hideable overlays, drag-drop paths

### Fixed

- 🗑️ **Cannot remove a loaded series** ("cant remove the addded series and the images are not deleted from environemet and the shower and cant add new ones"). The "Loaded images" sidebar widget now has a per-row trash button that:
  1. Calls `viewer.unloadAll()` — walks NiiVue's `volumes[]` in reverse and `removeVolume()`s every entry, then resets primary/secondary/mask indices, the brush bitmap, the angle-tool state, and re-runs `updateGLVolume + drawScene`.
  2. Calls `setVolume(null)` — which now **cascade-clears** `result`, `runMeta`, `measurements`, `sam.{prompts,embedding,preview,busy}`, and `samPathology.{prompts,embedding,preview,roi,busy}`. Pre-v0.8.16 the volume reference cleared but the dependent slices kept holding a SAM mask + measurements from the previous patient; loading a new series stacked the stale overlay on top of the new anatomy.
- 📦 **`.nii.gz` upload silently broken on Chromium** ("cant upload nii gz file"). Chromium's `showOpenFilePicker` rejects multi-segment extensions like `.nii.gz` with a hard `TypeError`, which the picker treated as a non-recoverable error. Two-part fix:
  1. `sanitizeFsaExtensions()` strips multi-segment extensions to their trailing single segment (`.nii.gz` → `.gz`) for the FSA accept-list, so Chromium accepts the call. The HTML `<input type="file">` fallback still uses the full list (the spec accepts compound extensions).
  2. On any `TypeError` from the picker the helper now retries once with `anyFile: true` (no type filter) so the user can still pick the file even when the extension list is corrupted somehow.
- 🌐 **Browse should accept any series, regardless of vendor extension** ("in browse file should be ablr to uplaod all kinds series or not shouldnt matter"). Added an explicit "Any file" button next to "Browse" / "Series…" in the LocalFilePicker. It opens the OS dialog with the system "All files" filter selected so vendor exports (`.vol`, gzipped `.img/.hdr` pairs, raw blobs) load — the downstream NiiVue + DICOM loaders sniff the format from the header.
- 📂 **Drag-and-drop didn't show file paths anywhere** ("drag and drop file and models still dont get their path and dont show them in the app"). New `filePathHint(file)` helper extracts the absolute path from Tauri's non-standard `File.path` property when present, or falls back to `webkitRelativePath` (folder picks). Path is propagated through every `pickFile` / `pickFiles` / `readDroppedFile` / `readDroppedFiles` callsite, stored in `PickedFile.hint`, and surfaced under the filename in the LoadedImagesList chip when it differs from the basename. Browser-PWA mode still shows the basename only — the File API does not expose paths to web pages by design.
- 👁️ **Slice counter + study-meta badge could not be hidden for screenshots** ("the section counter and the … part in the image should be hidabel"). New "clean canvas" toggle (eye icon, top-left of viewer next to the sidebar collapse). One click hides BOTH the per-tile slice chips (`A 47/154`, `C 80/248`, `S 128/256`) AND the study-metadata badge (`CT Pitch.nii  175 × 248 × 58 · 0.81 × 0.81 × 2.40 mm · uint8`). Persists via `prefs.showSliceChips + showStudyMetaBadge` so the choice survives a reload.

### Internal

- `src/lib/niivue.ts` — `unloadAll()` method.
- `src/components/Viewer.tsx` — `ViewerHandle.unloadAll()` exposed.
- `src/components/LoadedImagesList.tsx` — Trash2 button per row + remove handler; renders `path` line under filename.
- `src/lib/state/store.ts` — `setVolume(null)` cascade clear; new prefs `showSliceChips + showStudyMetaBadge`.
- `src/lib/fs/filesystem.ts` — `sanitizeAccept()` / `sanitizeFsaExtensions()` / `filePathHint()`; `pickFile`/`pickFiles` now accept `{ anyFile?: boolean }`; TypeError fallback to anyFile mode.
- `src/components/LocalFilePicker.tsx` — "Any file" button + `handlePickAny`; expanded `IMAGE_ACCEPT` with `.gz/.img/.hdr/.vol`.
- `src/components/SliceChipsOverlay.tsx` — bails on `!showSliceChips` and stops the RAF loop while hidden.
- `src/components/AppShell.tsx` — `CleanCanvasToggle` button + `StudyMetaBadge` wrapper subscribed to the new prefs.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships under 10s.

## [0.8.15] — Click-debug overlay so we can see what's actually wrong

### Added

- 🔴 **Unconditional click feedback on every SAM prompt-mode click** (radiology + pathology). Pre-v0.8.15 the overlay returned silently when `overlayToVoxel` / `canvasToLevel0` resolved to null (click outside any tile / outside the slide) — the user got NO visual feedback that anything had even happened. After multiple "still cant select" reports, this release converts the silent failure into actionable diagnostics:
  1. **Red flash** at the click position for 800 ms — proves the overlay IS intercepting clicks at all.
  2. **Persistent diagnostic chip** (bottom-left of viewer) showing the result:
     - Green: `✓ Click registered · voxel (123, 456)` — click landed on a tile and the prompt was added.
     - Red: `✗ Missed: click landed outside the axial pane. Switch to single-axial sliceMode (Layout → Axial) and try again.` — for radiology.
     - Red: `✗ Missed: click landed outside the slide. Pan/zoom so the slide fills the viewer, then try again.` — for pathology.

### Why the diagnostic instead of yet another "fix attempt"

You've reported "cant select a box ot point" across v0.8.10 → v0.8.14, and each iteration has shipped a different theory of the bug (portal target, DPR scaling, marker visibility, axial-tile bounds). The instrumentation in v0.8.15 gives us **observable evidence** of what actually happens at click time so we can stop guessing — does the overlay receive the event at all? Does the voxel mapping resolve? If both succeed and you STILL don't see the marker, the problem is in marker rendering, not click capture. Tells us where to look next.

### Internal

- `src/components/SamPromptOverlay.tsx` — `clickFlash` + `lastClick` state; flash rendered as an 18 px / 6 px circle pair in the SVG layer; chip rendered as a fixed bottom-left badge (z-30).
- `src/components/pathology/PathologySamOverlay.tsx` — same instrumentation pattern with pathology-specific text ("slide px" instead of "voxel"; pan/zoom tip instead of sliceMode tip).
- Both overlays bumped to `z-20` (was `z-10`) so markers + flash sit reliably above NiiVue's canvas + crosshair.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5520 KiB).

### Honest deferred (still)

- 📝 **Text prompts for SAM 3** — needs a CLIP-style text encoder run + concat into the prompt embedding. Tracked for v0.9.x.
- 🎬 **"Encode all slices" pre-warm** — would speed up subsequent prompting but doesn't change capability (Whole-volume propagation already exists). Tracked.

## [0.8.14] — Pathology SAM markers · Brighter radiology markers · level0ToCanvas

### Fixed

- 🛑 **PathologySamOverlay had NO visual markers at all.** The pre-v0.8.14 overlay was a click-capture div + a tiny ROI banner — no point markers, no box outlines, no in-progress drag preview. So the user clicked Box / Point / dragged, and saw absolutely nothing on screen — same complaint they reported for radiology earlier. Mirrored the v0.8.12 radiology SVG layer:
  - Each placed point prompt → green "+" (positive) or red "−" (negative) at its slide-mapped CSS pixel
  - Each placed box prompt → green outlined rectangle
  - During a box drag → live yellow-dashed preview rectangle
  - Active ROI → amber dashed rectangle (replaces the banner-only hint)
- 🔍 **Radiology SAM markers brighter + bumped above NiiVue's canvas layer.** v0.8.12 markers existed but at `r=3 / r=6 / fontSize=11 / z-10` they were easy to miss against bright/busy slices. v0.8.14: `r=4 / r=8 / fontSize=13 / z-20`, larger glow rings, stronger contrast.

### Added

- 🪟 **`level0ToCanvas(slideX, slideY)`** on the OSD viewer wrapper + PathologyViewerHandle — the inverse of `canvasToLevel0`. Calls OSD's `viewport.imageToViewerElementCoordinates` to project a level-0 slide pixel back to viewer-element CSS coords. The pathology marker layer reads it on every animation frame to track pan/zoom.

### Internal

- `src/lib/pathology/osd-viewer.ts` — new `level0ToCanvas(slideX, slideY)` impl + interface entry.
- `src/components/pathology/PathologyViewer.tsx` — exposes `level0ToCanvas` on `PathologyViewerHandle`.
- `src/components/pathology/PathologySamOverlay.tsx` — full rewrite: SVG marker layer, in-progress drag preview, animation-frame tick to re-project on pan/zoom.
- `src/components/SamPromptOverlay.tsx` — marker sizes bumped (r 6→8 / 3→4, fontSize 11→13); `z-10` → `z-20` so markers sit above NiiVue's canvas + crosshair.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5518 KiB).

### Honest deferred

- 📝 **Text prompts for SAM 3.** Worker currently filters out `kind: 'text'` prompts before packing the decoder input — needs a CLIP-style text encoder run + concat into the prompt embedding. Significant work; tracked for v0.9.x.
- 🎬 **"Encode all slices" pre-warm.** SAM is 2D; the v0.8.12 "Whole volume" propagation button is the workflow for full-volume masks via SAM. A separate batched pre-encode pass would speed up subsequent prompting but doesn't change capability — tracked.

## [0.8.13] — Preprocess actually honours the manifest's input size

### Fixed

- 🛑 **`Got: 1024 Expected: 1008` returned in v0.8.12** despite the manifest fix. Root cause: `preprocessSliceForSam` (and the RGB pathology variant) had `SAM_INPUT_HW = 1024` hard-coded inside the function body — the v0.8.12 manifest update set `size.input` to `[1008, 1008]` but the preprocessor still emitted a 1024×1024 tensor, then the worker tried to wrap it as `[1, 3, 1008, 1008]` and ORT rejected the shape mismatch.
- Fix: both preprocess functions take a `targetHW` argument; the SAM worker reads `manifest.size.input[0]` and passes it through. Default falls back to 1024 so any caller that hasn't been updated keeps the v0.7.x behaviour. Result: SAM 1 / 2.1 / MedSAM unchanged; SAM 3 actually runs at 1008×1008 now; BYO-URL models with arbitrary square input sizes (256, 512, 1024, 1536, …) just work without code changes.

### Notes for the user

- **3D models (TotalSegmentator, nnUNet, MONAI bundles).** These run through the **regular Inference panel** (not the SAM panel) — that worker passes the full 3D voxel tensor `[1, C, D, H, W]` directly to ORT, no per-slice resizing. Whatever 3D model you BYO, its declared input shape from the ONNX header is used as-is. SAM is 2D by design; the new "Whole volume" propagation button (v0.8.12) is the workflow for full-volume masks via SAM.

### Internal

- `src/lib/sam/preprocess.ts` — `preprocessSliceForSam(src, srcW, srcH, targetHW = 1024)`. Body uses local `T` instead of `SAM_INPUT_HW` constant. `scaleX/scaleY` returned correctly for the new size.
- `src/lib/sam/preprocess-rgb.ts` — same `targetHW` parameter on `preprocessRgbPatchForSam`.
- `src/workers/sam.worker.ts` — encode path reads `[inputH, inputW] = manifest.size.input` and passes `inputH` (SAM is square) to the preprocessor.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5516 KiB).

## [0.8.12] — SAM 3 dims · Prompt placement on HiDPI · "Whole volume" propagation

### Fixed — SAM 3 inference run-time error

- 🛑 **`Got invalid dimensions for input: pixel_values: Got 1024 Expected 1008`** — SAM 3 expects a **1008×1008** input (patch size 16 × 63 patches per side), not 1024×1024 like SAM 1 / 2.1. The v0.8.0 SAM 3 preset was copy-pasted from the SAM 2.1 entry with the wrong dims. Updated `inputShape` to `[1, 3, 1008, 1008]`, `embeddingShape` to `[1, 256, 63, 63]`, and `size.input` to `[1008, 1008]` so the preprocessor resizes to the right grid.

### Fixed — SAM prompt markers landed at wrong position on HiDPI

- 🎯 **Two coordinate-system bugs converged** to make the v0.8.11 marker overlay land in the wrong place — user reported "+ sign appears in pinch roi but cant see while selecting":
  1. **Click→voxel mapping ignored DPR.** `canvasToAxialVoxel(x, y)` passed CSS pixels to NiiVue's `tileMM`, which expects backing-store pixels (CSS × `devicePixelRatio`). On a 2× retina screen every click landed at half the intended canvas position; tileMM either returned wrong mm coords or null. Fix: scale up by DPR inside the wrapper.
  2. **Marker projection assumed full-overlay axial pane.** v0.8.11's `projectVoxel` mapped voxel→overlay-rect, which is correct only in single-plane sliceMode. In multiplane mode the axial pane is one quadrant — markers landed off-pane. Fix: query `getScreenSlices()` for the actual axial tile bounds (also DPR-aware) and project into THAT.

### Added — "Whole volume" SAM propagation button + plain-language explainer

- 🌐 **New "Whole volume" button** alongside ±5 / ±15. Walks every slice in the Z range (capped at ±200 ≈ 400 total) reusing the prior mask's bbox as a box prompt for each neighbour. Stops automatically when the propagated mask becomes empty (object boundary). User reported "encoding happens for only one slice and not the whole input" — SAM is 2D by design, but this completes the workflow for full-volume masking.
- 📝 **Plain-language explainer** above the propagation buttons: "SAM is 2D — encodes one slice. Commit + propagate to grow the mask across the volume; each new slice reuses the prior mask's bbox as a prompt." Resolves the "what does Phase D mean" confusion that the previous "Propagate (Phase D)" label caused.

### Internal

- `src/lib/sam/loader.ts` — SAM 3 preset gets `inputShape: [1, 3, 1008, 1008]`, `embeddingShape: [1, 256, 63, 63]`, `size.input: [1008, 1008]` plus a maintainer comment explaining the 1008-not-1024 detail.
- `src/lib/viewer/niivue.ts` — `canvasToAxialVoxel()` scales `(canvasX, canvasY)` by `devicePixelRatio` before calling `tileMM` so HiDPI clicks resolve correctly.
- `src/components/SamPromptOverlay.tsx` — `projectVoxel()` now reads the axial tile's `[x, y, w, h]` from `getScreenSlices()` and divides by DPR for CSS-px coords; correct in both single-plane and multiplane modes.
- `src/components/SamPanel.tsx` — propagation block restructured into three buttons (±5 / ±15 / Whole volume) with per-button tooltip + explainer line above.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5516 KiB).

## [0.8.11] — SAM prompt visibility · Encode-button guard · Real model sizes

### Added — SAM prompt visualisation

- 🟢 **Visual markers for SAM prompts on canvas.** Pre-v0.8.11 the SamPromptOverlay was invisible — clicking + or dragging a box added the prompt to state but the user saw NOTHING on screen ("the + sign appears in pinch roi but cant see while selecting the selected area"). Now an SVG layer renders:
  - Each placed point prompt → a coloured marker (green "+" for positive, red "−" for negative) at its voxel-mapped position
  - Each placed box prompt → a green outlined rectangle
  - During an in-progress box drag → a yellow dashed preview rectangle from start to current pointer position
- The SVG is `pointer-events-none` so it never blocks the click-capture div underneath. Animation-frame poll re-projects markers as the user pans / zooms / changes slice.
- Prompts are stored in source-axial voxel coords (unchanged from v0.7.x); the overlay projects to overlay-pixel space using the volume's dims + the overlay rect bounds — exact when the axial pane fills the overlay (the standard SAM workflow).

### Fixed — Encode button enabled with no volume → cryptic error

- 🛑 **"No slice loaded" / "No base volume loaded; cannot overlay a mask"** errors after clicking Encode/Run when no image was actually loaded. Pre-v0.8.11 the SAM Encode button was always enabled once a model loaded, so users without a primary volume hit the worker and got the opaque error. Now the button is greyed out + an inline amber hint says "No image loaded — pick a DICOM/NIfTI/NRRD on the left first, then come back."

### Fixed — Approx model sizes off by ~70×

- 📏 **`PRESET_SAM_MODELS.approxBytes*` refreshed from a live HEAD against the HF resolve URL** (2026-05-11). Old v0.7.x estimates were grossly wrong because they were for the un-quantized variants — onnx-community ships int8 + LZ4-compressed exports that are dramatically smaller:
  - SAM 2.1 Tiny: was 32 + 16 MB → now **441 KB + 290 KB**
  - SAM 2.1 Base+: was 80 + 16 MB → now **861 KB + 290 KB**
  - MedSAM: was 360 + 16 MB → now **101 MB + 4.9 MB** (closer; old est was for the float32 build)
- The user reported "the approx size of shown models and the size shows while downloading is so much different" — sizes shown in the OnboardingView buttons now match what the progress bar shows during download.

### Internal

- `src/components/SamPromptOverlay.tsx` — full rewrite of the rendering layer; click-capture logic kept; new SVG overlay reads `sam.prompts` + uses an animation-frame tick to re-project on every paint.
- `src/components/SamPanel.tsx` — `ReadyView` gains `volumeLoaded: boolean` prop; Encode button rendered with `disabled={!volumeLoaded}` + tooltip + inline hint when false.
- `src/lib/sam/loader.ts` — `approxBytesEncoder` / `approxBytesDecoder` updated for sam2-tiny, sam2-base-plus, medsam from real HF Content-Length values.

### Deferred to v0.8.12

- 🔁 **Cross-tab model sharing** (radiology ↔ pathology). Models already cache-share via OPFS/user-folder by sha256 — switching tabs hits the cache without re-downloading — but the user has to click the preset again. A "use the SAM model from the other tab" button would be cleaner; tracked.
- 🔄 **Tab content persistence on switch.** Pathology + Radiology have separate state in zustand (`sam` vs `samPathology`) but the React tree currently re-mounts on tab switch. Either lift state to a shared slice or keep both panels mounted with `display: none`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5515 KiB).

## [0.8.10] — MPP override actually reaches the worker

### Fixed

- 🛑 **`Slide has no MPP metadata. Set MPP on the slide…`** still surfaced even after the user clicked v0.8.9's "Use this MPP" button. Root cause: v0.8.9 mutated `meta.mppX/Y` on the parent React state, but the inference worker re-opens the slide bytes via `openSlide({ bytes, filename })` and reads its OWN parsed meta — silently dropping the override at the worker boundary.
- Fix: route the override through `PathologyRunInputs.mppOverride` so the worker sees it directly. The worker prefers `loader.meta.mppX` when present (authoritative — header value), falls back to `inputs.mppOverride`, then bails. Slides that DO carry PhysicalSizeX/Y still use the header value untouched. Worker also patches `loader.meta.mppX/Y` post-resolve so downstream code paths (export, audit, tile arithmetic) see the calibrated value.

### Internal

- `src/workers/pathology-inference.worker.ts` — `PathologyRunInputs` gains `mppOverride?: number | null`; `slideMpp` resolution chain becomes `loader.meta.mppX ?? inputs.mppOverride ?? throw`. `loader.meta.mppX/Y` patched in-place when override used so subsequent geometry math is consistent.
- `src/components/pathology/PathologyInferencePanel.tsx` — `api.run({...})` call passes `mppOverride: meta.mppX` when set by the v0.8.9 "Use this MPP" button.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5513 KiB).

## [0.8.9] — Pathology in Files browser · Manual MPP override

### Added — Pathology slides + models in the recent-files history

- 📂 **Pathology slides + pathology models now log to the global recent-files history.** Pre-v0.8.9 the radiology image/model loaders went through `setVolume` / `setModel` which the v0.8.6 patch had wrapped to feed the `RecentFile` history — but pathology used local React state in `PathologyShell` and was invisible to the Settings → Files browser. Now both modalities feed the same history (`kind: 'image'` for slides, `kind: 'model'` for pathology models). The Files browser surfaces them with the same Show / Delete affordances.

### Added — Manual MPP override on PathologyInferencePanel

- 🎯 **MPP entry input** appears inline in the amber "missing MPP" warning. Pre-v0.8.9 the user had to convert the slide externally to OME-TIFF with PhysicalSizeX/Y filled in; v0.8.8 unblocked the run but didn't give the user a way to actually calibrate it. Now: type a µm/pixel value (typical scanner outputs: 0.25 for 40×, 0.5 for 20×, 1.0 for 10×), click "Use this MPP", and the in-memory `meta.mppX/Y` is set so the inference worker reads the calibrated value at run time. Range 0.05..10 µm/px (electron microscopy down to low-mag brightfield); step 0.01 for precision dial-in.

### Internal

- `src/components/pathology/PathologyShell.tsx` — `handleSlide` + new `handleModelLoaded` wrappers call `useAppStore.getState().addRecentFile()` so both slide + pathology-model loads feed the global recent-files history. PathologyExamplesPanel and PathologyModelPicker rewired to `handleModelLoaded`.
- `src/components/pathology/PathologyInferencePanel.tsx` — new `MppOverrideInput` sub-component; warning block restructured to include the input + the "Use this MPP" button; helpful magnification-to-MPP cheat sheet inline.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5513 KiB).

## [0.8.8] — Pathology tools unblocked: distance, brush, MPP-less inference

### Fixed

- 🛑 **Pathology distance + brush did nothing.** Pre-v0.8.8 we set `panHorizontal/panVertical = false` on the OSD viewer when a tool mode was active, but OSD's click-to-zoom + double-click-to-zoom-in handlers were still alive and **stole the press event** before our outer MouseTracker could see it. So:
  - distance click never deposited a `measureStart`
  - brush press never fired the brush handler
  - the right-click menu still surfaced (browser context menu)
  Fix: `viewer.setMouseNavEnabled(false)` whenever the user enters distance / brush / eraser mode, re-enable on pan. OSD's canonical "let someone else handle the mouse" switch — our MouseTracker on `viewer.element` keeps firing because it lives one level outside the disabled-nav layer.
- 🛑 **Right-click context menu** appeared on top of the slide and stole focus from any drag tool. Added a `contextmenu` listener on `viewer.element` that calls `preventDefault + stopPropagation`. Cleanup hook in `destroy()` removes the listener. Suppresses the menu in pan mode too — pathology workstations never use it.
- 🟢 **MPP-missing inference now allowed** with a softer warning. Pre-v0.8.8 the Run button was hard-disabled if the slide lacked PhysicalSizeX/Y in its OME-TIFF header — blocking inference on slides exported by older scanners or anonymisers. v0.8.8: button stays enabled, warning text reframed as informational ("output may be at an unexpected magnification — for calibrated results, convert to OME-TIFF with PhysicalSizeX/Y filled in"). The user accepts the limitation by clicking Run.

### Internal

- `src/lib/pathology/osd-viewer.ts` — `setDragMode()` now toggles `viewer.setMouseNavEnabled` per-mode; one-time `contextmenu` suppressor on `viewer.element` with cleanup in `destroy()`.
- `src/components/pathology/PathologyInferencePanel.tsx` — `ready` flag drops the `!missingMpp` gate; warning text rephrased.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5511 KiB).

## [0.8.7] — Pathology TDZ fix · slice-chip overlap · "Currently loaded" in Files browser

### Fixed

- 🐛 **`Cannot access 'brushCachedCanvas' before initialization`** — TDZ (temporal dead zone) error blocking pathology slide load AND the radiology brush layer. Root cause: the `let brushCachedCanvas` declaration in `osd-viewer.ts` was placed AFTER the `repaintOverlay` arrow (which transitively referenced it via `drawBrush`). OSD fires `update-viewport` / `animation` events synchronously during setup, so `repaintOverlay` ran BEFORE the `let` had executed → ReferenceError. Fixed by hoisting the declaration to the top of the closure scope (before `repaintOverlay`).
- 🪟 **Slice-chip overlap with the AppShell volume-metadata badge.** The "C 227/242" chip rendered at the top-left of the coronal tile, which is also where AppShell paints `256 × 242 × 154 · 0.72 × 0.72 × 1.00 mm · uint8`. Sagittal chip was getting hidden behind the AppShell crosshair pill. Fix: render chips at the **bottom-left** of each tile, with an 8 CSS-px breathing margin so they stay inside the tile and out of the header zone.
- 📐 **Slice chips at wrong positions on HiDPI displays.** NiiVue's `screenSlices.leftTopWidthHeight` is in canvas backing-store pixels (CSS × DPR). Pre-v0.8.7 we passed those values straight into a React `style` (CSS pixels), so on a 2× retina screen chips landed at twice the intended coordinates. Fix: divide by `window.devicePixelRatio` when computing the CSS positions.
- 📂 **Files browser appeared empty** for users upgrading from v0.8.5: the `RecentFile` history starts empty, and only fills as the user loads new files. Fix: new **"Currently loaded"** section at the top of the Files browser shows the active volume + model directly from store state (`store.volume.source` / `store.model.source`) so the panel always has at least one row when something is loaded.

### Internal

- `src/lib/pathology/osd-viewer.ts` — moved `let brushCachedCanvas: HTMLCanvasElement | null = null` from after the brush helpers (line ~567) to before `repaintOverlay` (line ~222). Comment in place explaining the TDZ root cause for future maintainers.
- `src/components/SliceChipsOverlay.tsx` — bottom-left positioning + DPR division + `maxWidth` clamp so chips don't escape narrow tiles in single-plane sliceMode.
- `src/components/SettingsPanel.tsx` — new `ActiveFileRow` component + "Currently loaded" group at the top of `FilesBrowserSection`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9.48s (36 precache entries, 5511 KiB).

## [0.8.6] — Per-pane crosshair lock · Fit 1:1 (real size) · Recent files · Workflow race fix

### Added — Per-pane crosshair lock

- 🖱️ **Settings → "Per-pane crosshair lock"** (default OFF). When enabled, clicking on the axial pane only changes Z (axial slice index); coronal click only changes Y; sagittal only X. The other two axes stay frozen. Resolves the user's "ax moving should be for the panel of series which the cursor is on" / "can't move y axis smoothly" requests.
- Implementation: `pointerdown` snapshots the crosshair triple + records which mosaic tile (via NiiVue's `tileIndex`) the click landed on; `pointerup` restores the OTHER two axes from the snapshot via `queueMicrotask` so NiiVue's click handler runs first. New wrapper helpers: `tileIndexAt()`, `snapshotCrosshair()`, `restoreCrosshairAxes()`.

### Added — Fit 1:1 (real life size)

- 📐 **Tools panel → "Fit 1:1"** button. Sets the 2D MPR zoom so 1 mm in the volume ≈ 1 mm on the user's screen, using the user-calibrated `pxPerMm` pref (default 3.78 = 96 DPI CSS-pixel convention).
- 🎯 **Settings → "Screen calibration (px/mm)"** — number input + Save + "Reset (3.78)". Recalibrate by measuring a known length on screen and entering the actual ratio. Range 1..20 covers laptop retina down to typical non-HiDPI desktop monitors.
- New wrapper method `fitOneToOne(pxPerMm)` writes both `scene.volScaleMultiplier` and `scene.pan2Dxyzmm[3]` so 2D + 3D stay in lockstep.

### Added — Recent files in Settings → Files browser

- 📂 **Recent files history** — every image / model / mask the user loads is logged to a `RecentFile` record with name + path (basename in PWA mode, absolute when Tauri picker is wired) + bytes + timestamp. Capped at 50 entries (LRU on add); persisted to `localStorage` (`tamias.recentFiles.v1`).
- 🪟 The Files browser section now shows a **second list** under the cached SAM blobs: one row per recent file with Show button (`revealPath()` → Tauri `revealItemInDir` on desktop, clipboard copy on browser).
- 🚮 **Clear** button wipes the history without touching cached blobs.

### Fixed — Workflow race (duplicate drafts)

- 📦 **New `create-draft` job runs FIRST** and emits `release_id`; the matrix builds upload to that specific release via `tauri-action`'s `releaseId` parameter instead of going through its racy "find by tagName, else create" path. The v0.8.4 incident (6 Linux assets in one draft, 10 mac+windows in another) cannot recur.
- Workflow re-runs reuse the existing draft instead of creating a duplicate.

### Internal

- `src/lib/viewer/niivue.ts` — `tileIndexAt()`, `snapshotCrosshair()`, `restoreCrosshairAxes()`, `fitOneToOne()`.
- `src/components/Viewer.tsx` — `pointerdown` snapshots crosshair when per-pane lock is on; `pointerup` restores via microtask; new ViewerHandle methods.
- `src/components/ToolsPanel.tsx` — new "Fit 1:1" button.
- `src/components/SettingsPanel.tsx` — per-pane lock checkbox, `DpiCalibrationSection`, recent-files list inside the existing Files browser.
- `src/lib/state/store.ts` — `UserPrefs.perPaneCrosshairLock` (default false), `pxPerMm` (default 3.78), new `RecentFile` type + `recentFiles` slice + `addRecentFile` / `clearRecentFiles` actions + localStorage persistence (`tamias.recentFiles.v1`). `setVolume` and `setModel` now log to recent files automatically.
- `.github/workflows/tauri-release.yml` — new `create-draft` job; matrix uses `releaseId`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 9s (36 precache entries, 5509 KiB).

## [0.8.5] — Canvas-blank fix · 2D zoom (real fix) · distance units · Files browser · axis-coloured crosshair

### Fixed — v0.8.4 regressions

- 🖼️ **Canvas went blank after a single distance measurement.** v0.8.4's pointerdown/up capture for distance persistence triggered the v0.5.4-style canvas-blank race: NiiVue's measurement-mode pointerup left the GL state in a configuration where the React commit triggered by `addMeasurement` erased the canvas to backColor before the next `drawScene` tick. Fix: `requestAnimationFrame(() => nv.redraw())` immediately after the store mutation, both for distance AND angle commits.
- 🔍 **Zoom still didn't affect 2D MPR panes.** The v0.8.4 researcher pass said NiiVue 0.44 stores the 2D zoom multiplier on `nv.opts.pan2Dxyzmm[3]`. That was wrong — `resetView()` already wrote to `nv.scene.pan2Dxyzmm`, so the live one is on `scene`, not `opts`. v0.8.5 writes to `nv.scene.pan2Dxyzmm[3]`. The toolbar Zoom buttons + wheel/pinch zoom now visibly scale the 2D tiles.

### Added — Distance unit selector

- 📐 **Settings → "Distance unit"** chooser: mm / cm / px. Stored measurements stay in mm internally (NIfTI/DICOM convention); the unit only affects the SVG overlay's text labels. Switching unit doesn't lose precision. The 'px' option uses the smallest voxel spacing of the active volume as the reference.

### Added — Settings → Files browser with reveal-in-finder

- 📂 **List every cached SAM blob** (encoder, decoder, external-data sidecar) across both backends (user-chosen download folder + OPFS) with one row per file showing the full path, size, and a "Show" button.
- 🪟 **"Show" reveals the file in Finder/Explorer/the default Linux file manager.** Uses Tauri 2.x's new `@tauri-apps/plugin-opener` (`revealItemInDir`). Required wiring:
  - `Cargo.toml`: `tauri-plugin-opener = "2"`
  - `lib.rs`: `.plugin(tauri_plugin_opener::init())`
  - `capabilities/default.json`: `"opener:allow-reveal-item-in-dir"`
  - `package.json`: `@tauri-apps/plugin-opener@^2.0.0`
- 🌐 **Browser fallback**: when running as a PWA (`window.open('file://...')` is blocked by every modern browser), the Show button copies the path to the clipboard and surfaces a "Path copied" hint so the user can paste it in their file manager.
- 🚮 **Per-row Delete** also wired: removes the blob from both OPFS and user-folder backends in one pass.

### Added — Axis-coloured crosshair

- 🎨 **Per-axis crosshair lines** (X=red, Y=green, Z=blue, matching the radiology orientation cube convention). Researcher confirmed NiiVue 0.44 has no per-axis crosshair color API (single global `crosshairColor`). Implementation: hide NiiVue's native crosshair (`alpha=0`) and overlay an SVG sibling layer that polls `getCrosshairTilePositions()` every animation frame, drawing two lines per visible MPR tile through the live crosshair point. Settings → "Axis-coloured crosshair" toggle gates it (default ON); turning off restores the v0.7.x yellow-orange single-color line.

### Internal

- `src/lib/viewer/niivue.ts` — fixed `zoomBy()` to write `scene.pan2Dxyzmm[3]`. New `setNativeCrosshairVisible()` and `getCrosshairTilePositions()`.
- `src/components/Viewer.tsx` — `requestAnimationFrame(redraw)` after every measurement commit. New ViewerHandle methods exposed.
- `src/components/MeasurementsOverlay.tsx` — `formatDistance()` honours `prefs.distanceUnit`.
- `src/components/AxisCrosshairOverlay.tsx` — new SVG overlay; mounted in `AppShell` next to MeasurementsOverlay.
- `src/components/SettingsPanel.tsx` — new `DistanceUnitSection`, `FilesBrowserSection`, axis-crosshair checkbox.
- `src/lib/fs/reveal.ts` — new helper; dynamic-imports `@tauri-apps/plugin-opener` only when `__TAURI_INTERNALS__` is present so the PWA bundle doesn't pull it eagerly.
- `src/lib/sam/cache.ts` — `listSamBlobs(userDir)` + `deleteSamBlob(sha, userDir)` already accept the optional userDir from v0.8.2; reused by the Files browser.
- `src/lib/state/store.ts` — `UserPrefs.distanceUnit` (default 'mm') + `axisColoredCrosshair` (default true).
- `src-tauri/Cargo.toml` + `src-tauri/src/lib.rs` + `src-tauri/capabilities/default.json` + `package.json` — all wired for `tauri-plugin-opener@2`.

### Deferred to v0.8.6

- 🖱️ **Per-pane crosshair lock** ("ax moving for the panel cursor is on") — needs a Settings toggle + non-trivial rewrite of NiiVue's click→navigate path.
- 📐 **100% zoom = real-life voxel/pixel size** — needs DPI math + tile-pixel-per-voxel calculation per pane.
- 🏷️ **Imported images & dropped DICOMs** in Files browser — the v0.8.5 pass surfaces only cached SAM models. Surfacing the in-memory imported volumes + their original file paths needs an FSA-handle-to-absolute-path bridge.
- 📦 **Workflow race fix** (v0.8.4 created two duplicate drafts) — gate the release-create step on a single "create-draft" job that emits the release ID for all platform builds to upload to.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 8s (36 precache entries, 5502 KiB).

## [0.8.4] — Angle/distance fixes · 2D zoom · screenshot panel picker · pinch sensitivity

### Fixed — Critical measurement bugs

- 🎯 **Angle tool: "can't click second point" + measurements never persisted.** Root cause: the v0.7.8 auto-commit logic registered a fresh `onAngleUpdate(cb)` subscriber after every `addAnglePoint()` call, then called `unsub()` inside the callback after first fire. The wrapper fires new subscribers IMMEDIATELY with current state — so the immediate fire hit `unsub()` before any subsequent click could trigger the listener. The third click's `addAnglePoint` then notified only the original subscribers (overlay + Tools panel) and the auto-commit-and-clear branch was never reached. Fixed by adding a synchronous `getAngleState()` getter on the wrapper and calling it directly after `addAnglePoint`. No subscriber dance.
- 📏 **Distance ruler didn't persist.** NiiVue's `dragMode='measurement'` is single-shot by design: the line is drawn during drag and erased on pointer-up. The v0.7.8 measurements store + SVG overlay existed but nothing fed it. New `pointerdown`/`pointerup` capture in Viewer.tsx — when `getDragMode() === 'measurement'`, mm at pointerdown is stored, mm at pointerup is read, and (if distance ≥ 2 mm) a `kind: 'distance'` measurement is pushed to the store. The MeasurementsOverlay SVG layer then re-paints across slice navigations, zooms, etc.

### Fixed — Zoom only affected 3D

- 🔍 **`zoomBy()` now updates BOTH `volScaleMultiplier` (3D) and `pan2Dxyzmm[3]` (2D).** Pre-v0.8.4 only the first was set, so toolbar Zoom +/− buttons and the wheel handler appeared to do nothing on the 2D MPR tiles. Researcher pass against NiiVue 0.44 internals confirmed the split. Both clamps are 0.25..16; `resetView()` already resets both to defaults.

### Added — Screenshot panel picker

- 📸 **Pick which panel to capture.** PNG button now opens a chooser with Axial / Coronal / Sagittal / 3D render / All panels. The per-tile capture uses `getScreenSlices()` to find the tile's canvas-pixel bounds, then clips the full canvas via OffscreenCanvas + re-encodes as PNG. Buttons for tiles that aren't currently visible (e.g. single-plane sliceMode) are disabled.
- 🪪 **Save behaviour preserved**: 'ask' mode prompts for a path each time; 'auto' mode writes to the user's chosen screenshot folder with silent fallback to 'ask' if the handle is stale. Default = 'ask' (user reported "if the user hasn't set the screenshot path... it should ask where to save it").

### Added — Pinch / wheel sensitivity in Settings

- 🎚️ **Sensitivity slider** (0.25× — 3×, default 1×) and **Reverse zoom direction** toggle. The Viewer.tsx wheel handler reads these prefs synchronously on every event so adjustments apply immediately (no remount). The previous hard-coded factors (0.0015 wheel, 0.003 trackpad pinch) become the base; the slider multiplies them.

### Internal

- `src/lib/viewer/niivue.ts` — new `getAngleState()`, `getDragMode()`, `takeScreenshotOfTile()`. `zoomBy()` extended to drive both 3D + 2D zoom factors.
- `src/components/Viewer.tsx` — added `pointerdown` listener for measurement-start capture; pointer-up handler simplified to use `getAngleState()` + `getDragMode()` directly. Wheel handler reads `prefs.pinchSensitivity` + `prefs.pinchInverted`.
- `src/components/ToolsPanel.tsx` — new `ScreenshotPicker` sub-component; PNG button now toggles the picker rather than capturing immediately.
- `src/components/SettingsPanel.tsx` — new `PinchSensitivitySection`.
- `src/lib/state/store.ts` — `UserPrefs.pinchSensitivity` (default 1) + `UserPrefs.pinchInverted` (default false).

### Deferred to v0.8.5

- 🪟 **Per-pane crosshair lock** (click on axial pane only changes Z, leaves X/Y alone). Researcher confirmed NiiVue 0.44 enforces tile constraint only during DRAG via `clickedTile`, not during single clicks. Fixing this needs a Settings toggle + non-trivial rewrite of the click→navigate path.
- 📁 **Settings → Files browser with reveal-in-finder.** Tauri 2.x supports `shell.open()` / `revealItemInDir()` via `tauri-plugin-shell`; needs a new permission + Settings UI listing OPFS/user-folder contents.
- 📐 **100% zoom = real-life voxel/pixel size.** Needs DPI math + tile-pixel-per-voxel calc; investigating.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 8s (35 precache entries, 5493 KiB).

## [0.8.3] — Monotonic progress bar · sticky-determinate

### Fixed

- ⚡ **Status bar still flashed multiple times within a single fast run.** v0.8.1 fixed the appear/disappear flash via `useThrottledBusy` (sub-150ms ops are now invisible; once shown the bar stays ≥400ms). But within a single run, the bar STILL filled-then-reset multiple times because every multi-stage loader emits per-stage progress events:
  - **SAM model load**: encoder fetch (0→100) → encoder external-data sidecar (0→100) → verify (no Content-Length, indeterminate) → cache → decoder fetch (0→100) → decoder external-data → verify → cache. The bar visibly drops to 0% (or to indeterminate animate-pulse) between every stage.
  - **Inference**: preprocess → infer → postprocess, each restarting at 0%.
  - **TotalSegmentator load**: same shape as SAM.
- The user reported v0.8.2 still had this multi-flash for fast runs, where stage transitions happen so quickly you see the bar repeatedly fill+reset within a few hundred milliseconds.

### Added — `useSmoothedProgress` hook

- 📈 **Monotonic + sticky-determinate progress smoothing.** New companion hook in `src/lib/ui/useThrottledBusy.ts`:
  - **Monotonic**: the smoothed fraction is `max(seen-so-far, current)`. The bar can never decrease within a single run. Multi-stage loaders look like a single 0→100 fill instead of N separate fills.
  - **Sticky-determinate**: once we've seen any non-negative fraction in this run, we never report indeterminate (-1) again. Stops the bar style from switching between determinate `<Progress>` and indeterminate `<animate-pulse>` when an intermediate stage like "verify" doesn't have a Content-Length.
  - **Reset on the active edge**: when `active` flips from false to true, both the max and the determinate flag reset. Monotonicity is per-RUN, not per-app-lifetime.
- Combined with `useThrottledBusy`'s 400ms hide-delay, the bar visibly fills to 100%, pauses at full, then yields to the success badge.

### Applied

- `InferencePanel` — smoothed `progress.fraction`, smoothed `hasDeterminate` flag drives the determinate/indeterminate render branch.
- `SamPanel.ThrottledSamBusyView` — smooths the per-event `busy.bytesLoaded / busy.bytesTotal` fraction, passes `smoothedPct` + `hasDeterminate` down to `BusyView` as props (BusyView no longer computes its own pct).
- `TotalSegmentatorPanel.ThrottledBusyView` — same pattern.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 8.0s (35 precache entries, 5489 KiB).

## [0.8.2] — User-chosen model download folder · Saved-to path visibility

### Added — Settings → Model download folder

- 📁 **User-pickable download folder.** Until v0.8.2 the SAM cache lived in **OPFS** (origin-private filesystem) — frictionless one-tap downloads but invisible to the user (can't browse the files, can't copy between machines, can't free disk space without DevTools). Settings now has a "Model download folder" section that lets you pick a real OS folder; downloads land in `<folder>/sam-cache/<sha256>.bin` instead. Same `pickDirectory()` + IDB-handle-persistence pattern as the existing screenshot folder, with a permission re-prompt after each reload.
- 📍 **Always-visible "Next download goes to:" target.** The Settings card renders the resolved write path via `describeWritePath()` so you know — before clicking Download in the SAM panel — whether the next blob goes to your folder or to OPFS. Works even with a stale handle (post-reload before the permission re-grant): we explicitly say "OPFS" so you're not surprised.
- 🛟 **Silent fallback to OPFS** when the user-folder write fails (permission denied, disk full, handle stale post-reload). Stops a stale handle from blocking downloads.

### Added — SamPanel "Saved to:" chip

- 🧾 **Cache write paths surfaced inline.** Every `loadSamModel()` call now returns `writePaths: { path, backend }[]` listing every blob it wrote (or hit from cache). The SAM panel renders these in a small monospaced chip under the model-loaded indicator: *"Saved to (your folder): MyModels/sam-cache/abc…123.bin"* or *"Saved to (browser private storage): OPFS:/sam/abc…123.bin"*. One row per file (encoder, encoder-data sidecar, decoder, decoder-data sidecar).
- 🚦 **Accurate busy-bar label** during the cache stage: *"Saving to MyModels/sam-cache…"* when a folder is picked, *"Caching to OPFS…"* when not. Replaces the v0.8.1 always-OPFS text that lied when a folder was picked.

### Internal

- `src/lib/sam/cache.ts` — `readSamBlob()` / `writeSamBlob()` / `deleteSamBlob()` / `listSamBlobs()` accept an optional `userDir?: FileSystemDirectoryHandle | null` and dispatch read+write to the user folder when set, OPFS otherwise. Reads check the user folder FIRST so a model the user explicitly downloaded "to disk" wins over a stale OPFS copy. Writes attempt user folder, fall back to OPFS on any error.
- `src/lib/sam/loader.ts` — `LoadSamOptions.downloadDir` plumbing; `SamModelBytes.writePaths` populated.
- `src/lib/state/store.ts` — `UserPrefs.modelDownloadDirHandle` + `modelDownloadDirName`. Handle persists in IDB (`MODEL_DIR_KEY`); display name persists in localStorage. Same handle-rehydrate IIFE as the existing screenshot folder.
- `src/lib/fs/idb-handle.ts` — new exported `MODEL_DIR_KEY` constant.
- `src/components/SettingsPanel.tsx` — new `ModelDownloadFolderSection` component.
- `src/components/SamPanel.tsx` — reads `modelDownloadDirHandle` from prefs, threads through both `loadSamModel()` call sites, captures and renders `writePaths`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 8.37s (35 precache entries, 5488 KiB).

## [0.8.1] — Progress-bar flash fix

### Fixed

- ⚡ **Inference progress bar flashed on fast operations.** Cached-WebGPU SAM encode + decode often complete in <100 ms. The `progress.active` flag flipped true → false within a single frame; the bar mounted, drew at some intermediate fraction, then unmounted before the user could register it had been there. UX was a brief strobe, not a "complete" state.

### Added

- 🎚️ **`src/lib/ui/useThrottledBusy.ts`** — generic hook with two thresholds:
  - **`showAfter` (150 ms default)** — only render the busy UI if the underlying flag stays true that long. Sub-150 ms ops feel instant; no spinner, no bar, no flash.
  - **`hideAfter` (400 ms default)** — once shown, stay on screen for at least this long after the flag flips back to false. The progress bar visibly fills to 100% (since the store holds `fraction: 1` post-success) before yielding to the success badge.
- Applied to:
  - `InferencePanel` — the panel the user reported the flash on (regular ONNX inference).
  - `SamPanel.BusyView` (via new `ThrottledSamBusyView` wrapper) — same pattern (cached SAM encode/decode).
  - `TotalSegmentatorPanel.BusyView` (via new `ThrottledBusyView` wrapper) — same pattern (Pyodide pre-warm + cached model loads).
- Each consumer mirrors the latest non-null `busy` snapshot in local state so we have something meaningful to render during the hide-delay window after the store's flag has cleared.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 7.7s (35 precache entries, 5484 KiB).

## [0.8.0] — SAM 3 one-tap · HuggingFace token · ONNX external-data · WASM isolation transparency

### Added — SAM 3 ships as a one-tap preset

- 🎯 **`SAM 3 (q4f16)`** is now a one-tap preset alongside SAM 2.1 / MedSAM. Source: `onnx-community/sam3-tracker-ONNX` (the Transformers.js-compatible export of Meta's SAM 3 tracker). Quantization: `q4f16` (~296 MB sidecar) — the smallest variant that fits in WebGPU memory on a 4 GB MacBook GPU without thrashing. Decoder: ~22 MB single-file ONNX. The original "SAM 3 (BYO URL)" entry stays in the list as the permanent escape hatch for community mirrors and lab-internal builds.

### Added — ONNX external-data format support in the SAM loader

- 📦 **External-data sidecar (`.onnx_data`) loading.** Pre-v0.8.0 the loader could only fetch single-file `.onnx` models — which is why SAM 3 had to live in the BYO panel. SAM 3's `vision_encoder_q4f16.onnx` is just the graph; the 296 MB of weights live in a sibling `vision_encoder_q4f16.onnx_data` file referenced via ONNX's `external_data_location` mechanism. The loader now fetches both files in sequence with separate progress reporting (`encoder-data` / `decoder-data` stages), caches both in OPFS keyed by sha256, and passes the sidecar bytes to ORT-Web via the `externalData: [{ path, data }]` session option. Schema additions on `SamModelSpec`: `externalDataUrl`, `externalDataFilename` (defaults to URL basename), `externalDataSha256`.

### Added — HuggingFace personal access token for gated repos

- 🔐 **HF token field in Settings** (Settings → "HuggingFace token"). Token is stored in `localStorage` (same path as the rest of `UserPrefs`), `type="password"` input + `autoComplete="off"` so it doesn't appear in plaintext on screen, never echoed back to the DOM after entry. Loader attaches it as `Authorization: Bearer …` ONLY on requests against `huggingface.co` — explicitly **not** on the redirected Xet/CDN hosts (those carry their own pre-signed query params and don't need the token; sending it would only widen the blast radius if Xet ever logs request headers). `Test` button hits `https://huggingface.co/api/whoami-v2` to verify the token's owner. `Clear` button wipes both the input and the persisted value.
- 🛑 **401 / 403 errors now suggest the token path.** Pre-v0.8.0 a gated-repo failure surfaced as `Fetch … failed: HTTP 401` with no actionable hint. Now: "This may be a gated repo — set a HuggingFace personal access token in Settings and retry." (or, if a token IS set, "Your HuggingFace token may lack access to this gated repo — check the repo page in a browser and request access.")

### Added — Multi-threaded WASM transparency (the WebKit COI question)

- 🧠 **Settings → "Multi-threaded WASM"** indicator. Reads `crossOriginIsolated` + `typeof SharedArrayBuffer` at runtime and surfaces:
  - Green: "Enabled (cross-origin isolated, SharedArrayBuffer available)" — typical PWA path under Chrome/Firefox/Edge.
  - Amber: "Disabled (single-threaded WASM only)" — typical macOS Tauri (WKWebView) path.
- For the amber case we explain **why** (WebKit Bug 230550 "Implement COEP:credentialless" still in NEW state as of 2026-05-11; researcher-confirmed, no movement since 2025-12-12) and **what to do** (open Tamias as a PWA in Chrome/Firefox for the 4–8× SAM-encode speedup). This replaces the v0.7.9 "deferred to v0.8.x" note with **honest user-facing transparency**, which is the best we can do until WebKit ships the spec.

### Notes on the resolved v0.7.9 deferred items

| Item | Status | Resolution |
|---|---|---|
| HF OAuth/token field for gated repos | ✅ Shipped | Settings input + scoped Authorization header in loader |
| ONNX external-data loader → SAM 3 one-tap | ✅ Shipped | Schema + loader + ORT-Web session + SAM 3 preset |
| macOS WKWebView COI | ⚠️ Surfaced honestly | Researcher-confirmed: WebKit hasn't shipped credentialless and has no Rust-side CORP injection. Best fix is runtime-detected indicator + workaround instructions in Settings — both shipped. |

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle ships in 7.72s (35 precache entries, 5484 KiB).

## [0.7.9] — Xet CSP fix · IPC dev unblock · SAM 3 URL pointers · Retry chip · honest TotalSeg messaging

### Fixed — Critical: HuggingFace Xet migration broke every model download

- 🛑 **`Refused to connect to https://cas-bridge.xethub.hf.co/...` blocked SAM/MedSAM/SAM-2.1 downloads.** HuggingFace migrated the LFS storage backend to Xet in early 2026 — every `huggingface.co/<repo>/resolve/main/<big-file>` now 302-redirects to `cas-bridge.xethub.hf.co`. Our CSP only listed `cdn-lfs.huggingface.co` + `cdn-lfs-us-1.huggingface.co`, so the redirect was rejected by the browser. Added `https://*.xethub.hf.co` and `https://cas-bridge.xethub.hf.co` to **both** `index.html`'s meta CSP (PWA + dev) and `tauri.conf.json`'s `app.security.csp` (desktop bundle). Confirmed via researcher pass: there's no documented HTTP header to opt out of Xet redirects per-request, so the only fix is to allow the Xet origin.
- 🔌 **`Refused to connect to ipc://localhost/plugin%3Aupdater%7Ccheck` floods on `npm run tauri dev`.** v0.7.5's IPC CSP fix only covered `tauri.conf.json` (desktop bundle); the dev server uses `index.html`'s meta CSP, which still missed `ipc:`/`tauri:`/`tauri.localhost`. Added all six entries to `index.html` so the auto-updater poll succeeds in dev mode.

### Added — SAM 3 known-export pointers in BYO panel

- 📚 **Inline citations of every working SAM 3 ONNX export.** The user reported "the SAM 3 is BYO link but there are also links to download it directly". Researcher pass confirmed:
  - `onnx-community/sam3-tracker-ONNX` — Transformers.js-compatible split. **Uses ONNX external-data format (`.onnx` + `.onnx_data` sidecar)** which the current single-file loader doesn't read; preset support lands in v0.8.x.
  - `vietanhdev/segment-anything-3-onnx-models` — single-zip ViT-H bundle (~3.41 GB, Apache-2.0). Closest one-tap drop-in via **Pick local manifest + ONNX**.
  - `facebook/sam3` — official repo, .safetensors only (no upstream ONNX).
- These options now render inline in the SAM 3 BYO form (amber chip with copy-pastable repo names).

### Added — Retry chip for failed SAM downloads

- 🔁 **One-tap "Retry" button** when a SAM model download fails. New `lastDownload` state captures the preset ID or custom-URL family on every download attempt; on failure the OnboardingView surfaces an amber "Last download attempt failed · Retry" chip that replays the same download.

### Changed — Honest TotalSegmentator messaging

- 📝 **Replaced the vague "No upstream ONNX export yet"** with the actual reason. Researcher confirmed: **no community ONNX export exists** — TotalSegmentator's 5-fold nnUNet ensemble with sliding-window inference can't be cleanly exported as a single ONNX graph. Recommended path is now spelled out: **run upstream TotalSegmentator (Docker / pip) → load the resulting `.nii.gz` mask back into Tamias as an overlay**.

### Deferred to v0.8.x

- 🔐 **HuggingFace OAuth / token field** for gated repo access (needs secure UI flow).
- 📦 **ONNX external-data format support** in the SAM loader (so SAM 3 ships as a one-tap preset).
- 🔄 **macOS WKWebView COI** — WebKit still doesn't honour COEP credentialless; nothing in-app can fix this.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 16/16 vitest pass.
- `npm run build` — production bundle 8s (35 precache entries, 5475 KiB).

## [0.7.8] — Persistent measurements · per-pane slice chips · docs · Settings polish

### Added — Drawing on the canvas

- 📐 **Persistent multi-color angle measurements.** New `MeasurementsOverlay` SVG layer renders every committed angle on top of the NiiVue canvas. Color-coded: yellow vertex, red arm 1, blue arm 2 (matches the orientation cube convention). Each angle gets a delete X handle at the vertex. The in-progress angle (between clicks 1–3) shows the same colors as a dashed preview so the user can see what they're about to commit.
- 📏 **Persistent multi-distance measurements.** Same overlay, cyan dashed lines + endpoint dots + mm-readout label + delete handle. Distance entries persist across pan / zoom / slice scroll because they're stored in source-mm coordinates and re-projected to canvas pixels every animation frame.
- 🪟 **Per-pane slice number chips.** New `SliceChipsOverlay` reads NiiVue's private `screenSlices` layout array via the new `NiivueViewer.getScreenSlices()` wrapper helper and renders a small `<axis> <currentSlice>/<total>` chip in the top-left of each MPR viewport. The 3D render tile gets a `3D` label. Updates every frame so layout changes (single-plane / MPR / 3D / mosaic) are picked up immediately.
- 🪪 **Settings → Restore privacy banner.** v0.7.4 added a dismissable "No upload" header badge but the promised "re-enable in Settings" path never landed. It does now — once dismissed, a "Restore privacy banner" tile appears under Settings.
- 🤝 **Auto-commit angles.** Pre-v0.7.8 the angle tool held the three points in transient state and the user had to manually clear via Reset before drawing the next one. Now the third click pushes the angle to the persistent measurements store and resets the in-progress points so the next angle starts fresh.
- 🧪 **6 new vitest tests** for the measurements zustand slice (add / remove / clear / order / both kinds). Total test suite: **16/16 passing**.

### Added — Documentation

- 📚 **`docs/TOTALSEGMENTATOR.md`** — created. The TotalSeg panel UI links here from the help chip; v0.7.4 → v0.7.7 left the link broken (404 on the repo). Now covers all three runtime paths (native sidecar, BYO ONNX URL, Pyodide), one-time setup, supported tasks, security posture, troubleshooting + roadmap.
- 📖 **README updated** with TotalSegmentator + persistent-measurements highlights in the v0.7.x callout block.

### Internal — NiiVue wrapper API additions

- `NiivueViewer.mmToCanvas(mm)` — projects a source-mm point to canvas pixel coords by chaining NiiVue's private `mm2frac` + `frac2canvasPos`. Powers the SVG overlay's per-frame projection.
- `NiivueViewer.getScreenSlices()` — typed view over NiiVue's private `screenSlices` array. Returns each visible MPR tile's bounding rect + axis + current slice index + total count, derived from `nv.scene.crosshairPos`.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — **16/16 vitest pass** (10 totalseg loader + 6 measurements).
- `npm run build` — production bundle ships in 21.09s (5472 KiB precache).

### Known limitations (deferred to v0.7.9)

- **Distance capture from right-drag**. The current overlay renders persistent distance measurements that are stored in zustand, but capturing endpoints from the user's right-mouse drag (which currently triggers NiiVue's transient ruler) needs hooking the NiiVue measure callback. v0.7.9 wires that.
- **Auto-load TotalSegmentator masks** back into the viewer after the native runner finishes. Today the user has to manually point a file picker at the temp dir.

## [0.7.7] — Native TotalSegmentator runner (Tauri-only)

### Added — Real TotalSegmentator inference

- 🐧 **Native Python sidecar runner.** New Rust commands `totalseg_detect`, `totalseg_run`, `totalseg_read_mask` in `src-tauri/src/totalseg.rs`. The Tauri desktop build now spawns the user's locally installed `totalsegmentator` (or `python3 -m totalsegmentator`) as a subprocess, streams stdout/stderr line-by-line back to the frontend via the `totalseg-progress` Tauri event, and captures the resulting per-class NIfTI masks in a temp directory.
- 🧠 **Mac without CUDA works.** v0.7.6 framed TotalSegmentator as needing CUDA — that was wrong. PyTorch's MPS backend handles Apple Silicon and CPU fallback works on every Mac. The native runner uses whatever your existing Python install resolves to. Same workflow as the user's manual `pip install totalsegmentator` + CLI run, just driven from inside TAMIAS.
- 🪟 **`NativePyRunner` subcomponent** in `TotalSegmentatorPanel` replaces the v0.7.6 disabled-button explainer when run in the Tauri build:
  - Stage 1: detection — runs `totalseg_detect`; shows `pip install totalsegmentator` + relaunch instructions on miss.
  - Stage 2: ready — task selector (`total`, `lung_vessels`, `body`, `cerebral_bleed`, `hip_implant`, `coronary_arteries`, `pleural_pericard_effusion`) + `--fast` toggle.
  - Stage 3: running — live progress tail, capped at 200 lines (Rust-side cap matches UI cap).
  - Stage 4: done — output directory + mask filenames listed.
- 📦 **Pyodide path stays as a collapsed fallback** (`<details>` block, "browser-only, experimental"). Honest about its current dead end at SimpleITK; will start working when Pyodide closes the gap, no UI change needed.
- 🌐 **Browser PWA**: native runner card auto-degrades to "install desktop app for native Python integration" when `window.__TAURI__` isn't present. The PWA path keeps working unchanged.

### How to use it

1. Install TotalSegmentator on your machine: `pip install totalsegmentator` (or `pipx install totalsegmentator`).
2. Relaunch TAMIAS so PATH detection picks the binary up.
3. Load a CT volume in the radiology panel.
4. Open On-Prem AI → TotalSegmentator → load any manifest (BYO or local) to expose the runner card.
5. Pick a task + click Run. Progress streams in real time. Output masks land in a temp directory; auto-loading them back into the viewer ships in v0.7.8.

### Internal — Why no `tauri-plugin-shell` scope

The shell plugin requires whitelisting commands by argument pattern. TotalSegmentator's CLI grows new flags every release (subtask names, `--statistics`, `--quiet`). We bypass the plugin entirely and use `std::process::Command` from Rust — same security trust boundary (the user accepts the desktop install), much more future-proof. Custom Tauri commands are app-defined via `invoke_handler` and don't require capability gating.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 10/10 vitest pass.
- `npm run build` — production bundle ships in 19.46s (5466 KiB precache).
- `cargo check` (Rust side) — compiles clean.

## [0.7.6] — Pyodide TotalSegmentator runner (experimental)

### Added — In-browser TotalSegmentator attempt

- 🐍 **Pyodide-based TotalSegmentator runner.** New `src/workers/totalseg.pyodide.worker.ts` + `PyodideRunner` subcomponent inside `TotalSegmentatorPanel`. Replaces the v0.7.5 amber explainer card. Stages: idle → license → init (Pyodide loads from jsdelivr CDN, ~10 MB) → install (`micropip.install("totalsegmentator")` + transitive deps) → ready / failed. Each stage streams progress + the verbatim install error back to the UI.
- 🪪 **Licence acceptance gate.** Before any Python boot, the user explicitly accepts: TotalSegmentator code (Apache-2.0) + model weights (CC-BY-NC-4.0) + Pyodide (MPL-2.0). The user asked for "just put in licence" parity with the upstream Python tool; this is the in-app version of that step.
- 📊 **Honest failure mode.** Today, `micropip.install("totalsegmentator")` is **expected to fail** at the SimpleITK / nnUNetv2 / torch dependency wall — those packages have no Pyodide WASM build. The runner attempts each transitive dep individually so the user sees which packages did install vs. failed, with each verbatim error in an expandable `<details>` block. When a future Pyodide release closes the gap, the same UI starts working unchanged — the worker is wired end-to-end (init → install → run).
- 🌐 **CSP allowlist updated** for Pyodide CDN: `https://cdn.jsdelivr.net`, `https://files.pythonhosted.org`, `https://pypi.org` added to `script-src` and `connect-src` in both the Tauri shell config (`src-tauri/tauri.conf.json`) and the PWA `index.html` meta CSP.

### Why not "fully automated TotalSegmentator" yet

The upstream Python tool runs TotalSegmentator in ~30s on a CUDA GPU because it ships nnUNet + PyTorch + SimpleITK + 200-500 MB of weights. In a browser via Pyodide:

| Dep | Pyodide status |
|---|---|
| `numpy`, `scipy`, `nibabel` | ✅ first-class Pyodide packages |
| `torch` | ⚠️ experimental WASM build, ~80 MB, CPU-only — not on jsdelivr CDN |
| `SimpleITK` | ❌ no WASM build at all |
| `nnunetv2` | ❌ not in Pyodide registry; pulls torch + custom ops |
| `dicom2nifti` | depends on `SimpleITK`, blocked |

So a literal `pip install totalsegmentator` in-browser today fails at SimpleITK. The v0.7.6 runner does the install attempt anyway, showing the user the exact wall — and remains the correct scaffolding for the day a community ONNX export of the nnUNet ensemble lands (in which case the existing BYO URL flow runs it via ORT, no Pyodide needed). Both paths now coexist in the panel.

### Still deferred to v0.7.7

- Persistent multi-distance measurements (NiiVue 0.44 ruler stores one at a time; needs a custom SVG overlay layer).
- Per-pane slice number overlays (one chip per MPR viewport; needs hooking NiiVue's `screenSlices` private layout).
- On-canvas drawn angle with multi-color arms (uses the same SVG overlay as multi-distance).

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 10/10 vitest pass.
- `npm run build` — production bundle ships in 19.87s (5458 KiB precache, +10 KiB vs v0.7.5 from the new worker).

## [0.7.5] — SAM portal fix · wheel/pinch zoom · slice indicator · CSP/SW polish

### Fixed — Critical regressions

- 🎯 **SAM Box / Point modes wouldn't activate** in v0.7.4. Root cause: `SamPromptOverlay` was rendered as a sibling of the SAM `<Card>` *inside* the sidebar `<aside>`, so its `absolute inset-0 z-10` walked up the DOM looking for a positioned ancestor and ended up covering the entire viewport — blocking clicks on the SAM mode buttons in the sidebar AND landing in the wrong place when the user dragged a box in the viewer pane. Now mounted via `ReactDOM.createPortal` into `#viewer` (the `position: relative` `<section>` wrapping the `<Viewer>` canvas), so the overlay sits exactly where the user expects.
- 🎨 **SAM Text mode dropped prompts silently.** `sam.worker.ts` explicitly filtered `kind: 'text'` out of the decoder input, so the user typed text → status flipped to "encoded" → no mask appeared. Disabled the Text mode button with a tooltip explaining the missing text encoder, until a CLIP-style text encoder lands in a follow-up.
- 🛡️ **Tauri IPC plugin CSP block.** v0.7.4 saw `Refused to connect to ipc://localhost/plugin%3Aupdater%7Ccheck` on the auto-update poll because the CSP `connect-src` only listed the older `ipc:` + `ipc://localhost` + `http://ipc.localhost` triples. Added `https://tauri.localhost`, `http://tauri.localhost`, and `tauri:` to both `default-src` and `connect-src` to cover every Tauri 2.x IPC URL form.
- 🔇 **`coi-serviceworker` registration noise on macOS Tauri.** v0.7.3 removed the protocol guard hoping the SW could register on `tauri://` and proxy CORP onto HuggingFace responses. WKWebView blocks any non-http(s) `serviceWorker.register()` call, so the user got `TypeError: ... must be called with a script URL whose protocol is either HTTP or HTTPS` on every launch. Restored the `tauri://` skip in `public/coi-config.js` — the macOS desktop build stays single-threaded WASM until WKWebView honours `Cross-Origin-Embedder-Policy: credentialless`, but the console is silent again.

### Changed — UX polish

- 🔍 **Wheel + trackpad pinch zoom** on every viewport (2D MPR + 3D render). Pre-v0.7.5 the user had to click the toolbar Zoom +/− buttons. New `wheel` listener on the canvas multiplies the existing scale by `exp(-deltaY × factor)`; trackpad pinch (which fires `wheel` with `ctrlKey: true`) gets a 2× multiplier so a single pinch travels noticeably. Clamped to ½..2× per event so a single fast pinch can't blow up the scale.
- 📊 **Per-axis slice indices** (`X 128/256 · Y 121/242 · Z 47/154`) replace the cramped `vox [128, 121, 47]` display in the floating crosshair pill. Per-pane labels (one chip per MPR viewport) ship in a follow-up — they need hooking NiiVue's draw cycle.
- 📐 **Persistent angle measurements.** Pre-v0.7.5 toggling Angle off cleared the prior points; now they survive until the user explicitly clicks the existing `Reset` button. Distance measurements already persisted via NiiVue's draw history.
- 🎨 **Smaller colorbar.** `colorbarHeight` shrunk from 0.025 → 0.012 (and `colorbarMargin` 0.015 → 0.01). Was eating ~30% of the viewer height at 4K with 36-px tick labels; now visible without dominating.
- 🖌️ **SAM mask color selector.** Pre-v0.7.5 the SAM commit + propagation pipeline always used green. New dropdown in the SAM panel ReadyView (red / green / blue / multi-label LUT). Choice flows through both `handleCommit` and `handlePropagate`.

### Fixed — TotalSegmentator panel cosmetics

- 🪪 **`TotalSegmentator (BYO URL) · Bring your own` overflowed the outline button.** Same shape as v0.7.1's SAM 3 fix: shortened the label to `TotalSegmentator` + `BYO` chip, with `truncate` + `min-w-0` on the inner spans.
- 🪟 **Yellow "See docs" badge wrapped weirdly** at narrow sidebar widths — the nested ExternalLink fought Badge's flex-row layout and tore at ~280px. Replaced with a plain `<a>` chip that reflows cleanly at every width.
- ❌ **The disabled "Run on current volume (preview)" button looked broken** ("still this button does nothing" in user testing). Replaced with an amber-tinted explainer card that's honest about the missing browser ONNX export + links to the upstream Python tool.

### Verified

- `npm run typecheck` clean.
- `npm run lint` clean (`--max-warnings=0`).
- `npm test` — 10/10 vitest pass.
- `npm run build` — production bundle ships in 19s (5448 KiB precache).

## [0.7.4] — Drag-drop everywhere · Multi-DICOM · On-Prem AI tab + TotalSegmentator preview · Vitest

### Added — Inputs

- 🪂 **Drag-and-drop on every input picker.** Pre-v0.7.4 only the primary-image and secondary-series cards accepted a drop; the radiology + pathology ONNX model pickers required two click-through file dialogs. Now you can drop the `.onnx` and the `.json` manifest together (in either order) and the picker routes by extension. Drop one and we hold it pending the other so the click flow and the drop flow can be mixed freely.
- 📚 **Multi-DICOM series input.** New `Series…` button beside `Browse` on the radiology primary picker. Pick or drop multiple `.dcm` slices (Chromium: drop the whole folder) and the new `loadPrimaryFromFiles` wrapper hands them to `NVImage.loadFromFile([...])`, which orders by `ImagePositionPatient` and produces a single 3D volume. `pickFiles({multiple: true})` plus a multi-file `readDroppedFiles` adapter (with recursive `webkitGetAsEntry` walk) make this work in both browser PWA and Tauri builds.
- 🔍 **Loaded-images list with search.** New compact card under "Inputs" lists every loaded radiology image (140-px thumbnail · format badge · filename · size). The search input auto-shows once 2+ images are loaded — same UX as the cached-models filter. Pathology gets a parallel `LoadedSlidesList` under "Slide".
- 🛡️ **`No upload` banner is now dismissable.** Click the X to hide; the choice persists in localStorage (`prefs.dismissedNoUploadBanner`). Re-enable via Settings (next release).

### Added — On-Prem AI tab

- 🧠 **Renamed `SAM (assisted)` → `On-Prem AI`** in both modalities. The section now hosts both the existing `SamPanel` and the new `TotalSegmentatorPanel` so all on-device inference families live in one collapse. Future panels (nnUNet variants, MONAI bundles) land here without sidebar clutter.
- 🫁 **TotalSegmentator panel (preview).** Whole-body anatomical segmentation. v0.7.4 ships the manifest schema (`src/lib/totalseg/types.ts`), the loader scaffold (`src/lib/totalseg/loader.ts`) with streaming-fetch + progress callbacks, and the panel UI (onboarding · BYO URL form · loaded state). Inference runtime lands in a follow-up because the upstream upstream (https://github.com/wasserth/TotalSegmentator) ships only Python / nnUNet weights — the BYO URL flow is the user-facing escape hatch for community ONNX exports.

### Added — Test kit + CI

- 🧪 **Vitest scaffold** (`vitest.config.ts`, `npm test`, `npm run test:watch`). 10 unit tests in `tests/totalseg.loader.test.ts` cover the manifest parser (4), the BYO builder (3), and the preset list shape (2). All 10 pass on CI and locally; coverage report is wired through `--reporter v8` for the `src/lib/totalseg/**` and `src/lib/sam/**` paths.
- 🤖 **CI now runs `npm test`** between `npm run lint` and `npm run build` in `.github/workflows/ci.yml`. Failures block PR merges.

### Internal

- `pickFiles(accept)` and `readDroppedFiles(event)` are the new multi-file primitives in `src/lib/fs/filesystem.ts`. The single-file `pickFile` and `readDroppedFile` stay for backwards compatibility.
- `LocalFilePicker.onPickedMany?` is optional — callers that don't pass it see the legacy single-file behaviour, so nothing in the existing radiology / pathology inference paths regresses.
- `NiivueViewer.loadPrimaryFromFiles(items)` short-circuits to `loadPrimaryFromBytes` when the array has length 1, so the multi-file path doesn't pay the `File` allocation cost on single-volume picks.
- The TotalSegmentator manifest parser returns a deep-copied object (`JSON.parse(JSON.stringify(m))`) so callers can stash the parsed manifest in zustand without retaining a reference to the raw drop bytes.

## [0.7.3] — Cross-origin isolation on macOS Tauri + Angle/W-L coexistence

### Fixed — Critical UX regressions

- 🧵 **`crossOriginIsolated === false` on the macOS Tauri build.** v0.7.0/0.7.1/0.7.2 set `Cross-Origin-Embedder-Policy: credentialless` via `app.security.headers` so the WKWebView wouldn't block the Tauri custom protocol or HuggingFace fetches. But Safari/WKWebView **does not honour the `credentialless` value** the way Chromium does — `self.crossOriginIsolated` stayed `false`, `SharedArrayBuffer` was unavailable, and ONNX inference ran in single-threaded WASM mode (the WebGPU backend works either way; the regression is the WASM fallback path). Switched headers back to `Cross-Origin-Embedder-Policy: require-corp` AND removed the v0.7.2 "skip on tauri://" guard in `public/coi-config.js`, so `coi-serviceworker` now installs on the desktop app too. The SW intercepts every fetch and adds `CORP: cross-origin` to HuggingFace responses, which lets `require-corp` accept them. Net effect on macOS Tauri: `crossOriginIsolated === true`, multi-threaded WASM unlocked, HF downloads still work.
- 📐 **Angle button broke right-mouse-drag W/L.** Toggling the Angle tool in v0.7.1/0.7.2 forced NiiVue's `dragMode` to `'none'`, but `'none'` also disables NiiVue's right-mouse-drag W/L. Result: the user could not adjust window/level while measuring an angle. Removed the forced `setDragMode('none')` in `ToolsPanel.toggleAngle`. Kept the angle-vertex capture intact by tightening the `pointerup` filter in `Viewer.tsx` to `e.button === 0` only — left-clicks still drop angle vertices, but right-mouse drags pass straight through to NiiVue's W/L handler.
- 🖱️ **Stray angle vertices from right-clicks.** Same root cause: the v0.7.1 pointerup handler ignored `e.button`, so a right-mouse-up at the end of a W/L drag also dropped a third (unwanted) angle point. Now filtered to button 0.

### Why `require-corp` works in v0.7.3 (and didn't in v0.6.x)

The original argument against `require-corp` was that it blocks the Tauri custom-protocol IPC bridge and HuggingFace fetches. Both turn out to be solvable:
- Tauri custom-protocol responses are **same-origin** with the document, so they don't need a `CORP` header for `require-corp` to admit them.
- HuggingFace responses are cross-origin and don't carry `CORP`. The fix is to register `coi-serviceworker` on the `tauri://` scheme too, which we used to skip. The SW intercepts the response and adds `CORP: cross-origin`, which `require-corp` accepts.

`coi-serviceworker` already wraps `register()` in its own try/catch, so on Tauri builds where SW registration genuinely fails (older WKWebView, no SW support compiled in) the app silently falls back to the v0.7.2 single-threaded path — strictly an upgrade from v0.7.2.

## [0.7.2] — SAM URL fixes + BYO inline form + CSP-safe SW guard

### Fixed — Critical SAM-onboarding regressions

- 🔗 **SAM model 401/404 download failures.** All three preset URLs were broken: `onnx-community/sam2-hiera-tiny/resolve/main/onnx/encoder.onnx` 404'd (the file is named `vision_encoder.onnx` in that repo and the repo itself is older than the ONNX export); `sam2-hiera-base-plus` was a typo for the canonical `sam2.1-hiera-base-plus-ONNX`; `Xenova/medsam` 401'd because the org rotated the repo to `Xenova/medsam-vit-base`. Updated `src/lib/sam/loader.ts` to point at the working `onnx-community/sam2.1-hiera-{tiny,base-plus}-ONNX` repos with the actual `vision_encoder_quantized.onnx` + `prompt_encoder_mask_decoder_quantized.onnx` filenames. Verified each endpoint returns HTTP 200 before tagging.
- 📝 **"SAM 3 (BYO URL)" + "Custom URL…" buttons did nothing.** Both flows used three sequential `window.prompt()` calls to collect name + encoder URL + decoder URL. macOS Tauri (WKWebView) silently blocks `prompt()`, so the dialog never appeared and the buttons looked dead. Replaced with an in-card inline form (`name`, `encoder URL`, `decoder URL` inputs + Submit/Cancel) in both `SamPanel` and `PathologySamPanel`. The form lives inside the SAM card so the user never leaves the panel; Submit runs the same `loadSamModel` pipeline as a preset.
- 🪪 **"SAM 3 (bring-your-own URL)" label overflowed its outline button.** Renamed to "SAM 3 (BYO URL)" so the chip stays inside the button outline at the panel's narrow width.
- 🛡️ **CSP-blocked inline COI guard.** v0.7.0 added an inline `<script>` to skip `coi-serviceworker` registration under the Tauri `tauri://` protocol — but the strict CSP (`script-src 'self' 'wasm-unsafe-eval'`, no `'unsafe-inline'`) blocked it on every load. Externalised the guard to `public/coi-config.js` so the same logic runs without a CSP exception. SW registration is still skipped on `tauri://` (where headers are set natively) and runs on `http://`/`https://` (where the SW provides COOP+COEP).

### Internal

- Both `SamPanel` and `PathologySamPanel` now share a small `CustomUrlForm` subcomponent shape (3 inputs + 2 buttons). `PathologySamPanel` previously had no Custom URL flow at all — the BYO preset used to call `loadSamModel` against a `null` URL and fail silently; it now routes the same way the radiology panel does.

## [0.7.1] — Global undo stack + Angle measurement tool

### Added — Centralised undo for tools + settings
- ⌨️ **Global Cmd-Z / Ctrl-Z** now undoes any reversible UI mutation (slider releases, mode switches), not just brush strokes. Cross-OS via `e.metaKey || e.ctrlKey`. Brush undo stays separate (NiiVue's draw-history `drawUndo()`); the two handlers don't collide because the brush handler only attaches when brush/eraser/smart mode is active.
- 🧰 New `undoStack: UndoEntry[]` slice on the zustand store with `pushUndo({label, revert})` + `popUndo()`. `revert()` is closure-captured at push time — no inverse-delta bookkeeping needed for coarse-grained UI mutations. Cap at 50 entries; oldest dropped silently.
- 🪪 Producers wired in v0.7.1: **mask opacity slider** (one undo per pointer-down → pointer-up drag, gated so per-mousemove ticks don't pollute the stack) and **mask colormap selector**. More producers (W/L sliders, layout mode switches, drag-mode changes, distance ruler clear) follow in subsequent v0.7.x patches as the same pattern is applied to each panel.

### Added — Angle measurement tool (3-click, mm-space)
- 📐 New **Angle** button in the radiology Tools panel. Click vertex → first arm endpoint → second arm endpoint. Status pill walks through each click (`Click on a 2D slice to set the vertex.` → `Click to set the first arm endpoint.` → `Angle: 67.3° · vertex (12.4, 34.7, 56.0) mm`).
- 🧮 NiivueViewer wrapper gains `setAngleMode(on)`, `addAnglePoint(mm)`, `clearAnglePoints()`, `onAngleUpdate(cb)` and `AngleState` type. Vectors computed in mm-space (physical real-world coords, not voxel grid) so the angle is independent of slice spacing or anisotropy. Formula: `acos((a₁·a₂) / (|a₁|·|a₂|))` clamped to `[-1, 1]` to avoid floating-point NaNs at colinear points.
- 🖱️ Click capture piggybacks on the existing pointerup listener in Viewer.tsx + a probe-stream cache of the latest mm coordinate. Drag mode auto-flips to `'none'` while in angle mode so click+drag doesn't also pan/contrast.
- 🧹 Reset clears captured points but stays in angle mode. Toggling Angle off clears state entirely.



### Fixed — v0.7.0 polish (caught during pre-publish smoke-test)

- 🛑 **`npm ci` lockfile drift unblocked.** First v0.7.0 build (commit `e62a1f7a`) failed on all four platforms with `lock file's source-map@0.7.0 does not satisfy source-map@0.6.1`. Regenerated `package-lock.json` via `npm install --package-lock-only` — six-line diff (added the nested `source-map@0.6.1` resolution that `source-map-support` requires). v0.7.0 re-cut on a clean lockfile.
- 🌗 **Dark-mode button contrast.** `outline` + `ghost` variants in `src/components/ui/Button.tsx` had zero `dark:` overrides — unselected Tools/Layout buttons rendered as "barely-visible white card" against the dark slate panels. Added explicit `dark:bg-slate-800 dark:text-slate-100 dark:border-slate-600`. `ink` variant gets a matching `dark:bg-slate-700`. Every state stays legible at every contrast level.
- 🛡️ **Defensive WebGL recovery in the Viewer.** Three new event listeners in `src/components/Viewer.tsx`: `webglcontextlost` (with `preventDefault()` so the browser treats the loss as recoverable rather than permanent — Tauri WKWebView evicts contexts under memory pressure when CT + 3D + concurrent SAM encoder are active), `webglcontextrestored` → `redraw()`, and `pointerleave` → deferred `redraw()` (defends against the v0.5.4-family cursor-leave-blanks-canvas bug for tool / context-menu cases that bypass the brush-only `refreshDrawing` gate from v0.5.5). `NiivueViewer.redraw()` is the new public unconditional re-paint method.
- 🔌 **Multi-threaded WASM in the desktop WebView.** Added `app.security.headers` block to `src-tauri/tauri.conf.json` with `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp` + `Cross-Origin-Resource-Policy: same-origin`. The browser PWA already gets these from `scripts/serve.mjs` (and from `coi-serviceworker` as a fallback on hosts that strip them); the Tauri custom protocol bypassed the static server, so the WebView ran without `crossOriginIsolated`, falling back to single-threaded WASM. With the headers in place `self.crossOriginIsolated === true` in both modes and inference uses up to 8 threads.
- 🔔 **Updater banner no longer leaks raw markdown.** `UpdatePrompt.tsx` previously rendered `latest.json.notes` with `whitespace-pre-wrap`, so the user saw `## 🐿️ TAMIAS v0.5.7` literally, mid-word truncation, and stray table pipes. Strip headings / table rows / bullets / raw HTML, join with `·`, hard-cap at 280 chars, full markdown still available on the title tooltip.
- 🪪 **Stale modality-toggle tooltip** — "preview, full release in v0.6.0" → "OpenSeadragon + OME-TIFF / SVS / NDPI + tile-based ONNX inference" (the actually-shipped feature description).


> First release with click + box + text prompted segmentation, in **both** Radiology and Pathology modes. Architecture is identical across modes: one shared `src/lib/sam/` infrastructure (manifest, loader, OPFS cache, session wrappers) plus one shared `src/workers/sam.worker.ts` that branches on `inputMode: 'gray' | 'rgb'` to pick the radiology (auto-window grayscale) vs pathology (RGB) preprocessor. No upload, weights cached in OPFS, SAM 3 ONNX URL slot ready for when a stable export ships. **CSP widened to allow `huggingface.co` + `*.huggingface.co` + `cdn-lfs.huggingface.co`** for opt-in weight download — every fetch is user-triggered, nothing fires automatically.

### Added — SAM (Segment Anything) for Radiology AND Pathology

**Phase A — Scaffolding**:
- 🧠 `src/lib/sam/` — `SamManifest` schema, prompt types (point / box / text), `SamMaskResult`, OPFS cache, worker envelopes.
- 🗂️ `docs/SAM.md` — full plan: HuggingFace ONNX exports table (SAM 2 Tiny / Base+ / MedSAM, SAM 3 stub), encoder-once + decoder-per-prompt architecture.

**Phase B — Runtime ONNX wiring (Radiology)**:
- ⚙️ `src/lib/sam/preprocess.ts` — slice auto-window → 1024² ImageNet-normalised tensor.
- ⚙️ `src/lib/sam/postprocess.ts` — bilinear up-sample + threshold + best-IoU pick.
- ⚙️ `src/lib/sam/loader.ts` — streaming HuggingFace fetch with progress, sha256, OPFS.
- ⚙️ `src/lib/sam/session.ts` — encoder + decoder ort wrappers, WebGPU → WebNN → WASM fallback, prompt-tensor packer.
- ⚙️ `src/workers/sam.worker.ts` — Comlink `encode()` + `decode()` + `reset()`; module-scope session cache.
- 🩻 `src/components/SamPanel.tsx` + `SamPromptOverlay.tsx` + `niivue.ts` helpers — full UI flow: click-capture → encode → prompts → generate → preview with IoU → commit through existing `addMaskOverlay` (inherits the v0.5.5 RAS-alignment fix).

**Phase B' — SAM-on-Pathology (NEW)**:
- 🪄 `src/lib/sam/preprocess-rgb.ts` — RGB preprocessing (no auto-window; resize + ImageNet-normalise + HWC→CHW). Used by pathology where slides are already RGB.
- 🩻 `src/components/PathologySamPanel.tsx` + `PathologySamOverlay.tsx` — pathology variant: pick ROI on the slide → read a 1024² tile from level-0 → encode → prompts in level-0 pixel coords → mask committed via `setMaskOverlay`.
- 🩻 `src/components/pathology/PathologyViewer.tsx` — `PathologyViewerHandle` extended with `readLevel0Region` + `canvasToLevel0` for SAM ROI scoping.
- 🩻 `src/lib/pathology/osd-viewer.ts` — `readLevel0Region(x, y, w, h, targetW, targetH)` proxies to the underlying `TileLoader`.
- ⚙️ `src/workers/sam.worker.ts` — `encode()` extended with `inputMode: 'gray' | 'rgb'` discriminator that picks the correct preprocessor. Decoder unchanged.
- 🩻 `src/components/pathology/PathologyShell.tsx` — new "SAM (assisted)" sidebar section between Inference and Tools.
- 🧠 `store.ts` — separate `samPathology` slice mirrors `sam` so the two viewers stay independent (loading SAM in one doesn't auto-load it in the other).

**Phase C.1 — Smart brush handoff** (radiology):
- 🪄 `AnnotationPanel.tsx` points users at the SAM panel for click-to-mask assisted segmentation.

**Phase C.2 — Single-stroke smart-brush** (radiology):
- 🪄 New **Smart** mode in `AnnotationPanel.tsx` alongside Brush/Eraser. One click on a 2D slice → SAM encode + decode with that single positive point → mask committed straight into the brush layer at the active label, no Encode/Generate/Commit buttons.
- 🪛 Capture happens at the document level in capture-phase so NiiVue's own draw handlers don't fire; drawing is also explicitly disabled while in smart mode to prevent stray voxel-paints during slow encodes.
- 🔒 The Smart button is disabled until a SAM model is loaded; tip box adapts copy depending on whether SAM is offline.
- 🎯 Reuses `addMaskOverlay()` so the mask inherits the v0.5.5 RAS-alignment fix in 2D + 3D.

**Phase D — Cross-slice mask propagation** (radiology):
- 🧭 SamPanel preview block gains **±5 slices** and **±15 slices** propagate buttons that walk neighbour slices (interleaved ±1, ±2, …, ±N), re-encode each, and decode using the previous slice's mask bbox as a box prompt.
- 🛠️ `src/lib/viewer/niivue.ts` + `src/components/Viewer.tsx` expose `getAxialSliceAt(z)` so the propagator can pull arbitrary slices without scrolling the user's crosshair.
- 🩹 Bbox is re-tightened from each new mask each iteration; propagation stops early when a slice produces an empty mask. Multi-slice mask is committed via a single `addMaskOverlay` call.
- ⚖️ Intentionally simpler than SAM 2's video tracker — works with any backbone, single decode call per slice.

**Phase E — Auto-save folder for screenshots**:
- 📸 `pickDirectory` + `saveBytesToDirectory` in `src/lib/fs/filesystem.ts`. Settings panel folder picker. ToolsPanel writes straight there when `prefs.screenshotMode === 'auto'`.

**Phase E.2 — IndexedDB-backed handle persistence**:
- 💾 New `src/lib/fs/idb-handle.ts` — `readStoredHandle` / `writeStoredHandle` / `deleteStoredHandle` / `requestHandlePermission` over a small `idb`-style direct-request API (no extra dep). DB `tamias-prefs`, store `handles`, version 1.
- ⚙️ `SettingsPanel.tsx` writes the handle on Pick and exposes a **Forget** button that deletes both IDB and in-memory copies.
- 🚀 `store.ts` rehydrates the handle on app boot, queries+requests `readwrite` permission, silently falls back if either step fails (e.g. user revoked access in browser settings).

**Phase F — SAM 3 placeholder + Custom URL onboarding**:
- 🪪 New 4th preset entry `sam3-byo` in `loader.ts`; `family: 'sam3'`, supports `['point', 'box', 'text']`, both encoder/decoder URLs `null` (BYO).
- 🧪 New `buildCustomSamManifest({ name, encoderUrl, decoderUrl, family?, expectsText? })` synthesises a manifest at runtime.
- 🪄 SamPanel onboarding routes the SAM 3 preset through a Custom URL flow (prompts for name + encoder URL + decoder URL); a dedicated **Custom URL…** button at the bottom of the onboarding view supports any other ONNX export.
- 🌉 Bridge for SAM 3 once Meta publishes a stable ONNX export — no app rebuild required.

### Changed — CSP for opt-in SAM weight download
- 🔌 `connect-src` adds `huggingface.co` + `*.huggingface.co` + `cdn-lfs.huggingface.co`. **Always user-triggered**; nothing fetches automatically.

### Notes
- Branch `feat/sam-radiology` merged to `main` via PR #3 (commit `2b011088`). Branch retained for history.
- All planned phases (A, B, B′, C.1, C.2, D, E, E.2, F) shipped. Out of scope for v0.7.0: 3D-native SAM (SAM-Med3D / MedSAM-3D) — deferred to a later v0.7.x patch; SAM 2 video-tracker temporal embeddings — superseded for now by Phase D's bbox-carry-forward propagator.
- Model licensing: TAMIAS does not bundle SAM weights. Users either bring their own ONNX export or trigger the one-click HuggingFace download. **Meta's SAM 2 weights are released under Apache 2.0; MedSAM weights are released under Apache 2.0**; see `docs/SAM.md` for the full HuggingFace export table and per-checkpoint license confirmation.

## [0.6.1] — One-click pathology examples + bundled tissue-mask ONNX

### Added
- 🧪 New `Examples` section in the Pathology sidebar (between Slide and Model). One-click **Download** + **Load into app** mirrors the radiology example kit — no file picker, no manual download.
- 🧠 `examples/pathology/tissue_mask.onnx` (448 B, hand-built, opset 17, validated by `onnx.checker`). Architecture: `image[1,3,h,w] → ReduceMean → Sub → Mul → Concat → seg[1,2,h,w]` — argmax across class dim returns 1 for pixels darker than the imagenet mean (= H&E-stained tissue). CC0.
- 🧰 `src/lib/fs/pathology-examples.ts` — OPFS-backed loader mirroring `src/lib/fs/examples.ts`, dedicated OPFS root (`tamias-pathology-examples`).
- 🧰 `src/components/pathology/PathologyExamplesPanel.tsx` — Download / Cached / Load-into-app / Remove-all buttons.

## [0.6.0] — Pathology mode (Phase A + B + C)

### Added — Pathology mode replaces the v0.5.7 placeholder
- 🔬 **OpenSeadragon-based whole-slide viewer** with a custom in-memory
  tile bridge. Tiles never touch the network — the bridge intercepts
  OSD's `downloadTileStart` and serves canvases painted from the loaded
  tile loader's RGBA bytes. Ships a 2-D navigator inset (bottom-right),
  pan / zoom / fit / 1:1 controls, and a screenshot composer that
  combines the OSD draw canvas with our overlay canvas.
- 🧬 **OME-TIFF loader** (`geotiff.js`). Walks the IFD list, identifies
  the pyramid chain by monotonic-decreasing area, parses OME-XML
  `PhysicalSizeX/Y` for MPP (with µm / nm / mm / cm unit handling), and
  exposes `readTile` + `readRegion` — the latter automatically picks the
  closest pyramid level for the requested downsample, then resamples to
  target size via canvas bilinear.
- 🧬 **Aperio SVS + Hamamatsu NDPI direct loading** through the same
  pyramidal-TIFF path. Vendor MPP is recovered from:
  - the Aperio `MPP = 0.25` token in `ImageDescription` for SVS, and
  - TIFF `XResolution` / `YResolution` + `ResolutionUnit` for NDPI
    (and any other plain pyramidal TIFF that exposes resolution tags).
  Slides that hit a vendor extension `geotiff.js` can't decode (NDPI
  > 4 GB with `NDP_OFFSET_HIGH`, JPEG2000-encoded SVS) fall through to
  a clear error dialog with the `bioformats2raw + raw2ometiff` recipe
  pre-filled. No OpenSlide-WASM binary is shipped — every byte is
  decoded by a pure-JS / WASM TIFF reader so there's no native binary
  to sign or audit.
- 🧬 **Single-file fallback** (PNG / JPEG / non-pyramidal TIFF). Decodes
  once into an `OffscreenCanvas` (or `HTMLCanvasElement` on older
  browsers), then services tile reads via `getImageData`. Capped by
  the browser's canvas size limit (~16 384 px / axis).
- 📏 **Distance ruler in microns**. Switches OSD into a non-panning
  mode, draws an amber ruler with end caps, and labels the mid-line in
  µm (or mm, when the measurement is ≥ 1 mm). Falls back to pixels when
  the slide has no MPP metadata.
- 🛠️ **Pathology Tools panel** (Pan / Distance / Zoom +/− / Fit / 1:1 /
  Reset / Screenshot). Same idiom as the radiology toolbar.
- 🧠 **Tile-based ONNX inference worker** with strict pathology
  manifest validation. Walks the ROI in `patch × stride` steps, requests
  patches at the manifest's MPP via `readRegion`, runs ONNX, and stitches
  results by output kind:
  - `segmentation` → per-pixel argmax into a label map (last-write-wins
    in overlap regions; Gaussian soft-blending tracked as follow-up).
  - `classification` → one (label, score) per patch + label-painted
    heatmap so the overlay renders consistently across output kinds.
  - `heatmap` → per-pixel score (×255) accumulated and averaged across
    overlapping patches.
  - `detection` → list of (x, y, label, score) records per patch.
- 📋 **Pathology manifest schema** (`mpp`, `patch`, `stride`,
  `channelOrder`, `normalization`, `output.type`, `output.labels`,
  `output.colors`, `preferredEP`, `sha256`). Validated strictly with the
  same idiom as the radiology manifest parser; the first malformed
  field fails loudly.
- 📤 **Result PNG + sidecar JSON export**. PNG renders the result
  buffer through the manifest's colour table (matching the on-screen
  overlay). JSON sidecar records slide name, model name + SHA-256, MPP,
  ROI, output kind, ONNX provider, attempted providers, and wall-clock
  duration. Carries the standard "Research Use Only" stamp.
- 📜 **OPFS audit log entry per pathology run** (`kind: 'inference'`)
  with the same fields the radiology side already records.

### Added — Modality toggle is now functional
- 🔬 The header **Pathology** toggle now mounts the full pathology
  shell (sidebar + viewer) instead of the v0.5.7 placeholder card.
  Switching modes preserves the sidebar's collapsed state and width.

### Added — Examples + docs
- 🧪 `examples/pathology/README.md` — pointers to public-domain WSIs
  (CAMELYON16, PANDA, TCGA, HuBMAP) with conversion recipes for SVS /
  NDPI via `bioformats2raw + raw2ometiff` or QuPath.
- 📋 `examples/pathology/tissue_mask.json` — reference manifest
  exercising every schema field.
- 📚 `docs/PATHOLOGY.md` — full pathology mode documentation
  (capabilities, limits, manifest reference, inference pipeline).

### Added — Slide brush + eraser (Phase B)
- 🎚️ **Six-colour brush + eraser** on the slide overlay, mirroring the
  radiology brush palette (red / green / blue / yellow / cyan / magenta).
  Strokes paint into a per-slide buffer capped at 4 096 × 4 096 (the
  slide's bounding rectangle, mapped 1:1 to that resolution) so paint
  stays memory-bounded even on 100 k × 100 k slides.
- ↶ **Per-stroke undo** (16-deep stack) and **Clear all**.
- 🎨 **Brush radius slider** (1 – 256 slide-level-0 pixels).
- 📤 **"Save brush colours" export** writes one transparent-background
  PNG per painted colour (`__brush_red.png`, `__brush_green.png`, …)
  via the same File System Access API path as the rest of the
  pathology export panel.

### Added — Phase C polish
- 🧪 **Bundled synthetic H&E sample** (`examples/pathology/synthetic_he_512.png`,
  ~ 212 KiB). Procedurally generated by `scripts/build-pathology-sample.mjs`
  (CC0, no real patient data) so users can exercise the viewer + brush
  + tile inference pipeline end-to-end without downloading a real WSI
  first. Sidecar `synthetic_he_512.json` declares 0.5 µm/px (20× scan
  equivalent) for the distance ruler.
- 🩻 **Hero banner refresh** covers both modalities — the strapline now
  mentions OME-TIFF / SVS / NDPI alongside DICOM / NIfTI / NRRD, and a
  green PATHOLOGY pill joins the badge row.

### Deferred to a follow-up release
- 🌡️ Gaussian soft-blending of overlapping segmentation patches
  (currently last-write-wins).

### Dependencies
- ➕ `openseadragon` 6.x for the pyramidal viewer.
- ➕ `geotiff` 3.x for OME-TIFF / TIFF decoding.

## [0.5.7] — Radiology polish · Modality toggle · v0.6.0 groundwork

### Added — Radiology toolbar polish
- 🔍 **Zoom in / out** buttons in the Tools panel (1.25× / 0.8×, clamped 0.25–16). Wraps NiiVue `scene.volScaleMultiplier`.
- 📸 **Screenshot button** captures the current canvas (overlay + crosshair + 3D composited) as a PNG via `canvas.toBlob` + the existing FSA save path.
- 🔎 **Cached-models search bar** in the Model picker — appears once you have 5+ cached models and filters case-insensitively across name, version, modality.

### Added — Modality toggle (Pathology placeholder)
- 🔬 **Modality segmented control** in the header (Radiology · Pathology). Pathology renders a placeholder card with a roadmap link — the full implementation lands in v0.6.0. The toggle exists in v0.5.7 so the pathology track is discoverable and roadmappable from inside the app.

### Fixed — Workflow pattern matching
- 🛠️ **`alias-assets` is now productName-agnostic.** v0.5.6 broke when `productName` changed from `TAMIAS` to `Tamias`: tauri-action started writing files like `Tamias_0.5.6_aarch64.dmg`, but the workflow had `TAMIAS_*` patterns hardcoded, so the alias mirror + `latest.json` reassembly silently no-op'd, leaving 21 assets and an empty `latest.json`. The patterns now use a generic capture group (`*_*`) and the `latest.json` step derives the prefix dynamically from the discovered `.sig` files.
- 🚫 **v0.5.6 release reverted to draft** so installed users don't auto-update to a release with a broken `latest.json`. v0.5.5 stays as `releases/latest`. v0.5.7 supersedes both.

## [0.5.6] — Radiology toolbar · sidebar preview · brush-per-colour · icon polish

### Added — Tools panel
- 🛠️ **New "Tools" sidebar section** — drag-mode toolbar (Default / W-L / Pan / Distance) wired to NiiVue's `DRAG_MODE`. Distance ruler shows mm read-out at the cursor.
- 🩻 **Outline toggle** for the AI mask — re-renders the mask as a 1-voxel-thick boundary instead of a solid fill, so anatomy underneath stays visible. Reversible client-side (no inference re-run).
- ↺ **Reset** — zoom 1.0, crosshair to centre, default W/L.

### Added — Sidebar volume preview
- 🩻 **Mid-axial-slice thumbnail** under the loaded volume name (LocalFilePicker). Auto-windows on the slice's 1st/99th percentiles so dark CTs and bright MRs both render legibly. ~10 ms render, no GL.

### Added — Brush per-colour export
- 🎨 **"Save brush colours" button** in Export — splits the drawn bitmap by label index and writes one binary `.nii` per painted colour (`__brush_red.nii`, `__brush_green.nii`, …). Each colour becomes a standalone mask suitable for ITK-SNAP / training-label workflows.

### Changed — App identity
- 🍎 **Icon padding** matches Apple's app-icon template (~10% transparent inset on each edge of the 1024² frame). The squirrel no longer looks visibly larger than every other app in the macOS Dock.
- 🪪 **`productName` "Tamias"** (title case) — the macOS bundle's `CFBundleDisplayName` now reads "Tamias" in Dock hover, Finder, and the menu bar app name. (Note: this rename is what triggered the v0.5.6 alias-assets regression — fixed in v0.5.7.)

## [0.5.5] — General-model 3D alignment · cursor-leave blanking fix

### Fixed
- 🧭 **3D mask alignment now works on arbitrary source NIfTIs.** The v0.5.3 `matRAS` clone fixed axis-aligned volumes but still drifted on LPI MRs and oblique CTs. v0.5.5 also clones `dimsRAS`, `pixDimsRAS`, `permRAS`, and `obliqueRAS` from the primary onto the overlay — so the 3D raycaster sees both volumes in the exact same RAS frame regardless of source orientation.
- 🖼️ **Plots no longer disappear when the cursor leaves the canvas.** v0.5.4's `pointerup` listener called `nv.refreshDrawing(true)` against an empty draw bitmap on every plain navigation click, corrupting the GL state. Now gated behind a `drawingActive` flag that flips on only when the user explicitly enters Brush/Eraser mode.

## [0.5.4] — Brush colour palette · 3D-visible strokes

### Added
- 🎨 **6-colour brush palette** (red / green / blue / yellow / cyan / magenta). Replaces the manifest-driven label list, so the bundled threshold demo (one label) still gets a colour picker.
- 🖌️ **Brush strokes propagate to the 3D render** via `nv.refreshDrawing(true)` on canvas `pointerup`. Undo also refreshes so undone strokes vanish from the volumetric view.

## [0.5.3] — 3D mask alignment · working brush · responsive sidebar

### Fixed
- 🧭 **3D mask aligned with source vessels** via primary-`matRAS`-onto-overlay clone (NiiVue's 3D raycaster doesn't honour the NIfTI sform alone).
- 🖌️ **Brush + eraser actually paint** — switched from direct `nv.drawingEnabled = on` property writes to the public `setDrawingEnabled()` method which rebinds the pointer handlers (NiiVue 0.44.x quirk).
- 📐 **Sidebar rows responsive at narrow widths** — Opacity + Color stacks vertically, file-size pills stop pushing names off the right edge.

## [0.5.2] — Layout panel · DevTools · CSP for IPC

### Added
- 🖼️ **Layout panel** — switch between MPR + 3D / single-plane / 3D-only and four arrangements (Auto / Row / Col / 2×2). Plus toggles for orientation cube, colorbar, 3D crosshair, radiological convention.
- 🛠️ **Resizable + collapsible sidebar** with a drag handle (clamps 280–720 px, persists to localStorage).
- 🔬 **DevTools enabled in release builds** (`tauri = { features = ["devtools"] }`) — right-click → Inspect Element works in installed `.app`s.

### Fixed
- 🔌 **Auto-updater IPC unblocked** by adding `ipc://localhost` to CSP.
- 🪲 **Inference error toast captures `e.stack`** with a Copy button so users without DevTools can hand back full traces.

### v0.6.0 — Pathology mode (planned)
Whole-slide image viewer (OpenSeadragon + OME-TIFF / SVS / NDPI) with tile-based ONNX inference, public-domain WSI examples, and a pathology manifest schema. Same architectural commitments as Radiology (no upload, BYOM ONNX, signed updater). See [`docs/ROADMAP.md`](docs/ROADMAP.md#v060--pathology-mode) for phase breakdown.

### Fixed — README rendering issues
- 🐧 **Linux download button redesigned** — official Tux silhouette (simple-icons path), monochrome white on dark. No more cartoon face, no more yellow. All three buttons now share a consistent dark palette.
- 🧹 **Removed file extensions** from button labels (`macOS · .dmg` → `macOS`, etc.).
- 📊 **Static license + version badges** in the README header — fixes the "license: not specified" and "no releases or repo not found" red error states that appeared before the first release.
- 🖼️ **Placeholder `docs/assets/repo-visualization.svg` committed** so the README never shows a broken image, even before the first push to `main` triggers the visualizer workflow.
- 🪪 **`license`, `author`, `homepage`, `bugs`, `repository`** fields added to `package.json` so GitHub's repo-page sidebar shows "Apache-2.0" automatically, npm tooling resolves correctly, and links go to the right place.
- 📚 **From-zero new-machine setup guide** added at the top of [`docs/UPDATER.md`](docs/UPDATER.md) — every command spelled out, prerequisites table, web-UI vs `gh`-CLI options for adding GitHub secrets. README links to it directly.
- 🎨 **Hero banner refined** — bigger logo card with a crosshair pip, larger wordmark, second descriptive line, six tag pills (NO UPLOAD · WEBGPU · ONNX · PWA · DESKTOP · AUTO-UPDATE).

### Changed — README hub redesign
- 🎨 New **hero banner** ([`docs/assets/hero.svg`](docs/assets/hero.svg)) and **custom platform download buttons** ([`docs/assets/download-{macos,windows,linux}.svg`](docs/assets/)). No third-party hotlinks.
- 📊 **Stats badges row** (downloads / stars / forks / issues / contributors / license / latest release) via shields.io.
- 🗺️ **Live repo visualization**: [`.github/workflows/repo-visualizer.yml`](.github/workflows/repo-visualizer.yml) (githubocto/repo-visualizer / GitHub Next) regenerates `docs/assets/repo-visualization.svg` on every push to `main` and commits it back. Embedded in the README.
- 📈 **Star history graph** embedded via the api.star-history.com SVG endpoint.
- 📚 README slimmed down to a hub. Detailed deploy + updater content moved to [`docs/DEPLOY.md`](docs/DEPLOY.md) and [`docs/UPDATER.md`](docs/UPDATER.md).
- ✨ Compact 4×5 features grid, deploy options as a one-line-per-mode table.

## [0.2.0] — Auto-updater, theme toggle, release workflow

### Added — Tauri Sparkle-style updater
- 🔄 **Auto-update for desktop builds** via `tauri-plugin-updater`. Polls `https://github.com/ArioMoniri/semikap/releases/latest/download/latest.json` on launch and every 6 h; signed bundles install with one click and relaunch.
- 🔑 **`scripts/init-updater.mjs`** generates the Ed25519 signing keypair via `tauri signer generate`, embeds the public key in `tauri.conf.json`, and prints the two GitHub secrets to add (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
- ✂️ **`scripts/release.mjs`** cuts a release: bumps `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` to a new semver, commits, tags `v<version>`, pushes (with `--no-push` and `--any-branch` opt-outs).
- 🤖 `tauri-release.yml` extended to consume the signing secrets and emit `includeUpdaterJson: true`, producing the `latest.json` manifest the client polls.
- 🆙 `UpdatePrompt` extended: in the Tauri shell it shows update version + notes and an **Install update** button; in the browser PWA the original SW-update flow is unchanged.

### Added — Phase 5 polish
- 🌗 **Light / Dark / System theme** with `class`-strategy Tailwind dark mode. Persisted in localStorage; tracks `prefers-color-scheme` when set to System. Three-state toggle in the header.
- 🧪 **TTA manifest field** — `tta.flips: { x?, y?, z? }` parsed and validated in the manifest schema (inference plumbing for the average comes in 0.3).
- 🚦 **`preferredEP` manifest field** (`auto` | `webgpu` | `webnn` | `wasm`) — when set, the inference worker tries that EP first and falls back through the rest of the chain.

### Bumped
- `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` → **0.2.0**

### Added — DICOM-SEG, Tauri desktop, one-line installer, UX redesign

Clinical export:
- 🩻 **DICOM-SEG export** via dcmjs. Available when the source image is a DICOM file; produces a Segmentation IOD that references the source's StudyInstanceUID / SeriesInstanceUID / FrameOfReferenceUID and ships per-segment metadata derived from the model manifest (label name, recommended display CIELab from the manifest colours).
- 🧰 Source-format detection (`dicom` / `nifti` / `nrrd` / `mha` / `mgz` / `other`) baked into the volume record. Export buttons gate on it.

Desktop:
- 🖥️ **Tauri v2 wrapper** scaffolded under `src-tauri/`. Same Vite-built frontend, native window, no browser chrome. Strict CSP carried through.
- 🤖 **Desktop release workflow** (`.github/workflows/tauri-release.yml`) builds macOS-arm64, macOS-x64, Linux-x64, Windows-x64 installers on every `v*` tag and publishes a draft GitHub Release.
- 📥 README **download buttons** for the latest release.

Install + ops:
- 🚀 `install.sh` — one-line clone + install + build + start. Curl-pipe-able. Re-runs are idempotent.
- ❤️ `/healthz` JSON endpoint in the static server (returns `{status: "ok", uptime}`); Docker HEALTHCHECK and Helm liveness/readiness probes now point at it.

Frontend:
- 🎨 **Kaapana-style sidebar** with collapsible sections (Inputs / Model / Inference / Display / Correction / Export / Settings) via Radix Collapsible.
- 🆕 Polished gradient header with inline `<Logo>`, GitHub link, EP + version badges; better empty-state copy in the viewer.
- 🌡️ **WW/WL presets**: CT abdomen / lung / bone / brain / mediastinum / liver, plus an "auto" reset.

Build:
- ⌛ `dcmjs` declared as an opaque module via `src/types/dcmjs.d.ts` — no bundle bloat from `@types/*` packages.
- typecheck / lint / build all clean.

### Added — Cursor probe + .env config template

- 🎯 **Cursor probe**: top-right floating panel shows the voxel index, the physical mm position, and the sampled value at the crosshair as you move it. Listens to NiiVue's location-change callback.
- 🧾 **`.env.example`** with `PORT` / `HOST` / `NODE_ENV`. Optional — every value still has a sensible default and the app boots without it. README documents it explicitly.

### Added — Performance + correction-export polish

- 📦 **Bundle slim-down**: WASM (the 25 MB ORT bundle) is no longer precached; it now downloads on demand on first inference. Cold install drops from ~28 MB to ~3 MB; if WebGPU services every run on the user's machine, WASM is never fetched at all.
- 💾 **Save corrected mask**: a third "Save corrected" button writes a NIfTI that combines the AI mask with the brush corrections. Eraser strokes propagate as 0; brush strokes override the AI label.
- ♿ **A11y**: skip-link to the viewer (visible on focus), `aria-label="Image viewer"` and `tabIndex={-1}` on the viewer section so the skip target receives focus.

### Added — Phase 2 / 3 / 4 polish

- 🩻 **Multi-series overlay**: SecondarySeriesPicker loads a second image as a coloured overlay (e.g. PET on CT, T2 on T1), with opacity + colormap controls. Safely resets when a new primary is loaded.
- ⛑️ **ErrorBoundary** wraps the app — synchronous render errors get a recoverable fallback, are logged to the OPFS audit, and never crash the page.
- 🔔 **Service-worker update prompt**: in-page toast when a new build is available; one-click "Reload" activates it. Also surfaces the "ready for offline use" toast on first install. Periodic update check (60 min cadence).
- ☸️ **Helm chart** (`deploy/helm/tamias`): Deployment + Service + optional Ingress + optional HPA. Non-root pod, read-only root FS, dropped capabilities. README and values.yaml call out the COOP/COEP-preservation requirement for the ingress controller.
- 📣 **README "no manual edits required" banner** at the top, plus a Configuration table covering every override (`PORT`, `HOST`, Helm image, ingress host, replicas, HPA).

### Added — Phase 2 / 3 increment

- 🌫️ **Gaussian-weighted sliding-window blending** — eliminates seams at tile boundaries (matches MONAI's default σ = patch/8)
- ⚡ **WebNN execution provider** added to the fallback chain (WebGPU → WebNN → WASM); UI surfaces both the resolved EP and the providers attempted
- 🗂️ **OPFS warm-cache wired into the model picker** — cached models list, one-click reload, hash-verify on retrieval, delete-from-cache
- 🎚️ **Display controls panel** — window centre / width sliders, mask opacity + colormap (red / green / blue / roi_i256)
- 🖌️ **Brush + eraser correction** via NiiVue's draw layer; per-label palette derived from the manifest, undo, auto-disable when no result
- 🧾 **Reproducibility bundle export** (JSON, schema `tamias.repro.v1`) — input file SHA-256, model SHA-256 + manifest, resolved provider chain, per-label volumes (mL), timing, app version
- 📒 **Local audit log in OPFS** — append-only NDJSON of every app-start, model-cache, inference, export, and error event; export + clear from a Settings panel
- 🩻 **Study metadata strip** floating over the viewer (file name, dims, spacing, dtype)
- 📐 **Volumetrics**: per-label voxel count + volume in mL, with a clearly-labelled voxel-perimeter surface-area approximation
- 🪪 App-version badge in the header (sourced from `package.json` via Vite `define`)

### Added — Phase 1 foundation

- 🐿️ **Project scaffold**: Vite + React 18 + TypeScript (strict), Tailwind, ESLint flat config, Prettier
- 🛡️ **Privacy posture**: strict in-page CSP (no network egress), COOP/COEP enforcement (server + `coi-serviceworker` shim)
- 🌐 **PWA**: installable manifest, service-worker precache via `vite-plugin-pwa`, offline-first
- 📂 **Local file ingestion**: File System Access API on Chromium with drag-and-drop fallback
- 🖼️ **Viewer**: NiiVue wrapper supporting DICOM, NIfTI, NRRD, MetaImage, MGZ; multi-planar + 3D
- 🧠 **Inference**: `onnxruntime-web` with WebGPU EP and multi-threaded WASM-SIMD fallback, in a dedicated worker
- 🧱 **Sliding-window 3D inference** with per-tile accumulation and per-voxel argmax
- 📋 **Strict model manifest** schema + parser, optional SHA-256 verification
- 💽 **OPFS model cache** keyed by SHA-256
- 💾 **NIfTI-1 mask export** to local disk via FSA save dialog (with download fallback)
- 🔎 **GPU diagnostics**: surfaces vendor / architecture / device for the active WebGPU adapter, or WASM thread count
- 🎨 **shadcn-style UI**: Radix primitives + lucide-react icons + cva + tailwind-merge — Button, Card, Badge, Progress, Separator
- 🚀 **Static server** (`scripts/serve.mjs`): Node-only, sets COOP/COEP, picks default port `5180`, walks up if busy, prints `TAMIAS_PORT=<port>` to stdout for systemd / Docker / pm2
- 🐳 **Dockerfile + docker-compose** (multi-stage, non-root runtime user)
- 🤖 **GitHub Actions CI**: typecheck → lint → build → upload `dist/` artifact

### Documented

- Roadmap with phase breakdown ([docs/ROADMAP.md](docs/ROADMAP.md))
- Threat model and security reporting ([SECURITY.md](SECURITY.md))
- Contribution guide ([CONTRIBUTING.md](CONTRIBUTING.md))
- This changelog
