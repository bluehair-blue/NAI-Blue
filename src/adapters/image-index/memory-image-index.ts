/**
 * Deterministic in-memory `ImageIndexPort` for Vite dev dummy-backend mode and Vitest unit tests.
 * Shares the exact same deterministic tie-breaker sort order, watermark snapshot pinning,
 * and batched MCP summary semantics as the Rust SQLite implementation.
 */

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
    ImageSortKey,
    RecoveryReport,
    RelocateFolderInput,
    RestoreTrashResult,
    SceneArtifactSummary,
    ThumbBatchResult,
    ThumbTier,
    UpsertIndexRecordInput,
} from '@/domain/image-index/types'

interface MemoryRow {
    item: ImageIndexItem
    detail: ImageDetailRecord
    sceneIds: Set<string>
    metaUpdatedAt: number
    originalFilePath: string | null
}

function normalizeSortName(name: string): string {
    return name.toLowerCase().replace(/\d+/g, digits => digits.padStart(12, '0'))
}

function compareRows(a: MemoryRow, b: MemoryRow, sortBy: ImageSortKey, watermark: number): number {
    switch (sortBy) {
        case 'created_asc':
            return a.item.createdAt - b.item.createdAt || a.item.id.localeCompare(b.item.id)
        case 'name_asc':
            return normalizeSortName(a.item.fileName).localeCompare(normalizeSortName(b.item.fileName))
                || a.item.id.localeCompare(b.item.id)
        case 'name_desc':
            return normalizeSortName(b.item.fileName).localeCompare(normalizeSortName(a.item.fileName))
                || b.item.id.localeCompare(a.item.id)
        case 'seed_asc': {
            const aNull = a.metaUpdatedAt > watermark || a.item.seed === null ? 1 : 0
            const bNull = b.metaUpdatedAt > watermark || b.item.seed === null ? 1 : 0
            if (aNull !== bNull) return aNull - bNull
            const seedDiff = (a.item.seed ?? 0) - (b.item.seed ?? 0)
            return seedDiff || (b.item.createdAt - a.item.createdAt) || b.item.id.localeCompare(a.item.id)
        }
        case 'seed_desc': {
            const aNull = a.metaUpdatedAt > watermark || a.item.seed === null ? 1 : 0
            const bNull = b.metaUpdatedAt > watermark || b.item.seed === null ? 1 : 0
            if (aNull !== bNull) return aNull - bNull
            const seedDiff = (b.item.seed ?? 0) - (a.item.seed ?? 0)
            return seedDiff || (b.item.createdAt - a.item.createdAt) || b.item.id.localeCompare(a.item.id)
        }
        case 'model_asc': {
            const aNull = a.metaUpdatedAt > watermark || !a.item.model ? 1 : 0
            const bNull = b.metaUpdatedAt > watermark || !b.item.model ? 1 : 0
            if (aNull !== bNull) return aNull - bNull
            return a.item.model.localeCompare(b.item.model)
                || (b.item.createdAt - a.item.createdAt)
                || b.item.id.localeCompare(a.item.id)
        }
        case 'created_desc':
        default:
            return b.item.createdAt - a.item.createdAt || b.item.id.localeCompare(a.item.id)
    }
}

/** Mirrors Rust `push_folder_scope`: `folderIds` replaces `folderId`, and an empty list matches nothing. */
function inFolderScope(query: ImagePageQuery, folderId: string): boolean {
    if (query.folderIds != null) return query.folderIds.includes(folderId)
    return !query.folderId || folderId === query.folderId
}

export class MemoryImageIndexAdapter implements ImageIndexPort {
    private readonly rows = new Map<string, MemoryRow>()
    private seq = 1
    private cancelEpoch = 0
    private watchStatuses: readonly FolderWatchStatus[] = []

