import { preciseReferenceCaption } from '@/domain/generation/precise-reference'
import type {
    CompositionEngineIssue,
    CompositionEnginePlan,
} from '@/domain/composition/engine'
import type { FragmentSequenceCommitProposal } from '@/domain/composition/fragment-resolver'
import type { DeepReadonly } from '@/domain/composition/provenance'
import type { ResolvedGenerationParams } from '@/domain/composition/types'
import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import {
    resolveStyleLabComposition,
    type StyleLabCombinationProvenance,
} from '@/lib/composition/style-lab-adapter'
import {
    createStoreFragmentResolverInput,
} from '@/lib/fragment-processor'
import {
    createCharacterStoreResourceRepository,
    useCharacterStore,
} from '@/stores/character-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useAssetModuleStore } from '@/stores/asset-module-store'
import { createDefaultAssetProfile } from '@/types/asset-profile'
import { useGenerationStore } from '@/stores/generation-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useStyleLabStore, type StyleCombination } from '@/stores/style-lab-store'
import type { GenerationParams } from '@/services/novelai-api'
import type { MainReferenceSnapshot } from '@/lib/composition/main-adapter'
import type { StyleLabCompositionMode } from './composition-mode'
import { materializeStyleLabPlanForNai } from './materialize-style-lab-plan'
import type { StyleLabSampleSettingsSnapshot } from './sample-settings-snapshot'
import { runtimeCapabilities } from '@/platform/capabilities'

export interface BuildStyleLabGenerationOptions {
    /** Accepted for older callers; all requests use the canonical V2 runtime. */
    mode?: StyleLabCompositionMode
    seed?: number
    now?: Date
    requestId?: string
    /** Adapter test/recovery hook; production uses the injected Style Lab recipe. */
    selectedRecipeId?: string
    /** Frozen Phase 10 workbench snapshot isolating Style Lab previews from retired generation-store fields. */
    sampleSettings?: StyleLabSampleSettingsSnapshot
}

interface StyleLabGenerationBuildBase {
    mode: StyleLabCompositionMode
    warnings: readonly DeepReadonly<CompositionEngineIssue>[]
    errors: readonly DeepReadonly<CompositionEngineIssue>[]
}

export interface StyleLabGenerationBuildSuccess extends StyleLabGenerationBuildBase {
    success: true
    params: GenerationParams
    prompt: string
    seed: number
    plan: DeepReadonly<CompositionEnginePlan> | null
    sourceRevision: number | null
    combinationProvenance: StyleLabCombinationProvenance | null
    sequenceCommitProposal: DeepReadonly<FragmentSequenceCommitProposal> | null
}

export interface StyleLabGenerationBuildFailure extends StyleLabGenerationBuildBase {
    success: false
    plan: null
    sourceRevision: number | null
    combinationProvenance: StyleLabCombinationProvenance | null
    sequenceCommitProposal: null
}

export type StyleLabGenerationBuildResult =
    | StyleLabGenerationBuildSuccess
    | StyleLabGenerationBuildFailure

const roundTo64 = (value: number): number => Math.round(value / 64) * 64

function getImageDimensions(base64: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => {
            const dimensions = { width: image.width, height: image.height }
            image.src = ''
            resolve(dimensions)
        }
        image.onerror = () => {
            image.src = ''
            reject(new Error('Failed to load source image'))
        }
        image.src = base64
    })
}

function collectStringValues(value: unknown, seen = new Set<object>()): string[] {
    if (typeof value === 'string') return [value]
    if (value === null || typeof value !== 'object' || seen.has(value)) return []
    seen.add(value)
    if (Array.isArray(value)) return value.flatMap(item => collectStringValues(item, seen))
    return Object.values(value).flatMap(item => collectStringValues(item, seen))
}

function runtimeDigest(value: string | null | undefined): string | undefined {
    return value ? `sha256:${sha256Utf8(value)}` : undefined
}

