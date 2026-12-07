import 'fake-indexeddb/auto'
import { describe, expect, it, beforeEach } from 'vitest'
import { calculateAnlasCost } from '@/lib/anlas-calculator'
import {
    STYLE_LAB_DEFAULT_TEMPLATE,
    STYLE_LAB_LEGACY_DEFAULT_TEMPLATE,
} from '@/lib/style-lab/prompt-format'
import { useStyleLabStore } from '@/stores/style-lab-store'
import { createDefaultSmartToolOptions } from '@/domain/smart-tools/catalog'
import { estimateSmartToolQuote } from '@/services/smart-tools-quote'
import {
    clearMemoryReferenceAssetsForTests,
    getVibeEncoding,
} from '@/services/workbench/reference-asset-store'
import { isVibeItemEncodedFor } from '@/services/workbench/reference-image-service'
import { createZustandSceneResultPresentation } from '@/presentation/scene/zustand-scene-result-presentation'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import {
    createDefaultWorkbenchState,
    type SceneWorkbenchRecord,
} from '@/domain/workbench/types'

describe('Wave 2 Blind QA regression fixes', () => {
    beforeEach(() => {
        clearMemoryReferenceAssetsForTests()
        useWorkbenchDataStore.getState().resetInMemory()
    })

    it('applies strength scaling with 0.25 floor for Enhance MAX Anlas quotes while keeping no-strength baseline', () => {
        const withStrength = calculateAnlasCost({
            width: 832,
            height: 1216,
            steps: 23,
            imageCount: 1,
            model: 'nai-diffusion-5-full',
            isEnhance: true,
            strength: 0.4,
            pricingBasis: 'all-active-opus',
        })
        expect(withStrength).toBe(32)

        const ultraLowStrength = calculateAnlasCost({
            width: 832,
            height: 1216,
            steps: 23,
            imageCount: 1,
            model: 'nai-diffusion-5-full',
            isEnhance: true,
            strength: 0.05,
            pricingBasis: 'all-active-opus',
        })
        const floorStrength = calculateAnlasCost({
            width: 832,
            height: 1216,
            steps: 23,
            imageCount: 1,
            model: 'nai-diffusion-5-full',
            isEnhance: true,
            strength: 0.25,
            pricingBasis: 'all-active-opus',
        })
        expect(ultraLowStrength).toBe(floorStrength)

        const withoutStrength = calculateAnlasCost({
            width: 1024,
            height: 1024,
            steps: 28,
            imageCount: 1,
            model: 'nai-diffusion-4-5-full',
            isEnhance: true,
            pricingBasis: 'paid',
        })
        expect(withoutStrength).toBe(60)
    })

    it('uses clean Style Lab default template while allowing manual template updates', () => {
        expect(STYLE_LAB_DEFAULT_TEMPLATE).toBe('{조합}, 1girl, upper body, looking at viewer, simple background')
        expect(STYLE_LAB_LEGACY_DEFAULT_TEMPLATE).toContain('{{basePrompt}}')

        useStyleLabStore.getState().updateSettings({ promptTemplate: '{조합}, 1boy, outdoors' })
        expect(useStyleLabStore.getState().settings.promptTemplate).toBe('{조합}, 1boy, outdoors')

        // Manual setting is respected (legacy migration only happens on persisted rehydration).
        useStyleLabStore.getState().updateSettings({ promptTemplate: STYLE_LAB_LEGACY_DEFAULT_TEMPLATE })
        expect(useStyleLabStore.getState().settings.promptTemplate).toBe(STYLE_LAB_LEGACY_DEFAULT_TEMPLATE)
    })

    it('defaults Enhance MAX to V5 Full and marks empty Style Analysis badge as external', () => {
        const defaults = createDefaultSmartToolOptions()
        expect(defaults.enhance.model).toBe('nai-diffusion-5-full')

        const emptyQuote = estimateSmartToolQuote({
            toolId: 'style',
            options: defaults,
            imageWidth: null,
            imageHeight: null,
            hasImage: false,
            hasPaintedMask: false,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        })
        expect(emptyQuote.badgeText).toBe('외부 · 이미지 필요')
        expect(emptyQuote.badgeText).not.toContain('로컬')
    })

    it('caches newly encoded Vibe strictly by vibeAssetIds even if store order changes mid-flight', async () => {
        const nowIso = '2026-12-08T00:00:00.000Z'
        const state = createDefaultWorkbenchState(nowIso)
        const vibeA = {
            id: 'ref-v1',
            name: 'a.png',
            assetId: 'sha256:vibe-asset-A',
            enabled: true,
            width: 832,
            height: 1216,
            thumbnail: 'data:image/png;base64,AA==',
            strength: 0.6,
            informationExtracted: 0.7,
            encodedKeys: [] as string[],
        }
        const vibeB = {
            ...vibeA,
            id: 'ref-v2',
            name: 'b.png',
            assetId: 'sha256:vibe-asset-B',
        }
        const sceneRec: SceneWorkbenchRecord = {
            sceneId: 'scene-vibe-1',
            presetId: 'preset-1',
            flow: [],
            characterIds: [],
            own: {
                uc: '',
                size: { ...state.shared.size },
                refs: {
                    ...state.shared.refs,
                    vibe: true,
                    // Reordered in UI while generation was running: B is now first, A is second.
                    vibeImages: [vibeB, vibeA],
                },
                settings: { ...state.shared.settings },
            },
            updatedAt: nowIso,
        }
        useWorkbenchDataStore.setState({
            hydrated: true,
            state: {
                ...state,
                pins: state.pins.filter(p => p !== 'refs'),
            },
            scenes: {
                'scene-vibe-1': sceneRec,
            },
        })

        const presentation = createZustandSceneResultPresentation()
        // Without vibeAssetIds, workbench cache must NOT be touched.
        presentation.updateEncodedVibes(['SHOULD_NOT_WRITE'], {
            sceneId: 'scene-vibe-1',
            modelId: 'nai-diffusion-4-5-full',
            vibeInfo: [0.7],
            preEncodedVibes: [null],
        })
        await new Promise(resolve => setTimeout(resolve, 40))
        expect(
            await getVibeEncoding(
                { assetId: 'sha256:vibe-asset-B', modelId: 'nai-diffusion-4-5-full', informationExtracted: 0.7 },
                { persistent: false },
            ),
        ).toBeNull()

        // With vibeAssetIds = [A], A's encoding binds strictly to A (NOT positional index 0 which is now B).
        presentation.updateEncodedVibes(['ENCODED_A_PAYLOAD'], {
            sceneId: 'scene-vibe-1',
            modelId: 'nai-diffusion-4-5-full',
            vibeAssetIds: ['sha256:vibe-asset-A'],
            vibeInfo: [0.7],
            preEncodedVibes: [null],
        })

        await new Promise(resolve => setTimeout(resolve, 60))

        expect(
            await getVibeEncoding(
                { assetId: 'sha256:vibe-asset-A', modelId: 'nai-diffusion-4-5-full', informationExtracted: 0.7 },
                { persistent: false },
            ),
        ).toBe('ENCODED_A_PAYLOAD')
        expect(
            await getVibeEncoding(
                { assetId: 'sha256:vibe-asset-B', modelId: 'nai-diffusion-4-5-full', informationExtracted: 0.7 },
                { persistent: false },
            ),
        ).toBeNull()

        const updatedVibes = useWorkbenchDataStore.getState().scenes['scene-vibe-1']!.own.refs.vibeImages
        const updatedB = updatedVibes.find(v => v.assetId === 'sha256:vibe-asset-B')!
        const updatedA = updatedVibes.find(v => v.assetId === 'sha256:vibe-asset-A')!
        expect(isVibeItemEncodedFor(updatedA, 'nai-diffusion-4-5-full')).toBe(true)
        expect(isVibeItemEncodedFor(updatedB, 'nai-diffusion-4-5-full')).toBe(false)
    })
})
