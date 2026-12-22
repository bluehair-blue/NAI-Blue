use crate::fs_watcher::{FolderWatchStatus, FolderWatchTarget, WatchEvent};
use crate::image_file_ops::{
    assert_within_authorized_roots_allow_long, complete_folder_sync, execute_file_renames,
    execute_move_images, execute_relocate_folder, execute_restore_trashed_images,
    execute_trash_images, recover_incomplete_journals, FileOpResult, FileRenameSpec,
    RecoveryReport, RelocateFolderInput, RestoreTrashResult,
};
use crate::image_index::{
    CacheStats, FolderScanResult, ImageAnnotationBackupRow, ImageDetailRecord, ImageIndexItem,
    ImageIndexState, ImageIndexStatus, ImagePageQuery, ImagePageResult, SceneArtifactSummary,
    ThumbBatchResult, UpsertIndexRecordInput,
};
use crate::image_meta::{parse_container_metadata, ParsedImageMeta};
use crate::image_thumbs::THUMB_TIER_SM;
use base64::Engine;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct ManagedImageIndex(pub Arc<ImageIndexState>);

pub fn initialize_image_index(app: &AppHandle) -> Result<ManagedImageIndex, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
    let app_cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve app_cache_dir: {e}"))?;

    let db_path = app_data.join("index").join("image-index.sqlite3");
    let thumb_cache_dir = app_cache.join("thumbs");

    let mut initial_roots = vec![app_data.clone()];
    #[cfg(not(mobile))]
    {
        if let Ok(pictures) = app.path().picture_dir() {
            initial_roots.push(pictures);
        }
    }

    let is_mobile = cfg!(mobile);
    let state = match ImageIndexState::open(
        db_path.clone(),
        thumb_cache_dir.clone(),
        initial_roots.clone(),
        is_mobile,
    ) {
        Ok(s) => s,
        Err(primary_err) => {
            // Never abort app startup if the primary index DB path is temporarily inaccessible.
            let fallback_dir = std::env::temp_dir().join(format!("nai-blue-index-fallback-{}", std::process::id()));
            eprintln!("[ImageIndex] Primary DB init failed ({primary_err}); falling back to {}", fallback_dir.display());
            ImageIndexState::open(
                fallback_dir.join("image-index.sqlite3"),
                fallback_dir.join("thumbs"),
                initial_roots,
                is_mobile,
            )?
        }
    };

    // Authorize thumbnail cache directory for Tauri's assetProtocol (`convertFileSrc`).
    let _ = app
        .asset_protocol_scope()
        .allow_directory(&thumb_cache_dir, true);

    // Watcher pushes carry folder ids and counts only.
    let emitter = app.clone();
    state.watch_manager.set_event_sink(Arc::new(move |event| match event {
        WatchEvent::Changed(payload) => {
            let _ = emitter.emit_to("main", "image-index:changed", payload);
        }
        WatchEvent::Status(payload) => {
            let _ = emitter.emit_to("main", "image-index:watch-status", payload);
        }
    }));

    Ok(ManagedImageIndex(Arc::new(state)))
}

#[tauri::command]
pub async fn image_index_query_page(
    state: State<'_, ManagedImageIndex>,
    query: ImagePageQuery,
) -> Result<ImagePageResult, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.query_page(&query))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_get_item_rank(
    state: State<'_, ManagedImageIndex>,
    query: ImagePageQuery,
    anchor_image_id: String,
) -> Result<Option<usize>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.get_item_rank(&query, &anchor_image_id))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_get_detail(
    state: State<'_, ManagedImageIndex>,
    image_id: String,
) -> Result<Option<ImageDetailRecord>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.get_image_detail(&image_id))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_resolve_artifact_path(
    state: State<'_, ManagedImageIndex>,
    artifact_id: String,
) -> Result<Option<String>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.resolve_current_path_by_artifact_id(&artifact_id))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_find_by_path(
    state: State<'_, ManagedImageIndex>,
    file_path: String,
) -> Result<Option<String>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.find_active_image_id_by_path(&file_path))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_scan_folder(
    state: State<'_, ManagedImageIndex>,
    folder_id: String,
    folder_path: String,
    scene_folder_paths: Option<Vec<String>>,
) -> Result<FolderScanResult, String> {
    let idx = Arc::clone(&state.0);
    let scene_dirs: Vec<PathBuf> = scene_folder_paths.unwrap_or_default().into_iter().map(PathBuf::from).collect();
    tokio::task::spawn_blocking(move || idx.scan_folder_with_scenes(&folder_id, Path::new(&folder_path), &scene_dirs))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_process_pending_metadata(
    state: State<'_, ManagedImageIndex>,
    folder_id: Option<String>,
    batch_limit: Option<usize>,
) -> Result<(usize, i64), String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || {
        idx.process_pending_metadata_pass1(folder_id.as_deref(), batch_limit.unwrap_or(200))
    })
    .await
    .map_err(|e| format!("Join error: {e}"))?
}

