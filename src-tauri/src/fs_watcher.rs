//! Native change notification for registered image folders and the agent inbox.
//! Emitted payloads carry opaque folder ids only, never filesystem paths.
// Non-Windows builds keep only the fail-loud stubs, so the shared watch helpers go unused there.
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use crate::image_file_ops::assert_within_authorized_roots_allow_long;
use crate::image_index::{is_supported_image_file_name, normalize_path_key, ImageIndexState};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub const FOLDER_DEBOUNCE: Duration = Duration::from_millis(300);
pub const FOLDER_MAX_COALESCE: Duration = Duration::from_millis(1500);
pub const INBOX_DEBOUNCE: Duration = Duration::from_millis(25);
const INBOX_MAX_COALESCE: Duration = Duration::from_millis(200);
const LOCKED_RETRY_DELAY: Duration = Duration::from_millis(400);
// A relocation keeps its folders locked until the renderer finishes `complete_folder_sync`,
// so one retry is not enough; this bounds the wait to about six seconds.
const LOCKED_RETRY_LIMIT: u32 = 15;
const PASS1_BATCH: usize = 200;
const FOLDER_BUFFER_BYTES: usize = 64 * 1024;
const INBOX_BUFFER_BYTES: usize = 16 * 1024;

const ACTION_ADDED: u32 = 1;
const ACTION_REMOVED: u32 = 2;
const ACTION_MODIFIED: u32 = 3;
const ACTION_RENAMED_OLD_NAME: u32 = 4;
const ACTION_RENAMED_NEW_NAME: u32 = 5;

const NOTIFY_FILE_NAME: u32 = 0x1;
const NOTIFY_DIR_NAME: u32 = 0x2;
const NOTIFY_SIZE: u32 = 0x8;
const NOTIFY_LAST_WRITE: u32 = 0x10;

const ERROR_OPERATION_ABORTED: u32 = 995;
const ERROR_IO_INCOMPLETE: u32 = 996;
const ERROR_NOTIFY_ENUM_DIR: u32 = 1022;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderWatchTarget {
    pub folder_id: String,
    pub folder_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderWatchStatus {
    pub folder_id: String,
    /// "watching" | "unsupported" | "error"
    pub status: String,
    /// "network-unc" | "network-drive" | "unsupported-drive" | "platform-unsupported" | "os-watch-error"
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImageIndexChangedEvent {
    pub folder_ids: Vec<String>,
    pub added: usize,
    pub updated: usize,
    pub relinked: usize,
    pub marked_missing: usize,
    pub overflow_recovered: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchEvent {
    Changed(ImageIndexChangedEvent),
    Status(FolderWatchStatus),
}

pub type WatchEventSink = Arc<dyn Fn(WatchEvent) + Send + Sync>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // A guard dropped during a panic must still be able to restore watches.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn folder_status(folder_id: &str, status: &str, reason: Option<&str>) -> FolderWatchStatus {
    FolderWatchStatus {
        folder_id: folder_id.to_string(),
        status: status.to_string(),
        reason: reason.map(str::to_string),
    }
}

fn paths_overlap(a: &str, b: &str) -> bool {
    a == b || a.starts_with(&format!("{b}/")) || b.starts_with(&format!("{a}/"))
}

fn is_unc_path(raw: &str) -> bool {
    let unified = raw.replace('\\', "/");
    if unified.len() >= 8 && unified[..8].eq_ignore_ascii_case("//?/unc/") {
        return true;
    }
    unified.starts_with("//") && !unified.starts_with("//?/") && !unified.starts_with("//./")
}

#[cfg(target_os = "windows")]
fn drive_root(raw: &str) -> Option<String> {
    let local = raw
        .strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))
        .unwrap_or(raw);
    let bytes = local.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        Some(format!("{}:\\", bytes[0] as char))
    } else {
        None
    }
}

/// Fails loudly for folders the OS cannot reliably watch, before any handle is opened.
/// A UNC path is rejected from its text alone so the check never touches the network.
pub fn classify_watchability(path: &Path) -> Result<(), (&'static str, &'static str)> {
    let raw = path.to_string_lossy();
    if is_unc_path(&raw) {
        return Err(("unsupported", "network-unc"));
    }
    #[cfg(target_os = "windows")]
    {
        const DRIVE_UNKNOWN: u32 = 0;
        const DRIVE_NO_ROOT_DIR: u32 = 1;
        const DRIVE_REMOTE: u32 = 4;
        const DRIVE_CDROM: u32 = 5;
        let Some(root) = drive_root(&raw) else {
            return Err(("unsupported", "unsupported-drive"));
        };
        match native::drive_type(&root) {
            DRIVE_REMOTE => Err(("unsupported", "network-drive")),
            DRIVE_UNKNOWN | DRIVE_NO_ROOT_DIR | DRIVE_CDROM => {
                Err(("unsupported", "unsupported-drive"))
            }
            _ => Ok(()),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(("unsupported", "platform-unsupported"))
    }
}

/// Temp and transaction files written before an atomic rename into the final name.
pub(crate) fn is_transient_artifact_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".tmp")
        || lower.ends_with(".part")
        || lower.ends_with(".crdownload")
        || lower.starts_with(".nai-blue-txn-")
        || lower.starts_with(".naiblue.")
}

fn base_name(name: &str) -> &str {
    name.rsplit(['\\', '/']).next().unwrap_or(name)
}

fn folder_event_is_relevant(dir: &Path, action: u32, name: &str) -> bool {
    let base = base_name(name);
    if base.is_empty() || is_transient_artifact_name(base) {
        return false;
    }
    if is_supported_image_file_name(base) {
        return true;
    }
    match action {
        // A removed entry can no longer be inspected; an extensionless name is taken as a directory.
        ACTION_REMOVED | ACTION_RENAMED_OLD_NAME => !base.contains('.'),
        ACTION_RENAMED_NEW_NAME => fs::symlink_metadata(dir.join(name))
            .map(|meta| meta.is_dir())
            .unwrap_or(false),
        _ => false,
    }
}

fn inbox_event_is_relevant(_dir: &Path, action: u32, name: &str) -> bool {
    matches!(
        action,
        ACTION_ADDED | ACTION_MODIFIED | ACTION_RENAMED_NEW_NAME
    ) && base_name(name).ends_with(".ready.json")
}

#[derive(Debug, PartialEq, Eq)]
enum Completion {
    Records(usize),
    Overflow,
    Pending,
    Stopped,
    Failed(u32),
}

/// A successful read with zero bytes means the kernel buffer overflowed and the records were dropped.
fn classify_completion(ok: bool, last_error: u32, bytes: u32) -> Completion {
    if ok {
        return if bytes == 0 {
            Completion::Overflow
        } else {
            Completion::Records(bytes as usize)
        };
    }
    match last_error {
        ERROR_NOTIFY_ENUM_DIR => Completion::Overflow,
        ERROR_IO_INCOMPLETE => Completion::Pending,
        ERROR_OPERATION_ABORTED => Completion::Stopped,
        code => Completion::Failed(code),
    }
}

