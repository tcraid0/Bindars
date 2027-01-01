## Downloads

Both Mac downloads require **macOS 15 (Sequoia) or newer** and are signed and notarized. Choose **Apple menu → About This Mac** to check your version and processor.

- **[Mac — Apple Silicon](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_aarch64.dmg)** if **Chip** shows an Apple M-series chip.
- **[Mac — Intel](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_x86_64.dmg)** if **Processor** shows Intel.
- **Linux (x86_64)** — Install the `.deb` with `sudo apt install ./Bindars_*_amd64.deb`.

On Mac, open the DMG and drag **Bindars** into **Applications**. Open it from there.

To verify the download, use `SHA256SUMS-macos.txt` for Apple Silicon, `SHA256SUMS-macos-intel.txt` for Intel, or `SHA256SUMS` for Debian. You can ignore the `.app.tar.gz`, `.sig` and `latest.json` files. Bindars uses them for in-app updates.

## Changes in 1.9.2

This maintenance update keeps your documents, highlights, notes and settings in their existing formats.

- Home now labels the **Check for Updates** button beside the version. The automatic download prompt includes **Learn more** for privacy details. Retrying a check or download clears the previous error message.
- Save errors stay visible as you scroll. If Bindars needs a new location, you can choose **Save As…** or **Keep editing** when leaving Edit.
- Switching between Read and Edit keeps your place within long Fountain scenes.
- Switching themes or cancelling the Link form keeps your place in the editor. Paste a web address over selected words to turn them into a link.
- If you apply Bold or Italic with the cursor at the end of a word, the next words use regular text. Turning pasted bullet points into a checklist removes the extra bullets.
- In Styled view, completed tasks show a checkmark and dim slightly. Your file still uses ordinary Markdown.
- Highlights, bookmarks, Copy, search, theme changes and the Read/Edit switch now give brief visual feedback. A progress bar tracks update downloads. **Reader settings → Reduced effects** and your system’s reduced motion setting turn off the animations.
- The unsaved indicator is quieter while you type. When Bindars saves your changes as you return to Read, **Saved** appears briefly.
- Bindars now uses `serde_json` 1.0.157. It fixes three issues in the JSON parser, including a [stack overflow when reading malformed data](https://rustsec.org/advisories/RUSTSEC-2026-0650.html).
- The Markdown editor, bundled fonts and the app's background task library have received patch updates.
- The development tools include the [security fix for version range parsing](https://github.com/advisories/GHSA-rfgr-cjwv-66j6).

## Updating

To install manually on Mac, open the DMG, quit Bindars and drag Bindars into Applications, replacing the previous copy if prompted.

**Intel** — This is the first Intel download. The 1.9.2 update feed only contains an Apple Silicon archive. Until a newer release offers an Intel update, use the [releases page](https://github.com/tcraid0/Bindars/releases/latest) to check for Intel downloads, even if the app offers automatic updates.

**Apple Silicon** — To update in the app, choose **Bindars → Check for Updates…**. In 1.9.0, choose **Restart to Update** in the toolbar once the download finishes. In 1.8.x, choose **Install and Restart**. From 1.7.1 or earlier, quit Bindars and replace the application with the copy from the new DMG. See [Saving your work](https://github.com/tcraid0/Bindars/blob/main/docs/recovery-and-privacy.md) for storage locations and downgrade limitations.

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

The Intel download was built from the same 1.9.2 source. [Automated checks on Intel Macs](https://github.com/tcraid0/Bindars/actions/runs/53201418090) running macOS 15.8.3 and 26.7.3 verified the signed DMG and installed copy, opened Markdown and Fountain files, quit, and confirmed the documents were unchanged. We tested editing, saving, bookmarking, reopening and checking for updates under Rosetta on Apple Silicon. We have not tested a full interactive session on an Intel Mac or an Intel in-app upgrade.

We checked the editor and interface changes in WebKit on Apple Silicon with simulated file, clipboard and update operations. The checks covered all four themes, keyboard editing and both reduced motion settings. These checks do not exercise the native Mac installer or a live update.

On Apple Silicon running macOS 26.7.3, we launched the signed app from the update archive with disposable data. We checked Home’s update button with and without network access, saving and conflicts, recovery from a denied write, and refusal to overwrite an exFAT file. A document, bookmark and theme carried over from a test profile used with 1.9.0.

For Apple Silicon, the macOS 15 checks covered an unsigned build in CI. We did not test the signed Apple Silicon app on macOS 15, a clean browser download and offline install, or a full in-app upgrade and restart. Native permission prompts, delayed saves and recovery, Dock and logout behavior, spellcheck and printing were not fully tested for this release.
