# TAMIAS: Pathology mode

Whole-slide image viewing, tile-based ONNX inference and Segment Anything
(SAM) for non-DICOM slides, in the browser and without upload. Research use
only; not for diagnostic use.

Switch to it with **Pathology** in the header. The sidebar has these
sections: Slide, Examples, Model, Inference, SAM, Tools, Export and Slide
info. Errors from any section (an unreadable slide, a failed SAM download)
appear in a red box at the top of the sidebar until dismissed.

DICOM whole-slide images are not opened here; they belong to the DICOM
viewer. This view uses OpenSeadragon for everything else.

## What works

| Capability | Notes |
|---|---|
| Pyramidal viewer (pan, zoom, fit, 1:1, reset) | OpenSeadragon with an in-memory tile bridge; no tile ever touches the network |
| OME-TIFF, pyramidal TIFF, Aperio SVS, Hamamatsu NDPI | Pyramids as a top-level IFD chain or as SubIFDs (OME-TIFF 6); 2× and 4× level steps |
| PNG and JPEG | Single level |
| Scan resolution (µm/px) | Read from OME-XML, the Aperio description or the TIFF resolution tags; otherwise from a sidecar or entered by hand |
| Cursor readout | Level-0 pixel and µm position |
| Ruler | Drag with **Measure**; the line and its length stay until the next measurement, **Reset** or a new slide |
| Brush and eraser | Six labels, radius 1 to 256 px, 16-step undo, **Clear all** |
| Tile inference | Segmentation, classification, heatmap and detection models, on the whole slide or on the visible area |
| SAM | SAM 2.1 Tiny, SAM 2.1 Base+, MedSAM, SAM 3, custom URLs or local files; region, point and box prompts |
| Export | Overlay PNG, label-mask PNG, result JSON, brush mask, SAM mask, current view PNG |
| Audit log | Inference and SAM runs are recorded locally with the model SHA-256 |

## Quick start with the example kit

1. Open **Examples** and click **Download examples (about 220 KB)**. The kit
   is fetched once from the repository into browser storage (OPFS).
2. Click **Load example slide and model**. This opens a 512 × 512 synthetic
   H&E image at 0.5 µm/px (from its sidecar) and a 448-byte tissue-mask
   model.
3. Click **Run on whole slide** in **Inference**. Pixels darker than the
   ImageNet mean are painted green. The model is a pipeline check, not a
   tissue detector.
4. Use **Export** to save the result.

## Opening your own slides

Click **Open slide** or drop a file on the Slide section. The format is
detected from the file content, so the extension does not matter.

| Format | How it is read | Resolution source |
|---|---|---|
| OME-TIFF (`.ome.tif`) | geotiff.js; levels from the IFD chain or SubIFDs | OME-XML `PhysicalSizeX/Y` (converted from mm or nm when given) |
| Pyramidal TIFF (`.tif`) | as OME-TIFF | `XResolution`/`YResolution` with `ResolutionUnit` cm or inch |
| Aperio SVS (`.svs`) | TIFF path; the label and macro images are skipped | `MPP = …` in `ImageDescription` |
| Hamamatsu NDPI (`.ndpi`) | TIFF path, files under 4 GB | resolution tags |
| PNG, JPEG | decoded once with `createImageBitmap` | sidecar or manual entry |

A slide file is held in browser memory while it is open. If a file cannot be
opened, the error says why, the current slide stays on screen, and TIFF-family
failures include a conversion recipe:

```sh
bioformats2raw input.svs out.zarr
raw2ometiff out.zarr out.ome.tif
```

or in QuPath: File > Export > OME-TIFF.

### Scan resolution

Models and the ruler need the scan resolution in µm per pixel. The Slide
info section shows where it came from: the slide file, a sidecar, or manual
entry. When the file has none, the Inference section asks for it (typical
values: 0.25 µm/px at 40×, 0.5 at 20×, 1.0 at 10×) and the run buttons stay
disabled until it is entered. The example kit supplies it with a sidecar
JSON (`{"mpp": 0.5}`).

## Models

A pathology model is an ONNX file plus a JSON manifest. Load them in the
**Model** section with **Model .onnx** and then **Manifest .json**, or drop
both files together. A rejected manifest shows the first problem found and
leaves the previous model loaded.

```json
{
  "name": "Tissue mask",
  "version": "0.0.1",
  "license": "Apache-2.0",
  "mpp": 1.0,
  "patch": [256, 256],
  "stride": [256, 256],
  "channelOrder": "rgb",
  "normalization": { "type": "imagenet", "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225] },
  "output": {
    "type": "segmentation",
    "labels": { "0": "background", "1": "tissue" },
    "colors": { "1": "#22c55e" }
  },
  "preferredEP": "auto",
  "sha256": "optional 64-character hex digest of the .onnx file"
}
```

| Field | Required | Rules |
|---|---|---|
| `name`, `version`, `license` | yes | non-empty strings |
| `mpp` | yes | µm/px the model was trained at; the slide is resampled to it |
| `patch` | yes | `[width, height]` in whole pixels at `mpp` |
| `stride` | yes | whole pixels, positive, not larger than `patch`; smaller than `patch` gives overlap |
| `channelOrder` | yes | `rgb` or `bgr` |
| `normalization` | yes | `none`, `imagenet` (with `mean` and non-zero `std`) or `minmax` |
| `output.type` | yes | `segmentation`, `classification`, `detection` or `heatmap` |
| `output.labels` | not for heatmap | at least one `"index": "name"` entry |
| `output.colors` | no | `"index": "#rrggbb"`; uncoloured labels get a fixed palette, the same on screen and in exports |
| `output.color`, `output.label` | heatmap only | colour (`#rrggbb`) and name of a score of 1.0 |
| `preferredEP` | no | `auto`, `webgpu`, `webnn` or `wasm` |
| `sha256` | no | if present, the ONNX file must match it |

