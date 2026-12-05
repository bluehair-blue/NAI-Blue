import { DEFAULT_NAI_IMAGE_MODEL } from './model-default'
import {
    V4_PRECISE_REFERENCE_RULES,
    V5_PRECISE_REFERENCE_RULES,
    type PreciseReferenceRules,
} from './precise-reference'

export type NaiModelFamily = 'v5' | 'v4.5' | 'v4'
export type NaiModelEffort = 'medium' | 'high' | null
export type NaiPromptMode = 'anime' | 'furry'
export type NaiQualityPresetId = 'standard' | 'light' | 'none'
export type NaiUcPresetId = 'heavy' | 'light' | 'furry-focus' | 'human-focus' | 'none'
export type NaiTokenizerKind = 'qwen35' | 't5'
export type NaiPricingProfile = 'v5-standard' | 'v5-medium' | 'v4'

export const NAI_SAMPLERS = [
    'k_euler_ancestral',
    'k_euler',
    'k_dpmpp_2s_ancestral',
    'k_dpmpp_2m_sde',
    'k_dpmpp_2m',
    'k_dpmpp_sde',
] as const

export type NaiSamplerId = typeof NAI_SAMPLERS[number]

export const NAI_LEGACY_NOISE_SCHEDULES = [
    'karras',
    'exponential',
    'polyexponential',
] as const

export type NaiNoiseScheduleId = typeof NAI_LEGACY_NOISE_SCHEDULES[number]

export interface NaiNumericRangeRule {
    readonly min: number
    readonly max: number
    readonly step: number
    readonly defaultValue: number
    readonly editable: boolean
}

/**
 * Single source of truth for model capabilities, UI option bounds, payload
 * filtering, and Anlas pricing profiles. Grounded in the Phase 0 official
 * NovelAI web matrix (2026-12-01).
 */
export interface NaiModelCapabilityEntry {
    readonly id: string
    readonly inpaintId: string
    readonly name: string
    readonly description: string
    readonly recommended: boolean
    readonly deprecated: boolean
    readonly family: NaiModelFamily
    readonly effort: NaiModelEffort
    readonly pricingProfile: NaiPricingProfile
    readonly capabilities: {
        readonly imageToImage: boolean
        readonly inpainting: boolean
        readonly characterPrompts: boolean
        readonly animeFurryMode: boolean
        readonly transparentBackground: boolean
        readonly vibeTransfer: boolean
        readonly preciseReference: boolean
        readonly preciseReferenceRules: PreciseReferenceRules | null
        readonly enhanceMax: boolean
        readonly maxCharacters: number
        readonly variety: boolean
        readonly customUc: boolean
        readonly qualityPresets: readonly NaiQualityPresetId[]
        readonly ucPresets: readonly NaiUcPresetId[]
        readonly steps: NaiNumericRangeRule
        readonly cfgScale: NaiNumericRangeRule
        readonly cfgRescale: NaiNumericRangeRule
        readonly samplers: readonly NaiSamplerId[]
        readonly defaultSampler: NaiSamplerId
        readonly noiseSchedules: readonly NaiNoiseScheduleId[]
        readonly noiseScheduleVisible: boolean
        readonly defaultNoiseSchedule: NaiNoiseScheduleId
        readonly decrisper: false
        readonly smea: false
        readonly smeaDyn: false
        readonly legacyPromptConditioning: boolean
        readonly maxTokens: number
        readonly tokenizer: NaiTokenizerKind
        readonly opusUsageLimitBar: boolean
    }
}

const V5_QUALITY_PRESETS = Object.freeze(['standard', 'light', 'none'] as const)
const LEGACY_QUALITY_PRESETS = Object.freeze(['standard', 'none'] as const)

const V5_UC_PRESETS = Object.freeze(['heavy', 'light', 'furry-focus', 'human-focus', 'none'] as const)
const V45_FULL_UC_PRESETS = Object.freeze(['heavy', 'light', 'furry-focus', 'human-focus', 'none'] as const)
const V45_CURATED_UC_PRESETS = Object.freeze(['heavy', 'light', 'human-focus', 'none'] as const)
const V4_UC_PRESETS = Object.freeze(['heavy', 'light', 'none'] as const)

