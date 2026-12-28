// Renders the macOS installer (DMG) window background. The art and its renderer live in
// src-tauri/dmg/gen.mjs, next to the files it writes; this runs it with the same options,
// so the release and the desktop build check keep calling this path.
//
//   node scripts/build-dmg-background.mjs            write the SVG, PNGs and TIFF
//   node scripts/build-dmg-background.mjs --tiff     only rebuild the TIFF from the PNGs (CI, macOS)
//   node scripts/build-dmg-background.mjs --preview  render the README and docs previews
await import('../src-tauri/dmg/gen.mjs');
