/**
 * Tauri IPC adapter for the Phase 4 Rust SQLite image index, thumbnail scheduler, and file ops (ADR-022).
 *
 * Dependencies: @tauri-apps/api/core, platform/asset-url.ts, domain/image-index/*, application/image-index/*.
 * Interacts with: services/image-index/runtime.ts.
 */

import { invoke } from '@tauri-apps/api/core'
import type { ImageIndexPort } from '@/application/image-index/image-index-port'
import type {
    CacheStats,
    FileOpResult,
    FileRenameSpec,
    FolderScanResult,
    FolderWatchStatus,
    FolderWatchTarget,
    ImageAnnotationBackupRow,
    ImageDetailRecord,
    ImageIndexItem,
    ImageIndexStatus,
    ImagePageQuery,
    ImagePageResult,
    RecoveryReport,
    RelocateFolderInput,
    RestoreTrashResult,
    SceneArtifactSummary,
    ThumbBatchResult,
    ThumbTier,
    UpsertIndexRecordInput,
} from '@/domain/image-index/types'
import { toNativeAssetUrl } from '@/platform/asset-url'

function attachThumbUrl(item: ImageIndexItem): ImageIndexItem {
    if (!item.thumbPath) return { ...item, thumbUrl: null }
    return {
        ...item,
        thumbUrl: `${toNativeAssetUrl(item.thumbPath)}?v=${item.thumbRev}`,
    }
}

export class TauriImageIndexAdapter implements ImageIndexPort {
    async queryPage(query: ImagePageQuery): Promise<ImagePageResult> {
        const res = await invoke<ImagePageResult>('image_index_query_page', { query })
        return {
            ...res,
            items: res.items.map(attachThumbUrl),
        }
    }

    async getItemRank(query: ImagePageQuery, anchorImageId: string): Promise<number | null> {
        return invoke<number | null>('image_index_get_item_rank', {
            query,
            anchorImageId,
        })
    }

    async getDetail(imageId: string): Promise<ImageDetailRecord | null> {
        return invoke<ImageDetailRecord | null>('image_index_get_detail', { imageId })
    }

    async resolveArtifactCurrentPath(artifactId: string): Promise<string | null> {
        return invoke<string | null>('image_index_resolve_artifact_path', { artifactId })
    }

    async findImageIdByPath(filePath: string): Promise<string | null> {
        return invoke<string | null>('image_index_find_by_path', { filePath })
    }

    async scanFolder(
        folderId: string,
        folderPath: string,
        sceneFolderPaths: readonly string[] = [],
    ): Promise<FolderScanResult> {
        return invoke<FolderScanResult>('image_index_scan_folder', {
            folderId,
            folderPath,
            sceneFolderPaths: [...sceneFolderPaths],
        })
    }

    async processPendingMetadata(
        folderId?: string | null,
        batchLimit = 200,
    ): Promise<{ processed: number; remaining: number }> {
        const [processed, remaining] = await invoke<[number, number]>(
            'image_index_process_pending_metadata',
            { folderId: folderId ?? null, batchLimit },
        )
        return { processed, remaining }
    }

    async cancelBackgroundWork(): Promise<number> {
        return invoke<number>('image_index_cancel_background_work')
    }

    async ensureThumbnails(
        imageIds: readonly string[],
        tier: ThumbTier = 480,
        priority: 0 | 1 | 2 = 0,
    ): Promise<ThumbBatchResult> {
        const res = await invoke<ThumbBatchResult>('image_index_ensure_thumbnails', {
            imageIds: [...imageIds],
            tier,
            priority,
        })
        return {
            ...res,
            items: res.items.map(item => ({
                ...item,
                thumbUrl: `${toNativeAssetUrl(item.thumbPath)}?v=${item.thumbRev}`,
            })),
        }
    }

    async upsertRecords(records: readonly UpsertIndexRecordInput[]): Promise<number> {
        return invoke<number>('image_index_upsert_records', { records: [...records] })
    }

