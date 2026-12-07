use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::file_errors::{NativeFileError, NativeFileOperation};

static TEMP_FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Make a rename or creation inside `dir` durable. File contents are synced
/// before they are renamed into place, but the directory entry is not; after a
/// power loss the previous entry could return. Callers ignore failure: the
/// change is already visible, and some volumes (network shares, some removable
/// media) refuse to sync a directory.
#[cfg(unix)]
pub(crate) fn sync_directory(dir: &fs::File) -> std::io::Result<()> {
    dir.sync_all()
}

pub(crate) fn write_contents_atomic(
    path: &Path,
    content: &str,
    tmp_prefix: &str,
    read_only_operation: NativeFileOperation,
) -> Result<(), NativeFileError> {
    write_contents_atomic_impl(path, content, tmp_prefix, false, read_only_operation)
}

/// Gives `staged` the access metadata of `source`, whose mode bits the caller
/// already captured as `permissions`, before `staged` is published over it.
/// Linux preserves the POSIX access ACL, including its absence, and the
/// owner/group to which its entries refer when a file has an extended ACL.
/// Preserved everywhere: the mode bits. Preserved on macOS: the whole ACL,
/// inherited entries included (and its absence), and every extended attribute
/// (Finder tags and comments, quarantine, resource fork, custom attributes),
/// plus the creation time where the volume can store one. Otherwise ownership
/// follows normal file creation. Not preserved: BSD flags such as
/// locked or hidden, hard links, and other timestamps.
pub(crate) fn preserve_access_metadata(
    source: &fs::File,
    permissions: &fs::Permissions,
    staged: &fs::File,
) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // Before the ACL, which may deny changing attributes afterwards.
        copy_creation_time(source, staged);
        // SAFETY: both descriptors are open for the whole call. A null state
        // selects copyfile's defaults; the flag limits the copy to xattrs. The
        // ACL is copied separately because COPYFILE_ACL silently skips entries
        // a file inherited from its folder.
        let result = unsafe {
            libc::fcopyfile(
                source.as_raw_fd(),
                staged.as_raw_fd(),
                std::ptr::null_mut(),
                libc::COPYFILE_XATTR,
            )
        };
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        copy_acl(source.as_raw_fd(), staged.as_raw_fd())?;
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::{fchown, MetadataExt};
        use xattr::FileExt;
        const ACL: &str = "system.posix_acl_access";
        match source.get_xattr(ACL) {
            Ok(Some(value)) => {
                let original = source.metadata()?;
                let new = staged.metadata()?;
                let uid = (new.uid() != original.uid()).then_some(original.uid());
                let gid = (new.gid() != original.gid()).then_some(original.gid());
                if uid.is_some() || gid.is_some() {
                    fchown(staged, uid, gid)?;
                }
                staged.set_xattr(ACL, &value)?;
            }
            Ok(None) => match staged.remove_xattr(ACL) {
                Err(e) if !matches!(e.raw_os_error(), Some(libc::ENODATA | libc::ENOTSUP)) => {
                    return Err(e)
                }
                _ => {}
            },
            // Both files are on the same filesystem.
            Err(e) if e.raw_os_error() == Some(libc::ENOTSUP) => {}
            Err(e) => return Err(e),
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = source;
    staged.set_permissions(permissions.clone())
}

/// Gives `staged` the creation time of `source`. Best effort, unlike the
/// access metadata: a creation date is cosmetic, so a volume that reports none
/// or cannot store one must not block the save.
#[cfg(target_os = "macos")]
fn copy_creation_time(source: &fs::File, staged: &fs::File) {
    use std::os::fd::AsRawFd;
    use std::os::macos::fs::MetadataExt;
    let Ok(metadata) = source.metadata() else {
        return;
    };
    if metadata.st_birthtime() == 0 {
        return;
    }
    let mut creation_time = libc::timespec {
        tv_sec: metadata.st_birthtime(),
        tv_nsec: metadata.st_birthtime_nsec(),
    };
    let mut attributes = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: libc::ATTR_CMN_CRTIME,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    // SAFETY: the descriptor is live, and the single requested attribute has a
    // timespec buffer of the size required by fsetattrlist.
    let _ = unsafe {
        libc::fsetattrlist(
            staged.as_raw_fd(),
            (&mut attributes as *mut libc::attrlist).cast(),
            (&mut creation_time as *mut libc::timespec).cast(),
            std::mem::size_of::<libc::timespec>(),
            0,
        )
    };
}

