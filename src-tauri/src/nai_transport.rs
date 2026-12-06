use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::sync::oneshot;

const STANDARD_ENDPOINT: &str = "https://image.novelai.net/ai/generate-image";
const STREAM_ENDPOINT: &str = "https://image.novelai.net/ai/generate-image-stream";
const AUGMENT_ENDPOINT: &str = "https://image.novelai.net/ai/augment-image";
const UPSCALE_ENDPOINT: &str = "https://image.novelai.net/ai/upscale";
const ENCODE_VIBE_ENDPOINT: &str = "https://image.novelai.net/ai/encode-vibe";

const MAX_REQUEST_ID_BYTES: usize = 160;
const MAX_TOKEN_BYTES: usize = 16 * 1024;
const MAX_PAYLOAD_BYTES: usize = 128 * 1024 * 1024;
const MAX_IMAGE_BASE64_BYTES: usize = 128 * 1024 * 1024;
const MAX_JS_AUDIT_LINE_BYTES: usize = 8 * 1024;
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const CONNECT_TIMEOUT_MS: u64 = 15_000;
const IPC_CHUNK_BYTES: usize = 64 * 1024;

pub const NATIVE_TRANSPORT_BUSY_ERROR: &str =
    "E_NATIVE_TRANSPORT_BUSY: Another NovelAI request is already in flight";

static PROCESS_MONO_EPOCH: OnceLock<Instant> = OnceLock::new();
static RUST_AUDIT_SEQ: AtomicU64 = AtomicU64::new(0);
static AUDIT_FILE_WRITE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn process_mono_ms() -> f64 {
    let origin = PROCESS_MONO_EPOCH.get_or_init(Instant::now);
    origin.elapsed().as_secs_f64() * 1000.0
}

fn utc_date_and_iso() -> (String, String) {
    let now = OffsetDateTime::now_utc();
    let date = format!(
        "{:04}-{:02}-{:02}",
        now.year(),
        u8::from(now.month()),
        now.day()
    );
    let iso = now
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string());
    (date, iso)
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum NaiGenerationEndpoint {
    Standard,
    Stream,
    Augment,
    Upscale,
    EncodeVibe,
}

impl NaiGenerationEndpoint {
    fn url(&self) -> &'static str {
        match self {
            Self::Standard => STANDARD_ENDPOINT,
            Self::Stream => STREAM_ENDPOINT,
            Self::Augment => AUGMENT_ENDPOINT,
            Self::Upscale => UPSCALE_ENDPOINT,
            Self::EncodeVibe => ENCODE_VIBE_ENDPOINT,
        }
    }

    fn accepts_msgpack(&self) -> bool {
        matches!(self, Self::Stream)
    }

    fn uses_multipart(&self) -> bool {
        matches!(self, Self::Augment | Self::Upscale)
    }

    fn audit_kind(&self) -> &'static str {
        match self {
            Self::Standard => "generate",
            Self::Stream => "generate-stream",
            Self::Augment => "augment",
            Self::Upscale => "upscale",
            Self::EncodeVibe => "encode-vibe",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NaiAuditContext {
    pub gate_ticket_id: Option<String>,
    pub slot_id: Option<String>,
    pub attempt: Option<u32>,
    pub model: Option<String>,
    pub estimated_anlas: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RustAuditRecord {
    schema_version: u8,
    event: &'static str,
    layer: &'static str,
    pid: u32,
    seq: u64,
    mono_ms: f64,
    at_utc: String,
    request_id: String,
    gate_ticket_id: Option<String>,
    slot_id: String,
    attempt: u32,
    kind: &'static str,
    model: Option<String>,
    status: &'static str,
    http_status: Option<u16>,
    estimated_anlas: Option<u64>,
}

fn append_audit_line_to_dir(audit_dir: &Path, prefix: &str, line: &str) -> Result<(), String> {
    let lock = AUDIT_FILE_WRITE_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock
        .lock()
        .map_err(|_| "Audit log write lock is unavailable".to_string())?;
    fs::create_dir_all(audit_dir)
        .map_err(|error| format!("Failed to create audit log directory: {error}"))?;
    let (date, _) = utc_date_and_iso();
    let path = audit_dir.join(format!("{prefix}-{date}.jsonl"));
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("Failed to open audit log file: {error}"))?;
    writeln!(file, "{line}")
        .map_err(|error| format!("Failed to write audit log entry: {error}"))?;
    Ok(())
}

fn resolve_audit_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("audit"))
}

