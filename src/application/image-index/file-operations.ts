/**
 * Application orchestration for Phase 4 file/folder/trash operations and 2-store crash recovery (ADR-022 #7).
 *
 * Dependencies: domain/* and application/* ports only (no Tauri/Zustand imports).
 */

import type {
    FileOpResult,
    FileRenameSpec,
    FolderSyncEntry,
    PendingFolderSync,
    RecoveryReport,
    RelocateFolderInput,
    RestoreTrashResult,
} from '@/domain/image-index/types'
import type { ImageIndexPort } from './image-index-port'

export interface FolderSyncPersistencePort {
    readonly authorizeDirectory: (path: string) => Promise<void>
    readonly applyFolderPathSync: (entries: readonly FolderSyncEntry[]) => Promise<
        | { readonly status: 'COMMITTED' }
        | { readonly status: 'REVISION_CONFLICT' }
        | { readonly status: 'FAILED'; readonly reason: string }
    >
}

export interface FolderRelocationOccupancyPort {
    readonly checkActiveQueueOrUnknown: (folderIds: readonly string[]) => Promise<
        | { readonly allowed: true }
        | { readonly allowed: false; readonly reason: string }
    >
}

const IMAGE_EXT = /\.(?:png|webp|jpe?g)$/iu

/** Renders batch rename template tokens (`{name}`, `{index}`, `{total}`, `{date}`, `{seed}`). */
export function buildBatchRenameSpecs(
    items: ReadonlyArray<{
        readonly id: string
        readonly fileName: string
        readonly seed?: number | null
        readonly createdAt?: number
    }>,
    template: string,
): FileRenameSpec[] {
    const total = items.length
    const padWidth = Math.max(2, String(total).length)
    return items.map((item, idx) => {
        const extMatch = item.fileName.match(IMAGE_EXT)
        const ext = extMatch ? extMatch[0] : '.png'
        const stem = item.fileName.replace(IMAGE_EXT, '') || 'image'
        const dt = new Date(item.createdAt ?? Date.now())
        const dateStr = `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}`
        const rendered = template
            .replace(/\{name\}/giu, stem)
            .replace(/\{index\}/giu, String(idx + 1).padStart(padWidth, '0'))
            .replace(/\{total\}/giu, String(total))
            .replace(/\{date\}/giu, dateStr)
            .replace(/\{seed\}/giu, item.seed !== null && item.seed !== undefined ? String(item.seed) : 'noseed')
            .replace(IMAGE_EXT, '')
            .replace(/[<>:"/\\|?*\0]/gu, '_')
            .trim()
        const safeStem = rendered || stem
        return {
            imageId: item.id,
            newFileName: `${safeStem}${ext}`,
        }
    })
}

async function finishFolderSyncWithRetry(
    port: ImageIndexPort,
    sync: PendingFolderSync,
    syncPersistence: FolderSyncPersistencePort,
): Promise<{ readonly synced: boolean; readonly reason?: string }> {
    for (const entry of sync.folders) {
        try {
            await syncPersistence.authorizeDirectory(entry.newPath)
        } catch (err) {
            return { synced: false, reason: err instanceof Error ? err.message : String(err) }
        }
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await syncPersistence.applyFolderPathSync(sync.folders)
        if (result.status === 'COMMITTED') {
            await port.completeFolderSync(sync.opId)
            return { synced: true }
        }
        if (result.status === 'FAILED') {
            return { synced: false, reason: result.reason }
        }
    }
    return { synced: false, reason: 'Folder document CAS conflict persisted after 3 retries.' }
}

/**
 * Relocates a folder (and all registered descendant folders) safely across the 2-store boundary:
 * 1) Blocks active queue reservations or unknown occupancy (fail-closed),
 * 2) Runs Rust write-ahead disk + SQLite transaction (`pending_folder_sync`),
 * 3) Authorizes new scopes and commits idempotent `GenerationFolderV2` CAS updates,
 * 4) Closes journal (`committed`) and unlocks folders.
 */
export async function relocateFolderSafely(
    port: ImageIndexPort,
    input: RelocateFolderInput,
    occupancy: FolderRelocationOccupancyPort,
    syncPersistence: FolderSyncPersistencePort,
): Promise<FileOpResult> {
    const allFolderIds = [input.folderId, ...input.descendants.map(d => d.folderId)]
    const guard = await occupancy.checkActiveQueueOrUnknown(allFolderIds)
    if (!guard.allowed) {
        return {
            opId: `blocked-${Date.now()}`,
            status: 'rolled_back',
            affectedCount: 0,
            pendingFolderSync: null,
            diagnostic: guard.reason,
        }
    }

    const op = await port.relocateFolder(input)
    if (op.status !== 'pending_folder_sync' || !op.pendingFolderSync) {
        return op
    }

    const synced = await finishFolderSyncWithRetry(port, op.pendingFolderSync, syncPersistence)
    if (synced.synced) {
        return {
            ...op,
            status: 'committed',
            pendingFolderSync: null,
        }
    }
    return {
        ...op,
        diagnostic: synced.reason ?? 'Folder metadata sync deferred to next startup recovery.',
    }
}

/**
 * Startup crash-recovery routine: replays Rust `file_op_journal` rollback/roll-forward
 * and finishes any pending `GenerationFolderV2` CAS updates before unlocking affected folders.
 */
export async function recoverImageFileOperationsOnStartup(
    port: ImageIndexPort,
    syncPersistence: FolderSyncPersistencePort,
): Promise<{
    readonly report: RecoveryReport
    readonly completedFolderSyncs: readonly string[]
    readonly failedFolderSyncs: readonly string[]
}> {
    const report = await port.recoverIncompleteJournals()
    const completedFolderSyncs: string[] = []
    const failedFolderSyncs: string[] = []

    for (const pending of report.pendingFolderSyncs) {
        const res = await finishFolderSyncWithRetry(port, pending, syncPersistence)
        if (res.synced) completedFolderSyncs.push(pending.opId)
        else failedFolderSyncs.push(pending.opId)
    }

    return { report, completedFolderSyncs, failedFolderSyncs }
}

export async function restoreTrashedImagesWithFallback(
    port: ImageIndexPort,
    imageIds: readonly string[],
    fallbackOutputDir?: string | null,
): Promise<RestoreTrashResult> {
    return port.restoreTrashedFiles(imageIds, fallbackOutputDir)
}
