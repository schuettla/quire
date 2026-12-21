# Quire

[![Build](https://github.com/schuettla/quire/actions/workflows/build.yml/badge.svg)](https://github.com/schuettla/quire/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Quire** is a local-first reading and knowledge workspace for the desktop. Keep your books, papers, documents, and presentations in one library, read them in a calm distraction-free reader, and collect highlights, annotations, and notes in a linked notebook.

Everything runs and stays on your machine — no account, no cloud, no telemetry.

## Features

- **One library for every document** — organise EPUB, PDF, Word, PowerPoint, Excel, CSV, Markdown, and plain-text files in a single grid or list, with covers, reading status, collections, and folder watching.
- **A focused reader** — three themes (paper, sepia, night), serif and sans typography, adjustable measure and line height, drop caps, justified text, and keyboard page turns. EPUB, PDF (page or text view), DOCX, PPTX slides, spreadsheets, and Markdown each get a tailored renderer.
- **Highlights & annotations** — colour-coded highlights, notes, and bookmarks tied to positions in the document, with a dedicated annotations view.
- **Linked notebook** — capture notes while reading, link them back to the source document, and keep ideas connected.
- **Global search** — full-text search across your library, plus search in annotations, notes, and document metadata.
- **Citations & export** — generate citations in APA, MLA, Chicago, or BibTeX style and export annotations or notes.
- **Backup & restore** — save and restore your library metadata as a portable backup file.
- **Offline by design** — fonts and the PDF engine are bundled with the app; nothing is fetched at runtime.

## Supported formats

| Format | Extensions |
| --- | --- |
| EPUB | `.epub` |
| PDF | `.pdf` |
| Word | `.docx` |
| PowerPoint | `.pptx` |
| Spreadsheets | `.xlsx`, `.xls`, `.ods`, `.xlsb`, `.csv` |
| Text | `.txt`, `.md`, `.markdown`, `.text` |

Legacy binary `.doc` and `.ppt` files are not supported; save them as `.docx` / `.pptx` first.

## Tech stack

- **Desktop shell & backend:** [Tauri 2](https://tauri.app) (Rust)
- **Frontend:** React 19, TypeScript, Vite 7, Tailwind CSS 4
- **Storage:** SQLite (bundled via `rusqlite`) with full-text search
- **PDF rendering:** [PDFium](https://pdfium.googlesource.com/pdfium/) via `pdfium-render`

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) 20 or newer (npm included)
- [Rust](https://www.rust-lang.org/tools/install) stable toolchain
- The [Tauri 2 system prerequisites](https://tauri.app/start/prerequisites/) for your OS:
  - **Windows:** Microsoft C++ Build Tools and WebView2 (pre-installed on Windows 10/11)
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Debian/Ubuntu):**
    ```bash
    sudo apt-get install -y build-essential curl wget file libxdo-dev libssl-dev \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
    ```

### Run in development

```bash
npm install
npm run desktop
```

The Vite dev server alone (browser UI without native features) is available with `npm run dev`.

### Build the desktop app

```bash
npm run desktop:build
```

Installers are written to `src-tauri/target/release/bundle/` (or `src-tauri/target/<target-triple>/release/bundle/` when building for a specific target).

#### PDF engine (PDFium)

PDF rendering uses the PDFium shared library, fetched from [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries) at the version pinned in `src-tauri/resources/pdfium-VERSION.txt`.

- **Windows:** `pdfium.dll` is included in the repository, so no extra step is needed.
- **macOS / Linux:** run the fetch script once before building or running tests:

  ```bash
  npm run pdfium:fetch
  # or pick a target explicitly:
  node scripts/fetch-pdfium.mjs --platform mac --arch arm64
  node scripts/fetch-pdfium.mjs --platform linux --arch x64
  ```

  The downloaded `libpdfium.dylib` / `libpdfium.so` is git-ignored. Tauri picks it up through the platform config files (`src-tauri/tauri.macos.conf.json`, `src-tauri/tauri.linux.conf.json`).

### Scripts

| Command | Description |
| --- | --- |
| `npm run desktop` | Run the full desktop app in development mode |
| `npm run desktop:build` | Build the native app and installers for the current platform |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Build the frontend bundle into `dist/` |
| `npm run typecheck` | Type-check the frontend with `tsc --noEmit` |
| `npm run pdfium:fetch` | Download PDFium for the current platform (macOS/Linux) |
| `npm run fonts:sync` | Re-download the bundled fonts and regenerate `src/fonts.css` |

### Tests

The Rust test suite covers document parsers, storage, and performance:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

On macOS and Linux, run `npm run pdfium:fetch` first so the PDF tests can load the bundled PDFium library.

## Continuous integration & releases

The [Build workflow](.github/workflows/build.yml) runs on every push and pull request and builds Quire for:

- Windows x64 (NSIS / MSI)
- Linux x64 (`.deb`, `.rpm`, AppImage)
- macOS Apple Silicon (`aarch64-apple-darwin`)
- macOS Intel (`x86_64-apple-darwin`)

Build outputs are uploaded as workflow artifacts. To publish a release, push a version tag:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Pushing a `v*` tag builds all platforms and attaches the bundles to a **draft** GitHub release, which you can review and publish manually. Remember to keep the version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` in sync.

## Project structure

```
.
├── .github/workflows/build.yml   # Cross-platform build & release workflow
├── scripts/
│   ├── bundle-fonts.cjs          # Re-bundles Google Fonts for offline use
│   └── fetch-pdfium.mjs          # Downloads the PDFium library for macOS/Linux
├── src/                          # React + TypeScript frontend
│   ├── components/               # Library, reader, notebook, settings views
│   ├── utils/                    # Citations, text processing, backup helpers
│   └── assets/fonts/             # Bundled OFL font files
└── src-tauri/                    # Tauri (Rust) backend
    ├── src/parsers/              # EPUB, PDF, DOCX, PPTX, XLSX, text parsers
    ├── src/commands.rs, db.rs    # IPC commands and SQLite storage
    ├── resources/                # PDFium binaries and third-party licenses
    └── tests/                    # Integration tests and sample fixtures
```

## Data & privacy

Quire stores its database and settings in your operating system's application-data directory. Imported documents are referenced from their original location; nothing is uploaded anywhere. Backup files are only written where you choose to save them.

## License

Quire is released under the [MIT License](LICENSE).

Bundled third-party components keep their own licenses:

- **PDFium** — BSD-style license, see `src-tauri/resources/pdfium-LICENSE.txt`; licenses of its bundled dependencies are in `src-tauri/resources/licenses/`.
- **Fonts** (Newsreader, Source Serif 4, Inter, JetBrains Mono) — SIL Open Font License 1.1, bundled in `src/assets/fonts/`.
- **npm and Cargo dependencies** — under the licenses declared by their respective packages.
