/**
 * Runtime singleton bridge for Phase 8 `ProductionScheduler` (real mode & mock mode).
 *
 * Connects the module-owned scheduler to live Zustand stores (or `mock-workbench-store`),
 * `ImageIndexPort` (baseline counting & ingest observation), and `DurableQueueCoordinator`
 * (real single-slot enqueue, spooled resume, crash recovery).
 *
 * Dependencies: domain/*, application/*, services/*, stores/* (NO components/pages imports).
 */

import type { WorkbenchBackendMode } from '@/application/workbench/ports'
import { generationFolderDiskPaths } from '@/application/workbench/workbench-commands'
import { DEFAULT_GENERATION_FOLDER_ID, type GenerationFolderV2 } from '@/domain/generation-folders'
import { SINGLE_IMAGE_SCENE_ID } from '@/domain/image-output/output-naming'
import type { ImageIndexItem } from '@/domain/image-index/types'
import type { GenerationJob } from '@/domain/queue/types'
import { characterPresetToWorkbench } from '@/domain/workbench/character-adapter'
import { normalizeDiskPath } from '@/domain/workbench/folder-tree'
import { createDefaultWorkbenchState, type WorkbenchCharacterRecord } from '@/domain/workbench/types'
import type { ProductionErrorKind } from '@/domain/production/types'
import { resolveGuidanceForProductionError } from '@/domain/diagnostics/error-guidance'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { getRuntimeQueueRepository } from '@/services/queue/indexeddb-queue-repository'
import { getRuntimeDurableQueueCoordinator } from '@/services/queue/runtime'
import { subscribeImageIndexChanges } from '@/services/workbench/image-index-events'
import { getMockWorkbenchSnapshot, subscribeMockWorkbench } from '@/services/workbench/mock-workbench-store'
import {
    buildWorkbenchGenerationPlan,
    enqueueRealWorkbenchGeneration,
    runMockWorkbenchGeneration,
} from '@/services/workbench/workbench-scene-generation'
import { selectActiveCredentialsAreOpus, selectV5OpusAllowanceAvailable, useAuthStore } from '@/stores/auth-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { useSceneStore } from '@/stores/scene-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import {
    IndexedDbProductionPlanStorage,
    MemoryProductionPlanStorage,
} from './production-plan-repository'
import {
    ProductionScheduler,
    type ProductionBaselineCounterPort,
    type ProductionBaselineQueryItem,
    type ProductionLiveContext,
    type ProductionLiveContextPort,
    type ProductionQueueJobInspection,
    type ProductionSceneMetaEntry,
    type ProductionSlotDispatchOutcome,
    type ProductionSlotDispatchRequest,
    type ProductionSlotExecutorMeta,
    type ProductionSlotExecutorPort,
} from './production-scheduler'

function resolveItemThumbUrl(item: ImageIndexItem): string | null {
    if (item.thumbUrl) return item.thumbUrl
    if (item.thumbPath && (isDesktopRuntime || isMobileRuntime)) return toNativeAssetUrl(item.thumbPath)
    if (item.filePath && (isDesktopRuntime || isMobileRuntime)) return toNativeAssetUrl(item.filePath)
    return null
}