// sys/acl.h; libc 0.2 has no bindings for these.
#[cfg(target_os = "macos")]
type AclT = *mut libc::c_void;
#[cfg(target_os = "macos")]
const ACL_TYPE_EXTENDED: u32 = 0x0000_0100;
#[cfg(target_os = "macos")]
extern "C" {
    fn acl_init(count: libc::c_int) -> AclT;
    fn acl_get_fd_np(fd: libc::c_int, acl_type: u32) -> AclT;
    fn acl_set_fd_np(fd: libc::c_int, acl: AclT, acl_type: u32) -> libc::c_int;
    fn acl_free(obj: *mut libc::c_void) -> libc::c_int;
}

/// The file's ACL, or None when acl_get_fd_np gives null with ENOENT, which
/// is what a file without an ACL reports, on exFAT and FAT as everywhere.
/// Any other failure, ENOTSUP included, is an error.
#[cfg(target_os = "macos")]
fn read_acl(fd: libc::c_int) -> io::Result<Option<AclT>> {
    // SAFETY: the descriptor is open; a null result with ENOENT means the file
    // has no ACL, and any other null is an error.
    let acl = unsafe { acl_get_fd_np(fd, ACL_TYPE_EXTENDED) };
    if !acl.is_null() {
        return Ok(Some(acl));
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(libc::ENOENT) {
        Ok(None)
    } else {
        Err(error)
    }
}

/// Gives `staged` exactly the ACL of `source`. A source without an ACL yields
/// a staged file without one: the staged file was created inside the folder
/// and may have inherited entries the source never had.
#[cfg(target_os = "macos")]
fn copy_acl(source: libc::c_int, staged: libc::c_int) -> io::Result<()> {
    match read_acl(source)? {
        Some(acl) => set_acl(staged, acl),
        None => clear_acl(staged),
    }
}

/// Removes every ACL entry from the file, including entries inherited from
/// its folder at creation. A file without an ACL is left alone: exFAT and FAT
/// refuse even an empty ACL.
#[cfg(target_os = "macos")]
fn clear_acl(fd: libc::c_int) -> io::Result<()> {
    let Some(existing) = read_acl(fd)? else {
        return Ok(());
    };
    unsafe { acl_free(existing) };
    // SAFETY: acl_init returns a fresh, empty ACL or null on allocation failure.
    let empty = unsafe { acl_init(0) };
    if empty.is_null() {
        return Err(io::Error::last_os_error());
    }
    set_acl(fd, empty)
}

/// Applies `acl` to `fd` and frees it.
#[cfg(target_os = "macos")]
fn set_acl(fd: libc::c_int, acl: AclT) -> io::Result<()> {
    // SAFETY: `acl` came from acl_get_fd_np or acl_init and is freed exactly
    // once here, whatever the set returned.
    let set = unsafe { acl_set_fd_np(fd, acl, ACL_TYPE_EXTENDED) };
    let set_error = (set != 0).then(io::Error::last_os_error);
    unsafe { acl_free(acl) };
    set_error.map_or(Ok(()), Err)
}

/// Return a new owner-only inode. An inherited macOS ACL can override 0600.
/// If the empty file inherited an ACL, discard that inode: clearing its ACL
/// would not revoke descriptors already opened by another directory user.
#[cfg(target_os = "macos")]
pub(crate) fn create_private_stage(
    parent: &fs::File,
    name: &std::ffi::OsStr,
) -> io::Result<fs::File> {
    use rustix::fs::{
        mkdirat, openat, renameat_with, unlinkat, AtFlags, Mode, OFlags, RenameFlags,
    };
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::PermissionsExt;

    let flags = OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let file = fs::File::from(openat(parent, name, flags, Mode::RUSR | Mode::WUSR)?);
    match read_acl(file.as_raw_fd()) {
        Ok(None) => return Ok(file),
        Ok(Some(acl)) => {
            // SAFETY: read_acl returned an owned ACL.
            unsafe { acl_free(acl) };
        }
        Err(error) => {
            let _ = unlinkat(parent, name, AtFlags::empty());
            return Err(error);
        }
    }
    unlinkat(parent, name, AtFlags::empty())?;
    let mut dirname = name.to_owned();
    dirname.push(".stage");
    mkdirat(parent, &dirname, Mode::RWXU)?;
    let result = (|| -> io::Result<fs::File> {
        let dir = fs::File::from(openat(
            parent,
            &dirname,
            OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?);
        dir.set_permissions(fs::Permissions::from_mode(0o700))?;
        clear_acl(dir.as_raw_fd())?;
        let file = fs::File::from(openat(&dir, "file", flags, Mode::RUSR | Mode::WUSR)?);
        if let Err(error) = renameat_with(&dir, "file", parent, name, RenameFlags::NOREPLACE) {
            let _ = unlinkat(&dir, "file", AtFlags::empty());
            return Err(error.into());
        }
        Ok(file)
    })();
    let _ = unlinkat(parent, &dirname, AtFlags::REMOVEDIR);
    result
}

/// Makes a freshly created private file readable by its owner alone: mode
/// 0600, and on macOS no ACL entries inherited from the folder.
#[cfg(unix)]
fn make_owner_only(file: &fs::File) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    // The creation mode is filtered by the umask, which can only remove
    // bits; this normalizes stragglers like 0o400 back to exactly 0o600.
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        clear_acl(file.as_raw_fd())?;
    }
    Ok(())
}

