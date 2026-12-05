import { describe, expect, it } from 'vitest'

import {
    calculateAnlasCost,
    calculateDirectorToolAnlasCost,
    calculateUpscaleAnlasCost,
    calculateVibeEncodeAnlasCost,
    resolveAnlasPricingBasis,
    type DirectorToolCostKind,
} from '@/lib/anlas-calculator'
import { buildGenerateImagePayload, type GenerationRequest } from '@/services/nai/payload'
import officialSamples from '../fixtures/cost/official-web-cost-samples.json'

const DIRECTOR_TOOL_NAME_MAP: Record<string, DirectorToolCostKind> = {
    'Remove BG': 'bg-removal',
    'Line Art': 'lineart',
    Sketch: 'sketch',
    Colorize: 'colorize',
    Emotion: 'emotion',
    Declutter: 'declutter',
    'Pixel Snap': 'pixel-snap',
}

describe('Phase 0 official NovelAI web cost samples (95 samples)', () => {
    it('matches all 40 generationPanel samples (V5 Curated/Medium/High, V4.5, V4)', () => {
        expect(officialSamples.generationPanel).toHaveLength(40)
        for (const sample of officialSamples.generationPanel) {
            const actual = calculateAnlasCost({
                model: sample.model,
                width: sample.width,
                height: sample.height,
                steps: sample.steps,
                imageCount: sample.n,
                pricingBasis: 'all-active-opus',
                v5OpusAllowanceAvailable: officialSamples.pricingContext.v5OpusAllowanceAvailable,
            })
            expect(actual, `${sample.model} ${sample.width}x${sample.height} s=${sample.steps} n=${sample.n}`).toBe(sample.anlas)
        }
    })

    it('matches all 8 unencoded Vibe Transfer samples', () => {
        const group = officialSamples.vibeTransferUnencoded
        expect(group.samples).toHaveLength(8)
        for (const sample of group.samples) {
            const actual = calculateAnlasCost({
                model: group.model,
                width: group.width,
                height: group.height,
                steps: group.steps,
                imageCount: group.n,
                pricingBasis: 'all-active-opus',
                vibeCount: sample.vibes,
                unencodedVibeCount: sample.vibes,
            })
            expect(actual, `vibes=${sample.vibes}`).toBe(sample.anlas)
        }
        expect(calculateVibeEncodeAnlasCost(3)).toBe(6)
    })

    it('matches all 9 Precise Reference samples across V4.5 and V5', () => {
        expect(officialSamples.preciseReference).toHaveLength(9)
        for (const sample of officialSamples.preciseReference) {
            const actual = calculateAnlasCost({
                model: sample.model,
                width: sample.width,
                height: sample.height,
                steps: sample.steps,
                imageCount: sample.n,
                pricingBasis: 'all-active-opus',
                v5OpusAllowanceAvailable: true,
                preciseReferenceCount: sample.refs,
            })
            expect(actual, `${sample.model} refs=${sample.refs}`).toBe(sample.anlas)
        }
    })

    it('matches all 10 small image2image samples', () => {
        expect(officialSamples.image2imageSmall.samples).toHaveLength(10)
        for (const sample of officialSamples.image2imageSmall.samples) {
            const actual = calculateAnlasCost({
                model: sample.model,
                width: sample.width,
                height: sample.height,
                steps: 23,
                imageCount: 1,
                pricingBasis: 'all-active-opus',
                v5OpusAllowanceAvailable: true,
                isImageToImage: true,
                ...(sample.strength === null ? {} : { strength: sample.strength }),
            })
            expect(actual, `${sample.model} strength=${sample.strength}`).toBe(sample.anlas)
        }
    })

    it('matches Phase 5 live NovelAI i2i calibration at 832x1216 (Opus free & paid strength=0.7)', () => {
        expect(calculateAnlasCost({
            model: 'nai-diffusion-4-5-full',
            width: 832,
            height: 1216,
            steps: 23,
            imageCount: 1,
            pricingBasis: 'all-active-opus',
            isImageToImage: true,
            strength: 0.7,
        })).toBe(0)
        expect(calculateAnlasCost({
            model: 'nai-diffusion-4-5-full',
            width: 832,
            height: 1216,
            steps: 29,
            imageCount: 1,
            pricingBasis: 'all-active-opus',
            isImageToImage: true,
            strength: 0.7,
        })).toBe(14)
    })

    it('matches all 28 Director Tools samples (7 tools x 4 resolutions)', () => {
        expect(officialSamples.directorTools).toHaveLength(28)
        for (const sample of officialSamples.directorTools) {
            const tool = DIRECTOR_TOOL_NAME_MAP[sample.tool]
            expect(tool).toBeDefined()
            const actual = calculateDirectorToolAnlasCost({
                tool,
                width: sample.width,
                height: sample.height,
                pricingBasis: 'all-active-opus',
            })
            expect(actual, `${sample.tool} ${sample.width}x${sample.height}`).toBe(sample.anlas)
        }
    })

    it('requires explicit v5OpusAllowanceAvailable=true for V5 free pricing and provides conservative Upscale estimate', () => {
        expect(resolveAnlasPricingBasis({ model: 'nai-diffusion-5-curated', activeCredentialsAreOpus: true })).toBe('paid')
        expect(resolveAnlasPricingBasis({ model: 'nai-diffusion-5-curated', activeCredentialsAreOpus: true, v5OpusAllowanceAvailable: false })).toBe('paid')
        expect(resolveAnlasPricingBasis({ model: 'nai-diffusion-5-curated', activeCredentialsAreOpus: true, v5OpusAllowanceAvailable: true })).toBe('all-active-opus')
        expect(calculateUpscaleAnlasCost({ width: 832, height: 1216 })).toBe(1)
        expect(calculateUpscaleAnlasCost({ width: 1024, height: 1024 })).toBe(1)
        expect(calculateUpscaleAnlasCost({ width: 1536, height: 2048 })).toBeGreaterThanOrEqual(1)
    })
})

