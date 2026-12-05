/**
 * Pure domain types & model capability resolution for real NovelAI tokenizers
 * (Qwen 3.5 for V5, T5 SentencePiece Unigram for V4 / V4.5).
 *
 * Dependencies: domain/generation/model-capability-table.ts only.
 */

import {
    getNaiModelCapabilityEntry,
    type NaiTokenizerKind,
} from '@/domain/generation/model-capability-table'

export type TokenizerFamily = NaiTokenizerKind

export type TokenCountClassification = 'exact' | 'estimated' | 'unavailable'

export interface ModelTokenLimitSpec {
    readonly model: string
    readonly tokenizer: TokenizerFamily | null
    readonly maxTokens: number | null
    readonly supported: boolean
}

export interface TokenizeResult {
    readonly count: number
    readonly pieces: readonly string[]
    readonly hasRandomizer: boolean
    readonly hasComment: boolean
    readonly classification: TokenCountClassification
}

export interface TokenBreakdownPart {
    readonly id: string
    readonly label: string
    readonly kind:
        | 'base'
        | 'preset'
        | 'scene'
        | 'mode'
        | 'transparent'
        | 'quality'
        | 'uc-preset'
        | 'global-uc'
        | 'character'
        | 'overhead'
    readonly text: string
    readonly tokens: number
    readonly share: number
    readonly pieces: readonly string[]
}

export interface ChannelTokenBreakdown {
    readonly channel: 'prompt' | 'uc' | 'character'
    readonly label: string
    readonly model: string
    readonly tokenizer: TokenizerFamily | null
    readonly totalTokens: number
    readonly maxTokens: number | null
    readonly ratio: number
    readonly status: 'ok' | 'warn' | 'over' | 'unknown'
    readonly classification: TokenCountClassification
    readonly finalWireText: string
    readonly parts: readonly TokenBreakdownPart[]
    readonly hasRandomizer: boolean
    readonly hasComment: boolean
}

export interface CharacterTokenBreakdown {
    readonly characterId: string
    readonly characterName: string
    readonly prompt: ChannelTokenBreakdown
    readonly uc: ChannelTokenBreakdown
}

export interface SceneTokenBreakdown {
    readonly model: string
    readonly tokenizer: TokenizerFamily | null
    readonly maxTokens: number | null
    readonly prompt: ChannelTokenBreakdown
    readonly uc: ChannelTokenBreakdown
    readonly characters: readonly CharacterTokenBreakdown[]
}

export interface PureTokenizerEngine {
    readonly family: TokenizerFamily
    encode(text: string): TokenizeResult
}

/** Single source of truth: reads tokenizer family and context limit from NAI_MODEL_CAPABILITY_TABLE. */
export function resolveModelTokenSpec(modelId: string): ModelTokenLimitSpec {
    const entry = getNaiModelCapabilityEntry(modelId)
    if (!entry) {
        return {
            model: modelId,
            tokenizer: null,
            maxTokens: null,
            supported: false,
        }
    }
    return {
        model: entry.id,
        tokenizer: entry.capabilities.tokenizer,
        maxTokens: entry.capabilities.maxTokens,
        supported: true,
    }
}

export function classifyGaugeStatus(totalTokens: number, maxTokens: number | null): 'ok' | 'warn' | 'over' | 'unknown' {
    if (maxTokens === null || maxTokens <= 0) return 'unknown'
    if (totalTokens > maxTokens) return 'over'
    if (totalTokens / maxTokens >= 0.8) return 'warn'
    return 'ok'
}

const RANDOMIZER_RE = /\|\|([^|]+(?:\|[^|]+)*)\|\|/g
const COMMENT_LINE_RE = /(?:^|\n)\s*#/

export function hasRandomizerSyntax(text: string): boolean {
    RANDOMIZER_RE.lastIndex = 0
    return RANDOMIZER_RE.test(text)
}

export function hasCommentSyntax(text: string): boolean {
    return COMMENT_LINE_RE.test(text)
}

/**
 * Expands `||a|b|c||` randomizer groups deterministically to their first branch
 * (matching NovelAI official web Tokenizer preview behavior).
 */
export function expandRandomizerFirstBranch(text: string): string {
    return text.replace(RANDOMIZER_RE, (_match, inner: string) => {
        const parts = inner.split('|')
        return parts[0] ?? ''
    })
}