    private filterAndSort(query: ImagePageQuery): { list: MemoryRow[]; watermark: number; pendingMeta: number } {
        let maxUpdated = 0
        let pendingMeta = 0
        for (const row of this.rows.values()) {
            if (row.metaUpdatedAt > maxUpdated) maxUpdated = row.metaUpdatedAt
            if (row.item.state === 'active'
                && inFolderScope(query, row.item.folderId)
                && row.item.metaStatus === 'pending') {
                pendingMeta += 1
            }
        }
        const watermark = query.snapshotWatermark ?? maxUpdated
        const term = query.searchQuery?.trim().toLowerCase() ?? ''

        const list = [...this.rows.values()].filter(row => {
            if (row.item.state !== 'active') return false
            if (!inFolderScope(query, row.item.folderId)) return false
            if (query.sceneId && !row.sceneIds.has(query.sceneId)) return false
            if (query.onlyUnassigned && row.sceneIds.size > 0) return false
            if (query.productionRunId && row.item.productionRunId !== query.productionRunId) return false
            if (query.productionJobKey && row.item.productionJobKey !== query.productionJobKey) return false
            if (query.excludeHidden && row.item.excluded) return false
            if (query.onlyUnseen && row.item.seen) return false
            if (term) {
                if (row.metaUpdatedAt > watermark) return false
                const hay = `${row.detail.prompt}\n${row.detail.negativePrompt}\n${row.item.fileName}\n${row.item.model}`.toLowerCase()
                if (!hay.includes(term)) return false
            }
            return true
        })

        list.sort((a, b) => compareRows(a, b, query.sortBy, watermark))
        return { list, watermark, pendingMeta }
    }

    async queryPage(query: ImagePageQuery): Promise<ImagePageResult> {
        const { list, watermark, pendingMeta } = this.filterAndSort(query)
        const pageSize = Math.max(1, Math.min(200, query.pageSize))
        const totalPages = Math.max(1, Math.ceil(list.length / pageSize))
        const page = Math.min(Math.max(1, query.page), totalPages)
        const start = (page - 1) * pageSize
        return {
            items: list.slice(start, start + pageSize).map(r => r.item),
            totalCount: list.length,
            page,
            pageSize,
            totalPages,
            pendingMetaCount: pendingMeta,
            snapshotWatermark: watermark,
        }
    }

    async getItemRank(query: ImagePageQuery, anchorImageId: string): Promise<number | null> {
        const { list } = this.filterAndSort(query)
        const idx = list.findIndex(r => r.item.id === anchorImageId)
        return idx >= 0 ? idx : null
    }

    async getDetail(imageId: string): Promise<ImageDetailRecord | null> {
        return this.rows.get(imageId)?.detail ?? null
    }

    async resolveArtifactCurrentPath(artifactId: string): Promise<string | null> {
        for (const row of this.rows.values()) {
            if (row.item.state === 'active' && row.item.artifactId === artifactId) {
                return row.item.filePath
            }
        }
        return null
    }

    async findImageIdByPath(filePath: string): Promise<string | null> {
        const key = filePath.replace(/\\/g, '/').toLowerCase()
        for (const row of this.rows.values()) {
            if (row.item.state === 'active' && row.item.filePath.replace(/\\/g, '/').toLowerCase() === key) return row.item.id
        }
        return null
    }

    async scanFolder(folderId: string): Promise<FolderScanResult> {
        let count = 0
        for (const row of this.rows.values()) {
            if (row.item.state === 'active' && row.item.folderId === folderId) count += 1
        }
        return {
            folderId,
            scannedFiles: count,
            added: 0,
            updated: 0,
            relinked: 0,
            markedMissing: 0,
            pendingMetaCount: 0,
            skippedLocked: false,
        }
    }

    async processPendingMetadata(): Promise<{ processed: number; remaining: number }> {
        return { processed: 0, remaining: 0 }
    }

    async cancelBackgroundWork(): Promise<number> {
        this.cancelEpoch += 1
        return this.cancelEpoch
    }

    async ensureThumbnails(
        imageIds: readonly string[],
        _tier: ThumbTier = 480,
        _priority: 0 | 1 | 2 = 0,
    ): Promise<ThumbBatchResult> {
        const items = imageIds
            .map(id => this.rows.get(id))
            .filter((r): r is MemoryRow => r !== undefined)
            .map(r => {
                const thumbKey = r.item.thumbKey ?? `mem-${r.item.id}`
                const thumbPath = r.item.thumbPath ?? r.item.filePath
                const thumbUrl = r.item.thumbUrl ?? r.item.filePath
                if (r.item.thumbKey !== thumbKey || r.item.thumbPath !== thumbPath || r.item.thumbUrl !== thumbUrl) {
                    r.item = { ...r.item, thumbKey, thumbPath, thumbUrl }
                }
                return {
                    imageId: r.item.id,
                    thumbKey,
                    thumbPath,
                    thumbUrl,
                    thumbRev: r.item.thumbRev,
                    metaUpdated: false,
                }
            })
        return { generated: 0, cached: items.length, failed: 0, pausedByCap: false, items }
    }

