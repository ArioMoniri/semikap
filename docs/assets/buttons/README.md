# Download buttons

The README's download buttons, one light and one dark version each (the README picks one with
`<picture>` and `prefers-color-scheme`). Each is a black 232 × 64 badge with 13 px corners: the
platform mark, then "Download for", the platform and the build on three lines. On a dark page the
badge has a grey edge. `scripts/make-buttons.py` draws them from `site/downloads.json`. It also
writes the button rows in `README.md`, `site/index.html` and `site/install.html`, which use the same
geometry in HTML. Change the buttons there, not by hand.

GitHub shows README images through its image proxy, which drops scripts, styles and web fonts, so
the SVGs hold paths and rects only: no `<style>`, no `<text>`, no `<foreignObject>`. Each has a
`viewBox` and 4 px of clear space on each side, so two rows of buttons do not touch.

## Platform marks

| Button | Mark | Source | Licence |
|---|---|---|---|
| Mac (Apple silicon, Intel) | Apple | [Simple Icons](https://simpleicons.org) 16.42.0, `icons/apple.svg` | CC0-1.0 |
| Linux | Tux | [Simple Icons](https://simpleicons.org) 16.42.0, `icons/linux.svg` | CC0-1.0 |
| Windows | Windows | [Simple Icons](https://simpleicons.org) 12.4.0, `icons/windows.svg` (npm package `simple-icons@12.4.0`), the last release that carried it | CC0-1.0 |

The paths are copied unchanged into `scripts/make-buttons.py` and only scaled and placed. Simple
Icons removed its Windows marks in version 13.0. The Windows path is taken from 12.4.0, as the
owner decided, and is CC0-1.0 there; no other logo source is used.

Apple is a trademark of Apple Inc. Linux is a registered trademark of Linus Torvalds; Tux is the
Linux mascot. Windows and the Windows logo are trademarks of Microsoft Corporation. The marks are used here only
to show which platform a download is for. Their use does not mean that their owners endorse TAMIAS.

## Text

Inter (OFL-1.1), from `@fontsource-variable/inter`, drawn as outlines so the buttons look the same
in any browser and in GitHub's image proxy.
