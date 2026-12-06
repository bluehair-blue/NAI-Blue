/**
 * App-layer Phase 11 3-layer Backup & Restore Coordinator.
 *
 * Lives in `services/backup/` (outside worker-shared `lib/auto-backup.ts`) so
 * backup workers stay pure while every UI restore entrypoint shares:
 *   1. Re-entrant restore lock + active-work guard (production, style-lab,
 *      smart-tools, NaiRequestGate, LAN sync, spooledPaused)
 *   2. Pre-backup SQLite `exportAnnotations()` snapshot into `nai-blue-image-annotations`
 *      (skipped whenever `PENDING_ANNOTATION_SYNC_STORE_KEY` is still pending)
 *   3. Post-restore 3-layer sync BEFORE restart:
 *      - Dual legacy migration resets (workbench & image-index)
 *      - Theme brightness & prompt font size DOM/localStorage mirrors
 *      - Rust SQLite `importAnnotations()` (clears pending marker only on success)
 *      - App-managed `Presets`/`Characters` disk folder verification (never auto-creates
 *        foreign absolute paths from another PC; reports reconnect guidance instead)
 */

import {
    FOLDER_MIGRATION_MAP_STORE_KEY,
    IMAGE_ANNOTATIONS_BACKUP_STORE_KEY,
    PROMPT_PRESETS_STORE_KEY,
    WORKBENCH_SCENES_STORE_KEY,
    WORKBENCH_STATE_STORE_KEY,
    flushAllPendingWrites,
    getIndexedDBItemStrict,
    indexedDBStorage,
    setIndexedDBItemStrict,
} from '@/lib/indexed-db'
import {
    PENDING_ANNOTATION_SYNC_STORE_KEY,
    resetImageIndexMigrationForLegacyBackupRestore,
} from '@/lib/image-index-startup'
import { resetWorkbenchMigrationForLegacyBackupRestore } from '@/lib/workbench-migration-startup'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { getNaiRequestGate } from '@/services/nai/request-gate'
import { peekActiveProductionSnapshots } from '@/services/production/production-runtime'
import { peekDurableQueueActive } from '@/services/queue/runtime'
import { smartToolsRuntime } from '@/services/smart-tools-runtime'
import { styleLabWorkbenchRuntime } from '@/services/style-lab/style-lab-workbench-runtime'
import { getLanSessionRuntime } from '@/services/sync/lan-session-runtime'
import { createTauriWorkbenchDiskPort } from '@/services/workbench/tauri-workbench-disk'
import { applyPromptFontSizeToDocument, clampPromptFontSize } from '@/stores/settings-store'
import { applyThemeToDocument, type ThemeMode } from '@/stores/theme-store'
import { clampBrightness, DEFAULT_THEME_BRIGHTNESS } from '@/domain/theme/brightness'
import type { ImageAnnotationBackupRow } from '@/domain/image-index/types'

let restoreLocked = false
const lockListeners = new Set<() => void>()

function emitLock(): void {
    for (const listener of lockListeners) {
        try { listener() } catch { /* isolate */ }
    }
}

export function isRestoreInProgress(): boolean {
    return restoreLocked
}

export const POST_RESTORE_MISSING_PATHS_STORAGE_KEY = 'nai-blue-post-restore-missing-paths-v1' as const

export function consumePostRestoreMissingPaths(): string[] {
    if (typeof window === 'undefined') return []
    try {
        const raw = window.localStorage.getItem(POST_RESTORE_MISSING_PATHS_STORAGE_KEY)
        if (!raw) return []
        window.localStorage.removeItem(POST_RESTORE_MISSING_PATHS_STORAGE_KEY)
        const parsed = JSON.parse(raw) as unknown
        return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string' && p.length > 0) : []
    } catch {
        return []
    }
}

export function subscribeRestoreLock(listener: () => void): () => void {
    lockListeners.add(listener)
    return () => { lockListeners.delete(listener) }
}

/** Subscribes to every runtime source evaluated by `describeActiveBlockingWork()`. */
export function subscribeActiveBlockingWork(listener: () => void): () => void {
    const unsubs = [
        subscribeRestoreLock(listener),
        styleLabWorkbenchRuntime.subscribe(listener),
        smartToolsRuntime.subscribe(listener),
        getNaiRequestGate().subscribe(listener),
        getLanSessionRuntime().subscribe(listener),
    ]
    return () => {
        for (const unsub of unsubs) unsub()
    }
}

/**
 * Checks every active generation, durable queue, tool, sampling, gate, LAN sync, or restore operation.
 * Returns a human-readable Korean blocking reason, or `null` when safe to mutate storage/cache.
 */
