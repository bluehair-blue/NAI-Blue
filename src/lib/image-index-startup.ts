/**
 * Runtime startup wiring for Phase 4 image index crash recovery and one-time legacy migration (ADR-022).
 *
 * Runs O(1) journal recovery on every boot; runs one-time idempotent 4-source migration only
 * when `IMAGE_INDEX_MIGRATION_MARKER_STORE_KEY` is absent (or reset after a 1.5.1 backup restore).
 */

import {
    FOLDER_MIGRATION_MAP_STORE_KEY,
    IMAGE_ANNOTATIONS_BACKUP_STORE_KEY,
    IMAGE_INDEX_MIGRATION_MARKER_STORE_KEY,
    indexedDBStorage,
} from '@/lib/indexed-db'
import { getRuntimeImageIndex, isPersistentImageIndexRuntime } from '@/services/image-index/runtime'
import { recoverImageFileOperationsOnStartup } from '@/application/image-index/file-operations'
import {
    migrateLegacyImageRecordsToIndex,
    type LegacyHistoryMigrationItem,
} from '@/application/image-index/migrate-image-index'
import { DEFAULT_GENERATION_FOLDER_ID, resolveGenerationFolderV2 } from '@/domain/generation-folders'
import type { ImageAnnotationsBackupDocument } from '@/domain/image-index/types'
import type { FolderMigrationMap } from '@/domain/workbench/types'
import { authorizeNativeDirectory } from '@/platform/native-file-system'

export {
    collectAuthorizedWorkspaceDirectories,
    restoreAuthorizedWorkspaceDirectories,
    type AuthorizedWorkspaceSettings,
} from '@/lib/authorized-workspace-directories'

export async function resetImageIndexMigrationForLegacyBackupRestore(): Promise<void> {
    await indexedDBStorage.removeItem(IMAGE_INDEX_MIGRATION_MARKER_STORE_KEY)
}

async function readExistingAnnotationsBackup(): Promise<ImageAnnotationsBackupDocument | null> {
    const raw = await indexedDBStorage.getItem(IMAGE_ANNOTATIONS_BACKUP_STORE_KEY)
    if (!raw) return null
    try {
        const parsed = JSON.parse(raw) as Partial<ImageAnnotationsBackupDocument>
        if (parsed && Array.isArray(parsed.rows)) {
            return parsed as ImageAnnotationsBackupDocument
        }
    } catch {
        // Ignore corrupt backup envelope
    }
    return null
}

async function readLegacyGenerationHistory(): Promise<LegacyHistoryMigrationItem[]> {
    const raw = await indexedDBStorage.getItem('nai-blue-generation')
    if (!raw) return []
    try {
        const parsed = JSON.parse(raw) as { state?: { history?: unknown[] }; history?: unknown[] }
        const list = Array.isArray(parsed?.state?.history)
            ? parsed.state.history
            : (Array.isArray(parsed?.history) ? parsed.history : [])
        const items: LegacyHistoryMigrationItem[] = []
        for (const entry of list) {
            if (!entry || typeof entry !== 'object') continue
            const rec = entry as Record<string, unknown>
            const path = typeof rec.filePath === 'string'
                ? rec.filePath
                : (typeof rec.path === 'string' ? rec.path : null)
            if (!path || path.startsWith('data:') || path.startsWith('memory:')) continue
            items.push({
                id: typeof rec.id === 'string' ? rec.id : `${items.length}`,
                path,
                timestamp: typeof rec.timestamp === 'number'
                    ? rec.timestamp
                    : (typeof rec.createdAt === 'number' ? rec.createdAt : Date.now()),
                prompt: typeof rec.prompt === 'string' ? rec.prompt : undefined,
                negativePrompt: typeof rec.negativePrompt === 'string' ? rec.negativePrompt : undefined,
                seed: typeof rec.seed === 'number' ? rec.seed : undefined,
                model: typeof rec.model === 'string' ? rec.model : undefined,
                width: typeof rec.width === 'number' ? rec.width : undefined,
                height: typeof rec.height === 'number' ? rec.height : undefined,
                folderId: typeof rec.folderId === 'string' ? rec.folderId : null,
            })
        }
        return items
    } catch {
        return []
    }
}

/**
 * Unconditional O(1) startup crash recovery for any incomplete Rust `file_op_journal` entries.
 * Must run regardless of `sceneAuthorityV2Active` so locked folders are recovered and unlocked.
 */
