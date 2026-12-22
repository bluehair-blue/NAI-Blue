/**
 * Single-source-of-truth workbench scene generation planner, Anlas cost estimator,
 * durable queue enqueuer (real mode), and offline streaming simulator (mock mode).
 *
 * Dependencies: domain/*, application/*, services/nai/*, services/queue/*, services/workbench/*.
 * Interacts with: hooks/useWorkbenchImagesRuntime.ts, unit tests.
 * Why: guarantees one authoritative GenerationParams builder for all workbench fields
 * (Furry mode, Transparent BG, Quality presets, UC presets, character coords, Precise Ref
 * with outfit/strength/fidelity, Vibe Transfer with IE/normalize/pre-encoded cache, i2i Noise,
 * and V5 Full Medium normalization) without relying on legacy SceneDocument partial fields.
 */

import { canonicalSerialize, hashCanonicalValue, type CompositionPlanHash } from '@/domain/composition/canonical-serialize'
import { clampOfficialResolutionPair } from '@/domain/generation/resolutions'
import {
    createAnlasCostConsentSnapshot,
    type AnlasPricingBasis,
} from '@/domain/queue/anlas-cost-consent'
import type {
    OutputCommitSetReservation,
    QueueResourceRecord,
} from '@/domain/queue/types'
import { normalizeDiskPath } from '@/domain/workbench/folder-tree'
import { IndexedDbGenerationFolderRepository } from '@/adapters/folder/indexeddb-generation-folder-repository'
import { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } from '@/lib/generation-folder-authority-runtime'
import { useQueueStore } from '@/stores/queue-store'
import { useSettingsStore } from '@/stores/settings-store'
import { bindOutputReservationSnapshot } from '@/services/queue/job-snapshot'
import {
    getRuntimeMainQueueDependencies,
    type OutputCommitSetPlanningRequest,
} from '@/services/queue/main-queue-runtime-dependencies'
import {
    assertExactOutputCommitSetAllocation,
    outputFilesystemSemantics,
} from '@/services/output/generation-output-commit-set'
import {
    assembleCharacterPrompts,
    assembleScenePrompts,
    gridCellToCoords,
    qualityPresetToLegacyToggle,
    resolveEffectiveSceneParts,
    ucPresetIdToIndex,
} from '@/domain/workbench/prompt-flow'
import {
    sanitizeSubfolderSegment,
} from '@/domain/production/operations'
import type { ProductionCharacterRefMode } from '@/domain/production/types'
import {
    mergeEffectiveSceneRefs,
    normalizeWorkbenchRefsForModel,
    normalizeWorkbenchSettingsForModel,
    type NormalizedPreciseRefEntry,
    type NormalizedWorkbenchRefs,
    type NormalizedWorkbenchSettings,
} from '@/domain/workbench/model-normalization'
import type {
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    buildPresetLookup,
    resolveGenerationFolderDiskPath,
} from '@/application/workbench/workbench-commands'
import type { SceneGenerationBinding } from '@/application/scene/plan-scene-batch'
import { runtimeCapabilities } from '@/platform/capabilities'
import { authorizeNativeDirectory } from '@/platform/native-file-system'
import { isDesktopRuntime } from '@/platform/runtime'
import {
    calculateAnlasCost,
    calculateGenerationParamsAnlasCost,
    calculateVibeEncodeAnlasCost,
    PRECISE_REFERENCE_ANLAS_COST,
    resolveAnlasPricingBasis,
    VIBE_EXTRA_SURCHARGE_PER_IMAGE,
    VIBE_EXTRA_SURCHARGE_THRESHOLD,
} from '@/lib/anlas-calculator'
import { validateNovelAiGenerationParams } from '@/services/nai/adapter'
import { snapNaiResolution } from '@/services/nai/refs'
import type { GenerationParams } from '@/services/novelai-types'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { encodeSceneJobSnapshot } from '@/services/queue/scene-job-snapshot-codec'
import {
    assertGenerationAtomicBatchAvailable,
    getRuntimeQueueRepository,
    type EnqueueGenerationJobInput,
} from '@/services/queue/indexeddb-queue-repository'
import { queueLivePreview } from '@/services/queue/queue-live-preview'
import {
    dehydrateGenerationParams,
    getRuntimeQueueResourceMaterializer,
} from '@/services/queue/queue-resource-materializer'
import { sequenceFileStem } from '@/domain/image-output/output-naming'
import { withDuplicateSuffix } from '@/services/output/filename-policy'
import { resolveSceneOutputTarget, type SceneOutputCollection, type SceneOutputTargetInput } from '@/domain/image-output/scene-output-target'
import { readSceneOutputs, recordSceneOutputAllocation } from '@/services/output/scene-output-store'
import { generationFolderDocumentMutationKey } from '@/application/workspace/workspace-mutation-gate'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import { runtimeWorkspaceMutationGate } from '@/lib/workspace-mutation-gate'
import { loadReferenceImage } from '@/lib/image-utils'
import { getReferenceAsset, getVibeEncoding } from './reference-asset-store'
import { readOriginalImageAsDataUrl } from './reference-image-service'
import { notifyImageIndexChanged } from './image-index-events'

export interface WorkbenchCostBreakdown {
    readonly totalAnlas: number
    readonly perImageAnlas: number
    readonly baseAnlas: number
    readonly vibeEncodeAnlas: number
    readonly vibeExtraAnlas: number
    readonly preciseRefAnlas: number
    readonly unencodedVibeCount: number
    readonly vibeCount: number
    readonly preciseRefCount: number
    readonly truncatedPreciseCount: number
    readonly effectiveWidth: number
    readonly effectiveHeight: number
    readonly pricingBasis: AnlasPricingBasis
}

