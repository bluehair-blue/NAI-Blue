import type { CompositionDocument } from '@/domain/composition/types'
import type { CompositionMigrationTransactionResult } from './composition-migration-runtime'
import type { CompositionStartupObservation } from './composition-migration-startup'
import type { RawAssetProfileFileSnapshot } from '@/services/asset-profile-file'

export type MigrationHostRequest =
    | { operation: 'environment' }
    | { operation: 'profile-read' }
    | { operation: 'profile-seed'; raw: string }
    | { operation: 'profile-restore'; before: RawAssetProfileFileSnapshot; after: RawAssetProfileFileSnapshot }
    | { operation: 'crash-guard-check'; sourceHash: string }
    | { operation: 'crash-guard-begin'; sourceHash: string }
    | { operation: 'crash-guard-clear' }
export interface StartupMigrationReply {
    result: CompositionMigrationTransactionResult
    document: CompositionDocument | null
    observation: CompositionStartupObservation | null
}
export type MigrationWorkerMessage =
    | { kind: 'host'; id: number; request: MigrationHostRequest }
    | { kind: 'complete'; value: StartupMigrationReply }
    | { kind: 'error'; message: string }
export interface MigrationWorkerStartMessage {
    kind: 'start'
    reclaimOwnedLock: boolean
}

export const COMPOSITION_MIGRATION_WEB_LOCK_NAME = 'nai-blue-composition-migration'
export const COMPOSITION_MIGRATION_ATTEMPT_KEY = 'nai-blue-composition-migration-attempt'
const WEB_LOCK_WAIT_MS = 5_000
const ATTEMPT_MARKER_TTL_MS = 10 * 60 * 1000

let createWorker: (() => Worker) | undefined
export function configureStartupMigrationWorker(factory: () => Worker): void { createWorker = factory }

interface AttemptMarkerStorage {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
}

/**
 * Synchronous marker of an in-flight migration. The worker cannot reach
 * localStorage and an IndexedDB write may not be durable when the renderer is
 * killed, so the main thread owns it. It expires so one crash cannot disable the
 * migration for good, and a changed source is always allowed to try again.
 */
export function createCompositionMigrationAttemptGuard(
    storage: AttemptMarkerStorage,
    now: () => number = Date.now,
): {
    isBlocked(sourceHash: string): boolean
    begin(sourceHash: string): void
    clear(): void
} {
    const clear = (): void => {
        try { storage.removeItem(COMPOSITION_MIGRATION_ATTEMPT_KEY) } catch { /* storage unavailable */ }
    }
    return {
        isBlocked(sourceHash) {
            let raw: string | null
            try { raw = storage.getItem(COMPOSITION_MIGRATION_ATTEMPT_KEY) } catch { return false }
            if (raw === null) return false
            try {
                const marker = JSON.parse(raw) as { sourceHash?: unknown; startedAt?: unknown }
                const age = typeof marker.startedAt === 'number' ? now() - marker.startedAt : Number.NaN
                if (marker.sourceHash === sourceHash && age >= 0 && age < ATTEMPT_MARKER_TTL_MS) return true
            } catch { /* unreadable marker is treated as stale */ }
            clear()
            return false
        },
        begin(sourceHash) {
            try {
                storage.setItem(COMPOSITION_MIGRATION_ATTEMPT_KEY, JSON.stringify({ sourceHash, startedAt: now() }))
            } catch { /* storage unavailable */ }
        },
        clear,
    }
}

/**
 * Runs `run(true)` while holding the origin-wide migration lock, which proves no
 * other live document or worker is migrating and so makes a leftover startup
 * lease reclaimable. Without the Web Locks API, or when the lock is not granted
 * in time (a previous document still unloading), `run(false)` keeps the lease TTL.
 */
