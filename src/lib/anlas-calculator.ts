import {
    isNovelAiV5ModelId,
    resolveNaiPricingProfile,
} from '@/domain/generation/model-capability-table'
import type { AnlasPricingBasis } from '@/domain/queue/anlas-cost-consent'

export const OPUS_FREE_PIXEL_LIMIT = 1_048_576
export const OPUS_FREE_STEPS_LIMIT = 28
export const MAX_BILLABLE_PIXEL_LIMIT = 3_145_728

const BASE_COST_PER_PIXEL = 2.951823174884865e-6
const STEP_COST_PER_PIXEL = 5.753298233447344e-7
const V5_PAID_COST_MULTIPLIER = 1.5
// Empirically matched against the 2026-12-01 NovelAI official web V5 Full Medium
// paid samples (14 fixed steps: 832x1216 -> 15, 1024x1536 -> 22, 1088x1920 -> 29).
const V5_MEDIUM_COST_MULTIPLIER = 1.26
const V5_MEDIUM_FIXED_STEPS = 14

export const VIBE_ENCODE_ANLAS_COST = 2
export const VIBE_EXTRA_SURCHARGE_THRESHOLD = 4
export const VIBE_EXTRA_SURCHARGE_PER_IMAGE = 2
export const PRECISE_REFERENCE_ANLAS_COST = 5
export const DIRECTOR_TOOL_BASE_UNIT_PER_MP = 20

export type DirectorToolCostKind =
    | 'bg-removal'
    | 'lineart'
    | 'sketch'
    | 'colorize'
    | 'emotion'
    | 'declutter'
    | 'pixel-snap'

function isV5AnlasModel(model: string): boolean {
    return isNovelAiV5ModelId(model) || model.startsWith('nai-diffusion-5-')
}

export interface BaseGenerationAnlasInput {
    readonly model: string
    readonly width: number
    readonly height: number
    readonly steps: number
    /** Number of samples in one NovelAI request, not the number of queued requests. */
    readonly imageCount: number
    readonly pricingBasis: AnlasPricingBasis
    /**
     * Explicit proof from the live subscription quota check that the Opus V5
     * free allowance currently has remaining capacity (> 0%). Undefined/false
     * conservatively falls back to paid pricing so unverified quotes never
     * under-estimate a billable request.
     */
    readonly v5OpusAllowanceAvailable?: boolean
    /** Total Vibe Transfer reference count attached to this request. */
    readonly vibeCount?: number
    /** Subset of attached Vibe references that still require 2-Anlas encoding. */
    readonly unencodedVibeCount?: number
    /** Number of Precise Reference images attached (+5 Anlas each). */
    readonly preciseReferenceCount?: number
    /** Flags for i2i/inpaint/enhance (V4/V4.5 paid i2i calibrated live; V5/inpaint/enhance stay conservative). */
    readonly isImageToImage?: boolean
    readonly isInpaint?: boolean
    readonly isEnhance?: boolean
    readonly strength?: number
}

export function resolveAnlasPricingBasis(input: {
    readonly model: string
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable?: boolean
}): AnlasPricingBasis {
    if (!input.activeCredentialsAreOpus) return 'paid'
    if (isV5AnlasModel(input.model)) {
        return input.v5OpusAllowanceAvailable === true ? 'all-active-opus' : 'paid'
    }
    return 'all-active-opus'
}

function assertPositiveSafeInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`${name} must be a positive safe integer`)
    }
}

function assertNonNegativeSafeInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`${name} must be a non-negative safe integer`)
    }
}

/**
 * Estimates NovelAI image-generation cost including V4/V4.5/V5(High/Curated/Medium),
 * Vibe Transfer (encoding + 5th+ surcharge), Precise Reference (+5/image),
 * V4/V4.5 calibrated paid i2i strength scaling, and conservative upper bounds for V5 i2i/inpaint/enhance.
 */
