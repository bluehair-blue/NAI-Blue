/**
 * Hydrated Zustand facade for Phase 3 workbench persisted documents (ADR-021 #6 & #10).
 *
 * Dependencies: zustand, domain/workbench/types.ts, lib/indexed-db.ts (zero cross-store imports).
 * Interacts with: startup migration hydration and Phase 5/7/8 workbench views.
 * Why: exposes reactive read/write access to `nai-blue-workbench-state`,
 * `nai-blue-workbench-scenes`, `nai-blue-prompt-presets`, and `nai-blue-folder-migration-map`
 * while committing multi-key updates via single IndexedDB transactions.
 */

import { create } from 'zustand'
import {
    createDefaultWorkbenchState,
    FOLDER_MIGRATION_MAP_SCHEMA_VERSION,
    PROMPT_PRESETS_SCHEMA_VERSION,
    WORKBENCH_SCENES_SCHEMA_VERSION,
    WORKBENCH_STATE_SCHEMA_VERSION,
    type FolderMigrationMap,
    type PromptPresetCollection,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchSceneCollection,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    FOLDER_MIGRATION_MAP_STORE_KEY,
    getIndexedDBItemStrict,
    PROMPT_PRESETS_STORE_KEY,
    WORKBENCH_SCENES_STORE_KEY,
    WORKBENCH_STATE_STORE_KEY,
    writeIndexedDBTransaction,
} from '@/lib/indexed-db'

export interface WorkbenchDataState {
    readonly hydrated: boolean
    readonly hydrationError: string | null
    readonly state: WorkbenchStateDocument
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly presets: readonly PromptPresetRecord[]
    readonly migrationMap: FolderMigrationMap | null
    hydrate(): Promise<void>
    resetInMemory(): void
    replaceAll(next: {
        readonly state?: WorkbenchStateDocument
        readonly scenes?: Readonly<Record<string, SceneWorkbenchRecord>>
        readonly presets?: readonly PromptPresetRecord[]
        readonly migrationMap?: FolderMigrationMap | null
        readonly extraEntries?: readonly { readonly key: string; readonly value: string | null }[]
    }): Promise<void>
    setStateDocument(next: WorkbenchStateDocument): Promise<void>
    setSceneRecord(record: SceneWorkbenchRecord): Promise<void>
    setPresets(presets: readonly PromptPresetRecord[]): Promise<void>
    /**
     * Serializes read-compute-write inside the single IDB write queue and updates memory
     * immediately before persisting (rolling back on write failure) so rapid typing + Ctrl+Enter
     * never reads a stale snapshot and concurrent updates never clobber each other.
     */
    updateAtomic<TResult = void>(
        updater: (current: {
            readonly state: WorkbenchStateDocument
            readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
            readonly presets: readonly PromptPresetRecord[]
            readonly migrationMap: FolderMigrationMap | null
        }) => {
            readonly state?: WorkbenchStateDocument
            readonly scenes?: Readonly<Record<string, SceneWorkbenchRecord>>
            readonly presets?: readonly PromptPresetRecord[]
            readonly migrationMap?: FolderMigrationMap | null
            readonly extraEntries?: readonly { readonly key: string; readonly value: string | null }[]
            readonly result?: TResult
        } | null,
    ): Promise<TResult | undefined>
}

function parseStrictSchema<T extends { readonly schemaVersion: number }>(
    raw: string | null,
    expectedVersion: number,
    keyLabel: string,
): T | null {
    if (raw === null) return null
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        throw new Error(`Workbench persistence corrupt JSON in ${keyLabel}`)
    }
    if (!parsed || typeof parsed !== 'object' || (parsed as { schemaVersion?: unknown }).schemaVersion !== expectedVersion) {
        throw new Error(`Unsupported workbench schema version in ${keyLabel}`)
    }
    return parsed as T
}

let workbenchWriteChain: Promise<void> = Promise.resolve()

function enqueueWorkbenchWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = workbenchWriteChain.then(task, task)
    workbenchWriteChain = run.then(() => undefined, () => undefined)
    return run
}

