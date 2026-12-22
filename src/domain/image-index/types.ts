/**
 * Pure domain types for the unified Phase 4 image index, thumbnails, and file operations (ADR-022).
 *
 * Dependencies: none (portable across Rust IPC adapter, in-memory adapter, and unit tests).
 * Interacts with: domain/image-index/pagination.ts, application/image-index/*, adapters/image-index/*.
 */

export const IMAGE_ANNOTATIONS_BACKUP_SCHEMA_VERSION = 1 as const

export const THUMB_TIER_SM = 480 as const
export const THUMB_TIER_LG = 960 as const

export type ThumbTier = typeof THUMB_TIER_SM | typeof THUMB_TIER_LG

export type ImageSortKey =
    | 'created_desc'
    | 'created_asc'
    | 'name_asc'
    | 'name_desc'
    | 'seed_asc'
    | 'seed_desc'
    | 'model_asc'

export type ImageRowState = 'active' | 'trashed' | 'missing'
/** `cloud_placeholder`: an online-only cloud file whose bytes background work must not download. */
export type ImageMetaStatus = 'pending' | 'pending_stealth' | 'parsed' | 'none' | 'error' | 'cloud_placeholder'

export interface ImageIndexItem {
    readonly id: string
    readonly folderId: string
    readonly primarySceneId: string | null
    readonly fileName: string
    readonly filePath: string
    readonly fileSize: number
    readonly mtimeMs: number
    readonly createdAt: number
    readonly width: number
    readonly height: number
    readonly format: string
    readonly contentSha256: string | null
    readonly seed: number | null
    readonly model: string
    readonly source: string
    readonly productionRunId: string | null
    readonly productionJobKey: string | null
    readonly excluded: boolean
    readonly seen: boolean
    readonly favorite: boolean
    readonly state: ImageRowState | string
    readonly metaStatus: ImageMetaStatus | string
    readonly thumbKey: string | null
    readonly thumbPath: string | null
    readonly thumbUrl?: string | null
    readonly thumbRev: number
    readonly sidecarPath: string | null
    readonly artifactId: string | null
    readonly sourceJobId: string | null
}

export interface ImageDetailRecord {
    readonly imageId: string
    readonly prompt: string
    readonly negativePrompt: string
    readonly parsedParamsJson: string | null
    readonly rawFormat: string | null
}

export interface ImagePageQuery {
    readonly folderId?: string | null
    /** Exact folder membership; when present it replaces `folderId`, and an empty list matches nothing. */
    readonly folderIds?: readonly string[] | null
    readonly sceneId?: string | null
    readonly onlyUnassigned?: boolean
    readonly productionRunId?: string | null
    readonly productionJobKey?: string | null
    readonly excludeHidden?: boolean
    readonly onlyUnseen?: boolean
    readonly searchQuery?: string | null
    readonly sortBy: ImageSortKey
    readonly page: number
    readonly pageSize: number
    readonly thumbTier?: ThumbTier
    readonly snapshotWatermark?: number | null
}

export interface ImagePageResult {
    readonly items: readonly ImageIndexItem[]
    readonly totalCount: number
    readonly page: number
    readonly pageSize: number
    readonly totalPages: number
    readonly pendingMetaCount: number
    readonly snapshotWatermark: number
}

export interface FolderScanResult {
    readonly folderId: string
    readonly scannedFiles: number
    readonly added: number
    readonly updated: number
    readonly relinked: number
    readonly markedMissing: number
    readonly pendingMetaCount: number
    readonly skippedLocked: boolean
}

export interface SceneArtifactSummary {
    readonly sceneId: string
    readonly totalArtifactCount: number
    readonly artifactIds: readonly string[]
    readonly artifactTimestamps?: readonly number[]
}

export interface ImageIndexStatus {
    readonly recoveredFromCorruption: boolean
    readonly recoveryCompleted: boolean
}

export interface ImageAnnotationBackupRow {
    readonly folderId: string
    readonly fileName: string
    readonly contentSha256: string | null
    readonly artifactId: string | null
    readonly createdAt: number
    readonly sceneIds: readonly string[]
    readonly excluded: boolean
    readonly seen: boolean
    readonly favorite: boolean
    readonly productionRunId: string | null
    readonly productionJobKey: string | null
}

