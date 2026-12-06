//! The opened parent owns every operation: mutable ancestor paths cannot redirect
//! a save. Where supported, exchange retains the displaced entry for inspection.
//! Filesystems without exchange refuse replacement. New files may still be
//! created exclusively through an open file handle.
use std::ffi::{CString, OsStr};
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::atomic_write::{preserve_access_metadata, sync_directory};
use crate::document_io::{
    conditional_write_result, is_markdown_path, read_bounded_file, revision_from_bytes,
    ConditionalWriteResult, FileRevision, NewMarkdownFile,
};
use crate::file_errors::{
    NativeFileError, NativeFileErrorCategory as Category, NativeFileOperation as Op,
};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn changed_location() -> NativeFileError {
    NativeFileError::invalid(Op::InspectWriteTarget,
        "The document or its folder changed location. Reopen it, or use Save As to keep your edits.")
}

fn located_directory(dir: &File) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let mut buffer = vec![0u8; libc::PATH_MAX as usize];
        // SAFETY: F_GETPATH writes a NUL-terminated path into `buffer`. The
        // buffer is PATH_MAX bytes, which is the size that call requires.
        let result = unsafe { libc::fcntl(dir.as_raw_fd(), libc::F_GETPATH, buffer.as_mut_ptr()) };
        if result == -1 {
            return None;
        }
        let end = buffer.iter().position(|byte| *byte == 0)?;
        let text = OsStr::from_bytes(&buffer[..end]);
        if text.is_empty() {
            None
        } else {
            Some(PathBuf::from(text))
        }
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_link(format!("/proc/self/fd/{}", dir.as_raw_fd())).ok()
    }
}

/// Before publication, a folder that is not the one the document was opened
/// from, or not the one this save started in, leaves the file untouched.
fn folder_changed_before_replace() -> NativeFileError {
    NativeFileError::destination_changed(
        "The document's folder changed, so the file was not replaced. Reopen the document, or use Save As to keep your edits.",
    )
}

fn folder_moved_after_write(dir: &File, recovery_path: Option<&str>) -> NativeFileError {
    let folder = located_directory(dir);
    let location = folder
        .as_ref()
        .map(|path| format!(" The saved text went into {}.", path.display()))
        .unwrap_or_else(|| " The saved text went into the original folder.".to_string());
    let retained = recovery_path
        .and_then(|path| Path::new(path).file_name())
        .map(|name| match &folder {
            Some(path) => format!(" Another version is at {}.", path.join(name).display()),
            None => format!(
                " Another version is named {} in the original folder.",
                name.to_string_lossy()
            ),
        })
        .unwrap_or_default();
    NativeFileError::destination_changed(format!(
        "The folder moved during saving.{location}{retained} Use Save As to keep your current edits."
    ))
}

fn name_cstring(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
}

fn open_at(parent: &File, name: &OsStr, flags: i32, mode: u32) -> io::Result<File> {
    let name = name_cstring(name)?;
    // SAFETY: parent is a live directory fd; name is NUL-terminated. openat
    // returns a new owned descriptor, which is closed by File on every path.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            mode as libc::c_uint,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fd is a newly opened descriptor; this File takes sole ownership.
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn open_parent(path: &Path) -> Result<File, NativeFileError> {
    let parent = path
        .parent()
        .filter(|_| path.is_absolute())
        .ok_or_else(changed_location)?;
    let mut dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open("/")
        .map_err(|e| NativeFileError::from_io(Op::ResolveWriteParent, parent, e))?;
    for component in parent.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(name) => {
                dir = open_at(&dir, name, libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(|e| {
                    if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) {
                        changed_location()
                    } else {
                        NativeFileError::from_io(Op::ResolveWriteParent, parent, e)
                    }
                })?;
            }
            _ => return Err(changed_location()),
        }
    }
    Ok(dir)
}