/// Stops in-flight scan hashing and Pass 1 reads at their next file boundary; returns the new epoch.
#[tauri::command]
pub async fn image_index_cancel_background_work(
    state: State<'_, ManagedImageIndex>,
) -> Result<u64, String> {
    Ok(state.0.cancel_background_work())
}

/// Replaces the set of natively watched folders; returns one status per requested folder.
#[tauri::command]
pub async fn image_index_sync_folder_watches(
    state: State<'_, ManagedImageIndex>,
    folders: Vec<FolderWatchTarget>,
) -> Result<Vec<FolderWatchStatus>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || Ok(idx.sync_folder_watches(&folders)))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_get_folder_watch_statuses(
    state: State<'_, ManagedImageIndex>,
) -> Result<Vec<FolderWatchStatus>, String> {
    Ok(state.0.folder_watch_statuses())
}

#[tauri::command]
pub async fn image_index_ensure_thumbnails(
    state: State<'_, ManagedImageIndex>,
    image_ids: Vec<String>,
    tier: Option<u32>,
    priority: Option<u8>,
) -> Result<ThumbBatchResult, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || {
        idx.ensure_thumbnails_batch(&image_ids, tier.unwrap_or(THUMB_TIER_SM), priority.unwrap_or(0))
    })
    .await
    .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_upsert_records(
    state: State<'_, ManagedImageIndex>,
    records: Vec<UpsertIndexRecordInput>,
) -> Result<usize, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.upsert_records(&records))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_ingest_generated(
    state: State<'_, ManagedImageIndex>,
    record: UpsertIndexRecordInput,
    raw_bytes_base64: String,
) -> Result<ImageIndexItem, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(raw_bytes_base64.trim())
            .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
        idx.ingest_generated_image(&record, &raw)
    })
    .await
    .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_get_scene_artifact_summaries(
    state: State<'_, ManagedImageIndex>,
    scene_ids: Vec<String>,
) -> Result<Vec<SceneArtifactSummary>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.get_scene_artifact_summaries(&scene_ids))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_update_annotations(
    state: State<'_, ManagedImageIndex>,
    image_ids: Vec<String>,
    seen: Option<bool>,
    excluded: Option<bool>,
    favorite: Option<bool>,
) -> Result<usize, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.update_annotations(&image_ids, seen, excluded, favorite))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_maintain_cache(
    state: State<'_, ManagedImageIndex>,
    protect_keys: Option<Vec<String>>,
) -> Result<CacheStats, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || {
        idx.maintain_thumb_cache(protect_keys.as_deref().unwrap_or(&[]))
    })
    .await
    .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_get_cache_stats(
    state: State<'_, ManagedImageIndex>,
) -> Result<CacheStats, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.get_cache_stats())
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_clear_thumbs(
    state: State<'_, ManagedImageIndex>,
) -> Result<CacheStats, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.clear_thumb_cache())
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_export_annotations(
    state: State<'_, ManagedImageIndex>,
) -> Result<Vec<ImageAnnotationBackupRow>, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.export_annotations())
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_rename_files(
    state: State<'_, ManagedImageIndex>,
    specs: Vec<FileRenameSpec>,
) -> Result<FileOpResult, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || execute_file_renames(&idx, &specs, None))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_move_files(
    state: State<'_, ManagedImageIndex>,
    image_ids: Vec<String>,
    target_folder_id: String,
    target_folder_path: String,
) -> Result<FileOpResult, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || {
        execute_move_images(
            &idx,
            &image_ids,
            &target_folder_id,
            Path::new(&target_folder_path),
            None,
        )
    })
    .await
    .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_relocate_folder(
    state: State<'_, ManagedImageIndex>,
    input: RelocateFolderInput,
) -> Result<FileOpResult, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || execute_relocate_folder(&idx, &input))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_complete_folder_sync(
    state: State<'_, ManagedImageIndex>,
    op_id: String,
) -> Result<(), String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || complete_folder_sync(&idx, &op_id))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_trash_files(
    app: AppHandle,
    state: State<'_, ManagedImageIndex>,
    image_ids: Vec<String>,
) -> Result<FileOpResult, String> {
    let trash_root = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Resolve app_data_dir failed: {e}"))?
        .join("trash");
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || execute_trash_images(&idx, &image_ids, &trash_root))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_restore_trashed(
    app: AppHandle,
    state: State<'_, ManagedImageIndex>,
    image_ids: Vec<String>,
    fallback_output_dir: Option<String>,
) -> Result<RestoreTrashResult, String> {
    let fallback = match fallback_output_dir {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Resolve app_data_dir failed: {e}"))?
            .join("NAI_Blue_Output"),
    };
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || execute_restore_trashed_images(&idx, &image_ids, &fallback))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_recover_journals(
    state: State<'_, ManagedImageIndex>,
) -> Result<RecoveryReport, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || recover_incomplete_journals(&idx))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_import_annotations(
    state: State<'_, ManagedImageIndex>,
    rows: Vec<ImageAnnotationBackupRow>,
) -> Result<usize, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || idx.import_annotations(&rows))
        .await
        .map_err(|e| format!("Join error: {e}"))?
}