const V5_NOISE_SCHEDULES = Object.freeze(['karras'] as const)
const MEDIUM_SAMPLERS = Object.freeze(['k_euler_ancestral'] as const)

const STANDARD_STEPS: NaiNumericRangeRule = Object.freeze({
    min: 1,
    max: 50,
    step: 1,
    defaultValue: 23,
    editable: true,
})

const MEDIUM_STEPS: NaiNumericRangeRule = Object.freeze({
    min: 14,
    max: 14,
    step: 1,
    defaultValue: 14,
    editable: false,
})

const V5_CFG_SCALE: NaiNumericRangeRule = Object.freeze({
    min: 1,
    max: 10,
    step: 0.1,
    defaultValue: 7,
    editable: true,
})

const V45_CFG_SCALE: NaiNumericRangeRule = Object.freeze({
    min: 1,
    max: 10,
    step: 0.1,
    defaultValue: 5,
    editable: true,
})

const V4_CFG_SCALE: NaiNumericRangeRule = Object.freeze({
    min: 1,
    max: 10,
    step: 0.1,
    defaultValue: 5.5,
    editable: true,
})

const STANDARD_CFG_RESCALE: NaiNumericRangeRule = Object.freeze({
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0,
    editable: true,
})

const MEDIUM_CFG_RESCALE: NaiNumericRangeRule = Object.freeze({
    min: 0,
    max: 0,
    step: 0.02,
    defaultValue: 0,
    editable: false,
})

