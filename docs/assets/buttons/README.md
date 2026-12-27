# Download buttons

The README's download buttons, one light and one dark version each (the README picks one with
`<picture>` and `prefers-color-scheme`). `scripts/make-buttons.py` draws them from
`site/downloads.json`. It also writes the button rows in `README.md` and `site/index.html` and the
site's hover animations (`site/anim/icon-*.json`). Change the buttons there, not by hand.

## Platform marks

| Button | Mark | Source | Licence |
|---|---|---|---|
| Mac (Apple silicon, Intel) | Apple | [Simple Icons](https://simpleicons.org) 16.42.0, `icons/apple.svg` | CC0-1.0 |
| Linux | Tux | [Simple Icons](https://simpleicons.org) 16.42.0, `icons/linux.svg` | CC0-1.0 |
| Windows | download arrow (drawn for TAMIAS) | none | Apache-2.0, as the rest of the repository |

The paths are copied unchanged into `scripts/make-buttons.py` and only scaled and placed. Simple
Icons no longer includes a Windows mark (it was removed in version 13), and no other logo source is
used, so the Windows button keeps the download arrow.

Apple is a trademark of Apple Inc. Linux is a registered trademark of Linus Torvalds; Tux is the
Linux mascot. Windows is a trademark of Microsoft Corporation. The marks are used here only to show
which platform a download is for. Their use does not mean that their owners endorse TAMIAS.

## Text

Inter (OFL-1.1), from `@fontsource-variable/inter`, drawn as outlines so the buttons look the same
in any browser and in GitHub's image proxy.