#[tauri::command]
pub async fn image_index_get_status(
    state: State<'_, ManagedImageIndex>,
) -> Result<ImageIndexStatus, String> {
    Ok(state.0.status())
}

#[tauri::command]
pub async fn image_index_parse_file_metadata(
    state: State<'_, ManagedImageIndex>,
    file_path: String,
) -> Result<ParsedImageMeta, String> {
    let idx = Arc::clone(&state.0);
    tokio::task::spawn_blocking(move || {
        let roots = idx.authorized_roots_snapshot();
        let p = assert_within_authorized_roots_allow_long(Path::new(&file_path), &roots)?;
        let bytes = std::fs::read(&p).map_err(|e| format!("Read image failed: {e}"))?;
        let sidecar = crate::image_index::sidecar_path_for(&p);
        Ok(parse_container_metadata(&bytes, sidecar.as_deref()))
    })
    .await
    .map_err(|e| format!("Join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image_file_ops::{
        write_test_journal_row, DescendantFolderSpec,
    };
    use crate::image_meta::{extract_stealth_alpha, extract_stealth_rgb, has_real_transparency};
    use crate::image_thumbs::{ThumbnailPipeline, THUMB_TIER_LG};
    use serde_json::Value;
    use std::fs;
    use std::sync::atomic::Ordering;

    fn golden_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("tests")
            .join("fixtures")
            .join("metadata-golden")
    }

    fn temp_workspace(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nai-blue-phase4-test-{name}-{}-{}",
            std::process::id(),
            crate::image_index::now_epoch_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn golden_metadata_fixtures_match_expected_parity() {
        let dir = golden_dir();
        let manifest_raw = fs::read_to_string(dir.join("manifest.json")).expect("manifest.json");
        let entries: Vec<Value> = serde_json::from_str(&manifest_raw).unwrap();
        assert!(entries.len() >= 12);

        let cache_dir = temp_workspace("golden-thumbs");
        let thumbs = ThumbnailPipeline::new(cache_dir.clone()).unwrap();

        for entry in entries {
            let file = entry["file"].as_str().unwrap();
            let exp = &entry["expected"];
            let bytes = fs::read(dir.join(file)).expect(file);
            let mut meta = parse_container_metadata(&bytes, None);

            // If PNG had no container metadata and isn't corrupt, run Pass 2 stealth via decode.
            if !meta.parsed && meta.format == "png" && exp["corrupt"].as_bool() != Some(true) {
                if let Ok(decoded) = image::load_from_memory(&bytes) {
                    if decoded.color().has_alpha() {
                        let rgba = decoded.to_rgba8();
                        if let Some(sm) = extract_stealth_alpha(rgba.as_raw(), rgba.width(), rgba.height()) {
                            meta = sm;
                        }
                    } else {
                        let rgb = decoded.to_rgb8();
                        if let Some(sm) = extract_stealth_rgb(rgb.as_raw(), rgb.width(), rgb.height(), 3) {
                            meta = sm;
                        }
                    }
                }
            }

            assert_eq!(meta.parsed, exp["parsed"].as_bool().unwrap(), "parsed mismatch for {file}");
            if let Some(p) = exp["prompt"].as_str() {
                assert_eq!(meta.prompt, p, "prompt mismatch for {file}");
            }
            if let Some(uc) = exp["negativePrompt"].as_str() {
                assert_eq!(meta.negative_prompt, uc, "uc mismatch for {file}");
            }
            if let Some(seed) = exp["seed"].as_i64() {
                assert_eq!(meta.seed, Some(seed), "seed mismatch for {file}");
            }
            if let Some(steps) = exp["steps"].as_i64() {
                assert_eq!(meta.steps, Some(steps), "steps mismatch for {file}");
            }
            if let Some(uc) = exp["useCoords"].as_bool() {
                assert_eq!(meta.use_coords, Some(uc), "useCoords mismatch for {file}");
            }
            if let Some(cc) = exp["characterCount"].as_u64() {
                assert_eq!(meta.character_count, cc as usize, "characterCount mismatch for {file}");
            }
            if let Some(orient) = exp["exifOrientation"].as_u64() {
                assert_eq!(meta.exif_orientation, orient as u16, "orientation mismatch for {file}");
            }
            if let Some(base) = exp["promptPartsBase"].as_str() {
                assert_eq!(
                    meta.prompt_parts.as_ref().map(|pp| pp.base.as_str()),
                    Some(base),
                    "promptParts.base mismatch for {file}"
                );
            }
            if let Some(has_alpha) = exp["hasRealAlpha"].as_bool() {
                let decoded = image::load_from_memory(&bytes).expect(file);
                let actual_alpha = if decoded.color().has_alpha() {
                    has_real_transparency(decoded.to_rgba8().as_raw())
                } else {
                    false
                };
                assert_eq!(actual_alpha, has_alpha, "hasRealAlpha mismatch for {file}");

                // Verify thumbnail output format: PNG only for real alpha, JPEG for opaque & alpha-254 stealth!
                let gen = thumbs
                    .ensure_thumbnail_from_bytes(&bytes, THUMB_TIER_SM, file.contains("stealth"))
                    .expect(file);
                assert_eq!(
                    gen.ext,
                    if has_alpha { "png" } else { "jpg" },
                    "thumb ext mismatch for {file}"
                );
                assert!(gen.path.is_file());
                if file.contains("stealth") {
                    assert!(gen.stealth_meta.as_ref().map(|m| m.parsed).unwrap_or(false));
                }
            }
        }
        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn sqlite_trigram_search_tiebreaker_rank_and_watermark_pagination() {
        let ws = temp_workspace("sqlite-query");
        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();

        // Insert 30 items with identical created_at timestamps to test strict deterministic tie-breakers!
        let mut recs = Vec::new();
        for i in 0..30 {
            recs.push(UpsertIndexRecordInput {
                id: format!("img-{i:03}"),
                folder_id: "folder-a".to_string(),
                scene_ids: if i % 2 == 0 {
                    vec!["scene-1".to_string()]
                } else {
                    vec!["scene-1".to_string(), "scene-2".to_string()]
                },
                file_name: format!("pic_{i}.png"),
                file_path: ws.join(format!("pic_{i}.png")).to_string_lossy().to_string(),
                file_size: 1024,
                mtime_ms: 1700000000000,
                created_at: 1700000000000, // intentionally tied!
                width: 832,
                height: 1216,
                format: "png".to_string(),
                content_sha256: None,
                seed: Some(100 + (i as i64 % 5)),
                model: "nai-diffusion-5-curated".to_string(),
                prompt: if i == 7 {
                    "1girl, blue_hair, 나하린, school_uniform".to_string()
                } else {
                    "1girl, red_eyes, classroom".to_string()
                },
                negative_prompt: "lowres".to_string(),
                parsed_params_json: None,
                raw_format: Some("novelai".to_string()),
                source: "app".to_string(),
                production_run_id: Some("run-1".to_string()),
                production_job_key: Some("job-1".to_string()),
                excluded: false,
                seen: i >= 3,
                favorite: false,
                sidecar_path: None,
                artifact_id: Some(format!("art-{i:03}")),
                source_job_id: None,
            });
        }
        state.upsert_records(&recs).unwrap();

        // 1. Trigram search for underscore tag (`blue_h`) & CJK (`나하린`) + short 2-char LIKE (`나하`)
        for term in ["blue_h", "나하린", "나하"] {
            let page = state
                .query_page(&ImagePageQuery {
                    folder_id: Some("folder-a".to_string()),
                    folder_ids: None,
                    scene_id: None,
                    only_unassigned: None,
                    production_run_id: None,
                    production_job_key: None,
                    exclude_hidden: None,
                    only_unseen: None,
                    search_query: Some(term.to_string()),
                    sort_by: "created_desc".to_string(),
                    page: 1,
                    page_size: 24,
                    thumb_tier: Some(THUMB_TIER_SM),
                    snapshot_watermark: None,
                })
                .unwrap();
            assert_eq!(page.total_count, 1, "search failed for term={term}");
            assert_eq!(page.items[0].id, "img-007");
        }

        // 2. Deterministic tie-breaker: get_item_rank MUST match exact position in query_page!
        for sort_by in ["created_desc", "name_asc", "seed_asc"] {
            let q = ImagePageQuery {
                folder_id: Some("folder-a".to_string()),
                folder_ids: None,
                scene_id: None,
                only_unassigned: None,
                production_run_id: None,
                production_job_key: None,
                exclude_hidden: None,
                only_unseen: None,
                search_query: None,
                sort_by: sort_by.to_string(),
                page: 1,
                page_size: 30,
                thumb_tier: Some(THUMB_TIER_SM),
                snapshot_watermark: None,
            };
            let full = state.query_page(&q).unwrap();
            for (expected_idx, item) in full.items.iter().enumerate() {
                let rk = state.get_item_rank(&q, &item.id).unwrap();
                assert_eq!(rk, Some(expected_idx), "rank mismatch for {} under {sort_by}", item.id);
            }
        }

        // 3. Natural filename sort: pic_2.png MUST come before pic_10.png
        let name_page = state
            .query_page(&ImagePageQuery {
                folder_id: Some("folder-a".to_string()),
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
                page_size: 30,
                thumb_tier: None,
                snapshot_watermark: None,
            })
            .unwrap();
        let pos2 = name_page.items.iter().position(|x| x.file_name == "pic_2.png").unwrap();
        let pos10 = name_page.items.iter().position(|x| x.file_name == "pic_10.png").unwrap();
        assert!(pos2 < pos10, "natural filename sort failed");

        // 4. Batched MCP scene artifact summaries (many-to-many deduplicated!)
        let summaries = state
            .get_scene_artifact_summaries(&["scene-1".to_string(), "scene-2".to_string()])
            .unwrap();
        assert_eq!(summaries[0].total_artifact_count, 30);
        assert_eq!(summaries[1].total_artifact_count, 15);

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn file_ops_swap_rename_rollback_cascading_folder_move_and_smart_trash_restore() {
        let ws = temp_workspace("file-ops");
        let parent_dir = ws.join("parent");
        let child_dir = parent_dir.join("child");
        let trash_dir = ws.join("trash");
        let fallback_dir = ws.join("fallback");
        fs::create_dir_all(&child_dir).unwrap();

        let sample_png = fs::read(golden_dir().join("01-novelai-text-v45.png")).unwrap();
        let file_a = parent_dir.join("A.png");
        let file_b = parent_dir.join("B.png");
        let file_child = child_dir.join("C.png");
        fs::write(&file_a, &sample_png).unwrap();
        fs::write(&file_b, &sample_png).unwrap();
        fs::write(&file_child, &sample_png).unwrap();

        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();

        // Scan both folders + Pass 1 metadata
        let s1 = state.scan_folder("folder-parent", &parent_dir).unwrap();
        assert_eq!(s1.added, 2);
        let s2 = state.scan_folder("folder-child", &child_dir).unwrap();
        assert_eq!(s2.added, 1);
        state.process_pending_metadata_pass1(None, 50).unwrap();

        let parent_items = state
            .query_page(&ImagePageQuery {
                folder_id: Some("folder-parent".to_string()),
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
                thumb_tier: None,
                snapshot_watermark: None,
            })
            .unwrap()
            .items;
        let id_a = parent_items.iter().find(|x| x.file_name == "A.png").unwrap().id.clone();
        let id_b = parent_items.iter().find(|x| x.file_name == "B.png").unwrap().id.clone();

        // 1. Injected failure mid-rename MUST roll back completely!
        let fail_res = execute_file_renames(
            &state,
            &[
                FileRenameSpec { image_id: id_a.clone(), new_file_name: "A_new.png".to_string() },
                FileRenameSpec { image_id: id_b.clone(), new_file_name: "B_new.png".to_string() },
            ],
            Some(1),
        )
        .unwrap();
        assert_eq!(fail_res.status, "rolled_back");
        assert!(file_a.is_file() && file_b.is_file());
        assert!(!parent_dir.join("A_new.png").exists());

        // 2. Swap rename (A.png <-> B.png) succeeds via 2-step swap!
        let swap_res = execute_file_renames(
            &state,
            &[
                FileRenameSpec { image_id: id_a.clone(), new_file_name: "B.png".to_string() },
                FileRenameSpec { image_id: id_b.clone(), new_file_name: "A.png".to_string() },
            ],
            None,
        )
        .unwrap();
        assert_eq!(swap_res.status, "committed");
        assert!(file_a.is_file() && file_b.is_file());

        // 3. Cascading parent folder relocation updates BOTH parent and registered child!
        let new_parent = ws.join("parent_moved");
        let reloc = execute_relocate_folder(
            &state,
            &RelocateFolderInput {
                folder_id: "folder-parent".to_string(),
                old_path: parent_dir.to_string_lossy().to_string(),
                new_path: new_parent.to_string_lossy().to_string(),
                descendants: vec![DescendantFolderSpec {
                    folder_id: "folder-child".to_string(),
                    old_path: child_dir.to_string_lossy().to_string(),
                }],
                scene_folder: false,
            },
        )
        .unwrap();
        assert_eq!(reloc.status, "pending_folder_sync");
        assert!(state.folder_locks.is_locked("folder-parent"));
        assert!(state.folder_locks.is_locked("folder-child"));
        assert_eq!(reloc.pending_folder_sync.as_ref().unwrap().folders.len(), 2);

        // Complete JS sync and verify child image path was cascaded!
        complete_folder_sync(&state, &reloc.op_id).unwrap();
        assert!(!state.folder_locks.is_locked("folder-child"));
        let child_after = state
            .query_page(&ImagePageQuery {
                folder_id: Some("folder-child".to_string()),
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
                thumb_tier: None,
                snapshot_watermark: None,
            })
            .unwrap()
            .items;
        assert!(child_after[0].file_path.contains("parent_moved"));
        assert!(Path::new(&child_after[0].file_path).is_file());

        // 4. Trash + collision-safe restore (`-restored` suffix) when a new file occupies original spot!
        let trash_res = execute_trash_images(&state, &[id_a.clone()], &trash_dir).unwrap();
        assert_eq!(trash_res.status, "committed");
        // Drop a colliding file at B.png (id_a's current path after swap)
        fs::write(new_parent.join("B.png"), b"collider").unwrap();
        let restored = execute_restore_trashed_images(&state, &[id_a.clone()], &fallback_dir).unwrap();
        assert_eq!(restored.outcomes.len(), 1);
        assert!(restored.outcomes[0].renamed_on_restore);
        assert_eq!(restored.outcomes[0].restored_file_name, "B-restored.png");
        assert!(Path::new(&restored.outcomes[0].restored_path).is_file());

        // 5. Simulate abrupt crash during `executing` journal and verify startup recovery rolls back!
        let moved_temp = new_parent.join("crashed_dst.png");
        let cur_b = new_parent.join("A.png");
        fs::rename(&cur_b, &moved_temp).unwrap();
        write_test_journal_row(
            &state,
            "crash-op-1",
            "rename",
            "executing",
            vec!["folder-parent".to_string()],
            vec![(
                id_b.clone(),
                "folder-parent".to_string(),
                cur_b.to_string_lossy().to_string(),
                moved_temp.to_string_lossy().to_string(),
                "moved".to_string(),
            )],
        )
        .unwrap();
        let rec = recover_incomplete_journals(&state).unwrap();
        assert_eq!(rec.rolled_back, vec!["crash-op-1".to_string()]);
        assert!(cur_b.is_file());
        assert!(!moved_temp.exists());

        // 5b. Simulate abrupt crash during `committing_sqlite` and verify startup recovery rolls forward!
        let rolled_forward_dst = new_parent.join("A_committed.png");
        fs::rename(&cur_b, &rolled_forward_dst).unwrap();
        write_test_journal_row(
            &state,
            "crash-op-2",
            "rename",
            "committing_sqlite",
            vec!["folder-parent".to_string()],
            vec![(
                id_b.clone(),
                "folder-parent".to_string(),
                cur_b.to_string_lossy().to_string(),
                rolled_forward_dst.to_string_lossy().to_string(),
                "moved".to_string(),
            )],
        )
        .unwrap();
        let rec_fwd = recover_incomplete_journals(&state).unwrap();
        assert_eq!(rec_fwd.rolled_forward, vec!["crash-op-2".to_string()]);
        assert!(rolled_forward_dst.is_file());
        let after_fwd = state
            .query_page(&ImagePageQuery {
                folder_id: Some("folder-parent".to_string()),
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
                thumb_tier: None,
                snapshot_watermark: None,
            })
            .unwrap()
            .items;
        assert!(after_fwd.iter().any(|x| x.id == id_b && x.file_name == "A_committed.png"));

        // 6. Thumbnail 960px on-demand & 90% P2 cap pause verification
        let th_lg = state.ensure_thumbnails_batch(&[id_a.clone()], THUMB_TIER_LG, 0).unwrap();
        assert_eq!(th_lg.generated, 1);
        state.cache_cap_bytes.store(1, Ordering::Relaxed);
        let p2_paused = state.ensure_thumbnails_batch(&[id_b.clone()], THUMB_TIER_SM, 2).unwrap();
        assert!(p2_paused.paused_by_cap);

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn review_regression_chain_rename_swap_rollback_korean_folder_move_trash_and_security() {
        let ws = temp_workspace("review-regressions");
        let work_dir = ws.join("작품폴더");
        let child_dir = work_dir.join("하위폴더");
        let trash_dir = ws.join("trash");
        let outside_dir = std::env::temp_dir().join(format!("nai-blue-outside-{}", std::process::id()));
        fs::create_dir_all(&child_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let sample_png = fs::read(golden_dir().join("01-novelai-text-v45.png")).unwrap();
        let file_a = work_dir.join("01_나하린.png");
        let file_b = work_dir.join("02_나하린.png");
        let file_trash = work_dir.join("03_휴지통대상.png");
        let file_child = child_dir.join("04_자손.png");
        fs::write(&file_a, &sample_png).unwrap();
        fs::write(&file_b, &sample_png).unwrap();
        fs::write(&file_trash, &sample_png).unwrap();
        fs::write(&file_child, &sample_png).unwrap();

        let state = ImageIndexState::open(
            ws.join("index/image-index.sqlite3"),
            ws.join("cache/thumbs"),
            vec![ws.clone()],
            false,
        )
        .unwrap();

        // 1. Unauthorized directory scan must be rejected!
        assert!(state.scan_folder("outside", &outside_dir).is_err());

        // 2. Relocating the authorized root itself must be rejected!
        let root_move = execute_relocate_folder(
            &state,
            &RelocateFolderInput {
                folder_id: "root".to_string(),
                old_path: ws.to_string_lossy().to_string(),
                new_path: ws.with_file_name("moved-root").to_string_lossy().to_string(),
                descendants: vec![],
                scene_folder: false,
            },
        );
        assert!(root_move.is_err());

        state.scan_folder("f1", &work_dir).unwrap();
        state.scan_folder("f10", &child_dir).unwrap();
        state.process_pending_metadata_pass1(None, 50).unwrap();

        let items = state
            .query_page(&ImagePageQuery {
                folder_id: Some("f1".to_string()),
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
                thumb_tier: None,
                snapshot_watermark: None,
            })
            .unwrap()
            .items;
        let id_a = items.iter().find(|x| x.file_name == "01_나하린.png").unwrap().id.clone();
        let id_b = items.iter().find(|x| x.file_name == "02_나하린.png").unwrap().id.clone();
        let id_t = items.iter().find(|x| x.file_name == "03_휴지통대상.png").unwrap().id.clone();

        // 3. Chain rename [01 -> 02, 02 -> 03_shifted] MUST succeed cleanly in natural order!
        let chain = execute_file_renames(
            &state,
            &[
                FileRenameSpec { image_id: id_a.clone(), new_file_name: "02_나하린.png".to_string() },
                FileRenameSpec { image_id: id_b.clone(), new_file_name: "03_shifted.png".to_string() },
            ],
            None,
        )
        .unwrap();
        assert_eq!(chain.status, "committed");
        assert!(work_dir.join("02_나하린.png").is_file());
        assert!(work_dir.join("03_shifted.png").is_file());
        assert!(!work_dir.join("01_나하린.png").exists());

        // 4. Swap A<->B failure mid-way MUST roll back cleanly with ZERO `.naiblue.swap.*` leftovers!
        let swap_fail = execute_file_renames(
            &state,
            &[
                FileRenameSpec { image_id: id_a.clone(), new_file_name: "03_shifted.png".to_string() },
                FileRenameSpec { image_id: id_b.clone(), new_file_name: "02_나하린.png".to_string() },
            ],
            Some(1),
        )
        .unwrap();
        assert_eq!(swap_fail.status, "rolled_back");
        assert!(work_dir.join("02_나하린.png").is_file());
        assert!(work_dir.join("03_shifted.png").is_file());
        let has_swap_leftover = fs::read_dir(&work_dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".naiblue.swap."));
        assert!(!has_swap_leftover, "swap rollback left behind .naiblue.swap.* file");

        // 5. Trash one file BEFORE relocating parent folder with Korean names — verify NO Windows \\?\ panic,
        //    no verbatim prefix leaked, active files updated, and trashed row's trash path stays intact while original_file_path updates!
        execute_trash_images(&state, &[id_t.clone()], &trash_dir).unwrap();
        let moved_dir = ws.join("이동된작품폴더");
        let reloc = execute_relocate_folder(
            &state,
            &RelocateFolderInput {
                folder_id: "f1".to_string(),
                old_path: work_dir.to_string_lossy().to_string(),
                new_path: moved_dir.to_string_lossy().to_string(),
                descendants: vec![DescendantFolderSpec {
                    folder_id: "f10".to_string(),
                    old_path: child_dir.to_string_lossy().to_string(),
                }],
                scene_folder: false,
            },
        )
        .unwrap();
        assert_eq!(reloc.status, "pending_folder_sync");
        for entry in &reloc.pending_folder_sync.as_ref().unwrap().folders {
            assert!(!entry.new_path.starts_with(r"\\?\"), "leaked verbatim prefix: {}", entry.new_path);
        }
        complete_folder_sync(&state, &reloc.op_id).unwrap();

        let after_move = state
            .query_page(&ImagePageQuery {
                folder_id: Some("f1".to_string()),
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
                thumb_tier: None,
                snapshot_watermark: None,
            })
            .unwrap()
            .items;
        assert_eq!(after_move.len(), 2);
        for item in &after_move {
            assert!(!item.file_path.starts_with(r"\\?\"));
            assert!(Path::new(&item.file_path).is_file(), "broken path: {}", item.file_path);
        }

        // Restoring the trashed image now MUST restore into the RELOCATED folder (not recreate the old folder!).
        let restored = execute_restore_trashed_images(&state, &[id_t.clone()], &ws.join("fallback")).unwrap();
        assert_eq!(restored.outcomes.len(), 1);
        assert!(restored.outcomes[0].restored_path.contains("이동된작품폴더"));
        assert!(Path::new(&restored.outcomes[0].restored_path).is_file());
        assert!(!work_dir.exists(), "restore should not recreate the old moved folder");

        // 6. Export + import annotations roundtrip & upsert idempotency (must preserve favorite/parsed!).
        state.update_annotations(&[id_a.clone()], None, None, Some(true)).unwrap();
        let exported = state.export_annotations().unwrap();
        assert!(exported.iter().any(|r| r.favorite && r.file_name == "02_나하린.png"));
        let restored_count = state.import_annotations(&exported).unwrap();
        assert!(restored_count >= 1);

        // 7. Read-only cache stats and clear_thumb_cache must delete thumb files while preserving originals & annotations.
        let thumbs = state.ensure_thumbnails_batch(&[id_a.clone()], 480, 0).unwrap();
        assert_eq!(thumbs.items.len(), 1);
        let thumb_file = PathBuf::from(&thumbs.items[0].thumb_path);
        assert!(thumb_file.is_file());
        let stats_before = state.get_cache_stats().unwrap();
        assert!(stats_before.item_count >= 1);
        assert!(stats_before.total_bytes > 0);
        let cleared = state.clear_thumb_cache().unwrap();
        assert_eq!(cleared.item_count, 0);
        assert_eq!(cleared.total_bytes, 0);
        assert!(!thumb_file.exists(), "thumbnail file must be deleted on clear");
        let after_clear = state.export_annotations().unwrap();
        assert!(after_clear.iter().any(|r| r.favorite && r.file_name == "02_나하린.png"));

        let _ = fs::remove_dir_all(&ws);
        let _ = fs::remove_dir_all(&outside_dir);
    }
}
