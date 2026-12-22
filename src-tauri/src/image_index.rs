use crate::image_meta::{parse_container_metadata, ParsedImageMeta};
use crate::image_thumbs::{
    default_worker_counts, lower_current_thread_priority, ThumbnailPipeline, THUMB_TIER_LG,
    THUMB_TIER_SM,
};
use rayon::prelude::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_DESKTOP_CACHE_CAP_BYTES: u64 = 512 * 1024 * 1024;
pub const DEFAULT_MOBILE_CACHE_CAP_BYTES: u64 = 150 * 1024 * 1024;
const ONE_HOUR_MS: i64 = 3_600_000;
const THIRTY_DAYS_MS: i64 = 30 * 24 * 3_600_000;

pub fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn normalize_path_key(path: &str) -> String {
    let trimmed = path.trim().replace('\\', "/");
    let no_verbatim = trimmed
        .strip_prefix("//?/UNC/")
        .map(|rest| format!("//{rest}"))
        .or_else(|| trimmed.strip_prefix("//?/").map(ToString::to_string))
        .unwrap_or(trimmed);
    let stripped = no_verbatim.trim_end_matches('/');
    let base = if stripped.is_empty() && !no_verbatim.is_empty() {
        "/"
    } else {
        stripped
    };
    if cfg!(target_os = "windows") || base.len() >= 2 && base.as_bytes()[1] == b':' {
        base.to_lowercase()
    } else {
        base.to_string()
    }
}

/// Lowercase + zero-pad embedded digit sequences so natural sort order is stored in SQLite index.
pub fn normalize_file_name_for_sort(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 16);
    let mut digits = String::new();
    for ch in name.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else {
            if !digits.is_empty() {
                let trimmed = digits.trim_start_matches('0');
                let core = if trimmed.is_empty() { "0" } else { trimmed };
                let pad = 12usize.saturating_sub(core.len());
                for _ in 0..pad {
                    out.push('0');
                }
                out.push_str(core);
                digits.clear();
            }
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
    if !digits.is_empty() {
        let trimmed = digits.trim_start_matches('0');
        let core = if trimmed.is_empty() { "0" } else { trimmed };
        let pad = 12usize.saturating_sub(core.len());
        for _ in 0..pad {
            out.push('0');
        }
        out.push_str(core);
    }
    out
}

