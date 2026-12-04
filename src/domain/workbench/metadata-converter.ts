/**
 * Pure converters from parsed image metadata into ADR-021 workbench models:
 * Scene (`SceneWorkbenchRecord` + settings/refs/size), Prompt Preset (`PromptPresetRecord`),
 * and Character (`WorkbenchCharacterRecord`).
 *
 * Dependencies: domain/* only (no lib/stores/Tauri).
 */

import {
    DEFAULT_NAI_IMAGE_MODEL,
    getNaiModelCapabilityEntry,
    type NaiNoiseScheduleId,
    type NaiPromptMode,
    type NaiQualityPresetId,
    type NaiSamplerId,
    type NaiUcPresetId,
} from '@/domain/generation/model-capability-table'
import {
    DEFAULT_LIBRARY_FOLDER_NAME,
    type CharacterPositionValue,
    type PromptFlowEntry,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type UcFlowEntry,
    type WorkbenchCharacterRecord,
    type WorkbenchParts,
    type WorkbenchRefImageItem,
} from './types'

export interface MetadataCharacterCaptionInput {
    readonly prompt: string
    readonly negativePrompt?: string
    readonly centers?: ReadonlyArray<{ readonly x: number; readonly y: number }>
}

export interface MetadataVibeInfoInput {
    readonly strength: number
    readonly informationExtracted: number
    readonly encoded?: string
}

export interface MetadataCharacterRefInput {
    readonly strength: number
    readonly fidelity?: number
    readonly informationExtracted?: number
    readonly referenceType?: string
}

export interface MetadataConvertInput {
    readonly prompt?: string
    readonly negativePrompt?: string
    readonly model?: string
    readonly mode?: NaiPromptMode
    readonly steps?: number
    readonly cfgScale?: number
    readonly cfgRescale?: number
    readonly seed?: number
    readonly sampler?: string
    readonly scheduler?: string
    readonly variety?: boolean
    readonly qualityToggle?: boolean
    readonly ucPreset?: number
    readonly transparentBackground?: boolean
    readonly width?: number
    readonly height?: number
    readonly useCoords?: boolean
    readonly characters?: readonly MetadataCharacterCaptionInput[]
    readonly strength?: number
    readonly noise?: number
    readonly sourceImagePath?: string
    readonly sourceImageName?: string
    readonly vibeTransferInfo?: readonly MetadataVibeInfoInput[]
    readonly encodedVibes?: readonly string[]
    readonly characterReferenceInfo?: readonly MetadataCharacterRefInput[]
    readonly promptParts?: {
        readonly base?: string
        readonly additional?: string
        readonly detail?: string
        readonly negative?: string
    }
}

export interface ConvertedSceneBundle {
    readonly name: string
    readonly workbench: SceneWorkbenchRecord
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly seed: number | null
    readonly i2iNoise: number | null
    readonly useCoords: boolean
}

function splitCommaTags(text: string): string[] {
    return text
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
}

function buildFlowFromPrompt(text: string, includeBase: boolean): PromptFlowEntry[] {
    const entries: PromptFlowEntry[] = includeBase ? [{ kind: 'base' }] : []
    for (const tag of splitCommaTags(text)) {
        entries.push({ kind: 'tag', text: tag })
    }
    return entries
}

function buildUcFlowFromText(text: string, includeGlobalUc: boolean): UcFlowEntry[] {
    const entries: UcFlowEntry[] = includeGlobalUc ? [{ kind: 'globalUc' }] : []
    for (const tag of splitCommaTags(text)) {
        entries.push({ kind: 'tag', text: tag })
    }
    return entries
}

function resolveSelectableModelId(rawModel: string | undefined): string {
    if (!rawModel) return DEFAULT_NAI_IMAGE_MODEL
    const direct = getNaiModelCapabilityEntry(rawModel)
    if (direct) return direct.id
    const lower = rawModel.toLowerCase()
    if (lower.includes('v5') || lower.includes('diffusion-5')) {
        if (lower.includes('curated')) return 'nai-diffusion-5-curated'
        if (lower.includes('medium')) return 'nai-diffusion-5-full-medium'
        return 'nai-diffusion-5-full'
    }
    if (lower.includes('v4.5') || lower.includes('4-5')) {
        return lower.includes('curated') ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full'
    }
    if (lower.includes('v4') || lower.includes('diffusion-4')) {
        return lower.includes('curated') ? 'nai-diffusion-4-curated-preview' : 'nai-diffusion-4-full'
    }
    return DEFAULT_NAI_IMAGE_MODEL
}

function getModelCapabilities(modelId: string) {
    return (getNaiModelCapabilityEntry(modelId) ?? getNaiModelCapabilityEntry(DEFAULT_NAI_IMAGE_MODEL)!).capabilities
}

