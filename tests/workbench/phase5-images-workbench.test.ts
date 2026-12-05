import { describe, expect, it, beforeEach } from 'vitest'
import {
    clampOfficialResolutionPair,
    MAX_RESOLUTION_PIXELS,
    OFFICIAL_RESOLUTION_PRESETS,
    snapOfficialResolutionDimension,
} from '@/domain/generation/resolutions'
import {
    parseNaiv4VibeJson,
    selectVibeEncodingForModel,
} from '@/domain/workbench/vibe-file'
import {
    normalizeWorkbenchRefsForModel,
    normalizeWorkbenchSettingsForModel,
} from '@/domain/workbench/model-normalization'
import {
    buildHistorySettingsPatch,
    doesHistoryMatchEditor,
    stripWirePromptDecorations,
    stripWireUcPresetPrefix,
} from '@/domain/workbench/history-settings'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    projectWorkbenchToSceneAuthoring,
    syncSceneWorkbenchFromMcpDocument,
} from '@/application/workbench/workbench-commands'
import type { SceneAuthoringRecord, SceneDocument } from '@/application/scene/scene-repository'
import { buildGenerateImagePayload } from '@/services/nai/payload'
import { adaptGenerationParams } from '@/services/nai/adapter'
import {
    buildWorkbenchGenerationPlan,
    estimateWorkbenchSceneCost,
} from '@/services/workbench/workbench-scene-generation'
import {
    clearMemoryReferenceAssetsForTests,
    putReferenceAsset,
    putVibeEncoding,
} from '@/services/workbench/reference-asset-store'

function makeScene(overrides: Partial<SceneWorkbenchRecord> = {}): SceneWorkbenchRecord {
    return {
        sceneId: 'scene-1',
        presetId: 'preset-doc-1',
        flow: [{ kind: 'base' }, { kind: 'tag', text: '1girl, blue sky' }],
        ucFlow: [{ kind: 'globalUc' }, { kind: 'tag', text: 'extra fingers' }],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt: '1girl, blue sky',
        uc: 'extra fingers',
        characterIds: [],
        positions: {},
        own: createDefaultWorkbenchParts(),
        syncedDocumentRevision: 1,
        updatedAt: '2026-12-05T00:00:00.000Z',
        ...overrides,
    }
}

describe('Phase 5: Official resolution presets & silent 3MP 64-step clamp', () => {
    it('matches Phase 0 official web presets (Normal/Large/Wallpaper/Small, no Wallpaper Square)', () => {
        expect(OFFICIAL_RESOLUTION_PRESETS.filter(p => p.group === 'wallpaper')).toHaveLength(2)
        expect(OFFICIAL_RESOLUTION_PRESETS.find(p => p.id === 'normal-portrait')).toMatchObject({ width: 832, height: 1216 })
        expect(OFFICIAL_RESOLUTION_PRESETS.find(p => p.id === 'large-square')).toMatchObject({ width: 1472, height: 1472 })
        expect(OFFICIAL_RESOLUTION_PRESETS.find(p => p.id === 'small-square')).toMatchObject({ width: 640, height: 640 })
    })

    it('rounds non-64 multiples up and silently clamps non-edited axis to <= 3,145,728 px', () => {
        expect(snapOfficialResolutionDimension(32)).toBe(64)
        expect(snapOfficialResolutionDimension(100)).toBe(128)
        expect(snapOfficialResolutionDimension(5000)).toBe(4096)

        const clampedW = clampOfficialResolutionPair(2048, 2048, 'width')
        expect(clampedW.width).toBe(2048)
        expect(clampedW.height).toBe(1536)
        expect(clampedW.width * clampedW.height).toBeLessThanOrEqual(MAX_RESOLUTION_PIXELS)

        const clampedH = clampOfficialResolutionPair(4096, 1024, 'height')
        expect(clampedH.height).toBe(1024)
        expect(clampedH.width).toBe(3072)
        expect(clampedH.width * clampedH.height).toBeLessThanOrEqual(MAX_RESOLUTION_PIXELS)
    })
})