function createImageIndexBaselineCounter(): ProductionBaselineCounterPort {
    return {
        async countExistingForPairs(
            items: readonly ProductionBaselineQueryItem[],
            excludeRunId: string,
            clearedPairKeys?: readonly string[],
        ): Promise<Readonly<Record<string, number>>> {
            if (items.length === 0) return {}
            const index = getRuntimeImageIndex()
            const clearedSet = new Set(clearedPairKeys ?? [])
            const counts: Record<string, number> = {}

            // Group by (folderId, sceneId) so 260 pairs across 13 scenes issue at most 13 indexed queries!
            const byFolderScene = new Map<string, ProductionBaselineQueryItem[]>()
            for (const item of items) {
                const key = `${item.folderId ?? ''}::${item.sceneId}`
                const group = byFolderScene.get(key)
                if (group) group.push(item)
                else byFolderScene.set(key, [item])
            }

            for (const group of byFolderScene.values()) {
                const sample = group[0]
                const allRows: ImageIndexItem[] = []
                let page = 1
                let totalPages = 1
                // Paginate all existing rows (bounded safely at 200 pages = 40,000 images per scene).
                while (page <= totalPages && page <= 200) {
                    const res = await index.queryPage({
                        folderId: sample.folderId && sample.folderId !== DEFAULT_GENERATION_FOLDER_ID ? sample.folderId : null,
                        sceneId: sample.sceneId,
                        excludeHidden: true,
                        sortBy: 'created_desc',
                        page,
                        pageSize: 200,
                    })
                    allRows.push(...res.items)
                    totalPages = res.totalPages
                    page += 1
                }

                for (const item of group) {
                    const normTargets = [item.targetDirectory, item.legacyDirectory]
                        .map(directory => normalizeDiskPath(directory).toLowerCase())
                    const allowCurrentRunCleared = clearedSet.has(item.pairKey)
                    let matched = 0
                    for (const row of allRows) {
                        if (row.state !== 'active' || row.excluded) continue
                        if (row.productionRunId === excludeRunId && !allowCurrentRunCleared) continue
                        const pairMatches = item.characterId === null
                            ? (row.productionJobKey === null || row.productionJobKey === item.pairKey)
                            : row.productionJobKey === item.pairKey
                        if (!pairMatches) continue
                        const rowNorm = normalizeDiskPath(row.filePath).toLowerCase()
                        const slash = rowNorm.lastIndexOf('/')
                        const rowDir = slash >= 0 ? rowNorm.slice(0, slash) : ''
                        if (!normTargets[0] || !rowDir || normTargets.includes(rowDir)) {
                            matched += 1
                        }
                    }
                    counts[item.pairKey] = matched
                }
            }
            return counts
        },
    }
}