fn sanitize_audit_label(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if !trimmed.bytes().all(|b| b.is_ascii_graphic() && b != b'\\' && b != b'"') {
        return None;
    }
    Some(trimmed.to_string())
}

fn build_rust_audit_record(
    event: &'static str,
    request_id: &str,
    endpoint: NaiGenerationEndpoint,
    audit: Option<&NaiAuditContext>,
    status: &'static str,
    http_status: Option<u16>,
) -> RustAuditRecord {
    let (_, at_utc) = utc_date_and_iso();
    let seq = RUST_AUDIT_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    RustAuditRecord {
        schema_version: 1,
        event,
        layer: "rust",
        pid: std::process::id(),
        seq,
        mono_ms: (process_mono_ms() * 100.0).round() / 100.0,
        at_utc,
        request_id: request_id.to_string(),
        gate_ticket_id: audit.and_then(|ctx| ctx.gate_ticket_id.as_deref()).and_then(sanitize_audit_label),
        slot_id: audit
            .and_then(|ctx| ctx.slot_id.as_deref())
            .and_then(sanitize_audit_label)
            .unwrap_or_else(|| "slot-1".to_string()),
        attempt: audit.and_then(|ctx| ctx.attempt).unwrap_or(1),
        kind: endpoint.audit_kind(),
        model: audit.and_then(|ctx| ctx.model.as_deref()).and_then(sanitize_audit_label),
        status,
        http_status,
        estimated_anlas: audit.and_then(|ctx| ctx.estimated_anlas),
    }
}

fn emit_rust_audit(
    audit_dir: Option<&Path>,
    event: &'static str,
    request_id: &str,
    endpoint: NaiGenerationEndpoint,
    audit: Option<&NaiAuditContext>,
    status: &'static str,
    http_status: Option<u16>,
) {
    let Some(dir) = audit_dir else {
        return;
    };
    let record = build_rust_audit_record(event, request_id, endpoint, audit, status, http_status);
    if let Ok(line) = serde_json::to_string(&record) {
        let _ = append_audit_line_to_dir(dir, "rust", &line);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum NaiTransportEvent {
    DnsConnect,
    RequestSent,
    ResponseHeaders {
        status: u16,
        #[serde(rename = "contentType")]
        content_type: Option<String>,
        #[serde(rename = "retryAfter")]
        retry_after: Option<String>,
        #[serde(rename = "correlationId")]
        correlation_id: Option<String>,
    },
    BodyChunk {
        #[serde(rename = "bytesBase64")]
        bytes_base64: String,
    },
    End,
    Cancelled,
    Timeout,
    Error {
        kind: &'static str,
    },
}

struct ActiveNativeRequest {
    request_id: String,
    cancel_sender: Option<oneshot::Sender<()>>,
}

/// Process-wide single-slot native transport guard. Even if the WebView reloads
/// and discards JS gate state, Rust rejects a second concurrent NovelAI request
/// before touching the network.
#[derive(Default)]
pub struct NaiTransportState {
    active: Mutex<Option<ActiveNativeRequest>>,
}

impl NaiTransportState {
    fn register(&self, request_id: &str) -> Result<oneshot::Receiver<()>, String> {
        let (sender, receiver) = oneshot::channel();
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Native transport state is unavailable".to_string())?;
        if active.is_some() {
            return Err(NATIVE_TRANSPORT_BUSY_ERROR.to_string());
        }
        *active = Some(ActiveNativeRequest {
            request_id: request_id.to_string(),
            cancel_sender: Some(sender),
        });
        Ok(receiver)
    }

    fn cancel(&self, request_id: &str) -> bool {
        let sender = self.active.lock().ok().and_then(|mut active| {
            let matches = active
                .as_ref()
                .is_some_and(|current| current.request_id == request_id);
            if matches {
                active
                    .as_mut()
                    .and_then(|current| current.cancel_sender.take())
            } else {
                None
            }
        });
        sender.is_some_and(|sender| sender.send(()).is_ok())
    }

    fn release(&self, request_id: &str) {
        if let Ok(mut active) = self.active.lock() {
            if active
                .as_ref()
                .is_some_and(|current| current.request_id == request_id)
            {
                *active = None;
            }
        }
    }
}

struct TransportSlotGuard<'a> {
    state: &'a NaiTransportState,
    request_id: String,
}

impl Drop for TransportSlotGuard<'_> {
    fn drop(&mut self) {
        self.state.release(&self.request_id);
    }
}

