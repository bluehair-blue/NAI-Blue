import { describe, expect, it, vi } from 'vitest'

import {
    canonicalChunkStreamsEqual,
    canonicalSerialize,
    canonicalValuesEqual,
} from '@/domain/composition/canonical-serialize'
import {
    COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY,
    CompositionRepository,
    type CompositionRepositoryStorage,
} from '@/domain/composition/repository'
import type { CompositionDocument } from '@/domain/composition/types'
import { typeFixtureDocument } from '../helpers/composition-types.typecheck'
import {
    MAX_RAW_MIGRATION_BACKUP_SNAPSHOTS,
    RAW_MIGRATION_BACKUP_FORMAT,
    RAW_MIGRATION_BACKUP_SCHEMA_VERSION,
    compactOversizedRawCompositionMigrationBackup,
    compositionMigrationSourceCounts,
    compositionMigrationSourceHash,
    extractOldestSnapshotFromRawBackup,
    runCompositionMigrationTransaction,
    writeRawCompositionMigrationBackup,
    type CompositionMigrationSourceSnapshot,
    type RawCompositionMigrationBackupArchive,
    type RawCompositionMigrationBackupSnapshot,
} from '@/lib/composition-migration-runtime'
import {
    COMPOSITION_MIGRATION_CRASH_GUARD_FAILURE,
    runStartupCompositionMigration,
    type CompositionMigrationCrashGuard,
} from '@/lib/composition-migration-startup'
import {
    COMPOSITION_MIGRATION_ATTEMPT_KEY,
    createCompositionMigrationAttemptGuard,
    withCompositionMigrationWebLock,
} from '@/lib/startup-migration-worker'

const NOW = '2026-07-12T00:00:00.000Z'
const STARTUP_OWNER = 'nai-blue-startup'

class MemoryStorage implements CompositionRepositoryStorage {
    readonly values = new Map<string, string>()

    getItem(key: string): string | null {
        return this.values.get(key) ?? null
    }

    setItem(key: string, value: string): void {
        this.values.set(key, value)
    }

    compareAndSet(key: string, expected: string | null, next: string): boolean {
        if ((this.values.get(key) ?? null) !== expected) return false
        this.values.set(key, next)
        return true
    }
}

function sourceWithScenes(version: number): CompositionMigrationSourceSnapshot {
    return {
        serializedStores: {
            'nai-blue-scenes': JSON.stringify({ state: { presets: [] }, version }),
        },
        wildcardContent: {},
    }
}

function rawSnapshotFor(
    snapshot: CompositionMigrationSourceSnapshot,
    registryVersion = 1,
): RawCompositionMigrationBackupSnapshot {
    const sourceHash = compositionMigrationSourceHash(snapshot)
    return {
        migrationId: `composition-migration:v${registryVersion}:${sourceHash.replace(/^sha256:/, '').slice(0, 24)}`,
        createdAt: NOW,
        sourceHash,
        sourceCounts: compositionMigrationSourceCounts(snapshot),
        serializedStores: { ...snapshot.serializedStores },
        wildcardContent: { ...snapshot.wildcardContent },
    }
}

function archiveOf(snapshots: RawCompositionMigrationBackupSnapshot[]): string {
    return JSON.stringify({
        format: RAW_MIGRATION_BACKUP_FORMAT,
        schemaVersion: RAW_MIGRATION_BACKUP_SCHEMA_VERSION,
        snapshots,
    })
}

function storedArchive(storage: MemoryStorage): RawCompositionMigrationBackupArchive {
    return JSON.parse(
        storage.getItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY) ?? 'null',
    ) as RawCompositionMigrationBackupArchive
}