    async upsertRecords(records: readonly UpsertIndexRecordInput[]): Promise<number> {
        const now = Date.now()
        for (const rec of records) {
            const prev = this.rows.get(rec.id)
            const sceneIds = new Set([...(prev?.sceneIds ?? []), ...rec.sceneIds])
            const thumbKey = rec.contentSha256 && rec.contentSha256.length >= 32
                ? rec.contentSha256.slice(0, 32)
                : (prev?.item.thumbKey ?? null)
            const item: ImageIndexItem = {
                id: rec.id,
                folderId: prev?.item.folderId ?? rec.folderId,
                primarySceneId: prev?.item.primarySceneId ?? rec.sceneIds[0] ?? null,
                fileName: prev?.item.fileName ?? rec.fileName,
                filePath: prev?.item.filePath ?? rec.filePath,
                fileSize: prev?.item.fileSize || rec.fileSize,
                mtimeMs: prev?.item.mtimeMs ?? rec.mtimeMs,
                createdAt: prev?.item.createdAt ?? rec.createdAt,
                width: prev?.item.width || rec.width,
                height: prev?.item.height || rec.height,
                format: prev?.item.format || rec.format,
                contentSha256: prev?.item.contentSha256 ?? rec.contentSha256,
                seed: prev?.item.seed ?? rec.seed,
                model: prev?.item.model || rec.model,
                source: prev?.item.source || rec.source,
                productionRunId: prev?.item.productionRunId ?? rec.productionRunId,
                productionJobKey: prev?.item.productionJobKey ?? rec.productionJobKey,
                excluded: Boolean(prev?.item.excluded || rec.excluded),
                seen: prev ? prev.item.seen : rec.seen,
                favorite: Boolean(prev?.item.favorite || rec.favorite),
                state: prev?.item.state ?? 'active',
                metaStatus: prev?.item.metaStatus === 'parsed'
                    ? 'parsed'
                    : (rec.prompt || rec.seed !== null ? 'parsed' : 'pending'),
                thumbKey: prev?.item.thumbKey ?? thumbKey,
                thumbPath: prev?.item.thumbPath ?? null,
                thumbUrl: prev?.item.thumbUrl ?? null,
                thumbRev: prev?.item.thumbRev ?? 1,
                sidecarPath: prev?.item.sidecarPath ?? rec.sidecarPath,
                artifactId: prev?.item.artifactId ?? rec.artifactId,
                sourceJobId: prev?.item.sourceJobId ?? rec.sourceJobId,
            }
            this.rows.set(rec.id, {
                item,
                detail: {
                    imageId: rec.id,
                    prompt: prev?.detail.prompt || rec.prompt,
                    negativePrompt: prev?.detail.negativePrompt || rec.negativePrompt,
                    parsedParamsJson: prev?.detail.parsedParamsJson ?? rec.parsedParamsJson,
                    rawFormat: prev?.detail.rawFormat ?? rec.rawFormat,
                },
                sceneIds,
                metaUpdatedAt: prev?.item.metaStatus === 'parsed' ? prev.metaUpdatedAt : now,
                originalFilePath: prev?.originalFilePath ?? null,
            })
        }
        return records.length
    }

    async ingestGeneratedImage(record: UpsertIndexRecordInput, rawBytesBase64?: string): Promise<ImageIndexItem> {
        await this.upsertRecords([record])
        const row = this.rows.get(record.id)!
        if (rawBytesBase64 && rawBytesBase64.length > 0) {
            const mime = record.format === 'svg' || record.format === 'svg+xml'
                ? 'image/svg+xml'
                : record.format === 'webp'
                    ? 'image/webp'
                    : 'image/png'
            const thumbUrl = rawBytesBase64.startsWith('data:')
                ? rawBytesBase64
                : `data:${mime};base64,${rawBytesBase64}`
            row.item = {
                ...row.item,
                thumbKey: row.item.thumbKey ?? `mem-thumb:${record.id}`,
                thumbPath: row.item.thumbPath ?? `memory://thumb/${record.id}`,
                thumbUrl,
            }
        }
        return row.item
    }

    async getSceneArtifactSummaries(sceneIds: readonly string[]): Promise<readonly SceneArtifactSummary[]> {
        return sceneIds.map(sceneId => {
            const matched = [...this.rows.values()]
                .filter(r => r.item.state === 'active' && r.item.artifactId !== null && r.sceneIds.has(sceneId))
                .sort((a, b) => b.item.createdAt - a.item.createdAt
                    || (b.item.artifactId ?? '').localeCompare(a.item.artifactId ?? ''))
            const seen = new Set<string>()
            const ids: string[] = []
            const timestamps: number[] = []
            for (const row of matched) {
                const aid = row.item.artifactId!
                if (!seen.has(aid)) {
                    seen.add(aid)
                    ids.push(aid)
                    timestamps.push(row.item.createdAt)
                }
            }
            return {
                sceneId,
                totalArtifactCount: ids.length,
                artifactIds: ids.slice(0, 100),
                artifactTimestamps: timestamps.slice(0, 100),
            }
        })
    }