fn validate_request(
    request_id: &str,
    endpoint: NaiGenerationEndpoint,
    token: &str,
    payload: &str,
    image_base64: Option<&str>,
    timeout_ms: u64,
) -> Result<(), String> {
    if request_id.is_empty()
        || request_id.len() > MAX_REQUEST_ID_BYTES
        || !request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':' | b'.'))
    {
        return Err("Native transport request identifier is invalid".to_string());
    }
    if token.trim().is_empty() || token.len() > MAX_TOKEN_BYTES {
        return Err("Native transport credential is invalid".to_string());
    }
    if payload.is_empty() || payload.len() > MAX_PAYLOAD_BYTES {
        return Err("Native transport payload size is invalid".to_string());
    }
    if endpoint.uses_multipart() {
        let raw = image_base64
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "Native multipart transport requires imageBase64".to_string())?;
        if raw.len() > MAX_IMAGE_BASE64_BYTES {
            return Err("Native transport image size is invalid".to_string());
        }
    }
    if !(MIN_TIMEOUT_MS..=MAX_TIMEOUT_MS).contains(&timeout_ms) {
        return Err("Native transport timeout is outside the supported range".to_string());
    }
    Ok(())
}

fn strip_data_url_prefix(value: &str) -> &str {
    match value.find(',') {
        Some(index) if value.starts_with("data:") => &value[index + 1..],
        _ => value,
    }
}

fn build_multipart_image_request_body(
    request_id: &str,
    image_base64: &str,
    request_json: &str,
) -> Result<(String, Vec<u8>), String> {
    let trimmed = image_base64.trim();
    if trimmed.starts_with("data:") && !trimmed.starts_with("data:image/png;base64,") {
        return Err("Native multipart transport requires PNG image data".to_string());
    }
    let raw_b64 = strip_data_url_prefix(trimmed);
    let image_bytes = BASE64_STANDARD
        .decode(raw_b64)
        .map_err(|_| "Native transport imageBase64 could not be decoded".to_string())?;
    let safe_suffix: String = request_id
        .bytes()
        .filter(|byte| byte.is_ascii_alphanumeric())
        .take(24)
        .map(char::from)
        .collect();
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut boundary = format!("----NAIBlueBoundary{safe_suffix}{nonce:x}");
    let mut attempt = 0u32;
    while image_bytes.windows(boundary.len()).any(|w| w == boundary.as_bytes())
        || request_json.contains(&boundary)
    {
        attempt = attempt.wrapping_add(1);
        boundary = format!("----NAIBlueBoundary{safe_suffix}{nonce:x}_{attempt}");
    }

    let mut body = Vec::with_capacity(image_bytes.len() + request_json.len() + 512);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        b"Content-Disposition: form-data; name=\"image\"; filename=\"image.png\"\r\n",
    );
    body.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
    body.extend_from_slice(&image_bytes);
    body.extend_from_slice(b"\r\n");

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        b"Content-Disposition: form-data; name=\"request\"; filename=\"blob\"\r\n",
    );
    body.extend_from_slice(b"Content-Type: application/json\r\n\r\n");
    body.extend_from_slice(request_json.as_bytes());
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let content_type = format!("multipart/form-data; boundary={boundary}");
    Ok((content_type, body))
}

fn send_event(
    channel: &Channel<NaiTransportEvent>,
    event: NaiTransportEvent,
) -> Result<(), String> {
    channel
        .send(event)
        .map_err(|_| "Native transport event channel is unavailable".to_string())
}

/// Keeps only a bounded printable-ASCII correlation ID (1..=120 chars, no whitespace).
/// Oversized or malformed headers are dropped rather than truncated so a wrong ID is never reported.
fn sanitize_correlation_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 120 {
        return None;
    }
    if trimmed.bytes().all(|b| (0x21..=0x7E).contains(&b)) {
        Some(trimmed.to_owned())
    } else {
        None
    }
}

