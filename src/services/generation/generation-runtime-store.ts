import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createUnchangedJSONStorage } from '@/lib/unchanged-json-storage'
import { indexedDBStorage } from '@/lib/indexed-db'
import { useSettingsStore } from '@/stores/settings-store'
import { type GenerationParams } from '@/services/novelai-api'
import {
    createCharacterStoreResourceRepository,
    useCharacterStore,
    type ReferenceImage,
} from '@/stores/character-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import {
    projectFragmentSequenceSnapshot,
    useFragmentStore,
    type FragmentLookupRepository,
    type FragmentSequenceState,
} from '@/stores/fragment-store'
import { loadEncodedVibe, loadReferenceImage } from '@/lib/image-utils'
import { useAssetModuleStore } from '@/stores/asset-module-store'
import { resolveAssetModulePlan, type AssetModulePlan } from '@/lib/asset-modules/resolver'
import { cloneCompositionRandomTrace } from '@/lib/generation-metadata'
import {
    resolveMainComposition,
    type MainCompositionMode,
} from '@/lib/composition/main-adapter'
import type { FragmentSequenceCommitProposal } from '@/domain/composition/fragment-resolver'
import { joinStructuredPromptParts } from '@/domain/composition/prompt-normalizer'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import { resolveGenerationFolderAuthority } from '@/lib/generation-folder-authority-runtime'
import { DEFAULT_R2_PROFILE_ID } from '@/domain/r2/types'
import type { CompositionEngineIssue, CompositionEnginePlan } from '@/domain/composition/engine'
import type { DeepReadonly } from '@/domain/composition/provenance'
import { materializeCharacterResourcesForNai } from '@/lib/composition/character-resource-adapter'
import type { StyleLabCompositionMode } from '@/lib/style-lab/composition-mode'
import { runtimeCapabilities } from '@/platform/capabilities'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import {
    prepareMainGeneration,
    type PreparedMainGeneration,
} from '@/services/generation/main-generation-plan'
import {
    buildMainCompositionProjection,
    buildMainFragmentInput,
} from '@/services/generation/main-generation-preflight'
import {
    DEFAULT_NAI_IMAGE_MODEL,
    isNovelAiV5Model,
    naiModelSelectionDefaults,
    isSelectableNaiImageModel,
} from '@/services/nai/model-catalog'
import { getRuntimeR2UploadRepository } from '@/services/r2/runtime'

export type { PreparedMainGeneration } from '@/services/generation/main-generation-plan'

interface Resolution {
    label: string
    width: number
    height: number
}

export interface MainParamsPresetSnapshot {
    readonly presets: readonly unknown[]
    readonly activePresetId: string
}

let readMainParamsPresetSnapshot: (() => MainParamsPresetSnapshot) | null = null

/**
 * The preset store wires this reader after it is created. Keeping that single
 * composition seam removes the preset/generation module cycle while preserving
 * the synchronous snapshot used by preparation and execution.
 */
export function configureMainParamsPresetReader(
    reader: () => MainParamsPresetSnapshot,
): void {
    readMainParamsPresetSnapshot = reader
}

function getMainParamsPresetSnapshot(): MainParamsPresetSnapshot {
    if (readMainParamsPresetSnapshot === null) {
        throw new Error('Main params preset reader is not configured')
    }
    return readMainParamsPresetSnapshot()
}

interface HistoryItem {
    id: string
    url: string // Base64 or Blob URL
    thumbnail?: string
    prompt: string
    seed: number
    timestamp: Date
    sentPayloadSummary?: string
    /** Queue-backed history keeps its durable artifact lineage when available. */
    artifactId?: string
    sourceJobId?: string
    sourceSceneId?: string
}

type ReadonlyCompositionPlan = DeepReadonly<CompositionEnginePlan>
type ReadonlyCompositionIssue = DeepReadonly<CompositionEngineIssue>

export interface MainCompositionShadowDifference {
    path: string
    legacy: unknown
    v2: unknown
    approvedRule?:
        | 'seeded-wildcard-selection'
        | 'uniform-comment-removal'
        | 'exact-token-dedupe'
        | 'strict-broken-reference'
}

export interface MainCompositionShadowDiff {
    matches: boolean
    v2Valid: boolean
    differences: MainCompositionShadowDifference[]
}

async function captureReferenceImages(images: readonly ReferenceImage[]): Promise<ReferenceImage[]> {
    return Promise.all(images.map(async image => {
        const captured = structuredClone(image)
        if (!captured.base64 && captured.filePath) {
            captured.base64 = await loadReferenceImage(captured.filePath) ?? ''
        }
        if (!captured.encodedVibe && captured.encodedVibePath) {
            captured.encodedVibe = await loadEncodedVibe(captured.encodedVibePath) ?? undefined
        }
        return captured
    }))
}

