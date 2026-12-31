#!/bin/sh
# Download the openly licensed real slides the opt-in tests read
# (TAMIAS_REAL_SLIDES=<folder>), check their SHA-256, and write the reference
# values the tests compare with (made with tifffile and OpenSlide, not TAMIAS).
#   sh scripts/real-slides/fetch.sh <folder>
# Needs curl, sha256sum, Python 3 with numpy, tifffile (imagecodecs),
# openslide-python and openslide-bin. None of these files is committed.
set -eu
DIR=${1:?folder}
HF=https://huggingface.co/datasets/erikgabr/wsi-testdata/resolve/main
get() { [ -f "$2" ] || curl -sSL --create-dirs -o "$2" "$HF/$1"; }
# 3DHISTECH MRXS CMU-1, brightfield. CC0 1.0 (OpenSlide test data). 539 MB in 25 files.
for f in Index.dat Slidedat.ini $(seq -f 'Data%04g.dat' 0 22); do get "mirax/CMU-1/CMU-1/$f" "$DIR/hf-erikgabr/mirax/CMU-1/$f"; done
get mirax/CMU-1/CMU-1.mrxs "$DIR/hf-erikgabr/mirax/CMU-1.mrxs"
# Leica SCN Leica-1, brightfield, one image. "Freely distributable" (credit Yves Sucaet;
# OpenSlide test data): used here only, never committed. 292 MB.
get scn/scn1/Leica-1.scn "$DIR/hf-erikgabr/scn/Leica-1.scn"
echo "63a3c00fef5215497a9725cf19092a93f7f5ff855ce8561af74b087631831a97  $DIR/hf-erikgabr/scn/Leica-1.scn" | sha256sum -c -
# Ventana-1.bif: human liver, trichrome, VENTANA DP 200. CC0 1.0, credit PathAI
# (OpenSlide test data; the mirror's metadata.json gives source and licence). 227 MB.
f="$DIR/hf-erikgabr/ventana_bif/Ventana-1.bif"
get ventana_bif/Ventana-1/Ventana-1.bif "$f"
echo "2eb05cd8f628c36408c3fde09beeeebaaae90181c4f840d5475ec7594bdcbbb6  $f" | sha256sum -c -
python3 "$(dirname "$0")/frame_ref.py" "$DIR"
python3 "$(dirname "$0")/bif_ref.py" "$f" "$DIR/hf-erikgabr"