describe('canonicalValuesEqual', () => {
    it('ignores key order and matches the full serialization comparison', () => {
        const left = { b: [1, { y: 'two', x: null }], a: 'α😀', c: { nested: true } }
        const right = { c: { nested: true }, a: 'α😀', b: [1, { x: null, y: 'two' }] }

        expect(canonicalValuesEqual(left, right)).toBe(true)
        expect(canonicalSerialize(left)).toBe(canonicalSerialize(right))
    })

    it('detects differences in values, array order, length and nesting', () => {
        const base = { list: [1, 2, 3], text: 'abc', inner: { flag: true } }

        expect(canonicalValuesEqual(base, { ...base, text: 'abd' })).toBe(false)
        expect(canonicalValuesEqual(base, { ...base, list: [3, 2, 1] })).toBe(false)
        expect(canonicalValuesEqual(base, { ...base, list: [1, 2] })).toBe(false)
        expect(canonicalValuesEqual(base, { ...base, inner: { flag: true, extra: 0 } })).toBe(false)
        expect(canonicalValuesEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)
        expect(canonicalValuesEqual('prefix', 'prefix-longer')).toBe(false)
    })

    it('compares strings longer than one serialization fragment', () => {
        const long = 'x'.repeat(40_000)

        expect(canonicalValuesEqual({ value: long }, { value: long })).toBe(true)
        expect(canonicalValuesEqual({ value: long }, { value: `${long.slice(0, 39_999)}y` })).toBe(false)
    })

    it('treats differently split fragment streams as the same text', () => {
        const text = '{"key":["alpha","beta"],"other":"gamma"}'
        const split = (sizes: number[]): string[] => {
            const parts: string[] = []
            let offset = 0
            for (const size of sizes) {
                parts.push(text.slice(offset, offset + size))
                offset += size
            }
            parts.push(text.slice(offset))
            return parts
        }

        expect(canonicalChunkStreamsEqual(split([1, 7, 2, 11]), split([13, 1, 1, 9, 4]))).toBe(true)
        expect(canonicalChunkStreamsEqual(split([5]), ['', text, ''])).toBe(true)
        expect(canonicalChunkStreamsEqual(split([4, 4]), [...split([9]), 'x'])).toBe(false)
        expect(canonicalChunkStreamsEqual([text.slice(0, -1)], split([3, 3]))).toBe(false)
        expect(canonicalChunkStreamsEqual(split([6]), [text.replace('beta', 'bet4')])).toBe(false)
    })
})