fn same_parent(path: &Path, parent: &File) -> bool {
    let pair = open_parent(path).and_then(|dir| {
        dir.metadata()
            .map_err(|e| NativeFileError::from_io(Op::InspectWriteParent, path, e))
    });
    match (pair, parent.metadata()) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

fn remove_at(parent: &File, name: &OsStr) -> io::Result<()> {
    let name = name_cstring(name)?;
    // SAFETY: live fd and NUL-terminated single-component name; flags=0 never
    // follows a symlink or recursively removes a substituted directory.
    if unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), 0) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn rename_at(parent: &File, from: &OsStr, to: &OsStr, exchange: bool) -> io::Result<()> {
    let from = name_cstring(from)?;
    let to = name_cstring(to)?;
    // SAFETY: both names belong to the same live directory descriptor. No
    // ambient path resolution occurs. Neither operation follows final symlinks.
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            parent.as_raw_fd(),
            from.as_ptr(),
            parent.as_raw_fd(),
            to.as_ptr(),
            if exchange {
                libc::RENAME_SWAP
            } else {
                libc::RENAME_EXCL
            },
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            parent.as_raw_fd(),
            from.as_ptr(),
            parent.as_raw_fd(),
            to.as_ptr(),
            if exchange {
                libc::RENAME_EXCHANGE
            } else {
                libc::RENAME_NOREPLACE
            },
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn rename_flags_unsupported(error: &io::Error) -> bool {
    let Some(code) = error.raw_os_error() else {
        return false;
    };
    // Linux also uses EINVAL for unsupported rename flags and ENOSYS when the
    // kernel lacks renameat2. Our flags and single-component names are fixed.
    // Do not retry I/O/permission errors: a failed network rename is ambiguous.
    #[cfg(target_os = "linux")]
    if code == libc::EINVAL || code == libc::ENOSYS {
        return true;
    }
    code == libc::ENOTSUP || code == libc::EOPNOTSUPP
}

#[cfg(target_os = "macos")]
fn volume_supports_swap(parent: &File) -> io::Result<bool> {
    let mut volume = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: parent is a live fd and volume has room for the complete result.
    if unsafe { libc::fstatfs(parent.as_raw_fd(), volume.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: successful fstatfs initialized the result.
    let volume = unsafe { volume.assume_init() };
    let mount_bytes: Vec<u8> = volume.f_mntonname.iter().map(|byte| *byte as u8).collect();
    let end = mount_bytes
        .iter()
        .position(|byte| *byte == 0)
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidData))?;
    // Volume attributes require the volume root. Verify its device matches the
    // pinned destination directory, so a changed mount cannot grant capability.
    let root = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open(Path::new(OsStr::from_bytes(&mount_bytes[..end])))?;
    if root.metadata()?.dev() != parent.metadata()?.dev() {
        return Ok(false);
    }
    let mut attributes = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_CAPABILITIES,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    #[repr(C)]
    struct VolumeCapabilities {
        length: u32,
        capabilities: libc::vol_capabilities_attr_t,
    }
    let mut result = VolumeCapabilities {
        length: 0,
        capabilities: libc::vol_capabilities_attr_t {
            capabilities: [0; 4],
            valid: [0; 4],
        },
    };
    // SAFETY: pointers refer to initialized, correctly aligned C layouts.
    // Only a fixed-size capability attribute is requested; no variable data.
    if unsafe {
        libc::fgetattrlist(
            root.as_raw_fd(),
            (&mut attributes as *mut libc::attrlist).cast(),
            (&mut result as *mut VolumeCapabilities).cast(),
            std::mem::size_of::<VolumeCapabilities>(),
            0,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let index = libc::VOL_CAPABILITIES_INTERFACES;
    let swap = libc::VOL_CAP_INT_RENAME_SWAP;
    Ok(
        result.length as usize == std::mem::size_of::<VolumeCapabilities>()
            && result.capabilities.valid[index] & swap != 0
            && result.capabilities.capabilities[index] & swap != 0,
    )
}

fn open_document(parent: &File, path: &Path) -> Result<File, NativeFileError> {
    let name = path.file_name().ok_or_else(changed_location)?;
    // NONBLOCK avoids hanging on a FIFO substituted for the document. It has no
    // effect on regular-file reads; metadata below rejects every other kind.
    let file = open_at(parent, name, libc::O_RDONLY | libc::O_NONBLOCK, 0).map_err(|e| {
        if e.raw_os_error() == Some(libc::ELOOP) {
            changed_location()
        } else {
            NativeFileError::from_io(Op::ResolveDocument, path, e)
        }
    })?;
    let metadata = file
        .metadata()
        .map_err(|e| NativeFileError::from_io(Op::InspectWriteTarget, path, e))?;
    if !metadata.is_file() {
        return Err(changed_location());
    }
    if metadata.permissions().readonly() {
        return Err(NativeFileError::read_only(Op::SaveDocument, path));
    }
    Ok(file)
}

/// A competing writer can remove the displaced name after an exchange.
/// A failure after the name opened is not this case.
fn displaced_name_missing(error: &NativeFileError) -> bool {
    error.category == Category::NotFound && error.operation == Op::ResolveDocument
}

pub(crate) fn write_document(
    path: &Path,
    content: &str,
    expected: Option<&FileRevision>,
    force: bool,
) -> Result<ConditionalWriteResult, NativeFileError> {
    write_document_with(path, content, expected, force, |_| {})
}

pub(crate) fn create_document(
    path: &Path,
    content: &str,
) -> Result<NewMarkdownFile, NativeFileError> {
    match write_document_using(path, content, WriteMode::CreateNew, |_| {}, rename_at) {
        Ok(result) => Ok(NewMarkdownFile::Written(result)),
        // Only destination collisions advance draft numbering. A staging-file
        // failure (even EEXIST) remains a real error.
        Err(error)
            if error.category == Category::AlreadyExists
                && matches!(error.operation, Op::ReplaceFile | Op::SaveDocument) =>
        {
            Ok(NewMarkdownFile::AlreadyExists)
        }
        Err(error) => Err(error),
    }
}

enum WriteMode<'a> {
    Save {
        expected: Option<&'a FileRevision>,
        force: bool,
    },
    CreateNew,
}

fn create_file_with(
    parent: &File,
    path: &Path,
    mode: u32,
    write: impl FnOnce(&mut File) -> io::Result<FileRevision>,
) -> Result<FileRevision, NativeFileError> {
    let name = path.file_name().ok_or_else(changed_location)?;
    let mut created = open_at(
        parent,
        name,
        libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
        mode,
    )
    .map_err(|error| NativeFileError::from_io(Op::SaveDocument, path, error))?;
    // Keep ownership of the opened file through writes and sync. On failure,
    // leave any partial file: unlinking this name could delete an outside replacement.
    write(&mut created).map_err(|error| NativeFileError::incomplete_write(path, error))
}

// Explicit test seams, without global gates, permit deterministic concurrent
// processes/threads and mutations of exactly the destination under test.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SaveStage {
    Checked,
    /// The staging file exists and is still empty.
    Opened,
    Staged,
    Replacing,
    Created,
    Exchanged,
}

fn write_document_with(
    path: &Path,
    content: &str,
    expected: Option<&FileRevision>,
    force: bool,
    at_stage: impl FnMut(SaveStage),
) -> Result<ConditionalWriteResult, NativeFileError> {
    write_document_using(
        path,
        content,
        WriteMode::Save { expected, force },
        at_stage,
        rename_at,
    )
}

fn write_document_using(
    path: &Path,
    content: &str,
    mode: WriteMode<'_>,
    mut at_stage: impl FnMut(SaveStage),
    mut rename: impl FnMut(&File, &OsStr, &OsStr, bool) -> io::Result<()>,
) -> Result<ConditionalWriteResult, NativeFileError> {
    if !is_markdown_path(path) {
        return Err(NativeFileError::invalid(
            Op::ValidateDocument,
            "Not a supported file type (.md, .markdown, or .fountain).",
        ));
    }
    let parent = open_parent(path)?;
    let parent_metadata = parent
        .metadata()
        .map_err(|e| NativeFileError::from_io(Op::InspectWriteParent, path, e))?;
    let name = path.file_name().ok_or_else(changed_location)?;
    // The folder the document was opened from is part of its identity. A folder
    // substituted since then is not it, whether it holds a matching file (never
    // a conflict the editor could retry) or no file at all (never a forced
    // creation there).
    if let WriteMode::Save {
        expected: Some(expected),
        ..
    } = &mode
    {
        if !expected.same_folder(&parent_metadata) {
            return Err(folder_changed_before_replace());
        }
    }
    let (checked, source) = match mode {
        WriteMode::CreateNew => (None, None),
        WriteMode::Save { expected, force } => match open_document(&parent, path) {
            Ok(file) => {
                let (bytes, metadata) = read_bounded_file(path, &file, Op::CheckRevision)?;
                let revision = revision_from_bytes(&metadata, &parent_metadata, &bytes);
                if !force {
                    let expected = expected.ok_or_else(|| {
                        NativeFileError::invalid(
                            Op::CheckRevision,
                            "Missing expected revision for conditional write.",
                        )
                    })?;
                    if expected != &revision {
                        return Ok(conditional_write_result(path, true, revision));
                    }
                }
                // The handle stays open: the staged file takes its metadata below.
                (Some(revision), Some((file, metadata.permissions())))
            }
            Err(e)
                if force && e.category == crate::file_errors::NativeFileErrorCategory::NotFound =>
            {
                (None, None)
            }
            Err(e) => return Err(e),
        },
    };
    at_stage(SaveStage::Checked);
    // Some macOS filesystems accept RENAME_SWAP but perform plain replacement.
    // Require an explicit volume capability before putting the document at risk;
    // unavailable/unknown capability information also refuses replacement.
    #[cfg(target_os = "macos")]
    if checked.is_some() && !volume_supports_swap(&parent).unwrap_or(false) {
        return Err(NativeFileError::unsafe_replacement());
    }
    let unique = format!(
        "{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    );
    let temp_name = format!(".bindars-save-{unique}");
    let temp = OsStr::new(&temp_name);
    let create = || {
        #[cfg(target_os = "macos")]
        if source.is_some() {
            return crate::atomic_write::create_private_stage(&parent, temp);
        }
        let mode = if source.is_some() { 0o600 } else { 0o666 };
        open_at(
            &parent,
            temp,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            mode,
        )
    };
    let mut staged =
        create().map_err(|e| NativeFileError::from_io(Op::CreateTemporaryFile, path, e))?;
    at_stage(SaveStage::Opened);
    let prepare = (|| {
        staged
            .write_all(content.as_bytes())
            .map_err(|e| NativeFileError::from_io(Op::WriteTemporaryFile, path, e))?;
        if let Some((document, permissions)) = &source {
            preserve_access_metadata(document, permissions, &staged)
                .map_err(|e| NativeFileError::metadata_not_preserved(path, e))?;
        }
        staged
            .sync_all()
            .map_err(|e| NativeFileError::from_io(Op::SyncTemporaryFile, path, e))?;
        let metadata = staged
            .metadata()
            .map_err(|e| NativeFileError::from_io(Op::InspectSavedDocument, path, e))?;
        // Size and hash describe exactly the bytes Bindars wrote, never bytes
        // another writer may put at this name before the next save checks it.
        Ok::<_, NativeFileError>(revision_from_bytes(
            &metadata,
            &parent_metadata,
            content.as_bytes(),
        ))
    })();
    drop(staged);
    drop(source);
    let mut saved_revision = match prepare {
        Ok(revision) => revision,
        Err(e) => {
            let _ = remove_at(&parent, temp);
            return Err(e);
        }
    };
    at_stage(SaveStage::Staged);
    if !same_parent(path, &parent) {
        let _ = remove_at(&parent, temp);
        return Err(folder_changed_before_replace());
    }
    at_stage(SaveStage::Replacing);
    let exchanged = match rename(&parent, temp, name, checked.is_some()) {
        Ok(()) => checked.is_some(),
        Err(error) if rename_flags_unsupported(&error) => {
            let fallback = if checked.is_some() {
                // Never downgrade a conditional save to unconditional replacement.
                // The editor keeps its buffer and offers Save As to a new file.
                Err(NativeFileError::unsafe_replacement())
            } else {
                // The staged handle is closed. Release its space before creating
                // another copy; failure to remove it must not start a second write.
                remove_at(&parent, temp)
                    .map_err(|error| NativeFileError::from_io(Op::SaveDocument, path, error))?;
                create_file_with(&parent, path, 0o666, |created| {
                    at_stage(SaveStage::Created);
                    created.write_all(content.as_bytes())?;
                    created.sync_all()?;
                    Ok(revision_from_bytes(
                        &created.metadata()?,
                        &parent_metadata,
                        content.as_bytes(),
                    ))
                })
                .map(|revision| {
                    saved_revision = revision;
                })
            };
            let _ = remove_at(&parent, temp);
            fallback?;
            false
        }
        Err(error) => {
            let _ = remove_at(&parent, temp);
            let mut error = NativeFileError::from_io(Op::ReplaceFile, path, error);
            error
                .message
                .push_str(" Use Save As to keep your edits in a new file.");
            return Err(error);
        }
    };
    at_stage(SaveStage::Exchanged);
    let mut result = conditional_write_result(path, false, saved_revision);
    if let Some(checked) = checked.filter(|_| exchanged) {
        let displaced = open_document(&parent, &path.with_file_name(temp));
        let replaced = displaced.as_ref().is_err_and(displaced_name_missing);
        let displaced = displaced
            .and_then(|file| read_bounded_file(path, &file, Op::CheckRevision))
            .map(|(bytes, metadata)| revision_from_bytes(&metadata, &parent_metadata, &bytes));
        // Once exchanged, never roll back over a possible third writer. Retain
        // the displaced entry when the bytes observed here differ or cannot be
        // read. A write that completes after this read and before the unlink,
        // or through an old descriptor after the unlink, is not retained.
        // Metadata-only changes do not require a competing-content copy.
        let matches = displaced.as_ref().is_ok_and(|revision| {
            revision.size == checked.size && revision.content_hash == checked.content_hash
        });
        if !replaced && (!matches || remove_at(&parent, temp).is_err()) {
            let recovery_name = format!(
                "Bindars recovered {unique}.{}",
                path.extension()
                    .unwrap_or_else(|| OsStr::new("md"))
                    .to_string_lossy()
            );
            let retained_name = if rename(&parent, temp, OsStr::new(&recovery_name), false).is_ok()
            {
                OsStr::new(&recovery_name)
            } else {
                temp
            };
            result.recovery_path = Some(
                path.with_file_name(retained_name)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    let _ = sync_directory(&parent);
    // Our directory handle remains valid if a parent moves. Do not acknowledge
    // the obsolete pathname as a successful save into a replacement directory.
    if !same_parent(path, &parent) {
        return Err(folder_moved_after_write(
            &parent,
            result.recovery_path.as_deref(),
        ));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_io::open_markdown_file_impl;
    use crate::test_support::temp_leftovers;
    use std::fs;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::sync::{Arc, Barrier};

    fn fixture(label: &str) -> (std::path::PathBuf, std::path::PathBuf, FileRevision) {
        let root = crate::test_support::unique_temp_dir(label);
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        let path = root.join("document.md");
        fs::write(&path, "original").unwrap();
        let opened = open_markdown_file_impl(path.to_string_lossy().into_owned()).unwrap();
        (root, path, opened.revision)
    }

    fn unsupported_rename(_: &File, _: &OsStr, _: &OsStr, _: bool) -> io::Result<()> {
        Err(io::Error::from_raw_os_error(libc::ENOTSUP))
    }

    #[test]
    fn saves_sync_the_parent_directory_handle_they_rename_in() {
        // Saves ignore a sync failure, so a handle kind that cannot be synced
        // (such as O_PATH on Linux) would silently lose rename durability.
        let (root, path, _) = fixture("dir-sync");
        let parent = open_parent(&path).unwrap();
        sync_directory(&parent).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn creation_fallback_releases_the_staged_handle_and_name_before_creating() {
        let (root, path, _) = fixture("creation-space");
        fs::remove_file(&path).unwrap();
        let mut checked_handle = false;
        let mut checked_name = false;
        write_document_using(
            &path,
            "local",
            WriteMode::CreateNew,
            |stage| {
                if stage == SaveStage::Staged {
                    let temp = fs::read_dir(&root)
                        .unwrap()
                        .map(|e| e.unwrap().path())
                        .find(|p| {
                            p.file_name()
                                .unwrap()
                                .to_string_lossy()
                                .starts_with(".bindars-save-")
                        })
                        .unwrap();
                    let staged = fs::metadata(temp).unwrap();
                    // Inspect descriptors in this test process only. Comparing inode
                    // identity also handles unrelated tests opening/reusing fd numbers.
                    let fd_dir = if cfg!(target_os = "macos") {
                        "/dev/fd"
                    } else {
                        "/proc/self/fd"
                    };
                    for entry in fs::read_dir(fd_dir).unwrap() {
                        let Some(fd) = entry
                            .ok()
                            .and_then(|e| e.file_name().to_str()?.parse::<i32>().ok())
                        else {
                            continue;
                        };
                        let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
                        // SAFETY: fstat only writes to the allocated stat; another
                        // thread closing this fd produces an error, never a dereference.
                        if unsafe { libc::fstat(fd, metadata.as_mut_ptr()) } == 0 {
                            // SAFETY: successful fstat initialized the entire value.
                            let metadata = unsafe { metadata.assume_init() };
                            #[cfg(target_os = "macos")]
                            let device = metadata.st_dev as u64;
                            #[cfg(target_os = "linux")]
                            let device = metadata.st_dev;
                            assert_ne!(
                                (device, metadata.st_ino),
                                (staged.dev(), staged.ino()),
                                "staging handle must be closed before fallback"
                            );
                        }
                    }
                    checked_handle = true;
                }
                if stage == SaveStage::Created {
                    assert!(!fs::read_dir(&root).unwrap().any(|e| e
                        .unwrap()
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".bindars-save-")));
                    checked_name = true;
                }
            },
            unsupported_rename,
        )
        .unwrap();
        assert!(checked_handle && checked_name);
        assert_eq!(fs::read_to_string(&path).unwrap(), "local");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn create_only_never_replaces_occupied_destinations() {
        for forced_fallback in [false, true] {
            for late in [false, true] {
                for kind in ["file", "readonly", "symlink", "dangling", "directory"] {
                    let (root, path, _) = fixture("exclusive-create");
                    fs::remove_file(&path).unwrap();
                    let other = root.join("other.md");
                    fs::write(&other, "other document").unwrap();
                    let occupy = || match kind {
                        "symlink" => symlink(&other, &path).unwrap(),
                        "dangling" => symlink(root.join("absent.md"), &path).unwrap(),
                        "directory" => fs::create_dir(&path).unwrap(),
                        _ => {
                            fs::write(&path, "outside replacement").unwrap();
                            if kind == "readonly" {
                                fs::set_permissions(&path, fs::Permissions::from_mode(0o400))
                                    .unwrap();
                            }
                        }
                    };
                    if !late {
                        occupy();
                    }
                    let error = write_document_using(
                        &path,
                        "local",
                        WriteMode::CreateNew,
                        |stage| {
                            if late && stage == SaveStage::Staged {
                                occupy();
                            }
                        },
                        if forced_fallback {
                            unsupported_rename
                        } else {
                            rename_at
                        },
                    )
                    .unwrap_err();
                    assert_eq!(
                        error.category,
                        Category::AlreadyExists,
                        "{kind}, late={late}, fallback={forced_fallback}"
                    );
                    assert_eq!(fs::read_to_string(&other).unwrap(), "other document");
                    match kind {
                        "directory" => assert!(path.is_dir()),
                        "symlink" | "dangling" => assert!(fs::symlink_metadata(&path)
                            .unwrap()
                            .file_type()
                            .is_symlink()),
                        _ => assert_eq!(fs::read_to_string(&path).unwrap(), "outside replacement"),
                    }
                    // The public creation result must let draft numbering continue.
                    assert!(matches!(
                        create_document(&path, "retry").unwrap(),
                        NewMarkdownFile::AlreadyExists
                    ));
                    fs::remove_dir_all(root).unwrap();
                }
            }
        }
    }

    #[test]
    fn failed_direct_creation_keeps_partial_bytes_and_never_deletes_a_replacement() {
        for replace in [false, true] {
            for code in [
                libc::ENOSPC,
                libc::EROFS,
                libc::EACCES,
                libc::ENOENT,
                libc::ETIMEDOUT,
            ] {
                let (root, path, _) = fixture("failed-created-write");
                fs::remove_file(&path).unwrap();
                let parent = open_parent(&path).unwrap();
                let retained = root.join("claimed.md");
                let error = create_file_with(&parent, &path, 0o600, |created| {
                    created.write_all(b"partial")?;
                    if replace {
                        fs::rename(&path, &retained).unwrap();
                        fs::write(&path, "outside replacement").unwrap();
                        fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
                    }
                    // A write or final sync can fail after bytes were published.
                    Err(io::Error::from_raw_os_error(code))
                })
                .unwrap_err();
                assert_eq!(error.category, Category::IncompleteWrite);
                assert!(error.message.contains("may be incomplete"));
                assert!(!error.message.contains("was not changed"));
                assert_eq!(
                    fs::read_to_string(&path).unwrap(),
                    if replace {
                        "outside replacement"
                    } else {
                        "partial"
                    }
                );
                if replace {
                    assert_eq!(fs::read_to_string(&retained).unwrap(), "partial");
                }
                fs::remove_dir_all(root).unwrap();
            }
        }
    }

    #[test]
    fn supported_filesystem_saves_and_checks_revisions() {
        let (root, path, revision) = fixture("supported-save");
        let saved = write_document_with(&path, "local", Some(&revision), false, |_| {}).unwrap();
        assert!(!saved.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "local");
        let opened = open_markdown_file_impl(path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(saved.current_revision, opened.revision);
        fs::write(&path, "outside before save").unwrap();
        let conflict = write_document_with(
            &path,
            "rejected",
            Some(&saved.current_revision),
            false,
            |_| {},
        )
        .unwrap();
        assert!(conflict.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside before save");
        let overwrite = write_document_with(
            &path,
            "explicit overwrite",
            Some(&saved.current_revision),
            true,
            |_| {},
        )
        .unwrap();
        assert!(!overwrite.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "explicit overwrite");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unsupported_exchange_preserves_original_and_competing_edits_even_when_forced() {
        for force in [false, true] {
            for competing in [false, true] {
                let (root, path, revision) = fixture("refused-replacement");
                let error = write_document_using(
                    &path,
                    "local unsaved text",
                    WriteMode::Save {
                        expected: Some(&revision),
                        force,
                    },
                    |stage| {
                        if competing && stage == SaveStage::Replacing {
                            fs::write(&path, "outside after check").unwrap();
                        }
                    },
                    unsupported_rename,
                )
                .unwrap_err();
                assert_eq!(error.detail, "unsafe-replacement");
                assert!(error.message.contains("Save As"));
                assert_eq!(
                    fs::read_to_string(&path).unwrap(),
                    if competing {
                        "outside after check"
                    } else {
                        "original"
                    }
                );
                assert_eq!(
                    fs::read_dir(&root).unwrap().count(),
                    1,
                    "staged text must be removed"
                );
                let copy = root.join("saved-copy.md");
                let saved = write_document_using(
                    &copy,
                    "local unsaved text",
                    WriteMode::CreateNew,
                    |_| {},
                    unsupported_rename,
                )
                .unwrap();
                assert!(!saved.conflict);
                assert_eq!(fs::read_to_string(copy).unwrap(), "local unsaved text");
                fs::remove_dir_all(root).unwrap();
            }
        }
    }

    #[test]
    fn unsupported_exchange_still_reports_a_preexisting_conflict() {
        let (root, path, revision) = fixture("unsupported-conflict");
        fs::write(&path, "outside before check").unwrap();
        let result = write_document_using(
            &path,
            "local",
            WriteMode::Save {
                expected: Some(&revision),
                force: false,
            },
            |_| {},
            unsupported_rename,
        )
        .unwrap();
        assert!(result.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside before check");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "run with TMPDIR on a disposable volume without RENAME_SWAP support"]
    fn macos_volume_without_swap_refuses_replacement() {
        let (root, path, revision) = fixture("real-unsupported-volume");
        let parent = open_parent(&path).unwrap();
        assert!(!volume_supports_swap(&parent).unwrap());
        for force in [false, true] {
            let error =
                write_document_with(&path, "local", Some(&revision), force, |_| {}).unwrap_err();
            assert_eq!(error.detail, "unsafe-replacement");
            assert_eq!(fs::read_to_string(&path).unwrap(), "original");
            // macOS can create ._ AppleDouble metadata on exFAT. Only our
            // staged-save files would indicate an incomplete refusal cleanup.
            assert!(temp_leftovers(&root).is_empty());
        }
        let copy = root.join("new-copy.md");
        write_document_using(&copy, "local", WriteMode::CreateNew, |_| {}, rename_at).unwrap();
        assert_eq!(fs::read_to_string(copy).unwrap(), "local");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_a_missing_displaced_name_counts_as_a_plain_replace() {
        let path = Path::new("/tmp/document.md");
        let not_found = || io::Error::from(io::ErrorKind::NotFound);
        assert!(displaced_name_missing(&NativeFileError::from_io(
            Op::ResolveDocument,
            path,
            not_found()
        )));
        for operation in [Op::InspectWriteTarget, Op::CheckRevision] {
            assert!(!displaced_name_missing(&NativeFileError::from_io(
                operation,
                path,
                not_found()
            )));
        }
        assert!(!displaced_name_missing(&NativeFileError::from_io(
            Op::ResolveDocument,
            path,
            io::Error::from(io::ErrorKind::PermissionDenied)
        )));
    }

    #[test]
    fn displaced_entry_removed_after_exchange_is_an_ordinary_save() {
        // Another writer can remove the displaced name after a supported swap;
        // nothing remains to retain or report in that case.
        let (root, path, revision) = fixture("displaced-removed");
        let result = write_document_with(&path, "local", Some(&revision), false, |stage| {
            if stage == SaveStage::Exchanged {
                fs::remove_file(&temp_leftovers(&root)[0]).unwrap();
            }
        })
        .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "local");
        assert!(result.recovery_path.is_none());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fallback_creation_never_clobbers_an_entry_that_appeared_before_claiming() {
        for symlink_target in [false, true] {
            let (root, path, _) = fixture("fallback-create-race");
            fs::remove_file(&path).unwrap();
            let other = root.join("other.md");
            fs::write(&other, "other document").unwrap();
            let result = write_document_using(
                &path,
                "local",
                WriteMode::Save {
                    expected: None,
                    force: true,
                },
                |stage| {
                    if stage == SaveStage::Replacing {
                        if symlink_target {
                            symlink(&other, &path).unwrap();
                        } else {
                            fs::write(&path, "outside new file").unwrap();
                        }
                    }
                },
                unsupported_rename,
            );
            assert!(result.is_err());
            assert_eq!(
                fs::read_to_string(&path).unwrap(),
                if symlink_target {
                    "other document"
                } else {
                    "outside new file"
                }
            );
            assert_eq!(fs::read_to_string(other).unwrap(), "other document");
            assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn fallback_creation_writes_the_claimed_handle_after_name_substitution() {
        let (root, path, _) = fixture("fallback-claimed-handle");
        fs::remove_file(&path).unwrap();
        let moved = root.join("claimed.md");
        let other = root.join("other.md");
        fs::write(&other, "other document").unwrap();
        write_document_using(
            &path,
            "local",
            WriteMode::Save {
                expected: None,
                force: true,
            },
            |stage| {
                if stage == SaveStage::Created {
                    fs::rename(&path, &moved).unwrap();
                    symlink(&other, &path).unwrap();
                }
            },
            unsupported_rename,
        )
        .unwrap();
        assert_eq!(fs::read_to_string(moved).unwrap(), "local");
        assert_eq!(fs::read_to_string(other).unwrap(), "other document");
        assert!(fs::symlink_metadata(path).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fallback_replacement_never_follows_a_substituted_symlink() {
        for force in [false, true] {
            let (root, path, revision) = fixture("fallback-replace-symlink");
            let other = root.join("other.md");
            fs::write(&other, "original").unwrap();
            let error = write_document_using(
                &path,
                "local",
                WriteMode::Save {
                    expected: Some(&revision),
                    force,
                },
                |stage| {
                    if stage == SaveStage::Replacing {
                        fs::remove_file(&path).unwrap();
                        symlink(&other, &path).unwrap();
                    }
                },
                unsupported_rename,
            )
            .unwrap_err();
            assert_eq!(error.detail, "unsafe-replacement");
            assert!(fs::symlink_metadata(&path)
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(fs::read_to_string(&path).unwrap(), "original");
            assert_eq!(fs::read_to_string(other).unwrap(), "original");
            assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn fallback_saves_remain_bound_to_the_original_parent() {
        for create in [false, true] {
            let (root, path, revision) = fixture("fallback-parent-move");
            if create {
                fs::remove_file(&path).unwrap();
            }
            let moved = root.with_extension("moved");
            let other = root.with_extension("other");
            fs::create_dir(&other).unwrap();
            fs::write(other.join("document.md"), "other document").unwrap();
            let error = write_document_using(
                &path,
                "local",
                WriteMode::Save {
                    expected: Some(&revision),
                    force: create,
                },
                |stage| {
                    if stage == SaveStage::Replacing {
                        fs::rename(&root, &moved).unwrap();
                        symlink(&other, &root).unwrap();
                    }
                },
                unsupported_rename,
            )
            .unwrap_err();
            if create {
                assert_eq!(error.detail, "destination-changed");
                assert!(error.message.contains(moved.to_string_lossy().as_ref()));
            } else {
                assert_eq!(error.detail, "unsafe-replacement");
            }
            assert_eq!(
                fs::read_to_string(other.join("document.md")).unwrap(),
                "other document"
            );
            assert_eq!(
                fs::read_to_string(moved.join("document.md")).unwrap(),
                if create { "local" } else { "original" }
            );
            assert_eq!(fs::read_dir(&moved).unwrap().count(), 1);
            fs::remove_file(&root).unwrap();
            fs::remove_dir_all(moved).unwrap();
            fs::remove_dir_all(other).unwrap();
        }
    }

    #[test]
    fn fallback_is_limited_to_unsupported_rename_flags() {
        let mut unsupported = vec![libc::ENOTSUP, libc::EOPNOTSUPP];
        #[cfg(target_os = "linux")]
        unsupported.extend([libc::ENOSYS, libc::EINVAL]);
        unsupported.dedup();
        let mut rejected = vec![
            libc::EACCES,
            libc::EIO,
            libc::EEXIST,
            libc::ENOENT,
            libc::EINTR,
        ];
        #[cfg(target_os = "macos")]
        rejected.extend([libc::EINVAL, libc::ENOSYS]);
        rejected.dedup();
        for (codes, should_save) in [(unsupported, true), (rejected, false)] {
            for code in codes {
                for create in [false, true] {
                    let should_save = should_save && create;
                    let (root, path, revision) = fixture("fallback-error-gate");
                    if create {
                        fs::remove_file(&path).unwrap();
                    }
                    let result = write_document_using(
                        &path,
                        "local",
                        WriteMode::Save {
                            expected: Some(&revision),
                            force: create,
                        },
                        |_| {},
                        |_, _, _, _| Err(io::Error::from_raw_os_error(code)),
                    );
                    assert_eq!(result.is_ok(), should_save, "errno {code}, create {create}");
                    if should_save {
                        assert_eq!(fs::read_to_string(&path).unwrap(), "local");
                    } else if create {
                        assert!(!path.exists());
                    } else {
                        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
                    }
                    assert_eq!(
                        fs::read_dir(&root).unwrap().count(),
                        usize::from(!create || should_save)
                    );
                    fs::remove_dir_all(root).unwrap();
                }
            }
        }
    }

    #[test]
    fn preserves_the_actual_version_displaced_after_revision_checking() {
        for force in [false, true] {
            for stage in [SaveStage::Checked, SaveStage::Staged, SaveStage::Replacing] {
                let (root, path, revision) = fixture("displaced-write");
                let result = write_document_with(&path, "local", Some(&revision), force, |at| {
                    if at == stage {
                        fs::write(&path, "outside after check").unwrap();
                    }
                })
                .unwrap();
                assert_eq!(fs::read_to_string(&path).unwrap(), "local");
                assert_eq!(
                    fs::read_to_string(result.recovery_path.unwrap()).unwrap(),
                    "outside after check"
                );
                assert_eq!(
                    result.current_revision.content_hash,
                    crate::document_io::stable_hash_hex(b"local")
                );
                fs::remove_dir_all(root).unwrap();
            }
        }
    }

    #[test]
    fn concurrent_saves_preserve_the_losing_version() {
        let (root, path, revision) = fixture("concurrent-exchange");
        let barrier = Arc::new(Barrier::new(2));
        let threads: Vec<_> = ["first", "second"]
            .into_iter()
            .map(|words| {
                let (path, revision, barrier) = (path.clone(), revision.clone(), barrier.clone());
                std::thread::spawn(move || {
                    write_document_with(&path, words, Some(&revision), false, |stage| {
                        if stage == SaveStage::Checked {
                            barrier.wait();
                        }
                    })
                    .unwrap()
                })
            })
            .collect();
        let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
        let copies: Vec<_> = results
            .iter()
            .filter_map(|r| r.recovery_path.as_ref())
            .collect();
        assert_eq!(copies.len(), 1);
        let mut contents = vec![
            fs::read_to_string(&path).unwrap(),
            fs::read_to_string(copies[0]).unwrap(),
        ];
        contents.sort();
        assert_eq!(contents, ["first", "second"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn external_write_after_exchange_is_never_replaced_by_recovery() {
        let (root, path, revision) = fixture("third-writer");
        let result = write_document_with(&path, "local", Some(&revision), false, |stage| {
            if stage == SaveStage::Staged {
                fs::write(&path, "outside one").unwrap();
            }
            if stage == SaveStage::Exchanged {
                fs::write(&path, "outside two").unwrap();
            }
        })
        .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside two");
        assert_eq!(
            fs::read_to_string(result.recovery_path.unwrap()).unwrap(),
            "outside one"
        );
        let next =
            write_document(&path, "local next", Some(&result.current_revision), false).unwrap();
        assert!(next.conflict);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn symlink_substitution_never_writes_the_other_document_even_when_contents_match() {
        for stage in [
            None,
            Some(SaveStage::Checked),
            Some(SaveStage::Staged),
            Some(SaveStage::Replacing),
        ] {
            for force in [false, true] {
                let (root, path, revision) = fixture("symlink-save");
                let other = root.join("other.md");
                fs::write(&other, "original").unwrap();
                let replace = || {
                    fs::remove_file(&path).unwrap();
                    symlink(&other, &path).unwrap();
                };
                if stage.is_none() {
                    replace();
                }
                let result = write_document_with(&path, "local", Some(&revision), force, |at| {
                    if Some(at) == stage {
                        replace();
                    }
                });
                assert_eq!(fs::read_to_string(&other).unwrap(), "original");
                if stage.is_none() {
                    assert!(result.is_err());
                } else {
                    let copy = result.unwrap().recovery_path.unwrap();
                    assert!(fs::symlink_metadata(copy).unwrap().file_type().is_symlink());
                }
                fs::remove_dir_all(root).unwrap();
            }
        }
    }

    #[test]
    fn substituted_parent_cannot_redirect_staging_replacement_or_acknowledgment() {
        for stage in [
            SaveStage::Checked,
            SaveStage::Staged,
            SaveStage::Replacing,
            SaveStage::Exchanged,
        ] {
            let (root, path, revision) = fixture("parent-save");
            let moved = root.with_extension("moved");
            let other = root.with_extension("other");
            fs::create_dir(&other).unwrap();
            fs::write(other.join("document.md"), "other document").unwrap();
            let result = write_document_with(&path, "local", Some(&revision), false, |at| {
                if at == stage {
                    fs::rename(&root, &moved).unwrap();
                    symlink(&other, &root).unwrap();
                }
            });
            let error = result.expect_err("a moved folder must not be acknowledged");
            assert_eq!(error.detail, "destination-changed");
            if matches!(stage, SaveStage::Replacing | SaveStage::Exchanged) {
                let folder_name = moved.file_name().unwrap().to_string_lossy();
                assert!(
                    error.message.contains(folder_name.as_ref()),
                    "moved-folder error should name the original folder: {}",
                    error.message
                );
            }
            assert_eq!(
                fs::read_to_string(other.join("document.md")).unwrap(),
                "other document"
            );
            assert_eq!(
                fs::read_to_string(moved.join("document.md")).unwrap(),
                if matches!(stage, SaveStage::Replacing | SaveStage::Exchanged) {
                    "local"
                } else {
                    "original"
                }
            );
            assert_eq!(fs::read_dir(&moved).unwrap().count(), 1);
            fs::remove_file(&root).unwrap();
            fs::remove_dir_all(moved).unwrap();
            fs::remove_dir_all(other).unwrap();
        }
    }

    #[test]
    fn retained_version_is_reported_in_the_moved_folder() {
        for stage in [SaveStage::Replacing, SaveStage::Exchanged] {
            let (root, path, revision) = fixture("retained-parent-move");
            let moved = root.with_extension("moved");
            let other = root.with_extension("other");
            fs::create_dir(&other).unwrap();
            fs::write(other.join("document.md"), "other document").unwrap();
            let error = write_document_with(&path, "local", Some(&revision), false, |at| {
                if at == SaveStage::Checked {
                    fs::write(&path, "outside after check").unwrap();
                }
                if at == stage {
                    fs::rename(&root, &moved).unwrap();
                    symlink(&other, &root).unwrap();
                }
            })
            .expect_err("a moved folder must not be acknowledged");
            assert_eq!(error.detail, "destination-changed");
            let retained: Vec<_> = fs::read_dir(&moved)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.file_name().unwrap() != "document.md")
                .collect();
            assert_eq!(retained.len(), 1);
            assert_eq!(
                fs::read_to_string(&retained[0]).unwrap(),
                "outside after check"
            );
            assert!(
                error
                    .message
                    .contains(retained[0].to_string_lossy().as_ref()),
                "error must name the retained file's actual location: {}",
                error.message
            );
            let obsolete = root.join(retained[0].file_name().unwrap());
            assert!(!error.message.contains(obsolete.to_string_lossy().as_ref()));
            assert_eq!(
                fs::read_to_string(moved.join("document.md")).unwrap(),
                "local"
            );
            assert_eq!(
                fs::read_to_string(other.join("document.md")).unwrap(),
                "other document"
            );
            fs::remove_file(&root).unwrap();
            fs::remove_dir_all(moved).unwrap();
            fs::remove_dir_all(other).unwrap();
        }
    }

    /// Moves the opened folder away and puts a real directory holding an
    /// identical file at the old pathname. With `same_mtime` the replacement
    /// also carries the original timestamp, so only folder identity differs.
    fn substitute_folder(root: &Path, path: &Path, same_mtime: bool) -> PathBuf {
        let modified = fs::metadata(path).unwrap().modified().unwrap();
        let moved = root.with_extension("moved");
        fs::rename(root, &moved).unwrap();
        fs::create_dir(root).unwrap();
        fs::write(path, "original").unwrap();
        let replacement_modified = if same_mtime {
            modified
        } else {
            modified + std::time::Duration::from_secs(5)
        };
        set_modified(path, replacement_modified);
        moved
    }

    fn set_modified(path: &Path, modified: SystemTime) {
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
    }

    #[test]
    fn a_folder_substituted_since_opening_is_refused_even_with_matching_bytes_and_time() {
        for (same_mtime, force) in [(true, false), (false, false), (true, true)] {
            let (root, path, revision) = fixture("folder-substituted");
            let moved = substitute_folder(&root, &path, same_mtime);

            let error = write_document(&path, "local edits", Some(&revision), force)
                .expect_err("a substituted folder must not receive the edits");

            // Never a conflict: the editor retries equal-content conflicts.
            assert_eq!(error.detail, "destination-changed");
            assert_eq!(fs::read_to_string(&path).unwrap(), "original");
            assert_eq!(
                fs::read_to_string(moved.join("document.md")).unwrap(),
                "original"
            );
            assert!(temp_leftovers(&root).is_empty());
            fs::remove_dir_all(root).unwrap();
            fs::remove_dir_all(moved).unwrap();
        }
    }

    #[test]
    fn a_forced_save_never_creates_the_document_in_a_substituted_folder() {
        // Overwrite after a conflict, with the folder swapped for one that does
        // not hold the file: the missing-file creation path must not run there.
        let (root, path, revision) = fixture("folder-substituted-empty");
        let moved = substitute_folder(&root, &path, true);
        fs::remove_file(&path).unwrap();

        let error = write_document(&path, "local edits", Some(&revision), true)
            .expect_err("a substituted folder must not receive a forced creation");

        assert_eq!(error.detail, "destination-changed");
        assert!(
            !path.exists(),
            "nothing may be created in the replacement folder"
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        assert_eq!(
            fs::read_to_string(moved.join("document.md")).unwrap(),
            "original"
        );
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(moved).unwrap();
    }

    #[test]
    fn an_unchanged_folder_saves_normally_and_keeps_its_identity() {
        let (root, path, revision) = fixture("folder-unchanged");
        assert!(revision.folder_id.is_some());

        let saved = write_document(&path, "local edits", Some(&revision), false).unwrap();
        assert!(!saved.conflict);
        assert_eq!(saved.current_revision.folder_id, revision.folder_id);
        assert_eq!(fs::read_to_string(&path).unwrap(), "local edits");

        // A touch that keeps the bytes is still the same document in the same
        // folder: the timestamp conflict carries the same folder identity, so
        // the editor's equal-content retry with that revision goes through.
        let saved_at = fs::metadata(&path).unwrap().modified().unwrap();
        set_modified(&path, saved_at + std::time::Duration::from_secs(5));
        let touched =
            write_document(&path, "more edits", Some(&saved.current_revision), false).unwrap();
        assert!(touched.conflict);
        assert_eq!(touched.current_revision.folder_id, revision.folder_id);
        let retried =
            write_document(&path, "more edits", Some(&touched.current_revision), false).unwrap();
        assert!(!retried.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "more edits");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_real_directory_substituted_during_the_save_still_hits_the_during_save_checks() {
        for stage in [SaveStage::Staged, SaveStage::Exchanged] {
            let (root, path, revision) = fixture("folder-substituted-mid-save");
            let mut moved = None;
            let error = write_document_with(&path, "local", Some(&revision), false, |at| {
                if at == stage {
                    moved = Some(substitute_folder(&root, &path, true));
                }
            })
            .expect_err("a folder replaced during saving must not be acknowledged");
            let moved = moved.unwrap();

            assert_eq!(error.detail, "destination-changed");
            assert_eq!(fs::read_to_string(&path).unwrap(), "original");
            assert_eq!(
                fs::read_to_string(moved.join("document.md")).unwrap(),
                if stage == SaveStage::Exchanged {
                    "local"
                } else {
                    "original"
                }
            );
            assert!(temp_leftovers(&root).is_empty());
            assert!(temp_leftovers(&moved).is_empty());
            fs::remove_dir_all(root).unwrap();
            fs::remove_dir_all(moved).unwrap();
        }
    }

    #[test]
    fn save_as_and_copy_establish_the_destination_folder_as_the_new_identity() {
        let (root, path, revision) = fixture("folder-new-identity");
        let elsewhere = root.with_extension("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        let elsewhere_id = crate::document_io::folder_identity(&fs::metadata(&elsewhere).unwrap());
        assert_ne!(elsewhere_id, revision.folder_id);

        // Save As: no expected revision, force.
        let saved_as = write_document(&elsewhere.join("saved-as.md"), "edits", None, true).unwrap();
        assert_eq!(saved_as.current_revision.folder_id, elsewhere_id);
        // Make a copy and draft creation: exclusive creation.
        let NewMarkdownFile::Written(copied) =
            create_document(&elsewhere.join("copy.md"), "edits").unwrap()
        else {
            panic!("copy destination was free");
        };
        assert_eq!(copied.current_revision.folder_id, elsewhere_id);

        // The new identity then saves normally there, and the moved-away
        // original folder is untouched by any of it.
        let again = write_document(
            &elsewhere.join("saved-as.md"),
            "more edits",
            Some(&saved_as.current_revision),
            false,
        )
        .unwrap();
        assert!(!again.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(elsewhere).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saves_keep_the_documents_acl_extended_attributes_and_mode() {
        use crate::test_support::access_metadata::{acl_text, add_acl, set_xattr, xattr};
        let (root, path, _) = fixture("keep-access-metadata");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        set_xattr(&path, "kept");
        add_acl(&path, "everyone deny write");
        assert!(File::options().write(true).open(&path).is_err());
        let revision = open_markdown_file_impl(path.to_string_lossy().into_owned())
            .unwrap()
            .revision;

        let saved = write_document(&path, "save", Some(&revision), false).unwrap();

        assert!(!saved.conflict);
        assert_eq!(fs::read_to_string(&path).unwrap(), "save");
        assert!(
            acl_text(&path).contains("deny write"),
            "{}",
            acl_text(&path)
        );
        assert_eq!(xattr(&path).as_deref(), Some("kept"));
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert!(
            File::options().write(true).open(&path).is_err(),
            "the ACL must still deny direct writes after the save"
        );
        assert!(temp_leftovers(&root).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_save_in_a_shared_folder_stages_privately_before_writing_any_text() {
        use crate::test_support::access_metadata::{acl_text, add_acl};
        let (root, path, _) = fixture("private-save-stage");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        // The folder grants access the document itself never had.
        add_acl(&root, "everyone allow read,file_inherit,directory_inherit");
        let revision = open_markdown_file_impl(path.to_string_lossy().into_owned())
            .unwrap()
            .revision;
        let mut inspected = false;

        write_document_with(&path, "private text", Some(&revision), false, |stage| {
            if stage != SaveStage::Opened {
                return;
            }
            let stages: Vec<_> = temp_leftovers(&root)
                .into_iter()
                .filter(|p| {
                    p.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with(".bindars-save-")
                })
                .collect();
            assert_eq!(stages.len(), 1, "{stages:?}");
            let staged = &stages[0];
            let metadata = fs::symlink_metadata(staged).unwrap();
            assert!(metadata.is_file());
            assert_eq!(metadata.len(), 0, "no text before access is settled");
            assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
            let acl = acl_text(staged);
            assert!(!acl.contains("allow read"), "{acl}");
            inspected = true;
        })
        .unwrap();

        assert!(inspected);
        assert_eq!(fs::read_to_string(&path).unwrap(), "private text");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o644
        );
        assert!(
            !acl_text(&path).contains("allow read"),
            "{}",
            acl_text(&path)
        );
        assert!(temp_leftovers(&root).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saves_keep_acl_entries_the_document_inherited_from_a_folder_rule_since_removed() {
        use crate::test_support::access_metadata::{acl_text, add_acl, remove_acl};
        let (root, _, _) = fixture("keep-inherited-acl");
        // An inheritable deny that still lets the file be created and written.
        add_acl(&root, "everyone deny append,file_inherit");
        let path = root.join("inherited.md");
        fs::write(&path, "original").unwrap();
        remove_acl(&root, "everyone deny append,file_inherit");
        assert!(
            acl_text(&path).contains("inherited deny append"),
            "{}",
            acl_text(&path)
        );
        let revision = open_markdown_file_impl(path.to_string_lossy().into_owned())
            .unwrap()
            .revision;

        write_document(&path, "save", Some(&revision), false).unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "save");
        assert!(
            acl_text(&path).contains("inherited deny append"),
            "{}",
            acl_text(&path)
        );
        assert!(File::options().append(true).open(&path).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saves_do_not_give_the_document_a_folder_grant_it_never_had() {
        use crate::test_support::access_metadata::{acl_text, add_acl};
        let (root, path, _) = fixture("no-acl-stays-no-acl");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        // The rule arrives after the document exists, so the document has no
        // ACL while the staged file would inherit a read grant.
        add_acl(&root, "everyone allow read,file_inherit");
        let revision = open_markdown_file_impl(path.to_string_lossy().into_owned())
            .unwrap()
            .revision;

        write_document(&path, "save", Some(&revision), false).unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "save");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(
            !acl_text(&path).contains("allow read"),
            "{}",
            acl_text(&path)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_save_that_cannot_carry_access_metadata_leaves_the_document_unchanged() {
        use crate::test_support::access_metadata::{acl_text, add_acl, set_xattr};
        let (root, path, _) = fixture("unreadable-access-metadata");
        set_xattr(&path, "kept");
        // Reading the attributes is denied, so they cannot be carried over.
        add_acl(&path, "everyone deny readextattr");
        let revision = open_markdown_file_impl(path.to_string_lossy().into_owned())
            .unwrap()
            .revision;

        let error = write_document(&path, "save", Some(&revision), false)
            .expect_err("a save that would drop the restriction must fail");

        assert_eq!(error.operation, Op::PreservePermissions);
        assert!(
            error.message.contains("left unchanged"),
            "{}",
            error.message
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        assert!(acl_text(&path).contains("deny readextattr"));
        assert!(temp_leftovers(&root).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ordinary_and_explicit_overwrite_saves_leave_no_recovery_copy() {
        for force in [false, true] {
            let (root, path, revision) = fixture("normal-save");
            if force {
                fs::write(&path, "outside before explicit overwrite").unwrap();
            }
            let saved = write_document(&path, "local", Some(&revision), force).unwrap();
            assert!(!saved.conflict);
            assert!(saved.recovery_path.is_none());
            assert_eq!(fs::read_to_string(&path).unwrap(), "local");
            assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn creation_never_replaces_a_file_that_appears_during_staging() {
        let (root, path, _) = fixture("create-race");
        fs::remove_file(&path).unwrap();
        let result = write_document_with(&path, "local", None, true, |stage| {
            if stage == SaveStage::Staged {
                fs::write(&path, "outside new file").unwrap();
            }
        });
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside new file");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_slow_in_place_writer_can_finish_in_the_retained_displaced_file() {
        let (root, path, revision) = fixture("in-place-writer");
        let mut outside = OpenOptions::new().write(true).open(&path).unwrap();
        let result = write_document_with(&path, "local", Some(&revision), false, |stage| {
            if stage == SaveStage::Replacing {
                outside.set_len(0).unwrap();
                outside.write_all(b"outside ").unwrap();
                outside.sync_all().unwrap();
            }
        })
        .unwrap();
        outside.write_all(b"completed later").unwrap();
        outside.sync_all().unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "local");
        assert_eq!(
            fs::read_to_string(result.recovery_path.unwrap()).unwrap(),
            "outside completed later"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unreadable_displaced_entry_is_retained_instead_of_assumed_equal() {
        let (root, path, revision) = fixture("unreadable-displaced");
        let result = write_document_with(&path, "local", Some(&revision), false, |stage| {
            if stage == SaveStage::Exchanged {
                let displaced = fs::read_dir(&root)
                    .unwrap()
                    .map(|entry| entry.unwrap().path())
                    .find(|p| {
                        p.file_name()
                            .unwrap()
                            .to_string_lossy()
                            .starts_with(".bindars-save-")
                    })
                    .unwrap();
                fs::set_permissions(displaced, fs::Permissions::from_mode(0o400)).unwrap();
            }
        })
        .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "local");
        assert_eq!(
            fs::read_to_string(result.recovery_path.unwrap()).unwrap(),
            "original"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn replacement_failure_respects_outside_deletion_and_removes_staging() {
        let (root, path, revision) = fixture("replace-failure");
        let result = write_document_with(&path, "local", Some(&revision), false, |stage| {
            if stage == SaveStage::Replacing {
                fs::remove_file(&path).unwrap();
            }
        });
        let error = result.unwrap_err();
        assert!(error.message.contains("Save As"));
        assert!(!path.exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "launched by two_independent_save_processes_preserve_both_versions"]
    fn save_process() {
        let root = std::path::PathBuf::from(std::env::var_os("BINDARS_SAVE_TEST_ROOT").unwrap());
        let words = std::env::var("BINDARS_SAVE_TEST_WORDS").unwrap();
        let path = root.join("document.md");
        let revision = open_markdown_file_impl(path.to_string_lossy().into_owned())
            .unwrap()
            .revision;
        let result = write_document_with(&path, &words, Some(&revision), false, |stage| {
            if stage == SaveStage::Checked {
                fs::write(root.join(format!("{words}.ready")), "").unwrap();
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
                while !root.join("release").exists() {
                    assert!(
                        std::time::Instant::now() < deadline,
                        "process barrier timed out"
                    );
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            }
        })
        .unwrap();
        fs::write(
            root.join(format!("{words}.json")),
            serde_json::to_vec(&result).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn two_independent_save_processes_preserve_both_versions() {
        let (root, path, _) = fixture("save-processes");
        let mut children: Vec<_> = ["first", "second"]
            .iter()
            .map(|words| {
                std::process::Command::new(std::env::current_exe().unwrap())
                    .args([
                        "--ignored",
                        "--exact",
                        "document_write::tests::save_process",
                    ])
                    .env("BINDARS_SAVE_TEST_ROOT", &root)
                    .env("BINDARS_SAVE_TEST_WORDS", words)
                    .spawn()
                    .unwrap()
            })
            .collect();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !root.join("first.ready").exists() || !root.join("second.ready").exists() {
            if std::time::Instant::now() >= deadline {
                for child in &mut children {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                panic!("save processes never reached revision barrier");
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        fs::write(root.join("release"), "").unwrap();
        for child in &mut children {
            assert!(child.wait().unwrap().success());
        }
        let results: Vec<serde_json::Value> = ["first", "second"]
            .iter()
            .map(|words| {
                serde_json::from_slice(&fs::read(root.join(format!("{words}.json"))).unwrap())
                    .unwrap()
            })
            .collect();
        assert!(results.iter().all(|r| r["conflict"] == false));
        let copies: Vec<_> = results
            .iter()
            .filter_map(|r| r["recoveryPath"].as_str())
            .collect();
        assert_eq!(
            copies.len(),
            1,
            "one successful result must disclose the competing version"
        );
        let mut contents = vec![
            fs::read_to_string(path).unwrap(),
            fs::read_to_string(copies[0]).unwrap(),
        ];
        contents.sort();
        assert_eq!(contents, ["first", "second"]);
        fs::remove_dir_all(root).unwrap();
    }
}