### Expected model outputs

The model receives `[1, 3, patch_h, patch_w]` float32.

- **segmentation**: `[1, classes, H, W]`; the argmax is stitched into a
  label map. Where patches overlap, the later patch wins.
- **classification**: one logit vector per patch; the overlay fills each
  patch with its class and the JSON lists every patch with its softmax
  probability.
- **heatmap**: `[1, 1, H, W]` scores in 0 to 1, or one score per patch;
  overlapping patches are averaged.
- **detection**: rows of `[x, y, score, label?]` in patch pixels; each
  detection is listed in the JSON at level-0 coordinates and drawn as a
  5-pixel marker.

## Running inference

- **Run on whole slide** covers the full slide.
- **Run on visible area** covers only what is on screen, which is how to
  analyse part of a large slide.

The slide is read at the model's resolution, one patch at a time, from the
coarsest pyramid level that is still at least as detailed. Patches at the
slide edge are padded, not stretched. Progress is shown per patch. When the
run finishes the result is drawn over the slide and the Export section opens.

Results are limited to 16 384 × 16 384 pixels at the model's resolution
(about 16 mm at 1 µm/px). Larger requests are refused with a message to zoom
in and run on the visible area.

## SAM

1. In **SAM**, download a checkpoint (SAM 2.1 Tiny is the smallest, about
   59 MB) or use **Custom URL** or **Local manifest and ONNX files**.
   Downloads come from Hugging Face and are cached in browser storage.
2. Choose a region size (512 to 8192 px), click **Place region**, then click
   the slide. The region is a square around the click, kept inside the
   slide and drawn as a dashed rectangle.
3. Click **Encode region**. The region is resampled to the encoder input
   (1024 px for SAM 1 and 2).
4. Add prompts: **Point** (click to include, shift-click to exclude) or
   **Box** (drag). **Text** appears only for checkpoints that accept text.
   Prompts outside the region are ignored.
5. **Generate mask** shows a blue preview with the predicted IoU. **Keep
   mask** turns it green and makes it available in Export; **Discard**
   drops it.

Only one kept SAM mask exists at a time; keeping a new one replaces it.
The mask resolution is the encoder input size over the region, so a 4096 px
region gives one mask pixel per 4 slide pixels. Local files cannot carry the
`.onnx_data` weight sidecars that SAM 2.1 and SAM 3 exports use; load those
by URL.

See [SAM.md](SAM.md) for the manifest format and compatible exports.

## Tools

- **Pan**: drag to move, wheel to zoom.
- **Measure**: drag to draw a line; the length is shown in µm (or pixels
  without a resolution) in the lower left.
- **Brush** and **Eraser**: paint labels 1 to 6 on the slide. The brush
  layer covers the whole slide at up to 4096 px on its long edge, so on a
  100 000 px slide one brush pixel is about 25 slide pixels.
- **Zoom in**, **Zoom out**, **Fit**, **1:1** (one slide pixel per screen
  pixel) and **Reset** (fit and clear the measurement; overlays and
  painting stay).

## Export

Each export downloads a file (or asks where to save it in browsers with the
File System Access API). File names are
`<slide>__<model>__<UTC time>__<part>` with only letters, digits, `.`, `_`
and `-`. Every JSON file carries `"researchUseOnly": true` and the statement
"Research use only. Not for diagnostic use."

| Button | Files |
|---|---|
| Overlay PNG | the result in the colours shown on screen |
| Label mask PNG (score map PNG for heatmaps) | 8-bit greyscale; pixel value = class index (or score × 255) at the model's resolution |
| Result JSON | slide size and resolution with its source, model name, version, licence, SHA-256, settings, labels and colours, the covered region, provider, duration, per-label pixel counts, classification or detection records, the measurement, and the names of the PNG files |
| Brush mask and measurement | greyscale PNG with the brush labels (if anything was painted) and a JSON with its placement on the slide and the measurement |
| SAM mask PNG and JSON | 0/255 mask over the SAM region, with the region, model name and prompts |
| Current view PNG | the viewer as shown, including overlays |

The result PNGs cover the region in the JSON (`result.roi`, level-0 pixels)
at `result.mpp`.

## Limits

- Slides are read into browser memory; very large SVS or NDPI files may
  exceed what the browser allows. Inference also gives the worker its own
  copy of the file.
- JPEG 2000 compressed slides (some Aperio scanners), NDPI files over 4 GB,
  and CZI, MRXS and SCN files must be converted to OME-TIFF first.
- Only the first image series and the first Z-plane are shown; there is no
  focal-stack or channel selection.
- There is no stain normalisation.
- Segmentation overlap is last-write-wins (no soft blending).
- The model overlay and the SAM overlay each hold one result; a new run
  replaces the previous one.

## Privacy

No upload and no server. Slides, models and results stay on the device.
The only network requests are the ones you start: the example kit from
`raw.githubusercontent.com` and SAM checkpoints from Hugging Face. The
local audit log records slide names, model SHA-256, provider and timing,
never image data.