function readRealLiveContext(): ProductionLiveContext {
    const wb = useWorkbenchDataStore.getState()
    const sceneStore = useSceneStore.getState()
    const charStore = useCharacterPromptStore.getState()
    const settings = useSettingsStore.getState()
    const auth = useAuthStore.getState()
    const shell = useWorkbenchShellStore.getState()

    const defaultOutputRoot = settings.sceneSavePath?.trim() || settings.savePath?.trim() || 'NAI_Blue_Output'
    const folderDoc = settings.generationFolderDocument
    const folders: readonly GenerationFolderV2[] = folderDoc?.folders.length
        ? folderDoc.folders
        : settings.generationFolders.length > 0
            ? settings.generationFolders.map(f => ({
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
            : [{
                id: DEFAULT_GENERATION_FOLDER_ID,
                displayName: '기본 출력',
                pathSegment: '',
                parentId: null,
                rootDirectory: defaultOutputRoot,
                useAbsolutePath: /^[A-Za-z]:[/\\]|^\//.test(defaultOutputRoot),
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' as const },
                r2BucketPolicy: { mode: 'inherit' as const },
                r2PrefixPolicy: { mode: 'inherit' as const },
            }]

    const sceneMeta: ProductionSceneMetaEntry[] = []
    const seenIds = new Set<string>()
    for (const preset of sceneStore.presets) {
        for (const sc of preset.scenes) {
            if (seenIds.has(sc.id)) continue
            seenIds.add(sc.id)
            sceneMeta.push({
                id: sc.id,
                name: sc.name,
                folderId: sc.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
                presetId: preset.id,
            })
        }
    }
    for (const [id, rec] of Object.entries(wb.scenes)) {
        if (seenIds.has(id) || id === SINGLE_IMAGE_SCENE_ID) continue
        seenIds.add(id)
        sceneMeta.push({
            id,
            name: id,
            folderId: DEFAULT_GENERATION_FOLDER_ID,
            presetId: rec.presetId,
        })
    }

    const characters: readonly WorkbenchCharacterRecord[] = charStore.presets.map(p => characterPresetToWorkbench(p))

    return {
        state: wb.state,
        scenes: wb.scenes,
        sceneMeta,
        presets: wb.presets,
        characters,
        folders,
        defaultOutputRoot,
        activeCredentialsAreOpus: selectActiveCredentialsAreOpus(auth),
        v5OpusAllowanceAvailable: selectV5OpusAllowanceAvailable(auth),
        isHistoryOpenForScene: (sceneId: string) => shell.historyOpen && wb.state.activeSceneId === sceneId,
    }
}

function readMockLiveContext(): ProductionLiveContext {
    const snap = getMockWorkbenchSnapshot()
    const shell = useWorkbenchShellStore.getState()
    if (!snap) {
        return {
            state: createDefaultWorkbenchState(),
            scenes: {},
            sceneMeta: [],
            presets: [],
            characters: [],
            folders: [],
            defaultOutputRoot: 'E:/NAI_Blue_Mock',
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
        }
    }
    return {
        state: snap.state,
        scenes: snap.scenes,
        sceneMeta: Object.values(snap.sceneMeta).map(m => ({
            id: m.id,
            name: m.name,
            folderId: m.folderId,
            presetId: m.presetId,
        })),
        presets: snap.presets,
        characters: snap.characters,
        folders: snap.folders.folders,
        defaultOutputRoot: snap.defaultOutputRoot,
        activeCredentialsAreOpus: true,
        v5OpusAllowanceAvailable: true,
        isHistoryOpenForScene: (sceneId: string) => shell.historyOpen && snap.state.activeSceneId === sceneId,
    }
}

function isProductionRelatedOperation(operation: string): boolean {
    const op = operation.toLowerCase()
    return op.startsWith('nai.generate')
        || op.startsWith('queue.')
        || op.startsWith('output.')
        || op.startsWith('scene.')
}

function findRecentDiagnosticProjection(errorKind: ProductionErrorKind): {
    readonly diagnosticEventId: string | null
    readonly diagnosticCode: string | null
    readonly httpStatus: number | null
    readonly correlationId: string | null
} {
    const events = useDiagnosticsStore.getState().events
    const cutoffMs = Date.now() - 120_000
    const recent = events.find(event => {
        const ts = Date.parse(event.occurredAt)
        if (!Number.isFinite(ts) || ts < cutoffMs) return false
        if (!isProductionRelatedOperation(event.operation)) return false
        if (errorKind === 'authentication') return event.category === 'auth'
        if (errorKind === 'insufficient-anlas') return event.category === 'insufficient_anlas'
        if (errorKind === 'concurrent-generation') return event.category === 'concurrent_generation'
        if (errorKind === 'rate-limited') return event.category === 'rate_limit'
        if (errorKind === 'local-io') return event.category === 'local_io'
        if (errorKind === 'compatibility') return event.category === 'invalid_request'
        if (errorKind === 'timeout') return event.category === 'timeout' || event.category === 'stalled'
        if (errorKind === 'network') return event.category === 'network'
        if (errorKind === 'decode') return event.category === 'response_decode'
        if (errorKind === 'transient') return event.category === 'novelai_api' || event.category === 'network'
        return false
    })
    return {
        diagnosticEventId: recent?.eventId ?? null,
        diagnosticCode: recent?.code ?? null,
        httpStatus: recent?.httpStatus ?? null,
        correlationId: recent?.correlationId ?? null,
    }
}

function mapQueueJobFailure(
    job: GenerationJob,
    billingConfirmed: boolean,
): { readonly errorKind: ProductionErrorKind; readonly message: string; readonly billingConfirmed: boolean } {
    if (job.blockReason === 'provider-result-lost') {
        return { errorKind: 'provider-result-lost', message: '생성 결과 스풀이 유실되었어요 (과금 확정)', billingConfirmed: true }
    }
    if (job.blockReason === 'provider-outcome-unknown') {
        return { errorKind: 'provider-outcome-unknown', message: '서버 응답 결과를 확인할 수 없어 중단되었어요', billingConfirmed }
    }
    if (job.blockReason === 'missing-resource' || job.blockReason === 'digest-mismatch' || job.blockReason === 'non-resumable-resource') {
        return { errorKind: 'missing-reference', message: '레퍼런스 자산을 복원하지 못했어요', billingConfirmed }
    }
    return {
        errorKind: 'fatal',
        message: job.state === 'cancelled' ? '작업이 취소되었어요' : '생성에 실패했어요',
        billingConfirmed,
    }
}

async function lookupLatestImageForProductionJob(
    runId: string,
    jobKey: string,
    sourceJobId: string,
): Promise<ImageIndexItem | null> {
    try {
        const res = await getRuntimeImageIndex().queryPage({
            productionRunId: runId,
            productionJobKey: jobKey,
            sortBy: 'created_desc',
            page: 1,
            pageSize: 10,
        })
        return res.items.find(item => item.sourceJobId === sourceJobId) ?? null
    } catch {
        return null
    }
}

async function waitForIndexedProductionImage(
    runId: string,
    jobKey: string,
    sourceJobId: string,
): Promise<ImageIndexItem | null> {
    // `commitDurable` marks the queue job `succeeded` right before `afterSave` finishes
    // SQLite indexing + thumbnail generation; poll strictly by `sourceJobId` so multi-shot
    // pairs never bind an earlier shot's imageId/thumbnail to a newer slot.
    for (let attempt = 0; attempt < 15; attempt++) {
        const found = await lookupLatestImageForProductionJob(runId, jobKey, sourceJobId)
        if (found) return found
        await new Promise(resolve => setTimeout(resolve, 120))
    }
    return null
}

const MAX_DURABLE_WAIT_MS = 10 * 60 * 1_000

function createRealSlotExecutor(): ProductionSlotExecutorPort {
    const awaitDurableJob = async (
        queueJobId: string,
        queueBatchId: string,
        meta?: ProductionSlotExecutorMeta,
    ): Promise<ProductionSlotDispatchOutcome> => {
        const repo = getRuntimeQueueRepository()
        let capturedImageId: string | null = null
        const unsubIndex = subscribeImageIndexChanges(ev => {
            if (ev.imageId && meta && ev.productionRunId === meta.runId && ev.productionJobKey === meta.jobKey) {
                capturedImageId = ev.imageId
            }
        })
        const deadlineMs = Date.now() + MAX_DURABLE_WAIT_MS

        try {
            while (Date.now() < deadlineMs) {
                const [job, batch] = await Promise.all([
                    repo.getJob(queueJobId),
                    repo.getBatch(queueBatchId),
                ])
                if (!job) {
                    return {
                        kind: 'failed',
                        errorKind: 'fatal',
                        message: '대기열에서 작업을 찾을 수 없어요',
                        billingConfirmed: false,
                    }
                }
                const attempts = await repo.listAttempts(queueJobId)
                const latestAttempt = attempts[attempts.length - 1]
                const evidence = latestAttempt?.providerEvidence
                const billingConfirmed = evidence?.billingRisk === 'confirmed'
                const spooled = evidence?.dispatchState === 'result-spooled'

                if (job.state === 'succeeded') {
                    const indexed = meta
                        ? await waitForIndexedProductionImage(meta.runId, meta.jobKey, queueJobId)
                        : null
                    return {
                        kind: 'succeeded',
                        imageId: indexed?.id ?? capturedImageId,
                        thumbUrl: indexed ? resolveItemThumbUrl(indexed) : null,
                        createdAt: indexed?.createdAt ?? Date.now(),
                        spentAnlas: meta?.estimatedAnlas ?? 0,
                    }
                }

                // Handle EVERY paused batch state so polling can never hang infinitely.
                if (batch?.state === 'paused') {
                    if (spooled) {
                        return {
                            kind: 'spooled-paused',
                            message: '저장 오류로 일시정지되었어요 (이미 생성된 결과 보관 중)',
                        }
                    }
                    const reason = batch.pauseReason
                    const resolvedPausedKind: ProductionErrorKind = reason === 'authentication'
                        ? 'authentication'
                        : reason === 'insufficient-anlas'
                            ? 'insufficient-anlas'
                            : reason === 'concurrent-generation'
                                ? 'concurrent-generation'
                                : reason === 'local-io'
                                    ? 'local-io'
                                    : reason === 'compatibility'
                                        ? 'compatibility'
                                        : 'fatal'
                    const diag = findRecentDiagnosticProjection(resolvedPausedKind)
                    const guidance = resolveGuidanceForProductionError(resolvedPausedKind, diag.diagnosticCode)
                    return {
                        kind: 'failed',
                        errorKind: resolvedPausedKind,
                        message: guidance.title,
                        billingConfirmed,
                        ...diag,
                    }
                }

                if (job.state === 'blocked') {
                    const mapped = mapQueueJobFailure(job, billingConfirmed)
                    const diag = findRecentDiagnosticProjection(mapped.errorKind)
                    return { kind: 'failed', ...mapped, ...diag }
                }

                if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'skipped') {
                    const failKind = latestAttempt?.failureKind ?? null
                    const mapped = mapQueueJobFailure(job, billingConfirmed)
                    const resolvedKind: ProductionErrorKind = failKind === 'authentication'
                        ? 'authentication'
                        : failKind === 'insufficient-anlas'
                            ? 'insufficient-anlas'
                            : failKind === 'rate-limited'
                                ? 'rate-limited'
                                : failKind === 'concurrent-generation'
                                    ? 'concurrent-generation'
                                    : failKind === 'timeout'
                                        ? 'timeout'
                                        : failKind === 'decode'
                                            ? 'decode'
                                            : failKind === 'local-io'
                                                ? 'local-io'
                                                : failKind === 'compatibility'
                                                    ? 'compatibility'
                                                    : failKind === 'transient'
                                                        ? 'transient'
                                                        : mapped.errorKind
                    const diag = findRecentDiagnosticProjection(resolvedKind)
                    const guidance = resolveGuidanceForProductionError(resolvedKind, diag.diagnosticCode)
                    return {
                        kind: 'failed',
                        errorKind: resolvedKind,
                        message: failKind ? guidance.title : mapped.message,
                        billingConfirmed,
                        ...diag,
                    }
                }

                await new Promise(resolve => setTimeout(resolve, 150))
            }

            return {
                kind: 'failed',
                errorKind: 'timeout',
                message: '대기열 응답 대기 시간을 초과했어요',
                billingConfirmed: false,
            }
        } finally {
            unsubIndex()
        }
    }

    return {
        async dispatchSlot(req: ProductionSlotDispatchRequest): Promise<ProductionSlotDispatchOutcome> {
            const ctx = req.liveContext
            const scene = ctx.scenes[req.job.sceneId]
            if (!scene) {
                return { kind: 'failed', errorKind: 'missing-scene', message: '씬을 찾을 수 없어요', billingConfirmed: false }
            }
            const meta = ctx.sceneMeta.find(m => m.id === req.job.sceneId)
            const swapChar = req.job.characterId
                ? (ctx.characters.find(c => c.id === req.job.characterId) ?? null)
                : null

            const rawSeed = ctx.state.seed.trim()
            const parsedBaseSeed = rawSeed ? Number.parseInt(rawSeed, 10) : Number.NaN
            const seedOverride = Number.isFinite(parsedBaseSeed) && parsedBaseSeed >= 0
                ? ((parsedBaseSeed + req.seedOffset) % 4_294_967_296)
                : null

            const useAbsolutePath = /^[A-Za-z]:[/\\]|^\//.test(req.outputDirectory)
            const settings = useSettingsStore.getState()
            const imageFormat: 'png' | 'webp' = settings.imageFormat === 'webp' ? 'webp' : 'png'

            const plan = await buildWorkbenchGenerationPlan({
                state: ctx.state,
                scene,
                sceneName: meta?.name ?? req.job.sceneId,
                folderId: req.folderId,
                outputDirectory: req.outputDirectory,
                folderPaths: generationFolderDiskPaths(ctx.folders, ctx.defaultOutputRoot),
                defaultOutputRoot: ctx.defaultOutputRoot,
                useAbsolutePath,
                presets: ctx.presets,
                characters: ctx.characters,
                count: 1,
                seedText: ctx.state.seed,
                activeCredentialsAreOpus: ctx.activeCredentialsAreOpus,
                v5OpusAllowanceAvailable: ctx.v5OpusAllowanceAvailable,
                persistentAssets: true,
                imageFormat,
                productionOverride: {
                    swapCharacter: swapChar,
                    extraPrompt: req.job.extraPrompt,
                    characterRefMode: req.rules.characterRefMode,
                    subfolderName: req.subfolderName,
                    isCustomFolderOverride: req.isCustomFolderOverride,
                    productionRunId: req.runId,
                    productionJobKey: req.job.pairKey,
                    productionSlotKey: req.inFlight.slotKey,
                    queueJobId: req.inFlight.queueJobId,
                    queueBatchId: req.inFlight.queueBatchId,
                    idempotencyKey: req.inFlight.idempotencyKey,
                    maxAttempts: 1,
                    seedOverride,
                },
            })

            if (plan.cost.totalAnlas > req.approvedAnlas) {
                return {
                    kind: 'consent-mismatch',
                    message: `실제 예상 비용(${plan.cost.totalAnlas} Anlas)이 승인된 금액(${req.approvedAnlas} Anlas)을 넘었어요.`,
                    actualSlotAnlas: plan.cost.totalAnlas,
                }
            }

            await enqueueRealWorkbenchGeneration({
                plan,
                approvedTotalAnlas: req.approvedAnlas,
                approvedAt: req.approvedAt,
                streaming: settings.useStreaming,
            })

            // Wake durable coordinator immediately.
            try {
                void getRuntimeDurableQueueCoordinator().drain()
            } catch {
                // Coordinator may not be configured in isolated tests.
            }

            return awaitDurableJob(req.inFlight.queueJobId, req.inFlight.queueBatchId, {
                runId: req.runId,
                jobKey: req.job.pairKey,
                estimatedAnlas: plan.cost.totalAnlas,
            })
        },

        async inspectQueueJob(
            queueJobId: string,
            queueBatchId: string,
            meta?: ProductionSlotExecutorMeta,
        ): Promise<ProductionQueueJobInspection> {
            const repo = getRuntimeQueueRepository()
            let job: GenerationJob | null
            let batch: Awaited<ReturnType<typeof repo.getBatch>>
            try {
                ;[job, batch] = await Promise.all([
                    repo.getJob(queueJobId),
                    repo.getBatch(queueBatchId),
                ])
            } catch (error) {
                return { state: 'error-reading', message: error instanceof Error ? error.message : String(error) }
            }
            if (!job) return { state: 'missing' }
            const attempts = await repo.listAttempts(queueJobId).catch(() => [])
            const latestAttempt = attempts[attempts.length - 1]
            const evidence = latestAttempt?.providerEvidence
            const billingConfirmed = evidence?.billingRisk === 'confirmed'
            const spooled = evidence?.dispatchState === 'result-spooled'

            if (job.state === 'succeeded') {
                const indexed = meta
                    ? await lookupLatestImageForProductionJob(meta.runId, meta.jobKey, queueJobId)
                    : null
                return {
                    state: 'succeeded',
                    imageId: indexed?.id ?? null,
                    thumbUrl: indexed ? resolveItemThumbUrl(indexed) : null,
                    createdAt: indexed?.createdAt ?? (Date.parse(job.updatedAt) || Date.now()),
                }
            }
            if (job.state === 'queued' || job.state === 'leased' || job.state === 'running' || job.state === 'recovering') {
                return { state: 'active', spooledPaused: Boolean(batch?.state === 'paused' && spooled) }
            }
            const mapped = mapQueueJobFailure(job, billingConfirmed)
            const failKind = latestAttempt?.failureKind ?? null
            const resolvedInspectKind: ProductionErrorKind = failKind === 'authentication'
                ? 'authentication'
                : failKind === 'insufficient-anlas'
                    ? 'insufficient-anlas'
                    : failKind === 'rate-limited'
                        ? 'rate-limited'
                        : failKind === 'concurrent-generation'
                            ? 'concurrent-generation'
                            : failKind === 'timeout'
                                ? 'timeout'
                                : failKind === 'decode'
                                    ? 'decode'
                                    : failKind === 'local-io'
                                        ? 'local-io'
                                        : failKind === 'compatibility'
                                            ? 'compatibility'
                                            : failKind === 'transient'
                                                ? 'transient'
                                                : mapped.errorKind
            const diag = findRecentDiagnosticProjection(resolvedInspectKind)
            const guidance = resolveGuidanceForProductionError(resolvedInspectKind, diag.diagnosticCode)
            return {
                state: 'failed',
                errorKind: resolvedInspectKind,
                message: failKind ? guidance.title : mapped.message,
                billingConfirmed,
                ...diag,
            }
        },

        async awaitActiveQueueJob(
            queueJobId: string,
            queueBatchId: string,
            meta?: ProductionSlotExecutorMeta,
        ): Promise<ProductionSlotDispatchOutcome> {
            return awaitDurableJob(queueJobId, queueBatchId, meta)
        },

        async resumeSpooledBatch(
            queueBatchId: string,
            queueJobId: string,
            meta?: ProductionSlotExecutorMeta,
        ): Promise<ProductionSlotDispatchOutcome> {
            const repo = getRuntimeQueueRepository()
            await repo.setBatchControl({
                batchId: queueBatchId,
                state: 'active',
                now: new Date().toISOString(),
                reason: null,
            })
            try {
                void getRuntimeDurableQueueCoordinator().drain()
            } catch {
                // Ignore in isolated test env
            }
            return awaitDurableJob(queueJobId, queueBatchId, meta)
        },
    }
}

function createMockSlotExecutor(): ProductionSlotExecutorPort {
    return {
        async dispatchSlot(req: ProductionSlotDispatchRequest): Promise<ProductionSlotDispatchOutcome> {
            const ctx = req.liveContext
            const scene = ctx.scenes[req.job.sceneId]
            if (!scene) {
                return { kind: 'failed', errorKind: 'missing-scene', message: '씬을 찾을 수 없어요', billingConfirmed: false }
            }
            const meta = ctx.sceneMeta.find(m => m.id === req.job.sceneId)
            const swapChar = req.job.characterId
                ? (ctx.characters.find(c => c.id === req.job.characterId) ?? null)
                : null
            const rawSeed = ctx.state.seed.trim()
            const parsedBaseSeed = rawSeed ? Number.parseInt(rawSeed, 10) : Number.NaN
            const seedOverride = Number.isFinite(parsedBaseSeed) && parsedBaseSeed >= 0
                ? ((parsedBaseSeed + req.seedOffset) % 4_294_967_296)
                : null

            const plan = await buildWorkbenchGenerationPlan({
                state: ctx.state,
                scene,
                sceneName: meta?.name ?? req.job.sceneId,
                folderId: req.folderId,
                outputDirectory: req.outputDirectory,
                folderPaths: generationFolderDiskPaths(ctx.folders, ctx.defaultOutputRoot),
                defaultOutputRoot: ctx.defaultOutputRoot,
                useAbsolutePath: true,
                presets: ctx.presets,
                characters: ctx.characters,
                count: 1,
                seedText: ctx.state.seed,
                activeCredentialsAreOpus: ctx.activeCredentialsAreOpus,
                v5OpusAllowanceAvailable: ctx.v5OpusAllowanceAvailable,
                persistentAssets: false,
                imageFormat: 'png',
                productionOverride: {
                    swapCharacter: swapChar,
                    extraPrompt: req.job.extraPrompt,
                    characterRefMode: req.rules.characterRefMode,
                    subfolderName: req.subfolderName,
                    isCustomFolderOverride: req.isCustomFolderOverride,
                    productionRunId: req.runId,
                    productionJobKey: req.job.pairKey,
                    productionSlotKey: req.inFlight.slotKey,
                    queueJobId: req.inFlight.queueJobId,
                    queueBatchId: req.inFlight.queueBatchId,
                    idempotencyKey: req.inFlight.idempotencyKey,
                    maxAttempts: 1,
                    seedOverride,
                },
            })

            if (plan.cost.totalAnlas > req.approvedAnlas) {
                return {
                    kind: 'consent-mismatch',
                    message: `실제 예상 비용(${plan.cost.totalAnlas} Anlas)이 승인된 금액(${req.approvedAnlas} Anlas)을 넘었어요.`,
                    actualSlotAnlas: plan.cost.totalAnlas,
                }
            }

            const items = await runMockWorkbenchGeneration(plan, { stepDelayMs: 55 })
            const first = items[0] ?? null
            return {
                kind: 'succeeded',
                imageId: first?.id ?? null,
                thumbUrl: first ? resolveItemThumbUrl(first) : null,
                createdAt: first?.createdAt ?? Date.now(),
                spentAnlas: plan.cost.totalAnlas,
            }
        },

        async inspectQueueJob(): Promise<ProductionQueueJobInspection> {
            return { state: 'missing' }
        },

        async awaitActiveQueueJob(): Promise<ProductionSlotDispatchOutcome> {
            return { kind: 'failed', errorKind: 'fatal', message: 'mock 모드에서는 활성 잡이 없어요', billingConfirmed: false }
        },

        async resumeSpooledBatch(): Promise<ProductionSlotDispatchOutcome> {
            return { kind: 'failed', errorKind: 'fatal', message: 'mock 모드에서는 스풀 재개가 없어요', billingConfirmed: false }
        },
    }
}

let realScheduler: ProductionScheduler | null = null
let mockScheduler: ProductionScheduler | null = null
let realStoreWiringDone = false
let mockStoreWiringDone = false

function wireRealStoreInvalidation(scheduler: ProductionScheduler): void {
    if (realStoreWiringDone) return
    realStoreWiringDone = true
    let timer: ReturnType<typeof setTimeout> | null = null
    // Throttle external store invalidations (150ms) and skip when plan is completely empty & multi dock inactive.
    const bump = () => {
        const shell = useWorkbenchShellStore.getState()
        const snap = scheduler.getSnapshot()
        if (snap.plan.jobs.length === 0 && shell.dockMode !== 'multi' && !shell.productionOpen) return
        if (timer !== null) return
        timer = setTimeout(() => {
            timer = null
            scheduler.invalidateDerivedView()
        }, 150)
    }
    useWorkbenchDataStore.subscribe(bump)
    useSceneStore.subscribe(bump)
    useCharacterPromptStore.subscribe(bump)
    useAuthStore.subscribe(bump)
}

function wireMockStoreInvalidation(scheduler: ProductionScheduler): void {
    if (mockStoreWiringDone) return
    mockStoreWiringDone = true
    let timer: ReturnType<typeof setTimeout> | null = null
    subscribeMockWorkbench(() => {
        const shell = useWorkbenchShellStore.getState()
        const snap = scheduler.getSnapshot()
        if (snap.plan.jobs.length === 0 && shell.dockMode !== 'multi' && !shell.productionOpen) return
        if (timer !== null) return
        timer = setTimeout(() => {
            timer = null
            scheduler.invalidateDerivedView()
        }, 150)
    })
}

export function getProductionScheduler(mode: WorkbenchBackendMode): ProductionScheduler {
    if (mode === 'mock') {
        if (!mockScheduler) {
            const contextProvider: ProductionLiveContextPort = { getLiveContext: readMockLiveContext }
            mockScheduler = new ProductionScheduler({
                storage: new MemoryProductionPlanStorage(),
                contextProvider,
                executor: createMockSlotExecutor(),
                baselineCounter: createImageIndexBaselineCounter(),
                avgMsPerImage: 1_200,
            })
            wireMockStoreInvalidation(mockScheduler)
            void mockScheduler.hydrateAndReconcile()
        }
        return mockScheduler
    }

    if (!realScheduler) {
        const contextProvider: ProductionLiveContextPort = { getLiveContext: readRealLiveContext }
        realScheduler = new ProductionScheduler({
            storage: new IndexedDbProductionPlanStorage(),
            contextProvider,
            executor: createRealSlotExecutor(),
            baselineCounter: createImageIndexBaselineCounter(),
        })
        wireRealStoreInvalidation(realScheduler)
        void realScheduler.hydrateAndReconcile()
    }
    return realScheduler
}

export function peekActiveProductionSnapshots() {
    const out = []
    if (realScheduler) out.push(realScheduler.getSnapshot())
    if (mockScheduler) out.push(mockScheduler.getSnapshot())
    return out
}

export function resetProductionSchedulersForTest(): void {
    realScheduler = null
    mockScheduler = null
    realStoreWiringDone = false
    mockStoreWiringDone = false
}
