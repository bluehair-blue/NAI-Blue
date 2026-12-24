import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeCapture = vi.hoisted(() => ({
    adaptedParams: 0,
    requests: [] as unknown[],
    toasts: [] as unknown[],
    writes: [] as unknown[],
}))

vi.mock('@/lib/indexed-db', () => ({
    indexedDBStorage: {
        getItem: async () => null,
        setItem: async () => undefined,
        removeItem: async () => undefined,
    },
}))

vi.mock('@/lib/toast', () => ({
    toast: (value: unknown) => {
        runtimeCapture.toasts.push(value)
    },
}))

vi.mock('@/i18n', () => ({
    default: {
        t: (key: string, fallback?: string) => fallback ?? key,
    },
}))

vi.mock('@/lib/image-utils', () => ({
    loadReferenceImage: async () => null,
    saveEncodedVibe: async () => 'synthetic-vibe.bin',
    loadEncodedVibe: async () => null,
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
    BaseDirectory: { Picture: 1, AppData: 2 },
    exists: async () => false,
    writeFile: async (location: string) => {
        runtimeCapture.writes.push(location)
    },
}))

vi.mock('@tauri-apps/api/path', () => ({
    appDataDir: async () => 'C:/Synthetic/AppData',
    pictureDir: async () => 'C:/Synthetic/Pictures',
    join: async (...parts: string[]) => parts.join('/').replace(/\/+/g, '/'),
}))

vi.mock('@tauri-apps/api/core', () => ({
    invoke: async () => ({ success: false }),
    isTauri: () => false,
}))

vi.mock('@/services/asset-profile-file', () => ({
    ASSET_PROFILE_FILE_PATH: 'synthetic/asset-profile.json',
    loadAssetProfileFile: async () => {
        throw new Error('not used by characterization')
    },
    saveAssetProfileFile: async () => {
        throw new Error('not used by characterization')
    },
    watchAssetProfileFile: () => () => undefined,
}))

vi.mock('@/services/nai/adapter', async importOriginal => {
    const actual = await importOriginal<typeof import('@/services/nai/adapter')>()
    return {
        ...actual,
        adaptGenerationParams: async (...args: Parameters<typeof actual.adaptGenerationParams>) => {
            runtimeCapture.adaptedParams += 1
            return actual.adaptGenerationParams(...args)
        },
    }
})

import { createDefaultGenerationFolder } from '@/domain/generation-folders'
import { useAssetModuleStore } from '@/stores/asset-module-store'
import { useAuthStore } from '@/stores/auth-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useCharacterStore } from '@/stores/character-store'
import { useFragmentStore } from '@/stores/fragment-store'
import { useGenerationStore } from '@/stores/generation-store'
import { startPresetSync, usePresetStore } from '@/stores/preset-store'
import { useSettingsStore } from '@/stores/settings-store'

const stores = {
    useAuthStore,
    useCharacterStore,
    useFragmentStore,
    useGenerationStore,
}

const FIXED_TIME = Date.parse('2026-07-11T00:00:00.000Z')
const FIXED_SEED = 424242

beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TIME)
    vi.spyOn(Math, 'random').mockReturnValue(0.75)
    vi.stubGlobal('fetch', async (input: unknown) => {
        runtimeCapture.requests.push(input)
        throw new Error('Main preparation must not reach the network')
    })
    runtimeCapture.adaptedParams = 0
    runtimeCapture.requests.length = 0
    runtimeCapture.toasts.length = 0
    runtimeCapture.writes.length = 0

    const defaultFolder = createDefaultGenerationFolder('NAI_Blue_Output', false, new Date(FIXED_TIME).toISOString())
    useSettingsStore.setState({
        autoSave: false,
        useStreaming: false,
        imageFormat: 'png',
        metadataMode: 'embedded',
        savePath: 'NAI_Blue_Output',
        useAbsolutePath: false,
        generationFolders: [defaultFolder],
        activeGenerationFolderId: defaultFolder.id,
    })
    useGenerationStore.setState({
        basePrompt: '',
        additionalPrompt: '',
        detailPrompt: '',
        negativePrompt: '',
        inpaintingPrompt: '',
        model: 'nai-diffusion-4-5-full',
        scheduler: 'karras',
        seed: FIXED_SEED,
        seedLocked: true,
        batchCount: 1,
        sourceImage: null,
        mask: null,
        history: [],
        compositionMode: 'legacy',
        selectedRecipeId: null,
    })
    useCharacterPromptStore.setState({ characters: [], presets: [], groups: [], positionEnabled: false })
    useCharacterStore.setState({ characterImages: [], vibeImages: [], _imagesLoaded: true })
    usePresetStore.setState({ activePresetId: 'default' })
    useFragmentStore.setState({ files: [], sequentialCounters: {} })
    useAssetModuleStore.setState({
        profile: {
            revision: 0,
            updatedBy: 'system',
            updatedAt: new Date(FIXED_TIME).toISOString(),
            settings: {},
            output: {},
            r2: { enabled: false },
            modules: {},
            recipes: [],
        },
    })
})