export function describeActiveBlockingWork(): string | null {
    if (restoreLocked) {
        return '이미 백업 복원이 진행 중이에요.'
    }
    for (const prod of peekActiveProductionSnapshots()) {
        if (prod.running || prod.stopping) {
            return '대량 생산이 진행 중이에요. 하단 대기열 바에서 일시정지해 현재 장이 끝난 뒤 다시 시도해 주세요.'
        }
        if (prod.plan.inFlight?.spooledPaused) {
            return '저장 대기 중인 생성 이미지가 있어요. 생산을 이어서 마무리한 뒤 복원해 주세요.'
        }
    }
    if (peekDurableQueueActive()) {
        return '대기열 생성 작업이 실행 중이에요. 작업이 끝난 뒤 다시 시도해 주세요.'
    }
    const lab = styleLabWorkbenchRuntime.getSnapshot()
    if (lab.sampling || lab.stopping) {
        return '그림체 연구소 견본 뽑기가 진행 중이에요. 멈춘 뒤 다시 시도해 주세요.'
    }
    const tools = smartToolsRuntime.getSnapshot()
    if (tools.busyToolId !== null) {
        return '스마트 툴 작업이 진행 중이에요. 완료된 뒤 다시 시도해 주세요.'
    }
    const gate = getNaiRequestGate().getSnapshot()
    if (gate.activeRequest !== null) {
        return '진행 중인 NovelAI 요청이 있어요. 요청이 끝난 뒤 다시 시도해 주세요.'
    }
    const lan = getLanSessionRuntime().getSnapshot()
    if (lan.phase === 'syncing') {
        return '기기 연결 동기화가 진행 중이에요. 완료된 뒤 다시 시도해 주세요.'
    }
    return null
}

/**
 * Snapshots live SQLite image annotations (`seen`/`excluded`/`favorite`) into
 * `nai-blue-image-annotations` right before creating a backup envelope.
 * Never overwrites a restored annotation payload while `PENDING_ANNOTATION_SYNC_STORE_KEY` is set.
 */
export async function snapshotAnnotationsBeforeBackup(): Promise<{
    readonly snapshotted: boolean
    readonly rowCount: number
    readonly skippedReason?: string
}> {
    if (!isDesktopRuntime && !isMobileRuntime) {
        return { snapshotted: false, rowCount: 0, skippedReason: 'non-persistent-runtime' }
    }
    const pendingSync = await Promise.resolve(indexedDBStorage.getItem(PENDING_ANNOTATION_SYNC_STORE_KEY)).catch(() => null)
    if (pendingSync === '1') {
        return { snapshotted: false, rowCount: 0, skippedReason: 'pending-annotation-sync' }
    }
    try {
        const index = getRuntimeImageIndex()
        const status = await index.getStatus()
        if (!status.recoveryCompleted) {
            return { snapshotted: false, rowCount: 0, skippedReason: 'index-not-ready' }
        }
        const rows = await index.exportAnnotations()
        if (rows.length === 0) {
            // Avoid overwriting an existing non-empty backup snapshot with an empty unindexed table.
            const existingRaw = await Promise.resolve(indexedDBStorage.getItem(IMAGE_ANNOTATIONS_BACKUP_STORE_KEY)).catch(() => null)
            if (existingRaw) {
                try {
                    const parsed = JSON.parse(existingRaw) as { rows?: unknown[] }
                    if (Array.isArray(parsed.rows) && parsed.rows.length > 0) {
                        return { snapshotted: false, rowCount: parsed.rows.length, skippedReason: 'preserved-non-empty' }
                    }
                } catch {
                    // Proceed to overwrite corrupt JSON
                }
            }
        }
        await setIndexedDBItemStrict(
            IMAGE_ANNOTATIONS_BACKUP_STORE_KEY,
            JSON.stringify({
                schemaVersion: 1,
                exportedAt: new Date().toISOString(),
                rows,
            }),
        )
        return { snapshotted: true, rowCount: rows.length }
    } catch {
        return { snapshotted: false, rowCount: 0, skippedReason: 'export-failed' }
    }
}

export interface PostRestoreSyncSummary {
    readonly annotationsSynced: number
    readonly annotationsDeferred: boolean
    readonly workbenchMigrationReset: boolean
    readonly imageIndexMigrationReset: boolean
    readonly missingAbsolutePaths: readonly string[]
}

function parseAnnotationsPayload(raw: string | null): ImageAnnotationBackupRow[] {
    if (!raw) return []
    try {
        const parsed = JSON.parse(raw) as { rows?: unknown } | unknown[]
        const list = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object' && Array.isArray(parsed.rows)
                ? parsed.rows
                : []
        return list.filter((row): row is ImageAnnotationBackupRow => (
            typeof row === 'object' && row !== null && typeof (row as Record<string, unknown>).fileName === 'string'
        ))
    } catch {
        return []
    }
}

