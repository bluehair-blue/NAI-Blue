import {
    QUALITY_TAGS_SUFFIX,
    QUALITY_TAGS_BY_SELECTABLE_MODEL,
    UC_PRESETS_BY_SELECTABLE_MODEL,
    UC_PRESETS_V4_CURATED,
    UC_PRESETS_V4_FULL,
    UC_PRESETS_V45_CURATED,
    UC_PRESETS_V45_FULL,
    UC_PRESETS_V5,
    type UcPresetIndex,
} from '@/lib/nai-preset-text'
import { joinStructuredPromptParts } from '@/domain/composition/prompt-normalizer'
import { splitManualTextPrompt } from '@/services/nai/text-assembly'

export {
    QUALITY_TAGS_SUFFIX,
    QUALITY_TAGS_BY_SELECTABLE_MODEL,
    UC_PRESETS_BY_SELECTABLE_MODEL,
    UC_PRESETS_V4_CURATED,
    UC_PRESETS_V4_FULL,
    UC_PRESETS_V45_CURATED,
    UC_PRESETS_V45_FULL,
    UC_PRESETS_V5,
    type UcPresetIndex,
}

export function removeComments(prompt: string, model?: string): string {
    // V5 uses Markdown headings (`#`, `##`) as structural prompt cues rather than stripped comments.
    if (model !== undefined && isV5Model(model)) return prompt
    return prompt
        .split('\n')
        .filter(line => !line.trimStart().startsWith('#'))
        .join('\n')
}

function isV5Model(model: string): boolean {
    return model.startsWith('nai-diffusion-5-')
}

function appendPromptPart(prompt: string, part: string, isV5 = false): string {
    if (!part) return prompt
    if (prompt.trim().length === 0) return part
    if (isV5) {
        // Avoid emitting `,,` when a V5 Markdown line already ends with a trailing comma.
        const body = prompt.replace(/[\s,]+$/u, '')
        if (body.length === 0) return part
        const lastLine = body.slice(body.lastIndexOf('\n') + 1)
        return /^\s*#/.test(lastLine) ? `${body}\n${part}` : `${body}, ${part}`
    }
    return `${prompt}, ${part}`
}

const V5_LIGHT_QUALITY_TAGS = 'very aesthetic, amazing quality, no text'

function prependPromptPart(prompt: string, prefix: string, isV5 = false): string {
    if (!prefix) return prompt
    if (prompt.trim().length === 0) return prefix
    if (isV5) return joinStructuredPromptParts([prefix, prompt], true)
    return `${prefix}, ${prompt}`
}

export function mergeQualityTags(
    prompt: string,
    qualityToggle: boolean,
    model = 'nai-diffusion-4-5-full',
    transparentBackground = false,
    options?: {
        readonly qualityPreset?: 'standard' | 'light' | 'none'
        readonly promptMode?: 'anime' | 'furry'
    },
): string {
    const v5 = isV5Model(model)
    const manualText = v5 ? splitManualTextPrompt(prompt) : null
    let merged = manualText?.beforeMarker ?? prompt
    if (options?.promptMode === 'furry') {
        merged = prependPromptPart(merged, 'fur dataset', v5)
    }
    if (transparentBackground && v5) {
        merged = appendPromptPart(merged, 'transparent background', true)
    }
    const effectivePreset = options?.qualityPreset ?? (qualityToggle ? 'standard' : 'none')
    if (effectivePreset === 'light' && v5) {
        merged = appendPromptPart(merged, V5_LIGHT_QUALITY_TAGS, true)
    } else if (effectivePreset === 'standard' || (effectivePreset === 'light' && !v5)) {
        const suffix = QUALITY_TAGS_BY_SELECTABLE_MODEL[model]
            ?? QUALITY_TAGS_SUFFIX.replace(/^,\s*/, '')
        merged = appendPromptPart(merged, suffix, v5)
    }
    return manualText === null ? merged : appendPromptPart(merged, manualText.manualText, v5)
}

export function mergeUcPreset(
    negativePrompt: string,
    ucPreset: UcPresetIndex,
    model = 'nai-diffusion-4-5-full',
): string {
    const preset = (UC_PRESETS_BY_SELECTABLE_MODEL[model] ?? UC_PRESETS_V45_FULL)[ucPreset]
    if (!preset) return negativePrompt
    return negativePrompt ? `${preset}, ${negativePrompt}` : preset
}

export function qualityPresetTagHint(
    qualityToggle: boolean,
    qualityPreset?: 'standard' | 'light' | 'none',
): number {
    if (qualityPreset === 'none') return 0
    if (qualityPreset === 'light') return 3
    if (qualityPreset === 'standard') return 1
    return qualityToggle ? 1 : 0
}

const UC_PRESET_TAG_HINTS: Readonly<Record<UcPresetIndex, number>> = Object.freeze({
    0: 2,
    1: 3,
    2: 5,
    3: 4,
    4: 0,
})

export function ucPresetTagHint(ucPreset: UcPresetIndex): number {
    return UC_PRESET_TAG_HINTS[ucPreset]
}