/// Atomic write for private app data. The temporary file is created owner-only
/// on Unix (mode 0600, and on macOS without ACL entries inherited from the
/// folder) so its contents are never group/world readable, even briefly, and
/// it inherits nothing from an existing destination. Ordinary documents and
/// exports keep an existing destination's Unix permissions and access metadata
/// through `write_contents_atomic`.
pub(crate) fn write_contents_atomic_private(
    path: &Path,
    content: &str,
    tmp_prefix: &str,
) -> Result<(), String> {
    write_contents_atomic_impl(
        path,
        content,
        tmp_prefix,
        true,
        NativeFileOperation::SaveRecoveryData,
    )
    .map_err(|error| {
        log::warn!(
            target: env!("CARGO_CRATE_NAME"),
            "Recovery-data write failed during {:?}: {}",
            error.operation,
            error.detail
        );
        error.message
    })
}

#[cfg(unix)]
fn atomic_temp_creation_mode(
    owner_only: bool,
    existing_permissions: Option<&fs::Permissions>,
) -> u32 {
    if owner_only || existing_permissions.is_some() {
        0o600
    } else {
        0o666
    }
}

fn open_atomic_temp_file(
    path: &Path,
    owner_only: bool,
    existing_permissions: Option<&fs::Permissions>,
) -> std::io::Result<fs::File> {
    #[cfg(target_os = "macos")]
    if owner_only || existing_permissions.is_some() {
        let dir = fs::File::open(path.parent().unwrap_or(Path::new(".")))?;
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        return create_private_stage(&dir, name);
    }
    let mut open_options = fs::OpenOptions::new();
    open_options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_options.mode(atomic_temp_creation_mode(owner_only, existing_permissions));
    }
    #[cfg(not(unix))]
    let _ = (owner_only, existing_permissions);
    open_options.open(path)
}

