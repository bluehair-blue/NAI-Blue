import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/indexed-db', () => ({
    SCENE_DOCUMENT_STORE_KEY: 'nai-blue-scene-documents',
    FOLDER_DOCUMENT_STORE_KEY: 'nai-blue-generation-folder-documents',
    FOLDER_V1_PREIMAGE_STORE_KEY: 'nai-blue-generation-folder-v1-preimage',
    FOLDER_AUTHORITY_MARKER_STORE_KEY: 'nai-blue-generation-folder-authority',
    compareAndSetIndexedDBItem: async () => false,
    getIndexedDBItemStrict: async () => null,
    indexedDBStorage: {
        getItem: async () => null,
        setItem: async () => undefined,
        removeItem: async () => undefined,
    },
    setIndexedDBItemStrict: async () => undefined,
}))

import { getAgentCommandInputContract } from '@/application/agent/agent-command-input'
import { resolveSceneGeneration } from '@/application/scene/resolve-scenes'
import type { SceneAuthoringRecord, SceneDocument } from '@/application/scene/scene-repository'
import { IndexedDbSceneRepository } from '@/adapters/scene/indexeddb-scene-repository'
import { buildSceneGenerationParams } from '@/lib/scene-generation/build-scene-params'
import { adaptGenerationParams, validateNovelAiGenerationParams } from '@/services/nai/adapter'
import { buildGenerateImagePayload } from '@/services/nai/payload'

function makeScene(generation?: SceneAuthoringRecord['generation']): SceneAuthoringRecord {
    return {
        id: 'scene-transparent-test',
        name: 'Transparent Test',
        scenePrompt: '',
        prompts: { base: '', character: '1girl, solo' },
        ...(generation ? { generation } : {}),
        artifactRefs: [],
        createdAt: 1_700_000_000_000,
    }
}

function createMemoryPersistence() {
    const store = new Map<string, string>()
    return {
        async getItem(key: string) { return store.get(key) ?? null },
        async setItem(key: string, value: string) { store.set(key, value) },
        async compareAndSet(key: string, expected: string | null, next: string) {
            const current = store.get(key) ?? null
            if (current !== expected) return false
            store.set(key, next)
            return true
        },
    }
}

describe('Scene transparentBackground end-to-end wiring', () => {
    it('accepts boolean transparentBackground in scene.patch_many contract and rejects non-boolean values', () => {
        const contract = getAgentCommandInputContract('scene.patch_many')!
        const valid = {
            presetId: 'preset-1',
            expectedRevision: 0,
            changes: [{ sceneId: 'scene-1', generation: { model: 'nai-diffusion-5-full', transparentBackground: true } }],
        }
        expect(contract.validate(valid)).toBe(valid)
        expect(() => contract.validate({
            presetId: 'preset-1',
            expectedRevision: 0,
            changes: [{ sceneId: 'scene-1', generation: { transparentBackground: 1 } }],
        })).toThrow()
    })

    it('defaults transparentBackground to false for legacy scenes and resolves true when authored', () => {
        expect(resolveSceneGeneration(makeScene()).transparentBackground).toBe(false)
        expect(resolveSceneGeneration(makeScene({ model: 'nai-diffusion-5-full' })).transparentBackground).toBe(false)
        expect(resolveSceneGeneration(makeScene({ model: 'nai-diffusion-5-full', transparentBackground: true })).transparentBackground).toBe(true)
    })

    it('persists through IndexedDbSceneRepository, builds Scene params, adapts, and emits V5 straight_alpha payload', async () => {
        const repository = new IndexedDbSceneRepository(createMemoryPersistence())
        const doc: SceneDocument = {
            schemaVersion: 1,
            presetId: 'preset-tb',
            revision: 1,
            updatedAt: '2026-12-22T00:00:00.000Z',
            scenes: [makeScene({
                model: 'nai-diffusion-5-full',
                transparentBackground: true,
                qualityToggle: false,
                ucPreset: 4,
            })],
        }
        const commitResult = await repository.commit(doc, 0)
        expect(commitResult.status).toBe('COMMITTED')

        const reloaded = await repository.getDocument('preset-tb')
        expect(reloaded?.scenes[0]?.generation?.transparentBackground).toBe(true)

        const built = await buildSceneGenerationParams(reloaded!.scenes[0] as any, { seed: 42 })
        expect(built.success).toBe(true)
        if (!built.success) throw new Error('expected success')
        expect(built.params.transparentBackground).toBe(true)

        expect(() => validateNovelAiGenerationParams(built.params)).not.toThrow()
        const adapted = await adaptGenerationParams('test-token', built.params)
        expect(adapted.request.transparentBackground).toBe(true)

        const payload = buildGenerateImagePayload(adapted.request, {
            ...adapted.buildOptions,
            characterReferences: [{
                imageBase64: 'dummy-base64',
                referenceType: 'character',
                strength: 1.0,
                fidelity: 1.0,
            }],
        })
        expect(payload.parameters.tag_hint_transparent_background).toBe(true)
        expect(payload.parameters.straight_alpha).toBe(true)
        expect(payload.input).toContain('transparent background')
        expect(payload.parameters.director_reference_images).toEqual(['dummy-base64'])
    })

    it('omits straight_alpha and keeps transparentBackground false when omitted on legacy scenes', async () => {
        const built = await buildSceneGenerationParams(makeScene({
            model: 'nai-diffusion-5-full',
            qualityToggle: false,
            ucPreset: 4,
        }) as any, { seed: 42 })
        expect(built.success).toBe(true)
        if (!built.success) throw new Error('expected success')
        expect(built.params.transparentBackground).toBe(false)

        const adapted = await adaptGenerationParams('test-token', built.params)
        const payload = buildGenerateImagePayload(adapted.request, adapted.buildOptions)
        expect(payload.parameters.tag_hint_transparent_background).toBe(false)
        expect('straight_alpha' in payload.parameters).toBe(false)
    })
})