export interface ProductionGenerationOverride {
    /** `null` or `undefined` = '씬 그대로'; non-null = replace scene's active characters with this 1 character. */
    readonly swapCharacter?: WorkbenchCharacterRecord | null
    /** Appended at the very end of the assembled scene prompt. */
    readonly extraPrompt?: string
    /** `'off'` suppresses character-owned Precise References while keeping scene-owned refs. */
    readonly characterRefMode?: ProductionCharacterRefMode
    /** Extra folder inside the Scene folder when the run splits by character. */
    readonly subfolderName?: string | null
    /** True when the user picked an exact folder for this pair; images go straight into it. */
    readonly isCustomFolderOverride?: boolean
    readonly productionRunId: string
    readonly productionJobKey: string
    readonly productionSlotKey: string
    readonly queueJobId?: string
    readonly queueBatchId?: string
    readonly idempotencyKey?: string
    readonly maxAttempts?: number
    readonly seedOverride?: number | null
}

export interface WorkbenchGenerationPlan {
    readonly planId: string
    readonly sceneId: string
    readonly sceneName: string
    readonly presetId: string
    readonly folderId: string | null
    /** Final directory as resolved while planning; enqueue resolves it again from `outputTarget`. */
    readonly outputDirectory: string
    readonly outputTarget: Omit<SceneOutputTargetInput, 'at' | 'sceneOutputs'>
    /** Naming settings captured with the plan, used where the live workbench document is unavailable. */
    readonly sceneOutputs: SceneOutputCollection | undefined
    readonly defaultOutputRoot?: string
    readonly useAbsolutePath: boolean
    readonly isCustomFolderOverride?: boolean
    readonly count: number
    readonly baseSeed: number | null
    readonly normalizedSettings: NormalizedWorkbenchSettings
    readonly normalizedRefs: NormalizedWorkbenchRefs
    readonly assembledPrompt: string
    readonly assembledUc: string
    readonly paramsTemplate: GenerationParams
    readonly cost: WorkbenchCostBreakdown
    readonly production?: {
        readonly runId: string
        readonly jobKey: string
        readonly slotKey: string
        readonly queueJobId?: string
        readonly queueBatchId?: string
        readonly idempotencyKey?: string
        readonly maxAttempts?: number
    }
}

function randomSeed(): number {
    return Math.floor(Math.random() * 4_294_967_295)
}

function parseOptionalSeed(raw: string): number | null {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 0) return null
    return Math.min(4_294_967_295, parsed)
}

/**
 * Hydrates normalized Precise Reference items into wire arrays.
 * Resolves original bytes in order: Phase 5/7 content-addressed `assetId` -> legacy 1.5.1 `filePath`.
 * Never falls back to 160px thumbnails or empty strings when original bytes cannot be read.
 */
export async function hydratePreciseReferenceItems(
    entries: readonly NormalizedPreciseRefEntry[],
    options: { readonly persistentAssets: boolean },
): Promise<{
    readonly charImages: string[]
    readonly charStrength: number[]
    readonly charFidelity: number[]
    readonly charReferenceType: NonNullable<GenerationParams['charReferenceType']>
    readonly charCacheKeys: (string | null)[]
}> {
    const charImages: string[] = []
    const charStrength: number[] = []
    const charFidelity: number[] = []
    const charReferenceType: NonNullable<GenerationParams['charReferenceType']> = []
    const charCacheKeys: (string | null)[] = []

    for (const ref of entries) {
        let dataUrl: string | null = null
        if (ref.item.assetId) {
            const asset = await getReferenceAsset(ref.item.assetId, { persistent: options.persistentAssets })
            if (asset?.dataUrl) dataUrl = asset.dataUrl
        }
        if (!dataUrl && ref.item.filePath) {
            try {
                dataUrl = await readOriginalImageAsDataUrl(ref.item.filePath, null)
            } catch {
                const legacyLoaded = await loadReferenceImage(ref.item.filePath).catch(() => null)
                if (legacyLoaded) dataUrl = legacyLoaded
            }
        }
        if (!dataUrl && !ref.item.cacheKey) {
            throw new Error(`Precise Reference '${ref.item.name}'의 원본 이미지를 읽지 못했어요. 이미지를 다시 첨부해 주세요.`)
        }
        charImages.push(dataUrl ?? '')
        charStrength.push(ref.strength)
        charFidelity.push(ref.fidelity)
        charReferenceType.push(ref.wireCaption)
        charCacheKeys.push(ref.item.cacheKey ?? null)
    }

    return {
        charImages,
        charStrength,
        charFidelity,
        charReferenceType,
        charCacheKeys,
    }
}

/**
 * Pure/fast synchronous Anlas estimate for the sticky bottom `생성` bar and consent dialog.
 * Respects i2i source dimensions (snapped to NAI limits), V5 Full Medium fixed steps,
 * Opus allowance, pre-encoded Vibe keys, and merged Scene + connected Character Precise References.
 */