/// Opens an existing regular file at `path` so its permissions and access
/// metadata can be carried onto the replacement. `None` when nothing is there
/// to inherit from. A final symlink is rejected, never followed or replaced.
#[cfg(unix)]
fn open_existing_destination(
    path: &Path,
    read_only_operation: NativeFileOperation,
) -> Result<Option<(fs::File, fs::Permissions)>, NativeFileError> {
    use std::os::unix::fs::OpenOptionsExt;

    // NONBLOCK keeps a FIFO at the destination from stalling this open.
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.raw_os_error() == Some(libc::ELOOP) => {
            return Err(NativeFileError::invalid(
                NativeFileOperation::InspectWriteTarget,
                "The destination cannot be a symbolic link.",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(NativeFileError::from_io(
                NativeFileOperation::InspectWriteTarget,
                path,
                error,
            ));
        }
    };
    let metadata = file.metadata().map_err(|error| {
        NativeFileError::from_io(NativeFileOperation::InspectWriteTarget, path, error)
    })?;
    if !metadata.is_file() {
        return Ok(None);
    }
    if metadata.permissions().readonly() {
        return Err(NativeFileError::read_only(read_only_operation, path));
    }
    Ok(Some((file, metadata.permissions())))
}

fn write_contents_atomic_impl(
    path: &Path,
    content: &str,
    tmp_prefix: &str,
    owner_only: bool,
    read_only_operation: NativeFileOperation,
) -> Result<(), NativeFileError> {
    let parent = path.parent().ok_or_else(|| {
        NativeFileError::invalid(
            read_only_operation,
            "Cannot determine the destination folder.",
        )
    })?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = TEMP_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        "{}-{}-{}-{}",
        tmp_prefix,
        std::process::id(),
        nanos,
        sequence
    );
    let tmp_path = parent.join(&tmp_name);

    // This is a best-effort preflight. A different process can still change the
    // destination between inspection and replacement; rename never follows a
    // final-component symlink, so that race cannot redirect the write elsewhere.
    #[cfg(unix)]
    let existing = if owner_only {
        None
    } else {
        open_existing_destination(path, read_only_operation)?
    };
    #[cfg(not(unix))]
    let existing = None::<(fs::File, fs::Permissions)>;
    let existing_permissions = existing.as_ref().map(|(_, permissions)| permissions);

    let mut tmp_file =
        open_atomic_temp_file(&tmp_path, owner_only, existing_permissions).map_err(|error| {
            NativeFileError::from_io(NativeFileOperation::CreateTemporaryFile, &tmp_path, error)
        })?;

    #[cfg(unix)]
    if owner_only {
        if let Err(e) = make_owner_only(&tmp_file) {
            let _ = fs::remove_file(&tmp_path);
            return Err(NativeFileError::from_io(
                NativeFileOperation::PreservePermissions,
                &tmp_path,
                e,
            ));
        }
    }

    let write_result = (|| -> Result<(), NativeFileError> {
        tmp_file.write_all(content.as_bytes()).map_err(|error| {
            NativeFileError::from_io(NativeFileOperation::WriteTemporaryFile, &tmp_path, error)
        })?;
        if let Some((source, permissions)) = &existing {
            preserve_access_metadata(source, permissions, &tmp_file)
                .map_err(|error| NativeFileError::metadata_not_preserved(path, error))?;
        }
        tmp_file.sync_all().map_err(|error| {
            NativeFileError::from_io(NativeFileOperation::SyncTemporaryFile, &tmp_path, error)
        })?;
        Ok(())
    })();
    drop(tmp_file);

    if let Err(error) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(error);
    }

    // The temporary file is on the destination volume. `rename` atomically replaces
    // files on Unix and uses Windows replacement APIs without a delete gap.
    fs::rename(&tmp_path, path).map_err(|error| {
        let _ = fs::remove_file(&tmp_path);
        NativeFileError::from_io(NativeFileOperation::ReplaceFile, path, error)
    })?;

    #[cfg(unix)]
    if let Some(dir) = path.parent().and_then(|parent| fs::File::open(parent).ok()) {
        let _ = sync_directory(&dir);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::test_support::{temp_leftovers, unique_temp_dir};

    #[cfg(target_os = "macos")]
    #[test]
    fn atomic_replacement_preserves_the_original_creation_time() {
        let root = temp_dir("atomic-creation-time");
        fs::create_dir(&root).unwrap();
        let destination = root.join("document.md");
        fs::write(&destination, "before").unwrap();
        let created = fs::metadata(&destination).unwrap().created().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_contents_atomic(
            &destination,
            "after",
            ".bindars-creation-test",
            NativeFileOperation::SaveDocument,
        )
        .unwrap();
        let saved_creation = fs::metadata(&destination).unwrap().created().unwrap();
        let contents = fs::read_to_string(&destination).unwrap();
        cleanup_dir(&root);
        assert_eq!(saved_creation, created);
        assert_eq!(contents, "after");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_temp_starts_with_the_existing_documents_private_mode() {
        let root = temp_dir("atomic-temp-private-mode");
        fs::create_dir(&root).expect("create fixture root");
        let destination = root.join("private.md");
        let temporary = root.join(".bindars-mode-test");
        fs::write(&destination, "private").expect("write private fixture");
        fs::set_permissions(&destination, fs::Permissions::from_mode(0o600))
            .expect("set private mode");
        let existing_permissions = fs::metadata(&destination)
            .expect("inspect private fixture")
            .permissions();

        let temporary_file = open_atomic_temp_file(&temporary, false, Some(&existing_permissions))
            .expect("create atomic temporary file");
        let temporary_mode = temporary_file
            .metadata()
            .expect("inspect atomic temporary file")
            .permissions()
            .mode()
            & 0o777;

        assert_eq!(temporary_mode, 0o600);
        drop(temporary_file);
        cleanup_dir(&root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn ordinary_replacement_is_private_before_any_text_is_written() {
        use crate::test_support::access_metadata::{acl_text, add_acl};
        let root = temp_dir("ordinary-stage-in-shared-folder");
        fs::create_dir(&root).unwrap();
        add_acl(&root, "everyone allow read,file_inherit,directory_inherit");
        let stage = root.join(".bindars-test-stage");
        let _file =
            open_atomic_temp_file(&stage, false, Some(&fs::Permissions::from_mode(0o644))).unwrap();
        assert!(!acl_text(&stage).contains("allow read"));
        assert_eq!(
            fs::metadata(&stage).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(temp_leftovers(&root), [stage]);
        cleanup_dir(&root);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn replacement_keeps_the_files_posix_acl_in_a_shared_folder() {
        use xattr::FileExt;

        // Linux POSIX ACL xattr v2: owner rw, named user r, group none, mask r, other none.
        fn access_acl(uid: u32) -> Vec<u8> {
            let mut bytes = 2u32.to_le_bytes().to_vec();
            for (tag, permissions, id) in [
                (1u16, 6u16, u32::MAX),
                (2, 4, uid),
                (4, 0, u32::MAX),
                (16, 4, u32::MAX),
                (32, 0, u32::MAX),
            ] {
                bytes.extend(tag.to_le_bytes());
                bytes.extend(permissions.to_le_bytes());
                bytes.extend(id.to_le_bytes());
            }
            bytes
        }

        let root = temp_dir("ordinary-posix-acl");
        fs::create_dir(&root).unwrap();
        let path = root.join("shared.md");
        fs::write(&path, "before").unwrap();
        let original = fs::File::open(&path).unwrap();
        let folder = fs::File::open(&root).unwrap();
        folder
            .set_xattr("system.posix_acl_default", &access_acl(42001))
            .unwrap();
        let key = "system.posix_acl_access";
        for acl in [None, Some(access_acl(42002))] {
            if let Some(value) = &acl {
                fs::File::open(&path)
                    .unwrap()
                    .set_xattr(key, value)
                    .unwrap();
            }
            write_contents_atomic(
                &path,
                "after",
                ".bindars-test",
                NativeFileOperation::ExportFile,
            )
            .unwrap();
            assert_eq!(fs::File::open(&path).unwrap().get_xattr(key).unwrap(), acl);
        }
        assert_eq!(original.get_xattr(key).unwrap(), None);
        cleanup_dir(&root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn private_writes_drop_acl_entries_inherited_from_the_folder() {
        use crate::test_support::access_metadata::{acl_text, add_acl};
        let root = temp_dir("atomic-private-inherited");
        fs::create_dir(&root).expect("create fixture root");
        add_acl(&root, "everyone allow read,file_inherit");
        let destination = root.join("annotations.json");

        write_contents_atomic_private(&destination, "{}", ".bindars-private-test")
            .expect("private write creates the destination");

        assert_eq!(
            fs::metadata(&destination).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(
            !acl_text(&destination).contains("allow read"),
            "{}",
            acl_text(&destination)
        );
        cleanup_dir(&root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn private_writes_inherit_no_access_metadata_from_an_existing_destination() {
        use crate::test_support::access_metadata::{acl_text, add_acl, set_xattr, xattr};
        let root = temp_dir("atomic-private-no-inherit");
        fs::create_dir(&root).expect("create fixture root");
        let destination = root.join("annotations.json");
        fs::write(&destination, "{}").expect("write destination");
        fs::set_permissions(&destination, fs::Permissions::from_mode(0o644)).unwrap();
        set_xattr(&destination, "shared");
        add_acl(&destination, "everyone deny write");

        write_contents_atomic_private(&destination, "{\"v\":1}", ".bindars-private-test")
            .expect("private write replaces the destination");

        assert_eq!(fs::read_to_string(&destination).unwrap(), "{\"v\":1}");
        assert_eq!(
            fs::metadata(&destination).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(xattr(&destination), None);
        assert!(!acl_text(&destination).contains("deny write"));
        cleanup_dir(&root);
    }

    #[test]
    fn failed_replacement_removes_its_sibling_temporary_file() {
        let root = temp_dir("atomic-replace-cleanup");
        fs::create_dir(&root).expect("create fixture root");
        let destination_directory = root.join("destination.md");
        fs::create_dir(&destination_directory).expect("create replacement obstacle");

        let error = write_contents_atomic(
            &destination_directory,
            "temporary content",
            ".bindars-cleanup-test",
            NativeFileOperation::SaveDocument,
        )
        .expect_err("a file cannot replace an existing directory");

        assert_eq!(error.operation, NativeFileOperation::ReplaceFile);
        assert!(temp_leftovers(&root).is_empty());

        cleanup_dir(&root);
    }

    #[test]
    fn private_atomic_write_returns_safe_text_without_diagnostic_path() {
        let root = temp_dir("private-write-safe-error");
        let path = root.join("missing").join("snapshot.md");

        let error = write_contents_atomic_private(&path, "private", ".snapshot-test")
            .expect_err("missing parent should reject private write");

        assert!(error.contains("Bindars could not create the temporary file"));
        assert!(!error.contains(&root.to_string_lossy().into_owned()));
        assert!(!error.contains("No such file or directory"));
    }

    fn temp_dir(prefix: &str) -> PathBuf {
        unique_temp_dir(prefix)
    }

    fn cleanup_dir(path: &Path) {
        let _ = fs::remove_dir_all(path);
    }
}
