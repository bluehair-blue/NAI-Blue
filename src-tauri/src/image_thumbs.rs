use crate::image_meta::{
    extract_stealth_alpha, extract_stealth_rgb, has_real_transparency, parse_exif_orientation,
    ParsedImageMeta,
};
use fast_image_resize::images::Image;
use fast_image_resize::{MulDiv, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{DynamicImage, ImageEncoder, ImageReader, Limits, RgbImage};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};

pub const THUMB_TIER_SM: u32 = 480;
pub const THUMB_TIER_LG: u32 = 960;
const JPEG_QUALITY: u8 = 82;
const MAX_DECODE_DIM: u32 = 16_384;
const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;
const LARGE_IMAGE_PIXELS: u64 = 25_000_000;
const LRU_DEBOUNCE_MS: i64 = 60_000;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
pub struct GeneratedThumb {
    pub content_sha256: String,
    pub thumb_key: String,
    pub tier: u32,
    pub ext: String,
    pub path: PathBuf,
    pub byte_size: u64,
    pub width: u32,
    pub height: u32,
    #[allow(dead_code)]
    pub has_real_alpha: bool,
    pub stealth_meta: Option<ParsedImageMeta>,
}

/// Coordinates single-flight thumbnail deduplication, large-image decode serialization,
/// and debounced LRU access tracking to avoid redundant SQLite WAL writes.
pub struct ThumbnailPipeline {
    cache_dir: PathBuf,
    in_flight: Mutex<HashSet<(String, u32)>>,
    in_flight_cv: Condvar,
    large_decode_gate: Mutex<()>,
    lru_pending: Mutex<HashMap<String, i64>>,
    lru_last_recorded: Mutex<HashMap<String, i64>>,
}

impl ThumbnailPipeline {
    pub fn new(cache_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Failed to create thumbnail cache dir: {e}"))?;
        Ok(Self {
            cache_dir,
            in_flight: Mutex::new(HashSet::new()),
            in_flight_cv: Condvar::new(),
            large_decode_gate: Mutex::new(()),
            lru_pending: Mutex::new(HashMap::new()),
            lru_last_recorded: Mutex::new(HashMap::new()),
        })
    }

