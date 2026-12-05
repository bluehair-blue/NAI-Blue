/**
 * Pure history settings loader, pre-merge prompt stripper, and editor-match comparator.
 *
 * Dependencies: domain/generation/*, domain/workbench/* only (zero services/UI imports).
 * Interacts with: HistoryBlock, ImagesPage runtime commands, unit tests.
 * Why: ensures loading settings from History excludes seed (separate `S` action),
 * prevents duplicate quality tags / UC presets, and accurately flags `현재 편집과 같음`.
 */

import {
    getNaiModelCapabilityEntry,
    type NaiNoiseScheduleId,
    type NaiPromptMode,
    type NaiQualityPresetId,
    type NaiSamplerId,
    type NaiUcPresetId,
} from '@/domain/generation/model-capability-table'
import { normalizeWorkbenchSettingsForModel } from './model-normalization'
import type {
    SceneWorkbenchRecord,
    WorkbenchParts,
    WorkbenchSettingsPart,
    WorkbenchSizePart,
    WorkbenchStateDocument,
} from './types'

/** Pure domain projection of an indexed image's generation metadata (decoupled from service types). */
export interface HistoryImageMetadataInput {
    readonly model?: string | null
    readonly prompt?: string | null
    readonly negativePrompt?: string | null
    readonly width?: number | null
    readonly height?: number | null
    readonly steps?: number | null
    readonly cfgScale?: number | null
    readonly cfgRescale?: number | null
    readonly sampler?: string | null
    readonly noiseSchedule?: string | null
    readonly variety?: boolean | null
    readonly qualityPreset?: NaiQualityPresetId | null
    readonly promptMode?: NaiPromptMode | null
    readonly transparentBackground?: boolean | null
    readonly ucPreset?: NaiUcPresetId | null
    readonly seed?: number | null
}

const KNOWN_QUALITY_SUFFIXES: readonly string[] = [
    ', very aesthetic, masterpiece, no text',
    ', very aesthetic, amazing quality, no text',
    ', masterpiece, best quality, very aesthetic, absurdres',
    ', location, very aesthetic, masterpiece, no text',
    ', no text, best quality, very aesthetic, absurdres',
    'very aesthetic, masterpiece, no text',
    'very aesthetic, amazing quality, no text',
]