describe('raw migration backup archive bounds', () => {
    it('extracts only the oldest snapshot from an oversized archive without parsing the rest', () => {
        const snapshots = [0, 1, 2, 3, 4].map(version => rawSnapshotFor(sourceWithScenes(version)))
        // Invalid JSON after the first snapshot proves the remainder is never read.
        const raw = `${archiveOf(snapshots.slice(0, 1)).slice(0, -2)},{"broken": ]}`

        const archive = extractOldestSnapshotFromRawBackup(raw)

        expect(archive.snapshots).toEqual([snapshots[0]])
        expect(extractOldestSnapshotFromRawBackup(archiveOf(snapshots)).snapshots).toEqual([snapshots[0]])
    })

    it('keeps multi-byte and surrogate-pair content intact across stream chunk boundaries', () => {
        const text = `${'가'.repeat(131_071)}😀${'나'.repeat(131_071)}😀끝`
        const snapshot = rawSnapshotFor({
            serializedStores: { 'nai-blue-scenes': JSON.stringify({ state: { presets: [] }, note: text }) },
            wildcardContent: { list: [text] },
        })

        const archive = extractOldestSnapshotFromRawBackup(archiveOf([snapshot, snapshot]))

        expect(archive.snapshots).toEqual([snapshot])
    })

    it('falls back to an empty archive when the oversized archive is corrupt', () => {
        const valid = rawSnapshotFor(sourceWithScenes(0))

        expect(extractOldestSnapshotFromRawBackup('{"format": nope').snapshots).toEqual([])
        expect(extractOldestSnapshotFromRawBackup(archiveOf([{ ...valid, sourceHash: 'not-a-hash' }])).snapshots)
            .toEqual([])
        expect(extractOldestSnapshotFromRawBackup(archiveOf([])).snapshots).toEqual([])
    })

    it('fails closed on a well-formed oversized archive of another format', () => {
        const raw = JSON.stringify({ format: 'someone-else', schemaVersion: 1, snapshots: [] })

        expect(() => extractOldestSnapshotFromRawBackup(raw)).toThrow('Unsupported raw migration backup archive')
    })

    it('compacts only an archive above the threshold and persists the result', async () => {
        const storage = new MemoryStorage()
        const snapshots = [0, 1, 2, 3, 4].map(version => rawSnapshotFor(sourceWithScenes(version)))
        const raw = archiveOf(snapshots)
        storage.setItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY, raw)

        expect(await compactOversizedRawCompositionMigrationBackup(storage, raw.length)).toBe(false)
        expect(storage.getItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY)).toBe(raw)

        expect(await compactOversizedRawCompositionMigrationBackup(storage, 64)).toBe(true)
        expect(storedArchive(storage).snapshots).toEqual([snapshots[0]])
    })

    it('caps appended snapshots at the oldest plus the two newest', async () => {
        const storage = new MemoryStorage()
        const snapshots = [0, 1, 2, 3, 4].map(version => rawSnapshotFor(sourceWithScenes(version)))

        for (const snapshot of snapshots) await writeRawCompositionMigrationBackup(storage, snapshot)

        const stored = storedArchive(storage)
        expect(stored.snapshots).toHaveLength(MAX_RAW_MIGRATION_BACKUP_SNAPSHOTS)
        expect(stored.snapshots.map(item => item.sourceHash)).toEqual([
            snapshots[0].sourceHash,
            snapshots[3].sourceHash,
            snapshots[4].sourceHash,
        ])

        // Writing a retained snapshot again leaves the archive byte-identical.
        const before = storage.getItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY)
        await writeRawCompositionMigrationBackup(storage, snapshots[4])
        expect(storage.getItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY)).toBe(before)
    })

    it('rejects a snapshot whose hash does not describe its payload', async () => {
        const storage = new MemoryStorage()
        const forged = { ...rawSnapshotFor(sourceWithScenes(0)), sourceHash: `sha256:${'0'.repeat(64)}` }

        await expect(writeRawCompositionMigrationBackup(storage, forged)).rejects.toThrow(
            'Raw migration backup snapshot source hash/counts do not match its exact payload',
        )
        expect(storage.getItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY)).toBeNull()
    })

    it('migrates over a bloated legacy archive, keeping its oldest preimage and the new one', async () => {
        const storage = new MemoryStorage()
        const legacy = [0, 1, 2, 3, 4, 5, 6].map(version => rawSnapshotFor(sourceWithScenes(version)))
        storage.setItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY, archiveOf(legacy))
        const source = sourceWithScenes(99)

        const result = await runCompositionMigrationTransaction({
            repository: new CompositionRepository(storage),
            storage,
            source,
            now: NOW,
            owner: 'test',
            registryVersion: 1,
            rawBackupStreamThresholdChars: 64,
        })

        expect(result.status).toBe('committed')
        const stored = storedArchive(storage)
        expect(stored.snapshots.map(item => item.sourceHash)).toEqual([
            legacy[0].sourceHash,
            compositionMigrationSourceHash(source),
        ])
        expect(stored.snapshots[1].projection).toBeDefined()
    })
})

