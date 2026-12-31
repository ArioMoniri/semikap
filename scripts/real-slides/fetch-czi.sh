#!/bin/sh
# A real JPEG XR CZI for the opt-in test (TAMIAS_REAL_SLIDES=<folder>):
# SurGen SR1482_40X_HE_T015_01.czi, H&E, ZEISS Axioscan, 140 MB, CC BY 4.0
# (EMBL-EBI BioImage Archive S-BIAD1285, doi:10.6019/S-BIAD1285). Not committed.
#   sh scripts/real-slides/fetch-czi.sh <folder>
# Needs curl, sha256sum and Python 3 with numpy and pylibCZIrw.
set -eu
DIR=${1:?folder}
mkdir -p "$DIR/bia-surgen"
f="$DIR/bia-surgen/SR1482_40X_HE_T015_01.czi"
[ -f "$f" ] || curl -sSL -o "$f" https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/285/S-BIAD1285/Files/SR1482_WSIs/SR1482_40X_HE_T015_01.czi
echo "1580ffcad02228509f093308a1beaa19c8923893a78db7b1b908f3902b980be3  $f" | sha256sum -c -
python3 "$(dirname "$0")/czi_ref.py" "$DIR"
