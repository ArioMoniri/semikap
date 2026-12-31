#!/bin/sh
# Download the openly licensed real slides the opt-in tests read
# (TAMIAS_REAL_SLIDES=<folder>), check their SHA-256, and write the reference
# values the tests compare with (made with tifffile, not TAMIAS).
#   sh scripts/real-slides/fetch.sh <folder>
# Needs curl, sha256sum, Python 3 with numpy and tifffile (imagecodecs).
# None of these files is committed.
set -eu
DIR=${1:?folder}
HF=https://huggingface.co/datasets/erikgabr/wsi-testdata/resolve/main
mkdir -p "$DIR/hf-erikgabr/ventana_bif"
# Ventana-1.bif: human liver, trichrome, VENTANA DP 200. CC0 1.0, credit PathAI
# (OpenSlide test data; the mirror's metadata.json gives source and licence). 227 MB.
f="$DIR/hf-erikgabr/ventana_bif/Ventana-1.bif"
[ -f "$f" ] || curl -sSL -o "$f" "$HF/ventana_bif/Ventana-1/Ventana-1.bif"
echo "2eb05cd8f628c36408c3fde09beeeebaaae90181c4f840d5475ec7594bdcbbb6  $f" | sha256sum -c -
python3 "$(dirname "$0")/bif_ref.py" "$f" "$DIR/hf-erikgabr"
