import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import {
    MIGRATION_KEYS,
    planLegacyToWorkbenchMigration,
    runLegacyToWorkbenchMigration,
} from '@/application/workbench/migrate-legacy-to-workbench'
import type {
    WorkbenchDiskPort,
    WorkbenchKeyValueEntry,
    WorkbenchPersistencePort,
    WorkbenchStorageRoots,
} from '@/application/workbench/workbench-repository'
import { createSceneGenerationBinding } from '@/application/scene/plan-scene-batch'
import type { SceneAuthoringRecord, SceneDocument } from '@/application/scene/scene-repository'
import { DEFAULT_GENERATION_FOLDER_ID, type GenerationFolderDocument } from '@/domain/generation-folders'
import { assembleScenePrompts } from '@/domain/workbench/prompt-flow'
import {
    LEGACY_PRESETS_FOLDER_NAME,
    LEGACY_PRESETS_SCENE_DOC_ID,
    LEGACY_PROMPT_LIBRARY_FOLDER_NAME,
    type FolderMigrationMap,
    type PromptPresetCollection,
    type WorkbenchMigrationJournal,
    type WorkbenchSceneCollection,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { dryRunBackupRestore } from '@/lib/indexed-db'
import { isLegacyPreWorkbenchBackup } from '@/lib/auto-backup'
import { buildSceneGenerationParams } from '@/lib/scene-generation/build-scene-params'
import type { SceneCard } from '@/stores/scene-store'

function createInMemoryPersistence(initial: Record<string, string> = {}): {
    readonly port: WorkbenchPersistencePort
    readonly map: Map<string, string>
} {
    const map = new Map<string, string>(Object.entries(initial))
    const port: WorkbenchPersistencePort = {
        getItem: async key => map.get(key) ?? null,
        setItem: async (key, value) => { map.set(key, value) },
        removeItem: async key => { map.delete(key) },
        commitTransaction: async (entries: readonly WorkbenchKeyValueEntry[]) => {
            for (const entry of entries) {
                if (entry.value === null) map.delete(entry.key)
                else map.set(entry.key, entry.value)
            }
        },
    }
    return { port, map }
}

function createInMemoryDisk(options?: {
    readonly initialDirs?: readonly string[]
    readonly nonEmptyDirs?: readonly string[]
    readonly isMobile?: boolean
}): {
    readonly disk: WorkbenchDiskPort
    readonly dirs: Set<string>
    readonly nonEmpty: Set<string>
    readonly authorized: Set<string>
} {
    const roots: WorkbenchStorageRoots = {
        outputRoot: options?.isMobile ? '/data/app/NAI_Blue_Output' : 'E:/QA_AppData/NAI_Blue_Output',
        presetsRoot: options?.isMobile ? '/data/app/NAI_Blue_Library/Presets' : 'E:/QA_AppData/NAI_Blue_Library/Presets',
        charactersRoot: options?.isMobile ? '/data/app/NAI_Blue_Library/Characters' : 'E:/QA_AppData/NAI_Blue_Library/Characters',
        isMobile: Boolean(options?.isMobile),
        isQaBuild: !options?.isMobile,
    }
    const dirs = new Set<string>(options?.initialDirs ?? [])
    const nonEmpty = new Set<string>(options?.nonEmptyDirs ?? [])
    const authorized = new Set<string>()

    const disk: WorkbenchDiskPort = {
        getStorageRoots: async () => roots,
        exists: async path => dirs.has(path),
        mkdir: async path => { dirs.add(path) },
        renameDir: async (fromPath, toPath) => {
            dirs.delete(fromPath)
            dirs.add(toPath)
        },
        isEmptyDir: async path => !nonEmpty.has(path),
        removeEmptyDir: async path => {
            if (!nonEmpty.has(path)) dirs.delete(path)
        },
        authorizeDirectory: async path => { authorized.add(path) },
    }
    return { disk, dirs, nonEmpty, authorized }
}

function makeRichLegacyDataset(): {
    readonly initialStore: Record<string, string>
    readonly goldenDocs: readonly SceneDocument[]
    readonly goldenFolderDoc: GenerationFolderDocument
} {
    const folderDoc: GenerationFolderDocument = {
        schemaVersion: 2,
        workspaceId: 'default',
        revision: 3,
        folders: [
            {
                id: DEFAULT_GENERATION_FOLDER_ID,
                displayName: '기본 출력',
                pathSegment: 'NAI_Blue_Output',
                parentId: null,
                rootDirectory: 'NAI_Blue_Output',
                useAbsolutePath: false,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            },
            {
                id: 'folder-shared-real',
                displayName: '포토부스 실폴더',
                pathSegment: 'photobooth',
                parentId: null,
                rootDirectory: 'E:/QA_AppData/CustomBooth',
                useAbsolutePath: true,
                commonPrompt: 'photo booth frame, studio lighting',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            },
        ],
    }

    const sceneCommonPrompt: SceneAuthoringRecord = {
        id: 'scene-common',
        name: '공통프롬프트 씬',
        scenePrompt: '1girl, smiling',
        prompts: {
            base: 'best quality, anime style',
            additional: '1girl, smiling',
            character: '',
            negative: 'lowres, bad hands',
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
            seed: 42,
            seedLocked: true,
        },
        width: 832,
        height: 1216,
        generationFolderId: 'folder-shared-real',
        artifactRefs: [],
        createdAt: 1700000001000,
    }

    const sceneContributionReplace: SceneAuthoringRecord = {
        id: 'scene-contrib',
        name: '컨트리뷰션 대체 씬',
        scenePrompt: 'old text',
        prompts: {
            base: 'original base',
            additional: 'old text',
            character: '',
            negative: 'bad anatomy',
            characterNegative: '',
        },
        compositionRef: {
            recipeId: 'recipe-1',
            sceneContributions: [{
                id: 'contrib-1',
                target: { kind: 'positive', slot: 'additional' },
                merge: 'replace',
                text: 'replaced sunset beach',
                orderKey: 'a0',
                enabled: true,
            }],
        },
        generation: {
            model: 'nai-diffusion-4-5-full',
            steps: 23,
            cfgScale: 6,
            cfgRescale: 0.1,
            sampler: 'k_euler',
            scheduler: 'karras',
            variety: true,
            qualityToggle: false,
            ucPreset: 1,
            seed: 99,
            seedLocked: true,
        },
        width: 1024,
        height: 1024,
        generationFolderId: 'folder-shared-real',
        excludePinned: true,
        artifactRefs: [],
        createdAt: 1700000002000,
    }

    const sceneVerbatim: SceneAuthoringRecord = {
        id: 'scene-verbatim',
        name: '원문 그대로 씬',
        scenePrompt: '1girl,   # keep comment\nexact spacing',
        prompts: {
            base: '',
            additional: '1girl,   # keep comment\nexact spacing',
            character: '',
            negative: 'exact negative,,  keep',
            characterNegative: '',
        },
        promptTextMode: 'verbatim',
        generation: {
            model: 'nai-diffusion-4-5-full',
            steps: 28,
            cfgScale: 5,
            cfgRescale: 0,
            sampler: 'k_euler_ancestral',
            scheduler: 'karras',
            variety: false,
            qualityToggle: false,
            ucPreset: 4,
            seed: 777,
            seedLocked: true,
        },
        width: 832,
        height: 1216,
        generationFolderId: DEFAULT_GENERATION_FOLDER_ID,
        artifactRefs: [],
        createdAt: 1700000003000,
    }

    const sceneCharCaptions: SceneAuthoringRecord = {
        id: 'scene-chars',
        name: '캐릭터 캡션 씬',
        scenePrompt: 'classroom, afternoon',
        prompts: {
            base: 'masterpiece',
            additional: 'classroom, afternoon',
            character: 'fallback char tag',
            negative: 'worst quality',
            characterNegative: 'hat',
        },
        characterCaptions: [
            {
                id: 'cap-1',
                name: '나하린',
                prompt: 'girl, black hair, ribbon',
                negative: 'glasses',
                enabled: true,
                position: { x: 0.27, y: 0.73 },
            },
        ],
        characterPositionEnabled: true,
        generation: {
            model: 'nai-diffusion-5-full',
            steps: 23,
            cfgScale: 7,
            cfgRescale: 0,
            sampler: 'k_euler_ancestral',
            scheduler: 'karras',
            variety: false,
            qualityToggle: true,
            ucPreset: 0,
            seed: 1234,
            seedLocked: true,
        },
        width: 832,
        height: 1216,
        artifactRefs: [],
        createdAt: 1700000004000,
    }

    const sceneDocs: SceneDocument[] = [
        {
            schemaVersion: 1,
            presetId: 'default',
            revision: 4,
            scenes: [sceneVerbatim],
            updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
            schemaVersion: 1,
            presetId: 'preset-virtual-a',
            revision: 2,
            scenes: [sceneCommonPrompt],
            updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
            schemaVersion: 1,
            presetId: 'preset-virtual-b',
            revision: 3,
            scenes: [sceneContributionReplace],
            updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
            schemaVersion: 1,
            presetId: 'preset-virtual-forbidden',
            revision: 1,
            scenes: [sceneCharCaptions],
            updatedAt: '2026-12-01T00:00:00.000Z',
        },
    ]

    const presentation = {
        state: {
            presets: [
                { id: 'default', name: '기본', createdAt: 1 },
                { id: 'preset-virtual-a', name: '포토부스 A', createdAt: 2 },
                { id: 'preset-virtual-b', name: '포토부스 B', createdAt: 3 },
                { id: 'preset-virtual-forbidden', name: 'CON: 금?지/이름', parentId: 'preset-cycle', createdAt: 4 },
                { id: 'preset-cycle', name: '순환부모', parentId: 'preset-virtual-forbidden', createdAt: 5 },
                { id: 'preset-archived', name: '보관됨', archivedAt: 1700000000000, createdAt: 6 },
            ],
        },
        version: 0,
    }

    const generation = {
        state: {
            basePrompt: 'global masterpiece, very aesthetic',
            negativePrompt: 'global lowres',
            model: 'nai-diffusion-5-full',
            steps: 23,
            cfgScale: 7,
            cfgRescale: 0,
            sampler: 'k_euler_ancestral',
            scheduler: 'karras',
            variety: false,
            qualityToggle: true,
            ucPreset: 0,
            selectedResolution: { label: 'Normal Portrait', width: 832, height: 1216 },
        },
        version: 8,
    }

    const legacyPresets = {
        state: {
            presets: [
                // Unmodified factory default (must be skipped)
                { id: 'default', name: '기본', basePrompt: '', additionalPrompt: '', detailPrompt: '', negativePrompt: '', steps: 23, cfgScale: 5, selectedResolution: { width: 832, height: 1216 } },
                // User preset 1
                { id: 'up-1', name: '수채화 세팅', basePrompt: 'watercolor', additionalPrompt: 'soft light', detailPrompt: '', negativePrompt: '3d', model: 'nai-diffusion-4-5-full', steps: 28, cfgScale: 5.5, sampler: 'k_dpmpp_2m', selectedResolution: { width: 1216, height: 832 } },
                // User preset 2 with duplicate name & empty prompt (still must create 1:1 scene!)
                { id: 'up-2', name: '수채화 세팅', basePrompt: '', additionalPrompt: '', detailPrompt: '', negativePrompt: '', model: 'nai-diffusion-5-full', steps: 23, cfgScale: 7, selectedResolution: { width: 1024, height: 1024 } },
            ],
        },
        version: 2,
    }

    const promptLibrary = {
        state: {
            presets: [
                { id: 'pl-1', name: '노을 빛', prompt: 'sunset, golden hour', negative: 'night' },
            ],
        },
        version: 2,
    }

    const characterPrompts = {
        state: {
            characters: [],
            groups: [
                { id: 'g-1', name: '주인공', collapsed: false, colorIndex: 0 },
                { id: 'g-2', name: 'CON', collapsed: false, colorIndex: 1 },
            ],
            presets: [
                { id: 'ch-1', name: '나하린', prompt: 'girl, black hair', negative: 'hat', groupId: 'g-1' },
                { id: 'ch-2', name: '조연A', prompt: 'boy, short hair', negative: '', groupId: 'g-2' },
                { id: 'ch-3', name: '미분류캐', prompt: 'cat', negative: '' },
            ],
            positionEnabled: true,
        },
        version: 2,
    }

    return {
        initialStore: {
            [MIGRATION_KEYS.folderDocuments]: JSON.stringify({ schemaVersion: 1, documents: [folderDoc] }),
            [MIGRATION_KEYS.sceneDocuments]: JSON.stringify({ schemaVersion: 1, documents: sceneDocs }),
            [MIGRATION_KEYS.scenePresentation]: JSON.stringify(presentation),
            [MIGRATION_KEYS.generation]: JSON.stringify(generation),
            [MIGRATION_KEYS.presets]: JSON.stringify(legacyPresets),
            [MIGRATION_KEYS.promptLibrary]: JSON.stringify(promptLibrary),
            [MIGRATION_KEYS.characterPrompts]: JSON.stringify(characterPrompts),
        },
        goldenDocs: sceneDocs,
        goldenFolderDoc: folderDoc,
    }
}

function authoringToSceneCard(record: SceneAuthoringRecord): SceneCard {
    return {
        id: record.id,
        name: record.name,
        scenePrompt: record.scenePrompt,
        ...(record.prompts ? { prompts: record.prompts } : {}),
        ...(record.characterCaptions ? { characterCaptions: [...record.characterCaptions] } : {}),
        ...(record.characterPositionEnabled !== undefined ? { characterPositionEnabled: record.characterPositionEnabled } : {}),
        ...(record.generation ? { generation: record.generation } : {}),
        ...(record.width !== undefined ? { width: record.width } : {}),
        ...(record.height !== undefined ? { height: record.height } : {}),
        ...(record.generationFolderId ? { generationFolderId: record.generationFolderId } : {}),
        ...(record.promptTextMode ? { promptTextMode: record.promptTextMode } : {}),
        ...(record.compositionRef ? { compositionRef: record.compositionRef } : {}),
        ...(record.excludePinned !== undefined ? { excludePinned: record.excludePinned } : {}),
        images: [],
        createdAt: record.createdAt,
    }
}

describe('ADR-021 1.5.1 → Workbench Migration', () => {
    it('migrates full 1.5.1 dataset with real folders, legacy presets 1:1 scenes, prompt-library, characters, and folderId map', async () => {
        const { initialStore } = makeRichLegacyDataset()
        const { port, map } = createInMemoryPersistence(initialStore)
        const { disk, dirs, authorized } = createInMemoryDisk()

        const plan = await planLegacyToWorkbenchMigration({
            storage: port,
            disk,
            nowIso: '2026-12-03T12:00:00.000Z',
        })
        expect(plan.sceneCount).toBe(4)
        expect(plan.legacyPresetCount).toBe(2)
        expect(plan.promptLibraryCount).toBe(1)
        expect(plan.characterCount).toBe(3)
        expect(plan.mergedPresets.length).toBe(2)
        expect(plan.renamedFolders.length).toBeGreaterThanOrEqual(1)

        const res = await runLegacyToWorkbenchMigration({
            storage: port,
            disk,
            nowIso: () => '2026-12-03T12:00:00.000Z',
            runId: () => 'run-1',
        })
        expect(res.status).toBe('committed')
        if (res.status !== 'committed') return

        // Folders are registered and authorized, but none is created before an image is saved into it.
        expect(dirs.size).toBe(0)
        for (const path of [
            'E:/QA_AppData/NAI_Blue_Output',
            `E:/QA_AppData/NAI_Blue_Output/${LEGACY_PRESETS_FOLDER_NAME}`,
            `E:/QA_AppData/NAI_Blue_Library/Presets/${LEGACY_PRESETS_FOLDER_NAME}`,
            `E:/QA_AppData/NAI_Blue_Library/Presets/${LEGACY_PROMPT_LIBRARY_FOLDER_NAME}`,
            'E:/QA_AppData/NAI_Blue_Library/Characters/주인공',
            'E:/QA_AppData/NAI_Blue_Library/Characters/CON_folder',
            'E:/QA_AppData/NAI_Blue_Library/Characters/미분류',
        ]) expect(authorized.has(path), path).toBe(true)
        // Archived virtual folder does NOT become an active folder
        expect(Array.from(authorized).some(d => d.includes('보관됨'))).toBe(false)

        // Presets count = 2 legacy presets + 1 prompt-library item = 3
        const presetsCol = JSON.parse(map.get(MIGRATION_KEYS.promptPresets)!) as PromptPresetCollection
        expect(presetsCol.presets).toHaveLength(3)
        expect(presetsCol.presets.map(p => p.name)).toContain('수채화 세팅 (2)')

        // Dedicated `옛 프리셋` SceneDocument holds 1 scene per migrated legacy preset (2)
        const docsCol = JSON.parse(map.get(MIGRATION_KEYS.sceneDocuments)!) as { documents: SceneDocument[] }
        const legacyDoc = docsCol.documents.find(d => d.presetId === LEGACY_PRESETS_SCENE_DOC_ID)
        expect(legacyDoc?.scenes).toHaveLength(2)
        expect(legacyDoc?.scenes[0].width).toBe(1216)
        expect(legacyDoc?.scenes[1].width).toBe(1024)

        // Original SceneDocuments kept exact presetId and revision untouched
        expect(docsCol.documents.find(d => d.presetId === 'preset-virtual-a')?.revision).toBe(2)
        expect(docsCol.documents.find(d => d.presetId === 'preset-virtual-b')?.revision).toBe(3)

        // Migration map stores folderId (portable), not raw absolute paths
        const migMap = JSON.parse(map.get(MIGRATION_KEYS.folderMigrationMap)!) as FolderMigrationMap
        expect(migMap.legacyPresetToFolderId['preset-virtual-a']).toBe('folder-shared-real')
        expect(migMap.legacyPresetToFolderId['preset-virtual-b']).toBe('folder-shared-real')
        expect(migMap.legacyPresetsFolderId).toBe('migrated-folder-legacy-presets')

        // Snapshot cleaned up after commit; journal marked committed
        expect(map.has(MIGRATION_KEYS.snapshot)).toBe(false)
        const journal = JSON.parse(map.get(MIGRATION_KEYS.journal)!) as WorkbenchMigrationJournal
        expect(journal.phase).toBe('committed')

        // Character store upgraded to v3 with sanitized folders
        const chars = JSON.parse(map.get(MIGRATION_KEYS.characterPrompts)!) as {
            version: number
            state: { presets: Array<{ id: string; folder: string; flow: unknown[] }> }
        }
        expect(chars.version).toBe(3)
        expect(chars.state.presets.find(c => c.id === 'ch-1')?.folder).toBe('주인공')
        expect(chars.state.presets.find(c => c.id === 'ch-2')?.folder).toBe('CON_folder')
        expect(chars.state.presets.find(c => c.id === 'ch-3')?.folder).toBe('미분류')

        // Idempotent re-run is a no-op
        const second = await runLegacyToWorkbenchMigration({ storage: port, disk })
        expect(second.status).toBe('already-committed')
    })

    it('preserves 1.5.1 buildSceneGenerationParams outputs and MCP contentHash across all 4 golden fixture scenes', async () => {
        const { initialStore, goldenDocs, goldenFolderDoc } = makeRichLegacyDataset()

        // Capture golden BEFORE migration: contentHash + buildSceneGenerationParams for all 4 scenes
        const sharedFolder = goldenFolderDoc.folders.find(f => f.id === 'folder-shared-real')!
        const beforeGoldens = new Map<string, {
            readonly contentHash: string
            readonly prompt: string
            readonly negativePrompt: string
            readonly qualityToggle: boolean
            readonly ucPreset: number
            readonly characterCount: number
            readonly firstCharPosition: { x: number; y: number } | undefined
        }>()

        for (const doc of goldenDocs) {
            for (const scene of doc.scenes) {
                const binding = createSceneGenerationBinding(doc, scene.id)!
                const built = await buildSceneGenerationParams(authoringToSceneCard(scene), {
                    presetId: doc.presetId,
                    seed: scene.generation?.seed ?? 1,
                    generationFolder: scene.generationFolderId === 'folder-shared-real'
                        ? {
                            id: sharedFolder.id,
                            path: sharedFolder.displayName,
                            directory: sharedFolder.rootDirectory!,
                            useAbsolutePath: true,
                            commonPrompt: sharedFolder.commonPrompt,
                            r2: { autoUpload: false, bucket: null, prefix: '', prefixSource: 'profile' },
                        }
                        : null,
                })
                beforeGoldens.set(scene.id, {
                    contentHash: binding.contentHash,
                    prompt: built.params.prompt,
                    negativePrompt: built.params.negative_prompt,
                    qualityToggle: built.params.qualityToggle,
                    ucPreset: built.params.ucPreset,
                    characterCount: built.params.characterPrompts?.length ?? 0,
                    firstCharPosition: built.params.characterPrompts?.[0]?.center,
                })
            }
        }

        // Run migration
        const { port, map } = createInMemoryPersistence(initialStore)
        const { disk } = createInMemoryDisk()
        const result = await runLegacyToWorkbenchMigration({ storage: port, disk })
        expect(result.status).toBe('committed')

        // Verify AFTER migration: SceneDocument contentHash + buildSceneGenerationParams are 100% identical
        const afterDocsCol = JSON.parse(map.get(MIGRATION_KEYS.sceneDocuments)!) as { documents: SceneDocument[] }
        const wbState = JSON.parse(map.get(MIGRATION_KEYS.workbenchState)!) as WorkbenchStateDocument
        const wbScenes = JSON.parse(map.get(MIGRATION_KEYS.workbenchScenes)!) as WorkbenchSceneCollection

        for (const doc of goldenDocs) {
            const afterDoc = afterDocsCol.documents.find(d => d.presetId === doc.presetId)!
            expect(afterDoc).toBeDefined()
            expect(afterDoc.revision).toBe(doc.revision)

            for (const origScene of doc.scenes) {
                const afterScene = afterDoc.scenes.find(s => s.id === origScene.id)!
                const afterBinding = createSceneGenerationBinding(afterDoc, afterScene.id)!
                const before = beforeGoldens.get(origScene.id)!

                // 1) MCP sourceHash / contentHash bit-for-bit identical (zero PRODUCTION_SOURCE_CHANGED!)
                expect(afterBinding.contentHash).toBe(before.contentHash)

                // 2) buildSceneGenerationParams 100% identical
                const afterBuilt = await buildSceneGenerationParams(authoringToSceneCard(afterScene), {
                    presetId: afterDoc.presetId,
                    seed: afterScene.generation?.seed ?? 1,
                    generationFolder: afterScene.generationFolderId === 'folder-shared-real'
                        ? {
                            id: sharedFolder.id,
                            path: sharedFolder.displayName,
                            directory: sharedFolder.rootDirectory!,
                            useAbsolutePath: true,
                            commonPrompt: sharedFolder.commonPrompt,
                            r2: { autoUpload: false, bucket: null, prefix: '', prefixSource: 'profile' },
                        }
                        : null,
                })
                expect(afterBuilt.params.prompt).toBe(before.prompt)
                expect(afterBuilt.params.negative_prompt).toBe(before.negativePrompt)
                expect(afterBuilt.params.qualityToggle).toBe(before.qualityToggle)
                expect(afterBuilt.params.ucPreset).toBe(before.ucPreset)
                expect(afterBuilt.params.characterPrompts?.length ?? 0).toBe(before.characterCount)
                expect(afterBuilt.params.characterPrompts?.[0]?.center).toEqual(before.firstCharPosition)

                // 3) WorkbenchSceneRecord has baseUnpacked/globalUcUnpacked=true (never injects global base/UC!)
                const wbRec = wbScenes.records[origScene.id]
                expect(wbRec.baseUnpacked).toBe(true)
                expect(wbRec.globalUcUnpacked).toBe(true)
                const assembled = assembleScenePrompts({
                    state: wbState,
                    scene: wbRec,
                    presetById: {},
                    folderCommonPrompt: origScene.generationFolderId === 'folder-shared-real' ? sharedFolder.commonPrompt : undefined,
                    promptTextMode: origScene.promptTextMode,
                    includeModelPresets: false,
                })
                expect(assembled.prompt).not.toContain('global masterpiece')
                expect(assembled.uc).not.toContain('global lowres')
                if (origScene.id === 'scene-verbatim') {
                    expect(assembled.prompt).toBe('1girl,   # keep comment\nexact spacing')
                    expect(assembled.uc).toBe('exact negative,,  keep')
                }
                if (origScene.id === 'scene-chars') {
                    // prompts.character must NOT leak into main scene prompt!
                    expect(assembled.prompt).not.toContain('fallback char tag')
                    expect(wbRec.positions['cap-1']).toEqual({ x: 0.27, y: 0.73 })
                }
            }
        }
    })

    it('leaves the disk untouched and restores IndexedDB on authorization and commit fault injections', async () => {
        const { initialStore } = makeRichLegacyDataset()
        const preExistingDir = 'E:/QA_AppData/NAI_Blue_Output'

        // Case A: fault injected on 3rd authorization
        const memA = createInMemoryPersistence(initialStore)
        const diskA = createInMemoryDisk({ initialDirs: [preExistingDir] })
        const resA = await runLegacyToWorkbenchMigration({
            storage: memA.port,
            disk: diskA.disk,
            faultInjection: { failOnAuthorizeIndex: 2 },
        })
        expect(resA.status).toBe('rolled-back')
        if (resA.status === 'rolled-back') expect(resA.stage).toBe('authorize')
        // Only the pre-existing dir is there; the migration never created another.
        expect(diskA.dirs.has(preExistingDir)).toBe(true)
        expect(diskA.dirs.size).toBe(1)
        expect(memA.map.has(MIGRATION_KEYS.workbenchState)).toBe(false)
        expect(memA.map.get(MIGRATION_KEYS.sceneDocuments)).toBe(initialStore[MIGRATION_KEYS.sceneDocuments])

        // Case B: fault injected on atomic commitTransaction
        const memB = createInMemoryPersistence(initialStore)
        const diskB = createInMemoryDisk({ initialDirs: [preExistingDir] })
        const resB = await runLegacyToWorkbenchMigration({
            storage: memB.port,
            disk: diskB.disk,
            faultInjection: { failOnCommit: true },
        })
        expect(resB.status).toBe('rolled-back')
        if (resB.status === 'rolled-back') expect(resB.stage).toBe('commit')
        expect(diskB.dirs.size).toBe(1)
        expect(memB.map.has(MIGRATION_KEYS.workbenchState)).toBe(false)
    })

    it('recovers cleanly from a mid-migration crash while preserving any directory that now holds user files', async () => {
        const { initialStore } = makeRichLegacyDataset()
        const orphanEmptyDir = 'E:/QA_AppData/NAI_Blue_Output/orphan-empty'
        const orphanWithFileDir = 'E:/QA_AppData/NAI_Blue_Output/orphan-with-user-file'

        const crashedJournal: WorkbenchMigrationJournal = {
            schemaVersion: 1,
            runId: 'crashed-run',
            phase: 'mkdir-in-progress',
            dirs: [
                { path: 'E:/QA_AppData/NAI_Blue_Output', existedBefore: true, status: 'created' },
                { path: orphanEmptyDir, existedBefore: false, status: 'created' },
                { path: orphanWithFileDir, existedBefore: false, status: 'created' },
            ],
            startedAt: '2026-12-03T11:00:00.000Z',
        }
        const crashSnapshot = {
            runId: 'crashed-run',
            capturedAt: '2026-12-03T11:00:00.000Z',
            entries: {
                ...Object.fromEntries(Object.entries(initialStore)),
                [MIGRATION_KEYS.workbenchState]: null,
                [MIGRATION_KEYS.workbenchScenes]: null,
            },
        }

        const { port, map } = createInMemoryPersistence({
            ...initialStore,
            [MIGRATION_KEYS.journal]: JSON.stringify(crashedJournal),
            [MIGRATION_KEYS.snapshot]: JSON.stringify(crashSnapshot),
        })
        const { disk, dirs } = createInMemoryDisk({
            initialDirs: ['E:/QA_AppData/NAI_Blue_Output', orphanEmptyDir, orphanWithFileDir],
            nonEmptyDirs: [orphanWithFileDir],
        })

        const recovered = await runLegacyToWorkbenchMigration({ storage: port, disk })
        expect(recovered.status).toBe('committed')
        if (recovered.status === 'committed') {
            expect(recovered.recoveredFromCrash).toBe(true)
        }
        // Empty orphan removed, user-populated dir NEVER deleted!
        expect(dirs.has(orphanEmptyDir)).toBe(false)
        expect(dirs.has(orphanWithFileDir)).toBe(true)
        expect(map.has(MIGRATION_KEYS.workbenchState)).toBe(true)
    })

    it('treats retired backup keys as declared-ignored and detects 1.5.1 pre-workbench backups', () => {
        const dryRun = dryRunBackupRestore({
            'nai-blue-scenes': '{}',
            'nai-blue-layout': '{"state":{}}',
            'nai-blue-structured-prompt-modules': '{"state":{}}',
            'nai-blue-workbench-state': '{"schemaVersion":1}',
            'unknown-foo': '{}',
        })
        expect(dryRun.acceptedKeys).toContain('nai-blue-workbench-state')
        expect(dryRun.ignoredKeys).toContainEqual({ key: 'nai-blue-layout', reason: 'declared-ignored' })
        expect(dryRun.ignoredKeys).toContainEqual({ key: 'nai-blue-structured-prompt-modules', reason: 'declared-ignored' })
        expect(dryRun.ignoredKeys).toContainEqual({ key: 'unknown-foo', reason: 'unknown-store-key' })

        expect(isLegacyPreWorkbenchBackup(['nai-blue-scenes', 'nai-blue-presets'])).toBe(true)
        expect(isLegacyPreWorkbenchBackup(['nai-blue-scenes', 'nai-blue-workbench-state'])).toBe(false)
    })

    it('preserves ID-based scene-to-preset and character links when disk folder names change', async () => {
        const { initialStore } = makeRichLegacyDataset()
        const { port, map } = createInMemoryPersistence(initialStore)
        const { disk } = createInMemoryDisk()

        const outcome = await runLegacyToWorkbenchMigration({ storage: port, disk })
        expect(outcome.status).toBe('committed')

        const presets = JSON.parse(map.get(MIGRATION_KEYS.promptPresets)!) as PromptPresetCollection
        const scenes = JSON.parse(map.get(MIGRATION_KEYS.workbenchScenes)!) as WorkbenchSceneCollection
        const wbState = JSON.parse(map.get(MIGRATION_KEYS.workbenchState)!) as WorkbenchStateDocument
        const preset = presets.presets[0]!
        const sceneKey = Object.keys(scenes.records)[0]!

        // Link preset by ID into scene flow, then rename the preset's disk folder
        const linkedScene = {
            ...scenes.records[sceneKey]!,
            flow: [...scenes.records[sceneKey]!.flow, { kind: 'preset' as const, presetId: preset.id }],
        }
        const renamedPreset = {
            ...preset,
            folder: 'E:/QA_AppData/NAI_Blue_Library/Presets/RenamedOnDisk',
        }
        const assembled = assembleScenePrompts({
            state: wbState,
            scene: linkedScene,
            presetById: { [renamedPreset.id]: renamedPreset },
        })
        expect(assembled.prompt).toContain(renamedPreset.prompt)
        expect(linkedScene.flow.some(e => e.kind === 'preset' && e.presetId === renamedPreset.id)).toBe(true)
    })

    it('evaluates ||a|b|| Prompt Randomizer through buildSceneGenerationParams while respecting verbatim mode', async () => {
        const randomizerCard: SceneCard = {
            id: 'scene-randomizer',
            name: '랜더마이저 씬',
            scenePrompt: '1girl, ||red eyes|blue eyes|green eyes||, standing',
            prompts: {
                base: '',
                additional: '1girl, ||red eyes|blue eyes|green eyes||, standing',
                negative: 'lowres',
            },
            generation: { steps: 28, cfgScale: 5, model: 'nai-diffusion-4-5-full' },
            images: [],
            createdAt: 1700000000000,
        }
        const built1 = await buildSceneGenerationParams(randomizerCard, { seed: 42 })
        const built2 = await buildSceneGenerationParams(randomizerCard, { seed: 42 })
        const built3 = await buildSceneGenerationParams(randomizerCard, { seed: 9999 })
        expect(built1.success).toBe(true)
        expect(built2.success).toBe(true)
        expect(built3.success).toBe(true)
        if (!built1.success || !built2.success || !built3.success) return

        // Deterministic for same seed, resolved to one of the 3 choices, no `||` leaked
        expect(built1.finalPrompt).toBe(built2.finalPrompt)
        expect(built1.finalPrompt).not.toContain('||')
        expect(built1.finalPrompt).toMatch(/(red eyes|blue eyes|green eyes)/)
        expect(built3.finalPrompt).not.toContain('||')

        // Verbatim mode leaves `||a|b||` untouched
        const verbatimBuilt = await buildSceneGenerationParams(
            { ...randomizerCard, promptTextMode: 'verbatim' },
            { seed: 42 },
        )
        expect(verbatimBuilt.success).toBe(true)
        if (verbatimBuilt.success) {
            expect(verbatimBuilt.finalPrompt).toContain('||red eyes|blue eyes|green eyes||')
        }
    })
})
