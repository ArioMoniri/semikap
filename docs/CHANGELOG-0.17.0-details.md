# 0.17.0: developer detail

This is the full list of changes that went into TAMIAS 0.17.0, as it stood under
`## [Unreleased]` in [CHANGELOG.md](../CHANGELOG.md) before the release. The user-facing
release notes are the `## [0.17.0]` section of the CHANGELOG; this file keeps the detail
(issue numbers, file names, test evidence) that is too long for them. Nothing here was
edited except that links into `docs/` were made relative to this folder.

The entries are in the order they were written. Some later entries supersede earlier ones
(for example, the drawn CT phantom example was later replaced by the real chest CT).

### Added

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
  [docs/MONITORING.md](MONITORING.md#8-assess-ai-field-names-files-and-reports).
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
  [docs/MONITORING.md](MONITORING.md#11-verification).

### Added

- **Benchmarking plan, phases 1, 2 and 4** (status in
  [docs/benchmark/PLAN_STATUS.md](benchmark/PLAN_STATUS.md)):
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
  SciPy and scikit-learn. See [docs/MONITORING.md](MONITORING.md#3-drift-alarms).
- **Labels from radiology and pathology reports.** Rule-based extraction after NegEx and
  pyConText with the CheXpert outcomes (positive, negative, uncertain, not mentioned): negation,
  uncertainty and history triggers before or after the finding, scope ended by termination terms
  and semicolons, pseudo and stable triggers, section detection that prefers the impression. A
  default lexicon of 16 findings can be extended or replaced with a JSON or CSV lexicon. Import
  reports as CSV or paste one, review each label with the finding and trigger highlighted, override
  or confirm it, export labels as CSV or JSON with "extracted" or "confirmed" provenance (report
  text is never saved or exported), and use them as the read in the monitoring records. See
  [docs/MONITORING.md](MONITORING.md#12-labels-from-reports).
- **More slide formats in Pathology, decoded on the device.** JPEG 2000 (Aperio SVS
  compression 33003 and 33005, other JPEG 2000 TIFFs, and stand-alone `.jp2` images up to
  64 megapixels) through OpenJPEG compiled to WebAssembly, in workers. Leica SCN (the first
  brightfield image, from the XML description). 3DHISTECH MRXS from **Open folder** or a
  dropped folder, with camera positions as OpenSlide reads them. Zeiss CZI with
  uncompressed, JPEG and Zstandard subblocks and their pyramid. Unsupported variants (CZI
  with JPEG XR, subsampled JPEG 2000, and others) are refused with a message that names the
  format, what is not supported and the conversion to use. Support table in
  [docs/PATHOLOGY.md](PATHOLOGY.md#support-by-format).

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
  Toy ONNX fixtures in `examples/foundation/`. See [docs/FOUNDATION_MODELS.md](FOUNDATION_MODELS.md).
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
  [docs/MONITORING.md](MONITORING.md). (`src/lib/monitor/`, `src/components/MonitoringPanel.tsx`.)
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