function referenceSnapshots(): MainReferenceSnapshot[] {
    const state = useCharacterStore.getState()
    return [
        ...state.characterImages.map(image => ({
            id: image.id,
            enabled: image.enabled !== false,
            kind: 'character' as const,
            referenceType: preciseReferenceCaption(image.referenceType, image.preferSameOutfit),
            strength: image.strength,
            fidelity: image.fidelity,
            informationExtracted: image.informationExtracted,
            digest: runtimeDigest(image.thumbnail),
        })),
        ...state.vibeImages.map(image => ({
            id: image.id,
            enabled: image.enabled !== false,
            kind: 'vibe' as const,
            referenceType: preciseReferenceCaption(image.referenceType, image.preferSameOutfit),
            strength: image.strength,
            fidelity: image.fidelity,
            informationExtracted: image.informationExtracted,
            digest: runtimeDigest(image.thumbnail),
        })),
    ]
}

function selectedRuntimeSeed(seed: number, locked: boolean): number {
    // The workflow chooses a source seed; CompositionEngine owns numeric
    // normalization, including the deterministic zero-seed case.
    return locked ? seed : Math.floor(Math.random() * 4294967295)
}

export function formatStyleLabCompositionErrors(
    errors: readonly DeepReadonly<CompositionEngineIssue>[],
): string {
    if (errors.length === 0) return 'Invalid Style Lab composition plan'
    return errors.map(error => {
        const path = error.fieldPath.length === 0 ? '' : ` @ ${error.fieldPath.join('.')}`
        return `[${error.code}]${path}`
    }).join('; ')
}