/// Parses `FILE_NOTIFY_INFORMATION` records without assuming the buffer is well formed.
fn parse_notify_records(buf: &[u8]) -> Vec<(u32, String)> {
    let read_u32 = |at: usize| u32::from_le_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]);
    let mut records = Vec::new();
    let mut offset = 0usize;
    while offset + 12 <= buf.len() {
        let next = read_u32(offset) as usize;
        let action = read_u32(offset + 4);
        let name_len = read_u32(offset + 8) as usize;
        let start = offset + 12;
        let Some(end) = start.checked_add(name_len).filter(|end| *end <= buf.len()) else {
            break;
        };
        let units: Vec<u16> = buf[start..end]
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        records.push((action, String::from_utf16_lossy(&units)));
        if next == 0 || next < 12 {
            break;
        }
        let Some(next_offset) = offset.checked_add(next) else {
            break;
        };
        offset = next_offset;
    }
    records
}

/// Coalesces bursts: flushes after `debounce` of quiet, or `max_coalesce` after the first change
/// so continuous writes still flush. An overflow flushes immediately.
struct Debouncer {
    debounce: Duration,
    max_coalesce: Duration,
    first: Option<Instant>,
    last: Option<Instant>,
    overflow: bool,
}

impl Debouncer {
    fn new(debounce: Duration, max_coalesce: Duration) -> Self {
        Self {
            debounce,
            max_coalesce,
            first: None,
            last: None,
            overflow: false,
        }
    }

    fn mark(&mut self, now: Instant, overflow: bool) {
        self.first.get_or_insert(now);
        self.last = Some(now);
        self.overflow |= overflow;
    }

    fn due_at(&self) -> Option<Instant> {
        let (first, last) = (self.first?, self.last?);
        if self.overflow {
            return Some(first);
        }
        Some((last + self.debounce).min(first + self.max_coalesce))
    }

    fn time_until_due(&self, now: Instant) -> Option<Duration> {
        self.due_at().map(|due| due.saturating_duration_since(now))
    }

    fn take_due(&mut self, now: Instant) -> Option<bool> {
        if self.due_at()? <= now {
            self.take()
        } else {
            None
        }
    }

    fn take(&mut self) -> Option<bool> {
        self.first?;
        let overflow = self.overflow;
        self.first = None;
        self.last = None;
        self.overflow = false;
        Some(overflow)
    }
}

#[derive(Clone)]
struct WatchSpec {
    debounce: Duration,
    max_coalesce: Duration,
    buffer_bytes: usize,
    notify_filter: u32,
    relevant: fn(&Path, u32, &str) -> bool,
    on_fault: Option<Arc<dyn Fn() + Send + Sync>>,
}

#[cfg(target_os = "windows")]
mod native {
    use super::{classify_completion, parse_notify_records, Completion, Debouncer, WatchSpec};
    use std::cell::UnsafeCell;
    use std::ffi::OsStr;
    use std::marker::PhantomPinned;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::pin::Pin;
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::Instant;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetDriveTypeW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects, INFINITE,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    struct OwnedHandle(HANDLE);
    // SAFETY: kernel object handles may be waited on and closed from any thread.
    unsafe impl Send for OwnedHandle {}
    unsafe impl Sync for OwnedHandle {}
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    fn manual_reset_event() -> Result<OwnedHandle, String> {
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if handle.is_null() {
            Err(format!("CreateEventW failed ({})", unsafe {
                GetLastError()
            }))
        } else {
            Ok(OwnedHandle(handle))
        }
    }

    pub(super) fn drive_type(root: &str) -> u32 {
        let wide: Vec<u16> = OsStr::new(root).encode_wide().chain(Some(0)).collect();
        unsafe { GetDriveTypeW(wide.as_ptr()) }
    }

    /// The overlapped read and the kernel-written buffer. Pinned (`!Unpin`) on the heap with
    /// `UnsafeCell` wrappers so LLVM `noalias` and shared-reference immutability cannot conflict
    /// with concurrent kernel writes across `watch_loop` ownership transfer. Dropping it cancels
    /// and waits out any armed read before the buffer and directory handle are released.
    struct PendingRead {
        overlapped: UnsafeCell<OVERLAPPED>,
        buffer: Box<[UnsafeCell<u32>]>,
        armed: bool,
        io_event: OwnedHandle,
        dir: OwnedHandle,
        _pin: PhantomPinned,
    }

    // SAFETY: `PendingRead` is owned by a single thread at a time (allocated in `start` and moved
    // once as `Pin<Box<PendingRead>>` into `watch_loop`). The kernel only accesses `overlapped`
    // and `buffer` at their pinned heap addresses while `armed` is true.
    unsafe impl Send for PendingRead {}

    impl PendingRead {
        fn new(buffer_bytes: usize, io_event: OwnedHandle, dir: OwnedHandle) -> Pin<Box<Self>> {
            let word_count = buffer_bytes.div_ceil(4).max(4);
            let buffer = (0..word_count)
                .map(|_| UnsafeCell::new(0u32))
                .collect::<Vec<_>>()
                .into_boxed_slice();
            Box::pin(Self {
                overlapped: UnsafeCell::new(unsafe { std::mem::zeroed() }),
                buffer,
                armed: false,
                io_event,
                dir,
                _pin: PhantomPinned,
            })
        }

        fn overlapped_ptr(&self) -> *mut OVERLAPPED {
            self.overlapped.get()
        }

        fn buffer_byte_len(&self) -> usize {
            self.buffer.len() * std::mem::size_of::<u32>()
        }

        fn set_armed(self: Pin<&mut Self>, value: bool) {
            // SAFETY: `armed` is not structurally pinned and is never accessed by the kernel.
            unsafe { self.get_unchecked_mut().armed = value };
        }

        fn arm(mut self: Pin<&mut Self>, notify_filter: u32) -> Result<(), u32> {
            debug_assert!(!self.armed);
            let ov_ptr = self.overlapped_ptr();
            let buf_ptr = self.buffer.as_ptr() as *mut u32;
            let buf_bytes = self.buffer_byte_len() as u32;
            let dir_handle = self.dir.0;
            let io_event_handle = self.io_event.0;
            unsafe {
                ov_ptr.write(std::mem::zeroed());
                (*ov_ptr).hEvent = io_event_handle;
            }
            let ok = unsafe {
                ReadDirectoryChangesW(
                    dir_handle,
                    buf_ptr.cast(),
                    buf_bytes,
                    0,
                    notify_filter,
                    std::ptr::null_mut(),
                    ov_ptr,
                    None,
                )
            };
            if ok == 0 {
                return Err(unsafe { GetLastError() });
            }
            self.as_mut().set_armed(true);
            Ok(())
        }

        fn completed_records(&self, len: usize) -> Vec<(u32, String)> {
            debug_assert!(!self.armed, "buffer read must occur only after overlapped I/O completes");
            let byte_len = len.min(self.buffer_byte_len());
            let word_count = byte_len.div_ceil(std::mem::size_of::<u32>());
            let mut snapshot = Vec::with_capacity(word_count * std::mem::size_of::<u32>());
            for cell in &self.buffer[..word_count] {
                // SAFETY: `!self.armed` guarantees the kernel has finished writing into `buffer`.
                let word = unsafe { *cell.get() };
                snapshot.extend_from_slice(&word.to_le_bytes());
            }
            snapshot.truncate(byte_len);
            parse_notify_records(&snapshot)
        }
    }