describe('Main batch preparation characterization', () => {
    it('marks a changed draft as dirty without mutating the saved preset', () => {
        const saved = () => usePresetStore.getState().presets.find(preset => preset.id === 'default')
        const before = saved()
        const stop = startPresetSync()
        try {
            expect(usePresetStore.getState().dirty).toBe(true)
            usePresetStore.setState({ savedSnapshot: usePresetStore.getState().workingCopy, dirty: false })
            useGenerationStore.setState({ basePrompt: 'unsaved draft' })
            expect(usePresetStore.getState()).toMatchObject({ dirty: true, workingCopy: { basePrompt: 'unsaved draft' } })
            expect(saved()).toBe(before)
        } finally {
            stop()
        }
    })

    it('captures an immutable durable enqueue plan without credential, transport, or output side effects', async () => {
        stores.useAuthStore.setState({ token: '', isVerified: false, slot1Enabled: false })
        stores.useGenerationStore.setState({
            basePrompt: 'durable capture prompt',
            negativePrompt: 'durable negative',
            compositionMode: 'v2',
            seed: 7,
            seedLocked: false,
            batchCount: 2,
        })
        const stateBefore = JSON.parse(JSON.stringify(stores.useGenerationStore.getState()))
        const referencesBefore = JSON.parse(JSON.stringify(stores.useCharacterStore.getState()))
        const captured = (await stores.useGenerationStore.getState().prepareMainBatch([101, 202]))
            .map(value => structuredClone(value))

        expect(captured).toHaveLength(2)
        expect(captured.map(value => value.finalPrompt)).toEqual([
            'durable capture prompt',
            'durable capture prompt',
        ])
        expect(captured.every(value => value.params.prompt === value.finalPrompt)).toBe(true)
        expect(captured.map(value => value.params.seed)).toEqual([101, 202])
        expect(JSON.parse(JSON.stringify(stores.useGenerationStore.getState()))).toEqual(stateBefore)
        expect(JSON.parse(JSON.stringify(stores.useCharacterStore.getState()))).toEqual(referencesBefore)
        expect(runtimeCapture.requests).toEqual([])
        expect(runtimeCapture.writes).toEqual([])
        expect(runtimeCapture.toasts).toEqual([])
        expect(stores.useGenerationStore.getState()).toMatchObject({
            isGenerating: false,
            generatingMode: null,
            history: [],
        })
        expect(runtimeCapture.adaptedParams).toBe(0)
    })

    it('plans distinct sequential fragment values and CAS revisions for a durable batch', async () => {
        stores.useAuthStore.setState({ token: '', isVerified: false, slot1Enabled: false })
        stores.useFragmentStore.setState({
            files: [{
                id: 'fragment:durable-sequence',
                name: 'durable-sequence',
                folder: '',
                lineCount: 3,
                createdAt: FIXED_TIME,
                updatedAt: FIXED_TIME,
            }],
            sequentialCounters: {},
            sequenceState: { schemaVersion: 1, revision: 0, counters: {} },
        })
        const loadFragment = vi.spyOn(stores.useFragmentStore.getState(), 'loadFileContent')
            .mockResolvedValue(['first', 'second', 'third'])
        stores.useGenerationStore.setState({
            basePrompt: '<*durable-sequence>',
            compositionMode: 'v2',
            selectedRecipeId: 'main:direct',
            batchCount: 3,
        })
        let captured: import('@/stores/generation-store').PreparedMainGeneration[] = []

        try {
            captured = (await stores.useGenerationStore.getState().prepareMainBatch())
                .map(value => structuredClone(value))
        } finally {
            loadFragment.mockRestore()
        }

        expect(captured.map(value => value.finalPrompt)).toEqual(['first', 'second', 'third'])
        expect(new Set(captured.map(value => value.sequenceCommitProposal?.expectedRevision)).size).toBe(3)
        expect(captured.map(value => value.sequenceCommitProposal?.changes[0])).toEqual([
            expect.objectContaining({ expectedCounter: 0, nextCounter: 1 }),
            expect.objectContaining({ expectedCounter: 1, nextCounter: 2 }),
            expect.objectContaining({ expectedCounter: 2, nextCounter: 3 }),
        ])
        expect(stores.useFragmentStore.getState().getSequenceSnapshot().counters['fragment:durable-sequence']).toBe(0)
        for (const capture of captured) {
            const proposal = capture.sequenceCommitProposal
            const lease = stores.useFragmentStore.getState().reserveSequenceProposal(proposal === null
                ? null
                : {
                    expectedRevision: proposal.expectedRevision,
                    changes: proposal.changes.map(change => ({ ...change })),
                })
            expect(lease?.commit()).toBe(true)
        }
        expect(stores.useFragmentStore.getState().getSequenceSnapshot().counters['fragment:durable-sequence']).toBe(3)
        expect(runtimeCapture.requests).toEqual([])
        stores.useFragmentStore.setState({
            sequentialCounters: {},
            sequenceState: { schemaVersion: 1, revision: 0, counters: {} },
        })
    })

    it.each(['legacy', 'shadow', 'v2'] as const)(
        'keeps %s preparation read-only with an explicit seed',
        async compositionMode => {
            stores.useAuthStore.setState({ token: '', isVerified: false, slot1Enabled: false })
            stores.useGenerationStore.setState({
                basePrompt: 'mode parity prompt',
                compositionMode,
                seed: 9,
                seedLocked: false,
                batchCount: 1,
            })
            const stateBefore = JSON.parse(JSON.stringify(stores.useGenerationStore.getState()))

            const [captured] = await stores.useGenerationStore.getState().prepareMainBatch([303])

            expect(captured.params.seed).toBe(303)
            expect(captured.params.prompt).toContain('mode parity prompt')
            expect(JSON.parse(JSON.stringify(stores.useGenerationStore.getState()))).toEqual(stateBefore)
            expect(runtimeCapture.requests).toEqual([])
            expect(runtimeCapture.writes).toEqual([])
            expect(runtimeCapture.toasts).toEqual([])
        },
    )

    it('materializes every zero seed even when the visible seed is locked', async () => {
        vi.mocked(Math.random)
            .mockReturnValueOnce(0.1)
            .mockReturnValueOnce(0.2)
        stores.useGenerationStore.setState({
            basePrompt: 'zero seed capture',
            compositionMode: 'legacy',
            seed: 0,
            seedLocked: true,
            batchCount: 2,
        })

        const captured = await stores.useGenerationStore.getState().prepareMainBatch()

        expect(captured.map(value => value.params.seed)).toEqual([
            Math.floor(0.1 * 4294967295),
            Math.floor(0.2 * 4294967295),
        ])
        expect(stores.useGenerationStore.getState().seed).toBe(0)
    })
})
