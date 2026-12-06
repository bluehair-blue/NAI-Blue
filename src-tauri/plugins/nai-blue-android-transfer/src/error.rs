use serde::Serialize;

/// Stable, redacted errors connect the Rust command boundary to the UI without
/// exposing native exception text or any rejected ticket value.
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{message}")]
pub struct Error {
    pub code: &'static str,
    pub message: &'static str,
}

impl Error {
    pub(crate) const fn invalid() -> Self {
        Self {
            code: "E_TRANSFER_INVALID",
            message: "Transfer request was rejected",
        }
    }

    pub(crate) const fn unsupported() -> Self {
        Self {
            code: "E_TRANSFER_UNSUPPORTED",
            message: "Android native bridge is unavailable on this platform",
        }
    }

    #[allow(dead_code)]
    pub(crate) const fn native() -> Self {
        Self {
            code: "E_TRANSFER_NATIVE",
            message: "Android native command failed",
        }
    }

    /// Maps a native Kotlin error code onto a fixed, redacted Rust error without
    /// forwarding raw native exception text.
    #[allow(dead_code)]
    pub(crate) fn from_mobile_code(code: Option<&str>) -> Self {
        match code {
            Some("E_EXPORT_INVALID") => Self {
                code: "E_EXPORT_INVALID",
                message: "Gallery export request was rejected",
            },
            Some("E_EXPORT_PERMISSION") => Self {
                code: "E_EXPORT_PERMISSION",
                message: "Permission denied while accessing gallery",
            },
            Some("E_EXPORT_DISK_FULL") => Self {
                code: "E_EXPORT_DISK_FULL",
                message: "Device storage is full",
            },
            Some("E_EXPORT_IO") => Self {
                code: "E_EXPORT_IO",
                message: "Gallery file write failed",
            },
            Some("E_EXPORT_FAILED") => Self {
                code: "E_EXPORT_FAILED",
                message: "Gallery operation failed",
            },
            Some("E_ALERT_INVALID") => Self {
                code: "E_ALERT_INVALID",
                message: "Notification payload was rejected",
            },
            Some("E_TRANSFER_INVALID") => Self::invalid(),
            Some("E_TRANSFER_STATE") => Self {
                code: "E_TRANSFER_STATE",
                message: "Transfer state rejected the requested transition",
            },
            Some("E_TRANSFER_PAIRING") => Self {
                code: "E_TRANSFER_PAIRING",
                message: "Cloudflare pairing failed",
            },
            _ => Self::native(),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;