    async updateAnnotations(input: {
        readonly imageIds: readonly string[]
        readonly seen?: boolean
        readonly excluded?: boolean
        readonly favorite?: boolean
    }): Promise<number> {
        let count = 0
        for (const id of input.imageIds) {
            const row = this.rows.get(id)
            if (!row) continue
            row.item = {
                ...row.item,
                seen: input.seen ?? row.item.seen,
                excluded: input.excluded ?? row.item.excluded,
                favorite: input.favorite ?? row.item.favorite,
            }
            count += 1
        }
        return count
    }

    async maintainCache(): Promise<CacheStats> {
        return this.getCacheStats()
    }

    async getCacheStats(): Promise<CacheStats> {
        const cachedRows = [...this.rows.values()].filter(row => row.item.thumbPath !== null)
        return {
            totalBytes: cachedRows.length * 48 * 1024,
            capBytes: 512 * 1024 * 1024,
            itemCount: cachedRows.length,
            evictedCount: 0,
            orphanDeletedCount: 0,
        }
    }

    async clearThumbnailCache(): Promise<CacheStats> {
        let cleared = 0
        for (const row of this.rows.values()) {
            if (row.item.thumbPath !== null || row.item.thumbKey !== null) {
                cleared += 1
                row.item = {
                    ...row.item,
                    thumbKey: null,
                    thumbPath: null,
                    thumbUrl: null,
                    thumbRev: row.item.thumbRev + 1,
                }
            }
        }
        return {
            totalBytes: 0,
            capBytes: 512 * 1024 * 1024,
            itemCount: 0,
            evictedCount: cleared,
            orphanDeletedCount: 0,
        }
    }

    async exportAnnotations(): Promise<readonly ImageAnnotationBackupRow[]> {
        const out: ImageAnnotationBackupRow[] = []
        for (const row of this.rows.values()) {
            if (row.item.state !== 'active') continue
            if (row.sceneIds.size === 0 && !row.item.artifactId && !row.item.excluded && row.item.seen && !row.item.favorite && !row.item.productionRunId) {
                continue
            }
            out.push({
                folderId: row.item.folderId,
                fileName: row.item.fileName,
                contentSha256: row.item.contentSha256,
                artifactId: row.item.artifactId,
                createdAt: row.item.createdAt,
                sceneIds: [...row.sceneIds],
                excluded: row.item.excluded,
                seen: row.item.seen,
                favorite: row.item.favorite,
                productionRunId: row.item.productionRunId,
                productionJobKey: row.item.productionJobKey,
            })
        }
        return out
    }

    async importAnnotations(rows: readonly ImageAnnotationBackupRow[]): Promise<number> {
        let count = 0
        for (const backup of rows) {
            const artifactCompatible = (r: MemoryRow) =>
                backup.artifactId === null || r.item.artifactId === null || r.item.artifactId === backup.artifactId
            let match: MemoryRow | undefined
            if (backup.artifactId) {
                match = [...this.rows.values()].find(r => r.item.artifactId === backup.artifactId)
            }
            if (!match && backup.contentSha256) {
                match = [...this.rows.values()].find(
                    r => r.item.contentSha256 === backup.contentSha256 && r.item.folderId === backup.folderId && artifactCompatible(r),
                ) ?? [...this.rows.values()].find(r => r.item.contentSha256 === backup.contentSha256 && artifactCompatible(r))
            }
            if (!match) {
                match = [...this.rows.values()].find(
                    r => r.item.folderId === backup.folderId && r.item.fileName === backup.fileName && artifactCompatible(r),
                )
            }
            if (!match) continue
            for (const sid of backup.sceneIds) match.sceneIds.add(sid)
            match.item = {
                ...match.item,
                excluded: match.item.excluded || backup.excluded,
                seen: backup.seen ? match.item.seen : false,
                favorite: match.item.favorite || backup.favorite,
                primarySceneId: match.item.primarySceneId ?? backup.sceneIds[0] ?? null,
                productionRunId: match.item.productionRunId ?? backup.productionRunId,
                productionJobKey: match.item.productionJobKey ?? backup.productionJobKey,
            }
            count += 1
        }
        return count
    }