function mapUcPresetNumber(modelId: string, raw: number | undefined): NaiUcPresetId {
    const isV3 = modelId.includes('diffusion-3') || modelId.includes('furry-3')
    if (isV3) {
        switch (raw) {
            case 0: return 'heavy'
            case 1: return 'light'
            case 2: return 'human-focus'
            case 3: return 'none'
            default: return 'heavy'
        }
    }
    switch (raw) {
        case 0: return 'heavy'
        case 1: return 'light'
        case 2: return 'furry-focus'
        case 3: return 'human-focus'
        case 4: return 'none'
        default: return 'heavy'
    }
}

function mapQualityToggle(raw: boolean | undefined): NaiQualityPresetId {
    return raw === false ? 'none' : 'standard'
}

function resolveValidSampler(modelId: string, raw: string | undefined): NaiSamplerId {
    const cap = getModelCapabilities(modelId)
    if (raw && (cap.samplers as readonly string[]).includes(raw)) {
        return raw as NaiSamplerId
    }
    return cap.defaultSampler
}

function resolveValidNoise(modelId: string, raw: string | undefined): NaiNoiseScheduleId {
    const cap = getModelCapabilities(modelId)
    if (raw && (cap.noiseSchedules as readonly string[]).includes(raw)) {
        return raw as NaiNoiseScheduleId
    }
    return cap.defaultNoiseSchedule
}

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0.5
    return Math.min(1, Math.max(0, Number(value.toFixed(3))))
}

function resolveCharacterPosition(
    useCoords: boolean,
    centers?: ReadonlyArray<{ readonly x: number; readonly y: number }>,
): CharacterPositionValue {
    if (!useCoords || !centers || centers.length === 0) return 'auto'
    const first = centers[0]
    if (!Number.isFinite(first.x) || !Number.isFinite(first.y)) return 'auto'
    return { x: clamp01(first.x), y: clamp01(first.y) }
}

/** Converts parsed external or NAI metadata into reusable Prompt Preset record. */
export function convertMetadataToPromptPreset(
    meta: MetadataConvertInput,
    options: {
        readonly id: string
        readonly name: string
        readonly folder?: string
        readonly nowIso?: string
    },
): PromptPresetRecord {
    const now = options.nowIso ?? new Date().toISOString()
    const prompt = meta.promptParts
        ? [meta.promptParts.base, meta.promptParts.additional, meta.promptParts.detail]
            .map(s => s?.trim() ?? '')
            .filter(Boolean)
            .join(', ')
        : (meta.prompt ?? '').trim()
    const uc = (meta.promptParts?.negative ?? meta.negativePrompt ?? '').trim()

    return {
        id: options.id,
        folder: options.folder?.trim() || DEFAULT_LIBRARY_FOLDER_NAME,
        name: options.name.trim() || '가져온 프리셋',
        prompt,
        uc,
        createdAt: now,
        updatedAt: now,
    }
}

/** Converts V4/V4.5/V5 character captions (or base prompt fallback) into WorkbenchCharacterRecord list. */
export function convertMetadataToWorkbenchCharacters(
    meta: MetadataConvertInput,
    options: {
        readonly idPrefix: string
        readonly namePrefix: string
        readonly folder?: string
        readonly nowIso?: string
    },
): WorkbenchCharacterRecord[] {
    const now = options.nowIso ?? new Date().toISOString()
    const folder = options.folder?.trim() || DEFAULT_LIBRARY_FOLDER_NAME
    const refs: WorkbenchRefImageItem[] = (meta.characterReferenceInfo ?? []).map((info, idx) => ({
        id: `${options.idPrefix}-ref-${idx + 1}`,
        name: `레퍼런스 ${idx + 1}`,
        referenceType: info.referenceType ?? 'character&style',
        strength: clamp01(info.strength),
        fidelity: clamp01(info.fidelity ?? info.informationExtracted ?? 1),
    }))

    const captions = meta.characters && meta.characters.length > 0
        ? meta.characters
        : [{ prompt: (meta.prompt ?? '').trim(), negativePrompt: (meta.negativePrompt ?? '').trim() }]

    return captions.map((cap, index) => {
        const prompt = cap.prompt.trim()
        const uc = (cap.negativePrompt ?? '').trim()
        return {
            id: `${options.idPrefix}-${index + 1}`,
            folder,
            name: captions.length === 1 ? options.namePrefix : `${options.namePrefix} ${index + 1}`,
            prompt,
            uc,
            flow: buildFlowFromPrompt(prompt, false),
            ucFlow: buildUcFlowFromText(uc, false),
            ucUnpacked: [],
            cover: '',
            precise: index === 0 && refs.length > 0,
            preciseStrength: index === 0 && refs.length > 0 ? (refs[0].strength ?? 0.6) : 0.6,
            refImages: index === 0 ? refs : [],
            createdAt: now,
            updatedAt: now,
        }
    })
}

/**
 * Converts parsed metadata into a complete ADR-021 SceneWorkbenchRecord + linked characters,
 * preserving coordinates (`useCoords` + `positions`), i2i (`strength`/`noise`), Vibe, and Precise Reference.
 */