async function resolveMainAssetModulePlan(
    seed: number,
    options: {
        recipeId?: string
        now?: Date
        wildcardProcessor?: (prompt: string) => string | Promise<string>
        profile?: ReturnType<typeof useAssetModuleStore.getState>['profile']
    } = {},
): Promise<AssetModulePlan | null> {
    const profile = options.profile ?? useAssetModuleStore.getState().profile
    if (!profile.recipes.some(recipe => recipe.enabled)) return null

    try {
        const plan = await resolveAssetModulePlan({
            profile,
            recipeId: options.recipeId,
            seed,
            now: options.now,
            baseParams: {
                prompt: '',
                negative_prompt: '',
            },
            filenameContext: {
                seed,
            },
            wildcardProcessor: options.wildcardProcessor,
        })

        return plan.recipe && plan.modules.length > 0 ? plan : null
    } catch (error) {
        console.warn('[AssetModules] Failed to resolve main generation plan; falling back to direct prompts.', error)
        return null
    }
}

interface MainBatchSequencePlanner {
    readonly repository: FragmentLookupRepository
    stage(proposal: DeepReadonly<FragmentSequenceCommitProposal> | null): boolean
}

/**
 * Main durable enqueue depends on the Fragment store's CAS projection and the
 * compatibility repository. It exposes a virtual snapshot to every planned
 * item, then stages each proposal in memory so prompts and expected revisions
 * advance together while the persisted counters remain unchanged until jobs
 * actually succeed.
 */
function createMainBatchSequencePlanner(): MainBatchSequencePlanner {
    const store = useFragmentStore.getState()
    const liveRepository = store.getLookupRepository()
    const baseLiveRevision = store.getSequenceSnapshot().revision
    const files = store.files.map(file => ({ ...file }))
    let sequenceState: FragmentSequenceState = {
        ...store.sequenceState,
        counters: { ...store.getSequenceSnapshot().counters },
    }

    const snapshot = () => projectFragmentSequenceSnapshot({
        files,
        sequentialCounters: {},
        sequenceState,
    })
    const assertSourceUnchanged = (): void => {
        if (useFragmentStore.getState().getSequenceSnapshot().revision !== baseLiveRevision) {
            throw new Error('Fragment store changed during durable Main batch planning')
        }
    }

    return {
        repository: {
            findMetadataByPath: path => liveRepository.findMetadataByPath(path),
            loadDefinitionByPath: async path => {
                assertSourceUnchanged()
                return liveRepository.loadDefinitionByPath(path)
            },
            getSequenceSnapshot: () => {
                assertSourceUnchanged()
                return snapshot()
            },
            // Planning never commits. Runtime jobs use the original repository
            // and their captured proposals after acquiring a sequence lease.
            commitSequenceProposal: () => false,
        },
        stage: proposal => {
            if (proposal === null || proposal.changes.length === 0) return true
            const current = snapshot()
            if (proposal.expectedRevision !== current.revision) return false
            const counters = { ...current.counters }
            for (const change of proposal.changes) {
                if ((counters[change.fragmentId] ?? 0) !== change.expectedCounter) return false
                counters[change.fragmentId] = change.nextCounter
            }
            sequenceState = {
                ...sequenceState,
                revision: sequenceState.revision + 1,
                counters,
            }
            return true
        },
    }
}

function roundTo64(value: number): number {
    return Math.round(value / 64) * 64
}

async function resolveMainSourceDimensions(
    sourceImage: string | null,
    selectedResolution: Resolution,
): Promise<{ width: number; height: number }> {
    let width = roundTo64(selectedResolution.width)
    let height = roundTo64(selectedResolution.height)
    if (!sourceImage) return { width, height }

    try {
        const image = new Image()
        await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve()
            image.onerror = () => reject(new Error('Failed to load source image'))
            image.src = sourceImage
        })
        width = roundTo64(image.width)
        height = roundTo64(image.height)
        console.log(`[Generate] Using source image dimensions: ${image.width}x${image.height} → ${width}x${height}`)
        image.src = ''
    } catch (error) {
        console.warn('[Generate] Failed to get source image dimensions, using global resolution', error)
    }
    return { width, height }
}

