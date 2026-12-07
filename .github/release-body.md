## Downloads

- **Mac (Apple Silicon):** `Bindars_1.9.0_aarch64.dmg`. Requires macOS 15.0 or newer; no Intel build.
- **Linux (x86_64):** install the `.deb` with `sudo apt install ./Bindars_*_amd64.deb`.

The Mac download is accompanied by `SHA256SUMS-macos.txt`; the Debian package has `SHA256SUMS`. The other Mac files (`.app.tar.gz`, `.sig` and `latest.json`) are used by the in-app update; you don't need to download them.

## Changes in 1.9.0

- The document sits on its own page in all four themes. The current Sidebar document, selected search result, and active Read or Edit control are easier to spot.
- Find keeps the page steady as you refine a common search. A compact count stays above the first line, and long Contents headings leave room for their bookmarks.
- On Mac, Home shows update progress and offers automatic downloads. When a download is ready, choose **Restart to Update** in the toolbar. A failed network recheck keeps that action available.
- The empty **Highlights & notes** panel explains how to make a note. Recovery actions are under **Missing notes?**. Removing a Recent item or folder reference offers an untimed **Undo**.
- Workspace search can index local documents while a cloud folder is slow. Waiting files become searchable as their storage responds.
- Reopening Bindars restores the window size and brings the saved heading back into view after fonts load. Shared-folder saves and Markdown exports protect temporary contents on Mac and preserve extended POSIX access rules on Linux, or offer Save As when preservation fails.

## Updating

On Mac with 1.8.x, choose **Bindars → Check for Updates…**, then **Install and Restart**. From 1.7.1 or earlier, quit Bindars and replace the application with the copy from the new DMG once. No format migration is needed. See [Saving your work](https://github.com/tcraid0/Bindars/blob/main/docs/recovery-and-privacy.md) for storage locations and downgrade limitations.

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

The native Mac reader was exercised on macOS 26.6.2 using an isolated app identifier. Checks covered relaunching at a saved heading and window size, refining Find with both side panels open, answering the update preference on Home, opening note recovery, and undoing a removal from Recent and Folders. The Linux storage checks included shared-folder permissions. The automated updater test exercised an offline recheck with an update already downloaded.

Clean-account upgrades, macOS 15 interactive use, and VoiceOver were outside this hands-on pass.
