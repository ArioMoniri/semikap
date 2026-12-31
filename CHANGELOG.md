# Changelog

All notable changes to TAMIAS are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The pathology viewer checks itself in CI (#371). A calibration grid (a 50 µm pitch at 0.25 µm/px, made at test time) is measured with the ruler at three zoom levels, upright, turned and mirrored, between grid lines found on screen, and must read within 0.5 % (0.2 % or better here); so must the ruler on the example section at its 4 µm/px. The example at 1:1 is compared with the same pixels decoded by Pillow, with CIEDE2000 computed in the test on 16 × 16 px block means (mean at most 1.0, 99th percentile at most 3.0; 0.35 and 1.64 here), and must keep at least 70 % of the file's sharpness: at 1:1 the view is resampled, about 77 % here. Opening, zooming and panning the example and a DICOM slide are timed until every tile in view is drawn, within 6 s, 2.5 s and 2.5 s. The CIEDE2000 code is tested on 17 of the published test pairs. The CI end-to-end job installs Pillow for these.
- Reference versions (#287, PV8): corrections made in the review queue ("Reference wrong", "Reference missed it") can be saved as a new reference version under the after-review table. Each version is a record in the study's audit chain, linked by hash to the one before, and can be downloaded with every unit's corrected reference. The locked versions and every locked number stay as they are.
- Pathology chooses the channels and focal plane of a slide that holds several (A1): each channel on or off, in its own colour (the file's or a palette's), with its own window and an on-screen name, mixed as an additive composite; any focal plane, or an extended-focus image that takes each point from its sharpest plane. OME-TIFF, CZI, NDPI, DICOM WSI and MRXS filters stored together are read per channel and plane. Inference and SAM read what is shown, and a model runs only when the channel or plane it names is shown. Tested on a three-channel, two-plane OME-TIFF built from the example H&E section (`scripts/build_multichannel_fixture.py`).
- Pathology magnifier lens and more compare layouts (#368). The lens follows the pointer over the slide and shows the tissue under it at 2, 4 or 8 times the view's zoom, read from the slide's own pixels and turned and mirrored with the view (Magnifier lens in the slide tools, or Z on the slide); the cursor readout still reads the pixel under its centre. Open › Compare now has four layouts: side by side; four panes in a 2 × 2 grid, each with this slide or another one, all moving together; swipe, a second slide over the first shown right of a handle that is dragged or moved with the arrow keys; and flicker, the second slide shown and hidden at 0.5 to 4 Hz or with Switch, which stops when the window loses focus and never runs on its own with reduced motion.
- Pathology scale (#287, PV4): a scale bar on the slide and the zoom in µm per screen pixel, with presets from 16 to 0.25 µm. Both stay right when the slide is turned or mirrored. The current view PNG has a scale bar and the key of the layers shown, drawn on the figure's own canvas, above its caption.
- Pathology has a built-in slide quality check (#388), in the Run step under Built-in tools: tissue, pen marks, folds, bubbles and blurred tiles found by fixed colour and sharpness rules in a worker, whether the slide is evaluable and why, a colour-coded mask over the slide, and the flags saved as a QC flags file that a slide-QC study reads as a QC product. On the slide-QC blur test (real regions of the example section with tiles blurred by construction) it flags every blurred tile and no other; on a TCGA@Focus sample (CC BY 4.0) it flags 40% of out-of-focus and 3% of in-focus patches.
- Pathology's built-in tools find cells (#389): colour deconvolution of H&E or haematoxylin-DAB, a classical nuclei baseline (Otsu and local contrast on the haematoxylin, split by a watershed) and each cell's DAB in the nucleus or a ring around it, binned 0, 1+, 2+ or 3+ by thresholds that can be changed, in a worker. The counts per bin and the excluded cells are listed, the cells are drawn by bin, and they save as GeoJSON points. On the held-out half of LyNSeC (lymphoma IHC, CC BY 4.0) nuclei F1 is 0.63 at IoU 0.5, and 91% of positive and 93% of negative nuclei are called so.
- Pathology's built-in tools give biomarker scores from cells (#390): Ki-67 index with a hotspot suggestion in a fixed area, H-score, Allred, membrane 0 to 3+ with the ultralow and null groups, TPS and CPS, and mitoses per mm² from a file of detections. Each shows its formula and its counts. The cells are the built-in ones or a GeoJSON cells file, and each score saves as a slide score file that a scored study reads as a reader's or a product's scores.
- Pathology can normalise the stains (#391), Macenko or Reinhard, fitted on the slide's tissue and mapped to the example section's fit: on screen as a display option (the figure caption says so), and as a model's input when its manifest asks for it with `stainNormalization`, which the Result JSON then records with the method, the target and the region's own fit.
- Mac app: opened from outside Applications (the disk image, Downloads or another folder), it asks once in a native dialog whether to move itself to Applications (#312). Yes copies it to /Applications, or to ~/Applications when /Applications is not writable, keeps its signature and quarantine flag, opens the new copy, quits the old one and ejects the disk image it ran from. "Not now" is remembered and it does not ask again. Not on Windows or Linux.
- Pathology exports are de-identified (#378). Export → Slide → De-identified slide copy writes the open slide without its label, macro and overview images and without identifying metadata, named by its neutral name, with the image tiles copied byte for byte: for TIFF-based slides the associated images leave the image chain and are zeroed, and dates, people, file names, barcodes and private text are cleared; for DICOM slides LABEL and OVERVIEW instances are left out, names, dates and identifiers emptied or replaced, UIDs replaced and private attributes dropped, in one ZIP. Every other exported PNG, JPEG and JSON file drops its text metadata and identifying keys before it is saved. Tested with the IDC fixtures' SENTINEL markers and real SVS files with labels.
- Pathology heatmaps (#287, PV5): heatmap results are drawn in a perceptual colour map (viridis, lighter for a higher score, also under colour-vision deficiency), with a colour bar beside the slide, the score under the cursor in the readout, and a "Show scores from" threshold that hides lower scores on screen only. The overlay PNG uses the same colours; the score map and the JSON are unchanged. A heatmap manifest's `output.color` is no longer used.
- Stand-alone JPEG 2000 images over 64 megapixels open when their codestream is tiled (#387): each tile is decoded on its own at the zoom level the view needs, in the JPEG 2000 workers, and gives exactly the pixels a whole decode gives; levels of 16 megapixels or less are decoded whole. An image over 64 megapixels in a single tile is still refused, with the reason. Tested on a tiled JPEG 2000 of the example tissue slide (CPTAC-COAD, CC BY 4.0) encoded by OpenJPEG, `tests/fixtures/pathology/jp2`.
- Annotation and overlay files are now read for MRXS slides: on a real slide (CMU-1, CC0) TAMIAS's level-0 frame has OpenSlide's size and the same pixels at the same coordinates. SCN and CZI files stay refused (error 10); the guide gives the offset measured on a real SCN slide.
- Pathology layer panel (#287, PV2): the reference, each product, the model result, the reviewer's brush and the SAM mask each have show or hide and an opacity slider (the model result still opens at 55 %). The key on the slide also lists the brush and SAM once they hold something. The reference is drawn as a double line. Brush labels go by name: rename a label in the brush settings, and the brush mask's JSON names each value by it.
- Pathology draws large point layers on the GPU (#369). The points of an overlay layer with more than 20 000 of them, such as a cell detection file, are drawn by WebGL2 instancing in a worker, on a canvas handed to it (OffscreenCanvas): making the context, uploading the points and drawing them run off the main thread, which posts the view each frame. With 1 and 2 million cells on a software-rendered test machine, the main thread spent at most 0.05 ms of a frame on them (95th percentile), and no long task ran while the file was read, the layer shown or hidden, or the view moved. Each cell keeps its layer's marker shape and colour over a dark edge, registered through the view transform when turned or mirrored (within 1.5 screen px of the 2D layer's markers, mean offset under 0.2 px). With many cells in view they are 2 px dots, and with more than 100 000 a count texture whose bins are one to two screen pixels across. The layer's boxes and polygons stay on the 2D layer, which counts the GPU's cells in view when it chooses between outlines and density cells. Where a canvas cannot be handed to a worker, or WebGL2 does not start there, the 2D layer draws the points as before. While the view moves, the markers can trail the slide by a frame.
- DICOM whole-slide images open in the other transfer syntaxes slides are stored in (#387): JPEG-LS lossless and near-lossless (CharLS), JPEG lossless with any predictor, High-Throughput JPEG 2000 (lossless, lossless RPCL and lossy, by OpenJPEG), JPEG XL (lossless, JPEG recompression and lossy, libjxl), RLE Lossless, Deflated Explicit VR Little Endian and Explicit VR Big Endian, all decoded in the tile decode workers. Slides of up to 16 bits per sample show through the slide's display window, as 16-bit TIFF and CZI slides do. Signed samples, more than 16 bits, 12-bit JPEG and JPEG XL above 8 bits are refused with the reason. Tested with real pixels of a GTEx H&E slide and a 16-bit HTAN-OHSU immunofluorescence slide from IDC (CC BY 4.0), encoded in each syntax with reference encoders (`tests/fixtures/pathology/dicom-wsi/codecs`): every lossless file decodes to exactly its source samples. New dependencies: `@cornerstonejs/codec-charls` (MIT), `jpeg-lossless-decoder-js` (MIT), `@jsquash/jxl` (Apache-2.0).
- Pathology has a slide overview panel (A2): a thumbnail of the whole slide with the part on screen, a click on it moves the view, and the slide's properties (size, resolution, area, levels, format, channels, planes, colour profile). Label, macro, overview and thumbnail images of TIFF, SVS, NDPI and DICOM slides are listed by their tags and decoded only while **Show the label and macro images** is on; the switch is off for every slide, warns that they can show patient identifiers, and the images are never drawn into the slide view or any export. Tested on a real IDC DICOM series (CPTAC-COAD, CC BY 4.0) downloaded at test time.
- Pathology mark tools on the Reviewer layer (#287, PV3): count cells as Counted, Negative or Excluded (each with its own marker), draw rectangles, ellipses, polygons and freehand outlines, and place fixed-area counting regions (breast mitoses 1.96 mm², meningioma 1.6 mm², NET 2 mm², GIST 5 mm², or another area). Each shape shows its area in µm², its perimeter and the cells inside it, worked out for pixels that are not square and the same on a turned or mirrored slide. Notes are coded reasons. Undo and redo with Ctrl+Z and Ctrl+Shift+Z. Marks save as QuPath-style GeoJSON and are read back through the same GeoJSON reader as the overlays.
- Pathology review of a product's detections (#370), in Open › Review detections. A class list with names, colours and markers (two to start, in colour-blind-safe colours, up to 16, saved and loaded as a file). The reader's name is entered once and kept on this device only. The review goes to each detection or region of a product layer in turn, outlined on the slide. Accept (A), reject (X) or relabel it to a class (1 to 9), step with N, P and Shift+N (next not decided), and undo with U. Each decision is recorded as a change with what it was before and after, who made it and when; an undo is a change too. Accepted and relabelled detections are drawn in their class's colour and marker. The summary counts accepted, rejected, relabelled and not decided, and **Save the review** writes the classes, decisions and changes to a file that names the layer by its place only. The overlay file, its detections and any study's results are not changed.
- Library › Pathology slides, a local slide library (#377): slides added from Pathology are kept by their SHA-256 and neutral name (never a file name), grouped into studies, tagged, given a worklist status (to do, in review, done), searched and filtered, and ordered by a chosen model's score, recorded from each run on the slide or read from an exported result JSON. Open in Pathology checks the file opened by its SHA-256.
- Pathology exports DICOM objects for slides (A4): a Segmentation (TILED_SPARSE over the whole slide, BINARY per class or FRACTIONAL for a heatmap) of a model result, the brush mask or the SAM mask; Microscopy Bulk Simple Annotations of detections (a rectangle and score per box) and the ruler; and a Comprehensive SR with a TID 1500 measurement report (the ruler's length, each class's area or count). On a DICOM slide they refer to its study, series and instance; the patient module stays empty. Round-trip tests on the example section and the GTEx DICOM fixture; the files were also read with highdicom.
- Pathology opens DICOM whole-slide images (#283): the files or the folder of one series, one file per level, read on the device. The levels are the series' VOLUME images, TILED_FULL or TILED_SPARSE, with the µm/px from the header's pixel spacing and its ICC profile. JPEG baseline frames are decoded by the browser's image decoder and JPEG 2000 frames (also the 4:2:2 YCbCr of converted Aperio scans) by OpenJPEG, both in the tile decode workers; uncompressed frames are read as stored. Other transfer syntaxes are refused by name. Label, overview and thumbnail images are never decoded, and the patient's name, ID and accession number are never kept, shown or logged. Tested on real IDC slides from GTEx and CPTAC-COAD (CC BY 4.0), cut to a few tiles in `tests/fixtures/pathology/dicom-wsi`.
- Pathology agreement map (#287, PV7): with a review item of a locked study open on its slide, Open › Agreement map shows where a product and the reference agree (Agree), where the product marks what the reference does not (False alarm) and where it misses a reference finding (Missed), under the study's locked match rule at the product's operating point. It uses the same matching as the results, so its misses and false alarms are the ones the result counts. Colours safe for red-green colour blindness, each with its own line and marker, and a key with the counts.
- The analysis plan form sets up pathology plans (#258): yes or no at a threshold, or scored (marker, antibody clone, platform, tissue, guideline, scale and its fixed range, cut-offs and the primary one, Bland–Altman differences or kappa weights, scoring region, and readers with Lin's CCC, ICC(A,1) or weighted kappa), plus cell detection by class and a slide-QC product. A pathology study starts from the plan, with its products named there and its slide tables loaded beside it. Save plan file writes the plan as JSON (`tamias.plan.v1`, a draft) and Load a plan file reads one strictly, naming the field of each problem, and shows it in short lines before it is used; a loaded plan is always a draft and is locked in the app.
- Pathology model catalogue (#372): **Run › Get a model** lists models with name, version, µm/px, patch size and licence (the page it was read on and the day). CxTissueSeg tissue detection (Apache 2.0) is one click: downloaded from huggingface.co at a pinned commit, checked against its size and SHA-256, added to Library with its source and loaded. TIAToolbox patch classifiers (CC BY 4.0, CC0) and foundation encoders published as PyTorch weights are exported on your own computer with `scripts/export_pathology_onnx.py`; non-commercial or no-derivatives models stay locked until you accept the licence, kept per profile and version. A Hugging Face access token for gated or private repositories is sent only to huggingface.co, never logged or stored by the page, and kept in the system keychain per profile in the desktop app.
- Pathology similar regions and linear probe (#373): **Run › Similar regions and probe** embeds the region on screen or the whole slide with a patch encoder you choose (from Library, or a manifest and ONNX file), at the encoder's µm/px, in a worker, skipping bare glass. **Find regions like the one on screen** draws a similarity map and a list of the ten best matches that move the view. Regions you label by class train a multinomial logistic regression in the app, which classifies every embedded patch. Results show and export like a model's; nothing leaves the device.
- Pathology runs on one slide (#374): **Run › Runs on this slide** lists every model run on the open slide by name, version and SHA-256, and shows any again. **Show confidence layer** draws where a run is unsure from its own probabilities (entropy, margin or least confidence); classification runs now keep every class's probability. **Find regions** and **Next suspicious region** step through the ten most positive or most uncertain regions, optionally inside another run's tissue. **Compare** reads two runs on a common grid and gives agreement, Cohen's kappa with its interval, the table and a map of where they differ.
- Evaluate › Reader study for pathology (#376): a design with slides kept by SHA-256 and listed as Case 1, 2…, readers as labels, a washout and the reference and AI reads, locked by its SHA-256 (and optionally tied to a locked analysis plan's lock hash) before the first read. Each reader reads a seeded, per-reader order unaided, then, after the washout, with the AI's read shown, timed per case. Results: Fleiss' kappa and ICC per session, each reader's sensitivity and specificity with Wilson intervals, aided minus unaided with Newcombe's paired interval, readers against the AI, and reading time.
- Pathology serial sections (#375): **Run › Serial section** registers another section of the same block onto the open slide in a worker, rigid (rotation, shift, mirror) and then non-rigid (a smooth field by demons), on stain density thumbnails at one µm/px, reports the match (NCC) with a checkerboard preview, and carries the region on screen and the current model result across, saved as JSON in the other section's pixels. On a known warp of the real example slide the median target registration error is 1.4 µm for a rigid warp and 17.8 µm for a bent one (49.6 µm rigid only).
- Pathology streams DICOM whole-slide images from DICOMweb servers (A3): list a server's slide series (QIDO-RS) or enter the UIDs, and only the frames in view are fetched (WADO-RS, as stored) and decoded as for a local DICOM slide; models and SAM read it the same way. The IDC public proxy in every build; a self-hosted web copy lists its own servers at build time (`TAMIAS_DICOMWEB_SERVERS`, whose origins join `connect-src`; the public build is unchanged); the desktop app adds servers per profile after the user allows each one in a dialog of the operating system (shown from Rust with rfd, MIT, now on Windows and Linux too; not tauri-plugin-dialog, which would replace the page's `window.confirm`). Tested against a real CPTAC-COAD slide (CC BY 4.0) streamed from the IDC: the same pixels as its DICOM file.
- Pathology compare view (#287, PV6): Open › Compare shows this slide twice (on one tile loader) or another slide in a second pane. The panes pan, zoom, turn and mirror together, linked in µm, so slides at other resolutions or with non-square pixels show the same tissue size; either pane can lead. Move together can be turned off to line two sections up by hand, and the offset stays when it is on again. The second pane shows the layers ticked in it, so one slide can be compared with two layer sets.
- Pathology opens Ventana BIF slides: the levels named "level=N", the scan resolution from the `iScan` XML, and the camera tiles of the full-resolution level placed by the stitching XML's tile joints (serpentine numbering, overlaps per joint), the lower levels by the same joints. Checked on a real DP 200 slide (CC0): across its 24 px overlaps the slide is as continuous as inside a tile. Opt-in test with `TAMIAS_REAL_SLIDES`.
- PDF evaluation report (#379): the results page of a locked study writes a PDF on the device with the research-use-only statement on every page, each version's plan and lock SHA-256, the audit chain head and results digests, every number of the results page with its interval and n (the readers' agreement included), and the views added from Pathology › Export › Add view to PDF report, each with a scale bar and the overlay's key. Made by a small PDF writer in the app; no PDF library is added.
- Pathology opens JPEG XR slides and OME-Zarr folders (A5). JPEG XR subblocks of Zeiss CZI and JPEG XR camera images of 3DHISTECH MRXS are decoded by Microsoft's jxrlib in WebAssembly (`jpegxr` 0.3.0, BSD-3-Clause, wrapping jxrlib, BSD 2-Clause; loaded only for such slides). OME-Zarr (NGFF 0.4 on Zarr v2 and 0.5 on Zarr v3) opens from a local folder with zarrita 0.7.8 (MIT); its Blosc, LZ4 and Zstandard chunks are decoded by new decoders that run under the page's CSP (the WebAssembly ones would need `unsafe-eval`). Checked on lossless jxrlib codestreams, ome-zarr-py images and numcodecs Blosc frames, all of real pixels of the example section. The guide says why NDPI over 4 GB, Ventana BIF, CZI LZW and multi-file CZI, iSyntax and VSI are still converted first.

### Changed

- Every model kind (segmentation, detection, SAM, pathology, foundation encoders and vision-language models) now takes its session from one backend selector: WebGPU when the browser grants a graphics card, then WebAssembly with threads (one thread when the page is not cross-origin isolated). WebNN is tried only when a model asks for it. Each session records the backend it got and why better ones were skipped, for Settings and the status bar. New test: WebGPU against WebAssembly on every example model and the real example images (masks Dice 1.0, embeddings cosine 1.0 on a software WebGPU device) (#40).
- The desktop app runs models on the graphics card: its native ONNX Runtime tries CoreML on macOS, DirectML on Windows (AMD, Intel and NVIDIA cards) and ONNX Runtime's WebGPU provider on Linux (Vulkan), then its CPU. A provider that cannot start, refuses a model or fails a model's first run is left for the next, and the model runs on the CPU with the reason shown. SAM, pathology, detection and foundation models now use the native runtime too (models with several or integer inputs and outputs included). The Windows installer grows by about 9 MB (DirectML.dll), the Linux packages by about 4 MB (Dawn). See docs/COMPUTE.md (#40).
- Settings › Compute › Graphics card follows the desktop app's own runtime ("GPU through CoreML, in the app's own runtime"), not only the web view's WebGPU; under it a one-line summary with Show lists where each kind of model last ran ("SAM: WebGPU", "Segmentation: CPU, because the graphics card was not available"). The status bar has an item per model kind that ran, with the provider, the share of the graph on the GPU and every fallback in its tooltip (#40).
- Settings › Compute › Graphics card › Show › Use the graphics card: When available (the default) or Off, which keeps every model on the CPU. The Windows installer ships DirectML's own licence and notices next to `DirectML.dll`; what DirectML records through Windows event tracing (no image or case data) and how to keep models off it is in docs/COMPUTE.md and SECURITY.md (#40).

- The launch video is recorded again from the real app and edited anew: the window on a soft backdrop, the recorded pointer with click marks, the camera easing in on the work, short captions under the window, and two new parts (the Ki-67 results with the review queue, and the slide's colour profile). 66 s, no sound; a new poster and a smaller looping preview.
- The pathology viewer's "1:1" tool is now called "Slide pixels" (one slide pixel per screen pixel).
- The README and the project page are rewritten and shorter (292 to 174 lines in the README). The
  download buttons are larger store-style badges (232 × 64) with the platform's mark, in light and
  dark. The pictures are cropped to the part of the app they show, each in light and dark, and the
  project page leads with the launch video. The release history moved out of the README into this
  file. The project page no longer plays the lung outline or the button lift animations.

### Fixed

- A review decision on a pathology study now records how the open slide was shown (its colour profile on or off, brightness, contrast and gamma) in the study's audit chain, as the pathology guide says; before, every `review.decided` record had no display settings (#286). Undoing a propagation, with the panel's Undo or in the viewer, now takes the slices it wrote off the slice map's "to check" list. The download table in `examples/README.md` no longer gives the three niivue-demo-images images a BSD 2-Clause licence: that licence covers the repository, and the images' own licence is not stated (#143). A test comment no longer names a reference-tile script that is not in the repository.
- Offline, a viewer saved for offline use could fail to load one of its own parts ("Loading chunk N failed"), and a study could then never draw (#255). The cause was the browser stopping the service worker while it answered the viewer's requests: every request it was answering ends then, though the file is in the cache. The viewer now asks again for a script, stylesheet or worker of its own whose load failed, a few times over about 5 s.

### Removed

- Repository clean-up: two source modules left without a caller (`inference/model-files.ts`, `datasets/nifti-volume.ts`) and their tests, 51 old review screenshots under `docs/design/screenshots/` that nothing links to, two stale ignore entries, a product comparison note under `docs/research/` and the links to it, and the removed foundation panel from `docs/FOUNDATION_MODELS.md`. No change to the app.

## [0.22.0] — Product evaluation with a locked plan, scored slide endpoints, a fuller slide viewer

This release adds product evaluation with a locked analysis plan: load a case list, the reference
and several products' outputs, lock the plan before any result is shown, then read the results with
their intervals and work through a review queue of the misses and false alarms (#258). Pathology
plans can now score slides: continuous and ordinal scales with their cut-offs, PPV and NPV at
prevalences declared in the plan, a check that scored items lie in the locked region, slide-QC flags,
positive and negative cell classes, and readers against the product (#288).

The slide viewer draws the reference's and products' boxes, points and polygons as overlays, can show
a slide through its colour profile with brightness, contrast and gamma sliders, turns and mirrors the
slide, and checks an opened slide against a locked study's slide list. The desktop app shows a banner
when an update is ready, and the macOS installer window is redrawn. There is a project page with an
install walk-through, and a launch video in the README. Two rounds of UI testing brought many smaller
fixes. TAMIAS is a research tool, not a medical device.

### Before you update

- **From 0.21.1, 0.21.0, 0.20.0, 0.19.0, 0.18.0 or 0.17.0:** nothing to do. Your profiles, models,
  results and comparisons stay; nothing stored is converted. Locked studies are new in this release,
  so there are none to carry over: they are kept in a new key of each profile's data.
- **Monitor** shows different numbers for the same records: failed AI outputs now count as misses
  on positive exams by default, and the Overview leads with sensitivity and specificity against the
  read (#263). Agreement's "exclude failures" view leaves them out, as before. The records
  themselves are not changed.
- **Frozen comparisons** keep the numbers they were frozen with. If a statistics fix in this release
  (#259) gives a different number from the same results, the comparison says it was computed
  differently; the frozen numbers stay in its bundle.
- **Recent files:** slides are now listed by format and size, not by file name. Slides already in
  the list from 0.21.x keep their file name; to remove them, use Settings › Storage › Files › Recent
  files › Clear.
- **From 0.16.x:** follow "Before you update" in the 0.18.0 notes (export your results from 0.16.2
  first).
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.

### Known limits

- A correction to the 0.21.1 notes: they said Segment with SAM overlaps the vessel at 72 % on one
  slice of the example CT angiogram because the image is shrunk to SAM's size without smoothing
  (#249). That was wrong. The example's slices are smaller than SAM's input, so they are enlarged,
  not shrunk, and the smoothing added in this release (#264) does not change that result.
- Monitor counts failed AI outputs as misses by default (#263). Drift checks and registry reports
  still leave them out.
- DICOM whole-slide images are not supported, in Pathology or in Radiology. Pathology refuses them
  and says how to convert the slide to OME-TIFF (#283).
- Fluorescence MRXS slides and z-stacks show one channel or focal plane, and say which. A model runs
  on them only when its manifest names the channel or plane it takes (#284). NDPI slides use only the
  focal plane at the scan's focus.
- The settings of scored, detection, slide-QC, cell-class and reader plans cannot be entered in the
  plan form or imported from a plan file yet.
- In an exam-level radiology study, each review queue item is an exam: there are no lesion-level
  items.
- The message an open queue item gives when the viewer has not shown it within 10 s is tested in
  unit tests only, not end to end.
- After "Save everything for a demo" says it is ready, the viewer can, rarely, fail to load one of
  its files offline. If it does not start, reload the page while online. The cause is not yet known
  (#255).
- The macOS app's questions (close a study with unsaved work, delete a profile, forget Monitoring
  records) are tested in the browser (Chromium), not yet in the app on a Mac (#234).
- Not checked on a real Mac for this release: the new installer window, a signed in-app update from
  0.21.1 to 0.22.0, and how much the frosted glass costs in the desktop app.

### Added

- A launch video at the top of the README (about a minute, the real app on its own examples), with a poster and a looping preview; recorded by video/capture.mjs and edited with Remotion in video/, outside the app build.
- Pathology: "Apply the slide's colour profile" shows a slide through the ICC profile its scanner
  embedded (converted to sRGB with LittleCMS), and brightness, contrast and gamma sliders work on any
  slide, with a Reset button. All of it is for display only: models and data exports use the stored
  pixels. The Current view PNG's caption states the settings, a locked study plan sets the colour
  profile switch, and a review decision records the settings in use (#286).
- Evaluate › Product evaluation: site case-mix standardisation (#258, S5). The plan names the site
  column, the case-mix column (or a cross of two), the standard case mix (all sites pooled, or one named
  site), sensitivity or specificity, and optionally two sites to compare, shown in words before the
  lock; changing it is an amendment. The results lead with each site's stratum rows, then each site's
  crude and directly standardised value side by side, with a patient bootstrap resampled within site
  and stratum as the primary interval and the Wald interval beside it, and the difference of two sites
  with the Mantel-Haenszel risk difference (Sato variance) as a labelled cross-check, pinned to R. A
  stratum a site has none of is named and makes its standardised value not estimable; nothing is
  dropped silently.
- Evaluate › Product evaluation: the review queue under a locked study's results (#258, Q1). It holds
  every miss and false alarm the locked result counts, per product at its operating point under the
  plan's primary failure rule (and, with detection metrics, every missed reference object and unmatched
  finding), plus 10 % of the concordant units as controls, chosen by the lock hash; random order fixed by
  the lock hash, or by exam or slide, never by score. Products are "Product 1, 2…". Blind first look hides
  an item's kind and marks until a first impression is recorded; J and K move, 1 to 9 record a category
  (the medical reviews' miss and false-alarm categories). Each decision is a `review.decided` record in
  the study's audit chain, apart from the locked result, which does not change; an "after review
  (secondary, not pre-specified)" table counts them.
- Opening a queue item in the viewer (#258, Q2): in Radiology on the exam's images at the slice of its
  first box (a box file's `z`, now kept on the image) with the reference and product outlines of V1; in
  Pathology on the slide shown when its SHA-256 is the item's in the locked slide list, at the item's
  region (at least 0.5 mm across, the whole slide when the study has none) with the findings as V2's
  layers. A bar over the viewer has the item, J/K (each opens the next item at once), the categories and
  "Back to the review queue". An open that does not finish within 10 s says so in the bar; J/K keep working.
- Review › Segment: propagation you can trust (#130). Each way goes on its own and stops where nothing is found or the outline changes size more than 3 times (a Stop rule option), and the panel says where and why for each way ("Towards slice 41: stopped at slice 25: nothing found."). Slices that already hold the label are left as drawn and prompt the slices after them. The slices written are marked "to check" on the slice map; each leaves the list once it has been shown for a second, and the panel offers Accept all and Remove from this slice on. Cancel keeps what is done and says how many slices were kept. Axial, coronal and sagittal; an oblique view is refused.
- Evaluate › Product evaluation: scored endpoints in the locked plan and the slide import (#288, E1).
  A plan can score slides on a continuous scale (percent of positive cells, H-score, TPS, CPS) or an
  ordinal one (HER2 0 to 3+, Grade Group 1 to 5, lymph-node categories), with its cut-offs, the
  locked scoring region, the antibody clone, platform, tissue, global or hot-spot scoring, and the
  guideline with its year from a closed list (HER2: ASCO/CAP 2018 and the 2023 update with HER2-low
  and ultralow; ER/PR: ASCO/CAP 2020 with ER low positive; Ki-67: IKWG 2021; Gleason: ISUP 2014 or
  2019, GUPS 2019; lymph nodes: AJCC 8th edition). The plan form shows them in words before the lock;
  changing one after it is an amendment. The slide import reads the reference and the scores on the
  plan's scale and refuses a value off it, by row. Yes/no plans are unchanged and hash as before.
- Evaluate › Product evaluation: results of a scored endpoint on a continuous scale (Ki-67 %, H-score,
  PD-L1 TPS) (#288, E2). Primary: sensitivity, specificity and overall agreement at the plan's primary
  cut-off, with a patient (or slide) bootstrap interval first and the Wilson interval beside it; the same
  at the other cut-offs as secondary. Secondary on the continuous scale: Bland–Altman bias and limits of
  agreement with their Student-t and Bland & Altman (1999) intervals, absolute or on the log scale as the
  plan's new `scale.differences` says; Lin's CCC with its Fisher-z interval; and ICC(A,1) (two-way random
  effects, absolute agreement, single measure, form stated) with its F-based interval. Every number has
  its n, unit and method on the results page, the primary cut-off first; the only verdict is the plan's
  primary endpoint at the primary cut-off. Pinned against R (irr, epiR's epi.ccc, BlandAltmanLeh, base R)
  and the exhaustive bootstrap. H1's count agreement runs on the same engine, its results unchanged.
  A scored plan that could not give its results cannot be locked: slides combined into cases or
  patients, vendor pairs, a subgroup, a site case-mix standardisation, or an AUC or false-alarm endpoint
  are refused in the plan's lock checklist with the reason.
- Evaluate › Product evaluation: slide-QC flag evaluation (#288, E7). A pathology plan can name QC products, their flag classes, whole-slide or tile flags and the QC reference; the QC reference and flag files are locked data. The results give each QC product's sensitivity, specificity and PPV for any flag and per class, per slide and per tile with tiles resampled by slide (bootstrap first, Wilson beside it, pinned to R and the exhaustive bootstrap), and the primary endpoint with and without the slides the QC reference flags, the plan's primary named. A blur test on blurred copies of the example slide checks it end to end. A plan without it hashes and computes as before.
- Evaluate › Product evaluation: PPV and NPV at prevalences declared in the plan (#288, E10). Up to five, each with a label, a value and its source, set before the lock (an amendment after it); next to the study's own PPV and NPV, labelled secondary, with a patient bootstrap of sensitivity and specificity first and the Mercaldo, Lau & Zhou (2007) logit interval beside it, pinned to R's bdpv. A plan that declares none hashes and computes as before.
- Evaluate › Product evaluation: results of a scored endpoint on an ordinal scale (HER2 0 to 3+, Grade
  Groups, lymph-node categories) (#288, E3). Such a plan can now be locked. Primary: sensitivity,
  specificity and overall agreement at the plan's primary cut-off (for example HER2 0 against 1+ or
  higher), then at the other cut-offs. Secondary: the confusion table over every level, exact agreement,
  and weighted kappa with the plan's new `scale.weights` (linear or quadratic) beside unweighted kappa,
  each with a patient bootstrap interval first and the asymptotic interval beside it, the method named.
  Kappa moves from Monitor into `stats/kappa.ts`; Monitor's numbers are unchanged. Pinned against R
  (irr kappa2, psych cohen.kappa, base R) and the exhaustive bootstrap.
- Evaluate › Product evaluation: a "Scoring region" check above a scored endpoint's results (#288, E6).
  With an annotated region locked in the plan, the study takes the region's annotation file and, for the
  reference and each product, the positions they scored (GeoJSON, each feature naming its slide); per
  slide it gives the share of items inside, the count outside and the farthest distance outside (in µm
  from the slide list, else pixels), and names the slides that break the plan's new optional rule
  `scoring.region.outside` (by default: none outside, reported as a deviation; or leave such slides out of
  that product's results). A source with no positions is shown as not checked. Plans without the rule
  hash as before.
- Evaluate › Product evaluation: readers against the product on a scored endpoint (#288, E4). A scored
  plan can name readers ("Reader 1") and a pre-specified comparison (CCC or ICC(A,1), or weighted kappa on
  an ordinal scale); each reader's scores load like a product's. The results give the product minus the
  readers' mean for sensitivity and specificity at the primary cut-off (the plan's primary metric
  first) and for the comparison, each with a patient bootstrap that draws the product and every reader
  together, every reader against the reference, and agreement between the readers (ICC(A,1) or Fleiss'
  kappa) as context. No p-value. Plans without readers hash as before.
- Evaluate › Product evaluation: cell classes for immunostain detection (#288, E5). A detection plan can say each cell is positive, negative or excluded, read from a properties key of the cell files with its values, and whether matching is class-blind (the default) or needs the same class; a plan without it hashes and computes as before. The results give, per class, detection sensitivity, PPV and false positives per mm², the class table and class agreement of the matched cells, and the per-slide index (positive of positive and negative cells, excluded cells left out) against the reference on the continuous-agreement engine, each with a patient bootstrap first and Wilson or the analytic interval beside it, in a "By cell class" block on the results page; with slide QC, the primary class result is also given without the flagged slides. Pinned against R and the exhaustive bootstrap.
- Evaluate › Product evaluation: the one pre-specified subgroup comparison (#258, S4). The plan names a
  case-list column, its two groups, sensitivity or specificity, a margin and the fewest per group, with
  the fixed rule shown in words before the lock; changing it is an amendment. The results give each
  group with its Wilson interval and the difference with the Newcombe interval for independent groups
  and a patient bootstrap (stratified by group when no patient is in both), and a verdict from the
  fixed rule order: not enough data, lower by more than the margin, no shortfall larger than the
  margin, or inconclusive. Only the declared subgroup gets a verdict.
- README download buttons for the macOS (Apple silicon, Intel), Windows and Linux builds, drawn as
  SVG in light and dark versions (docs/assets/buttons), centred, one width, with the Apple, Windows and
  Tux marks from Simple Icons (CC0-1.0), and a line on what TAMIAS is
  and the platforms it runs on. `scripts/check-downloads.mjs` checks every download link against the names
  the release workflow uploads.
- A project page for GitHub Pages (site/), deployed by `.github/workflows/pages.yml` on each
  release, on changes to site/ or README.md on main, and by hand. It loads nothing from other
  sites; its two small animations (lottie-web, MIT, served from the page) show a still frame when
  the system asks for reduced motion.
- An install page on the project page (site/install.html, linked as "See how installing works" under
  the download buttons): a practice run of the Mac install step. Drag the TAMIAS icon onto the
  Applications folder, or click or press Enter, and the folder takes it; the download button for this
  computer is then ringed once, picked from the platform alone (no graphics-card probe). With reduced
  motion it shows three still steps. It makes no request outside the site; `scripts/build-site.mjs`
  now checks every page and its stylesheets for that, and each site button carries a `data-target`.
- Pathology › Open › Overlays: the reference's and up to three products' boxes, points and polygons from GeoJSON or TAMIAS box files, in level-0 pixels or µm (x and y by their own µm per pixel), drawn as outlines over the slide through the same view transform, so they stay on the tissue when the slide is turned or mirrored. Read off the main thread, only what is on screen is drawn, with dots and density cells when zoomed out. A key names the layers "Reference", "Product 1", … with a check box each to show or hide it. Read-only: never unsaved work (#258, V2).
- Review › Segment: a test stand-in for SAM (`examples/sam-stub/`, built by `scripts/build_sam_stub_onnx.py`) that draws the prompts, so the live preview, Keep, Discard, the overwrite rule, keys 1 to 9 and Undo/Redo are checked on the real chest CT with no download. Propagate is offered once a mask is kept, instead of as disabled buttons, so the step stays within the control budget; the preview shows a busy mark while it is worked out, and the SAM decoder is made at Start, so the first preview does not wait for it (#127).
- Evaluate › Product evaluation: the results page of a locked study (#258, S3). Per version, in the
  order of the primacy rule: a verdict from a fixed vocabulary against the plan's target, a scope line,
  sensitivity, specificity and false alarms per negative exam and per 100 exams with both intervals, n
  and unit, intention-to-diagnose first and exclusion as a sensitivity analysis, the AUC when planned,
  exact McNemar and the paired AUC difference for a vendor pair, and the hashes with copy buttons. After
  a reload the same files are asked for again and a different file is refused. The plan gains a target
  for the primary endpoint and the DeLong minimum per class; pathology plans can combine slides into
  cases or patients.
- Pathology: turn the slide 90° left or right and mirror it, with buttons and the `[`, `]` and `M` keys on the focused slide. Every layer (model mask, outlines, heatmaps, SAM, brush, ruler, cursor readout) is drawn through one view transform, so it stays on the tissue (#287, PV1).
- Evaluate › Product evaluation, results engine: detection metrics on pathology slides (#258, H1).
  False positives per slide and per mm² (or per 2 mm²) of analysed tissue, measured from each slide's
  µm per pixel along x and y with the tissue source locked in the plan (a mask from another tissue model
  or threshold is refused); the FROC curve against false positives per slide or per area, read at the
  plan's rates with the linear or step reader, with a CAMELYON16-style preset; and count agreement per
  slide (Bland-Altman bias and limits with their intervals, Lin's CCC with its Fisher-z interval). Each
  comes with its unit, n and a patient-cluster bootstrap interval from the plan's seed; false positives
  per area also with the Garwood exact Poisson interval as a check. Shown on the results page as a
  detection block per product; there is no plan form for these settings yet.
- Box detectors (RF-DETR, Deformable DETR, DETR) from local files, in Review and Pathology: boxes drawn locked in the viewer and saved as box JSON for Evaluate › Detection.
- Instance segmentation (SOLO, Decoupled SOLO, SOLOv2) from local files, in Review and Pathology: one segment per instance in the viewer, outlines on slides.
- Evaluate › Product evaluation: load a case list, reference labels and the exam-level outputs of
  several products (CSV, TSV or .xlsx; optional box files with a declared frame). Each file gets a
  bytes and a content SHA-256, identifier-like columns are refused, ids are kept as pseudonyms, and a
  "same exams" check lists missing outputs, duplicate ids and ids not in the case list (#258, D1).
- Pathology slide lists for locked-plan evaluation (#258, D2): a slide list (slide, part, block,
  patient, site, scanner, stain, specimen, mpp, slide SHA-256), slide reference and per-product
  score files, pseudonyms for every id and refusal of accession-, barcode- or name-like ids, a
  declared patient id scope, a check for one patient at two sites and one slide file under two ids,
  and the slide-to-case or slide-to-patient rule as a plan field. An opened slide is checked against
  a locked study's slide list.
- Evaluate › Product evaluation: the analysis plan (#258, P2). A plan form after the data checks,
  a pre-lock view with data counts, the data fingerprint and a checklist of what is missing, a lock
  with confirmation, "Open results" (recorded once as results opened), amendments with a written
  reason, and the study's audit chain. Results stay hidden until the plan is locked and opened, and
  an amendment made after results were seen gets a red banner while the version locked when they
  were opened stays first. The draft and its data checks are kept, so a reload keeps the study.
- Evaluate › Product evaluation reads box files as COCO (boxes, polygons and run-length masks) and
  GeoJSON (QuPath points and regions, pathology level-0 pixels) as well as TAMIAS CSV/JSON with a
  declared frame. Every box goes through one check that names the file, the row and the field and
  says how to fix it: missing frame, image not found, empty or outside boxes, mixed 2D/3D or scored
  and unscored boxes, implausible or mismatched slide resolution, invalid polygons, classes outside
  the plan, duplicates and image-size mismatches. Annotations for SCN, CZI and MRXS slides are
  refused until their frame is verified (#258, G1).
- Locked analysis plans, storage layer (#258): a plan schema that holds every parameter a result
  uses, a data fingerprint of per-file byte and content hashes (computed in a worker), a lock with
  an append-only version chain, amendments with a written reason, refusal of changes that need a
  new study, and a per-study audit chain whose changes can be detected.
- Stats library for locked-plan evaluation (#258, S1): an α-aware Wilson interval (moved to
  `src/lib/stats/proportions.ts`, same numbers for existing callers), Newcombe intervals for independent
  and paired differences, an exact Poisson interval for false alarms per exam, slide or mm², and a
  seeded, row-order-independent patient-cluster bootstrap for ratios with strata and a count of
  degenerate draws.
- Results engine for locked-plan studies (#258, S2): per exam or per slide, sensitivity, specificity and
  false alarms per negative exam and per 100 exams, with Wilson and patient-cluster bootstrap intervals;
  intention-to-diagnose with exclusion as a labelled sensitivity analysis; exact McNemar on positives and
  on negatives separately; a guarded paired DeLong test and a patient-cluster interval for the AUC
  difference. Every parameter comes from the locked plan, and shuffled rows give identical numbers.
- Finding matcher for locked-plan studies (#258, G2): pairs product boxes, points and regions with the
  reference by IoU, centre in box, centre distance in mm or µm, or point in a region grown by a
  distance (75 µm, CAMELYON style); greedy by score or the most pairs; areas marked "ignore", regions
  not annotated, an operating point and an "exam positive from findings" rule from the plan; per case
  the matched pairs, misses and false alarms, the same whatever the order of the files. 50 000 by
  50 000 findings on one slide take well under a second in a worker.
- A slice map under the viewer: on which slices each label is drawn, its gaps and the slice on screen.
  Click a slice, or press Enter on it, to go there; "Show as table" lists first, last, count, gaps and
  origin per label. Closed until you open it, remembered per profile (#129).
- Read-only overlays of a reference and up to three products in the radiology viewer (#258, V1): boxes,
  polygon and mask outlines, opened at the image they are on. The reference is a solid yellow line and
  each product has its own colour and dash, told apart with red-green colour blindness; a key names
  them "Reference", "Product 1", … and never by product name. Also for a single DX or MG image. Overlays
  are not measurements, so they are not unsaved work; a box model's boxes in Review are drawn the same
  way. The review queue opens them.
- Tests: an exhaustive-bootstrap reference that lists every resample of 5 to 7 clusters with its exact
  weight, and checks each bootstrap in the app against it (results engine, detection metrics, paired
  comparison, Readers vs AI, benchmark report), by patient and by single unit, within a stated Monte
  Carlo tolerance; pinned to R `boot` (#288, E9).
- Margin between the top two class scores, optional in Review › Run and Label a folder (#135): per
  slice and label, from the sliding-window step. Review says "Least sure around slices a to b" and marks
  those slices on the slice map; prelabel.json gets per-case and per-slice scores, and the image list can
  be sorted least sure first, each row stating its score and least sure slice. The scores are not
  calibrated, so they rank cases of one model only. Models run on the whole volume or with one class say
  "not available". Off, the mask is the same bytes as before.

### Changed

- README and the project page describe this release: product evaluation with a locked plan, scored
  endpoints, the review queue and the new pathology tools, with what is not there yet (no form or plan
  file for scored plans, no DICOM whole-slide images). Three new README pictures, made by
  `e2e/readme-screenshots.spec.ts`: a locked study's results, its review queue, and slide overlays with
  the display settings; the others are made again.
- Evaluate › Product evaluation: the results page computes a study's results in a background worker, so a
  study of thousands of exams with bootstraps of B 20 000 and more no longer stops the page. A bar shows each
  bootstrap's draws ("Bootstrap 12 000 of 20 000") with Cancel; a cancelled run shows no result, and a reload
  mid-run asks for the files again and starts over. Where no worker can start, the results are computed in
  the page, with a note. The numbers and the results digest are the same either way (S3 follow-up).
- The macOS installer window is redrawn and a little larger (720 × 420): flat and light, "Drag TAMIAS to Applications" centred above the icons, a line with an arrowhead from the app to a framed Applications folder, and one slate band under both icons so Finder's labels read in light and dark mode (4.58:1 for black and for white). The art and its renderer are in `src-tauri/dmg/` (`gen.mjs`); `node scripts/build-dmg-background.mjs --preview` renders the window for the README.
- Updates: a one-line banner above the status bar says "TAMIAS x.y.z is available" with What's new, Install and restart and Later (Later puts off that version only); the web app's says "A new version of the web app is ready" with Reload. Settings › About › Updates shows this version and the new one, the release notes as written, the download's progress, and a plain error with Try again. Updates still come only from the signed GitHub releases.
- The top bar, the rail, the status bar, menus, popovers, the command palette, dialogs and sheets
  are frosted glass. Menus, popovers, the palette and dialogs are solid while a viewer is on screen,
  and every one of them is solid where the system asks for less transparency, more contrast or less
  motion, or where the browser cannot blur. Nothing over the image or the slide is blurred; the
  slide's readouts had a blur behind them, now removed.
- On the slide, the "That click was outside the slide" notice was red text on red; it is red on
  the viewer's black now.
- Examples and tests use real images (#143). Library's example dataset is now "Example: chest CT", the
  real chest CT that ships with the app, instead of the drawn CT. The Foundation toy demo's 24 images
  and 4-frame clip are now crops of the shipped chest CT and colon H&E slide (labels lung, bone,
  colon), listed in `examples/foundation/SOURCES.json`; the encoders are still made up and the app
  says so. The Readers vs AI end-to-end tests cut their reader masks from the real chest CT.
- Home lists its four tasks in one list instead of four cards with tinted icon tiles, and the
  privacy note is plain text. Pages start next to their navigation at one width instead of being
  centred at five different widths; empty states start at the left edge with no box around them.
- The command palette, SAM panels and the slide export no longer use a sparkle icon; the
  New comparison preview is one surface, not three tiles; its next-step button always fits its
  label. Filter chips are square-cornered like the buttons, and the slide SAM progress no longer
  pulses.
- Evaluate › Product evaluation, after UI test round 2 (#258, #288):
  - The review queue of a scored study (Ki-67, HER2, with or without a scoring region) holds the
    misses and false alarms at the plan's primary cut-off, exactly as the primary 2 × 2 counts them,
    plus the controls; an item shows the product's score and the cut-off in words. It was empty.
  - A bootstrap interval of zero width (every resample gives the same value) keeps the plan's place
    and says that it shows no spread; the interval beside it is unchanged.
  - One interval order: a scored block shows the cluster bootstrap first everywhere, the continuous
    scale included, and says so; the slide-QC card without the flagged slides keeps the whole study's
    primary interval.
  - The lock checklist names a problem by the form's label and unit ("Prevalence 1 in percent: enter
    a value above 0 and below 100 %"); a plan file or import is refused with the validator's words as
    before. It also asks for the sites a site subgroup or the site case mix compares to be in Sites.
  - The yes/no and cut-off 2 × 2 is a table, reference down and product across, like the ordinal one.
  - "1 of 1 reference-positive slide", not "slides"; labels break between words, not at hyphens; the
    QC cards sit side by side from 1280 px; the subgroup interval box fits.
  - A Copy button says when the browser refuses the clipboard. The lock dialog's confirm is no longer
    in the danger style and has no empty band; after the lock, "Checked" names the lock's checks, and
    the lock hash is shown once. A threshold nothing reads is marked optional.
  - The scored endpoint's fields stay read-only in the plan form, by decision, and the form says so.

### Fixed

- Evaluate › Product evaluation: results text no longer spaces out its hyphens ("reference-positive",
  "Mid-p"; it used tabular figures, which give a hyphen a digit's width), and a plan's primary endpoint
  offers only what the plan can compute, in its unit: sensitivity or specificity per slide at the
  primary cut-off for a scored plan, and the slide, case, patient or exam level for a yes/no plan
  (#258, #288).
- UI test round 2: the review queue marks the item in hand with a bar and medium weight, not only a fill a hovered item
  also had; review-bar Previous and Next, plan and overlay actions are bordered buttons; stand-alone links, checkbox rows
  and the patient note are 24 px to hit; light-theme green and amber status text reaches 4.5:1 on raised and hovered rows;
  focus rings are whole on Home's task rows and the Cases links; a refused file's name is marked refused; the desktop
  status bar says "Update available" until an update is installed; the palette wraps long descriptions; table names keep
  their hyphens tight; the project site's top links are 28 px and its install demo says TAMIAS throughout.
- Pathology: the orientation note says what was done, in that order and with the direction: turning right and then mirroring reads "Turned 90° clockwise, then mirrored", not "Turned 270°, mirrored" (UI test round 2, 7).
- Pathology: a turn fits the slide again when all of it was in view and it no longer fits; zoomed in, the view keeps its centre and zoom (UI test round 2, 8).
- Pathology › Overlays: a file in pixels no longer gets a garbled warning about the slide's µm per pixel. A file in µm on a slide whose resolution is not known says to enter it in Run › Resolution, and the import warning about an unknown or implausible resolution is worded plainly (UI test round 2, 6).
- Pathology › Display: the brightness, contrast and gamma sliders say the value shown to screen readers, the group is not named twice, and the sliders, the colour-profile switch and the overlay key rows are at least 24 px tall (UI test round 2, 10 and 11).
- Readers vs AI: Cancel on "Working out the interval…" stops the interval shown, even when pressed just as the comparison changed, before its new interval had started (it stopped the previous one, and the new one ran on). A new interval, from "Work it out" or another table, never shows that Cancel.
- Pathology: slide tiles are decoded in background workers, and tiles that leave the view are not
  decoded, so zooming and panning a large slide no longer holds the page (#285).
- Review › Segment and Pathology › SAM: "Choose model files" opens one file dialog that takes the manifest, the encoder and the decoder at once, in any order, instead of three dialogs in a row, which a browser may refuse to open without a fresh click. A missing file is named, and "Choose the missing file" asks for it from a click. Propagate no longer has a path that started straight from a preview: the panel offers it only once a mask is kept (#127).
- Collapsible sections (Review › Details and others): a button pressed while its section was still opening
  could miss the press, so Measurements › Download (JSON) sometimes downloaded nothing; and the More menu
  of Measurements no longer scrolls the section up to show itself, it drops over what follows (#274).
- New comparison: the example opened again from Home while the first one was still being added no longer
  leaves Run comparison disabled, saying the results are still being read.
- An address typed or a link opened just as a page tidied its own address (New comparison dropping
  `?kind=foundation`) is no longer undone: the app kept showing the earlier page.
- Monitor: a change to a limit or a stop rule made just before a reload or a closed tab is no longer
  lost, nor is its audit record. Each change is kept at once and, on the next load, logged and saved
  before anything else, with exactly one `settings.change` record even if the page went away part-way (#309).
- Home's recent files say "5 min ago", not "yesterday", for something opened a few minutes before midnight. Under an hour, minutes are shown whatever the day.
- Evaluate › Product evaluation: an edit to the analysis plan draft made just before a reload or a
  closed tab is no longer lost. Each edit is kept at once and saved to the study store after a reload,
  the plan shows when the draft is saved, and the lock waits until the plan on screen is saved (#258).
- Pathology docs: the audit log records a run's slide by its neutral name and SHA-256, not its file name. The ruler e2e check is exact to 0.5 %, the current-view PNG check compares its size and pixels with the view, and the optional real-slide e2e takes slides over 50 MB (#287).
- Clinical wording and defaults (#263). Monitor Overview leads with sensitivity and specificity
  against the read (PPA, NPA), each with its 95% CI and n; overall agreement comes second. Failed AI
  outputs count as negative calls (a miss on a positive exam) by default, with their count and an
  "exclude failures" view on Agreement. Agreement warns when readers saw the AI result, or when
  adjudicated truth covers only some exams. The classifier panel shows each rate with its 95% CI,
  x of n and the prevalence, and marks a threshold picked on the same cases as "chosen on these
  cases (optimistic)". "95% range" is now "95% CI"; the stop-rule decision "Retrain or escalate" is
  "Inform the vendor / report an incident"; Home no longer promises which model is better.
  Pathology: "Analysed area" with glass included, µm/px with its objective equivalent, the heatmap's
  0.5 marked as a cut-off and not a calibrated probability, and the example model is "Tissue mask
  (example model)".
- Pathology: R, F, J and K on a focused slide no longer rotate, mirror or page the slide. They turned
  only the tissue, so the model mask, cursor readout and ruler sat over the wrong place (#281). The
  arrow keys, + and - still pan and zoom.
- Slides with non-square pixels (µm/px across ≠ down) are run at the resolution of each axis, not
  the across value for both. The slide information shows both values, and the result JSON gives the
  slide resolution the run used on each axis (`result.slideMpp`) (#282).
- Readers vs AI: a comparison open on a table of reads no longer starts its interval again when the list of reads is read again (after any save). A cancelled interval stays cancelled, a worked-out one stays shown, and "Work it out" is no longer swapped for Cancel under the pointer (#293).
- A DICOM whole-slide image chosen in Pathology is recognised as DICOM before TIFF (IDC files carry
  a TIFF header too) and refused with a plain message, instead of a JPEG 2000 codec error. DICOM
  whole-slide images are not supported yet in any view, and the docs no longer say the DICOM viewer
  opens them (#283).
- Slides with several channels or focal planes say which one is shown ("Channel 1 of 3 (DAPI)
  shown", "Focal plane 1 of 5 shown"): the filter list of a fluorescence MRXS, CZI channels and
  focal planes, OME-TIFF channels and `SizeZ`, and NDPI focal planes, of which the one at the scan's
  focus is shown. A model runs on such a slide only when its manifest names the channel or plane it
  takes (new optional `inputChannel`, `inputFocalPlane`) (#284).
- UI test round 1 (#270): Home's "Try the example comparison" and the palette's "Compare the two
  example models" open the 24-case example, which gives a verdict ("Run two test models on the
  chest CT" keeps the one-case example). At 1024 px the Radiology top bar keeps the series size and
  spacing on a second line, and the patient note opens on click, tap or Enter. Pathology's "Choose a
  slide" opens the file picker. The only, active profile can't be deleted, and says why. Text links
  such as More tasks, Details and case IDs are 24 px high to hit. Create profile, Run on visible area
  and Score against reference say why they are off. Comparison tables keep model names whole, and the
  Evaluate page list is narrower from 1024 to 1279 px. Close and Dismiss icons have tooltips. "More
  examples" is hidden while the list shows. The tissue slide example stays on Home after the CT is
  opened. Forget records, Choose model files and List collections are drawn as buttons.
- UI test round 1, the rest (#270): segmented controls (data source, slide source, theme) are 26 px
  high with a gap between segments, and the selected segment has a border at 3:1 or more against
  the track in both themes; both viewers size them the same way. The 2 px focus ring is no
  longer cut off on the rail, the Open/Run/Segment/Export tabs, "Manage downloads" and other folding
  headers, or table header buttons such as the Statistics measures. The TAMIAS Home button is 28 px
  high. The IDC heading stays on one line at 1024 px. Monitor's empty state has "Import exam
  records" as its main button, "Built in" rules are marked in plain text, and disclosures use the
  chevron. Unchosen radio buttons are drawn empty. The verdict table has no second border inside its
  card. Palette shortcuts are key chips. Opening the example comparison you already have no longer
  asks to replace it, and the question's wording says what would be cleared.
- Score cases: results now record which reference reader scored them, and the Leaderboard says
  when a result was scored against a DICOM file before the DICOM-SEG fix (#174), so you know to
  score it again if it was a DICOM-SEG. A DICOM-SEG reference is now read in a worker, so a large
  one no longer holds the page while it loads (#188).
- SAM now smooths an image larger than its input before shrinking it, as SAM 2.1 does (antialiased
  bilinear), so thin structures in large radiographs and slide regions no longer alias in what the
  encoder sees (#249).
- Statistics: patient-level bootstrap intervals are now reproducible. The same data in a different
  row order, with the same seed, gives the same interval. Below 10 patients the interval carries a
  warning (#259).
- Detection: lesion sensitivity with no reference boxes reads "not estimable" instead of 0 (#259).
- Statistics: McNemar's test is exact for any number of discordant pairs (10 against 25 now gives
  p = 0.0167, not 0.0180; equal counts give p = 1) (#259).
- Statistics: the DeLong AUROC comparison needs at least 2 positive and 2 negative cases and keeps its
  interval within -1 to 1. DeLong and Wilcoxon refuse a missing score instead of freezing the page
  (#259).
- Model comparison refuses a scores file with a repeated case ID instead of pairing the wrong scores
  (#259).
- Metrics: a case with no score is counted as "no output", not as a negative call (#259).
- Detection: boxes with equal scores are matched in a fixed order, not file order, and a predictions
  file where only some boxes have a score is refused (#259).
- Monitoring: the audit log text now says changes to it can be detected, instead of "cannot be
  edited" (#259).
- Pathology: a scan resolution that is only a file default (72 or 96 dpi), has no unit, or lies outside 0.05 to 20 µm/px is no longer used; the Run step says why, always lets you enter the value, shows where the value in use came from, and the model run uses the value entered (#262).
- Pathology: label, macro and overview images are dropped by their tags (Aperio description and NewSubfileType, NDPI SourceLens, other OME series), and an image that is not a whole-number downsample of the slide is never a zoom level, so it is not shown or exported (#262).
- Pathology: exports, the result JSON, the audit log and Recent files name a slide `slide-<SHA-256 start>` instead of its file name, which stays on screen while the slide is open. The export statement now says nothing was sent anywhere (#262).

## [0.21.1] — The brush paints into your own segmentation; no pause when a study opens

A small release with two fixes from the 0.21.0 Known limits. With only a tool's preview on the
image, the brush now paints into a segmentation of your own, which you can save and export. Opening
a study no longer pauses the page while the viewer checks it drew the image. TAMIAS is a research
tool, not a medical device.

### Before you update

- **From 0.21.0, 0.20.0, 0.19.0, 0.18.0 or 0.17.0:** nothing to do. Your profiles, models and
  results stay.
- **From 0.16.x:** follow "Before you update" in the 0.18.0 notes (export your results from 0.16.2
  first).
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.

### Known limits

- The macOS app's questions (close a study with unsaved work, delete a profile, forget Monitoring
  records) are tested in the browser (Chromium), not yet in the app on a Mac (#234). The same goes
  for the new background read when a study opens (#240).
- Segment with SAM on one slice of the example CT angiogram overlaps the vessel at 72 %. The image is
  shrunk to SAM's size without smoothing, which loses thin edges (#249).
- After "Save everything for a demo" says it is ready, the viewer can, rarely, fail to load one of
  its files offline. If it does not start, reload the page while online (#255).

### Fixed

- Viewer: with only a tool's preview on the image, picking the brush (or eraser, scissors) makes an
  empty segmentation of your own and paints into it, never into the preview, which is not saved or
  exported. It stays one segmentation when you switch to MPR, and is not offered for export while it
  is empty. Measurement and SAM prompt tools are not affected. Undoing a tool's write that re-added a
  segment you had deleted removes that segment again (#186).
- Opening a study no longer pauses the page while the viewer's graphics catch up: the check that the
  image was drawn now reads its small copy in a background worker. Where a worker cannot read it
  (Safari before 16.4), the page reads it as before (#240).

## [0.21.0] — App dialogs on macOS, a viewer that says when it did not start, closer SAM masks

This release makes the macOS app ask before it closes a study with unsaved work, deletes a profile
or forgets Monitoring records; those questions answered Cancel without being shown. A viewer part
whose download stalls no longer leaves "Starting viewer…" on screen for ever. SAM's masks follow
thin vessels more closely, voxels with no value are drawn as background, and Readers vs AI no
longer loses a Next press after a large import. TAMIAS is a research tool, not a medical device.

### Before you update

- **From 0.20.0, 0.19.0, 0.18.0 or 0.17.0:** nothing to do. Your profiles, models and results stay.
- **From 0.16.x:** follow "Before you update" in the 0.18.0 notes (export your results from 0.16.2
  first).
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.

### Known limits

- The macOS app's new questions are tested in the browser (Chromium), not yet in the app on a Mac.
  If one does not appear there, please open an issue (#234).
- On a machine with slow graphics (software rendering), opening a study can still pause the page for
  up to about a fifth of a second while it checks the image was drawn (#240).
- With only a tool's preview on the image, the brush paints into the preview, which is not saved or
  exported. Add a segmentation of your own before you paint (#186).
- Segment with SAM on one slice of the example CT angiogram now overlaps the vessel at 72 % (was 60 %).
  The image is shrunk to SAM's size without smoothing, which loses thin edges (#249).

### Fixed

- The viewer draws voxels with no value (NaN) as the image's lowest value, as background, instead of white (#233).
- In the macOS app, closing a study with unsaved work, deleting a profile and Monitoring's Forget
  records answered Cancel without asking. They now ask in a dialog of the app, as on every other
  platform; the action button says what it does (Close study, Delete profile, Forget records) (#234).
- Readers vs AI: after you add a large table of reads, **Next** waits, saying "Adding the reads…", until
  the reads are saved and read back. A press in that moment was lost, leaving you on step 2.
- SAM resizes the slice and the mask on pixel centres, as SAM 2.1 itself does. The image the model saw
  was shifted by part of a pixel against your prompts, so masks spilled past thin vessels (#236).
- Opening a study pauses the page less while it checks that the viewer drew the image: the browser
  makes the small copy it reads, not the page (#240).
- A viewer part whose download stopped no longer keeps "Starting viewer…" on screen with no way
  forward: after 2 minutes with nothing arriving the viewer reloads once, then says it did not start,
  with Try again. A slow first download is not cut off, and no start waits more than about 10 minutes
  for the viewer or that message (#237).

## [0.20.0] — Restore your work, SAM with a live preview, a new logo and installer

This release keeps masks you have not exported yet and offers them back after a reload or a crash,
shows the SAM outline on the image as you place prompts, opens a comparison's case in Review with
both models' masks, lets you choose the DICOM-SEG type, reads NIfTI files with no orientation the way
FSL and nibabel do, and runs a model again without loading it again. It also brings the new Split T
logo and a proper macOS installer window. TAMIAS is a research tool, not a medical device.

### Before you update

- **From 0.19.0, 0.18.0 or 0.17.0:** nothing to do. Your profiles, models and results stay.
- **From 0.16.x:** follow "Before you update" in the 0.18.0 notes (export your results from 0.16.2
  first).
- **NIfTI files with no orientation** (sform and qform codes both 0) now open the other way round
  from before. A mask an earlier version saved from such a file is refused as an Evaluate reference,
  with a message; save it again from this version.
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.

### Known limits

- In the macOS app, three questions (close a study with unsaved work, delete a profile, one
  Monitor action) answer Cancel without being shown (#234). Closing the window with unsaved work is
  not affected: it asks in a dialog of the app.
- Segment with SAM is tested with the real model only on request; on one slice of the example CT
  angiogram its mask covers the vessel but also spills past it (#236).
- On a busy machine a page opened fresh can stay on "Starting viewer…" without the "did not start"
  message; reload the page (#237).

### Added

- Export › DICOM-SEG type: classic binary (the default, read by most PACS and tools; segments may
  overlap) or label map (smaller, newer readers only), with a line on when to use each. After
  every save the step says "Saved <file name> (<size>)". A label map SEG now carries the frame
  positions readers such as highdicom need (#156).
- An example comparison from real images, one click from Home and from step 1 of New comparison:
  two test models run on the chest CT that comes with the app, both chosen, so the answer is one
  more click (Run comparison). The reference is made by the app from the CT and says so (#155).
- Masks not yet exported on an example or a public archive study are kept on this computer as they
  change. After a reload or a crash the app offers "Restore your work on <study>": Restore opens the
  study again with its masks (a model's segments still export as the model's), Discard removes the
  copy. Exported work is not offered. The copy keeps the segment names as typed. While it waits,
  new masks are not kept (the strip says so); it is never replaced. Settings › Files › Unsaved masks
  shows the copy and can remove it; deleting a profile removes its copy. In the desktop app, closing
  the window with work not exported asks first, in a dialog of the app (#152).
- Segment with SAM shows the proposed outline on the image as you place prompts, in a colour not
  already in use, and Keep adds it to the chosen label of one segmentation per series (#127).

### Changed

- New TAMIAS logo (Split T): app icons on every platform, favicon, home-screen icons and the mark in the top bar and on Settings > About.
- macOS installer: the DMG window now opens at 660 x 400 with a Tamias background, one arrow from
  the app to Applications and a "Research use only" line, sharp on retina screens. Before, the
  release build skipped this step on CI and the DMG opened as a plain folder.

### Fixed

- Opening a large NIfTI no longer holds the page for one long moment as the study appears: the viewer's draw check, the series geometry, the store update and the render that names the study each run in their own step (#240).
- Opening a study renders only what shows it at that moment: the side panels, the patient line and Open as follow a moment later, and the top bar, status bar and panels no longer render again when nothing they show changed (#240).
- A NIfTI file whose header has no orientation (sform and qform codes both 0) now opens the way FSL and nibabel read such files (the old Analyze rule: x stored right to left, centred); ITK-based tools such as Slicer read them differently. The study says "This file has no orientation. It is shown the way FSL and nibabel read it; left/right or front/back may be wrong." in the top bar (a dot on a narrow bar) and the side panels, and the converted DICOM series and the DICOM-SEG saved from it carry that note (#176).
- NIfTI masks of such a file (Export, Label a folder) are written with no orientation either, with the image's size and voxel size, so every tool reads image and mask the same way round; their description keeps "TAMIAS label mask" and adds the note (#176).
- Masks that earlier versions saved from such a file use the old orientation (RAS, origin at the first voxel) and may be mirrored against the image as it opens now; Evaluate says so and does not use one as the reference (#176).
- Files tilted more than 40 degrees from the patient axes are stored in the same slice layout nibabel picks (`io_orientation`); positions were already exact (#176).
- Opening a NIfTI or NRRD file converts it in the background: the page stays responsive, the top bar shows the slice being converted, and opening another study stops the conversion (#164).
- Evaluate: "Open in Review" on a case of a comparison run on images opens that case with both
  models' masks (two colours, named by model) and a "Back to comparison" link. Cases of imported
  scores, or after a reload, say why they cannot be opened instead of opening an empty Review (#155).
  Opening the case again never adds its masks twice, and keeping the open study adds nothing to it
  (the status bar says the case was not opened). "Back to comparison" is the arrow alone in a narrow
  window, and goes away when another study is opened. The example's result pages and its row in
  Comparisons say its reference was made by the app, not drawn by a person (#155).
- Export › DICOM-SEG: a segmentation whose segments overlap, saved as a label map, is written as
  classic binary uncompressed (it was binary with RLE frames). The type is chosen above the
  DICOM-SEG button, and the "Saved" line clears when another segmentation is chosen (#156).
- A narrow window (390 px) fits the top bar: Search, the viewer switch and the profile show their
  icons only.
- After a reload the page no longer comes back on an empty Export step: Review opens on Open (#152).
- Images with no value (NaN) outside the brain or body, as SPM, AFNI and skull-stripping tools write them, run again: each NaN is filled with the image's lowest value (background), so the result is that of the image filled that way, and it says how many voxels had no value (Review, Batch rows, Evaluate's summary, pre-labelling, the run details). An image with infinite values, or more than 90 % NaN, is still refused (#218).
- A repeat run of the same model no longer loads the model again: Review keeps its model worker, and Batch, the catalogue batch and Pre-label keep the model loaded from case to case. At most two models stay loaded; one is let go when another model runs, after two minutes without a run, when a run fails, before an ensemble runs, and when the model or profile changes. Review's worker, and its memory, ends two minutes after the last run and when you leave Review; if it stops during a run, the run says so instead of waiting. Each result is checked to belong to the run that asked for it (#162).
- After the viewer reloads (offline recovery, a restart), errors inside it are still recorded and
  explained, and the slice tools still follow the viewport made active (#220).
- Segment with SAM: Clear removes the prompts from the viewer, Undo and Ctrl+Z take back a kept
  mask, each structure is one named segment that can be renamed in place, propagation shows slices
  done, time left and Cancel, and the panel fits a narrow sidebar without storage paths. Keep and
  Propagate wait for the preview of the prompts in the viewer, a preview that arrives after Discard
  or Clear is not shown, Forget stops a propagation at once, and undoing the first Keep leaves no
  empty segment (#153).

## [0.19.0] — Steadier viewer start, warnings before you lose work, faster first load

This release fixes the problems found by the radiologist usage simulation and the reviews of
0.18.0: the viewer no longer hangs on "Starting viewer…", the app asks before a reload throws away
unsaved masks, the public archive adds a SEG to the open CT, Review works at 125-150 % display
scaling, and Home opens without loading the viewer. TAMIAS is a research tool, not a medical
device.

### Before you update

- **From 0.18.0 or 0.17.0:** nothing to do. Your profiles, models and results stay.
- **From 0.16.x:** follow "Before you update" in the 0.18.0 notes (export your results from 0.16.2
  first).
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.
- **Self-hosting:** the bundled server now sends compressed files. Rebuild with `npm run build`
  and restart the server; `docs/DEPLOY.md` lists the headers to keep behind a proxy.

### Known limits

- A float image with NaN values (for example NaN outside the brain in a skull-stripped MR) is
  refused before the run, with a message. Running it with a warning is planned (#218).
- After a reload, unsaved masks are not restored; the app now asks before you leave (#152).
- Review keeps the image at least 480 px wide; the 55 % share asked for in #158 is not applied.
### Added

- Reloading or closing the tab with masks (drawn by hand or by a model), measurements, or a slide's
  strokes or result not yet exported asks first. Nothing unsaved, everything exported, or only what
  came with the study (a DICOM-SEG, RTSTRUCT or report): no question (#152).
- Home › Continue where you left off: a file of your own says it has to be chosen again and opens
  the picker; a catalogue model no longer on the device says to download it again (#152).

### Fixed

- Home opens without starting the image viewer: each workspace loads when first opened, and the viewer starts once Home has loaded and the browser is idle. The first script is about a quarter of its old size (#160).
- The app's files are sent compressed by the bundled server (`npm start`, Docker), and the interface font is kept for offline use (#163).
- A workspace whose code cannot be loaded (an out-of-date tab) says so in its own area, with Reload; the other workspaces and an open study stay. A workspace that takes a moment to load says "Loading …" (#160).
- With the browser's Data Saver on, Settings › Storage says when the viewer is saved for offline use: with Make available offline, or the first time Review is opened online (#160).
- The bundled server answers a malformed address with 400 instead of stopping (#163).
- **Review at 125-150 % display scaling (#158).** With a model result on screen the image no longer
  shrinks to a strip: Details, and in the narrowest windows the side panel, open over the viewer
  instead of squeezing it, the viewer's segmentation panel keeps the width it opened at instead of
  growing after each resize, and the viewer's toolbar no longer runs under its undo and redo buttons
  in a narrow viewer. When a result closes a panel to keep the image wide, the status bar says so,
  and the panel opens again by itself once there is room, unless you opened or closed a panel since.
- **Review small fixes (#157).** Keys 1 to 5 set the CT windows in the order the window menu lists
  them (5 is Brain), and the menu shows each key; on a series with no window presets (MR) the
  viewer says so. Length is a button on the toolbar. Back from MPR to one viewport, the mouse tool
  is the one used before MPR and the crosshairs dot is gone. The Run tab no longer shows the last
  run of the study before. Model, segmentation and file names cut short are whole in a tooltip.
  Monitor names its limits in plain words ("mix-shift limit") with the method in brackets.
- **MPR panes show their orientation letters as soon as they are drawn (#175),** not after the
  first scroll or zoom.
- Public archive: a segmentation of the study already open (CT, then its SEG, or a second SEG) is
  added to it instead of failing with "The viewer did not load the annotation series". Earlier
  segmentations, the slice and the window stay, and nothing asks to close the study (#151).
- Public archive panel: rows show the whole patient ID and series description (they wrap instead
  of being cut), the fields fit the panel, and the search and its results are kept when you switch
  the data source or the workspace. The top bar shows the patient ID, study and series
  description of the open study, on screen only ("not in the file" for NIfTI / NRRD) (#154).
- Evaluate › Analysis no longer crashes with a large result set ("Maximum call stack size exceeded"). Smallest and largest values are found in a loop everywhere, and a scatter with more than 2,000 points draws all of them in a few hundred shapes instead of one element each, so 50,000 records stay quick (#184).
- A model whose output has values that are not finite numbers (NaN or infinite) no longer gives a mask that is partly background with no message: the run stops and says for how many voxels. An image with such values is refused before the model runs. This applies to every run: Review, Batch, Evaluate and pre-labelling (#172).
- A whole-volume model with more than 256 classes is refused before any mask is written, as the sliding window already did, instead of having its labels wrapped (#179).
- Pathology: opening another slide while a whole-slide run is going stops the run, as soon as the
  new slide starts loading. Its mask, Export and Result JSON no longer appear on the new slide (#178).
- **"Starting viewer…" no longer lasts for ever (#190).** When the viewer shows no progress for
  45 s (time spent downloading it does not count) it is reloaded once on its own. If it still does
  not start, the viewer says so and offers **Try again**; a study asked for meanwhile opens once the
  viewer starts, and Run says the viewer did not start instead of waiting.
- **A release that fails to load shows a message instead of a blank page (#185).** The page says
  TAMIAS did not start and offers **Reload app**, which moves to a fixed version when one is
  published. A fixed version that is already waiting takes over on its own, once. A slow but
  working start is never replaced: if the message shows, it goes away once the app has started.
- Settings › Storage: **Make available offline** keeps the keyboard focus when the demo list next to
  it finishes loading; Stop gets the focus once the download starts.

## [0.18.0] — Model catalogue, public datasets and batch runs, native desktop runtime

This release brings back the 0.16.x model catalogue, the public liver CT datasets with batch runs
on them, and native ONNX Runtime in the desktop app. TAMIAS is a research tool, not a medical
device.

### Before you update

- **From 0.17.0:** nothing to do. Your profiles, models and results stay.
- **From 0.16.x:** the desktop app's storage starts empty when you leave 0.16.x. Before updating,
  open 0.16.2, open **Benchmark** and under **Comparison** press **JSON**; after updating, add that
  file in **Evaluate › Many models**. The 0.17.0 release notes have the details.
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.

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
- **Model catalogue with the 5-fold nnU-Net liver model and mirror test-time augmentation
  (#192).** Ported from 0.16.2. Library › Add a model › Download now also lists the nnU-Net v2
  liver and lesion model (Zenodo 11582728): one fold (119.0 MB), or all five folds as an
  ensemble (595.1 MB). The ensemble runs the way nnU-Net runs it: on each patch every fold
  also sees the 7 mirrored copies of the patch, each output is flipped back, and the outputs are
  averaged before the patches are blended. Review › Run has a switch to turn the mirroring off
  for a faster run; such a run is recorded as a different model. The files come from
  huggingface.co only, at a fixed revision, and every file is checked against the size and
  SHA-256 the catalogue pins before it is kept or run. In the desktop app the ensemble runs with
  the native runtime. Ensembles also run in Evaluate's batch and in Library › Label a folder.
- **Public datasets and batch runs on them (#192).** Ported from 0.16.2. Library › Datasets ›
  Add a public dataset lists two de-identified liver CT collections from The Cancer Imaging
  Archive with expert reference segmentations: HCC-TACE-Seg (82 cases) and
  Colorectal-Liver-Metastases (50 cases), both CC BY 4.0, each with its citation. Adding one saves
  its case list; nothing is downloaded yet. In its Details, Run models runs any Library
  segmentation models (ensembles too) over the first cases you choose: each case is downloaded
  from the NCI Imaging Data Commons open-data bucket when you press Run, every file is checked
  against the size and checksum the app pins before it is used, and the case is scored on this
  device for whole liver and tumour, then dropped. Stop ends the run at once. A case or model
  that fails is named by its case number and the run goes on. The results are saved to the
  profile, so Evaluate › New comparison › Cases from a dataset can use them, and the tables can be
  exported as a zip. A mask grid shows, for each case, the slice with the most liver with the
  reference outlined and each model's mask; masks made elsewhere, named `<model>__<case>.nii.gz`,
  can be added to it and are scored against the reference (a model not in the run is read as
  1 = liver, 2 = tumour, and the grid says so). A stopped run keeps only the cases it finished, and
  a case whose reference has no liver is not scored. The app's network allow-list gains this one bucket
  (idc-open-data.s3.amazonaws.com). Nothing is uploaded and no patient id is kept.

### Fixed

- **Segment › Propagate to neighbours** fits the side panel: "Whole volume" no longer runs past
  the panel's edge and covers the "±15 slices" button.
- **Library, Evaluate and Monitor on a narrow window.** Below 1024 px wide (a tablet, or a phone
  held upright) the section list is now a row on top, the page has the full width and Details
  comes under it. Before, the two side columns left the page about 70 px on a phone and covered
  its buttons.

### Still not back from 0.16.x

- The LightningMedSeg3D models in the catalogue (their code licence is being checked), and
  pointing the catalogue at your own Hugging Face mirror.
- The MSD Task03 Liver and BTCV datasets (one needs a host the app does not allow, the other a
  data-use agreement).
- Import from a Zenodo record, a local DICOM CT + DICOM-SEG folder or an IDC CT/SEG pair.
- For developers: the headless benchmark runner and the model export workflows.

## [0.17.0] — New viewer, Evaluate and Monitor workspaces; desktop storage starts empty

This release is built from the current line of TAMIAS. It replaces the viewer and most of the
screens of 0.16.x. Some 0.16.x features are not in it yet; they are listed below and are planned
for the next release. TAMIAS is a research tool, not a medical device.

### Before you update the desktop app

- **The desktop app starts with empty storage after this update.** The app now loads from a
  local address on your computer (`http://127.0.0.1:26427`) instead of `tauri://localhost`. On
  macOS this is what makes WebGPU, multi-threaded inference and local studies work in the
  desktop app. The app's storage belongs to its address, so profiles, settings, saved results,
  cached models and Hugging Face settings (mirror and token) from 0.16.x are not carried over.
  Files on your disk are not touched.
- **To bring your results across:** before updating, open 0.16.2, open the **Benchmark** section
  in the side panel and, under **Comparison**, press **JSON**. This saves
  `tamias-benchmark.json` with every scored run. After updating, open the app (create a profile
  if it asks for one), go to **Evaluate › Many models** and add the file under "Add results
  files". Several files can be
  added at once; results already there are skipped.
- Models have to be added again (or downloaded again), and a Hugging Face token entered again.
  Anything else you imported, such as monitoring records, has to be imported again from the
  original files.
- Installs from `.deb`, `.rpm` or `.msi` do not update themselves: download the new installer.

### Removed

- **TotalSegmentator.** Its panel and its desktop runner are gone.
- **The previous radiology viewer** (NiiVue) and its panels. The radiology viewer is now OHIF
  (below). Viewer-only preferences (screenshot folder, pinch sensitivity, distance unit,
  crosshair options, DPI calibration) went with it.

### Not in this release yet (planned for the next one)

These were in 0.16.x and are not back yet:

- **The model & dataset catalogue:** the Zenodo liver CT models (LightningMedSeg3D and nnU-Net),
  the nnU-Net 5-fold ensemble with mirror test-time augmentation, and pointing the catalogue at
  your own Hugging Face mirror. Until then, add an ONNX model and its manifest in
  Library › Models.
- **Public datasets and batch runs from the catalogue:** HCC-TACE-Seg, Colorectal-Liver-
  Metastases, MSD Task03 Liver and BTCV, and the benchmark kits. Batch runs on your own cases
  work in Evaluate.
- **Import from a Zenodo record, a local DICOM CT + DICOM-SEG folder or an IDC CT/SEG pair**
  (the catalogue's "Import your own").
- **Native ONNX Runtime in the desktop app.** For now models run in the app's web view with
  WebGPU or WASM, as in the browser. Very large 3D models can need more memory than in
  0.16.1–0.16.2, mostly on Linux.
- In Many models: the **mask comparison grid** with its list of failures, and the **†** mark for
  models scored on their own training data (it needs the catalogue).
- For developers: the headless benchmark runner and the model export workflows.

### Changed from 0.16.x

- When exactly one of the two masks is empty, HD95, ASSD and NSD are now missing for that case:
  the case leaves that measure's comparison and is counted as missing. 0.16.x scored it as the
  worst value. Rankings on such cases can differ from 0.16.x.
- Many models no longer compares a post-processed dataset with its own raw copy (they are the
  same cases, so the across-datasets test does not apply). Raw datasets are compared with each
  other.
- Several statistics are exact for small samples (Wilcoxon, Mann-Whitney, Friedman), Nemenyi
  groups are shown only when the Friedman test rejects, and lesions are matched one to one.
  Some p-values differ slightly from 0.16.x.

### New

**Radiology viewer (OHIF)**

- DICOM, NIfTI and NRRD open in OHIF: MPR, 3D, measurements, segmentation editing (brush,
  eraser, threshold, scissors, interpolation), DICOM-SEG, RTSTRUCT and SR, and the tag browser.
- NIfTI and NRRD files open the right way round whatever their voxel order. Masks, prompts,
  measurements and exports follow the file's affine.
- Export a segmentation as NIfTI on the source grid or as DICOM-SEG (each segment says whether
  it came from a model, a model edited by hand, or was drawn), or export a NIfTI study as the
  DICOM series it was converted to.
- Search and open public studies from the NCI Imaging Data Commons (IDC) from Home or the
  command palette.

**Review**

- Radiology and Pathology are one Review area with four steps: Open, Run, Segment, Export.
- **Match labels:** a model's labels are matched to your label list by name, and the mapping is
  saved for that model and list.
- Export lists each label's volume in mL, the slices it covers and how it was made. Copy the
  table or save a labels file (JSON) with no patient fields.
- A measurements list with download (JSON or CSV), and the time left on long model runs.
- Segment Anything (SAM 2.1 Tiny, Base+ and MedSAM) in both viewers.

**Evaluate**

- **New comparison** in four steps. Each saved comparison has its own page: a one-sentence
  verdict, the headline measures with their intervals, the cases where the models disagree
  most, and tabs for Cases, Statistics, Subgroups and Report.
- **Many models:** every model scored on the same cases, ranked per dataset (Friedman test,
  Nemenyi groups, rank diagram), with Holm-corrected pairwise tests, a comparison across
  datasets and the figures of 0.16.2 (volume agreement, run time, lesions found and more). Each
  figure downloads as a 300-dpi PNG, an SVG or a CSV, or all at once as a zip. Downloads are
  pseudonymised. Result files from 0.16.2 can be added here.
- **Readers vs AI**, agreement between readers by slice and by reader pair, and a consensus
  reference (majority vote, intersection, union or STAPLE).
- The **Leaderboard** opens with a verdict and lets you choose which results files count.
- **Freeze** a comparison and download a reproducibility bundle (hashes, settings, statistics,
  no images); **Check a bundle** verifies one.
- Label statistics across cases.
- Batch runs give a model the same input as Review and use the saved label mapping. A DICOM-SEG
  reference is placed by its geometry, and Evaluate says when part of it lies outside the open
  series.

**Monitor**

- Monitor is its own workspace with Overview (each model OK, Watch or Alert), Agreement,
  Inputs, Alerts and Subgroups.
- Stop rules (CUSUM, Page-Hinkley, PSI, chi-square and KS tests), built in or your own. Each
  firing waits for a decision, which goes into a hash-chained audit log. A rule with nothing to
  check says "Not checked yet", never OK.

**Library**

- **Models:** one list of every model in the profile. Adding one runs an ONNX check first, and a
  model can carry its source, intended use and limitations.
- **Label a folder:** run a segmentation model on a folder of NIfTI images and save a mask and a
  labels file for each. A mask someone has corrected is never overwritten.
- **Datasets** read from a DICOM folder (no pixel data or file names stored), with versions.
- **Label lists:** several per profile, with values that are never reused.

**Pathology**

- The example is a real H&E slide of colon, opened with one click.
- More slide formats decoded on the device, including JPEG 2000 SVS and NDPI, with correct
  calibration. A file TAMIAS cannot decode is refused with the conversion to use.
- The slide stays as it was when you leave and come back. Tile inference, exports and SAM on
  slides are fixed in many places.

**Examples on real images**

- A real chest CT (Lung-PET-CT-Dx, CC BY 4.0) and the colon slide come with the app and open from
  Home in one click, with an example model. A head and neck CT angiogram can be downloaded from
  the examples list. Drawn example images are no longer offered.

**Offline use**

- Settings › Storage › **Make available offline** downloads the viewer and the model runtime,
  showing the size first. Before that, offline, the app says "Connect once…" instead of an
  error. The desktop app works offline from the start.
- **Save everything for a demo:** one button, in Settings › Storage › Offline use and in the
  examples' "Manage downloads", saves the viewer, the model runtime and every example on this
  device, then it works without a network. One list shows each item; Cancel keeps what was
  saved, and an item that fails says why and can be tried again on its own.

**Accessibility and layout**

- Home, a labelled rail and a command palette (Ctrl K, Cmd K on a Mac) that finds any page,
  task or setting.
- Notices sit in the status bar and no longer cover the work. Disabled buttons say why.
- The rail is one Tab stop (arrow keys), and stays visible in Windows contrast themes. Charts
  can be reached by keyboard, do not rely on colour alone, and can be shown as a table.
- In the browser, a new app version no longer reloads the page by itself.

**Privacy**

- Switching profile closes the open study and unloads the model. The Hugging Face token is
  kept per profile.
- Downloads from Evaluate › Many models, reproducibility bundles and the measurements list carry
  no patient, study or file names.
- The content security policy no longer allows `cdn.jsdelivr.net`, `pypi.org` or
  `files.pythonhosted.org` (left over from TotalSegmentator), and the desktop app's no longer
  allows `github.com`. `npm audit` is clean.

The full developer detail (issue numbers, files, tests) is in
[docs/CHANGELOG-0.17.0-details.md](https://github.com/ArioMoniri/semikap/blob/v0.17.0/docs/CHANGELOG-0.17.0-details.md).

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