function clonePlanHash(plan: ReadonlyCompositionPlan): GenerationParams['compositionPlanHash'] {
    return {
        version: plan.planHash.version,
        algorithm: plan.planHash.algorithm,
        canonicalization: plan.planHash.canonicalization,
        digest: plan.planHash.digest,
    }
}

function promptGroupsFromResolvedPlan(plan: ReadonlyCompositionPlan): Record<string, string> {
    const groups: Record<string, string> = {
        'main.base': plan.promptParts.base,
        'main.inpainting': plan.promptParts.inpainting,
        'main.additional': plan.promptParts.additional,
        'main.workflow': plan.promptParts.workflow,
        'main.detail': plan.promptParts.detail,
        'main.negative': plan.promptParts.negative,
    }
    for (const [fallbackIndex, character] of plan.characters.entries()) {
        const index = /:(\d+)$/.exec(character.characterId)?.[1] ?? String(fallbackIndex)
        groups[`v4.char.${index}.positive`] = character.positive
        groups[`v4.char.${index}.negative`] = character.negative
    }
    return Object.fromEntries(Object.entries(groups).filter(([, value]) => value.length > 0))
}

function reconcileAssetModulePlan(
    modulePlan: AssetModulePlan | null,
    plan: ReadonlyCompositionPlan,
): AssetModulePlan | null {
    if (modulePlan === null) return null
    const promptGroups = promptGroupsFromResolvedPlan(plan)
    return {
        ...modulePlan,
        promptGroups,
        contributions: modulePlan.contributions.map(contribution => ({
            ...contribution,
            prompt: promptGroups[contribution.target] ?? '',
        })),
        generationParams: {
            ...modulePlan.generationParams,
            seed: plan.params.seed,
            prompt: plan.positivePrompt,
            negative_prompt: plan.negativePrompt,
            promptGroups,
            characterPrompts: plan.characters.filter(character => character.enabled).map(character => ({
                prompt: character.positive,
                negative: character.negative,
                enabled: true,
                position: character.position.mode === 'manual'
                    ? { x: character.position.x, y: character.position.y }
                    : { x: 0.5, y: 0.5 },
            })),
        },
    }
}