export const useWorkbenchDataStore = create<WorkbenchDataState>()((set, get) => ({
    hydrated: false,
    hydrationError: null,
    state: createDefaultWorkbenchState(),
    scenes: {},
    presets: [],
    migrationMap: null,

    async hydrate() {
        try {
            const [rawState, rawScenes, rawPresets, rawMap] = await Promise.all([
                getIndexedDBItemStrict(WORKBENCH_STATE_STORE_KEY),
                getIndexedDBItemStrict(WORKBENCH_SCENES_STORE_KEY),
                getIndexedDBItemStrict(PROMPT_PRESETS_STORE_KEY),
                getIndexedDBItemStrict(FOLDER_MIGRATION_MAP_STORE_KEY),
            ])

            const parsedState = parseStrictSchema<WorkbenchStateDocument>(rawState, WORKBENCH_STATE_SCHEMA_VERSION, WORKBENCH_STATE_STORE_KEY)
            const parsedScenes = parseStrictSchema<WorkbenchSceneCollection>(rawScenes, WORKBENCH_SCENES_SCHEMA_VERSION, WORKBENCH_SCENES_STORE_KEY)
            const parsedPresets = parseStrictSchema<PromptPresetCollection>(rawPresets, PROMPT_PRESETS_SCHEMA_VERSION, PROMPT_PRESETS_STORE_KEY)
            const parsedMap = parseStrictSchema<FolderMigrationMap>(rawMap, FOLDER_MIGRATION_MAP_SCHEMA_VERSION, FOLDER_MIGRATION_MAP_STORE_KEY)

            set({
                hydrated: true,
                hydrationError: null,
                state: parsedState ?? createDefaultWorkbenchState(),
                scenes: parsedScenes?.records ?? {},
                presets: parsedPresets?.presets ?? [],
                migrationMap: parsedMap,
            })
        } catch (error) {
            // Fail closed: keep hydrated=false so subsequent writes cannot clobber unreadable persisted data.
            const message = error instanceof Error ? error.message : String(error)
            set({ hydrated: false, hydrationError: message })
            throw error
        }
    },

    resetInMemory() {
        set({
            hydrated: false,
            hydrationError: null,
            state: createDefaultWorkbenchState(),
            scenes: {},
            presets: [],
            migrationMap: null,
        })
    },

    async replaceAll(next) {
        return enqueueWorkbenchWrite(async () => {
            const current = get()
            if (!current.hydrated) {
                throw new Error('WorkbenchDataStore is not hydrated; refusing write to prevent overwriting persisted data.')
            }
            const state = next.state ?? current.state
            const scenes = next.scenes ?? current.scenes
            const presets = next.presets ?? current.presets
            const migrationMap = next.migrationMap !== undefined ? next.migrationMap : current.migrationMap

            const entries: Array<{ readonly key: string; readonly value: string | null }> = []
            if (next.state !== undefined) {
                entries.push({ key: WORKBENCH_STATE_STORE_KEY, value: JSON.stringify(state) })
            }
            if (next.scenes !== undefined) {
                const col: WorkbenchSceneCollection = { schemaVersion: WORKBENCH_SCENES_SCHEMA_VERSION, records: scenes }
                entries.push({ key: WORKBENCH_SCENES_STORE_KEY, value: JSON.stringify(col) })
            }
            if (next.presets !== undefined) {
                const col: PromptPresetCollection = { schemaVersion: PROMPT_PRESETS_SCHEMA_VERSION, presets }
                entries.push({ key: PROMPT_PRESETS_STORE_KEY, value: JSON.stringify(col) })
            }
            if (next.migrationMap !== undefined) {
                entries.push({
                    key: FOLDER_MIGRATION_MAP_STORE_KEY,
                    value: migrationMap ? JSON.stringify(migrationMap) : null,
                })
            }
            if (next.extraEntries?.length) {
                entries.push(...next.extraEntries)
            }

            await writeIndexedDBTransaction(entries)
            set({ state, scenes, presets, migrationMap })
        })
    },

    async setStateDocument(next) {
        await get().replaceAll({ state: next })
    },

    async setSceneRecord(record) {
        await enqueueWorkbenchWrite(async () => {
            const current = get()
            if (!current.hydrated) {
                throw new Error('WorkbenchDataStore is not hydrated; refusing write.')
            }
            const nextScenes = { ...current.scenes, [record.sceneId]: record }
            const col: WorkbenchSceneCollection = { schemaVersion: WORKBENCH_SCENES_SCHEMA_VERSION, records: nextScenes }
            await writeIndexedDBTransaction([{ key: WORKBENCH_SCENES_STORE_KEY, value: JSON.stringify(col) }])
            set({ scenes: nextScenes })
        })
    },

    async setPresets(presets) {
        await get().replaceAll({ presets })
    },

    async updateAtomic(updater) {
        const current = get()
        if (!current.hydrated) {
            throw new Error('WorkbenchDataStore is not hydrated; refusing write to prevent overwriting persisted data.')
        }
        const patch = updater({
            state: current.state,
            scenes: current.scenes,
            presets: current.presets,
            migrationMap: current.migrationMap,
        })
        if (patch === null) return undefined

        const nextState = patch.state ?? current.state
        const nextScenes = patch.scenes ?? current.scenes
        const nextPresets = patch.presets ?? current.presets
        const nextMap = patch.migrationMap !== undefined ? patch.migrationMap : current.migrationMap

        // Update in-memory state synchronously BEFORE scheduling IndexedDB persistence so controlled
        // textareas, caret positions, Korean IME, and immediate Ctrl+Enter never observe stale state.
        set({ state: nextState, scenes: nextScenes, presets: nextPresets, migrationMap: nextMap })

        const writeState = patch.state !== undefined
        const writeScenes = patch.scenes !== undefined
        const writePresets = patch.presets !== undefined
        const writeMap = patch.migrationMap !== undefined
        const extraEntries = patch.extraEntries

        await enqueueWorkbenchWrite(async () => {
            // Read the latest in-memory snapshot at flush time so rapid keystrokes never overwrite newer edits.
            const latest = get()
            const entries: Array<{ readonly key: string; readonly value: string | null }> = []
            if (writeState) {
                entries.push({ key: WORKBENCH_STATE_STORE_KEY, value: JSON.stringify(latest.state) })
            }
            if (writeScenes) {
                const col: WorkbenchSceneCollection = { schemaVersion: WORKBENCH_SCENES_SCHEMA_VERSION, records: latest.scenes }
                entries.push({ key: WORKBENCH_SCENES_STORE_KEY, value: JSON.stringify(col) })
            }
            if (writePresets) {
                const col: PromptPresetCollection = { schemaVersion: PROMPT_PRESETS_SCHEMA_VERSION, presets: latest.presets }
                entries.push({ key: PROMPT_PRESETS_STORE_KEY, value: JSON.stringify(col) })
            }
            if (writeMap) {
                entries.push({
                    key: FOLDER_MIGRATION_MAP_STORE_KEY,
                    value: latest.migrationMap ? JSON.stringify(latest.migrationMap) : null,
                })
            }
            if (extraEntries?.length) {
                entries.push(...extraEntries)
            }
            if (entries.length > 0) {
                await writeIndexedDBTransaction(entries)
            }
        })
        return patch.result
    },
}))