pub fn is_supported_image_file_name(name: &str) -> bool {
    if name.starts_with(".naiblue.") || name.contains(".naiblue.tmp.") || name.contains(".naiblue.swap.") {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
}

pub fn sidecar_path_for(image_path: &Path) -> Option<PathBuf> {
    let file_name = image_path.file_name()?.to_str()?;
    let stem = match file_name.rfind('.') {
        Some(idx) if idx > 0 => &file_name[..idx],
        _ => file_name,
    };
    let candidate = image_path.with_file_name(format!("{stem}.naiblue.json"));
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageIndexItem {
    pub id: String,
    pub folder_id: String,
    pub primary_scene_id: Option<String>,
    pub file_name: String,
    pub file_path: String,
    pub file_size: i64,
    pub mtime_ms: i64,
    pub created_at: i64,
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub content_sha256: Option<String>,
    pub seed: Option<i64>,
    pub model: String,
    pub source: String,
    pub production_run_id: Option<String>,
    pub production_job_key: Option<String>,
    pub excluded: bool,
    pub seen: bool,
    pub favorite: bool,
    pub state: String,
    pub meta_status: String,
    pub thumb_key: Option<String>,
    pub thumb_path: Option<String>,
    pub thumb_rev: i64,
    pub sidecar_path: Option<String>,
    pub artifact_id: Option<String>,
    pub source_job_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageDetailRecord {
    pub image_id: String,
    pub prompt: String,
    pub negative_prompt: String,
    pub parsed_params_json: Option<String>,
    pub raw_format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePageQuery {
    pub folder_id: Option<String>,
    /// Exact folder membership set; when present it replaces `folder_id` (an empty set matches nothing).
    #[serde(default)]
    pub folder_ids: Option<Vec<String>>,
    pub scene_id: Option<String>,
    pub only_unassigned: Option<bool>,
    pub production_run_id: Option<String>,
    pub production_job_key: Option<String>,
    pub exclude_hidden: Option<bool>,
    pub only_unseen: Option<bool>,
    pub search_query: Option<String>,
    pub sort_by: String, // created_desc | created_asc | name_asc | name_desc | seed_asc | seed_desc | model_asc
    pub page: usize,     // 1-based
    pub page_size: usize,
    pub thumb_tier: Option<u32>,
    pub snapshot_watermark: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePageResult {
    pub items: Vec<ImageIndexItem>,
    pub total_count: i64,
    pub page: usize,
    pub page_size: usize,
    pub total_pages: usize,
    pub pending_meta_count: i64,
    pub snapshot_watermark: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScanResult {
    pub folder_id: String,
    pub scanned_files: usize,
    pub added: usize,
    pub updated: usize,
    pub relinked: usize,
    pub marked_missing: usize,
    pub pending_meta_count: i64,
    pub skipped_locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneArtifactSummary {
    pub scene_id: String,
    pub total_artifact_count: i64,
    pub artifact_ids: Vec<String>,
    #[serde(default)]
    pub artifact_timestamps: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageIndexStatus {
    pub recovered_from_corruption: bool,
    pub recovery_completed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAnnotationBackupRow {
    pub folder_id: String,
    pub file_name: String,
    pub content_sha256: Option<String>,
    pub artifact_id: Option<String>,
    pub created_at: i64,
    pub scene_ids: Vec<String>,
    pub excluded: bool,
    pub seen: bool,
    pub favorite: bool,
    pub production_run_id: Option<String>,
    pub production_job_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertIndexRecordInput {
    pub id: String,
    pub folder_id: String,
    pub scene_ids: Vec<String>,
    pub file_name: String,
    pub file_path: String,
    pub file_size: i64,
    pub mtime_ms: i64,
    pub created_at: i64,
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub content_sha256: Option<String>,
    pub seed: Option<i64>,
    pub model: String,
    pub prompt: String,
    pub negative_prompt: String,
    pub parsed_params_json: Option<String>,
    pub raw_format: Option<String>,
    pub source: String,
    pub production_run_id: Option<String>,
    pub production_job_key: Option<String>,
    pub excluded: bool,
    pub seen: bool,
    pub favorite: bool,
    pub sidecar_path: Option<String>,
    pub artifact_id: Option<String>,
    pub source_job_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbBatchResult {
    pub generated: usize,
    pub cached: usize,
    pub failed: usize,
    pub paused_by_cap: bool,
    pub items: Vec<ThumbReadyItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbReadyItem {
    pub image_id: String,
    pub thumb_key: String,
    pub thumb_path: String,
    pub thumb_rev: i64,
    pub meta_updated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub total_bytes: u64,
    pub cap_bytes: u64,
    pub item_count: i64,
    pub evicted_count: usize,
    pub orphan_deleted_count: usize,
}

pub struct ActiveFolderLocks {
    locked: Mutex<HashSet<String>>,
}

pub struct FolderLockGuard<'a> {
    locks: &'a ActiveFolderLocks,
    acquired: Vec<String>,
    armed: bool,
}

impl<'a> FolderLockGuard<'a> {
    pub fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for FolderLockGuard<'_> {
    fn drop(&mut self) {
        if self.armed && !self.acquired.is_empty() {
            self.locks.unlock_many(&self.acquired);
        }
    }
}

impl ActiveFolderLocks {
    pub fn new() -> Self {
        Self {
            locked: Mutex::new(HashSet::new()),
        }
    }

    pub fn try_lock_many(&self, folder_ids: &[String]) -> Result<Vec<String>, String> {
        let mut set = self.locked.lock().unwrap();
        for id in folder_ids {
            if set.contains(id) {
                return Err(format!("Folder is currently locked by another file operation: {id}"));
            }
        }
        let mut acquired = Vec::with_capacity(folder_ids.len());
        for id in folder_ids {
            if set.insert(id.clone()) {
                acquired.push(id.clone());
            }
        }
        Ok(acquired)
    }

    pub fn lock_guard(&self, folder_ids: &[String]) -> Result<FolderLockGuard<'_>, String> {
        let acquired = self.try_lock_many(folder_ids)?;
        Ok(FolderLockGuard {
            locks: self,
            acquired,
            armed: true,
        })
    }

    pub fn unlock_many(&self, folder_ids: &[String]) {
        let mut set = self.locked.lock().unwrap();
        for id in folder_ids {
            set.remove(id);
        }
    }

    #[cfg(test)]
    pub fn is_locked(&self, folder_id: &str) -> bool {
        self.locked.lock().unwrap().contains(folder_id)
    }
}

pub struct ActiveOpGuard<'a> {
    ops: &'a Mutex<HashSet<String>>,
    op_id: String,
}

impl Drop for ActiveOpGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut set) = self.ops.lock() {
            set.remove(&self.op_id);
        }
    }
}

pub struct ImageIndexState {
    /// Declared first so watcher threads stop before the connection closes.
    pub(crate) watch_manager: Arc<crate::fs_watcher::FolderWatchManager>,
    #[allow(dead_code)]
    pub db_path: PathBuf,
    pub conn: Mutex<Connection>,
    pub thumbs: Arc<ThumbnailPipeline>,
    pub folder_locks: Arc<ActiveFolderLocks>,
    pub active_ops: Mutex<HashSet<String>>,
    pub recovery_completed: AtomicBool,
    pub authorized_roots: Mutex<Vec<PathBuf>>,
    pub cache_cap_bytes: AtomicU64,
    pub p0_epoch: AtomicU64,
    /// Bumped to cooperatively stop off-lock scan hashing and Pass 1 reads already in flight.
    pub bg_cancel_epoch: AtomicU64,
    pub recovered_from_corruption: AtomicBool,
    pub p0_pool: rayon::ThreadPool,
    pub p2_pool: rayon::ThreadPool,
    #[allow(dead_code)]
    pub is_mobile: bool,
}

fn is_sqlite_corruption_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("not a database")
        || lower.contains("malformed")
        || lower.contains("corrupt")
        || lower.contains("file is encrypted")
        || lower.contains("database disk image")
}

fn strip_verbatim_path(p: PathBuf) -> PathBuf {
    let raw = p.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

fn parent_path_key(path_key: &str) -> &str {
    match path_key.rfind('/') {
        Some(idx) if idx > 0 => &path_key[..idx],
        Some(0) => "/",
        _ => "",
    }
}

fn is_non_empty_file(p: &Path) -> bool {
    fs::metadata(p).map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
}

/// True for OneDrive/Files-On-Demand style placeholders whose bytes are not on local disk.
/// Reading such a file triggers a network recall, so background work must not touch its content.
pub fn is_windows_cloud_placeholder(meta: &fs::Metadata) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
        const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
        const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
        (meta.file_attributes()
            & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_OFFLINE))
            != 0
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = meta;
        false
    }
}

fn scan_format_for_file_name(file_name: &str) -> &'static str {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".webp") {
        "webp"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "jpeg"
    } else {
        "png"
    }
}

fn folder_has_incomplete_journal(conn: &Connection, folder_id: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(
            "SELECT payload_json FROM file_op_journal
             WHERE status IN ('planned', 'executing', 'committing_sqlite', 'pending_folder_sync')",
        )
        .map_err(|e| format!("Failed to check incomplete journals: {e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| format!("Iterate incomplete journals failed: {e}"))?;
    // Exact JSON folder_ids membership check (avoids `f1` matching `f10` via substring!).
    for json in rows.flatten() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&json) {
            if let Some(arr) = val.get("folderIds").and_then(|v| v.as_array()) {
                if arr.iter().any(|item| item.as_str() == Some(folder_id)) {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

impl ImageIndexState {
    pub fn open(
        db_path: PathBuf,
        thumb_cache_dir: PathBuf,
        initial_roots: Vec<PathBuf>,
        is_mobile: bool,
    ) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create index directory: {e}"))?;
        }
        let mut recovered_from_corruption = false;
        let conn = match open_and_init_db(&db_path) {
            Ok(c) => c,
            Err(err) if db_path.exists() && is_sqlite_corruption_error(&err) => {
                let ts = now_epoch_ms();
                let corrupt_path = db_path.with_extension(format!("sqlite3.corrupt.{ts}"));
                let _ = fs::rename(&db_path, &corrupt_path);
                let _ = fs::remove_file(db_path.with_extension("sqlite3-wal"));
                let _ = fs::remove_file(db_path.with_extension("sqlite3-shm"));
                recovered_from_corruption = true;
                open_and_init_db(&db_path)?
            }
            Err(err) => return Err(err),
        };

        let thumbs = Arc::new(ThumbnailPipeline::new(thumb_cache_dir)?);
        let cap = if is_mobile {
            DEFAULT_MOBILE_CACHE_CAP_BYTES
        } else {
            DEFAULT_DESKTOP_CACHE_CAP_BYTES
        };

        let (p0_threads, p2_threads) = default_worker_counts(is_mobile);
        let p0_pool = rayon::ThreadPoolBuilder::new()
            .num_threads(p0_threads)
            .build()
            .map_err(|e| format!("Failed to build P0 thumbnail pool: {e}"))?;
        let p2_pool = rayon::ThreadPoolBuilder::new()
            .num_threads(p2_threads)
            .build()
            .map_err(|e| format!("Failed to build P2 thumbnail pool: {e}"))?;

        let mut roots = Vec::new();
        for root in initial_roots {
            let resolved = root.canonicalize().map(strip_verbatim_path).unwrap_or(root);
            roots.push(resolved);
        }

        Ok(Self {
            watch_manager: Arc::new(crate::fs_watcher::FolderWatchManager::new()),
            db_path,
            conn: Mutex::new(conn),
            thumbs,
            folder_locks: Arc::new(ActiveFolderLocks::new()),
            active_ops: Mutex::new(HashSet::new()),
            recovery_completed: AtomicBool::new(false),
            authorized_roots: Mutex::new(roots),
            cache_cap_bytes: AtomicU64::new(cap),
            p0_epoch: AtomicU64::new(1),
            bg_cancel_epoch: AtomicU64::new(0),
            recovered_from_corruption: AtomicBool::new(recovered_from_corruption),
            p0_pool,
            p2_pool,
            is_mobile,
        })
    }

    pub fn track_active_op(&self, op_id: &str) -> ActiveOpGuard<'_> {
        self.active_ops.lock().unwrap().insert(op_id.to_string());
        ActiveOpGuard {
            ops: &self.active_ops,
            op_id: op_id.to_string(),
        }
    }

    pub fn is_op_active(&self, op_id: &str) -> bool {
        self.active_ops.lock().unwrap().contains(op_id)
    }

    pub fn status(&self) -> ImageIndexStatus {
        ImageIndexStatus {
            recovered_from_corruption: self.recovered_from_corruption.load(Ordering::Relaxed),
            recovery_completed: self.recovery_completed.load(Ordering::Acquire),
        }
    }

    pub fn add_authorized_root(&self, path: PathBuf) {
        let resolved = path.canonicalize().map(strip_verbatim_path).unwrap_or(path);
        let mut roots = self.authorized_roots.lock().unwrap();
        let key = normalize_path_key(&resolved.to_string_lossy());
        if !roots
            .iter()
            .any(|existing| normalize_path_key(&existing.to_string_lossy()) == key)
        {
            roots.push(resolved);
        }
    }

    /// Path-only check that also works for a directory that does not exist yet.
    pub fn is_within_authorized_roots(&self, path: &Path) -> bool {
        let key = normalize_path_key(&strip_verbatim_path(path.to_path_buf()).to_string_lossy());
        self.authorized_roots.lock().unwrap().iter().any(|root| {
            let root_key = normalize_path_key(&root.to_string_lossy());
            key == root_key || key.starts_with(&format!("{}/", root_key.trim_end_matches('/')))
        })
    }

    pub fn authorized_roots_snapshot(&self) -> Vec<PathBuf> {
        self.authorized_roots.lock().unwrap().clone()
    }

    pub fn bump_p0_epoch(&self) -> u64 {
        self.p0_epoch.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn cancel_background_work(&self) -> u64 {
        self.bg_cancel_epoch.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn sync_folder_watches(
        self: &Arc<Self>,
        targets: &[crate::fs_watcher::FolderWatchTarget],
    ) -> Vec<crate::fs_watcher::FolderWatchStatus> {
        self.watch_manager.bind_index(Arc::downgrade(self));
        self.watch_manager.sync_watches(targets)
    }

    pub fn folder_watch_statuses(&self) -> Vec<crate::fs_watcher::FolderWatchStatus> {
        self.watch_manager.statuses()
    }

    /// Closes every watch handle overlapping a folder move; dropping the guard re-watches.
    pub fn suspend_watches_for_relocation(
        &self,
        src_dir: &Path,
        dst_dir: &Path,
    ) -> crate::fs_watcher::RelocationWatchGuard {
        self.watch_manager.suspend_for_relocation(src_dir, dst_dir)
    }

    pub fn upsert_records(&self, records: &[UpsertIndexRecordInput]) -> Result<usize, String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start upsert transaction: {e}"))?;
        let now = now_epoch_ms();
        for rec in records {
            upsert_record_tx(&tx, rec, now)?;
        }
        tx.commit().map_err(|e| format!("Failed to commit upserts: {e}"))?;
        Ok(records.len())
    }

    /// Derivative-first ingestion: newly generated image bytes are indexed AND thumbnailed immediately.
    /// Returns the canonical row, which is an already-indexed row for the same path when one exists.
    pub fn ingest_generated_image(
        &self,
        record: &UpsertIndexRecordInput,
        raw_bytes: &[u8],
    ) -> Result<ImageIndexItem, String> {
        let thumb = self
            .thumbs
            .ensure_thumbnail_from_bytes(raw_bytes, THUMB_TIER_SM, false)?;
        let mut enriched = record.clone();
        enriched.content_sha256 = Some(thumb.content_sha256.clone());
        // Record the real disk mtime/size off-lock so the next lazy scan_folder does not treat
        // caller-supplied `Date.now()` as a file modification and invalidate thumbnails/metadata.
        if let Ok(meta) = fs::symlink_metadata(&enriched.file_path) {
            if meta.is_file() {
                enriched.file_size = meta.len() as i64;
                if let Ok(modified) = meta.modified() {
                    if let Ok(duration) = modified.duration_since(UNIX_EPOCH) {
                        enriched.mtime_ms = duration.as_millis() as i64;
                    }
                }
            }
        }
        if enriched.width == 0 || enriched.height == 0 {
            if let Ok((w, h)) = image::load_from_memory(raw_bytes).map(|i| (i.width(), i.height())) {
                enriched.width = w;
                enriched.height = h;
            }
        }

        let now = now_epoch_ms();
        let effective_id = {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn
                .transaction()
                .map_err(|e| format!("Failed to start ingest transaction: {e}"))?;
            let effective_id = upsert_record_tx(&tx, &enriched, now)?;
            tx.execute(
                "UPDATE images SET thumb_key = ?1, thumb_ext = ?2, thumb_rev = thumb_rev + 1, content_sha256 = ?3 WHERE id = ?4",
                params![thumb.thumb_key, thumb.ext, thumb.content_sha256, effective_id],
            )
            .map_err(|e| format!("Failed to update ingested thumb metadata: {e}"))?;
            record_thumb_cache_row(
                &tx,
                &thumb.thumb_key,
                thumb.tier,
                &thumb.ext,
                thumb.byte_size as i64,
                thumb.width as i64,
                thumb.height as i64,
                now,
            )?;
            tx.commit()
                .map_err(|e| format!("Failed to commit ingested image: {e}"))?;
            effective_id
        };
        self.get_image_by_id(&effective_id, THUMB_TIER_SM)?
            .ok_or_else(|| "Ingested image disappeared".to_string())
    }
}

/// Inserts `rec`, or merges it into the active row that already owns its path, and returns the
/// persisted row id. At most one active row may exist per `path_key` (`idx_images_active_path_key`).
fn upsert_record_tx(
    tx: &Connection,
    rec: &UpsertIndexRecordInput,
    now: i64,
) -> Result<String, String> {
    let path_key = normalize_path_key(&rec.file_path);
    let name_norm = normalize_file_name_for_sort(&rec.file_name);
    let primary_scene = rec.scene_ids.first().cloned();
    let meta_status = if !rec.prompt.is_empty() || rec.seed.is_some() {
        "parsed"
    } else {
        "pending"
    };
    let thumb_key = rec
        .content_sha256
        .as_deref()
        .filter(|s| s.len() >= 32)
        .map(|s| s[..32].to_string());

    let path_owner: Option<String> = tx
        .query_row(
            "SELECT id FROM images WHERE path_key = ?1 AND state = 'active' LIMIT 1",
            params![path_key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("Failed to look up active path owner: {e}"))?;

    let target_id = match path_owner {
        Some(existing_id) if existing_id != rec.id => {
            // Same file already indexed under another id (scan vs. generation race): enrich it in place.
            tx.execute(
                "UPDATE images SET
                    primary_scene_id = COALESCE(primary_scene_id, ?2),
                    file_size = CASE WHEN file_size > 0 THEN file_size ELSE ?3 END,
                    width = CASE WHEN width > 0 THEN width ELSE ?4 END,
                    height = CASE WHEN height > 0 THEN height ELSE ?5 END,
                    content_sha256 = COALESCE(content_sha256, ?6),
                    seed = COALESCE(seed, ?7),
                    model = CASE WHEN model != '' THEN model ELSE ?8 END,
                    source = CASE WHEN source = 'external' AND ?9 != '' THEN ?9 ELSE source END,
                    production_run_id = COALESCE(production_run_id, ?10),
                    production_job_key = COALESCE(production_job_key, ?11),
                    excluded = MAX(excluded, ?12),
                    favorite = MAX(favorite, ?13),
                    meta_status = CASE WHEN meta_status = 'parsed' OR ?14 = 'parsed' THEN 'parsed' ELSE meta_status END,
                    meta_updated_at = CASE WHEN meta_status != 'parsed' AND ?14 = 'parsed' THEN ?15 ELSE meta_updated_at END,
                    thumb_key = COALESCE(thumb_key, ?16),
                    sidecar_path = COALESCE(sidecar_path, ?17),
                    artifact_id = COALESCE(artifact_id, ?18),
                    source_job_id = COALESCE(source_job_id, ?19)
                 WHERE id = ?1",
                params![
                    existing_id,
                    primary_scene,
                    rec.file_size,
                    rec.width as i64,
                    rec.height as i64,
                    rec.content_sha256,
                    rec.seed,
                    rec.model,
                    rec.source,
                    rec.production_run_id,
                    rec.production_job_key,
                    if rec.excluded { 1 } else { 0 },
                    if rec.favorite { 1 } else { 0 },
                    meta_status,
                    now,
                    thumb_key,
                    rec.sidecar_path,
                    rec.artifact_id,
                    rec.source_job_id,
                ],
            )
            .map_err(|e| format!("Failed to merge image {} into {existing_id}: {e}", rec.id))?;
            existing_id
        }
        _ => {
            // Preserve existing user annotations, file paths, trash/missing states, and parsed metadata on re-runs.
            tx.execute(
                "INSERT INTO images (
                    id, folder_id, primary_scene_id, file_name, file_name_norm, file_path, path_key,
                    file_size, mtime_ms, created_at, width, height, format, content_sha256,
                    seed, model, source, production_run_id, production_job_key,
                    excluded, seen, favorite, state, trashed_at, missing_since, original_file_path,
                    meta_status, meta_updated_at, thumb_key, thumb_ext, thumb_rev,
                    sidecar_path, artifact_id, source_job_id
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17, ?18, ?19,
                    ?20, ?21, ?22, 'active', NULL, NULL, NULL,
                    ?23, ?24, ?25, NULL, 1,
                    ?26, ?27, ?28
                )
                ON CONFLICT(id) DO UPDATE SET
                    primary_scene_id = COALESCE(images.primary_scene_id, excluded.primary_scene_id),
                    file_size = CASE WHEN images.file_size > 0 THEN images.file_size ELSE excluded.file_size END,
                    width = CASE WHEN images.width > 0 THEN images.width ELSE excluded.width END,
                    height = CASE WHEN images.height > 0 THEN images.height ELSE excluded.height END,
                    content_sha256 = COALESCE(images.content_sha256, excluded.content_sha256),
                    seed = COALESCE(images.seed, excluded.seed),
                    model = CASE WHEN images.model != '' THEN images.model ELSE excluded.model END,
                    production_run_id = COALESCE(images.production_run_id, excluded.production_run_id),
                    production_job_key = COALESCE(images.production_job_key, excluded.production_job_key),
                    excluded = MAX(images.excluded, excluded.excluded),
                    seen = images.seen,
                    favorite = MAX(images.favorite, excluded.favorite),
                    meta_status = CASE WHEN images.meta_status = 'parsed' THEN 'parsed' ELSE excluded.meta_status END,
                    meta_updated_at = CASE WHEN images.meta_status = 'parsed' THEN images.meta_updated_at ELSE excluded.meta_updated_at END,
                    thumb_key = COALESCE(images.thumb_key, excluded.thumb_key),
                    sidecar_path = COALESCE(images.sidecar_path, excluded.sidecar_path),
                    artifact_id = COALESCE(images.artifact_id, excluded.artifact_id),
                    source_job_id = COALESCE(images.source_job_id, excluded.source_job_id)",
                params![
                    rec.id,
                    rec.folder_id,
                    primary_scene,
                    rec.file_name,
                    name_norm,
                    rec.file_path,
                    path_key,
                    rec.file_size,
                    rec.mtime_ms,
                    rec.created_at,
                    rec.width as i64,
                    rec.height as i64,
                    rec.format,
                    rec.content_sha256,
                    rec.seed,
                    rec.model,
                    rec.source,
                    rec.production_run_id,
                    rec.production_job_key,
                    if rec.excluded { 1 } else { 0 },
                    if rec.seen { 1 } else { 0 },
                    if rec.favorite { 1 } else { 0 },
                    meta_status,
                    now,
                    thumb_key,
                    rec.sidecar_path,
                    rec.artifact_id,
                    rec.source_job_id,
                ],
            )
            .map_err(|e| format!("Failed to upsert image {}: {e}", rec.id))?;
            rec.id.clone()
        }
    };

    tx.execute(
        "INSERT INTO image_details (image_id, prompt, negative_prompt, parsed_params_json, raw_format)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(image_id) DO UPDATE SET
            prompt = CASE WHEN image_details.prompt != '' THEN image_details.prompt ELSE excluded.prompt END,
            negative_prompt = CASE WHEN image_details.negative_prompt != '' THEN image_details.negative_prompt ELSE excluded.negative_prompt END,
            parsed_params_json = COALESCE(image_details.parsed_params_json, excluded.parsed_params_json),
            raw_format = COALESCE(image_details.raw_format, excluded.raw_format)",
        params![
            target_id,
            rec.prompt,
            rec.negative_prompt,
            rec.parsed_params_json,
            rec.raw_format,
        ],
    )
    .map_err(|e| format!("Failed to upsert details {}: {e}", rec.id))?;

    for scene_id in &rec.scene_ids {
        tx.execute(
            "INSERT OR IGNORE INTO image_scene_links (scene_id, image_id, created_at) VALUES (?1, ?2, ?3)",
            params![scene_id, target_id, rec.created_at],
        )
        .map_err(|e| format!("Failed to link scene {scene_id}: {e}"))?;
    }

    // Index the persisted (possibly preserved) values, not the incoming ones.
    sync_fts_from_db(tx, &target_id)?;
    Ok(target_id)
}

impl ImageIndexState {
    pub fn get_image_by_id(&self, image_id: &str, tier: u32) -> Result<Option<ImageIndexItem>, String> {
        let conn = self.conn.lock().unwrap();
        let row = conn
            .query_row(
                "SELECT id, folder_id, primary_scene_id, file_name, file_path, file_size, mtime_ms,
                        created_at, width, height, format, content_sha256, seed, model, source,
                        production_run_id, production_job_key, excluded, seen, favorite, state,
                        meta_status, thumb_key, thumb_ext, thumb_rev, sidecar_path, artifact_id, source_job_id
                 FROM images WHERE id = ?1",
                params![image_id],
                |r| map_image_row(r, &self.thumbs, tier),
            )
            .optional()
            .map_err(|e| format!("Failed to query image by id: {e}"))?;
        Ok(row)
    }

    pub fn resolve_current_path_by_artifact_id(&self, artifact_id: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT file_path FROM images WHERE artifact_id = ?1 AND state = 'active' LIMIT 1",
            params![artifact_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("Failed to resolve artifact path: {e}"))
    }

    pub fn get_image_detail(&self, image_id: &str) -> Result<Option<ImageDetailRecord>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT image_id, prompt, negative_prompt, parsed_params_json, raw_format
             FROM image_details WHERE image_id = ?1",
            params![image_id],
            |r| {
                Ok(ImageDetailRecord {
                    image_id: r.get(0)?,
                    prompt: r.get(1)?,
                    negative_prompt: r.get(2)?,
                    parsed_params_json: r.get(3)?,
                    raw_format: r.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed to query image details: {e}"))
    }

    /// Id of the active row that owns a file path, used to retire an image the user chose to overwrite.
    pub fn find_active_image_id_by_path(&self, file_path: &str) -> Result<Option<String>, String> {
        self.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT id FROM images WHERE path_key = ?1 AND state = 'active' LIMIT 1",
                params![normalize_path_key(file_path)],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to look up image by path: {e}"))
    }

    /// Single-folder, non-recursive disk scan.
    /// Rejects inaccessible folders without deleting existing rows, skips locked folders,
    /// soft-deletes disappeared files as `missing`, and relinks moved files by content hash.
    /// Directory listing and hashing run without the SQLite lock; it is held only for the
    /// snapshot read and the final write transaction.
    pub fn scan_folder(&self, folder_id: &str, folder_path: &Path) -> Result<FolderScanResult, String> {
        self.scan_folder_with_scenes(folder_id, folder_path, &[])
    }

    /// Scans a folder and the Scene folders directly inside it (ADR-023). Scene folders share the parent's
    /// folder id; they are the ones named by the caller plus every child directory that already holds its images.
    pub fn scan_folder_with_scenes(
        &self,
        folder_id: &str,
        folder_path: &Path,
        scene_dirs: &[PathBuf],
    ) -> Result<FolderScanResult, String> {
        let epoch = self.bg_cancel_epoch.load(Ordering::SeqCst);
        let mut total = self.scan_folder_since(folder_id, folder_path, epoch, false)?;
        if total.skipped_locked {
            return Ok(total);
        }
        for dir in self.scene_directories(folder_id, folder_path, scene_dirs)? {
            // One unreadable Scene folder must not hide the others.
            let Ok(scene) = self.scan_folder_since(folder_id, &dir, epoch, true) else {
                continue;
            };
            if scene.skipped_locked {
                total.skipped_locked = true;
                break;
            }
            total.scanned_files += scene.scanned_files;
            total.added += scene.added;
            total.updated += scene.updated;
            total.relinked += scene.relinked;
            total.marked_missing += scene.marked_missing;
            total.pending_meta_count = scene.pending_meta_count;
        }
        Ok(total)
    }

    /// Directories below `folder_path` that belong to `folder_id`, excluding other registered folders.
    fn scene_directories(
        &self,
        folder_id: &str,
        folder_path: &Path,
        requested: &[PathBuf],
    ) -> Result<Vec<PathBuf>, String> {
        let roots = self.authorized_roots_snapshot();
        let clean_folder = crate::image_file_ops::assert_within_authorized_roots_allow_long(folder_path, &roots)?;
        let prefix = format!("{}/", normalize_path_key(&clean_folder.to_string_lossy()));
        let conn = self.conn.lock().unwrap();
        let mut other_folders: HashSet<String> = HashSet::new();
        let mut stmt = conn
            .prepare("SELECT folder_path FROM folder_scan_state WHERE folder_id != ?1")
            .map_err(|e| format!("Failed to prepare registered folder query: {e}"))?;
        for path in stmt
            .query_map(params![folder_id], |r| r.get::<_, String>(0))
            .map_err(|e| format!("Failed to query registered folders: {e}"))?
            .flatten()
        {
            other_folders.insert(normalize_path_key(&path));
        }
        let mut stmt = conn
            .prepare("SELECT file_path FROM images WHERE folder_id = ?1 AND state = 'active'")
            .map_err(|e| format!("Failed to prepare scene folder query: {e}"))?;
        let known: Vec<PathBuf> = stmt
            .query_map(params![folder_id], |r| r.get::<_, String>(0))
            .map_err(|e| format!("Failed to query scene folders: {e}"))?
            .flatten()
            .filter_map(|path| Path::new(&path).parent().map(Path::to_path_buf))
            .collect();

        // A production run may split a Scene folder by character, one level deeper.
        let split_dirs = requested.iter().filter_map(|dir| fs::read_dir(dir).ok()).flatten().flatten();
        let split_dirs = split_dirs
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()) && !entry.file_name().to_string_lossy().starts_with("._"))
            .map(|entry| entry.path());

        let mut seen: HashSet<String> = HashSet::new();
        Ok(requested
            .iter()
            .filter(|dir| dir.is_dir())
            .cloned()
            .chain(split_dirs)
            .chain(known)
            .filter(|dir| {
                let key = normalize_path_key(&dir.to_string_lossy());
                let belongs_elsewhere = other_folders
                    .iter()
                    .any(|other| other.starts_with(&prefix) && (key == *other || key.starts_with(&format!("{other}/"))));
                key.starts_with(&prefix) && !belongs_elsewhere && seen.insert(key)
            })
            .collect())
    }

    /// `start_epoch` is the cancel epoch observed when the scan was requested.
    fn scan_folder_since(
        &self,
        folder_id: &str,
        folder_path: &Path,
        start_epoch: u64,
        scene_folder: bool,
    ) -> Result<FolderScanResult, String> {
        let roots = self.authorized_roots_snapshot();
        let clean_folder = crate::image_file_ops::assert_within_authorized_roots_allow_long(
            folder_path,
            &roots,
        )?;
        let skipped = |scanned_files: usize| FolderScanResult {
            folder_id: folder_id.to_string(),
            scanned_files,
            added: 0,
            updated: 0,
            relinked: 0,
            marked_missing: 0,
            pending_meta_count: 0,
            skipped_locked: true,
        };
        let _lock_guard = match self.folder_locks.lock_guard(&[folder_id.to_string()]) {
            Ok(g) => g,
            Err(_) => return Ok(skipped(0)),
        };

        // Reject symlinks/junctions and inaccessible directories cleanly without wiping index rows.
        // Its parent was just read, so a Scene folder that is gone was deleted and its images are missing.
        let deleted_scene = scene_folder && !clean_folder.exists();
        if !deleted_scene {
            let dir_meta = fs::symlink_metadata(&clean_folder)
                .map_err(|e| format!("Folder is inaccessible ({}): {e}", clean_folder.display()))?;
            if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
                return Err("Target path is not a regular accessible directory.".to_string());
            }
        }

        let folder_path_key = normalize_path_key(&clean_folder.to_string_lossy());
        let listing = if deleted_scene {
            None
        } else {
            Some(fs::read_dir(&clean_folder)
                .map_err(|e| format!("Failed to read directory ({}): {e}", clean_folder.display()))?)
        };

        struct DiskEntry {
            file_name: String,
            file_path: String,
            path_key: String,
            file_size: i64,
            mtime_ms: i64,
            birthtime_ms: i64,
            sidecar_path: Option<String>,
            is_cloud_placeholder: bool,
        }

        struct ExistingRow {
            id: String,
            file_size: i64,
            mtime_ms: i64,
            content_sha256: Option<String>,
            meta_status: String,
        }

        // A listing that fails part-way must not be read as "these files were deleted".
        let mut disk_entries: HashMap<String, DiskEntry> = HashMap::new();
        let mut unreadable_keys: HashSet<String> = HashSet::new();
        for entry_res in listing.into_iter().flatten() {
            let entry = entry_res.map_err(|e| {
                format!("Directory listing was interrupted ({}): {e}", clean_folder.display())
            })?;
            let file_name_os = entry.file_name();
            let Some(file_name) = file_name_os.to_str() else {
                continue;
            };
            if !is_supported_image_file_name(file_name) {
                continue;
            }
            let path = entry.path();
            let file_path = strip_verbatim_path(path.clone()).to_string_lossy().to_string();
            let path_key = normalize_path_key(&file_path);
            let Ok(sym_meta) = fs::symlink_metadata(&path) else {
                unreadable_keys.insert(path_key);
                continue;
            };
            if sym_meta.file_type().is_symlink() || !sym_meta.is_file() {
                continue;
            }
            let file_size = sym_meta.len() as i64;
            let mtime_ms = sym_meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let birthtime_ms = sym_meta
                .created()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(mtime_ms);
            let sidecar_path = sidecar_path_for(&path)
                .map(|p| strip_verbatim_path(p).to_string_lossy().to_string());
            disk_entries.insert(
                path_key.clone(),
                DiskEntry {
                    file_name: file_name.to_string(),
                    file_path,
                    path_key,
                    file_size,
                    mtime_ms,
                    birthtime_ms,
                    sidecar_path,
                    is_cloud_placeholder: is_windows_cloud_placeholder(&sym_meta),
                },
            );
        }
        let is_vanished =
            |path_key: &str| !disk_entries.contains_key(path_key) && !unreadable_keys.contains(path_key);

        // Short lock #1: journal gate plus a snapshot of this folder's rows and relink candidates.
        let (existing, missing_by_size) = {
            let conn = self.conn.lock().unwrap();
            if folder_has_incomplete_journal(&conn, folder_id)? {
                return Ok(skipped(disk_entries.len()));
            }

            // Rows whose actual parent directory differs (e.g. legacy migrated artifacts in another dir) are not wiped.
            let mut existing: HashMap<String, ExistingRow> = HashMap::new();
            {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, path_key, file_size, mtime_ms, content_sha256, meta_status
                         FROM images WHERE folder_id = ?1 AND state = 'active'",
                    )
                    .map_err(|e| format!("Failed to prepare existing scan query: {e}"))?;
                let rows = stmt
                    .query_map(params![folder_id], |r| {
                        Ok((
                            r.get::<_, String>(1)?,
                            ExistingRow {
                                id: r.get(0)?,
                                file_size: r.get(2)?,
                                mtime_ms: r.get(3)?,
                                content_sha256: r.get(4)?,
                                meta_status: r.get(5)?,
                            },
                        ))
                    })
                    .map_err(|e| format!("Failed to query existing rows: {e}"))?;
                for (path_key, row) in rows.flatten() {
                    if parent_path_key(&path_key) == folder_path_key {
                        existing.insert(path_key, row);
                    }
                }
            }

            // Rows this scan is about to mark missing come first, so an in-folder rename relinks in one pass.
            let mut missing_by_size: HashMap<i64, Vec<(String, Option<String>)>> = HashMap::new();
            let mut vanished: Vec<(&String, &ExistingRow)> = existing
                .iter()
                .filter(|(key, row)| is_vanished(key) && row.content_sha256.is_some())
                .collect();
            vanished.sort_by(|a, b| a.0.cmp(b.0));
            for (_, row) in vanished {
                missing_by_size
                    .entry(row.file_size)
                    .or_default()
                    .push((row.id.clone(), row.content_sha256.clone()));
            }
            {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, file_size, content_sha256 FROM images
                         WHERE state = 'missing' AND content_sha256 IS NOT NULL
                         ORDER BY missing_since DESC, id ASC",
                    )
                    .map_err(|e| format!("Failed to query missing relink candidates: {e}"))?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, Option<String>>(2)?,
                        ))
                    })
                    .map_err(|e| format!("Failed to iterate missing candidates: {e}"))?;
                for (id, size, sha) in rows.flatten() {
                    missing_by_size.entry(size).or_default().push((id, sha));
                }
            }
            (existing, missing_by_size)
        };

        // Off-lock hashing, only where a relink is possible and the bytes are already local.
        let mut hash_targets: Vec<&DiskEntry> = disk_entries
            .values()
            .filter(|e| {
                !existing.contains_key(&e.path_key)
                    && !e.is_cloud_placeholder
                    && missing_by_size.contains_key(&e.file_size)
            })
            .collect();
        hash_targets.sort_by(|a, b| a.path_key.cmp(&b.path_key));
        let mut computed_sha: HashMap<String, String> = HashMap::new();
        // A relink candidate left unhashed by cancellation is not inserted as a new row (that would
        // strand the missing row's annotations); the next scan picks it up.
        let mut deferred_keys: HashSet<String> = HashSet::new();
        for entry in hash_targets {
            if self.bg_cancel_epoch.load(Ordering::SeqCst) != start_epoch {
                deferred_keys.insert(entry.path_key.clone());
                continue;
            }
            if let Ok(bytes) = fs::read(&entry.file_path) {
                computed_sha.insert(entry.path_key.clone(), crate::image_thumbs::sha256_hex(&bytes));
            }
        }

        // Short lock #2: the write transaction. No file content is read while it is held.
        let now = now_epoch_ms();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start scan transaction: {e}"))?;

        let mut added = 0usize;
        let mut updated = 0usize;
        let mut relinked = 0usize;
        let mut marked_missing = 0usize;

        // 1. Mark disappeared active rows as `missing` (soft delete to preserve annotations for relink).
        for (path_key, row) in &existing {
            if is_vanished(path_key) {
                marked_missing += tx
                    .execute(
                        "UPDATE images SET state = 'missing', missing_since = ?1 WHERE id = ?2 AND state = 'active'",
                        params![now, row.id],
                    )
                    .map_err(|e| format!("Failed to mark missing: {e}"))?;
            }
        }

        // 2. Insert new or update modified files.
        let mut ordered_entries: Vec<&DiskEntry> = disk_entries.values().collect();
        ordered_entries.sort_by(|a, b| a.path_key.cmp(&b.path_key));
        let mut relinked_ids: HashSet<String> = HashSet::new();
        for entry in ordered_entries {
            let pending_status = if entry.is_cloud_placeholder {
                "cloud_placeholder"
            } else {
                "pending"
            };
            if let Some(row) = existing.get(&entry.path_key) {
                if row.file_size != entry.file_size || row.mtime_ms != entry.mtime_ms {
                    // Invalidate cached thumb_key/content_sha256 so modified images re-generate fresh thumbnails.
                    tx.execute(
                        "UPDATE images
                         SET file_size = ?1, mtime_ms = ?2, meta_status = ?3,
                             content_sha256 = NULL, thumb_key = NULL, thumb_ext = NULL,
                             sidecar_path = ?4, thumb_rev = thumb_rev + 1
                         WHERE id = ?5",
                        params![entry.file_size, entry.mtime_ms, pending_status, entry.sidecar_path, row.id],
                    )
                    .map_err(|e| format!("Failed to update modified row: {e}"))?;
                    updated += 1;
                } else if row.meta_status == "cloud_placeholder" && !entry.is_cloud_placeholder {
                    // Hydrated locally since the last scan, so Pass 1 may read it now.
                    tx.execute(
                        "UPDATE images SET meta_status = 'pending' WHERE id = ?1",
                        params![row.id],
                    )
                    .map_err(|e| format!("Failed to requeue hydrated row: {e}"))?;
                    updated += 1;
                }
                continue;
            }
            if deferred_keys.contains(&entry.path_key) {
                continue;
            }

            // Another active row may already own this exact path_key (e.g. indexed under another folder id).
            let existing_other: Option<String> = tx
                .query_row(
                    "SELECT id FROM images WHERE path_key = ?1 AND state = 'active' LIMIT 1",
                    params![entry.path_key],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("Failed to look up active path owner: {e}"))?;
            if let Some(other_id) = existing_other {
                tx.execute(
                    "UPDATE images SET folder_id = ?1, file_size = ?2, mtime_ms = ?3, sidecar_path = COALESCE(?4, sidecar_path) WHERE id = ?5",
                    params![folder_id, entry.file_size, entry.mtime_ms, entry.sidecar_path, other_id],
                )
                .map_err(|e| format!("Failed to adopt existing path_key row: {e}"))?;
                continue;
            }

            // Relink a `missing` row with the same size + SHA-256 (explorer move/rename!).
            let name_norm = normalize_file_name_for_sort(&entry.file_name);
            let computed = computed_sha.get(&entry.path_key);
            let mut relinked_id: Option<String> = None;
            if let (Some(sha), Some(candidates)) = (computed, missing_by_size.get(&entry.file_size)) {
                for (cand_id, cand_sha) in candidates {
                    if cand_sha.as_deref() != Some(sha.as_str()) || relinked_ids.contains(cand_id) {
                        continue;
                    }
                    let changed = tx
                        .execute(
                            "UPDATE images
                             SET folder_id = ?1, file_name = ?2, file_name_norm = ?3,
                                 file_path = ?4, path_key = ?5, mtime_ms = ?6,
                                 state = 'active', missing_since = NULL, sidecar_path = ?7
                             WHERE id = ?8 AND state = 'missing'",
                            params![
                                folder_id,
                                entry.file_name,
                                name_norm,
                                entry.file_path,
                                entry.path_key,
                                entry.mtime_ms,
                                entry.sidecar_path,
                                cand_id,
                            ],
                        )
                        .map_err(|e| format!("Failed to relink missing image: {e}"))?;
                    if changed == 1 {
                        relinked_id = Some(cand_id.clone());
                        break;
                    }
                }
            }
            if let Some(old_id) = relinked_id {
                sync_fts_from_db(&tx, &old_id)?;
                relinked_ids.insert(old_id);
                relinked += 1;
                continue;
            }

            // New file: assign stable deterministic ID; Pass 1/Pass 2 fill metadata later.
            let new_id = format!("img-{}-{}", now, &crate::image_thumbs::sha256_hex(entry.path_key.as_bytes())[..16]);
            let thumb_key = computed.map(|s| s[..32].to_string());
            tx.execute(
                "INSERT INTO images (
                    id, folder_id, primary_scene_id, file_name, file_name_norm, file_path, path_key,
                    file_size, mtime_ms, created_at, width, height, format, content_sha256,
                    seed, model, source, production_run_id, production_job_key,
                    excluded, seen, favorite, state, trashed_at, missing_since, original_file_path,
                    meta_status, meta_updated_at, thumb_key, thumb_ext, thumb_rev,
                    sidecar_path, artifact_id, source_job_id
                ) VALUES (
                    ?1, ?2, NULL, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9, 0, 0, ?10, ?11,
                    NULL, '', 'external', NULL, NULL,
                    0, 1, 0, 'active', NULL, NULL, NULL,
                    ?14, 0, ?12, NULL, 1,
                    ?13, NULL, NULL
                )",
                params![
                    new_id,
                    folder_id,
                    entry.file_name,
                    name_norm,
                    entry.file_path,
                    entry.path_key,
                    entry.file_size,
                    entry.mtime_ms,
                    entry.birthtime_ms,
                    scan_format_for_file_name(&entry.file_name),
                    computed,
                    thumb_key,
                    entry.sidecar_path,
                    pending_status,
                ],
            )
            .map_err(|e| format!("Failed to insert scanned image: {e}"))?;
            tx.execute(
                "INSERT OR IGNORE INTO image_details (image_id, prompt, negative_prompt, parsed_params_json, raw_format)
                 VALUES (?1, '', '', NULL, NULL)",
                params![new_id],
            )
            .map_err(|e| format!("Failed to insert empty details: {e}"))?;
            sync_fts_row(&tx, &new_id, "", "", &entry.file_name, "")?;
            added += 1;
        }

        let pending_meta_count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM images WHERE folder_id = ?1 AND state = 'active' AND meta_status = 'pending'",
                params![folder_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let total_count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM images WHERE folder_id = ?1 AND state = 'active'",
                params![folder_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let unseen_count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM images WHERE folder_id = ?1 AND state = 'active' AND seen = 0",
                params![folder_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        tx.execute(
            "INSERT INTO folder_scan_state (folder_id, folder_path, last_scanned_at, total_count, pending_meta_count, unseen_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(folder_id) DO UPDATE SET
                folder_path = CASE WHEN ?7 THEN folder_scan_state.folder_path ELSE excluded.folder_path END,
                last_scanned_at = excluded.last_scanned_at,
                total_count = excluded.total_count,
                pending_meta_count = excluded.pending_meta_count,
                unseen_count = excluded.unseen_count",
            params![
                folder_id,
                folder_path.to_string_lossy().to_string(),
                now,
                total_count,
                pending_meta_count,
                unseen_count,
                scene_folder,
            ],
        )
        .map_err(|e| format!("Failed to update folder_scan_state: {e}"))?;

        tx.commit().map_err(|e| format!("Failed to commit scan: {e}"))?;

        Ok(FolderScanResult {
            folder_id: folder_id.to_string(),
            scanned_files: disk_entries.len(),
            added,
            updated,
            relinked,
            marked_missing,
            pending_meta_count,
            skipped_locked: false,
        })
    }

    /// Pass 1 fast container metadata extraction batch for `pending` rows in a folder.
    /// Does NOT decode pixels; PNGs without container text chunks are marked `pending_stealth`
    /// so Pass 2 shares the thumbnail decode buffer. The same read records the content hash so a
    /// moved file can be relinked before any thumbnail exists. Cloud placeholders are never read.
    pub fn process_pending_metadata_pass1(
        &self,
        folder_id: Option<&str>,
        batch_limit: usize,
    ) -> Result<(usize, i64), String> {
        self.process_pending_metadata_pass1_since(
            folder_id,
            batch_limit,
            self.bg_cancel_epoch.load(Ordering::SeqCst),
        )
    }

    /// `start_epoch` is the cancel epoch observed when the batch was requested.
    fn process_pending_metadata_pass1_since(
        &self,
        folder_id: Option<&str>,
        batch_limit: usize,
        start_epoch: u64,
    ) -> Result<(usize, i64), String> {
        let batch_limit = batch_limit.clamp(1, 200);
        let candidates: Vec<(String, String, Option<String>, String)> = {
            let conn = self.conn.lock().unwrap();
            let mut list = Vec::new();
            if let Some(fid) = folder_id {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, file_path, sidecar_path, file_name FROM images
                         WHERE folder_id = ?1 AND state = 'active' AND meta_status = 'pending'
                         ORDER BY created_at DESC LIMIT ?2",
                    )
                    .map_err(|e| format!("Prepare pass1 query failed: {e}"))?;
                let rows = stmt
                    .query_map(params![fid, batch_limit as i64], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })
                    .map_err(|e| format!("Run pass1 query failed: {e}"))?;
                for r in rows.flatten() {
                    list.push(r);
                }
            } else {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, file_path, sidecar_path, file_name FROM images
                         WHERE state = 'active' AND meta_status = 'pending'
                         ORDER BY created_at DESC LIMIT ?1",
                    )
                    .map_err(|e| format!("Prepare global pass1 query failed: {e}"))?;
                let rows = stmt
                    .query_map(params![batch_limit as i64], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })
                    .map_err(|e| format!("Run global pass1 query failed: {e}"))?;
                for r in rows.flatten() {
                    list.push(r);
                }
            }
            list
        };

        if candidates.is_empty() {
            return Ok((0, 0));
        }

        enum Pass1Outcome {
            Parsed(ParsedImageMeta, String),
            CloudPlaceholder,
            Unreadable,
            SkippedCancelled,
        }

        // Read, parse container headers and hash off-lock in parallel (skipping pixel decode).
        let cancel_epoch = &self.bg_cancel_epoch;
        let outcomes: Vec<(String, String, Pass1Outcome)> = candidates
            .par_iter()
            .map(|(id, file_path, sidecar, file_name)| {
                let outcome = if cancel_epoch.load(Ordering::SeqCst) != start_epoch {
                    Pass1Outcome::SkippedCancelled
                } else if fs::symlink_metadata(file_path)
                    .map(|meta| is_windows_cloud_placeholder(&meta))
                    .unwrap_or(false)
                {
                    Pass1Outcome::CloudPlaceholder
                } else {
                    match fs::read(file_path) {
                        Ok(bytes) => {
                            let sc = sidecar.as_deref().map(Path::new);
                            Pass1Outcome::Parsed(
                                parse_container_metadata(&bytes, sc),
                                crate::image_thumbs::sha256_hex(&bytes),
                            )
                        }
                        Err(_) => Pass1Outcome::Unreadable,
                    }
                };
                (id.clone(), file_name.clone(), outcome)
            })
            .collect();

        let now = now_epoch_ms();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Start pass1 commit tx failed: {e}"))?;

        let mut processed = 0usize;
        for (id, file_name, outcome) in outcomes {
            match outcome {
                // Left `pending` for the next batch.
                Pass1Outcome::SkippedCancelled => continue,
                Pass1Outcome::CloudPlaceholder => {
                    tx.execute(
                        "UPDATE images SET meta_status = 'cloud_placeholder', meta_updated_at = ?1 WHERE id = ?2",
                        params![now, id],
                    )
                    .map_err(|e| format!("Mark pass1 cloud placeholder failed: {e}"))?;
                }
                Pass1Outcome::Parsed(meta, sha) => {
                    let status = if meta.parsed {
                        "parsed"
                    } else if meta.format == "png" {
                        "pending_stealth"
                    } else if meta.format == "unknown" {
                        "error"
                    } else {
                        "none"
                    };
                    tx.execute(
                        "UPDATE images
                         SET width = COALESCE(?1, width),
                             height = COALESCE(?2, height),
                             format = CASE WHEN ?3 != 'unknown' THEN ?3 ELSE format END,
                             seed = COALESCE(?4, seed),
                             model = CASE WHEN ?5 != '' THEN ?5 ELSE model END,
                             meta_status = ?6,
                             meta_updated_at = ?7,
                             thumb_key = COALESCE(thumb_key, CASE WHEN content_sha256 IS NULL OR content_sha256 = ?9 THEN ?10 END),
                             content_sha256 = COALESCE(content_sha256, ?9)
                         WHERE id = ?8",
                        params![
                            meta.width.map(|v| v as i64),
                            meta.height.map(|v| v as i64),
                            meta.format,
                            meta.seed,
                            meta.model,
                            status,
                            now,
                            id,
                            sha,
                            &sha[..32],
                        ],
                    )
                    .map_err(|e| format!("Update pass1 image failed: {e}"))?;

                    tx.execute(
                        "INSERT INTO image_details (image_id, prompt, negative_prompt, parsed_params_json, raw_format)
                         VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(image_id) DO UPDATE SET
                            prompt = CASE WHEN excluded.prompt != '' THEN excluded.prompt ELSE image_details.prompt END,
                            negative_prompt = CASE WHEN excluded.negative_prompt != '' THEN excluded.negative_prompt ELSE image_details.negative_prompt END,
                            parsed_params_json = COALESCE(excluded.parsed_params_json, image_details.parsed_params_json),
                            raw_format = COALESCE(excluded.raw_format, image_details.raw_format)",
                        params![
                            id,
                            meta.prompt,
                            meta.negative_prompt,
                            meta.parsed_params_json,
                            meta.raw_format,
                        ],
                    )
                    .map_err(|e| format!("Update pass1 details failed: {e}"))?;

                    let (final_prompt, final_neg, final_model): (String, String, String) = tx
                        .query_row(
                            "SELECT d.prompt, d.negative_prompt, i.model
                             FROM image_details d JOIN images i ON i.id = d.image_id
                             WHERE i.id = ?1",
                            params![id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .unwrap_or_else(|_| (meta.prompt.clone(), meta.negative_prompt.clone(), meta.model.clone()));
                    sync_fts_row(&tx, &id, &final_prompt, &final_neg, &file_name, &final_model)?;
                }
                Pass1Outcome::Unreadable => {
                    tx.execute(
                        "UPDATE images SET meta_status = 'error', meta_updated_at = ?1 WHERE id = ?2",
                        params![now, id],
                    )
                    .map_err(|e| format!("Mark pass1 error failed: {e}"))?;
                }
            }
            processed += 1;
        }

        let remaining: i64 = if let Some(fid) = folder_id {
            tx.query_row(
                "SELECT COUNT(*) FROM images WHERE folder_id = ?1 AND state = 'active' AND meta_status = 'pending'",
                params![fid],
                |r| r.get(0),
            )
            .unwrap_or(0)
        } else {
            tx.query_row(
                "SELECT COUNT(*) FROM images WHERE state = 'active' AND meta_status = 'pending'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0)
        };

        tx.commit().map_err(|e| format!("Commit pass1 failed: {e}"))?;
        Ok((processed, remaining))
    }

    /// Generates thumbnails for a batch of image IDs at requested tier (`480` or `960`),
    /// respecting priority (`0` = P0 preemptible, `1` = P1 prefetch, `2` = P2 background with 90% cache cap).
    pub fn ensure_thumbnails_batch(
        &self,
        image_ids: &[String],
        tier: u32,
        priority: u8,
    ) -> Result<ThumbBatchResult, String> {
        let safe_tier = if tier >= THUMB_TIER_LG {
            THUMB_TIER_LG
        } else {
            THUMB_TIER_SM
        };
        let cap = self.cache_cap_bytes.load(Ordering::Relaxed);
        if priority >= 2 {
            let current_bytes: u64 = {
                let conn = self.conn.lock().unwrap();
                conn.query_row("SELECT COALESCE(SUM(byte_size), 0) FROM thumb_cache", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0)
                .max(0) as u64
            };
            if current_bytes >= (cap * 9 / 10) {
                return Ok(ThumbBatchResult {
                    generated: 0,
                    cached: 0,
                    failed: 0,
                    paused_by_cap: true,
                    items: Vec::new(),
                });
            }
        }

        let epoch_at_start = if priority == 0 {
            self.bump_p0_epoch()
        } else {
            self.p0_epoch.load(Ordering::SeqCst)
        };

        // Load file paths, thumb_rev & stealth requirement.
        let targets: Vec<(String, String, String, String, Option<String>, Option<String>, i64)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn
                .prepare(
                    "SELECT id, file_path, file_name, meta_status, thumb_key, thumb_ext, thumb_rev
                     FROM images WHERE id = ?1 AND state = 'active'",
                )
                .map_err(|e| format!("Prepare thumb target query failed: {e}"))?;
            let mut list = Vec::with_capacity(image_ids.len());
            for id in image_ids {
                if let Ok(Some(row)) = stmt
                    .query_row(params![id], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, Option<String>>(4)?,
                            r.get::<_, Option<String>>(5)?,
                            r.get::<_, i64>(6)?,
                        ))
                    })
                    .optional()
                {
                    list.push(row);
                }
            }
            list
        };

        let pool = if priority >= 2 { &self.p2_pool } else { &self.p0_pool };
        let thumbs = Arc::clone(&self.thumbs);
        let p0_epoch_ref = &self.p0_epoch;

        enum WorkOutcome {
            Cached(ThumbReadyItem),
            Generated {
                image_id: String,
                file_name: String,
                thumb: crate::image_thumbs::GeneratedThumb,
                need_stealth: bool,
            },
            SkippedPreempted,
            /// Already known to be cloud-only; reading it would start a download.
            SkippedCloudPlaceholder,
            /// Found to be cloud-only just now; recorded so later batches skip it up front.
            CloudPlaceholderDetected(String),
            Failed,
        }

        let outcomes: Vec<WorkOutcome> = pool.install(|| {
            targets
                .par_iter()
                .map(|(id, file_path, file_name, meta_status, existing_key, existing_ext, thumb_rev)| {
                    if priority >= 2 {
                        lower_current_thread_priority();
                    }
                    // Preempt if a newer P0 page navigation occurred.
                    if p0_epoch_ref.load(Ordering::SeqCst) != epoch_at_start {
                        return WorkOutcome::SkippedPreempted;
                    }
                    let need_stealth = meta_status == "pending_stealth";
                    if !need_stealth {
                        if let (Some(k), Some(ext)) = (existing_key, existing_ext) {
                            let p = thumbs.thumb_path(k, safe_tier, ext);
                            if is_non_empty_file(&p) {
                                return WorkOutcome::Cached(ThumbReadyItem {
                                    image_id: id.clone(),
                                    thumb_key: k.clone(),
                                    thumb_path: p.to_string_lossy().to_string(),
                                    thumb_rev: *thumb_rev,
                                    meta_updated: false,
                                });
                            }
                        }
                    }

                    if meta_status == "cloud_placeholder" {
                        return WorkOutcome::SkippedCloudPlaceholder;
                    }
                    if fs::symlink_metadata(file_path).is_ok_and(|meta| is_windows_cloud_placeholder(&meta)) {
                        return WorkOutcome::CloudPlaceholderDetected(id.clone());
                    }

                    match thumbs.ensure_thumbnail_from_file(Path::new(file_path), safe_tier, need_stealth) {
                        Ok(gen) => WorkOutcome::Generated {
                            image_id: id.clone(),
                            file_name: file_name.clone(),
                            thumb: gen,
                            need_stealth,
                        },
                        Err(_) => WorkOutcome::Failed,
                    }
                })
                .collect()
        });

        let now = now_epoch_ms();
        let mut generated = 0usize;
        let mut cached = 0usize;
        let mut failed = 0usize;
        let mut ready_items = Vec::new();

        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Start thumb batch commit failed: {e}"))?;

        for outcome in outcomes {
            match outcome {
                WorkOutcome::Cached(item) => {
                    self.thumbs.record_access(&item.thumb_key, now);
                    cached += 1;
                    ready_items.push(item);
                }
                WorkOutcome::Generated {
                    image_id,
                    file_name,
                    thumb,
                    need_stealth,
                } => {
                    let mut meta_updated = false;
                    if need_stealth {
                        if let Some(meta) = thumb.stealth_meta {
                            tx.execute(
                                "UPDATE images
                                 SET seed = COALESCE(?1, seed),
                                     model = CASE WHEN ?2 != '' THEN ?2 ELSE model END,
                                     meta_status = 'parsed',
                                     meta_updated_at = ?3
                                 WHERE id = ?4",
                                params![meta.seed, meta.model, now, image_id],
                            )
                            .map_err(|e| format!("Update stealth meta failed: {e}"))?;
                            tx.execute(
                                "INSERT INTO image_details (image_id, prompt, negative_prompt, parsed_params_json, raw_format)
                                 VALUES (?1, ?2, ?3, ?4, ?5)
                                 ON CONFLICT(image_id) DO UPDATE SET
                                    prompt = excluded.prompt,
                                    negative_prompt = excluded.negative_prompt,
                                    parsed_params_json = excluded.parsed_params_json,
                                    raw_format = excluded.raw_format",
                                params![
                                    image_id,
                                    meta.prompt,
                                    meta.negative_prompt,
                                    meta.parsed_params_json,
                                    meta.raw_format,
                                ],
                            )
                            .map_err(|e| format!("Update stealth detail failed: {e}"))?;
                            sync_fts_row(
                                &tx,
                                &image_id,
                                &meta.prompt,
                                &meta.negative_prompt,
                                &file_name,
                                &meta.model,
                            )?;
                            meta_updated = true;
                        } else {
                            tx.execute(
                                "UPDATE images SET meta_status = 'none', meta_updated_at = ?1 WHERE id = ?2",
                                params![now, image_id],
                            )
                            .map_err(|e| format!("Mark stealth none failed: {e}"))?;
                        }
                    }

                    tx.execute(
                        "UPDATE images
                         SET content_sha256 = ?1, thumb_key = ?2, thumb_ext = ?3, thumb_rev = thumb_rev + 1
                         WHERE id = ?4",
                        params![thumb.content_sha256, thumb.thumb_key, thumb.ext, image_id],
                    )
                    .map_err(|e| format!("Update image thumb columns failed: {e}"))?;

                    record_thumb_cache_row(
                        &tx,
                        &thumb.thumb_key,
                        thumb.tier,
                        &thumb.ext,
                        thumb.byte_size as i64,
                        thumb.width as i64,
                        thumb.height as i64,
                        now,
                    )?;

                    let rev: i64 = tx
                        .query_row("SELECT thumb_rev FROM images WHERE id = ?1", params![image_id], |r| r.get(0))
                        .unwrap_or(1);

                    generated += 1;
                    ready_items.push(ThumbReadyItem {
                        image_id,
                        thumb_key: thumb.thumb_key,
                        thumb_path: thumb.path.to_string_lossy().to_string(),
                        thumb_rev: rev,
                        meta_updated,
                    });
                }
                WorkOutcome::SkippedPreempted | WorkOutcome::SkippedCloudPlaceholder => {}
                WorkOutcome::CloudPlaceholderDetected(image_id) => {
                    tx.execute(
                        "UPDATE images SET meta_status = 'cloud_placeholder' WHERE id = ?1",
                        params![image_id],
                    )
                    .map_err(|e| format!("Mark cloud placeholder failed: {e}"))?;
                }
                WorkOutcome::Failed => {
                    failed += 1;
                }
            }
        }

        tx.commit()
            .map_err(|e| format!("Commit thumb batch failed: {e}"))?;

        Ok(ThumbBatchResult {
            generated,
            cached,
            failed,
            paused_by_cap: false,
            items: ready_items,
        })
    }

    pub fn query_page(&self, q: &ImagePageQuery) -> Result<ImagePageResult, String> {
        let conn = self.conn.lock().unwrap();
        let page_size = q.page_size.clamp(1, 200);
        let page = q.page.max(1);
        let tier = q.thumb_tier.unwrap_or(THUMB_TIER_SM);

        let current_watermark: i64 = q.snapshot_watermark.unwrap_or_else(|| {
            conn.query_row("SELECT COALESCE(MAX(meta_updated_at), 0) FROM images", [], |r| r.get(0))
                .unwrap_or(0)
        });

        let (where_sql, bind_values) = build_filter_where(q, current_watermark);
        let order_sql = build_order_by(&q.sort_by, current_watermark);

        let count_sql = format!("SELECT COUNT(*) FROM images i {where_sql}");
        let total_count: i64 = conn
            .query_row(&count_sql, rusqlite::params_from_iter(bind_values.iter()), |r| {
                r.get(0)
            })
            .map_err(|e| format!("Count query failed: {e}"))?;

        let pending_sql: i64 = {
            let mut clauses = vec![
                "i.state = 'active'".to_string(),
                "i.meta_status = 'pending'".to_string(),
            ];
            let mut binds: Vec<rusqlite::types::Value> = Vec::new();
            push_folder_scope(q, &mut clauses, &mut binds);
            conn.query_row(
                &format!("SELECT COUNT(*) FROM images i WHERE {}", clauses.join(" AND ")),
                rusqlite::params_from_iter(binds.iter()),
                |r| r.get(0),
            )
            .unwrap_or(0)
        };

        let total_pages = ((total_count as usize).max(1) + page_size - 1) / page_size;
        let clamped_page = page.min(total_pages);
        let offset = ((clamped_page - 1) * page_size) as i64;

        let select_sql = format!(
            "SELECT i.id, i.folder_id, i.primary_scene_id, i.file_name, i.file_path, i.file_size,
                    i.mtime_ms, i.created_at, i.width, i.height, i.format, i.content_sha256,
                    i.seed, i.model, i.source, i.production_run_id, i.production_job_key,
                    i.excluded, i.seen, i.favorite, i.state, i.meta_status,
                    i.thumb_key, i.thumb_ext, i.thumb_rev, i.sidecar_path, i.artifact_id, i.source_job_id
             FROM images i
             {where_sql}
             ORDER BY {order_sql}
             LIMIT {page_size} OFFSET {offset}"
        );

        let mut stmt = conn
            .prepare(&select_sql)
            .map_err(|e| format!("Prepare page query failed: {e}"))?;
        let items: Vec<ImageIndexItem> = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), |r| {
                map_image_row(r, &self.thumbs, tier)
            })
            .map_err(|e| format!("Execute page query failed: {e}"))?
            .flatten()
            .collect();

        // Debounced in-memory LRU touch (no synchronous SQLite write!).
        let now = now_epoch_ms();
        for item in &items {
            if let Some(ref key) = item.thumb_key {
                self.thumbs.record_access(key, now);
            }
        }

        Ok(ImagePageResult {
            items,
            total_count,
            page: clamped_page,
            page_size,
            total_pages,
            pending_meta_count: pending_sql,
            snapshot_watermark: current_watermark,
        })
    }

    /// Computes exact 0-based rank of `anchor_image_id` under the exact same filter,
    /// watermark, and deterministic tie-breaker order as `query_page`.
    pub fn get_item_rank(
        &self,
        q: &ImagePageQuery,
        anchor_image_id: &str,
    ) -> Result<Option<usize>, String> {
        let conn = self.conn.lock().unwrap();
        let current_watermark: i64 = q.snapshot_watermark.unwrap_or_else(|| {
            conn.query_row("SELECT COALESCE(MAX(meta_updated_at), 0) FROM images", [], |r| r.get(0))
                .unwrap_or(0)
        });
        let (where_sql, bind_values) = build_filter_where(q, current_watermark);
        let order_sql = build_order_by(&q.sort_by, current_watermark);

        // Window function guarantees 100% identical tie-breaker ordering with query_page!
        let rank_sql = format!(
            "WITH ordered AS (
                SELECT i.id AS img_id, ROW_NUMBER() OVER (ORDER BY {order_sql}) - 1 AS rk
                FROM images i
                {where_sql}
             )
             SELECT rk FROM ordered WHERE img_id = ?{}",
            bind_values.len() + 1
        );
        let mut all_binds = bind_values;
        all_binds.push(rusqlite::types::Value::Text(anchor_image_id.to_string()));

        let rank: Option<i64> = conn
            .query_row(&rank_sql, rusqlite::params_from_iter(all_binds.iter()), |r| r.get(0))
            .optional()
            .map_err(|e| format!("Rank query failed: {e}"))?;
        Ok(rank.and_then(|v| usize::try_from(v).ok()))
    }

    /// Single batched query for MCP `scene.resolve_many` and `workspace.get_snapshot` (zero N+1 IPC).
    /// Only exposes durable `artifact_id` rows (never leaks non-artifact synthetic `img-*` IDs).
    pub fn get_scene_artifact_summaries(
        &self,
        scene_ids: &[String],
    ) -> Result<Vec<SceneArtifactSummary>, String> {
        if scene_ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().unwrap();
        let placeholders: String = (1..=scene_ids.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT l.scene_id, i.artifact_id, i.created_at
             FROM image_scene_links l
             JOIN images i ON i.id = l.image_id
             WHERE l.scene_id IN ({placeholders})
               AND i.state = 'active'
               AND i.artifact_id IS NOT NULL
             ORDER BY l.scene_id ASC, i.created_at DESC, i.artifact_id DESC"
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Prepare MCP summary query failed: {e}"))?;
        let mut grouped: HashMap<String, (HashSet<String>, Vec<(String, i64)>)> = HashMap::new();
        for sid in scene_ids {
            grouped.insert(sid.clone(), (HashSet::new(), Vec::new()));
        }
        let rows = stmt
            .query_map(rusqlite::params_from_iter(scene_ids.iter()), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .map_err(|e| format!("Run MCP summary query failed: {e}"))?;
        for row in rows.flatten() {
            if let Some((seen, list)) = grouped.get_mut(&row.0) {
                if seen.insert(row.1.clone()) {
                    list.push((row.1, row.2));
                }
            }
        }

        let mut out = Vec::with_capacity(scene_ids.len());
        for sid in scene_ids {
            if let Some((_, list)) = grouped.remove(sid) {
                let total = list.len() as i64;
                let mut artifact_ids = Vec::with_capacity(list.len().min(100));
                let mut artifact_timestamps = Vec::with_capacity(list.len().min(100));
                for (aid, ts) in list.into_iter().take(100) {
                    artifact_ids.push(aid);
                    artifact_timestamps.push(ts);
                }
                out.push(SceneArtifactSummary {
                    scene_id: sid.clone(),
                    total_artifact_count: total,
                    artifact_ids,
                    artifact_timestamps,
                });
            }
        }
        Ok(out)
    }

    pub fn update_annotations(
        &self,
        image_ids: &[String],
        seen: Option<bool>,
        excluded: Option<bool>,
        favorite: Option<bool>,
    ) -> Result<usize, String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Start annotations update tx failed: {e}"))?;
        let mut updated = 0usize;
        for id in image_ids {
            if let Some(v) = seen {
                tx.execute("UPDATE images SET seen = ?1 WHERE id = ?2", params![if v { 1 } else { 0 }, id])
                    .map_err(|e| format!("Update seen failed: {e}"))?;
            }
            if let Some(v) = excluded {
                tx.execute("UPDATE images SET excluded = ?1 WHERE id = ?2", params![if v { 1 } else { 0 }, id])
                    .map_err(|e| format!("Update excluded failed: {e}"))?;
            }
            if let Some(v) = favorite {
                tx.execute("UPDATE images SET favorite = ?1 WHERE id = ?2", params![if v { 1 } else { 0 }, id])
                    .map_err(|e| format!("Update favorite failed: {e}"))?;
            }
            updated += 1;
        }
        tx.commit().map_err(|e| format!("Commit annotations failed: {e}"))?;
        Ok(updated)
    }

    /// Flushes debounced LRU touches, removes orphan thumbnail files (`state NOT IN ('active','trashed')`),
    /// and enforces LRU disk cap (evicting down to 80%, protecting active page & last 1 hour).
    pub fn maintain_thumb_cache(&self, protect_keys: &[String]) -> Result<CacheStats, String> {
        let touches = self.thumbs.drain_lru_touches();
        let now = now_epoch_ms();
        let cap = self.cache_cap_bytes.load(Ordering::Relaxed);
        let protect_set: HashSet<&str> = protect_keys.iter().map(String::as_str).collect();

        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Start cache maintenance tx failed: {e}"))?;

        for (key, ts) in touches {
            tx.execute(
                "UPDATE thumb_cache SET last_accessed_at = MAX(last_accessed_at, ?1) WHERE thumb_key = ?2",
                params![ts, key],
            )
            .map_err(|e| format!("Flush LRU touch failed: {e}"))?;
        }

        // 1. Orphan GC: entries whose thumb_key is no longer referenced by any active or trashed image.
        let orphans: Vec<(String, String, u32, String)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT cache_id, thumb_key, tier, ext FROM thumb_cache tc
                     WHERE NOT EXISTS (
                        SELECT 1 FROM images i
                        WHERE i.thumb_key = tc.thumb_key AND i.state IN ('active', 'trashed')
                     )",
                )
                .map_err(|e| format!("Prepare orphan GC query failed: {e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)? as u32,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| format!("Run orphan GC query failed: {e}"))?
                .flatten()
                .collect();
            rows
        };

        let mut orphan_deleted = 0usize;
        for (cache_id, key, tier, ext) in orphans {
            if protect_set.contains(key.as_str()) {
                continue;
            }
            let p = self.thumbs.thumb_path(&key, tier, &ext);
            let _ = fs::remove_file(&p);
            tx.execute("DELETE FROM thumb_cache WHERE cache_id = ?1", params![cache_id])
                .map_err(|e| format!("Delete orphan thumb row failed: {e}"))?;
            orphan_deleted += 1;
        }

        // 2. LRU eviction when total exceeds cap (down to 80% of cap).
        let mut total_bytes: u64 = tx
            .query_row("SELECT COALESCE(SUM(byte_size), 0) FROM thumb_cache", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0)
            .max(0) as u64;

        let mut evicted_count = 0usize;
        if total_bytes > cap {
            let target_bytes = cap * 8 / 10;
            let recent_cutoff = now.saturating_sub(ONE_HOUR_MS);
            let candidates: Vec<(String, String, u32, String, u64)> = {
                let mut stmt = tx
                    .prepare(
                        "SELECT cache_id, thumb_key, tier, ext, byte_size FROM thumb_cache
                         WHERE last_accessed_at < ?1
                         ORDER BY last_accessed_at ASC",
                    )
                    .map_err(|e| format!("Prepare LRU eviction query failed: {e}"))?;
                let rows = stmt
                    .query_map(params![recent_cutoff], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)? as u32,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)?.max(0) as u64,
                        ))
                    })
                    .map_err(|e| format!("Run LRU eviction query failed: {e}"))?
                    .flatten()
                    .collect();
                rows
            };

            for (cache_id, key, tier, ext, bytes) in candidates {
                if total_bytes <= target_bytes {
                    break;
                }
                if protect_set.contains(key.as_str()) {
                    continue;
                }
                let p = self.thumbs.thumb_path(&key, tier, &ext);
                let _ = fs::remove_file(&p);
                tx.execute("DELETE FROM thumb_cache WHERE cache_id = ?1", params![cache_id])
                    .map_err(|e| format!("Delete evicted thumb row failed: {e}"))?;
                total_bytes = total_bytes.saturating_sub(bytes);
                evicted_count += 1;
            }
        }

        // 3. Purge expired `missing` rows and expired `trashed` rows older than 30 days.
        let expiry_cutoff = now.saturating_sub(THIRTY_DAYS_MS);
        let expired_trash: Vec<(String, String, Option<String>)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, file_path, sidecar_path FROM images
                     WHERE state = 'trashed' AND trashed_at IS NOT NULL AND trashed_at < ?1",
                )
                .map_err(|e| format!("Query expired trashed images failed: {e}"))?;
            let list = stmt
                .query_map(params![expiry_cutoff], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))
                })
                .map_err(|e| format!("Iterate expired trashed images failed: {e}"))?
                .flatten()
                .collect();
            list
        };
        for (tid, tpath, tsc) in &expired_trash {
            let _ = fs::remove_file(tpath);
            if let Some(sc) = tsc {
                let _ = fs::remove_file(sc);
            }
            if let Some(parent) = Path::new(tpath).parent() {
                let _ = fs::remove_dir(parent);
            }
            let _ = tx.execute(
                "DELETE FROM image_fts WHERE rowid IN (SELECT rowid FROM images WHERE id = ?1)",
                params![tid],
            );
            let _ = tx.execute("DELETE FROM images WHERE id = ?1", params![tid]);
        }

        let _ = tx.execute(
            "DELETE FROM image_fts WHERE rowid IN (
                SELECT rowid FROM images WHERE state = 'missing' AND missing_since IS NOT NULL AND missing_since < ?1
             )",
            params![expiry_cutoff],
        );
        let _ = tx.execute(
            "DELETE FROM images WHERE state = 'missing' AND missing_since IS NOT NULL AND missing_since < ?1",
            params![expiry_cutoff],
        );

        let item_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM thumb_cache", [], |r| r.get(0))
            .unwrap_or(0);

        // Collect tracked cache filenames before committing so we can sweep orphan disk files / stale .tmp.* files.
        let tracked_paths: HashSet<String> = {
            let mut stmt = tx
                .prepare("SELECT thumb_key, tier, ext FROM thumb_cache")
                .map_err(|e| format!("Query tracked thumbs failed: {e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u32, r.get::<_, String>(2)?))
                })
                .map_err(|e| format!("Iterate tracked thumbs failed: {e}"))?;
            rows.flatten()
                .map(|(k, tier, ext)| normalize_path_key(&self.thumbs.thumb_path(&k, tier, &ext).to_string_lossy()))
                .collect()
        };

        tx.commit().map_err(|e| format!("Commit cache maintenance failed: {e}"))?;

        // Sweep unreferenced files and stale `.tmp.*` files (> 5 min old) inside `thumbs/` shard dirs.
        let stale_tmp_cutoff = std::time::Duration::from_secs(300);
        if let Ok(shards) = fs::read_dir(self.thumbs.cache_dir()) {
            for shard in shards.flatten() {
                let sp = shard.path();
                if !sp.is_dir() {
                    continue;
                }
                if let Ok(entries) = fs::read_dir(&sp) {
                    for entry in entries.flatten() {
                        let ep = entry.path();
                        let Ok(meta) = fs::symlink_metadata(&ep) else { continue };
                        if !meta.is_file() {
                            continue;
                        }
                        let name = entry.file_name().to_string_lossy().to_string();
                        if name.contains(".tmp.") {
                            let is_old = meta
                                .modified()
                                .ok()
                                .and_then(|m| m.elapsed().ok())
                                .map(|age| age > stale_tmp_cutoff)
                                .unwrap_or(false);
                            if is_old {
                                let _ = fs::remove_file(&ep);
                                orphan_deleted += 1;
                            }
                            continue;
                        }
                        let key = normalize_path_key(&ep.to_string_lossy());
                        if !tracked_paths.contains(&key) {
                            let _ = fs::remove_file(&ep);
                            orphan_deleted += 1;
                        }
                    }
                }
            }
        }

        Ok(CacheStats {
            total_bytes,
            cap_bytes: cap,
            item_count,
            evicted_count,
            orphan_deleted_count: orphan_deleted,
        })
    }

    /// Read-only cache statistics query (never evicts or mutates disk/SQLite).
    pub fn get_cache_stats(&self) -> Result<CacheStats, String> {
        let cap = self.cache_cap_bytes.load(Ordering::Relaxed);
        let conn = self.conn.lock().unwrap();
        let total_bytes: u64 = conn
            .query_row("SELECT COALESCE(SUM(byte_size), 0) FROM thumb_cache", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0)
            .max(0) as u64;
        let item_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM thumb_cache", [], |r| r.get(0))
            .unwrap_or(0);
        Ok(CacheStats {
            total_bytes,
            cap_bytes: cap,
            item_count,
            evicted_count: 0,
            orphan_deleted_count: 0,
        })
    }

    /// Removes all cached thumbnail files and resets thumbnail cache rows while preserving originals and annotations.
    /// Holds the SQLite connection lock across disk sweep so concurrent thumbnail writes cannot interleave,
    /// checks `symlink_metadata` so symlinks are never traversed, and reports real remaining bytes if any file is locked.
    pub fn clear_thumb_cache(&self) -> Result<CacheStats, String> {
        let _ = self.thumbs.drain_lru_touches();
        let cap = self.cache_cap_bytes.load(Ordering::Relaxed);

        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Start clear thumb cache tx failed: {e}"))?;

        let count: i64 = tx
            .query_row("SELECT COUNT(*) FROM thumb_cache", [], |r| r.get(0))
            .unwrap_or(0);

        tx.execute("DELETE FROM thumb_cache", [])
            .map_err(|e| format!("Clear thumb_cache table failed: {e}"))?;
        tx.execute(
            "UPDATE images SET thumb_key = NULL, thumb_ext = NULL, thumb_rev = thumb_rev + 1
             WHERE thumb_key IS NOT NULL OR thumb_ext IS NOT NULL",
            [],
        )
        .map_err(|e| format!("Reset image thumb refs failed: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Commit clear thumb cache failed: {e}"))?;

        let cleared_rows = count.max(0) as usize;
        let mut deleted_files = 0usize;
        let mut remaining_bytes = 0u64;
        let mut remaining_items = 0i64;

        let mut remove_or_count = |fp: &Path| {
            let Ok(meta) = fs::symlink_metadata(fp) else { return };
            if !meta.is_file() {
                return;
            }
            if fs::remove_file(fp).is_ok() {
                deleted_files += 1;
            } else {
                remaining_items += 1;
                remaining_bytes = remaining_bytes.saturating_add(meta.len());
            }
        };

        if let Ok(entries) = fs::read_dir(self.thumbs.cache_dir()) {
            for entry in entries.flatten() {
                let p = entry.path();
                let Ok(meta) = fs::symlink_metadata(&p) else { continue };
                if meta.is_dir() {
                    if let Ok(files) = fs::read_dir(&p) {
                        for file in files.flatten() {
                            remove_or_count(&file.path());
                        }
                    }
                } else if meta.is_file() {
                    remove_or_count(&p);
                }
            }
        }

        Ok(CacheStats {
            total_bytes: remaining_bytes,
            cap_bytes: cap,
            item_count: remaining_items,
            evicted_count: cleared_rows,
            orphan_deleted_count: deleted_files.saturating_sub(cleared_rows),
        })
    }

    /// Re-applies exported annotations & scene links after DB corruption rebuild or new-format backup restore.
    /// Matches rows by `artifact_id` -> `content_sha256` -> `(folder_id, file_name)`.
    pub fn import_annotations(&self, rows: &[ImageAnnotationBackupRow]) -> Result<usize, String> {
        if rows.is_empty() {
            return Ok(0);
        }
        let now = now_epoch_ms();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("Start import annotations tx failed: {e}"))?;
        let mut restored = 0usize;

        for row in rows {
            let mut matched_id: Option<String> = None;
            if let Some(ref aid) = row.artifact_id {
                matched_id = tx
                    .query_row(
                        "SELECT id FROM images WHERE artifact_id = ?1 LIMIT 1",
                        params![aid],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);
            }
            if matched_id.is_none() {
                if let Some(ref sha) = row.content_sha256 {
                    matched_id = tx
                        .query_row(
                            "SELECT id FROM images
                             WHERE content_sha256 = ?1 AND folder_id = ?2
                               AND (?3 IS NULL OR artifact_id IS NULL OR artifact_id = ?3)
                             LIMIT 1",
                            params![sha, row.folder_id, row.artifact_id],
                            |r| r.get(0),
                        )
                        .optional()
                        .unwrap_or(None)
                        .or_else(|| {
                            tx.query_row(
                                "SELECT id FROM images
                                 WHERE content_sha256 = ?1
                                   AND (?2 IS NULL OR artifact_id IS NULL OR artifact_id = ?2)
                                 LIMIT 1",
                                params![sha, row.artifact_id],
                                |r| r.get(0),
                            )
                            .optional()
                            .unwrap_or(None)
                        });
                }
            }
            if matched_id.is_none() {
                matched_id = tx
                    .query_row(
                        "SELECT id FROM images
                         WHERE folder_id = ?1 AND file_name = ?2
                           AND (?3 IS NULL OR artifact_id IS NULL OR artifact_id = ?3)
                         LIMIT 1",
                        params![row.folder_id, row.file_name, row.artifact_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);
            }

            let Some(img_id) = matched_id else {
                continue;
            };
            let primary_scene = row.scene_ids.first().cloned();
            tx.execute(
                "UPDATE images
                 SET excluded = MAX(excluded, ?1),
                     seen = CASE WHEN ?2 = 0 THEN 0 ELSE seen END,
                     favorite = MAX(favorite, ?3),
                     primary_scene_id = COALESCE(primary_scene_id, ?4),
                     production_run_id = COALESCE(production_run_id, ?5),
                     production_job_key = COALESCE(production_job_key, ?6)
                 WHERE id = ?7",
                params![
                    if row.excluded { 1 } else { 0 },
                    if row.seen { 1 } else { 0 },
                    if row.favorite { 1 } else { 0 },
                    primary_scene,
                    row.production_run_id,
                    row.production_job_key,
                    img_id,
                ],
            )
            .map_err(|e| format!("Restore image annotations failed: {e}"))?;

            for sid in &row.scene_ids {
                tx.execute(
                    "INSERT OR IGNORE INTO image_scene_links (scene_id, image_id, created_at) VALUES (?1, ?2, ?3)",
                    params![sid, img_id, now],
                )
                .map_err(|e| format!("Restore scene link failed: {e}"))?;
            }
            restored += 1;
        }

        tx.commit().map_err(|e| format!("Commit import annotations failed: {e}"))?;
        Ok(restored)
    }

    pub fn export_annotations(&self) -> Result<Vec<ImageAnnotationBackupRow>, String> {
        let conn = self.conn.lock().unwrap();
        let mut links_map: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT image_id, scene_id FROM image_scene_links ORDER BY created_at ASC")
                .map_err(|e| format!("Prepare links export failed: {e}"))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| format!("Run links export failed: {e}"))?;
            for (img_id, scene_id) in rows.flatten() {
                links_map.entry(img_id).or_default().push(scene_id);
            }
        }

        let mut stmt = conn
            .prepare(
                "SELECT id, folder_id, file_name, content_sha256, artifact_id, created_at,
                        excluded, seen, favorite, production_run_id, production_job_key
                 FROM images
                 WHERE state = 'active'
                   AND (primary_scene_id IS NOT NULL OR artifact_id IS NOT NULL
                        OR excluded = 1 OR seen = 0 OR favorite = 1 OR production_run_id IS NOT NULL)",
            )
            .map_err(|e| format!("Prepare annotations export failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                Ok(ImageAnnotationBackupRow {
                    folder_id: r.get(1)?,
                    file_name: r.get(2)?,
                    content_sha256: r.get(3)?,
                    artifact_id: r.get(4)?,
                    created_at: r.get(5)?,
                    scene_ids: links_map.remove(&id).unwrap_or_default(),
                    excluded: r.get::<_, i64>(6)? != 0,
                    seen: r.get::<_, i64>(7)? != 0,
                    favorite: r.get::<_, i64>(8)? != 0,
                    production_run_id: r.get(9)?,
                    production_job_key: r.get(10)?,
                })
            })
            .map_err(|e| format!("Run annotations export failed: {e}"))?;
        Ok(rows.flatten().collect())
    }

    #[allow(dead_code)]
    pub fn vacuum_backup(&self, destination: &Path) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let _ = fs::remove_file(destination);
        conn.execute(
            "VACUUM INTO ?1",
            params![destination.to_string_lossy().to_string()],
        )
        .map_err(|e| format!("VACUUM INTO backup failed: {e}"))?;
        Ok(())
    }
}