export function calculateAnlasCost(input: BaseGenerationAnlasInput): number {
    const {
        model,
        width,
        height,
        steps,
        imageCount,
        pricingBasis,
        v5OpusAllowanceAvailable,
        vibeCount = 0,
        unencodedVibeCount = 0,
        preciseReferenceCount = 0,
    } = input
    if (typeof model !== 'string' || model.trim().length === 0) {
        throw new TypeError('model must be a non-empty string')
    }
    assertPositiveSafeInteger(width, 'width')
    assertPositiveSafeInteger(height, 'height')
    assertPositiveSafeInteger(steps, 'steps')
    assertPositiveSafeInteger(imageCount, 'imageCount')
    assertNonNegativeSafeInteger(vibeCount, 'vibeCount')
    assertNonNegativeSafeInteger(unencodedVibeCount, 'unencodedVibeCount')
    assertNonNegativeSafeInteger(preciseReferenceCount, 'preciseReferenceCount')
    if (unencodedVibeCount > vibeCount && vibeCount > 0) {
        throw new RangeError('unencodedVibeCount cannot exceed vibeCount')
    }
    if (pricingBasis !== 'all-active-opus' && pricingBasis !== 'paid') {
        throw new TypeError('pricingBasis must be all-active-opus or paid')
    }

    const pixels = width * height
    if (!Number.isSafeInteger(pixels)) {
        throw new RangeError('resolution and steps exceed the safe estimation range')
    }

    const pricingProfile = resolveNaiPricingProfile(model)
    const effectiveSteps = pricingProfile === 'v5-medium' ? V5_MEDIUM_FIXED_STEPS : steps
    // Enhance MAX targets 3MP output; estimate conservatively at 3MP and never Opus-free until Phase 9 calibration.
    const effectivePixels = input.isEnhance === true ? MAX_BILLABLE_PIXEL_LIMIT : pixels
    const billablePixels = Math.min(effectivePixels, MAX_BILLABLE_PIXEL_LIMIT)
    const floatingBaseEstimate = BASE_COST_PER_PIXEL * billablePixels
        + STEP_COST_PER_PIXEL * billablePixels * effectiveSteps
    // Phase 5 live NovelAI calibration (2026-12-05): V4/V4.5 paid img2img scales base cost by
    // strength (V4.5 Full 832x1216 29 steps strength=0.7 billed 14 Anlas vs 20 full base).
    // Phase 14 live calibration (2026-12-07): V5 Full Enhance MAX (832x1216 -> 3MP, 23 steps,
    // strength=0.40) billed 30 Anlas vs 77 full 3MP base (conservative estimate: 32 Anlas).
    // Apply a 0.25 floor for Enhance MAX until ultra-low strength billing is calibrated live.
    const applyStrengthMultiplier = (
        (input.isEnhance === true)
        || (pricingProfile !== 'v5-standard'
            && pricingProfile !== 'v5-medium'
            && input.isImageToImage === true
            && input.isInpaint !== true)
    )
        && typeof input.strength === 'number'
        && Number.isFinite(input.strength)
    const minStrengthFloor = input.isEnhance === true ? 0.25 : 0.01
    const i2iStrengthMultiplier = applyStrengthMultiplier
        ? Math.max(minStrengthFloor, Math.min(1, input.strength!))
        : 1
    const v4PaidUnit = Math.max(2, Math.ceil(floatingBaseEstimate * i2iStrengthMultiplier))
    const paidUnit = pricingProfile === 'v5-medium'
        ? Math.max(2, Math.ceil(floatingBaseEstimate * V5_MEDIUM_COST_MULTIPLIER))
        : pricingProfile === 'v5-standard'
            ? Math.max(2, Math.ceil(v4PaidUnit * V5_PAID_COST_MULTIPLIER))
            : v4PaidUnit
    if (!Number.isSafeInteger(paidUnit)) {
        throw new RangeError('estimated Anlas exceeds the safe integer range')
    }

    // Trust a pricingBasis already resolved by resolveAnlasPricingBasis unless the caller
    // explicitly passes v5OpusAllowanceAvailable to re-verify or downgrade V5 Opus allowance.
    const effectivePricingBasis = v5OpusAllowanceAvailable === undefined
        ? pricingBasis
        : resolveAnlasPricingBasis({
            model,
            activeCredentialsAreOpus: pricingBasis === 'all-active-opus',
            v5OpusAllowanceAvailable,
        })
    const opusFreeFirstImage = effectivePricingBasis === 'all-active-opus'
        && input.isEnhance !== true
        && effectivePixels <= OPUS_FREE_PIXEL_LIMIT
        && effectiveSteps <= OPUS_FREE_STEPS_LIMIT

    const baseGenerationCost = paidUnit * (imageCount - Number(opusFreeFirstImage))
    const totalVibes = Math.max(vibeCount, unencodedVibeCount)
    const vibeCost = calculateVibeEncodeAnlasCost(unencodedVibeCount)
        + Math.max(0, totalVibes - VIBE_EXTRA_SURCHARGE_THRESHOLD) * VIBE_EXTRA_SURCHARGE_PER_IMAGE * imageCount
    const preciseRefCost = preciseReferenceCount * PRECISE_REFERENCE_ANLAS_COST * imageCount
    const total = baseGenerationCost + vibeCost + preciseRefCost

    if (!Number.isSafeInteger(total)) {
        throw new RangeError('estimated Anlas exceeds the safe integer range')
    }
    return total
}

