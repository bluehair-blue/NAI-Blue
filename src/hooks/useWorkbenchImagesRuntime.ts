import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react'
import {
    normalizeSceneOutputSettings,
    SINGLE_IMAGE_NAME,
    SINGLE_IMAGE_SCENE_ID,
    type SceneOutputSettings,
} from '@/domain/image-output/output-naming'
import { nativePathExists } from '@/platform/native-file-system'
import { resolveSceneOutputTarget } from '@/domain/image-output/scene-output-target'
import { renameSceneWithFolder } from '@/services/workbench/rename-scene'
import type { OutputDestinationView } from '@/components/images/OutputDestinationSection'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import {
    DEFAULT_GENERATION_FOLDER_ID,
    type GenerationFolderDocument,
    type GenerationFolderV2,
} from '@/domain/generation-folders'
import {
    getNaiModelCapabilityEntry,
    NAI_MODEL_CAPABILITY_TABLE,
} from '@/domain/generation/model-capability-table'
import {
    resolveGalleryPageSize,
    resolveThumbTierForView,
} from '@/domain/image-index/pagination'
import {
    THUMB_TIER_SM,
    type FileRenameSpec,
    type FolderScanResult,
    type FolderWatchStatus,
    type FolderWatchTarget,
    type ImageDetailRecord,
    type ImageIndexItem,
    type ImagePageQuery,
    type ImagePageResult,
    type ImageSortKey,
} from '@/domain/image-index/types'
import {
    getJobRemainingCount,
    makePairKey,
    parsePairKey,
} from '@/domain/production/operations'
import type { ProductionSceneEntry } from '@/domain/production/types'
import { useProductionRuntime } from '@/hooks/useProductionRuntime'
import {
    convertMetadataToPromptPreset,
    convertMetadataToWorkbenchCharacters,
    convertMetadataToWorkbenchScene,
    type MetadataConvertInput,
} from '@/domain/workbench/metadata-converter'
import {
    buildWorkbenchFolderTree,
    filterWorkbenchFolderRows,
    isPathUnder,
    joinDiskPath,
    normalizeDiskPath,
} from '@/domain/workbench/folder-tree'
import {
    buildHistorySettingsPatch,
    doesHistoryMatchEditor,
    type HistoryImageMetadataInput,
    type HistoryUndoSnapshot,
} from '@/domain/workbench/history-settings'
import {
    assembleScenePrompts,
    dropFlowItemInOwner,
    getVisibleFlowItems,
    linkPresetInOwner,
    moveFlowItemInOwner,
    resolveEffectiveSceneParts,
    restoreGlobalToOwner,
    restorePresetUcInOwner,
    setFlowSlotInOwner,
    swapPresetInOwner,
    syncFlowFromRawText,
    toggleFlowBreakInOwner,
    ucPresetIndexToId,
    unlinkPresetInOwner,
    unpackGlobalInScene,
    unpackPresetInOwner,
    unpackUcPresetInScene,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import type { NaiUcPresetId } from '@/domain/generation/model-capability-table'
import { normalizeWorkbenchSettingsForModel } from '@/domain/workbench/model-normalization'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    DEFAULT_LIBRARY_FOLDER_NAME,
    type CharacterPositionValue,
    type FlowChannel,
    type GalleryContentMode,
    type GalleryGridCols,
    type GalleryViewMode,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchPartKey,
    type WorkbenchRefImageItem,
    type WorkbenchRefKind,
    type WorkbenchRefsPart,
    type WorkbenchSettingsPart,
    type WorkbenchSizePart,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    buildPresetLookup,
    collectFolderIdsUnderPath,
    countScenesUnderFolderPath,
    describeFolderScanFailure,
    queryUsedIn,
    registerExternalSceneFolderCommand,
    resolveGalleryModeAfterFolderRegistration,
    resolveGenerationFolderDiskPath,
} from '@/application/workbench/workbench-commands'
import {
    ensureMissingThumbnails,
    patchItemsWithReadyThumbnails,
    resolveSceneCoverUrl,
    selectMissingThumbnailIds,
    type ThumbnailFillOutcome,
} from '@/application/image-index/thumbnail-fill'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { toast } from '@/lib/toast'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { subscribeNativeImageIndexEvents } from '@/platform/image-index-events-bridge'
import { IS_QA_BUILD } from '@/platform/qa-runtime'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import { resolveErrorGuidance } from '@/domain/diagnostics/error-guidance'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useAgentTelemetryStore } from '@/stores/agent-telemetry-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useQueueStore } from '@/stores/queue-store'
import { useSceneStore } from '@/stores/scene-store'
import {
    applyGenerationFolderDocumentProjection,
    initializeGenerationFolderAuthority,
    useSettingsStore,
} from '@/stores/settings-store'
import { useToolsStore } from '@/stores/tools-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { mobileForegroundCoordinator } from '@/services/mobile/mobile-foreground-coordinator'
import { getRuntimeQueueRepository } from '@/services/queue/indexeddb-queue-repository'
import { queueLivePreview } from '@/services/queue/queue-live-preview'
import { getRuntimeDurableQueueCoordinator } from '@/services/queue/runtime'
import { notifyImageIndexChanged, subscribeImageIndexChanges } from '@/services/workbench/image-index-events'
import {
    importImagesToFolder,
    revealImageFileInExplorer,
    type ImportTargetFormat,
} from '@/services/workbench/image-import-service'
import type { NAIMetadata } from '@/lib/metadata-parser'
import { splitFileName } from '@/domain/image-index/rename-template'
import {
    type MockSceneMeta,
    type MockWorkbenchDataset,
} from '@/services/workbench/mock-workbench-seed'
import {
    ensureMockWorkbenchLoaded,
    getMockWorkbenchSnapshot,
    subscribeMockWorkbench,
    updateMockWorkbench,
} from '@/services/workbench/mock-workbench-store'
import {
    encodeWorkbenchVibeItem,
    ingestReferenceFile,
    ingestReferenceFromDataUrl,
    readOriginalImageAsDataUrl,
} from '@/services/workbench/reference-image-service'
import { getVibeEncoding } from '@/services/workbench/reference-asset-store'
import { createTauriWorkbenchDiskPort } from '@/services/workbench/tauri-workbench-disk'
import {
    buildWorkbenchGenerationPlan,
    enqueueRealWorkbenchGeneration,
    estimateWorkbenchSceneCost,
    runMockWorkbenchGeneration,
    type WorkbenchGenerationPlan,
} from '@/services/workbench/workbench-scene-generation'
import type { FolderRowView } from '@/components/images/FoldersBlock'
import type { GalleryImageCardItem, GallerySceneCardItem } from '@/components/images/GalleryBlock'
import type { BoardSceneEntry } from '@/components/images/BoardBlock'
import type { SheetHistoryThumb } from '@/components/images/EditSheet'
import type { HistoryScopeMode, HistoryShotViewItem } from '@/components/images/HistoryBlock'
import type { MoveFolderOption } from '@/components/images/ImageMoveDialog'

export interface PendingConsentRequest {
    readonly title: string
    readonly description: string
    readonly totalAnlas: number
    readonly lines: readonly { readonly label: string; readonly value: string }[]
    readonly confirmLabel: string
    readonly onConfirm: () => Promise<void>
}

function createDefaultSceneWorkbenchRecord(
    sceneId: string,
    presetId: string,
    nowIso = new Date().toISOString(),
): SceneWorkbenchRecord {
    return {
        sceneId,
        presetId,
        flow: [{ kind: 'base' }],
        ucFlow: [{ kind: 'globalUc' }],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt: '',
        uc: '',
        characterIds: [],
        positions: {},
        own: createDefaultWorkbenchParts(),
        syncedDocumentRevision: 0,
        updatedAt: nowIso,
    }
}