async function buildV2GenerationParams(params: {
    plan: ReadonlyCompositionPlan
    modulePlan: AssetModulePlan | null
    sourceImage: string | null
    mask: string | null
}): Promise<GenerationParams> {
    const materialized = await materializeCharacterResourcesForNai({
        resources: params.plan.resources,
        bindings: [
            ...params.plan.resourceBindings,
            ...params.plan.characters
                .filter(character => character.enabled)
                .flatMap(character => character.resourceBindings),
        ],
        repository: createCharacterStoreResourceRepository(),
    })
    if (!materialized.success) {
        throw new Error(materialized.errors.map(error => `${error.code}:${error.resourceId}`).join(', '))
    }
    const references = materialized.value

    return {
        prompt: params.plan.positivePrompt,
        negative_prompt: params.plan.negativePrompt,
        model: params.plan.params.model,
        width: params.plan.params.width,
        height: params.plan.params.height,
        steps: params.plan.params.steps,
        cfg_scale: params.plan.params.cfgScale,
        cfg_rescale: params.plan.params.cfgRescale,
        sampler: params.plan.params.sampler,
        scheduler: params.plan.params.scheduler,
        smea: params.plan.params.smea,
        smea_dyn: params.plan.params.smeaDyn,
        variety: params.plan.params.variety,
        seed: params.plan.params.seed,
        ...(params.sourceImage === null ? {} : { sourceImage: params.sourceImage }),
        strength: params.plan.params.strength,
        noise: params.plan.params.noise,
        ...(params.mask === null ? {} : { mask: params.mask }),
        charImages: references.charImages,
        charStrength: references.charStrength,
        charFidelity: references.charFidelity,
        charReferenceType: references.charReferenceType,
        charCacheKeys: references.charCacheKeys,
        charInfo: references.charInfo,
        vibeImages: references.vibeImages,
        vibeInfo: references.vibeInfo,
        vibeStrength: references.vibeStrength,
        preEncodedVibes: references.preEncodedVibes,
        characterPrompts: params.plan.characters.filter(character => character.enabled).map(character => ({
            stableId: character.characterId,
            prompt: character.positive,
            negative: character.negative,
            enabled: true,
            position: character.position.mode === 'manual'
                ? { x: character.position.x, y: character.position.y }
                : { x: 0.5, y: 0.5 },
        })),
        characterPositionEnabled: params.plan.params.characterPositionEnabled,
        imageFormat: params.plan.outputPolicy.format,
        metadataMode: params.plan.outputPolicy.metadataMode,
        ...(params.modulePlan === null
            ? {}
            : { assetModulePlan: reconcileAssetModulePlan(params.modulePlan, params.plan) ?? undefined }),
        qualityToggle: params.plan.params.qualityToggle,
        ucPreset: params.plan.params.ucPreset,
        transparentBackground: params.plan.params.transparentBackground,
        promptParts: {
            base: params.plan.promptParts.base,
            inpainting: params.plan.promptParts.inpainting,
            additional: params.plan.promptParts.additional,
            workflow: params.plan.promptParts.workflow,
            detail: params.plan.promptParts.detail,
            negative: params.plan.promptParts.negative,
        },
        engineVersion: params.plan.engineVersion,
        sourceRevision: params.plan.documentRevision,
        outputPolicySummary: {
            imageFormat: params.plan.outputPolicy.format,
            metadataMode: params.plan.outputPolicy.metadataMode,
            destinationKind: params.plan.outputPolicy.destination.kind === 'filesystem' ? 'custom' : 'default',
            writesSidecar: params.plan.outputPolicy.metadataMode !== 'embedded'
                && params.plan.outputPolicy.metadataMode !== 'strip-only'
                || params.plan.outputPolicy.format === 'webp',
            writesThumbnail: true,
            filenameTemplateId: params.plan.outputPolicy.filenameTemplate,
            collisionPolicy: params.plan.outputPolicy.collisionPolicy,
        },
        ...(params.plan.outputPolicy.destination.kind === 'filesystem'
            ? {
                portableOutputDirectory: params.plan.outputPolicy.destination.directory.kind === 'standard'
                    ? {
                        kind: 'standard' as const,
                        root: params.plan.outputPolicy.destination.directory.root,
                        segments: [...params.plan.outputPolicy.destination.directory.segments],
                    }
                    : {
                        kind: 'bookmark' as const,
                        bookmarkId: params.plan.outputPolicy.destination.directory.bookmarkId,
                        segments: [...params.plan.outputPolicy.destination.directory.segments],
                    },
            }
            : {}),
        compositionMode: 'v2',
        compositionPlanHash: clonePlanHash(params.plan),
        compositionPlanId: params.plan.planId,
        compositionRecipeId: params.plan.recipeId,
        compositionProvenanceSummary: {
            sourceCount: params.plan.provenance.length,
            promptContributionCount: params.plan.provenanceDetails.prompts.length,
            randomSelectionCount: params.plan.provenanceDetails.randomSelections.length,
        },
        compositionRandomTrace: cloneCompositionRandomTrace(params.plan.randomTrace),
    }
}

export const DEFAULT_GENERATION_MODEL = DEFAULT_NAI_IMAGE_MODEL

/**
 * The selectable registry is release authority; preset/history/hydration
 * callers use this boundary so retired model IDs remain readable but cannot
 * silently reactivate an unsupported provider request.
 */
export function normalizeSelectableGenerationModel(model: string): string {
    return isSelectableNaiImageModel(model)
        ? model
        : DEFAULT_GENERATION_MODEL
}

interface GenerationState {
    // Prompt fields
    basePrompt: string
    additionalPrompt: string
    detailPrompt: string
    negativePrompt: string
    inpaintingPrompt: string

    // Model selection
    model: string

    // Generation settings
    steps: number
    cfgScale: number
    cfgRescale: number
    sampler: string
    scheduler: string
    smea: boolean
    smeaDyn: boolean
    variety: boolean

    seed: number
    previewSeed: number | null
    seedLocked: boolean
    selectedResolution: Resolution

    // Quality settings
    qualityToggle: boolean
    ucPreset: number
    transparentBackground: boolean

    // Batch generation
    batchCount: number
    currentBatch: number

    // I2I & Inpainting
    sourceImage: string | null
    strength: number
    noise: number
    mask: string | null
    i2iMode: 'i2i' | 'inpaint' | null

    // Timing
    lastGenerationTime: number | null  // ms
    estimatedTime: number | null

    // State
    isGenerating: boolean // Deprecated in favor of generatingMode check? Or keep for local main mode state?
    generatingMode: 'main' | 'scene' | 'styleLab' | null
    isCancelled: boolean
    previewImage: string | null
    history: HistoryItem[]

    // AbortController for cancellation
    abortController: AbortController | null

    // Generation session ID (to handle race conditions on cancel/restart)
    generationSessionId: number

    // Streaming progress (0-100)
    streamProgress: number