fn open_and_init_db(db_path: &Path) -> Result<Connection, String> {
    let mut conn = Connection::open(db_path)
        .map_err(|e| format!("Failed to open SQLite index DB: {e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -16000;",
    )
    .map_err(|e| format!("Failed to configure SQLite PRAGMAs: {e}"))?;

    // O(1) header/root-page sanity check so startup time stays independent of row count.
    // Full `PRAGMA quick_check` is reserved for explicit recovery/maintenance paths.
    let _: i64 = conn
        .query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0))
        .map_err(|e| format!("SQLite header sanity check failed: {e}"))?;
    init_schema(&mut conn)?;
    Ok(conn)
}

const IMAGE_INDEX_SCHEMA_VERSION: i64 = 2;
const ACTIVE_PATH_KEY_UNIQUE_INDEX_SQL: &str =
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_images_active_path_key ON images(path_key) WHERE state = 'active';";

fn init_schema(conn: &mut Connection) -> Result<(), String> {
    create_base_schema(conn)?;
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| format!("Failed to read SQLite schema version: {e}"))?;
    if version < IMAGE_INDEX_SCHEMA_VERSION {
        // v1 never prevented two active rows for one file, so the unique index can only be built
        // after duplicates are folded together, all within one transaction.
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start schema v2 migration: {e}"))?;
        deduplicate_active_path_keys(&tx)?;
        tx.execute_batch(&format!(
            "{ACTIVE_PATH_KEY_UNIQUE_INDEX_SQL}
             PRAGMA user_version = {IMAGE_INDEX_SCHEMA_VERSION};"
        ))
        .map_err(|e| format!("Failed to create active path_key unique index: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit schema v2 migration: {e}"))?;
    } else {
        conn.execute_batch(ACTIVE_PATH_KEY_UNIQUE_INDEX_SQL)
            .map_err(|e| format!("Failed to ensure active path_key unique index: {e}"))?;
    }
    Ok(())
}

