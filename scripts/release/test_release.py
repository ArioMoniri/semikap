"""Unit tests for the release scripts. Run: python3 -m unittest discover -s scripts/release -p 'test_*.py'"""
import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from release_guard import check, highest_published  # noqa: E402
from release_notes import changelog_section, downloads  # noqa: E402

CHANGELOG = os.path.join(HERE, "..", "..", "CHANGELOG.md")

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

    def test_heading_without_title(self):
        self.assertEqual(changelog_section(SAMPLE, "0.10.2"), ("", "- three"))

    def test_missing_version(self):
        self.assertEqual(changelog_section(SAMPLE, "0.16.0"), (None, None))
        # 0.10.2 must not match a 0.10.20 heading, nor the reverse.
        self.assertEqual(changelog_section(SAMPLE, "0.10.20"), (None, None))

    def test_real_changelog_has_every_016_release(self):
        with open(CHANGELOG, encoding="utf-8") as f:
            text = f.read()
        for version in ("0.16.2", "0.16.1", "0.16.0", "0.15.0"):
            title, body = changelog_section(text, version)
            self.assertTrue(title, version)
            self.assertTrue(body, version)
            self.assertNotIn("## [", body)
        # Released sections sit between [Unreleased] and [0.15.0], newest first.
        order = [m.group(1) for m in re.finditer(r"^## \[([^\]]+)\]", text, re.M)][:5]
        self.assertEqual(order, ["Unreleased", "0.16.2", "0.16.1", "0.16.0", "0.15.0"])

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


def rel(tag, draft=False, prerelease=False):
    return {"tag_name": tag, "draft": draft, "prerelease": prerelease}


PUBLISHED = [rel("v0.16.2"), rel("v0.16.1"), rel("zenodo-models-v1", prerelease=True), rel("v0.15.0"), rel("v0.10.20")]


class ReleaseGuard(unittest.TestCase):
    def test_highest_published_ignores_drafts_prereleases_and_other_tags(self):
        self.assertEqual(highest_published(PUBLISHED + [rel("v9.9.9", draft=True), rel("v9.9.8", prerelease=True)]), "v0.16.2")
        self.assertEqual(highest_published([rel("v0.10.20"), rel("v0.10.3")]), "v0.10.20")
        self.assertEqual(highest_published([]), "")

    def test_next_minor_passes(self):
        self.assertTrue(check("v0.17.0", "0.17.0", PUBLISHED)[0])

    def test_lower_or_older_line_is_refused(self):
        self.assertFalse(check("v0.15.1", "0.15.1", PUBLISHED)[0])
        self.assertFalse(check("v0.16.0", "0.16.0", PUBLISHED)[0])
        self.assertFalse(check("v0.16.1", "0.16.1", PUBLISHED)[0])

    def test_rerun_of_the_latest_passes(self):
        self.assertTrue(check("v0.16.2", "0.16.2", PUBLISHED)[0])

    def test_tag_must_match_package_json(self):
        self.assertFalse(check("v0.17.0", "0.15.0", PUBLISHED)[0])
        self.assertFalse(check("v0.17.0", "0.15.0")[0])

    def test_tag_must_be_semver(self):
        for tag in ("0.17.0", "v0.17", "v0.17.0-rc1", "claude/modest-meitner-wf8k6h", "zenodo-models-v1"):
            self.assertFalse(check(tag, "0.17.0", PUBLISHED)[0], tag)

    def test_first_release(self):
        self.assertTrue(check("v0.1.0", "0.1.0", [])[0])


if __name__ == "__main__":
    unittest.main()