fn send_reqwest_failure(
    channel: &Channel<NaiTransportEvent>,
    error: &reqwest::Error,
) -> Result<&'static str, String> {
    if error.is_timeout() {
        send_event(channel, NaiTransportEvent::Timeout)?;
        Ok("timeout")
    } else {
        send_event(
            channel,
            NaiTransportEvent::Error {
                kind: if error.is_connect() {
                    "network"
                } else {
                    "transport"
                },
            },
        )?;
        Ok("network_error")
    }
}

struct RequestOutcome {
    status: &'static str,
    http_status: Option<u16>,
}

async fn run_request(
    request_id: String,
    endpoint: NaiGenerationEndpoint,
    endpoint_url: String,
    token: String,
    payload: String,
    image_base64: Option<String>,
    timeout_ms: u64,
    mut cancelled: oneshot::Receiver<()>,
    on_event: Channel<NaiTransportEvent>,
    audit_dir: Option<PathBuf>,
    audit: Option<NaiAuditContext>,
) -> Result<(), String> {
    let total_timeout = Duration::from_millis(timeout_ms);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(CONNECT_TIMEOUT_MS.min(timeout_ms)))
        .timeout(total_timeout)
        .build()
        .map_err(|_| "Native transport client initialization failed".to_string())?;

    let (content_type, body_bytes) = if endpoint.uses_multipart() {
        let raw_image = image_base64
            .as_deref()
            .ok_or_else(|| "Native multipart transport requires imageBase64".to_string())?;
        build_multipart_image_request_body(&request_id, raw_image, &payload)?
    } else {
        ("application/json".to_string(), payload.into_bytes())
    };

    emit_rust_audit(
        audit_dir.as_deref(),
        "start",
        &request_id,
        endpoint,
        audit.as_ref(),
        "pending",
        None,
    );

    let outcome = execute_http_exchange(
        &client,
        endpoint,
        endpoint_url,
        token,
        content_type,
        body_bytes,
        &mut cancelled,
        &on_event,
    )
    .await;

    match outcome {
        Ok(recorded) => {
            emit_rust_audit(
                audit_dir.as_deref(),
                "end",
                &request_id,
                endpoint,
                audit.as_ref(),
                recorded.status,
                recorded.http_status,
            );
            Ok(())
        }
        Err(error) => {
            emit_rust_audit(
                audit_dir.as_deref(),
                "end",
                &request_id,
                endpoint,
                audit.as_ref(),
                "aborted",
                None,
            );
            Err(error)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_http_exchange(
    client: &reqwest::Client,
    endpoint: NaiGenerationEndpoint,
    endpoint_url: String,
    token: String,
    content_type: String,
    body_bytes: Vec<u8>,
    cancelled: &mut oneshot::Receiver<()>,
    on_event: &Channel<NaiTransportEvent>,
) -> Result<RequestOutcome, String> {
    send_event(on_event, NaiTransportEvent::DnsConnect)?;
    let mut builder = client
        .post(endpoint_url)
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Content-Type", content_type)
        .header("User-Agent", "NAI-Blue_Client/1.0")
        .body(body_bytes);
    if endpoint.accepts_msgpack() {
        builder = builder.header("Accept", "application/x-msgpack");
    }
    send_event(on_event, NaiTransportEvent::RequestSent)?;

    let response = tokio::select! {
        _ = &mut *cancelled => {
            send_event(on_event, NaiTransportEvent::Cancelled)?;
            return Ok(RequestOutcome { status: "aborted", http_status: None });
        }
        result = builder.send() => match result {
            Ok(response) => response,
            Err(error) => {
                let status = send_reqwest_failure(on_event, &error)?;
                return Ok(RequestOutcome { status, http_status: None });
            }
        }
    };

    let status_code = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let correlation_id = response
        .headers()
        .get("x-correlation-id")
        .and_then(|value| value.to_str().ok())
        .and_then(sanitize_correlation_id);
    send_event(
        on_event,
        NaiTransportEvent::ResponseHeaders {
            status: status_code,
            content_type,
            retry_after,
            correlation_id,
        },
    )?;

    let mut response = response;
    loop {
        let next = tokio::select! {
            _ = &mut *cancelled => {
                send_event(on_event, NaiTransportEvent::Cancelled)?;
                return Ok(RequestOutcome { status: "aborted", http_status: Some(status_code) });
            }
            result = response.chunk() => result
        };

        match next {
            Ok(Some(chunk)) => {
                for part in chunk.chunks(IPC_CHUNK_BYTES) {
                    send_event(
                        on_event,
                        NaiTransportEvent::BodyChunk {
                            bytes_base64: BASE64_STANDARD.encode(part),
                        },
                    )?;
                }
            }
            Ok(None) => {
                send_event(on_event, NaiTransportEvent::End)?;
                return Ok(RequestOutcome {
                    status: if (200..300).contains(&status_code) {
                        "ok"
                    } else {
                        "http_error"
                    },
                    http_status: Some(status_code),
                });
            }
            Err(error) => {
                let status = send_reqwest_failure(on_event, &error)?;
                return Ok(RequestOutcome {
                    status,
                    http_status: Some(status_code),
                });
            }
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn nai_generate_request(
    app: AppHandle,
    request_id: String,
    endpoint: NaiGenerationEndpoint,
    token: String,
    payload: String,
    image_base64: Option<String>,
    timeout_ms: u64,
    audit: Option<NaiAuditContext>,
    on_event: Channel<NaiTransportEvent>,
    state: State<'_, NaiTransportState>,
) -> Result<(), String> {
    validate_request(
        &request_id,
        endpoint,
        &token,
        &payload,
        image_base64.as_deref(),
        timeout_ms,
    )?;
    let cancelled = state.register(&request_id)?;
    let _guard = TransportSlotGuard {
        state: state.inner(),
        request_id: request_id.clone(),
    };
    let endpoint_url = endpoint.url().to_string();
    let audit_dir = resolve_audit_dir(&app);
    run_request(
        request_id,
        endpoint,
        endpoint_url,
        token,
        payload,
        image_base64,
        timeout_ms,
        cancelled,
        on_event,
        audit_dir,
        audit,
    )
    .await
}

#[tauri::command]
pub fn cancel_nai_request(request_id: String, state: State<'_, NaiTransportState>) -> bool {
    state.cancel(&request_id)
}

#[tauri::command]
pub fn append_js_nai_audit_log(app: AppHandle, entry_json: String) -> Result<(), String> {
    let trimmed = entry_json.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_JS_AUDIT_LINE_BYTES {
        return Err("JS audit log entry size is invalid".to_string());
    }
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("JS audit log entry must be a single line".to_string());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(trimmed).map_err(|_| "JS audit log entry must be valid JSON".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "JS audit log entry must be a JSON object".to_string())?;
    const ALLOWED_KEYS: &[&str] = &[
        "schemaVersion", "event", "layer", "pid", "seq", "monoMs", "atUtc",
        "requestId", "gateTicketId", "slotId", "attempt", "kind", "model",
        "status", "httpStatus", "estimatedAnlas",
    ];
    if obj.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1)
        || obj.get("layer").and_then(|v| v.as_str()) != Some("js")
        || !matches!(obj.get("event").and_then(|v| v.as_str()), Some("start" | "end"))
        || obj.keys().any(|k| !ALLOWED_KEYS.contains(&k.as_str()))
    {
        return Err("JS audit log entry does not match audit schema v1".to_string());
    }
    let audit_dir = resolve_audit_dir(&app)
        .ok_or_else(|| "App data directory is unavailable for audit logging".to_string())?;
    append_audit_line_to_dir(&audit_dir, "js", trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tauri::ipc::InvokeResponseBody;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        time::{sleep, timeout},
    };

    fn capture_channels() -> (
        Channel<NaiTransportEvent>,
        Arc<Mutex<Vec<String>>>,
        Arc<Mutex<Vec<u8>>>,
        Arc<Mutex<Option<String>>>,
    ) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let event_capture = Arc::clone(&events);
        let body = Arc::new(Mutex::new(Vec::new()));
        let body_capture = Arc::clone(&body);
        let retry_after = Arc::new(Mutex::new(None));
        let retry_after_capture = Arc::clone(&retry_after);
        let event_channel = Channel::new(move |message| {
            if let InvokeResponseBody::Json(json) = message {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) {
                    if let Some(event_type) = value.get("type").and_then(|value| value.as_str()) {
                        if let Ok(mut captured) = event_capture.lock() {
                            captured.push(event_type.to_string());
                        }
                        if event_type == "response-headers" {
                            let header = value
                                .get("retryAfter")
                                .and_then(|value| value.as_str())
                                .map(str::to_owned);
                            if let Ok(mut captured) = retry_after_capture.lock() {
                                *captured = header;
                            }
                        }
                        if event_type == "body-chunk" {
                            if let Some(encoded) =
                                value.get("bytesBase64").and_then(|value| value.as_str())
                            {
                                if let Ok(bytes) = BASE64_STANDARD.decode(encoded) {
                                    if let Ok(mut captured) = body_capture.lock() {
                                        captured.extend(bytes);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(())
        });

        (event_channel, events, body, retry_after)
    }

    async fn wait_for_event(events: &Arc<Mutex<Vec<String>>>, expected: &str) {
        timeout(Duration::from_secs(2), async {
            loop {
                if events
                    .lock()
                    .is_ok_and(|captured| captured.iter().any(|event| event == expected))
                {
                    return;
                }
                sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("native transport event should arrive within the test deadline");
    }

    #[test]
    fn generation_endpoints_are_fixed_and_not_caller_supplied() {
        assert_eq!(NaiGenerationEndpoint::Standard.url(), STANDARD_ENDPOINT);
        assert_eq!(NaiGenerationEndpoint::Stream.url(), STREAM_ENDPOINT);
        assert_eq!(NaiGenerationEndpoint::Augment.url(), AUGMENT_ENDPOINT);
        assert_eq!(NaiGenerationEndpoint::Upscale.url(), UPSCALE_ENDPOINT);
        assert_eq!(NaiGenerationEndpoint::EncodeVibe.url(), ENCODE_VIBE_ENDPOINT);
    }

    #[test]
    fn single_slot_rejects_concurrent_registration_and_scopes_cancellation() {
        let state = NaiTransportState::default();
        let first = state
            .register("request-1")
            .expect("first request should register");

        let busy = state
            .register("request-2")
            .expect_err("second concurrent request must be rejected");
        assert!(busy.contains("E_NATIVE_TRANSPORT_BUSY"));

        assert!(!state.cancel("request-2"));
        assert!(state.cancel("request-1"));
        assert!(first.blocking_recv().is_ok());

        state.release("request-1");
        let _second = state
            .register("request-2")
            .expect("slot should accept next request after release");
        state.release("request-2");
    }

    #[test]
    fn multipart_builder_encodes_png_and_json_parts() {
        let png_b64 = BASE64_STANDARD.encode([0x89, 0x50, 0x4E, 0x47]);
        let (content_type, body) = build_multipart_image_request_body(
            "req-123",
            &format!("data:image/png;base64,{png_b64}"),
            r#"{"req_type":"bg-removal"}"#,
        )
        .expect("multipart body should serialize");

        assert!(content_type.starts_with("multipart/form-data; boundary=----NAIBlueBoundaryreq123"));
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("name=\"image\"; filename=\"image.png\""));
        assert!(text.contains("name=\"request\"; filename=\"blob\""));
        assert!(text.contains(r#"{"req_type":"bg-removal"}"#));
    }

    #[tokio::test]
    async fn reqwest_path_forwards_headers_retry_after_and_writes_audit_start_and_end() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("mock listener should bind");
        let address = listener
            .local_addr()
            .expect("mock listener should have an address");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener
                .accept()
                .await
                .expect("mock request should connect");
            let mut request = vec![0_u8; 8 * 1024];
            let read = socket
                .read(&mut request)
                .await
                .expect("mock request should be readable");
            let request = String::from_utf8_lossy(&request[..read]);
            let accepts_msgpack = request
                .to_ascii_lowercase()
                .contains("accept: application/x-msgpack");
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\nContent-Type: application/x-msgpack\r\nRetry-After: 7\r\n\r\n",
                )
                .await
                .expect("mock headers should write");
            socket
                .write_all(&[1, 2])
                .await
                .expect("first body chunk should write");
            sleep(Duration::from_millis(10)).await;
            socket
                .write_all(&[3])
                .await
                .expect("second body chunk should write");
            accepts_msgpack
        });
        let (_cancel_sender, cancel_receiver) = oneshot::channel();
        let (events_channel, events, body, retry_after) = capture_channels();
        let audit_dir = std::env::temp_dir().join(format!(
            "nai-blue-rust-audit-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&audit_dir);

        run_request(
            "req-audit-1".to_string(),
            NaiGenerationEndpoint::Stream,
            format!("http://{address}"),
            "synthetic-token".to_string(),
            "{}".to_string(),
            None,
            1_000,
            cancel_receiver,
            events_channel,
            Some(audit_dir.clone()),
            Some(NaiAuditContext {
                gate_ticket_id: Some("ticket-1".to_string()),
                slot_id: Some("slot-1".to_string()),
                attempt: Some(1),
                model: Some("nai-diffusion-5-curated".to_string()),
                estimated_anlas: Some(0),
            }),
        )
        .await
        .expect("native mock request should complete");

        assert!(server.await.expect("mock server should finish"));
        assert_eq!(
            *body.lock().expect("body capture should lock"),
            vec![1, 2, 3]
        );
        assert_eq!(
            *retry_after.lock().expect("retry-after capture should lock"),
            Some("7".to_string())
        );
        let events = events.lock().expect("event capture should lock");
        let headers = events
            .iter()
            .position(|event| event == "response-headers")
            .expect("headers event should be captured");
        let body = events
            .iter()
            .position(|event| event == "body-chunk")
            .expect("body event should be captured");
        let end = events
            .iter()
            .position(|event| event == "end")
            .expect("end event should be captured");
        assert!(events.iter().any(|event| event == "dns-connect"));
        assert!(events.iter().any(|event| event == "request-sent"));
        assert!(headers < body && body < end);

        let (date, _) = utc_date_and_iso();
        let audit_path = audit_dir.join(format!("rust-{date}.jsonl"));
        let lines: Vec<serde_json::Value> = fs::read_to_string(&audit_path)
            .expect("rust audit log should exist")
            .lines()
            .map(|line| serde_json::from_str(line).expect("valid audit json"))
            .collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["event"], "start");
        assert_eq!(lines[0]["gateTicketId"], "ticket-1");
        assert_eq!(lines[0]["status"], "pending");
        assert_eq!(lines[1]["event"], "end");
        assert_eq!(lines[1]["status"], "ok");
        assert_eq!(lines[1]["httpStatus"], 200);
        let _ = fs::remove_dir_all(&audit_dir);
    }

    #[test]
    fn sanitize_correlation_id_enforces_printable_ascii_and_length_bounds() {
        assert_eq!(sanitize_correlation_id(""), None);
        assert_eq!(sanitize_correlation_id("   "), None);
        assert_eq!(
            sanitize_correlation_id("corr-500-abc-123"),
            Some("corr-500-abc-123".to_string())
        );
        assert_eq!(
            sanitize_correlation_id("  uuid-1234  "),
            Some("uuid-1234".to_string())
        );
        assert_eq!(sanitize_correlation_id("has space"), None);
        assert_eq!(sanitize_correlation_id("line\nbreak"), None);
        assert_eq!(sanitize_correlation_id("한글-id"), None);
        let exact_120 = "a".repeat(120);
        assert_eq!(sanitize_correlation_id(&exact_120), Some(exact_120));
        assert_eq!(sanitize_correlation_id(&"a".repeat(121)), None);
    }

    #[tokio::test]
    async fn reqwest_path_forwards_500_correlation_id_in_response_headers() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("mock listener should bind");
        let address = listener
            .local_addr()
            .expect("mock listener should have an address");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("mock request should connect");
            let mut request = vec![0_u8; 4096];
            let _ = socket.read(&mut request).await;
            socket
                .write_all(
                    b"HTTP/1.1 500 Internal Server Error\r\nContent-Type: application/json\r\nX-Correlation-Id: corr-500-test-9876\r\nContent-Length: 25\r\n\r\n{\"error\":\"server_failed\"}",
                )
                .await
                .expect("500 response should write");
        });

        let captured_status = Arc::new(Mutex::new(None::<u64>));
        let captured_status_clone = Arc::clone(&captured_status);
        let captured_corr = Arc::new(Mutex::new(None::<String>));
        let captured_corr_clone = Arc::clone(&captured_corr);
        let event_channel = Channel::new(move |message| {
            if let InvokeResponseBody::Json(json) = message {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) {
                    if value.get("type").and_then(|v| v.as_str()) == Some("response-headers") {
                        if let Ok(mut guard) = captured_status_clone.lock() {
                            *guard = value.get("status").and_then(|v| v.as_u64());
                        }
                        let cid = value
                            .get("correlationId")
                            .and_then(|v| v.as_str())
                            .map(str::to_owned);
                        if let Ok(mut guard) = captured_corr_clone.lock() {
                            *guard = cid;
                        }
                    }
                }
            }
            Ok(())
        });

        let (_cancel_sender, cancel_receiver) = oneshot::channel();
        run_request(
            "req-corr-500".to_string(),
            NaiGenerationEndpoint::Standard,
            format!("http://{address}"),
            "synthetic-token".to_string(),
            "{}".to_string(),
            None,
            1_000,
            cancel_receiver,
            event_channel,
            None,
            None,
        )
        .await
        .expect("500 request should finish cleanly");

        server.await.expect("server task should complete");
        assert_eq!(*captured_status.lock().unwrap(), Some(500));
        assert_eq!(
            captured_corr.lock().unwrap().as_deref(),
            Some("corr-500-test-9876")
        );
    }

    #[tokio::test]
    async fn cancellation_drops_the_active_mock_server_response() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("mock listener should bind");
        let address = listener
            .local_addr()
            .expect("mock listener should have an address");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener
                .accept()
                .await
                .expect("mock request should connect");
            let mut request = vec![0_u8; 8 * 1024];
            socket
                .read(&mut request)
                .await
                .expect("mock request should be readable");
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1048576\r\nContent-Type: application/x-msgpack\r\n\r\npartial")
                .await
                .expect("mock partial response should write");
            let mut probe = [0_u8; 1];
            matches!(
                timeout(Duration::from_secs(2), socket.read(&mut probe)).await,
                Ok(Ok(0)),
            )
        });
        let (cancel_sender, cancel_receiver) = oneshot::channel();
        let (events_channel, events, _body, _retry_after) = capture_channels();
        let request = tokio::spawn(run_request(
            "req-cancel-1".to_string(),
            NaiGenerationEndpoint::Stream,
            format!("http://{address}"),
            "synthetic-token".to_string(),
            "{}".to_string(),
            None,
            1_000,
            cancel_receiver,
            events_channel,
            None,
            None,
        ));

        wait_for_event(&events, "response-headers").await;
        cancel_sender
            .send(())
            .expect("mock cancellation should send");
        request
            .await
            .expect("native request task should join")
            .expect("native cancellation should complete cleanly");

        wait_for_event(&events, "cancelled").await;
        assert!(server
            .await
            .expect("mock server should observe the closed response"));
    }

    #[tokio::test]
    async fn reqwest_total_timeout_terminates_a_hung_mock_server() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("mock listener should bind");
        let address = listener
            .local_addr()
            .expect("mock listener should have an address");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener
                .accept()
                .await
                .expect("mock request should connect");
            let mut request = vec![0_u8; 8 * 1024];
            socket
                .read(&mut request)
                .await
                .expect("mock request should be readable");
            sleep(Duration::from_millis(250)).await;
        });
        let (_cancel_sender, cancel_receiver) = oneshot::channel();
        let (events_channel, events, _body, _retry_after) = capture_channels();

        run_request(
            "req-timeout-1".to_string(),
            NaiGenerationEndpoint::Standard,
            format!("http://{address}"),
            "synthetic-token".to_string(),
            "{}".to_string(),
            None,
            30,
            cancel_receiver,
            events_channel,
            None,
            None,
        )
        .await
        .expect("native timeout should use a typed event");

        wait_for_event(&events, "timeout").await;
        server.await.expect("mock server should finish");
    }
}