export async function runImageIndexCrashRecovery(): Promise<void> {
    const index = getRuntimeImageIndex()

    await recoverImageFileOperationsOnStartup(index, {
        authorizeDirectory: async path => {
            await authorizeNativeDirectory(path).catch(() => undefined)
        },
        applyFolderPathSync: async entries => {
            if (entries.length === 0) return { status: 'COMMITTED' }
            const { getRuntimeGenerationFolderDocument, applyRuntimeGenerationFolderChanges } =
                await import('@/services/folder/apply-runtime-folder-changes')
            const { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } =
                await import('@/lib/generation-folder-authority-runtime')
            const { planGenerationFolderChanges } =
                await import('@/application/folder/plan-folder-changes')
            const { useSettingsStore } = await import('@/stores/settings-store')

            const current = await getRuntimeGenerationFolderDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
            if (!current) return { status: 'COMMITTED' }

            const changes = entries
                .map(entry => {
                    const folder = current.folders.find(f => f.id === entry.folderId)
                    if (!folder) return null
                    const normalizedNew = entry.newPath
                        .replace(/^\\\\\?\\UNC\\/i, '//')
                        .replace(/^\\\\\?\\/i, '')
                        .replace(/\\/g, '/')
                        .replace(/\/+$/, '')
                    const sep = normalizedNew.lastIndexOf('/')
                    const leafSegment = sep > 0 ? normalizedNew.slice(sep + 1) : folder.pathSegment
                    if (folder.parentId === null) {
                        // Root folder owns rootDirectory (full path); preserve custom displayName.
                        return {
                            folderId: folder.id,
                            displayName: folder.displayName,
                            pathSegment: leafSegment || folder.pathSegment,
                            rootDirectory: normalizedNew,
                            useAbsolutePath: /^[A-Za-z]:\/|^\//.test(normalizedNew) || folder.useAbsolutePath,
                        }
                    }
                    // Child folders inherit rootDirectory from parent and must keep rootDirectory: null.
                    return {
                        folderId: folder.id,
                        displayName: folder.displayName,
                        pathSegment: leafSegment || folder.pathSegment,
                        rootDirectory: null,
                        useAbsolutePath: false,
                    }
                })
                .filter((c): c is NonNullable<typeof c> => c !== null)

            if (changes.length === 0) return { status: 'COMMITTED' }
            const settings = useSettingsStore.getState()
            const defaults = {
                directory: settings.savePath,
                useAbsolutePath: settings.useAbsolutePath,
            }
            const plan = planGenerationFolderChanges(current, changes, defaults)
            if (plan.status !== 'PLANNED') {
                return { status: 'FAILED', reason: 'Folder sync plan invalid' }
            }
            const applied = await applyRuntimeGenerationFolderChanges({
                workspaceId: DEFAULT_GENERATION_FOLDER_WORKSPACE_ID,
                expectedRevision: current.revision,
                expectedPlanHash: plan.planHash,
                changes,
                defaults,
                relocationPolicy: 'journaled-relocate',
            })
            if (applied.status === 'COMMITTED') return { status: 'COMMITTED' }
            if (
                applied.status === 'REVISION_CONFLICT'
                || applied.status === 'STORAGE_CONFLICT'
                || applied.status === 'PLAN_CONFLICT'
            ) {
                return { status: 'REVISION_CONFLICT' }
            }
            return { status: 'FAILED', reason: applied.status }
        },
    })
}

/**
 * One-time persistent 4-source migration & corruption-recovery annotation restoration.
 * Skipped in non-persistent browser dev mode so ephemeral memory state never strips SceneDocuments.
 */
export const PENDING_ANNOTATION_SYNC_STORE_KEY = 'nai-blue-pending-annotation-sync' as const