    async ingestGeneratedImage(
        record: UpsertIndexRecordInput,
        rawBytesBase64: string,
    ): Promise<ImageIndexItem> {
        const item = await invoke<ImageIndexItem>('image_index_ingest_generated', {
            record,
            rawBytesBase64,
        })
        return attachThumbUrl(item)
    }

    async getSceneArtifactSummaries(
        sceneIds: readonly string[],
    ): Promise<readonly SceneArtifactSummary[]> {
        if (sceneIds.length === 0) return []
        return invoke<SceneArtifactSummary[]>('image_index_get_scene_artifact_summaries', {
            sceneIds: [...sceneIds],
        })
    }

    async updateAnnotations(input: {
        readonly imageIds: readonly string[]
        readonly seen?: boolean
        readonly excluded?: boolean
        readonly favorite?: boolean
    }): Promise<number> {
        return invoke<number>('image_index_update_annotations', {
            imageIds: [...input.imageIds],
            seen: input.seen ?? null,
            excluded: input.excluded ?? null,
            favorite: input.favorite ?? null,
        })
    }

    async maintainCache(protectKeys: readonly string[] = []): Promise<CacheStats> {
        return invoke<CacheStats>('image_index_maintain_cache', {
            protectKeys: [...protectKeys],
        })
    }

    async getCacheStats(): Promise<CacheStats> {
        return invoke<CacheStats>('image_index_get_cache_stats')
    }

    async clearThumbnailCache(): Promise<CacheStats> {
        return invoke<CacheStats>('image_index_clear_thumbs')
    }

    async exportAnnotations(): Promise<readonly ImageAnnotationBackupRow[]> {
        return invoke<ImageAnnotationBackupRow[]>('image_index_export_annotations')
    }

    async importAnnotations(rows: readonly ImageAnnotationBackupRow[]): Promise<number> {
        if (rows.length === 0) return 0
        return invoke<number>('image_index_import_annotations', { rows: [...rows] })
    }

    async getStatus(): Promise<ImageIndexStatus> {
        return invoke<ImageIndexStatus>('image_index_get_status')
    }

    async renameFiles(specs: readonly FileRenameSpec[]): Promise<FileOpResult> {
        return invoke<FileOpResult>('image_index_rename_files', { specs: [...specs] })
    }

    async moveFiles(
        imageIds: readonly string[],
        targetFolderId: string,
        targetFolderPath: string,
    ): Promise<FileOpResult> {
        return invoke<FileOpResult>('image_index_move_files', {
            imageIds: [...imageIds],
            targetFolderId,
            targetFolderPath,
        })
    }

    async relocateFolder(input: RelocateFolderInput): Promise<FileOpResult> {
        return invoke<FileOpResult>('image_index_relocate_folder', { input })
    }

    async completeFolderSync(opId: string): Promise<void> {
        await invoke<void>('image_index_complete_folder_sync', { opId })
    }

    async trashFiles(imageIds: readonly string[]): Promise<FileOpResult> {
        return invoke<FileOpResult>('image_index_trash_files', { imageIds: [...imageIds] })
    }

    async restoreTrashedFiles(
        imageIds: readonly string[],
        fallbackOutputDir?: string | null,
    ): Promise<RestoreTrashResult> {
        return invoke<RestoreTrashResult>('image_index_restore_trashed', {
            imageIds: [...imageIds],
            fallbackOutputDir: fallbackOutputDir ?? null,
        })
    }

    async recoverIncompleteJournals(): Promise<RecoveryReport> {
        return invoke<RecoveryReport>('image_index_recover_journals')
    }

    async syncFolderWatches(folders: readonly FolderWatchTarget[]): Promise<readonly FolderWatchStatus[]> {
        return invoke<FolderWatchStatus[]>('image_index_sync_folder_watches', {
            folders: folders.map(folder => ({ folderId: folder.folderId, folderPath: folder.folderPath })),
        })
    }

    async getFolderWatchStatuses(): Promise<readonly FolderWatchStatus[]> {
        return invoke<FolderWatchStatus[]>('image_index_get_folder_watch_statuses')
    }
}
