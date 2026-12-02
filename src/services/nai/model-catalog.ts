import { DEFAULT_NAI_IMAGE_MODEL } from '@/domain/generation/model-default'
import {
    NAI_MODEL_CAPABILITY_TABLE,
    getNaiModelCapabilityEntry,
    isNovelAiMediumModelId,
    isNovelAiV5ModelId,
    type NaiModelCapabilityEntry,
} from '@/domain/generation/model-capability-table'
import type { PreciseReferenceRules } from '@/domain/generation/precise-reference'

export { DEFAULT_NAI_IMAGE_MODEL } from '@/domain/generation/model-default'
export {
    NAI_MODEL_CAPABILITY_TABLE,
    getNaiModelCapabilityEntry,
    type NaiModelCapabilityEntry,
    type NaiPromptMode,
    type NaiQualityPresetId,
    type NaiUcPresetId,
} from '@/domain/generation/model-capability-table'

/** Immutable revision of the model IDs and capability semantics below. */
export const CURRENT_NAI_MODEL_CATALOG_REVISION = 'nai-blue-model-catalog-v2' as const

export interface NaiImageModelCapabilities {
    readonly imageToImage: boolean
    readonly inpainting: boolean
    readonly characterPrompts: boolean
    readonly animeFurryMode: boolean
    readonly transparentBackground: boolean
    readonly vibeTransfer: boolean
    readonly preciseReference: boolean
    /** null exactly when preciseReference is false. */
    readonly preciseReferenceRules: PreciseReferenceRules | null
    readonly enhanceMax: boolean
    readonly maxCharacters?: number
}

export interface NaiSelectableImageModel {
    readonly id: string
    readonly inpaintId: string
    readonly name: string
    readonly description: string
    readonly recommended: boolean
    readonly deprecated: boolean
    readonly capabilities: NaiImageModelCapabilities
}

export interface NovelAiModelProfile {
    readonly modelId: string
    readonly inpaintModelId: string
    readonly capabilities: NaiImageModelCapabilities
    readonly entry: NaiModelCapabilityEntry
}

export const NAI_IMAGE_MODELS = NAI_MODEL_CAPABILITY_TABLE.map(entry => ({
    id: entry.id,
    inpaintId: entry.inpaintId,
    name: entry.name,
    description: entry.description,
    recommended: entry.recommended,
    deprecated: entry.deprecated,
    capabilities: entry.capabilities,
})) as unknown as readonly NaiSelectableImageModel[]

const MODEL_IDS = new Set<string>(NAI_MODEL_CAPABILITY_TABLE.map(model => model.id))
const INPAINT_MODEL_TO_BASE = new Map<string, string>(NAI_MODEL_CAPABILITY_TABLE.map(model => [model.inpaintId, model.id]))

export function isSelectableNaiImageModel(id: string): boolean {
    return MODEL_IDS.has(id)
}

export function getNaiImageModelName(id: string | null | undefined): string {
    return NAI_MODEL_CAPABILITY_TABLE.find(model => model.id === id)?.name ?? id ?? '—'
}

export function isNovelAiV5Model(model: string): boolean {
    return isNovelAiV5ModelId(model)
}

export function isNovelAiMediumModel(model: string): boolean {
    return isNovelAiMediumModelId(model)
}

/** A deliberate model selection applies its fixed numeric settings; prompt text
 * stays intact so unsupported negatives still require an explicit user edit. */
export function naiModelSelectionDefaults(model: string): {
    steps?: number; sampler?: string; cfgRescale?: number; ucPreset?: number
} {
    return isNovelAiMediumModel(model)
        ? { steps: 14, sampler: 'k_euler_ancestral', cfgRescale: 0, ucPreset: 0 }
        : {}
}

/** Shared adapter/payload guard: never discard reviewed settings for the distilled model. */
export function mediumSettingsIssue(settings: {
    model: string
    steps: number
    sampler: string
    cfgRescale: number
    ucPreset: number
    negativePrompt: string
    characterNegatives: readonly string[]
}): string | null {
    if (!isNovelAiMediumModel(settings.model)) return null
    if (settings.steps !== 14 || settings.sampler !== 'k_euler_ancestral'
        || settings.cfgRescale !== 0 || settings.ucPreset !== 0) {
        return 'V5 Full Medium은 14 Steps, Euler Ancestral, CFG Rescale 0, Heavy UC만 지원합니다.'
    }
    if (settings.negativePrompt.trim() || settings.characterNegatives.some(value => value.trim())) {
        return 'V5 Full Medium은 커스텀 네거티브 프롬프트를 지원하지 않습니다. 네거티브를 비우거나 High 모델을 선택하세요.'
    }
    return null
}

export function getNovelAiModelProfile(model: string): NovelAiModelProfile | undefined {
    const entry = getNaiModelCapabilityEntry(model)
    if (entry === undefined) return undefined
    return {
        modelId: entry.id,
        inpaintModelId: entry.inpaintId,
        capabilities: entry.capabilities,
        entry,
    }
}

/** Exact final text cannot also request provider preset/quality text injection. */
export function novelAiVerbatimSettingsIssue(settings: {
    promptTextMode?: string
    model: string
    ucPreset: number
    qualityToggle?: boolean
    transparentBackground?: boolean
}): string | null {
    if (settings.promptTextMode === undefined || settings.promptTextMode === 'standard') return null
    return settings.promptTextMode !== 'verbatim' || !getNovelAiModelProfile(settings.model)?.modelId.startsWith('nai-diffusion-4-5-')
        || settings.ucPreset !== 4 || settings.qualityToggle || settings.transparentBackground
        ? '원문 보존은 V4.5, UC None(4), 품질 태그 끄기가 필요합니다.' : null
}

export function normalizeNaiImageModelId(model: string | undefined): string | undefined {
    if (model === undefined) return undefined
    const raw = model.trim()
    if (raw.length === 0) return undefined
    if (MODEL_IDS.has(raw)) return raw
    const baseId = INPAINT_MODEL_TO_BASE.get(raw)
    if (baseId !== undefined) return baseId

    const normalized = raw.toLowerCase()
    if (normalized.includes('4.5') || normalized.includes('4-5')) {
        return normalized.includes('curated') ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full'
    }
    if (normalized.includes('v5') || /\b5\b/.test(normalized)) {
        if (normalized.includes('medium') && !normalized.includes('curated')) return 'nai-diffusion-5-full-medium'
        return normalized.includes('curated') ? 'nai-diffusion-5-curated' : DEFAULT_NAI_IMAGE_MODEL
    }
    if (normalized.includes('v4') || /\b4\b/.test(normalized)) {
        return normalized.includes('curated') ? 'nai-diffusion-4-curated-preview' : 'nai-diffusion-4-full'
    }
    if (normalized.includes('furry')) return 'nai-diffusion-furry-3'
    if (normalized.includes('v3') || /\b3\b/.test(normalized)) return 'nai-diffusion-3'
    return undefined
}