export function estimateWorkbenchSceneCost(input: {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly count: number
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable: boolean
    readonly encodedVibeCheck?: (assetId: string, modelId: string, ie: number) => boolean
    readonly overrideDimensions?: { readonly width: number; readonly height: number }
    readonly swapCharacter?: WorkbenchCharacterRecord | null
    readonly characterRefMode?: ProductionCharacterRefMode
}): WorkbenchCostBreakdown {
    const effective = resolveEffectiveSceneParts(input.state, input.scene)
    const normalizedSettings = normalizeWorkbenchSettingsForModel(effective.settings)
    const charById = new Map(input.characters.map(c => [c.id, c]))
    const connectedChars = input.swapCharacter
        ? [input.swapCharacter]
        : input.scene.characterIds
            .map(id => charById.get(id))
            .filter((c): c is WorkbenchCharacterRecord => c !== undefined)
            .slice(0, normalizedSettings.entry.capabilities.maxCharacters)

    const refChars = input.characterRefMode === 'off' ? [] : connectedChars
    const merged = mergeEffectiveSceneRefs(effective.refs, refChars)
    const normalizedRefs = normalizeWorkbenchRefsForModel(merged.refs, normalizedSettings.model)

    const clampedSize = clampOfficialResolutionPair(effective.size.width, effective.size.height, 'width')
    const i2iDims = normalizedRefs.i2i?.item.width && normalizedRefs.i2i?.item.height
        ? snapNaiResolution(normalizedRefs.i2i.item.width, normalizedRefs.i2i.item.height)
        : null
    const effectiveWidth = input.overrideDimensions?.width ?? i2iDims?.width ?? clampedSize.width
    const effectiveHeight = input.overrideDimensions?.height ?? i2iDims?.height ?? clampedSize.height

    const pricingBasis = resolveAnlasPricingBasis({
        model: normalizedSettings.model,
        activeCredentialsAreOpus: input.activeCredentialsAreOpus,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
    })

    const vibeCount = normalizedRefs.vibe.length
    const unencodedVibeCount = normalizedRefs.vibe.filter(entry => {
        if (!entry.item.assetId) return true
        if (input.encodedVibeCheck) {
            return !input.encodedVibeCheck(entry.item.assetId, normalizedSettings.model, entry.informationExtracted)
        }
        const key = `${normalizedSettings.model}@${entry.informationExtracted.toFixed(2)}`
        return !(entry.item.encodedKeys?.includes(key))
    }).length

    const preciseRefCount = normalizedRefs.precise.length
    const safeCount = Math.max(1, Math.min(10_000, Math.round(input.count) || 1))

    // Each job in the durable queue is a 1-image NovelAI request; calculate per-image and total accurately.
    const perImageWithoutEncode = calculateAnlasCost({
        model: normalizedSettings.model,
        width: effectiveWidth,
        height: effectiveHeight,
        steps: normalizedSettings.steps,
        imageCount: 1,
        pricingBasis,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        vibeCount,
        unencodedVibeCount: 0,
        preciseReferenceCount: preciseRefCount,
        isImageToImage: Boolean(normalizedRefs.i2i),
        ...(normalizedRefs.i2i ? { strength: normalizedRefs.i2i.strength } : {}),
    })
    // Each immutable queue job encodes unencoded Vibes independently unless pre-encoded first,
    // so multiply by safeCount to keep batch consent strictly aligned with per-job consent.
    const vibeEncodeAnlas = calculateVibeEncodeAnlasCost(unencodedVibeCount) * safeCount
    const vibeExtraAnlas = Math.max(0, vibeCount - VIBE_EXTRA_SURCHARGE_THRESHOLD) * VIBE_EXTRA_SURCHARGE_PER_IMAGE * safeCount
    const preciseRefAnlas = preciseRefCount * PRECISE_REFERENCE_ANLAS_COST * safeCount
    const totalAnlas = perImageWithoutEncode * safeCount + vibeEncodeAnlas
    const baseAnlas = Math.max(0, totalAnlas - vibeEncodeAnlas - vibeExtraAnlas - preciseRefAnlas)

    return {
        totalAnlas,
        perImageAnlas: perImageWithoutEncode,
        baseAnlas,
        vibeEncodeAnlas,
        vibeExtraAnlas,
        preciseRefAnlas,
        unencodedVibeCount,
        vibeCount,
        preciseRefCount,
        truncatedPreciseCount: merged.truncatedPreciseCount,
        effectiveWidth,
        effectiveHeight,
        pricingBasis,
    }
}

/**
 * Builds an immutable, validated `WorkbenchGenerationPlan` with hydrated reference assets
 * and model-keyed Vibe encodings ready for durable queue dehydration or mock streaming.
 */
