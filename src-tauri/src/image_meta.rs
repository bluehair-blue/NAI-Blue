use base64::Engine;
use flate2::read::{GzDecoder, ZlibDecoder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParsedPromptParts {
    pub base: String,
    pub additional: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub negative: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inpainting: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParsedImageMeta {
    pub parsed: bool,
    pub format: String,
    pub raw_format: Option<String>,
    pub source: Option<String>,
    pub prompt: String,
    pub negative_prompt: String,
    pub model: String,
    pub seed: Option<i64>,
    pub steps: Option<i64>,
    pub cfg_scale: Option<f64>,
    pub cfg_rescale: Option<f64>,
    pub sampler: Option<String>,
    pub scheduler: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub uc_preset: Option<i64>,
    pub quality_toggle: Option<bool>,
    pub variety: Option<bool>,
    pub transparent_background: Option<bool>,
    pub use_coords: Option<bool>,
    pub character_count: usize,
    pub strength: Option<f64>,
    pub noise: Option<f64>,
    pub has_vibe_transfer: bool,
    pub has_character_reference: bool,
    pub generation_time: Option<String>,
    pub exif_orientation: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_parts: Option<ParsedPromptParts>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parsed_params_json: Option<String>,
}

impl ParsedImageMeta {
    pub fn empty(format: &str) -> Self {
        Self {
            format: format.to_string(),
            exif_orientation: 1,
            ..Self::default()
        }
    }
}

pub fn detect_image_format(bytes: &[u8]) -> &'static str {
    if bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        "png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "webp"
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        "jpeg"
    } else {
        "unknown"
    }
}

const MAX_DECOMPRESSED_META_BYTES: u64 = 16 * 1024 * 1024;

fn inflate_zlib(data: &[u8]) -> Option<String> {
    let decoder = ZlibDecoder::new(data);
    let mut out = Vec::new();
    let mut limited = decoder.take(MAX_DECOMPRESSED_META_BYTES + 1);
    limited.read_to_end(&mut out).ok()?;
    if (out.len() as u64) > MAX_DECOMPRESSED_META_BYTES {
        return None;
    }
    String::from_utf8(out).ok()
}

fn inflate_gzip(data: &[u8]) -> Option<String> {
    let decoder = GzDecoder::new(data);
    let mut out = Vec::new();
    let mut limited = decoder.take(MAX_DECOMPRESSED_META_BYTES + 1);
    limited.read_to_end(&mut out).ok()?;
    if (out.len() as u64) > MAX_DECOMPRESSED_META_BYTES {
        return None;
    }
    String::from_utf8(out).ok()
}

fn read_u16_endian(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(if little_endian {
        u16::from_le_bytes([slice[0], slice[1]])
    } else {
        u16::from_be_bytes([slice[0], slice[1]])
    })
}

fn read_u32_endian(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(if little_endian {
        u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]])
    } else {
        u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]])
    })
}