    impl Drop for PendingRead {
        fn drop(&mut self) {
            if self.armed {
                let mut transferred = 0u32;
                let ov_ptr = self.overlapped.get();
                unsafe {
                    CancelIoEx(self.dir.0, ov_ptr);
                    GetOverlappedResult(self.dir.0, ov_ptr, &mut transferred, 1);
                }
                self.armed = false;
            }
        }
    }

    /// One directory watch on its own thread. `stop` (and `Drop`) returns only after the
    /// pending read is cancelled and every OS handle is closed.
    pub(super) struct DirWatch {
        stop_event: Option<Arc<OwnedHandle>>,
        thread: Option<JoinHandle<()>>,
    }

    impl DirWatch {
        pub(super) fn stop(&mut self) {
            if let Some(event) = &self.stop_event {
                unsafe { SetEvent(event.0) };
            }
            if let Some(handle) = self.thread.take() {
                if handle.thread().id() != thread::current().id() {
                    let _ = handle.join();
                }
            }
            self.stop_event = None;
        }

        #[cfg(test)]
        pub(super) fn is_running(&self) -> bool {
            self.thread
                .as_ref()
                .is_some_and(|handle| !handle.is_finished())
        }
    }

    impl Drop for DirWatch {
        fn drop(&mut self) {
            self.stop();
        }
    }

    pub(super) fn start(
        path: &Path,
        spec: WatchSpec,
        on_dirty: Arc<dyn Fn(bool) + Send + Sync>,
    ) -> Result<DirWatch, String> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let raw = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_LIST_DIRECTORY,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
                std::ptr::null_mut(),
            )
        };
        if raw == INVALID_HANDLE_VALUE {
            return Err(format!("CreateFileW failed ({})", unsafe {
                GetLastError()
            }));
        }
        let dir = OwnedHandle(raw);
        let io_event = manual_reset_event()?;
        let stop_event = Arc::new(manual_reset_event()?);
        let mut read = PendingRead::new(spec.buffer_bytes, io_event, dir);
        read.as_mut()
            .arm(spec.notify_filter)
            .map_err(|code| format!("ReadDirectoryChangesW failed ({code})"))?;
        let thread_stop = Arc::clone(&stop_event);
        let dir_path = path.to_path_buf();
        let thread = thread::Builder::new()
            .name("nai-blue-dir-watch".to_string())
            .spawn(move || watch_loop(read, thread_stop, dir_path, spec, on_dirty))
            .map_err(|e| format!("Failed to start watcher thread: {e}"))?;
        Ok(DirWatch {
            stop_event: Some(stop_event),
            thread: Some(thread),
        })
    }

    fn watch_loop(
        mut read: Pin<Box<PendingRead>>,
        stop: Arc<OwnedHandle>,
        dir: PathBuf,
        spec: WatchSpec,
        on_dirty: Arc<dyn Fn(bool) + Send + Sync>,
    ) {
        let mut debouncer = Debouncer::new(spec.debounce, spec.max_coalesce);
        let mut faulted = false;
        loop {
            let now = Instant::now();
            if let Some(overflow) = debouncer.take_due(now) {
                on_dirty(overflow);
                continue;
            }
            let timeout = debouncer
                .time_until_due(now)
                .map(|wait| (wait.as_millis() as u64).clamp(1, u64::from(INFINITE - 1)) as u32)
                .unwrap_or(INFINITE);
            let handles = [stop.0, read.io_event.0];
            let wait = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, timeout) };
            if wait == WAIT_TIMEOUT {
                continue;
            }
            if wait != WAIT_OBJECT_0 + 1 {
                break;
            }
            let mut transferred = 0u32;
            let ok = unsafe {
                GetOverlappedResult(read.dir.0, read.overlapped_ptr(), &mut transferred, 0)
            } != 0;
            let error = if ok { 0 } else { unsafe { GetLastError() } };
            let completion = classify_completion(ok, error, transferred);
            if completion == Completion::Pending {
                continue;
            }
            read.as_mut().set_armed(false);
            unsafe { ResetEvent(read.io_event.0) };
            match completion {
                Completion::Records(len) => {
                    let now = Instant::now();
                    for (action, name) in read.completed_records(len) {
                        if (spec.relevant)(&dir, action, &name) {
                            debouncer.mark(now, false);
                        }
                    }
                }
                Completion::Overflow => debouncer.mark(Instant::now(), true),
                Completion::Stopped => break,
                Completion::Failed(_) | Completion::Pending => {
                    faulted = true;
                    break;
                }
            }
            if read.as_mut().arm(spec.notify_filter).is_err() {
                faulted = true;
                break;
            }
        }
        if faulted {
            // The handle is dead (folder deleted or moved away): request a rescan and report it.
            debouncer.mark(Instant::now(), true);
        }
        if let Some(overflow) = debouncer.take() {
            on_dirty(overflow);
        }
        if faulted {
            if let Some(on_fault) = &spec.on_fault {
                on_fault();
            }
        }
        drop(read);
    }
}

#[cfg(not(target_os = "windows"))]
mod native {
    use super::WatchSpec;
    use std::path::Path;
    use std::sync::Arc;

    pub(super) struct DirWatch;

    impl DirWatch {
        pub(super) fn stop(&mut self) {}

        #[cfg(test)]
        pub(super) fn is_running(&self) -> bool {
            false
        }
    }

    pub(super) fn start(
        _path: &Path,
        _spec: WatchSpec,
        _on_dirty: Arc<dyn Fn(bool) + Send + Sync>,
    ) -> Result<DirWatch, String> {
        Err("platform-unsupported".to_string())
    }
}

/// Wakes the agent dispatcher when a `*.ready.json` request lands in the inbox.
/// Dropping the handle stops the watch and closes its handles before returning.
pub struct InboxWatchHandle {
    _watch: native::DirWatch,
}

pub fn start_inbox_watcher(
    inbox_dir: PathBuf,
    on_ready: Arc<dyn Fn() + Send + Sync>,
) -> Result<InboxWatchHandle, String> {
    let spec = WatchSpec {
        debounce: INBOX_DEBOUNCE,
        max_coalesce: INBOX_MAX_COALESCE,
        buffer_bytes: INBOX_BUFFER_BYTES,
        notify_filter: NOTIFY_FILE_NAME | NOTIFY_SIZE | NOTIFY_LAST_WRITE,
        relevant: inbox_event_is_relevant,
        on_fault: None,
    };
    let watch = native::start(&inbox_dir, spec, Arc::new(move |_overflow| on_ready()))?;
    Ok(InboxWatchHandle { _watch: watch })
}

enum WorkerMsg {
    Dirty { folder_id: String, overflow: bool },
    Fault { folder_id: String, generation: u64 },
    Shutdown,
}

struct WatchEntry {
    path: PathBuf,
    target_key: String,
    /// Canonical key compared against relocation source/destination.
    watch_key: String,
    watch: Option<native::DirWatch>,
    status: FolderWatchStatus,
    suspended_by: Option<u64>,
    generation: u64,
}

struct Suspension {
    token: u64,
    src_key: String,
    dst_key: String,
}