export const NAI_MODEL_CAPABILITY_TABLE = Object.freeze([
    {
        id: 'nai-diffusion-5-full',
        inpaintId: 'nai-diffusion-5-full-inpainting',
        name: 'NAI Diffusion V5 Full',
        description: 'V5 Full은 표현 범위와 자연어 이해가 가장 넓은 기본 추천 모델이에요.',
        recommended: true,
        deprecated: false,
        family: 'v5',
        effort: 'high',
        pricingProfile: 'v5-standard',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: true,
            vibeTransfer: false,
            preciseReference: true,
            preciseReferenceRules: V5_PRECISE_REFERENCE_RULES,
            enhanceMax: true,
            maxCharacters: 32,
            variety: false,
            customUc: true,
            qualityPresets: V5_QUALITY_PRESETS,
            ucPresets: V5_UC_PRESETS,
            steps: STANDARD_STEPS,
            cfgScale: V5_CFG_SCALE,
            cfgRescale: STANDARD_CFG_RESCALE,
            samplers: NAI_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: V5_NOISE_SCHEDULES,
            noiseScheduleVisible: false,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: false,
            maxTokens: 1471,
            tokenizer: 'qwen35',
            opusUsageLimitBar: true,
        },
    },
    {
        id: 'nai-diffusion-5-curated',
        inpaintId: 'nai-diffusion-5-curated-inpainting',
        name: 'NAI Diffusion V5 Curated',
        description: 'V5 Curated는 엄선된 범위 안에서 안정적인 결과와 스트리밍 작업에 잘 맞아요.',
        recommended: false,
        deprecated: false,
        family: 'v5',
        effort: null,
        pricingProfile: 'v5-standard',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: true,
            vibeTransfer: false,
            preciseReference: true,
            preciseReferenceRules: V5_PRECISE_REFERENCE_RULES,
            enhanceMax: true,
            maxCharacters: 32,
            variety: false,
            customUc: true,
            qualityPresets: V5_QUALITY_PRESETS,
            ucPresets: V5_UC_PRESETS,
            steps: STANDARD_STEPS,
            cfgScale: V5_CFG_SCALE,
            cfgRescale: STANDARD_CFG_RESCALE,
            samplers: NAI_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: V5_NOISE_SCHEDULES,
            noiseScheduleVisible: false,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: false,
            maxTokens: 703,
            tokenizer: 'qwen35',
            opusUsageLimitBar: true,
        },
    },
    {
        id: 'nai-diffusion-5-full-medium',
        inpaintId: 'nai-diffusion-5-full-medium-inpainting',
        name: 'NAI Diffusion V5 Full Medium',
        description: '절약 모드: 14 Steps, Euler Ancestral, CFG Rescale 0, Heavy UC를 사용하며 커스텀 네거티브는 지원하지 않아요.',
        recommended: false,
        deprecated: false,
        family: 'v5',
        effort: 'medium',
        pricingProfile: 'v5-medium',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: true,
            vibeTransfer: false,
            preciseReference: true,
            preciseReferenceRules: V5_PRECISE_REFERENCE_RULES,
            enhanceMax: true,
            maxCharacters: 32,
            variety: false,
            customUc: false,
            qualityPresets: V5_QUALITY_PRESETS,
            ucPresets: Object.freeze(['heavy'] as const),
            steps: MEDIUM_STEPS,
            cfgScale: V5_CFG_SCALE,
            cfgRescale: MEDIUM_CFG_RESCALE,
            samplers: MEDIUM_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: V5_NOISE_SCHEDULES,
            noiseScheduleVisible: false,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: false,
            maxTokens: 1471,
            tokenizer: 'qwen35',
            opusUsageLimitBar: true,
        },
    },
    {
        id: 'nai-diffusion-4-5-full',
        inpaintId: 'nai-diffusion-4-5-full-inpainting',
        name: 'NAI Diffusion V4.5 Full',
        description: 'V4.5 Full은 기존 워크플로우 호환이 필요할 때 선택하세요.',
        recommended: false,
        deprecated: true,
        family: 'v4.5',
        effort: null,
        pricingProfile: 'v4',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: false,
            vibeTransfer: true,
            preciseReference: true,
            preciseReferenceRules: V4_PRECISE_REFERENCE_RULES,
            // Phase 9 live API verification (2026-12-06): NovelAI rejects upscaled_enhance on V4.5/V4 (HTTP 400).
            enhanceMax: false,
            maxCharacters: 6,
            variety: true,
            customUc: true,
            qualityPresets: LEGACY_QUALITY_PRESETS,
            ucPresets: V45_FULL_UC_PRESETS,
            steps: STANDARD_STEPS,
            cfgScale: V45_CFG_SCALE,
            cfgRescale: STANDARD_CFG_RESCALE,
            samplers: NAI_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: NAI_LEGACY_NOISE_SCHEDULES,
            noiseScheduleVisible: true,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: false,
            maxTokens: 512,
            tokenizer: 't5',
            opusUsageLimitBar: false,
        },
    },
    {
        id: 'nai-diffusion-4-5-curated',
        inpaintId: 'nai-diffusion-4-5-curated-inpainting',
        name: 'NAI Diffusion V4.5 Curated',
        description: 'V4.5 Curated는 기존 큐레이티드 결과를 재현해야 할 때 적합해요.',
        recommended: false,
        deprecated: true,
        family: 'v4.5',
        effort: null,
        pricingProfile: 'v4',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: false,
            vibeTransfer: true,
            preciseReference: true,
            preciseReferenceRules: V4_PRECISE_REFERENCE_RULES,
            // Phase 9 live API verification (2026-12-06): NovelAI rejects upscaled_enhance on V4.5/V4 (HTTP 400).
            enhanceMax: false,
            maxCharacters: 6,
            variety: true,
            customUc: true,
            qualityPresets: LEGACY_QUALITY_PRESETS,
            ucPresets: V45_CURATED_UC_PRESETS,
            steps: STANDARD_STEPS,
            cfgScale: V45_CFG_SCALE,
            cfgRescale: STANDARD_CFG_RESCALE,
            samplers: NAI_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: NAI_LEGACY_NOISE_SCHEDULES,
            noiseScheduleVisible: true,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: false,
            maxTokens: 512,
            tokenizer: 't5',
            opusUsageLimitBar: false,
        },
    },
    {
        id: 'nai-diffusion-4-full',
        inpaintId: 'nai-diffusion-4-full-inpainting',
        name: 'NAI Diffusion V4 Full',
        description: 'V4 Full은 오래된 V4 설정을 그대로 이어갈 때만 사용하세요.',
        recommended: false,
        deprecated: true,
        family: 'v4',
        effort: null,
        pricingProfile: 'v4',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: false,
            vibeTransfer: true,
            preciseReference: false,
            preciseReferenceRules: null,
            enhanceMax: false,
            maxCharacters: 6,
            variety: true,
            customUc: true,
            qualityPresets: LEGACY_QUALITY_PRESETS,
            ucPresets: V4_UC_PRESETS,
            steps: STANDARD_STEPS,
            cfgScale: V4_CFG_SCALE,
            cfgRescale: STANDARD_CFG_RESCALE,
            samplers: NAI_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: NAI_LEGACY_NOISE_SCHEDULES,
            noiseScheduleVisible: true,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: true,
            maxTokens: 512,
            tokenizer: 't5',
            opusUsageLimitBar: false,
        },
    },
    {
        id: 'nai-diffusion-4-curated-preview',
        inpaintId: 'nai-diffusion-4-curated-inpainting',
        name: 'NAI Diffusion V4 Curated',
        description: 'V4 Curated는 오래된 V4 큐레이티드 작업과의 호환용이에요.',
        recommended: false,
        deprecated: true,
        family: 'v4',
        effort: null,
        pricingProfile: 'v4',
        capabilities: {
            imageToImage: true,
            inpainting: true,
            characterPrompts: true,
            animeFurryMode: true,
            transparentBackground: false,
            vibeTransfer: true,
            preciseReference: false,
            preciseReferenceRules: null,
            enhanceMax: false,
            maxCharacters: 6,
            variety: true,
            customUc: true,
            qualityPresets: LEGACY_QUALITY_PRESETS,
            ucPresets: V4_UC_PRESETS,
            steps: STANDARD_STEPS,
            cfgScale: V4_CFG_SCALE,
            cfgRescale: STANDARD_CFG_RESCALE,
            samplers: NAI_SAMPLERS,
            defaultSampler: 'k_euler_ancestral',
            noiseSchedules: NAI_LEGACY_NOISE_SCHEDULES,
            noiseScheduleVisible: true,
            defaultNoiseSchedule: 'karras',
            decrisper: false,
            smea: false,
            smeaDyn: false,
            legacyPromptConditioning: true,
            maxTokens: 512,
            tokenizer: 't5',
            opusUsageLimitBar: false,
        },
    },
] as const satisfies readonly NaiModelCapabilityEntry[])

const ENTRY_BY_ID = new Map<string, NaiModelCapabilityEntry>()
for (const entry of NAI_MODEL_CAPABILITY_TABLE) {
    ENTRY_BY_ID.set(entry.id, entry)
    ENTRY_BY_ID.set(entry.inpaintId, entry)
}

export function getNaiModelCapabilityEntry(model: string): NaiModelCapabilityEntry | undefined {
    return ENTRY_BY_ID.get(model)
}

export function isNovelAiV5ModelId(model: string): boolean {
    return getNaiModelCapabilityEntry(model)?.family === 'v5'
}

export function isNovelAiMediumModelId(model: string): boolean {
    return getNaiModelCapabilityEntry(model)?.effort === 'medium'
}

export function resolveNaiPricingProfile(model: string): NaiPricingProfile {
    const entry = getNaiModelCapabilityEntry(model)
    if (entry !== undefined) return entry.pricingProfile
    if (model.startsWith('nai-diffusion-5-full-medium')) return 'v5-medium'
    if (model.startsWith('nai-diffusion-5-')) return 'v5-standard'
    return 'v4'
}

export { DEFAULT_NAI_IMAGE_MODEL }
