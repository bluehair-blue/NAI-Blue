import { describe, expect, it } from 'vitest'

import {
    buildGenerateImagePayload,
    type BuildOptions,
    type GenerationRequest,
    type NaiImagePayload,
} from '@/services/nai/payload'
import { assertDeepEqual, loadFixtureJson } from '../helpers'

interface PayloadRequestFixture {
    request: GenerationRequest
    options: BuildOptions
}

describe('NovelAI payload parity fixtures', () => {
    it('matches the captured V4.5 text-generation payload exactly', async () => {
        const fixture = await loadFixtureJson<PayloadRequestFixture>(
            'payload/v4-5-text.request.json',
        )
        const expected = await loadFixtureJson<NaiImagePayload>(
            'payload/v4-5-text.expected.json',
        )

        const actual = buildGenerateImagePayload(fixture.request, fixture.options)

        assertDeepEqual(actual, expected, 'V4.5 text payload changed from its parity fixture')
        expect(actual.input).toBe(
            (actual.parameters.v4_prompt as { caption: { base_caption: string } })
                .caption.base_caption,
        )
        expect(actual.parameters.negative_prompt).toBe(
            (actual.parameters.v4_negative_prompt as { caption: { base_caption: string } })
                .caption.base_caption,
        )
    })

    it('preserves Markdown headings on V5 models while still stripping # comments on V4.5 models', () => {
        const baseMarkdown = '# composition\n- shot: medium shot,'
        const charMarkdown = '# character appearance\n## hair style\n- back hair: short black wolf cut,\n1.1::white speech bubble:"테스트 대사"::'

        const v5Payload = buildGenerateImagePayload({
            prompt: baseMarkdown,
            negativePrompt: '# kept on v5\nlowres',
            model: 'nai-diffusion-5-full',
            width: 832,
            height: 1216,
            steps: 28,
            cfgScale: 7.2,
            cfgRescale: 0,
            sampler: 'k_euler',
            noiseSchedule: 'karras',
            variety: false,
            seed: 12345,
            qualityToggle: false,
            ucPreset: 4,
            useCoords: false,
            characterPrompts: [{
                prompt: charMarkdown,
                negativePrompt: 'youthful, teenager',
                center: { x: 0.5, y: 0.5 },
                enabled: true,
            }],
        })

        const v5V4Prompt = v5Payload.parameters.v4_prompt as {
            caption: { base_caption: string; char_captions: Array<{ char_caption: string }> }
        }
        expect(v5Payload.input).toBe('# composition\n- shot: medium shot, teXt: 테스트 대사')
        expect(v5V4Prompt.caption.char_captions[0].char_caption).toBe(charMarkdown)
        expect(v5Payload.parameters.negative_prompt).toBe('# kept on v5\nlowres')

        // With qualityToggle:true and promptMode:'furry', avoid double commas and keep `#` heading on its own line.
        const v5QualityFurry = buildGenerateImagePayload({
            prompt: baseMarkdown,
            negativePrompt: '',
            model: 'nai-diffusion-5-full-inpainting',
            width: 832,
            height: 1216,
            steps: 28,
            cfgScale: 6.5,
            cfgRescale: 0,
            sampler: 'k_euler',
            noiseSchedule: 'karras',
            variety: false,
            seed: 12345,
            qualityToggle: true,
            promptMode: 'furry',
            ucPreset: 4,
            useCoords: false,
            characterPrompts: [],
        })
        expect(v5QualityFurry.input).toBe(
            'fur dataset\n# composition\n- shot: medium shot, very aesthetic, masterpiece, no text',
        )
        expect(v5QualityFurry.input).not.toContain(',,')

        const v45Payload = buildGenerateImagePayload({
            prompt: '# comment line\n1girl, solo',
            negativePrompt: '# uc comment\nlowres',
            model: 'nai-diffusion-4-5-full',
            width: 832,
            height: 1216,
            steps: 28,
            cfgScale: 5,
            cfgRescale: 0,
            sampler: 'k_euler_ancestral',
            noiseSchedule: 'karras',
            variety: false,
            seed: 12345,
            qualityToggle: false,
            ucPreset: 4,
            useCoords: false,
            characterPrompts: [{
                prompt: '# char comment\nblue hair',
                negativePrompt: '# char uc comment\nhat',
                center: { x: 0.5, y: 0.5 },
                enabled: true,
            }],
        })

        const v45V4Prompt = v45Payload.parameters.v4_prompt as {
            caption: { base_caption: string; char_captions: Array<{ char_caption: string }> }
        }
        expect(v45Payload.input).toBe('1girl, solo')
        expect(v45V4Prompt.caption.char_captions[0].char_caption).toBe('blue hair')
        expect(v45Payload.parameters.negative_prompt).toBe('lowres')
    })
})