fn decode_user_comment(raw: &[u8]) -> Option<String> {
    if raw.len() >= 8 {
        let prefix = &raw[..8];
        let body = &raw[8..];
        if prefix.starts_with(b"ASCII\0") {
            return Some(String::from_utf8_lossy(body).trim_end_matches('\0').to_string());
        }
        if prefix.starts_with(b"UNICODE\0") {
            let units_be: Vec<u16> = body
                .chunks_exact(2)
                .map(|c| u16::from_be_bytes([c[0], c[1]]))
                .collect();
            let be_str = String::from_utf16_lossy(&units_be);
            if be_str.contains('{') || be_str.contains(':') {
                return Some(be_str.trim_end_matches('\0').to_string());
            }
            let units_le: Vec<u16> = body
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            return Some(String::from_utf16_lossy(&units_le).trim_end_matches('\0').to_string());
        }
    }
    let text = String::from_utf8_lossy(raw).trim_end_matches('\0').to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn decode_utf16le(raw: &[u8]) -> Option<String> {
    let units: Vec<u16> = raw
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let text = String::from_utf16_lossy(&units).trim_end_matches('\0').to_string();
    if text.is_empty() { None } else { Some(text) }
}

#[derive(Default)]
struct ExifExtract {
    orientation: u16,
    texts: Vec<String>,
}

fn parse_tiff_exif(tiff: &[u8]) -> ExifExtract {
    let mut out = ExifExtract {
        orientation: 1,
        texts: Vec::new(),
    };
    // Some EXIF chunks start with "Exif\0\0" before the TIFF header.
    let base = if tiff.starts_with(b"Exif\0\0") {
        &tiff[6..]
    } else {
        tiff
    };
    if base.len() < 8 {
        return out;
    }
    let little_endian = match &base[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return out,
    };
    if read_u16_endian(base, 2, little_endian) != Some(42) {
        return out;
    }
    let Some(ifd0_offset) = read_u32_endian(base, 4, little_endian) else {
        return out;
    };

    let mut visited_ifds = vec![ifd0_offset as usize];
    let mut cursor = 0usize;
    while cursor < visited_ifds.len() && visited_ifds.len() < 8 {
        let ifd_pos = visited_ifds[cursor];
        cursor += 1;
        let Some(entry_count) = read_u16_endian(base, ifd_pos, little_endian) else {
            continue;
        };
        for i in 0..(entry_count as usize).min(256) {
            let entry_off = ifd_pos + 2 + i * 12;
            if entry_off + 12 > base.len() {
                break;
            }
            let Some(tag) = read_u16_endian(base, entry_off, little_endian) else {
                continue;
            };
            let Some(field_type) = read_u16_endian(base, entry_off + 2, little_endian) else {
                continue;
            };
            let Some(count) = read_u32_endian(base, entry_off + 4, little_endian) else {
                continue;
            };

            if tag == 0x0112 {
                if let Some(orient) = read_u16_endian(base, entry_off + 8, little_endian) {
                    if (1..=8).contains(&orient) {
                        out.orientation = orient;
                    }
                }
                continue;
            }

            if tag == 0x8769 {
                if let Some(sub_off) = read_u32_endian(base, entry_off + 8, little_endian) {
                    let sub = sub_off as usize;
                    if !visited_ifds.contains(&sub) {
                        visited_ifds.push(sub);
                    }
                }
                continue;
            }

            // ImageDescription (0x010E), Software (0x0131), Artist (0x013B),
            // UserComment (0x9286), XPComment (0x9C9C), Make (0x010F), Model (0x0110)
            if matches!(tag, 0x010E | 0x010F | 0x0110 | 0x0131 | 0x9286 | 0x9C9C) {
                let unit_size: usize = match field_type {
                    1 | 2 | 7 => 1,
                    3 => 2,
                    4 => 4,
                    _ => 1,
                };
                let byte_len = (count as usize).saturating_mul(unit_size);
                if byte_len == 0 || byte_len > 2 * 1024 * 1024 {
                    continue;
                }
                let value_slice: Option<&[u8]> = if byte_len <= 4 {
                    base.get(entry_off + 8..entry_off + 8 + byte_len)
                } else {
                    read_u32_endian(base, entry_off + 8, little_endian).and_then(|off| {
                        let start = off as usize;
                        base.get(start..start.saturating_add(byte_len))
                    })
                };
                if let Some(raw) = value_slice {
                    let decoded = match tag {
                        0x9286 => decode_user_comment(raw),
                        0x9C9C => decode_utf16le(raw),
                        _ => {
                            let s = String::from_utf8_lossy(raw).trim_end_matches('\0').to_string();
                            if s.is_empty() { None } else { Some(s) }
                        }
                    };
                    if let Some(text) = decoded {
                        out.texts.push(text);
                    }
                }
            }
        }
    }
    out
}

pub fn parse_exif_orientation(bytes: &[u8]) -> u16 {
    match detect_image_format(bytes) {
        "jpeg" => {
            let mut pos = 2usize;
            while pos + 4 <= bytes.len() {
                if bytes[pos] != 0xFF {
                    break;
                }
                while pos < bytes.len() && bytes[pos] == 0xFF {
                    pos += 1;
                }
                if pos >= bytes.len() {
                    break;
                }
                let marker = bytes[pos];
                pos += 1;
                if marker == 0xD9 || marker == 0xDA {
                    break;
                }
                if (0xD0..=0xD8).contains(&marker) || marker == 0x01 {
                    continue;
                }
                if pos + 2 > bytes.len() {
                    break;
                }
                let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
                if seg_len < 2 || pos + seg_len > bytes.len() {
                    break;
                }
                if marker == 0xE1 {
                    let payload = &bytes[pos + 2..pos + seg_len];
                    if payload.starts_with(b"Exif\0\0") {
                        return parse_tiff_exif(payload).orientation;
                    }
                }
                pos += seg_len;
            }
            1
        }
        "webp" => {
            let mut pos = 12usize;
            while pos + 8 <= bytes.len() {
                let fourcc = &bytes[pos..pos + 4];
                let len = u32::from_le_bytes([
                    bytes[pos + 4],
                    bytes[pos + 5],
                    bytes[pos + 6],
                    bytes[pos + 7],
                ]) as usize;
                let data_start = pos + 8;
                let data_end = data_start.saturating_add(len).min(bytes.len());
                if fourcc == b"EXIF" {
                    return parse_tiff_exif(&bytes[data_start..data_end]).orientation;
                }
                pos = data_end + (len % 2);
            }
            1
        }
        "png" => {
            let mut pos = 8usize;
            while pos + 12 <= bytes.len() {
                let len = u32::from_be_bytes([
                    bytes[pos],
                    bytes[pos + 1],
                    bytes[pos + 2],
                    bytes[pos + 3],
                ]) as usize;
                let ctype = &bytes[pos + 4..pos + 8];
                let data_start = pos + 8;
                let data_end = data_start.saturating_add(len);
                if data_end + 4 > bytes.len() {
                    break;
                }
                if ctype == b"eXIf" {
                    return parse_tiff_exif(&bytes[data_start..data_end]).orientation;
                }
                if ctype == b"IEND" {
                    break;
                }
                pos = data_end + 4;
            }
            1
        }
        _ => 1,
    }
}

fn value_as_f64(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_i64().map(|n| n as f64))
}