export async function runImageIndexLegacyMigration(): Promise<void> {
    if (!isPersistentImageIndexRuntime()) return
    const index = getRuntimeImageIndex()

    const [status, existingBackup, marker, pendingSync] = await Promise.all([
        index.getStatus().catch(() => ({ recoveredFromCorruption: false, recoveryCompleted: true })),
        readExistingAnnotationsBackup(),
        indexedDBStorage.getItem(IMAGE_INDEX_MIGRATION_MARKER_STORE_KEY),
        indexedDBStorage.getItem(PENDING_ANNOTATION_SYNC_STORE_KEY),
    ])

    // Complete deferred annotation restore idempotently if a prior restore restarted before SQLite finished.
    if (pendingSync === '1') {
        try {
            if (existingBackup && existingBackup.rows.length > 0) {
                const applied = await index.importAnnotations(existingBackup.rows)
                if (applied >= existingBackup.rows.length) {
                    await Promise.resolve(indexedDBStorage.removeItem(PENDING_ANNOTATION_SYNC_STORE_KEY))
                }
            } else {
                await Promise.resolve(indexedDBStorage.removeItem(PENDING_ANNOTATION_SYNC_STORE_KEY))
            }
        } catch {
            // Leave pending marker intact so pre-backup snapshots keep skipping overwrite until SQLite catches up.
        }
    }

    // If SQLite was rebuilt from corruption, restore persisted annotations backup once rows exist.
    if (status.recoveredFromCorruption && existingBackup && existingBackup.rows.length > 0) {
        await index.importAnnotations(existingBackup.rows).catch(() => 0)
    }

    if (marker === 'v1' && !status.recoveredFromCorruption) return

    const [
        { getRuntimeSceneRepository },
        { getRuntimeArtifactRepository },
        { createRuntimeOutputPlatformAdapter },
        { childOutputRef },
        { useSceneStore },
        { useLibraryStore },
        { getRuntimeGenerationFolderDocument },
        { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID },
        { useSettingsStore },
    ] = await Promise.all([
        import('@/lib/scene-migration-startup'),
        import('@/services/organizer/runtime'),
        import('@/services/output/tauri-output-adapter'),
        import('@/services/output/platform-adapter'),
        import('@/stores/scene-store'),
        import('@/stores/library-store'),
        import('@/services/folder/apply-runtime-folder-changes'),
        import('@/lib/generation-folder-authority-runtime'),
        import('@/stores/settings-store'),
    ])

    const artifactsRepo = getRuntimeArtifactRepository()
    const artifacts = []
    let cursor: string | null = null
    do {
        const page = await artifactsRepo.list({ cursor, limit: 250 })
        artifacts.push(...page.items)
        cursor = page.nextCursor
    } while (cursor !== null)

    const outputPlatform = createRuntimeOutputPlatformAdapter()
    const dirCache = new Map<string, ReturnType<typeof outputPlatform.resolveDirectory>>()

    let folderMigrationMap: FolderMigrationMap | null = null
    const rawMap = await indexedDBStorage.getItem(FOLDER_MIGRATION_MAP_STORE_KEY)
    if (rawMap) {
        try {
            folderMigrationMap = JSON.parse(rawMap) as FolderMigrationMap
        } catch {
            folderMigrationMap = null
        }
    }

    // Build directory path -> folderId map from GenerationFolderV2 so migrated rows match their actual disk folder.
    const folderPathToId: Record<string, string> = {}
    const folderDoc = await getRuntimeGenerationFolderDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
    if (folderDoc) {
        const settings = useSettingsStore.getState()
        const defaults = { directory: settings.savePath, useAbsolutePath: settings.useAbsolutePath }
        for (const folder of folderDoc.folders) {
            const resolved = resolveGenerationFolderV2(folderDoc, folder.id, defaults)
            if (resolved?.directory) {
                folderPathToId[resolved.directory] = folder.id
            }
        }
    }

    const recentHistory = await readLegacyGenerationHistory()

    const result = await migrateLegacyImageRecordsToIndex({
        index,
        scenes: getRuntimeSceneRepository(),
        defaultFolderId: DEFAULT_GENERATION_FOLDER_ID,
        folderMigrationMap,
        folderPathToId,
        artifacts,
        resolveArtifactPath: async record => {
            const key = JSON.stringify(record.original.file.directory)
            let pending = dirCache.get(key)
            if (!pending) {
                pending = outputPlatform.resolveDirectory({
                    portableDirectory: record.original.file.directory,
                    workflowDefaultDirectory: 'NAI_Blue_Output',
                })
                dirCache.set(key, pending)
            }
            const dir = await pending
            return childOutputRef(dir, record.original.file.fileName).displayPath
        },
        deletedSceneOverlay: useSceneStore.getState().legacyImagePresentation,
        libraryItems: useLibraryStore.getState().items,
        recentHistory,
        stripSceneArtifactRefs: true,
    })

    // If a new-format backup was restored before this run, re-apply its annotations before re-exporting!
    if (existingBackup && existingBackup.rows.length > 0) {
        await index.importAnnotations(existingBackup.rows).catch(() => 0)
    }

    const finalRows = await index.exportAnnotations()
    if (finalRows.length > 0 || !existingBackup || existingBackup.rows.length === 0) {
        await indexedDBStorage.setItem(
            IMAGE_ANNOTATIONS_BACKUP_STORE_KEY,
            JSON.stringify({
                ...result.annotationsBackup,
                rows: finalRows,
            }),
        )
    }
    await indexedDBStorage.setItem(IMAGE_INDEX_MIGRATION_MARKER_STORE_KEY, 'v1')
}

export async function runImageIndexStartupTasks(): Promise<void> {
    await runImageIndexCrashRecovery()
    await runImageIndexLegacyMigration()
}
