use serde::{Deserialize, Serialize};
use std::path::PathBuf;
mod nai_transport;
mod agent_commands;
mod agent_runtime_identity;
mod app_identity;
mod fs_watcher;
mod image_file_ops;
mod image_index;
mod image_index_commands;
mod image_meta;
mod image_thumbs;
mod novelai_credentials;
mod r2_native;
mod sync_transport;
#[cfg(mobile)]
use tauri::Manager;

#[derive(Debug, Serialize, Deserialize)]
pub struct VerifyTokenResult {
    pub valid: bool,
    pub tier: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AnlasResult {
    pub success: bool,
    pub fixed: Option<i64>,
    pub purchased: Option<i64>,
    pub usage: Option<OpusGenerationUsage>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OpusGenerationUsage {
    pub percent: f64,
    pub is_negative: bool,
    pub time_until_next_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purchased_percent: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct SubscriptionResponse {
    tier: Option<i32>,
    #[serde(rename = "trainingStepsLeft")]
    training_steps_left: Option<TrainingSteps>,
    // Keep the subscription endpoint backward-compatible: malformed or
    // provider-new usage data is ignored without discarding the Anlas balance.
    usage: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct TrainingSteps {
    #[serde(rename = "fixedTrainingStepsLeft")]
    fixed_training_steps_left: Option<i64>,
    #[serde(rename = "purchasedTrainingSteps")]
    purchased_training_steps: Option<i64>,
}

fn parse_opus_generation_usage(value: &serde_json::Value) -> Option<OpusGenerationUsage> {
    let record = value.as_object()?;
    let percent = record.get("percent")?.as_f64()?;
    let is_negative = record.get("isNegative")?.as_bool()?;
    let time_until_next_percent = record.get("timeUntilNextPercent")?.as_f64()?;

    // Preserve a usable quota state when the provider briefly reports signed
    // or overfull percentages; consumers display only the bounded percentage.
    if !percent.is_finite() || !time_until_next_percent.is_finite() || time_until_next_percent < 0.0
    {
        return None;
    }

    Some(OpusGenerationUsage {
        percent: percent.clamp(0.0, 100.0),
        is_negative,
        time_until_next_percent,
        purchased_percent: record
            .get("purchasedPercent")
            .and_then(serde_json::Value::as_f64)
            .filter(|value| value.is_finite())
            .map(|value| value.clamp(0.0, 400.0)),
    })
}

#[cfg(test)]
mod subscription_usage_tests {
    use super::{parse_opus_generation_usage, OpusGenerationUsage, SubscriptionResponse};
    use serde_json::json;

    #[test]
    fn accepts_the_complete_provider_usage_contract() {
        let usage = parse_opus_generation_usage(&json!({
            "percent": 87.5,
            "isNegative": false,
            "timeUntilNextPercent": 143.25,
        }));
        assert_eq!(
            usage,
            Some(OpusGenerationUsage {
                percent: 87.5,
                is_negative: false,
                time_until_next_percent: 143.25,
                purchased_percent: None,
            }),
        );
        assert_eq!(
            serde_json::to_value(usage).expect("usage must serialize"),
            json!({
                "percent": 87.5,
                "isNegative": false,
                "timeUntilNextPercent": 143.25,
            }),
        );
    }

    #[test]
    fn clamps_signed_or_overfull_percentages_without_losing_usage() {
        for (percent, expected) in [(-1.0, 0.0), (101.0, 100.0)] {
            assert_eq!(
                parse_opus_generation_usage(&json!({
                    "percent": percent,
                    "isNegative": percent < 0.0,
                    "timeUntilNextPercent": 1,
                })),
                Some(OpusGenerationUsage {
                    percent: expected,
                    is_negative: percent < 0.0,
                    time_until_next_percent: 1.0,
                    purchased_percent: None,
                }),
            );
        }
    }

    #[test]
    fn keeps_legacy_subscription_responses_valid_without_usage() {
        let response: SubscriptionResponse = serde_json::from_value(json!({
            "tier": 3,
            "trainingStepsLeft": {
                "fixedTrainingStepsLeft": 4,
                "purchasedTrainingSteps": 5,
            },
        }))
        .expect("legacy response must deserialize");

        assert_eq!(response.tier, Some(3));
        assert!(response.usage.is_none());
    }

    #[test]
    fn keeps_extra_usage_separate_from_the_regular_allowance() {
        for (extra, expected) in [(75.0, 75.0), (450.0, 400.0), (-2.0, 0.0)] {
            let parsed = parse_opus_generation_usage(&json!({
                "percent": 0, "isNegative": true, "timeUntilNextPercent": 143.25,
                "purchasedPercent": extra,
            })).expect("regular quota is valid");
            assert_eq!(parsed.percent, 0.0);
            assert_eq!(parsed.purchased_percent, Some(expected));
            assert_eq!(serde_json::to_value(parsed).unwrap()["purchasedPercent"], json!(expected));
        }
        let parsed = parse_opus_generation_usage(&json!({
            "percent": 20, "isNegative": false, "timeUntilNextPercent": 1,
            "purchasedPercent": "invalid",
        })).unwrap();
        assert_eq!(parsed.purchased_percent, None);
    }

    #[test]
    fn ignores_malformed_usage_while_preserving_the_parent_subscription_response() {
        let response: SubscriptionResponse = serde_json::from_value(json!({
            "tier": 3,
            "trainingStepsLeft": {
                "fixedTrainingStepsLeft": 4,
                "purchasedTrainingSteps": 5,
            },
            "usage": {
                "percent": "not-a-number",
                "isNegative": false,
                "timeUntilNextPercent": 1,
            },
        }))
        .expect("usage shape must not invalidate Anlas data");

        assert_eq!(response.tier, Some(3));
        assert_eq!(
            response
                .usage
                .as_ref()
                .and_then(parse_opus_generation_usage),
            None,
        );
    }

    #[test]
    fn rejects_incomplete_or_invalid_usage_without_affecting_the_parent_response() {
        for invalid in [
            json!({ "percent": 50, "isNegative": false }),
            json!({ "percent": 50, "isNegative": "false", "timeUntilNextPercent": 1 }),
            json!({ "percent": 50, "isNegative": false, "timeUntilNextPercent": -1 }),
        ] {
            assert_eq!(parse_opus_generation_usage(&invalid), None);
        }
    }
}

#[tauri::command]
async fn verify_token(token: String) -> VerifyTokenResult {
    let client = reqwest::Client::new();

    let trimmed_token = token.trim();
    // Remove "Bearer " prefix if user pasted it
    let clean_token = if trimmed_token.to_lowercase().starts_with("bearer ") {
        &trimmed_token[7..]
    } else {
        trimmed_token
    };

    let result = client
        .get("https://image.novelai.net/user/subscription")
        .header("Authorization", format!("Bearer {}", clean_token))
        .header("Content-Type", "application/json")
        .send()
        .await;

    match result {
        Ok(response) => {
            let status = response.status();
            if status.is_success() {
                match response.json::<SubscriptionResponse>().await {
                    Ok(data) => {
                        let tier_name = match data.tier {
                            Some(3) => Some("opus".to_string()),
                            Some(2) => Some("scroll".to_string()),
                            Some(1) => Some("tablet".to_string()),
                            _ => Some("paper".to_string()),
                        };
                        VerifyTokenResult {
                            valid: true,
                            tier: tier_name,
                            error: None,
                        }
                    }
                    Err(_) => VerifyTokenResult {
                        valid: false,
                        tier: None,
                        error: Some("응답 형식 오류".to_string()),
                    },
                }
            } else if status.as_u16() == 401 {
                VerifyTokenResult {
                    valid: false,
                    tier: None,
                    error: Some("유효하지 않은 API 토큰".to_string()),
                }
            } else {
                VerifyTokenResult {
                    valid: false,
                    tier: None,
                    error: Some(format!("API 오류: {}", status.as_u16())),
                }
            }
        }
        Err(_) => VerifyTokenResult {
            valid: false,
            tier: None,
            error: Some("네트워크 오류".to_string()),
        },
    }
}

#[tauri::command]
async fn get_anlas_balance(token: String) -> AnlasResult {
    let client = reqwest::Client::new();

    let result = client
        .get("https://image.novelai.net/user/subscription")
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Content-Type", "application/json")
        .send()
        .await;

    match result {
        Ok(response) => {
            if response.status().is_success() {
                match response.json::<SubscriptionResponse>().await {
                    Ok(data) => {
                        let fixed = data
                            .training_steps_left
                            .as_ref()
                            .and_then(|t| t.fixed_training_steps_left);
                        let purchased = data
                            .training_steps_left
                            .as_ref()
                            .and_then(|t| t.purchased_training_steps);
                        AnlasResult {
                            success: true,
                            fixed,
                            purchased,
                            usage: data.usage.as_ref().and_then(parse_opus_generation_usage),
                            error: None,
                        }
                    }
                    Err(_) => AnlasResult {
                        success: false,
                        fixed: None,
                        purchased: None,
                        usage: None,
                        error: Some("응답 형식 오류".to_string()),
                    },
                }
            } else {
                AnlasResult {
                    success: false,
                    fixed: None,
                    purchased: None,
                    usage: None,
                    error: Some(format!("API 오류: {}", response.status().as_u16())),
                }
            }
        }
        Err(_) => AnlasResult {
            success: false,
            fixed: None,
            purchased: None,
            usage: None,
            error: Some("네트워크 오류".to_string()),
        },
    }
}

#[cfg(not(mobile))]
use std::collections::HashMap;
#[cfg(not(mobile))]
use std::sync::Mutex;
use tauri::AppHandle;
#[cfg(not(mobile))]
use tauri::{LogicalPosition, LogicalSize, Manager, Url};

#[cfg(not(mobile))]
struct EmbeddedWebviews {
    webviews: HashMap<String, bool>,
}

#[cfg(not(mobile))]
static EMBEDDED_WEBVIEWS: std::sync::LazyLock<Mutex<EmbeddedWebviews>> =
    std::sync::LazyLock::new(|| {
        Mutex::new(EmbeddedWebviews {
            webviews: HashMap::new(),
        })
    });

#[cfg(not(mobile))]
#[tauri::command]
async fn open_embedded_browser(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    // Close existing embedded browser if any
    let _ = close_embedded_browser(app.clone()).await;

    let parsed_url = Url::parse(&url).map_err(|e| format!("Invalid URL: {}", e))?;

    // Get the main window (not WebviewWindow, but Window for add_child)
    let window = app.get_window("main").ok_or("Main window not found")?;

    // Create a WebviewBuilder for the embedded browser
    let webview_builder = tauri::webview::WebviewBuilder::new(
        "embedded_browser",
        tauri::WebviewUrl::External(parsed_url),
    );

    // Add as child webview within the main window
    window
        .add_child(
            webview_builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|e| format!("Failed to create embedded webview: {}", e))?;

    // Track the webview
    if let Ok(mut store) = EMBEDDED_WEBVIEWS.lock() {
        store.webviews.insert("embedded_browser".to_string(), true);
    }

    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn open_embedded_browser(
    _app: AppHandle,
    _url: String,
    _x: f64,
    _y: f64,
    _width: f64,
    _height: f64,
) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn close_embedded_browser(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview
            .close()
            .map_err(|e| format!("Failed to close: {}", e))?;
    }

    if let Ok(mut store) = EMBEDDED_WEBVIEWS.lock() {
        store.webviews.remove("embedded_browser");
    }

    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn close_embedded_browser(_app: AppHandle) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn navigate_embedded_browser(app: AppHandle, url: String) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        let parsed_url = Url::parse(&url).map_err(|e| format!("Invalid URL: {}", e))?;
        webview
            .navigate(parsed_url)
            .map_err(|e| format!("Navigation failed: {}", e))?;
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn navigate_embedded_browser(_app: AppHandle, _url: String) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn resize_embedded_browser(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview
            .set_position(LogicalPosition::new(x, y))
            .map_err(|e| format!("Position failed: {}", e))?;
        webview
            .set_size(LogicalSize::new(width, height))
            .map_err(|e| format!("Size failed: {}", e))?;
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn resize_embedded_browser(
    _app: AppHandle,
    _x: f64,
    _y: f64,
    _width: f64,
    _height: f64,
) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn show_embedded_browser(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview.show().map_err(|e| format!("Show failed: {}", e))?;
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn show_embedded_browser(_app: AppHandle) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn hide_embedded_browser(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview.hide().map_err(|e| format!("Hide failed: {}", e))?;
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn hide_embedded_browser(_app: AppHandle) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn is_browser_open(app: AppHandle) -> bool {
    app.get_webview("embedded_browser").is_some()
}

#[cfg(mobile)]
#[tauri::command]
async fn is_browser_open(_app: AppHandle) -> bool {
    false
}

#[cfg(not(mobile))]
#[tauri::command]
async fn zoom_embedded_browser(app: AppHandle, zoom_level: f64) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        // Use CSS zoom property via JavaScript
        let js = format!("document.body.style.zoom = '{}';", zoom_level);
        webview
            .eval(&js)
            .map_err(|e| format!("Zoom failed: {}", e))?;
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn zoom_embedded_browser(_app: AppHandle, _zoom_level: f64) -> Result<(), String> {
    Err("Embedded browser is not available on mobile. Use the mobile browser adapter.".to_string())
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    app.exit(0);
}

/// Resolves the directory to authorize without touching the disk (ADR-023). A directory that does not exist
/// yet resolves through its nearest existing ancestor, so a junction in the path is granted by its target.
#[cfg(not(mobile))]
fn resolve_authorizable_directory(requested: &std::path::Path) -> Result<PathBuf, String> {
    use std::path::Component;

    // Windows folds `..` before touching the disk, so a grant could land above the folder the user picked.
    if !requested.is_absolute()
        || requested.parent().is_none()
        || requested.components().any(|part| part == Component::ParentDir)
    {
        return Err("Only a non-root absolute output directory can be authorized.".to_string());
    }
    let mut existing = requested;
    let mut missing = Vec::new();
    while !existing.exists() {
        let (Some(Component::Normal(name)), Some(parent)) = (existing.components().next_back(), existing.parent()) else {
            return Err("The configured output path is not a usable directory.".to_string());
        };
        missing.push(name.to_os_string());
        existing = parent;
    }
    let mut directory = existing
        .canonicalize()
        .map_err(|error| format!("Unable to resolve the output directory: {error}"))?;
    if !directory.is_dir() {
        return Err("The configured output path is not a usable directory.".to_string());
    }
    directory.extend(missing.iter().rev());
    if directory.parent().is_none() {
        return Err("The configured output path is not a usable directory.".to_string());
    }
    Ok(directory)
}

/// Grants file access to an output directory that may not exist yet; only a file write creates it.
/// The persisted-scope plugin records both grants, so later restarts restore them.
#[cfg(not(mobile))]
#[tauri::command]
fn authorize_native_directory(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_fs::FsExt;

    let directory = resolve_authorizable_directory(&PathBuf::from(path.trim()))?;
    // Every Scene owns a folder, so a grant its parent already covers would only grow the persisted scope file.
    let probe = directory.join("nai-blue-scope-probe").join("probe.png");
    let fs_scope = app.fs_scope();
    if !(fs_scope.is_allowed(&directory) && fs_scope.is_allowed(&probe)) {
        fs_scope
            .allow_directory(&directory, true)
            .map_err(|error| format!("Unable to authorize output file access: {error}"))?;
    }
    let asset_scope = app.asset_protocol_scope();
    if !(asset_scope.is_allowed(&directory) && asset_scope.is_allowed(&probe)) {
        asset_scope
            .allow_directory(&directory, true)
            .map_err(|error| format!("Unable to authorize output preview access: {error}"))?;
    }
    if let Some(index) = app.try_state::<image_index_commands::ManagedImageIndex>() {
        // An index root cannot be relocated, which would block renaming a Scene folder.
        if !index.0.is_within_authorized_roots(&directory) {
            index.0.add_authorized_root(directory);
        }
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
fn authorize_native_directory(_app: AppHandle, _path: String) -> Result<(), String> {
    Err("Absolute output directories are unavailable on mobile.".to_string())
}

/// Re-registers saved workspace directories with the image index after a restart.
/// The index keeps its authorized roots in memory only, so folders outside Pictures/AppData
/// lose scan and file-operation access on every boot until they are restored here.
#[cfg(not(mobile))]
#[tauri::command]
fn restore_image_index_authorized_roots(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    use tauri_plugin_fs::FsExt;

    let mut restored = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let requested = PathBuf::from(trimmed);
        // A missing directory is skipped, never created: restoring access must not touch the disk.
        if !requested.is_absolute() || requested.parent().is_none() || !requested.is_dir() {
            continue;
        }
        let Ok(canonical) = requested.canonicalize() else {
            continue;
        };
        if !canonical.is_dir() || canonical.parent().is_none() {
            continue;
        }
        if !seen.insert(canonical.to_string_lossy().to_lowercase()) {
            continue;
        }

        // A nested probe only matches a recursive grant; a non-recursive grant on the parent
        // would otherwise report the directory itself as allowed while its files are not.
        // Skipping an already-covered path keeps the persisted scope files from being rewritten every boot.
        let probe = canonical.join("nai-blue-scope-probe").join("probe.png");
        let fs_scope = app.fs_scope();
        if !(fs_scope.is_allowed(&canonical) && fs_scope.is_allowed(&probe))
            && fs_scope.allow_directory(&canonical, true).is_err()
        {
            continue;
        }
        let asset_scope = app.asset_protocol_scope();
        if !(asset_scope.is_allowed(&canonical) && asset_scope.is_allowed(&probe))
            && asset_scope.allow_directory(&canonical, true).is_err()
        {
            continue;
        }

        if let Some(index) = app.try_state::<image_index_commands::ManagedImageIndex>() {
            index.0.add_authorized_root(canonical.clone());
        }
        let display = canonical.to_string_lossy();
        restored.push(match display.strip_prefix(r"\\?\UNC\") {
            Some(rest) => format!(r"\\{rest}"),
            None => display.strip_prefix(r"\\?\").unwrap_or(&display).to_string(),
        });
    }
    Ok(restored)
}

#[cfg(mobile)]
#[tauri::command]
fn restore_image_index_authorized_roots(
    _app: AppHandle,
    _paths: Vec<String>,
) -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

fn commit_sibling_if_absent_paths(
    temporary: &std::path::Path,
    final_path: &std::path::Path,
) -> Result<&'static str, String> {
    let temporary = temporary
        .canonicalize()
        .map_err(|error| format!("Unable to resolve staged output: {error}"))?;
    let temporary_parent = temporary
        .parent()
        .ok_or_else(|| "Staged output has no parent directory.".to_string())?;
    let final_parent = final_path
        .parent()
        .ok_or_else(|| "Final output has no parent directory.".to_string())?
        .canonicalize()
        .map_err(|error| format!("Unable to resolve final output directory: {error}"))?;
    let temporary_name = temporary
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Staged output filename is invalid.".to_string())?;
    if temporary_parent != final_parent
        || !temporary_name.starts_with(".nai-blue-txn-")
        || !temporary_name.ends_with(".tmp")
    {
        return Err("No-replace publication requires a safe sibling transaction file.".to_string());
    }
    let final_name = final_path
        .file_name()
        .ok_or_else(|| "Final output filename is invalid.".to_string())?;
    let resolved_final = final_parent.join(final_name);
    #[cfg(target_os = "android")]
    {
        commit_sibling_if_absent_via_create_new(&temporary, &resolved_final)
    }
    #[cfg(not(target_os = "android"))]
    match std::fs::hard_link(&temporary, &resolved_final) {
        Ok(()) => {
            // The link is the atomic publication point. A leftover temp is safe
            // and remains journal-owned if cleanup is interrupted.
            let _ = std::fs::remove_file(&temporary);
            Ok("committed")
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok("destination-exists"),
        Err(error) => Err(format!(
            "Unable to publish output without replacement: {error}"
        )),
    }
}

#[cfg(any(target_os = "android", test))]
fn commit_sibling_if_absent_via_create_new(
    temporary: &std::path::Path,
    resolved_final: &std::path::Path,
) -> Result<&'static str, String> {
    use std::fs::OpenOptions;
    use std::sync::{Mutex, OnceLock};

    static ANDROID_COMMIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = ANDROID_COMMIT_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "Android output publication lock is poisoned.".to_string())?;

    // Android SELinux denies link(2) for untrusted_app; O_CREAT|O_EXCL reserves the
    // final name atomically before rename replaces the 0-byte placeholder.
    match OpenOptions::new().write(true).create_new(true).open(resolved_final) {
        Ok(placeholder) => drop(placeholder),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Ok("destination-exists");
        }
        Err(error) => {
            return Err(format!(
                "Unable to reserve output without replacement: {error}"
            ));
        }
    }
    if let Err(error) = std::fs::rename(temporary, resolved_final) {
        let _ = std::fs::remove_file(resolved_final);
        return Err(format!(
            "Unable to publish output without replacement: {error}"
        ));
    }
    Ok("committed")
}

#[tauri::command]
fn commit_native_sibling_if_absent(
    app: AppHandle,
    temporary_path: String,
    final_path: String,
) -> Result<&'static str, String> {
    use tauri_plugin_fs::FsExt;

    let temporary = PathBuf::from(temporary_path);
    let final_path = PathBuf::from(final_path);
    if !temporary.is_absolute() || !final_path.is_absolute() {
        return Err("No-replace publication requires absolute scoped paths.".to_string());
    }
    let scoped_temporary = temporary
        .canonicalize()
        .map_err(|error| format!("Unable to resolve staged output: {error}"))?;
    let scoped_final_parent = final_path
        .parent()
        .ok_or_else(|| "Final output has no parent directory.".to_string())?
        .canonicalize()
        .map_err(|error| format!("Unable to resolve final output directory: {error}"))?;
    let scoped_final = scoped_final_parent.join(
        final_path
            .file_name()
            .ok_or_else(|| "Final output filename is invalid.".to_string())?,
    );
    let scope = app.fs_scope();
    let scope_allowed = scope.is_allowed(&scoped_temporary) && scope.is_allowed(&scoped_final);
    #[cfg(target_os = "android")]
    let allowed = scope_allowed
        || app
            .path()
            .app_data_dir()
            .and_then(|dir| dir.canonicalize().map_err(tauri::Error::Io))
            .map(|app_data| {
                scoped_temporary.starts_with(&app_data) && scoped_final_parent.starts_with(&app_data)
            })
            .unwrap_or(false);
    #[cfg(not(target_os = "android"))]
    let allowed = scope_allowed;
    if !allowed {
        return Err("No-replace publication path is outside the filesystem scope.".to_string());
    }
    commit_sibling_if_absent_paths(&scoped_temporary, &scoped_final)
}

#[cfg(test)]
mod no_replace_output_tests {
    use super::{commit_sibling_if_absent_paths, commit_sibling_if_absent_via_create_new};

    #[test]
    fn commits_once_and_preserves_external_destination_bytes() {
        let root = std::env::temp_dir().join(format!("nai-blue-no-replace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("test directory");
        let temporary = root.join(".nai-blue-txn-1234567890ab-image.tmp");
        let final_path = root.join("result.png");
        std::fs::write(&temporary, b"first").expect("staged bytes");
        assert_eq!(
            commit_sibling_if_absent_paths(&temporary, &final_path).unwrap(),
            "committed"
        );
        assert_eq!(std::fs::read(&final_path).unwrap(), b"first");

        std::fs::write(&temporary, b"second").expect("second staged bytes");
        assert_eq!(
            commit_sibling_if_absent_paths(&temporary, &final_path).unwrap(),
            "destination-exists"
        );
        assert_eq!(std::fs::read(&final_path).unwrap(), b"first");
        assert_eq!(std::fs::read(&temporary).unwrap(), b"second");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn android_create_new_commit_preserves_existing_destination_bytes() {
        let root = std::env::temp_dir().join(format!("nai-blue-android-no-replace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("test directory");
        let temporary = root.join(".nai-blue-txn-abcdef123456-image.tmp");
        let final_path = root.join("result.png");
        std::fs::write(&temporary, b"first").expect("staged bytes");
        assert_eq!(
            commit_sibling_if_absent_via_create_new(&temporary, &final_path).unwrap(),
            "committed"
        );
        assert_eq!(std::fs::read(&final_path).unwrap(), b"first");
        assert!(!temporary.exists());

        std::fs::write(&temporary, b"second").expect("second staged bytes");
        assert_eq!(
            commit_sibling_if_absent_via_create_new(&temporary, &final_path).unwrap(),
            "destination-exists"
        );
        assert_eq!(std::fs::read(&final_path).unwrap(), b"first");
        assert_eq!(std::fs::read(&temporary).unwrap(), b"second");
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(all(test, not(mobile)))]
mod directory_authorization_tests {
    use super::resolve_authorizable_directory;

    #[test]
    fn resolving_a_directory_never_creates_it() {
        let root = std::env::temp_dir().join(format!("nai-blue-authorize-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let scene = root.join("새 폴더").join("새 씬 1");

        let resolved = resolve_authorizable_directory(&scene).unwrap();
        assert!(resolved.ends_with("새 폴더/새 씬 1"));
        assert!(!root.join("새 폴더").exists());
        // The grant must match the canonical path once the first image creates the folder.
        std::fs::create_dir_all(&scene).unwrap();
        assert_eq!(resolved, scene.canonicalize().unwrap());
        assert_eq!(resolve_authorizable_directory(&scene).unwrap(), resolved);

        let file = root.join("image.png");
        std::fs::write(&file, b"x").unwrap();
        assert!(resolve_authorizable_directory(&file).is_err());
        assert!(resolve_authorizable_directory(&file.join("inside")).is_err());
        assert!(resolve_authorizable_directory(&root.join("missing").join("..").join("..")).is_err());
        assert!(resolve_authorizable_directory(std::path::Path::new("relative")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}

const DIAGNOSTIC_LOG_MAX_BYTES: usize = 16 * 1024;

fn contains_unredacted_diagnostic_payload(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Array(items) => items.iter().any(contains_unredacted_diagnostic_payload),
        serde_json::Value::Object(record) => record.iter().any(|(key, item)| {
            let normalized = key.to_ascii_lowercase();
            matches!(
                normalized.as_str(),
                "responsebody" | "imagedata" | "imagebytes" | "base64" | "binary"
            ) || contains_unredacted_diagnostic_payload(item)
        }),
        serde_json::Value::String(text) => {
            let normalized = text.to_ascii_lowercase();
            normalized.contains("data:image")
                || normalized.contains("x-amz-signature=")
                || normalized.contains("x-amz-credential=")
        }
        _ => false,
    }
}

/// The frontend submits an already-redacted DiagnosticEvent. This command keeps
/// the production file target structured and rejects image/provider payloads
/// instead of forwarding arbitrary console data into a durable log.
#[tauri::command]
fn record_diagnostic_event(event: serde_json::Value) -> Result<(), String> {
    let record = event
        .as_object()
        .ok_or_else(|| "Invalid diagnostic event".to_string())?;
    if record.get("schemaVersion") != Some(&serde_json::Value::from(1))
        || !record.contains_key("redactedDeveloperMessage")
        || contains_unredacted_diagnostic_payload(&event)
    {
        return Err("Diagnostic event did not satisfy the redacted schema".to_string());
    }

    let serialized = serde_json::to_string(&event)
        .map_err(|_| "Unable to serialize diagnostic event".to_string())?;
    if serialized.len() > DIAGNOSTIC_LOG_MAX_BYTES {
        return Err("Diagnostic event exceeded the bounded log size".to_string());
    }

    log::error!(target: "nai_blue_diagnostic", "{}", serialized);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    builder = builder
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .manage(nai_transport::NaiTransportState::default())
        // Secure LAN transport state joins the explicit Tauri commands to the
        // live TLS listeners and nonsecret journal. Stronghold remains the only
        // durable authority for CA/client private bundles supplied per command.
        .manage(sync_transport::SyncTransportState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        // The tracked Android scheduler owns notification/control lifecycle;
        // its executor remains unavailable until the process-safe transfer gate closes.
        .plugin(tauri_plugin_nai_blue_android_transfer::init())
        // Production file logging intentionally accepts only the structured,
        // redacted diagnostic target emitted by record_diagnostic_event.
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("diagnostics".to_string()),
                    },
                ))
                .level(log::LevelFilter::Error)
                .filter(|metadata| metadata.target() == "nai_blue_diagnostic")
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .build(),
        );

    let context = tauri::generate_context!();
    app_identity::init(&context.config().identifier)
        .expect("unsupported NAI Blue application identifier");
    let is_qa_build = app_identity::is_qa_build().expect("application identity initialized");

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
    {
        // Workaround for keyring =4.1.4: v1::Entry::new uses an AtomicBool CAS without waiting
        // for the winning thread to finish set_default_store(), causing transient NoDefaultStore
        // when concurrent Tauri commands run at startup. Remove once keyring synchronizes store init.
        if let Err(err) = keyring::Entry::new("blue.bluehair.naiblue.init", "init") {
            log::warn!("failed to pre-initialize OS keyring default store: {err}");
        }
    }

    #[cfg(not(mobile))]
    if !is_qa_build {
        // The updater process consumes this argument after Tauri exits. NSIS
        // requires /D to be last; perMachine mode deliberately avoids Tauri's
        // multi-user initializer, which otherwise overwrites this directory.
        #[cfg(target_os = "windows")]
        let updater_builder = match std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(|parent| parent.display().to_string()))
        {
            Some(install_directory) => tauri_plugin_updater::Builder::new()
                .installer_arg(format!("/D={install_directory}")),
            None => tauri_plugin_updater::Builder::new(),
        };
        #[cfg(not(target_os = "windows"))]
        let updater_builder = tauri_plugin_updater::Builder::new();

        builder = builder.plugin(updater_builder.build());
    }

    builder
        .invoke_handler(tauri::generate_handler![
            agent_commands::agent_commands_initialize,
            agent_commands::agent_commands_register_client,
            agent_commands::agent_commands_rotate_client,
            agent_commands::agent_commands_revoke_client,
            agent_commands::agent_commands_acquire_owner,
            agent_commands::agent_commands_release_owner,
            agent_commands::agent_commands_list_ready,
            agent_commands::agent_commands_read_ready,
            agent_commands::agent_commands_publish_result,
            agent_commands::agent_commands_publish_rejection,
            agent_commands::agent_commands_retire_ready,
            agent_commands::agent_commands_prune_poll_results,
            agent_commands::agent_commands_authenticate,
            verify_token,
            get_anlas_balance,
            open_embedded_browser,
            close_embedded_browser,
            navigate_embedded_browser,
            resize_embedded_browser,
            show_embedded_browser,
            hide_embedded_browser,
            is_browser_open,
            zoom_embedded_browser,
            exit_app,
            authorize_native_directory,
            restore_image_index_authorized_roots,
            commit_native_sibling_if_absent,
            record_diagnostic_event,
            nai_transport::nai_generate_request,
            nai_transport::cancel_nai_request,
            nai_transport::append_js_nai_audit_log,
            novelai_credentials::novelai_store_credential,
            novelai_credentials::novelai_load_credential,
            novelai_credentials::novelai_credential_status,
            novelai_credentials::novelai_delete_credential,
            r2_native::r2_store_credential,
            r2_native::r2_credential_status,
            r2_native::r2_delete_credential,
            r2_native::r2_test_connection,
            r2_native::r2_test_temporary_object,
            r2_native::r2_scan_local_artifacts,
            r2_native::r2_head_object,
            r2_native::r2_put_object,
            r2_native::r2_create_multipart,
            r2_native::r2_upload_part,
            r2_native::r2_complete_multipart,
            r2_native::r2_abort_multipart,
            sync_transport::sync_transport_detect_lan_network,
            sync_transport::sync_transport_start,
            sync_transport::sync_transport_stop,
            sync_transport::sync_transport_status,
            sync_transport::sync_transport_open_pairing,
            sync_transport::sync_transport_close_pairing,
            sync_transport::sync_transport_pair_client,
            sync_transport::sync_transport_revoke_device,
            sync_transport::sync_transport_enqueue_outbound,
            sync_transport::sync_transport_peek_inbound,
            sync_transport::sync_transport_ack_inbound,
            sync_transport::sync_transport_peek_outbound_receipts,
            sync_transport::sync_transport_ack_outbound_receipt,
            sync_transport::sync_transport_exchange,
            sync_transport::sync_transport_cancel_request,
            image_index_commands::image_index_query_page,
            image_index_commands::image_index_get_item_rank,
            image_index_commands::image_index_get_detail,
            image_index_commands::image_index_resolve_artifact_path,
            image_index_commands::image_index_find_by_path,
            image_index_commands::image_index_scan_folder,
            image_index_commands::image_index_process_pending_metadata,
            image_index_commands::image_index_cancel_background_work,
            image_index_commands::image_index_sync_folder_watches,
            image_index_commands::image_index_get_folder_watch_statuses,
            image_index_commands::image_index_ensure_thumbnails,
            image_index_commands::image_index_upsert_records,
            image_index_commands::image_index_ingest_generated,
            image_index_commands::image_index_get_scene_artifact_summaries,
            image_index_commands::image_index_update_annotations,
            image_index_commands::image_index_maintain_cache,
            image_index_commands::image_index_get_cache_stats,
            image_index_commands::image_index_clear_thumbs,
            image_index_commands::image_index_export_annotations,
            image_index_commands::image_index_import_annotations,
            image_index_commands::image_index_get_status,
            image_index_commands::image_index_rename_files,
            image_index_commands::image_index_move_files,
            image_index_commands::image_index_relocate_folder,
            image_index_commands::image_index_complete_folder_sync,
            image_index_commands::image_index_trash_files,
            image_index_commands::image_index_restore_trashed,
            image_index_commands::image_index_recover_journals,
            image_index_commands::image_index_parse_file_metadata,
        ])
        .setup(move |_app| {
            // Public capabilities bind this process to the installed executable,
            // including different builds that intentionally share a version.
            let _ = agent_runtime_identity::capture();
            let image_index = image_index_commands::initialize_image_index(_app.handle())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            _app.manage(image_index);
            // Native caption controls stay responsive while the WebView performs
            // startup migrations or other renderer work. Close still uses the
            // existing frontend close-request flush before exit.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.set_decorations(true);
                    if is_qa_build {
                        let _ = window.set_title("NAI Blue QA - Isolated Test Build");
                    }
                }
            }

            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|_app_handle, _event| {});
}
