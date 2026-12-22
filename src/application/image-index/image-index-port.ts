/**
 * Application port for the unified Phase 4 image index, thumbnail scheduler, and file operations (ADR-022).
 *
 * Dependencies: domain/image-index/types.ts only.
 * Interacts with: adapters/image-index/{tauri,memory}-image-index.ts,
 * application/image-index/{migrate-image-index,file-operations}.ts,
 * composition-root/agent-authoring.ts, services/agent/saved-artifact-image.ts.
 */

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

export interface ImageIndexPort {
    queryPage(query: ImagePageQuery): Promise<ImagePageResult>
    getItemRank(query: ImagePageQuery, anchorImageId: string): Promise<number | null>
    getDetail(imageId: string): Promise<ImageDetailRecord | null>
    resolveArtifactCurrentPath(artifactId: string): Promise<string | null>
    /** Id of the active image saved at this path, or null when the index does not know the file. */
    findImageIdByPath(filePath: string): Promise<string | null>
    /** Also scans Scene folders inside it: the given ones and every child that already holds its images. */
    scanFolder(folderId: string, folderPath: string, sceneFolderPaths?: readonly string[]): Promise<FolderScanResult>
    processPendingMetadata(folderId?: string | null, batchLimit?: number): Promise<{ processed: number; remaining: number }>
    /** Stops in-flight scan hashing and metadata reads at their next file; returns the new cancel epoch. */
    cancelBackgroundWork?(): Promise<number>
    ensureThumbnails(imageIds: readonly string[], tier?: ThumbTier, priority?: 0 | 1 | 2): Promise<ThumbBatchResult>
    upsertRecords(records: readonly UpsertIndexRecordInput[]): Promise<number>
    ingestGeneratedImage(record: UpsertIndexRecordInput, rawBytesBase64: string): Promise<ImageIndexItem>
    getSceneArtifactSummaries(sceneIds: readonly string[]): Promise<readonly SceneArtifactSummary[]>
    updateAnnotations(input: {
        readonly imageIds: readonly string[]
        readonly seen?: boolean
        readonly excluded?: boolean
        readonly favorite?: boolean
    }): Promise<number>
    maintainCache(protectKeys?: readonly string[]): Promise<CacheStats>
    getCacheStats(): Promise<CacheStats>
    clearThumbnailCache(): Promise<CacheStats>
    exportAnnotations(): Promise<readonly ImageAnnotationBackupRow[]>
    importAnnotations(rows: readonly ImageAnnotationBackupRow[]): Promise<number>
    getStatus(): Promise<ImageIndexStatus>
    renameFiles(specs: readonly FileRenameSpec[]): Promise<FileOpResult>
    moveFiles(imageIds: readonly string[], targetFolderId: string, targetFolderPath: string): Promise<FileOpResult>
    relocateFolder(input: RelocateFolderInput): Promise<FileOpResult>
    completeFolderSync(opId: string): Promise<void>
    trashFiles(imageIds: readonly string[]): Promise<FileOpResult>
    restoreTrashedFiles(imageIds: readonly string[], fallbackOutputDir?: string | null): Promise<RestoreTrashResult>
    recoverIncompleteJournals(): Promise<RecoveryReport>
    /** Replaces the watched folder set; folders the OS cannot watch come back as `unsupported` or `error`. */
    syncFolderWatches?(folders: readonly FolderWatchTarget[]): Promise<readonly FolderWatchStatus[]>
    getFolderWatchStatuses?(): Promise<readonly FolderWatchStatus[]>
}