#[derive(Default)]
struct Inner {
    entries: HashMap<String, WatchEntry>,
    suspensions: Vec<Suspension>,
}

enum ScanOutcome {
    Done,
    Locked,
}

struct Shared {
    inner: Mutex<Inner>,
    sink: Mutex<Option<WatchEventSink>>,
    index: Mutex<Weak<ImageIndexState>>,
    worker_tx: Mutex<Option<Sender<WorkerMsg>>>,
    buffer_bytes: AtomicUsize,
    next_id: AtomicU64,
}

impl Shared {
    fn next_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn emit(&self, event: WatchEvent) {
        let sink = lock(&self.sink).clone();
        if let Some(sink) = sink {
            sink(event);
        }
    }

    fn authorized_roots(&self) -> Option<Vec<PathBuf>> {
        lock(&self.index)
            .upgrade()
            .map(|index| index.authorized_roots_snapshot())
    }

    /// Classifies, authorizes and opens one folder watch. Never panics: a refusal is a status.
    fn open_watch(
        &self,
        folder_id: &str,
        path: &Path,
        roots: Option<&[PathBuf]>,
        generation: u64,
    ) -> (Option<native::DirWatch>, FolderWatchStatus, String) {
        let fallback_key = normalize_path_key(&path.to_string_lossy());
        if let Err((status, reason)) = classify_watchability(path) {
            return (
                None,
                folder_status(folder_id, status, Some(reason)),
                fallback_key,
            );
        }
        let os_error = |key: String| {
            (
                None,
                folder_status(folder_id, "error", Some("os-watch-error")),
                key,
            )
        };
        let Some(roots) = roots else {
            return os_error(fallback_key);
        };
        let Ok(clean) = assert_within_authorized_roots_allow_long(path, roots) else {
            return os_error(fallback_key);
        };
        let watch_key = normalize_path_key(&clean.to_string_lossy());
        match fs::symlink_metadata(&clean) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
            _ => return os_error(watch_key),
        }
        let Some(tx) = lock(&self.worker_tx).clone() else {
            return os_error(watch_key);
        };
        let on_dirty: Arc<dyn Fn(bool) + Send + Sync> = {
            let (tx, folder_id) = (tx.clone(), folder_id.to_string());
            Arc::new(move |overflow| {
                let _ = tx.send(WorkerMsg::Dirty {
                    folder_id: folder_id.clone(),
                    overflow,
                });
            })
        };
        let on_fault: Arc<dyn Fn() + Send + Sync> = {
            let folder_id = folder_id.to_string();
            Arc::new(move || {
                let _ = tx.send(WorkerMsg::Fault {
                    folder_id: folder_id.clone(),
                    generation,
                });
            })
        };
        let spec = WatchSpec {
            debounce: FOLDER_DEBOUNCE,
            max_coalesce: FOLDER_MAX_COALESCE,
            buffer_bytes: self.buffer_bytes.load(Ordering::Relaxed),
            notify_filter: NOTIFY_FILE_NAME | NOTIFY_DIR_NAME | NOTIFY_SIZE | NOTIFY_LAST_WRITE,
            relevant: folder_event_is_relevant,
            on_fault: Some(on_fault),
        };
        match native::start(&clean, spec, on_dirty) {
            Ok(watch) => (
                Some(watch),
                folder_status(folder_id, "watching", None),
                watch_key,
            ),
            Err(_) => os_error(watch_key),
        }
    }

    fn mark_fault(&self, folder_id: &str, generation: u64) {
        let (status, dead) = {
            let mut inner = lock(&self.inner);
            let Some(entry) = inner.entries.get_mut(folder_id) else {
                return;
            };
            if entry.generation != generation || entry.suspended_by.is_some() {
                return;
            }
            entry.status = folder_status(folder_id, "error", Some("os-watch-error"));
            (entry.status.clone(), entry.watch.take())
        };
        drop(dead);
        self.emit(WatchEvent::Status(status));
    }

    fn run_scan(&self, folder_id: &str, overflow: bool) -> ScanOutcome {
        let Some(index) = lock(&self.index).upgrade() else {
            return ScanOutcome::Done;
        };
        let Some(path) = lock(&self.inner)
            .entries
            .get(folder_id)
            .map(|entry| entry.path.clone())
        else {
            return ScanOutcome::Done;
        };
        let result = match index.scan_folder(folder_id, &path) {
            Ok(result) => result,
            Err(_) => return ScanOutcome::Done,
        };
        if result.skipped_locked {
            return ScanOutcome::Locked;
        }
        if result.added > 0 || result.updated > 0 {
            let _ = index.process_pending_metadata_pass1(Some(folder_id), PASS1_BATCH);
        }
        if result.added > 0
            || result.updated > 0
            || result.relinked > 0
            || result.marked_missing > 0
            || overflow
        {
            self.emit(WatchEvent::Changed(ImageIndexChangedEvent {
                folder_ids: vec![folder_id.to_string()],
                added: result.added,
                updated: result.updated,
                relinked: result.relinked,
                marked_missing: result.marked_missing,
                overflow_recovered: overflow,
            }));
        }
        ScanOutcome::Done
    }

    fn resume(&self, token: u64, rewrites: &HashMap<String, PathBuf>) {
        let roots = self.authorized_roots();
        let mut events = Vec::new();
        {
            let mut inner = lock(&self.inner);
            inner
                .suspensions
                .retain(|suspension| suspension.token != token);
            let ids: Vec<String> = inner
                .entries
                .iter()
                .filter(|(_, entry)| entry.suspended_by == Some(token))
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                let generation = self.next_id();
                let Some(entry) = inner.entries.get_mut(&id) else {
                    continue;
                };
                if let Some(new_path) = rewrites.get(&id) {
                    entry.path = new_path.clone();
                    entry.target_key = normalize_path_key(&new_path.to_string_lossy());
                }
                entry.suspended_by = None;
                let path = entry.path.clone();
                let (watch, status, watch_key) =
                    self.open_watch(&id, &path, roots.as_deref(), generation);
                if status != entry.status {
                    events.push(WatchEvent::Status(status.clone()));
                }
                entry.watch = watch;
                entry.status = status;
                entry.watch_key = watch_key;
                entry.generation = generation;
            }
        }
        for event in events {
            self.emit(event);
        }
    }
}

