use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Runtime};

use crate::{
    types::{
        validate_transfer_id, CheckpointArgs, CloudflarePairingArgs, CloudflarePairingStatus,
        GalleryExportRequest, GalleryExportResult, GalleryRenameArgs, GalleryRenameResult,
        GenerationAlertArgs, GenerationAlertResult, KeepScreenOnArgs, KeepScreenOnResult,
        RecoveryResult, ScheduleArgs, TransferIdArgs, TransferStatus, TransferTicket,
    },
    AndroidTransferExt, Error, Result,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RegisterListenerPayload {
    event: String,
    handler: Channel<serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoveListenerPayload {
    event: String,
    channel_id: u32,
}

/// Commands validate before invoking Android, making the native plugin an
/// implementation detail behind Tauri's existing permission boundary.
#[tauri::command]
pub async fn schedule<R: Runtime>(
    app: AppHandle<R>,
    ticket: TransferTicket,
) -> Result<TransferStatus> {
    ticket.validate()?;
    app.android_transfer()
        .call("schedule", ScheduleArgs { ticket })
}

#[tauri::command]
pub async fn pause<R: Runtime>(app: AppHandle<R>, transfer_id: String) -> Result<TransferStatus> {
    control(&app, "pause", transfer_id)
}

#[tauri::command]
pub async fn resume<R: Runtime>(app: AppHandle<R>, transfer_id: String) -> Result<TransferStatus> {
    control(&app, "resume", transfer_id)
}

#[tauri::command]
pub async fn cancel<R: Runtime>(app: AppHandle<R>, transfer_id: String) -> Result<TransferStatus> {
    control(&app, "cancel", transfer_id)
}

#[tauri::command]
pub async fn retry<R: Runtime>(app: AppHandle<R>, transfer_id: String) -> Result<TransferStatus> {
    control(&app, "retry", transfer_id)
}

#[tauri::command]
pub async fn checkpoint<R: Runtime>(
    app: AppHandle<R>,
    transfer_id: String,
    checkpoint_bytes: u64,
) -> Result<TransferStatus> {
    validate_transfer_id(&transfer_id)?;
    app.android_transfer().call(
        "checkpoint",
        CheckpointArgs {
            transfer_id,
            checkpoint_bytes,
        },
    )
}

#[tauri::command]
pub async fn status<R: Runtime>(app: AppHandle<R>, transfer_id: String) -> Result<TransferStatus> {
    control(&app, "status", transfer_id)
}

#[tauri::command]
pub async fn recover<R: Runtime>(app: AppHandle<R>) -> Result<RecoveryResult> {
    app.android_transfer()
        .call("recover", serde_json::json!({}))
}

/// Pairing material is validated and forwarded once; Kotlin stores only the
/// endpoint/device reference while Android Keystore owns the generated key.
#[tauri::command]
pub async fn configure_cloudflare<R: Runtime>(
    app: AppHandle<R>,
    configuration: CloudflarePairingArgs,
) -> Result<CloudflarePairingStatus> {
    configuration.validate()?;
    app.android_transfer()
        .call("configureCloudflare", configuration)
}

#[tauri::command]
pub async fn export_to_gallery<R: Runtime>(
    app: AppHandle<R>,
    request: GalleryExportRequest,
) -> Result<GalleryExportResult> {
    request.validate()?;
    app.android_transfer().call("exportToGallery", request)
}

#[tauri::command]
pub async fn rename_gallery_export<R: Runtime>(
    app: AppHandle<R>,
    args: GalleryRenameArgs,
) -> Result<GalleryRenameResult> {
    args.validate()?;
    app.android_transfer().call("renameGalleryExport", args)
}

#[tauri::command]
pub async fn set_keep_screen_on<R: Runtime>(
    app: AppHandle<R>,
    args: KeepScreenOnArgs,
) -> Result<KeepScreenOnResult> {
    app.android_transfer().call("setKeepScreenOn", args)
}

#[tauri::command]
pub async fn notify_generation_paused<R: Runtime>(
    app: AppHandle<R>,
    args: GenerationAlertArgs,
) -> Result<GenerationAlertResult> {
    args.validate()?;
    app.android_transfer()
        .call("notifyGenerationPaused", args)
}

#[tauri::command]
pub async fn cancel_generation_alert<R: Runtime>(app: AppHandle<R>) -> Result<KeepScreenOnResult> {
    app.android_transfer()
        .call("cancelGenerationAlert", serde_json::json!({}))
}

#[tauri::command]
pub async fn register_listener<R: Runtime>(
    app: AppHandle<R>,
    event: String,
    handler: Channel<serde_json::Value>,
) -> Result<()> {
    if event != "app-lifecycle" {
        return Err(Error::invalid());
    }
    let _: serde_json::Value = app.android_transfer().call(
        "registerListener",
        RegisterListenerPayload { event, handler },
    )?;
    Ok(())
}

#[tauri::command]
pub async fn remove_listener<R: Runtime>(
    app: AppHandle<R>,
    event: String,
    channel_id: u32,
) -> Result<()> {
    if event != "app-lifecycle" {
        return Err(Error::invalid());
    }
    let _: serde_json::Value = app.android_transfer().call(
        "removeListener",
        RemoveListenerPayload { event, channel_id },
    )?;
    Ok(())
}

fn control<R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
    transfer_id: String,
) -> Result<TransferStatus> {
    validate_transfer_id(&transfer_id)?;
    app.android_transfer()
        .call(command, TransferIdArgs { transfer_id })
}