fn value_as_i64(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_u64().map(|n| n as i64)).or_else(|| v.as_f64().map(|f| f as i64))
}

fn value_as_u32(v: &Value) -> Option<u32> {
    value_as_i64(v).and_then(|n| u32::try_from(n).ok())
}

fn parse_nai_comment_json(meta: &mut ParsedImageMeta, comment_json: &Value, source_hint: Option<&str>) {
    let Some(obj) = comment_json.as_object() else {
        return;
    };

    if let Some(prompt) = obj.get("prompt").and_then(Value::as_str) {
        meta.prompt = prompt.to_string();
    } else if let Some(v4) = obj.get("v4_prompt").and_then(Value::as_object) {
        if let Some(base) = v4
            .get("caption")
            .and_then(Value::as_object)
            .and_then(|c| c.get("base_caption"))
            .and_then(Value::as_str)
        {
            meta.prompt = base.to_string();
        }
    }

    if let Some(uc) = obj
        .get("uc")
        .or_else(|| obj.get("negative_prompt"))
        .and_then(Value::as_str)
    {
        meta.negative_prompt = uc.to_string();
    } else if let Some(v4n) = obj.get("v4_negative_prompt").and_then(Value::as_object) {
        if let Some(base) = v4n
            .get("caption")
            .and_then(Value::as_object)
            .and_then(|c| c.get("base_caption"))
            .and_then(Value::as_str)
        {
            meta.negative_prompt = base.to_string();
        }
    }

    if let Some(steps) = obj.get("steps").and_then(value_as_i64) {
        meta.steps = Some(steps);
    }
    if let Some(scale) = obj.get("scale").or_else(|| obj.get("cfg_scale")).and_then(value_as_f64) {
        meta.cfg_scale = Some(scale);
    }
    if let Some(rescale) = obj.get("cfg_rescale").and_then(value_as_f64) {
        meta.cfg_rescale = Some(rescale);
    }
    if let Some(seed) = obj.get("seed").and_then(value_as_i64) {
        meta.seed = Some(seed);
    }
    if let Some(sampler) = obj.get("sampler").and_then(Value::as_str) {
        meta.sampler = Some(sampler.to_string());
    }
    if let Some(sched) = obj
        .get("noise_schedule")
        .or_else(|| obj.get("scheduler"))
        .and_then(Value::as_str)
    {
        meta.scheduler = Some(sched.to_string());
    }
    if let Some(w) = obj.get("width").and_then(value_as_u32) {
        meta.width = Some(w);
    }
    if let Some(h) = obj.get("height").and_then(value_as_u32) {
        meta.height = Some(h);
    }
    if let Some(ucp) = obj.get("ucPreset").and_then(value_as_i64) {
        meta.uc_preset = Some(ucp);
    }
    if let Some(qt) = obj.get("qualityToggle").and_then(Value::as_bool) {
        meta.quality_toggle = Some(qt);
    }
    if obj.get("skip_cfg_above_sigma").and_then(value_as_f64).is_some() {
        meta.variety = Some(true);
    }
    if let Some(tb) = obj.get("transparentBackground").or_else(|| obj.get("transparent_background")).and_then(Value::as_bool) {
        meta.transparent_background = Some(tb);
    }
    if let Some(strength) = obj.get("strength").and_then(value_as_f64) {
        meta.strength = Some(strength);
    }
    if let Some(noise) = obj.get("noise").and_then(value_as_f64) {
        meta.noise = Some(noise);
    }
    if let Some(arr) = obj.get("reference_strength_multiple").and_then(Value::as_array) {
        if !arr.is_empty() {
            meta.has_vibe_transfer = true;
        }
    }
    if let Some(arr) = obj.get("director_reference_images").and_then(Value::as_array) {
        if !arr.is_empty() {
            meta.has_character_reference = true;
        }
    }
    if let Some(v4) = obj.get("v4_prompt").and_then(Value::as_object) {
        if let Some(uc) = v4.get("use_coords").and_then(Value::as_bool) {
            meta.use_coords = Some(uc);
        }
        if let Some(chars) = v4
            .get("caption")
            .and_then(Value::as_object)
            .and_then(|c| c.get("char_captions"))
            .and_then(Value::as_array)
        {
            meta.character_count = chars.len();
        }
    }
    if let Some(src) = source_hint {
        if meta.model.is_empty() {
            meta.model = src.to_string();
        }
    } else if let Some(model) = obj.get("model").and_then(Value::as_str) {
        if meta.model.is_empty() {
            meta.model = model.to_string();
        }
    }

    if !meta.prompt.is_empty() || meta.seed.is_some() || meta.steps.is_some() {
        meta.parsed = true;
        // Strip large embedded base64 blobs before storing compact params JSON in SQLite.
        let mut compact = obj.clone();
        for blob_key in [
            "image",
            "mask",
            "reference_image_multiple",
            "director_reference_images",
        ] {
            compact.remove(blob_key);
        }
        meta.parsed_params_json = Some(Value::Object(compact).to_string());
    }
}

