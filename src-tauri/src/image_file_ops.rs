use crate::image_index::{
    normalize_file_name_for_sort, normalize_path_key, now_epoch_ms, sync_fts_row, ImageIndexState,
};
use crate::image_thumbs::sha256_hex;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static OP_SEQ: AtomicU64 = AtomicU64::new(1);

const MAX_SAFE_PATH_CHARS: usize = 220;
const RESERVED_WINDOWS_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRenameSpec {
    pub image_id: String,
    pub new_file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DescendantFolderSpec {
    pub folder_id: String,
    pub old_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelocateFolderInput {
    pub folder_id: String,
    pub old_path: String,
    pub new_path: String,
    pub descendants: Vec<DescendantFolderSpec>,
    /// The folder is a Scene folder inside `folder_id` (ADR-023), so the registered folder keeps its own path
    /// and no JS folder sync follows the SQLite commit.
    #[serde(default)]
    pub scene_folder: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSyncEntry {
    pub folder_id: String,
    pub old_path: String,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingFolderSync {
    pub op_id: String,
    pub folders: Vec<FolderSyncEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOpResult {
    pub op_id: String,
    pub status: String, // committed | pending_folder_sync | rolled_back | needs_user_resolution
    pub affected_count: usize,
    pub pending_folder_sync: Option<PendingFolderSync>,
    pub diagnostic: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredImageOutcome {
    pub image_id: String,
    pub restored_path: String,
    pub restored_file_name: String,
    pub fallback_restored_to_default: bool,
    pub renamed_on_restore: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreTrashResult {
    pub op_id: String,
    pub outcomes: Vec<RestoredImageOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryReport {
    pub rolled_back: Vec<String>,
    pub rolled_forward: Vec<String>,
    pub pending_folder_syncs: Vec<PendingFolderSync>,
    pub needs_user_resolution: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalFileItem {
    seq: usize,
    image_id: String,
    target_folder_id: String,
    src_path: String,
    swap_path: Option<String>,
    dst_path: String,
    src_sidecar: Option<String>,
    swap_sidecar: Option<String>,
    dst_sidecar: Option<String>,
    /// pending | swapped | moved
    item_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalPayload {
    folder_ids: Vec<String>,
    items: Vec<JournalFileItem>,
    folder_relocation: Option<JournalFolderRelocation>,
    trash_dir: Option<String>,
    restore_outcomes: Vec<RestoredImageOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalFolderRelocation {
    src_dir: String,
    dst_dir: String,
    moved_dir: bool,
    folders: Vec<FolderSyncEntry>,
    #[serde(default)]
    scene_folder: bool,
}

pub fn validate_single_file_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err("File name cannot be empty or dot segment.".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err("File name must not contain path separators.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) < 32)
    {
        return Err("File name contains OS-forbidden characters.".to_string());
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err("File name cannot end with a dot or space.".to_string());
    }
    let stem = trimmed.split('.').next().unwrap_or(trimmed).to_ascii_uppercase();
    if RESERVED_WINDOWS_NAMES.contains(&stem.as_str()) {
        return Err(format!("File name uses reserved Windows device name: {stem}"));
    }
    Ok(())
}

/// Verifies that `path` has no symlink/junction components, stays strictly inside `authorized_roots`,
/// strips any Windows `\\?\` verbatim prefix, and enforces `MAX_SAFE_PATH_CHARS` for destination paths.
pub fn assert_within_authorized_roots(
    path: &Path,
    authorized_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    assert_within_authorized_roots_inner(path, authorized_roots, true)
}

/// Same authorization & symlink checks as `assert_within_authorized_roots`, without rejecting existing >220 char sources.
pub fn assert_within_authorized_roots_allow_long(
    path: &Path,
    authorized_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    assert_within_authorized_roots_inner(path, authorized_roots, false)
}

fn assert_within_authorized_roots_inner(
    path: &Path,
    authorized_roots: &[PathBuf],
    enforce_length: bool,
) -> Result<PathBuf, String> {
    if authorized_roots.is_empty() {
        return Err("No authorized roots are configured.".to_string());
    }
    // Check symlinks along existing ancestor chain.
    let mut probe = Some(path);
    while let Some(cur) = probe {
        if let Ok(meta) = fs::symlink_metadata(cur) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Symlink/junction paths are forbidden: {}",
                    cur.display()
                ));
            }
        }
        probe = cur.parent();
    }

    // Canonicalize existing path or its existing parent + remaining segments, then strip Windows `\\?\` prefix.
    let raw_resolved = if path.exists() {
        path.canonicalize()
            .map_err(|e| format!("Failed to canonicalize {}: {e}", path.display()))?
    } else {
        let mut existing = path.to_path_buf();
        let mut tail = Vec::new();
        while !existing.exists() {
            let Some(name) = existing.file_name() else {
                return Err(format!("Cannot resolve non-existent root: {}", path.display()));
            };
            tail.push(name.to_os_string());
            let Some(parent) = existing.parent() else {
                return Err(format!("Cannot resolve parent: {}", path.display()));
            };
            existing = parent.to_path_buf();
        }
        let mut base = existing
            .canonicalize()
            .map_err(|e| format!("Failed to canonicalize ancestor: {e}"))?;
        for seg in tail.into_iter().rev() {
            base.push(seg);
        }
        base
    };

    let resolved = PathBuf::from(strip_verbatim_prefix(&raw_resolved.to_string_lossy()));
    let resolved_key = normalize_path_key(&resolved.to_string_lossy());
    if enforce_length && resolved.to_string_lossy().chars().count() > MAX_SAFE_PATH_CHARS {
        return Err(format!(
            "Target path exceeds safe length limit ({MAX_SAFE_PATH_CHARS} chars)."
        ));
    }

    let allowed = authorized_roots.iter().any(|root| {
        let root_canon = root.canonicalize().unwrap_or_else(|_| root.clone());
        let root_key = normalize_path_key(&root_canon.to_string_lossy());
        resolved_key == root_key || resolved_key.starts_with(&format!("{root_key}/"))
    });

    if !allowed {
        return Err(format!(
            "Path is outside authorized directories: {}",
            resolved.display()
        ));
    }
    Ok(resolved)
}

/// Component-level path prefix replacement (immune to Windows `\\?\` length mismatch & UTF-8 slicing panics).
fn replace_path_prefix(path: &str, old_base: &str, new_base: &str) -> Option<String> {
    let clean_path = strip_verbatim_prefix(path);
    let clean_old = strip_verbatim_prefix(old_base);
    let clean_new = strip_verbatim_prefix(new_base);

    let path_comps: Vec<String> = Path::new(&clean_path)
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    let old_comps: Vec<String> = Path::new(&clean_old)
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();

    if old_comps.is_empty() || path_comps.len() <= old_comps.len() {
        return None;
    }

    let case_insensitive = cfg!(target_os = "windows");
    for (p, o) in path_comps.iter().zip(old_comps.iter()) {
        let eq = if case_insensitive {
            p.to_lowercase() == o.to_lowercase()
        } else {
            p == o
        };
        if !eq {
            return None;
        }
    }

    let mut out = PathBuf::from(&clean_new);
    for seg in &path_comps[old_comps.len()..] {
        out.push(seg);
    }
    Some(out.to_string_lossy().to_string())
}

fn sanitize_trash_segment(raw_id: &str) -> String {
    let clean: String = raw_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if clean.is_empty() || clean == "." || clean == ".." {
        format!("img-{}", &sha256_hex(raw_id.as_bytes())[..16])
    } else {
        let hash = &sha256_hex(raw_id.as_bytes())[..8];
        if clean == raw_id {
            clean
        } else {
            format!("{clean}-{hash}")
        }
    }
}

#[derive(Debug)]
enum MoveError {
    AlreadyExists,
    CrossVolume,
    Other(String),
}

/// Platform-native no-replace move.
/// - Windows: `MoveFileExW(src, dst, 0)` (works identically on NTFS, ReFS, exFAT, FAT32 without silent overwrite!).
/// - POSIX/Android: `hard_link` + `remove_file` for files (with create_new copy fallback), `!dst.exists()` + rename for dirs.
fn move_no_replace_same_volume(src: &Path, dst: &Path) -> Result<(), MoveError> {
    if dst.exists() {
        return Err(MoveError::AlreadyExists);
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{
            GetLastError, ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, ERROR_NOT_SAME_DEVICE,
        };
        use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

        let src_w: Vec<u16> = src.as_os_str().encode_wide().chain(Some(0)).collect();
        let dst_w: Vec<u16> = dst.as_os_str().encode_wide().chain(Some(0)).collect();
        let ok = unsafe { MoveFileExW(src_w.as_ptr(), dst_w.as_ptr(), 0) };
        if ok != 0 {
            return Ok(());
        }
        let code = unsafe { GetLastError() };
        if code == ERROR_ALREADY_EXISTS || code == ERROR_FILE_EXISTS {
            return Err(MoveError::AlreadyExists);
        }
        if code == ERROR_NOT_SAME_DEVICE {
            return Err(MoveError::CrossVolume);
        }
        Err(MoveError::Other(format!(
            "MoveFileExW failed (win32 error {code}) moving {} -> {}",
            src.display(),
            dst.display()
        )))
    }

    #[cfg(not(target_os = "windows"))]
    {
        if src.is_dir() {
            if dst.exists() {
                return Err(MoveError::AlreadyExists);
            }
            return fs::rename(src, dst).map_err(|e| {
                if e.raw_os_error() == Some(18) {
                    MoveError::CrossVolume
                } else {
                    MoveError::Other(e.to_string())
                }
            });
        }
        match fs::hard_link(src, dst) {
            Ok(()) => {
                fs::remove_file(src).map_err(|e| MoveError::Other(e.to_string()))?;
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(MoveError::AlreadyExists),
            Err(e) if e.raw_os_error() == Some(18) => Err(MoveError::CrossVolume),
            Err(_) => Err(MoveError::CrossVolume),
        }
    }
}

/// Safe file move supporting both same-volume (no-replace) and cross-volume (copy + SHA-256 verify + no-replace publish).
fn safe_move_file(src: &Path, dst: &Path, op_id: &str) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create destination parent dir: {e}"))?;
    }
    match move_no_replace_same_volume(src, dst) {
        Ok(()) => Ok(()),
        Err(MoveError::AlreadyExists) => Err(format!(
            "Destination file already exists (no-replace): {}",
            dst.display()
        )),
        Err(MoveError::Other(e)) => Err(e),
        Err(MoveError::CrossVolume) => {
            // Cross-volume safe copy -> SHA-256 verify -> no-replace publish -> remove original.
            let seq = OP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_name = format!(
                ".naiblue.tmp.{op_id}.{seq}"
            );
            let tmp_path = dst
                .parent()
                .ok_or_else(|| "Destination has no parent".to_string())?
                .join(tmp_name);

            let src_bytes = fs::read(src)
                .map_err(|e| format!("Cross-volume read failed ({}): {e}", src.display()))?;
            let src_hash = sha256_hex(&src_bytes);

            {
                let mut f = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&tmp_path)
                    .map_err(|e| format!("Create temp file failed: {e}"))?;
                f.write_all(&src_bytes)
                    .map_err(|e| format!("Write temp file failed: {e}"))?;
                f.sync_all()
                    .map_err(|e| format!("Sync temp file failed: {e}"))?;
            }

            let mut verify_buf = Vec::with_capacity(src_bytes.len());
            fs::File::open(&tmp_path)
                .and_then(|mut f| f.read_to_end(&mut verify_buf))
                .map_err(|e| {
                    let _ = fs::remove_file(&tmp_path);
                    format!("Verify temp read failed: {e}")
                })?;
            if verify_buf.len() != src_bytes.len() || sha256_hex(&verify_buf) != src_hash {
                let _ = fs::remove_file(&tmp_path);
                return Err("Cross-volume copy checksum verification failed.".to_string());
            }

            if let Err(err) = move_no_replace_same_volume(&tmp_path, dst) {
                let _ = fs::remove_file(&tmp_path);
                // On non-Windows filesystems where hard_link is unsupported (e.g. exFAT/Android FUSE),
                // publish directly via atomic `create_new` + SHA-256 verify instead of retrying hard_link.
                if matches!(err, MoveError::CrossVolume) {
                    let mut f = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(dst)
                        .map_err(|e| format!("Direct create_new fallback failed: {e}"))?;
                    if let Err(e) = f.write_all(&src_bytes).and_then(|_| f.sync_all()) {
                        let _ = fs::remove_file(dst);
                        return Err(format!("Direct create_new write failed: {e}"));
                    }
                    drop(f);
                    let mut direct_verify = Vec::with_capacity(src_bytes.len());
                    if let Err(e) = fs::File::open(dst).and_then(|mut v| v.read_to_end(&mut direct_verify)) {
                        let _ = fs::remove_file(dst);
                        return Err(format!("Direct create_new verify read failed: {e}"));
                    }
                    if direct_verify.len() != src_bytes.len() || sha256_hex(&direct_verify) != src_hash {
                        let _ = fs::remove_file(dst);
                        return Err("Direct create_new checksum verification failed.".to_string());
                    }
                } else {
                    return Err(format!("Cross-volume publish failed: {err:?}"));
                }
            }
            fs::remove_file(src)
                .map_err(|e| format!("Failed to remove source after cross-volume copy: {e}"))?;
            Ok(())
        }
    }
}

fn validate_dir_tree_regular_only(src: &Path) -> Result<(), String> {
    for entry_res in fs::read_dir(src).map_err(|e| format!("Read dir failed: {e}"))? {
        let entry = entry_res.map_err(|e| format!("Read dir entry failed: {e}"))?;
        let sp = entry.path();
        let meta = fs::symlink_metadata(&sp).map_err(|e| format!("Metadata failed: {e}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!("Symlink inside folder move is forbidden: {}", sp.display()));
        }
        if meta.is_dir() {
            validate_dir_tree_regular_only(&sp)?;
        } else if !meta.is_file() {
            return Err(format!("Non-regular filesystem entry inside folder move is forbidden: {}", sp.display()));
        }
    }
    Ok(())
}

fn copy_dir_recursive_verified(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Create dir failed: {e}"))?;
    for entry_res in fs::read_dir(src).map_err(|e| format!("Read dir failed: {e}"))? {
        let entry = entry_res.map_err(|e| format!("Read dir entry failed: {e}"))?;
        let sp = entry.path();
        let meta = fs::symlink_metadata(&sp).map_err(|e| format!("Metadata failed: {e}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!("Symlink inside folder move is forbidden: {}", sp.display()));
        }
        let dp = dst.join(entry.file_name());
        if meta.is_dir() {
            copy_dir_recursive_verified(&sp, &dp)?;
        } else if meta.is_file() {
            let data = fs::read(&sp).map_err(|e| format!("Read failed: {e}"))?;
            let h1 = sha256_hex(&data);
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&dp)
                .map_err(|e| format!("Create dst file failed: {e}"))?;
            f.write_all(&data).map_err(|e| format!("Write dst failed: {e}"))?;
            f.sync_all().map_err(|e| format!("Sync dst failed: {e}"))?;
            let verify = fs::read(&dp).map_err(|e| format!("Verify read failed: {e}"))?;
            if verify.len() != data.len() || sha256_hex(&verify) != h1 {
                return Err("Folder copy checksum verification mismatch.".to_string());
            }
        } else {
            return Err(format!("Non-regular filesystem entry is forbidden: {}", sp.display()));
        }
    }
    Ok(())
}

enum DirMoveError {
    RolledBack(String),
    PartialSourceCleanup(String),
}

fn safe_move_directory(src: &Path, dst: &Path) -> Result<(), DirMoveError> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| DirMoveError::RolledBack(format!("Create parent failed: {e}")))?;
    }
    match move_no_replace_same_volume(src, dst) {
        Ok(()) => Ok(()),
        Err(MoveError::AlreadyExists) => Err(DirMoveError::RolledBack(format!(
            "Destination directory already exists: {}",
            dst.display()
        ))),
        Err(MoveError::Other(e)) => Err(DirMoveError::RolledBack(e)),
        Err(MoveError::CrossVolume) => {
            if let Err(err) = validate_dir_tree_regular_only(src) {
                return Err(DirMoveError::RolledBack(err));
            }
            if let Err(err) = copy_dir_recursive_verified(src, dst) {
                let _ = fs::remove_dir_all(dst);
                return Err(DirMoveError::RolledBack(err));
            }
            fs::remove_dir_all(src).map_err(|e| {
                DirMoveError::PartialSourceCleanup(format!(
                    "Destination copy succeeded but source cleanup failed: {e}"
                ))
            })?;
            Ok(())
        }
    }
}

fn write_journal_durable(
    state: &ImageIndexState,
    op_id: &str,
    op_kind: &str,
    status: &str,
    payload: &JournalPayload,
    diagnostic: Option<&str>,
) -> Result<(), String> {
    let json = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let now = now_epoch_ms();
    let conn = state.conn.lock().unwrap();
    conn.execute_batch("PRAGMA synchronous = FULL;")
        .map_err(|e| format!("Set synchronous FULL failed: {e}"))?;
    let res = conn.execute(
        "INSERT INTO file_op_journal (op_id, op_kind, status, payload_json, created_at, updated_at, diagnostic)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
         ON CONFLICT(op_id) DO UPDATE SET
            status = excluded.status,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at,
            diagnostic = excluded.diagnostic",
        params![op_id, op_kind, status, json, now, diagnostic],
    );
    let _ = conn.execute_batch("PRAGMA synchronous = NORMAL;");
    res.map_err(|e| format!("Write file_op_journal failed: {e}"))?;
    Ok(())
}

fn strip_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

fn new_op_id(prefix: &str) -> String {
    let seq = OP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{seq}", now_epoch_ms())
}

fn derive_sidecar_for_dst(dst: &Path) -> Option<String> {
    let name = dst.file_name()?.to_str()?;
    let stem = match name.rfind('.') {
        Some(idx) if idx > 0 => &name[..idx],
        _ => name,
    };
    Some(dst.with_file_name(format!("{stem}.naiblue.json")).to_string_lossy().to_string())
}

/// Two-pass rollback guarantees swap/chain operations (e.g. A<->B or A->B, B->C) never collide
/// or leave orphaned `.naiblue.swap.*` files behind:
/// Pass 1: reverse every `moved` item from `dst` back to `swap` (if staged) or `src`.
/// Pass 2: reverse every staged item (`swapped` or moved-back-to-swap) from `swap` back to `src`.
fn rollback_file_items(items: &[JournalFileItem], op_id: &str) -> Result<(), String> {
    let mut errors = Vec::new();
    // Pass 1: move all `moved` items away from their `dst` locations first so every `src` slot is freed.
    for item in items.iter().rev() {
        if item.item_state == "moved" {
            let dst = Path::new(&item.dst_path);
            let return_target = match &item.swap_path {
                Some(sw) => Path::new(sw.as_str()),
                None => Path::new(item.src_path.as_str()),
            };
            if dst.exists() && !return_target.exists() {
                if let Err(e) = safe_move_file(dst, return_target, op_id) {
                    errors.push(e);
                }
            } else if dst.exists() && return_target.exists() {
                errors.push(format!(
                    "Rollback conflict: both target and dst exist ({})",
                    return_target.display()
                ));
            }
            if let Some(ref ds) = item.dst_sidecar {
                let d = Path::new(ds);
                let sc_target = item
                    .swap_sidecar
                    .as_deref()
                    .or(item.src_sidecar.as_deref())
                    .map(Path::new);
                if let Some(t) = sc_target {
                    if d.exists() && !t.exists() {
                        if let Err(e) = safe_move_file(d, t, op_id) {
                            errors.push(e);
                        }
                    }
                }
            }
        }
    }

    // Pass 2: restore every swap-staged file from `swap_path` -> `src_path`.
    for item in items.iter().rev() {
        if let Some(ref swap) = item.swap_path {
            let sp = Path::new(swap);
            let src = Path::new(&item.src_path);
            if sp.exists() {
                if !src.exists() {
                    if let Err(e) = safe_move_file(sp, src, op_id) {
                        errors.push(e);
                    }
                } else {
                    errors.push(format!(
                        "Rollback swap conflict: src already occupied ({})",
                        src.display()
                    ));
                }
            }
        }
        if let (Some(ref ss), Some(ref sws)) = (&item.src_sidecar, &item.swap_sidecar) {
            let sp = Path::new(sws);
            let src = Path::new(ss);
            if sp.exists() && !src.exists() {
                if let Err(e) = safe_move_file(sp, src, op_id) {
                    errors.push(e);
                }
            }
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// Executes planned file renames / moves with 2-step swap support (chains, swaps, case-only renames),
/// durable write-ahead journal, and automatic reverse rollback on failure.
pub fn execute_file_renames(
    state: &ImageIndexState,
    specs: &[FileRenameSpec],
    inject_fail_at_seq: Option<usize>,
) -> Result<FileOpResult, String> {
    if specs.is_empty() {
        return Ok(FileOpResult {
            op_id: new_op_id("rename"),
            status: "committed".to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: None,
        });
    }

    let op_id = new_op_id("rename");
    let roots = state.authorized_roots_snapshot();
    let mut folder_ids = Vec::new();
    let mut raw_items = Vec::with_capacity(specs.len());

    {
        let conn = state.conn.lock().unwrap();
        for (seq, spec) in specs.iter().enumerate() {
            validate_single_file_name(&spec.new_file_name)?;
            let (folder_id, file_path, sidecar_path): (String, String, Option<String>) = conn
                .query_row(
                    "SELECT folder_id, file_path, sidecar_path FROM images WHERE id = ?1 AND state = 'active'",
                    params![spec.image_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| format!("Active image not found: {}", spec.image_id))?;

            let src = assert_within_authorized_roots_allow_long(Path::new(&file_path), &roots)?;
            if !src.is_file() {
                return Err(format!("Source file missing on disk: {}", src.display()));
            }
            let dst = src
                .parent()
                .ok_or_else(|| "Source has no parent".to_string())?
                .join(spec.new_file_name.trim());
            let dst_checked = assert_within_authorized_roots(&dst, &roots)?;

            let src_sidecar = sidecar_path.filter(|p| Path::new(p).is_file());
            let dst_sidecar = if src_sidecar.is_some() {
                derive_sidecar_for_dst(&dst_checked)
            } else {
                None
            };
            if let Some(ref ds) = dst_sidecar {
                assert_within_authorized_roots(Path::new(ds), &roots)?;
            }

            if !folder_ids.contains(&folder_id) {
                folder_ids.push(folder_id.clone());
            }
            raw_items.push(JournalFileItem {
                seq,
                image_id: spec.image_id.clone(),
                target_folder_id: folder_id,
                src_path: src.to_string_lossy().to_string(),
                swap_path: None,
                dst_path: dst_checked.to_string_lossy().to_string(),
                src_sidecar,
                swap_sidecar: None,
                dst_sidecar,
                item_state: "pending".to_string(),
            });
        }
    }

    // Conflict check & automatic 2-step swap detection (chains [A->B, B->C], swaps [A<->B], case-only renames).
    let src_keys: HashSet<String> = raw_items
        .iter()
        .map(|it| normalize_path_key(&it.src_path))
        .collect();
    let mut dst_keys_seen: HashSet<String> = HashSet::new();
    for item in &raw_items {
        let dk = normalize_path_key(&item.dst_path);
        if !dst_keys_seen.insert(dk.clone()) {
            return Err(format!("Duplicate destination file in batch: {}", item.dst_path));
        }
        let collides_with_batch_src = src_keys.contains(&dk);
        if !collides_with_batch_src && Path::new(&item.dst_path).exists() {
            return Err(format!(
                "Destination file already exists: {}",
                item.dst_path
            ));
        }
    }
    // Stage any item whose `src` is another item's `dst` (frees every target before Phase B!).
    for item in &mut raw_items {
        let sk = normalize_path_key(&item.src_path);
        if dst_keys_seen.contains(&sk) {
            let parent = Path::new(&item.src_path).parent().unwrap();
            item.swap_path = Some(
                parent
                    .join(format!(".naiblue.swap.{op_id}.{}", item.seq))
                    .to_string_lossy()
                    .to_string(),
            );
            if item.src_sidecar.is_some() {
                item.swap_sidecar = Some(
                    parent
                        .join(format!(".naiblue.swap.{op_id}.{}.json", item.seq))
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
    }

    let _lock_guard = state.folder_locks.lock_guard(&folder_ids)?;
    let _op_guard = state.track_active_op(&op_id);
    run_file_items_journal(state, &op_id, "rename", folder_ids, raw_items, inject_fail_at_seq)
}

pub fn execute_move_images(
    state: &ImageIndexState,
    image_ids: &[String],
    target_folder_id: &str,
    target_folder_path: &Path,
    inject_fail_at_seq: Option<usize>,
) -> Result<FileOpResult, String> {
    if image_ids.is_empty() {
        return Ok(FileOpResult {
            op_id: new_op_id("move"),
            status: "committed".to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: None,
        });
    }

    let op_id = new_op_id("move");
    let roots = state.authorized_roots_snapshot();
    let dst_dir = assert_within_authorized_roots(target_folder_path, &roots)?;
    fs::create_dir_all(&dst_dir).map_err(|e| format!("Failed to prepare target dir: {e}"))?;

    let mut folder_ids = vec![target_folder_id.to_string()];
    let mut items = Vec::with_capacity(image_ids.len());
    let mut dst_keys = HashSet::new();

    {
        let conn = state.conn.lock().unwrap();
        for (seq, img_id) in image_ids.iter().enumerate() {
            let (src_folder_id, file_name, file_path, sidecar_path): (
                String,
                String,
                String,
                Option<String>,
            ) = conn
                .query_row(
                    "SELECT folder_id, file_name, file_path, sidecar_path FROM images WHERE id = ?1 AND state = 'active'",
                    params![img_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(|_| format!("Active image not found: {img_id}"))?;

            validate_single_file_name(&file_name)?;
            let src = assert_within_authorized_roots_allow_long(Path::new(&file_path), &roots)?;
            if !src.is_file() {
                return Err(format!("Source file missing: {}", src.display()));
            }
            let dst = assert_within_authorized_roots(&dst_dir.join(&file_name), &roots)?;
            let dk = normalize_path_key(&dst.to_string_lossy());
            if normalize_path_key(&src.to_string_lossy()) == dk {
                continue;
            }
            if !dst_keys.insert(dk) || dst.exists() {
                return Err(format!("Destination collision: {}", dst.display()));
            }

            let src_sidecar = sidecar_path.filter(|p| Path::new(p).is_file());
            let dst_sidecar = if src_sidecar.is_some() {
                derive_sidecar_for_dst(&dst)
            } else {
                None
            };
            if let Some(ref ds) = dst_sidecar {
                let dsc = assert_within_authorized_roots(Path::new(ds), &roots)?;
                if dsc.exists() {
                    return Err(format!("Sidecar destination collision: {}", dsc.display()));
                }
            }

            if !folder_ids.contains(&src_folder_id) {
                folder_ids.push(src_folder_id);
            }
            items.push(JournalFileItem {
                seq,
                image_id: img_id.clone(),
                target_folder_id: target_folder_id.to_string(),
                src_path: src.to_string_lossy().to_string(),
                swap_path: None,
                dst_path: dst.to_string_lossy().to_string(),
                src_sidecar,
                swap_sidecar: None,
                dst_sidecar,
                item_state: "pending".to_string(),
            });
        }
    }

    if items.is_empty() {
        return Ok(FileOpResult {
            op_id,
            status: "committed".to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: None,
        });
    }

    let _lock_guard = state.folder_locks.lock_guard(&folder_ids)?;
    let _op_guard = state.track_active_op(&op_id);
    run_file_items_journal(state, &op_id, "move", folder_ids, items, inject_fail_at_seq)
}

fn run_file_items_journal(
    state: &ImageIndexState,
    op_id: &str,
    op_kind: &str,
    folder_ids: Vec<String>,
    mut items: Vec<JournalFileItem>,
    inject_fail_at_seq: Option<usize>,
) -> Result<FileOpResult, String> {
    let mut payload = JournalPayload {
        folder_ids,
        items: items.clone(),
        folder_relocation: None,
        trash_dir: None,
        restore_outcomes: Vec::new(),
    };
    write_journal_durable(state, op_id, op_kind, "planned", &payload, None)?;
    write_journal_durable(state, op_id, op_kind, "executing", &payload, None)?;

    // Phase A: Move items that need swap staging into swap paths first.
    let mut fail_err: Option<String> = None;
    for idx in 0..items.len() {
        let swap_opt = items[idx].swap_path.clone();
        if let Some(swap) = swap_opt {
            if inject_fail_at_seq == Some(items[idx].seq) {
                fail_err = Some(format!("Injected failure at seq {}", items[idx].seq));
                break;
            }
            if let Err(e) = safe_move_file(Path::new(&items[idx].src_path), Path::new(&swap), op_id) {
                fail_err = Some(e);
                break;
            }
            if let (Some(ss), Some(sws)) = (items[idx].src_sidecar.clone(), items[idx].swap_sidecar.clone()) {
                if let Err(e) = safe_move_file(Path::new(&ss), Path::new(&sws), op_id) {
                    let _ = safe_move_file(Path::new(&swap), Path::new(&items[idx].src_path), op_id);
                    fail_err = Some(e);
                    break;
                }
            }
            items[idx].item_state = "swapped".to_string();
            payload.items = items.clone();
            let _ = write_journal_durable(state, op_id, op_kind, "executing", &payload, None);
        }
    }

    // Phase B: Move to final destinations.
    if fail_err.is_none() {
        for idx in 0..items.len() {
            if inject_fail_at_seq == Some(items[idx].seq) && items[idx].swap_path.is_none() {
                fail_err = Some(format!("Injected failure at seq {}", items[idx].seq));
                break;
            }
            let effective_src = items[idx]
                .swap_path
                .clone()
                .unwrap_or_else(|| items[idx].src_path.clone());
            let dst_path = items[idx].dst_path.clone();
            if let Err(e) = safe_move_file(Path::new(&effective_src), Path::new(&dst_path), op_id) {
                fail_err = Some(e);
                break;
            }
            let effective_sc = items[idx]
                .swap_sidecar
                .clone()
                .or_else(|| items[idx].src_sidecar.clone());
            if let (Some(sc_src), Some(sc_dst)) = (effective_sc, items[idx].dst_sidecar.clone()) {
                if let Err(e) = safe_move_file(Path::new(&sc_src), Path::new(&sc_dst), op_id) {
                    let _ = safe_move_file(Path::new(&dst_path), Path::new(&effective_src), op_id);
                    fail_err = Some(e);
                    break;
                }
            }
            items[idx].item_state = "moved".to_string();
            payload.items = items.clone();
            let _ = write_journal_durable(state, op_id, op_kind, "executing", &payload, None);
        }
    }

    if let Some(err) = fail_err {
        match rollback_file_items(&items, op_id) {
            Ok(()) => {
                payload.items = items;
                let _ = write_journal_durable(state, op_id, op_kind, "rolled_back", &payload, Some(&err));
                return Ok(FileOpResult {
                    op_id: op_id.to_string(),
                    status: "rolled_back".to_string(),
                    affected_count: 0,
                    pending_folder_sync: None,
                    diagnostic: Some(err),
                });
            }
            Err(rb_err) => {
                let diag = format!("Error: {err}; Rollback issue: {rb_err}");
                let _ = write_journal_durable(
                    state,
                    op_id,
                    op_kind,
                    "needs_user_resolution",
                    &payload,
                    Some(&diag),
                );
                return Ok(FileOpResult {
                    op_id: op_id.to_string(),
                    status: "needs_user_resolution".to_string(),
                    affected_count: 0,
                    pending_folder_sync: None,
                    diagnostic: Some(diag),
                });
            }
        }
    }

    payload.items = items;
    write_journal_durable(state, op_id, op_kind, "committing_sqlite", &payload, None)?;
    commit_file_items_sqlite(state, op_id, &payload)?;

    Ok(FileOpResult {
        op_id: op_id.to_string(),
        status: "committed".to_string(),
        affected_count: payload.items.len(),
        pending_folder_sync: None,
        diagnostic: None,
    })
}

/// Marks any stale active row already occupying `dst_path_key` (outside `excluding_id`) as
/// `missing` so a committed move/relocate/restore never violates `idx_images_active_path_key`.
fn retire_stale_active_path_owner(
    tx: &rusqlite::Connection,
    dst_path_key: &str,
    excluding_id: &str,
    now: i64,
) -> Result<(), String> {
    tx.execute(
        "UPDATE images
         SET state = 'missing', missing_since = ?1
         WHERE path_key = ?2 AND state = 'active' AND id != ?3",
        params![now, dst_path_key, excluding_id],
    )
    .map_err(|e| format!("Retire stale active path owner failed: {e}"))?;
    Ok(())
}

fn commit_file_items_sqlite(
    state: &ImageIndexState,
    op_id: &str,
    payload: &JournalPayload,
) -> Result<(), String> {
    let now = now_epoch_ms();
    let mut conn = state.conn.lock().unwrap();
    let tx = conn
        .transaction()
        .map_err(|e| format!("Start sqlite commit tx failed: {e}"))?;

    // Vacate moving rows' path_key first so swap/chain renames never trip the active path_key UNIQUE index.
    for item in &payload.items {
        tx.execute(
            "UPDATE images SET path_key = '~moving:' || id WHERE id = ?1",
            params![item.image_id],
        )
        .map_err(|e| format!("Vacate moving image key failed: {e}"))?;
    }

    for item in &payload.items {
        let dst_path = Path::new(&item.dst_path);
        let file_name = dst_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let name_norm = normalize_file_name_for_sort(&file_name);
        let path_key = normalize_path_key(&item.dst_path);

        retire_stale_active_path_owner(&tx, &path_key, &item.image_id, now)?;

        tx.execute(
            "UPDATE images
             SET folder_id = ?1, file_name = ?2, file_name_norm = ?3,
                 file_path = ?4, path_key = ?5, sidecar_path = ?6
             WHERE id = ?7",
            params![
                item.target_folder_id,
                file_name,
                name_norm,
                item.dst_path,
                path_key,
                item.dst_sidecar,
                item.image_id,
            ],
        )
        .map_err(|e| format!("Update moved image row failed: {e}"))?;

        if let Ok((prompt, neg, model)) = tx.query_row(
            "SELECT d.prompt, d.negative_prompt, i.model FROM image_details d JOIN images i ON i.id = d.image_id WHERE i.id = ?1",
            params![item.image_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        ) {
            sync_fts_row(&tx, &item.image_id, &prompt, &neg, &file_name, &model)?;
        }
    }

    tx.execute(
        "UPDATE file_op_journal SET status = 'committed', updated_at = ?1 WHERE op_id = ?2",
        params![now, op_id],
    )
    .map_err(|e| format!("Close file op journal failed: {e}"))?;

    tx.commit().map_err(|e| format!("Commit sqlite file op failed: {e}"))?;
    Ok(())
}

/// Relocates (renames or moves) a folder and cascades path updates to all registered descendant folders.
/// Locks parent + descendants until JS completes `GenerationFolderV2` CAS via `complete_folder_sync`.
pub fn execute_relocate_folder(
    state: &ImageIndexState,
    input: &RelocateFolderInput,
) -> Result<FileOpResult, String> {
    let op_id = new_op_id("folder-move");
    let roots = state.authorized_roots_snapshot();
    let src_dir = assert_within_authorized_roots_allow_long(Path::new(&input.old_path), &roots)?;
    if !src_dir.is_dir() {
        return Err(format!("Source folder does not exist: {}", src_dir.display()));
    }
    let dst_dir = assert_within_authorized_roots(Path::new(&input.new_path), &roots)?;

    let old_prefix_key = normalize_path_key(&src_dir.to_string_lossy());
    let new_prefix_key = normalize_path_key(&dst_dir.to_string_lossy());

    // Forbid relocating an authorized root itself or internal app index/cache directories.
    let is_root_itself = roots.iter().any(|root| {
        let rc = root.canonicalize().unwrap_or_else(|_| root.clone());
        normalize_path_key(&rc.to_string_lossy()) == old_prefix_key
    });
    if is_root_itself {
        return Err("Cannot relocate an authorized root directory itself.".to_string());
    }
    for protected in [state.db_path.parent().map(Path::to_path_buf), Some(state.thumbs.cache_dir().to_path_buf())]
        .into_iter()
        .flatten()
    {
        let pkey = normalize_path_key(&protected.to_string_lossy());
        if old_prefix_key == pkey
            || old_prefix_key.starts_with(&format!("{pkey}/"))
            || pkey.starts_with(&format!("{old_prefix_key}/"))
        {
            return Err("Cannot relocate internal app index or thumbnail cache directories.".to_string());
        }
    }

    let case_only_rename = old_prefix_key == new_prefix_key
        && src_dir.to_string_lossy() != dst_dir.to_string_lossy();
    if old_prefix_key == new_prefix_key && !case_only_rename {
        return Ok(FileOpResult {
            op_id,
            status: "committed".to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: None,
        });
    }
    if new_prefix_key.starts_with(&format!("{old_prefix_key}/")) {
        return Err("Cannot move a folder inside itself.".to_string());
    }
    if !case_only_rename && dst_dir.exists() {
        return Err(format!("Destination folder already exists: {}", dst_dir.display()));
    }

    let src_clean = src_dir.to_string_lossy().to_string();
    let dst_clean = dst_dir.to_string_lossy().to_string();

    // Build cascading descendant folder sync entries using component-level replacement.
    let mut folders = vec![FolderSyncEntry {
        folder_id: input.folder_id.clone(),
        old_path: src_clean.clone(),
        new_path: dst_clean.clone(),
    }];
    let mut lock_ids = vec![input.folder_id.clone()];

    for desc in &input.descendants {
        let desc_resolved = Path::new(&desc.old_path)
            .canonicalize()
            .map(|p| PathBuf::from(strip_verbatim_prefix(&p.to_string_lossy())))
            .unwrap_or_else(|_| PathBuf::from(strip_verbatim_prefix(&desc.old_path)));
        let desc_str = desc_resolved.to_string_lossy().to_string();
        if let Some(new_desc_path) = replace_path_prefix(&desc_str, &src_clean, &dst_clean) {
            folders.push(FolderSyncEntry {
                folder_id: desc.folder_id.clone(),
                old_path: desc_str,
                new_path: new_desc_path,
            });
            if !lock_ids.contains(&desc.folder_id) {
                lock_ids.push(desc.folder_id.clone());
            }
        }
    }

    let lock_guard = state.folder_locks.lock_guard(&lock_ids)?;
    let _op_guard = state.track_active_op(&op_id);
    // Open watch handles inside the tree make Windows refuse the directory move.
    let mut watch_guard = state.suspend_watches_for_relocation(&src_dir, &dst_dir);
    let mut payload = JournalPayload {
        folder_ids: lock_ids.clone(),
        items: Vec::new(),
        folder_relocation: Some(JournalFolderRelocation {
            src_dir: src_clean.clone(),
            dst_dir: dst_clean.clone(),
            moved_dir: false,
            folders: folders.clone(),
            scene_folder: input.scene_folder,
        }),
        trash_dir: None,
        restore_outcomes: Vec::new(),
    };

    write_journal_durable(state, &op_id, "folder_relocate", "planned", &payload, None)?;
    write_journal_durable(state, &op_id, "folder_relocate", "executing", &payload, None)?;

    let move_res = if case_only_rename {
        let swap_dir = src_dir
            .parent()
            .ok_or_else(|| "Source folder has no parent".to_string())?
            .join(format!(".naiblue.folder-swap.{op_id}"));
        match safe_move_directory(&src_dir, &swap_dir) {
            Ok(()) => match safe_move_directory(&swap_dir, &dst_dir) {
                Ok(()) => Ok(()),
                Err(err) => {
                    let _ = safe_move_directory(&swap_dir, &src_dir);
                    Err(err)
                }
            },
            Err(err) => Err(err),
        }
    } else {
        safe_move_directory(&src_dir, &dst_dir)
    };

    if let Err(err) = move_res {
        let (status, diag) = match err {
            DirMoveError::RolledBack(msg) => ("rolled_back", msg),
            DirMoveError::PartialSourceCleanup(msg) => ("needs_user_resolution", msg),
        };
        let _ = write_journal_durable(state, &op_id, "folder_relocate", status, &payload, Some(&diag));
        return Ok(FileOpResult {
            op_id,
            status: status.to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: Some(diag),
        });
    }

    if let Some(ref mut reloc) = payload.folder_relocation {
        reloc.moved_dir = true;
    }
    write_journal_durable(state, &op_id, "folder_relocate", "committing_sqlite", &payload, None)?;

    let affected = commit_folder_relocation_sqlite(state, &op_id, &payload)?;
    let rewrites: Vec<(String, PathBuf)> = folders
        .iter()
        .map(|entry| (entry.folder_id.clone(), PathBuf::from(&entry.new_path)))
        .collect();
    if input.scene_folder {
        // `lock_guard` drops here: the operation is already closed as `committed`.
        return Ok(FileOpResult {
            op_id,
            status: "committed".to_string(),
            affected_count: affected,
            pending_folder_sync: None,
            diagnostic: None,
        });
    }
    watch_guard.commit_relocated_paths(&rewrites);
    // Keep folder locks held until JS completes GenerationFolderV2 CAS via `complete_folder_sync`!
    lock_guard.disarm();
    Ok(FileOpResult {
        op_id: op_id.clone(),
        status: "pending_folder_sync".to_string(),
        affected_count: affected,
        pending_folder_sync: Some(PendingFolderSync { op_id, folders }),
        diagnostic: None,
    })
}

fn commit_folder_relocation_sqlite(
    state: &ImageIndexState,
    op_id: &str,
    payload: &JournalPayload,
) -> Result<usize, String> {
    let reloc = payload
        .folder_relocation
        .as_ref()
        .ok_or_else(|| "Missing folder_relocation payload".to_string())?;
    let now = now_epoch_ms();
    let mut conn = state.conn.lock().unwrap();
    let tx = conn
        .transaction()
        .map_err(|e| format!("Start folder relocation sqlite tx failed: {e}"))?;

    let mut affected = 0usize;
    for entry in &reloc.folders {
        let old_base = entry.old_path.trim_end_matches(['/', '\\']);
        let new_base = entry.new_path.trim_end_matches(['/', '\\']);

        // 1. Update active rows whose file_path actually resides under `old_base` (component-safe, never corrupts mismatched paths).
        let active_rows: Vec<(String, String, Option<String>)> = {
            let mut stmt = tx
                .prepare("SELECT id, file_path, sidecar_path FROM images WHERE folder_id = ?1 AND state = 'active'")
                .map_err(|e| format!("Query active folder images failed: {e}"))?;
            let list = stmt
                .query_map(params![entry.folder_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(|e| format!("Run active folder images query failed: {e}"))?
                .flatten()
                .collect();
            list
        };

        // Vacate relocating active rows first so overlapping rewrites cannot collide on path_key.
        for (id, fp, _) in &active_rows {
            if replace_path_prefix(fp, old_base, new_base).is_some() {
                tx.execute(
                    "UPDATE images SET path_key = '~moving:' || id WHERE id = ?1",
                    params![id],
                )
                .map_err(|e| format!("Vacate relocating image key failed: {e}"))?;
            }
        }

        for (id, fp, sc) in active_rows {
            let Some(new_fp) = replace_path_prefix(&fp, old_base, new_base) else {
                continue;
            };
            let new_sc = sc.map(|s| replace_path_prefix(&s, old_base, new_base).unwrap_or(s));
            let new_key = normalize_path_key(&new_fp);
            retire_stale_active_path_owner(&tx, &new_key, &id, now)?;
            tx.execute(
                "UPDATE images SET file_path = ?1, path_key = ?2, sidecar_path = ?3 WHERE id = ?4",
                params![new_fp, new_key, new_sc, id],
            )
            .map_err(|e| format!("Rewrite image path for folder move failed: {e}"))?;
            affected += 1;
        }

        // 2. For trashed rows, preserve their physical trash `file_path` and rewrite `original_file_path` so restore targets the new folder!
        let trashed_rows: Vec<(String, Option<String>)> = {
            let mut stmt = tx
                .prepare("SELECT id, original_file_path FROM images WHERE folder_id = ?1 AND state = 'trashed'")
                .map_err(|e| format!("Query trashed folder images failed: {e}"))?;
            let list = stmt
                .query_map(params![entry.folder_id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })
                .map_err(|e| format!("Run trashed folder images query failed: {e}"))?
                .flatten()
                .collect();
            list
        };
        for (id, orig) in trashed_rows {
            if let Some(orig_path) = orig {
                if let Some(new_orig) = replace_path_prefix(&orig_path, old_base, new_base) {
                    tx.execute(
                        "UPDATE images SET original_file_path = ?1 WHERE id = ?2",
                        params![new_orig, id],
                    )
                    .map_err(|e| format!("Rewrite trashed original_file_path failed: {e}"))?;
                }
            }
        }

        if !reloc.scene_folder {
            tx.execute(
                "UPDATE folder_scan_state SET folder_path = ?1 WHERE folder_id = ?2",
                params![entry.new_path, entry.folder_id],
            )
            .map_err(|e| format!("Update folder_scan_state path failed: {e}"))?;
        }
    }

    let payload_json = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let next_status = if reloc.scene_folder { "committed" } else { "pending_folder_sync" };
    tx.execute(
        "UPDATE file_op_journal SET status = ?1, payload_json = ?2, updated_at = ?3 WHERE op_id = ?4",
        params![next_status, payload_json, now, op_id],
    )
    .map_err(|e| format!("Transition journal after folder relocation failed: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Commit folder relocation sqlite tx failed: {e}"))?;
    Ok(affected)
}

pub fn complete_folder_sync(state: &ImageIndexState, op_id: &str) -> Result<(), String> {
    let now = now_epoch_ms();
    let (payload_json, other_locked_folders): (String, HashSet<String>) = {
        let conn = state.conn.lock().unwrap();
        let (status, json): (String, String) = conn
            .query_row(
                "SELECT status, payload_json FROM file_op_journal WHERE op_id = ?1",
                params![op_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| format!("Journal entry not found: {op_id}"))?;
        if status != "pending_folder_sync" {
            return Err(format!(
                "Cannot complete folder sync for op {op_id} in status '{status}'."
            ));
        }
        conn.execute(
            "UPDATE file_op_journal SET status = 'committed', updated_at = ?1 WHERE op_id = ?2",
            params![now, op_id],
        )
        .map_err(|e| format!("Mark folder sync committed failed: {e}"))?;

        let mut still_pending = HashSet::new();
        let mut stmt = conn
            .prepare("SELECT payload_json FROM file_op_journal WHERE status = 'pending_folder_sync' AND op_id != ?1")
            .map_err(|e| format!("Query remaining pending syncs failed: {e}"))?;
        let rows = stmt
            .query_map(params![op_id], |r| r.get::<_, String>(0))
            .map_err(|e| format!("Iterate remaining pending syncs failed: {e}"))?;
        for other_json in rows.flatten() {
            if let Ok(other) = serde_json::from_str::<JournalPayload>(&other_json) {
                for fid in other.folder_ids {
                    still_pending.insert(fid);
                }
            }
        }
        (json, still_pending)
    };
    if let Ok(payload) = serde_json::from_str::<JournalPayload>(&payload_json) {
        let unlockable: Vec<String> = payload
            .folder_ids
            .into_iter()
            .filter(|fid| !other_locked_folders.contains(fid))
            .collect();
        state.folder_locks.unlock_many(&unlockable);
        if let Some(reloc) = payload.folder_relocation {
            state.add_authorized_root(PathBuf::from(reloc.dst_dir));
        }
    }
    Ok(())
}

/// Moves images into the app trash directory and marks SQLite `state = 'trashed'` (preserving thumbnails & links for 30 days).
pub fn execute_trash_images(
    state: &ImageIndexState,
    image_ids: &[String],
    trash_root: &Path,
) -> Result<FileOpResult, String> {
    if image_ids.is_empty() {
        return Ok(FileOpResult {
            op_id: new_op_id("trash"),
            status: "committed".to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: None,
        });
    }
    let op_id = new_op_id("trash");
    let roots = state.authorized_roots_snapshot();
    fs::create_dir_all(trash_root).map_err(|e| format!("Create trash root failed: {e}"))?;

    let mut folder_ids = Vec::new();
    let mut items = Vec::new();
    {
        let conn = state.conn.lock().unwrap();
        for (seq, img_id) in image_ids.iter().enumerate() {
            let (folder_id, file_name, file_path, sidecar_path): (
                String,
                String,
                String,
                Option<String>,
            ) = conn
                .query_row(
                    "SELECT folder_id, file_name, file_path, sidecar_path FROM images WHERE id = ?1 AND state = 'active'",
                    params![img_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(|_| format!("Active image not found for trash: {img_id}"))?;

            let src = assert_within_authorized_roots_allow_long(Path::new(&file_path), &roots)?;
            let safe_seg = sanitize_trash_segment(img_id);
            let item_trash_dir = trash_root.join(safe_seg);
            validate_single_file_name(&file_name)?;
            let dst = item_trash_dir.join(&file_name);
            let src_sidecar = sidecar_path.filter(|p| Path::new(p).is_file());
            let dst_sidecar = if src_sidecar.is_some() {
                derive_sidecar_for_dst(&dst)
            } else {
                None
            };
            if !folder_ids.contains(&folder_id) {
                folder_ids.push(folder_id.clone());
            }
            items.push(JournalFileItem {
                seq,
                image_id: img_id.clone(),
                target_folder_id: folder_id,
                src_path: src.to_string_lossy().to_string(),
                swap_path: None,
                dst_path: dst.to_string_lossy().to_string(),
                src_sidecar,
                swap_sidecar: None,
                dst_sidecar,
                item_state: "pending".to_string(),
            });
        }
    }

    let _lock_guard = state.folder_locks.lock_guard(&folder_ids)?;
    let _op_guard = state.track_active_op(&op_id);
    let mut payload = JournalPayload {
        folder_ids,
        items: items.clone(),
        folder_relocation: None,
        trash_dir: Some(trash_root.to_string_lossy().to_string()),
        restore_outcomes: Vec::new(),
    };
    write_journal_durable(state, &op_id, "trash", "planned", &payload, None)?;
    write_journal_durable(state, &op_id, "trash", "executing", &payload, None)?;

    let mut fail_err = None;
    for idx in 0..items.len() {
        let src = items[idx].src_path.clone();
        let dst = items[idx].dst_path.clone();
        if let Err(e) = safe_move_file(Path::new(&src), Path::new(&dst), &op_id) {
            fail_err = Some(e);
            break;
        }
        if let (Some(ss), Some(ds)) = (items[idx].src_sidecar.clone(), items[idx].dst_sidecar.clone()) {
            if let Err(e) = safe_move_file(Path::new(&ss), Path::new(&ds), &op_id) {
                let _ = safe_move_file(Path::new(&dst), Path::new(&src), &op_id);
                fail_err = Some(e);
                break;
            }
        }
        items[idx].item_state = "moved".to_string();
        payload.items = items.clone();
        let _ = write_journal_durable(state, &op_id, "trash", "executing", &payload, None);
    }

    if let Some(err) = fail_err {
        let rb = rollback_file_items(&items, &op_id);
        let status = if rb.is_ok() { "rolled_back" } else { "needs_user_resolution" };
        let _ = write_journal_durable(state, &op_id, "trash", status, &payload, Some(&err));
        return Ok(FileOpResult {
            op_id,
            status: status.to_string(),
            affected_count: 0,
            pending_folder_sync: None,
            diagnostic: Some(err),
        });
    }

    payload.items = items;
    write_journal_durable(state, &op_id, "trash", "committing_sqlite", &payload, None)?;
    commit_trash_sqlite(state, &op_id, &payload)?;

    Ok(FileOpResult {
        op_id,
        status: "committed".to_string(),
        affected_count: payload.items.len(),
        pending_folder_sync: None,
        diagnostic: None,
    })
}

fn commit_trash_sqlite(
    state: &ImageIndexState,
    op_id: &str,
    payload: &JournalPayload,
) -> Result<(), String> {
    let now = now_epoch_ms();
    let mut conn = state.conn.lock().unwrap();
    let tx = conn
        .transaction()
        .map_err(|e| format!("Start trash sqlite commit failed: {e}"))?;
    for item in &payload.items {
        tx.execute(
            "UPDATE images
             SET state = 'trashed', trashed_at = ?1, original_file_path = ?2,
                 file_path = ?3, path_key = ?4, sidecar_path = ?5
             WHERE id = ?6",
            params![
                now,
                item.src_path,
                item.dst_path,
                normalize_path_key(&item.dst_path),
                item.dst_sidecar,
                item.image_id,
            ],
        )
        .map_err(|e| format!("Mark image trashed failed: {e}"))?;
    }
    tx.execute(
        "UPDATE file_op_journal SET status = 'committed', updated_at = ?1 WHERE op_id = ?2",
        params![now, op_id],
    )
    .map_err(|e| format!("Commit trash journal failed: {e}"))?;
    tx.commit().map_err(|e| format!("Commit trash tx failed: {e}"))?;
    Ok(())
}

/// Restores trashed images with UX edge-case handling:
/// 1) Original folder deleted/moved -> recreates if under authorized root, else falls back to default output dir.
/// 2) Filename collision at destination -> auto-resolves with `-restored`, `-restored-2` (no overwrite).
pub fn execute_restore_trashed_images(
    state: &ImageIndexState,
    image_ids: &[String],
    fallback_output_dir: &Path,
) -> Result<RestoreTrashResult, String> {
    let op_id = new_op_id("restore");
    let roots = state.authorized_roots_snapshot();
    // Authorize fallback_output_dir BEFORE touching the filesystem!
    let checked_fallback = assert_within_authorized_roots(fallback_output_dir, &roots)?;
    fs::create_dir_all(&checked_fallback)
        .map_err(|e| format!("Prepare fallback restore dir failed: {e}"))?;

    let mut items = Vec::new();
    let mut outcomes = Vec::new();
    let mut folder_ids = Vec::new();
    let mut reserved_keys: HashSet<String> = HashSet::new();

    {
        let conn = state.conn.lock().unwrap();
        for (seq, img_id) in image_ids.iter().enumerate() {
            let (folder_id, file_name, trashed_path, original_path, sidecar_path): (
                String,
                String,
                String,
                Option<String>,
                Option<String>,
            ) = conn
                .query_row(
                    "SELECT folder_id, file_name, file_path, original_file_path, sidecar_path
                     FROM images WHERE id = ?1 AND state = 'trashed'",
                    params![img_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|_| format!("Trashed image not found: {img_id}"))?;

            validate_single_file_name(&file_name)?;
            let mut fallback_used = false;
            let target_dir = match original_path.as_deref().and_then(|p| Path::new(p).parent()) {
                Some(orig_parent) => {
                    if orig_parent.is_dir() {
                        match assert_within_authorized_roots(orig_parent, &roots) {
                            Ok(valid) => valid,
                            Err(_) => {
                                fallback_used = true;
                                checked_fallback.clone()
                            }
                        }
                    } else if let Ok(valid) = assert_within_authorized_roots(orig_parent, &roots) {
                        if fs::create_dir_all(&valid).is_ok() {
                            valid
                        } else {
                            fallback_used = true;
                            checked_fallback.clone()
                        }
                    } else {
                        fallback_used = true;
                        checked_fallback.clone()
                    }
                }
                None => {
                    fallback_used = true;
                    checked_fallback.clone()
                }
            };

            let src_sidecar = sidecar_path.filter(|p| Path::new(p).is_file());
            let (final_name, renamed_on_restore) = resolve_restore_collision(
                &target_dir,
                &file_name,
                src_sidecar.is_some(),
                &mut reserved_keys,
            );
            let dst = assert_within_authorized_roots(&target_dir.join(&final_name), &roots)?;
            let dst_sidecar = if src_sidecar.is_some() {
                if let Some(ds) = derive_sidecar_for_dst(&dst) {
                    let checked_sc = assert_within_authorized_roots(Path::new(&ds), &roots)?;
                    Some(checked_sc.to_string_lossy().to_string())
                } else {
                    None
                }
            } else {
                None
            };

            // When restoring into fallback default output dir, re-home folder_id so scanning the old deleted folder cannot wipe it.
            let target_folder_id = if fallback_used {
                "default-output".to_string()
            } else {
                folder_id.clone()
            };
            if !folder_ids.contains(&folder_id) {
                folder_ids.push(folder_id.clone());
            }
            if !folder_ids.contains(&target_folder_id) {
                folder_ids.push(target_folder_id.clone());
            }
            items.push(JournalFileItem {
                seq,
                image_id: img_id.clone(),
                target_folder_id,
                src_path: trashed_path,
                swap_path: None,
                dst_path: dst.to_string_lossy().to_string(),
                src_sidecar,
                swap_sidecar: None,
                dst_sidecar,
                item_state: "pending".to_string(),
            });
            outcomes.push(RestoredImageOutcome {
                image_id: img_id.clone(),
                restored_path: dst.to_string_lossy().to_string(),
                restored_file_name: final_name,
                fallback_restored_to_default: fallback_used,
                renamed_on_restore,
            });
        }
    }

    let _lock_guard = state.folder_locks.lock_guard(&folder_ids)?;
    let _op_guard = state.track_active_op(&op_id);
    let mut payload = JournalPayload {
        folder_ids,
        items: items.clone(),
        folder_relocation: None,
        trash_dir: None,
        restore_outcomes: outcomes.clone(),
    };
    write_journal_durable(state, &op_id, "restore", "planned", &payload, None)?;
    write_journal_durable(state, &op_id, "restore", "executing", &payload, None)?;

    let mut fail_err = None;
    for idx in 0..items.len() {
        let src = items[idx].src_path.clone();
        let dst = items[idx].dst_path.clone();
        if let Err(e) = safe_move_file(Path::new(&src), Path::new(&dst), &op_id) {
            fail_err = Some(e);
            break;
        }
        if let (Some(ss), Some(ds)) = (items[idx].src_sidecar.clone(), items[idx].dst_sidecar.clone()) {
            if let Err(e) = safe_move_file(Path::new(&ss), Path::new(&ds), &op_id) {
                let _ = safe_move_file(Path::new(&dst), Path::new(&src), &op_id);
                fail_err = Some(e);
                break;
            }
        }
        if let Some(parent) = Path::new(&src).parent() {
            let _ = fs::remove_dir(parent); // remove empty trash item dir if empty
        }
        items[idx].item_state = "moved".to_string();
        payload.items = items.clone();
        let _ = write_journal_durable(state, &op_id, "restore", "executing", &payload, None);
    }

    if let Some(err) = fail_err {
        let rb = rollback_file_items(&items, &op_id);
        let status = if rb.is_ok() { "rolled_back" } else { "needs_user_resolution" };
        let _ = write_journal_durable(state, &op_id, "restore", status, &payload, Some(&err));
        return Err(err);
    }

    payload.items = items;
    write_journal_durable(state, &op_id, "restore", "committing_sqlite", &payload, None)?;
    commit_restore_sqlite(state, &op_id, &payload)?;

    Ok(RestoreTrashResult { op_id, outcomes })
}

fn commit_restore_sqlite(
    state: &ImageIndexState,
    op_id: &str,
    payload: &JournalPayload,
) -> Result<(), String> {
    let now = now_epoch_ms();
    let mut conn = state.conn.lock().unwrap();
    let tx = conn
        .transaction()
        .map_err(|e| format!("Start restore sqlite commit failed: {e}"))?;
    for (idx, item) in payload.items.iter().enumerate() {
        let (restored_path, restored_name) = match payload.restore_outcomes.get(idx) {
            Some(outcome) => (outcome.restored_path.clone(), outcome.restored_file_name.clone()),
            None => {
                let fallback_name = Path::new(&item.dst_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                (item.dst_path.clone(), fallback_name)
            }
        };
        let name_norm = normalize_file_name_for_sort(&restored_name);
        let restored_key = normalize_path_key(&restored_path);
        retire_stale_active_path_owner(&tx, &restored_key, &item.image_id, now)?;
        tx.execute(
            "UPDATE images
             SET folder_id = ?1, state = 'active', trashed_at = NULL, original_file_path = NULL,
                 file_name = ?2, file_name_norm = ?3, file_path = ?4, path_key = ?5,
                 sidecar_path = ?6
             WHERE id = ?7",
            params![
                item.target_folder_id,
                restored_name,
                name_norm,
                restored_path,
                restored_key,
                item.dst_sidecar,
                item.image_id,
            ],
        )
        .map_err(|e| format!("Update restored image row failed: {e}"))?;

        if let Ok((prompt, neg, model)) = tx.query_row(
            "SELECT d.prompt, d.negative_prompt, i.model FROM image_details d JOIN images i ON i.id = d.image_id WHERE i.id = ?1",
            params![item.image_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        ) {
            sync_fts_row(&tx, &item.image_id, &prompt, &neg, &restored_name, &model)?;
        }
    }
    tx.execute(
        "UPDATE file_op_journal SET status = 'committed', updated_at = ?1 WHERE op_id = ?2",
        params![now, op_id],
    )
    .map_err(|e| format!("Close restore journal failed: {e}"))?;
    tx.commit().map_err(|e| format!("Commit restore tx failed: {e}"))?;
    Ok(())
}

fn resolve_restore_collision(
    target_dir: &Path,
    file_name: &str,
    has_sidecar: bool,
    reserved_keys: &mut HashSet<String>,
) -> (String, bool) {
    let is_available = |candidate: &str, reserved: &HashSet<String>| -> bool {
        let p = target_dir.join(candidate);
        let key = normalize_path_key(&p.to_string_lossy());
        if p.exists() || reserved.contains(&key) {
            return false;
        }
        if has_sidecar {
            if let Some(sc) = derive_sidecar_for_dst(&p) {
                let sp = Path::new(&sc);
                let sk = normalize_path_key(&sc);
                if sp.exists() || reserved.contains(&sk) {
                    return false;
                }
            }
        }
        true
    };
    let reserve = |candidate: &str, reserved: &mut HashSet<String>| {
        let p = target_dir.join(candidate);
        reserved.insert(normalize_path_key(&p.to_string_lossy()));
        if has_sidecar {
            if let Some(sc) = derive_sidecar_for_dst(&p) {
                reserved.insert(normalize_path_key(&sc));
            }
        }
    };

    if is_available(file_name, reserved_keys) {
        reserve(file_name, reserved_keys);
        return (file_name.to_string(), false);
    }
    let (stem, ext) = match file_name.rfind('.') {
        Some(idx) if idx > 0 => (&file_name[..idx], &file_name[idx..]),
        _ => (file_name, ""),
    };
    let first = format!("{stem}-restored{ext}");
    if is_available(&first, reserved_keys) {
        reserve(&first, reserved_keys);
        return (first, true);
    }
    for n in 2..10_000 {
        let candidate = format!("{stem}-restored-{n}{ext}");
        if is_available(&candidate, reserved_keys) {
            reserve(&candidate, reserved_keys);
            return (candidate, true);
        }
    }
    let fallback = format!("{stem}-restored-{}{ext}", now_epoch_ms());
    reserve(&fallback, reserved_keys);
    (fallback, true)
}

/// Runs at app startup before scans or generation saves unlock affected folders.
/// - `planned` / `executing` -> reverse rollback (or `needs_user_resolution` if blocked).
/// - `committing_sqlite` -> roll-forward SQLite updates.
/// - `pending_folder_sync` -> locks affected folders and returns them to JS for idempotent CAS completion.
pub fn recover_incomplete_journals(state: &ImageIndexState) -> Result<RecoveryReport, String> {
    let entries: Vec<(String, String, String, String)> = {
        let conn = state.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT op_id, op_kind, status, payload_json FROM file_op_journal
                 WHERE status IN ('planned', 'executing', 'committing_sqlite', 'pending_folder_sync')
                 ORDER BY created_at ASC",
            )
            .map_err(|e| format!("Query incomplete journals failed: {e}"))?;
        let list = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| format!("Iterate incomplete journals failed: {e}"))?
            .flatten()
            .collect();
        list
    };

    let mut report = RecoveryReport {
        rolled_back: Vec::new(),
        rolled_forward: Vec::new(),
        pending_folder_syncs: Vec::new(),
        needs_user_resolution: Vec::new(),
    };

    for (op_id, op_kind, status, payload_json) in entries {
        if state.is_op_active(&op_id) {
            continue;
        }
        let Ok(mut payload) = serde_json::from_str::<JournalPayload>(&payload_json) else {
            let conn = state.conn.lock().unwrap();
            let _ = conn.execute(
                "UPDATE file_op_journal SET status = 'needs_user_resolution', diagnostic = 'Malformed journal JSON' WHERE op_id = ?1",
                params![op_id],
            );
            report.needs_user_resolution.push(op_id);
            continue;
        };

        match status.as_str() {
            "planned" | "executing" => {
                // Reconstruct actual disk state for any item whose move completed right before crash.
                for item in &mut payload.items {
                    if Path::new(&item.dst_path).exists() && !Path::new(&item.src_path).exists() {
                        item.item_state = "moved".to_string();
                    } else if let Some(ref sw) = item.swap_path {
                        if Path::new(sw).exists() && !Path::new(&item.src_path).exists() {
                            item.item_state = "swapped".to_string();
                        }
                    }
                }
                let mut ok = true;
                let mut diag = None;
                if let Some(ref reloc) = payload.folder_relocation {
                    let s = Path::new(&reloc.src_dir);
                    let d = Path::new(&reloc.dst_dir);
                    if d.exists() && !s.exists() {
                        let _watch_guard = state.suspend_watches_for_relocation(d, s);
                        if let Err(e) = safe_move_directory(d, s) {
                            ok = false;
                            diag = Some(match e {
                                DirMoveError::RolledBack(m) | DirMoveError::PartialSourceCleanup(m) => m,
                            });
                        }
                    }
                }
                if ok {
                    if let Err(e) = rollback_file_items(&payload.items, &op_id) {
                        ok = false;
                        diag = Some(e);
                    }
                }
                if ok {
                    let _ = write_journal_durable(state, &op_id, &op_kind, "rolled_back", &payload, Some("Recovered via startup rollback"));
                    report.rolled_back.push(op_id);
                } else {
                    let _ = write_journal_durable(
                        state,
                        &op_id,
                        &op_kind,
                        "needs_user_resolution",
                        &payload,
                        diag.as_deref(),
                    );
                    report.needs_user_resolution.push(op_id);
                }
            }
            "committing_sqlite" => {
                if op_kind == "folder_relocate" {
                    match commit_folder_relocation_sqlite(state, &op_id, &payload) {
                        Ok(_) => {
                            if let Some(reloc) = payload.folder_relocation.filter(|reloc| !reloc.scene_folder) {
                                let _ = state.folder_locks.try_lock_many(&payload.folder_ids);
                                report.pending_folder_syncs.push(PendingFolderSync {
                                    op_id: op_id.clone(),
                                    folders: reloc.folders,
                                });
                            }
                            report.rolled_forward.push(op_id);
                        }
                        Err(e) => {
                            let _ = write_journal_durable(state, &op_id, &op_kind, "needs_user_resolution", &payload, Some(&e));
                            report.needs_user_resolution.push(op_id);
                        }
                    }
                } else {
                    let res = match op_kind.as_str() {
                        "trash" => commit_trash_sqlite(state, &op_id, &payload),
                        "restore" => commit_restore_sqlite(state, &op_id, &payload),
                        _ => commit_file_items_sqlite(state, &op_id, &payload),
                    };
                    match res {
                        Ok(()) => report.rolled_forward.push(op_id),
                        Err(e) => {
                            let _ = write_journal_durable(state, &op_id, &op_kind, "needs_user_resolution", &payload, Some(&e));
                            report.needs_user_resolution.push(op_id);
                        }
                    }
                }
            }
            "pending_folder_sync" => {
                let _ = state.folder_locks.try_lock_many(&payload.folder_ids);
                if let Some(reloc) = payload.folder_relocation {
                    report.pending_folder_syncs.push(PendingFolderSync {
                        op_id: op_id.clone(),
                        folders: reloc.folders,
                    });
                }
            }
            _ => {}
        }
    }

    state.recovery_completed.store(true, Ordering::Release);
    Ok(report)
}

/// Exposed for tests to simulate mid-execution crash (leaves a durable `executing` or `committing_sqlite` row on disk).
#[cfg(test)]
pub fn write_test_journal_row(
    state: &ImageIndexState,
    op_id: &str,
    op_kind: &str,
    status: &str,
    folder_ids: Vec<String>,
    items: Vec<(String, String, String, String, String)>,
) -> Result<(), String> {
    let payload = JournalPayload {
        folder_ids,
        items: items
            .into_iter()
            .enumerate()
            .map(|(seq, (image_id, target_folder_id, src_path, dst_path, item_state))| {
                JournalFileItem {
                    seq,
                    image_id,
                    target_folder_id,
                    src_path,
                    swap_path: None,
                    dst_path,
                    src_sidecar: None,
                    swap_sidecar: None,
                    dst_sidecar: None,
                    item_state,
                }
            })
            .collect(),
        folder_relocation: None,
        trash_dir: None,
        restore_outcomes: Vec::new(),
    };
    write_journal_durable(state, op_id, op_kind, status, &payload, None)
}
