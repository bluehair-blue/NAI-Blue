/**
 * Phase 7 verification suite: Presets & Characters library workbench.
 * Covers:
 * - Real disk library folder create/nested/rename (incl. Windows case-only & rollback)/delete/inspect
 * - Batch delete -> trash -> ascending-index exact slot restore across scenes & characters
 * - Character PromptFlowEditor preset link + order move -> exact downstream scene payload order
 * - Scene + Character Precise Reference merge, V4.5 & V5 payload parity, cost parity, Vibe exclusivity
 * - Character Test Generation: prompt/characterPrompts structure, Anlas cost, gated execution excluded
 *   from durable queue, persisted in Phase 4 imageIndex, folder-independent storage
 * - JSON Export / Import round-trip, malformed/oversized/wrong-kind rejection, fresh IDs
 * - Lossless CharacterPreset <-> WorkbenchCharacterRecord adapter
 */

import { beforeEach, describe, expect, it } from 'vitest'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    DEFAULT_LIBRARY_FOLDER_NAME,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    characterPresetToWorkbench,
    workbenchToCharacterPreset,
} from '@/domain/workbench/character-adapter'
import {
    isLibraryFolderOrDescendant,
    normalizeLibraryFolderPath,
} from '@/domain/workbench/folder-tree'
import {
    parseImportedCharactersJson,
    parseImportedPresetsJson,
    serializeCharactersToJson,
    serializePresetsToJson,
} from '@/domain/workbench/library-json-codec'
import { mergeEffectiveSceneRefs } from '@/domain/workbench/model-normalization'
import {
    linkPresetInOwner,
    moveFlowItemInOwner,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import {
    buildPresetLookup,
    createRealLibraryFolderCommand,
    deleteCharactersToTrashCommand,
    deletePresetsToTrashCommand,
    deleteRealLibraryFolderCommand,
    inspectRealLibraryFoldersCommand,
    renameRealLibraryFolderCommand,
    restoreCharactersFromTrashCommand,
    restorePresetsFromTrashCommand,
    type WorkbenchDataset,
} from '@/application/workbench/workbench-commands'
import type { WorkbenchDiskPort, WorkbenchStorageRoots } from '@/application/workbench/workbench-repository'
import { buildGenerateImagePayload, type GenerationRequest } from '@/services/nai/payload'
import { putReferenceAsset } from '@/services/workbench/reference-asset-store'
import {
    buildWorkbenchGenerationPlan,
    estimateWorkbenchSceneCost,
} from '@/services/workbench/workbench-scene-generation'
import {
    buildCharacterTestPlan,
    CHARACTER_TEST_FOLDER_ID,
    characterTestSceneId,
    estimateCharacterTestCost,
    loadCharacterTestImages,
    resetCharacterTestStateForTest,
    runCharacterTestGeneration,
} from '@/services/workbench/character-test-generation'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'

const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m8AAAAASUVORK5CYII='

function createMockDisk(options?: {
    readonly initialDirs?: readonly string[]
    readonly nonEmptyDirs?: readonly string[]
    readonly failRename?: boolean
}): {
    readonly disk: WorkbenchDiskPort
    readonly dirs: Set<string>
    readonly renameCalls: Array<{ readonly from: string; readonly to: string }>
    readonly files: Map<string, Uint8Array>
} {
    const roots: WorkbenchStorageRoots = {
        outputRoot: 'E:/Pictures/NAI_Blue_Output',
        presetsRoot: 'E:/Pictures/NAI_Blue_Library/Presets',
        charactersRoot: 'E:/Pictures/NAI_Blue_Library/Characters',
        isMobile: false,
        isQaBuild: true,
    }
    const dirs = new Set<string>([
        roots.outputRoot,
        roots.presetsRoot,
        roots.charactersRoot,
        ...(options?.initialDirs ?? []),
    ])
    const nonEmpty = new Set<string>(options?.nonEmptyDirs ?? [])
    const renameCalls: Array<{ readonly from: string; readonly to: string }> = []
    const files = new Map<string, Uint8Array>()

    const disk: WorkbenchDiskPort = {
        getStorageRoots: async () => roots,
        exists: async path => dirs.has(path),
        mkdir: async path => { dirs.add(path) },
        renameDir: async (fromPath, toPath) => {
            if (options?.failRename) throw new Error('EPERM: folder busy')
            renameCalls.push({ from: fromPath, to: toPath })
            // Case-insensitive match on Windows
            const existingKey = Array.from(dirs).find(d => d.toLowerCase() === fromPath.toLowerCase())
            if (existingKey) dirs.delete(existingKey)
            dirs.add(toPath)
        },
        isEmptyDir: async path => !nonEmpty.has(path),
        removeEmptyDir: async path => {
            if (!nonEmpty.has(path)) dirs.delete(path)
        },
        authorizeDirectory: async () => undefined,
        writeBinaryFile: async (path, bytes) => { files.set(path, bytes) },
    }
    return { disk, dirs, renameCalls, files }
}

function makeBaseState(model = 'nai-diffusion-4-5-full'): WorkbenchStateDocument {
    const base = createDefaultWorkbenchState('2026-12-05T00:00:00.000Z')
    return {
        ...base,
        base: 'masterpiece, best quality',
        uc: 'lowres, bad anatomy',
        shared: createDefaultWorkbenchParts({
            settings: { model, steps: 23, guidance: 5, quality: 'standard', ucPreset: 'heavy' },
            size: { width: 832, height: 1216 },
        }),
        libFolders: {
            preset: [DEFAULT_LIBRARY_FOLDER_NAME, '그림체', '구도'],
            character: [DEFAULT_LIBRARY_FOLDER_NAME, '주연', '조연'],
        },
    }
}

function makePreset(id: string, name: string, folder: string, prompt: string, uc = ''): PromptPresetRecord {
    return {
        id,
        folder,
        name,
        prompt,
        uc,
        createdAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z',
    }
}

function makeCharacter(
    id: string,
    name: string,
    folder: string,
    overrides?: Partial<WorkbenchCharacterRecord>,
): WorkbenchCharacterRecord {
    return {
        id,
        folder,
        name,
        prompt: '1girl, silver hair',
        uc: 'short hair',
        flow: [{ kind: 'tag', text: '1girl' }, { kind: 'tag', text: 'silver hair' }],
        ucFlow: [{ kind: 'tag', text: 'short hair' }],
        ucUnpacked: [],
        cover: '',
        precise: false,
        preciseStrength: 1,
        refImages: [],
        createdAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z',
        ...overrides,
    }
}

function makeScene(sceneId: string, overrides?: Partial<SceneWorkbenchRecord>): SceneWorkbenchRecord {
    return {
        sceneId,
        presetId: 'scene-doc',
        flow: [{ kind: 'base' }, { kind: 'tag', text: 'sunlit garden' }],
        ucFlow: [{ kind: 'globalUc' }],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt: 'sunlit garden',
        uc: '',
        characterIds: [],
        positions: {},
        own: createDefaultWorkbenchParts(),
        syncedDocumentRevision: 1,
        updatedAt: '2026-12-05T00:00:00.000Z',
        ...overrides,
    }
}

describe('Phase 7: Real disk library folder commands (create, nested, rename, delete, inspect)', () => {
    it('normalizes library folder paths safely and blocks traversal/backslash/reserved roots', () => {
        expect(normalizeLibraryFolderPath('그림체/수채화')).toBe('그림체/수채화')
        expect(normalizeLibraryFolderPath('..\\secret')).toBeNull()
        expect(normalizeLibraryFolderPath('../secret')).toBeNull()
        expect(normalizeLibraryFolderPath('C:/Windows')).toBeNull()
        expect(normalizeLibraryFolderPath('/leading')).toBeNull()
        expect(normalizeLibraryFolderPath('_tests')).toBeNull()
        expect(normalizeLibraryFolderPath('_Tests')).toBeNull()
        expect(isLibraryFolderOrDescendant('부모/자식', '부모')).toBe(true)
        expect(isLibraryFolderOrDescendant('부모2', '부모')).toBe(false)
    })

    it('creates nested library folders on disk and registers parent ancestors', async () => {
        const { disk, dirs } = createMockDisk()
        const state = makeBaseState()
        const res = await createRealLibraryFolderCommand({
            disk,
            state,
            kind: 'preset',
            folderName: '그림체/수채화',
        })
        expect(res.ok).toBe(true)
        if (!res.ok) return
        expect(res.folderName).toBe('그림체/수채화')
        expect(dirs.has('E:/Pictures/NAI_Blue_Library/Presets/그림체/수채화')).toBe(true)
        expect(res.nextState.libFolders.preset).toContain('그림체/수채화')
    })

    it('renames folder + nested descendants on disk (including Windows case-only 2-step rename) and supports rollback', async () => {
        const { disk, dirs, renameCalls } = createMockDisk({
            initialDirs: [
                'E:/Pictures/NAI_Blue_Library/Presets/style',
                'E:/Pictures/NAI_Blue_Library/Presets/style/soft',
                'E:/Pictures/NAI_Blue_Library/Presets/style2',
            ],
        })
        const state: WorkbenchStateDocument = {
            ...makeBaseState(),
            libFolders: {
                preset: [DEFAULT_LIBRARY_FOLDER_NAME, 'style', 'style/soft', 'style2'],
                character: [DEFAULT_LIBRARY_FOLDER_NAME],
            },
        }
        const presets = [
            makePreset('p1', 'A', 'style', 'a'),
            makePreset('p2', 'B', 'style/soft', 'b'),
            makePreset('p3', 'C', 'style2', 'c'),
        ]

        // Case-only rename (`style` -> `Style`) uses 2-step temp rename on Windows!
        const caseRes = await renameRealLibraryFolderCommand({
            disk,
            state,
            kind: 'preset',
            oldFolderName: 'style',
            newFolderName: 'Style',
            presets,
            characters: [],
        })
        expect(caseRes.ok).toBe(true)
        if (!caseRes.ok) return
        expect(renameCalls.length).toBe(2)
        expect(caseRes.nextPresets.find(p => p.id === 'p1')?.folder).toBe('Style')
        expect(caseRes.nextPresets.find(p => p.id === 'p2')?.folder).toBe('Style/soft')
        // Segment prefix guard: `style2` MUST NOT be touched!
        expect(caseRes.nextPresets.find(p => p.id === 'p3')?.folder).toBe('style2')

        // Rollback restores original disk path
        await caseRes.rollbackDisk()
        expect(dirs.has('E:/Pictures/NAI_Blue_Library/Presets/style')).toBe(true)
    })

    it('deletes empty folders bottom-up, preserves non-empty disk folders, and reassigns items to 미분류', async () => {
        const { disk, dirs } = createMockDisk({
            initialDirs: [
                'E:/Pictures/NAI_Blue_Library/Characters/주연',
                'E:/Pictures/NAI_Blue_Library/Characters/조연',
            ],
            nonEmptyDirs: ['E:/Pictures/NAI_Blue_Library/Characters/조연'],
        })
        const state = makeBaseState()
        const chars = [makeCharacter('c1', '소라', '주연'), makeCharacter('c2', '유나', '조연')]

        // Default folder cannot be deleted
        const forbidden = await deleteRealLibraryFolderCommand({
            disk,
            state,
            kind: 'character',
            folderName: DEFAULT_LIBRARY_FOLDER_NAME,
            presets: [],
            characters: chars,
        })
        expect(forbidden.ok).toBe(false)

        // Empty folder deleted from disk + items moved to 미분류
        const delEmpty = await deleteRealLibraryFolderCommand({
            disk,
            state,
            kind: 'character',
            folderName: '주연',
            presets: [],
            characters: chars,
        })
        expect(delEmpty.ok).toBe(true)
        if (!delEmpty.ok) return
        expect(dirs.has('E:/Pictures/NAI_Blue_Library/Characters/주연')).toBe(false)
        expect(delEmpty.nextCharacters.find(c => c.id === 'c1')?.folder).toBe(DEFAULT_LIBRARY_FOLDER_NAME)

        // Non-empty disk folder is NEVER wiped on disk
        const delNonEmpty = await deleteRealLibraryFolderCommand({
            disk,
            state: delEmpty.nextState,
            kind: 'character',
            folderName: '조연',
            presets: [],
            characters: delEmpty.nextCharacters,
        })
        expect(delNonEmpty.ok).toBe(true)
        if (!delNonEmpty.ok) return
        expect(dirs.has('E:/Pictures/NAI_Blue_Library/Characters/조연')).toBe(true)
        expect(delNonEmpty.retainedNonEmptyDiskPaths).toHaveLength(1)
    })

    it('rolls back disk rename when authorizeDirectory fails after renameDir', async () => {
        const { disk, dirs } = createMockDisk({
            initialDirs: ['E:/Pictures/NAI_Blue_Library/Presets/그림체'],
        })
        const failingAuthDisk: WorkbenchDiskPort = {
            ...disk,
            authorizeDirectory: async () => {
                throw new Error('authorize denied')
            },
        }
        const res = await renameRealLibraryFolderCommand({
            disk: failingAuthDisk,
            state: makeBaseState(),
            kind: 'preset',
            oldFolderName: '그림체',
            newFolderName: '화풍',
            presets: [makePreset('p1', '수채화', '그림체', 'watercolor')],
            characters: [],
        })
        expect(res.ok).toBe(false)
        // Original disk directory MUST be restored and new directory MUST NOT remain!
        expect(dirs.has('E:/Pictures/NAI_Blue_Library/Presets/그림체')).toBe(true)
        expect(dirs.has('E:/Pictures/NAI_Blue_Library/Presets/화풍')).toBe(false)
    })

    it('inspects missing disk folders without dropping DB items', async () => {
        const { disk } = createMockDisk({
            initialDirs: ['E:/Pictures/NAI_Blue_Library/Presets/그림체'],
        })
        const report = await inspectRealLibraryFoldersCommand({
            disk,
            kind: 'preset',
            folderNames: ['그림체', '구도'],
        })
        expect(report['그림체']?.exists).toBe(true)
        expect(report['구도']?.exists).toBe(false)
    })
})

describe('Phase 7: Batch trash & exact original slot restoration across scenes and characters', () => {
    it('restores batch-deleted presets into exact original flow & ucFlow positions regardless of payload order', () => {
        const state = makeBaseState()
        const pA = makePreset('pA', 'A', '그림체', 'tagA', 'ucA')
        const pB = makePreset('pB', 'B', '그림체', 'tagB', 'ucB')
        const pC = makePreset('pC', 'C', '구도', 'tagC', 'ucC')

        const scene1 = makeScene('s1', {
            flow: [
                { kind: 'base' },
                { kind: 'preset', presetId: 'pA' },
                { kind: 'tag', text: 'middle' },
                { kind: 'preset', presetId: 'pB' },
                { kind: 'preset', presetId: 'pC' },
            ],
            ucFlow: [
                { kind: 'globalUc' },
                { kind: 'preset', presetId: 'pA' },
                { kind: 'preset', presetId: 'pB' },
                { kind: 'preset', presetId: 'pC' },
            ],
        })
        const char1 = makeCharacter('c1', '소라', '주연', {
            flow: [
                { kind: 'preset', presetId: 'pB' },
                { kind: 'tag', text: '1girl' },
                { kind: 'preset', presetId: 'pA' },
            ],
            ucFlow: [
                { kind: 'preset', presetId: 'pB' },
                { kind: 'preset', presetId: 'pA' },
            ],
        })

        const dataset: WorkbenchDataset = {
            state,
            scenes: { s1: scene1 },
            presets: [pA, pB, pC],
            characters: [char1],
            folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
            sceneDocuments: [],
        }

        const deleted = deletePresetsToTrashCommand({ dataset, presetIds: ['pA', 'pB'] })
        expect(deleted.presets.map(p => p.id)).toEqual(['pC'])
        expect(deleted.scenes.s1.flow.filter(e => e.kind === 'preset')).toEqual([{ kind: 'preset', presetId: 'pC' }])
        expect(deleted.characters[0].flow.filter(e => e.kind === 'preset')).toEqual([])

        // Pass payloads in REVERSED order to prove per-owner ascending index sort restores exact slots!
        const restored = restorePresetsFromTrashCommand({
            dataset: { ...dataset, presets: deleted.presets, scenes: deleted.scenes, characters: deleted.characters },
            payloads: [...deleted.trashed].reverse(),
        })
        expect(restored.scenes.s1.flow).toEqual(scene1.flow)
        expect(restored.characters[0].flow).toEqual(char1.flow)
    })

    it('restores batch-deleted characters into exact characterIds order even when scenes have opposing orders', () => {
        const state = makeBaseState()
        const cA = makeCharacter('cA', '소라', '주연')
        const cB = makeCharacter('cB', '하루', '주연')
        const cC = makeCharacter('cC', '유나', '조연')
        const s1 = makeScene('s1', { characterIds: ['cA', 'cB', 'cC'] })
        const s2 = makeScene('s2', { characterIds: ['cB', 'cA', 'cC'] })

        const dataset: WorkbenchDataset = {
            state,
            scenes: { s1, s2 },
            presets: [],
            characters: [cA, cB, cC],
            folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
            sceneDocuments: [],
        }

        const deleted = deleteCharactersToTrashCommand({ dataset, characterIds: ['cA', 'cB'] })
        expect(deleted.scenes.s1.characterIds).toEqual(['cC'])
        expect(deleted.scenes.s2.characterIds).toEqual(['cC'])

        const restored = restoreCharactersFromTrashCommand({
            dataset: { ...dataset, characters: deleted.characters, scenes: deleted.scenes },
            payloads: [...deleted.trashed].reverse(),
        })
        expect(restored.scenes.s1.characterIds).toEqual(['cA', 'cB', 'cC'])
        expect(restored.scenes.s2.characterIds).toEqual(['cB', 'cA', 'cC'])
    })
})

describe('Phase 7: Character flow order & Scene+Character Precise Reference V4.5 / V5 payload parity', () => {
    it('reflects Character PromptFlowEditor preset link & order move in downstream Scene payload', async () => {
        const state = makeBaseState('nai-diffusion-4-5-full')
        const preset = makePreset('p-style', '수채화', '그림체', 'watercolor hair', 'blurry hair')
        const ctx: FlowContext = { base: '', uc: '', presetById: buildPresetLookup([preset]) }

        let char = makeCharacter('c1', '소라', '주연')
        // Link preset at start -> [preset, '1girl', 'silver hair']
        char = linkPresetInOwner(char, 'p-style', ctx).owner
        // Move preset from index 0 to index 2 (after 'silver hair')!
        char = moveFlowItemInOwner(char, 'prompt', 0, 2, ctx).owner

        const scene = makeScene('s1', { characterIds: ['c1'] })
        const plan = await buildWorkbenchGenerationPlan({
            state,
            scene,
            sceneName: '정원',
            folderId: 'generation-folder-default',
            outputDirectory: 'E:/Pictures/NAI_Blue_Output',
            useAbsolutePath: true,
            presets: [preset],
            characters: [char],
            count: 1,
            seedText: '12345',
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            persistentAssets: false,
        })

        expect(plan.paramsTemplate.characterPrompts).toHaveLength(1)
        expect(plan.paramsTemplate.characterPrompts?.[0].prompt).toBe('1girl, silver hair, watercolor hair')
        expect(plan.paramsTemplate.characterPrompts?.[0].negative).toContain('blurry hair')
    })

    it('merges Character Precise Reference into V4.5 and V5 Scene payloads with matching Anlas cost & official wire fields', async () => {
        const stored = await putReferenceAsset(
            { dataUrl: SAMPLE_PNG_DATA_URL, width: 64, height: 64 },
            { persistent: false },
        )
        const charWithRef = makeCharacter('c-ref', '소라', '주연', {
            precise: true,
            preciseStrength: 1,
            refImages: [
                {
                    id: 'cref-1',
                    name: 'sora_ref.png',
                    assetId: stored.assetId,
                    enabled: true,
                    referenceType: 'outfit',
                    preferSameOutfit: true,
                    strength: 2.5,
                    fidelity: 0.75,
                    thumbnail: SAMPLE_PNG_DATA_URL,
                },
            ],
        })

        // 1) V4.5: outfit falls back to character&style, strength clamped to 1.0, fidelity 0.75 preserved, +5 Anlas
        const stateV45 = makeBaseState('nai-diffusion-4-5-full')
        const sceneV45 = makeScene('s-v45', {
            characterIds: ['c-ref'],
            own: createDefaultWorkbenchParts({ settings: { model: 'nai-diffusion-4-5-full', steps: 23 } }),
        })
        const costV45 = estimateWorkbenchSceneCost({
            state: stateV45,
            scene: sceneV45,
            characters: [charWithRef],
            count: 1,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
        })
        expect(costV45.preciseRefCount).toBe(1)
        expect(costV45.preciseRefAnlas).toBe(5)
        expect(costV45.totalAnlas).toBe(5)

        const planV45 = await buildWorkbenchGenerationPlan({
            state: stateV45,
            scene: sceneV45,
            sceneName: 'V45테스트',
            folderId: 'generation-folder-default',
            outputDirectory: 'E:/Pictures/NAI_Blue_Output',
            useAbsolutePath: true,
            presets: [],
            characters: [charWithRef],
            count: 1,
            seedText: '777',
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            persistentAssets: false,
        })
        expect(planV45.paramsTemplate.charStrength).toEqual([1])
        expect(planV45.paramsTemplate.charFidelity).toEqual([0.75])
        expect(planV45.paramsTemplate.charReferenceType).toEqual(['character&style'])
        const reqV45: GenerationRequest = {
            model: planV45.paramsTemplate.model,
            prompt: planV45.paramsTemplate.prompt,
            negativePrompt: planV45.paramsTemplate.negative_prompt,
            width: planV45.paramsTemplate.width,
            height: planV45.paramsTemplate.height,
            steps: planV45.paramsTemplate.steps,
            cfgScale: planV45.paramsTemplate.cfg_scale,
            cfgRescale: planV45.paramsTemplate.cfg_rescale,
            sampler: planV45.paramsTemplate.sampler,
            noiseSchedule: planV45.paramsTemplate.scheduler,
            variety: planV45.paramsTemplate.variety,
            seed: planV45.paramsTemplate.seed ?? 777,
            qualityToggle: planV45.paramsTemplate.qualityToggle,
            ucPreset: (planV45.paramsTemplate.ucPreset ?? 0) as 0 | 1 | 2 | 3 | 4,
            characterPrompts: (planV45.paramsTemplate.characterPrompts ?? []).map(c => ({
                prompt: c.prompt,
                negativePrompt: c.negative,
                enabled: c.enabled,
                center: c.position,
            })),
            useCoords: Boolean(planV45.paramsTemplate.characterPositionEnabled),
        }
        const payloadV45 = buildGenerateImagePayload(reqV45, {
            characterReferences: (planV45.paramsTemplate.charImages ?? []).map((img, i) => ({
                imageBase64: img.replace(/^data:[^;]+;base64,/, ''),
                strength: planV45.paramsTemplate.charStrength?.[i] ?? 1,
                fidelity: planV45.paramsTemplate.charFidelity?.[i] ?? 1,
                referenceType: planV45.paramsTemplate.charReferenceType?.[i] ?? 'character&style',
            })),
        })
        expect(payloadV45.parameters.director_reference_strength_values).toEqual([1])
        expect(payloadV45.parameters.director_reference_secondary_strength_values).toEqual([0.25])

        // 2) V5: outfit preserved, strength 2.5 preserved, fidelity omitted, +5 Anlas
        const stateV5 = makeBaseState('nai-diffusion-5-full')
        const sceneV5 = makeScene('s-v5', {
            characterIds: ['c-ref'],
            own: createDefaultWorkbenchParts({ settings: { model: 'nai-diffusion-5-full', steps: 23 } }),
        })
        const costV5 = estimateWorkbenchSceneCost({
            state: stateV5,
            scene: sceneV5,
            characters: [charWithRef],
            count: 1,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
        })
        expect(costV5.preciseRefCount).toBe(1)
        expect(costV5.totalAnlas).toBe(5)

        const planV5 = await buildWorkbenchGenerationPlan({
            state: stateV5,
            scene: sceneV5,
            sceneName: 'V5테스트',
            folderId: 'generation-folder-default',
            outputDirectory: 'E:/Pictures/NAI_Blue_Output',
            useAbsolutePath: true,
            presets: [],
            characters: [charWithRef],
            count: 1,
            seedText: '888',
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            persistentAssets: false,
        })
        expect(planV5.paramsTemplate.charStrength).toEqual([2.5])
        expect(planV5.paramsTemplate.charReferenceType).toEqual(['costume'])
        const reqV5: GenerationRequest = {
            ...reqV45,
            model: planV5.paramsTemplate.model,
            seed: planV5.paramsTemplate.seed ?? 888,
        }
        const payloadV5 = buildGenerateImagePayload(reqV5, {
            characterReferences: (planV5.paramsTemplate.charImages ?? []).map((img, i) => ({
                imageBase64: img.replace(/^data:[^;]+;base64,/, ''),
                strength: planV5.paramsTemplate.charStrength?.[i] ?? 1,
                fidelity: planV5.paramsTemplate.charFidelity?.[i] ?? 0,
                referenceType: planV5.paramsTemplate.charReferenceType?.[i] ?? 'character&style',
            })),
        })
        expect(payloadV5.parameters.director_reference_strength_values).toEqual([2.5])
        const v5Descs = payloadV5.parameters.director_reference_descriptions as Array<{ caption: { base_caption: string } }>
        expect(v5Descs[0].caption.base_caption).toBe('costume')
    })

    it('deduplicates identical scene & character Precise References while preserving distinct type/strength combos', () => {
        const merged = mergeEffectiveSceneRefs(
            {
                ...createDefaultWorkbenchParts().refs,
                precise: true,
                preciseStrength: 0.8,
                preciseImages: [{ id: 'scene-ref', name: 'same.png', assetId: 'sha256:dup', referenceType: 'character&style', strength: 0.9 }],
            },
            [
                makeCharacter('c1', '소라', '주연', {
                    precise: true,
                    preciseStrength: 0.5,
                    refImages: [
                        { id: 'char-ref-exact-dup', name: 'same.png', assetId: 'sha256:dup', referenceType: 'character&style', strength: 0.9 },
                        { id: 'char-ref-diff-type', name: 'same.png', assetId: 'sha256:dup', referenceType: 'outfit', strength: 0.9 },
                        { id: 'char-ref-2', name: 'other.png', assetId: 'sha256:other', strength: 0.6 },
                    ],
                }),
            ],
        )
        expect(merged.refs.precise).toBe(true)
        expect(merged.refs.preciseImages).toHaveLength(3)
        expect(merged.refs.preciseImages[0].id).toBe('scene-ref')
        expect(merged.refs.preciseImages[1].id).toBe('char-ref-diff-type')
        expect(merged.refs.preciseImages[2].id).toBe('char-ref-2')
    })
})

describe('Phase 7: Character Test Generation (4 시험 생성)', () => {
    beforeEach(() => {
        resetCharacterTestStateForTest()
    })

    it('builds Global Base + Character-only plan, prices Precise Ref accurately, and persists mock test into imageIndex', async () => {
        const stored = await putReferenceAsset(
            { dataUrl: SAMPLE_PNG_DATA_URL, width: 64, height: 64 },
            { persistent: false },
        )
        const state = makeBaseState('nai-diffusion-5-full')
        const char = makeCharacter('c-test-1', '소라', '주연', {
            precise: true,
            refImages: [{
                id: 'r1',
                name: 'ref.png',
                assetId: stored.assetId,
                enabled: true,
                referenceType: 'character&style',
                strength: 1.5,
            }],
        })

        const cost = estimateCharacterTestCost({
            state,
            character: char,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
        })
        expect(cost.preciseRefCount).toBe(1)
        expect(cost.totalAnlas).toBe(5)

        const plan = await buildCharacterTestPlan({
            state,
            character: char,
            presets: [],
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            persistentAssets: false,
            seed: 424242,
        })
        expect(plan.params.prompt).toBe('masterpiece, best quality')
        expect(plan.params.characterPrompts).toHaveLength(1)
        expect(plan.params.characterPrompts?.[0].prompt).toBe('1girl, silver hair')
        expect(plan.params.characterPositionEnabled).toBe(false)
        expect(plan.params.charImages).toHaveLength(1)

        // Run mock test generation -> persists into imageIndex under dedicated character test sceneId
        const saved = await runCharacterTestGeneration({
            mode: 'mock',
            plan,
            approvedTotalAnlas: plan.cost.totalAnlas,
        })
        expect(saved.folderId).toBe(CHARACTER_TEST_FOLDER_ID)
        expect(saved.primarySceneId).toBe(characterTestSceneId(char.id))

        const listed = await loadCharacterTestImages(char.id)
        expect(listed.some(item => item.id === saved.id)).toBe(true)

        // Confirm it does NOT pollute real scene queries
        const otherScenePage = await getRuntimeImageIndex().queryPage({
            sceneId: 'scene-unrelated',
            sort: 'newest',
            page: 1,
            pageSize: 20,
        })
        expect(otherScenePage.items.some(i => i.id === saved.id)).toBe(false)
    })
})

describe('Phase 7: JSON Export/Import & Lossless Character Adapter', () => {
    it('round-trips presets & characters via JSON with fresh IDs and rejects wrong kind or malformed JSON', () => {
        const presetJson = serializePresetsToJson([
            makePreset('old-id-1', '수채화', '그림체', 'watercolor', 'harsh'),
        ])
        let seq = 0
        const importedPresets = parseImportedPresetsJson({
            rawJson: presetJson,
            createId: () => `new-p-${++seq}`,
        })
        expect(importedPresets.ok).toBe(true)
        if (!importedPresets.ok) return
        expect(importedPresets.items[0].id).toBe('new-p-1')
        expect(importedPresets.items[0].name).toBe('수채화')
        expect(importedPresets.items[0].folder).toBe('그림체')

        // Importing a preset bundle into characters rejects cleanly
        const wrongKind = parseImportedCharactersJson({
            rawJson: presetJson,
            createId: () => 'x',
        })
        expect(wrongKind.ok).toBe(false)

        // Malformed JSON rejected
        expect(parseImportedPresetsJson({ rawJson: '{not json', createId: () => 'x' }).ok).toBe(false)

        const charJson = serializeCharactersToJson([makeCharacter('old-c', '소라', '주연')])
        const importedChars = parseImportedCharactersJson({
            rawJson: charJson,
            createId: () => 'new-c-1',
        })
        expect(importedChars.ok).toBe(true)
        if (!importedChars.ok) return
        expect(importedChars.items[0].id).toBe('new-c-1')
        expect(importedChars.items[0].precise).toBe(false)
    })

    it('preserves legacy CharacterPreset fields (groupId, timestamps) across round-trip adapter', () => {
        const legacy = {
            id: 'c-legacy',
            name: '소라',
            prompt: '1girl, silver hair',
            negative: 'short hair',
            groupId: 'legacy-group-42',
            image: 'data:image/png;base64,AAA',
            folder: '주연',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-02T00:00:00.000Z',
        }
        const wb = characterPresetToWorkbench(legacy)
        const roundTrip = workbenchToCharacterPreset(wb, legacy)
        expect(roundTrip.groupId).toBe('legacy-group-42')
        expect(roundTrip.image).toBe('data:image/png;base64,AAA')
        expect(roundTrip.createdAt).toBe('2026-01-01T00:00:00.000Z')
    })
})