fn parse_nais_params(meta: &mut ParsedImageMeta, raw: &str) {
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(raw.trim())
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_else(|| raw.to_string());
    let Ok(val) = serde_json::from_str::<Value>(&decoded) else {
        return;
    };
    let Some(obj) = val.as_object() else { return };
    if let Some(parts) = obj.get("promptParts").and_then(Value::as_object) {
        let pp = ParsedPromptParts {
            base: parts.get("base").and_then(Value::as_str).unwrap_or("").to_string(),
            additional: parts.get("additional").and_then(Value::as_str).unwrap_or("").to_string(),
            detail: parts.get("detail").and_then(Value::as_str).unwrap_or("").to_string(),
            negative: parts.get("negative").and_then(Value::as_str).map(ToString::to_string),
            inpainting: parts.get("inpainting").and_then(Value::as_str).map(ToString::to_string),
            workflow: parts.get("workflow").and_then(Value::as_str).map(ToString::to_string),
        };
        if meta.prompt.is_empty() {
            let joined: Vec<&str> = [pp.base.as_str(), pp.additional.as_str(), pp.detail.as_str()]
                .into_iter()
                .filter(|s| !s.trim().is_empty())
                .collect();
            if !joined.is_empty() {
                meta.prompt = joined.join(", ");
                meta.parsed = true;
            }
        }
        if meta.negative_prompt.is_empty() {
            if let Some(neg) = &pp.negative {
                meta.negative_prompt = neg.clone();
            }
        }
        meta.prompt_parts = Some(pp);
        meta.raw_format = Some("nais3".to_string());
    }
}

fn parse_naia_params(meta: &mut ParsedImageMeta, raw: &str) {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let Some(obj) = val.as_object() else { return };
    if meta.prompt.is_empty() {
        if let Some(p) = obj
            .get("input")
            .or_else(|| obj.get("prompt"))
            .or_else(|| obj.get("positive"))
            .and_then(Value::as_str)
        {
            meta.prompt = p.to_string();
        }
    }
    if meta.negative_prompt.is_empty() {
        if let Some(uc) = obj
            .get("negative_prompt")
            .or_else(|| obj.get("uc"))
            .or_else(|| obj.get("negative"))
            .and_then(Value::as_str)
        {
            meta.negative_prompt = uc.to_string();
        }
    }
    if meta.model.is_empty() {
        if let Some(m) = obj.get("model").and_then(Value::as_str) {
            meta.model = m.to_string();
        }
    }
    if meta.seed.is_none() {
        meta.seed = obj.get("seed").and_then(value_as_i64);
    }
    if meta.steps.is_none() {
        meta.steps = obj.get("steps").and_then(value_as_i64);
    }
    if meta.cfg_scale.is_none() {
        meta.cfg_scale = obj.get("cfg_scale").or_else(|| obj.get("scale")).and_then(value_as_f64);
    }
    if meta.sampler.is_none() {
        meta.sampler = obj.get("sampler").and_then(Value::as_str).map(ToString::to_string);
    }
    if meta.scheduler.is_none() {
        meta.scheduler = obj.get("scheduler").or_else(|| obj.get("noise_schedule")).and_then(Value::as_str).map(ToString::to_string);
    }
    if meta.width.is_none() {
        meta.width = obj.get("width").and_then(value_as_u32);
    }
    if meta.height.is_none() {
        meta.height = obj.get("height").and_then(value_as_u32);
    }
    if !meta.prompt.is_empty() || meta.seed.is_some() {
        meta.parsed = true;
        meta.raw_format = Some("naia".to_string());
        if meta.parsed_params_json.is_none() {
            meta.parsed_params_json = Some(val.to_string());
        }
    }
}

