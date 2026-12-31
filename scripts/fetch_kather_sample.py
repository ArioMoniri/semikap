#!/usr/bin/env python3
"""
Download a seeded, class-balanced sample of CRC-VAL-HE-7K patches (Kather et
al. 2018, NCT-CRC-HE, CC BY 4.0, https://zenodo.org/records/1214456) from the
Hugging Face dataset viewer of the 1aurent/NCT-CRC-HE mirror, for the opt-in
model-accuracy test tests/pathology.model-catalog.real.test.ts. Nothing is
committed: the patches go to the folder you name.

  python3 scripts/fetch_kather_sample.py --out /tmp/kather --per-class 20

Writes <label>_<row>.jpg (224 x 224 px, 0.5 µm/px) and labels.json.
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import random
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "https://datasets-server.huggingface.co/rows?dataset=1aurent/NCT-CRC-HE&config=default&split=CRC_VAL_HE_7K"
REVISION = "97765ecb14bf11ce7bb8779a1097d187844a67cb"


def get(url: str) -> bytes:
    """GET with a pause and retries: the dataset viewer answers 429 to bursts."""
    req = urllib.request.Request(url, headers={"User-Agent": "tamias-test-data"})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 5:
                raise
            time.sleep(5 * (attempt + 1))
    raise RuntimeError("unreachable")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--per-class", type=int, default=20)
    ap.add_argument("--seed", type=int, default=372)
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    first = json.loads(get(f"{API}&offset=0&length=1"))
    names = first["features"][1]["type"]["names"]
    total = first["num_rows_total"]
    rows: list[tuple[int, int]] = []
    src: dict[int, str] = {}
    for off in range(0, total, 100):
        page = json.loads(get(f"{API}&offset={off}&length=100"))
        rows += [(r["row_idx"], int(r["row"]["label"])) for r in page["rows"]]
        src.update({r["row_idx"]: r["row"]["image"]["src"] for r in page["rows"]})
        time.sleep(0.5)
    rng = random.Random(a.seed)
    picked: list[tuple[int, int]] = []
    for k in range(len(names)):
        of_k = [r for r in rows if r[1] == k]
        picked += rng.sample(of_k, min(a.per_class, len(of_k)))
    out = []
    for idx, k in sorted(picked):
        name = f"{names[k]}_{idx}.jpg"
        (a.out / name).write_bytes(get(src[idx]))
        out.append({"file": name, "label": names[k], "row": idx})
    (a.out / "labels.json").write_text(
        json.dumps({"dataset": "1aurent/NCT-CRC-HE", "revision": REVISION, "split": "CRC_VAL_HE_7K", "license": "CC-BY-4.0",
                    "source": "https://zenodo.org/records/1214456", "classes": names, "patches": out}, indent=1)
    )
    print(f"{len(out)} patches in {a.out}")


if __name__ == "__main__":
    main()
