use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const MAX_TRANSFER_BYTES: u64 = 8 * 1024 * 1024 * 1024;

/// Only the two already-authorized transport categories cross this bridge; all
/// unrelated long-running work remains controlled by its existing runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TransferKind {
    R2Upload,
    LanBlob,
}

/// This durable ticket contains opaque local references and control metadata;
/// credentials remain in Credential Vault and payload bytes remain on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct TransferTicket {
    pub transfer_id: String,
    pub kind: TransferKind,
    pub resource_ref: String,
    pub credential_ref: String,
    pub peer_device_ref: Option<String>,
    pub content_sha256: String,
    pub size_bytes: u64,
    pub checkpoint_bytes: u64,
    pub user_initiated: bool,
}

impl TransferTicket {
    /// Rust and Kotlin both validate so malformed data is stopped before either
    /// persistence or Android scheduling can observe it.
    pub fn validate(&self) -> Result<()> {
        if !safe_identifier(&self.transfer_id, 96)
            || !safe_reference(&self.resource_ref, "appdata:", 256)
            || !safe_reference(&self.credential_ref, "vault:", 160)
            || self.size_bytes == 0
            || self.size_bytes > MAX_TRANSFER_BYTES
            || self.checkpoint_bytes > self.size_bytes
            || !valid_sha256(&self.content_sha256)
        {
            return Err(Error::invalid());
        }

        match self.kind {
            TransferKind::R2Upload if self.peer_device_ref.is_some() => {
                return Err(Error::invalid())
            }
            TransferKind::LanBlob => match self.peer_device_ref.as_deref() {
                Some(reference) if safe_reference(reference, "device:", 160) => {}
                _ => return Err(Error::invalid()),
            },
            _ => {}
        }

        let mut values = vec![
            self.transfer_id.as_str(),
            self.resource_ref.as_str(),
            self.credential_ref.as_str(),
            self.content_sha256.as_str(),
        ];
        if let Some(peer) = self.peer_device_ref.as_deref() {
            values.push(peer);
        }
        if values.into_iter().any(contains_forbidden_value) {
            return Err(Error::invalid());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TransferState {
    Queued,
    Running,
    Paused,
    Retry,
    Blocked,
    Cancelled,
    Succeeded,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferStatus {
    pub transfer_id: String,
    pub kind: TransferKind,
    pub state: TransferState,
    pub checkpoint_bytes: u64,
    pub size_bytes: u64,
    pub attempt: u32,
    pub next_attempt_at_epoch_ms: u64,
    pub updated_at_epoch_ms: u64,
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryResult {
    pub statuses: Vec<TransferStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduleArgs {
    pub ticket: TransferTicket,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TransferIdArgs {
    pub transfer_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckpointArgs {
    pub transfer_id: String,
    pub checkpoint_bytes: u64,
}

/// The pairing capability is transient command input. It is never part of a
/// durable transfer ticket, status, checkpoint, diagnostic, or command result.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudflarePairingArgs {
    pub credential_ref: String,
    pub endpoint: String,
    pub device_id: String,
    pub pairing_capability: String,
}

impl CloudflarePairingArgs {
    pub fn validate(&self) -> Result<()> {
        let endpoint = url::Url::parse(&self.endpoint).map_err(|_| Error::invalid())?;
        if !safe_reference(&self.credential_ref, "vault:", 160)
            || endpoint.scheme() != "https"
            || endpoint.host_str().is_none()
            || endpoint.username() != ""
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
            || !matches!(endpoint.path(), "" | "/")
            || !safe_identifier(&self.device_id, 96)
            || self.device_id.len() < 8
            || self.pairing_capability.len() < 32
            || self.pairing_capability.len() > 128
            || !self
                .pairing_capability
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        {
            return Err(Error::invalid());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudflarePairingStatus {
    pub credential_ref: String,
    pub device_id: String,
    pub configured: bool,
}

pub const MAX_GALLERY_EXPORT_BATCH: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct GalleryExportItem {
    /// Relative path inside Android `$APPDATA` (`Context.dataDir`), e.g. `NAI_Blue_Output/scene/shot.png`.
    pub relative_path: String,
    /// Optional album subfolder appended under `Pictures/NAI Blue/`.
    pub album_subdir: Option<String>,
    /// Target filename in gallery, e.g. `shot.png`.
    pub display_name: String,
    /// Allowed image MIME type (`image/png`, `image/webp`, `image/jpeg`).
    pub mime_type: String,
}

impl GalleryExportItem {
    pub fn validate(&self) -> Result<()> {
        if !safe_appdata_relative_path(&self.relative_path, 512)
            || !safe_gallery_filename(&self.display_name)
            || !matches!(
                self.mime_type.as_str(),
                "image/png" | "image/webp" | "image/jpeg"
            )
        {
            return Err(Error::invalid());
        }
        if let Some(subdir) = self.album_subdir.as_deref() {
            if !subdir.is_empty() && !safe_album_subdir(subdir) {
                return Err(Error::invalid());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct GalleryExportRequest {
    pub items: Vec<GalleryExportItem>,
}

impl GalleryExportRequest {
    pub fn validate(&self) -> Result<()> {
        if self.items.is_empty() || self.items.len() > MAX_GALLERY_EXPORT_BATCH {
            return Err(Error::invalid());
        }
        for item in &self.items {
            item.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryExportedItem {
    pub relative_path: String,
    pub original_display_name: String,
    pub saved_display_name: String,
    pub album_path: String,
    pub media_uri: Option<String>,
    pub was_duplicate: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryExportFailedItem {
    pub relative_path: String,
    pub display_name: String,
    pub code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryExportResult {
    pub exported: Vec<GalleryExportedItem>,
    pub failed: Vec<GalleryExportFailedItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct GalleryRenameArgs {
    pub media_uri: String,
    pub new_display_name: String,
}

impl GalleryRenameArgs {
    pub fn validate(&self) -> Result<()> {
        if !safe_media_image_uri(&self.media_uri) || !safe_gallery_filename(&self.new_display_name)
        {
            return Err(Error::invalid());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryRenameResult {
    pub media_uri: String,
    pub saved_display_name: String,
    pub renamed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct KeepScreenOnArgs {
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepScreenOnResult {
    pub applied: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GenerationAlertKind {
    BackgroundPaused,
    ErrorPaused,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct GenerationAlertArgs {
    pub kind: GenerationAlertKind,
    pub title: String,
    pub body: String,
    pub done_count: u32,
    pub total_count: u32,
}

impl GenerationAlertArgs {
    pub fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty()
            || self.title.len() > 160
            || self.body.trim().is_empty()
            || self.body.len() > 360
            || self.title.chars().any(|c| c.is_control())
            || self.body.chars().any(|c| c.is_control() && c != '\n')
        {
            return Err(Error::invalid());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationAlertResult {
    pub delivered: bool,
    pub permission_required: bool,
}

const BLOCKED_APPDATA_ROOTS: &[&str] = &[
    "shared_prefs",
    "databases",
    "cache",
    "code_cache",
    "app_webview",
    "no_backup",
    "lib",
    "oat",
    "backups",
    "logs",
    "spool",
];

fn has_allowed_image_extension(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
}

fn safe_appdata_relative_path(value: &str, max: usize) -> bool {
    if value.is_empty()
        || value.len() > max
        || value.starts_with('/')
        || value.starts_with('\\')
        || value.contains('\\')
        || value.contains("://")
        || value.chars().any(|c| c.is_control())
    {
        return false;
    }
    if value.len() >= 2 && value.as_bytes()[0].is_ascii_alphabetic() && value.as_bytes()[1] == b':'
    {
        return false;
    }
    let segments: Vec<&str> = value.split('/').collect();
    if segments.is_empty()
        || segments
            .iter()
            .any(|seg| seg.is_empty() || *seg == "." || *seg == ".." || seg.starts_with('.'))
    {
        return false;
    }
    let first_lower = segments[0].to_ascii_lowercase();
    if BLOCKED_APPDATA_ROOTS.contains(&first_lower.as_str()) {
        return false;
    }
    let Some(leaf) = segments.last() else {
        return false;
    };
    has_allowed_image_extension(leaf)
}

fn safe_album_subdir(value: &str) -> bool {
    if value.len() > 120
        || value.starts_with('/')
        || value.ends_with('/')
        || value.contains('\\')
        || value.contains(':')
        || value.chars().any(|c| c.is_control())
    {
        return false;
    }
    value
        .split('/')
        .all(|seg| !seg.is_empty() && seg != "." && seg != ".." && !seg.starts_with('.'))
}

fn safe_gallery_filename(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 180
        || value.starts_with('.')
        || value.contains('/')
        || value.contains('\\')
        || value.contains("..")
        || value.contains([':', '*', '?', '"', '<', '>', '|'])
        || value.chars().any(|c| c.is_control())
    {
        return false;
    }
    has_allowed_image_extension(value)
}

fn safe_media_image_uri(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("content://media/external/images/media/") else {
        return false;
    };
    !rest.is_empty() && rest.len() <= 24 && rest.bytes().all(|b| b.is_ascii_digit())
}

pub(crate) fn validate_transfer_id(value: &str) -> Result<()> {
    if safe_identifier(value, 96) && !contains_forbidden_value(value) {
        Ok(())
    } else {
        Err(Error::invalid())
    }
}

fn safe_identifier(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b':' | b'_' | b'-' | b'.'))
}

fn safe_reference(value: &str, prefix: &str, max: usize) -> bool {
    let suffix = value.strip_prefix(prefix).unwrap_or_default();
    value.starts_with(prefix)
        && value.len() > prefix.len()
        && value.len() <= max
        && !value.contains("..")
        && !value.contains(['\\', '?', '#', '%'])
        && !suffix.starts_with('/')
        && !(suffix.len() > 2
            && suffix.as_bytes()[0].is_ascii_alphabetic()
            && suffix.as_bytes()[1] == b':'
            && suffix.as_bytes()[2] == b'/')
        && suffix.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b':' | b'_' | b'-' | b'.')
        })
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 71
        && value.starts_with("sha256:")
        && value[7..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn contains_forbidden_value(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let markers = [
        "authorization",
        "bearer ",
        "token=",
        "signed url",
        "x-amz-",
        "thumbnail",
        "base64",
        "data:image",
        "image bytes",
        "file:",
        "://",
    ];
    markers.iter().any(|marker| lower.contains(marker))
        || value.starts_with('/')
        || value.starts_with("\\\\")
        || (value.len() > 2
            && value.as_bytes()[0].is_ascii_alphabetic()
            && value.as_bytes()[1] == b':')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_ticket(kind: TransferKind) -> TransferTicket {
        TransferTicket {
            transfer_id: "transfer:1".into(),
            kind,
            resource_ref: "appdata:transfers/object.bin".into(),
            credential_ref: "vault:r2-primary".into(),
            peer_device_ref: None,
            content_sha256: format!("sha256:{}", "a".repeat(64)),
            size_bytes: 1024,
            checkpoint_bytes: 0,
            user_initiated: true,
        }
    }

    #[test]
    fn accepts_bounded_r2_ticket() {
        assert!(valid_ticket(TransferKind::R2Upload).validate().is_ok());
    }

    #[test]
    fn lan_requires_paired_device_reference() {
        assert!(valid_ticket(TransferKind::LanBlob).validate().is_err());
        let mut ticket = valid_ticket(TransferKind::LanBlob);
        ticket.peer_device_ref = Some("device:paired-1".into());
        assert!(ticket.validate().is_ok());
    }

    #[test]
    fn rejects_network_material_and_absolute_paths() {
        for resource_ref in [
            "appdata:https://example.invalid/object",
            "appdata:C:/private/object",
            "appdata:data:image/png;base64,abc",
            "appdata:object?token=secret",
        ] {
            let mut ticket = valid_ticket(TransferKind::R2Upload);
            ticket.resource_ref = resource_ref.into();
            assert!(ticket.validate().is_err(), "accepted {resource_ref}");
        }
    }

    #[test]
    fn gallery_export_validates_paths_subdirs_and_filenames() {
        let valid = GalleryExportRequest {
            items: vec![GalleryExportItem {
                relative_path: "NAI_Blue_Output/봄 화보/shot_01.png".into(),
                album_subdir: Some("봄 화보".into()),
                display_name: "shot_01.png".into(),
                mime_type: "image/png".into(),
            }],
        };
        assert!(valid.validate().is_ok());

        for bad_path in [
            "/etc/passwd",
            "../escape.png",
            "NAI_Blue_Output/../secret.png",
            "C:/Users/shot.png",
            "file:///data/shot.png",
            "folder\\shot.png",
            "databases/image_index.db",
            "shared_prefs/secret.png",
            "app_webview/Cookies.png",
            "NAI_Blue_Output/metadata.json",
            "NAI_Blue_Output/.hidden/shot.png",
        ] {
            let req = GalleryExportRequest {
                items: vec![GalleryExportItem {
                    relative_path: bad_path.into(),
                    album_subdir: None,
                    display_name: "shot.png".into(),
                    mime_type: "image/png".into(),
                }],
            };
            assert!(req.validate().is_err(), "accepted bad relative_path {bad_path}");
        }

        for bad_subdir in ["../Pictures", "/root", "a/../b", ".hidden", "sub/"] {
            let req = GalleryExportRequest {
                items: vec![GalleryExportItem {
                    relative_path: "NAI_Blue_Output/shot.png".into(),
                    album_subdir: Some(bad_subdir.into()),
                    display_name: "shot.png".into(),
                    mime_type: "image/png".into(),
                }],
            };
            assert!(req.validate().is_err(), "accepted bad album_subdir {bad_subdir}");
        }

        for bad_name in ["../a.png", "a/b.png", "note.txt", ".dot.png", "bad:name.png"] {
            let req = GalleryExportRequest {
                items: vec![GalleryExportItem {
                    relative_path: "NAI_Blue_Output/shot.png".into(),
                    album_subdir: None,
                    display_name: bad_name.into(),
                    mime_type: "image/png".into(),
                }],
            };
            assert!(req.validate().is_err(), "accepted bad display_name {bad_name}");
        }
    }

    #[test]
    fn gallery_rename_and_alert_validation() {
        assert!(GalleryRenameArgs {
            media_uri: "content://media/external/images/media/12345".into(),
            new_display_name: "봄_화보_01.png".into(),
        }
        .validate()
        .is_ok());

        for bad_uri in [
            "content://media/external/file/12345",
            "content://media/external/images/media/",
            "content://media/external/images/media/12345?foo=bar",
            "content://media/external/images/media/12345/",
            "content://media/external/images/media/1234567890123456789012345",
            "content://media/external/images/media/-1",
        ] {
            assert!(
                GalleryRenameArgs {
                    media_uri: bad_uri.into(),
                    new_display_name: "shot.png".into(),
                }
                .validate()
                .is_err(),
                "accepted bad media_uri {bad_uri}"
            );
        }

        assert!(GenerationAlertArgs {
            kind: GenerationAlertKind::BackgroundPaused,
            title: "생성이 일시정지됐어요".into(),
            body: "3 / 10장 완료\n앱을 열어 이어서 생성할 수 있어요.".into(),
            done_count: 3,
            total_count: 10,
        }
        .validate()
        .is_ok());

        for (title, body) in [
            ("   ".to_string(), "ok".to_string()),
            ("ok".to_string(), "   ".to_string()),
            ("a".repeat(161), "ok".to_string()),
            ("ok".to_string(), "b".repeat(361)),
            ("bad\ntitle".to_string(), "ok".to_string()),
            ("ok".to_string(), "bad\rbody".to_string()),
            ("ok".to_string(), "bad\x07body".to_string()),
        ] {
            assert!(
                GenerationAlertArgs {
                    kind: GenerationAlertKind::ErrorPaused,
                    title,
                    body,
                    done_count: 0,
                    total_count: 1,
                }
                .validate()
                .is_err()
            );
        }

        assert_eq!(
            Error::from_mobile_code(Some("E_EXPORT_PERMISSION")).code,
            "E_EXPORT_PERMISSION"
        );
        assert_eq!(
            Error::from_mobile_code(Some("E_UNKNOWN_CUSTOM")).code,
            "E_TRANSFER_NATIVE"
        );
    }
}