fn worker_loop(shared: Arc<Shared>, rx: Receiver<WorkerMsg>) {
    struct Pending {
        overflow: bool,
        due: Instant,
        locked_attempts: u32,
    }
    let mut pending: HashMap<String, Pending> = HashMap::new();
    loop {
        let now = Instant::now();
        let wait = pending
            .values()
            .map(|p| p.due.saturating_duration_since(now))
            .min();
        let message = match wait {
            Some(wait) => rx.recv_timeout(wait),
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match message {
            Ok(WorkerMsg::Dirty {
                folder_id,
                overflow,
            }) => {
                let now = Instant::now();
                let entry = pending.entry(folder_id).or_insert(Pending {
                    overflow: false,
                    due: now,
                    locked_attempts: 0,
                });
                entry.overflow |= overflow;
                entry.due = entry.due.min(now);
                entry.locked_attempts = 0;
            }
            Ok(WorkerMsg::Fault {
                folder_id,
                generation,
            }) => shared.mark_fault(&folder_id, generation),
            Ok(WorkerMsg::Shutdown) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        let now = Instant::now();
        let due: Vec<String> = pending
            .iter()
            .filter(|(_, p)| p.due <= now)
            .map(|(id, _)| id.clone())
            .collect();
        for folder_id in due {
            let Some(job) = pending.remove(&folder_id) else {
                continue;
            };
            if let ScanOutcome::Locked = shared.run_scan(&folder_id, job.overflow) {
                if job.locked_attempts < LOCKED_RETRY_LIMIT {
                    pending.insert(
                        folder_id,
                        Pending {
                            overflow: job.overflow,
                            due: Instant::now() + LOCKED_RETRY_DELAY,
                            locked_attempts: job.locked_attempts + 1,
                        },
                    );
                }
            }
        }
    }
}

/// Owns the registered-folder watches and the single worker that turns their debounced
/// signals into scans and `image-index:changed` events.
pub struct FolderWatchManager {
    shared: Arc<Shared>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Default for FolderWatchManager {
    fn default() -> Self {
        Self::new()
    }
}

impl FolderWatchManager {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        let shared = Arc::new(Shared {
            inner: Mutex::new(Inner::default()),
            sink: Mutex::new(None),
            index: Mutex::new(Weak::new()),
            worker_tx: Mutex::new(Some(tx)),
            buffer_bytes: AtomicUsize::new(FOLDER_BUFFER_BYTES),
            next_id: AtomicU64::new(0),
        });
        let worker_shared = Arc::clone(&shared);
        let worker = thread::Builder::new()
            .name("nai-blue-watch-scan".to_string())
            .spawn(move || worker_loop(worker_shared, rx))
            .ok();
        if worker.is_none() {
            lock(&shared.worker_tx).take();
        }
        Self {
            shared,
            worker: Mutex::new(worker),
        }
    }

    pub fn set_event_sink(&self, sink: WatchEventSink) {
        *lock(&self.shared.sink) = Some(sink);
    }

    pub(crate) fn bind_index(&self, index: Weak<ImageIndexState>) {
        *lock(&self.shared.index) = index;
    }

    /// Makes the active watches match `targets`, stopping watches for folders no longer listed.
    pub fn sync_watches(&self, targets: &[FolderWatchTarget]) -> Vec<FolderWatchStatus> {
        let roots = self.shared.authorized_roots();
        let mut events = Vec::new();
        let mut statuses = Vec::with_capacity(targets.len());
        let mut stopped = Vec::new();
        {
            let mut inner = lock(&self.shared.inner);
            let wanted: HashSet<&str> = targets.iter().map(|t| t.folder_id.as_str()).collect();
            let removed: Vec<String> = inner
                .entries
                .keys()
                .filter(|id| !wanted.contains(id.as_str()))
                .cloned()
                .collect();
            for id in removed {
                if let Some(entry) = inner.entries.remove(&id) {
                    stopped.push(entry);
                }
            }
            let mut seen = HashSet::new();
            for target in targets {
                if !seen.insert(target.folder_id.as_str()) {
                    continue;
                }
                let id = target.folder_id.as_str();
                let path = PathBuf::from(&target.folder_path);
                let target_key = normalize_path_key(&target.folder_path);
                if let Some(entry) = inner.entries.get(id) {
                    if entry.target_key == target_key
                        && (entry.watch.is_some() || entry.suspended_by.is_some())
                    {
                        statuses.push(entry.status.clone());
                        continue;
                    }
                }
                let previous = inner.entries.remove(id);
                let previous_status = previous.as_ref().map(|entry| entry.status.clone());
                if let Some(prev) = previous {
                    stopped.push(prev);
                }
                let suspended_by = inner
                    .suspensions
                    .iter()
                    .find(|s| {
                        paths_overlap(&target_key, &s.src_key)
                            || paths_overlap(&target_key, &s.dst_key)
                    })
                    .map(|s| s.token);
                let generation = self.shared.next_id();
                let (watch, status, watch_key) = if suspended_by.is_some() {
                    (
                        None,
                        folder_status(id, "watching", None),
                        target_key.clone(),
                    )
                } else {
                    self.shared
                        .open_watch(id, &path, roots.as_deref(), generation)
                };
                if previous_status.as_ref() != Some(&status) {
                    events.push(WatchEvent::Status(status.clone()));
                }
                statuses.push(status.clone());
                inner.entries.insert(
                    id.to_string(),
                    WatchEntry {
                        path,
                        target_key,
                        watch_key,
                        watch,
                        status,
                        suspended_by,
                        generation,
                    },
                );
            }
        }
        drop(stopped);
        for event in events {
            self.shared.emit(event);
        }
        statuses
    }

    pub fn statuses(&self) -> Vec<FolderWatchStatus> {
        let inner = lock(&self.shared.inner);
        let mut list: Vec<FolderWatchStatus> =
            inner.entries.values().map(|e| e.status.clone()).collect();
        list.sort_by(|a, b| a.folder_id.cmp(&b.folder_id));
        list
    }

    /// Stops every watch at, above or below `src_dir`/`dst_dir` and returns once their OS
    /// handles are closed. The guard re-registers them when dropped.
    pub fn suspend_for_relocation(&self, src_dir: &Path, dst_dir: &Path) -> RelocationWatchGuard {
        let src_key = normalize_path_key(&src_dir.to_string_lossy());
        let dst_key = normalize_path_key(&dst_dir.to_string_lossy());
        let token = self.shared.next_id();
        let mut suspended = Vec::new();
        let mut stopping = Vec::new();
        {
            let mut inner = lock(&self.shared.inner);
            for (id, entry) in inner.entries.iter_mut() {
                if entry.suspended_by.is_some() {
                    continue;
                }
                let overlaps = [&entry.watch_key, &entry.target_key]
                    .iter()
                    .any(|key| paths_overlap(key, &src_key) || paths_overlap(key, &dst_key));
                if overlaps {
                    if let Some(watch) = entry.watch.take() {
                        stopping.push(watch);
                    }
                    entry.suspended_by = Some(token);
                    suspended.push((id.clone(), entry.path.clone()));
                }
            }
            inner.suspensions.push(Suspension {
                token,
                src_key,
                dst_key,
            });
        }
        for mut watch in stopping {
            watch.stop();
        }
        RelocationWatchGuard {
            shared: Arc::clone(&self.shared),
            token,
            suspended,
        }
    }

    #[cfg(test)]
    pub(crate) fn set_buffer_bytes_for_test(&self, bytes: usize) {
        self.shared.buffer_bytes.store(bytes, Ordering::Relaxed);
    }

    /// Canonical key of the folder's live OS watch, or `None` when no handle is open.
    #[cfg(test)]
    pub(crate) fn live_watch_key(&self, folder_id: &str) -> Option<String> {
        let inner = lock(&self.shared.inner);
        let entry = inner.entries.get(folder_id)?;
        entry
            .watch
            .as_ref()
            .filter(|watch| watch.is_running())
            .map(|_| entry.watch_key.clone())
    }
}

impl Drop for FolderWatchManager {
    fn drop(&mut self) {
        let entries = std::mem::take(&mut lock(&self.shared.inner).entries);
        drop(entries);
        if let Some(tx) = lock(&self.shared.worker_tx).take() {
            let _ = tx.send(WorkerMsg::Shutdown);
        }
        if let Some(handle) = lock(&self.worker).take() {
            // The last index reference can be released by the worker itself.
            if handle.thread().id() != thread::current().id() {
                let _ = handle.join();
            }
        }
    }
}

/// Holds watches stopped for a folder move. Dropping it re-registers them: at the committed
/// new paths after success, otherwise at the original paths (error, early return or panic).
pub struct RelocationWatchGuard {
    shared: Arc<Shared>,
    token: u64,
    suspended: Vec<(String, PathBuf)>,
}

impl RelocationWatchGuard {
    pub fn commit_relocated_paths(&mut self, rewrites: &[(String, PathBuf)]) {
        for (folder_id, new_path) in rewrites {
            if let Some(slot) = self.suspended.iter_mut().find(|(id, _)| id == folder_id) {
                slot.1 = new_path.clone();
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn suspended_folder_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.suspended.iter().map(|(id, _)| id.clone()).collect();
        ids.sort();
        ids
    }
}

impl Drop for RelocationWatchGuard {
    fn drop(&mut self) {
        let paths: HashMap<String, PathBuf> = self.suspended.iter().cloned().collect();
        self.shared.resume(self.token, &paths);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn records_buffer(records: &[(u32, &str)]) -> Vec<u8> {
        let mut buf = Vec::new();
        for (i, (action, name)) in records.iter().enumerate() {
            let units: Vec<u16> = name.encode_utf16().collect();
            let mut record = Vec::new();
            let name_bytes = units.len() * 2;
            let size = (12 + name_bytes).div_ceil(4) * 4;
            let next = if i + 1 == records.len() {
                0
            } else {
                size as u32
            };
            record.extend_from_slice(&next.to_le_bytes());
            record.extend_from_slice(&action.to_le_bytes());
            record.extend_from_slice(&(name_bytes as u32).to_le_bytes());
            for unit in units {
                record.extend_from_slice(&unit.to_le_bytes());
            }
            record.resize(size, 0);
            buf.extend_from_slice(&record);
        }
        buf
    }

    #[test]
    fn notify_records_parse_and_filter_atomic_write_then_rename() {
        let buf = records_buffer(&[
            (ACTION_ADDED, ".nai-blue-txn-1.tmp"),
            (ACTION_MODIFIED, ".nai-blue-txn-1.tmp"),
            (ACTION_RENAMED_OLD_NAME, ".nai-blue-txn-1.tmp"),
            (ACTION_RENAMED_NEW_NAME, "result.png"),
            (ACTION_ADDED, "결과 이미지.webp"),
        ]);
        let records = parse_notify_records(&buf);
        assert_eq!(records.len(), 5);
        assert_eq!(
            records[3],
            (ACTION_RENAMED_NEW_NAME, "result.png".to_string())
        );
        assert_eq!(records[4].1, "결과 이미지.webp");
        let dir = Path::new("unused");
        let relevant: Vec<&str> = records
            .iter()
            .filter(|(action, name)| folder_event_is_relevant(dir, *action, name))
            .map(|(_, name)| name.as_str())
            .collect();
        assert_eq!(relevant, vec!["result.png", "결과 이미지.webp"]);
        for ignored in [
            "a.part",
            "b.crdownload",
            ".naiblue.swap.x.png",
            "c.png.tmp",
            "notes.txt",
        ] {
            assert!(
                !folder_event_is_relevant(dir, ACTION_ADDED, ignored),
                "{ignored}"
            );
        }
        assert!(folder_event_is_relevant(
            dir,
            ACTION_REMOVED,
            "old-subfolder"
        ));
        assert!(inbox_event_is_relevant(
            dir,
            ACTION_RENAMED_NEW_NAME,
            "req-1.ready.json"
        ));
        assert!(!inbox_event_is_relevant(
            dir,
            ACTION_REMOVED,
            "req-1.ready.json"
        ));
        assert!(!inbox_event_is_relevant(
            dir,
            ACTION_ADDED,
            "req-1.ready.json.tmp"
        ));
        // Truncated buffers stop parsing instead of reading out of bounds.
        assert_eq!(parse_notify_records(&buf[..20]).len(), 0);
    }

    #[test]
    fn completion_classification_treats_notify_enum_dir_and_empty_reads_as_overflow() {
        assert_eq!(
            classify_completion(false, ERROR_NOTIFY_ENUM_DIR, 0),
            Completion::Overflow
        );
        assert_eq!(classify_completion(true, 0, 0), Completion::Overflow);
        assert_eq!(classify_completion(true, 0, 48), Completion::Records(48));
        assert_eq!(
            classify_completion(false, ERROR_OPERATION_ABORTED, 0),
            Completion::Stopped
        );
        assert_eq!(classify_completion(false, 5, 0), Completion::Failed(5));
    }

    #[test]
    fn debouncer_coalesces_bursts_caps_continuous_writes_and_flushes_overflow_immediately() {
        let start = Instant::now();
        let mut d = Debouncer::new(FOLDER_DEBOUNCE, FOLDER_MAX_COALESCE);
        assert_eq!(d.take_due(start), None);
        d.mark(start, false);
        d.mark(start + Duration::from_millis(200), false);
        assert_eq!(d.take_due(start + Duration::from_millis(400)), None);
        assert_eq!(d.take_due(start + Duration::from_millis(500)), Some(false));
        // Continuous writes every 100ms still flush at the 1,500ms cap.
        for step in 0..20 {
            d.mark(start + Duration::from_millis(step * 100), false);
        }
        assert_eq!(d.take_due(start + Duration::from_millis(1400)), None);
        assert_eq!(d.take_due(start + Duration::from_millis(1500)), Some(false));
        d.mark(start, true);
        assert_eq!(d.take_due(start), Some(true));
    }

    #[test]
    fn unc_paths_fail_loud_without_touching_the_network() {
        for unc in [
            r"\\server\share\art",
            "//server/share/art",
            r"\\?\UNC\server\share\art",
        ] {
            assert_eq!(
                classify_watchability(Path::new(unc)),
                Err(("unsupported", "network-unc")),
                "{unc}"
            );
        }
        assert!(paths_overlap("c:/a/b", "c:/a"));
        assert!(paths_overlap("c:/a", "c:/a/b/c"));
        assert!(!paths_overlap("c:/a10", "c:/a"));
    }

    #[cfg(target_os = "windows")]
    mod windows {
        use super::*;
        use crate::image_file_ops::{
            complete_folder_sync, execute_relocate_folder, DescendantFolderSpec,
            RelocateFolderInput,
        };
        use crate::image_index::{ImagePageQuery, UpsertIndexRecordInput};
        use crate::image_thumbs::THUMB_TIER_SM;
        use rusqlite::params;
        use std::sync::atomic::AtomicUsize;

        struct Harness {
            ws: PathBuf,
            state: Arc<ImageIndexState>,
            events: Arc<Mutex<Vec<WatchEvent>>>,
        }

        impl Harness {
            fn new(name: &str) -> Self {
                let raw = std::env::temp_dir().join(format!(
                    "nai-blue-fs-watch-{name}-{}-{}",
                    std::process::id(),
                    crate::image_index::now_epoch_ms()
                ));
                fs::create_dir_all(&raw).unwrap();
                let canonical = raw.canonicalize().unwrap().to_string_lossy().to_string();
                let ws = PathBuf::from(canonical.strip_prefix(r"\\?\").unwrap_or(&canonical));
                let state = Arc::new(
                    ImageIndexState::open(
                        ws.join("index/image-index.sqlite3"),
                        ws.join("cache/thumbs"),
                        vec![ws.clone()],
                        false,
                    )
                    .unwrap(),
                );
                let events = Arc::new(Mutex::new(Vec::new()));
                let sink_events = Arc::clone(&events);
                state
                    .watch_manager
                    .set_event_sink(Arc::new(move |event| lock(&sink_events).push(event)));
                Self { ws, state, events }
            }

            fn dir(&self, rel: &str) -> PathBuf {
                let dir = self.ws.join(rel);
                fs::create_dir_all(&dir).unwrap();
                dir
            }

            fn watch(&self, targets: &[(&str, &Path)]) -> Vec<FolderWatchStatus> {
                let targets: Vec<FolderWatchTarget> = targets
                    .iter()
                    .map(|(id, path)| FolderWatchTarget {
                        folder_id: id.to_string(),
                        folder_path: path.to_string_lossy().to_string(),
                    })
                    .collect();
                self.state.sync_folder_watches(&targets)
            }

            fn wait_changed(
                &self,
                folder_id: &str,
                pred: impl Fn(&ImageIndexChangedEvent) -> bool,
            ) -> ImageIndexChangedEvent {
                let deadline = Instant::now() + Duration::from_secs(8);
                loop {
                    let found = lock(&self.events).iter().find_map(|event| match event {
                        WatchEvent::Changed(changed)
                            if changed.folder_ids == [folder_id] && pred(changed) =>
                        {
                            Some(changed.clone())
                        }
                        _ => None,
                    });
                    if let Some(changed) = found {
                        return changed;
                    }
                    assert!(
                        Instant::now() < deadline,
                        "no change event for {folder_id}: {:?}",
                        lock(&self.events)
                    );
                    thread::sleep(Duration::from_millis(20));
                }
            }

            fn clear_events(&self) {
                lock(&self.events).clear();
            }

            fn file_names(&self, folder_id: &str) -> Vec<String> {
                let conn = self.state.conn.lock().unwrap();
                let mut stmt = conn
                    .prepare("SELECT file_name FROM images WHERE folder_id = ?1 AND state = 'active' ORDER BY file_name")
                    .unwrap();
                let names = stmt
                    .query_map(params![folder_id], |r| r.get::<_, String>(0))
                    .unwrap()
                    .flatten()
                    .collect();
                names
            }
        }

        impl Drop for Harness {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.ws);
            }
        }

        fn write_png(path: &Path) {
            image::RgbImage::from_pixel(40, 24, image::Rgb([20, 120, 220]))
                .save_with_format(path, image::ImageFormat::Png)
                .unwrap();
        }

        fn png_bytes() -> Vec<u8> {
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbImage::from_pixel(40, 24, image::Rgb([20, 120, 220]))
                .write_to(&mut out, image::ImageFormat::Png)
                .unwrap();
            out.into_inner()
        }

        #[test]
        fn atomic_write_then_rename_is_indexed_once_without_tmp_ghost_rows() {
            let h = Harness::new("atomic");
            let out = h.dir("out");
            assert_eq!(
                h.watch(&[("folder-out", &out)]),
                vec![folder_status("folder-out", "watching", None)]
            );
            assert!(h.state.watch_manager.live_watch_key("folder-out").is_some());

            let tmp = out.join(".nai-blue-txn-1.tmp");
            fs::write(&tmp, png_bytes()).unwrap();
            fs::rename(&tmp, out.join("result.png")).unwrap();

            let changed = h.wait_changed("folder-out", |e| e.added == 1);
            assert!(!changed.overflow_recovered);
            assert_eq!(h.file_names("folder-out"), vec!["result.png".to_string()]);
            let ghost_rows: i64 = h
                .state
                .conn
                .lock()
                .unwrap()
                .query_row(
                    "SELECT COUNT(*) FROM images WHERE file_name LIKE '%.tmp'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(ghost_rows, 0);
            // The watcher also ran a bounded Pass 1 for the new file.
            let page = h
                .state
                .query_page(&ImagePageQuery {
                    folder_id: Some("folder-out".to_string()),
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
                })
                .unwrap();
            assert_eq!((page.items[0].width, page.items[0].height), (40, 24));
            // Payloads carry folder ids only.
            let serialized = serde_json::to_string(&changed).unwrap();
            assert!(!serialized.contains(&*out.to_string_lossy().replace('\\', "\\\\")));
            assert!(!serialized.contains("result.png"));
        }

        #[test]
        fn watcher_scan_racing_generated_ingest_leaves_one_active_row() {
            let h = Harness::new("race");
            let out = h.dir("out");
            h.watch(&[("folder-out", &out)]);
            for round in 0..5 {
                let file = out.join(format!("gen-{round}.png"));
                let bytes = png_bytes();
                fs::write(&file, &bytes).unwrap();
                let meta = fs::metadata(&file).unwrap();
                let record = UpsertIndexRecordInput {
                    id: format!("gen-{round}"),
                    folder_id: "folder-out".to_string(),
                    scene_ids: vec!["scene-gen".to_string()],
                    file_name: format!("gen-{round}.png"),
                    file_path: file.to_string_lossy().to_string(),
                    file_size: meta.len() as i64,
                    mtime_ms: 0,
                    created_at: 0,
                    width: 0,
                    height: 0,
                    format: "png".to_string(),
                    content_sha256: None,
                    seed: Some(7),
                    model: "nai-diffusion-4-5-full".to_string(),
                    prompt: "watch race".to_string(),
                    negative_prompt: String::new(),
                    parsed_params_json: None,
                    raw_format: None,
                    source: "app".to_string(),
                    production_run_id: None,
                    production_job_key: None,
                    excluded: false,
                    seen: false,
                    favorite: false,
                    sidecar_path: None,
                    artifact_id: Some(format!("artifact:gen-{round}")),
                    source_job_id: None,
                };
                if round % 2 == 1 {
                    thread::sleep(FOLDER_DEBOUNCE + Duration::from_millis(30));
                }
                h.state.ingest_generated_image(&record, &bytes).unwrap();
            }
            // Let every debounced watcher scan land before counting.
            thread::sleep(FOLDER_MAX_COALESCE + Duration::from_millis(700));
            let conn = h.state.conn.lock().unwrap();
            let (active, distinct, with_artifact): (i64, i64, i64) = conn
                .query_row(
                    "SELECT COUNT(*), COUNT(DISTINCT path_key), SUM(artifact_id IS NOT NULL)
                     FROM images WHERE folder_id = 'folder-out' AND state = 'active'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            assert_eq!((active, distinct, with_artifact), (5, 5, 5));
        }

        #[test]
        fn relocating_a_watched_folder_tree_succeeds_and_rewatches_the_new_paths() {
            let h = Harness::new("relocate");
            let art = h.dir("art");
            let child = h.dir("art/child");
            write_png(&art.join("existing.png"));
            h.state.scan_folder("folder-art", &art).unwrap();
            h.watch(&[("folder-art", &art), ("folder-child", &child)]);
            assert!(h
                .state
                .watch_manager
                .live_watch_key("folder-child")
                .is_some());

            let moved = h.ws.join("art-moved");
            let result = execute_relocate_folder(
                &h.state,
                &RelocateFolderInput {
                    folder_id: "folder-art".to_string(),
                    old_path: art.to_string_lossy().to_string(),
                    new_path: moved.to_string_lossy().to_string(),
                    descendants: vec![DescendantFolderSpec {
                        folder_id: "folder-child".to_string(),
                        old_path: child.to_string_lossy().to_string(),
                    }],
                    scene_folder: false,
                },
            )
            .unwrap();
            assert_eq!(
                result.status, "pending_folder_sync",
                "{:?}",
                result.diagnostic
            );
            assert!(moved.join("child").is_dir() && !art.exists());
            let key = |p: &Path| normalize_path_key(&p.to_string_lossy());
            assert_eq!(
                h.state.watch_manager.live_watch_key("folder-art"),
                Some(key(&moved))
            );
            assert_eq!(
                h.state.watch_manager.live_watch_key("folder-child"),
                Some(key(&moved.join("child")))
            );
            complete_folder_sync(&h.state, &result.op_id).unwrap();

            write_png(&moved.join("dropped.png"));
            h.wait_changed("folder-art", |e| e.added == 1);
            assert_eq!(
                h.file_names("folder-art"),
                vec!["dropped.png".to_string(), "existing.png".to_string()]
            );
            write_png(&moved.join("child").join("nested.png"));
            h.wait_changed("folder-child", |e| e.added == 1);
            assert_eq!(h.file_names("folder-child"), vec!["nested.png".to_string()]);
        }

        fn failed_relocation(
            state: &ImageIndexState,
            src: &Path,
            dst: &Path,
        ) -> Result<(), String> {
            let mut guard = state.suspend_watches_for_relocation(src, dst);
            assert_eq!(guard.suspended_folder_ids(), vec!["folder-art".to_string()]);
            assert_eq!(
                state.watch_manager.live_watch_key("folder-art"),
                None,
                "handle must be closed while suspended"
            );
            Err::<(), String>("simulated move failure".to_string())?;
            guard.commit_relocated_paths(&[("folder-art".to_string(), dst.to_path_buf())]);
            Ok(())
        }

        #[test]
        fn relocation_guard_restores_original_watches_after_error_and_panic() {
            let h = Harness::new("guard");
            let art = h.dir("art");
            let dst = h.ws.join("never-created");
            h.watch(&[("folder-art", &art)]);
            let original = Some(normalize_path_key(&art.to_string_lossy()));

            assert!(failed_relocation(&h.state, &art, &dst).is_err());
            assert_eq!(h.state.watch_manager.live_watch_key("folder-art"), original);

            let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _guard = h.state.suspend_watches_for_relocation(&art, &dst);
                assert_eq!(h.state.watch_manager.live_watch_key("folder-art"), None);
                panic!("simulated panic during folder move");
            }));
            assert!(panicked.is_err());
            assert_eq!(h.state.watch_manager.live_watch_key("folder-art"), original);
            assert_eq!(
                h.state.folder_watch_statuses(),
                vec![folder_status("folder-art", "watching", None)]
            );

            write_png(&art.join("after-restore.png"));
            h.wait_changed("folder-art", |e| e.added == 1);
            assert_eq!(
                h.file_names("folder-art"),
                vec!["after-restore.png".to_string()]
            );
        }

        #[test]
        fn kernel_buffer_overflow_forces_a_rescan_flagged_overflow_recovered() {
            let h = Harness::new("overflow");
            let out = h.dir("out");
            // A record for this long name cannot fit, so the kernel reports an overflow.
            h.state.watch_manager.set_buffer_bytes_for_test(16);
            h.watch(&[("folder-out", &out)]);
            h.clear_events();
            write_png(&out.join("overflow-recovery-image-with-a-deliberately-long-file-name.png"));
            let changed = h.wait_changed("folder-out", |e| e.overflow_recovered);
            assert_eq!(changed.added, 1);
            assert_eq!(h.file_names("folder-out").len(), 1);
        }

        #[test]
        fn network_and_unwatchable_folders_report_fail_loud_statuses() {
            let h = Harness::new("unc");
            let local = h.dir("local");
            let statuses = h.watch(&[
                ("folder-unc", Path::new(r"\\server\share\art")),
                ("folder-missing", &h.ws.join("missing")),
                ("folder-local", &local),
            ]);
            assert_eq!(
                statuses,
                vec![
                    folder_status("folder-unc", "unsupported", Some("network-unc")),
                    folder_status("folder-missing", "error", Some("os-watch-error")),
                    folder_status("folder-local", "watching", None),
                ]
            );
            let pushed: Vec<FolderWatchStatus> = lock(&h.events)
                .iter()
                .filter_map(|event| match event {
                    WatchEvent::Status(status) => Some(status.clone()),
                    _ => None,
                })
                .collect();
            assert_eq!(pushed, statuses);
            // Dropping a folder from the list closes its handle.
            h.watch(&[("folder-unc", Path::new(r"\\server\share\art"))]);
            assert_eq!(h.state.watch_manager.live_watch_key("folder-local"), None);
            assert_eq!(h.state.folder_watch_statuses().len(), 1);
            fs::rename(&local, h.ws.join("local-renamed")).unwrap();
        }

        #[test]
        fn inbox_watcher_wakes_on_atomic_ready_file_and_stops_on_drop() {
            let h = Harness::new("inbox");
            let inbox = h.dir("inbox");
            let hits = Arc::new(AtomicUsize::new(0));
            let counter = Arc::clone(&hits);
            let handle = start_inbox_watcher(
                inbox.clone(),
                Arc::new(move || {
                    counter.fetch_add(1, Ordering::SeqCst);
                }),
            )
            .unwrap();

            let started = Instant::now();
            fs::write(inbox.join(".req-1.tmp"), b"{}").unwrap();
            fs::rename(inbox.join(".req-1.tmp"), inbox.join("req-1.ready.json")).unwrap();
            while hits.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(2) {
                thread::sleep(Duration::from_millis(5));
            }
            let elapsed = started.elapsed();
            assert!(hits.load(Ordering::SeqCst) >= 1);
            assert!(
                elapsed < Duration::from_millis(500),
                "inbox wake took {elapsed:?}"
            );

            drop(handle);
            let after_stop = hits.load(Ordering::SeqCst);
            fs::write(inbox.join("req-2.ready.json"), b"{}").unwrap();
            thread::sleep(Duration::from_millis(150));
            assert_eq!(hits.load(Ordering::SeqCst), after_stop);
            // No directory handle lingers after drop.
            fs::rename(&inbox, h.ws.join("inbox-renamed")).unwrap();
        }
    }
}
