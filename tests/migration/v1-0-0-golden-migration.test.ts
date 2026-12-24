import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'

import { migrateSceneDocuments } from '@/application/scene/migrate-scene-documents'
import type { SceneDocument, SceneV1CompatibilityProjection } from '@/application/scene/scene-repository'
import {
    MIGRATION_KEYS,
    runLegacyToWorkbenchMigration,
} from '@/application/workbench/migrate-legacy-to-workbench'
import type {
    WorkbenchDiskPort,
    WorkbenchKeyValueEntry,
    WorkbenchPersistencePort,
    WorkbenchStorageRoots,
} from '@/application/workbench/workbench-repository'
import {
    migrateLegacyStoresToV2,
    type LegacyStoresMigrationInput,
} from '@/domain/composition/migrations/legacy-stores-to-v2'
import {
    CompositionRepository,
    type CompositionRepositoryStorage,
} from '@/domain/composition/repository'
import { safeParseCompositionDocument } from '@/domain/composition/schema'
import { validateCompositionSemantics } from '@/domain/composition/validation'
import { assembleScenePrompts } from '@/domain/workbench/prompt-flow'
import type {
    PromptPresetCollection,
    WorkbenchSceneCollection,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { isLegacyPreWorkbenchBackup } from '@/lib/auto-backup'
import { runStartupCompositionMigration } from '@/lib/composition-migration-startup'

/**
 * Synthetic frozen NAI Blue 1.0.0 legacy storage snapshot (ADR-021 / AGENTS.md 1.0.0 anchor).
 * Exercises the Composition v2 migration and the SceneDocument v2 -> Workbench migration
 * on the same baseline 1.0.0 store shapes (store persist/rehydrate is covered separately).
 */
const V1_0_0_APP_VERSION = '1.0.0' as const
const FIXED_MIGRATION_TIME = '2026-12-24T00:00:00.000Z'

function createV100LegacySnapshot(): {
    readonly appVersion: typeof V1_0_0_APP_VERSION
    readonly scenesProjection: SceneV1CompatibilityProjection
    readonly compositionSerializedStores: Record<string, string>
    readonly workbenchSerializedStores: Record<string, string>
    readonly indexedDbSnapshots: NonNullable<LegacyStoresMigrationInput['indexedDbSnapshots']>
    readonly wildcardContent: Record<string, string[]>
} {
    const scenesProjection: SceneV1CompatibilityProjection = {
        presets: [
            {
                id: 'v100-scene-folder',
                name: '1.0.0 Sunset Studio',
                createdAt: 1_735_689_600_000,
                scenes: [
                    {
                        id: 'v100-scene-1',
                        name: 'Golden Hour Portrait',
                        scenePrompt: '1girl, golden hour lighting, sunset studio',
                        prompts: {
                            base: 'masterpiece, best quality',
                            additional: '1girl, golden hour lighting, sunset studio',
                            character: '',
                            negative: 'lowres, bad anatomy',
                            characterNegative: '',
                        },
                        generation: {
                            model: 'nai-diffusion-4-5-full',
                            steps: 28,
                            cfgScale: 5,
                            cfgRescale: 0,
                            sampler: 'k_euler_ancestral',
                            scheduler: 'karras',
                            variety: false,
                            qualityToggle: true,
                            ucPreset: 0,
                        },
                        width: 832,
                        height: 1216,
                        images: [],
                        createdAt: 1_735_689_601_000,
                    },
                ],
            },
        ],
    }

    const scenesStore = {
        state: {
            activePresetId: 'v100-scene-folder',
            presets: scenesProjection.presets,
        },
        version: 0,
    }

    const scenePrompts = {
        'v100-scene-1': '1girl, golden hour lighting, sunset studio, bokeh',
    }

    const characterPrompts = {
        state: {
            positionEnabled: true,
            characters: [
                {
                    id: 'v100-char-1',
                    name: 'Lapis',
                    prompt: '1girl, blue hair, silver eyes',
                    negative: 'bad hands',
                    enabled: true,
                    position: { x: 0.3, y: 0.5 },
                },
            ],
            presets: [
                {
                    id: 'v100-char-preset-1',
                    name: 'Lapis Base',
                    prompt: '1girl, blue hair, silver eyes, school uniform',
                    negative: 'lowres',
                    image: '',
                    groupId: 'v100-group-1',
                },
            ],
            groups: [
                { id: 'v100-group-1', name: 'Main Cast', collapsed: false, colorIndex: 0 },
            ],
        },
        version: 0,
    }

    const characterPositions = {
        state: {
            positions: { 0: { x: 0.3, y: 0.5 } },
            positionEnabled: true,
        },
        version: 0,
    }

    const paramsPresets = {
        state: {
            activePresetId: 'v100-params-1',
            presets: [
                {
                    id: 'v100-params-1',
                    name: '1.0.0 Default Preset',
                    basePrompt: 'masterpiece, best quality',
                    additionalPrompt: '',
                    detailPrompt: '',
                    negativePrompt: 'lowres, bad anatomy',
                    model: 'nai-diffusion-4-5-full',
                    steps: 28,
                    cfgScale: 5,
                    cfgRescale: 0,
                    sampler: 'k_euler_ancestral',
                    noiseSchedule: 'karras',
                    variety: false,
                    qualityToggle: true,
                    ucPreset: 0,
                    selectedResolution: { width: 832, height: 1216 },
                },
            ],
        },
        version: 0,
    }

    const promptLibrary = {
        state: {
            activeLeftId: 'v100-lib-tab-1',
            tabs: [
                {
                    id: 'v100-lib-tab-1',
                    name: 'Lighting',
                    windows: [
                        {
                            id: 'v100-lib-win-1',
                            title: 'Rim Light',
                            text: 'rim lighting, warm sunlight',
                            excluded: false,
                        },
                    ],
                },
            ],
            presets: [
                {
                    id: 'v100-lib-preset-1',
                    name: 'Rim Light',
                    prompt: 'rim lighting, warm sunlight',
                    negative: '',
                },
            ],
        },
        version: 0,
    }

    const wildcards = {
        state: {
            files: [
                {
                    id: 'v100-wc-1',
                    contentKey: 'v100-wc-1',
                    name: 'palette.txt',
                    folder: 'styles',
                    lineCount: 2,
                },
            ],
            sequentialCounters: { 'styles/palette.txt': 1 },
        },
        version: 0,
    }

    const wildcardContent: Record<string, string[]> = {
        'v100-wc-1': ['cobalt blue', 'warm amber'],
    }

    const compositionSerializedStores: Record<string, string> = {
        'nai-blue-scenes': JSON.stringify(scenesStore),
        'nai-blue-scene-prompts': JSON.stringify(scenePrompts),
        'nai-blue-character-prompts': JSON.stringify(characterPrompts),
        'nai-blue-character-positions': JSON.stringify(characterPositions),
        'nai-blue-presets': JSON.stringify(paramsPresets),
        'nai-blue-prompt-library': JSON.stringify(promptLibrary),
        'nai-blue-wildcards': JSON.stringify(wildcards),
    }

    const workbenchSerializedStores: Record<string, string> = {
        ...compositionSerializedStores,
        'nai-blue-settings': JSON.stringify({
            state: { savePath: 'NAI_Blue_Output', useAbsolutePath: false, language: 'ko' },
            version: 0,
        }),
    }

    return {
        appVersion: V1_0_0_APP_VERSION,
        scenesProjection,
        compositionSerializedStores,
        workbenchSerializedStores,
        indexedDbSnapshots: {
            'nai-blue-scenes': scenesStore,
            'nai-blue-scene-prompts': scenePrompts,
            'nai-blue-character-prompts': characterPrompts,
            'nai-blue-character-positions': characterPositions,
            'nai-blue-presets': paramsPresets,
            'nai-blue-prompt-library': promptLibrary,
            'nai-blue-wildcards': wildcards,
            'nai-blue-wildcard-content': { stores: { contents: wildcardContent } },
        },
        wildcardContent,
    }
}

function createInMemoryCompositionStorage(): CompositionRepositoryStorage {
    const map = new Map<string, string>()
    return {
        getItem: async key => map.get(key) ?? null,
        setItem: async (key, value) => {
            map.set(key, value)
        },
    }
}

function createInMemoryWorkbenchPersistence(initial: Record<string, string>): {
    readonly port: WorkbenchPersistencePort
    readonly map: Map<string, string>
} {
    const map = new Map<string, string>(Object.entries(initial))
    return {
        map,
        port: {
            getItem: async key => map.get(key) ?? null,
            setItem: async (key, value) => { map.set(key, value) },
            removeItem: async key => { map.delete(key) },
            commitTransaction: async (entries: readonly WorkbenchKeyValueEntry[]) => {
                for (const entry of entries) {
                    if (entry.value === null) map.delete(entry.key)
                    else map.set(entry.key, entry.value)
                }
            },
        },
    }
}

function createInMemoryDisk(): WorkbenchDiskPort {
    const roots: WorkbenchStorageRoots = {
        outputRoot: 'E:/QA_AppData/NAI_Blue_Output',
        presetsRoot: 'E:/QA_AppData/NAI_Blue_Library/Presets',
        charactersRoot: 'E:/QA_AppData/NAI_Blue_Library/Characters',
        isMobile: false,
        isQaBuild: true,
    }
    const dirs = new Set<string>()
    return {
        getStorageRoots: async () => roots,
        exists: async path => dirs.has(path),
        mkdir: async path => { dirs.add(path) },
        renameDir: async (fromPath, toPath) => {
            dirs.delete(fromPath)
            dirs.add(toPath)
        },
        isEmptyDir: async () => true,
        removeEmptyDir: async path => { dirs.delete(path) },
        authorizeDirectory: async () => {},
    }
}

describe('NAI Blue 1.0.0 golden migration compatibility anchor', () => {
    it('migrates a frozen 1.0.0 snapshot to schema-valid Composition v2 deterministically and idempotently', async () => {
        const snapshot = createV100LegacySnapshot()
        expect(snapshot.appVersion).toBe('1.0.0')

        const direct = migrateLegacyStoresToV2({
            indexedDbSnapshots: snapshot.indexedDbSnapshots,
        })
        expect(direct.report.fatal).toBe(false)
        expect(direct.document.schemaVersion).toBe(2)
        expect(safeParseCompositionDocument(direct.document).success).toBe(true)
        expect(validateCompositionSemantics(direct.document).filter(i => i.severity === 'error')).toEqual([])

        // Startup transaction commit + idempotent second boot from 1.0.0 snapshot.
        const storage = createInMemoryCompositionStorage()
        const firstRun = await runStartupCompositionMigration({
            now: FIXED_MIGRATION_TIME,
            clock: () => FIXED_MIGRATION_TIME,
            storage,
            materializeSidecars: async () => undefined,
            source: {
                serializedStores: snapshot.compositionSerializedStores,
                wildcardContent: snapshot.wildcardContent,
            },
        })
        expect(firstRun.status, JSON.stringify(firstRun)).toBe('committed')

        const repo = new CompositionRepository(storage)
        const loaded = await repo.read(FIXED_MIGRATION_TIME)
        expect(loaded.authority).toBe('v2')
        expect(loaded.committedDocument?.schemaVersion).toBe(2)

        const secondRun = await runStartupCompositionMigration({
            now: '2026-12-24T00:01:00.000Z',
            clock: () => '2026-12-24T00:01:00.000Z',
            storage,
            materializeSidecars: async () => undefined,
            source: {
                serializedStores: snapshot.compositionSerializedStores,
                wildcardContent: snapshot.wildcardContent,
            },
        })
        expect(secondRun.status).toBe('already-current')
    })

    it('migrates a synthetic 1.0.0 store snapshot through SceneDocument v2 into Workbench documents preserving prompts, settings, and characters', async () => {
        const snapshot = createV100LegacySnapshot()
        const migratedSceneDocs = migrateSceneDocuments(snapshot.scenesProjection, FIXED_MIGRATION_TIME)
        expect(migratedSceneDocs).toHaveLength(1)
        const { port, map } = createInMemoryWorkbenchPersistence({
            ...snapshot.workbenchSerializedStores,
            [MIGRATION_KEYS.sceneDocuments]: JSON.stringify({
                schemaVersion: 1,
                documents: migratedSceneDocs,
            }),
        })
        const disk = createInMemoryDisk()

        const first = await runLegacyToWorkbenchMigration({ storage: port, disk })
        expect(first.status, JSON.stringify(first)).toBe('committed')

        const rawState = map.get(MIGRATION_KEYS.workbenchState)
        const rawScenes = map.get(MIGRATION_KEYS.workbenchScenes)
        const rawPresets = map.get(MIGRATION_KEYS.promptPresets)
        expect(rawState).toBeTruthy()
        expect(rawScenes).toBeTruthy()
        expect(rawPresets).toBeTruthy()

        const stateDoc = JSON.parse(rawState!) as WorkbenchStateDocument
        const scenesDoc = JSON.parse(rawScenes!) as WorkbenchSceneCollection
        const presetsDoc = JSON.parse(rawPresets!) as PromptPresetCollection

        const migratedScene = scenesDoc.records['v100-scene-1']
        expect(migratedScene).toBeDefined()

        const presetById = Object.fromEntries(presetsDoc.presets.map(p => [p.id, p]))
        const assembled = assembleScenePrompts({
            state: stateDoc,
            scene: migratedScene!,
            presetById,
        })
        expect(assembled.prompt).toContain('golden hour lighting')
        expect(assembled.uc).toContain('lowres')
        expect(migratedScene!.own.settings.model).toBe('nai-diffusion-4-5-full')
        expect(migratedScene!.own.settings.steps).toBe(28)
        expect(migratedScene!.own.settings.guidance).toBe(5)
        expect(migratedScene!.own.size.width).toBe(832)
        expect(migratedScene!.own.size.height).toBe(1216)
        expect(presetsDoc.presets.some(p => p.name === 'Rim Light')).toBe(true)

        const rawChars = map.get(MIGRATION_KEYS.characterPrompts)
        expect(rawChars).toBeTruthy()
        expect(rawChars).toContain('Lapis Base')

        // Legacy 1.0.0 keys remain intact for rollback / recovery and re-running is a no-op.
        expect(map.get('nai-blue-scenes')).toBe(snapshot.workbenchSerializedStores['nai-blue-scenes'])
        const second = await runLegacyToWorkbenchMigration({ storage: port, disk })
        expect(second.status).toBe('already-committed')
    })

    it('recognizes a 1.0.0 backup key set as a legacy pre-workbench backup', () => {
        const snapshot = createV100LegacySnapshot()
        expect(isLegacyPreWorkbenchBackup(Object.keys(snapshot.workbenchSerializedStores))).toBe(true)
    })
})
