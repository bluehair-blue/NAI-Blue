/**
 * Single-source-of-truth capability normalization for workbench settings, characters,
 * and references (used identically by generation, SceneDocument projection, and reverse-sync).
 *
 * Dependencies: domain/generation/*, domain/workbench/types.ts only.
 * Interacts with: application/workbench/workbench-commands.ts, services/workbench/workbench-scene-generation.ts,
 * components/images/EditorBlock.tsx.
 * Why: guarantees V5 Full Medium fixed rules, V4/V4.5/V5 reference rules, and strength clamps
 * stay consistent across UI, generation snapshots, and MCP projections while preserving saved user edits.
 */

import {
    getNaiModelCapabilityEntry,
    isNovelAiMediumModelId,
    type NaiModelCapabilityEntry,
    type NaiNoiseScheduleId,
    type NaiQualityPresetId,
    type NaiSamplerId,
    type NaiUcPresetId,
} from '@/domain/generation/model-capability-table'
import {
    defaultPreferSameOutfit,
    preciseReferenceCaption,
    PRECISE_REFERENCE_TYPES,
    supportsPreferSameOutfit,
    type PreciseReferenceCaption,
    type PreciseReferenceType,
} from '@/domain/generation/precise-reference'
import type {
    WorkbenchCharacterRecord,
    WorkbenchRefImageItem,
    WorkbenchRefsPart,
    WorkbenchSettingsPart,
} from './types'

export interface NormalizedWorkbenchSettings {
    readonly entry: NaiModelCapabilityEntry
    readonly model: string
    readonly mode: 'anime' | 'furry'
    readonly quality: NaiQualityPresetId
    readonly transparent: boolean
    readonly ucPreset: NaiUcPresetId
    readonly steps: number
    readonly guidance: number
    readonly sampler: NaiSamplerId
    readonly noise: NaiNoiseScheduleId
    readonly variety: boolean
    readonly rescale: number
    readonly suppressCustomUc: boolean
    readonly isMedium: boolean
}

function clampRange(value: number, min: number, max: number, step: number): number {
    if (!Number.isFinite(value)) return min
    const clamped = Math.max(min, Math.min(max, value))
    const decimals = String(step).includes('.') ? String(step).split('.')[1].length : 0
    return Number(clamped.toFixed(decimals))
}

/**
 * Computes effective wire-valid settings for a model WITHOUT mutating the stored record,
 * so switching back from V5 Full Medium restores the user's saved UC, steps, sampler, and rescale.
 */
export function normalizeWorkbenchSettingsForModel(
    settings: WorkbenchSettingsPart,
): NormalizedWorkbenchSettings {
    const entry = getNaiModelCapabilityEntry(settings.model)
        ?? getNaiModelCapabilityEntry('nai-diffusion-4-5-full')!
    const caps = entry.capabilities
    const isMedium = isNovelAiMediumModelId(entry.id)

    const quality: NaiQualityPresetId = caps.qualityPresets.includes(settings.quality)
        ? settings.quality
        : (caps.qualityPresets[0] ?? 'standard')

    const ucPreset: NaiUcPresetId = isMedium
        ? 'heavy'
        : (caps.ucPresets.includes(settings.ucPreset) ? settings.ucPreset : (caps.ucPresets[0] ?? 'heavy'))

    const steps = caps.steps.editable
        ? Math.round(clampRange(settings.steps, caps.steps.min, caps.steps.max, caps.steps.step))
        : caps.steps.defaultValue

    const guidance = clampRange(
        settings.guidance,
        caps.cfgScale.min,
        caps.cfgScale.max,
        caps.cfgScale.step,
    )

    const rescale = caps.cfgRescale.editable
        ? clampRange(settings.rescale, caps.cfgRescale.min, caps.cfgRescale.max, caps.cfgRescale.step)
        : caps.cfgRescale.defaultValue

    const sampler: NaiSamplerId = caps.samplers.includes(settings.sampler)
        ? settings.sampler
        : caps.defaultSampler

    const noise: NaiNoiseScheduleId = caps.noiseScheduleVisible && caps.noiseSchedules.includes(settings.noise)
        ? settings.noise
        : caps.defaultNoiseSchedule

    return {
        entry,
        model: entry.id,
        mode: caps.animeFurryMode ? settings.mode : 'anime',
        quality,
        transparent: caps.transparentBackground ? settings.transparent : false,
        ucPreset,
        steps,
        guidance,
        sampler,
        noise,
        variety: caps.variety ? settings.variety : false,
        rescale,
        suppressCustomUc: !caps.customUc,
        isMedium,
    }
}

