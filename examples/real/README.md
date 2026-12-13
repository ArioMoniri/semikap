# Real example images

Images in this folder are real, public, de-identified research images with an open licence that
allows redistribution with attribution. Nothing here comes from a hospital system and nothing here
names a person. [`SOURCES.json`](SOURCES.json) holds, for each image, the archive's record of its
series, the licence evidence, the derivation and the hashes; `tests/real-example-ct.test.ts` checks
the files against it.

The chest CT is the radiology example that comes with the app (issue #143): Home's "CT scan", the
empty viewer's "Open the example" and the first row of Review › Radiology › Open › Examples open it,
with the credit line below shown next to each. It is described in one place,
[`src/lib/fs/shipped-example.ts`](../../src/lib/fs/shipped-example.ts).

| File | Size | What it is | Licence |
|---|---|---|---|
| [`chest_ct.nii.gz`](chest_ct.nii.gz) | 2.35 MB (2,467,347 bytes) | Chest CT with contrast, 256 × 196 × 41 voxels at 1.32 × 1.32 × 5 mm | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

## chest_ct.nii.gz

**What it is.** An axial CT of an adult chest with intravenous contrast, from the lung apices to the
upper abdomen: both lungs, the heart and great vessels, ribs, spine and the dome of the liver. A
mass is visible in the right lung. Values are Hounsfield units (int16), so soft-tissue, lung and
bone windows all work.

**Where it comes from.** One CT series of the collection **Lung-PET-CT-Dx**, published by The Cancer
Imaging Archive (TCIA) and served by the NCI Imaging Data Commons (IDC):

- Collection id `lung_pet_ct_dx`, DOI <https://doi.org/10.7937/TCIA.2020.NNC2-0461>
- Series instance UID `1.3.6.1.4.1.14519.5.2.1.6655.2359.301330195619744755334771962993`
  (52 slices of 512 × 512 at 0.66 × 0.66 × 5 mm, standard kernel, 140 kV)
- IDC release v25, read on 2026-12-13

**Licence.** Creative Commons Attribution 4.0 International,
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). IDC states the licence for each series;
this series and all 2,606 series of the collection are CC BY 4.0 (the records are in
`SOURCES.json` under `idc`). The collection page on TCIA could not be opened from the machine that
built the file, so a person should open the DOI once and confirm it names CC BY 4.0 with no further
condition.

**Attribution.** Use this text wherever the image is shown or passed on:

> Chest CT from the collection Lung-PET-CT-Dx (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer
> Imaging Archive, https://doi.org/10.7937/TCIA.2020.NNC2-0461), obtained from the NCI Imaging Data
> Commons. Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Changes were
> made: one CT series was converted from DICOM to NIfTI; values below -1024 HU (padding outside the
> round field of view) were set to -1024 HU; the slices were cropped to rows 56-447 of 512 (the body
> and the table top), 41 of the 52 slices were kept (the six lowest and the five highest, which
> include the chin, were left out), and each 2 x 2 in-plane block was averaged to one voxel.

Where space is short (a row in a list): "Chest CT: Lung-PET-CT-Dx (Li et al. 2020, TCIA) via NCI
Imaging Data Commons, CC BY 4.0, modified." with a link to this page.

The creators of the collection, TCIA and IDC do not endorse TAMIAS or this use.

**Citations.**

- The data: Li, P., Wang, S., Li, T., Lu, J., HuangFu, Y., & Wang, D. (2020). A Large-Scale CT and
  PET/CT Dataset for Lung Cancer Diagnosis (Version 5) [Dataset]. The Cancer Imaging Archive.
  https://doi.org/10.7937/TCIA.2020.NNC2-0461
- The archive it was read from: Fedorov, A., et al. (2023). National Cancer Institute Imaging Data
  Commons: Toward Transparency, Reproducibility, and Scalability in Imaging Artificial Intelligence.
  RadioGraphics, 43(12). https://doi.org/10.1148/rg.230180
- The archive that published it: Clark, K., et al. (2013). The Cancer Imaging Archive (TCIA):
  Maintaining and Operating a Public Information Repository. Journal of Digital Imaging, 26(6),
  1045-1057. https://doi.org/10.1007/s10278-013-9622-7

**How the file was derived.** `scripts/build_real_example_ct.py` does all of it and nothing else:

1. Downloads the 52 DICOM files of the series from IDC's public bucket and checks each against the
   MD5 the bucket reports.
2. Converts the stored values to Hounsfield units (rescale slope 1, intercept -1024) and sorts the
   slices from feet to head.
3. Sets values below -1024 HU to -1024 HU. The scanner fills the corners outside its round field of
   view with -3024; -1024 is air.
4. Crops each slice to rows 56 to 447 of 0-511 (the body and the top of the table). All 512 columns
   are kept, because the arms reach both edges.
5. Keeps slices 6 to 46 of 0-51 (41 slices, 205 mm). The six lowest slices show only upper abdomen.
   The five highest show the shoulders and the chin; leaving them out keeps any part of the face
   out of the file.
6. Averages each 2 × 2 in-plane block to one voxel (integer mean, halves rounded up). Slices are not
   resampled and nothing is smoothed.
7. Writes NIfTI-1: int16 Hounsfield units, no intensity scaling, scanner-space affine from the DICOM
   geometry (voxel axes to the patient's left, to posterior and to the head, as in the DICOM
   series), gzip with a zeroed timestamp.

Result: 256 × 196 × 41 voxels, 1.316406 × 1.316406 × 5 mm, -1024 to 3071 HU, 2,467,347 bytes.

| | SHA-256 |
|---|---|
| `chest_ct.nii.gz` | `c128ef26a830ae19bd38961d3aaca094cca5976f37fb0ee0d14f397e4bf8d6e2` |
| the NIfTI inside (gunzipped) | `718ef628a416f5da64d73a6456b7afcefafcd4809634c889d8cd7201b0fef5fb` |

**To build it again** (needs Python 3.10 or later with numpy and pydicom, and network access to
IDC; the app itself never runs this):

```sh
python3 -I scripts/build_real_example_ct.py --check     # build, compare with SOURCES.json, write nothing
python3 -I scripts/build_real_example_ct.py             # build and write examples/real/chest_ct.nii.gz
python3 -I scripts/build_real_example_ct.py --idc-record   # print IDC's current records for the series
```

`--check` compares the hash of the NIfTI bytes. The hash of the `.nii.gz` can differ between zlib
builds; that is reported, not treated as a failure. Add `--cache DIR` (a folder outside the
repository) to keep the downloaded DICOM files, and `--previews DIR` to write three PNG previews.

**Identifiers.** The file is NIfTI, which has no patient fields. Its free-text header fields are
empty except the description "CT chest, IDC Lung-PET-CT-Dx, CC BY 4.0, modified"; it has no header
extension, and the gzip container carries no file name or time. The source DICOM headers say the
archive removed the patient identity (DICOM PS 3.15 Annex E) and shifted the dates. No DICOM file
is in the repository. `SOURCES.json` holds the collection id and the study and series instance UIDs,
which are the public citation. The collection's pseudonym for the person and the archive's fields
about the person and the day of the examination are left out of it on purpose, and a test fails if
one is added.

**Related data in the same archive, not shipped.** Both are CC BY 4.0 and listed under `related` in
`SOURCES.json` with their identifiers and citations:

- A DICOM-SEG of the lungs for this series, made by an nnU-Net model
  (BAMF AIMI Annotations, https://doi.org/10.5281/zenodo.8345959). It is stored with its rows in
  the opposite direction to the CT, so it has to be converted with its own geometry and then
  cropped and averaged like the CT.
- A DICOM SR with the tumour bounding boxes drawn for this series
  (Lung-PET-CT-Dx-Annotations, https://doi.org/10.5281/zenodo.16989819).

**With the test kit's threshold model** (`examples/threshold_seg.onnx`), as checked in
`tests/real-example-ct.test.ts`:

- With its own manifest `examples/threshold_seg.json` (1 mm grid, min-max 0 to 255, so the cut is at
  127.5 HU): 108,414 voxels, 939.4 mL, 5.3% of the volume. It marks bone and the contrast-filled
  heart chambers and vessels.
- On the image's own grid with the 150 HU window of `examples/offline/threshold_demo.json`
  (spacing 1.316406 × 1.316406 × 5, patch 64 × 64 × 32): 89,644 voxels, 776.7 mL, 4.4%, exactly the
  voxels over 150 HU. A 64 × 64 × 64 patch, taller than the 41 slices, gives the same 89,644 voxels:
  the volume is padded to the patch and the padding is cropped again (#148,
  `tests/sliding-window-real-images.test.ts`).