export interface GenerationParamsCostLike {
    readonly model: string
    readonly width: number
    readonly height: number
    readonly steps: number
    readonly sourceImage?: string
    readonly mask?: string
    readonly upscaledEnhance?: boolean
    readonly strength?: number
    readonly charImages?: readonly string[]
    readonly vibeImages?: readonly string[]
    readonly preEncodedVibes?: readonly (string | null | undefined)[]
}

export function calculateGenerationParamsAnlasCost(
    params: GenerationParamsCostLike,
    pricingBasis: AnlasPricingBasis,
    v5OpusAllowanceAvailable?: boolean,
): number {
    const vibeImages = params.vibeImages ?? []
    const vibeCount = vibeImages.length
    const unencodedVibeCount = vibeCount === 0
        ? 0
        : vibeImages.filter((_, index) => !params.preEncodedVibes?.[index]).length
    const preciseReferenceCount = params.charImages?.length ?? 0
    return calculateAnlasCost({
        model: params.model,
        width: params.width,
        height: params.height,
        steps: params.steps,
        imageCount: 1,
        pricingBasis,
        ...(v5OpusAllowanceAvailable === undefined ? {} : { v5OpusAllowanceAvailable }),
        vibeCount,
        unencodedVibeCount,
        preciseReferenceCount,
        isImageToImage: Boolean(params.sourceImage),
        isInpaint: Boolean(params.mask),
        isEnhance: params.upscaledEnhance === true,
        ...(params.strength === undefined ? {} : { strength: params.strength }),
    })
}

export function calculateVibeEncodeAnlasCost(unencodedCount: number): number {
    assertNonNegativeSafeInteger(unencodedCount, 'unencodedCount')
    return unencodedCount * VIBE_ENCODE_ANLAS_COST
}

export interface DirectorToolAnlasInput {
    readonly tool: DirectorToolCostKind
    readonly width: number
    readonly height: number
    readonly pricingBasis: AnlasPricingBasis
}

/**
 * Matches all 28 official web Director Tools display cost samples (2026-12-01):
 * - pixel-snap: always 0 Anlas
 * - bg-removal: baseUnit * 3 + 5 (65 displayed at <= 1024x1024, 185 at 1536x2048; no Opus waiver;
 *   note: live 512x512 server charge observed at 20 Anlas on 2026-12-06, so 65 is a safe upper bound)
 * - lineart / sketch / colorize / emotion / declutter: 0 on Opus at <= 1024x1024,
 *   otherwise baseUnit (20 at <= 1024x1024, 60 at 1536x2048).
 */
export function calculateDirectorToolAnlasCost(input: DirectorToolAnlasInput): number {
    assertPositiveSafeInteger(input.width, 'width')
    assertPositiveSafeInteger(input.height, 'height')
    if (input.pricingBasis !== 'all-active-opus' && input.pricingBasis !== 'paid') {
        throw new TypeError('pricingBasis must be all-active-opus or paid')
    }
    if (input.tool === 'pixel-snap') return 0

    const pixels = input.width * input.height
    if (!Number.isSafeInteger(pixels)) {
        throw new RangeError('resolution exceeds the safe estimation range')
    }
    const billablePixels = Math.max(OPUS_FREE_PIXEL_LIMIT, Math.min(pixels, MAX_BILLABLE_PIXEL_LIMIT))
    const baseUnit = Math.ceil((billablePixels / OPUS_FREE_PIXEL_LIMIT) * DIRECTOR_TOOL_BASE_UNIT_PER_MP)

    if (input.tool === 'bg-removal') {
        return baseUnit * 3 + 5
    }
    if (input.pricingBasis === 'all-active-opus' && pixels <= OPUS_FREE_PIXEL_LIMIT) {
        return 0
    }
    return baseUnit
}

export interface UpscaleAnlasInput {
    readonly width: number
    readonly height: number
}

/**
 * Conservative upscale estimate grounded in the 2026-12-01 official web
 * observation (1 Anlas at <= 1024x1024). Above 1MP remains a conservative upper
 * bound until Phase 9 live calibration.
 */
export function calculateUpscaleAnlasCost(input: UpscaleAnlasInput): number {
    assertPositiveSafeInteger(input.width, 'width')
    assertPositiveSafeInteger(input.height, 'height')
    const pixels = input.width * input.height
    if (!Number.isSafeInteger(pixels)) {
        throw new RangeError('resolution exceeds the safe estimation range')
    }
    if (pixels <= OPUS_FREE_PIXEL_LIMIT) return 1
    const billablePixels = Math.min(pixels, MAX_BILLABLE_PIXEL_LIMIT)
    return Math.max(1, Math.ceil((billablePixels / OPUS_FREE_PIXEL_LIMIT) * 7))
}