describe('Phase 5: .naiv4vibe parser & model-keyed vibe selection', () => {
    it('extracts model-keyed encodings and selects closest IE for the exact target model', () => {
        const raw = JSON.stringify({
            name: 'Watercolor Pack',
            encodings: {
                'v4-5full': {
                    k1: { encoding: 'ENCODED_V45_07', params: { information_extracted: 0.7 } },
                    k2: { encoding: 'ENCODED_V45_10', params: { information_extracted: 1 } },
                },
                'v4full': {
                    k3: { encoding: 'ENCODED_V4_07', params: { information_extracted: 0.7 } },
                },
            },
        })
        const bundle = parseNaiv4VibeJson(raw)
        expect(bundle).not.toBeNull()
        expect(bundle!.name).toBe('Watercolor Pack')
        expect(selectVibeEncodingForModel(bundle!.encodings, 'nai-diffusion-4-5-full', 0.7)?.encodingBase64)
            .toBe('ENCODED_V45_07')
        expect(selectVibeEncodingForModel(bundle!.encodings, 'nai-diffusion-4-full', 0.7)?.encodingBase64)
            .toBe('ENCODED_V4_07')
        expect(selectVibeEncodingForModel(bundle!.encodings, 'nai-diffusion-5-full', 0.7)).toBeNull()
    })
})

describe('Phase 5: Model capability normalization & V5 Full Medium preservation', () => {
    it('normalizes V5 Full Medium fixed constraints without mutating stored settings', () => {
        const stored = {
            ...createDefaultWorkbenchParts().settings,
            model: 'nai-diffusion-5-full-medium',
            steps: 28,
            sampler: 'k_dpmpp_2m' as const,
            rescale: 0.4,
            ucPreset: 'none' as const,
        }
        const normalized = normalizeWorkbenchSettingsForModel(stored)
        expect(normalized.isMedium).toBe(true)
        expect(normalized.suppressCustomUc).toBe(true)
        expect(normalized.steps).toBe(14)
        expect(normalized.sampler).toBe('k_euler_ancestral')
        expect(normalized.rescale).toBe(0)
        expect(normalized.ucPreset).toBe('heavy')
        // Original stored values untouched
        expect(stored.steps).toBe(28)
        expect(stored.ucPreset).toBe('none')
    })

    it('filters references per model capability table (V5 hides Vibe, V4 hides Precise, V4.5 enforces exclusivity & clamps strength)', () => {
        const refs = {
            ...createDefaultWorkbenchParts().refs,
            precise: true,
            preciseStrength: 3,
            preciseImages: [{
                id: 'p1',
                name: 'outfit.png',
                assetId: 'sha256:p1',
                referenceType: 'outfit',
                strength: 3.5,
                fidelity: 0.8,
                preferSameOutfit: false,
            }],
            vibe: true,
            vibeStrength: 0.6,
            vibeNormalizeStrength: false,
            vibeImages: [{
                id: 'v1',
                name: 'vibe.png',
                assetId: 'sha256:v1',
                strength: 0.55,
                informationExtracted: 0.7,
            }],
        }

        const v5 = normalizeWorkbenchRefsForModel(refs, 'nai-diffusion-5-full')
        expect(v5.precise).toHaveLength(1)
        expect(v5.precise[0].wireCaption).toBe('costume')
        expect(v5.precise[0].strength).toBe(3.5)
        expect(v5.precise[0].fidelity).toBe(0)
        expect(v5.vibe).toHaveLength(0)

        const v45 = normalizeWorkbenchRefsForModel(refs, 'nai-diffusion-4-5-full')
        expect(v45.precise).toHaveLength(1)
        expect(v45.precise[0].referenceType).toBe('character&style')
        expect(v45.precise[0].strength).toBe(1)
        expect(v45.precise[0].fidelity).toBe(0.8)
        expect(v45.vibeBlockedByPrecise).toBe(true)
        expect(v45.vibe).toHaveLength(0)

        const v4 = normalizeWorkbenchRefsForModel(refs, 'nai-diffusion-4-full')
        expect(v4.precise).toHaveLength(0)
        expect(v4.vibeBlockedByPrecise).toBe(false)
        expect(v4.vibe).toHaveLength(1)
        expect(v4.vibeNormalizeStrength).toBe(false)
    })
})