fn parse_comfyui_graph(meta: &mut ParsedImageMeta, raw: &str) {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let Some(obj) = val.as_object() else { return };
    for node in obj.values() {
        let Some(n) = node.as_object() else { continue };
        let class_type = n.get("class_type").and_then(Value::as_str).unwrap_or("");
        let Some(inputs) = n.get("inputs").and_then(Value::as_object) else {
            continue;
        };
        if class_type.contains("CLIPTextEncode") {
            if let Some(text) = inputs.get("text").and_then(Value::as_str) {
                if meta.prompt.is_empty() {
                    meta.prompt = text.to_string();
                } else if meta.negative_prompt.is_empty() {
                    meta.negative_prompt = text.to_string();
                }
            }
        } else if class_type.contains("KSampler") {
            if meta.seed.is_none() {
                meta.seed = inputs.get("seed").or_else(|| inputs.get("noise_seed")).and_then(value_as_i64);
            }
            if meta.steps.is_none() {
                meta.steps = inputs.get("steps").and_then(value_as_i64);
            }
            if meta.cfg_scale.is_none() {
                meta.cfg_scale = inputs.get("cfg").and_then(value_as_f64);
            }
            if meta.sampler.is_none() {
                meta.sampler = inputs.get("sampler_name").and_then(Value::as_str).map(ToString::to_string);
            }
            if meta.scheduler.is_none() {
                meta.scheduler = inputs.get("scheduler").and_then(Value::as_str).map(ToString::to_string);
            }
        }
    }
    if !meta.prompt.is_empty() || meta.seed.is_some() {
        meta.parsed = true;
        meta.raw_format = Some("comfyui".to_string());
    }
}

fn parse_a1111_parameters(meta: &mut ParsedImageMeta, raw: &str) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let (pos_part, rest) = match trimmed.split_once("Negative prompt:") {
        Some((p, r)) => (p.trim(), r),
        None => (trimmed, ""),
    };
    let (neg_part, params_line) = if let Some(idx) = rest.find("\nSteps:") {
        (rest[..idx].trim(), &rest[idx + 1..])
    } else if rest.starts_with("Steps:") {
        ("", rest)
    } else if rest.is_empty() {
        if let Some(idx) = pos_part.find("\nSteps:") {
            ("", &pos_part[idx + 1..])
        } else {
            ("", "")
        }
    } else {
        (rest.trim(), "")
    };

    if params_line.is_empty() && !trimmed.contains("Steps:") {
        return;
    }
    let final_pos = if rest.is_empty() {
        pos_part.split("\nSteps:").next().unwrap_or(pos_part).trim()
    } else {
        pos_part
    };
    if meta.prompt.is_empty() && !final_pos.is_empty() {
        meta.prompt = final_pos.to_string();
    }
    if meta.negative_prompt.is_empty() && !neg_part.is_empty() {
        meta.negative_prompt = neg_part.to_string();
    }
    for segment in params_line.split(',') {
        let Some((k, v)) = segment.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "Steps" => meta.steps = val.parse::<i64>().ok(),
            "Sampler" => meta.sampler = Some(val.to_string()),
            "CFG scale" => meta.cfg_scale = val.parse::<f64>().ok(),
            "Seed" => meta.seed = val.parse::<i64>().ok(),
            "Model" => {
                if meta.model.is_empty() {
                    meta.model = val.to_string();
                }
            }
            "Size" => {
                if let Some((w, h)) = val.split_once('x') {
                    meta.width = w.trim().parse::<u32>().ok();
                    meta.height = h.trim().parse::<u32>().ok();
                }
            }
            _ => {}
        }
    }
    if !meta.prompt.is_empty() || meta.seed.is_some() || meta.steps.is_some() {
        meta.parsed = true;
        meta.raw_format = Some("a1111".to_string());
    }
}

fn apply_kv_map(meta: &mut ParsedImageMeta, kv: &HashMap<String, String>, source_label: &str) {
    let source_hint = kv.get("Source").map(String::as_str);
    if let Some(gen_time) = kv.get("Generation time") {
        meta.generation_time = Some(gen_time.clone());
    }
    if let Some(comment) = kv.get("Comment") {
        if let Ok(val) = serde_json::from_str::<Value>(comment) {
            parse_nai_comment_json(meta, &val, source_hint);
            if meta.parsed {
                meta.raw_format = Some("novelai".to_string());
                meta.source = Some(source_label.to_string());
            }
        }
    }
    if let Some(nais3) = kv.get("nais3-params").or_else(|| kv.get("nais2-params")) {
        parse_nais_params(meta, nais3);
    }
    if let Some(naia) = kv.get("naia_generation_params") {
        parse_naia_params(meta, naia);
    }
    if !meta.parsed {
        if let Some(params) = kv.get("parameters") {
            parse_a1111_parameters(meta, params);
        }
    }
    if !meta.parsed {
        if let Some(prompt_graph) = kv.get("prompt").or_else(|| kv.get("workflow_api")) {
            parse_comfyui_graph(meta, prompt_graph);
        }
    }
    if !meta.parsed {
        if let Some(desc) = kv.get("Description") {
            if kv.get("Software").map(|s| s.contains("NovelAI")).unwrap_or(false) {
                meta.prompt = desc.clone();
                if let Some(src) = source_hint {
                    meta.model = src.to_string();
                }
                meta.parsed = true;
                meta.raw_format = Some("novelai".to_string());
                meta.source = Some(source_label.to_string());
            }
        }
    }
    if meta.parsed && meta.source.is_none() {
        meta.source = Some(source_label.to_string());
    }
}