    async getStatus(): Promise<ImageIndexStatus> {
        return { recoveredFromCorruption: false, recoveryCompleted: true }
    }

    async renameFiles(specs: readonly FileRenameSpec[]): Promise<FileOpResult> {
        const opId = `mem-rename-${this.seq++}`
        for (const spec of specs) {
            const row = this.rows.get(spec.imageId)
            if (!row) return { opId, status: 'rolled_back', affectedCount: 0, pendingFolderSync: null, diagnostic: 'Not found' }
            const dir = row.item.filePath.replace(/[\\/][^\\/]+$/, '')
            row.item = {
                ...row.item,
                fileName: spec.newFileName,
                filePath: `${dir}/${spec.newFileName}`,
            }
        }
        return { opId, status: 'committed', affectedCount: specs.length, pendingFolderSync: null, diagnostic: null }
    }

    async moveFiles(imageIds: readonly string[], targetFolderId: string, targetFolderPath: string): Promise<FileOpResult> {
        const opId = `mem-move-${this.seq++}`
        for (const id of imageIds) {
            const row = this.rows.get(id)
            if (!row) continue
            row.item = {
                ...row.item,
                folderId: targetFolderId,
                filePath: `${targetFolderPath.replace(/[\\/]+$/, '')}/${row.item.fileName}`,
            }
        }
        return { opId, status: 'committed', affectedCount: imageIds.length, pendingFolderSync: null, diagnostic: null }
    }

    async relocateFolder(input: RelocateFolderInput): Promise<FileOpResult> {
        const opId = `mem-folder-${this.seq++}`
        const folders = [
            { folderId: input.folderId, oldPath: input.oldPath, newPath: input.newPath },
            ...input.descendants.map(d => ({
                folderId: d.folderId,
                oldPath: d.oldPath,
                newPath: d.oldPath.replace(input.oldPath, input.newPath),
            })),
        ]
        let affected = 0
        for (const f of folders) {
            for (const row of this.rows.values()) {
                if (row.item.folderId === f.folderId) {
                    row.item = {
                        ...row.item,
                        filePath: row.item.filePath.replace(f.oldPath, f.newPath),
                    }
                    affected += 1
                }
            }
        }
        return {
            opId,
            status: input.sceneFolder ? 'committed' : 'pending_folder_sync',
            affectedCount: affected,
            pendingFolderSync: input.sceneFolder ? null : { opId, folders },
            diagnostic: null,
        }
    }

    async completeFolderSync(): Promise<void> {}

    async trashFiles(imageIds: readonly string[]): Promise<FileOpResult> {
        const opId = `mem-trash-${this.seq++}`
        for (const id of imageIds) {
            const row = this.rows.get(id)
            if (!row) continue
            row.originalFilePath = row.item.filePath
            row.item = { ...row.item, state: 'trashed' }
        }
        return { opId, status: 'committed', affectedCount: imageIds.length, pendingFolderSync: null, diagnostic: null }
    }

    async restoreTrashedFiles(imageIds: readonly string[]): Promise<RestoreTrashResult> {
        const opId = `mem-restore-${this.seq++}`
        const outcomes = imageIds
            .map(id => this.rows.get(id))
            .filter((r): r is MemoryRow => r !== undefined && r.item.state === 'trashed')
            .map(row => {
                const restoredPath = row.originalFilePath ?? row.item.filePath
                row.item = { ...row.item, state: 'active', filePath: restoredPath }
                return {
                    imageId: row.item.id,
                    restoredPath,
                    restoredFileName: row.item.fileName,
                    fallbackRestoredToDefault: false,
                    renamedOnRestore: false,
                }
            })
        return { opId, outcomes }
    }

    async recoverIncompleteJournals(): Promise<RecoveryReport> {
        return { rolledBack: [], rolledForward: [], pendingFolderSyncs: [], needsUserResolution: [] }
    }

    // Nothing outside this process writes to the in-memory index, so every folder counts as watched.
    async syncFolderWatches(folders: readonly FolderWatchTarget[]): Promise<readonly FolderWatchStatus[]> {
        this.watchStatuses = folders.map(folder => ({ folderId: folder.folderId, status: 'watching', reason: null }))
        return this.watchStatuses
    }

    async getFolderWatchStatuses(): Promise<readonly FolderWatchStatus[]> {
        return this.watchStatuses
    }
}
