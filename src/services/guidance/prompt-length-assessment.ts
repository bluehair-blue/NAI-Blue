import {
    NAI_MODEL_CAPABILITY_TABLE,
} from '@/domain/generation/model-capability-table'
import type { PureTokenizerEngine } from '@/domain/tokenizer/types'
import {
    mergeQualityTags,
    mergeUcPreset,
    removeComments,
    type UcPresetIndex,
} from '@/services/nai/presets'
import { assembleV5TextPrompt, type TextAssemblyCenter } from '@/services/nai/text-assembly'
import { countTokensForModel } from '@/services/tokenizer/tokenizer-runtime'

export type TokenAccuracyClassification = 'exact' | 'estimated' | 'unavailable'

export interface PromptLengthCharacter {
    readonly positive: string
    readonly negative: string
    readonly enabled: boolean
    readonly center?: TextAssemblyCenter
}

export interface PromptLengthAssessmentInput {
    readonly model: string
    readonly positivePrompt: string
    readonly negativePrompt: string
    readonly characters: readonly PromptLengthCharacter[]
    readonly useCoords?: boolean
    readonly qualityToggle: boolean
    readonly ucPreset: UcPresetIndex
}

export interface PromptSectionLengths {
    readonly expandedBaseCharacters: number
    readonly characterPromptCharacters: readonly number[]
    readonly enabledCharacterCharacters: number
    readonly combinedCharacters: number
}

export interface PromptLengthAssessment {
    readonly model: string
    readonly classification: TokenAccuracyClassification
    readonly tokenCount: number | null
    readonly negativeTokenCount?: number | null
    readonly safetyMarginTokens: number | null
    readonly contextLimitTokens: number | null
    readonly limitClassification: 'confirmed' | 'unavailable'
    readonly tokenizerFamily: 't5' | 'qwen35' | 'undocumented' | 'unsupported'
    readonly reason: 'OK' | 'TOKENIZER_ARTIFACT_UNAVAILABLE' | 'UNSUPPORTED_MODEL'
    readonly positive: PromptSectionLengths
    readonly negative: PromptSectionLengths
}

export interface ModelTokenCapability {
    readonly tokenizerFamily: 't5' | 'qwen35' | 'undocumented'
    readonly contextLimitTokens: number | null
}

export type ModelTokenCapabilityRegistry = Readonly<Record<string, ModelTokenCapability>>

/**
 * Derived directly from `NAI_MODEL_CAPABILITY_TABLE` (single source of truth for
 * tokenizer families and confirmed official-web context limits: V5 Curated 703,
 * V5 Full / Medium 1471, V4 / V4.5 512).
 */
export const CURRENT_MODEL_TOKEN_CAPABILITIES: ModelTokenCapabilityRegistry = Object.freeze(
    Object.fromEntries(
        NAI_MODEL_CAPABILITY_TABLE.map(entry => [
            entry.id,
            {
                tokenizerFamily: entry.capabilities.tokenizer,
                contextLimitTokens: entry.capabilities.maxTokens,
            },
        ]),
    ),
)

function sectionLengths(base: string, characters: readonly string[]): PromptSectionLengths {
    const characterCharacters = characters.reduce((total, prompt) => total + prompt.length, 0)
    return {
        expandedBaseCharacters: base.length,
        characterPromptCharacters: characters.map(prompt => prompt.length),
        enabledCharacterCharacters: characterCharacters,
        combinedCharacters: base.length + characterCharacters,
    }
}

