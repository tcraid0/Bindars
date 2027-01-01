<p align="center">
  <a href="https://bindars.dev">
    <img src="assets/brand/app-icon.svg" alt="Bindars" width="96" height="96">
  </a>
</p>

<h1 align="center">Bindars</h1>

<p align="center">
  <strong>Read, highlight, and make notes on your own files.</strong><br>
  A free, open-source Markdown and Fountain reader for Mac and Linux.
</p>

<p align="center">
  Mac (macOS 15+) ·
  <a href="https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_aarch64.dmg">Apple Silicon</a> ·
  <a href="https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_x86_64.dmg">Intel</a> ·
  <a href="https://github.com/tcraid0/Bindars/releases/latest">Linux releases (.deb, x86_64)</a><br>
  <a href="https://bindars.dev">Website</a> ·
  <a href="#documentation">Documentation</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/reading-dark.webp">
  <img src="assets/readme/reading-light.webp" alt="Francis Bacon’s Of Studies in Bindars, with three highlighted passages, a bookmarked section in Contents, and notes beside the page." width="1350">
</picture>

*Bindars on macOS.*

Open a Markdown document or Fountain screenplay, mark the passages you want to
come back to, and leave yourself a note. Reading and highlighting leave the
document unchanged; highlights, notes, and bookmarks are saved separately on
your computer. There's no account or telemetry. On Mac, Bindars checks for
updates only if you ask it to or turn on automatic checks in the Bindars menu.
When a check finds an update, Bindars downloads it in the background and shows
**Restart to Update** in the toolbar. That contacts GitHub, which sees your
internet address. Your documents are never sent.

Supported files are `.md`, `.markdown`, and `.fountain`. Bindars doesn't import
Word or PDF documents.

## What it does

- **Reading settings.** Light, Sepia, Dark, and Midnight themes, plus adjustable
  fonts, text size, width, and spacing. Focus mode hides the surrounding controls.
- **Navigation and search.** Reopen where you left off, browse Recent, Drafts, or
  a folder of your own, and search across documents to jump straight to a passage.
- **Markdown rendering.** Tables, task lists, footnotes, syntax-highlighted code,
  Mermaid diagrams, KaTeX math, and frontmatter.
- **Editing.** Switch between Read and Edit without losing your place. Autosave
  writes to ordinary files. Print a document or save it as PDF.

## Highlights and notes

Select a passage and choose one of four highlight colors, or choose **Note** to
start writing. Your highlights, notes, and bookmarks collect in the side panel.
Choose a highlight to jump back to that passage, or export the list as Markdown.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/highlight-dark.webp">
    <img src="assets/readme/highlight-light.webp" alt="Selecting a passage reveals four highlight colors and a Note action." width="506">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/notes-dark.webp">
    <img src="assets/readme/notes-light.webp" alt="Highlights &amp; notes shows a bookmark for Three kinds of books and a note on the opening sentence." width="242">
  </picture>
</p>

To try it, choose **Try an Example…**, save a copy, and select a passage.
[How notes are saved and reconnected](docs/annotations.md).

## Fountain screenplays

Open a `.fountain` file in script layout. Use character focus to follow one
character, or jump between scenes from Contents. Highlights and notes work
here too, so you can export your notes when you're ready to revise.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/fountain-dark.png">
    <img src="assets/readme/fountain-light.png" alt="The marshland scene in Fountain script layout, with dialogue on the page and character word counts and scene navigation in Contents." width="1350">
  </picture>
</p>

*Fountain example from [bindars.dev](https://bindars.dev).*

## Install

### macOS

Bindars 1.9.2 requires **macOS 15 (Sequoia) or newer**. Open **Apple menu → About This Mac** to check the version and pick the right download.

- **Chip** says Apple M1, M2 or another M-series chip — [Download for Apple Silicon](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_aarch64.dmg)
- **Processor** says Intel — [Download for Intel](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_x86_64.dmg)

Open the DMG and drag **Bindars** into **Applications**. Both downloads are
signed with Developer ID and notarized by Apple. Intel users can get updates
from the [releases page](https://github.com/tcraid0/Bindars/releases/latest).
See the [installation notes](docs/installation.md#macos) for checksums, in-app
updates and what we tested.

### Debian / Ubuntu / Linux Mint

Download the x86_64 `.deb` from the [latest release](https://github.com/tcraid0/Bindars/releases/latest),
then install it:

```bash
sudo apt install ./Bindars_*_amd64.deb
```

Each release is installed and launched on Ubuntu 22.04 before publication.
Debian 12 or newer and current Linux Mint releases are expected to work, but
don't receive the same automated test.

Windows releases are pending native testing and code signing. AppImage and Arch
package distribution are paused. Other Linux distributions can
[build from source](#build-from-source); those builds aren't official releases.

## Documentation

- [Using Bindars](docs/usage.md): navigation, search, keyboard shortcuts,
  interface zoom, macOS spelling, and rendering rules.
- [Highlights and notes](docs/annotations.md): saving highlights and notes, file moves,
  exports, and recovery.
- [Saving your work](docs/recovery-and-privacy.md): autosave, Drafts, backups,
  and files left behind by interrupted saves.
- [Installation notes](docs/installation.md): platform support, checksums,
  updates, and known limitations.
- [Report a problem](https://github.com/tcraid0/Bindars/issues).

Raw HTML and remote images aren't rendered; see the
[rendering rules](docs/usage.md#rendering-rules) for supported local images and links.

## Build from source

Built with Tauri v2, React 19, TypeScript, and Tailwind CSS v4.
Use Node 24 LTS (`.nvmrc`); Node 22.12 or newer and Rust 1.91 or newer are required.

```bash
npm ci
npm run tauri -- build
```

Artifacts land in `src-tauri/target/release/bundle/`. Local builds may create
several platform-specific formats; see the [installation notes](docs/installation.md)
for the downloads the project currently publishes.

## Development

```bash
npm run tauri -- dev     # full app with hot reload
npm run dev             # frontend only (port 5173)
```

Run checks before committing:

```bash
npx tsc --noEmit                       # frontend types
cd src-tauri && cargo test --lib       # rust tests
cd .. && npm run test:workspace        # integration tests
```

## License

[MIT](LICENSE).