    #[allow(dead_code)]
    pub fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }

    pub fn thumb_path(&self, thumb_key: &str, tier: u32, ext: &str) -> PathBuf {
        let shard = thumb_key.get(..2).unwrap_or("00");
        self.cache_dir
            .join(shard)
            .join(format!("{thumb_key}_{tier}.{ext}"))
    }

    pub fn record_access(&self, thumb_key: &str, now_ms: i64) {
        let mut last = self.lru_last_recorded.lock().unwrap();
        if let Some(&prev) = last.get(thumb_key) {
            if now_ms.saturating_sub(prev) < LRU_DEBOUNCE_MS {
                return;
            }
        }
        last.insert(thumb_key.to_string(), now_ms);
        drop(last);
        let mut pending = self.lru_pending.lock().unwrap();
        pending.insert(thumb_key.to_string(), now_ms);
    }

    pub fn drain_lru_touches(&self) -> Vec<(String, i64)> {
        let mut pending = self.lru_pending.lock().unwrap();
        pending.drain().collect()
    }

    fn acquire_single_flight(&self, key: (String, u32)) -> SingleFlightGuard<'_> {
        let mut set = self.in_flight.lock().unwrap();
        while set.contains(&key) {
            set = self.in_flight_cv.wait(set).unwrap();
        }
        set.insert(key.clone());
        SingleFlightGuard {
            pipeline: self,
            key,
        }
    }

    /// Generates (or reuses cached) thumbnail from raw image bytes.
    /// Strict pipeline order:
    /// 1. Compute SHA-256 content key + single-flight dedup
    /// 2. Check existing cache hit
    /// 3. Decode with strict resolution/memory limits
    /// 4. Pass 2 stealth LSB extraction on untouched raw pixels (before rotation/premultiply/resize)
    /// 5. Real transparency detection (`alpha <= 250`, ignoring NovelAI stealth 254/255)
    /// 6. EXIF orientation correction (1..=8)
    /// 7. Premultiplied alpha SIMD resize (`MulDiv`) for transparent images, RGB SIMD resize for opaque
    /// 8. Atomic temp write + rename
    pub fn ensure_thumbnail_from_bytes(
        &self,
        bytes: &[u8],
        tier: u32,
        need_stealth_pass2: bool,
    ) -> Result<GeneratedThumb, String> {
        let content_sha256 = sha256_hex(bytes);
        let thumb_key = content_sha256[..32].to_string();

        let _guard = self.acquire_single_flight((thumb_key.clone(), tier));

        // Fast cache hit if stealth pass 2 isn't required.
        if !need_stealth_pass2 {
            for ext in ["jpg", "png"] {
                let candidate = self.thumb_path(&thumb_key, tier, ext);
                if let Ok(meta) = fs::metadata(&candidate) {
                    if meta.len() > 0 {
                        let (w, h) = image::image_dimensions(&candidate).unwrap_or((0, 0));
                        return Ok(GeneratedThumb {
                            content_sha256,
                            thumb_key,
                            tier,
                            ext: ext.to_string(),
                            path: candidate,
                            byte_size: meta.len(),
                            width: w,
                            height: h,
                            has_real_alpha: ext == "png",
                            stealth_meta: None,
                        });
                    }
                }
            }
        }

        let orientation = parse_exif_orientation(bytes);

        let mut limits = Limits::default();
        limits.max_image_width = Some(MAX_DECODE_DIM);
        limits.max_image_height = Some(MAX_DECODE_DIM);
        limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);

        let mut reader = ImageReader::new(std::io::Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| format!("Failed to guess image format: {e}"))?;
        reader.limits(limits);

        let is_large = reader
            .into_dimensions()
            .map(|(w, h)| (w as u64).saturating_mul(h as u64) > LARGE_IMAGE_PIXELS)
            .unwrap_or(false);

        let mut reader = ImageReader::new(std::io::Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| format!("Failed to re-open image reader: {e}"))?;
        let mut limits2 = Limits::default();
        limits2.max_image_width = Some(MAX_DECODE_DIM);
        limits2.max_image_height = Some(MAX_DECODE_DIM);
        limits2.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
        reader.limits(limits2);

        let decoded: DynamicImage = if is_large {
            let _big = self.large_decode_gate.lock().unwrap();
            reader.decode().map_err(|e| format!("Image decode failed: {e}"))?
        } else {
            reader.decode().map_err(|e| format!("Image decode failed: {e}"))?
        };

        // Step 4: Pass 2 stealth extraction BEFORE orientation/premultiply/resize.
        let mut stealth_meta = None;
        let has_alpha_channel = decoded.color().has_alpha();
        if need_stealth_pass2 {
            if has_alpha_channel {
                let rgba = decoded.to_rgba8();
                stealth_meta = extract_stealth_alpha(rgba.as_raw(), rgba.width(), rgba.height())
                    .or_else(|| extract_stealth_rgb(rgba.as_raw(), rgba.width(), rgba.height(), 4));
            } else {
                let rgb = decoded.to_rgb8();
                stealth_meta = extract_stealth_rgb(rgb.as_raw(), rgb.width(), rgb.height(), 3);
            }
        }

        // Step 5: Real transparency check (alpha <= 250 ignores stealth LSB 254/255).
        let has_real_alpha = if has_alpha_channel {
            let rgba = decoded.to_rgba8();
            has_real_transparency(rgba.as_raw())
        } else {
            false
        };

        // Step 6: EXIF orientation correction BEFORE resize.
        let oriented = apply_exif_orientation(decoded, orientation);

        let (src_w, src_h) = (oriented.width(), oriented.height());
        let scale = (tier as f64 / src_w.max(src_h).max(1) as f64).min(1.0);
        let dst_w = ((src_w as f64 * scale).round() as u32).max(1);
        let dst_h = ((src_h as f64 * scale).round() as u32).max(1);

        // Step 7: Resize & encode.
        let (ext, encoded_bytes) = if has_real_alpha {
            let rgba = oriented.to_rgba8();
            let mut src_img = Image::from_vec_u8(src_w, src_h, rgba.into_raw(), PixelType::U8x4)
                .map_err(|e| format!("RGBA image wrapper failed: {e}"))?;
            let mul_div = MulDiv::default();
            mul_div
                .multiply_alpha_inplace(&mut src_img)
                .map_err(|e| format!("Premultiply alpha failed: {e}"))?;

            let mut dst_img = Image::new(dst_w, dst_h, PixelType::U8x4);
            let mut resizer = Resizer::new();
            let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(
                fast_image_resize::FilterType::CatmullRom,
            ));
            resizer
                .resize(&src_img, &mut dst_img, Some(&options))
                .map_err(|e| format!("RGBA resize failed: {e}"))?;
            mul_div
                .divide_alpha_inplace(&mut dst_img)
                .map_err(|e| format!("Unpremultiply alpha failed: {e}"))?;

            let mut out = Vec::with_capacity(32 * 1024);
            let enc = PngEncoder::new(&mut out);
            enc.write_image(dst_img.buffer(), dst_w, dst_h, image::ExtendedColorType::Rgba8)
                .map_err(|e| format!("PNG thumbnail encode failed: {e}"))?;
            ("png", out)
        } else {
            let rgb = oriented.to_rgb8();
            let mut dst_img = Image::new(dst_w, dst_h, PixelType::U8x3);
            let mut resizer = Resizer::new();
            let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(
                fast_image_resize::FilterType::CatmullRom,
            ));
            resizer
                .resize(&rgb, &mut dst_img, Some(&options))
                .map_err(|e| format!("RGB resize failed: {e}"))?;

            let out_rgb = RgbImage::from_raw(dst_w, dst_h, dst_img.into_vec())
                .ok_or_else(|| "Failed to reconstruct RGB thumbnail".to_string())?;
            let mut out = Vec::with_capacity(24 * 1024);
            {
                let mut enc = JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY);
                enc.encode_image(&out_rgb)
                    .map_err(|e| format!("JPEG thumbnail encode failed: {e}"))?;
            }
            ("jpg", out)
        };

        // Step 8: Atomic temp write + rename into shard directory.
        let final_path = self.thumb_path(&thumb_key, tier, ext);
        if let Some(parent) = final_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create thumb shard dir: {e}"))?;
        }
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = final_path.with_extension(format!(
            "tmp.{}.{seq}",
            std::process::id()
        ));
        {
            let mut file = fs::File::create(&tmp_path)
                .map_err(|e| format!("Failed to create temp thumb file: {e}"))?;
            file.write_all(&encoded_bytes)
                .map_err(|e| format!("Failed to write temp thumb file: {e}"))?;
            file.flush()
                .map_err(|e| format!("Failed to flush temp thumb file: {e}"))?;
            file.sync_all()
                .map_err(|e| format!("Failed to sync temp thumb file: {e}"))?;
        }
        if let Err(err) = fs::rename(&tmp_path, &final_path) {
            if final_path.exists() {
                let _ = fs::remove_file(&tmp_path);
            } else {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("Failed to publish thumbnail: {err}"));
            }
        }

        Ok(GeneratedThumb {
            content_sha256,
            thumb_key,
            tier,
            ext: ext.to_string(),
            path: final_path,
            byte_size: encoded_bytes.len() as u64,
            width: dst_w,
            height: dst_h,
            has_real_alpha,
            stealth_meta,
        })
    }

    pub fn ensure_thumbnail_from_file(
        &self,
        src_path: &Path,
        tier: u32,
        need_stealth_pass2: bool,
    ) -> Result<GeneratedThumb, String> {
        let bytes = fs::read(src_path).map_err(|e| format!("Failed to read image: {e}"))?;
        self.ensure_thumbnail_from_bytes(&bytes, tier, need_stealth_pass2)
    }
}

struct SingleFlightGuard<'a> {
    pipeline: &'a ThumbnailPipeline,
    key: (String, u32),
}

impl Drop for SingleFlightGuard<'_> {
    fn drop(&mut self) {
        let mut set = self.pipeline.in_flight.lock().unwrap();
        set.remove(&self.key);
        self.pipeline.in_flight_cv.notify_all();
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut s = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

pub fn apply_exif_orientation(img: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

pub fn default_worker_counts(is_mobile: bool) -> (usize, usize) {
    if is_mobile {
        return (2, 1);
    }
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let p0_p1 = (cores / 2).clamp(2, 4);
    let p2 = (cores / 4).clamp(1, 2);
    (p0_p1, p2)
}

#[cfg(target_os = "windows")]
pub fn lower_current_thread_priority() {
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
    };
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn lower_current_thread_priority() {}