function expandPromptSections(input: PromptLengthAssessmentInput) {
    const enabledCharacters = input.characters.filter(character => character.enabled)
    const positiveBase = mergeQualityTags(
        removeComments(input.positivePrompt, input.model),
        input.qualityToggle,
        input.model,
    )
    const negativeBase = mergeUcPreset(
        removeComments(input.negativePrompt, input.model),
        input.ucPreset,
        input.model,
    )
    const positiveCharacters = enabledCharacters.map(character => removeComments(character.positive, input.model))
    const negativeCharacters = enabledCharacters.map(character => removeComments(character.negative, input.model))
    const expandedPositiveBase = assembleV5TextPrompt({
        model: input.model,
        basePrompt: positiveBase,
        characterPrompts: enabledCharacters.map((character, index) => ({
            prompt: positiveCharacters[index],
            center: character.center,
        })),
        useCoords: input.useCoords ?? false,
    })
    return {
        expandedPositiveBase,
        negativeBase,
        positiveCharacters,
        negativeCharacters,
    }
}

/**
 * Synchronous assessment. When an already-loaded `PureTokenizerEngine` matching
 * the model's family is supplied, returns real exact/estimated token counts;
 * otherwise returns character lengths with `classification: 'unavailable'`.
 */
export function assessPromptLengths(
    input: PromptLengthAssessmentInput,
    capabilities: ModelTokenCapabilityRegistry = CURRENT_MODEL_TOKEN_CAPABILITIES,
    loadedEngine?: PureTokenizerEngine | null,
): PromptLengthAssessment {
    const {
        expandedPositiveBase,
        negativeBase,
        positiveCharacters,
        negativeCharacters,
    } = expandPromptSections(input)

    const capability = capabilities[input.model]
    const tokenizerFamily = capability?.tokenizerFamily ?? 'unsupported'
    const contextLimitTokens = capability?.contextLimitTokens ?? null

    if (loadedEngine && capability && loadedEngine.family === capability.tokenizerFamily) {
        const pos = loadedEngine.encode(expandedPositiveBase)
        const neg = loadedEngine.encode(negativeBase)
        return {
            model: input.model,
            classification: pos.classification,
            tokenCount: pos.count,
            negativeTokenCount: neg.count,
            safetyMarginTokens: contextLimitTokens === null ? null : contextLimitTokens - pos.count,
            contextLimitTokens,
            limitClassification: contextLimitTokens === null ? 'unavailable' : 'confirmed',
            tokenizerFamily,
            reason: 'OK',
            positive: sectionLengths(expandedPositiveBase, positiveCharacters),
            negative: sectionLengths(negativeBase, negativeCharacters),
        }
    }

    return {
        model: input.model,
        classification: 'unavailable',
        tokenCount: null,
        negativeTokenCount: null,
        safetyMarginTokens: null,
        contextLimitTokens,
        limitClassification: contextLimitTokens === null ? 'unavailable' : 'confirmed',
        tokenizerFamily,
        reason: capability === undefined
            ? 'UNSUPPORTED_MODEL'
            : 'TOKENIZER_ARTIFACT_UNAVAILABLE',
        positive: sectionLengths(expandedPositiveBase, positiveCharacters),
        negative: sectionLengths(negativeBase, negativeCharacters),
    }
}

/**
 * Asynchronous exact assessment backed by the off-thread Qwen 3.5 / T5 tokenizer worker.
 */
export async function assessPromptLengthsWithTokenizer(
    input: PromptLengthAssessmentInput,
    capabilities: ModelTokenCapabilityRegistry = CURRENT_MODEL_TOKEN_CAPABILITIES,
): Promise<PromptLengthAssessment> {
    const base = assessPromptLengths(input, capabilities)
    const capability = capabilities[input.model]
    if (!capability || capability.tokenizerFamily === 'undocumented') {
        return base
    }
    const { expandedPositiveBase, negativeBase } = expandPromptSections(input)
    try {
        const [pos, neg] = await Promise.all([
            countTokensForModel(input.model, expandedPositiveBase),
            countTokensForModel(input.model, negativeBase),
        ])
        if (pos.classification === 'unavailable') return base
        return {
            ...base,
            classification: pos.classification,
            tokenCount: pos.count,
            negativeTokenCount: neg.count,
            safetyMarginTokens: base.contextLimitTokens === null ? null : base.contextLimitTokens - pos.count,
            reason: 'OK',
        }
    } catch {
        return base
    }
}
