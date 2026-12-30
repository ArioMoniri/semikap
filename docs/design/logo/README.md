# TAMIAS logo: Split T

A rounded tile with a T cut into it. The cut splits the tile into a header and a body,
like the viewer's header over two images compared side by side, and it stops short of the
base so the body stays one piece. That is what keeps it a T and not a layout icon.

![Split T at true sizes, on light and dark](split-t-board.png)

Full test sheet (size ladder, pixel test, backgrounds, one-colour, squint, mirror):
[split-t-test-sheet.png](split-t-test-sheet.png). The first-round concepts are kept in
`concept-*.svg` and `concepts-round1.png`.

## Files

All masters are in [`kit/`](kit/). They are plain SVG paths: no live text, masks or filters.

| File | Use |
|---|---|
| `tamias-symbol.svg` | Symbol on light backgrounds (blue) |
| `tamias-symbol-dark.svg` | Symbol on dark backgrounds (light blue) |
| `tamias-symbol-small.svg` | Small-size cut with wider gaps, for 16 to 32 px |
| `tamias-symbol-navy.svg`, `-black.svg`, `-white.svg` | One-colour versions |
| `tamias-lockup-horizontal.svg` (`-dark`, `-black`) | Symbol and wordmark side by side |
| `tamias-lockup-stacked.svg` (`-dark`) | Symbol over wordmark |
| `tamias-wordmark.svg` | Wordmark alone |
| `app-icon-1024.svg`, `app-icon-small-1024.svg` | App icon master on the macOS grid (824 px tile, 100 px inset) and its small cut |

Generated from these: `src-tauri/icons/*` (`npx tauri icon` from a 1024 px render; the
`32x32.png` uses the small cut), and `public/favicon.svg`, `favicon.ico`,
`apple-touch-icon.png`, `pwa-192x192.png`, `pwa-512x512.png` and `pwa-maskable-512x512.png`.
In the app the mark is `src/components/shell/BrandMark.tsx` (small cut, `currentColor`).

`icon.ico` is built separately, because `tauri icon` leaves out the 128 px entry Windows
uses for large icons in Explorer. It holds PNG entries at 16, 24, 32, 48, 64, 128 and 256 px,
each rendered at its own size (Chromium, transparent background): 16 to 32 px from
`app-icon-small-1024.svg`, 48 px and up from `app-icon-1024.svg`.

## Colours

| Name | Hex | Where |
|---|---|---|
| Navy | `#0B1D3A` | Wordmark on light, app-icon tile |
| Blue | `#2F6FD6` | Symbol on light (4.8:1 on white) |
| Light blue | `#4B9BFF` | Symbol on dark and on the app-icon tile (5.9:1 on navy, 7.1:1 on the app's dark canvas) |
| White | `#FFFFFF` | Wordmark on dark |

In the app the mark takes the theme's accent (`text-accent`, `src/index.css`): `#4B9BFF` in
the dark theme, the same as the light blue above, and `#1F62D0` in the light theme, a shade
darker than the brand blue `#2F6FD6` (it is the app's text accent, chosen for contrast on its
panels). Outside the app, use the brand hex values.

The symbol is always one colour. Don't paint the header and the body in different colours:
the T then reads as a lid on a jar.

## Clear space and sizes

- Clear space on every side: the height of the header (one third of the symbol).
- In the lockups the gap between symbol and wordmark is fixed; scale the file, don't rebuild it.
- Minimum sizes: symbol 16 px (use the small cut from 32 px down); horizontal lockup 20 px tall;
  stacked lockup 48 px tall.

## Don'ts

- Don't close the cut or run it down to the base.
- Don't stretch, rotate, outline, add shadows or gradients, or set the mark on a busy photo.
- Don't put the blue symbol on the blue (`#2F6FD6`) or other mid-blue fills; use white there.
- Don't retype the wordmark: it is Inter SemiBold (SIL Open Font Licence) with +6 % tracking,
  outlined.

A trademark search has not been done; get one before registering the mark.