export function normalizePreciseReferenceTypeForModel(
    rawType: string | undefined,
    allowOutfit: boolean,
): PreciseReferenceType {
    const candidate = PRECISE_REFERENCE_TYPES.includes(rawType as PreciseReferenceType)
        ? (rawType as PreciseReferenceType)
        : 'character&style'
    if (candidate === 'outfit' && !allowOutfit) return 'character&style'
    return candidate
}

export interface NormalizedPreciseRefEntry {
    readonly item: WorkbenchRefImageItem
    readonly referenceType: PreciseReferenceType
    readonly preferSameOutfit: boolean
    readonly wireCaption: PreciseReferenceCaption
    readonly strength: number
    readonly fidelity: number
}

export interface NormalizedVibeRefEntry {
    readonly item: WorkbenchRefImageItem
    readonly strength: number
    readonly informationExtracted: number
}

export interface NormalizedI2iRefEntry {
    readonly item: WorkbenchRefImageItem
    readonly strength: number
    readonly noise: number
}

export interface NormalizedWorkbenchRefs {
    readonly precise: readonly NormalizedPreciseRefEntry[]
    readonly vibe: readonly NormalizedVibeRefEntry[]
    readonly vibeNormalizeStrength: boolean
    readonly i2i: NormalizedI2iRefEntry | null
    readonly vibeBlockedByPrecise: boolean
}

export const MAX_PRECISE_REFERENCES_PER_REQUEST = 10

export interface MergedSceneRefsResult {
    readonly refs: WorkbenchRefsPart
    readonly truncatedPreciseCount: number
}

/**
 * Merges scene-level Precise References with enabled Precise References from connected
 * active characters BEFORE model normalization, so V4 omission, V4.5 Vibe exclusivity
 * (`vibeBlockedByPrecise`), strength/fidelity clamping, and Anlas cost estimation all
 * run through one single source of truth.
 *
 * Precedence: scene-level refs come first; character refs are appended in scene `characterIds`
 * order (already sliced to `maxCharacters`). Duplicates by `assetId ?? filePath ?? id` keep
 * the first occurrence so a scene-level override wins over a character default.
 */
export function mergeEffectiveSceneRefs(
    sceneRefs: WorkbenchRefsPart,
    connectedCharacters: readonly Pick<WorkbenchCharacterRecord, 'precise' | 'preciseStrength' | 'refImages'>[],
    maxPreciseReferences = MAX_PRECISE_REFERENCES_PER_REQUEST,
): MergedSceneRefsResult {
    const combined: WorkbenchRefImageItem[] = []
    const seenKeys = new Set<string>()

    const pushIfUnique = (item: WorkbenchRefImageItem, fallbackStrength: number) => {
        if (item.enabled === false) return
        const resolvedStrength = item.strength ?? fallbackStrength
        const baseId = item.assetId
            ? `asset:${item.assetId}`
            : item.filePath
                ? `file:${item.filePath.toLowerCase()}`
                : `id:${item.id}`
        const dedupeKey = `${baseId}|${item.referenceType ?? 'character&style'}|${resolvedStrength.toFixed(2)}`
        if (seenKeys.has(dedupeKey)) return
        seenKeys.add(dedupeKey)
        combined.push({
            ...item,
            strength: resolvedStrength,
        })
    }

    if (sceneRefs.precise) {
        for (const item of sceneRefs.preciseImages) {
            pushIfUnique(item, sceneRefs.preciseStrength)
        }
    }

    for (const char of connectedCharacters) {
        if (!char.precise) continue
        for (const item of char.refImages) {
            pushIfUnique(item, char.preciseStrength)
        }
    }

    const capped = combined.slice(0, maxPreciseReferences)
    const truncatedPreciseCount = Math.max(0, combined.length - capped.length)

    return {
        refs: {
            ...sceneRefs,
            precise: capped.length > 0,
            preciseImages: capped,
        },
        truncatedPreciseCount,
    }
}