fn apply_unstructured_text(meta: &mut ParsedImageMeta, text: &str, source_label: &str) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    // Check NAIA/ComfyUI prefixed EXIF strings (`prompt:{...}`, `workflow:{...}`)
    for prefix in ["prompt:", "workflow_api:", "workflow:"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            parse_comfyui_graph(meta, rest.trim());
            if meta.parsed {
                meta.source = Some(source_label.to_string());
                return;
            }
        }
    }
    if trimmed.starts_with('{') {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(obj) = val.as_object() {
                if let Some(comment_val) = obj.get("Comment") {
                    let source_hint = obj.get("Source").and_then(Value::as_str);
                    if let Some(comment_str) = comment_val.as_str() {
                        if let Ok(inner) = serde_json::from_str::<Value>(comment_str) {
                            parse_nai_comment_json(meta, &inner, source_hint);
                        }
                    } else if comment_val.is_object() {
                        parse_nai_comment_json(meta, comment_val, source_hint);
                    }
                    if meta.parsed {
                        meta.raw_format = Some("novelai".to_string());
                        meta.source = Some(source_label.to_string());
                        return;
                    }
                }
                if obj.contains_key("prompt") || obj.contains_key("v4_prompt") || obj.contains_key("uc") {
                    parse_nai_comment_json(meta, &val, None);
                    if meta.parsed {
                        meta.raw_format = Some("novelai".to_string());
                        meta.source = Some(source_label.to_string());
                        return;
                    }
                }
                if obj.contains_key("input") || obj.contains_key("negative_prompt") {
                    parse_naia_params(meta, trimmed);
                    if meta.parsed {
                        meta.source = Some(source_label.to_string());
                        return;
                    }
                }
            }
        }
    }
    if !meta.parsed && trimmed.contains("Steps:") {
        parse_a1111_parameters(meta, trimmed);
        if meta.parsed {
            meta.source = Some(source_label.to_string());
        }
    }
}