describe('Model capability table payload filtering', () => {
    function baseRequest(overrides: Partial<GenerationRequest> = {}): GenerationRequest {
        return {
            prompt: '1girl, silver hair',
            negativePrompt: '',
            model: 'nai-diffusion-5-curated',
            width: 832,
            height: 1216,
            steps: 23,
            cfgScale: 7,
            cfgRescale: 0,
            sampler: 'k_euler_ancestral',
            noiseSchedule: 'karras',
            seed: 42,
            variety: false,
            qualityToggle: true,
            ucPreset: 0,
            characterPrompts: [],
            useCoords: false,
            ...overrides,
        }
    }

    it('omits unsupported Variety+ and Vibe Transfer fields on V5 models', () => {
        const payload = buildGenerateImagePayload(
            baseRequest({ model: 'nai-diffusion-5-full', variety: true }),
            { vibes: [{ encodedVibeBase64: 'abc', strength: 0.6 }] },
        )
        expect(payload.parameters).not.toHaveProperty('skip_cfg_above_sigma')
        expect(payload.parameters).not.toHaveProperty('reference_image_multiple')
        expect(payload.parameters).not.toHaveProperty('reference_strength_multiple')
    })

    it('omits unsupported Precise Reference and Transparent BG fields on V4 models', () => {
        const payload = buildGenerateImagePayload(
            baseRequest({
                model: 'nai-diffusion-4-full',
                transparentBackground: true,
                variety: true,
            }),
            {
                characterReferences: [{
                    referenceType: 'character&style',
                    strength: 1,
                    fidelity: 1,
                    imageBase64: 'abc',
                }],
            },
        )
        expect(payload.parameters).not.toHaveProperty('director_reference_images')
        expect(payload.parameters).not.toHaveProperty('director_reference_descriptions')
        expect(payload.parameters).not.toHaveProperty('tag_hint_transparent_background')
        expect(payload.parameters).not.toHaveProperty('straight_alpha')
        expect(payload.input).not.toContain('transparent background')
        expect(payload.parameters).toHaveProperty('skip_cfg_above_sigma')
    })

    it('supports Furry mode prefix and V5 Light quality preset from the official web matrix', () => {
        const payload = buildGenerateImagePayload(baseRequest({
            model: 'nai-diffusion-5-curated',
            promptMode: 'furry',
            qualityPreset: 'light',
            transparentBackground: true,
        }))
        expect(payload.input).toBe('fur dataset, 1girl, silver hair, transparent background, very aesthetic, amazing quality, no text')
        expect(payload.parameters.tag_hint_qt).toBe(3)
        expect(payload.parameters.straight_alpha).toBe(true)
    })
})