export function convertMetadataToWorkbenchScene(
    meta: MetadataConvertInput,
    options: {
        readonly sceneId: string
        readonly presetId: string
        readonly name: string
        readonly characterFolder?: string
        readonly nowIso?: string
    },
): ConvertedSceneBundle {
    const now = options.nowIso ?? new Date().toISOString()
    const modelId = resolveSelectableModelId(meta.model)
    const cap = getModelCapabilities(modelId)

    const prompt = (meta.prompt ?? '').trim()
    const uc = (meta.negativePrompt ?? '').trim()
    const useCoords = meta.useCoords === true

    const characters = (meta.characters && meta.characters.length > 0)
        ? convertMetadataToWorkbenchCharacters(meta, {
            idPrefix: `${options.sceneId}-char`,
            namePrefix: `${options.name} 캐릭터`,
            folder: options.characterFolder,
            nowIso: now,
        })
        : []

    const positions: Record<string, CharacterPositionValue> = {}
    if (meta.characters) {
        characters.forEach((char, idx) => {
            positions[char.id] = resolveCharacterPosition(useCoords, meta.characters?.[idx]?.centers)
        })
    }

    const vibeImages: WorkbenchRefImageItem[] = (meta.vibeTransferInfo ?? []).map((info, idx) => ({
        id: `${options.sceneId}-vibe-${idx + 1}`,
        name: `Vibe ${idx + 1}`,
        strength: clamp01(info.strength),
        informationExtracted: clamp01(info.informationExtracted),
        ...(meta.encodedVibes?.[idx] ? { cacheKey: `inline-vibe:${idx}` } : {}),
    }))

    const preciseImages: WorkbenchRefImageItem[] = (meta.characterReferenceInfo ?? []).map((info, idx) => ({
        id: `${options.sceneId}-precise-${idx + 1}`,
        name: `Precise Ref ${idx + 1}`,
        referenceType: info.referenceType ?? 'character&style',
        strength: clamp01(info.strength),
        fidelity: clamp01(info.fidelity ?? info.informationExtracted ?? 1),
    }))

    const hasI2i = typeof meta.strength === 'number' && Number.isFinite(meta.strength)
    const i2iImages: WorkbenchRefImageItem[] = hasI2i && meta.sourceImagePath
        ? [{
            id: `${options.sceneId}-i2i-1`,
            name: meta.sourceImageName ?? '원본 이미지',
            filePath: meta.sourceImagePath,
            strength: clamp01(meta.strength!),
        }]
        : []

    const hasAttachedVibe = vibeImages.some(v => Boolean(v.cacheKey || v.filePath))
    const hasAttachedPrecise = preciseImages.some(p => Boolean(p.cacheKey || p.filePath))

    const own: WorkbenchParts = {
        settings: {
            model: modelId,
            mode: meta.mode ?? 'anime',
            quality: mapQualityToggle(meta.qualityToggle),
            transparent: Boolean(meta.transparentBackground && cap.transparentBackground),
            ucPreset: mapUcPresetNumber(modelId, meta.ucPreset),
            steps: Number.isFinite(meta.steps) ? Math.max(1, Math.min(50, Math.round(meta.steps!))) : cap.steps.defaultValue,
            guidance: Number.isFinite(meta.cfgScale) ? Number(meta.cfgScale!.toFixed(2)) : cap.cfgScale.defaultValue,
            sampler: resolveValidSampler(modelId, meta.sampler),
            noise: resolveValidNoise(modelId, meta.scheduler),
            variety: Boolean(meta.variety && cap.variety),
            rescale: Number.isFinite(meta.cfgRescale) ? Number(meta.cfgRescale!.toFixed(2)) : 0,
        },
        refs: {
            precise: hasAttachedPrecise,
            preciseStrength: preciseImages[0]?.strength ?? 0.6,
            preciseImages,
            vibe: hasAttachedVibe,
            vibeStrength: vibeImages[0]?.strength ?? 0.6,
            vibeImages,
            i2i: i2iImages.length > 0,
            i2iStrength: hasI2i ? clamp01(meta.strength!) : 0.7,
            i2iImages,
        },
        size: {
            width: Number.isFinite(meta.width) && meta.width! >= 64 ? Math.round(meta.width!) : 832,
            height: Number.isFinite(meta.height) && meta.height! >= 64 ? Math.round(meta.height!) : 1216,
        },
    }

    const workbench: SceneWorkbenchRecord = {
        sceneId: options.sceneId,
        presetId: options.presetId,
        flow: buildFlowFromPrompt(prompt, false),
        ucFlow: buildUcFlowFromText(uc, false),
        baseUnpacked: true,
        globalUcUnpacked: true,
        ucUnpacked: [],
        prompt,
        uc,
        characterIds: characters.map(c => c.id),
        positions,
        own,
        syncedDocumentRevision: 0,
        updatedAt: now,
    }

    return {
        name: options.name.trim() || '가져온 씬',
        workbench,
        characters,
        seed: typeof meta.seed === 'number' && Number.isFinite(meta.seed) ? Math.trunc(meta.seed) : null,
        i2iNoise: typeof meta.noise === 'number' && Number.isFinite(meta.noise) ? clamp01(meta.noise) : null,
        useCoords,
    }
}