function createId(prefix: string): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 10)}`
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

interface MobileSingleResumeContext {
    readonly plan: WorkbenchGenerationPlan
    readonly approvedRemainingAnlas: number
    readonly approvedAt?: string
    readonly nextOrdinal: number
    readonly isMock: boolean
    readonly onSceneStart?: (sceneId: string) => void
    readonly onSceneEnd?: (sceneId: string) => void
}

const MOBILE_SINGLE_JOB_TIMEOUT_MS = 10 * 60_000

const mobileSingleRunState: {
    registered: boolean
    running: boolean
    stopping: boolean
    done: number
    total: number
    resumeContext: MobileSingleResumeContext | null
} = {
    registered: false,
    running: false,
    stopping: false,
    done: 0,
    total: 0,
    resumeContext: null,
}

async function waitForMobileSingleJobTerminal(
    jobId: string,
    hasDrainError: () => boolean,
): Promise<'saved' | 'failed' | 'outcome_unknown'> {
    const repo = getRuntimeQueueRepository()
    const deadline = Date.now() + MOBILE_SINGLE_JOB_TIMEOUT_MS
    let consecutiveReadErrors = 0
    while (Date.now() < deadline) {
        if (hasDrainError()) return 'failed'
        let job: Awaited<ReturnType<typeof repo.getJob>> | undefined
        try {
            job = await repo.getJob(jobId)
            consecutiveReadErrors = 0
        } catch {
            consecutiveReadErrors += 1
            if (consecutiveReadErrors >= 5) return 'outcome_unknown'
            await new Promise(resolve => setTimeout(resolve, 250))
            continue
        }
        if (!job) return 'outcome_unknown'
        if (job.state === 'succeeded') return 'saved'
        if (job.state === 'blocked') {
            return job.blockReason === 'provider-outcome-unknown' ? 'outcome_unknown' : 'failed'
        }
        if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'skipped') {
            return 'failed'
        }
        await new Promise(resolve => setTimeout(resolve, 200))
    }
    return 'outcome_unknown'
}

function ensureMobileSingleRunnerRegistered(): void {
    if (!isMobileRuntime || mobileSingleRunState.registered) return
    mobileSingleRunState.registered = true
    mobileForegroundCoordinator.registerRunner({
        path: 'single',
        isRunning: () => mobileSingleRunState.running && !mobileSingleRunState.stopping,
        getProgress: () => ({
            done: mobileSingleRunState.done,
            total: mobileSingleRunState.total,
        }),
        pause: () => {
            mobileSingleRunState.stopping = true
        },
        resume: () => {
            if (mobileSingleRunState.running && mobileSingleRunState.stopping) {
                mobileSingleRunState.stopping = false
                mobileForegroundCoordinator.refreshKeepScreenOn()
                return
            }
            const pending = mobileSingleRunState.resumeContext
            if (pending && !mobileSingleRunState.running) {
                void runMobileSingleGeneration(pending)
            }
        },
    })
}

async function runMobileSingleGeneration(ctx: MobileSingleResumeContext): Promise<void> {
    ensureMobileSingleRunnerRegistered()
    if (mobileSingleRunState.running) {
        toast({ title: '이미 단일 생성이 진행 중이에요' })
        return
    }
    const fg = mobileForegroundCoordinator.getSnapshot()
    if (fg.outcomeUnknownIntent !== null) {
        toast({
            title: '직전 생성 결과 확인이 필요해요',
            description: '상단 안내 배너에서 확인한 뒤 다시 시작해 주세요.',
            variant: 'destructive',
        })
        return
    }
    if (!fg.isForeground) return
    if (fg.pauseReason === 'background') {
        mobileForegroundCoordinator.dismissBanner()
    }
    mobileForegroundCoordinator.notifyManualResume()

    mobileSingleRunState.running = true
    mobileSingleRunState.stopping = false
    mobileSingleRunState.done = ctx.nextOrdinal
    mobileSingleRunState.total = ctx.plan.count
    mobileSingleRunState.resumeContext = null
    mobileForegroundCoordinator.refreshKeepScreenOn()
    ctx.onSceneStart?.(ctx.plan.sceneId)

    let approvedRemainingAnlas = ctx.approvedRemainingAnlas
    let hadError = false

    try {
        for (let ordinal = ctx.nextOrdinal; ordinal < ctx.plan.count; ordinal += 1) {
            if (mobileSingleRunState.stopping) {
                mobileSingleRunState.resumeContext = {
                    ...ctx,
                    approvedRemainingAnlas,
                    nextOrdinal: ordinal,
                }
                break
            }

            const remainingCount = Math.max(1, ctx.plan.count - ordinal)
            const perSlotEstimate = ctx.plan.count === 1
                ? ctx.plan.cost.totalAnlas
                : Math.min(
                    approvedRemainingAnlas,
                    Math.max(ctx.plan.cost.perImageAnlas, Math.ceil(approvedRemainingAnlas / remainingCount)),
                )
            const slotPlan: WorkbenchGenerationPlan = {
                ...ctx.plan,
                planId: `${ctx.plan.planId}-s-${ordinal + 1}`,
                count: 1,
                baseSeed: ctx.plan.baseSeed !== null ? ((ctx.plan.baseSeed + ordinal) % 4_294_967_296) : null,
                // Only the first image may replace an older file; the rest would replace each other.
                outputTarget: { ...ctx.plan.outputTarget, allowOverwrite: ctx.plan.outputTarget.allowOverwrite && ordinal === 0 },
                cost: {
                    ...ctx.plan.cost,
                    totalAnlas: perSlotEstimate,
                },
            }

            const requestId = `single-${slotPlan.planId}`
            if (!mobileForegroundCoordinator.tryBeginDispatchIntent({
                requestId,
                path: 'single',
                label: ctx.plan.sceneName,
                startedAtMs: Date.now(),
            })) {
                mobileSingleRunState.stopping = true
                mobileSingleRunState.resumeContext = {
                    ...ctx,
                    approvedRemainingAnlas,
                    nextOrdinal: ordinal,
                }
                break
            }

            let outcome: 'saved' | 'failed' | 'outcome_unknown' = 'failed'
            try {
                if (ctx.isMock) {
                    await runMockWorkbenchGeneration(slotPlan)
                    outcome = 'saved'
                } else {
                    const { jobIds } = await enqueueRealWorkbenchGeneration({
                        plan: slotPlan,
                        approvedTotalAnlas: approvedRemainingAnlas,
                        approvedAt: ctx.approvedAt,
                    })
                    let drainError: string | null = null
                    try {
                        const coordinator = getRuntimeDurableQueueCoordinator()
                        coordinator.start()
                        void coordinator.drain().catch(err => {
                            drainError = err instanceof Error ? err.message : String(err)
                        })
                    } catch (err) {
                        drainError = err instanceof Error ? err.message : String(err)
                    }
                    outcome = jobIds[0]
                        ? await waitForMobileSingleJobTerminal(jobIds[0], () => drainError !== null)
                        : 'failed'
                }
            } catch (error) {
                outcome = 'failed'
                toast({
                    title: '생성을 시작하지 못했어요',
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
            } finally {
                mobileForegroundCoordinator.settleDispatchIntent(requestId, outcome)
            }

            if (outcome === 'saved') {
                mobileSingleRunState.done = ordinal + 1
                approvedRemainingAnlas = Math.max(0, approvedRemainingAnlas - perSlotEstimate)
            } else {
                hadError = true
                mobileForegroundCoordinator.notifyErrorPaused(mobileSingleRunState.done, mobileSingleRunState.total)
                break
            }
        }

        if (!hadError && mobileSingleRunState.done >= mobileSingleRunState.total) {
            if (mobileSingleRunState.stopping) {
                mobileForegroundCoordinator.dismissBanner()
            }
            mobileForegroundCoordinator.notifyGenerationCompleted(mobileSingleRunState.done, mobileSingleRunState.total)
            toast({ title: `${ctx.plan.sceneName} ${mobileSingleRunState.done}장 생성을 마쳤어요` })
        } else if (
            !hadError
            && mobileSingleRunState.stopping
            && mobileSingleRunState.done < mobileSingleRunState.total
            && !mobileSingleRunState.resumeContext
        ) {
            mobileSingleRunState.resumeContext = {
                ...ctx,
                approvedRemainingAnlas,
                nextOrdinal: mobileSingleRunState.done,
            }
        }
    } finally {
        mobileSingleRunState.running = false
        mobileSingleRunState.stopping = false
        mobileForegroundCoordinator.refreshKeepScreenOn()
        ctx.onSceneEnd?.(ctx.plan.sceneId)
    }
}

function parseDetailMetadata(item: ImageIndexItem, detail: ImageDetailRecord | null): HistoryImageMetadataInput {
    let parsed: Record<string, unknown> = {}
    if (detail?.parsedParamsJson) {
        try {
            const candidate = JSON.parse(detail.parsedParamsJson)
            if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>
        } catch {
            // Ignore non-JSON params
        }
    }
    return {
        model: (typeof parsed.model === 'string' ? parsed.model : null) ?? (item.model || null),
        prompt: detail?.prompt ?? null,
        negativePrompt: detail?.negativePrompt ?? null,
        width: item.width,
        height: item.height,
        steps: typeof parsed.steps === 'number' ? parsed.steps : null,
        cfgScale: typeof parsed.cfgScale === 'number' ? parsed.cfgScale : null,
        cfgRescale: typeof parsed.cfgRescale === 'number' ? parsed.cfgRescale : null,
        sampler: typeof parsed.sampler === 'string' ? parsed.sampler : null,
        noiseSchedule: typeof parsed.noiseSchedule === 'string' ? parsed.noiseSchedule : null,
        variety: typeof parsed.variety === 'boolean' ? parsed.variety : null,
        qualityPreset: typeof parsed.qualityPreset === 'string' ? (parsed.qualityPreset as HistoryImageMetadataInput['qualityPreset']) : null,
        promptMode: typeof parsed.promptMode === 'string' ? (parsed.promptMode as HistoryImageMetadataInput['promptMode']) : null,
        transparentBackground: typeof parsed.transparentBackground === 'boolean' ? parsed.transparentBackground : null,
        ucPreset: typeof parsed.ucPreset === 'string'
            ? (parsed.ucPreset as HistoryImageMetadataInput['ucPreset'])
            : typeof parsed.ucPreset === 'number'
                ? ucPresetIndexToId(parsed.ucPreset)
                : null,
        seed: item.seed,
    }
}

const ABSOLUTE_DISK_PATH_PATTERN = /^[A-Za-z]:[/\\]|^\\\\|^\//
const METADATA_DRAIN_BATCH_SIZE = 200
// Bounds one drain at 100k images so a backend that never reports progress cannot spin forever.
const METADATA_DRAIN_MAX_BATCHES = 500
const METADATA_DRAIN_NOTIFY_INTERVAL_MS = 1500

/** The batch's output folder from live agent telemetry, else from its first queued job's scene. */
async function resolveBatchFolderId(
    batchId: string,
    sceneFolderId: (sceneId: string) => string | null,
): Promise<string | null> {
    const telemetry = useAgentTelemetryStore.getState()
    const run = telemetry.activeRuns[batchId] ?? telemetry.recentRuns.find(item => item.batchId === batchId)
    if (run?.folderId) return run.folderId
    let sceneId = run?.sceneId ?? null
    if (!sceneId) {
        try {
            const page = await getRuntimeQueueRepository().listJobs({ batchId, limit: 1 })
            sceneId = page.items[0]?.sceneId ?? null
        } catch {
            return null
        }
    }
    return sceneId ? sceneFolderId(sceneId) : null
}

export function useWorkbenchImagesRuntime() {
    const backend = useWorkbenchBackend()
    const isMock = backend.mode === 'mock'

    // Real stores
    const realHydrated = useWorkbenchDataStore(s => s.hydrated)
    const realState = useWorkbenchDataStore(s => s.state)
    const realScenes = useWorkbenchDataStore(s => s.scenes)
    const realPresets = useWorkbenchDataStore(s => s.presets)
    const hydrateWorkbench = useWorkbenchDataStore(s => s.hydrate)
    const updateAtomic = useWorkbenchDataStore(s => s.updateAtomic)

    const realScenePresets = useSceneStore(s => s.presets)
    const realActivePresetId = useSceneStore(s => s.activePresetId)

    const realCharPresets = useCharacterPromptStore(s => s.presets)
    const addCharPreset = useCharacterPromptStore(s => s.addPreset)
    const updateCharPreset = useCharacterPromptStore(s => s.updatePreset)

    const settingsSavePath = useSettingsStore(s => s.savePath)
    const settingsSceneSavePath = useSettingsStore(s => s.sceneSavePath)
    const settingsGenerationFolders = useSettingsStore(s => s.generationFolders)
    const settingsFolderDocument = useSettingsStore(s => s.generationFolderDocument)
    const selectedBatchId = useQueueStore(s => s.selectedBatchId)

    const activeToken = useAuthStore(s => s.getActiveTokens()[0]?.token ?? null)
    const isOpus = useAuthStore(selectActiveCredentialsAreOpus)
    const v5OpusAvailable = useAuthStore(selectV5OpusAllowanceAvailable)
    const opusUsagePercent = useAuthStore(s => {
        const usage = (s.slot1Enabled && s.opusUsage) ? s.opusUsage : (s.slot2Enabled ? s.opusUsage2 : null)
        return typeof usage?.percent === 'number' ? Math.round(usage.percent) : null
    })
    const refreshAllAnlas = useAuthStore(s => s.refreshAllAnlas)

    // Shell state
    const sheetOpen = useWorkbenchShellStore(s => s.sheetOpen)
    const sheetKind = useWorkbenchShellStore(s => s.sheetKind)
    const activeCharacterId = useWorkbenchShellStore(s => s.activeCharacterId)
    const sheetFromProduction = useWorkbenchShellStore(s => s.sheetFromProduction)
    const openSheet = useWorkbenchShellStore(s => s.openSheet)
    const openCharacterSheet = useWorkbenchShellStore(s => s.openCharacterSheet)
    const closeSheet = useWorkbenchShellStore(s => s.closeSheet)
    const productionOpen = useWorkbenchShellStore(s => s.productionOpen)
    const openProduction = useWorkbenchShellStore(s => s.openProduction)
    const closeProduction = useWorkbenchShellStore(s => s.closeProduction)
    const historyOpen = useWorkbenchShellStore(s => s.historyOpen)
    const openHistory = useWorkbenchShellStore(s => s.openHistory)
    const closeHistory = useWorkbenchShellStore(s => s.closeHistory)
    const pendingHistoryRequest = useWorkbenchShellStore(s => s.pendingHistoryRequest)
    const consumePendingHistoryRequest = useWorkbenchShellStore(s => s.consumePendingHistoryRequest)
    const setSplitSize = useWorkbenchShellStore(s => s.setSplitSize)

    // Phase 8 production plan & scheduler
    const { scheduler: productionScheduler, snapshot: productionSnap } = useProductionRuntime()

    // Mock ephemeral state shared across /, /presets, /characters (never writes to IndexedDB)
    const mockData = useSyncExternalStore(
        subscribeMockWorkbench,
        getMockWorkbenchSnapshot,
        getMockWorkbenchSnapshot,
    )
    const mockDataRef = useRef<MockWorkbenchDataset | null>(null)
    mockDataRef.current = mockData
    const setMockData = useCallback((
        updater: MockWorkbenchDataset | null | ((prev: MockWorkbenchDataset | null) => MockWorkbenchDataset | null),
    ) => {
        if (typeof updater === 'function') {
            updateMockWorkbench(prev => {
                const next = updater(prev)
                return next ? { ...prev, ...next } : prev
            })
        } else if (updater) {
            updateMockWorkbench(prev => ({ ...prev, ...updater }))
        }
    }, [])
    const [realFolderDoc, setRealFolderDoc] = useState<GenerationFolderDocument | null>(null)
    const [resolvedOutputRoot, setResolvedOutputRoot] = useState<string | null>(null)

    // UI transient state
    const [folderSearch, setFolderSearch] = useState('')
    const [rootMode, setRootMode] = useState<'parent' | 'drive'>('parent')
    const [boardOpen, setBoardOpen] = useState(false)
    const [activeStep, setActiveStep] = useState<1 | 2 | 3 | 4 | 5>(1)
    const [activeHistoryShotId, setActiveHistoryShotId] = useState<string | null>(null)
    const [pendingConsent, setPendingConsent] = useState<PendingConsentRequest | null>(null)
    const [indexRevision, setIndexRevision] = useState(0)
    const [sceneShotsMap, setSceneShotsMap] = useState<Readonly<Record<string, readonly ImageIndexItem[]>>>({})
    const [sceneShotTotals, setSceneShotTotals] = useState<Readonly<Record<string, number>>>({})
    const [shotDetailsMap, setShotDetailsMap] = useState<Readonly<Record<string, ImageDetailRecord | null>>>({})
    const [generatingSceneIds, setGeneratingSceneIds] = useState<ReadonlySet<string>>(() => new Set())
    const [encodingRefIds, setEncodingRefIds] = useState<ReadonlySet<string>>(() => new Set())
    // Phase 6: Gallery Images Mode & History Queue Scope state
    const [imageSort, setImageSort] = useState<ImageSortKey>('created_desc')
    const [imageSearch, setImageSearch] = useState('')
    const [debouncedImageSearch, setDebouncedImageSearch] = useState('')
    const [imagesPageNum, setImagesPageNum] = useState(1)
    const [imagesPageResult, setImagesPageResult] = useState<ImagePageResult | null>(null)
    const [imagesLoading, setImagesLoading] = useState(false)
    const [selectedImageIds, setSelectedImageIds] = useState<ReadonlySet<string>>(() => new Set())
    const [focusedImageId, setFocusedImageId] = useState<string | null>(null)
    const [folderImageCounts, setFolderImageCounts] = useState<Readonly<Record<string, number>>>({})
    const [historyScope, setHistoryScope] = useState<HistoryScopeMode>('scene')
    const [queueShots, setQueueShots] = useState<readonly ImageIndexItem[]>([])
    const [queueHistoryIsProductionRun, setQueueHistoryIsProductionRun] = useState(false)
    const [pinnedHistoryItem, setPinnedHistoryItem] = useState<ImageIndexItem | null>(null)
    const [unseenBySceneId, setUnseenBySceneId] = useState<Readonly<Record<string, number>>>({})
    const [thumbFailedIds, setThumbFailedIds] = useState<ReadonlySet<string>>(() => new Set())
    const [folderWatchStatuses, setFolderWatchStatuses] = useState<Readonly<Record<string, FolderWatchStatus>>>({})
    const rescanInFlightRef = useRef(false)
    const imagesQuerySeqRef = useRef(0)
    const failedThumbIdsRef = useRef<Set<string>>(new Set())
    const inFlightThumbIdsRef = useRef<Set<string>>(new Set())
    const reportedThumbDiagnosticsRef = useRef<Set<string>>(new Set())

    const primaryPromptRef = useRef<HTMLTextAreaElement | null>(null)
    const imeComposingRef = useRef<{ composing: boolean; el: HTMLTextAreaElement | null }>({ composing: false, el: null })
    const consentConfirmingRef = useRef(false)
    const anlasRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const anlasRefreshInFlightRef = useRef(false)
    const watchedSingleJobsRef = useRef<Map<string, { readonly sceneName: string; readonly expiresAtMs: number }>>(new Map())
    const singleJobPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
    const scannedFoldersInSessionRef = useRef<Set<string>>(new Set())
    const lastFocusScanRef = useRef(0)
    const reportedScanFailuresRef = useRef<Set<string>>(new Set())
    const metadataDrainGenerationRef = useRef(0)
    const metadataDrainFolderIdRef = useRef<string | null>(null)

    // Live streaming previews from durable queue / mock generator
    const livePreviews = useSyncExternalStore(
        queueLivePreview.subscribe,
        queueLivePreview.getSnapshot,
        queueLivePreview.getServerSnapshot,
    )

    // Hydrate either ephemeral mock dataset or real workbench + folder authority
    useEffect(() => {
        let cancelled = false
        if (isMock) {
            void ensureMockWorkbenchLoaded().then(() => {
                if (!cancelled) {
                    setIndexRevision(v => v + 1)
                }
            })
            return () => { cancelled = true }
        }

        if (!realHydrated) {
            void hydrateWorkbench().catch((error: unknown) => {
                toast({
                    title: '워크벤치 데이터를 불러오지 못했어요',
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
            })
        }
        void import('@/services/folder/apply-runtime-folder-changes').then(async mod => {
            const { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } = await import('@/lib/generation-folder-authority-runtime')
            const doc = await mod.getRuntimeGenerationFolderDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
            if (!cancelled && doc) setRealFolderDoc(doc)
        }).catch(() => undefined)

        return () => { cancelled = true }
    }, [isMock, realHydrated, hydrateWorkbench])

    // Settings commits folder changes through the same authority; follow them without a remount.
    useEffect(() => {
        if (isMock || !settingsFolderDocument) return
        setRealFolderDoc(prev => (
            prev && prev.revision > settingsFolderDocument.revision ? prev : settingsFolderDocument
        ))
    }, [isMock, settingsFolderDocument])

    // Subscribe to Phase 4 image index ingest events for instant UI refresh & throttled live Anlas sync
    useEffect(() => {
        return subscribeImageIndexChanges(() => {
            setIndexRevision(v => v + 1)
            if (isMock) return
            if (anlasRefreshTimerRef.current !== null) clearTimeout(anlasRefreshTimerRef.current)
            anlasRefreshTimerRef.current = setTimeout(() => {
                anlasRefreshTimerRef.current = null
                if (anlasRefreshInFlightRef.current) return
                anlasRefreshInFlightRef.current = true
                void Promise.resolve(refreshAllAnlas())
                    .catch(() => undefined)
                    .finally(() => { anlasRefreshInFlightRef.current = false })
            }, 600)
        })
    }, [isMock, refreshAllAnlas])

    useEffect(() => {
        if (isMobileRuntime) ensureMobileSingleRunnerRegistered()
    }, [])

    useEffect(() => () => {
        if (anlasRefreshTimerRef.current !== null) clearTimeout(anlasRefreshTimerRef.current)
        if (singleJobPollTimerRef.current !== null) {
            clearInterval(singleJobPollTimerRef.current)
            singleJobPollTimerRef.current = null
        }
        watchedSingleJobsRef.current.clear()
    }, [])

    // Resolve the real platform output root so default/relative folders have canonical absolute paths
    // for native folder watching, lazy scanning, and manual rescans (including QA AppData confinement).
    useEffect(() => {
        if (isMock || !isDesktopRuntime) {
            setResolvedOutputRoot(null)
            return
        }
        let cancelled = false
        const customPath = settingsSceneSavePath?.trim() || settingsSavePath?.trim() || ''
        const disk = createTauriWorkbenchDiskPort({
            customOutputPath: customPath,
            useAbsoluteOutputPath: ABSOLUTE_DISK_PATH_PATTERN.test(customPath),
        })
        void disk.getStorageRoots().then(roots => {
            if (!cancelled && roots.outputRoot) setResolvedOutputRoot(roots.outputRoot)
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [isMock, settingsSceneSavePath, settingsSavePath])

    // Unified read view across mock vs real mode
    const defaultOutputRoot = isMock
        ? (mockData?.defaultOutputRoot ?? 'E:/NAI_Blue_Mock')
        : (resolvedOutputRoot || settingsSceneSavePath?.trim() || settingsSavePath?.trim() || 'NAI_Blue_Output')

    const state: WorkbenchStateDocument = isMock
        ? (mockData?.state ?? createDefaultWorkbenchState())
        : realState

    const scenes: Readonly<Record<string, SceneWorkbenchRecord>> = isMock
        ? (mockData?.scenes ?? {})
        : realScenes

    const presets: readonly PromptPresetRecord[] = isMock
        ? (mockData?.presets ?? [])
        : realPresets

    const characters: readonly WorkbenchCharacterRecord[] = useMemo(() => {
        if (isMock) return mockData?.characters ?? []
        return realCharPresets.map(p => ({
            id: p.id,
            folder: p.folder ?? DEFAULT_LIBRARY_FOLDER_NAME,
            name: p.name,
            prompt: p.prompt,
            uc: p.negative,
            flow: p.flow ?? (p.prompt ? [{ kind: 'tag', text: p.prompt }] : []),
            ucFlow: p.ucFlow ?? (p.negative ? [{ kind: 'tag', text: p.negative }] : []),
            ucUnpacked: p.ucUnpacked ?? [],
            cover: p.image ?? '',
            precise: p.precise ?? false,
            preciseStrength: p.preciseStrength ?? 1,
            refImages: p.refImages ?? [],
            createdAt: '',
            updatedAt: '',
        }))
    }, [isMock, mockData?.characters, realCharPresets])

    const folderList: readonly GenerationFolderV2[] = useMemo(() => {
        if (isMock) return mockData?.folders.folders ?? []
        if (realFolderDoc?.folders.length) return realFolderDoc.folders
        if (settingsGenerationFolders.length > 0) {
            return settingsGenerationFolders.map(f => ({
                id: f.id,
                displayName: f.name,
                pathSegment: f.pathSegment ?? f.name,
                parentId: f.parentId ?? null,
                rootDirectory: f.rootDirectory ?? null,
                useAbsolutePath: Boolean(f.useAbsolutePath),
                commonPrompt: f.commonPrompt ?? '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' as const },
                r2BucketPolicy: { mode: 'inherit' as const },
                r2PrefixPolicy: { mode: 'inherit' as const },
            }))
        }
        return [{
            id: DEFAULT_GENERATION_FOLDER_ID,
            displayName: '기본 출력',
            pathSegment: '',
            parentId: null,
            rootDirectory: defaultOutputRoot,
            useAbsolutePath: /^[A-Za-z]:[/\\]|^\//.test(defaultOutputRoot),
            commonPrompt: '',
            autoUpload: false,
            r2ProfilePolicy: { mode: 'inherit' },
            r2BucketPolicy: { mode: 'inherit' },
            r2PrefixPolicy: { mode: 'inherit' },
        }]
    }, [isMock, mockData?.folders.folders, realFolderDoc, settingsGenerationFolders, defaultOutputRoot])

    // Scene metadata catalog (id, name, folderId, presetId)
    const sceneMetaList: readonly MockSceneMeta[] = useMemo(() => {
        if (isMock) return Object.values(mockData?.sceneMeta ?? {})
        const list: MockSceneMeta[] = []
        for (const preset of realScenePresets) {
            for (const sc of preset.scenes) {
                list.push({
                    id: sc.id,
                    name: sc.name,
                    folderId: sc.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
                    presetId: preset.id,
                    createdAt: new Date(sc.createdAt || Date.now()).toISOString(),
                })
            }
        }
        return list
    }, [isMock, mockData?.sceneMeta, realScenePresets])

    const sceneMetaById = useMemo(() => {
        const map = new Map<string, MockSceneMeta>()
        for (const m of sceneMetaList) map.set(m.id, m)
        return map
    }, [sceneMetaList])

    // Resolve disk paths for folders
    const folderPathById = useMemo(() => {
        const map = new Map<string, string>()
        for (const f of folderList) {
            map.set(f.id, resolveGenerationFolderDiskPath(f.id, folderList, defaultOutputRoot))
        }
        return map
    }, [folderList, defaultOutputRoot])

    const folderIdByPath = useMemo(() => {
        const map = new Map<string, string>()
        for (const [id, path] of folderPathById.entries()) {
            map.set(normalizeDiskPath(path).toLowerCase(), id)
        }
        return map
    }, [folderPathById])

    const activeFolderId = state.activeFolderId && folderPathById.has(state.activeFolderId)
        ? state.activeFolderId
        : (folderList[0]?.id ?? DEFAULT_GENERATION_FOLDER_ID)
    const activeFolderPath = folderPathById.get(activeFolderId) ?? normalizeDiskPath(defaultOutputRoot)
    const activeFolder = folderList.find(f => f.id === activeFolderId) ?? folderList[0] ?? null

    // The default folder's grid covers exactly the folders its tree row sums, so external roots never leak in.
    const resolveFolderImageScope = useCallback((folderId: string | null): Pick<ImagePageQuery, 'folderId' | 'folderIds'> => {
        if (!folderId) return { folderId: null }
        if (folderId !== DEFAULT_GENERATION_FOLDER_ID) return { folderId }
        const targetPath = folderPathById.get(folderId) ?? normalizeDiskPath(defaultOutputRoot)
        const folderIds = collectFolderIdsUnderPath(targetPath, folderPathById)
        return folderIds.length > 0 ? { folderId: null, folderIds } : { folderId }
    }, [folderPathById, defaultOutputRoot])

    const activeImageScope = useMemo<Pick<ImagePageQuery, 'folderId' | 'folderIds'>>(
        () => resolveFolderImageScope(activeFolderId),
        [resolveFolderImageScope, activeFolderId],
    )

    // Build folder tree rows with recursive scene counts
    const folderRows: readonly FolderRowView[] = useMemo(() => {
        const registeredPaths = [
            ...folderList.map(f => folderPathById.get(f.id) ?? defaultOutputRoot),
            ...state.registeredFolderIds
                .map(id => folderPathById.get(id))
                .filter((p): p is string => Boolean(p)),
        ]
        const scenePaths = sceneMetaList.map(m => folderPathById.get(m.folderId) ?? defaultOutputRoot)
        const roots = buildWorkbenchFolderTree({
            registeredPaths,
            scenePaths,
            rootMode,
        })
        const collapsedPaths = new Set(
            state.collapsedFolderIds
                .map(id => folderPathById.get(id) ?? id)
                .map(p => normalizeDiskPath(p)),
        )
        const rows = filterWorkbenchFolderRows({
            roots,
            collapsedPaths,
            query: folderSearch,
        })
        return rows.map(row => {
            const normPath = normalizeDiskPath(row.path).toLowerCase()
            const fid = folderIdByPath.get(normPath) ?? null
            const count = sceneMetaList.filter(m => {
                const sp = normalizeDiskPath(folderPathById.get(m.folderId) ?? '').toLowerCase()
                return sp === normPath || sp.startsWith(`${normPath}/`)
            }).length
            // Match Gallery Images mode query scope: the default folder sums its own subtree only; sub-folders show direct counts.
            const isRootScope = fid === DEFAULT_GENERATION_FOLDER_ID || fid === null
            let imgCount = 0
            if (isRootScope) {
                for (const id of collectFolderIdsUnderPath(row.path, folderPathById)) {
                    imgCount += folderImageCounts[id] ?? 0
                }
            } else {
                imgCount = folderImageCounts[fid] ?? 0
            }
            return { ...row, folderId: fid, sceneCount: count, imageCount: imgCount }
        })
    }, [folderList, folderPathById, folderIdByPath, state.registeredFolderIds, state.collapsedFolderIds, sceneMetaList, rootMode, folderSearch, defaultOutputRoot, folderImageCounts])

    // Filter scenes under active folder (including descendants), matching tree fallback to defaultOutputRoot.
    const visibleSceneMetas = useMemo(() => {
        const normActive = normalizeDiskPath(activeFolderPath).toLowerCase()
        return sceneMetaList.filter(m => {
            const sp = normalizeDiskPath(folderPathById.get(m.folderId) ?? defaultOutputRoot).toLowerCase()
            return sp === normActive || sp.startsWith(`${normActive}/`)
        })
    }, [sceneMetaList, activeFolderPath, folderPathById, defaultOutputRoot])

    const singleMode = sheetOpen && sheetKind === 'single'
    const activeSceneId = singleMode
        ? SINGLE_IMAGE_SCENE_ID
        : state.activeSceneId && visibleSceneMetas.some(m => m.id === state.activeSceneId)
            ? state.activeSceneId
            : (visibleSceneMetas[0]?.id ?? null)

    // Until the user picks a folder, single images follow the folder open in the gallery.
    const singleImageFolderId = state.singleImageFolderId && folderPathById.has(state.singleImageFolderId)
        ? state.singleImageFolderId
        : activeFolderId
    const singleImageMeta = useMemo<MockSceneMeta>(() => ({
        id: SINGLE_IMAGE_SCENE_ID,
        name: SINGLE_IMAGE_NAME,
        folderId: singleImageFolderId,
        presetId: SINGLE_IMAGE_SCENE_ID,
        createdAt: '',
    }), [singleImageFolderId])
    const activeSceneMeta = singleMode
        ? singleImageMeta
        : activeSceneId ? (sceneMetaById.get(activeSceneId) ?? null) : null
    const activeSceneRecord: SceneWorkbenchRecord | null = useMemo(() => {
        if (!activeSceneId) return null
        return scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(
            activeSceneId,
            activeSceneMeta?.presetId ?? realActivePresetId ?? 'default',
        )
    }, [activeSceneId, scenes, activeSceneMeta?.presetId, realActivePresetId])

    // A new index revision can make an unreadable file readable again, so a failed thumbnail is retried once per revision.
    useEffect(() => {
        failedThumbIdsRef.current.clear()
    }, [indexRevision])

    const reportThumbnailDiagnostic = useCallback((error: unknown, stage: string) => {
        const key = `${stage}:${error instanceof Error ? error.message : String(error)}`
        if (reportedThumbDiagnosticsRef.current.has(key)) return
        reportedThumbDiagnosticsRef.current.add(key)
        reportDiagnostic(error, {
            operation: 'workbench.thumbnails',
            stage,
            category: 'local_io',
            severity: 'warning',
            recoverable: true,
        })
    }, [])

    // Scene views only show cached thumbnails, and legacy-migrated images have none until requested.
    // Priority 1 keeps these fills from preempting the Images-mode page request (priority 0).
    const fillMissingSceneThumbnails = useCallback(async (
        items: readonly ImageIndexItem[],
        isCancelled: () => boolean,
    ): Promise<void> => {
        const failed = failedThumbIdsRef.current
        const inFlight = inFlightThumbIdsRef.current
        let remaining = items
        // One delayed second pass covers images a concurrent priority-0 request preempted.
        for (let pass = 0; pass < 2; pass++) {
            const imageIds = selectMissingThumbnailIds(remaining, id => failed.has(id) || inFlight.has(id))
            if (imageIds.length === 0) return
            for (const id of imageIds) inFlight.add(id)
            let outcome: ThumbnailFillOutcome
            try {
                outcome = await ensureMissingThumbnails({
                    imageIds,
                    ensureThumbnails: (ids, tier, priority) => getRuntimeImageIndex().ensureThumbnails(ids, tier, priority),
                    tier: THUMB_TIER_SM,
                    priority: 1,
                })
            } finally {
                for (const id of imageIds) inFlight.delete(id)
            }

            for (const error of outcome.errors) reportThumbnailDiagnostic(error, 'ensure-scene-covers')
            if (outcome.failedIds.length > 0) {
                if (outcome.errors.length === 0) {
                    reportThumbnailDiagnostic(
                        new Error('Thumbnail generation failed for one or more scene images.'),
                        'ensure-scene-covers',
                    )
                }
                for (const id of outcome.failedIds) failed.add(id)
                setThumbFailedIds(prev => new Set([...prev, ...outcome.failedIds]))
            }
            // Results are keyed by image id, so they stay valid even if the requesting effect was superseded.
            if (outcome.ready.length > 0) {
                const readyById = new Map(outcome.ready.map(item => [item.imageId, item]))
                setSceneShotsMap(prev => {
                    let changed = false
                    const next: Record<string, readonly ImageIndexItem[]> = {}
                    for (const [sceneId, shots] of Object.entries(prev)) {
                        const patched = patchItemsWithReadyThumbnails(shots, readyById, toNativeAssetUrl)
                        if (patched !== shots) changed = true
                        next[sceneId] = patched
                    }
                    return changed ? next : prev
                })
            }

            if (outcome.pendingIds.length === 0 || isCancelled()) return
            await new Promise<void>(resolve => { setTimeout(resolve, 1200) })
            if (isCancelled()) return
            const pending = new Set(outcome.pendingIds)
            remaining = remaining.filter(item => pending.has(item.id))
        }
    }, [reportThumbnailDiagnostic])

    // Fast single-IPC query for the active scene so History never flashes empty (`기록 0`) on tab return.
    useEffect(() => {
        if (!activeSceneId) return
        let cancelled = false
        const index = getRuntimeImageIndex()
        void index.queryPage({
            sceneId: activeSceneId,
            sortBy: 'created_desc',
            page: 1,
            pageSize: 64,
        }).then(async res => {
            if (cancelled) return
            setSceneShotsMap(prev => ({ ...prev, [activeSceneId]: res.items }))
            setSceneShotTotals(prev => ({ ...prev, [activeSceneId]: res.totalCount }))
            // Smaller batches let the newest shots appear before the whole history strip is done.
            const BATCH_SIZE = 24
            for (let offset = 0; offset < res.items.length && !cancelled; offset += BATCH_SIZE) {
                await fillMissingSceneThumbnails(res.items.slice(offset, offset + BATCH_SIZE), () => cancelled)
            }
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [activeSceneId, indexRevision, fillMissingSceneThumbnails])

    // Query cover thumbnails & shot counts for visible scenes in bounded chunks (never 3,000+ parallel IPCs at once).
    useEffect(() => {
        let cancelled = false
        const index = getRuntimeImageIndex()
        const targetIds = visibleSceneMetas
            .map(m => m.id)
            .filter(id => id !== activeSceneId)
            .slice(0, 144)
        if (targetIds.length === 0) return

        void (async () => {
            const CHUNK_SIZE = 16
            // Thumbnail fills run one chunk at a time behind the queries so cover data is never held back by image decoding.
            let thumbnailFills: Promise<void> = Promise.resolve()
            for (let offset = 0; offset < targetIds.length; offset += CHUNK_SIZE) {
                if (cancelled) return
                const chunk = targetIds.slice(offset, offset + CHUNK_SIZE)
                const entries = await Promise.all(
                    chunk.map(async sceneId => {
                        const res = await index.queryPage({
                            sceneId,
                            sortBy: 'created_desc',
                            page: 1,
                            pageSize: 1,
                        }).catch(() => null)
                        return [sceneId, res?.items ?? [], res?.totalCount ?? 0] as const
                    }),
                )
                if (cancelled) return
                setSceneShotsMap(prev => {
                    const next = { ...prev }
                    for (const [sid, items] of entries) {
                        // Preserve full history list if already loaded for a scene.
                        if (!next[sid] || next[sid].length <= 1) {
                            next[sid] = items
                        }
                    }
                    return next
                })
                setSceneShotTotals(prev => {
                    const next = { ...prev }
                    for (const [sid, , total] of entries) {
                        next[sid] = total
                    }
                    return next
                })
                const coverShots = entries.flatMap(([, items]) => items.slice(0, 1))
                thumbnailFills = thumbnailFills.then(() => (
                    cancelled ? undefined : fillMissingSceneThumbnails(coverShots, () => cancelled)
                )).catch(() => undefined)
            }
        })()

        return () => { cancelled = true }
    }, [visibleSceneMetas, activeSceneId, indexRevision, fillMissingSceneThumbnails])

    const activeSceneShots = useMemo(
        () => (activeSceneId ? (sceneShotsMap[activeSceneId] ?? []) : []),
        [activeSceneId, sceneShotsMap],
    )

    // Phase 6: Debounce image search so fast typing does not flood IPC
    useEffect(() => {
        const timer = setTimeout(() => setDebouncedImageSearch(imageSearch), 180)
        return () => clearTimeout(timer)
    }, [imageSearch])

    // Phase 6: Reset image pagination when folder/sort/search changes, and clear selection on page change too
    useEffect(() => {
        setImagesPageNum(1)
    }, [activeFolderId, imageSort, debouncedImageSearch])

    useEffect(() => {
        setSelectedImageIds(new Set())
    }, [activeFolderId, imageSort, debouncedImageSearch, imagesPageNum])

    // Phase 6: Query per-folder image counts (matching excludeHidden: true) ONLY in Images mode
    useEffect(() => {
        if (state.galleryMode !== 'images' || folderList.length === 0) return
        let cancelled = false
        const index = getRuntimeImageIndex()
        void Promise.all(
            folderList.map(async f => {
                const res = await index.queryPage({
                    folderId: f.id,
                    excludeHidden: true,
                    sortBy: 'created_desc',
                    page: 1,
                    pageSize: 1,
                }).catch(() => null)
                return [f.id, res?.totalCount ?? 0] as const
            }),
        ).then(entries => {
            if (cancelled) return
            const next: Record<string, number> = {}
            for (const [fid, total] of entries) next[fid] = total
            setFolderImageCounts(next)
        })
        return () => { cancelled = true }
    }, [folderList, state.galleryMode, indexRevision])

    // Phase 6 / Decision 30: 1-IPC-per-page Gallery Images mode query + incremental thumbnail fill
    const imagesPageSize = resolveGalleryPageSize(state.view, state.galleryCols, isMobileRuntime)
    const activeThumbTier = resolveThumbTierForView(state.view, state.galleryCols, isMobileRuntime)

    useEffect(() => {
        if (state.galleryMode !== 'images') return
        let cancelled = false
        const seq = ++imagesQuerySeqRef.current
        const index = getRuntimeImageIndex()
        setImagesLoading(true)

        void index.queryPage({
            ...activeImageScope,
            excludeHidden: true,
            searchQuery: debouncedImageSearch.trim() || null,
            sortBy: imageSort,
            page: imagesPageNum,
            pageSize: imagesPageSize,
            thumbTier: activeThumbTier,
        }).then(async result => {
            if (cancelled || seq !== imagesQuerySeqRef.current) return
            setImagesPageResult(result)
            setImagesLoading(false)
            if (result.items.length > 0) {
                setFocusedImageId(prev => (prev && result.items.some(i => i.id === prev) ? prev : result.items[0].id))
            } else {
                setFocusedImageId(null)
            }

            // Fill missing thumbnails incrementally without re-querying the whole page
            const missingThumbIds = result.items
                .filter(item => !item.thumbUrl && !item.thumbPath)
                .map(item => item.id)
            if (missingThumbIds.length > 0) {
                const thumbRes = await index.ensureThumbnails(missingThumbIds, activeThumbTier, 0)
                    .catch((error: unknown) => {
                        reportThumbnailDiagnostic(error, 'ensure-gallery-page')
                        return null
                    })
                if (cancelled || seq !== imagesQuerySeqRef.current || !thumbRes || thumbRes.items.length === 0) return
                const byId = new Map(thumbRes.items.map(t => [t.imageId, t]))
                setImagesPageResult(prev => {
                    if (!prev) return prev
                    return {
                        ...prev,
                        items: prev.items.map(item => {
                            const ready = byId.get(item.id)
                            if (!ready) return item
                            return {
                                ...item,
                                thumbKey: ready.thumbKey,
                                thumbPath: ready.thumbPath,
                                thumbUrl: ready.thumbUrl ?? (ready.thumbPath ? toNativeAssetUrl(ready.thumbPath) : item.thumbUrl),
                                thumbRev: ready.thumbRev,
                            }
                        }),
                    }
                })
            }
        }).catch(() => {
            if (!cancelled && seq === imagesQuerySeqRef.current) setImagesLoading(false)
        })

        return () => { cancelled = true }
    }, [state.galleryMode, activeImageScope, debouncedImageSearch, imageSort, imagesPageNum, imagesPageSize, activeThumbTier, indexRevision, reportThumbnailDiagnostic])

    // Phase 8: Queue-scope History items persisted across restarts via productionRunId.
    // Falls back to active folder images only when current production run has no outputs yet.
    useEffect(() => {
        if (!historyOpen || historyScope !== 'queue') return
        let cancelled = false
        const index = getRuntimeImageIndex()
        const runId = productionSnap.plan.runId
        void (async () => {
            const runRes = await index.queryPage({
                productionRunId: runId,
                excludeHidden: false,
                sortBy: 'created_desc',
                page: 1,
                pageSize: 200,
                thumbTier: THUMB_TIER_SM,
            })
            if (cancelled) return
            if (runRes.items.length > 0) {
                setQueueHistoryIsProductionRun(true)
                setQueueShots(runRes.items)
                return
            }
            const fallbackRes = await index.queryPage({
                ...activeImageScope,
                excludeHidden: false,
                sortBy: 'created_desc',
                page: 1,
                pageSize: 64,
                thumbTier: THUMB_TIER_SM,
            })
            if (!cancelled) {
                setQueueHistoryIsProductionRun(false)
                setQueueShots(fallbackRes.items)
            }
        })().catch(() => undefined)
        return () => { cancelled = true }
    }, [historyOpen, historyScope, activeImageScope, indexRevision, productionSnap.plan.runId])

    // Phase 8: Query persisted unseen production results per scene so `새 결과 N` survives restart.
    useEffect(() => {
        let cancelled = false
        const index = getRuntimeImageIndex()
        const runId = productionSnap.plan.runId
        void index.queryPage({
            productionRunId: runId,
            onlyUnseen: true,
            excludeHidden: true,
            sortBy: 'created_desc',
            page: 1,
            pageSize: 200,
        }).then(res => {
            if (cancelled) return
            const counts: Record<string, number> = {}
            for (const item of res.items) {
                if (item.primarySceneId) {
                    counts[item.primarySceneId] = (counts[item.primarySceneId] ?? 0) + 1
                }
            }
            setUnseenBySceneId(counts)
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [indexRevision, productionSnap.plan.runId])

    const markSceneFreshSeen = useCallback(async (sceneId: string) => {
        productionScheduler.clearFreshForScene(sceneId)
        setUnseenBySceneId(prev => {
            if (!prev[sceneId]) return prev
            const next = { ...prev }
            delete next[sceneId]
            return next
        })
        try {
            const index = getRuntimeImageIndex()
            const res = await index.queryPage({
                sceneId,
                onlyUnseen: true,
                sortBy: 'created_desc',
                page: 1,
                pageSize: 200,
            })
            if (res.items.length > 0) {
                await index.updateAnnotations({
                    imageIds: res.items.map(item => item.id),
                    seen: true,
                })
                notifyImageIndexChanged({ sceneId, folderId: null })
            }
        } catch {
            // Non-fatal
        }
    }, [productionScheduler])

    // Automatically mark unseen results for active scene as seen when viewing its History.
    useEffect(() => {
        if (!historyOpen || historyScope !== 'scene' || !activeSceneId) return
        const hasFresh = (productionSnap.plan.freshBySceneId[activeSceneId] ?? 0) > 0
            || (unseenBySceneId[activeSceneId] ?? 0) > 0
        if (hasFresh) {
            void markSceneFreshSeen(activeSceneId)
        }
    }, [historyOpen, historyScope, activeSceneId, productionSnap.plan.freshBySceneId, unseenBySceneId, markSceneFreshSeen])

    const toggleHistoryShotExcluded = useCallback(async (imageId: string) => {
        const shot = queueShots.find(item => item.id === imageId)
            ?? (pinnedHistoryItem?.id === imageId ? pinnedHistoryItem : null)
            ?? activeSceneShots.find(item => item.id === imageId)
            ?? null
        if (!shot) return
        const nextExcluded = !shot.excluded
        try {
            const index = getRuntimeImageIndex()
            await index.updateAnnotations({
                imageIds: [shot.id],
                excluded: nextExcluded,
            })
            productionScheduler.toggleShotExcluded({
                imageId: shot.id,
                shotRunId: shot.productionRunId,
                pairKey: shot.productionJobKey,
                excluded: nextExcluded,
            })
            notifyImageIndexChanged({
                sceneId: shot.primarySceneId,
                folderId: shot.folderId,
                imageId: shot.id,
                productionRunId: shot.productionRunId,
                productionJobKey: shot.productionJobKey,
            })
            const belongsToCurrentRun = Boolean(
                shot.productionRunId && shot.productionRunId === productionSnap.plan.runId,
            )
            toast({
                title: nextExcluded
                    ? (belongsToCurrentRun
                        ? '제외했어요 · 부족한 1장이 다시 생성 대기에 들어갔어요'
                        : '제외했어요')
                    : '제외를 해제했어요',
            })
        } catch (error) {
            toast({
                title: '제외 상태를 바꾸지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [queueShots, pinnedHistoryItem, activeSceneShots, productionScheduler, productionSnap.plan.runId])

    const activeHistorySourceShots = useMemo(() => {
        if (historyScope !== 'queue') return activeSceneShots
        if (!pinnedHistoryItem) return queueShots
        if (queueShots.some(item => item.id === pinnedHistoryItem.id)) return queueShots
        // Guarantee a clicked image from page 2+ or alternate sort stays visible & selected in History.
        return [pinnedHistoryItem, ...queueShots]
    }, [historyScope, queueShots, activeSceneShots, pinnedHistoryItem])

    // Keep activeHistoryShotId synchronized to current history list
    useEffect(() => {
        if (activeHistorySourceShots.length === 0) {
            if (!pinnedHistoryItem) setActiveHistoryShotId(null)
        } else if (!activeHistoryShotId || !activeHistorySourceShots.some(s => s.id === activeHistoryShotId)) {
            setActiveHistoryShotId(activeHistorySourceShots[0].id)
        }
    }, [activeHistorySourceShots, activeHistoryShotId, pinnedHistoryItem])

    // Load ImageDetailRecord lazily for active History shots only (keeps Gallery Images mode strictly 1 IPC per page).
    useEffect(() => {
        let cancelled = false
        if (!historyOpen || activeHistorySourceShots.length === 0) return
        const index = getRuntimeImageIndex()
        const seen = new Set<string>()
        const missing: ImageIndexItem[] = []
        for (const item of activeHistorySourceShots) {
            if (seen.has(item.id) || item.id in shotDetailsMap) continue
            seen.add(item.id)
            missing.push(item)
            if (missing.length >= 24) break
        }
        if (missing.length === 0) return

        void Promise.all(
            missing.map(async shot => [shot.id, await index.getDetail(shot.id).catch(() => null)] as const),
        ).then(pairs => {
            if (cancelled) return
            setShotDetailsMap(prev => {
                const next = { ...prev }
                for (const [id, detail] of pairs) next[id] = detail
                return next
            })
        })
        return () => { cancelled = true }
    }, [historyOpen, activeHistorySourceShots, shotDetailsMap])

    // Atomic state/scene/preset mutation helper (works identically in mock and real modes)
    const mutateWorkbench = useCallback(async (
        updater: (cur: {
            readonly state: WorkbenchStateDocument
            readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
            readonly presets: readonly PromptPresetRecord[]
        }) => {
            readonly state?: WorkbenchStateDocument
            readonly scenes?: Readonly<Record<string, SceneWorkbenchRecord>>
            readonly presets?: readonly PromptPresetRecord[]
        } | null,
    ) => {
        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                const patch = updater({ state: prev.state, scenes: prev.scenes, presets: prev.presets })
                if (!patch) return prev
                return {
                    ...prev,
                    state: patch.state ?? prev.state,
                    scenes: patch.scenes ?? prev.scenes,
                    presets: patch.presets ?? prev.presets,
                }
            })
            return
        }
        try {
            await updateAtomic(cur => updater(cur))
        } catch (error) {
            toast({
                title: '변경 사항을 저장하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [isMock, updateAtomic])

    const updateActiveScene = useCallback((fn: (rec: SceneWorkbenchRecord, curState: WorkbenchStateDocument) => SceneWorkbenchRecord) => {
        if (!activeSceneId) return
        void mutateWorkbench(cur => {
            const existing = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(
                activeSceneId,
                activeSceneMeta?.presetId ?? realActivePresetId ?? 'default',
            )
            const next = fn(existing, cur.state)
            return { scenes: { ...cur.scenes, [activeSceneId]: { ...next, updatedAt: new Date().toISOString() } } }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, realActivePresetId, mutateWorkbench])

    // ---- Folder scan & metadata drain ----
    const cancelMetadataDrain = useCallback(() => {
        if (metadataDrainFolderIdRef.current === null) return
        metadataDrainGenerationRef.current += 1
        metadataDrainFolderIdRef.current = null
        const index = getRuntimeImageIndex()
        void index.cancelBackgroundWork?.().catch(() => undefined)
    }, [])

    // A scan leaves prompts/seeds pending; parse them in bounded batches so search and metadata fill in without a restart.
    const drainPendingMetadata = useCallback(async (folderId: string): Promise<void> => {
        cancelMetadataDrain()
        const generation = ++metadataDrainGenerationRef.current
        metadataDrainFolderIdRef.current = folderId
        const isCurrent = () => generation === metadataDrainGenerationRef.current
        const index = getRuntimeImageIndex()
        let lastNotifiedAt = 0
        let unnotified = false
        try {
            for (let batch = 0; batch < METADATA_DRAIN_MAX_BATCHES && isCurrent(); batch++) {
                const { processed, remaining } = await index.processPendingMetadata(folderId, METADATA_DRAIN_BATCH_SIZE)
                if (!isCurrent()) return
                if (processed > 0) unnotified = true
                if (unnotified && Date.now() - lastNotifiedAt >= METADATA_DRAIN_NOTIFY_INTERVAL_MS) {
                    lastNotifiedAt = Date.now()
                    unnotified = false
                    notifyImageIndexChanged({ sceneId: null, folderId })
                }
                if (remaining === 0 || processed === 0) break
            }
            if (isCurrent() && unnotified) notifyImageIndexChanged({ sceneId: null, folderId })
        } catch (error) {
            if (!isCurrent()) return
            reportDiagnostic(error, {
                operation: 'workbench.folder-scan',
                stage: 'drain-pending-metadata',
                category: 'local_io',
                severity: 'warning',
                recoverable: true,
            })
        } finally {
            if (isCurrent()) metadataDrainFolderIdRef.current = null
        }
    }, [cancelMetadataDrain])

    // Abort a drain for a folder the user has left, and any drain when the page unmounts.
    useEffect(() => {
        const draining = metadataDrainFolderIdRef.current
        if (draining !== null && draining !== activeFolderId) cancelMetadataDrain()
    }, [activeFolderId, cancelMetadataDrain])

    useEffect(() => () => cancelMetadataDrain(), [cancelMetadataDrain])

    const sceneOutputsRef = useRef(state.sceneOutputs)
    sceneOutputsRef.current = state.sceneOutputs
    const sceneFolderPathsOf = useCallback((folderId: string, folderPath: string) => (
        Object.values(sceneOutputsRef.current ?? {}).flatMap(output => (
            output.folder?.parentFolderId === folderId ? [joinDiskPath(folderPath, output.folder.segment)] : []
        ))
    ), [])

    const reportFolderScanFailure = useCallback((error: unknown, stage: string, folderId: string) => {
        reportDiagnostic(error, {
            operation: 'workbench.folder-scan',
            stage,
            category: 'local_io',
            severity: 'error',
            recoverable: true,
            correlationId: folderId,
        })
    }, [])

    // Folders registered before a restart or through Settings are scanned once per session when shown as images.
    useEffect(() => {
        if (isMock || !isDesktopRuntime || state.galleryMode !== 'images') return
        const folderId = activeFolderId
        if (scannedFoldersInSessionRef.current.has(folderId)) return
        const folderPath = folderPathById.get(folderId)
        if (!folderPath || !ABSOLUTE_DISK_PATH_PATTERN.test(folderPath)) return
        scannedFoldersInSessionRef.current.add(folderId)
        const customPath = settingsSceneSavePath?.trim() || settingsSavePath?.trim() || ''
        const disk = createTauriWorkbenchDiskPort({
            customOutputPath: customPath,
            useAbsoluteOutputPath: ABSOLUTE_DISK_PATH_PATTERN.test(customPath),
        })
        const notifyOnce = (reasonKey: string, description: string) => {
            const key = `${folderId}:${reasonKey}`
            if (reportedScanFailuresRef.current.has(key)) return
            reportedScanFailuresRef.current.add(key)
            toast({ title: '이 폴더의 이미지를 불러오지 못했어요', description })
        }
        void (async () => {
            try {
                const reachable = disk.restoreDirectoryAccess ? await disk.restoreDirectoryAccess(folderPath) : true
                if (!reachable) {
                    // A folder exists on disk only once an image is saved, so an empty one is not a failure.
                    const known = await getRuntimeImageIndex().queryPage({ folderId, sortBy: 'created_desc', page: 1, pageSize: 1 })
                    if (known.totalCount === 0) return
                    const missing = new Error(`Folder is inaccessible (${folderPath}): not found or not a directory`)
                    reportFolderScanFailure(missing, 'lazy-restore-access', folderId)
                    notifyOnce('missing', describeFolderScanFailure(missing))
                    return
                }
                const result = await getRuntimeImageIndex().scanFolder(folderId, folderPath, sceneFolderPathsOf(folderId, folderPath))
                if (result.skippedLocked) {
                    scannedFoldersInSessionRef.current.delete(folderId)
                    return
                }
                notifyImageIndexChanged({ sceneId: null, folderId })
                if (result.pendingMetaCount > 0) void drainPendingMetadata(folderId)
            } catch (error) {
                reportFolderScanFailure(error, 'lazy-scan', folderId)
                notifyOnce(error instanceof Error ? error.message : String(error), describeFolderScanFailure(error))
            }
        })()
    }, [isMock, state.galleryMode, activeFolderId, folderPathById, settingsSceneSavePath, settingsSavePath, drainPendingMetadata, reportFolderScanFailure])

    // The native watcher covers the folder itself; files changed inside a Scene folder with Explorer are
    // picked up when the user comes back to the window.
    useEffect(() => {
        if (isMock || !isDesktopRuntime) return
        const folderPath = folderPathById.get(activeFolderId)
        if (!folderPath || !ABSOLUTE_DISK_PATH_PATTERN.test(folderPath)) return
        const rescan = () => {
            const now = Date.now()
            if (now - lastFocusScanRef.current < 5_000 || !scannedFoldersInSessionRef.current.has(activeFolderId)) return
            lastFocusScanRef.current = now
            void nativePathExists(folderPath)
                .then(found => found
                    ? getRuntimeImageIndex().scanFolder(activeFolderId, folderPath, sceneFolderPathsOf(activeFolderId, folderPath))
                    : null)
                .then(result => {
                    if (result === null || result.added + result.updated + result.relinked + result.markedMissing === 0) return
                    notifyImageIndexChanged({ sceneId: null, folderId: activeFolderId })
                    if (result.pendingMetaCount > 0) void drainPendingMetadata(activeFolderId)
                })
                .catch((error: unknown) => reportFolderScanFailure(error, 'focus-rescan', activeFolderId))
        }
        window.addEventListener('focus', rescan)
        return () => window.removeEventListener('focus', rescan)
    }, [isMock, activeFolderId, folderPathById, sceneFolderPathsOf, drainPendingMetadata, reportFolderScanFailure])

    // ---- Native folder watching ----
    const activeFolderIdRef = useRef(activeFolderId)
    activeFolderIdRef.current = activeFolderId

    // Watcher pushes refresh the grid and folder counts without a restart, and record each folder's watch health.
    useEffect(() => {
        if (isMock || !isDesktopRuntime) return
        let disposed = false
        let unsubscribe: (() => void) | null = null
        void subscribeNativeImageIndexEvents({
            onChanged: event => {
                notifyImageIndexChanged({ sceneId: null, folderId: event.folderIds[0] ?? null })
                const active = activeFolderIdRef.current
                const touched = event.added + event.updated + event.relinked > 0 || event.overflowRecovered
                // A running drain for this folder already loops until nothing is pending.
                if (touched && event.folderIds.includes(active) && metadataDrainFolderIdRef.current !== active) {
                    void drainPendingMetadata(active)
                }
            },
            onWatchStatus: status => {
                setFolderWatchStatuses(prev => ({ ...prev, [status.folderId]: status }))
            },
        }).then(unlisten => {
            if (disposed) unlisten?.()
            else unsubscribe = unlisten
        })
        return () => {
            disposed = true
            unsubscribe?.()
        }
    }, [isMock, drainPendingMetadata])

    const folderWatchTargets = useMemo<readonly FolderWatchTarget[]>(() => {
        if (isMock || !isDesktopRuntime) return []
        return folderList.flatMap(folder => {
            const folderPath = folderPathById.get(folder.id)
            return folderPath && ABSOLUTE_DISK_PATH_PATTERN.test(folderPath) ? [{ folderId: folder.id, folderPath }] : []
        })
    }, [isMock, folderList, folderPathById])
    const folderWatchTargetsKey = useMemo(() => JSON.stringify(folderWatchTargets), [folderWatchTargets])

    // Keep the native watcher on exactly the registered folders; it reports SMB/UNC drives as unsupported.
    useEffect(() => {
        if (isMock || !isDesktopRuntime) return
        const index = getRuntimeImageIndex()
        if (!index.syncFolderWatches) return
        let cancelled = false
        void index.syncFolderWatches(folderWatchTargets).then(statuses => {
            if (!cancelled) setFolderWatchStatuses(Object.fromEntries(statuses.map(status => [status.folderId, status])))
        }).catch((error: unknown) => {
            if (cancelled) return
            // No folder is watched after a failed sync; say so instead of implying live updates.
            setFolderWatchStatuses(Object.fromEntries(folderWatchTargets.map(target => [
                target.folderId,
                { folderId: target.folderId, status: 'error', reason: 'watch-sync-failed' } satisfies FolderWatchStatus,
            ])))
            reportDiagnostic(error, {
                operation: 'workbench.folder-watch',
                stage: 'sync-folder-watches',
                category: 'local_io',
                severity: 'warning',
                recoverable: true,
            })
        })
        return () => { cancelled = true }
        // The key carries the target list; the array identity changes on unrelated folder edits.
    }, [isMock, folderWatchTargetsKey])

    const activeFolderWatchStatus: FolderWatchStatus | null = folderWatchStatuses[activeFolderId] ?? null

    // Explicit rescan for folders the OS cannot watch: re-read the disk, then fill prompts and seeds.
    const rescanActiveFolder = useCallback(async (): Promise<void> => {
        const folderId = activeFolderId
        if (isMock) {
            notifyImageIndexChanged({ sceneId: null, folderId })
            return
        }
        const folderPath = folderPathById.get(folderId)
        if (!isDesktopRuntime || !folderPath || !ABSOLUTE_DISK_PATH_PATTERN.test(folderPath)) {
            toast({ title: '이 폴더는 새로고침할 수 없어요', description: '디스크 경로가 정해진 폴더만 다시 읽을 수 있어요.' })
            return
        }
        if (rescanInFlightRef.current) return
        rescanInFlightRef.current = true
        try {
            const customPath = settingsSceneSavePath?.trim() || settingsSavePath?.trim() || ''
            const disk = createTauriWorkbenchDiskPort({
                customOutputPath: customPath,
                useAbsoluteOutputPath: ABSOLUTE_DISK_PATH_PATTERN.test(customPath),
            })
            const reachable = disk.restoreDirectoryAccess ? await disk.restoreDirectoryAccess(folderPath) : true
            const index = getRuntimeImageIndex()
            if (!reachable) {
                const known = await index.queryPage({ folderId, sortBy: 'created_desc', page: 1, pageSize: 1 })
                if (known.totalCount > 0) throw new Error(`Folder is inaccessible (${folderPath}): not found or not a directory`)
                toast({ title: '아직 저장된 이미지가 없어요', description: '첫 이미지를 저장하면 이 폴더가 만들어져요.' })
                return
            }
            const result = await index.scanFolder(folderId, folderPath, sceneFolderPathsOf(folderId, folderPath))
            if (result.skippedLocked) {
                toast({ title: '다른 작업이 이 폴더를 읽고 있어요', description: '잠시 후 다시 새로고침해 주세요.' })
                return
            }
            scannedFoldersInSessionRef.current.add(folderId)
            notifyImageIndexChanged({ sceneId: null, folderId })
            const changed = result.added + result.updated + result.relinked
            toast({
                title: '폴더를 다시 읽었어요',
                description: changed > 0 || result.markedMissing > 0
                    ? `새로 찾음 ${result.added}장 · 바뀜 ${result.updated + result.relinked}장 · 사라짐 ${result.markedMissing}장`
                    : `바뀐 이미지가 없어요 · ${result.scannedFiles}장 확인`,
            })
            if (result.pendingMetaCount > 0) void drainPendingMetadata(folderId)
            const statuses = await (index.syncFolderWatches
                ? index.syncFolderWatches(folderWatchTargets)
                : index.getFolderWatchStatuses?.())?.catch(() => null)
            if (statuses) setFolderWatchStatuses(Object.fromEntries(statuses.map(status => [status.folderId, status])))
        } catch (error) {
            reportFolderScanFailure(error, 'manual-rescan', folderId)
            toast({ title: '폴더를 다시 읽지 못했어요', description: describeFolderScanFailure(error), variant: 'destructive' })
        } finally {
            rescanInFlightRef.current = false
        }
    }, [isMock, activeFolderId, folderPathById, folderWatchTargets, settingsSceneSavePath, settingsSavePath, drainPendingMetadata, reportFolderScanFailure])

    // `결과 보기` from the agent inbox or queue strip selects a batch; land once on its outputs in image view.
    useEffect(() => {
        if (!selectedBatchId || (!isMock && !realHydrated)) return
        const batchId = selectedBatchId
        let cancelled = false
        void (async () => {
            const resolved = await resolveBatchFolderId(batchId, sceneId => sceneMetaById.get(sceneId)?.folderId ?? null)
            if (cancelled || useQueueStore.getState().selectedBatchId !== batchId) return
            useQueueStore.getState().setSelectedBatchId(null)
            const targetFolderId = resolved && folderPathById.has(resolved) ? resolved : null
            await mutateWorkbench(cur => ({
                state: {
                    ...cur.state,
                    galleryMode: 'images',
                    ...(targetFolderId ? { activeFolderId: targetFolderId } : {}),
                    updatedAt: new Date().toISOString(),
                },
            }))
            setImagesPageNum(1)
            setIndexRevision(v => v + 1)
        })()
        return () => { cancelled = true }
    }, [selectedBatchId, isMock, realHydrated, sceneMetaById, folderPathById, mutateWorkbench])

    // ---- Folder actions ----
    const selectFolder = useCallback((row: FolderRowView) => {
        const targetId = row.folderId ?? folderList[0]?.id ?? DEFAULT_GENERATION_FOLDER_ID
        void mutateWorkbench(cur => ({
            state: { ...cur.state, activeFolderId: targetId, updatedAt: new Date().toISOString() },
        }))
    }, [folderList, mutateWorkbench])

    const toggleFolderCollapsed = useCallback((row: FolderRowView) => {
        const key = row.folderId ?? normalizeDiskPath(row.path)
        void mutateWorkbench(cur => {
            const has = cur.state.collapsedFolderIds.includes(key)
            const nextCollapsed = has
                ? cur.state.collapsedFolderIds.filter(id => id !== key)
                : [...cur.state.collapsedFolderIds, key]
            return {
                state: { ...cur.state, collapsedFolderIds: nextCollapsed, updatedAt: new Date().toISOString() },
            }
        })
    }, [mutateWorkbench])

    const addFolderViaPicker = useCallback(async () => {
        try {
            const customPath = settingsSceneSavePath?.trim() || settingsSavePath?.trim() || ''
            const disk = isMock
                ? null
                : createTauriWorkbenchDiskPort({
                    customOutputPath: customPath,
                    useAbsoluteOutputPath: ABSOLUTE_DISK_PATH_PATTERN.test(customPath),
                })
            let defaultPickerPath = activeFolderPath
            if (IS_QA_BUILD && disk) {
                const roots = await disk.getStorageRoots().catch(() => null)
                if (roots && !isPathUnder(activeFolderPath, roots.outputRoot)) {
                    defaultPickerPath = roots.outputRoot
                }
            }
            const picked = await backend.system.pickFolder({ title: '이미지 폴더 추가', defaultPath: defaultPickerPath })
            if (!picked) return
            if (isMock) {
                const leaf = normalizeDiskPath(picked).split('/').filter(Boolean).pop() ?? '새 폴더'
                const newId = createId('folder')
                setMockData(prev => {
                    if (!prev) return prev
                    const nextFolder: GenerationFolderV2 = {
                        id: newId,
                        displayName: leaf,
                        pathSegment: leaf,
                        parentId: null,
                        rootDirectory: normalizeDiskPath(picked),
                        useAbsolutePath: true,
                        commonPrompt: '',
                        autoUpload: false,
                        r2ProfilePolicy: { mode: 'inherit' },
                        r2BucketPolicy: { mode: 'inherit' },
                        r2PrefixPolicy: { mode: 'inherit' },
                    }
                    return {
                        ...prev,
                        folders: { ...prev.folders, revision: prev.folders.revision + 1, folders: [...prev.folders.folders, nextFolder] },
                        state: {
                            ...prev.state,
                            registeredFolderIds: [...new Set([...prev.state.registeredFolderIds, newId])],
                            activeFolderId: newId,
                        },
                    }
                })
                toast({ title: `폴더를 추가했어요 · ${leaf}` })
                return
            }

            if (!disk) return
            const { IndexedDbGenerationFolderRepository } = await import('@/adapters/folder/indexeddb-generation-folder-repository')
            const { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } = await import('@/lib/generation-folder-authority-runtime')
            const folderRepo = new IndexedDbGenerationFolderRepository()
            let latestDoc: GenerationFolderDocument | null
            try {
                latestDoc = await folderRepo.getDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
                if (!latestDoc) {
                    latestDoc = await initializeGenerationFolderAuthority()
                }
            } catch (error) {
                toast({
                    title: '폴더 권한 저장소를 읽지 못했어요',
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
                return
            }
            if (!latestDoc) {
                toast({ title: '폴더 권한 문서가 아직 준비되지 않았어요. 잠시 후 다시 시도해 주세요.', variant: 'destructive' })
                return
            }
            const latestStore = useWorkbenchDataStore.getState()
            const res = await registerExternalSceneFolderCommand({
                disk,
                dataset: {
                    state: latestStore.state,
                    scenes: latestStore.scenes,
                    presets: latestStore.presets,
                    characters,
                    folders: latestDoc,
                    sceneDocuments: [],
                },
                selectedPath: picked,
                newFolderId: createId('folder'),
            })
            if (!res.ok) {
                toast({ title: '폴더를 추가하지 못했어요', description: res.reason, variant: 'destructive' })
                return
            }
            let registeredFolders: GenerationFolderDocument
            if (!res.alreadyRegistered) {
                const committed = await folderRepo.commit(res.nextFolders, latestDoc.revision)
                if (committed.status !== 'COMMITTED') {
                    toast({ title: '폴더 목록 저장 충돌이 발생했어요. 다시 시도해 주세요.', variant: 'destructive' })
                    return
                }
                registeredFolders = committed.document
            } else {
                registeredFolders = res.nextFolders
            }
            setRealFolderDoc(registeredFolders)
            applyGenerationFolderDocumentProjection(registeredFolders)

            const scenesInTarget = countScenesUnderFolderPath({
                sceneFolderIds: sceneMetaList.map(meta => meta.folderId),
                folders: registeredFolders.folders,
                defaultOutputRoot,
                targetPath: res.diskPath,
            })
            await mutateWorkbench(cur => ({
                state: {
                    ...cur.state,
                    registeredFolderIds: [...new Set([...cur.state.registeredFolderIds, res.folder.id])],
                    activeFolderId: res.folder.id,
                    galleryMode: resolveGalleryModeAfterFolderRegistration(cur.state.galleryMode, scenesInTarget),
                    updatedAt: new Date().toISOString(),
                },
            }))

            const folderLabel = res.folder.displayName
            scannedFoldersInSessionRef.current.add(res.folder.id)
            let scan: FolderScanResult
            try {
                scan = await getRuntimeImageIndex().scanFolder(res.folder.id, res.diskPath)
            } catch (error) {
                scannedFoldersInSessionRef.current.delete(res.folder.id)
                reportFolderScanFailure(error, 'register-scan', res.folder.id)
                toast({
                    title: `폴더를 등록했지만 이미지를 색인하지 못했어요 · ${folderLabel}`,
                    description: describeFolderScanFailure(error),
                    variant: 'destructive',
                })
                return
            }
            notifyImageIndexChanged({ sceneId: null, folderId: res.folder.id })
            const registeredTitle = res.alreadyRegistered
                ? `이미 등록된 폴더예요 · ${folderLabel}`
                : `폴더를 등록했어요 · ${folderLabel}`
            if (scan.skippedLocked) {
                scannedFoldersInSessionRef.current.delete(res.folder.id)
                toast({
                    title: registeredTitle,
                    description: '다른 파일 작업이 진행 중이라 이미지 색인을 미뤘어요. 작업이 끝난 뒤 폴더를 다시 선택하면 이어서 찾아요.',
                })
                return
            }
            toast({
                title: registeredTitle,
                description: scan.scannedFiles > 0
                    ? `이미지 ${scan.scannedFiles.toLocaleString('ko-KR')}장을 찾았어요`
                    : '아직 이미지가 없어요 · 새로 만든 이미지는 이 폴더에 바로 보여요',
            })
            if (scan.pendingMetaCount > 0) void drainPendingMetadata(res.folder.id)
        } catch (error) {
            toast({
                title: '폴더를 추가하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [backend.system, activeFolderPath, isMock, settingsSceneSavePath, settingsSavePath, characters, mutateWorkbench, sceneMetaList, defaultOutputRoot, reportFolderScanFailure, drainPendingMetadata])

    const stepFolder = useCallback((delta: -1 | 1) => {
        if (folderRows.length === 0) return
        const idx = folderRows.findIndex(r => r.path.toLowerCase() === activeFolderPath.toLowerCase())
        const nextIdx = (Math.max(0, idx) + delta + folderRows.length) % folderRows.length
        const next = folderRows[nextIdx]
        if (next) selectFolder(next)
    }, [folderRows, activeFolderPath, selectFolder])

    // ---- Scene actions ----
    const selectScene = useCallback((sceneId: string, shouldOpenSheet = false) => {
        void mutateWorkbench(cur => ({
            state: { ...cur.state, activeSceneId: sceneId, updatedAt: new Date().toISOString() },
        }))
        if (shouldOpenSheet || singleMode) openSheet('scene')
    }, [mutateWorkbench, openSheet, singleMode])

    const openSceneById = useCallback((sceneId: string): boolean => {
        const meta = sceneMetaList.find(s => s.id === sceneId)
        if (!meta) return false
        void mutateWorkbench(cur => ({
            state: {
                ...cur.state,
                activeFolderId: meta.folderId,
                activeSceneId: sceneId,
                updatedAt: new Date().toISOString(),
            },
        }))
        openSheet('scene')
        return true
    }, [sceneMetaList, mutateWorkbench, openSheet])

    const createNewScene = useCallback(() => {
        const nowIso = new Date().toISOString()
        const nextNum = sceneMetaList.length + 1
        const name = `새 씬 ${nextNum}`

        if (isMock) {
            const id = createId('scene')
            const rec = createDefaultSceneWorkbenchRecord(id, 'mock-preset', nowIso)
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    scenes: { ...prev.scenes, [id]: rec },
                    sceneMeta: {
                        ...prev.sceneMeta,
                        [id]: { id, name, folderId: activeFolderId, presetId: 'mock-preset', createdAt: nowIso },
                    },
                    state: { ...prev.state, activeSceneId: id, updatedAt: nowIso },
                }
            })
            setActiveStep(1)
            openSheet('scene')
            requestAnimationFrame(() => primaryPromptRef.current?.focus())
            return
        }

        const liveSceneStore = useSceneStore.getState()
        const targetPresetId = (liveSceneStore.activePresetId && liveSceneStore.presets.some(p => p.id === liveSceneStore.activePresetId))
            ? liveSceneStore.activePresetId
            : (liveSceneStore.presets[0]?.id ?? liveSceneStore.addPreset('기본 프리셋'))
        const createdId = liveSceneStore.addScene(targetPresetId, name)
        if (activeFolderId) {
            liveSceneStore.updateSceneSettings(targetPresetId, createdId, { generationFolderId: activeFolderId })
        }
        const rec = createDefaultSceneWorkbenchRecord(createdId, targetPresetId, nowIso)
        void mutateWorkbench(cur => ({
            scenes: { ...cur.scenes, [createdId]: rec },
            state: { ...cur.state, activeSceneId: createdId, updatedAt: nowIso },
        }))
        setActiveStep(1)
        openSheet('scene')
        requestAnimationFrame(() => primaryPromptRef.current?.focus())
    }, [sceneMetaList.length, isMock, activeFolderId, openSheet, mutateWorkbench])

    const renameScene = useCallback((sceneId: string, nextName: string) => {
        const trimmed = nextName.trim()
        if (!trimmed) return
        if (isMock) {
            setMockData(prev => {
                if (!prev || !prev.sceneMeta[sceneId]) return prev
                return {
                    ...prev,
                    sceneMeta: {
                        ...prev.sceneMeta,
                        [sceneId]: { ...prev.sceneMeta[sceneId], name: trimmed },
                    },
                }
            })
            return
        }
        const meta = sceneMetaById.get(sceneId)
        if (!meta || meta.name === trimmed) return
        void renameSceneWithFolder({
            presetId: meta.presetId,
            sceneId,
            name: trimmed,
            parentFolderId: meta.folderId,
            parentDirectory: folderPathById.get(meta.folderId) ?? defaultOutputRoot,
            folderPaths: folderPathById.values(),
        }).then(result => {
            if (result.ok) setIndexRevision(v => v + 1)
            else toast({ title: '씬 이름을 바꾸지 않았어요', description: result.reason, variant: 'destructive' })
        }).catch((error: unknown) => {
            reportDiagnostic(error, { operation: 'workbench.rename-scene', stage: 'relocate-folder', sceneId })
            toast({
                title: '씬 이름을 바꾸지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        })
    }, [isMock, sceneMetaById, folderPathById, defaultOutputRoot])

    // ---- Output folder & file names (ADR-023) ----
    const activeOutputTarget = useMemo(() => activeSceneMeta === null ? null : resolveSceneOutputTarget({
        sceneOutputs: state.sceneOutputs,
        sceneId: activeSceneMeta.id,
        sceneName: activeSceneMeta.name,
        parentFolderId: activeSceneMeta.folderId,
        parentDirectory: folderPathById.get(activeSceneMeta.folderId) ?? defaultOutputRoot,
        folderPaths: folderPathById.values(),
        at: new Date(),
        allowOverwrite: true,
    }), [activeSceneMeta, state.sceneOutputs, folderPathById, defaultOutputRoot])

    const activeDestination = useMemo<OutputDestinationView>(() => {
        const folderName = folderList.find(folder => folder.id === activeSceneMeta?.folderId)?.displayName ?? '기본 출력'
        return {
            kind: singleMode ? 'single' : 'scene',
            folderLabel: [folderName, ...(activeOutputTarget?.segments ?? [])].join(' / '),
            directory: activeOutputTarget?.directory ?? '',
            settings: normalizeSceneOutputSettings(activeSceneId ? state.sceneOutputs?.[activeSceneId] : undefined),
        }
    }, [activeSceneId, activeSceneMeta, activeOutputTarget, folderList, singleMode, state.sceneOutputs])

    const patchActiveOutput = useCallback((
        patch: Partial<Pick<SceneOutputSettings, 'fileName' | 'naming' | 'conflict'>>,
    ) => {
        if (!activeSceneId) return
        void mutateWorkbench(cur => ({
            state: {
                ...cur.state,
                sceneOutputs: {
                    ...cur.state.sceneOutputs,
                    [activeSceneId]: { ...normalizeSceneOutputSettings(cur.state.sceneOutputs?.[activeSceneId]), ...patch },
                },
                updatedAt: new Date().toISOString(),
            },
        }))
    }, [activeSceneId, mutateWorkbench])

    const setSingleImageFolder = useCallback((folderId: string) => {
        void mutateWorkbench(cur => ({
            state: { ...cur.state, singleImageFolderId: folderId, updatedAt: new Date().toISOString() },
        }))
    }, [mutateWorkbench])

    // ---- Settings / Size / Refs / Count / Seed ----
    const togglePinPart = useCallback((part: WorkbenchPartKey) => {
        void mutateWorkbench(cur => {
            const has = cur.state.pins.includes(part)
            const nextPins = has
                ? cur.state.pins.filter(p => p !== part)
                : [...cur.state.pins, part]
            return {
                state: { ...cur.state, pins: nextPins, updatedAt: new Date().toISOString() },
            }
        })
    }, [mutateWorkbench])

    const patchSettings = useCallback((
        patch: Partial<WorkbenchSettingsPart>,
        applies?: (cur: {
            readonly state: WorkbenchStateDocument
            readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
        }) => boolean,
    ) => {
        void mutateWorkbench(cur => {
            if (applies && !applies(cur)) return null
            if (cur.state.pins.includes('settings')) {
                return {
                    state: {
                        ...cur.state,
                        shared: {
                            ...cur.state.shared,
                            settings: { ...cur.state.shared.settings, ...patch },
                        },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, settings: { ...rec.own.settings, ...patch } },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    const patchSize = useCallback((size: WorkbenchSizePart) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('size')) {
                return {
                    state: {
                        ...cur.state,
                        shared: { ...cur.state.shared, size },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, size },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    const patchRefs = useCallback((patch: Partial<WorkbenchRefsPart>) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('refs')) {
                return {
                    state: {
                        ...cur.state,
                        shared: { ...cur.state.shared, refs: { ...cur.state.shared.refs, ...patch } },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, refs: { ...rec.own.refs, ...patch } },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    // ---- Prompt & UC Flow actions ----
    const makeFlowCtx = useCallback((curState: WorkbenchStateDocument, curPresets: readonly PromptPresetRecord[]): FlowContext => ({
        base: curState.base,
        uc: curState.uc,
        presetById: buildPresetLookup(curPresets),
    }), [])

    const setFlowSlot = useCallback((channel: FlowChannel, slotIndex: number, text: string) => {
        updateActiveScene((rec, curState) => setFlowSlotInOwner(rec, channel, slotIndex, text, makeFlowCtx(curState, presets)))
    }, [updateActiveScene, makeFlowCtx, presets])

    const moveFlowItem = useCallback((channel: FlowChannel, from: number, to: number) => {
        updateActiveScene((rec, curState) => moveFlowItemInOwner(rec, channel, from, to, makeFlowCtx(curState, presets)).owner)
    }, [updateActiveScene, makeFlowCtx, presets])

    const restoreGlobal = useCallback((channel: FlowChannel, flowIndex?: number) => {
        updateActiveScene(rec => restoreGlobalToOwner(rec, channel, flowIndex))
    }, [updateActiveScene])

    const dropFlowItem = useCallback((channel: FlowChannel, index: number) => {
        const item = activeSceneRecord
            ? getVisibleFlowItems(activeSceneRecord, channel, makeFlowCtx(state, presets))[index]
            : undefined
        updateActiveScene((rec, curState) => dropFlowItemInOwner(rec, channel, index, makeFlowCtx(curState, presets)).owner)
        if (item?.kind !== 'base' && item?.kind !== 'globalUc') return
        toast({
            title: `${item.kind === 'base' ? '베이스를' : '글로벌 UC를'} 여기서만 뺐어요 · 프리셋 연결에서 다시 추가`,
            undoLabel: '되돌리기',
            onUndo: () => restoreGlobal(channel, item.flowIndex),
        })
    }, [activeSceneRecord, state, updateActiveScene, makeFlowCtx, presets, restoreGlobal])

    const restorePresetUc = useCallback((presetId: string) => {
        updateActiveScene((rec, curState) => restorePresetUcInOwner(rec, presetId, makeFlowCtx(curState, presets)))
    }, [updateActiveScene, makeFlowCtx, presets])

    const toggleFlowBreak = useCallback((channel: FlowChannel, atIndex: number) => {
        updateActiveScene((rec, curState) => toggleFlowBreakInOwner(rec, channel, atIndex, makeFlowCtx(curState, presets)).owner)
    }, [updateActiveScene, makeFlowCtx, presets])

    const linkPreset = useCallback((presetId: string, afterIndex?: number) => {
        updateActiveScene((rec, curState) => linkPresetInOwner(rec, presetId, makeFlowCtx(curState, presets), afterIndex).owner)
    }, [presets, updateActiveScene, makeFlowCtx])

    const unlinkPreset = useCallback((channel: FlowChannel, presetId: string) => {
        updateActiveScene((rec, curState) => {
            const ctx = makeFlowCtx(curState, presets)
            if (channel === 'uc') {
                const idx = getVisibleFlowItems(rec, 'uc', ctx).findIndex(e => e.kind === 'preset' && e.presetId === presetId)
                return idx >= 0 ? dropFlowItemInOwner(rec, 'uc', idx, ctx).owner : rec
            }
            return unlinkPresetInOwner(rec, presetId, ctx).owner
        })
    }, [updateActiveScene, makeFlowCtx, presets])

    const togglePresetLink = useCallback((presetId: string) => {
        if (!activeSceneRecord) return
        const linked = activeSceneRecord.flow.some(e => e.kind === 'preset' && e.presetId === presetId)
        if (linked) unlinkPreset('prompt', presetId)
        else linkPreset(presetId)
    }, [activeSceneRecord, unlinkPreset, linkPreset])

    const forkPreset = useCallback((
        oldPresetId: string,
        next: { readonly folder: string; readonly name: string; readonly prompt: string; readonly uc: string },
    ) => {
        const nowIso = new Date().toISOString()
        const newPreset: PromptPresetRecord = {
            id: createId('preset'),
            folder: next.folder || DEFAULT_LIBRARY_FOLDER_NAME,
            name: next.name,
            prompt: next.prompt,
            uc: next.uc,
            createdAt: nowIso,
            updatedAt: nowIso,
        }
        void mutateWorkbench(cur => {
            const nextPresets = [...cur.presets, newPreset]
            if (!activeSceneId) return { presets: nextPresets }
            const rec = cur.scenes[activeSceneId]
            if (!rec) return { presets: nextPresets }
            const swapped = swapPresetInOwner(rec, oldPresetId, newPreset.id, makeFlowCtx(cur.state, nextPresets))
            return {
                presets: nextPresets,
                scenes: { ...cur.scenes, [activeSceneId]: { ...swapped, updatedAt: nowIso } },
            }
        })
        toast({ title: `새 프리셋으로 저장 후 교체했어요 · ${newPreset.name}` })
    }, [activeSceneId, mutateWorkbench, makeFlowCtx])

    const overwritePreset = useCallback((
        presetId: string,
        next: { readonly prompt: string; readonly uc: string },
    ) => {
        const nowIso = new Date().toISOString()
        void mutateWorkbench(cur => ({
            presets: cur.presets.map(p => (p.id === presetId ? { ...p, prompt: next.prompt, uc: next.uc, updatedAt: nowIso } : p)),
        }))
        toast({ title: '프리셋 원본을 덮어썼어요' })
    }, [mutateWorkbench])

    const unpackPreset = useCallback((channel: FlowChannel, presetId: string, text: string) => {
        updateActiveScene((rec, curState) => unpackPresetInOwner(rec, presetId, channel, makeFlowCtx(curState, presets), text).owner)
        toast({ title: '프리셋 내용을 이 씬에 풀어 넣었어요' })
    }, [updateActiveScene, makeFlowCtx, presets])

    const saveGlobal = useCallback((channel: FlowChannel, text: string) => {
        void mutateWorkbench(cur => ({
            state: {
                ...cur.state,
                ...(channel === 'prompt' ? { base: text } : { uc: text }),
                updatedAt: new Date().toISOString(),
            },
        }))
        toast({ title: channel === 'prompt' ? '베이스를 모든 씬에 반영했어요' : '글로벌 UC를 모든 씬에 반영했어요' })
    }, [mutateWorkbench])

    const unpackGlobal = useCallback((channel: FlowChannel, text: string) => {
        updateActiveScene((rec, curState) => unpackGlobalInScene(rec, channel, makeFlowCtx(curState, presets), text).scene)
        toast({ title: '공통 내용을 이 씬에 풀어 넣었어요' })
    }, [updateActiveScene, makeFlowCtx, presets])

    const unpackUcPreset = useCallback((text: string) => {
        const sharedSettings = state.pins.includes('settings')
        updateActiveScene((rec, curState) => {
            const eff = resolveEffectiveSceneParts(curState, rec)
            return unpackUcPresetInScene(rec, eff.settings.model, eff.settings.ucPreset, text).scene
        })
        patchSettings({ ucPreset: 'none' })
        toast({
            title: sharedSettings
                ? 'UC 프리셋을 이 씬 UC로 풀고 공통 설정의 UC 프리셋을 None으로 바꿨어요'
                : 'UC 프리셋을 이 씬 UC로 풀고 프리셋을 None으로 바꿨어요',
        })
    }, [state.pins, updateActiveScene, patchSettings])

    const setUcPreset = useCallback((ucPreset: NaiUcPresetId) => {
        if (!activeSceneRecord) return
        const { sceneId } = activeSceneRecord
        const previous = resolveEffectiveSceneParts(state, activeSceneRecord).settings.ucPreset
        const wasShared = state.pins.includes('settings')
        patchSettings({ ucPreset })
        if (ucPreset !== 'none') return
        toast({
            title: `UC 프리셋을 ${wasShared ? '공통 설정에서(모든 씬)' : '여기서만'} 뺐어요 · 프리셋 연결에서 다시 추가`,
            undoLabel: '되돌리기',
            // Undo leaves a preset picked since then alone, and never writes to the other scope.
            onUndo: () => patchSettings({ ucPreset: previous }, cur => {
                const scene = cur.scenes[sceneId]
                return scene !== undefined
                    && cur.state.pins.includes('settings') === wasShared
                    && resolveEffectiveSceneParts(cur.state, scene).settings.ucPreset === 'none'
            }),
        })
    }, [activeSceneRecord, state, patchSettings])

    const saveSceneAsPreset = useCallback((folder: string, name: string) => {
        if (!activeSceneRecord) return
        const assembled = assembleScenePrompts({
            state,
            scene: activeSceneRecord,
            presetById: buildPresetLookup(presets),
            includeModelPresets: false,
        })
        const nowIso = new Date().toISOString()
        const created: PromptPresetRecord = {
            id: createId('preset'),
            folder: folder.trim() || DEFAULT_LIBRARY_FOLDER_NAME,
            name: name.trim(),
            prompt: assembled.prompt,
            uc: assembled.uc,
            createdAt: nowIso,
            updatedAt: nowIso,
        }
        void mutateWorkbench(cur => ({ presets: [...cur.presets, created] }))
        toast({ title: `프리셋을 저장했어요 · ${created.folder}/${created.name}` })
    }, [activeSceneRecord, state, presets, mutateWorkbench])

    // ---- Character actions ----
    const toggleSceneCharacter = useCallback((charId: string) => {
        updateActiveScene(rec => {
            const has = rec.characterIds.includes(charId)
            const nextIds = has ? rec.characterIds.filter(id => id !== charId) : [...rec.characterIds, charId]
            const nextPos = { ...rec.positions }
            if (has) delete nextPos[charId]
            return { ...rec, characterIds: nextIds, positions: nextPos }
        })
    }, [updateActiveScene])

    const updateCharacterPromptUc = useCallback((charId: string, patch: { readonly prompt?: string; readonly uc?: string }) => {
        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    characters: prev.characters.map(c => {
                        if (c.id !== charId) return c
                        let updated = c
                        if (patch.prompt !== undefined) updated = syncFlowFromRawText(updated, 'prompt', patch.prompt)
                        if (patch.uc !== undefined) updated = syncFlowFromRawText(updated, 'uc', patch.uc)
                        return updated
                    }),
                }
            })
            return
        }
        const existing = realCharPresets.find(c => c.id === charId)
        if (!existing) return
        let flowOwner = {
            flow: existing.flow ?? (existing.prompt ? [{ kind: 'tag' as const, text: existing.prompt }] : []),
            ucFlow: existing.ucFlow ?? (existing.negative ? [{ kind: 'tag' as const, text: existing.negative }] : []),
            ucUnpacked: existing.ucUnpacked ?? [],
            prompt: existing.prompt,
            uc: existing.negative,
        }
        if (patch.prompt !== undefined) flowOwner = syncFlowFromRawText(flowOwner, 'prompt', patch.prompt)
        if (patch.uc !== undefined) flowOwner = syncFlowFromRawText(flowOwner, 'uc', patch.uc)
        updateCharPreset(charId, {
            prompt: flowOwner.prompt,
            negative: flowOwner.uc,
            flow: flowOwner.flow,
            ucFlow: flowOwner.ucFlow,
        })
    }, [isMock, realCharPresets, updateCharPreset])

    const createInlineCharacter = useCallback((initialPrompt: string) => {
        const nowIso = new Date().toISOString()
        const id = createId('char')
        const name = `캐릭터 ${characters.length + 1}`
        if (isMock) {
            const created: WorkbenchCharacterRecord = {
                id,
                folder: DEFAULT_LIBRARY_FOLDER_NAME,
                name,
                prompt: initialPrompt,
                uc: '',
                flow: [{ kind: 'tag', text: initialPrompt }],
                ucFlow: [],
                ucUnpacked: [],
                cover: '',
                precise: false,
                preciseStrength: 1,
                refImages: [],
                createdAt: nowIso,
                updatedAt: nowIso,
            }
            setMockData(prev => (prev ? { ...prev, characters: [...prev.characters, created] } : prev))
        } else {
            addCharPreset({
                id,
                name,
                prompt: initialPrompt,
                negative: '',
                folder: DEFAULT_LIBRARY_FOLDER_NAME,
                flow: [{ kind: 'tag', text: initialPrompt }],
                ucFlow: [],
            })
        }
        updateActiveScene(rec => ({
            ...rec,
            characterIds: [...rec.characterIds, id],
        }))
    }, [characters.length, isMock, addCharPreset, updateActiveScene])

    const setCharacterPosition = useCallback((charId: string, position: CharacterPositionValue) => {
        updateActiveScene(rec => ({
            ...rec,
            positions: { ...rec.positions, [charId]: position },
        }))
    }, [updateActiveScene])

    // ---- Reference image actions ----
    const refArrayKey = (kind: WorkbenchRefKind): 'preciseImages' | 'vibeImages' | 'i2iImages' =>
        kind === 'precise' ? 'preciseImages' : kind === 'vibe' ? 'vibeImages' : 'i2iImages'

    const refEnabledKey = (kind: WorkbenchRefKind): 'precise' | 'vibe' | 'i2i' => kind

    // Atomic reference list mutator reading fresh state inside mutateWorkbench (never stale closure).
    const updateRefsAtomic = useCallback((fn: (currentRefs: WorkbenchRefsPart) => WorkbenchRefsPart) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('refs')) {
                return {
                    state: {
                        ...cur.state,
                        shared: { ...cur.state.shared, refs: fn(cur.state.shared.refs) },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, refs: fn(rec.own.refs) },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    const attachRefFiles = useCallback(async (kind: WorkbenchRefKind, files: readonly File[]) => {
        try {
            const latestState = isMock ? (mockDataRef.current?.state ?? state) : useWorkbenchDataStore.getState().state
            const latestRec = activeSceneId
                ? (isMock ? mockDataRef.current?.scenes[activeSceneId] : useWorkbenchDataStore.getState().scenes[activeSceneId])
                : undefined
            const effectiveModel = normalizeWorkbenchSettingsForModel(
                latestRec ? resolveEffectiveSceneParts(latestState, latestRec).settings : latestState.shared.settings,
            ).model

            const ingested: WorkbenchRefImageItem[] = []
            for (const file of files) {
                const item = await ingestReferenceFile(file, {
                    kind,
                    persistent: !isMock,
                    modelId: effectiveModel,
                })
                ingested.push(item)
            }
            if (ingested.length === 0) return
            const key = refArrayKey(kind)
            updateRefsAtomic(currentRefs => ({
                ...currentRefs,
                [refEnabledKey(kind)]: true,
                [key]: kind === 'i2i' ? [ingested[ingested.length - 1]] : [...currentRefs[key], ...ingested],
            }))
            toast({ title: `레퍼런스 ${ingested.length}장을 추가했어요` })
        } catch (error) {
            toast({
                title: '레퍼런스를 추가하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [isMock, state, activeSceneId, updateRefsAtomic])

    const attachRefFromHistory = useCallback(async (kind: WorkbenchRefKind, imageId: string) => {
        const effectiveModel = state.pins.includes('settings')
            ? state.shared.settings.model
            : (activeSceneRecord?.own.settings.model ?? state.shared.settings.model)
        const modelEntry = getNaiModelCapabilityEntry(effectiveModel) ?? NAI_MODEL_CAPABILITY_TABLE[0]
        if (kind === 'precise' && !modelEntry.capabilities.preciseReference) {
            toast({
                title: `${modelEntry.name}에서는 Precise Reference를 지원하지 않아요`,
                variant: 'destructive',
            })
            return
        }
        if (kind === 'vibe' && !modelEntry.capabilities.vibeTransfer) {
            toast({
                title: `${modelEntry.name}에서는 Vibe Transfer를 지원하지 않아요`,
                variant: 'destructive',
            })
            return
        }
        const shot = imagesPageResult?.items.find(s => s.id === imageId)
            ?? queueShots.find(s => s.id === imageId)
            ?? (pinnedHistoryItem?.id === imageId ? pinnedHistoryItem : undefined)
            ?? Object.values(sceneShotsMap).flat().find(s => s.id === imageId)
        if (!shot) {
            toast({ title: '기록 이미지를 찾지 못했어요', variant: 'destructive' })
            return
        }
        try {
            // Copy original full-resolution bytes on desktop/mobile (fallback to mock thumbUrl in mock mode).
            const originalDataUrl = await readOriginalImageAsDataUrl(shot.filePath, shot.thumbUrl)
            const item = await ingestReferenceFromDataUrl(shot.fileName, originalDataUrl, {
                kind,
                persistent: !isMock,
            })
            const key = refArrayKey(kind)
            const appliedScope: { value: 'scene' | 'shared' } = { value: 'scene' }
            await mutateWorkbench(cur => {
                const sharedRefs = cur.state.shared.refs
                const hasExistingSharedRefs = (
                    (sharedRefs.precise && sharedRefs.preciseImages.length > 0)
                    || (sharedRefs.vibe && sharedRefs.vibeImages.length > 0)
                    || (sharedRefs.i2i && sharedRefs.i2iImages.length > 0)
                )
                const applyToShared = !activeSceneId || (cur.state.pins.includes('refs') && hasExistingSharedRefs)
                if (applyToShared) {
                    appliedScope.value = 'shared'
                    return {
                        state: {
                            ...cur.state,
                            shared: {
                                ...cur.state.shared,
                                refs: {
                                    ...sharedRefs,
                                    [refEnabledKey(kind)]: true,
                                    [key]: kind === 'i2i' ? [item] : [...sharedRefs[key], item],
                                },
                            },
                            updatedAt: new Date().toISOString(),
                        },
                    }
                }
                appliedScope.value = 'scene'
                const rec = cur.scenes[activeSceneId]
                    ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
                const nextPins = cur.state.pins.includes('refs')
                    ? cur.state.pins.filter(p => p !== 'refs')
                    : cur.state.pins
                const nowIso = new Date().toISOString()
                return {
                    ...(nextPins !== cur.state.pins
                        ? { state: { ...cur.state, pins: nextPins, updatedAt: nowIso } }
                        : {}),
                    scenes: {
                        ...cur.scenes,
                        [activeSceneId]: {
                            ...rec,
                            own: {
                                ...rec.own,
                                refs: {
                                    ...rec.own.refs,
                                    [refEnabledKey(kind)]: true,
                                    [key]: kind === 'i2i' ? [item] : [...rec.own.refs[key], item],
                                },
                            },
                            updatedAt: nowIso,
                        },
                    },
                }
            })
            const kindLabel = kind === 'precise' ? 'Precise Reference' : kind === 'vibe' ? 'Vibe Transfer' : 'Image2Image'
            toast({
                title: appliedScope.value === 'shared'
                    ? `공통 ${kindLabel}로 보냈어요`
                    : `이 씬의 ${kindLabel}로 보냈어요`,
                description: appliedScope.value === 'shared'
                    ? '공통 레퍼런스가 켜져 있어 다른 씬에도 함께 적용돼요.'
                    : '이 씬에만 적용돼요 (다른 씬에는 영향 없음).',
            })
        } catch (error) {
            toast({
                title: '기록 이미지를 첨부하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [imagesPageResult, queueShots, pinnedHistoryItem, sceneShotsMap, isMock, activeSceneId, activeSceneMeta?.presetId, activeSceneRecord?.own.settings.model, state.pins, state.shared.settings.model, mutateWorkbench])

    const updateRefItem = useCallback((kind: WorkbenchRefKind, itemId: string, patch: Partial<WorkbenchRefImageItem>) => {
        const key = refArrayKey(kind)
        updateRefsAtomic(currentRefs => ({
            ...currentRefs,
            [key]: currentRefs[key].map(item => (item.id === itemId ? { ...item, ...patch } : item)),
        }))
    }, [updateRefsAtomic])

    const removeRefItem = useCallback((kind: WorkbenchRefKind, itemId: string) => {
        const key = refArrayKey(kind)
        updateRefsAtomic(currentRefs => {
            const nextList = currentRefs[key].filter(item => item.id !== itemId)
            return {
                ...currentRefs,
                [key]: nextList,
                ...(nextList.length === 0 ? { [refEnabledKey(kind)]: false } : {}),
            }
        })
    }, [updateRefsAtomic])

    const encodeVibeRef = useCallback(async (itemId: string) => {
        if (!activeSceneRecord || pendingConsent || encodingRefIds.has(itemId)) return
        const latestState = isMock ? (mockDataRef.current?.state ?? state) : useWorkbenchDataStore.getState().state
        const latestRec = activeSceneId
            ? ((isMock ? mockDataRef.current?.scenes[activeSceneId] : useWorkbenchDataStore.getState().scenes[activeSceneId]) ?? activeSceneRecord)
            : activeSceneRecord
        const effective = resolveEffectiveSceneParts(latestState, latestRec)
        const item = effective.refs.vibeImages.find(i => i.id === itemId)
        if (!item || !item.assetId) return
        if (item.preEncodedOnly) {
            toast({ title: '원본 이미지가 없는 .naiv4vibe 파일은 다시 인코딩할 수 없어요', variant: 'destructive' })
            return
        }
        const normalizedModel = normalizeWorkbenchSettingsForModel(effective.settings).model
        const ie = item.informationExtracted ?? 0.7

        // Check existing cache first to avoid duplicate 2-Anlas charges across scenes.
        const cached = await getVibeEncoding(
            { assetId: item.assetId, modelId: normalizedModel, informationExtracted: ie },
            { persistent: !isMock },
        )
        if (cached) {
            const key = `${normalizedModel}@${ie.toFixed(2)}`
            updateRefItem('vibe', itemId, { encodedKeys: [...new Set([...(item.encodedKeys ?? []), key])] })
            toast({ title: '이미 캐시된 Vibe 인코딩을 불러왔어요 (0 Anlas)' })
            return
        }

        setPendingConsent({
            title: 'Vibe Transfer 인코딩 확인',
            description: `'${item.name}'을(를) ${normalizedModel} 기준으로 사전 인코딩합니다. 한 번 인코딩하면 같은 모델·IE에서 다시 과금되지 않아요.`,
            totalAnlas: 2,
            lines: [
                { label: 'Vibe 인코딩 (1장)', value: '2 Anlas' },
                { label: 'Information Extracted', value: ie.toFixed(2) },
            ],
            confirmLabel: '인코딩 실행',
            onConfirm: async () => {
                if (!isMock && !activeToken) {
                    toast({ title: 'NovelAI API 토큰을 먼저 연결해 주세요', variant: 'destructive' })
                    return
                }
                setEncodingRefIds(prev => new Set(prev).add(itemId))
                try {
                    const result = await encodeWorkbenchVibeItem({
                        item,
                        modelId: normalizedModel,
                        token: activeToken ?? '',
                        persistent: !isMock,
                        mockMode: isMock,
                        billing: {
                            onBalanceRefresh: () => {
                                if (!isMock) void refreshAllAnlas()
                            },
                        },
                    })
                    updateRefItem('vibe', itemId, { encodedKeys: result.nextItem.encodedKeys })
                    toast({ title: result.fromCache ? '캐시된 Vibe 인코딩을 불러왔어요 (0 Anlas)' : 'Vibe 인코딩을 마쳤어요 (이후 0 Anlas)' })
                } finally {
                    setEncodingRefIds(prev => {
                        const next = new Set(prev)
                        next.delete(itemId)
                        return next
                    })
                }
            },
        })
    }, [activeSceneRecord, activeSceneId, pendingConsent, encodingRefIds, state, isMock, activeToken, refreshAllAnlas, updateRefItem])

    // ---- Cost estimation & single-scene generation ----
    const activeCost = useMemo(() => {
        if (!activeSceneRecord) {
            return estimateWorkbenchSceneCost({
                state,
                scene: createDefaultSceneWorkbenchRecord('empty', 'default'),
                characters,
                count: state.count,
                activeCredentialsAreOpus: isMock ? true : isOpus,
                v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
            })
        }
        return estimateWorkbenchSceneCost({
            state,
            scene: activeSceneRecord,
            characters,
            count: state.count,
            activeCredentialsAreOpus: isMock ? true : isOpus,
            v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
        })
    }, [activeSceneRecord, characters, state, isMock, isOpus, v5OpusAvailable])

    const executePlan = useCallback(async (plan: WorkbenchGenerationPlan, approvedTotalAnlas: number, approvedAt?: string) => {
        if (isMobileRuntime) {
            await runMobileSingleGeneration({
                plan,
                approvedRemainingAnlas: approvedTotalAnlas,
                approvedAt,
                nextOrdinal: 0,
                isMock,
                onSceneStart: sceneId => setGeneratingSceneIds(prev => new Set(prev).add(sceneId)),
                onSceneEnd: sceneId => setGeneratingSceneIds(prev => {
                    const next = new Set(prev)
                    next.delete(sceneId)
                    return next
                }),
            })
            return
        }
        setGeneratingSceneIds(prev => new Set(prev).add(plan.sceneId))
        try {
            if (isMock) {
                await runMockWorkbenchGeneration(plan)
                toast({ title: `${plan.sceneName} ${plan.count}장 생성을 마쳤어요` })
            } else {
                const { jobIds } = await enqueueRealWorkbenchGeneration({ plan, approvedTotalAnlas, approvedAt })
                toast({ title: `${plan.sceneName} ${plan.count}장을 대기열에 넣었어요` })
                // Track enqueued single-shot jobs via one shared cancellable poller so terminal failures/blocks never vanish silently.
                const expiresAtMs = Date.now() + Math.max(180_000, plan.count * 180_000)
                for (const jobId of jobIds) {
                    watchedSingleJobsRef.current.set(jobId, { sceneName: plan.sceneName, expiresAtMs })
                }
                if (singleJobPollTimerRef.current === null) {
                    let pollBusy = false
                    singleJobPollTimerRef.current = setInterval(() => {
                        if (pollBusy) return
                        const entries = [...watchedSingleJobsRef.current.entries()]
                        if (entries.length === 0) {
                            if (singleJobPollTimerRef.current !== null) {
                                clearInterval(singleJobPollTimerRef.current)
                                singleJobPollTimerRef.current = null
                            }
                            return
                        }
                        pollBusy = true
                        const repo = getRuntimeQueueRepository()
                        const nowMs = Date.now()
                        void Promise.all(entries.map(async ([jobId, meta]) => {
                            if (nowMs >= meta.expiresAtMs) {
                                watchedSingleJobsRef.current.delete(jobId)
                                return
                            }
                            const job = await repo.getJob(jobId).catch(() => null)
                            if (!job || job.state === 'succeeded' || job.state === 'cancelled') {
                                watchedSingleJobsRef.current.delete(jobId)
                                return
                            }
                            if (job.state === 'failed' || job.state === 'blocked') {
                                watchedSingleJobsRef.current.delete(jobId)
                                const diagEvent = job.lastDiagnosticEventId
                                    ? useDiagnosticsStore.getState().events.find(e => e.eventId === job.lastDiagnosticEventId)
                                    : undefined
                                const guidance = diagEvent ? resolveErrorGuidance(diagEvent) : null
                                const title = job.state === 'blocked'
                                    ? (job.blockReason === 'provider-outcome-unknown'
                                        ? `${meta.sceneName} 생성 결과 확인이 필요해요`
                                        : `${meta.sceneName} 대기열이 일시 중단됐어요`)
                                    : `${meta.sceneName} 생성에 실패했어요`
                                toast({
                                    title,
                                    description: guidance
                                        ? `${guidance.cause}${guidance.steps[0]?.text ? ` ${guidance.steps[0].text}` : ''}`
                                        : '데이터 > 진단 기록에서 상세 원인을 확인해 주세요.',
                                    variant: 'destructive',
                                    actionLabel: '진단 보기',
                                    onAction: () => useDiagnosticsStore.getState().openDrawer(diagEvent?.eventId),
                                })
                            }
                        })).finally(() => {
                            pollBusy = false
                            if (watchedSingleJobsRef.current.size === 0 && singleJobPollTimerRef.current !== null) {
                                clearInterval(singleJobPollTimerRef.current)
                                singleJobPollTimerRef.current = null
                            }
                        })
                    }, 700)
                }
            }
        } catch (error) {
            const event = reportDiagnostic(error, {
                operation: 'workbench.generate',
                stage: 'enqueue',
                severity: 'error',
                recoverable: true,
                sceneId: plan.sceneId,
            })
            const rawMessage = error instanceof Error ? error.message.trim() : ''
            const summary = event.code === 'UNKNOWN_FAILURE' && rawMessage
                ? `${rawMessage} (${event.code})`
                : `${event.userSummary} (${event.code})`
            toast({
                title: '생성을 시작하지 못했어요',
                description: summary,
                variant: 'destructive',
                actionLabel: '진단 보기',
                onAction: () => useDiagnosticsStore.getState().openDrawer(event.eventId),
            })
        } finally {
            setGeneratingSceneIds(prev => {
                const next = new Set(prev)
                next.delete(plan.sceneId)
                return next
            })
        }
    }, [isMock])

    const requestGenerate = useCallback(async () => {
        if (!activeSceneId || !activeSceneMeta) return
        // Block duplicate enqueue while consent dialog is already open
        if (pendingConsent) return

        // Always read the latest synchronous store snapshot (never a stale render closure).
        const latestState = isMock ? (mockDataRef.current?.state ?? state) : useWorkbenchDataStore.getState().state
        const latestPresets = isMock ? (mockDataRef.current?.presets ?? presets) : useWorkbenchDataStore.getState().presets
        const latestScene = (isMock
            ? mockDataRef.current?.scenes[activeSceneId]
            : useWorkbenchDataStore.getState().scenes[activeSceneId]) ?? activeSceneRecord
        if (!latestScene) return

        // Korean IME safety: if user pressed Ctrl+Enter mid-composition, flush the latest DOM textarea value first.
        let sceneForPlan = latestScene
        if (imeComposingRef.current.composing && imeComposingRef.current.el) {
            const el = imeComposingRef.current.el
            const slotIdx = Number(el.dataset.flowSeg)
            if (Number.isInteger(slotIdx) && slotIdx >= 0) {
                sceneForPlan = setFlowSlotInOwner(sceneForPlan, 'prompt', slotIdx, el.value, makeFlowCtx(latestState, latestPresets))
                setFlowSlot('prompt', slotIdx, el.value)
            }
        }

        if (!isMock && !activeToken) {
            toast({ title: 'NovelAI API 토큰을 먼저 설정해 주세요', variant: 'destructive' })
            return
        }

        try {
            const outputDir = folderPathById.get(activeSceneMeta.folderId) ?? activeFolderPath
            const plan = await buildWorkbenchGenerationPlan({
                state: latestState,
                scene: sceneForPlan,
                sceneName: activeSceneMeta.name,
                folderId: activeSceneMeta.folderId,
                outputDirectory: outputDir,
                folderPaths: folderPathById.values(),
                defaultOutputRoot,
                useAbsolutePath: /^[A-Za-z]:[/\\]|^\//.test(outputDir),
                presets: latestPresets,
                characters,
                count: latestState.count,
                seedText: latestState.seed,
                activeCredentialsAreOpus: isMock ? true : isOpus,
                v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
                persistentAssets: !isMock,
            })

            if (plan.cost.totalAnlas > 0) {
                const lines: Array<{ readonly label: string; readonly value: string }> = [
                    { label: `기본 생성 (${plan.count}장 · ${plan.cost.effectiveWidth}×${plan.cost.effectiveHeight} · ${plan.normalizedSettings.steps}스텝)`, value: `${plan.cost.baseAnlas} Anlas` },
                ]
                if (plan.cost.vibeEncodeAnlas > 0) {
                    lines.push({ label: `Vibe 인코딩 (${plan.cost.unencodedVibeCount}장)`, value: `${plan.cost.vibeEncodeAnlas} Anlas` })
                }
                if (plan.cost.vibeExtraAnlas > 0) {
                    lines.push({ label: `Vibe 추가 요금 (5장째~)`, value: `${plan.cost.vibeExtraAnlas} Anlas` })
                }
                if (plan.cost.preciseRefAnlas > 0) {
                    lines.push({ label: `Precise Reference (${plan.cost.preciseRefCount}장 × ${plan.count})`, value: `${plan.cost.preciseRefAnlas} Anlas` })
                }

                setPendingConsent({
                    title: '유료 Anlas 생성 확인',
                    description: `'${plan.sceneName}' ${plan.count}장을 생성하기 전에 예상 Anlas 소비를 확인해 주세요.`,
                    totalAnlas: plan.cost.totalAnlas,
                    lines,
                    confirmLabel: '동의하고 생성',
                    onConfirm: async () => {
                        await executePlan(plan, plan.cost.totalAnlas, new Date().toISOString())
                    },
                })
                return
            }

            await executePlan(plan, 0, new Date().toISOString())
        } catch (error) {
            const event = reportDiagnostic(error, {
                operation: 'workbench.generate',
                stage: 'plan',
                severity: 'error',
                recoverable: true,
                sceneId: activeSceneId ?? undefined,
            })
            const rawMessage = error instanceof Error ? error.message.trim() : ''
            const summary = event.code === 'UNKNOWN_FAILURE' && rawMessage
                ? `${rawMessage} (${event.code})`
                : `${event.userSummary} (${event.code})`
            toast({
                title: '생성 준비에 실패했어요',
                description: summary,
                variant: 'destructive',
                actionLabel: '진단 보기',
                onAction: () => useDiagnosticsStore.getState().openDrawer(event.eventId),
            })
        }
    }, [
        activeSceneRecord,
        activeSceneMeta,
        pendingConsent,
        setFlowSlot,
        isMock,
        activeToken,
        folderPathById,
        activeFolderPath,
        state,
        presets,
        characters,
        isOpus,
        v5OpusAvailable,
        executePlan,
    ])

    // ---- History actions ----
    const activeSceneAssembled = useMemo(() => {
        if (!activeSceneRecord) return { prompt: '', uc: '' }
        return assembleScenePrompts({
            state,
            scene: activeSceneRecord,
            presetById: buildPresetLookup(presets),
            includeModelPresets: false,
        })
    }, [activeSceneRecord, state, presets])

    const activeEffectiveParts = useMemo(
        () => (activeSceneRecord ? resolveEffectiveSceneParts(state, activeSceneRecord) : state.shared),
        [activeSceneRecord, state],
    )

    const findImageItemById = useCallback((imageId: string): ImageIndexItem | null => {
        if (pinnedHistoryItem?.id === imageId) return pinnedHistoryItem
        const fromGallery = imagesPageResult?.items.find(i => i.id === imageId)
        if (fromGallery) return fromGallery
        const fromActive = activeSceneShots.find(i => i.id === imageId)
        if (fromActive) return fromActive
        const fromQueue = queueShots.find(i => i.id === imageId)
        if (fromQueue) return fromQueue
        for (const list of Object.values(sceneShotsMap)) {
            const hit = list.find(i => i.id === imageId)
            if (hit) return hit
        }
        return null
    }, [pinnedHistoryItem, imagesPageResult, activeSceneShots, queueShots, sceneShotsMap])

    const resolveImageDisplayUrl = useCallback((item: ImageIndexItem): string | null => {
        // Never request raw cloud placeholders over asset://; opening the file forces an OS cloud recall.
        if (item.metaStatus === 'cloud_placeholder') {
            if (item.thumbUrl) return item.thumbUrl
            if (item.thumbPath && (isDesktopRuntime || isMobileRuntime)) return toNativeAssetUrl(item.thumbPath)
            return null
        }
        if ((isDesktopRuntime || isMobileRuntime) && item.filePath && !item.filePath.startsWith('memory:')) {
            return toNativeAssetUrl(item.filePath)
        }
        if (item.thumbUrl) return item.thumbUrl
        if (item.thumbPath && (isDesktopRuntime || isMobileRuntime)) return toNativeAssetUrl(item.thumbPath)
        return null
    }, [])

    const historyShotViews: readonly HistoryShotViewItem[] = useMemo(() => {
        return activeHistorySourceShots.map(shot => {
            const detail = shotDetailsMap[shot.id] ?? null
            const meta = parseDetailMetadata(shot, detail)
            const matchesEditor = activeSceneRecord !== null && doesHistoryMatchEditor({
                metadata: meta,
                effectiveParts: activeEffectiveParts,
                assembledPrompt: activeSceneAssembled.prompt,
                assembledUc: activeSceneAssembled.uc,
            })
            const fullUrl = resolveImageDisplayUrl(shot)
            const thumbUrl = shot.thumbUrl
                ?? (shot.thumbPath && (isDesktopRuntime || isMobileRuntime) ? toNativeAssetUrl(shot.thumbPath) : null)
            let pairLabel: string | null = null
            if (shot.productionJobKey) {
                const parsedPair = parsePairKey(shot.productionJobKey)
                if (parsedPair) {
                    const sName = sceneMetaList.find(m => m.id === parsedPair.sceneId)?.name ?? '씬'
                    const cName = parsedPair.characterId
                        ? (characters.find(c => c.id === parsedPair.characterId)?.name ?? '캐릭터')
                        : '씬 그대로'
                    pairLabel = `${sName} × ${cName}`
                }
            }
            return {
                id: shot.id,
                fileName: shot.fileName,
                thumbUrl,
                fullUrl,
                width: shot.width,
                height: shot.height,
                seed: shot.seed,
                model: shot.model,
                createdAt: shot.createdAt,
                prompt: detail?.prompt ?? '',
                negativePrompt: detail?.negativePrompt ?? '',
                matchesEditor,
                excluded: shot.excluded,
                pairLabel,
            }
        })
    }, [activeHistorySourceShots, shotDetailsMap, activeSceneRecord, activeEffectiveParts, activeSceneAssembled, resolveImageDisplayUrl, sceneMetaList, characters])

    const loadHistorySettingsToEditor = useCallback(async (shotId: string) => {
        if (!activeSceneRecord || !activeSceneId) return
        const shot = findImageItemById(shotId)
        if (!shot) return
        const detail = shotDetailsMap[shotId] ?? await getRuntimeImageIndex().getDetail(shotId).catch(() => null)
        const meta = parseDetailMetadata(shot, detail)

        const undoSnapshot: HistoryUndoSnapshot = {
            state: structuredClone(state),
            scene: structuredClone(activeSceneRecord),
        }

        const patch = buildHistorySettingsPatch({
            metadata: meta,
            currentSettings: activeEffectiveParts.settings,
            currentSize: activeEffectiveParts.size,
            pins: state.pins,
        })

        const nowIso = new Date().toISOString()
        await mutateWorkbench(cur => {
            let nextState = cur.state
            let nextRec = cur.scenes[activeSceneId] ?? activeSceneRecord

            if (patch.applySettingsToShared) {
                nextState = { ...nextState, shared: { ...nextState.shared, settings: patch.nextSettings }, updatedAt: nowIso }
            } else {
                nextRec = { ...nextRec, own: { ...nextRec.own, settings: patch.nextSettings }, updatedAt: nowIso }
            }
            if (patch.applySizeToShared) {
                nextState = { ...nextState, shared: { ...nextState.shared, size: patch.nextSize }, updatedAt: nowIso }
            } else {
                nextRec = { ...nextRec, own: { ...nextRec.own, size: patch.nextSize }, updatedAt: nowIso }
            }
            if (patch.nextPromptText !== null) {
                nextRec = {
                    ...nextRec,
                    flow: patch.nextPromptText ? [{ kind: 'tag', text: patch.nextPromptText }] : [],
                    baseUnpacked: true,
                    prompt: patch.nextPromptText,
                    updatedAt: nowIso,
                }
            }
            if (patch.nextUcText !== null) {
                nextRec = {
                    ...nextRec,
                    ucFlow: patch.nextUcText ? [{ kind: 'tag', text: patch.nextUcText }] : [],
                    globalUcUnpacked: true,
                    uc: patch.nextUcText,
                    updatedAt: nowIso,
                }
            }
            return {
                state: nextState,
                scenes: { ...cur.scenes, [activeSceneId]: nextRec },
            }
        })

        toast({
            title: '기록 설정을 편집기에 불러왔어요 (시드 제외)',
            undoLabel: '되돌리기',
            onUndo: () => {
                // Scoped undo: restore only the settings/size/scene modified by load without clobbering seed/count/pins.
                void mutateWorkbench(cur => ({
                    state: {
                        ...cur.state,
                        shared: {
                            ...cur.state.shared,
                            ...(patch.applySettingsToShared ? { settings: undoSnapshot.state.shared.settings } : {}),
                            ...(patch.applySizeToShared ? { size: undoSnapshot.state.shared.size } : {}),
                        },
                        updatedAt: new Date().toISOString(),
                    },
                    scenes: { ...cur.scenes, [activeSceneId]: undoSnapshot.scene },
                }))
            },
        })
    }, [activeSceneRecord, activeSceneId, findImageItemById, shotDetailsMap, state, activeEffectiveParts, mutateWorkbench])

    const applyHistorySeed = useCallback((seed: number) => {
        void mutateWorkbench(cur => ({
            state: { ...cur.state, seed: String(seed), updatedAt: new Date().toISOString() },
        }))
        toast({ title: `시드 ${seed}를 적용했어요` })
    }, [mutateWorkbench])

    const stepHistoryScene = useCallback((delta: -1 | 1) => {
        if (visibleSceneMetas.length === 0) return
        const idx = visibleSceneMetas.findIndex(m => m.id === state.activeSceneId)
        const nextIdx = (Math.max(0, idx) + delta + visibleSceneMetas.length) % visibleSceneMetas.length
        const next = visibleSceneMetas[nextIdx]
        if (next) selectScene(next.id, false)
    }, [visibleSceneMetas, state.activeSceneId, selectScene])

    // ---- Phase 6: Unified 11-item Image Context Menu, Drop Import, & Folder Ops ----
    const buildConvertInputFromImage = useCallback(async (imageId: string): Promise<{
        readonly item: ImageIndexItem
        readonly input: MetadataConvertInput
    } | null> => {
        const item = findImageItemById(imageId)
        if (!item) return null
        const detail = shotDetailsMap[imageId] ?? await getRuntimeImageIndex().getDetail(imageId).catch(() => null)
        let parsed: Record<string, unknown> = {}
        if (detail?.parsedParamsJson) {
            try {
                const candidate = JSON.parse(detail.parsedParamsJson)
                if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>
            } catch {
                // ignore malformed params json
            }
        }
        const input: MetadataConvertInput = {
            prompt: detail?.prompt || (typeof parsed.prompt === 'string' ? parsed.prompt : undefined),
            negativePrompt: detail?.negativePrompt || (typeof parsed.negativePrompt === 'string' ? parsed.negativePrompt : undefined),
            model: (typeof parsed.model === 'string' ? parsed.model : undefined) || item.model || undefined,
            steps: typeof parsed.steps === 'number' ? parsed.steps : undefined,
            cfgScale: typeof parsed.cfgScale === 'number' ? parsed.cfgScale : undefined,
            cfgRescale: typeof parsed.cfgRescale === 'number' ? parsed.cfgRescale : undefined,
            seed: item.seed ?? (typeof parsed.seed === 'number' ? parsed.seed : undefined),
            sampler: typeof parsed.sampler === 'string' ? parsed.sampler : undefined,
            scheduler: typeof parsed.scheduler === 'string'
                ? parsed.scheduler
                : (typeof parsed.noiseSchedule === 'string' ? parsed.noiseSchedule : undefined),
            variety: typeof parsed.variety === 'boolean' ? parsed.variety : undefined,
            qualityToggle: typeof parsed.qualityToggle === 'boolean' ? parsed.qualityToggle : undefined,
            ucPreset: typeof parsed.ucPreset === 'number' ? parsed.ucPreset : undefined,
            transparentBackground: typeof parsed.transparentBackground === 'boolean' ? parsed.transparentBackground : undefined,
            width: item.width || (typeof parsed.width === 'number' ? parsed.width : undefined),
            height: item.height || (typeof parsed.height === 'number' ? parsed.height : undefined),
            useCoords: typeof parsed.useCoords === 'boolean' ? parsed.useCoords : undefined,
            characters: Array.isArray(parsed.characters)
                ? (parsed.characters as MetadataConvertInput['characters'])
                : undefined,
            strength: typeof parsed.strength === 'number' ? parsed.strength : undefined,
            noise: typeof parsed.noise === 'number' ? parsed.noise : undefined,
            sourceImagePath: item.filePath,
            sourceImageName: item.fileName,
        }
        return { item, input }
    }, [findImageItemById, shotDetailsMap])

    const saveMetadataAsScene = useCallback(async (meta: MetadataConvertInput | NAIMetadata, suggestedName: string) => {
        const cleanName = splitFileName(suggestedName).stem.trim() || '가져온 씬'
        const sceneId = createId('scene')
        const presetId = realActivePresetId ?? realScenePresets[0]?.id ?? 'default'
        const naiMeta = meta as NAIMetadata
        const normalizedMeta: MetadataConvertInput = {
            ...(meta as MetadataConvertInput),
            ...(!(meta as MetadataConvertInput).characters && naiMeta.v4_prompt?.caption?.char_captions?.length
                ? {
                    useCoords: Boolean(naiMeta.v4_prompt.use_coords),
                    characters: naiMeta.v4_prompt.caption.char_captions.map((cc, idx) => ({
                        prompt: cc.char_caption,
                        negativePrompt: naiMeta.v4_negative_prompt?.caption?.char_captions?.[idx]?.char_caption ?? '',
                        centers: cc.centers,
                    })),
                }
                : {}),
        }
        const bundle = convertMetadataToWorkbenchScene(normalizedMeta, {
            sceneId,
            presetId,
            name: cleanName,
        })

        // Persist converted characters with their exact bundle IDs so scene.characterIds always resolve.
        if (bundle.characters.length > 0) {
            if (isMock) {
                setMockData(prev => prev ? { ...prev, characters: [...prev.characters, ...bundle.characters] } : prev)
            } else {
                for (const c of bundle.characters) {
                    addCharPreset({
                        id: c.id,
                        name: c.name,
                        prompt: c.prompt,
                        negative: c.uc,
                        folder: c.folder,
                    })
                }
            }
        }

        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    sceneMeta: {
                        ...prev.sceneMeta,
                        [sceneId]: {
                            id: sceneId,
                            name: bundle.name,
                            folderId: activeFolderId,
                            presetId,
                            createdAt: new Date().toISOString(),
                        },
                    },
                    scenes: { ...prev.scenes, [sceneId]: bundle.workbench },
                    state: {
                        ...prev.state,
                        activeSceneId: sceneId,
                        galleryMode: 'scenes',
                        ...(bundle.seed !== null ? { seed: String(bundle.seed) } : {}),
                        updatedAt: new Date().toISOString(),
                    },
                }
            })
        } else {
            const store = useSceneStore.getState()
            const targetPresetId = (store.activePresetId && store.presets.some(p => p.id === store.activePresetId))
                ? store.activePresetId
                : (store.presets[0]?.id ?? store.addPreset('기본 프리셋'))
            const newLegacyId = store.addScene(targetPresetId, bundle.name)
            const realSceneId = typeof newLegacyId === 'string' && newLegacyId ? newLegacyId : sceneId
            store.updateScenePrompt(targetPresetId, realSceneId, bundle.workbench.prompt)
            store.updateSceneSettings(targetPresetId, realSceneId, {
                generationFolderId: activeFolderId,
            })
            const workbenchRec: SceneWorkbenchRecord = {
                ...bundle.workbench,
                sceneId: realSceneId,
                presetId: targetPresetId,
            }
            await mutateWorkbench(cur => ({
                scenes: { ...cur.scenes, [realSceneId]: workbenchRec },
                state: {
                    ...cur.state,
                    activeSceneId: realSceneId,
                    galleryMode: 'scenes',
                    ...(bundle.seed !== null ? { seed: String(bundle.seed) } : {}),
                    updatedAt: new Date().toISOString(),
                },
            }))
        }

        openSheet('scene')
        toast({ title: `'${bundle.name}' 씬으로 저장했어요` })
    }, [realActivePresetId, realScenePresets, isMock, activeFolderId, addCharPreset, mutateWorkbench, openSheet])

    const saveMetadataAsPreset = useCallback(async (meta: MetadataConvertInput | NAIMetadata, suggestedName: string) => {
        const cleanName = splitFileName(suggestedName).stem.trim() || '가져온 프리셋'
        const record = convertMetadataToPromptPreset(meta as MetadataConvertInput, {
            id: createId('preset'),
            name: cleanName,
        })
        await mutateWorkbench(cur => ({
            presets: [...cur.presets, record],
        }))
        toast({ title: `'${record.name}' 프리셋으로 저장했어요` })
    }, [mutateWorkbench])

    const saveMetadataAsCharacter = useCallback(async (meta: MetadataConvertInput | NAIMetadata, suggestedName: string) => {
        const cleanName = splitFileName(suggestedName).stem.trim() || '가져온 캐릭터'
        const chars = convertMetadataToWorkbenchCharacters(meta as MetadataConvertInput, {
            idPrefix: createId('char'),
            namePrefix: cleanName,
        })
        if (chars.length === 0) return
        if (isMock) {
            setMockData(prev => prev ? { ...prev, characters: [...prev.characters, ...chars] } : prev)
        } else {
            for (const c of chars) {
                addCharPreset({
                    name: c.name,
                    prompt: c.prompt,
                    negative: c.uc,
                    folder: c.folder,
                })
            }
        }
        toast({ title: `캐릭터 ${chars.length}명을 저장했어요` })
    }, [isMock, addCharPreset])

    const sendImageToTools = useCallback(async (imageId: string, navigateToTools: () => void) => {
        const item = findImageItemById(imageId)
        if (!item) return
        let payloadUrl: string | null = null
        if (!isMock && item.filePath && !item.filePath.startsWith('memory:')) {
            payloadUrl = await readOriginalImageAsDataUrl(item.filePath, item.thumbUrl ?? null).catch(() => null)
        }
        payloadUrl = payloadUrl ?? resolveImageDisplayUrl(item)
        if (!payloadUrl) {
            toast({ title: '스마트 툴로 보낼 이미지를 읽지 못했어요', variant: 'destructive' })
            return
        }
        useToolsStore.getState().setActiveImage(payloadUrl)
        navigateToTools()
        toast({ title: `'${item.fileName}'을 스마트 툴로 보냈어요` })
    }, [findImageItemById, isMock, resolveImageDisplayUrl])

    const saveImageAsScene = useCallback(async (imageId: string) => {
        const res = await buildConvertInputFromImage(imageId)
        if (!res) return
        await saveMetadataAsScene(res.input, res.item.fileName)
    }, [buildConvertInputFromImage, saveMetadataAsScene])

    const saveImageAsPreset = useCallback(async (imageId: string) => {
        const res = await buildConvertInputFromImage(imageId)
        if (!res) return
        await saveMetadataAsPreset(res.input, res.item.fileName)
    }, [buildConvertInputFromImage, saveMetadataAsPreset])

    const saveImageAsCharacter = useCallback(async (imageId: string) => {
        const res = await buildConvertInputFromImage(imageId)
        if (!res) return
        await saveMetadataAsCharacter(res.input, res.item.fileName)
    }, [buildConvertInputFromImage, saveMetadataAsCharacter])

    const renameImages = useCallback(async (specs: readonly FileRenameSpec[]) => {
        if (specs.length === 0) return
        const index = getRuntimeImageIndex()
        const result = await index.renameFiles(specs)
        if (result.status === 'committed') {
            notifyImageIndexChanged({ sceneId: null, folderId: activeFolderId })
            toast({ title: `${result.affectedCount}개 이미지 이름을 변경했어요` })
        } else {
            toast({
                title: '이름을 변경하지 못했어요',
                description: result.diagnostic ?? result.status,
                variant: 'destructive',
            })
        }
    }, [activeFolderId])

    const moveImages = useCallback(async (imageIds: readonly string[], targetFolderId: string, targetFolderPath: string) => {
        if (imageIds.length === 0) return
        const index = getRuntimeImageIndex()
        const result = await index.moveFiles(imageIds, targetFolderId, targetFolderPath)
        if (result.status === 'committed') {
            setSelectedImageIds(new Set())
            notifyImageIndexChanged({ sceneId: null, folderId: activeFolderId })
            notifyImageIndexChanged({ sceneId: null, folderId: targetFolderId })
            toast({ title: `${result.affectedCount}장 이동했어요` })
        } else {
            toast({
                title: '이미지를 이동하지 못했어요',
                description: result.diagnostic ?? result.status,
                variant: 'destructive',
            })
        }
    }, [activeFolderId])

    const trashImages = useCallback(async (imageIds: readonly string[]) => {
        if (imageIds.length === 0) return
        const index = getRuntimeImageIndex()
        const result = await index.trashFiles(imageIds)
        if (result.status === 'committed') {
            setSelectedImageIds(prev => {
                const next = new Set(prev)
                for (const id of imageIds) next.delete(id)
                return next
            })
            notifyImageIndexChanged({ sceneId: null, folderId: activeFolderId })
            toast({
                title: `${result.affectedCount}장을 휴지통으로 보냈어요`,
                undoLabel: '되돌리기',
                onUndo: () => {
                    const fallbackDir = activeFolderId === DEFAULT_GENERATION_FOLDER_ID ? null : activeFolderPath
                    void index.restoreTrashedFiles(imageIds, fallbackDir).then(() => {
                        notifyImageIndexChanged({ sceneId: null, folderId: activeFolderId })
                        toast({ title: '휴지통에서 복원했어요' })
                    }).catch(() => undefined)
                },
            })
        } else {
            toast({
                title: '휴지통으로 보내지 못했어요',
                description: result.diagnostic ?? result.status,
                variant: 'destructive',
            })
        }
    }, [activeFolderId, activeFolderPath])

    const openImageFolder = useCallback(async (imageId: string) => {
        const item = findImageItemById(imageId)
        if (!item) return
        const opened = await revealImageFileInExplorer(item.filePath)
        if (!opened) {
            toast({ title: '폴더를 열 수 없는 환경이에요', variant: 'destructive' })
        }
    }, [findImageItemById])

    const renameRegisteredFolder = useCallback(async (folderId: string, newName: string) => {
        const clean = newName.trim()
        if (!clean) return
        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    folders: {
                        ...prev.folders,
                        folders: prev.folders.folders.map(f => (
                            f.id === folderId ? { ...f, displayName: clean } : f
                        )),
                    },
                }
            })
            toast({ title: `폴더 이름을 '${clean}'으로 바꿨어요` })
            return
        }
        try {
            await useSettingsStore.getState().updateGenerationFolder(folderId, { name: clean })
            const updatedDoc = useSettingsStore.getState().generationFolderDocument
            if (updatedDoc) setRealFolderDoc(updatedDoc)
            toast({ title: `폴더 이름을 '${clean}'으로 바꿨어요` })
        } catch (err) {
            toast({
                title: '폴더 이름을 바꾸지 못했어요',
                description: err instanceof Error ? err.message : String(err),
                variant: 'destructive',
            })
        }
    }, [isMock])

    const moveRegisteredFolder = useCallback(async (folderId: string, newParentId: string | null) => {
        if (folderId === DEFAULT_GENERATION_FOLDER_ID || folderId === newParentId) return
        // Reject descendant cycle: walk parentId chain from newParentId upward.
        if (newParentId !== null) {
            const parentById = new Map(folderList.map(f => [f.id, f.parentId]))
            let cursor: string | null | undefined = newParentId
            const visited = new Set<string>()
            while (cursor) {
                if (cursor === folderId || visited.has(cursor)) {
                    toast({ title: '하위 폴더 안으로는 이동할 수 없어요', variant: 'destructive' })
                    return
                }
                visited.add(cursor)
                cursor = parentById.get(cursor)
            }
        }
        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    folders: {
                        ...prev.folders,
                        folders: prev.folders.folders.map(f => (
                            f.id === folderId ? { ...f, parentId: newParentId } : f
                        )),
                    },
                }
            })
            toast({ title: '폴더 위치를 이동했어요' })
            return
        }
        try {
            await useSettingsStore.getState().moveGenerationFolders([folderId], newParentId)
            const updatedDoc = useSettingsStore.getState().generationFolderDocument
            if (updatedDoc) setRealFolderDoc(updatedDoc)
            toast({ title: '폴더 위치를 이동했어요' })
        } catch (err) {
            toast({
                title: '폴더를 이동하지 못했어요',
                description: err instanceof Error ? err.message : String(err),
                variant: 'destructive',
            })
        }
    }, [isMock])

    const importFilesToFolder = useCallback(async (options: {
        readonly files: readonly File[]
        readonly targetFolderId: string
        readonly targetFolderPath: string
        readonly targetFormat: ImportTargetFormat
        readonly preserveMetadata: boolean
    }) => {
        const result = await importImagesToFolder({
            ...options,
            imageIndex: getRuntimeImageIndex(),
            isMock,
        })
        if (result.importedCount > 0) {
            toast({
                title: `${result.importedCount}장을 폴더로 가져왔어요`,
                description: result.failedCount > 0 ? `${result.failedCount}장은 건너뛰었어요.` : undefined,
            })
        } else if (result.errors.length > 0) {
            toast({
                title: '이미지를 가져오지 못했어요',
                description: result.errors[0],
                variant: 'destructive',
            })
        }
    }, [isMock])

    const openImageInHistoryFromGallery = useCallback((imageId: string) => {
        const picked = findImageItemById(imageId)
        setPinnedHistoryItem(picked)
        setHistoryScope('queue')
        setActiveHistoryShotId(imageId)
        openHistory()
    }, [findImageItemById, openHistory])

    const ensureImageDetailLoaded = useCallback((imageId: string) => {
        if (imageId in shotDetailsMap) return
        void getRuntimeImageIndex().getDetail(imageId).then(detail => {
            setShotDetailsMap(prev => ({ ...prev, [imageId]: detail }))
        }).catch(() => undefined)
    }, [shotDetailsMap])

    const galleryImages: readonly GalleryImageCardItem[] = useMemo(() => {
        return (imagesPageResult?.items ?? []).map(item => {
            const detail = shotDetailsMap[item.id] ?? null
            const thumbUrl = item.thumbUrl
                ?? (item.thumbPath && (isDesktopRuntime || isMobileRuntime) ? toNativeAssetUrl(item.thumbPath) : null)
            const fullUrl = resolveImageDisplayUrl(item)
            const hasMetadata = Boolean(
                detail?.prompt
                || detail?.negativePrompt
                || detail?.parsedParamsJson
                || item.model
                || item.seed !== null
                || item.metaStatus === 'parsed',
            )
            return {
                id: item.id,
                folderId: item.folderId,
                fileName: item.fileName,
                filePath: item.filePath,
                fileSize: item.fileSize,
                width: item.width,
                height: item.height,
                format: item.format,
                seed: item.seed,
                model: item.model,
                createdAt: item.createdAt,
                mtimeMs: item.mtimeMs,
                thumbUrl,
                fullUrl,
                hasMetadata,
            }
        })
    }, [imagesPageResult, shotDetailsMap, resolveImageDisplayUrl])

    const moveFolderOptions: readonly MoveFolderOption[] = useMemo(() => (
        folderList.map(f => ({
            folderId: f.id,
            name: f.displayName,
            diskPath: folderPathById.get(f.id) ?? defaultOutputRoot,
            count: folderImageCounts[f.id] ?? 0,
        }))
    ), [folderList, folderPathById, defaultOutputRoot, folderImageCounts])

    // ---- View projections for Gallery / Board / EditSheet ----
    const presetById = useMemo(() => buildPresetLookup(presets), [presets])
    const charById = useMemo(() => new Map(characters.map(c => [c.id, c])), [characters])
    const folderNameById = useMemo(() => new Map(folderList.map(f => [f.id, f.displayName])), [folderList])

    const galleryScenes: readonly GallerySceneCardItem[] = useMemo(() => {
        return visibleSceneMetas.map(meta => {
            const rec = scenes[meta.id]
            const shots = sceneShotsMap[meta.id] ?? []
            const live = livePreviews.find(p => p.sceneId === meta.id) ?? null
            const presetNames = (rec?.flow ?? [])
                .filter((e): e is { readonly kind: 'preset'; readonly presetId: string } => e.kind === 'preset')
                .map(e => presetById[e.presetId]?.name)
                .filter((n): n is string => Boolean(n))
            const charNames = (rec?.characterIds ?? [])
                .map(id => charById.get(id)?.name)
                .filter((n): n is string => Boolean(n))
            const effective = rec ? resolveEffectiveSceneParts(state, rec) : createDefaultWorkbenchParts()
            const unfinishedForScene = productionSnap.unfinishedBySceneId.get(meta.id) ?? []
            const queuedCount = unfinishedForScene.reduce(
                (sum, job) => sum + getJobRemainingCount(job, productionSnap.plan.rules, productionSnap.plan.baselineExistingByPair),
                0,
            )
            const sameJob = productionSnap.jobsByPairKey.get(makePairKey(meta.id, null))
            const sameCount = sameJob && sameJob.state !== 'done' ? sameJob.count : 0
            const freshCount = Math.max(
                productionSnap.plan.freshBySceneId[meta.id] ?? 0,
                unseenBySceneId[meta.id] ?? 0,
            )
            const coverShot = shots[0]
            const rawWidth = coverShot?.width && coverShot.width > 0 ? coverShot.width : effective.size.width
            const rawHeight = coverShot?.height && coverShot.height > 0 ? coverShot.height : effective.size.height
            const aspectRatio = rawWidth > 0 && rawHeight > 0 ? rawWidth / rawHeight : (832 / 1216)
            return {
                id: meta.id,
                name: meta.name,
                folderName: folderNameById.get(meta.folderId) ?? '기본 출력',
                coverUrl: resolveSceneCoverUrl(coverShot, thumbFailedIds, resolveImageDisplayUrl),
                aspectRatio,
                livePreviewUrl: live?.preview ?? null,
                isGenerating: Boolean(live) || generatingSceneIds.has(meta.id),
                shotCount: sceneShotTotals[meta.id] ?? shots.length,
                queuedCount,
                sameCount,
                freshCount,
                linkLabels: [...presetNames, ...charNames],
                paramsSummary: `${effective.size.width}×${effective.size.height} · ${effective.settings.steps}스텝`,
            }
        })
    }, [
        visibleSceneMetas,
        scenes,
        sceneShotsMap,
        sceneShotTotals,
        livePreviews,
        presetById,
        charById,
        state,
        folderNameById,
        generatingSceneIds,
        productionSnap.unfinishedBySceneId,
        productionSnap.jobsByPairKey,
        productionSnap.plan.rules,
        productionSnap.plan.baselineExistingByPair,
        productionSnap.plan.freshBySceneId,
        unseenBySceneId,
        thumbFailedIds,
        resolveImageDisplayUrl,
    ])

    const productionScenes: readonly ProductionSceneEntry[] = useMemo(() => {
        const groupedOrder: string[] = []
        const byFolder = new Map<string, ProductionSceneEntry[]>()
        for (const meta of sceneMetaList) {
            const folderPath = folderPathById.get(meta.folderId) ?? defaultOutputRoot
            const folderName = folderNameById.get(meta.folderId) ?? '기본 출력'
            const rec = scenes[meta.id]
            const hasPresets = Boolean(rec?.flow.some(e => e.kind === 'preset' && Boolean(presetById[e.presetId])))
            const entry: ProductionSceneEntry = {
                id: meta.id,
                name: meta.name,
                folderName,
                folderPath,
                hasPresets,
            }
            const bucket = byFolder.get(folderPath)
            if (bucket) {
                bucket.push(entry)
            } else {
                groupedOrder.push(folderPath)
                byFolder.set(folderPath, [entry])
            }
        }
        return groupedOrder.flatMap(path => byFolder.get(path) ?? [])
    }, [sceneMetaList, folderPathById, defaultOutputRoot, folderNameById, scenes, presetById])

    const boardScenes: readonly BoardSceneEntry[] = useMemo(() => {
        return visibleSceneMetas.map(meta => {
            const rec = scenes[meta.id]
            return {
                id: meta.id,
                name: meta.name,
                linkedPresetIds: (rec?.flow ?? [])
                    .filter((e): e is { readonly kind: 'preset'; readonly presetId: string } => e.kind === 'preset')
                    .map(e => e.presetId),
                linkedCharacterIds: rec?.characterIds ?? [],
            }
        })
    }, [visibleSceneMetas, scenes])

    const recentSheetThumbs: readonly SheetHistoryThumb[] = useMemo(
        // Sixteen items at most, so falling back to the original right away is cheap and avoids a blank strip.
        () => activeSceneShots.slice(0, 16).map(s => ({ id: s.id, url: s.thumbUrl ?? resolveImageDisplayUrl(s), seed: s.seed })),
        [activeSceneShots, resolveImageDisplayUrl],
    )

    const activeLivePreview = useMemo(
        () => (activeSceneId ? (livePreviews.find(p => p.sceneId === activeSceneId) ?? null) : null),
        [activeSceneId, livePreviews],
    )

    const usedInPreset = useCallback((presetId: string) => {
        const res = queryUsedIn({ scenes, characters }, 'preset', presetId)
        return { sceneCount: res.sceneIds.length, charCount: res.characterIds.length }
    }, [scenes, characters])

    const activeModelEntry = useMemo(() => {
        const modelId = state.pins.includes('settings')
            ? state.shared.settings.model
            : (activeSceneRecord?.own.settings.model ?? state.shared.settings.model)
        return getNaiModelCapabilityEntry(modelId) ?? NAI_MODEL_CAPABILITY_TABLE[0]
    }, [state.pins, state.shared.settings.model, activeSceneRecord?.own.settings.model])

    return {
        isMock,
        state,
        presets,
        characters,
        activeModelCaps: activeModelEntry.capabilities,
        activeModelName: activeModelEntry.name,
        folderRows,
        activeFolderPath,
        activeFolderName: activeFolder?.displayName ?? '기본 출력',
        activeFolderBreadcrumb: activeFolder?.parentId ? (folderNameById.get(activeFolder.parentId) ?? '') : '',
        folderSearch,
        setFolderSearch,
        rootMode,
        setRootMode,
        galleryScenes,
        boardScenes,
        activeSceneId,
        activeSceneMeta,
        activeSceneRecord,
        activeCost,
        opusUsagePercent: isMock ? 100 : opusUsagePercent,
        activeLivePreview,
        isActiveSceneGenerating: Boolean(activeSceneId && (activeLivePreview || generatingSceneIds.has(activeSceneId))),
        recentSheetThumbs,
        activeSceneShotTotal: activeSceneId
            ? (sceneShotTotals[activeSceneId] ?? activeSceneShots.length)
            : activeSceneShots.length,
        historyShotViews,
        activeHistoryShotId,
        setActiveHistoryShotId,
        sheetOpen,
        sheetKind,
        openSheet,
        closeSheet,
        historyOpen,
        openHistory,
        closeHistory,
        setSplitSize,
        boardOpen,
        setBoardOpen,
        activeStep,
        setActiveStep,
        primaryPromptRef,
        onCompositionChange: (composing: boolean, el: HTMLTextAreaElement | null) => {
            imeComposingRef.current = { composing, el }
        },
        pendingConsent,
        encodingRefIds,
        confirmPendingConsent: async () => {
            if (consentConfirmingRef.current) return
            const current = pendingConsent
            if (!current) return
            consentConfirmingRef.current = true
            setPendingConsent(null)
            try {
                await current.onConfirm()
            } catch (error) {
                toast({
                    title: '요청을 완료하지 못했어요',
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
            } finally {
                consentConfirmingRef.current = false
            }
        },
        cancelPendingConsent: () => setPendingConsent(null),
        // Actions
        selectFolder,
        toggleFolderCollapsed,
        addFolderViaPicker,
        stepFolder,
        selectScene,
        openSceneById,
        activeCharacterId,
        sheetFromProduction,
        openCharacterSheet,
        createNewScene,
        renameScene,
        activeDestination,
        patchActiveOutput,
        singleImageFolderId,
        setSingleImageFolder,
        setGalleryView: (view: GalleryViewMode) => void mutateWorkbench(cur => ({ state: { ...cur.state, view } })),
        setGalleryMode: (galleryMode: GalleryContentMode) => void mutateWorkbench(cur => ({ state: { ...cur.state, galleryMode } })),
        setGalleryCols: (galleryCols: GalleryGridCols) => void mutateWorkbench(cur => ({ state: { ...cur.state, galleryCols } })),
        setCount: (count: number) => void mutateWorkbench(cur => ({ state: { ...cur.state, count } })),
        setSeed: (seed: string) => void mutateWorkbench(cur => ({ state: { ...cur.state, seed } })),
        togglePinPart,
        patchSettings,
        patchSize,
        patchRefs,
        setFlowSlot,
        moveFlowItem,
        dropFlowItem,
        restoreGlobal,
        restorePresetUc,
        setUcPreset,
        toggleFlowBreak,
        linkPreset,
        unlinkPreset,
        togglePresetLink,
        forkPreset,
        overwritePreset,
        unpackPreset,
        saveGlobal,
        unpackGlobal,
        unpackUcPreset,
        saveSceneAsPreset,
        toggleSceneCharacter,
        updateCharacterPromptUc,
        createInlineCharacter,
        setCharacterPosition,
        attachRefFiles,
        attachRefFromHistory,
        updateRefItem,
        removeRefItem,
        encodeVibeRef,
        requestGenerate,
        loadHistorySettingsToEditor,
        applyHistorySeed,
        stepHistoryScene,
        usedInPreset,
        // Phase 6 exports
        activeFolderId,
        activeFolderWatchStatus,
        rescanActiveFolder,
        resolveFolderImageScope,
        galleryImages,
        imagesTotalCount: imagesPageResult?.totalCount ?? 0,
        imagesPage: imagesPageResult?.page ?? imagesPageNum,
        imagesTotalPages: imagesPageResult?.totalPages ?? 1,
        imagesLoading,
        imageSort,
        setImageSort,
        imageSearch,
        setImageSearch,
        setImagesPageNum,
        selectedImageIds,
        setSelectedImageIds,
        focusedImageId,
        setFocusedImageId,
        historyScope,
        setHistoryScope,
        moveFolderOptions,
        canOpenFolder: isDesktopRuntime && !isMock,
        findImageItemById,
        resolveImageDisplayUrl,
        shotDetailsMap,
        sendImageToTools,
        saveImageAsScene,
        saveImageAsPreset,
        saveImageAsCharacter,
        saveMetadataAsScene,
        saveMetadataAsPreset,
        saveMetadataAsCharacter,
        renameImages,
        moveImages,
        trashImages,
        openImageFolder,
        renameRegisteredFolder,
        moveRegisteredFolder,
        importFilesToFolder,
        openImageInHistoryFromGallery,
        ensureImageDetailLoaded,
        // Phase 8 exports
        scenes,
        productionOpen,
        openProduction,
        closeProduction,
        productionScenes,
        productionScheduler,
        productionSnap,
        pendingHistoryRequest,
        consumePendingHistoryRequest,
        queueHistoryIsProductionRun,
        toggleHistoryShotExcluded,
        markSceneFreshSeen,
    }
}