    // Main Composition v2 rollout and diagnostics
    compositionMode: MainCompositionMode
    selectedRecipeId: string | null
    compositionWarnings: readonly ReadonlyCompositionIssue[]
    compositionErrors: readonly ReadonlyCompositionIssue[]
    lastResolvedPlan: ReadonlyCompositionPlan | null
    compositionShadowDiff: MainCompositionShadowDiff | null
    /** Independent Style Lab request-composition rollback switch. */
    styleLabCompositionMode: StyleLabCompositionMode

    // Actions
    setBasePrompt: (prompt: string) => void

    setModel: (model: string) => void
    setSteps: (steps: number) => void
    setSelectedResolution: (resolution: Resolution) => void

    // I2I Actions
    setSourceImage: (img: string | null) => void

    // Batch update for preset loading (avoids multiple IndexedDB writes)
    applyPreset: (preset: {
        basePrompt: string
        additionalPrompt: string
        detailPrompt: string
        negativePrompt: string
        model: string
        steps: number
        cfgScale: number
        cfgRescale: number
        sampler: string
        scheduler: string
        smea: boolean
        smeaDyn: boolean
        variety?: boolean
        qualityToggle?: boolean
        ucPreset?: number
        transparentBackground?: boolean
        selectedResolution: Resolution
    }) => void
    prepareMainBatch: (materializedSeeds?: readonly number[]) => Promise<readonly PreparedMainGeneration[]>
    addToHistory: (item: HistoryItem) => void
    setPreviewImage: (url: string | null) => void
    setIsGenerating: (v: boolean) => void // Only for Main Mode use ideally
    setGeneratingMode: (mode: 'main' | 'scene' | 'styleLab' | null) => void
    setStreamProgress: (progress: number) => void
    setSelectedRecipeId: (recipeId: string | null) => void
}

function unresolvedMainCompositionState() {
    return {
        compositionWarnings: [],
        compositionErrors: [],
        lastResolvedPlan: null,
        compositionShadowDiff: null,
    }
}