/// Pass 1: Fast container metadata extraction (skips pixel decoding).
pub fn parse_container_metadata(bytes: &[u8], sidecar_path: Option<&Path>) -> ParsedImageMeta {
    let format = detect_image_format(bytes);
    let mut meta = ParsedImageMeta::empty(format);

    match format {
        "png" => {
            let mut kv: HashMap<String, String> = HashMap::new();
            let mut pos = 8usize;
            while pos + 12 <= bytes.len() {
                let len = u32::from_be_bytes([
                    bytes[pos],
                    bytes[pos + 1],
                    bytes[pos + 2],
                    bytes[pos + 3],
                ]) as usize;
                let ctype = &bytes[pos + 4..pos + 8];
                let data_start = pos + 8;
                let data_end = data_start.saturating_add(len);
                if data_end + 4 > bytes.len() {
                    break;
                }
                let data = &bytes[data_start..data_end];
                match ctype {
                    b"IHDR" if data.len() >= 8 => {
                        meta.width = Some(u32::from_be_bytes([data[0], data[1], data[2], data[3]]));
                        meta.height = Some(u32::from_be_bytes([data[4], data[5], data[6], data[7]]));
                    }
                    b"tEXt" => {
                        if let Some(nul) = data.iter().position(|&b| b == 0) {
                            let key = String::from_utf8_lossy(&data[..nul]).to_string();
                            let val = String::from_utf8_lossy(&data[nul + 1..]).to_string();
                            kv.insert(key, val);
                        }
                    }
                    b"zTXt" => {
                        if let Some(nul) = data.iter().position(|&b| b == 0) {
                            if nul + 2 <= data.len() && data[nul + 1] == 0 {
                                let key = String::from_utf8_lossy(&data[..nul]).to_string();
                                if let Some(val) = inflate_zlib(&data[nul + 2..]) {
                                    kv.insert(key, val);
                                }
                            }
                        }
                    }
                    b"iTXt" => {
                        if let Some(nul1) = data.iter().position(|&b| b == 0) {
                            let key = String::from_utf8_lossy(&data[..nul1]).to_string();
                            if nul1 + 3 <= data.len() {
                                let comp_flag = data[nul1 + 1];
                                // skip lang tag (null-terminated) and translated keyword (null-terminated)
                                let rest = &data[nul1 + 3..];
                                if let Some(n2) = rest.iter().position(|&b| b == 0) {
                                    let rest2 = &rest[n2 + 1..];
                                    if let Some(n3) = rest2.iter().position(|&b| b == 0) {
                                        let payload = &rest2[n3 + 1..];
                                        let val = if comp_flag == 1 {
                                            inflate_zlib(payload)
                                        } else {
                                            Some(String::from_utf8_lossy(payload).to_string())
                                        };
                                        if let Some(v) = val {
                                            kv.insert(key, v);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    b"eXIf" => {
                        let ex = parse_tiff_exif(data);
                        meta.exif_orientation = ex.orientation;
                        for text in ex.texts {
                            if !meta.parsed {
                                apply_unstructured_text(&mut meta, &text, "exif");
                            }
                        }
                    }
                    b"IEND" => break,
                    _ => {}
                }
                pos = data_end + 4;
            }
            if !kv.is_empty() {
                apply_kv_map(&mut meta, &kv, "text_chunk");
            }
        }
        "webp" => {
            let mut pos = 12usize;
            while pos + 8 <= bytes.len() {
                let fourcc = &bytes[pos..pos + 4];
                let len = u32::from_le_bytes([
                    bytes[pos + 4],
                    bytes[pos + 5],
                    bytes[pos + 6],
                    bytes[pos + 7],
                ]) as usize;
                let data_start = pos + 8;
                let data_end = data_start.saturating_add(len).min(bytes.len());
                let data = &bytes[data_start..data_end];
                match fourcc {
                    b"VP8X" if data.len() >= 10 => {
                        let w = 1 + (data[4] as u32 | ((data[5] as u32) << 8) | ((data[6] as u32) << 16));
                        let h = 1 + (data[7] as u32 | ((data[8] as u32) << 8) | ((data[9] as u32) << 16));
                        meta.width = Some(w);
                        meta.height = Some(h);
                    }
                    b"EXIF" => {
                        let ex = parse_tiff_exif(data);
                        meta.exif_orientation = ex.orientation;
                        for text in ex.texts {
                            if !meta.parsed {
                                apply_unstructured_text(&mut meta, &text, "webp_exif");
                            }
                        }
                    }
                    b"XMP " => {
                        let text = String::from_utf8_lossy(data);
                        if !meta.parsed {
                            apply_unstructured_text(&mut meta, &text, "webp_xmp");
                        }
                    }
                    _ => {}
                }
                pos = data_end + (len % 2);
            }
        }
        "jpeg" => {
            let mut pos = 2usize;
            while pos + 4 <= bytes.len() {
                if bytes[pos] != 0xFF {
                    break;
                }
                while pos < bytes.len() && bytes[pos] == 0xFF {
                    pos += 1;
                }
                if pos >= bytes.len() {
                    break;
                }
                let marker = bytes[pos];
                pos += 1;
                if marker == 0xD9 || marker == 0xDA {
                    break;
                }
                if (0xD0..=0xD8).contains(&marker) || marker == 0x01 {
                    continue;
                }
                if pos + 2 > bytes.len() {
                    break;
                }
                let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
                if seg_len < 2 || pos + seg_len > bytes.len() {
                    break;
                }
                let payload = &bytes[pos + 2..pos + seg_len];
                match marker {
                    0xC0 | 0xC2 if payload.len() >= 5 => {
                        let h = u16::from_be_bytes([payload[1], payload[2]]) as u32;
                        let w = u16::from_be_bytes([payload[3], payload[4]]) as u32;
                        if meta.width.is_none() {
                            meta.width = Some(w);
                            meta.height = Some(h);
                        }
                    }
                    0xE1 => {
                        if payload.starts_with(b"Exif\0\0") {
                            let ex = parse_tiff_exif(payload);
                            meta.exif_orientation = ex.orientation;
                            for text in ex.texts {
                                if !meta.parsed {
                                    apply_unstructured_text(&mut meta, &text, "jpeg_exif");
                                }
                            }
                        } else if payload.starts_with(b"http://ns.adobe.com/xap/1.0/\0") {
                            let text = String::from_utf8_lossy(&payload[29..]);
                            if !meta.parsed {
                                apply_unstructured_text(&mut meta, &text, "jpeg_xmp");
                            }
                        }
                    }
                    0xFE => {
                        let text = String::from_utf8_lossy(payload);
                        if !meta.parsed {
                            apply_unstructured_text(&mut meta, &text, "jpeg_com");
                        }
                    }
                    _ => {}
                }
                pos += seg_len;
            }
        }
        _ => {}
    }

    if let Some(sidecar) = sidecar_path {
        if let Ok(raw) = std::fs::read_to_string(sidecar) {
            if !meta.parsed {
                apply_unstructured_text(&mut meta, &raw, "sidecar");
            }
        }
    }

    meta
}

struct BitPacker {
    buf: Vec<u8>,
    current: u8,
    bit_count: u8,
}

impl BitPacker {
    fn new(capacity: usize) -> Self {
        Self {
            buf: Vec::with_capacity(capacity),
            current: 0,
            bit_count: 0,
        }
    }

    #[inline]
    fn push_bit(&mut self, bit: u8) {
        self.current = (self.current << 1) | (bit & 1);
        self.bit_count += 1;
        if self.bit_count == 8 {
            self.buf.push(self.current);
            self.current = 0;
            self.bit_count = 0;
        }
    }
}

fn finish_stealth_payload(
    magic: &[u8],
    payload: &[u8],
    source_label: &str,
) -> Option<ParsedImageMeta> {
    let text = if magic.ends_with(b"comp") {
        inflate_gzip(payload)?
    } else {
        String::from_utf8(payload.to_vec()).ok()?
    };
    let mut meta = ParsedImageMeta::empty("png");
    apply_unstructured_text(&mut meta, &text, source_label);
    if meta.parsed {
        meta.source = Some(source_label.to_string());
        Some(meta)
    } else {
        None
    }
}

/// Pass 2: Extract NovelAI alpha-channel LSB stealth metadata from untouched RGBA buffer.
pub fn extract_stealth_alpha(rgba: &[u8], width: u32, height: u32) -> Option<ParsedImageMeta> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 || rgba.len() < w.saturating_mul(h).saturating_mul(4) {
        return None;
    }
    let mut packer = BitPacker::new(256);
    let mut magic_matched: Option<&'static [u8]> = None;
    let mut payload_bytes_needed: Option<usize> = None;

    for x in 0..w {
        for y in 0..h {
            let alpha = rgba[(y * w + x) * 4 + 3];
            packer.push_bit(alpha & 1);

            if magic_matched.is_none() && packer.buf.len() == 15 && packer.bit_count == 0 {
                if packer.buf.as_slice() == b"stealth_pngcomp" {
                    magic_matched = Some(b"stealth_pngcomp");
                } else if packer.buf.as_slice() == b"stealth_pnginfo" {
                    magic_matched = Some(b"stealth_pnginfo");
                } else {
                    return None;
                }
            } else if magic_matched.is_some()
                && payload_bytes_needed.is_none()
                && packer.buf.len() == 19
                && packer.bit_count == 0
            {
                let bit_len = u32::from_be_bytes([
                    packer.buf[15],
                    packer.buf[16],
                    packer.buf[17],
                    packer.buf[18],
                ]) as usize;
                let byte_len = bit_len / 8;
                if byte_len == 0 || byte_len > 2 * 1024 * 1024 {
                    return None;
                }
                payload_bytes_needed = Some(byte_len);
            } else if let (Some(magic), Some(need)) = (magic_matched, payload_bytes_needed) {
                if packer.buf.len() >= 19 + need {
                    return finish_stealth_payload(magic, &packer.buf[19..19 + need], "stealth_alpha");
                }
            }
        }
    }
    None
}

/// Pass 2: Extract RGB-channel LSB stealth metadata (`stealth_rgbinfo` / `stealth_rgbcomp`)
/// from untouched RGB or RGBA pixel buffer (stride = 3 or 4).
pub fn extract_stealth_rgb(
    pixels: &[u8],
    width: u32,
    height: u32,
    stride: usize,
) -> Option<ParsedImageMeta> {
    let w = width as usize;
    let h = height as usize;
    if stride < 3 || w == 0 || h == 0 || pixels.len() < w.saturating_mul(h).saturating_mul(stride) {
        return None;
    }
    let mut packer = BitPacker::new(256);
    let mut magic_matched: Option<&'static [u8]> = None;
    let mut payload_bytes_needed: Option<usize> = None;

    for x in 0..w {
        for y in 0..h {
            let base = (y * w + x) * stride;
            for c in 0..3 {
                packer.push_bit(pixels[base + c] & 1);
                if magic_matched.is_none() && packer.buf.len() == 15 && packer.bit_count == 0 {
                    if packer.buf.as_slice() == b"stealth_rgbcomp" {
                        magic_matched = Some(b"stealth_rgbcomp");
                    } else if packer.buf.as_slice() == b"stealth_rgbinfo" {
                        magic_matched = Some(b"stealth_rgbinfo");
                    } else {
                        return None;
                    }
                } else if magic_matched.is_some()
                    && payload_bytes_needed.is_none()
                    && packer.buf.len() == 19
                    && packer.bit_count == 0
                {
                    let bit_len = u32::from_be_bytes([
                        packer.buf[15],
                        packer.buf[16],
                        packer.buf[17],
                        packer.buf[18],
                    ]) as usize;
                    let byte_len = bit_len / 8;
                    if byte_len == 0 || byte_len > 2 * 1024 * 1024 {
                        return None;
                    }
                    payload_bytes_needed = Some(byte_len);
                } else if let (Some(magic), Some(need)) = (magic_matched, payload_bytes_needed) {
                    if packer.buf.len() >= 19 + need {
                        return finish_stealth_payload(
                            magic,
                            &packer.buf[19..19 + need],
                            "stealth_rgb",
                        );
                    }
                }
            }
        }
    }
    None
}

/// Returns true only when at least one pixel has alpha <= 250.
/// NovelAI alpha LSB stealth writes 254/255 on opaque pixels and must remain false.
pub fn has_real_transparency(rgba: &[u8]) -> bool {
    rgba.chunks_exact(4).any(|px| px[3] <= 250)
}