describe('interrupted migration lease reclaim', () => {
    function document(): CompositionDocument {
        return structuredClone(typeFixtureDocument) as CompositionDocument
    }

    it('reclaims an unexpired lease and staged document of the named owner', async () => {
        const repository = new CompositionRepository(new MemoryStorage())
        const lock = await repository.acquireMigrationLock({ id: 'lock:crashed', owner: STARTUP_OWNER, now: NOW })
        await repository.writeStagedDocument(lock.id, 'migration:crashed', document(), NOW)

        const untouched = await repository.cleanupInterruptedMigration(NOW)
        expect(untouched.migrationLock?.id).toBe('lock:crashed')
        expect(untouched.staged).toBeDefined()

        const cleaned = await repository.cleanupInterruptedMigration(NOW, { reclaimOwner: STARTUP_OWNER })
        expect(cleaned.migrationLock).toBeUndefined()
        expect(cleaned.staged).toBeUndefined()
        expect(cleaned.authority).toBe('legacy')
        await expect(repository.acquireMigrationLock({ id: 'lock:next', owner: STARTUP_OWNER, now: NOW }))
            .resolves.toMatchObject({ id: 'lock:next' })
    })

    it('leaves another owner\'s unexpired lease in place', async () => {
        const repository = new CompositionRepository(new MemoryStorage())
        await repository.acquireMigrationLock({ id: 'lock:other', owner: 'other-live-process', now: NOW })

        const current = await repository.cleanupInterruptedMigration(NOW, { reclaimOwner: STARTUP_OWNER })

        expect(current.migrationLock?.id).toBe('lock:other')
        await expect(repository.acquireMigrationLock({ id: 'lock:next', owner: STARTUP_OWNER, now: NOW }))
            .rejects.toMatchObject({ code: 'E_MIGRATION_LOCKED' })
    })

    it('reclaims the startup lease only when startup is told it owns the cross-context lock', async () => {
        const storage = new MemoryStorage()
        const source = sourceWithScenes(1)
        await new CompositionRepository(storage)
            .acquireMigrationLock({ id: 'lock:crashed-startup', owner: STARTUP_OWNER, now: NOW })
        const options = { now: NOW, clock: () => NOW, storage, source, materializeSidecars: async () => undefined }

        const blocked = await runStartupCompositionMigration(options)
        expect(blocked.status).toBe('failed')
        expect(blocked.failureCode).toBe('E_MIGRATION_LOCKED')

        const reclaimed = await runStartupCompositionMigration({ ...options, reclaimOwnedLock: true })
        expect(reclaimed.status).toBe('committed')
    })
})