/// Folds every group of active rows sharing a `path_key` into one deterministic survivor,
/// carrying over annotations, scene links, details and identifiers before deleting the rest.
fn deduplicate_active_path_keys(tx: &Connection) -> Result<usize, String> {
    let duplicate_keys: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT path_key FROM images WHERE state = 'active'
                 GROUP BY path_key HAVING COUNT(*) > 1 ORDER BY path_key",
            )
            .map_err(|e| format!("Prepare duplicate path_key query failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| format!("Run duplicate path_key query failed: {e}"))?
            .flatten()
            .collect();
        rows
    };

    let mut removed = 0usize;
    for path_key in duplicate_keys {
        let ordered_ids: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT i.id FROM images i
                     WHERE i.path_key = ?1 AND i.state = 'active'
                     ORDER BY (i.artifact_id IS NOT NULL) DESC,
                              (i.primary_scene_id IS NOT NULL
                                 OR EXISTS (SELECT 1 FROM image_scene_links l WHERE l.image_id = i.id)) DESC,
                              (i.favorite = 1 OR i.excluded = 1 OR i.seen = 0) DESC,
                              (i.meta_status = 'parsed') DESC,
                              i.mtime_ms DESC, i.created_at DESC, i.id ASC",
                )
                .map_err(|e| format!("Prepare duplicate survivor query failed: {e}"))?;
            let rows = stmt
                .query_map(params![path_key], |r| r.get::<_, String>(0))
                .map_err(|e| format!("Run duplicate survivor query failed: {e}"))?
                .flatten()
                .collect();
            rows
        };
        let Some((survivor, losers)) = ordered_ids.split_first() else {
            continue;
        };
        for loser in losers {
            merge_duplicate_image_row(tx, survivor, loser)?;
            removed += 1;
        }
        sync_fts_from_db(tx, survivor)?;
    }
    Ok(removed)
}

