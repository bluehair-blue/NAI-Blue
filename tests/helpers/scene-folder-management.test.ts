import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
    getScenePresetPathSegments,
    resolveSceneGeneration,
    resolveScenePrompts,
    useSceneStore,
    type SceneCard,
    type SceneFolderTemplate,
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

const sourceScene: SceneCard = {
    id: 'scene:source',
    name: 'Source metadata',
    scenePrompt: 'legacy additional',
    prompts: {
        base: 'base',
        additional: 'additional',
        character: 'character',
        negative: 'negative',
        characterNegative: 'character negative',
    },
    characterCaptions: [{
        id: 'caption:heroine',
        name: 'Heroine',
        prompt: 'character',
        negative: 'character negative',
        enabled: true,
        position: { x: 0.25, y: 0.75 },
    }, {
        id: 'caption:partner',
        name: 'Partner',
        prompt: 'male partner',
        negative: '',
        enabled: true,
        position: { x: 0.8, y: 0.75 },
    }],
    characterPositionEnabled: true,
    generation: {
        model: 'nai-diffusion-4-5-full',
        steps: 35,
        cfgScale: 6,
        cfgRescale: 0.2,
        sampler: 'k_euler_ancestral',
        scheduler: 'karras',
        smea: false,
        smeaDyn: false,
        variety: true,
        qualityToggle: true,
        ucPreset: 1,
        seed: 123,
        seedLocked: true,
    },
    width: 1024,
    height: 1024,
    metadataMode: 'strip-only',
    queueCount: 4,
    queuedFileNames: ['pending.png'],
    images: [{ id: 'image:1', url: 'source.png', timestamp: 1, isFavorite: true }],
    artifactRefs: [{ artifactId: 'image:1', createdAt: '2026-09-01T00:00:00.000Z', favorite: true }],
    createdAt: 1,
}

/** Older versions saved this next to a folder; nothing writes it any more, but stored ones still apply. */
const defaultTemplate: SceneFolderTemplate = {
    sourceSceneId: sourceScene.id,
    sourceSceneName: sourceScene.name,
    scenePrompt: sourceScene.scenePrompt,
    prompts: resolveScenePrompts(sourceScene),
    characterCaptions: structuredClone(sourceScene.characterCaptions),
    characterPositionEnabled: true,
    generation: resolveSceneGeneration(sourceScene),
    width: 1024,
    height: 1024,
    metadataMode: 'strip-only',
}

const folders: ScenePreset[] = [
    { id: 'folder:source', name: 'Source', parentId: null, scenes: [sourceScene], createdAt: 1 },
    { id: 'folder:parent', name: 'Parent', parentId: null, scenes: [], createdAt: 2 },
    { id: 'folder:target', name: 'Target', parentId: 'folder:parent', scenes: [], createdAt: 3 },
]

beforeEach(() => {
    useSceneStore.setState({
        presets: structuredClone(folders),
        activePresetId: 'folder:source',
        selectedSceneIds: [],
        sceneCompositionResults: {},
    })
})

describe('Scene folder management', () => {
    it('opens clean new Scene state from a persisted folder default', () => {
        useSceneStore.setState(state => ({
            presets: state.presets.map(folder => folder.id === 'folder:target' ? { ...folder, defaultTemplate } : folder),
        }))
        const newId = useSceneStore.getState().addScene('folder:target', 'Created from default')
        const created = useSceneStore.getState().getScene('folder:target', newId)

        expect(created).toMatchObject({
            name: 'Created from default',
            prompts: sourceScene.prompts,
            characterCaptions: sourceScene.characterCaptions,
            characterPositionEnabled: true,
            generation: sourceScene.generation,
            width: 1024,
            height: 1024,
            metadataMode: 'strip-only',
            queueCount: 0,
            images: [],
        })
        expect(created?.id).not.toBe(sourceScene.id)
        expect(created?.prompts).not.toBe(defaultTemplate.prompts)
        expect(created?.characterCaptions).not.toBe(defaultTemplate.characterCaptions)
        expect(created?.characterCaptions?.[0].position).not.toBe(defaultTemplate.characterCaptions?.[0].position)
        expect(created?.generation).not.toBe(defaultTemplate.generation)
    })

    it('resolves nested output paths', () => {
        expect(getScenePresetPathSegments(useSceneStore.getState().presets, 'folder:target'))
            .toEqual(['Parent', 'Target'])
    })
})