describe('migration crash guard', () => {
    function recordingGuard(blockedHashes: Set<string>): CompositionMigrationCrashGuard & { calls: string[] } {
        const calls: string[] = []
        return {
            calls,
            isBlocked: sourceHash => { calls.push(`check:${sourceHash}`); return blockedHashes.has(sourceHash) },
            begin: sourceHash => { calls.push(`begin:${sourceHash}`) },
            clear: () => { calls.push('clear') },
        }
    }

    it('marks the attempt before the heavy run and clears it after a clean result', async () => {
        const storage = new MemoryStorage()
        const source = sourceWithScenes(1)
        const sourceHash = compositionMigrationSourceHash(source)
        const guard = recordingGuard(new Set())

        const result = await runStartupCompositionMigration({
            now: NOW, clock: () => NOW, storage, source, materializeSidecars: async () => undefined, crashGuard: guard,
        })

        expect(result.status).toBe('committed')
        expect(guard.calls).toEqual([`check:${sourceHash}`, `begin:${sourceHash}`, 'clear'])
    })

    it('skips the heavy run when the previous attempt on the same source never returned', async () => {
        const storage = new MemoryStorage()
        const source = sourceWithScenes(1)
        const sourceHash = compositionMigrationSourceHash(source)
        const guard = recordingGuard(new Set([sourceHash]))
        const write = vi.spyOn(storage, 'setItem')

        const result = await runStartupCompositionMigration({
            now: NOW, clock: () => NOW, storage, source, materializeSidecars: async () => undefined, crashGuard: guard,
        })

        expect(result.status).toBe('failed')
        expect(result.failureCode).toBe(COMPOSITION_MIGRATION_CRASH_GUARD_FAILURE)
        expect(result.sourceHash).toBe(sourceHash)
        expect(guard.calls).toEqual([`check:${sourceHash}`])
        expect(write).not.toHaveBeenCalled()
        expect(storage.getItem(COMPOSITION_MIGRATION_BACKUP_STORAGE_KEY)).toBeNull()
    })

    it('does not consult the guard when the verified fast path applies', async () => {
        const storage = new MemoryStorage()
        const source = sourceWithScenes(1)
        const options = { now: NOW, clock: () => NOW, storage, source, materializeSidecars: async () => undefined }
        await runStartupCompositionMigration(options)
        const guard = recordingGuard(new Set([compositionMigrationSourceHash(source)]))

        const restart = await runStartupCompositionMigration({ ...options, crashGuard: guard })

        expect(restart.status).toBe('already-current')
        expect(guard.calls).toEqual([])
    })

    it('clears the marker when the migration fails with a caught error', async () => {
        const storage = new MemoryStorage()
        const source = sourceWithScenes(1)
        await new CompositionRepository(storage)
            .acquireMigrationLock({ id: 'lock:other', owner: 'other-live-process', now: NOW })
        const guard = recordingGuard(new Set())

        const result = await runStartupCompositionMigration({
            now: NOW, clock: () => NOW, storage, source, materializeSidecars: async () => undefined, crashGuard: guard,
        })

        expect(result.failureCode).toBe('E_MIGRATION_LOCKED')
        expect(guard.calls.at(-1)).toBe('clear')
    })

    it('persists the attempt marker until cleared, per source hash and with an expiry', () => {
        const values = new Map<string, string>()
        let clock = 1_000_000
        const guard = createCompositionMigrationAttemptGuard({
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => { values.set(key, value) },
            removeItem: key => { values.delete(key) },
        }, () => clock)

        expect(guard.isBlocked('sha256:a')).toBe(false)
        guard.begin('sha256:a')
        expect(values.has(COMPOSITION_MIGRATION_ATTEMPT_KEY)).toBe(true)
        // A new renderer after a crash sees the same marker.
        expect(guard.isBlocked('sha256:a')).toBe(true)

        // Changed source data is allowed to try again and drops the stale marker.
        expect(guard.isBlocked('sha256:b')).toBe(false)
        expect(values.has(COMPOSITION_MIGRATION_ATTEMPT_KEY)).toBe(false)

        guard.begin('sha256:a')
        clock += 10 * 60 * 1000
        expect(guard.isBlocked('sha256:a')).toBe(false)

        guard.begin('sha256:a')
        guard.clear()
        expect(guard.isBlocked('sha256:a')).toBe(false)

        values.set(COMPOSITION_MIGRATION_ATTEMPT_KEY, 'not json')
        expect(guard.isBlocked('sha256:a')).toBe(false)
    })
})

describe('origin-wide migration lock', () => {
    it('runs without reclaim when the Web Locks API is unavailable', async () => {
        const run = vi.fn(async (reclaim: boolean) => reclaim)

        expect(await withCompositionMigrationWebLock(run, null)).toBe(false)
        expect(run).toHaveBeenCalledTimes(1)
    })

    it('runs with reclaim inside a granted lock and propagates its failure', async () => {
        const order: string[] = []
        const locks = {
            request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
                order.push('granted')
                const value = await callback()
                order.push('released')
                return value
            },
        } as unknown as LockManager

        expect(await withCompositionMigrationWebLock(async reclaim => { order.push(`run:${reclaim}`); return 7 }, locks))
            .toBe(7)
        expect(order).toEqual(['granted', 'run:true', 'released'])

        const failing = vi.fn(async () => { throw new Error('migration failed') })
        await expect(withCompositionMigrationWebLock(failing, locks)).rejects.toThrow('migration failed')
        expect(failing).toHaveBeenCalledTimes(1)
    })

    it('falls back to the lease TTL when the lock is not granted in time', async () => {
        const locks = {
            request: (_name: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            }),
        } as unknown as LockManager
        const run = vi.fn(async (reclaim: boolean) => reclaim)

        expect(await withCompositionMigrationWebLock(run, locks, 5)).toBe(false)
        expect(run).toHaveBeenCalledTimes(1)
    })
})
