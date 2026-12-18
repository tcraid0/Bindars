## Downloads

- **Mac (Apple Silicon)** — `Bindars_1.9.1_aarch64.dmg` requires macOS 15.0 or newer.
- **Linux (x86_64)** — Install the `.deb` with `sudo apt install ./Bindars_*_amd64.deb`.

Use `SHA256SUMS-macos.txt` to verify the Mac download or `SHA256SUMS` for the Debian package. Bindars downloads the other Mac files (`.app.tar.gz`, `.sig` and `latest.json`) for in-app updates.

## Changes in 1.9.1

This maintenance update keeps your documents, highlights, notes and settings in their existing formats.

- Save errors stay visible as you scroll. If Bindars needs a new location, you can choose **Save As…** or **Keep editing** when leaving Edit.
- Switching between Read and Edit keeps your place within long Fountain scenes.
- The unsaved indicator is quieter while you type. When Bindars saves your changes as you return to Read, **Saved** appears briefly.
- Bindars now uses `serde_json` 1.0.157. It fixes three issues in the JSON parser, including a [stack overflow when reading malformed data](https://rustsec.org/advisories/RUSTSEC-2026-0650.html).
- The Markdown editor, bundled fonts and the app's background task library have received patch updates.
- The development tools include the [security fix for version range parsing](https://github.com/advisories/GHSA-rfgr-cjwv-66j6).

## Updating

On Mac, choose **Bindars → Check for Updates…**. In 1.9.0, choose **Restart to Update** in the toolbar once the download finishes. In 1.8.x, choose **Install and Restart**. From 1.7.1 or earlier, quit Bindars and replace the application with the copy from the new DMG. See [Saving your work](https://github.com/tcraid0/Bindars/blob/main/docs/recovery-and-privacy.md) for storage locations and downgrade limitations.

On Linux, keep getting updates from the [download page](https://github.com/tcraid0/Bindars/releases/latest).

## Known limitations

- On macOS and Linux, existing files cannot be replaced on volumes without
  verified file-swap support, including exFAT/FAT32 and some network shares.
  Bindars keeps your text and offers Save As to a new name or another drive.
  Folder-change checks depend on filesystem identity and cannot reliably detect
  every replacement on some network shares.
- Mermaid diagrams explicitly enabling `forceLegacyMathML` can still show
  misplaced formulas in WebKit. Default math rendering is unaffected.
- Reading position restores a section rather than an exact pixel offset. Very
  last-moment scrolling or preference changes may not be recorded before quitting.
- A different document now opens from its top when it has no remembered place.
  This was checked from Recent and Folders; the native Open dialog route, where
  an earlier scroll offset could carry over, was not rechecked.
- At extreme interface zoom with the sidebar open, the remaining reading pane
  can require horizontal scrolling. This was reproduced at 300% in 1.6.3 and
  1.6.4 and has not changed.
- After an in-app update, the Dock's recent apps can show Bindars twice. Only
  one copy is running; the extra icon goes away when removed from the Dock.
- The update check does not use a proxy set in macOS System Settings.
- Some printed headings can be separated from their following content, and table
  headers may not repeat on continuation pages. Very wide tables can wrap words
  within cells. Native Linux and Windows printing remain unverified. The Mac
  print sheet may request Local Network access for printer discovery; its
  behavior with access denied has not been verified.
- A heading such as `user-content-fn-1` can capture a footnote's internal link.
- A quote block followed by tens of thousands of unmarked continuation lines
  can still be slow to open.
- Renaming or moving a document outside Bindars does not move its annotations
  automatically. Open **Highlights & notes → Missing notes? → Reconnect notes…** to reconnect them.
- A damaged annotation collection is preserved and can also prevent settings
  and recent files from loading. External repair may be needed; back up the
  original storage files first.
- A program writing through an already-open file handle may continue writing
  to an older file after Bindars replaces it. On Linux, an extended POSIX access list requires the original owner and group.
  When the app cannot preserve them, save under a new name. Other Linux extended
  attributes and Mac locked or hidden flags are outside the metadata preserved.
- Interrupted saves or competing edits can leave temporary files or a
  **Bindars recovered …** copy beside the document. Bindars never deletes these
  leftovers automatically; see [Saving your work](https://github.com/tcraid0/Bindars/blob/main/docs/recovery-and-privacy.md)
  before removing them.
- A save that never finishes, for example on a stalled network share, still
  cannot be cancelled, and Quit waits for it. After a failed save, autosave
  stays paused until you save by hand.
- Saving when you switch away does not apply while a dialog or the print sheet
  owns the window. Linux does not yet save on logout.

## Verification scope

On Apple Silicon, the workspace and Rust tests passed, including a separate save check on a temporary exFAT volume. We also checked the dependencies, update manifest signatures, third-party notices and parser performance in JavaScriptCore. The unsigned Mac app passed bundle validation, and the development build showed 1.9.1 on Home.
