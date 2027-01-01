# WordCraft 0.22.0 local web bundle (`0.22.0-worklazy.1`)

Self-hosted, deterministic web build of WordCraft `0.22.0` (`MIT OR Apache-2.0`)
with a minimal WASM font-catalog synchronization patch so the ribbon and dialog
`FontPicker` widgets never stall on `"Loading fonts…"` in the browser.

## Upstream provenance

- **WordCraft**: `https://github.com/storytold/wordcraft`
  - Tag: `v0.22.0`
  - Commit: `e059dd7ec2d5477a367195d7789ad085a39a8368`
  - License: `MIT OR Apache-2.0`
- **craft-fonts** (embedded multilingual fallback fonts & 13 OFL licenses):
  - Repo: `https://github.com/storytold/craft-fonts`
  - Commit: `b076417b5880bd4154bd22f00695b1d28c6bea83` (pinned in upstream `release.yml`)
- **craft-i18n** (embedded UI localization catalogs including Korean):
  - Repo: `https://github.com/storytold/craft-i18n`
  - Commit: `02f5956811881daad9ea25c87501671b1e140a97` (pinned in upstream `craft-i18n.rev`)

## Patch (`wordcraft-font-catalog.patch`)

Upstream `WordCraft v0.22.0` (`craft-libs@c09cc994ba803972cbf7ae7f0c911035a6f43ce4`)
had two WASM font-picker defects:

1. `FontPicker` waits for `craft::font_manager::Catalog::global().is_ready()` and
   triggers `Catalog::scan_in_background()`. On `wasm32-unknown-unknown`,
   `std::thread::Builder::spawn` fails with `Unsupported` and `c09cc99` has no
   synchronous fallback, leaving `is_ready() == false` permanently (`"Loading fonts…"`).
2. `WordApp::font_catalog()` reads `Catalog::global()`, while bundled fonts
   (`Inter`, `Source Serif 4`, `Source Sans 3`, `JetBrains Mono`, embedded
   `craft-fonts`) and runtime browser fonts (`font.add`, `font.loadSystem`,
   IndexedDB `font_store`, `font.remove`, document-embedded fonts) were only
   stored in `wordcraft_fonts::FontDb::global()`.

`wordcraft-font-catalog.patch` fixes both root causes:

- Exposes deduplicated `static_font_files()`, `dynamic_font_files()`, and
  `face_count()` on `wordcraft_fonts::FontDb`.
- Synchronizes `Catalog::global()` with `FontDb::global()` on `wasm32`
  (`Source::Bundled` static zero-copy registration, incremental `Source::User`
  additions, full `Source::User` rebuild on removals, and synchronous initial
  `Catalog::rescan()` so `is_ready() == true` on the first frame).
- Invokes synchronization from both `WordApp::font_catalog()` and
  `WordApp::watch_fonts()` so ribbon, mini-toolbar, and dialog pickers stay in
  sync immediately when fonts are added or removed.

## Chunked archive files

The built `wordcraft-web-0.22.0.zip` is split into `<= 16 MiB` parts with
`scripts/lib/chunk-asset.mjs` (`wordcraft-web-0.22.0.zip.parts.json` and
`.part-00`..`.part-02`) and referenced via `archive.localPartsManifest` in
`scripts/craft-office-manifest.json`. The single unsplit `.zip` file is not
committed.

- Archive bytes: `45722842`
- Archive SHA-256: `eaaa6d55950cea4097c51c49c1c28630bb3fb717bffc9c6602587f0469f0eb22`
- Parts (`<= 16 MiB` each):
  - `wordcraft-web-0.22.0.zip.eaaa6d55.part-00` (`16777216` bytes)
  - `wordcraft-web-0.22.0.zip.eaaa6d55.part-01` (`16777216` bytes)
  - `wordcraft-web-0.22.0.zip.eaaa6d55.part-02` (`12168410` bytes)

## Reproducible rebuild

```bash
BUILD_ROOT="$(mktemp -d)"
git clone --depth 1 --branch v0.22.0 https://github.com/storytold/wordcraft.git "$BUILD_ROOT/wordcraft"
git clone --no-checkout https://github.com/storytold/craft-fonts.git "$BUILD_ROOT/craft-fonts"
git -C "$BUILD_ROOT/craft-fonts" fetch --depth 1 origin b076417b5880bd4154bd22f00695b1d28c6bea83
git -C "$BUILD_ROOT/craft-fonts" checkout FETCH_HEAD
git clone --no-checkout https://github.com/storytold/craft-i18n.git "$BUILD_ROOT/craft-i18n"
git -C "$BUILD_ROOT/craft-i18n" fetch --depth 1 origin 02f5956811881daad9ea25c87501671b1e140a97
git -C "$BUILD_ROOT/craft-i18n" checkout FETCH_HEAD

git -C "$BUILD_ROOT/wordcraft" apply "$PWD/vendor/wordcraft/0.22.0-worklazy.1/wordcraft-font-catalog.patch"

rustup target add wasm32-unknown-unknown
(
  cd "$BUILD_ROOT/wordcraft"
  CRAFT_FONTS_DIR="$BUILD_ROOT/craft-fonts" \
  CRAFT_FONTS_REQUIRED=1 \
  CRAFT_I18N_DIR="$BUILD_ROOT/craft-i18n" \
  CRAFT_I18N_REQUIRED=1 \
  WORDCRAFT_BUILD_SHA="$(git rev-parse HEAD)" \
  bash packaging/web/package.sh
)
cp "$BUILD_ROOT/wordcraft/dist/release/wordcraft-web-0.22.0.zip" vendor/wordcraft/0.22.0-worklazy.1/
node --input-type=module -e '
  import { DEFAULT_MAX_PART_BYTES, chunkFileToParts } from "./scripts/lib/chunk-asset.mjs";
  await chunkFileToParts("vendor/wordcraft/0.22.0-worklazy.1/wordcraft-web-0.22.0.zip", {
    maxPartBytes: DEFAULT_MAX_PART_BYTES,
    mimeType: "application/zip",
  });
'
rm -rf "$BUILD_ROOT"
```
