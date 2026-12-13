#!/usr/bin/env python3
"""Checks that stop a desktop release from replacing a newer or finished one.

Installed apps only take a strictly higher version, and they trust whatever latest.json the
latest release carries. So a release must be above every published one, every version file
must agree with the tag, and latest.json must cover all four platforms before the release is
marked latest. Every check fails closed: a missing file, an unreadable release list or one
without any published vX.Y.Z release is a refusal.

  release_guard.py build   --tag vX.Y.Z --releases rels.json [--root .]
      Before a tag is made or a build starts.
  release_guard.py promote --tag vX.Y.Z --releases rels.json [--root .]
      Before the release is marked latest. Prints the release id.
  release_guard.py latest-json --tag vX.Y.Z --repo owner/name --latest latest.json --assets assets.json
      latest.json is complete for the four platforms and points at assets of this release.
  release_guard.py stale-drafts --tag vX.Y.Z --releases rels.json
      Prints "id tag" for each draft release that is safe to delete.
  release_guard.py highest --releases rels.json
      Prints the highest published vX.Y.Z tag.

rels.json = `gh api --paginate repos/<repo>/releases?per_page=100 | jq -s 'add // []'`
(each release carries its `assets`). assets.json = `gh api repos/<repo>/releases/<id>/assets`.
Exit 0 when the check holds; else print "::error::<reason>" and exit 1.
"""
import argparse
import json
import os
import re
import sys
import tomllib

