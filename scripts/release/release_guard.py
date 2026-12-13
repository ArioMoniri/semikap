#!/usr/bin/env python3
"""Refuse a desktop release that could replace a newer published one.

  python3 scripts/release/release_guard.py --tag v0.17.0 [--package-json package.json] [--releases releases.json]

releases.json = `gh api --paginate repos/<repo>/releases?per_page=100` output. Without it the
check against published releases is skipped (used only by the unit test).

Exit 0 when all of these hold, else print the reason and exit 1:
  - the tag is vX.Y.Z;
  - X.Y.Z equals package.json's version;
  - X.Y.Z is greater than every published (non-draft, non-prerelease) vX.Y.Z release, or equal to
    the highest one (a re-run of the release being made, which the workflow un-drafts before
    the publish job runs).
Installed apps only take a strictly higher version, so publishing a lower one as latest would
leave every newer install without updates.
"""
import argparse
import json
import re
import sys

SEMVER_TAG = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")


def parse_tag(tag: str):
    m = SEMVER_TAG.match(tag)
    return tuple(int(x) for x in m.groups()) if m else None


def highest_published(releases) -> str:
    best = None
    for r in releases:
        if r.get("draft") or r.get("prerelease"):
            continue
        v = parse_tag(r.get("tag_name", ""))
        if v and (best is None or v > best[0]):
            best = (v, r["tag_name"])
    return best[1] if best else ""


def check(tag: str, package_version: str, releases=None):
    """Return (ok, message)."""
    v = parse_tag(tag)
    if not v:
        return False, f"'{tag}' is not a vX.Y.Z tag"
    if tag[1:] != package_version:
        return False, f"{tag} does not match package.json version {package_version}"
    if releases is None:
        return True, f"{tag} matches package.json"
    top = highest_published(releases)
    if not top:
        return True, f"{tag}: no published release yet"
    if v > parse_tag(top):
        return True, f"{tag} is above the latest published release {top}"
    if tag == top:
        return True, f"{tag} is the latest published release (re-run)"
    return False, f"{tag} is not above the latest published release {top}"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True)
    ap.add_argument("--package-json", default="package.json")
    ap.add_argument("--releases")
    a = ap.parse_args()
    with open(a.package_json, encoding="utf-8") as f:
        version = json.load(f)["version"]
    releases = None
    if a.releases:
        with open(a.releases, encoding="utf-8") as f:
            releases = json.load(f)
    ok, msg = check(a.tag, version, releases)
    print(msg if ok else f"::error::{msg}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