/**
 * Filters and clamps all active references against the target model's capability table:
 * - V5 hides/drops Vibe Transfer
 * - V4 hides/drops Precise Reference
 * - V4.5 hides/suppresses Vibe Transfer when Precise Reference is active with attached images
 * - Clamps Precise Reference strength to model `strengthMax` (0..1 on V4.5, 0..5 on V5)
 * - Maps `outfit` -> `character&style` on non-outfit models
 */
export function normalizeWorkbenchRefsForModel(
    refs: WorkbenchRefsPart,
    modelId: string,
): NormalizedWorkbenchRefs {
    const entry = getNaiModelCapabilityEntry(modelId)
        ?? getNaiModelCapabilityEntry('nai-diffusion-4-5-full')!
    const caps = entry.capabilities
    const preciseRules = caps.preciseReferenceRules

    const activePreciseRaw = caps.preciseReference && preciseRules && refs.precise
        ? refs.preciseImages.filter(item => item.enabled !== false)
        : []

    const precise: NormalizedPreciseRefEntry[] = preciseRules
        ? activePreciseRaw.map(item => {
            const refType = normalizePreciseReferenceTypeForModel(item.referenceType, preciseRules.outfit)
            const preferSameOutfit = preciseRules.outfit && supportsPreferSameOutfit(refType)
                ? (item.preferSameOutfit ?? defaultPreferSameOutfit(refType))
                : defaultPreferSameOutfit(refType)
            const wireCaption = preciseReferenceCaption(refType, preferSameOutfit)
            const rawStrength = item.strength ?? refs.preciseStrength
            const strength = clampRange(rawStrength, 0, preciseRules.strengthMax, 0.05)
            const fidelity = preciseRules.fidelity
                ? clampRange(item.fidelity ?? 1, 0, 1, 0.05)
                : 0
            return {
                item,
                referenceType: refType,
                preferSameOutfit,
                wireCaption,
                strength,
                fidelity,
            }
        })
        : []

    const vibeBlockedByPrecise = caps.vibeTransfer && precise.length > 0
    const vibe: NormalizedVibeRefEntry[] = caps.vibeTransfer && !vibeBlockedByPrecise && refs.vibe
        ? refs.vibeImages
            .filter(item => item.enabled !== false)
            .map(item => ({
                item,
                strength: clampRange(item.strength ?? refs.vibeStrength, 0.01, 1, 0.01),
                informationExtracted: clampRange(item.informationExtracted ?? 0.7, 0.01, 1, 0.01),
            }))
        : []

    const i2iItem = caps.imageToImage && refs.i2i
        ? (refs.i2iImages.find(item => item.enabled !== false) ?? null)
        : null
    const i2i: NormalizedI2iRefEntry | null = i2iItem
        ? {
            item: i2iItem,
            strength: clampRange(i2iItem.strength ?? refs.i2iStrength, 0.01, 0.99, 0.01),
            noise: clampRange(refs.i2iNoise ?? 0, 0, 0.99, 0.01),
        }
        : null

    return {
        precise,
        vibe,
        vibeNormalizeStrength: refs.vibeNormalizeStrength ?? true,
        i2i,
        vibeBlockedByPrecise,
    }
}