export async function withCompositionMigrationWebLock<T>(
    run: (reclaimOwnedLock: boolean) => Promise<T>,
    locks: LockManager | null = typeof navigator === 'undefined' ? null : navigator.locks ?? null,
    waitMs: number = WEB_LOCK_WAIT_MS,
): Promise<T> {
    if (locks === null || typeof locks.request !== 'function') return run(false)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), waitMs)
    let granted = false
    try {
        return await locks.request(COMPOSITION_MIGRATION_WEB_LOCK_NAME, { signal: controller.signal }, async () => {
            granted = true
            clearTimeout(timer)
            return run(true)
        })
    } catch (error) {
        if (granted) throw error
        return run(false)
    } finally {
        clearTimeout(timer)
    }
}

/** Only native file operations/localStorage cross the renderer boundary. The
 * worker owns IndexedDB, validation and the existing migration CAS transaction.
 * Failures never trigger an automatic second migration with unknown outcome. */
export async function runStartupCompositionMigration(): Promise<CompositionMigrationTransactionResult> {
    const startup = await import('./composition-migration-startup')
    if (createWorker === undefined) return startup.runStartupCompositionMigration()
    const spawnWorker = createWorker
    const { setRuntimeCompositionDocument } = await import('./composition-authority')
    setRuntimeCompositionDocument(null)
    const [profile, { LEGACY_COMPOSITION_STORE_ALIASES }] = await Promise.all([
        import('@/services/asset-profile-file'), import('@/domain/composition/migrations'),
    ])
    const attemptGuard = createCompositionMigrationAttemptGuard(localStorage)
    // Normal reloads and tab closes fire `pagehide`; a hard renderer OOM crash
    // does not, so clearing here prevents user reloads from tripping the guard.
    const handlePageHide = (): void => { attemptGuard.clear() }
    const hasWindowListeners = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasWindowListeners) window.addEventListener('pagehide', handlePageHide)
    const handleHost = async (request: MigrationHostRequest): Promise<unknown> => {
        switch (request.operation) {
            case 'environment': return {
                localValues: Object.fromEntries([...new Set(Object.values(LEGACY_COMPOSITION_STORE_ALIASES).flat())]
                    .map(key => [key, localStorage.getItem(key)])),
                profile: await profile.loadRawAssetProfileFile(),
            }
            case 'profile-read': return profile.loadRawAssetProfileFile()
            case 'profile-seed': return profile.seedRawAssetProfileFileIfMissing(request.raw)
            case 'profile-restore': return profile.restoreRawAssetProfileFilePreimageIfUnchanged(request.before, request.after)
            case 'crash-guard-check': return attemptGuard.isBlocked(request.sourceHash)
            case 'crash-guard-begin': return attemptGuard.begin(request.sourceHash)
            case 'crash-guard-clear': return attemptGuard.clear()
        }
    }
    let reply: StartupMigrationReply
    try {
        reply = await withCompositionMigrationWebLock(reclaimOwnedLock => {
            const worker = spawnWorker()
            return new Promise<StartupMigrationReply>((resolve, reject) => {
                worker.onmessage = (event: MessageEvent<MigrationWorkerMessage>) => {
                    const message = event.data
                    if (message.kind === 'host') {
                        void handleHost(message.request).then(value => worker.postMessage({ kind: 'host-reply', id: message.id, value }),
                            error => worker.postMessage({ kind: 'host-reply', id: message.id, error: String(error) }))
                    } else {
                        worker.terminate()
                        if (message.kind === 'complete') resolve(message.value)
                        else reject(new Error(message.message))
                    }
                }
                worker.onerror = event => { worker.terminate(); reject(new Error(event.message || 'Startup migration worker failed')) }
                const start: MigrationWorkerStartMessage = { kind: 'start', reclaimOwnedLock }
                worker.postMessage(start)
            })
        })
    } finally {
        if (hasWindowListeners) window.removeEventListener('pagehide', handlePageHide)
    }
    setRuntimeCompositionDocument(reply.document)
    if (reply.observation !== null) startup.recordStartupObservation(reply.observation)
    return reply.result
}
