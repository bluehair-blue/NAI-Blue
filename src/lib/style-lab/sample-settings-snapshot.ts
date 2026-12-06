/**
 * Frozen Style Lab sampling settings snapshot sourced from Phase 3/5 workbench shared settings.
 *
 * Passed identically to `captureCurrentStyleEvaluationContext`, `buildStyleLabGenerationParams`,
 * and `enqueueStyleLabPreviewJobs` so Style Lab previews NEVER leak retired `useGenerationStore`
 * fields (`sourceImage`, `mask`, stale prompts/models) and quote/context/payload stay 100% locked.
 */

import type { WorkbenchStateDocument } from '@/domain/workbench/types'
import { STYLE_LAB_DEFAULT_TEMPLATE } from '@/lib/style-lab/prompt-format'

export const PHASE10_DEFAULT_SAMPLE_TEMPLATE = '{조합}, 1girl, upper body, looking at viewer, simple background'

function clampStep64(value: number, fallback: number): number {
    const safe = Number.isFinite(value) && value > 0 ? value : fallback
    return Math.max(64, Math.min(2048, Math.round(safe / 64) * 64))
}

export interface StyleLabSampleSettingsSnapshot {
    readonly promptTemplate: string
    readonly model: string
    readonly width: number
    readonly height: number
    readonly steps: number
    readonly cfgScale: number
    readonly cfgRescale: number
    readonly sampler: string
    readonly scheduler: string
    readonly variety: boolean
    readonly qualityToggle: boolean
    readonly ucPreset: number
    readonly basePrompt: string
    readonly negativePrompt: string
}

const UC_PRESET_INDEX_MAP: Readonly<Record<string, number>> = {
    heavy: 0,
    light: 1,
    'furry-focus': 2,
    'human-focus': 3,
    none: 4,
}

export function createSampleSettingsSnapshotFromWorkbench(
    workbenchState: WorkbenchStateDocument,
    promptTemplate: string,
): StyleLabSampleSettingsSnapshot {
    const shared = workbenchState.shared
    const width = clampStep64(shared.size.width, 832)
    const height = clampStep64(shared.size.height, 1216)
    const ucPreset = UC_PRESET_INDEX_MAP[shared.settings.ucPreset] ?? 0
    const basePrompt = workbenchState.base.trim()
    const trimmedTemplate = promptTemplate.trim()
    // If the user still has the legacy placeholder-only template and no workbench base prompt,
    // fall back to a complete subject template so previews never render with artist tags alone.
    const effectiveTemplate = !trimmedTemplate || (trimmedTemplate === STYLE_LAB_DEFAULT_TEMPLATE && !basePrompt)
        ? PHASE10_DEFAULT_SAMPLE_TEMPLATE
        : trimmedTemplate
    return Object.freeze({
        promptTemplate: effectiveTemplate,
        model: shared.settings.model,
        width,
        height,
        steps: Math.max(1, Math.round(shared.settings.steps)),
        cfgScale: shared.settings.guidance,
        cfgRescale: shared.settings.rescale,
        sampler: shared.settings.sampler,
        scheduler: shared.settings.noise,
        variety: shared.settings.variety,
        qualityToggle: shared.settings.quality !== 'none',
        ucPreset,
        basePrompt,
        negativePrompt: workbenchState.uc.trim(),
    })
}