function normalizeCompareText(value: string | null | undefined): string {
    return (value ?? '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .join('\n')
        .trim()
}

/**
 * Strips wire-injected quality suffixes, `transparent background`, and `fur dataset, ` prefix
 * from a saved metadata prompt so reloading into the editor never duplicates them.
 */
export function stripWirePromptDecorations(rawPrompt: string): {
    readonly cleanPrompt: string
    readonly detectedFurry: boolean
    readonly detectedTransparent: boolean
    readonly detectedQuality: NaiQualityPresetId | null
} {
    let text = rawPrompt.trim()
    let detectedFurry = false
    let detectedTransparent = false
    let detectedQuality: NaiQualityPresetId | null = null

    if (/^fur dataset\s*,\s*/i.test(text)) {
        detectedFurry = true
        text = text.replace(/^fur dataset\s*,\s*/i, '').trim()
    } else if (/^fur dataset$/i.test(text)) {
        detectedFurry = true
        text = ''
    }

    for (const suffix of KNOWN_QUALITY_SUFFIXES) {
        if (text.toLowerCase().endsWith(suffix.toLowerCase())) {
            detectedQuality = suffix.includes('amazing quality') ? 'light' : 'standard'
            text = text.slice(0, text.length - suffix.length).trim().replace(/,\s*$/, '').trim()
            break
        }
    }

    if (/,\s*transparent background$/i.test(text)) {
        detectedTransparent = true
        text = text.replace(/,\s*transparent background$/i, '').trim()
    } else if (/^transparent background$/i.test(text)) {
        detectedTransparent = true
        text = ''
    }

    return { cleanPrompt: text, detectedFurry, detectedTransparent, detectedQuality }
}

/** Strips known NovelAI UC preset header prefixes when comparing or loading wire UC. */
export function stripWireUcPresetPrefix(rawUc: string): string {
    let text = rawUc.trim()
    // Strip standard Heavy/Light/Human/Furry Focus leading markers conservatively only when followed by ", "
    const knownLeadingPrefixes = [
        'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
        'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
        'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
        'lowres, artistic error, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks',
    ]
    const lower = text.toLowerCase()
    for (const prefix of knownLeadingPrefixes) {
        if (lower === prefix) return ''
        if (lower.startsWith(`${prefix}, `)) {
            text = text.slice(prefix.length + 2).trim()
            break
        }
        if (lower.startsWith(`${prefix},`)) {
            text = text.slice(prefix.length + 1).trim()
            break
        }
    }
    return text
}

export interface HistoryLoadPatchResult {
    readonly nextSettings: WorkbenchSettingsPart
    readonly nextSize: WorkbenchSizePart
    readonly nextPromptText: string | null
    readonly nextUcText: string | null
    readonly applySettingsToShared: boolean
    readonly applySizeToShared: boolean
}

/**
 * Computes the settings + size + prompt/UC patch for "이 설정으로 편집".
 * Explicitly excludes `seed` (applied separately via `S`).
 */
export function buildHistorySettingsPatch(input: {
    readonly metadata: HistoryImageMetadataInput
    readonly currentSettings: WorkbenchSettingsPart
    readonly currentSize: WorkbenchSizePart
    readonly pins: WorkbenchStateDocument['pins']
}): HistoryLoadPatchResult {
    const { metadata, currentSettings, currentSize, pins } = input
    const strippedPrompt = metadata.prompt !== undefined && metadata.prompt !== null
        ? stripWirePromptDecorations(metadata.prompt)
        : null
    const strippedUc = metadata.negativePrompt !== undefined && metadata.negativePrompt !== null
        ? stripWireUcPresetPrefix(metadata.negativePrompt)
        : null

    const targetModel = metadata.model && getNaiModelCapabilityEntry(metadata.model)
        ? metadata.model
        : currentSettings.model

    const nextSettings: WorkbenchSettingsPart = {
        ...currentSettings,
        model: targetModel,
        mode: metadata.promptMode ?? (strippedPrompt?.detectedFurry ? 'furry' : currentSettings.mode),
        quality: metadata.qualityPreset ?? strippedPrompt?.detectedQuality ?? currentSettings.quality,
        transparent: metadata.transparentBackground ?? strippedPrompt?.detectedTransparent ?? currentSettings.transparent,
        ucPreset: metadata.ucPreset ?? currentSettings.ucPreset,
        steps: typeof metadata.steps === 'number' && Number.isFinite(metadata.steps)
            ? Math.max(1, Math.min(50, Math.round(metadata.steps)))
            : currentSettings.steps,
        guidance: typeof metadata.cfgScale === 'number' && Number.isFinite(metadata.cfgScale)
            ? Number(Math.max(1, Math.min(10, metadata.cfgScale)).toFixed(1))
            : currentSettings.guidance,
        rescale: typeof metadata.cfgRescale === 'number' && Number.isFinite(metadata.cfgRescale)
            ? Number(Math.max(0, Math.min(1, metadata.cfgRescale)).toFixed(2))
            : currentSettings.rescale,
        sampler: (metadata.sampler as NaiSamplerId | undefined) ?? currentSettings.sampler,
        noise: (metadata.noiseSchedule as NaiNoiseScheduleId | undefined) ?? currentSettings.noise,
        variety: typeof metadata.variety === 'boolean' ? metadata.variety : currentSettings.variety,
    }

    const nextSize: WorkbenchSizePart = {
        width: typeof metadata.width === 'number' && metadata.width >= 64 ? metadata.width : currentSize.width,
        height: typeof metadata.height === 'number' && metadata.height >= 64 ? metadata.height : currentSize.height,
    }

    return {
        nextSettings,
        nextSize,
        nextPromptText: strippedPrompt ? strippedPrompt.cleanPrompt : null,
        nextUcText: strippedUc,
        applySettingsToShared: pins.includes('settings'),
        applySizeToShared: pins.includes('size'),
    }
}

/**
 * Compares a history item's metadata against the current normalized editor state
 * (ignoring seed and normalizing V5 Medium / wire prompt decorations).
 */
export function doesHistoryMatchEditor(input: {
    readonly metadata: HistoryImageMetadataInput
    readonly effectiveParts: Pick<WorkbenchParts, 'settings' | 'size'>
    readonly assembledPrompt: string
    readonly assembledUc: string
}): boolean {
    const { metadata, effectiveParts } = input
    // Never claim an editor match before full prompt/parameter detail has loaded.
    if (metadata.prompt === undefined || metadata.prompt === null) return false

    const normalized = normalizeWorkbenchSettingsForModel(effectiveParts.settings)

    if (metadata.model && getNaiModelCapabilityEntry(metadata.model)?.id !== normalized.model) return false
    if (typeof metadata.width === 'number' && metadata.width > 0 && metadata.width !== effectiveParts.size.width) return false
    if (typeof metadata.height === 'number' && metadata.height > 0 && metadata.height !== effectiveParts.size.height) return false
    if (typeof metadata.steps === 'number' && metadata.steps !== normalized.steps) return false
    if (typeof metadata.cfgScale === 'number' && Math.abs(metadata.cfgScale - normalized.guidance) > 0.05) return false
    if (typeof metadata.cfgRescale === 'number' && Math.abs(metadata.cfgRescale - normalized.rescale) > 0.01) return false
    if (metadata.sampler && metadata.sampler !== normalized.sampler) return false
    if (normalized.entry.capabilities.noiseScheduleVisible && metadata.noiseSchedule && metadata.noiseSchedule !== normalized.noise) {
        return false
    }
    if (normalized.entry.capabilities.variety && typeof metadata.variety === 'boolean' && metadata.variety !== normalized.variety) {
        return false
    }
    if (metadata.promptMode && metadata.promptMode !== normalized.mode) return false
    if (metadata.qualityPreset && metadata.qualityPreset !== normalized.quality) return false
    if (normalized.entry.capabilities.transparentBackground
        && typeof metadata.transparentBackground === 'boolean'
        && metadata.transparentBackground !== normalized.transparent) {
        return false
    }
    if (!normalized.suppressCustomUc && metadata.ucPreset && metadata.ucPreset !== normalized.ucPreset) {
        return false
    }

    const strippedPrompt = stripWirePromptDecorations(metadata.prompt)
    if (normalizeCompareText(strippedPrompt.cleanPrompt) !== normalizeCompareText(input.assembledPrompt)) {
        return false
    }

    if (!normalized.suppressCustomUc && metadata.negativePrompt !== undefined && metadata.negativePrompt !== null) {
        const cleanHistUc = normalizeCompareText(stripWireUcPresetPrefix(metadata.negativePrompt))
        const cleanEditorUc = normalizeCompareText(input.assembledUc)
        if (cleanHistUc !== cleanEditorUc) return false
    }

    return true
}

/** Snapshot captured before applying History settings so Ctrl+Z undo restores both shared & scene state atomically. */
export interface HistoryUndoSnapshot {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
}