describe('Phase 5: Payload parity for Vibe normalize, V5 Outfit/Furry/Transparent, Character 5x5 coords, i2i Noise', () => {
    beforeEach(() => {
        clearMemoryReferenceAssetsForTests()
    })

    it('serializes normalize_reference_strength_multiple=false and i2i noise through adapter -> payload', async () => {
        const asset = await putReferenceAsset(
            { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', width: 832, height: 1216 },
            { persistent: false },
        )
        const vibeKey = await putVibeEncoding(
            { assetId: asset.assetId, modelId: 'nai-diffusion-4-5-full', informationExtracted: 0.7, encodingBase64: 'PREENCODED_VIBE_DATA' },
            { persistent: false },
        )

        const state: WorkbenchStateDocument = {
            ...createDefaultWorkbenchState(),
            base: 'detailed lighting',
            uc: 'lowres',
            pins: [],
        }
        const char: WorkbenchCharacterRecord = {
            id: 'c1',
            folder: '주연',
            name: '소라',
            prompt: '1girl, silver hair',
            uc: 'short hair',
            flow: [{ kind: 'tag', text: '1girl, silver hair' }],
            ucFlow: [{ kind: 'tag', text: 'short hair' }],
            ucUnpacked: [],
            cover: '',
            precise: false,
            preciseStrength: 1,
            refImages: [],
            createdAt: '',
            updatedAt: '',
        }
        const scene = makeScene({
            characterIds: ['c1'],
            positions: { c1: 'A1' },
            own: createDefaultWorkbenchParts({
                settings: {
                    model: 'nai-diffusion-4-5-full',
                    mode: 'furry',
                    quality: 'standard',
                    ucPreset: 'heavy',
                },
                refs: {
                    vibe: true,
                    vibeNormalizeStrength: false,
                    vibeImages: [{
                        id: 'v1',
                        name: 'vibe.naiv4vibe',
                        assetId: asset.assetId,
                        strength: 0.55,
                        informationExtracted: 0.7,
                        encodedKeys: [vibeKey],
                    }],
                },
            }),
        })

        const plan = await buildWorkbenchGenerationPlan({
            state,
            scene,
            sceneName: '테스트 씬',
            folderId: 'generation-folder-default',
            outputDirectory: 'E:/Mock',
            useAbsolutePath: true,
            presets: [],
            characters: [char],
            count: 1,
            seedText: '12345',
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            persistentAssets: false,
        })

        expect(plan.cost.vibeEncodeAnlas).toBe(0)
        expect(plan.cost.totalAnlas).toBe(0)

        const adapted = await adaptGenerationParams('token', plan.paramsTemplate)
        const payload = buildGenerateImagePayload(adapted.request, adapted.buildOptions)

        expect(payload.input.startsWith('fur dataset, ')).toBe(true)
        expect(payload.parameters.normalize_reference_strength_multiple).toBe(false)
        expect(payload.parameters.reference_image_multiple).toEqual(['PREENCODED_VIBE_DATA'])
        expect(payload.parameters.reference_strength_multiple).toEqual([0.55])
        expect(payload.parameters.use_coords).toBe(true)
        expect(payload.parameters.characterPrompts).toEqual([
            expect.objectContaining({
                prompt: '1girl, silver hair',
                uc: 'short hair',
                center: { x: 0.1, y: 0.1 },
                enabled: true,
            }),
        ])
    })

    it('estimates Vibe encode (+2), 5th+ Vibe surcharge (+2), and Precise Ref (+5) accurately', () => {
        const state: WorkbenchStateDocument = {
            ...createDefaultWorkbenchState(),
            pins: [],
        }
        const sceneVibe = makeScene({
            own: createDefaultWorkbenchParts({
                settings: { model: 'nai-diffusion-4-5-full', steps: 23 },
                refs: {
                    vibe: true,
                    vibeImages: Array.from({ length: 5 }, (_, i) => ({
                        id: `v${i}`,
                        name: `v${i}.png`,
                        assetId: `sha256:v${i}`,
                        informationExtracted: 0.7,
                        strength: 0.6,
                        encodedKeys: [],
                    })),
                },
            }),
        })
        const costVibe = estimateWorkbenchSceneCost({
            state,
            scene: sceneVibe,
            characters: [],
            count: 1,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
        })
        // 5 unencoded vibes => 5*2 = 10 encode + 1 extra over 4 => +2 = 12 Anlas (0 base on Opus)
        expect(costVibe.vibeEncodeAnlas).toBe(10)
        expect(costVibe.vibeExtraAnlas).toBe(2)
        expect(costVibe.totalAnlas).toBe(12)

        const scenePrecise = makeScene({
            own: createDefaultWorkbenchParts({
                settings: { model: 'nai-diffusion-5-full', steps: 23 },
                refs: {
                    precise: true,
                    preciseImages: [{
                        id: 'p1',
                        name: 'p1.png',
                        assetId: 'sha256:p1',
                        referenceType: 'outfit',
                        strength: 2.5,
                    }],
                },
            }),
        })
        const costPrecise = estimateWorkbenchSceneCost({
            state,
            scene: scenePrecise,
            characters: [],
            count: 1,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
        })
        expect(costPrecise.preciseRefAnlas).toBe(5)
        expect(costPrecise.totalAnlas).toBe(5)
    })
})

describe('Phase 5: History settings loader (excludes seed) & wire-decoration stripping', () => {
    it('strips wire quality/furry/transparent tags & UC preset prefix and matches editor accurately', () => {
        const stripped = stripWirePromptDecorations(
            'fur dataset, 1girl, sunlit window, transparent background, very aesthetic, amazing quality, no text',
        )
        expect(stripped).toEqual({
            cleanPrompt: '1girl, sunlit window',
            detectedFurry: true,
            detectedTransparent: true,
            detectedQuality: 'light',
        })

        const cleanUc = stripWireUcPresetPrefix(
            'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, extra fingers',
        )
        expect(cleanUc).toBe('extra fingers')

        const parts = createDefaultWorkbenchParts({
            settings: { model: 'nai-diffusion-5-full', steps: 23, guidance: 7, sampler: 'k_euler_ancestral' },
            size: { width: 832, height: 1216 },
        })
        expect(doesHistoryMatchEditor({
            metadata: {
                model: 'nai-diffusion-5-full',
                width: 832,
                height: 1216,
                steps: 23,
                cfgScale: 7,
                sampler: 'k_euler_ancestral',
                prompt: '1girl, sunlit window, very aesthetic, masterpiece, no text',
                negativePrompt: 'extra fingers',
                seed: 999999,
            },
            effectiveParts: parts,
            assembledPrompt: '1girl, sunlit window',
            assembledUc: 'extra fingers',
        })).toBe(true)

        const patch = buildHistorySettingsPatch({
            metadata: {
                model: 'nai-diffusion-5-curated',
                width: 1024,
                height: 1024,
                steps: 26,
                cfgScale: 6.5,
                seed: 777777,
                prompt: 'fur dataset, forest, very aesthetic, masterpiece, no text',
            },
            currentSettings: parts.settings,
            currentSize: parts.size,
            pins: ['settings'],
        })
        expect(patch.nextSettings.model).toBe('nai-diffusion-5-curated')
        expect(patch.nextSettings.mode).toBe('furry')
        expect(patch.nextSettings.steps).toBe(26)
        expect(patch.nextSize).toEqual({ width: 1024, height: 1024 })
        expect(patch.applySettingsToShared).toBe(true)
        expect(patch.applySizeToShared).toBe(false)
        // Seed is never included in the load patch
        expect('seed' in patch).toBe(false)
    })
})

describe('Phase 5: SceneDocument projection & MCP reverse-sync regression fixes', () => {
    it('writes empty characterCaptions explicitly, ignores orphaned positions, and preserves Medium UC on reverse-sync', () => {
        const state: WorkbenchStateDocument = {
            ...createDefaultWorkbenchState(),
            base: 'masterpiece',
            uc: 'blurry',
            pins: [],
        }
        const scene = makeScene({
            characterIds: [],
            positions: { 'deleted-char-id': 'A1' },
            own: createDefaultWorkbenchParts({
                settings: {
                    model: 'nai-diffusion-5-full-medium',
                    steps: 28,
                    ucPreset: 'none',
                    quality: 'light',
                },
            }),
        })
        const baseRecord: SceneAuthoringRecord = {
            id: 'scene-1',
            name: 'Scene 1',
            scenePrompt: '',
            createdAt: 1,
            characterCaptions: [{ id: 'old', prompt: 'old', negative: '', enabled: true, position: { x: 0.5, y: 0.5 } }],
            characterPositionEnabled: true,
        }

        const projected = projectWorkbenchToSceneAuthoring({
            baseRecord,
            state,
            workbenchScene: scene,
            presets: [],
            characters: [],
        })

        expect(projected.characterCaptions).toEqual([])
        expect(projected.characterPositionEnabled).toBe(false)
        expect(projected.prompts?.negative).toBe('')
        expect(projected.generation?.steps).toBe(14)

        const doc: SceneDocument = {
            schemaVersion: 1,
            presetId: 'preset-doc-1',
            revision: 2,
            scenes: [projected],
            updatedAt: '2026-12-05T00:00:00.000Z',
        }
        const synced = syncSceneWorkbenchFromMcpDocument({
            document: doc,
            scene: projected,
            existing: scene,
            state,
            presets: [],
        })
        // Stored UC, steps=28, and quality='light' are preserved intact across revision bump!
        expect(synced.unpackedPresetChips).toBe(false)
        expect(synced.record.uc).toBe('extra fingers')
        expect(synced.record.own.settings.steps).toBe(28)
        expect(synced.record.own.settings.quality).toBe('light')
    })

    it('respects refs.i2iStrength when i2i item has no per-item strength override and requires loaded prompt for history match', () => {
        const normalized = normalizeWorkbenchRefsForModel({
            ...createDefaultWorkbenchParts().refs,
            i2i: true,
            i2iStrength: 0.42,
            i2iNoise: 0.15,
            i2iImages: [{ id: 'i1', name: 'src.png', assetId: 'sha256:i1', width: 832, height: 1216 }],
        }, 'nai-diffusion-4-5-full')
        expect(normalized.i2i?.strength).toBe(0.42)
        expect(normalized.i2i?.noise).toBe(0.15)

        const parts = createDefaultWorkbenchParts()
        expect(doesHistoryMatchEditor({
            metadata: { model: 'nai-diffusion-4-5-full', width: 832, height: 1216, prompt: null },
            effectiveParts: parts,
            assembledPrompt: '1girl',
            assembledUc: '',
        })).toBe(false)
        expect(doesHistoryMatchEditor({
            metadata: {
                model: 'nai-diffusion-4-5-full',
                width: 832,
                height: 1216,
                steps: 23,
                cfgScale: 5,
                cfgRescale: 0.4,
                prompt: '1girl',
            },
            effectiveParts: parts,
            assembledPrompt: '1girl',
            assembledUc: '',
        })).toBe(false)
    })
})