async function syncMirrorsFromRestoredStorage(): Promise<void> {
    // Sync theme & brightness to localStorage mirror + document root
    try {
        const rawTheme = await getIndexedDBItemStrict('nai-blue-theme')
        if (rawTheme) {
            const parsed = JSON.parse(rawTheme) as { state?: { theme?: ThemeMode; lightBrightness?: number; darkBrightness?: number } }
            const state = parsed.state
            if (state) {
                const theme: ThemeMode = state.theme === 'light' || state.theme === 'dark' || state.theme === 'system'
                    ? state.theme
                    : 'dark'
                const lightBrightness = clampBrightness(state.lightBrightness ?? DEFAULT_THEME_BRIGHTNESS)
                const darkBrightness = clampBrightness(state.darkBrightness ?? DEFAULT_THEME_BRIGHTNESS)
                if (typeof window !== 'undefined') {
                    window.localStorage.setItem('nai-blue-theme-sync-v1', JSON.stringify({
                        theme,
                        lightBrightness,
                        darkBrightness,
                    }))
                }
                applyThemeToDocument(theme, lightBrightness, darkBrightness)
            }
        }
    } catch {
        // Best effort
    }

    // Sync promptFontSize to CSS variable + localStorage mirror
    try {
        const rawSettings = await getIndexedDBItemStrict('nai-blue-settings')
        if (rawSettings) {
            const parsed = JSON.parse(rawSettings) as { state?: { promptFontSize?: number } }
            if (typeof parsed.state?.promptFontSize === 'number') {
                applyPromptFontSizeToDocument(clampPromptFontSize(parsed.state.promptFontSize))
            }
        }
    } catch {
        // Best effort
    }
}

/**
 * Runs 3-layer post-restore reconciliation before the app restarts:
 * - Dual legacy migration resets (workbench & image index)
 * - Theme brightness & prompt font size mirrors
 * - Rust SQLite image annotation import (clears pending marker only on success)
 * - App-managed `Presets`/`Characters` disk folder verification (foreign absolute paths reported only)
 */
export type RestoreScope = 'full' | 'single-store'

export async function runPostRestoreThreeLayerSync(
    restoredKeys: readonly string[],
    options: { readonly scope?: RestoreScope } = {},
): Promise<PostRestoreSyncSummary> {
    const scope = options.scope ?? 'full'
    const keySet = new Set(restoredKeys)

    // 1. Dual legacy predicates run ONLY on full backup restores (never single-store snapshots).
    let workbenchMigrationReset = false
    let imageIndexMigrationReset = false
    if (scope === 'full') {
        const hasWorkbenchKeys = keySet.has(WORKBENCH_STATE_STORE_KEY)
            || keySet.has(WORKBENCH_SCENES_STORE_KEY)
            || keySet.has(PROMPT_PRESETS_STORE_KEY)
            || keySet.has(FOLDER_MIGRATION_MAP_STORE_KEY)
        const hasLegacySourceKeys = keySet.has('nai-blue-scenes')
            || keySet.has('nai-blue-presets')
            || keySet.has('nai-blue-prompt-library')
            || keySet.has('nai-blue-character-prompts')
        if (!hasWorkbenchKeys && hasLegacySourceKeys) {
            await resetWorkbenchMigrationForLegacyBackupRestore()
            workbenchMigrationReset = true
        }
        if (!keySet.has(IMAGE_ANNOTATIONS_BACKUP_STORE_KEY)) {
            await resetImageIndexMigrationForLegacyBackupRestore()
            imageIndexMigrationReset = true
        }
    }

    // 2. Sync DOM & localStorage mirrors
    await syncMirrorsFromRestoredStorage()

    // 3. Sync SQLite image annotations ONLY when annotations were actually part of this restore.
    // Keep PENDING_ANNOTATION_SYNC_STORE_KEY='1' whenever SQLite matches fewer rows than backed up
    // (e.g., blank profile before initial folder scan) so startup replays once rows are indexed.
    let annotationsSynced = 0
    let annotationsDeferred = false
    const shouldSyncAnnotations = scope === 'full' || keySet.has(IMAGE_ANNOTATIONS_BACKUP_STORE_KEY)
    if (shouldSyncAnnotations) {
        try {
            const rawAnnotations = await getIndexedDBItemStrict(IMAGE_ANNOTATIONS_BACKUP_STORE_KEY)
            const rows = parseAnnotationsPayload(rawAnnotations)
            if ((isDesktopRuntime || isMobileRuntime) && rows.length > 0) {
                annotationsSynced = await getRuntimeImageIndex().importAnnotations(rows)
                if (annotationsSynced >= rows.length) {
                    await Promise.resolve(indexedDBStorage.removeItem(PENDING_ANNOTATION_SYNC_STORE_KEY))
                } else {
                    annotationsDeferred = true
                }
            } else {
                await Promise.resolve(indexedDBStorage.removeItem(PENDING_ANNOTATION_SYNC_STORE_KEY))
            }
        } catch {
            annotationsDeferred = true
        }
    }

    // 4. Verify app-managed Presets/Characters roots on desktop (never auto-create foreign absolute paths)
    const missingAbsolutePaths: string[] = []
    if (isDesktopRuntime) {
        try {
            const disk = createTauriWorkbenchDiskPort()
            const roots = await disk.getStorageRoots()
            await disk.mkdir(roots.presetsRoot).catch(() => undefined)
            await disk.mkdir(roots.charactersRoot).catch(() => undefined)
            const rawSettings = await getIndexedDBItemStrict('nai-blue-settings')
            if (rawSettings) {
                const parsed = JSON.parse(rawSettings) as {
                    state?: {
                        useAbsolutePath?: boolean
                        savePath?: string
                        useAbsoluteScenePath?: boolean
                        sceneSavePath?: string
                        useAbsoluteStyleLabPath?: boolean
                        styleLabSavePath?: string
                        useAbsoluteToolsPath?: boolean
                        toolsSavePath?: string
                    }
                }
                const s = parsed.state
                const absoluteChecks = [
                    s?.useAbsolutePath ? s.savePath : null,
                    s?.useAbsoluteScenePath ? s.sceneSavePath : null,
                    s?.useAbsoluteStyleLabPath ? s.styleLabSavePath : null,
                    s?.useAbsoluteToolsPath ? s.toolsSavePath : null,
                ].filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
                for (const path of absoluteChecks) {
                    const existsOnDisk = await disk.exists(path).catch(() => false)
                    if (!existsOnDisk) missingAbsolutePaths.push(path)
                }
            }
        } catch {
            // Non-fatal
        }
    }

    if (missingAbsolutePaths.length > 0 && typeof window !== 'undefined') {
        try {
            window.localStorage.setItem(
                POST_RESTORE_MISSING_PATHS_STORAGE_KEY,
                JSON.stringify(missingAbsolutePaths),
            )
        } catch {
            // Best effort
        }
    }

    await flushAllPendingWrites()

    return {
        annotationsSynced,
        annotationsDeferred,
        workbenchMigrationReset,
        imageIndexMigrationReset,
        missingAbsolutePaths,
    }
}

