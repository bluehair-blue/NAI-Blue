import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
    resolveSceneCharacterCaptions,
    resolveSceneGeneration,
    resolveScenePrompts,
    useSceneStore,
    type SceneCard,
    type SceneGenerationConfig,
    type ScenePreset,
} from '@/stores/scene-store'

vi.mock('@/lib/indexed-db', () => ({
    indexedDBStorage: {
        getItem: async () => null,
        setItem: async () => undefined,
        removeItem: async () => undefined,
    },
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
    BaseDirectory: { Picture: 1, AppData: 2 },
    exists: async () => false,
    rename: async () => undefined,
}))

vi.mock('@tauri-apps/api/path', () => ({
    appDataDir: async () => 'C:/Synthetic/AppData',
    pictureDir: async () => 'C:/Synthetic/Pictures',
    join: async (...parts: string[]) => parts.join('/'),
}))

const NOW = Date.parse('2026-07-12T00:00:00.000Z')
const PRESET_ID = 'preset:composition-actions'

function scene(
    id: string,
    overrides: Partial<SceneCard> = {},
): SceneCard {
    return {
        id,
        name: `Scene ${id}`,
        scenePrompt: `legacy prompt ${id}`,
        queueCount: 3,
        images: [{
            id: `image:${id}`,
            url: `NAI_Blue_Scene/${id}.png`,
            timestamp: NOW,
            isFavorite: true,
        }],
        width: 768,
        height: 1024,
        excludePinned: true,
        createdAt: NOW,
        ...overrides,
    }
}

function preset(scenes: SceneCard[]): ScenePreset {
    return {
        id: PRESET_ID,
        name: 'Composition actions',
        scenes,
        createdAt: NOW,
    }
}

function setSceneGeneration(generation: Partial<SceneGenerationConfig>): void {
    useSceneStore.setState(state => ({
        presets: state.presets.map(item => ({
            ...item,
            scenes: item.scenes.map(card => card.id === 'scene:a' ? { ...card, generation } : card),
        })),
    }))
}

beforeEach(() => {
    useSceneStore.setState({
        presets: [preset([
            scene('scene:a'),
            scene('scene:b', { queueCount: 2 }),
            scene('scene:c', { queueCount: 1, scenePrompt: 'unselected prompt' }),
        ])],
        activePresetId: PRESET_ID,
        selectedSceneIds: ['scene:a', 'scene:b'],
        lastSelectedSceneId: 'scene:b',
        sceneCompositionMode: 'v2',
        sceneCompositionResults: {
            'scene:a': { mode: 'v2', warnings: [], errors: [] },
            'scene:b': { mode: 'v2', warnings: [], errors: [] },
            'scene:c': { mode: 'v2', warnings: [], errors: [] },
        },
    })
})

describe('Scene store composition actions', () => {
    it('projects an old single scene prompt into the additional slot', () => {
        expect(resolveScenePrompts(scene('scene:legacy', { scenePrompt: 'legacy only' }))).toMatchObject({
            base: '',
            additional: 'legacy only',
            character: '',
            negative: '',
            characterNegative: '',
        })
    })

    it('consumes an unlocked seed and publishes the next seed atomically', () => {
        setSceneGeneration({ seed: 123, seedLocked: false })
        vi.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5)
            .mockReturnValueOnce(0.25)

        expect(useSceneStore.getState().consumeSceneGenerationSeed(PRESET_ID, 'scene:a')).toBe(123)
        expect(resolveSceneGeneration(useSceneStore.getState().getScene(PRESET_ID, 'scene:a')!).seed)
            .toBe(2_147_483_647)
        expect(useSceneStore.getState().consumeSceneGenerationSeed(PRESET_ID, 'scene:a'))
            .toBe(2_147_483_647)
        expect(resolveSceneGeneration(useSceneStore.getState().getScene(PRESET_ID, 'scene:a')!).seed)
            .toBe(1_073_741_823)
    })

    it('materializes a zero seed once when the Scene is locked', () => {
        setSceneGeneration({ seed: 0, seedLocked: true })
        vi.spyOn(Math, 'random').mockReturnValue(0.5)

        expect(useSceneStore.getState().consumeSceneGenerationSeed(PRESET_ID, 'scene:a'))
            .toBe(2_147_483_647)
        expect(resolveSceneGeneration(useSceneStore.getState().getScene(PRESET_ID, 'scene:a')!))
            .toMatchObject({ seed: 2_147_483_647, seedLocked: true })
        expect(useSceneStore.getState().consumeSceneGenerationSeed(PRESET_ID, 'scene:a'))
            .toBe(2_147_483_647)
    })

    it('promotes legacy character slots but keeps an explicit caption array authoritative', () => {
        const legacy = scene('scene:legacy-character', {
            prompts: {
                character: 'legacy heroine',
                characterNegative: 'legacy negative',
            },
        })
        expect(resolveSceneCharacterCaptions(legacy)).toEqual([{
            id: 'scene:scene:legacy-character:character',
            name: 'Scene scene:legacy-character',
            prompt: 'legacy heroine',
            negative: 'legacy negative',
            enabled: true,
            position: { x: 0.5, y: 0.5 },
        }])

        expect(resolveSceneCharacterCaptions({
            ...legacy,
            characterCaptions: [],
        })).toEqual([])

        expect(resolveSceneCharacterCaptions({
            ...legacy,
            characterCaptions: [{
                id: 'caption:explicit',
                name: 'Explicit',
                prompt: 'explicit heroine',
                negative: '',
                enabled: true,
                position: { x: 0.2, y: 0.8 },
            }],
        })).toEqual([expect.objectContaining({
            id: 'caption:explicit',
            prompt: 'explicit heroine',
        })])
    })

    it('keeps same-tick image identities unique', () => {
        vi.spyOn(Date, 'now').mockReturnValue(NOW)
        const store = useSceneStore.getState()
        store.addImageToScene(PRESET_ID, 'scene:a', 'first.png')
        store.addImageToScene(PRESET_ID, 'scene:a', 'second.png')

        const images = useSceneStore.getState().getScene(PRESET_ID, 'scene:a')!.images
        expect(new Set(images.map(image => image.id)).size).toBe(images.length)
    })
})