fn merge_duplicate_image_row(tx: &Connection, survivor: &str, loser: &str) -> Result<(), String> {
    tx.execute(
        "UPDATE images SET
            favorite = MAX(images.favorite, l.favorite),
            excluded = MAX(images.excluded, l.excluded),
            seen = MIN(images.seen, l.seen),
            artifact_id = COALESCE(images.artifact_id, l.artifact_id),
            source_job_id = COALESCE(images.source_job_id, l.source_job_id),
            primary_scene_id = COALESCE(images.primary_scene_id, l.primary_scene_id),
            production_run_id = COALESCE(images.production_run_id, l.production_run_id),
            production_job_key = COALESCE(images.production_job_key, l.production_job_key),
            content_sha256 = COALESCE(images.content_sha256, l.content_sha256),
            thumb_key = COALESCE(images.thumb_key, l.thumb_key),
            thumb_ext = CASE
                WHEN images.thumb_key IS NULL THEN l.thumb_ext
                WHEN images.thumb_ext IS NULL AND l.thumb_key = images.thumb_key THEN l.thumb_ext
                ELSE images.thumb_ext END,
            sidecar_path = COALESCE(images.sidecar_path, l.sidecar_path),
            seed = COALESCE(images.seed, l.seed),
            model = CASE WHEN images.model != '' THEN images.model ELSE l.model END,
            source = CASE WHEN images.source = 'external' THEN l.source ELSE images.source END,
            width = CASE WHEN images.width > 0 THEN images.width ELSE l.width END,
            height = CASE WHEN images.height > 0 THEN images.height ELSE l.height END,
            meta_status = CASE
                WHEN images.meta_status = 'parsed' OR l.meta_status = 'parsed' THEN 'parsed'
                ELSE images.meta_status END,
            meta_updated_at = MAX(images.meta_updated_at, l.meta_updated_at)
         FROM (SELECT * FROM images WHERE id = ?2) AS l
         WHERE images.id = ?1",
        params![survivor, loser],
    )
    .map_err(|e| format!("Merge duplicate image {loser} into {survivor} failed: {e}"))?;

    tx.execute(
        "INSERT OR IGNORE INTO image_scene_links (scene_id, image_id, created_at)
         SELECT scene_id, ?1, created_at FROM image_scene_links WHERE image_id = ?2",
        params![survivor, loser],
    )
    .map_err(|e| format!("Transfer scene links from {loser} failed: {e}"))?;

    // `WHERE` on the SELECT keeps SQLite from parsing `ON CONFLICT` as a join constraint.
    tx.execute(
        "INSERT INTO image_details (image_id, prompt, negative_prompt, parsed_params_json, raw_format)
         SELECT ?1, prompt, negative_prompt, parsed_params_json, raw_format
         FROM image_details WHERE image_id = ?2
         ON CONFLICT(image_id) DO UPDATE SET
            prompt = CASE WHEN image_details.prompt != '' THEN image_details.prompt ELSE excluded.prompt END,
            negative_prompt = CASE WHEN image_details.negative_prompt != '' THEN image_details.negative_prompt ELSE excluded.negative_prompt END,
            parsed_params_json = COALESCE(image_details.parsed_params_json, excluded.parsed_params_json),
            raw_format = COALESCE(image_details.raw_format, excluded.raw_format)",
        params![survivor, loser],
    )
    .map_err(|e| format!("Merge details from {loser} failed: {e}"))?;

    tx.execute(
        "DELETE FROM image_fts WHERE rowid IN (SELECT rowid FROM images WHERE id = ?1)",
        params![loser],
    )
    .map_err(|e| format!("Delete duplicate FTS row {loser} failed: {e}"))?;
    tx.execute("DELETE FROM image_scene_links WHERE image_id = ?1", params![loser])
        .map_err(|e| format!("Delete duplicate scene links {loser} failed: {e}"))?;
    tx.execute("DELETE FROM image_details WHERE image_id = ?1", params![loser])
        .map_err(|e| format!("Delete duplicate details {loser} failed: {e}"))?;
    tx.execute("DELETE FROM images WHERE id = ?1", params![loser])
        .map_err(|e| format!("Delete duplicate image {loser} failed: {e}"))?;
    Ok(())
}

