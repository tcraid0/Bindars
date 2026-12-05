# Saving your work

Bindars saves your writing to ordinary document files, with autosave while
you edit. It keeps no separate hidden store of your writing, but every save
passes through a temporary hidden file beside the document, and an interrupted
save or a competing version can leave such a file behind. This page describes
where your work is saved, what a save can leave in the document's folder, and
what older builds may have left behind.

## What Bindars sends

Bindars has no account or telemetry. On Mac, Bindars contacts GitHub when you
check for updates or turn on automatic checks, which you can switch with
**Bindars → Check for Updates Automatically**. When a check finds an update,
Bindars downloads it from GitHub in the background and shows **Restart to
Update** in the toolbar. Automatic checks are off by default. If you leave them
off and never check for updates, Bindars sends nothing. GitHub sees your
internet address. Bindars never sends your documents. On Linux, get updates from the
[download page](https://github.com/tcraid0/Bindars/releases/latest).

## Autosave and the Drafts folder

While editing, autosave runs after 2.5 seconds of idle time, or within 10 seconds
of the first unsaved change while you keep typing. Autosave also runs when you
switch away from Bindars. Existing documents save to
their own files. New documents become ordinary Markdown files in **Bindars
Drafts**, inside your system's Documents folder, at their first autosave. Files
are named `Untitled.md`, `Untitled 2.md`, and so on without replacing existing
drafts. An empty, unchanged new document does not create a file.

While editing a file in this folder, **Save** opens the filename and location
dialog. A name with no extension is saved as `.md`. If that added-extension
filename already exists, Bindars leaves it untouched and asks for another name.
Selecting an existing file with a supported extension allows replacement through
the save dialog. Save As refuses a destination with saved highlights, notes, or
bookmarks; choose another name. After saving successfully elsewhere, Bindars removes the
original draft only if it can confirm that the draft has no highlights, notes,
or bookmarks, that the draft still holds the text Bindars last saved to it,
and that the new file still holds the text just saved. Otherwise it keeps the
draft and its Recent entry; annotations stay with that original path. Canceling the
dialog, or a name that cannot be used, leaves the draft in place and autosave
keeps running. Choosing the same file also leaves the draft in place. These
files can also be opened and managed like other documents, and follow the
backup or sync setup you use for their folder.

The folder is created only when needed. If Documents access is unavailable,
autosave pauses and **Save** lets you choose a location yourself. A failure
while saving the open file, or a conflict with changes made outside Bindars,
also pauses autosave and shows a warning. Resolve the warning or save
elsewhere to protect further edits.

A slow save shows **Saving…** after about two seconds, then **Still saving. Your
text is safe in this window.** after about thirty seconds.

On macOS, quitting from the Dock uses the same save decisions as **Quit Bindars**.
Logging out or shutting down first cancels the system request while Bindars
finishes its save decisions. After Bindars quits, you may need to request logout
or shutdown again. Force Quit cannot wait for unsaved work.

Changes since the last successful save can be lost after an unexpected
shutdown. Choosing **Don't save**, or **Use other version** after a document
changes outside Bindars, also loses the unsaved text; there is no recovery copy
of it. Autosave does not replace backups or a version
history you manage yourself.

## Making a copy before editing

While reading a saved document, open **Export options** and choose **Make a
copy…**. Choose a fresh filename and location. The suggested name adds `copy`
and keeps the source extension; a name without an extension also uses the source
extension. The dialog uses the system's usual save location.

Bindars refuses an existing destination file or a name that still has saved
highlights, notes, or bookmarks. It opens the new copy for editing only after
creation succeeds. Canceling or a failed save leaves you reading the original.
The copy contains the document text; annotations remain with the original path.

## Temporary files beside the document

Saving an existing file writes the complete new text to a hidden file in the
same folder first, named `.bindars-save-` followed by a unique suffix, and then
swaps it with the document. On macOS, saving keeps the file's creation date.
If the volume cannot safely swap files, replacement
is refused; use Save As with a new name or on a different drive. Exports write a hidden `.bindars-export-md-…` file first and
rename it over the destination. On Windows the temporary file for saves is
named `.bindars-tmp-…` and is not hidden. These files are plain, unencrypted
text and hold the whole document while the save runs. A save that completes removes them in the same
operation, except for a competing version, described below.

If Bindars quits, crashes, or the computer loses power during a save, one such
file can remain. Depending on the moment, it holds the text being saved while
the document still shows the previous version, or, on volumes where Bindars
swaps the two files, the previous version while the document already holds the
new text. Open it like any other text file to check which.

When another program changed the document between Bindars's last check and
the swap, Bindars keeps that displaced version instead of discarding it and
renames it to `Bindars recovered …` with the document's extension, visible
beside the document. The warning in the editor names the file. If that rename
fails, the version stays under its hidden `.bindars-save-` name, and the
warning names that file instead.

On macOS and Linux, filesystems without a working file-swap operation cannot
replace existing documents. On macOS, Bindars also requires the volume to report
swap support; missing or unverifiable support is refused before replacement.
This includes exFAT and FAT32 and can affect network shares. The editor keeps
your text, pauses autosave for that path, and offers **Save As**. Choose a new
filename or a different drive. Choosing **Keep my changes** does not bypass this check.
Creating a new file remains supported; choosing an existing destination on an
unsupported volume is refused. A file already changed before the revision check
still produces the normal conflict decision.

Bindars never deletes these leftovers on its own: a leftover can hold the only
remaining copy of some text. Review them and delete the ones you no longer
need. Deleted text may still be recoverable from the storage medium; Bindars
does not perform secure erasure. Neither autosave nor these files is a backup,
and they do not replace a version history you manage yourself.

## Recovery copies from older builds

Builds before 1.5.0 kept hidden recovery snapshots: complete, unencrypted
plaintext copies of documents being edited, with each document's name and, for
saved files, its absolute path. Earlier versions, unsaved-draft restore, and
discarded-text recovery were built on them and are gone. Current builds neither
read nor delete these copies.

If an older build ran on this device, the copies may still be on disk under the
per-user app-data directory for the identifier `io.github.tcraid0.bindars`:

- Linux: typically `~/.local/share/io.github.tcraid0.bindars/snapshots/v1/`
  (or under `$XDG_DATA_HOME` when configured).
- macOS: `~/Library/Application Support/io.github.tcraid0.bindars/snapshots/v1/`.
- Windows: `%APPDATA%\io.github.tcraid0.bindars\snapshots\v1\`.

Builds that used the older identifier `dev.bindars.app` kept theirs under that
name instead. The snapshot files are ordinary `.md` files and can be read by
hand. To remove them, quit Bindars and delete the `snapshots` folder. A file
named `snapshot-drafts-migration.json` beside it can be deleted too. Deleted
plaintext may still be recoverable from the storage medium; Bindars does not
perform secure erasure.

## Recent-file history upgrades and older builds

Since 1.4.4, recent-file history stores its format version and entries together in the
`recent-files` setting: `{ "version": 1, "files": [...] }`. Format 1 uses current
heading IDs. Bindars can convert the older array format; it reads the old
`config-version` first to determine whether heading IDs need conversion.
The old global version and annotation records are left unchanged.

Keeping the history and its version in one value prevents a failed upgrade
save from leaving converted headings paired with an old version marker.
It does not guarantee settings-file durability through a crash or power loss.
Failed reads leave recent history unavailable and prevent writes from an
empty startup state. A failed legacy conversion is not retried during that
session. Unsupported formats are preserved.

Builds before 1.4.4 may not understand this history format. Builds with the guarded
history loader show it as unavailable; earlier builds may replace it with a
new list when opening a file. There is no second legacy copy or automatic
downgrade conversion. Back up settings before switching back to an older build
if you need to retain recent files and their saved sections. This history
format change does not alter document contents, annotations, or session
precedence.

The `session` setting holds the last place Bindars reopens: a document and its
section, or Home (`{ "kind": "home" }`), each with the time it was saved. A copy
kept in the webview's local storage covers a failed settings write, and the newer
of the two wins. Builds before 1.6.1 ignore Home records. If an older document
record remains in the other store after a failed write, those builds may restore
that document instead of showing their welcome screen.

## Document navigation and disposable search data

Recent keeps up to 25 opened documents. Drafts lists the existing Bindars Drafts
folder independently of Recent; opening that view does not create the folder.
The sidebar explains: “New documents are saved here until you save them somewhere
else.” Saving elsewhere follows the retirement and notes rules above.
Adding or removing the optional browsing folder changes no document, annotation,
or autosave destination. Existing `workspace:root` preferences and their legacy
local-storage fallback continue to identify this one folder without conversion.

On macOS, Drafts isn't listed until Bindars has saved a draft or **Show earlier
drafts** has found one. This prevents Drafts itself from requesting Documents
access at launch. An empty `drafts-created` file in
`~/Library/Application Support/io.github.tcraid0.bindars/`
records this. It holds no document text or paths, and deleting it makes Drafts
wait again. It is separate from the macOS permission to access Documents.

At launch, the search index checks Recent and reads uncached or changed
documents, including when Home is the saved destination. Those reads can still
require access to the folders containing the documents.

Derived search data is stored separately in `document-search-v1.json` in the
per-user app-cache directory, bounded to 8 MiB on disk. It contains document
paths, names, headings, extracted prose excerpts and document links as ordinary,
unencrypted local data. Typical cache roots are `~/.cache/io.github.tcraid0.bindars/`
on Linux and `~/Library/Caches/io.github.tcraid0.bindars/` on macOS. The cache is
an optimization, not a document backup; it may contain an earlier excerpt until
reconciliation completes. It can be deleted while Bindars is closed and will be
rebuilt. Cache failure does not block document, preference or annotation access.
The payload versions both its structure and text extraction. Older versions are
discarded and rebuilt from the documents even when file sizes and modification
times are unchanged; rebuilding replaces the same cache file.

Old `workspace:index:v*` keys are removed from the loaded settings map and
atomically cleaned from `settings.json` when possible. A failed cleanup does not
reset unrelated settings; subsequent ordinary settings writes also omit those
keys. Reading-position and preference updates no longer rewrite the search
cache. Historical annotation-migration backups may still contain earlier settings
bytes and are preserved. Interface zoom has its own `interface-zoom` preference;
Actual Size never resets reader settings.