SEMVER_TAG = re.compile(r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
PLATFORMS = ("darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64")


class Refused(Exception):
    pass


def parse_tag(tag):
    m = SEMVER_TAG.match(tag or "")
    return tuple(int(x) for x in m.groups()) if m else None


def need_tag(tag):
    v = parse_tag(tag)
    if not v:
        raise Refused(f"'{tag}' is not a vX.Y.Z tag")
    return v


def read_versions(root):
    """The version in each file that names the app's version."""

    def path(p):
        return os.path.join(root, p)

    with open(path("package.json"), encoding="utf-8") as f:
        pkg = json.load(f)
    with open(path("package-lock.json"), encoding="utf-8") as f:
        lock = json.load(f)
    with open(path("src-tauri/tauri.conf.json"), encoding="utf-8") as f:
        conf = json.load(f)
    with open(path("src-tauri/Cargo.toml"), "rb") as f:
        cargo = tomllib.load(f)
    with open(path("src-tauri/Cargo.lock"), "rb") as f:
        cargo_lock = tomllib.load(f)
    entries = [p.get("version") for p in cargo_lock.get("package", []) if p.get("name") == "tamias"]
    return {
        "package.json": pkg.get("version"),
        "package-lock.json": lock.get("version"),
        'package-lock.json packages[""]': lock.get("packages", {}).get("", {}).get("version"),
        "src-tauri/tauri.conf.json": conf.get("version"),
        "src-tauri/Cargo.toml [package]": cargo.get("package", {}).get("version"),
        "src-tauri/Cargo.lock tamias": entries[0] if len(entries) == 1 else f"{len(entries)} entries",
    }


def check_versions(tag, versions):
    need_tag(tag)
    wrong = [f"{k} says {v}" for k, v in versions.items() if v != tag[1:]]
    if wrong:
        raise Refused(f"{tag} does not match the version files: " + "; ".join(wrong))


def highest_published(releases):
    best = None
    for r in releases:
        if r.get("draft") or r.get("prerelease"):
            continue
        v = parse_tag(r.get("tag_name", ""))
        if v and (best is None or v > best[0]):
            best = (v, r["tag_name"])
    return best[1] if best else ""


def validated(releases):
    if not isinstance(releases, list) or not all(isinstance(r, dict) for r in releases):
        raise Refused("the release list is not a list of releases (did the GitHub API call fail?)")
    if not highest_published(releases):
        raise Refused("the release list has no published vX.Y.Z release (did the GitHub API call fail?)")
    return releases


def finished(release):
    """Published and carrying latest.json: the release workflow attaches latest.json last."""
    return not release.get("draft") and any(a.get("name") == "latest.json" for a in release.get("assets") or [])


def check_build(tag, versions, releases):
    """Before a tag is created or a build starts."""
    v = need_tag(tag)
    check_versions(tag, versions)
    releases = validated(releases)
    done = [r for r in releases if r.get("tag_name") == tag and finished(r)]
    if done:
        raise Refused(f"{tag} already has a finished release (id {done[0].get('id')}, with latest.json); cut the next version")
    top = highest_published(releases)
    if v > parse_tag(top):
        return f"{tag} is above the latest published release {top}"
    if tag == top:
        return f"{tag} is published but unfinished (no latest.json): re-run"
    raise Refused(f"{tag} is not above the latest published release {top}")


def check_promote(tag, versions, releases):
    """Before marking latest. Returns the release id."""
    need_tag(tag)
    check_versions(tag, versions)
    releases = validated(releases)
    top = highest_published(releases)
    if top != tag:
        raise Refused(f"{tag} is not the highest published release ({top}): its build has not reached latest.json, or a higher version exists")
    mine = [r for r in releases if r.get("tag_name") == tag and not r.get("draft")]
    if len(mine) != 1:
        raise Refused(f"{tag} has {len(mine)} published releases; expected exactly one")
    if not finished(mine[0]):
        raise Refused(f"{tag} has no latest.json yet; its build has not finished")
    return mine[0]["id"]


def check_latest_json(tag, repo, latest, assets):
    need_tag(tag)
    if not isinstance(latest, dict) or not isinstance(assets, list):
        raise Refused("latest.json or the asset list could not be read")
    if latest.get("version") != tag[1:]:
        raise Refused(f"latest.json says version {latest.get('version')!r}, not {tag[1:]}")
    platforms = latest.get("platforms")
    if not isinstance(platforms, dict) or sorted(platforms) != sorted(PLATFORMS):
        keys = sorted(platforms) if isinstance(platforms, dict) else platforms
        raise Refused(f"latest.json platforms are {keys}, expected exactly {list(PLATFORMS)}")
    names = {a.get("name") for a in assets if isinstance(a, dict)}
    base = f"https://github.com/{repo}/releases/download/{tag}/"
    for key in PLATFORMS:
        entry = platforms[key]
        if not isinstance(entry, dict) or not str(entry.get("signature") or "").strip():
            raise Refused(f"latest.json {key} has no signature")
        url = str(entry.get("url") or "")
        if not url.startswith(base) or url[len(base):] not in names:
            raise Refused(f"latest.json {key} points at {url!r}, which is not an asset of this release")
    return f"latest.json for {tag} covers {', '.join(PLATFORMS)}"


def stale_drafts(tag, releases):
    """Drafts left by earlier runs: vX.Y.Z tags, not this one, at or below this version."""
    v = need_tag(tag)
    releases = validated(releases)
    out = []
    for r in releases:
        dv = parse_tag(r.get("tag_name", ""))
        if r.get("draft") and dv and r["tag_name"] != tag and dv <= v:
            out.append((r["id"], r["tag_name"]))
    return out


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("build", "promote"):
        p = sub.add_parser(name)
        p.add_argument("--tag", required=True)
        p.add_argument("--releases", required=True)
        p.add_argument("--root", default=".")
    p = sub.add_parser("latest-json")
    p.add_argument("--tag", required=True)
    p.add_argument("--repo", required=True)
    p.add_argument("--latest", required=True)
    p.add_argument("--assets", required=True)
    p = sub.add_parser("stale-drafts")
    p.add_argument("--tag", required=True)
    p.add_argument("--releases", required=True)
    p = sub.add_parser("highest")
    p.add_argument("--releases", required=True)
    a = ap.parse_args(argv)
    try:
        if a.cmd == "build":
            print(check_build(a.tag, read_versions(a.root), load(a.releases)))
        elif a.cmd == "promote":
            print(check_promote(a.tag, read_versions(a.root), load(a.releases)))
        elif a.cmd == "latest-json":
            print(check_latest_json(a.tag, a.repo, load(a.latest), load(a.assets)))
        elif a.cmd == "highest":
            print(highest_published(validated(load(a.releases))))
        else:
            for rid, t in stale_drafts(a.tag, load(a.releases)):
                print(rid, t)
    except Refused as e:
        print(f"::error::{e}")
        return 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        print(f"::error::release check could not run: {type(e).__name__}: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