fn create_base_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS images (
            id TEXT PRIMARY KEY,
            folder_id TEXT NOT NULL,
            primary_scene_id TEXT,
            file_name TEXT NOT NULL,
            file_name_norm TEXT NOT NULL,
            file_path TEXT NOT NULL,
            path_key TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            mtime_ms INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            format TEXT NOT NULL DEFAULT 'png',
            content_sha256 TEXT,
            seed INTEGER,
            model TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'external',
            production_run_id TEXT,
            production_job_key TEXT,
            excluded INTEGER NOT NULL DEFAULT 0,
            seen INTEGER NOT NULL DEFAULT 1,
            favorite INTEGER NOT NULL DEFAULT 0,
            state TEXT NOT NULL DEFAULT 'active',
            trashed_at INTEGER,
            missing_since INTEGER,
            original_file_path TEXT,
            meta_status TEXT NOT NULL DEFAULT 'pending',
            meta_updated_at INTEGER NOT NULL DEFAULT 0,
            thumb_key TEXT,
            thumb_ext TEXT,
            thumb_rev INTEGER NOT NULL DEFAULT 1,
            sidecar_path TEXT,
            artifact_id TEXT,
            source_job_id TEXT
        );

        CREATE TABLE IF NOT EXISTS image_scene_links (
            scene_id TEXT NOT NULL,
            image_id TEXT NOT NULL REFERENCES images(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (scene_id, image_id)
        );

        CREATE TABLE IF NOT EXISTS image_details (
            image_id TEXT PRIMARY KEY REFERENCES images(id) ON DELETE CASCADE,
            prompt TEXT NOT NULL DEFAULT '',
            negative_prompt TEXT NOT NULL DEFAULT '',
            parsed_params_json TEXT,
            raw_format TEXT
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS image_fts USING fts5(
            image_id UNINDEXED,
            prompt,
            negative_prompt,
            file_name,
            model,
            tokenize='trigram'
        );

        CREATE TABLE IF NOT EXISTS folder_scan_state (
            folder_id TEXT PRIMARY KEY,
            folder_path TEXT NOT NULL,
            last_scanned_at INTEGER NOT NULL,
            total_count INTEGER NOT NULL DEFAULT 0,
            pending_meta_count INTEGER NOT NULL DEFAULT 0,
            unseen_count INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS thumb_cache (
            cache_id TEXT PRIMARY KEY,
            thumb_key TEXT NOT NULL,
            tier INTEGER NOT NULL,
            ext TEXT NOT NULL,
            byte_size INTEGER NOT NULL,
            width INTEGER NOT NULL,
            height INTEGER NOT NULL,
            last_accessed_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS file_op_journal (
            op_id TEXT PRIMARY KEY,
            op_kind TEXT NOT NULL,
            status TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            diagnostic TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_images_folder_created ON images(folder_id, state, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_images_folder_name ON images(folder_id, state, file_name_norm ASC, id ASC);
        CREATE INDEX IF NOT EXISTS idx_images_folder_seed ON images(folder_id, state, seed ASC, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_images_folder_model ON images(folder_id, state, model ASC, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_images_path_key ON images(path_key);
        CREATE INDEX IF NOT EXISTS idx_images_artifact_id ON images(artifact_id);
        CREATE INDEX IF NOT EXISTS idx_images_sha256 ON images(content_sha256);
        CREATE INDEX IF NOT EXISTS idx_images_state_missing ON images(state, file_size);
        CREATE INDEX IF NOT EXISTS idx_images_thumb_key ON images(thumb_key, state);
        CREATE INDEX IF NOT EXISTS idx_scene_links_scene ON image_scene_links(scene_id, created_at DESC, image_id DESC);
        CREATE INDEX IF NOT EXISTS idx_scene_links_image ON image_scene_links(image_id);
        CREATE INDEX IF NOT EXISTS idx_thumb_cache_lru ON thumb_cache(last_accessed_at ASC);
        CREATE INDEX IF NOT EXISTS idx_journal_status ON file_op_journal(status, updated_at ASC);
        ",
    )
    .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;
    Ok(())
}

fn sync_fts_from_db(conn: &Connection, image_id: &str) -> Result<(), String> {
    let (prompt, negative_prompt, file_name, model): (String, String, String, String) = conn
        .query_row(
            "SELECT COALESCE(d.prompt, ''), COALESCE(d.negative_prompt, ''), i.file_name, i.model
             FROM images i LEFT JOIN image_details d ON d.image_id = i.id
             WHERE i.id = ?1",
            params![image_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| format!("Read FTS source for {image_id} failed: {e}"))?;
    sync_fts_row(conn, image_id, &prompt, &negative_prompt, &file_name, &model)
}

pub fn sync_fts_row(
    conn: &Connection,
    image_id: &str,
    prompt: &str,
    negative_prompt: &str,
    file_name: &str,
    model: &str,
) -> Result<(), String> {
    let row_id: i64 = conn
        .query_row("SELECT rowid FROM images WHERE id = ?1", params![image_id], |r| r.get(0))
        .map_err(|e| format!("Resolve image rowid for FTS failed: {e}"))?;
    // Using SQLite FTS5's built-in integer rowid makes delete/upsert O(1) instead of O(N) table scan.
    conn.execute("DELETE FROM image_fts WHERE rowid = ?1", params![row_id])
        .map_err(|e| format!("Delete FTS row failed: {e}"))?;
    conn.execute(
        "INSERT INTO image_fts (rowid, image_id, prompt, negative_prompt, file_name, model) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![row_id, image_id, prompt, negative_prompt, file_name, model],
    )
    .map_err(|e| format!("Insert FTS row failed: {e}"))?;
    Ok(())
}

fn record_thumb_cache_row(
    conn: &Connection,
    thumb_key: &str,
    tier: u32,
    ext: &str,
    byte_size: i64,
    width: i64,
    height: i64,
    now: i64,
) -> Result<(), String> {
    let cache_id = format!("{thumb_key}:{tier}");
    conn.execute(
        "INSERT INTO thumb_cache (cache_id, thumb_key, tier, ext, byte_size, width, height, last_accessed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(cache_id) DO UPDATE SET
            ext = excluded.ext,
            byte_size = excluded.byte_size,
            width = excluded.width,
            height = excluded.height,
            last_accessed_at = MAX(thumb_cache.last_accessed_at, excluded.last_accessed_at)",
        params![cache_id, thumb_key, tier as i64, ext, byte_size, width, height, now],
    )
    .map_err(|e| format!("Record thumb_cache row failed: {e}"))?;
    Ok(())
}

fn map_image_row(
    r: &rusqlite::Row<'_>,
    thumbs: &ThumbnailPipeline,
    tier: u32,
) -> rusqlite::Result<ImageIndexItem> {
    let thumb_key: Option<String> = r.get(22)?;
    let thumb_ext: Option<String> = r.get(23)?;
    let thumb_path = match (&thumb_key, &thumb_ext) {
        (Some(k), Some(ext)) => {
            let p = thumbs.thumb_path(k, tier, ext);
            if is_non_empty_file(&p) {
                Some(p.to_string_lossy().to_string())
            } else if tier != THUMB_TIER_SM {
                // Fallback to sm tier immediately while lg (960px) generates on demand.
                let sm = thumbs.thumb_path(k, THUMB_TIER_SM, ext);
                if is_non_empty_file(&sm) {
                    Some(sm.to_string_lossy().to_string())
                } else {
                    None
                }
            } else {
                None
            }
        }
        _ => None,
    };

    Ok(ImageIndexItem {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        primary_scene_id: r.get(2)?,
        file_name: r.get(3)?,
        file_path: r.get(4)?,
        file_size: r.get(5)?,
        mtime_ms: r.get(6)?,
        created_at: r.get(7)?,
        width: r.get::<_, i64>(8)?.max(0) as u32,
        height: r.get::<_, i64>(9)?.max(0) as u32,
        format: r.get(10)?,
        content_sha256: r.get(11)?,
        seed: r.get(12)?,
        model: r.get(13)?,
        source: r.get(14)?,
        production_run_id: r.get(15)?,
        production_job_key: r.get(16)?,
        excluded: r.get::<_, i64>(17)? != 0,
        seen: r.get::<_, i64>(18)? != 0,
        favorite: r.get::<_, i64>(19)? != 0,
        state: r.get(20)?,
        meta_status: r.get(21)?,
        thumb_key,
        thumb_path,
        thumb_rev: r.get(24)?,
        sidecar_path: r.get(25)?,
        artifact_id: r.get(26)?,
        source_job_id: r.get(27)?,
    })
}

/// `folder_ids` (exact membership) replaces `folder_id` when present; an empty set matches nothing.
fn push_folder_scope(
    q: &ImagePageQuery,
    clauses: &mut Vec<String>,
    binds: &mut Vec<rusqlite::types::Value>,
) {
    match (q.folder_ids.as_deref(), q.folder_id.as_ref()) {
        (Some([]), _) => clauses.push("1 = 0".to_string()),
        (Some(ids), _) => {
            let placeholders: Vec<String> = ids
                .iter()
                .map(|id| {
                    binds.push(rusqlite::types::Value::Text(id.clone()));
                    format!("?{}", binds.len())
                })
                .collect();
            clauses.push(format!("i.folder_id IN ({})", placeholders.join(", ")));
        }
        (None, Some(fid)) => {
            binds.push(rusqlite::types::Value::Text(fid.clone()));
            clauses.push(format!("i.folder_id = ?{}", binds.len()));
        }
        (None, None) => {}
    }
}

fn build_filter_where(
    q: &ImagePageQuery,
    watermark: i64,
) -> (String, Vec<rusqlite::types::Value>) {
    let mut clauses = vec!["i.state = 'active'".to_string()];
    let mut binds: Vec<rusqlite::types::Value> = Vec::new();

    push_folder_scope(q, &mut clauses, &mut binds);
    if let Some(ref sid) = q.scene_id {
        binds.push(rusqlite::types::Value::Text(sid.clone()));
        clauses.push(format!(
            "EXISTS (SELECT 1 FROM image_scene_links l WHERE l.image_id = i.id AND l.scene_id = ?{})",
            binds.len()
        ));
    }
    if q.only_unassigned == Some(true) {
        clauses.push(
            "NOT EXISTS (SELECT 1 FROM image_scene_links l WHERE l.image_id = i.id)".to_string(),
        );
    }
    if let Some(ref run_id) = q.production_run_id {
        binds.push(rusqlite::types::Value::Text(run_id.clone()));
        clauses.push(format!("i.production_run_id = ?{}", binds.len()));
    }
    if let Some(ref job_key) = q.production_job_key {
        binds.push(rusqlite::types::Value::Text(job_key.clone()));
        clauses.push(format!("i.production_job_key = ?{}", binds.len()));
    }
    if q.exclude_hidden == Some(true) {
        clauses.push("i.excluded = 0".to_string());
    }
    if q.only_unseen == Some(true) {
        clauses.push("i.seen = 0".to_string());
    }
    if let Some(ref raw_search) = q.search_query {
        let term = raw_search.trim();
        if !term.is_empty() {
            // Pin search results to snapshot watermark so background parsing does not shift pages.
            binds.push(rusqlite::types::Value::Integer(watermark));
            let wm_idx = binds.len();
            clauses.push(format!("i.meta_updated_at <= ?{wm_idx}"));

            if term.chars().count() >= 3 {
                // FTS5 trigram substring match (safe double-quoted literal).
                let escaped = format!("\"{}\"", term.replace('"', "\"\""));
                binds.push(rusqlite::types::Value::Text(escaped));
                clauses.push(format!(
                    "i.id IN (SELECT image_id FROM image_fts WHERE image_fts MATCH ?{})",
                    binds.len()
                ));
            } else {
                // 1-2 char short query fallback via LIKE (escape backslash before wildcards).
                let escaped_like = term
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_");
                let like = format!("%{escaped_like}%");
                binds.push(rusqlite::types::Value::Text(like));
                let li = binds.len();
                clauses.push(format!(
                    "(EXISTS (SELECT 1 FROM image_details d WHERE d.image_id = i.id AND (d.prompt LIKE ?{li} ESCAPE '\\' OR d.negative_prompt LIKE ?{li} ESCAPE '\\')) OR i.file_name LIKE ?{li} ESCAPE '\\' OR i.model LIKE ?{li} ESCAPE '\\')"
                ));
            }
        }
    }

    (format!("WHERE {}", clauses.join(" AND ")), binds)
}

/// Strict deterministic total ordering (shared identically between `query_page` and `get_item_rank`).
/// Meta-dependent sorts pin rows parsed after `watermark` to the end (`NULLS LAST`) to avoid page shifts.
fn build_order_by(sort_by: &str, watermark: i64) -> String {
    match sort_by {
        "created_asc" => "i.created_at ASC, i.id ASC".to_string(),
        "name_asc" => "i.file_name_norm ASC, i.id ASC".to_string(),
        "name_desc" => "i.file_name_norm DESC, i.id DESC".to_string(),
        "seed_asc" => format!(
            "CASE WHEN i.meta_updated_at > {watermark} OR i.seed IS NULL THEN 1 ELSE 0 END ASC, i.seed ASC, i.created_at DESC, i.id DESC"
        ),
        "seed_desc" => format!(
            "CASE WHEN i.meta_updated_at > {watermark} OR i.seed IS NULL THEN 1 ELSE 0 END ASC, i.seed DESC, i.created_at DESC, i.id DESC"
        ),
        "model_asc" => format!(
            "CASE WHEN i.meta_updated_at > {watermark} OR i.model = '' THEN 1 ELSE 0 END ASC, i.model ASC, i.created_at DESC, i.id DESC"
        ),
        _ => "i.created_at DESC, i.id DESC".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nai-blue-image-index-test-{name}-{}-{}",
            std::process::id(),
            now_epoch_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_png(path: &Path) {
        image::RgbImage::from_pixel(96, 64, image::Rgb([32, 96, 208]))
            .save(path)
            .unwrap();
    }

    fn folder_query(folder_id: &str) -> ImagePageQuery {
        ImagePageQuery {
            folder_id: Some(folder_id.to_string()),
            folder_ids: None,
            scene_id: None,
            only_unassigned: None,
            production_run_id: None,
            production_job_key: None,
            exclude_hidden: None,
            only_unseen: None,
            search_query: None,
            sort_by: "name_asc".to_string(),
            page: 1,
            page_size: 10,
            thumb_tier: Some(THUMB_TIER_SM),
            snapshot_watermark: None,
        }
    }

    fn migrated_record(id: &str, file_path: &Path, content_sha256: Option<String>) -> UpsertIndexRecordInput {
        UpsertIndexRecordInput {
            id: id.to_string(),
            folder_id: "folder-legacy".to_string(),
            scene_ids: vec!["scene-legacy".to_string()],
            file_name: file_path.file_name().unwrap().to_string_lossy().to_string(),
            file_path: file_path.to_string_lossy().to_string(),
            file_size: 0,
            mtime_ms: 1_700_000_000_000,
            created_at: 1_700_000_000_000,
            width: 0,
            height: 0,
            format: "png".to_string(),
            content_sha256,
            seed: None,
            model: String::new(),
            prompt: String::new(),
            negative_prompt: String::new(),
            parsed_params_json: None,
            raw_format: None,
            source: "app".to_string(),
            production_run_id: None,
            production_job_key: None,
            excluded: false,
            seen: true,
            favorite: false,
            sidecar_path: None,
            artifact_id: Some(format!("artifact:{id}")),
            source_job_id: None,
        }
    }

    /// Long-name form of a temp path, so test-built paths match what the scanner records.
    fn canonical_workspace(name: &str) -> PathBuf {
        strip_verbatim_path(temp_workspace(name).canonicalize().unwrap())
    }

    fn open_state(ws: &Path) -> ImageIndexState {
        ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.to_path_buf()],
            false,
        )
        .unwrap()
    }

    fn plain_record(id: &str, folder_id: &str, file_path: &Path) -> UpsertIndexRecordInput {
        UpsertIndexRecordInput {
            id: id.to_string(),
            folder_id: folder_id.to_string(),
            scene_ids: Vec::new(),
            file_name: file_path.file_name().unwrap().to_string_lossy().to_string(),
            file_path: file_path.to_string_lossy().to_string(),
            file_size: 1024,
            mtime_ms: 1_700_000_000_000,
            created_at: 1_700_000_000_000,
            width: 0,
            height: 0,
            format: "png".to_string(),
            content_sha256: None,
            seed: None,
            model: String::new(),
            prompt: String::new(),
            negative_prompt: String::new(),
            parsed_params_json: None,
            raw_format: None,
            source: "external".to_string(),
            production_run_id: None,
            production_job_key: None,
            excluded: false,
            seen: true,
            favorite: false,
            sidecar_path: None,
            artifact_id: None,
            source_job_id: None,
        }
    }

    /// What the generation pipeline sends for a file it has just written to disk.
    fn generated_record(id: &str, folder_id: &str, file_path: &Path) -> UpsertIndexRecordInput {
        let meta = fs::metadata(file_path).unwrap();
        let mtime_ms = meta
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        UpsertIndexRecordInput {
            scene_ids: vec!["scene-gen".to_string()],
            file_size: meta.len() as i64,
            mtime_ms,
            created_at: mtime_ms,
            seed: Some(42),
            model: "nai-diffusion-4-5-full".to_string(),
            prompt: "1girl, generated heroine".to_string(),
            source: "app".to_string(),
            artifact_id: Some(format!("artifact:{id}")),
            ..plain_record(id, folder_id, file_path)
        }
    }

    fn active_ids_for(state: &ImageIndexState, file_path: &Path) -> Vec<String> {
        let conn = state.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT id FROM images WHERE path_key = ?1 AND state = 'active' ORDER BY id")
            .unwrap();
        let ids = stmt
            .query_map(params![normalize_path_key(&file_path.to_string_lossy())], |r| {
                r.get::<_, String>(0)
            })
            .unwrap()
            .flatten()
            .collect();
        ids
    }

    #[test]
    fn v1_to_v2_migration_deduplicates_active_path_keys_deterministically() {
        let ws = canonical_workspace("v2-dedup");
        let db_path = ws.join("index/image-index.sqlite3");
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let shared = ws.join("out").join("shared.png");
        let shared_text = shared.to_string_lossy().to_string();
        let shared_key = normalize_path_key(&shared_text);
        {
            let conn = Connection::open(&db_path).unwrap();
            create_base_schema(&conn).unwrap();
            conn.execute_batch("PRAGMA user_version = 1;").unwrap();
            let insert = |id: &str, source: &str, favorite: i64, artifact: Option<&str>, meta_status: &str, mtime: i64| {
                conn.execute(
                    "INSERT INTO images (id, folder_id, file_name, file_name_norm, file_path, path_key,
                                         file_size, mtime_ms, created_at, format, model, source,
                                         favorite, seen, meta_status, artifact_id)
                     VALUES (?1, 'folder-out', 'shared.png', 'shared.png', ?2, ?3,
                             2048, ?4, ?4, 'png', '', ?5, ?6, 1, ?7, ?8)",
                    params![id, shared_text, shared_key, mtime, source, favorite, meta_status, artifact],
                )
                .unwrap();
            };
            // The external scan row is newer, so only the artifact-first rule can make the generated row survive.
            insert("img-external", "external", 1, None, "pending", 1_700_000_100_000);
            insert("gen-artifact", "app", 0, Some("artifact:gen"), "parsed", 1_700_000_000_000);
            insert("img-old-missing", "external", 0, None, "pending", 1);
            conn.execute("UPDATE images SET state = 'missing', missing_since = 1 WHERE id = 'img-old-missing'", [])
                .unwrap();
            for (id, prompt) in [("img-external", ""), ("gen-artifact", "blue_hair heroine, classroom"), ("img-old-missing", "")] {
                conn.execute(
                    "INSERT INTO image_details (image_id, prompt, negative_prompt) VALUES (?1, ?2, 'lowres')",
                    params![id, prompt],
                )
                .unwrap();
                sync_fts_row(&conn, id, prompt, "lowres", "shared.png", "").unwrap();
            }
            for (scene, id) in [("scene-gen", "gen-artifact"), ("scene-ext", "img-external")] {
                conn.execute(
                    "INSERT INTO image_scene_links (scene_id, image_id, created_at) VALUES (?1, ?2, 1)",
                    params![scene, id],
                )
                .unwrap();
            }
        }

        let state = ImageIndexState::open(db_path.clone(), ws.join("cache/thumbs"), vec![ws.clone()], false).unwrap();
        {
            let conn = state.conn.lock().unwrap();
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(version, 2);
            let (favorite, seen, artifact, source, meta_status): (i64, i64, Option<String>, String, String) = conn
                .query_row(
                    "SELECT favorite, seen, artifact_id, source, meta_status FROM images WHERE id = 'gen-artifact' AND state = 'active'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .unwrap();
            assert_eq!(
                (favorite, seen, artifact.as_deref(), source.as_str(), meta_status.as_str()),
                (1, 1, Some("artifact:gen"), "app", "parsed")
            );
            let mut stmt = conn
                .prepare("SELECT scene_id FROM image_scene_links WHERE image_id = 'gen-artifact' ORDER BY scene_id")
                .unwrap();
            let scenes: Vec<String> = stmt.query_map([], |r| r.get(0)).unwrap().flatten().collect();
            assert_eq!(scenes, vec!["scene-ext".to_string(), "scene-gen".to_string()]);
            let orphan_rows: i64 = conn
                .query_row(
                    "SELECT (SELECT COUNT(*) FROM images WHERE id = 'img-external')
                          + (SELECT COUNT(*) FROM image_details WHERE image_id = 'img-external')
                          + (SELECT COUNT(*) FROM image_scene_links WHERE image_id = 'img-external')
                          + (SELECT COUNT(*) FROM image_fts WHERE image_id = 'img-external')",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(orphan_rows, 0);
            let missing_state: String = conn
                .query_row("SELECT state FROM images WHERE id = 'img-old-missing'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(missing_state, "missing", "non-active rows sharing the path are not merged");

            let duplicate = conn.execute(
                "INSERT INTO images (id, folder_id, file_name, file_name_norm, file_path, path_key, file_size, mtime_ms, created_at)
                 VALUES ('img-dup', 'folder-out', 'shared.png', 'shared.png', ?1, ?2, 1, 1, 1)",
                params![shared_text, shared_key],
            );
            let err = duplicate.expect_err("unique index must reject a second active row").to_string();
            assert!(err.contains("UNIQUE"), "unexpected error: {err}");
        }
        assert_eq!(active_ids_for(&state, &shared), vec!["gen-artifact".to_string()]);
        assert_eq!(state.get_image_detail("gen-artifact").unwrap().unwrap().prompt, "blue_hair heroine, classroom");

        let hits = state
            .query_page(&ImagePageQuery {
                search_query: Some("blue_hair".to_string()),
                ..folder_query("folder-out")
            })
            .unwrap();
        assert_eq!(hits.total_count, 1);
        assert_eq!(hits.items[0].id, "gen-artifact");
        assert!(hits.items[0].favorite);

        // Reopening an already-migrated v2 database is a no-op.
        drop(state);
        let reopened = ImageIndexState::open(db_path, ws.join("cache/thumbs"), vec![ws.clone()], false).unwrap();
        assert_eq!(active_ids_for(&reopened, &shared), vec!["gen-artifact".to_string()]);
        drop(reopened);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn scan_and_ingest_concurrent_same_path_produces_single_active_row() {
        let ws = canonical_workspace("scan-ingest");
        let out = ws.join("out");
        fs::create_dir_all(&out).unwrap();
        let state = Arc::new(open_state(&ws));

        // Scan first, user annotates, then the generation pipeline ingests the very same file.
        let first = out.join("gen-1.png");
        write_png(&first);
        assert_eq!(state.scan_folder("folder-out", &out).unwrap().added, 1);
        let scanned_id = active_ids_for(&state, &first).pop().unwrap();
        state
            .update_annotations(&[scanned_id.clone()], Some(false), None, Some(true))
            .unwrap();
        let item = state
            .ingest_generated_image(&generated_record("gen-1", "folder-out", &first), &fs::read(&first).unwrap())
            .unwrap();
        assert_eq!(item.id, scanned_id, "ingest returns the canonical row, not the incoming id");
        assert_eq!(item.artifact_id.as_deref(), Some("artifact:gen-1"));
        assert_eq!(item.source, "app");
        assert_eq!((item.favorite, item.seen), (true, false));
        assert_eq!(item.meta_status, "parsed");
        assert!(item.thumb_path.as_deref().is_some_and(|p| Path::new(p).is_file()));
        assert_eq!(active_ids_for(&state, &first), vec![scanned_id.clone()]);
        assert_eq!(state.get_image_detail(&scanned_id).unwrap().unwrap().prompt, "1girl, generated heroine");
        let summary = state
            .get_scene_artifact_summaries(&["scene-gen".to_string()])
            .unwrap();
        assert_eq!(summary[0].artifact_ids, vec!["artifact:gen-1".to_string()]);
        let generated_hits = state
            .query_page(&ImagePageQuery {
                search_query: Some("heroine".to_string()),
                ..folder_query("folder-out")
            })
            .unwrap();
        assert_eq!(generated_hits.total_count, 1);

        // Both writers race on a second file; whichever lands first, one active row results.
        let second = out.join("gen-2.png");
        image::RgbImage::from_pixel(80, 48, image::Rgb([200, 40, 90]))
            .save(&second)
            .unwrap();
        let second_bytes = fs::read(&second).unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let scanner = {
            let (state, barrier, out) = (Arc::clone(&state), Arc::clone(&barrier), out.clone());
            std::thread::spawn(move || {
                barrier.wait();
                state.scan_folder("folder-out", &out)
            })
        };
        let ingester = {
            let (state, barrier, record) = (
                Arc::clone(&state),
                Arc::clone(&barrier),
                generated_record("gen-2", "folder-out", &second),
            );
            std::thread::spawn(move || {
                barrier.wait();
                state.ingest_generated_image(&record, &second_bytes)
            })
        };
        scanner.join().unwrap().unwrap();
        let ingested = ingester.join().unwrap().unwrap();
        let ids = active_ids_for(&state, &second);
        assert_eq!(ids.len(), 1, "duplicate active rows: {ids:?}");
        let row = state.get_image_by_id(&ids[0], THUMB_TIER_SM).unwrap().unwrap();
        assert_eq!(row.artifact_id.as_deref(), Some("artifact:gen-2"));
        assert!(row.thumb_path.is_some());
        assert_eq!(ingested.id, ids[0]);

        drop(state);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn pass1_metadata_populates_sha_enabling_rename_relink_without_thumbnails() {
        let ws = canonical_workspace("pass1-relink");
        let dir = ws.join("external");
        fs::create_dir_all(&dir).unwrap();
        let before = dir.join("before.png");
        write_png(&before);
        let sha = crate::image_thumbs::sha256_hex(&fs::read(&before).unwrap());
        let state = open_state(&ws);

        assert_eq!(state.scan_folder("folder-ext", &dir).unwrap().added, 1);
        // A zero batch is clamped to one row rather than doing nothing.
        assert_eq!(state.process_pending_metadata_pass1(Some("folder-ext"), 0).unwrap(), (1, 0));
        let item = state.query_page(&folder_query("folder-ext")).unwrap().items.remove(0);
        assert_eq!((item.width, item.height), (96, 64));
        assert_eq!(item.content_sha256.as_deref(), Some(sha.as_str()));
        assert_eq!(item.thumb_key.as_deref(), Some(&sha[..32]));
        assert_eq!(item.thumb_path, None, "Pass 1 must not generate thumbnails");
        assert_eq!(item.meta_status, "pending_stealth");
        state.update_annotations(&[item.id.clone()], None, None, Some(true)).unwrap();

        fs::rename(&before, dir.join("after.png")).unwrap();
        let rescan = state.scan_folder("folder-ext", &dir).unwrap();
        assert_eq!((rescan.relinked, rescan.added, rescan.marked_missing), (1, 0, 1));
        let after = state.query_page(&folder_query("folder-ext")).unwrap();
        assert_eq!(after.total_count, 1);
        assert_eq!(after.items[0].id, item.id);
        assert_eq!(after.items[0].file_name, "after.png");
        assert!(after.items[0].favorite);
        let thumb_files = fs::read_dir(ws.join("cache/thumbs"))
            .map(|entries| entries.flatten().count())
            .unwrap_or(0);
        assert_eq!(thumb_files, 0);

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn cancelled_background_work_keeps_rows_pending_and_defers_relink_candidates() {
        let ws = canonical_workspace("cancel");
        let dir = ws.join("external");
        fs::create_dir_all(&dir).unwrap();
        write_png(&dir.join("a.png"));
        let state = open_state(&ws);
        state.scan_folder("folder-ext", &dir).unwrap();

        // A batch that started before the cancel skips its files and leaves them `pending`.
        let stale_epoch = state.bg_cancel_epoch.load(Ordering::SeqCst);
        state.cancel_background_work();
        assert_eq!(
            state.process_pending_metadata_pass1_since(Some("folder-ext"), 10, stale_epoch).unwrap(),
            (0, 1)
        );
        // A batch started after the cancel runs normally.
        assert_eq!(state.process_pending_metadata_pass1(Some("folder-ext"), 10).unwrap(), (1, 0));
        let id = state.query_page(&folder_query("folder-ext")).unwrap().items[0].id.clone();
        state.update_annotations(&[id.clone()], None, None, Some(true)).unwrap();

        // A rename left unhashed by a cancel is deferred, never inserted as an unrelated new row.
        fs::rename(dir.join("a.png"), dir.join("a-renamed.png")).unwrap();
        let stale_epoch = state.bg_cancel_epoch.load(Ordering::SeqCst);
        state.cancel_background_work();
        let cancelled = state.scan_folder_since("folder-ext", &dir, stale_epoch, false).unwrap();
        assert_eq!((cancelled.added, cancelled.relinked, cancelled.marked_missing), (0, 0, 1));
        assert_eq!(state.query_page(&folder_query("folder-ext")).unwrap().total_count, 0);

        let resumed = state.scan_folder("folder-ext", &dir).unwrap();
        assert_eq!((resumed.added, resumed.relinked), (0, 1));
        let item = state.query_page(&folder_query("folder-ext")).unwrap().items.remove(0);
        assert_eq!((item.id, item.file_name.as_str(), item.favorite), (id, "a-renamed.png", true));

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn scan_unreachable_folder_marks_nothing_missing() {
        let ws = canonical_workspace("unreachable");
        let dir = ws.join("drive-folder");
        fs::create_dir_all(&dir).unwrap();
        write_png(&dir.join("a.png"));
        write_png(&dir.join("b.png"));
        let state = open_state(&ws);
        assert_eq!(state.scan_folder("folder-drive", &dir).unwrap().added, 2);

        let counts = |state: &ImageIndexState| -> (i64, i64) {
            let conn = state.conn.lock().unwrap();
            conn.query_row(
                "SELECT SUM(state = 'active'), SUM(state = 'missing') FROM images WHERE folder_id = 'folder-drive'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };

        // The folder vanishes (unplugged drive, renamed outside the app): the scan fails, rows stay active.
        fs::rename(&dir, ws.join("drive-folder-offline")).unwrap();
        let err = state.scan_folder("folder-drive", &dir).unwrap_err();
        assert!(err.contains("inaccessible"), "unexpected error: {err}");
        assert_eq!(counts(&state), (2, 0));

        // A regular file now sitting at the folder path is rejected the same way.
        fs::write(&dir, b"not a folder").unwrap();
        let err = state.scan_folder("folder-drive", &dir).unwrap_err();
        assert!(err.contains("not a regular accessible directory"), "unexpected error: {err}");
        assert_eq!(counts(&state), (2, 0));

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn query_page_with_folder_ids_filters_exact_descendants() {
        let ws = canonical_workspace("folder-ids");
        let state = open_state(&ws);
        let mut records = Vec::new();
        for (id, folder) in [
            ("root-a", "f-root"),
            ("root-b", "f-root"),
            ("child-a", "f-root-child"),
            ("grand-a", "f-root-child-grand"),
            ("prefix-trap", "f-root10"),
            ("other-a", "f-other"),
        ] {
            records.push(plain_record(id, folder, &ws.join(folder).join(format!("{id}.png"))));
        }
        state.upsert_records(&records).unwrap();

        let tree = vec![
            "f-root".to_string(),
            "f-root-child".to_string(),
            "f-root-child-grand".to_string(),
        ];
        // `folder_ids` replaces `folder_id` when both are sent.
        let q = ImagePageQuery {
            folder_ids: Some(tree),
            page_size: 50,
            ..folder_query("f-other")
        };
        let page = state.query_page(&q).unwrap();
        let mut ids: Vec<&str> = page.items.iter().map(|item| item.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, vec!["child-a", "grand-a", "root-a", "root-b"]);
        assert_eq!((page.total_count, page.pending_meta_count), (4, 4));
        for (rank, item) in page.items.iter().enumerate() {
            assert_eq!(state.get_item_rank(&q, &item.id).unwrap(), Some(rank));
        }
        assert_eq!(state.get_item_rank(&q, "prefix-trap").unwrap(), None);

        let nothing = state
            .query_page(&ImagePageQuery {
                folder_ids: Some(Vec::new()),
                ..folder_query("f-root")
            })
            .unwrap();
        assert_eq!((nothing.total_count, nothing.pending_meta_count), (0, 0));

        let single = state.query_page(&folder_query("f-root")).unwrap();
        assert_eq!(single.total_count, 2, "exact folder match must not include f-root10");

        let _ = fs::remove_dir_all(&ws);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn cloud_placeholders_are_indexed_without_reads_and_requeued_after_hydration() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            SetFileAttributesW, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_OFFLINE,
        };
        let set_attributes = |path: &Path, attributes: u32| {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            assert_ne!(unsafe { SetFileAttributesW(wide.as_ptr(), attributes) }, 0);
        };

        let ws = canonical_workspace("cloud");
        let dir = ws.join("onedrive");
        fs::create_dir_all(&dir).unwrap();
        let local = dir.join("local.png");
        let cloud = dir.join("cloud.png");
        write_png(&local);
        write_png(&cloud);
        let state = open_state(&ws);

        // A pending row whose file turned into a placeholder is classified without being parsed.
        assert_eq!(state.scan_folder("folder-cloud", &dir).unwrap().added, 2);
        set_attributes(&cloud, FILE_ATTRIBUTE_OFFLINE);
        assert!(is_windows_cloud_placeholder(&fs::symlink_metadata(&cloud).unwrap()));
        assert_eq!(state.process_pending_metadata_pass1(Some("folder-cloud"), 10).unwrap(), (2, 0));
        let by_name = |state: &ImageIndexState, name: &str| {
            state
                .query_page(&folder_query("folder-cloud"))
                .unwrap()
                .items
                .into_iter()
                .find(|item| item.file_name == name)
                .unwrap()
        };
        let placeholder = by_name(&state, "cloud.png");
        assert_eq!(placeholder.meta_status, "cloud_placeholder");
        assert_eq!((placeholder.width, placeholder.content_sha256.clone()), (0, None));
        assert_eq!(by_name(&state, "local.png").width, 96);

        // A new placeholder is inserted as such and never hashed, even when a relink candidate matches its size.
        fs::remove_file(&local).unwrap();
        let moved_in = dir.join("moved-in.png");
        write_png(&moved_in);
        set_attributes(&moved_in, FILE_ATTRIBUTE_OFFLINE);
        let rescan = state.scan_folder("folder-cloud", &dir).unwrap();
        assert_eq!((rescan.added, rescan.relinked, rescan.marked_missing), (1, 0, 1));
        let moved_row = by_name(&state, "moved-in.png");
        assert_eq!(moved_row.meta_status, "cloud_placeholder");
        assert_eq!(moved_row.content_sha256, None);

        // Once hydrated, the next scan hands the file back to Pass 1.
        set_attributes(&cloud, FILE_ATTRIBUTE_NORMAL);
        let hydrated = state.scan_folder("folder-cloud", &dir).unwrap();
        assert_eq!(hydrated.updated, 1);
        assert_eq!(by_name(&state, "cloud.png").meta_status, "pending");
        state.process_pending_metadata_pass1(Some("folder-cloud"), 10).unwrap();
        assert_eq!(by_name(&state, "cloud.png").width, 96);

        set_attributes(&moved_in, FILE_ATTRIBUTE_NORMAL);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn migrated_record_without_thumb_file_is_filled_by_ensure_thumbnails() {
        let ws = temp_workspace("migrated-thumbs");
        let image_dir = ws.join("legacy-output");
        fs::create_dir_all(&image_dir).unwrap();
        let image_path = image_dir.join("legacy.png");
        write_png(&image_path);
        let sha = crate::image_thumbs::sha256_hex(&fs::read(&image_path).unwrap());

        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();
        state
            .upsert_records(&[
                migrated_record("legacy-1", &image_path, Some(sha.clone())),
                migrated_record("legacy-gone", &image_dir.join("gone.png"), None),
            ])
            .unwrap();

        // Migration records the content hash as thumb_key but never writes a thumbnail file.
        let before = state.query_page(&folder_query("folder-legacy")).unwrap();
        let legacy_before = before.items.iter().find(|item| item.id == "legacy-1").unwrap();
        assert_eq!(legacy_before.thumb_key.as_deref(), Some(&sha[..32]));
        assert_eq!(legacy_before.thumb_path, None);
        let ext_before: Option<String> = state
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT thumb_ext FROM images WHERE id = 'legacy-1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ext_before, None);

        let batch = state
            .ensure_thumbnails_batch(&["legacy-1".to_string()], THUMB_TIER_SM, 1)
            .unwrap();
        assert_eq!((batch.generated, batch.failed, batch.items.len()), (1, 0, 1));
        assert!(Path::new(&batch.items[0].thumb_path).is_file());

        let (ext_after, cache_rows): (Option<String>, i64) = {
            let conn = state.conn.lock().unwrap();
            (
                conn.query_row("SELECT thumb_ext FROM images WHERE id = 'legacy-1'", [], |r| r.get(0))
                    .unwrap(),
                conn.query_row("SELECT COUNT(*) FROM thumb_cache", [], |r| r.get(0))
                    .unwrap(),
            )
        };
        assert!(ext_after.is_some());
        assert_eq!(cache_rows, 1);

        let after = state.query_page(&folder_query("folder-legacy")).unwrap();
        let thumb_path = after
            .items
            .iter()
            .find(|item| item.id == "legacy-1")
            .unwrap()
            .thumb_path
            .clone()
            .expect("thumb_path after ensure");
        assert!(Path::new(&thumb_path).is_file());

        // A source that cannot be read is counted in `failed` and returns no item,
        // which is the only signal the UI has to tell a failure from a preemption.
        let gone = state
            .ensure_thumbnails_batch(&["legacy-gone".to_string()], THUMB_TIER_SM, 1)
            .unwrap();
        assert_eq!((gone.generated, gone.failed, gone.items.len()), (0, 1, 0));

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn ensure_thumbnails_skips_cloud_placeholders_without_reading_or_counting_failures() {
        let ws = canonical_workspace("thumb-cloud");
        let dir = ws.join("onedrive");
        fs::create_dir_all(&dir).unwrap();
        let state = open_state(&ws);
        // The file does not exist: any read attempt would surface as `failed == 1`.
        state
            .upsert_records(&[plain_record("cloud-only", "folder-cloud", &dir.join("cloud-only.png"))])
            .unwrap();
        state
            .conn
            .lock()
            .unwrap()
            .execute("UPDATE images SET meta_status = 'cloud_placeholder' WHERE id = 'cloud-only'", [])
            .unwrap();
        let batch = state
            .ensure_thumbnails_batch(&["cloud-only".to_string()], THUMB_TIER_SM, 0)
            .unwrap();
        assert_eq!((batch.generated, batch.cached, batch.failed, batch.items.len()), (0, 0, 0, 0));

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::{
                SetFileAttributesW, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_OFFLINE,
            };
            let set_attributes = |path: &Path, attributes: u32| {
                let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
                assert_ne!(unsafe { SetFileAttributesW(wide.as_ptr(), attributes) }, 0);
            };
            // A row still marked `pending` whose file became a placeholder is detected and recorded.
            let dehydrated = dir.join("dehydrated.png");
            write_png(&dehydrated);
            assert_eq!(state.scan_folder("folder-cloud", &dir).unwrap().added, 1);
            let id = active_ids_for(&state, &dehydrated).pop().unwrap();
            set_attributes(&dehydrated, FILE_ATTRIBUTE_OFFLINE);
            let batch = state.ensure_thumbnails_batch(&[id.clone()], THUMB_TIER_SM, 0).unwrap();
            assert_eq!((batch.generated, batch.failed, batch.items.len()), (0, 0, 0));
            let meta_status: String = state
                .conn
                .lock()
                .unwrap()
                .query_row("SELECT meta_status FROM images WHERE id = ?1", params![id], |r| r.get(0))
                .unwrap();
            assert_eq!(meta_status, "cloud_placeholder");
            let thumb_files = fs::read_dir(ws.join("cache/thumbs"))
                .map(|entries| entries.flatten().count())
                .unwrap_or(0);
            assert_eq!(thumb_files, 0);
            set_attributes(&dehydrated, FILE_ATTRIBUTE_NORMAL);
        }

        drop(state);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn scan_folder_outside_initial_roots_succeeds_after_root_is_restored() {
        let ws = temp_workspace("restored-root");
        let outside = temp_workspace("restored-root-outside");
        write_png(&outside.join("external.png"));

        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();

        let denied = state.scan_folder("folder-outside", &outside).unwrap_err();
        assert!(
            denied.contains("outside authorized directories"),
            "unexpected error: {denied}"
        );

        state.add_authorized_root(outside.clone());
        let scanned = state.scan_folder("folder-outside", &outside).unwrap();
        assert_eq!(scanned.added, 1);
        let page = state.query_page(&folder_query("folder-outside")).unwrap();
        assert_eq!(page.total_count, 1);
        assert_eq!(page.items[0].file_name, "external.png");

        let _ = fs::remove_dir_all(&ws);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn scene_folders_are_scanned_with_their_parent_and_relocated_without_touching_it() {
        let ws = temp_workspace("scene-folders");
        let parent = ws.join("out");
        let scene_a = parent.join("창가 오후");
        let scene_b = parent.join("옥상 바람");
        let registered = parent.join("다른 등록 폴더");
        for dir in [&scene_a, &scene_b, &registered] {
            fs::create_dir_all(dir).unwrap();
        }
        let a1 = scene_a.join("1.png");
        let a2 = scene_a.join("2.png");
        let b1 = scene_b.join("1.png");
        let other = registered.join("1.png");
        for path in [&a1, &a2, &b1, &other] {
            write_png(path);
        }
        let split = scene_a.join("소라");
        fs::create_dir_all(scene_a.join("._nai-blue-private")).unwrap();
        fs::create_dir_all(&split).unwrap();
        write_png(&split.join("1.png"));
        write_png(&scene_a.join("._nai-blue-private").join("1.png"));
        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();
        state.scan_folder("folder-other", &registered).unwrap();

        // The caller names scene_a; scene_b is known because a generated image is already indexed there.
        let mut generated = migrated_record("img:b1", &b1, None);
        generated.folder_id = "folder-out".to_string();
        generated.scene_ids = vec!["scene-b".to_string()];
        state.upsert_records(&[generated]).unwrap();
        let first = state
            .scan_folder_with_scenes("folder-out", &parent, &[scene_a.clone(), registered.clone(), parent.join("없는 씬")])
            .unwrap();
        assert_eq!(first.scanned_files, 4, "registered folders and kept originals stay out");
        assert_eq!(state.find_active_image_id_by_path(&b1.to_string_lossy()).unwrap().as_deref(), Some("img:b1"));
        assert!(!parent.join("없는 씬").exists(), "scanning never creates a Scene folder");

        // A deleted file and a deleted Scene folder both turn their rows missing on the next parent scan.
        fs::remove_file(&a2).unwrap();
        fs::remove_dir_all(&scene_b).unwrap();
        let second = state.scan_folder("folder-out", &parent).unwrap();
        assert_eq!(second.marked_missing, 2);

        let renamed = parent.join("창가 저녁");
        let moved = crate::image_file_ops::execute_relocate_folder(
            &state,
            &crate::image_file_ops::RelocateFolderInput {
                folder_id: "folder-out".to_string(),
                old_path: scene_a.to_string_lossy().to_string(),
                new_path: renamed.to_string_lossy().to_string(),
                descendants: vec![],
                scene_folder: true,
            },
        )
        .unwrap();
        assert_eq!(moved.status, "committed");
        assert_eq!(moved.affected_count, 2);
        assert!(moved.pending_folder_sync.is_none());
        assert!(renamed.join("1.png").exists() && !scene_a.exists());
        assert!(state.find_active_image_id_by_path(&renamed.join("1.png").to_string_lossy()).unwrap().is_some());
        // The parent is neither locked nor re-pointed at the Scene folder.
        let third = state.scan_folder("folder-out", &parent).unwrap();
        assert!(!third.skipped_locked);
        assert_eq!((third.added, third.marked_missing), (0, 0));
        let report = crate::image_file_ops::recover_incomplete_journals(&state).unwrap();
        assert!(report.pending_folder_syncs.is_empty());

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn ingest_generated_image_records_real_disk_mtime_preventing_scan_invalidation() {
        let ws = temp_workspace("ingest-real-mtime");
        let folder = ws.join("out");
        fs::create_dir_all(&folder).unwrap();
        let file_path = folder.join("gen.png");
        write_png(&file_path);
        let bytes = fs::read(&file_path).unwrap();

        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();

        let mut rec = migrated_record("img:gen-1", &file_path, None);
        rec.folder_id = "folder-out".to_string();
        rec.prompt = "1girl, cobalt sky".to_string();
        // Deliberately pass a bogus future caller mtimeMs (simulating Date.now() drift).
        rec.mtime_ms = 9_999_999_999_999;
        rec.file_size = 1;

        let ingested = state.ingest_generated_image(&rec, &bytes).unwrap();
        assert!(ingested.thumb_path.is_some());
        assert_eq!(ingested.file_size, bytes.len() as i64);

        let scanned = state.scan_folder("folder-out", &folder).unwrap();
        assert_eq!(scanned.updated, 0);
        assert_eq!(scanned.added, 0);
        let after = state.get_image_by_id(&ingested.id, THUMB_TIER_SM).unwrap().unwrap();
        assert!(after.thumb_path.is_some());
        assert_eq!(after.meta_status, "parsed");

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn file_ops_commit_retires_stale_active_path_owner_across_move_relocate_and_restore() {
        let ws = temp_workspace("stale-owner-file-ops");
        let dir_a = ws.join("folder-a");
        let dir_b = ws.join("folder-b");
        let dir_c = ws.join("folder-c");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();
        let file_a = dir_a.join("shot.png");
        write_png(&file_a);
        let ghost_b = dir_b.join("shot.png");
        let ghost_c = dir_c.join("shot.png");

        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();

        let mut real_row = migrated_record("real-1", &file_a, None);
        real_row.folder_id = "f-a".to_string();
        // Stale active rows claiming ghost_b and ghost_c (deleted externally before rescan).
        let mut stale_b = migrated_record("stale-b", &ghost_b, None);
        stale_b.folder_id = "f-b".to_string();
        let mut stale_c = migrated_record("stale-c", &ghost_c, None);
        stale_c.folder_id = "f-c".to_string();
        state.upsert_records(&[real_row, stale_b, stale_c]).unwrap();

        // 1. Move real-1 into dir_b where stale-b occupies the destination path_key.
        let moved = crate::image_file_ops::execute_move_images(
            &state,
            &["real-1".to_string()],
            "f-b",
            &dir_b,
            None,
        )
        .unwrap();
        assert_eq!(moved.status, "committed");
        assert_eq!(
            state.get_image_by_id("stale-b", THUMB_TIER_SM).unwrap().unwrap().state,
            "missing"
        );

        // 2. Relocate folder dir_b -> dir_c where stale-c occupies ghost_c's path_key.
        let relocated = crate::image_file_ops::execute_relocate_folder(
            &state,
            &crate::image_file_ops::RelocateFolderInput {
                folder_id: "f-b".to_string(),
                old_path: dir_b.to_string_lossy().to_string(),
                new_path: dir_c.to_string_lossy().to_string(),
                descendants: vec![],
                scene_folder: false,
            },
        )
        .unwrap();
        assert_eq!(relocated.status, "pending_folder_sync");
        assert_eq!(
            state.get_image_by_id("stale-c", THUMB_TIER_SM).unwrap().unwrap().state,
            "missing"
        );
        crate::image_file_ops::complete_folder_sync(&state, &relocated.op_id).unwrap();

        // 3. Trash real-1, seed another stale active row at ghost_c, then restore real-1.
        let trash_root = ws.join("trash");
        fs::create_dir_all(&trash_root).unwrap();
        let trashed = crate::image_file_ops::execute_trash_images(
            &state,
            &["real-1".to_string()],
            &trash_root,
        )
        .unwrap();
        assert_eq!(trashed.status, "committed");
        let mut stale_restore = migrated_record("stale-restore", &ghost_c, None);
        stale_restore.folder_id = "f-b".to_string();
        state.upsert_records(&[stale_restore]).unwrap();

        let restored = crate::image_file_ops::execute_restore_trashed_images(
            &state,
            &["real-1".to_string()],
            &dir_c,
        )
        .unwrap();
        assert_eq!(restored.outcomes.len(), 1);
        assert_eq!(
            state.get_image_by_id("real-1", THUMB_TIER_SM).unwrap().unwrap().state,
            "active"
        );
        assert_eq!(
            state.get_image_by_id("stale-restore", THUMB_TIER_SM).unwrap().unwrap().state,
            "missing"
        );

        let _ = fs::remove_dir_all(&ws);
    }
}
