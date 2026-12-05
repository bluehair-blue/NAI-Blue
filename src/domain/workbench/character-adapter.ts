/**
 * Single-source adapter between persisted `CharacterPreset` (character-prompt-store v3)
 * and domain `WorkbenchCharacterRecord` (ADR-021 #10, Decision 21).
 *
 * Dependencies: domain/workbench/{types,prompt-flow}.ts only (zero store/UI imports).
 * Interacts with: services/trash/asset-trash-service.ts, hooks/useWorkbenchImagesRuntime.ts,
 * hooks/useLibraryWorkbenchRuntime.ts.
 * Why: guarantees lossless round-trips (preserving legacy fields, timestamps, and 1.5.1
 * reference items) across trash/restore, scene editing, and the Characters screen.
 */

import { parsePromptToFlow } from './prompt-flow'
import {
    DEFAULT_LIBRARY_FOLDER_NAME,
    type PromptFlowEntry,
    type UcFlowEntry,
    type WorkbenchCharacterRecord,
    type WorkbenchRefImageItem,
} from './types'

/** Structural projection of `CharacterPreset` so domain stays independent of Zustand stores. */
export interface CharacterPresetLike {
    readonly id: string
    readonly name: string
    readonly prompt: string
    readonly negative: string
    readonly image?: string
    readonly groupId?: string
    readonly folder?: string
    readonly flow?: readonly PromptFlowEntry[]
    readonly ucFlow?: readonly UcFlowEntry[]
    readonly ucUnpacked?: readonly string[]
    readonly precise?: boolean
    readonly preciseStrength?: number
    readonly refImages?: readonly WorkbenchRefImageItem[]
    readonly createdAt?: string
    readonly updatedAt?: string
}

const FALLBACK_EPOCH_ISO = '1970-01-01T00:00:00.000Z'

export function characterPresetToWorkbench(preset: CharacterPresetLike): WorkbenchCharacterRecord {
    const prompt = preset.prompt ?? ''
    const uc = preset.negative ?? ''
    const flow = Array.isArray(preset.flow) && preset.flow.length > 0
        ? preset.flow
        : (prompt ? parsePromptToFlow(prompt) : [])
    const ucFlow = Array.isArray(preset.ucFlow) && preset.ucFlow.length > 0
        ? preset.ucFlow
        : (uc ? parsePromptToFlow(uc) : [])
    return {
        id: preset.id,
        folder: preset.folder?.trim() || DEFAULT_LIBRARY_FOLDER_NAME,
        name: preset.name,
        prompt,
        uc,
        flow,
        ucFlow,
        ucUnpacked: preset.ucUnpacked ?? [],
        cover: preset.image ?? '',
        precise: preset.precise ?? false,
        preciseStrength: preset.preciseStrength ?? 1,
        refImages: preset.refImages ?? [],
        createdAt: preset.createdAt ?? FALLBACK_EPOCH_ISO,
        updatedAt: preset.updatedAt ?? FALLBACK_EPOCH_ISO,
    }
}

export function workbenchToCharacterPreset<T extends CharacterPresetLike>(
    record: WorkbenchCharacterRecord,
    existing?: T,
): T {
    const base: Record<string, unknown> = existing ? { ...(existing as unknown as Record<string, unknown>) } : {}
    const next: Record<string, unknown> = {
        ...base,
        id: record.id,
        name: record.name,
        prompt: record.prompt,
        negative: record.uc,
        folder: record.folder,
        flow: [...record.flow],
        ucFlow: [...record.ucFlow],
        ucUnpacked: [...record.ucUnpacked],
        precise: record.precise,
        preciseStrength: record.preciseStrength,
        refImages: [...record.refImages],
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
    }
    if (record.cover) {
        next.image = record.cover
    } else {
        delete next.image
    }
    return next as unknown as T
}