export async function buildWorkbenchGenerationPlan(input: {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly sceneName: string
    readonly folderId: string | null
    /** Folder chosen for the Scene or the single image; the Scene folder is added below it. */
    readonly outputDirectory: string
    /** Directories of registered folders, kept apart from Scene folders. */
    readonly folderPaths?: Iterable<string>
    readonly defaultOutputRoot?: string
    readonly useAbsolutePath: boolean
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly count: number
    readonly seedText: string
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable: boolean
    readonly persistentAssets: boolean
    readonly imageFormat?: 'png' | 'webp'
    readonly productionOverride?: ProductionGenerationOverride
}): Promise<WorkbenchGenerationPlan> {
    const prod = input.productionOverride
    const presetById = buildPresetLookup(input.presets)
    const effective = resolveEffectiveSceneParts(input.state, input.scene)
    const normalizedSettings = normalizeWorkbenchSettingsForModel(effective.settings)

    const assembled = assembleScenePrompts({
        state: input.state,
        scene: input.scene,
        presetById,
        includeModelPresets: false,
    })
    const extraTrimmed = prod?.extraPrompt?.trim() ?? ''
    const finalAssembledPrompt = extraTrimmed
        ? (assembled.prompt ? `${assembled.prompt}, ${extraTrimmed}` : extraTrimmed)
        : assembled.prompt
    const effectiveUc = normalizedSettings.suppressCustomUc ? '' : assembled.uc

    const charById = new Map(input.characters.map(c => [c.id, c]))
    const connectedChars = prod?.swapCharacter
        ? [prod.swapCharacter]
        : input.scene.characterIds
            .map(id => charById.get(id))
            .filter((c): c is WorkbenchCharacterRecord => c !== undefined)
            .slice(0, normalizedSettings.entry.capabilities.maxCharacters)

    const refChars = prod?.characterRefMode === 'off' ? [] : connectedChars
    const merged = mergeEffectiveSceneRefs(effective.refs, refChars)
    const normalizedRefs = normalizeWorkbenchRefsForModel(merged.refs, normalizedSettings.model)

    const firstSceneCharId = input.scene.characterIds[0]
    const inheritedSwapPos = firstSceneCharId ? (input.scene.positions[firstSceneCharId] ?? 'auto') : 'auto'

    const characterPrompts = connectedChars.map(char => {
        const charAssembled = assembleCharacterPrompts({ character: char, presetById })
        const pos = prod?.swapCharacter
            ? (input.scene.positions[char.id] ?? inheritedSwapPos)
            : (input.scene.positions[char.id] ?? 'auto')
        return {
            stableId: char.id,
            prompt: charAssembled.prompt,
            negative: normalizedSettings.suppressCustomUc ? '' : charAssembled.uc,
            enabled: true,
            position: gridCellToCoords(pos),
        }
    })

    const hasExplicitPos = connectedChars.some(char => {
        const pos = prod?.swapCharacter
            ? (input.scene.positions[char.id] ?? inheritedSwapPos)
            : input.scene.positions[char.id]
        return pos !== undefined && pos !== 'auto'
    })

    // Hydrate merged Scene + connected Character Precise References
    const {
        charImages,
        charStrength,
        charFidelity,
        charReferenceType,
        charCacheKeys,
    } = await hydratePreciseReferenceItems(normalizedRefs.precise, {
        persistentAssets: input.persistentAssets,
    })

    // Hydrate Vibe Transfer + model-keyed cache lookup
    const vibeImages: string[] = []
    const vibeAssetIds: string[] = []
    const vibeInfo: number[] = []
    const vibeStrength: number[] = []
    const preEncodedVibes: (string | null)[] = []
    const cachedVibeAssetSet = new Set<string>()

    for (const ref of normalizedRefs.vibe) {
        if (!ref.item.assetId) {
            throw new Error(`Vibe Transfer '${ref.item.name}'의 원본 이미지가 없어요.`)
        }
        const asset = await getReferenceAsset(ref.item.assetId, { persistent: input.persistentAssets })
        const cachedEncoding = await getVibeEncoding(
            {
                assetId: ref.item.assetId,
                modelId: normalizedSettings.model,
                informationExtracted: ref.informationExtracted,
            },
            { persistent: input.persistentAssets },
        )
        if (!asset && !cachedEncoding) {
            throw new Error(`Vibe Transfer '${ref.item.name}' 자산을 찾지 못했어요. 다시 첨부해 주세요.`)
        }
        if (ref.item.preEncodedOnly && !cachedEncoding) {
            throw new Error(`'${ref.item.name}'에는 현재 모델(${normalizedSettings.entry.name})·IE(${ref.informationExtracted.toFixed(2)})용 사전 인코딩이 없어요.`)
        }
        if (cachedEncoding) {
            cachedVibeAssetSet.add(`${ref.item.assetId}:${normalizedSettings.model}:${ref.informationExtracted.toFixed(2)}`)
        }
        vibeImages.push(asset?.dataUrl ?? ref.item.thumbnail ?? '')
        vibeAssetIds.push(ref.item.assetId)
        vibeInfo.push(ref.informationExtracted)
        vibeStrength.push(ref.strength)
        preEncodedVibes.push(cachedEncoding)
    }

    // Hydrate Image2Image
    let sourceImage: string | undefined
    let i2iWidth: number | undefined
    let i2iHeight: number | undefined
    if (normalizedRefs.i2i) {
        const ref = normalizedRefs.i2i
        if (!ref.item.assetId) {
            throw new Error(`Image2Image '${ref.item.name}'의 원본 이미지가 없어요.`)
        }
        const asset = await getReferenceAsset(ref.item.assetId, { persistent: input.persistentAssets })
        if (!asset) {
            throw new Error(`Image2Image '${ref.item.name}' 자산을 찾지 못했어요. 다시 첨부해 주세요.`)
        }
        sourceImage = asset.dataUrl
        const snapped = snapNaiResolution(asset.width, asset.height)
        i2iWidth = snapped.width
        i2iHeight = snapped.height
    }

    const clampedSize = clampOfficialResolutionPair(effective.size.width, effective.size.height, 'width')
    const finalWidth = i2iWidth ?? clampedSize.width
    const finalHeight = i2iHeight ?? clampedSize.height
    const baseSeed = prod?.seedOverride !== undefined ? prod.seedOverride : parseOptionalSeed(input.seedText)

    const paramsTemplate: GenerationParams = {
        prompt: finalAssembledPrompt,
        negative_prompt: effectiveUc,
        model: normalizedSettings.model,
        width: finalWidth,
        height: finalHeight,
        steps: normalizedSettings.steps,
        cfg_scale: normalizedSettings.guidance,
        cfg_rescale: normalizedSettings.rescale,
        sampler: normalizedSettings.sampler,
        scheduler: normalizedSettings.noise,
        smea: false,
        smea_dyn: false,
        variety: normalizedSettings.variety,
        seed: baseSeed ?? randomSeed(),
        qualityToggle: qualityPresetToLegacyToggle(normalizedSettings.quality),
        qualityPreset: normalizedSettings.quality,
        promptMode: normalizedSettings.mode,
        ucPreset: ucPresetIdToIndex(normalizedSettings.ucPreset),
        transparentBackground: normalizedSettings.transparent,
        characterPrompts,
        characterPositionEnabled: characterPrompts.length > 0 && hasExplicitPos,
        imageFormat: input.imageFormat ?? 'png',
        ...(charImages.length > 0
            ? {
                charImages,
                charStrength,
                charFidelity,
                charReferenceType,
                charCacheKeys,
            }
            : {}),
        ...(vibeImages.length > 0
            ? {
                vibeImages,
                vibeAssetIds,
                vibeInfo,
                vibeStrength,
                preEncodedVibes,
                normalizeReferenceStrengthMultiple: normalizedRefs.vibeNormalizeStrength,
            }
            : {}),
        ...(sourceImage !== undefined && normalizedRefs.i2i
            ? {
                sourceImage,
                strength: normalizedRefs.i2i.strength,
                noise: normalizedRefs.i2i.noise,
            }
            : {}),
    }

    // Validate immediately against the authoritative model capability validator.
    validateNovelAiGenerationParams(paramsTemplate)

    const cost = estimateWorkbenchSceneCost({
        state: input.state,
        scene: input.scene,
        characters: input.characters,
        count: input.count,
        activeCredentialsAreOpus: input.activeCredentialsAreOpus,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        encodedVibeCheck: (assetId, modelId, ie) =>
            cachedVibeAssetSet.has(`${assetId}:${modelId}:${ie.toFixed(2)}`),
        overrideDimensions: { width: finalWidth, height: finalHeight },
        swapCharacter: prod?.swapCharacter ?? null,
        characterRefMode: prod?.characterRefMode,
    })

    const outputTarget: WorkbenchGenerationPlan['outputTarget'] = {
        sceneId: input.scene.sceneId,
        sceneName: input.sceneName,
        parentFolderId: input.folderId ?? DEFAULT_GENERATION_FOLDER_ID,
        parentDirectory: input.outputDirectory,
        folderPaths: [...(input.folderPaths ?? [])],
        childSegment: prod?.subfolderName ? sanitizeSubfolderSegment(prod.subfolderName) : null,
        exactDirectory: prod?.isCustomFolderOverride === true,
        allowOverwrite: prod === undefined,
    }
    const finalOutputDirectory = resolveSceneOutputTarget({
        ...outputTarget,
        sceneOutputs: input.state.sceneOutputs,
        at: new Date(),
    }).directory

    const planId = globalThis.crypto?.randomUUID?.()
        ?? `wb-plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

    return {
        planId,
        sceneId: input.scene.sceneId,
        sceneName: input.sceneName,
        presetId: input.scene.presetId,
        folderId: input.folderId,
        outputDirectory: finalOutputDirectory,
        outputTarget,
        sceneOutputs: input.state.sceneOutputs,
        ...(input.defaultOutputRoot === undefined ? {} : { defaultOutputRoot: input.defaultOutputRoot }),
        useAbsolutePath: input.useAbsolutePath,
        ...(prod?.isCustomFolderOverride ? { isCustomFolderOverride: true } : {}),
        count: Math.max(1, Math.min(50, Math.round(input.count) || 1)),
        baseSeed,
        normalizedSettings,
        normalizedRefs,
        assembledPrompt: finalAssembledPrompt,
        assembledUc: effectiveUc,
        paramsTemplate,
        cost,
        ...(prod
            ? {
                production: {
                    runId: prod.productionRunId,
                    jobKey: prod.productionJobKey,
                    slotKey: prod.productionSlotKey,
                    ...(prod.queueJobId ? { queueJobId: prod.queueJobId } : {}),
                    ...(prod.queueBatchId ? { queueBatchId: prod.queueBatchId } : {}),
                    ...(prod.idempotencyKey ? { idempotencyKey: prod.idempotencyKey } : {}),
                    ...(prod.maxAttempts !== undefined ? { maxAttempts: prod.maxAttempts } : {}),
                },
            }
            : {}),
    }
}

/**
 * Enqueues a validated workbench scene plan directly into the durable queue repository
 * with immutable dehydrated resources so `executeSceneQueueJob` runs through the Phase 1
 * single request gate, streams to `queueLivePreview`, saves, and ingests into Phase 4 SQLite.
 */
export async function enqueueRealWorkbenchGeneration(input: {
    readonly plan: WorkbenchGenerationPlan
    readonly approvedTotalAnlas: number
    readonly approvedAt?: string
    readonly sceneRevision?: number
    readonly streaming?: boolean
}): Promise<{ readonly batchId: string; readonly jobIds: readonly string[] }> {
    const operationId = useQueueStore.getState().beginEnqueueOperation('scene')
    try {
        // The folder, the file names and the Queue rows are decided in one turn, so a concurrent rename or
        // another run can neither move the folder away nor take the same number.
        return await runtimeWorkspaceMutationGate.runExclusive(
            generationFolderDocumentMutationKey(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID),
            () => enqueueReservedWorkbenchGeneration(input),
        )
    } finally {
        useQueueStore.getState().completeEnqueueOperation('scene', operationId)
    }
}

async function enqueueReservedWorkbenchGeneration(
    input: Parameters<typeof enqueueRealWorkbenchGeneration>[0],
): Promise<{ readonly batchId: string; readonly jobIds: readonly string[] }> {
    const { plan } = input
    if (!Number.isSafeInteger(input.approvedTotalAnlas) || input.approvedTotalAnlas < plan.cost.totalAnlas) {
        throw new Error('승인된 Anlas 한도가 예상 비용보다 작아 생성을 시작할 수 없어요.')
    }
    assertGenerationAtomicBatchAvailable(
        plan.count,
        plan.count,
        runtimeCapabilities.generationPublication.generationLimits,
    )
    const now = new Date()
    const createdAt = now.toISOString()
    const approvedAt = input.approvedAt ?? createdAt
    const batchId = plan.production?.queueBatchId ?? `wb-batch-${plan.planId}`
    const extension: 'png' | 'webp' = plan.paramsTemplate.imageFormat === 'webp' ? 'webp' : 'png'
    const mimeType = extension === 'webp' ? 'image/webp' : 'image/png'
    const materializer = getRuntimeQueueResourceMaterializer()
    const cache = new Map()
    const resourceRecordsMap = new Map<string, QueueResourceRecord>()

    const jobs: EnqueueGenerationJobInput[] = []
    const jobIds: string[] = []
    const rawHash = hashCanonicalValue({
        sceneId: plan.sceneId,
        model: plan.normalizedSettings.model,
        prompt: plan.assembledPrompt,
        uc: plan.assembledUc,
        width: plan.paramsTemplate.width,
        height: plan.paramsTemplate.height,
        count: plan.count,
        createdAt,
    })
    const batchPlanHash: `sha256:${string}` = `sha256:${rawHash}`
    const compositionPlanHash = batchPlanHash as unknown as CompositionPlanHash
    const sceneRevision = Math.max(1, input.sceneRevision ?? 1)
    const sceneBinding: SceneGenerationBinding = Object.freeze({
        resourceType: 'scene-document',
        resourceId: `${plan.presetId}:${plan.sceneId}`,
        revision: sceneRevision,
        contentHash: batchPlanHash,
    })

    const deps = getRuntimeMainQueueDependencies()
    const authoritativeBinding = await deps.outputReservations.getAuthoritativeFolderBinding(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
    const currentBinding = deps.outputReservations.getCurrentFolderBinding()
    if (!authoritativeBinding || !currentBinding || canonicalSerialize(authoritativeBinding) !== canonicalSerialize(currentBinding)) {
        throw new Error('출력 폴더 설정이 변경되었어요. 잠시 후 다시 시도해 주세요.')
    }
    const folderBinding = authoritativeBinding
    if (plan.folderId && !plan.isCustomFolderOverride) {
        const authDoc = await new IndexedDbGenerationFolderRepository().getDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
        if (authDoc && authDoc.folders.some(f => f.id === plan.folderId)) {
            const resolvedAuthDir = resolveGenerationFolderDiskPath(
                plan.folderId,
                authDoc.folders,
                plan.defaultOutputRoot ?? plan.outputTarget.parentDirectory,
            )
            if (normalizeDiskPath(resolvedAuthDir).toLowerCase()
                !== normalizeDiskPath(plan.outputTarget.parentDirectory).toLowerCase()) {
                throw new Error('선택한 폴더 경로가 최신 설정과 달라졌어요. 폴더를 다시 확인해 주세요.')
            }
        }
    }
    if (isDesktopRuntime && plan.useAbsolutePath) {
        await authorizeNativeDirectory(plan.outputTarget.parentDirectory)
    }

    const output = resolveSceneOutputTarget({
        ...plan.outputTarget,
        sceneOutputs: await readSceneOutputs() ?? plan.sceneOutputs,
        at: now,
    })
    const fileName = `${output.fileStem}.${extension}`
    const preparedJobs: Array<{
        readonly ordinal: number
        readonly jobId: string
        readonly seed: number
        readonly params: GenerationParams
        readonly allocationRequest: OutputCommitSetPlanningRequest
    }> = []

    for (let ordinal = 0; ordinal < plan.count; ordinal++) {
        const seed = plan.baseSeed !== null ? ((plan.baseSeed + ordinal) % 4_294_967_296) : randomSeed()
        const params: GenerationParams = {
            ...plan.paramsTemplate,
            seed,
        }
        const jobId = (plan.count === 1 && plan.production?.queueJobId)
            ? plan.production.queueJobId
            : `${batchId}-job-${ordinal + 1}`
        preparedJobs.push({
            ordinal,
            jobId,
            seed,
            params,
            allocationRequest: {
                destination: {
                    directory: output.directory,
                    useAbsolutePath: plan.useAbsolutePath,
                    workflowDefaultDirectory: 'NAI_Blue_Scene',
                    fileName,
                    extension,
                    collisionPolicy: 'error',
                },
                claimPlan: {
                    fileName,
                    imageFormat: extension,
                    metadataMode: useSettingsStore.getState().metadataMode,
                    preserveProviderOriginal: false,
                },
                collisionPolicy: 'suffix',
                ...(output.name.kind === 'sequence'
                    ? { sequence: { rule: output.name.rule, issued: output.name.issued } }
                    : output.name.replaceExisting ? { replaceExisting: true } : {}),
                directoryAuthorityId: folderBinding.resourceId,
                folderBinding,
                reservationIdentity: {
                    reservationId: `output-reservation:${jobId}`,
                    batchId,
                    jobId,
                },
            },
        })
    }

    const allocations = await deps.outputReservations.planBatch(preparedJobs.map(item => item.allocationRequest))
    if (allocations.length !== preparedJobs.length) {
        throw new Error('출력 파일 예약 개수가 일치하지 않아요')
    }

    const reservations: OutputCommitSetReservation[] = []
    const v5AllowanceForConsent = plan.cost.pricingBasis === 'all-active-opus'
    let totalVerifiedJobAnlas = 0

    for (let index = 0; index < preparedJobs.length; index++) {
        const item = preparedJobs[index]
        const allocation = allocations[index]
        assertExactOutputCommitSetAllocation({
            ...item.allocationRequest.claimPlan,
            collisionPolicy: 'suffix',
            directoryAuthorityId: folderBinding.resourceId,
        }, allocation, outputFilesystemSemantics())

        const dehydrated = await dehydrateGenerationParams(item.params, materializer, cache)
        for (const record of dehydrated.records) {
            resourceRecordsMap.set(record.id, record)
        }

        const perJobAnlas = calculateGenerationParamsAnlasCost(
            item.params,
            plan.cost.pricingBasis,
            v5AllowanceForConsent,
        )
        totalVerifiedJobAnlas += perJobAnlas
        if (totalVerifiedJobAnlas > input.approvedTotalAnlas) {
            throw new Error(
                `실제 잡 예상 비용(${totalVerifiedJobAnlas} Anlas)이 승인된 금액(${input.approvedTotalAnlas} Anlas)을 넘어 생성을 중단했어요.`,
            )
        }
        const jobCostConsent = createAnlasCostConsentSnapshot({
            estimatedAnlas: perJobAnlas,
            maxAnlas: perJobAnlas,
            pricingBasis: plan.cost.pricingBasis,
            // User approval timestamp is captured before async output reservation & asset
            // dehydration, so clamp estimatedAt <= approvedAt after verifying perJobAnlas.
            estimatedAt: approvedAt < createdAt ? approvedAt : createdAt,
            approvedAt,
        })

        const reservation: OutputCommitSetReservation = {
            reservationSchemaVersion: 1,
            reservationId: `output-reservation:${item.jobId}`,
            batchId,
            jobId: item.jobId,
            folderBinding,
            directoryIdentity: allocation.directoryIdentity,
            relativePath: allocation.fileName,
            collisionPolicy: 'suffix',
            expectedExistingDigest: null,
            commitSet: allocation.commitSet,
            commitSetHash: allocation.commitSetHash,
            state: 'reserved',
            version: 1,
            updatedAt: createdAt,
        }
        const {
            batchId: _resBatchId,
            jobId: _resJobId,
            state: _resState,
            version: _resVersion,
            updatedAt: _resUpdatedAt,
            ...reservationSnapshot
        } = reservation

        const destinationBoundPlanHash: `sha256:${string}` = `sha256:${hashCanonicalValue({
            scenePlanHash: batchPlanHash,
            outputCommitSetHash: allocation.commitSetHash,
        })}`

        const encoded = encodeSceneJobSnapshot(
            {
                scene: { id: plan.sceneId, name: plan.sceneName },
                params: item.params,
                finalPrompt: plan.assembledPrompt,
                mimeType,
                saveContext: {
                    activePresetId: plan.presetId,
                    sceneSavePath: output.directory,
                },
                outputContext: {
                    useAbsoluteScenePath: plan.useAbsolutePath,
                    metadataMode: useSettingsStore.getState().metadataMode,
                    presetName: plan.presetId,
                    sceneName: plan.sceneName,
                    generationFolderId: plan.folderId,
                    generationFolderPath: output.parentDirectory,
                    directory: output.directory,
                    directorySegments: output.segments,
                    ...(allocation.replacesExisting ? { replaceExisting: true } : {}),
                    sceneSubfoldersEnabled: false,
                    fileName: allocation.fileName,
                },
                streaming: input.streaming ?? (useSettingsStore.getState().useStreaming && !plan.paramsTemplate.sourceImage),
                sequenceCommitProposal: null,
                planHash: compositionPlanHash,
                sceneBinding,
                batch: {
                    request: {
                        actor: { kind: 'user', id: 'local-user' },
                        preset: { id: plan.presetId, expectedRevision: sceneRevision },
                        items: [{ sceneId: plan.sceneId, count: plan.count }],
                        seedPolicy: plan.baseSeed !== null
                            ? { kind: 'increment', firstSeed: plan.baseSeed }
                            : { kind: 'random' },
                        execution: { failurePolicy: 'continue' },
                        budget: { maxImages: plan.count, maxAnlas: plan.cost.totalAnlas },
                    },
                    count: plan.count,
                    estimatedAnlas: plan.cost.totalAnlas,
                    planHash: destinationBoundPlanHash,
                },
                costConsent: jobCostConsent,
                ...(plan.production
                    ? {
                        production: {
                            runId: plan.production.runId,
                            jobKey: plan.production.jobKey,
                            slotKey: plan.production.slotKey,
                        },
                    }
                    : {}),
            },
            dehydrated,
        )

        jobIds.push(item.jobId)
        reservations.push(reservation)
        jobs.push({
            id: item.jobId,
            batchId,
            workflow: 'scene',
            sceneId: plan.sceneId,
            createdAt,
            priority: 100,
            ordinal: item.ordinal,
            compositionPlanHash: destinationBoundPlanHash,
            snapshot: bindOutputReservationSnapshot(encoded.snapshot, reservationSnapshot),
            maxAttempts: plan.production?.maxAttempts ?? 2,
            idempotencyKey: (plan.count === 1 && plan.production?.idempotencyKey)
                ? plan.production.idempotencyKey
                : `wb-job:${batchId}:${item.ordinal}`,
        })
    }

    const repo = getRuntimeQueueRepository()
    await repo.createBatchAndEnqueue({
        batch: {
            id: batchId,
            workflow: 'scene',
            origin: 'fresh',
            failurePolicy: 'continue',
            idempotencyKey: plan.production?.queueBatchId
                ? `wb-batch:${plan.production.queueBatchId}`
                : `wb-batch:${plan.planId}`,
            createdAt,
        },
        jobs,
        resources: [...resourceRecordsMap.values()],
        reservations,
    })

    await recordSceneOutputAllocation({
        sceneId: plan.sceneId,
        folder: output.folder,
        name: output.name,
        fileNames: allocations.map(allocation => allocation.fileName),
    })

    return { batchId, jobIds }
}

function renderMockSvgDataUrl(input: {
    readonly title: string
    readonly subtitle: string
    readonly seed: number
    readonly width: number
    readonly height: number
    readonly stepProgress: number
}): string {
    const hue = (input.seed % 360 + 360) % 360
    const hue2 = (hue + 48) % 360
    const safeTitle = input.title.replace(/[<>&"]/g, '').slice(0, 26)
    const safeSub = input.subtitle.replace(/[<>&"]/g, '').slice(0, 42)
    const blurAttr = input.stepProgress < 1 ? `opacity="${(0.45 + input.stepProgress * 0.55).toFixed(2)}"` : ''
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.min(640, input.width)}" height="${Math.min(800, input.height)}" viewBox="0 0 640 800"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="oklch(0.28 0.08 ${hue})"/><stop offset="100%" stop-color="oklch(0.18 0.07 ${hue2})"/></linearGradient></defs><rect width="640" height="800" fill="url(#g)"/><circle cx="320" cy="310" r="145" fill="oklch(0.68 0.14 ${hue})" fill-opacity="0.22" ${blurAttr}/><circle cx="290" cy="285" r="78" fill="oklch(0.76 0.14 ${hue2})" fill-opacity="0.28" ${blurAttr}/><rect x="44" y="620" width="552" height="128" rx="14" fill="oklch(0.14 0.02 250 / 0.78)"/><text x="68" y="666" fill="oklch(0.96 0.01 250)" font-family="sans-serif" font-size="24" font-weight="700">${safeTitle}</text><text x="68" y="700" fill="oklch(0.86 0.02 250)" font-family="sans-serif" font-size="16">${safeSub}</text><text x="68" y="730" fill="oklch(0.78 0.12 245)" font-family="monospace" font-size="14">seed ${input.seed} · ${input.width}×${input.height}</text></svg>`
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`
}

/**
 * Deterministic mock-mode streaming generator (0 Anlas, zero network/disk writes).
 * Publishes real `queueLivePreview` frames and ingests final images into `MemoryImageIndexAdapter`
 * so `ui-capture` visual checks and browser interaction tests exercise the exact same UI pipeline.
 */
export async function runMockWorkbenchGeneration(
    plan: WorkbenchGenerationPlan,
    options?: { readonly stepDelayMs?: number },
): Promise<readonly import('@/domain/image-index/types').ImageIndexItem[]> {
    const index = getRuntimeImageIndex()
    const batchId = plan.production?.queueBatchId ?? `mock-batch-${Date.now().toString(36)}`
    const stepDelayMs = options?.stepDelayMs ?? 140
    const createdItems: import('@/domain/image-index/types').ImageIndexItem[] = []

    for (let i = 0; i < plan.count; i++) {
        const seed = plan.baseSeed !== null ? ((plan.baseSeed + i) % 4_294_967_295) : randomSeed()
        const jobId = (plan.count === 1 && plan.production?.queueJobId) ? plan.production.queueJobId : `${batchId}-${i + 1}`
        const totalSteps = plan.normalizedSettings.steps
        queueLivePreview.begin({
            id: jobId,
            batchId,
            sceneId: plan.sceneId,
            workflow: 'scene',
            progress: { stage: 'generating', current: 0, total: totalSteps },
        })

        try {
            for (const fraction of [0.35, 0.72, 1]) {
                if (stepDelayMs > 0) {
                    await new Promise(resolve => setTimeout(resolve, stepDelayMs))
                }
                const frameDataUrl = renderMockSvgDataUrl({
                    title: plan.sceneName,
                    subtitle: plan.assembledPrompt || '(빈 프롬프트)',
                    seed,
                    width: plan.paramsTemplate.width,
                    height: plan.paramsTemplate.height,
                    stepProgress: fraction,
                })
                queueLivePreview.progress(jobId, {
                    stage: 'generating',
                    current: Math.round(totalSteps * fraction),
                    total: totalSteps,
                })
                const pngPreview = await svgDataUrlToPngDataUrl(frameDataUrl, 320, 400)
                if (pngPreview) queueLivePreview.frame(jobId, pngPreview)
            }

            const finalSvg = renderMockSvgDataUrl({
                title: plan.sceneName,
                subtitle: plan.assembledPrompt || '(빈 프롬프트)',
                seed,
                width: plan.paramsTemplate.width,
                height: plan.paramsTemplate.height,
                stepProgress: 1,
            })
            const finalPng = (await svgDataUrlToPngDataUrl(finalSvg, 480, 600)) ?? finalSvg
            const base64Body = finalPng.replace(/^data:[^;]+;base64,/, '')
            const nowMs = Date.now()
            const output = resolveSceneOutputTarget({ ...plan.outputTarget, sceneOutputs: plan.sceneOutputs, at: new Date(nowMs) })
            const fileStem = output.name.kind === 'sequence'
                ? sequenceFileStem(output.name.rule, output.name.issued + 1 + i)
                : output.fileStem
            const fileName = withDuplicateSuffix(`${fileStem}.png`, output.name.kind === 'sequence' ? 0 : i)
            const folderId = plan.folderId ?? 'generation-folder-default'
            const ingested = await index.ingestGeneratedImage({
                id: `mock-img:${jobId}`,
                folderId,
                sceneIds: [plan.sceneId],
                fileName,
                filePath: `${plan.outputDirectory}/${fileName}`,
                fileSize: base64Body.length,
                mtimeMs: nowMs,
                createdAt: nowMs,
                width: plan.paramsTemplate.width,
                height: plan.paramsTemplate.height,
                format: 'png',
                contentSha256: `sha256:${seed.toString(16).padStart(12, '0')}`,
                seed,
                model: plan.normalizedSettings.model,
                prompt: plan.assembledPrompt,
                negativePrompt: plan.assembledUc,
                parsedParamsJson: JSON.stringify({
                    model: plan.normalizedSettings.model,
                    width: plan.paramsTemplate.width,
                    height: plan.paramsTemplate.height,
                    steps: plan.normalizedSettings.steps,
                    cfgScale: plan.normalizedSettings.guidance,
                    cfgRescale: plan.normalizedSettings.rescale,
                    sampler: plan.normalizedSettings.sampler,
                    noiseSchedule: plan.normalizedSettings.noise,
                    variety: plan.normalizedSettings.variety,
                    qualityPreset: plan.normalizedSettings.quality,
                    promptMode: plan.normalizedSettings.mode,
                    transparentBackground: plan.normalizedSettings.transparent,
                    ucPreset: plan.normalizedSettings.ucPreset,
                    seed,
                }),
                rawFormat: 'png',
                source: 'generated',
                productionRunId: plan.production?.runId ?? null,
                productionJobKey: plan.production?.jobKey ?? null,
                excluded: false,
                seen: false,
                favorite: false,
                sidecarPath: null,
                artifactId: `mock-artifact:${jobId}`,
                sourceJobId: jobId,
            }, base64Body)
            createdItems.push(ingested)

            notifyImageIndexChanged({
                sceneId: plan.sceneId,
                folderId,
                imageId: ingested.id,
                productionRunId: plan.production?.runId ?? null,
                productionJobKey: plan.production?.jobKey ?? null,
            })
        } finally {
            queueLivePreview.finish(jobId)
        }
    }
    return createdItems
}

async function svgDataUrlToPngDataUrl(svgDataUrl: string, width: number, height: number): Promise<string | null> {
    if (typeof Image === 'undefined' || typeof document === 'undefined') return null
    return new Promise(resolve => {
        const img = new Image()
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas')
                canvas.width = width
                canvas.height = height
                const ctx = canvas.getContext('2d')
                if (!ctx) { resolve(null); return }
                ctx.drawImage(img, 0, 0, width, height)
                resolve(canvas.toDataURL('image/png'))
            } catch {
                resolve(null)
            }
        }
        img.onerror = () => resolve(null)
        img.src = svgDataUrl
    })
}