export const useGenerationStore = create<GenerationState>()(
    persist(
        (set, get) => ({
            // Initial state
            basePrompt: '',
            additionalPrompt: '',
            detailPrompt: '',
            negativePrompt: '',
            inpaintingPrompt: '',

            model: DEFAULT_GENERATION_MODEL,

            steps: 28,
            cfgScale: 5.0,
            cfgRescale: 0.0,
            sampler: 'k_euler_ancestral',
            scheduler: 'karras',
            smea: true,
            smeaDyn: true,
            variety: false,

            seed: Math.floor(Math.random() * 4294967295),
            previewSeed: null,
            seedLocked: false,
            selectedResolution: { label: 'Portrait', width: 832, height: 1216 },

            qualityToggle: true,
            ucPreset: 0,
            transparentBackground: false,

            batchCount: 1,
            currentBatch: 0,

            // I2I Init
            sourceImage: null,
            strength: 0.7,
            noise: 0.0,
            mask: null,
            i2iMode: null,

            lastGenerationTime: null,
            estimatedTime: null,

            isGenerating: false,
            generatingMode: null,
            isCancelled: false,
            previewImage: null,
            history: [],
            abortController: null,
            generationSessionId: 0,
            streamProgress: 0,
            compositionMode: 'v2',
            selectedRecipeId: null,
            compositionWarnings: [],
            compositionErrors: [],
            lastResolvedPlan: null,
            compositionShadowDiff: null,
            styleLabCompositionMode: 'v2',

            // Actions
            setBasePrompt: (prompt) => set({ basePrompt: prompt, ...unresolvedMainCompositionState() }),

            setModel: (model) => set(state => {
                const nextModel = normalizeSelectableGenerationModel(model)
                return {
                    model: nextModel,
                    ...naiModelSelectionDefaults(nextModel),
                    scheduler: isNovelAiV5Model(nextModel) ? 'karras' : state.scheduler,
                    transparentBackground: isNovelAiV5Model(nextModel)
                        ? state.transparentBackground
                        : false,
                    ...unresolvedMainCompositionState(),
                }
            }),
            setSteps: (steps) => set({ steps, ...unresolvedMainCompositionState() }),

            // Batch update - single IndexedDB write instead of 16 separate writes
            applyPreset: (preset) => set(() => {
                const nextModel = normalizeSelectableGenerationModel(preset.model)
                return {
                    basePrompt: preset.basePrompt,
                    additionalPrompt: preset.additionalPrompt,
                    detailPrompt: preset.detailPrompt,
                    negativePrompt: preset.negativePrompt,
                    model: nextModel,
                    steps: preset.steps,
                    cfgScale: preset.cfgScale,
                    cfgRescale: preset.cfgRescale,
                    sampler: preset.sampler,
                    scheduler: isNovelAiV5Model(nextModel) ? 'karras' : preset.scheduler,
                    smea: preset.smea,
                    smeaDyn: preset.smeaDyn,
                    variety: preset.variety ?? false,
                    qualityToggle: preset.qualityToggle ?? true,
                    ucPreset: preset.ucPreset ?? 0,
                    transparentBackground: isNovelAiV5Model(nextModel)
                        ? preset.transparentBackground ?? false
                        : false,
                    selectedResolution: preset.selectedResolution,
                    ...unresolvedMainCompositionState(),
                }
            }),
            setSelectedResolution: (resolution) => set({ selectedResolution: resolution, ...unresolvedMainCompositionState() }),

            setSourceImage: (img) => set({ sourceImage: img, ...unresolvedMainCompositionState() }),

            prepareMainBatch: async (explicitSeeds) => {
                const state = get()
                const materializedSeeds = explicitSeeds === undefined
                    ? Array.from({ length: state.batchCount }, (_, index) => {
                        if (state.seed === 0) return Math.floor(Math.random() * 4294967295)
                        if (index === 0 || state.seedLocked) return state.seed
                        return Math.floor(Math.random() * 4294967295)
                    })
                    : [...explicitSeeds]
                if (materializedSeeds.length !== state.batchCount
                    || materializedSeeds.some(seed => !Number.isSafeInteger(seed) || seed < 0 || seed > 4294967295)) {
                    throw new Error('Materialized Main seeds must match batch count and contain uint32 values')
                }
                const run = { prepared: [] as PreparedMainGeneration[], materializedSeeds }
                const { basePrompt, selectedResolution, batchCount, sourceImage, mask } = state
                const presets = getMainParamsPresetSnapshot()
                const prompts = useCharacterPromptStore.getState()
                const references = useCharacterStore.getState()
                // Store-backed inputs are captured before the first await, so later edits cannot reach this batch.
                const characterPrompts = {
                    characters: structuredClone(prompts.characters),
                    presets: structuredClone(prompts.presets),
                    groups: structuredClone(prompts.groups),
                    positionEnabled: prompts.positionEnabled,
                }
                const liveCharacterImages = structuredClone(references.characterImages)
                const liveVibeImages = structuredClone(references.vibeImages)
                const assetProfile = structuredClone(useAssetModuleStore.getState().profile)
                const paramsPresets = {
                    presets: structuredClone(presets.presets),
                    activePresetId: presets.activePresetId,
                }
                const batchSequencePlanner = createMainBatchSequencePlanner()

                // Capture the output plan once. Neither a folder edit nor an R2
                // profile edit may redirect later items in this batch.
                const outputSettingsSnapshot = useSettingsStore.getState()
                const preliminaryFolder = resolveGenerationFolderAuthority(
                    outputSettingsSnapshot.generationFolderDocument,
                    outputSettingsSnapshot.generationFolders,
                    outputSettingsSnapshot.activeGenerationFolderId,
                    {
                        directory: outputSettingsSnapshot.savePath,
                        useAbsolutePath: outputSettingsSnapshot.useAbsolutePath,
                    },
                )
                const baseR2Profile = preliminaryFolder?.r2.autoUpload
                    ? await getRuntimeR2UploadRepository().getProfile(preliminaryFolder.r2.profileId ?? DEFAULT_R2_PROFILE_ID)
                    : null
                // Folder preference is request meaning. Credential readiness is
                // checked by the delivery plan/dispatch, never used to erase it.
                const generationFolder = baseR2Profile === null
                    ? preliminaryFolder
                    : resolveGenerationFolderAuthority(
                        outputSettingsSnapshot.generationFolderDocument,
                        outputSettingsSnapshot.generationFolders,
                        outputSettingsSnapshot.activeGenerationFolderId,
                        {
                            directory: outputSettingsSnapshot.savePath,
                            useAbsolutePath: outputSettingsSnapshot.useAbsolutePath,
                            r2ProfileId: baseR2Profile.id,
                            r2Bucket: baseR2Profile.bucket,
                            r2Prefix: baseR2Profile.prefix,
                        },
                    )
                const effectiveBasePrompt = joinStructuredPromptParts(
                    [generationFolder?.commonPrompt.trim() ?? '', basePrompt],
                    state.model.startsWith('nai-diffusion-5-'),
                )
                const sessionId = Date.now()
                const characterImages = (await captureReferenceImages(liveCharacterImages))
                    .filter(img => img.enabled !== false && img.base64)
                const vibeImages = (await captureReferenceImages(liveVibeImages))
                    .filter(img => img.enabled !== false && img.base64)

                for (let i = 0; i < batchCount; i++) {
                    const startTime = Date.now()
                    const currentSeed = run.materializedSeeds[i]
                    const { width: finalWidth, height: finalHeight } = await resolveMainSourceDimensions(
                        sourceImage,
                        selectedResolution,
                    )
                    const projection = buildMainCompositionProjection({
                        generation: state,
                        effectiveBasePrompt,
                        profile: assetProfile,
                        characters: characterPrompts.characters,
                        characterPresets: characterPrompts.presets,
                        characterGroups: characterPrompts.groups,
                        positionEnabled: characterPrompts.positionEnabled,
                        characterImages,
                        vibeImages,
                        paramsPresets: paramsPresets.presets,
                        activeParamsPresetId: paramsPresets.activePresetId,
                        output: outputSettingsSnapshot,
                        portableRoot: runtimeCapabilities.absoluteOutputPath.supported ? 'pictures' : 'app-data',
                        paramsWidth: roundTo64(selectedResolution.width),
                        paramsHeight: roundTo64(selectedResolution.height),
                        sourceWidth: finalWidth,
                        sourceHeight: finalHeight,
                        seed: currentSeed,
                    })
                    const fragment = await buildMainFragmentInput(
                        'generate',
                        projection.fragmentSourceTexts,
                        batchSequencePlanner.repository,
                    )
                    const composition = resolveMainComposition({
                        snapshot: projection.snapshot,
                        requestId: `main-request:${sessionId}:${i}`,
                        now: new Date(startTime).toISOString(),
                        seed: currentSeed,
                        fragment,
                    })
                    // The Queue planner rejects a batch that comes back shorter than requested.
                    if (!composition.result.success) break
                    const resolvedPlan = composition.result.plan
                    const compositionOutput = composition.output

                    // Retain saved Asset recipe metadata; Composition owns resolved prompts.
                    const modulePlan = resolvedPlan.recipeId !== composition.directRecipeId
                        ? await resolveMainAssetModulePlan(currentSeed, {
                            recipeId: resolvedPlan.recipeId,
                            now: new Date(startTime),
                            wildcardProcessor: prompt => prompt,
                            profile: assetProfile,
                        })
                        : null

                    let generationParams = await buildV2GenerationParams({
                        plan: resolvedPlan,
                        modulePlan,
                        sourceImage,
                        mask,
                    })
                    if (generationFolder?.r2.autoUpload) {
                        generationParams = { ...generationParams, metadataMode: 'strip-and-sidecar' }
                    }

                    const { savePath, autoSave, useAbsolutePath } = outputSettingsSnapshot
                    const explicitOutputFolder = generationFolder?.id === DEFAULT_GENERATION_FOLDER_ID
                        ? null
                        : generationFolder
                    const preparedGeneration = prepareMainGeneration({
                        params: generationParams,
                        fallbackImageFormat: outputSettingsSnapshot.imageFormat,
                        fallbackMetadataMode: outputSettingsSnapshot.metadataMode,
                        streamingRequested: outputSettingsSnapshot.useStreaming,
                        sequenceCommitProposal: composition.result.sequenceCommitProposal,
                        output: {
                            autoSave: compositionOutput?.autoSave ?? autoSave,
                            directory: explicitOutputFolder?.directory
                                || compositionOutput?.directory
                                || savePath,
                            useAbsolutePath: explicitOutputFolder?.useAbsolutePath
                                ?? compositionOutput?.useAbsolutePath
                                ?? useAbsolutePath,
                            capabilityFallbackDirectory: explicitOutputFolder
                                ? explicitOutputFolder.useAbsolutePath ? 'NAI_Blue_Output' : explicitOutputFolder.directory
                                : compositionOutput?.capabilityFallbackDirectory
                                || savePath,
                            // An explicit folder overrides the plan's default portable destination.
                            ...(explicitOutputFolder !== null || compositionOutput?.portableDirectory === undefined
                                ? {}
                                : { portableDirectory: compositionOutput.portableDirectory }),
                            fileName: compositionOutput?.fileName,
                            collisionPolicy: resolvedPlan.outputPolicy.collisionPolicy ?? 'unique',
                            generationFolderId: generationFolder?.id ?? null,
                            generationFolderPath: generationFolder?.path ?? null,
                            autoR2UploadProfileId: generationFolder?.r2.autoUpload
                                ? generationFolder.r2.profileId ?? DEFAULT_R2_PROFILE_ID
                                : null,
                            r2Bucket: generationFolder?.r2.bucket ?? null,
                            r2Prefix: generationFolder?.r2.prefix ?? null,
                            ...(generationFolder?.r2.provenance ? { r2Provenance: generationFolder.r2.provenance } : {}),
                        },
                    })

                    // The durable adapter depends on the virtual CAS accepting this
                    // proposal before it materializes a snapshot; staging first keeps
                    // rejected sequence state out of a batch that could later be stored.
                    // main-queue-adapter.contract.test.ts pins this order by source text, hence the optional call.
                    if (!batchSequencePlanner?.stage(preparedGeneration.sequenceCommitProposal)) {
                        throw new Error('Sequential fragment proposal could not be staged for durable Main batch')
                    }
                    run.prepared.push(preparedGeneration)
                }
                return Object.freeze([...run.prepared])
            },

            addToHistory: (item) => set(state => ({
                history: [item, ...state.history].slice(0, 20)
            })),

            setPreviewImage: (url) => set({ previewImage: url }),
            setIsGenerating: (v) => set({ isGenerating: v, generatingMode: v ? 'main' : null }),
            setGeneratingMode: (mode) => set({ generatingMode: mode }),
            setStreamProgress: (progress) => set({ streamProgress: progress }),
            setSelectedRecipeId: (selectedRecipeId) => set({
                selectedRecipeId,
                ...unresolvedMainCompositionState(),
            }),
        }),
        {
            name: 'nai-blue-generation',
            storage: createUnchangedJSONStorage(() => indexedDBStorage),
            partialize: (state) => ({
                // Prompts
                basePrompt: state.basePrompt,
                additionalPrompt: state.additionalPrompt,
                detailPrompt: state.detailPrompt,
                negativePrompt: state.negativePrompt,
                // Model & Parameters
                model: state.model,
                steps: state.steps,
                cfgScale: state.cfgScale,
                cfgRescale: state.cfgRescale,
                sampler: state.sampler,
                scheduler: state.scheduler,
                smea: state.smea,
                smeaDyn: state.smeaDyn,
                variety: state.variety,
                qualityToggle: state.qualityToggle,
                ucPreset: state.ucPreset,
                transparentBackground: state.transparentBackground,
                // Seed - only save if locked
                ...(state.seedLocked ? { seed: state.seed } : {}),
                seedLocked: state.seedLocked,
                selectedResolution: state.selectedResolution,
                // Batch
                batchCount: state.batchCount,
                // Timing (for estimated time)
                lastGenerationTime: state.lastGenerationTime,
                // Explicit recipe selection and the independent Style Lab rollback switch
                styleLabCompositionMode: state.styleLabCompositionMode,
                selectedRecipeId: state.selectedRecipeId,
                // I2I & Inpainting state - DO NOT persist sourceImage/mask (large Base64 data, 1MB+ each)
                // Only persist lightweight settings
                i2iMode: state.i2iMode,
                strength: state.strength,
                noise: state.noise,
                inpaintingPrompt: state.inpaintingPrompt,
                // History - limit to 20 items to prevent memory issues
                // Producers and hydration already cap history at 20. Preserve
                // identity so stream-only updates do not reserialize thumbnails.
                history: state.history,
            }),
            onRehydrateStorage: () => (state, error) => {
                if (error) {
                    reportDiagnostic(error, {
                        operation: 'generation-store.hydration',
                        stage: 'rehydrate',
                        category: 'persistence',
                    })
                    return
                }
                // Trim history to 20 items on load to prevent OOM
                if (state && state.history && state.history.length > 20) {
                    console.log(`[GenerationStore] Trimming history from ${state.history.length} to 20 items`)
                    state.history = state.history.slice(0, 20)
                }
                if (state) {
                    // Main rollout authority is release-gated, not a user preference.
                    // Normalize older persisted legacy/shadow selections before first render.
                    state.compositionMode = 'v2'
                    state.model = normalizeSelectableGenerationModel(state.model)
                    if (isNovelAiV5Model(state.model)) {
                        state.scheduler = 'karras'
                    }
                    state.transparentBackground = isNovelAiV5Model(state.model)
                        ? state.transparentBackground ?? false
                        : false
                    if (state.styleLabCompositionMode !== 'legacy'
                        && state.styleLabCompositionMode !== 'v2') {
                        state.styleLabCompositionMode = 'v2'
                    }
                    console.log('[GenerationStore] Hydrated successfully')
                }
            },
        }
    )
)