export async function buildStyleLabGenerationParams(
    combination: StyleCombination,
    options: BuildStyleLabGenerationOptions = {},
): Promise<StyleLabGenerationBuildResult> {
    const sample = options.sampleSettings
    const generation = useGenerationStore.getState()
    const now = options.now ?? new Date()
    const seed = options.seed ?? selectedRuntimeSeed(generation.seed, generation.seedLocked)
    const sourceImage = sample ? null : generation.sourceImage
    const mask = sample ? null : generation.mask
    let width = roundTo64(sample ? sample.width : generation.selectedResolution.width)
    let height = roundTo64(sample ? sample.height : generation.selectedResolution.height)
    if (sourceImage) {
        try {
            const dimensions = await getImageDimensions(sourceImage)
            width = roundTo64(dimensions.width)
            height = roundTo64(dimensions.height)
        } catch (error) {
            console.warn('[StyleLab] Failed to read source image dimensions:', error)
        }
    }

    const characterPrompt = useCharacterPromptStore.getState()
    const styleLab = useStyleLabStore.getState()
    const settings = useSettingsStore.getState()
    const profile = useAssetModuleStore.getState().profile
    const { usePresetStore } = await import('@/stores/preset-store')
    const presets = usePresetStore.getState()
    const promptTemplate = sample ? sample.promptTemplate : styleLab.settings.promptTemplate
    const params: ResolvedGenerationParams = sample
        ? {
            model: sample.model,
            width,
            height,
            steps: sample.steps,
            cfgScale: sample.cfgScale,
            cfgRescale: sample.cfgRescale,
            sampler: sample.sampler,
            scheduler: sample.scheduler,
            smea: false,
            smeaDyn: false,
            variety: sample.variety,
            seed,
            qualityToggle: sample.qualityToggle,
            ucPreset: sample.ucPreset,
            transparentBackground: false,
            sourceMode: 'text-to-image',
            strength: 0.7,
            noise: 0,
            characterPositionEnabled: false,
        }
        : {
            model: generation.model,
            width: roundTo64(generation.selectedResolution.width),
            height: roundTo64(generation.selectedResolution.height),
            steps: generation.steps,
            cfgScale: generation.cfgScale,
            cfgRescale: generation.cfgRescale,
            sampler: generation.sampler,
            scheduler: generation.scheduler,
            smea: generation.smea,
            smeaDyn: generation.smeaDyn,
            variety: generation.variety,
            seed,
            qualityToggle: generation.qualityToggle,
            ucPreset: generation.ucPreset,
            transparentBackground: false,
            sourceMode: mask ? 'inpaint' : sourceImage ? 'image-to-image' : 'text-to-image',
            strength: generation.strength,
            noise: generation.noise,
            characterPositionEnabled: characterPrompt.positionEnabled,
        }
    const prompt = sample
        ? {
            base: sample.basePrompt,
            inpainting: '',
            additional: '',
            detail: '',
            negative: sample.negativePrompt,
        }
        : {
            base: generation.basePrompt,
            inpainting: generation.i2iMode === 'inpaint' ? generation.inpaintingPrompt : '',
            additional: generation.additionalPrompt,
            detail: generation.detailPrompt,
            negative: generation.negativePrompt,
        }
    const fragment = sample
        ? {
            lookup: { getFragment: () => null },
            sequenceSnapshot: { revision: 0, counters: {} },
            mode: 'generate' as const,
            strictness: 'compatible' as const,
            maxRecursion: 10,
        }
        : await createStoreFragmentResolverInput(collectStringValues({
            prompt,
            characters: characterPrompt.characters,
            promptTemplate,
            combination: combination.tags,
        }), {
            mode: 'generate',
            strictness: 'compatible',
            maxRecursion: 10,
        })
    const resolution = resolveStyleLabComposition({
        snapshot: {
            profile: sample ? createDefaultAssetProfile() : profile,
            selectedRecipeId: null,
            prompt,
            characters: sample ? [] : characterPrompt.characters,
            characterPresets: sample ? [] : characterPrompt.presets,
            characterGroups: sample ? [] : characterPrompt.groups,
            positionEnabled: sample ? false : characterPrompt.positionEnabled,
            references: sample ? [] : referenceSnapshots(),
            paramsPresets: sample ? [] : presets.presets,
            activeParamsPresetId: sample ? undefined : presets.activePresetId,
            params,
            output: {
                autoSave: settings.autoSave,
                savePath: settings.styleLabSavePath,
                useAbsolutePath: settings.useAbsoluteStyleLabPath,
                imageFormat: settings.imageFormat,
                metadataMode: settings.metadataMode,
                portableRoot: runtimeCapabilities.absoluteOutputPath.supported
                    ? 'pictures'
                    : 'app-data',
            },
            source: {
                hasSourceImage: Boolean(sourceImage),
                hasMask: Boolean(mask),
                sourceImageDigest: runtimeDigest(sourceImage),
                maskDigest: runtimeDigest(mask),
                width,
                height,
                strength: sample ? 0.7 : generation.strength,
                noise: sample ? 0 : generation.noise,
            },
        },
        combination: { id: combination.id, tags: combination.tags },
        promptTemplate,
        requestId: options.requestId ?? `style-lab:${combination.id}:${seed}`,
        now: now.toISOString(),
        seed,
        fragment,
        selectedRecipeId: options.selectedRecipeId,
    })
    if (!resolution.result.success) {
        return {
            success: false,
            mode: 'v2',
            plan: null,
            sourceRevision: profile.revision,
            combinationProvenance: resolution.combination,
            warnings: resolution.result.warnings,
            errors: resolution.result.errors,
            sequenceCommitProposal: null,
        }
    }

    const plan = resolution.result.plan
    const materialized = await materializeStyleLabPlanForNai({
        plan,
        sourceImage,
        mask,
        imageFormat: settings.imageFormat,
        metadataMode: settings.metadataMode,
        useAbsolutePath: settings.useAbsoluteStyleLabPath,
        enforcePortability: true,
        repository: createCharacterStoreResourceRepository(),
    })
    return {
        success: true,
        mode: 'v2',
        params: materialized,
        prompt: plan.positivePrompt,
        seed: plan.params.seed,
        plan,
        sourceRevision: plan.documentRevision,
        combinationProvenance: resolution.combination,
        sequenceCommitProposal: resolution.result.sequenceCommitProposal,
        warnings: resolution.result.warnings,
        errors: [],
    }
}
