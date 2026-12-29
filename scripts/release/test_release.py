"""Unit tests for the release scripts. Run: python3 -m unittest discover -s scripts/release -p 'test_*.py'"""
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import release_guard as g  # noqa: E402
from release_notes import changelog_section, downloads, too_long  # noqa: E402

ROOT = os.path.join(HERE, "..", "..")
CHANGELOG = os.path.join(ROOT, "CHANGELOG.md")

SAMPLE = """# Changelog

## [Unreleased]

- next thing

## [0.16.2] — Reliable import

### Fixed

- one

## [0.16.1] — Native inference

- two

## [0.10.2]

- three
"""


class ChangelogSection(unittest.TestCase):
    def test_title_and_body_up_to_next_section(self):
        title, body = changelog_section(SAMPLE, "0.16.2")
        self.assertEqual(title, "Reliable import")
        self.assertEqual(body, "### Fixed\n\n- one")

    def test_hyphen_or_en_dash_before_the_title(self):
        for dash in ("-", "\u2013", "\u2014"):
            self.assertEqual(changelog_section(f"## [1.2.3] {dash} Title\n\nx\n", "1.2.3"), ("Title", "x"))

    def test_notes_length_limit(self):
        self.assertIsNone(too_long("x" * 120_000, 120_000))
        reason = too_long("x" * 120_001, 120_000)
        self.assertIn("120,001 characters", reason)
        self.assertIn("shorten", reason)

    def test_too_long_notes_exit_1_and_print_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            cl = os.path.join(d, "CHANGELOG.md")
            with open(cl, "w", encoding="utf-8") as f:
                f.write("## [9.9.9] \u2014 Big\n\n" + "word " * 30_000 + "\n")
            r = subprocess.run([sys.executable, "-I", "-B", os.path.join(HERE, "release_notes.py"), "--tag", "v9.9.9",
                                "--repo", "o/r", "--changelog", cl, "--max-chars", "120000"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 1)
            self.assertEqual(r.stdout, "")
            self.assertIn("shorten", r.stderr)

    def test_heading_without_title(self):
        self.assertEqual(changelog_section(SAMPLE, "0.10.2"), ("", "- three"))

    def test_missing_version(self):
        self.assertEqual(changelog_section(SAMPLE, "0.16.0"), (None, None))
        # 0.10.2 must not match a 0.10.20 heading, nor the reverse.
        self.assertEqual(changelog_section(SAMPLE, "0.10.20"), (None, None))

    def test_real_changelog_has_every_016_release(self):
        with open(CHANGELOG, encoding="utf-8") as f:
            text = f.read()
        for version in ("0.22.0", "0.21.1", "0.21.0", "0.20.0", "0.19.0", "0.18.0", "0.17.0", "0.16.2", "0.16.1", "0.16.0", "0.15.0"):
            title, body = changelog_section(text, version)
            self.assertTrue(title, version)
            self.assertTrue(body, version)
            self.assertNotIn("## [", body)
        # Released sections sit between [Unreleased] and [0.15.0], newest first.
        order = [m.group(1) for m in re.finditer(r"^## \[([^\]]+)\]", text, re.M)][:12]
        self.assertEqual(order, ["Unreleased", "0.22.0", "0.21.1", "0.21.0", "0.20.0", "0.19.0", "0.18.0", "0.17.0", "0.16.2", "0.16.1", "0.16.0", "0.15.0"])

    def test_downloads_prefers_versionless_alias(self):
        assets = [
            {"name": "Tamias_0.17.0_amd64.AppImage"},
            {"name": "Tamias_amd64.AppImage"},
            {"name": "Tamias_amd64.AppImage.sig"},
            {"name": "latest.json"},
        ]
        table = downloads(assets, "o/r", "v0.17.0")
        self.assertIn("[`Tamias_amd64.AppImage`](https://github.com/o/r/releases/download/v0.17.0/Tamias_amd64.AppImage)", table)
        self.assertNotIn(".sig", table)


def rel(tag, draft=False, prerelease=False, assets=(), rid=None):
    return {"id": rid or tag, "tag_name": tag, "draft": draft, "prerelease": prerelease,
            "assets": [{"name": n} for n in assets]}


FINISHED = ("Tamias_amd64.AppImage", "latest.json")
PUBLISHED = [rel("v0.16.2", assets=FINISHED), rel("v0.16.1", assets=FINISHED),
             rel("zenodo-models-v1", prerelease=True), rel("benchmark-results-v1", prerelease=True),
             rel("v0.15.0", assets=FINISHED), rel("v0.10.20", assets=FINISHED)]


def versions(v):
    return {k: v for k in ("package.json", "package-lock.json", "src-tauri/tauri.conf.json",
                           "src-tauri/Cargo.toml [package]", "src-tauri/Cargo.lock tamias")}


def refused(fn, *args):
    try:
        fn(*args)
    except g.Refused as e:
        return str(e)
    return None


FILE_KEYS = {"package_json": "package.json", "package_lock": "package-lock.json",
             "tauri_conf": "src-tauri/tauri.conf.json", "cargo_toml": "src-tauri/Cargo.toml",
             "cargo_lock": "src-tauri/Cargo.lock"}


def write_tree(d, v="0.17.0", **override):
    """A minimal repo with every version file at `v`; `override` replaces one file's text."""
    files = {
        "package.json": json.dumps({"name": "tamias", "version": v}),
        "package-lock.json": json.dumps({"name": "tamias", "version": v, "packages": {"": {"name": "tamias", "version": v}}}),
        "src-tauri/tauri.conf.json": json.dumps({"productName": "Tamias", "version": v}),
        "src-tauri/Cargo.toml": f'[package]\nname = "tamias"\nversion = "{v}"\n\n[dependencies]\nx = {{ version = "1" }}\n',
        "src-tauri/Cargo.lock": f'version = 4\n\n[[package]]\nname = "x"\nversion = "1.0.0"\n\n[[package]]\nname = "tamias"\nversion = "{v}"\n',
    }
    files.update({FILE_KEYS[k]: t for k, t in override.items()})
    os.makedirs(os.path.join(d, "src-tauri"), exist_ok=True)
    for name, text in files.items():
        with open(os.path.join(d, name), "w", encoding="utf-8") as f:
            f.write(text)
    return d


class VersionFiles(unittest.TestCase):
    def guard(self, **override):
        with tempfile.TemporaryDirectory() as d:
            return refused(g.check_build, "v0.17.0", g.read_versions(write_tree(d, **override)), PUBLISHED)

    def test_repo_files_agree(self):
        found = g.read_versions(ROOT)
        self.assertEqual(len(found), 6)
        self.assertEqual(len(set(found.values())), 1, found)

    def test_a_tree_where_all_agree_passes(self):
        self.assertIsNone(self.guard())

    def test_each_file_alone_is_checked(self):
        # Each case changes one file only and must be refused, naming that file.
        cases = {
            "package.json": dict(package_json=json.dumps({"version": "0.15.0"})),
            "package-lock.json says": dict(package_lock=json.dumps({"version": "0.15.0", "packages": {"": {"version": "0.17.0"}}})),
            'package-lock.json packages[""]': dict(package_lock=json.dumps({"version": "0.17.0", "packages": {"": {"version": "0.15.0"}}})),
            "src-tauri/tauri.conf.json": dict(tauri_conf=json.dumps({"version": "0.15.0"})),
            "src-tauri/Cargo.toml": dict(cargo_toml='[package]\nname = "tamias"\nversion = "0.15.0"\n'),
            "src-tauri/Cargo.lock tamias says 0.15.0": dict(cargo_lock='[[package]]\nname = "tamias"\nversion = "0.15.0"\n'),
        }
        for name, override in cases.items():
            msg = self.guard(**override)
            self.assertIsNotNone(msg, name)
            self.assertIn(name, msg)
            self.assertEqual(msg.count(" says "), 1, msg)

    def test_missing_package_lock_root_entry_is_refused(self):
        msg = self.guard(package_lock=json.dumps({"version": "0.17.0", "packages": {}}))
        self.assertIn('packages[""] says None', msg)

    def test_cargo_lock_needs_exactly_one_tamias_entry(self):
        two = '[[package]]\nname = "tamias"\nversion = "0.17.0"\n\n[[package]]\nname = "tamias"\nversion = "0.17.0"\n'
        self.assertIn("Cargo.lock tamias says 2 entries", self.guard(cargo_lock=two))
        none = '[[package]]\nname = "x"\nversion = "0.17.0"\n'
        self.assertIn("Cargo.lock tamias says 0 entries", self.guard(cargo_lock=none))

    def test_a_missing_or_broken_file_is_a_refusal(self):
        with tempfile.TemporaryDirectory() as d:
            write_tree(d)
            os.remove(os.path.join(d, "src-tauri", "tauri.conf.json"))
            p = os.path.join(d, "rels.json")
            with open(p, "w") as f:
                json.dump(PUBLISHED, f)
            with redirect_stdout(io.StringIO()) as out:
                self.assertEqual(g.main(["build", "--tag", "v0.17.0", "--releases", p, "--root", d]), 1)
            self.assertIn("could not run", out.getvalue())
        with self.assertRaises(ValueError):  # main() turns this into "::error::… could not run"
            self.guard(cargo_toml="not toml [")


class BuildGuard(unittest.TestCase):
    def test_next_minor_passes(self):
        self.assertIn("above", g.check_build("v0.17.0", versions("0.17.0"), PUBLISHED))

    def test_numeric_not_lexical(self):
        self.assertTrue(g.check_build("v0.16.10", versions("0.16.10"), PUBLISHED))

    def test_lower_or_older_line_is_refused(self):
        for v in ("0.15.1", "0.16.0", "0.10.21"):
            self.assertIn("not above", refused(g.check_build, f"v{v}", versions(v), PUBLISHED))
        self.assertIn("finished release", refused(g.check_build, "v0.16.1", versions("0.16.1"), PUBLISHED))

    def test_equal_only_while_unfinished(self):
        unfinished = PUBLISHED + [rel("v0.17.0", assets=("Tamias_amd64.AppImage",))]
        self.assertIn("unfinished", g.check_build("v0.17.0", versions("0.17.0"), unfinished))
        done = PUBLISHED + [rel("v0.17.0", assets=FINISHED)]
        self.assertIn("finished release", refused(g.check_build, "v0.17.0", versions("0.17.0"), done))
        self.assertIn("finished release", refused(g.check_build, "v0.16.2", versions("0.16.2"), PUBLISHED))

    def test_a_draft_with_latest_json_is_not_finished(self):
        self.assertTrue(g.check_build("v0.17.0", versions("0.17.0"), PUBLISHED + [rel("v0.17.0", draft=True, assets=FINISHED)]))

    def test_tag_must_match(self):
        self.assertIn("does not match", refused(g.check_build, "v0.17.0", versions("0.15.0"), PUBLISHED))

    def test_tag_must_be_strict_semver(self):
        for tag in ("0.17.0", "v0.17", "v0.17.0-rc1", "v0.017.0", "v0.16.02", "v01.0.0", "claude/x", "zenodo-models-v1", ""):
            self.assertIn("not a vX.Y.Z tag", refused(g.check_build, tag, versions(tag[1:]), PUBLISHED), tag)

    def test_fails_closed_on_a_bad_release_list(self):
        # What `gh api | jq -s 'add // []'` gives when the API call fails without pipefail,
        # an error object, and lists without any published vX.Y.Z release.
        for bad in ([], {"message": "Bad credentials"}, None, "x", [1],
                    [rel("v9.0.0", draft=True)], [rel("zenodo-models-v1", prerelease=True)]):
            self.assertIn("release list", refused(g.check_build, "v0.17.0", versions("0.17.0"), bad), bad)

    def test_cli_fails_closed(self):
        with tempfile.TemporaryDirectory() as d:
            for content in ("[]", "", '{"message": "Bad credentials"}'):
                p = os.path.join(d, "rels.json")
                with open(p, "w") as f:
                    f.write(content)
                with redirect_stdout(io.StringIO()) as out:
                    code = g.main(["build", "--tag", "v0.15.0", "--releases", p, "--root", ROOT])
                self.assertEqual(code, 1, content)
                self.assertIn("::error::", out.getvalue())
            with redirect_stdout(io.StringIO()):
                self.assertEqual(g.main(["build", "--tag", "v0.15.0", "--releases", os.path.join(d, "missing.json")]), 1)


class PromoteGuard(unittest.TestCase):
    def test_finished_highest_release_passes(self):
        rels = PUBLISHED + [rel("v0.17.0", assets=FINISHED, rid=17)]
        self.assertEqual(g.check_promote("v0.17.0", versions("0.17.0"), rels), 17)

    def test_refusals(self):
        no_json = PUBLISHED + [rel("v0.17.0", assets=("Tamias_amd64.AppImage",))]
        self.assertIn("no latest.json", refused(g.check_promote, "v0.17.0", versions("0.17.0"), no_json))
        draft = PUBLISHED + [rel("v0.17.0", draft=True, assets=FINISHED)]
        self.assertIn("not the highest", refused(g.check_promote, "v0.17.0", versions("0.17.0"), draft))
        higher = PUBLISHED + [rel("v0.17.0", assets=FINISHED), rel("v0.17.1", assets=FINISHED)]
        self.assertIn("not the highest", refused(g.check_promote, "v0.17.0", versions("0.17.0"), higher))
        self.assertIn("not the highest", refused(g.check_promote, "v0.15.0", versions("0.15.0"), PUBLISHED))
        self.assertIn("release list", refused(g.check_promote, "v0.17.0", versions("0.17.0"), []))
        self.assertIn("does not match", refused(g.check_promote, "v0.16.2", versions("0.15.0"), PUBLISHED))


REPO = "o/r"
BASE = "https://github.com/o/r/releases/download/v0.17.0/"
BUNDLES = {"darwin-aarch64": "Tamias_aarch64.app.tar.gz", "darwin-x86_64": "Tamias_x64.app.tar.gz",
           "linux-x86_64": "Tamias_0.17.0_amd64.AppImage", "windows-x86_64": "Tamias_0.17.0_x64-setup.exe"}
ASSETS = [{"name": n} for n in BUNDLES.values()] + [{"name": n + ".sig"} for n in BUNDLES.values()] + [{"name": "latest.json"}]


def latest(**changes):
    doc = {"version": "0.17.0", "platforms": {k: {"signature": "dW50cnVzdGVk", "url": BASE + n} for k, n in BUNDLES.items()}}
    doc.update(changes)
    return doc


class LatestJson(unittest.TestCase):
    def test_complete_passes(self):
        self.assertIn("covers", g.check_latest_json("v0.17.0", REPO, latest(), ASSETS))

    def test_refusals(self):
        self.assertIn("version", refused(g.check_latest_json, "v0.17.0", REPO, latest(version="0.15.0"), ASSETS))
        two = latest()
        del two["platforms"]["linux-x86_64"], two["platforms"]["windows-x86_64"]
        self.assertIn("expected exactly", refused(g.check_latest_json, "v0.17.0", REPO, two, ASSETS))
        extra = latest()
        extra["platforms"]["linux-aarch64"] = extra["platforms"]["linux-x86_64"]
        self.assertIn("expected exactly", refused(g.check_latest_json, "v0.17.0", REPO, extra, ASSETS))
        blank = latest()
        blank["platforms"]["darwin-x86_64"]["signature"] = " "
        self.assertIn("no signature", refused(g.check_latest_json, "v0.17.0", REPO, blank, ASSETS))
        gone = [a for a in ASSETS if a["name"] != "Tamias_0.17.0_x64-setup.exe"]
        self.assertIn("not an asset", refused(g.check_latest_json, "v0.17.0", REPO, latest(), gone))
        elsewhere = latest()
        elsewhere["platforms"]["linux-x86_64"]["url"] = "https://example.org/Tamias_0.17.0_amd64.AppImage"
        self.assertIn("not an asset", refused(g.check_latest_json, "v0.17.0", REPO, elsewhere, ASSETS))
        self.assertIn("could not be read", refused(g.check_latest_json, "v0.17.0", REPO, [], ASSETS))


class StaleDrafts(unittest.TestCase):
    def test_only_older_vxyz_drafts_other_than_this_tag(self):
        rels = PUBLISHED + [rel("v0.16.3", draft=True, rid=1), rel("v0.17.0", draft=True, rid=2),
                            rel("v0.17.1", draft=True, rid=3), rel("zenodo-models-v2", draft=True, rid=4),
                            rel("v0.17.0-rc1", draft=True, rid=5), rel("v0.15.0", rid=6)]
        self.assertEqual(g.stale_drafts("v0.17.0", rels), [(1, "v0.16.3")])

    def test_fails_closed(self):
        self.assertIn("release list", refused(g.stale_drafts, "v0.17.0", []))


class Highest(unittest.TestCase):
    def test_cli(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "rels.json")
            for rels, code, text in ((PUBLISHED, 0, "v0.16.2\n"), ([], 1, "::error::")):
                with open(p, "w") as f:
                    json.dump(rels, f)
                with redirect_stdout(io.StringIO()) as out:
                    self.assertEqual(g.main(["highest", "--releases", p]), code)
                self.assertIn(text, out.getvalue())


if __name__ == "__main__":
    unittest.main()
