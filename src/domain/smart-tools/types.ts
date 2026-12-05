/**
 * Pure domain types for Phase 9 Smart Tools workbench (13 tools, 4 groups).
 *
 * Dependencies: anlas-cost-consent (pure domain).
 * Interacts with: domain/smart-tools/catalog.ts, inpaint-geometry.ts, pixel-snap.ts,
 *                 services/smart-tools-runtime.ts, components/tools/*.
 */

import type { AnlasPricingBasis } from '@/domain/queue/anlas-cost-consent'

export type SmartToolId =
    | 'inpaint'
    | 'i2i'
    | 'mosaic'
    | 'upscale'
    | 'enhance'
    | 'lineart'
    | 'sketch'
    | 'colorize'
    | 'emotion'
    | 'declutter'
    | 'pixel-snap'
    | 'bg-removal'
    | 'style'

export type SmartToolGroupId = 'fix' | 'upscale' | 'transform' | 'extract'

export type SmartToolStageView = 'side' | 'after' | 'source'

export type PixelSnapPalettizeMode = 'off' | 'auto' | 'custom'

/** Exact 24 official NovelAI Director Tools Emotion options (2026-12-01 verified). */
export const OFFICIAL_EMOTIONS = [
    'neutral',
    'happy',
    'sad',
    'angry',
    'scared',
    'surprised',
    'tired',
    'excited',
    'nervous',
    'thinking',
    'confused',
    'shy',
    'disgusted',
    'smug',
    'bored',
    'laughing',
    'irritated',
    'aroused',
    'embarrassed',
    'worried',
    'love',
    'determined',
    'hurt',
    'playful',
] as const

export type OfficialEmotionId = (typeof OFFICIAL_EMOTIONS)[number]

/** Exact 6 official NovelAI Emotion strength stepper levels mapped to API `defry` 0..5. */
export const OFFICIAL_EMOTION_STRENGTHS = [
    { defry: 0, label: 'Normal', ko: '보통' },
    { defry: 1, label: 'Slightly Weak', ko: '약간 약하게' },
    { defry: 2, label: 'Weak', ko: '약하게' },
    { defry: 3, label: 'Even Weaker', ko: '더 약하게' },
    { defry: 4, label: 'Very Weak', ko: '매우 약하게' },
    { defry: 5, label: 'Weakest', ko: '가장 약하게' },
] as const

export interface SmartToolCanvasExpand {
    readonly top: number
    readonly bottom: number
    readonly left: number
    readonly right: number
}

export interface SmartToolInpaintOptions {
    readonly prompt: string
    readonly negativePrompt: string
    readonly model: string
    readonly steps: number
    readonly cfgScale: number
    readonly strength: number
    readonly noise: number
    readonly brush: number
    readonly eraser: boolean
    readonly focusedInpaint: boolean
    readonly expand: SmartToolCanvasExpand
}

export interface SmartToolI2iOptions {
    readonly prompt: string
    readonly negativePrompt: string
    readonly model: string
    readonly steps: number
    readonly cfgScale: number
    readonly strength: number
    readonly noise: number
}

export interface SmartToolMosaicOptions {
    readonly brush: number
    readonly pixelSize: number
}

export interface SmartToolEnhanceOptions {
    readonly prompt: string
    readonly negativePrompt: string
    readonly model: string
    readonly steps: number
    readonly strength: number
    readonly noise: number
}

export interface SmartToolColorizeOptions {
    readonly prompt: string
    readonly defry: number
}

export interface SmartToolEmotionOptions {
    readonly emotion: OfficialEmotionId
    readonly defry: number
    readonly prompt: string
}

export interface SmartToolPixelSnapOptions {
    readonly palettize: PixelSnapPalettizeMode
    readonly colors: number
    readonly avoidOverRefining: boolean
    readonly upscale: boolean
}

export interface SmartToolOptionsById {
    readonly inpaint: SmartToolInpaintOptions
    readonly i2i: SmartToolI2iOptions
    readonly mosaic: SmartToolMosaicOptions
    readonly upscale: Record<string, never>
    readonly enhance: SmartToolEnhanceOptions
    readonly lineart: Record<string, never>
    readonly sketch: Record<string, never>
    readonly colorize: SmartToolColorizeOptions
    readonly emotion: SmartToolEmotionOptions
    readonly declutter: Record<string, never>
    readonly 'pixel-snap': SmartToolPixelSnapOptions
    readonly 'bg-removal': Record<string, never>
    readonly style: Record<string, never>
}

export interface SmartToolDefinition {
    readonly id: SmartToolId
    readonly group: SmartToolGroupId
    readonly groupLabel: string
    readonly name: string
    readonly badge?: 'Anlas' | '외부' | '로컬'
    readonly note: string
    readonly paintable: boolean
    readonly remoteExternal: boolean
    readonly usesNovelAi: boolean
    readonly producesImage: boolean
}

export interface SmartToolImageVariant {
    readonly id: string
    readonly label: string
    readonly src: string
    readonly width: number
    readonly height: number
    readonly savedPath: string | null
    readonly imageId: string | null
    readonly saveError?: string | null
}

export interface SmartToolTrailStep {
    readonly id: string
    readonly label: string
    readonly toolId: SmartToolId | 'source'
    readonly name: string
    readonly src: string
    readonly width: number
    readonly height: number
    readonly fromIndex: number
    readonly fromVariantId?: string | null
    readonly savedPath: string | null
    readonly imageId: string | null
    readonly variants?: readonly SmartToolImageVariant[]
    readonly activeVariantId?: string | null
    readonly createdAt: number
}

export interface SmartToolStyleTag {
    readonly label: string
    readonly score: number | null
}

export interface SmartToolCostQuote {
    readonly toolId: SmartToolId
    readonly estimatedAnlas: number
    readonly isUpperBound: boolean
    readonly pricingBasis: AnlasPricingBasis
    readonly sendWidth: number
    readonly sendHeight: number
    readonly eligible: boolean
    readonly blockedReason: string | null
    readonly badgeText: string
}