export interface GuardedRestoreOutcome<T> {
    readonly blockedReason: string | null
    readonly result: T | null
    readonly sync: PostRestoreSyncSummary | null
}

/**
 * Single guarded restore wrapper used by ALL restore entrypoints (manual file,
 * full auto-backup, and store snapshot). Acquires the restore lock, verifies
 * zero active generation/queue/tool/gate/sync operations, marks pending SQLite
 * annotation sync when needed, executes the restore, and completes 3-layer
 * reconciliation before return.
 */
export async function executeGuardedRestore<T extends { readonly restored?: readonly string[]; readonly failed?: readonly string[] }>(
    performRestore: () => Promise<T>,
    options: { readonly scope?: RestoreScope; readonly storeKey?: string } = {},
): Promise<GuardedRestoreOutcome<T>> {
    const scope = options.scope ?? 'full'
    const blockingReason = describeActiveBlockingWork()
    if (blockingReason) {
        return { blockedReason: blockingReason, result: null, sync: null }
    }

    const markAnnotationSync = scope === 'full' || options.storeKey === IMAGE_ANNOTATIONS_BACKUP_STORE_KEY
    restoreLocked = true
    emitLock()
    try {
        await flushAllPendingWrites()
        if (markAnnotationSync) {
            await Promise.resolve(indexedDBStorage.setItem(PENDING_ANNOTATION_SYNC_STORE_KEY, '1'))
        }
        let result: T
        try {
            result = await performRestore()
        } catch (error) {
            if (markAnnotationSync) {
                await Promise.resolve(indexedDBStorage.removeItem(PENDING_ANNOTATION_SYNC_STORE_KEY)).catch(() => undefined)
                await flushAllPendingWrites().catch(() => undefined)
            }
            throw error
        }
        const failedCount = result.failed?.length ?? 0
        if (failedCount > 0) {
            if (markAnnotationSync) {
                await Promise.resolve(indexedDBStorage.removeItem(PENDING_ANNOTATION_SYNC_STORE_KEY)).catch(() => undefined)
                await flushAllPendingWrites().catch(() => undefined)
            }
            return { blockedReason: null, result, sync: null }
        }
        const sync = await runPostRestoreThreeLayerSync(result.restored ?? [], { scope })
        return { blockedReason: null, result, sync }
    } finally {
        restoreLocked = false
        emitLock()
    }
}