export interface ImageAnnotationsBackupDocument {
    readonly schemaVersion: typeof IMAGE_ANNOTATIONS_BACKUP_SCHEMA_VERSION
    readonly rows: readonly ImageAnnotationBackupRow[]
    readonly updatedAt: string
}

export interface UpsertIndexRecordInput {
    readonly id: string
    readonly folderId: string
    readonly sceneIds: readonly string[]
    readonly fileName: string
    readonly filePath: string
    readonly fileSize: number
    readonly mtimeMs: number
    readonly createdAt: number
    readonly width: number
    readonly height: number
    readonly format: string
    readonly contentSha256: string | null
    readonly seed: number | null
    readonly model: string
    readonly prompt: string
    readonly negativePrompt: string
    readonly parsedParamsJson: string | null
    readonly rawFormat: string | null
    readonly source: string
    readonly productionRunId: string | null
    readonly productionJobKey: string | null
    readonly excluded: boolean
    readonly seen: boolean
    readonly favorite: boolean
    readonly sidecarPath: string | null
    readonly artifactId: string | null
    readonly sourceJobId: string | null
}

export interface ThumbReadyItem {
    readonly imageId: string
    readonly thumbKey: string
    readonly thumbPath: string
    readonly thumbUrl?: string
    readonly thumbRev: number
    readonly metaUpdated: boolean
}

export interface ThumbBatchResult {
    readonly generated: number
    readonly cached: number
    readonly failed: number
    readonly pausedByCap: boolean
    readonly items: readonly ThumbReadyItem[]
}

export interface CacheStats {
    readonly totalBytes: number
    readonly capBytes: number
    readonly itemCount: number
    readonly evictedCount: number
    readonly orphanDeletedCount: number
}

export interface FileRenameSpec {
    readonly imageId: string
    readonly newFileName: string
}

export interface DescendantFolderSpec {
    readonly folderId: string
    readonly oldPath: string
}

export interface RelocateFolderInput {
    readonly folderId: string
    readonly oldPath: string
    readonly newPath: string
    readonly descendants: readonly DescendantFolderSpec[]
    /** Relocates a Scene folder inside `folderId`; the registered folder keeps its own path (ADR-023). */
    readonly sceneFolder?: boolean
}

export interface FolderSyncEntry {
    readonly folderId: string
    readonly oldPath: string
    readonly newPath: string
}

export interface PendingFolderSync {
    readonly opId: string
    readonly folders: readonly FolderSyncEntry[]
}

export interface FileOpResult {
    readonly opId: string
    readonly status: 'committed' | 'pending_folder_sync' | 'rolled_back' | 'needs_user_resolution'
    readonly affectedCount: number
    readonly pendingFolderSync: PendingFolderSync | null
    readonly diagnostic: string | null
}

export interface RestoredImageOutcome {
    readonly imageId: string
    readonly restoredPath: string
    readonly restoredFileName: string
    readonly fallbackRestoredToDefault: boolean
    readonly renamedOnRestore: boolean
}

export interface RestoreTrashResult {
    readonly opId: string
    readonly outcomes: readonly RestoredImageOutcome[]
}

export interface RecoveryReport {
    readonly rolledBack: readonly string[]
    readonly rolledForward: readonly string[]
    readonly pendingFolderSyncs: readonly PendingFolderSync[]
    readonly needsUserResolution: readonly string[]
}

/** A registered folder the native watcher should follow; `folderPath` is an absolute disk path. */
export interface FolderWatchTarget {
    readonly folderId: string
    readonly folderPath: string
}

/** `unsupported` covers network/UNC drives the OS cannot watch; `error` is a watch that failed to attach. */
export interface FolderWatchStatus {
    readonly folderId: string
    readonly status: 'watching' | 'unsupported' | 'error'
    readonly reason: string | null
}

/** Payload of the native `image-index:changed` event after a watched folder was re-indexed. */
export interface NativeImageIndexChangedEvent {
    readonly folderIds: readonly string[]
    readonly added: number
    readonly updated: number
    readonly relinked: number
    readonly markedMissing: number
    readonly overflowRecovered: boolean
}
