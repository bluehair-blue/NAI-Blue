/**
 * Module-owned Phase 8 Production Scheduler.
 *
 * Survives page switches across all 7 screens, dispatches 1 live-snapshot slot at a time
 * through the durable queue + single request gate, enforces whole-plan Anlas consent with
 * mid-run re-consent guards, handles crash/restart reconciliation without duplicates or
 * lost counts, and isolates real/mock/test I/O behind injectable ports.
 *
 * Dependencies: domain/production/*, domain/workbench/*, services/workbench/workbench-scene-generation.ts,
 * services/production/production-plan-repository.ts.
 */

import type { GenerationFolderV2 } from '@/domain/generation-folders'
import type {
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    adjustScenesSameCount,
    applyExcludeToggle,
    clampProductionCount,
    computeProductionStats,
    evaluateProductionReconsent,
    findJobByPair,
    getJobRemainingCount,
    isFatalStopQueueError,
    isRetryableTransientError,
    makePairKey,
    makeQueueJobIdentity,
    recordSlotCompletion,
    sanitizeSubfolderSegment,
    selectNextRunnableJob,
    setPairs,
    setSceneSameCount,
    toggleFolderPairs,
    togglePairs,
} from '@/domain/production/operations'
import {
    createEmptyProductionPlan,
    type ProductionConsentPrompt,
    type ProductionConsentRecord,
    type ProductionErrorKind,
    type ProductionInFlightBinding,
    type ProductionJobRecord,
    type ProductionPlanDocument,
    type ProductionRecentShot,
    type ProductionRules,
    type ProductionStats,
} from '@/domain/production/types'
import { generationFolderDiskPaths, resolveGenerationFolderDiskPath } from '@/application/workbench/workbench-commands'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import { resolveSceneOutputTarget } from '@/domain/image-output/scene-output-target'
import { joinDiskPath } from '@/domain/workbench/folder-tree'
import { resolveGuidanceForProductionError } from '@/domain/diagnostics/error-guidance'
import { resolveEffectiveSceneParts } from '@/domain/workbench/prompt-flow'
import { resolveAnlasPricingBasis } from '@/lib/anlas-calculator'
import { isMobileRuntime } from '@/platform/runtime'
import {
    mobileForegroundCoordinator,
    type MobileForegroundCoordinator,
    type RegisteredMobileRunner,
} from '@/services/mobile/mobile-foreground-coordinator'
import { estimateWorkbenchSceneCost } from '@/services/workbench/workbench-scene-generation'
import type { ProductionPlanStoragePort } from './production-plan-repository'

export interface ProductionSceneMetaEntry {
    readonly id: string
    readonly name: string
    readonly folderId: string
    readonly presetId: string
}

export interface ProductionLiveContext {
    readonly state: WorkbenchStateDocument
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly sceneMeta: readonly ProductionSceneMetaEntry[]
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly folders: readonly GenerationFolderV2[]
    readonly defaultOutputRoot: string
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable: boolean
    readonly isHistoryOpenForScene?: (sceneId: string) => boolean
}

export interface ProductionLiveContextPort {
    getLiveContext(): ProductionLiveContext
}

export interface ProductionSlotDispatchRequest {
    readonly runId: string
    readonly job: ProductionJobRecord
    readonly inFlight: ProductionInFlightBinding
    readonly seedOffset: number
    readonly rules: ProductionRules
    readonly approvedAnlas: number
    readonly approvedAt: string
    readonly liveContext: ProductionLiveContext
    readonly outputDirectory: string
    readonly subfolderName: string | null
    readonly isCustomFolderOverride: boolean
    readonly folderId: string | null
}

export type ProductionSlotDispatchOutcome =
    | {
        readonly kind: 'succeeded'
        readonly imageId: string | null
        readonly thumbUrl: string | null
        readonly createdAt: number
        readonly spentAnlas: number
    }
    | {
        readonly kind: 'spooled-paused'
        readonly message: string
    }
    | {
        readonly kind: 'consent-mismatch'
        readonly message: string
        readonly actualSlotAnlas?: number
    }
    | {
        readonly kind: 'failed'
        readonly errorKind: ProductionErrorKind
        readonly message: string
        readonly billingConfirmed: boolean
        readonly diagnosticEventId?: string | null
        readonly diagnosticCode?: string | null
        readonly httpStatus?: number | null
        readonly correlationId?: string | null
    }

export type ProductionQueueJobInspection =
    | { readonly state: 'missing' }
    | { readonly state: 'error-reading'; readonly message: string }
    | { readonly state: 'active'; readonly spooledPaused: boolean }
    | {
        readonly state: 'succeeded'
        readonly imageId: string | null
        readonly thumbUrl: string | null
        readonly createdAt: number
    }
    | {
        readonly state: 'failed'
        readonly errorKind: ProductionErrorKind
        readonly message: string
        readonly billingConfirmed: boolean
        readonly diagnosticEventId?: string | null
        readonly diagnosticCode?: string | null
        readonly httpStatus?: number | null
        readonly correlationId?: string | null
    }

export interface ProductionSlotExecutorMeta {
    readonly runId: string
    readonly jobKey: string
    readonly estimatedAnlas: number
}

export interface ProductionSlotExecutorPort {
    dispatchSlot(request: ProductionSlotDispatchRequest): Promise<ProductionSlotDispatchOutcome>
    inspectQueueJob(
        queueJobId: string,
        queueBatchId: string,
        meta?: ProductionSlotExecutorMeta,
    ): Promise<ProductionQueueJobInspection>
    awaitActiveQueueJob(
        queueJobId: string,
        queueBatchId: string,
        meta?: ProductionSlotExecutorMeta,
    ): Promise<ProductionSlotDispatchOutcome>
    resumeSpooledBatch(
        queueBatchId: string,
        queueJobId: string,
        meta?: ProductionSlotExecutorMeta,
    ): Promise<ProductionSlotDispatchOutcome>
}

export interface ProductionBaselineQueryItem {
    readonly pairKey: string
    readonly sceneId: string
    readonly characterId: string | null
    readonly folderId: string | null
    readonly targetDirectory: string
    /** Where the same pair was saved before Scenes had their own folder; those images still count. */
    readonly legacyDirectory: string
}

export interface ProductionBaselineCounterPort {
    countExistingForPairs(
        items: readonly ProductionBaselineQueryItem[],
        excludeRunId: string,
        clearedPairKeys?: readonly string[],
    ): Promise<Readonly<Record<string, number>>>
}

export interface ProductionSchedulerEvent {
    readonly type: 'completed' | 'paused-error' | 'paused-reconsent' | 'notice'
    readonly title: string
    readonly description?: string
    readonly variant?: 'default' | 'destructive'
    readonly completedCount?: number
}

export interface ProductionSchedulerSnapshot {
    readonly plan: ProductionPlanDocument
    readonly hydrated: boolean
    readonly running: boolean
    readonly stopping: boolean
    readonly runningJobLabel: string | null
    readonly nextSlotAtMs: number | null
    readonly view: 'plan' | 'run'
    readonly pendingConsent: ProductionConsentPrompt | null
    readonly stats: ProductionStats
    readonly perPairCostAnlas: Readonly<Record<string, number>>
    readonly jobsByPairKey: ReadonlyMap<string, ProductionJobRecord>
    readonly unfinishedBySceneId: ReadonlyMap<string, readonly ProductionJobRecord[]>
    readonly version: number
}

export interface ProductionSchedulerOptions {
    readonly storage: ProductionPlanStoragePort
    readonly contextProvider: ProductionLiveContextPort
    readonly executor: ProductionSlotExecutorPort
    readonly baselineCounter?: ProductionBaselineCounterPort
    readonly now?: () => number
    readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
    readonly random?: () => number
    readonly avgMsPerImage?: number
    /** Optional override for mobile foreground coordinator (defaults to singleton on mobile, null on desktop). */
    readonly foregroundGuard?: MobileForegroundCoordinator | null
    /** Test-only fault hook invoked right after persisting inFlight and before dispatchSlot. */
    readonly onAfterPersistInFlight?: (binding: ProductionInFlightBinding) => Promise<void> | void
    /** Test-only fault hook invoked right after dispatchSlot succeeds and before persisting completion. */
    readonly onBeforePersistCompletion?: (binding: ProductionInFlightBinding) => Promise<void> | void
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    if (signal?.aborted) return Promise.resolve()
    return new Promise<void>(resolve => {
        const onAbort = () => {
            clearTimeout(timer)
            resolve()
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

function createRunId(nowMs: number): string {
    const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    return `run-${nowMs.toString(36)}-${rand}`
}

function buildSceneCostStamp(
    ctx: ProductionLiveContext,
    scene: SceneWorkbenchRecord,
    charById: ReadonlyMap<string, WorkbenchCharacterRecord>,
): { readonly sceneStamp: string; readonly sameCharStamp: string } {
    const effective = resolveEffectiveSceneParts(ctx.state, scene)
    const sceneStamp = `${ctx.state.updatedAt}|${ctx.state.pins.join(',')}|${effective.settings.model}|${effective.settings.steps}|${effective.size.width}x${effective.size.height}|${effective.refs.precise ? effective.refs.preciseImages.length : 0}|${effective.refs.vibe ? effective.refs.vibeImages.length : 0}|${effective.refs.i2i ? effective.refs.i2iImages.length : 0}|${scene.sceneId}|${scene.updatedAt}|${ctx.activeCredentialsAreOpus ? 1 : 0}|${ctx.v5OpusAllowanceAvailable ? 1 : 0}`
    let sameCharStamp = 'same:'
    if (scene.characterIds.length > 0) {
        sameCharStamp += scene.characterIds.map(id => {
            const c = charById.get(id)
            return c ? `${c.id}:${c.updatedAt}:${c.precise ? 1 : 0}:${c.refImages.length}` : id
        }).join(',')
    }
    return { sceneStamp, sameCharStamp }
}

export class ProductionScheduler {
    private readonly storage: ProductionPlanStoragePort
    private readonly contextProvider: ProductionLiveContextPort
    private readonly executor: ProductionSlotExecutorPort
    private readonly baselineCounter: ProductionBaselineCounterPort | null
    private readonly nowMs: () => number
    private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>
    private readonly randomFn: () => number
    private readonly avgMsPerImage: number
    private readonly foregroundGuard: MobileForegroundCoordinator | null
    private readonly mobileRunner: RegisteredMobileRunner
    private readonly onAfterPersistInFlight?: (binding: ProductionInFlightBinding) => Promise<void> | void
    private readonly onBeforePersistCompletion?: (binding: ProductionInFlightBinding) => Promise<void> | void

    private plan: ProductionPlanDocument
    private hydrated = false
    private hydratePromise: Promise<void> | null = null
    private running = false
    private starting = false
    private stopping = false
    private nextSlotAtMs: number | null = null
    private view: 'plan' | 'run' = 'plan'
    private pendingConsent: ProductionConsentPrompt | null = null
    private version = 0
    private loopPromise: Promise<void> | null = null
    private drainPromise: Promise<void> | null = null
    private delayController: AbortController | null = null
    private persistQueue: Promise<void> = Promise.resolve()
    private baselineRefreshSeq = 0
    private baselineDebounceTimer: ReturnType<typeof setTimeout> | null = null

    private readonly listeners = new Set<() => void>()
    private readonly eventListeners = new Set<(event: ProductionSchedulerEvent) => void>()
    private readonly costCache = new Map<string, number>()
    private cachedSnapshot: ProductionSchedulerSnapshot | null = null

    constructor(options: ProductionSchedulerOptions) {
        this.storage = options.storage
        this.contextProvider = options.contextProvider
        this.executor = options.executor
        this.baselineCounter = options.baselineCounter ?? null
        this.nowMs = options.now ?? (() => Date.now())
        this.sleepFn = options.sleep ?? defaultSleep
        this.randomFn = options.random ?? (() => Math.random())
        this.avgMsPerImage = options.avgMsPerImage ?? 8_000
        this.foregroundGuard = options.foregroundGuard !== undefined
            ? options.foregroundGuard
            : (isMobileRuntime ? mobileForegroundCoordinator : null)
        this.onAfterPersistInFlight = options.onAfterPersistInFlight
        this.onBeforePersistCompletion = options.onBeforePersistCompletion
        this.plan = createEmptyProductionPlan(createRunId(this.nowMs()), this.nowIso())
        this.mobileRunner = {
            path: 'production',
            isRunning: () => this.running && !this.stopping,
            getProgress: () => {
                const stats = this.getSnapshot().stats
                return { done: stats.done, total: stats.total }
            },
            pause: () => {
                this.pause({ reason: 'background' })
            },
            resume: () => {
                void this.start()
            },
        }
        if (this.foregroundGuard) {
            this.foregroundGuard.registerRunner(this.mobileRunner)
        }
    }

    private nowIso(): string {
        return new Date(this.nowMs()).toISOString()
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener)
        return () => {
            this.listeners.delete(listener)
        }
    }

    subscribeEvents = (listener: (event: ProductionSchedulerEvent) => void): (() => void) => {
        this.eventListeners.add(listener)
        return () => {
            this.eventListeners.delete(listener)
        }
    }

    private emit(): void {
        this.version += 1
        this.cachedSnapshot = null
        for (const listener of this.listeners) {
            try {
                listener()
            } catch {
                // Keep scheduler isolated from UI listener errors.
            }
        }
    }

    private emitEvent(event: ProductionSchedulerEvent): void {
        for (const listener of this.eventListeners) {
            try {
                listener(event)
            } catch {
                // Non-fatal UI notification listener error.
            }
        }
    }

    private enqueuePersist(doc: ProductionPlanDocument): Promise<void> {
        const snapshot = doc
        this.persistQueue = this.persistQueue
            .catch(() => undefined)
            .then(() => this.storage.save(snapshot))
        return this.persistQueue
    }

    async flushPersistence(): Promise<void> {
        await this.persistQueue.catch(() => undefined)
    }

    private computePerPairCosts(
        ctx: ProductionLiveContext,
        jobs: readonly ProductionJobRecord[],
        rules: ProductionRules,
    ): Readonly<Record<string, number>> {
        const charById = new Map<string, WorkbenchCharacterRecord>()
        for (const c of ctx.characters) charById.set(c.id, c)
        const sceneStamps = new Map<string, { readonly sceneStamp: string; readonly sameCharStamp: string }>()
        const out: Record<string, number> = {}
        const charRefMode = rules.characterRefMode
        for (const job of jobs) {
            if (job.state === 'done') {
                out[job.pairKey] = 0
                continue
            }
            const scene = ctx.scenes[job.sceneId]
            if (!scene) {
                out[job.pairKey] = 0
                continue
            }
            let stamps = sceneStamps.get(job.sceneId)
            if (!stamps) {
                stamps = buildSceneCostStamp(ctx, scene, charById)
                sceneStamps.set(job.sceneId, stamps)
            }
            const swapChar = job.characterId ? (charById.get(job.characterId) ?? null) : null
            const swapStamp = swapChar
                ? `${swapChar.id}:${swapChar.updatedAt}:${swapChar.precise ? 1 : 0}:${swapChar.refImages.length}`
                : stamps.sameCharStamp
            const key = `${stamps.sceneStamp}|${swapStamp}|${charRefMode}`
            let cost = this.costCache.get(key)
            if (cost === undefined) {
                cost = estimateWorkbenchSceneCost({
                    state: ctx.state,
                    scene,
                    characters: ctx.characters,
                    count: 1,
                    activeCredentialsAreOpus: ctx.activeCredentialsAreOpus,
                    v5OpusAllowanceAvailable: ctx.v5OpusAllowanceAvailable,
                    swapCharacter: swapChar,
                    characterRefMode: charRefMode,
                }).totalAnlas
                if (this.costCache.size > 4_000) this.costCache.clear()
                this.costCache.set(key, cost)
            }
            out[job.pairKey] = cost
        }
        return out
    }

    getSnapshot = (): ProductionSchedulerSnapshot => {
        if (this.cachedSnapshot) return this.cachedSnapshot
        const ctx = this.contextProvider.getLiveContext()
        const perPairCostAnlas = this.computePerPairCosts(ctx, this.plan.jobs, this.plan.rules)
        const stats = computeProductionStats({
            jobs: this.plan.jobs,
            rules: this.plan.rules,
            baselineExistingByPair: this.plan.baselineExistingByPair,
            perPairCostAnlas,
            recentShots: this.plan.recentShots,
            avgMsPerImage: this.avgMsPerImage,
        })
        const jobsByPairKey = new Map<string, ProductionJobRecord>()
        const unfinishedBySceneId = new Map<string, ProductionJobRecord[]>()
        let runningJobLabel: string | null = null
        for (const job of this.plan.jobs) {
            jobsByPairKey.set(job.pairKey, job)
            if (job.state === 'run' && runningJobLabel === null) {
                const sName = ctx.sceneMeta.find(m => m.id === job.sceneId)?.name ?? '씬'
                const cName = job.characterId
                    ? (ctx.characters.find(c => c.id === job.characterId)?.name ?? '캐릭터')
                    : '씬 그대로'
                runningJobLabel = `${sName} × ${cName}`
            }
            if (job.state !== 'done') {
                const list = unfinishedBySceneId.get(job.sceneId)
                if (list) list.push(job)
                else unfinishedBySceneId.set(job.sceneId, [job])
            }
        }
        this.cachedSnapshot = {
            plan: this.plan,
            hydrated: this.hydrated,
            running: this.running,
            stopping: this.stopping,
            runningJobLabel,
            nextSlotAtMs: this.nextSlotAtMs,
            view: this.view,
            pendingConsent: this.pendingConsent,
            stats,
            perPairCostAnlas,
            jobsByPairKey,
            unfinishedBySceneId,
            version: this.version,
        }
        return this.cachedSnapshot
    }

    /** Re-invalidates cached snapshot when external scene/character/auth stores change. */
    invalidateDerivedView(): void {
        this.emit()
    }

    setView(view: 'plan' | 'run'): void {
        if (this.view === view) return
        this.view = view
        this.emit()
    }

    /**
     * Startup recovery & reconciliation (Decision 10 + Review Findings #1, #3, #4).
     * Loads persisted plan, always starts paused (unless draining 1 already-active durable job),
     * and reconciles `inFlight` deterministically without duplicating or losing a single image.
     */
    async hydrateAndReconcile(): Promise<void> {
        if (this.hydratePromise) return this.hydratePromise
        this.hydratePromise = this.performHydrateAndReconcile().finally(() => {
            this.hydratePromise = null
        })
        return this.hydratePromise
    }

    private async performHydrateAndReconcile(): Promise<void> {
        let loaded: ProductionPlanDocument | null = null
        try {
            loaded = await this.storage.load()
        } catch {
            // Preserve in-memory plan on storage read error instead of silently overwriting disk.
            this.hydrated = true
            this.emit()
            return
        }
        if (loaded) {
            this.plan = loaded
        } else {
            this.plan = createEmptyProductionPlan(createRunId(this.nowMs()), this.nowIso())
        }
        this.hydrated = true
        this.running = false
        this.stopping = false
        this.nextSlotAtMs = null

        const inFlight = this.plan.inFlight
        if (inFlight) {
            const inspected = await this.executor.inspectQueueJob(inFlight.queueJobId, inFlight.queueBatchId, {
                runId: inFlight.runId,
                jobKey: inFlight.pairKey,
                estimatedAnlas: inFlight.estimatedAnlas,
            })
            const nowIso = this.nowIso()
            if (inspected.state === 'error-reading') {
                // Storage unreadable -> preserve inFlight binding safely without discarding spooled state.
                this.emit()
                return
            } else if (inspected.state === 'missing') {
                // Crashed before enqueue committed -> revert job from 'run' to 'wait' and clear inFlight.
                this.plan = {
                    ...this.plan,
                    jobs: this.plan.jobs.map(job => (
                        job.pairKey === inFlight.pairKey && job.state === 'run'
                            ? { ...job, state: 'wait', updatedAt: nowIso }
                            : job
                    )),
                    inFlight: null,
                    updatedAt: nowIso,
                }
                await this.enqueuePersist(this.plan)
            } else if (inspected.state === 'succeeded') {
                // Crashed after durable queue succeeded, before plan recorded completion.
                const shot = this.buildRecentShot(inFlight.sceneId, inFlight.characterId, inFlight.pairKey, inspected)
                this.plan = recordSlotCompletion(this.plan, {
                    pairKey: inFlight.pairKey,
                    slotSeq: inFlight.slotSeq,
                    spentAnlas: inFlight.estimatedAnlas,
                    shot,
                    markFresh: true,
                    nowIso,
                })
                await this.enqueuePersist(this.plan)
            } else if (inspected.state === 'failed') {
                const prevSeq = this.plan.pairSequences[inFlight.pairKey] ?? {
                    nextSlotSeq: inFlight.slotSeq,
                    lastRecordedSlotSeq: -1,
                    nextAttemptSeq: inFlight.attemptSeq + 1,
                    seedOffset: 0,
                }
                const nextConsent = inspected.billingConfirmed && this.plan.consent
                    ? { ...this.plan.consent, spentAnlas: this.plan.consent.spentAnlas + inFlight.estimatedAnlas }
                    : this.plan.consent
                this.plan = {
                    ...this.plan,
                    pairSequences: {
                        ...this.plan.pairSequences,
                        [inFlight.pairKey]: {
                            ...prevSeq,
                            nextAttemptSeq: Math.max(prevSeq.nextAttemptSeq, inFlight.attemptSeq + 1),
                        },
                    },
                    jobs: this.plan.jobs.map(job => (
                        job.pairKey === inFlight.pairKey
                            ? {
                                ...job,
                                state: 'error',
                                error: inspected.message,
                                errorKind: inspected.errorKind,
                                diagnosticEventId: inspected.diagnosticEventId ?? null,
                                diagnosticCode: inspected.diagnosticCode ?? null,
                                httpStatus: inspected.httpStatus ?? null,
                                correlationId: inspected.correlationId ?? null,
                                updatedAt: nowIso,
                            }
                            : job
                    )),
                    inFlight: null,
                    consent: nextConsent,
                    updatedAt: nowIso,
                }
                await this.enqueuePersist(this.plan)
            } else if (inspected.state === 'active') {
                if (inspected.spooledPaused) {
                    // Spooled output paused in durable queue: keep bound to same queueJobId so retry resumes it.
                    this.plan = {
                        ...this.plan,
                        inFlight: { ...inFlight, spooledPaused: true },
                        jobs: this.plan.jobs.map(job => (
                            job.pairKey === inFlight.pairKey
                                ? {
                                    ...job,
                                    state: 'error',
                                    error: '저장 재개 필요 (이미 생성된 이미지 보관 중)',
                                    errorKind: 'spooled-paused',
                                    updatedAt: nowIso,
                                }
                                : job
                        )),
                        updatedAt: nowIso,
                    }
                    await this.enqueuePersist(this.plan)
                } else {
                    // Active in-flight durable job: drain that 1 image cleanly without aborting, then stay paused.
                    this.running = true
                    this.stopping = true
                    this.emit()
                    this.drainPromise = this.drainRecoveredInFlight(inFlight).finally(() => {
                        this.drainPromise = null
                    })
                    return
                }
            }
        } else {
            // Normalize any stray 'run' status with no inFlight binding back to 'wait'.
            const hasStrayRun = this.plan.jobs.some(j => j.state === 'run')
            if (hasStrayRun) {
                const nowIso = this.nowIso()
                this.plan = {
                    ...this.plan,
                    jobs: this.plan.jobs.map(j => (j.state === 'run' ? { ...j, state: 'wait', updatedAt: nowIso } : j)),
                    updatedAt: nowIso,
                }
                await this.enqueuePersist(this.plan)
            }
        }

        this.emit()
    }

    private async drainRecoveredInFlight(inFlight: ProductionInFlightBinding): Promise<void> {
        let resumeAfterDrain = false
        try {
            const outcome = await this.executor.awaitActiveQueueJob(inFlight.queueJobId, inFlight.queueBatchId, {
                runId: inFlight.runId,
                jobKey: inFlight.pairKey,
                estimatedAnlas: inFlight.estimatedAnlas,
            })
            await this.handleSlotOutcome(inFlight, outcome, { drainOnly: true })
            resumeAfterDrain = !this.stopping
        } finally {
            this.running = false
            this.stopping = false
            this.emit()
            this.foregroundGuard?.refreshKeepScreenOn()
        }
        if (resumeAfterDrain) {
            void this.start()
        }
    }

    // ---- Plan mutations ----

    updateRules(patch: Partial<ProductionRules>): void {
        const prev = this.plan.rules
        const next: ProductionRules = {
            ...prev,
            ...patch,
            defaultCount: clampProductionCount(patch.defaultCount ?? prev.defaultCount),
            delayFixedSec: Math.max(0, Math.min(300, Math.round(patch.delayFixedSec ?? prev.delayFixedSec))),
            delayRandomMinSec: Math.max(0, Math.min(300, Math.round(patch.delayRandomMinSec ?? prev.delayRandomMinSec))),
            delayRandomMaxSec: Math.max(0, Math.min(300, Math.round(patch.delayRandomMaxSec ?? prev.delayRandomMaxSec))),
            retryPerJob: Math.max(0, Math.min(10, Math.round(patch.retryPerJob ?? prev.retryPerJob))),
            pauseOnErrorStreak: Math.max(1, Math.min(50, Math.round(patch.pauseOnErrorStreak ?? prev.pauseOnErrorStreak))),
        }
        const normalized: ProductionRules = next.delayRandomMaxSec < next.delayRandomMinSec
            ? { ...next, delayRandomMaxSec: next.delayRandomMinSec }
            : next
        this.plan = {
            ...this.plan,
            rules: normalized,
            updatedAt: this.nowIso(),
        }
        void this.enqueuePersist(this.plan)
        this.emit()
        if (normalized.fillMode === 'fill' && (prev.fillMode !== 'fill' || prev.subfolderMode !== normalized.subfolderMode)) {
            void this.refreshBaselineCounts()
        }
    }

    private scheduleBaselineRefresh(): void {
        if (this.plan.rules.fillMode !== 'fill') return
        if (this.baselineDebounceTimer !== null) clearTimeout(this.baselineDebounceTimer)
        this.baselineDebounceTimer = setTimeout(() => {
            this.baselineDebounceTimer = null
            void this.refreshBaselineCounts()
        }, 120)
    }

    togglePairs(sceneIds: readonly string[], characterId: string | null): void {
        const { jobs } = togglePairs(this.plan.jobs, sceneIds, characterId, this.plan.rules.defaultCount, this.nowIso())
        this.plan = { ...this.plan, jobs, updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
        this.scheduleBaselineRefresh()
    }

    toggleFolderPairs(sceneIds: readonly string[], folderCharacterIds: readonly string[]): void {
        const { jobs } = toggleFolderPairs(
            this.plan.jobs,
            sceneIds,
            folderCharacterIds,
            this.plan.rules.defaultCount,
            this.nowIso(),
        )
        this.plan = { ...this.plan, jobs, updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
        this.scheduleBaselineRefresh()
    }

    setPairs(
        sceneIds: readonly string[],
        characterId: string | null,
        patch: {
            readonly count?: number
            readonly extraPrompt?: string
            readonly folderOverride?: string | null
        },
    ): number {
        const { jobs, updatedCount } = setPairs(
            this.plan.jobs,
            sceneIds,
            characterId,
            patch,
            this.plan.rules.defaultCount,
            { createIfMissing: true, nowIso: this.nowIso() },
        )
        this.plan = { ...this.plan, jobs, updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
        this.scheduleBaselineRefresh()
        return updatedCount
    }

    setSceneSameCount(sceneId: string, count: number): void {
        const jobs = setSceneSameCount(this.plan.jobs, sceneId, count, this.nowIso())
        this.plan = { ...this.plan, jobs, updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
    }

    adjustScenesSameCount(sceneIds: readonly string[], delta: number): void {
        const jobs = adjustScenesSameCount(this.plan.jobs, sceneIds, delta, this.nowIso())
        this.plan = { ...this.plan, jobs, updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
    }

    clearDoneJobs(): readonly ProductionJobRecord[] {
        const cleared = this.plan.jobs.filter(j => j.state === 'done')
        if (cleared.length === 0) return []
        const remaining = this.plan.jobs.filter(j => j.state !== 'done')
        const nowIso = this.nowIso()
        // If plan becomes completely empty, mint a fresh runId so the next run starts cleanly.
        if (remaining.length === 0 && !this.plan.inFlight) {
            this.plan = {
                ...createEmptyProductionPlan(createRunId(this.nowMs()), nowIso),
                rules: this.plan.rules,
            }
            this.view = 'plan'
        } else {
            const nextCleared = new Set(this.plan.clearedPairKeys)
            for (const c of cleared) nextCleared.add(c.pairKey)
            this.plan = {
                ...this.plan,
                jobs: remaining,
                clearedPairKeys: [...nextCleared],
                updatedAt: nowIso,
            }
        }
        void this.enqueuePersist(this.plan)
        this.emit()
        return cleared
    }

    restoreJobs(restored: readonly ProductionJobRecord[]): void {
        if (restored.length === 0) return
        const byKey = new Map(this.plan.jobs.map(j => [j.pairKey, j]))
        for (const job of restored) {
            if (!byKey.has(job.pairKey)) byKey.set(job.pairKey, job)
        }
        this.plan = { ...this.plan, jobs: [...byKey.values()], updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
    }

    retryJob(jobId: string): boolean {
        const target = this.plan.jobs.find(j => j.id === jobId && j.state === 'error')
        if (!target) return false
        const nowIso = this.nowIso()
        this.plan = {
            ...this.plan,
            jobs: this.plan.jobs.map(j => (
                j.id === jobId
                    ? {
                        ...j,
                        state: 'wait',
                        error: null,
                        errorKind: null,
                        diagnosticEventId: null,
                        diagnosticCode: null,
                        httpStatus: null,
                        correlationId: null,
                        attemptsOnCurrentSlot: 0,
                        updatedAt: nowIso,
                    }
                    : j
            )),
            errorStreak: 0,
            updatedAt: nowIso,
        }
        void this.enqueuePersist(this.plan)
        this.emit()
        return true
    }

    retryAllErrors(): number {
        const failedCount = this.plan.jobs.filter(j => j.state === 'error').length
        if (failedCount === 0) return 0
        const nowIso = this.nowIso()
        this.plan = {
            ...this.plan,
            jobs: this.plan.jobs.map(j => (
                j.state === 'error'
                    ? {
                        ...j,
                        state: 'wait',
                        error: null,
                        errorKind: null,
                        diagnosticEventId: null,
                        diagnosticCode: null,
                        httpStatus: null,
                        correlationId: null,
                        attemptsOnCurrentSlot: 0,
                        updatedAt: nowIso,
                    }
                    : j
            )),
            errorStreak: 0,
            updatedAt: nowIso,
        }
        void this.enqueuePersist(this.plan)
        this.emit()
        return failedCount
    }

    /** Record an external/simulated error state for a pair job (used in dev/QA fault testing). */
    recordPairDiagnosticFailure(input: {
        readonly sceneId: string
        readonly characterId: string | null
        readonly errorKind: ProductionErrorKind
        readonly message: string
        readonly diagnosticEventId?: string | null
        readonly diagnosticCode?: string | null
        readonly httpStatus?: number | null
        readonly correlationId?: string | null
    }): void {
        const nowIso = this.nowIso()
        const pairKey = makePairKey(input.sceneId, input.characterId)
        const existing = this.plan.jobs.find(j => j.pairKey === pairKey)
        const nextJobs: ProductionJobRecord[] = existing
            ? this.plan.jobs.map(j => (
                j.pairKey === pairKey
                    ? {
                        ...j,
                        state: 'error',
                        error: input.message,
                        errorKind: input.errorKind,
                        diagnosticEventId: input.diagnosticEventId ?? null,
                        diagnosticCode: input.diagnosticCode ?? null,
                        httpStatus: input.httpStatus ?? null,
                        correlationId: input.correlationId ?? null,
                        updatedAt: nowIso,
                    }
                    : j
            ))
            : [
                ...this.plan.jobs,
                {
                    id: `qa-job-${pairKey}`,
                    pairKey,
                    sceneId: input.sceneId,
                    characterId: input.characterId,
                    count: Math.max(1, this.plan.rules.defaultCount),
                    done: 0,
                    extraPrompt: '',
                    folderOverride: null,
                    state: 'error',
                    error: input.message,
                    errorKind: input.errorKind,
                    diagnosticEventId: input.diagnosticEventId ?? null,
                    diagnosticCode: input.diagnosticCode ?? null,
                    httpStatus: input.httpStatus ?? null,
                    correlationId: input.correlationId ?? null,
                    attemptsOnCurrentSlot: 1,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                },
            ]
        if (this.plan.inFlight !== null) return
        this.plan = {
            ...this.plan,
            jobs: nextJobs,
            updatedAt: nowIso,
        }
        this.view = 'run'
        this.emit()
    }

    toggleShotExcluded(input: {
        readonly imageId: string
        readonly shotRunId: string | null
        readonly pairKey: string | null
        readonly excluded: boolean
    }): void {
        this.plan = applyExcludeToggle(this.plan, {
            ...input,
            nowIso: this.nowIso(),
        })
        void this.enqueuePersist(this.plan)
        this.emit()
        if (this.plan.rules.fillMode === 'fill' && input.shotRunId !== this.plan.runId) {
            void this.refreshBaselineCounts()
        }
    }

    clearFreshForScene(sceneId: string): void {
        if (!this.plan.freshBySceneId[sceneId]) return
        const nextFresh = { ...this.plan.freshBySceneId }
        delete nextFresh[sceneId]
        this.plan = { ...this.plan, freshBySceneId: nextFresh, updatedAt: this.nowIso() }
        void this.enqueuePersist(this.plan)
        this.emit()
    }

    // ---- Baseline fill counting ----

    private resolveOutputLocation(
        ctx: ProductionLiveContext,
        job: ProductionJobRecord,
        rules: ProductionRules,
    ): {
        readonly folderId: string | null
        readonly outputDirectory: string
        readonly subfolderName: string | null
        readonly isCustomFolderOverride: boolean
        readonly targetDirectory: string
        readonly legacyDirectory: string
    } {
        const meta = ctx.sceneMeta.find(m => m.id === job.sceneId)
        const char = job.characterId ? ctx.characters.find(c => c.id === job.characterId) : null
        const sceneFolderId = meta?.folderId ?? ctx.folders[0]?.id ?? null
        const sceneDir = sceneFolderId
            ? resolveGenerationFolderDiskPath(sceneFolderId, ctx.folders, ctx.defaultOutputRoot)
            : ctx.defaultOutputRoot

        const customOverride = job.folderOverride?.trim() || null
        const baseDir = customOverride ?? sceneDir
        let subfolderName: string | null = null
        if (rules.subfolderMode === 'character') {
            subfolderName = sanitizeSubfolderSegment(char?.name ?? '씬 그대로', '씬 그대로')
        } else if (rules.subfolderMode === 'scene' && customOverride) {
            // Everywhere else the Scene folder is already part of the path.
            subfolderName = sanitizeSubfolderSegment(meta?.name ?? job.sceneId, 'scene')
        }

        const target = resolveSceneOutputTarget({
            sceneOutputs: ctx.state.sceneOutputs,
            sceneId: job.sceneId,
            sceneName: meta?.name ?? job.sceneId,
            parentFolderId: sceneFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
            parentDirectory: baseDir,
            folderPaths: generationFolderDiskPaths(ctx.folders, ctx.defaultOutputRoot),
            childSegment: subfolderName,
            exactDirectory: customOverride !== null,
            at: new Date(this.nowIso()),
            allowOverwrite: false,
        })
        const legacySegment = rules.subfolderMode === 'scene'
            ? sanitizeSubfolderSegment(meta?.name ?? job.sceneId, 'scene')
            : subfolderName
        return {
            folderId: sceneFolderId,
            outputDirectory: baseDir,
            subfolderName,
            isCustomFolderOverride: Boolean(customOverride),
            targetDirectory: target.directory,
            legacyDirectory: legacySegment ? joinDiskPath(baseDir, legacySegment) : baseDir,
        }
    }

    async refreshBaselineCounts(): Promise<Readonly<Record<string, number>>> {
        if (!this.baselineCounter || this.plan.rules.fillMode !== 'fill') {
            return this.plan.baselineExistingByPair
        }
        const seq = ++this.baselineRefreshSeq
        const ctx = this.contextProvider.getLiveContext()
        const items: ProductionBaselineQueryItem[] = this.plan.jobs.map(job => {
            const loc = this.resolveOutputLocation(ctx, job, this.plan.rules)
            return {
                pairKey: job.pairKey,
                sceneId: job.sceneId,
                characterId: job.characterId,
                folderId: loc.folderId,
                targetDirectory: loc.targetDirectory,
                legacyDirectory: loc.legacyDirectory,
            }
        })
        const counts = await this.baselineCounter.countExistingForPairs(
            items,
            this.plan.runId,
            this.plan.clearedPairKeys,
        )
        // Discard stale out-of-order response if a newer refresh already started.
        if (seq !== this.baselineRefreshSeq) return this.plan.baselineExistingByPair
        this.plan = {
            ...this.plan,
            baselineExistingByPair: counts,
            updatedAt: this.nowIso(),
        }
        void this.enqueuePersist(this.plan)
        this.emit()
        return counts
    }

    // ---- Start / Consent / Pause ----

    private resolvePlanPricingBasis(ctx: ProductionLiveContext): string {
        const bases = new Set<string>()
        const seenScenes = new Set<string>()
        for (const job of this.plan.jobs) {
            if (job.state === 'done' || seenScenes.has(job.sceneId)) continue
            seenScenes.add(job.sceneId)
            const scene = ctx.scenes[job.sceneId]
            if (!scene) continue
            const effective = resolveEffectiveSceneParts(ctx.state, scene)
            bases.add(resolveAnlasPricingBasis({
                model: effective.settings.model,
                activeCredentialsAreOpus: ctx.activeCredentialsAreOpus,
                v5OpusAllowanceAvailable: ctx.v5OpusAllowanceAvailable,
            }))
        }
        if (bases.size === 0) {
            return resolveAnlasPricingBasis({
                model: ctx.state.shared.settings.model,
                activeCredentialsAreOpus: ctx.activeCredentialsAreOpus,
                v5OpusAllowanceAvailable: ctx.v5OpusAllowanceAvailable,
            })
        }
        return [...bases].sort().join('|')
    }

    private buildConsentPrompt(
        ctx: ProductionLiveContext,
        reason: ProductionConsentPrompt['reason'],
        isReconsent: boolean,
        nextSlotAnlas = 0,
        overridePairCost?: { readonly jobId: string; readonly pairKey: string; readonly actualAnlas: number },
    ): ProductionConsentPrompt {
        const rawPerPair = this.computePerPairCosts(ctx, this.plan.jobs, this.plan.rules)
        const perPairCost: Record<string, number> = { ...rawPerPair }
        if (overridePairCost) {
            perPairCost[overridePairCost.pairKey] = Math.max(
                perPairCost[overridePairCost.pairKey] ?? 0,
                overridePairCost.actualAnlas,
            )
        }
        const stats = computeProductionStats({
            jobs: this.plan.jobs,
            rules: this.plan.rules,
            baselineExistingByPair: this.plan.baselineExistingByPair,
            perPairCostAnlas: perPairCost,
            recentShots: this.plan.recentShots,
            avgMsPerImage: this.avgMsPerImage,
        })
        const pairCostsByJobId: Record<string, number> = {}
        for (const job of this.plan.jobs) {
            pairCostsByJobId[job.id] = perPairCost[job.pairKey] ?? 0
        }
        if (overridePairCost) {
            pairCostsByJobId[overridePairCost.jobId] = Math.max(
                pairCostsByJobId[overridePairCost.jobId] ?? 0,
                overridePairCost.actualAnlas,
            )
        }
        const spent = this.plan.consent?.spentAnlas ?? 0
        return {
            reason,
            isReconsent,
            totalRemainingImages: stats.runnableLeft,
            remainingTotalAnlas: stats.totalCostAnlas,
            projectedTotalAnlas: spent + stats.totalCostAnlas,
            approvedTotalAnlas: this.plan.consent?.approvedTotalAnlas ?? 0,
            nextSlotAnlas: overridePairCost ? Math.max(nextSlotAnlas, overridePairCost.actualAnlas) : nextSlotAnlas,
            pricingBasis: this.resolvePlanPricingBasis(ctx),
            pairCostsSnapshot: pairCostsByJobId,
        }
    }

    dismissPendingConsent(): void {
        if (!this.pendingConsent) return
        this.pendingConsent = null
        this.emit()
    }

    async approveConsentAndStart(): Promise<{ readonly started: boolean; readonly needsConsent: boolean }> {
        const ctx = this.contextProvider.getLiveContext()
        const prompt = this.pendingConsent ?? this.buildConsentPrompt(ctx, 'no-consent', false)
        const nowIso = this.nowIso()
        const prevSpent = this.plan.consent?.runId === this.plan.runId ? this.plan.consent.spentAnlas : 0
        const nextConsent: ProductionConsentRecord = {
            runId: this.plan.runId,
            approvedTotalAnlas: prevSpent + prompt.remainingTotalAnlas,
            spentAnlas: prevSpent,
            approvedPerPairAnlas: prompt.pairCostsSnapshot,
            pricingBasis: prompt.pricingBasis,
            approvedAt: nowIso,
        }
        this.pendingConsent = null
        this.plan = {
            ...this.plan,
            consent: nextConsent,
            updatedAt: nowIso,
        }
        await this.enqueuePersist(this.plan)
        return this.start({ skipConsentPrompt: false, requireExplicitConfirmIfPaid: false })
    }

    async start(options?: {
        readonly skipConsentPrompt?: boolean
        /** Safety guard when resuming paused paid run from a non-image screen via Ctrl+Enter. */
        readonly requireExplicitConfirmIfPaid?: boolean
    }): Promise<{ readonly started: boolean; readonly needsConsent: boolean }> {
        // Wait for startup hydration before reading/mutating plan.
        if (this.hydratePromise) {
            await this.hydratePromise
        }
        // If currently stopping mid-slot (or draining a recovered active job), resume seamlessly.
        if (this.running && this.stopping) {
            if (this.foregroundGuard) {
                const fg = this.foregroundGuard.getSnapshot()
                if (fg.outcomeUnknownIntent !== null) {
                    this.emitEvent({
                        type: 'notice',
                        title: '직전 생성 결과 확인이 필요해요',
                        description: '상단 안내 배너에서 확인한 뒤 다시 시작해 주세요.',
                        variant: 'destructive',
                    })
                    return { started: false, needsConsent: false }
                }
                if (!fg.isForeground) {
                    return { started: false, needsConsent: false }
                }
                if (fg.pauseReason === 'background') {
                    this.foregroundGuard.dismissBanner()
                }
                this.foregroundGuard.notifyManualResume()
            }
            this.stopping = false
            this.emit()
            this.foregroundGuard?.refreshKeepScreenOn()
            return { started: true, needsConsent: false }
        }
        if (this.running || this.starting || this.loopPromise || this.drainPromise) {
            return { started: true, needsConsent: false }
        }
        if (this.foregroundGuard) {
            const fg = this.foregroundGuard.getSnapshot()
            if (fg.outcomeUnknownIntent !== null) {
                this.emitEvent({
                    type: 'notice',
                    title: '직전 생성 결과 확인이 필요해요',
                    description: '상단 안내 배너에서 확인한 뒤 다시 시작해 주세요.',
                    variant: 'destructive',
                })
                return { started: false, needsConsent: false }
            }
            if (!fg.isForeground) {
                return { started: false, needsConsent: false }
            }
        }
        // Synchronous mutex prevents concurrent start() calls from launching duplicate loops across awaits.
        this.starting = true
        try {
            if (this.plan.rules.fillMode === 'fill') {
                await this.refreshBaselineCounts()
            }

            const ctx = this.contextProvider.getLiveContext()
            const sceneOrder = ctx.sceneMeta.map(m => m.id)
            const charOrder = ctx.characters.map(c => c.id)

            // Check if there is a paused spooled job waiting to be resumed first.
            const hasSpooledPaused = Boolean(this.plan.inFlight?.spooledPaused)
            const nextJob = selectNextRunnableJob(
                this.plan.jobs,
                this.plan.rules,
                sceneOrder,
                charOrder,
                this.plan.baselineExistingByPair,
            )
            if (!hasSpooledPaused && !nextJob) {
                let changed = false
                const nowIso = this.nowIso()
                const completedJobs = this.plan.jobs.map(job => {
                    if (job.state === 'wait' && getJobRemainingCount(job, this.plan.rules, this.plan.baselineExistingByPair) <= 0) {
                        changed = true
                        return { ...job, state: 'done' as const, updatedAt: nowIso }
                    }
                    return job
                })
                if (changed) {
                    this.plan = { ...this.plan, jobs: completedJobs, updatedAt: nowIso }
                    await this.enqueuePersist(this.plan)
                    this.emit()
                }
                return { started: false, needsConsent: false }
            }

            // Whole-plan Anlas consent check before launching loop.
            const perPairCost = this.computePerPairCosts(ctx, this.plan.jobs, this.plan.rules)
            const stats = computeProductionStats({
                jobs: this.plan.jobs,
                rules: this.plan.rules,
                baselineExistingByPair: this.plan.baselineExistingByPair,
                perPairCostAnlas: perPairCost,
                recentShots: this.plan.recentShots,
                avgMsPerImage: this.avgMsPerImage,
            })
            const pricingBasis = this.resolvePlanPricingBasis(ctx)
            const nextJobCost = nextJob ? (perPairCost[nextJob.pairKey] ?? 0) : 0
            const reconsent = nextJob
                ? evaluateProductionReconsent({
                    consent: this.plan.consent?.runId === this.plan.runId ? this.plan.consent : null,
                    pairJobId: nextJob.id,
                    nextSlotAnlas: nextJobCost,
                    remainingTotalAnlas: stats.totalCostAnlas,
                    currentPricingBasis: pricingBasis,
                })
                : { required: false, reason: 'none' as const }

            const mustAskConsent = !options?.skipConsentPrompt && (
                reconsent.required
                || (Boolean(options?.requireExplicitConfirmIfPaid) && stats.totalCostAnlas > 0)
            )
            if (mustAskConsent) {
                this.pendingConsent = this.buildConsentPrompt(
                    ctx,
                    reconsent.required ? reconsent.reason : 'no-consent',
                    reconsent.required && Boolean(this.plan.consent),
                    nextJobCost,
                )
                this.emit()
                return { started: false, needsConsent: true }
            }

            if (!this.plan.consent || this.plan.consent.runId !== this.plan.runId) {
                const pairCostsByJobId: Record<string, number> = {}
                for (const job of this.plan.jobs) {
                    pairCostsByJobId[job.id] = perPairCost[job.pairKey] ?? 0
                }
                this.plan = {
                    ...this.plan,
                    consent: {
                        runId: this.plan.runId,
                        approvedTotalAnlas: stats.totalCostAnlas,
                        spentAnlas: 0,
                        approvedPerPairAnlas: pairCostsByJobId,
                        pricingBasis,
                        approvedAt: this.nowIso(),
                    },
                    updatedAt: this.nowIso(),
                }
                await this.enqueuePersist(this.plan)
            }

            if (this.running || this.loopPromise) {
                return { started: true, needsConsent: false }
            }

            if (this.foregroundGuard) {
                if (this.foregroundGuard.getSnapshot().pauseReason === 'background') {
                    this.foregroundGuard.dismissBanner()
                }
                this.foregroundGuard.registerRunner(this.mobileRunner)
                this.foregroundGuard.notifyManualResume()
            }

            this.pendingConsent = null
            this.running = true
            this.stopping = false
            this.nextSlotAtMs = null
            this.view = 'run'
            this.emit()
            this.foregroundGuard?.refreshKeepScreenOn()

            this.loopPromise = this.runLoop()
                .catch(error => {
                    const curStats = this.getSnapshot().stats
                    this.foregroundGuard?.notifyErrorPaused(curStats.done, curStats.total)
                    this.emitEvent({
                        type: 'paused-error',
                        title: '예기치 않은 오류로 생산을 일시정지했어요',
                        description: error instanceof Error ? error.message : String(error),
                        variant: 'destructive',
                    })
                    throw error
                })
                .finally(() => {
                    this.loopPromise = null
                    this.delayController = null
                    this.nextSlotAtMs = null
                    this.running = false
                    this.stopping = false
                    this.emit()
                    this.foregroundGuard?.refreshKeepScreenOn()
                })
            return { started: true, needsConsent: false }
        } finally {
            this.starting = false
        }
    }

    /**
     * Decision 10 pause: finishes the single in-flight image and saves it before stopping.
     * Never aborts an already-dispatched HTTP request.
     */
    pause(options?: { readonly reason?: 'manual' | 'background' }): boolean {
        if (!this.running || this.stopping) return false
        if (this.nextSlotAtMs !== null) {
            // Waiting between images -> stop immediately.
            this.stopping = true
            this.nextSlotAtMs = null
            this.delayController?.abort()
            this.emit()
            if (options?.reason !== 'background') {
                this.foregroundGuard?.notifyManualPause()
            } else {
                this.foregroundGuard?.refreshKeepScreenOn()
            }
            return true
        }
        this.stopping = true
        this.emit()
        if (options?.reason !== 'background') {
            this.foregroundGuard?.notifyManualPause()
        } else {
            this.foregroundGuard?.refreshKeepScreenOn()
        }
        return true
    }

    /** Waits for the active loop (if any) to terminate — used by tests and graceful shutdown. */
    async waitUntilIdle(): Promise<void> {
        if (this.hydratePromise) await this.hydratePromise
        if (this.drainPromise) await this.drainPromise
        if (this.loopPromise) await this.loopPromise
        await this.flushPersistence()
    }

    // ---- Main dispatch loop ----

    private async runLoop(): Promise<void> {
        while (this.running && !this.stopping) {
            // 1. If a paused spooled output exists, resume THAT exact job first (never create a duplicate paid job).
            if (this.plan.inFlight?.spooledPaused) {
                const binding = this.plan.inFlight
                const outcome = await this.executor.resumeSpooledBatch(binding.queueBatchId, binding.queueJobId, {
                    runId: binding.runId,
                    jobKey: binding.pairKey,
                    estimatedAnlas: binding.estimatedAnlas,
                })
                const shouldContinue = await this.handleSlotOutcome(binding, outcome, { drainOnly: false })
                if (!shouldContinue) return
                continue
            }

            // 2. Refresh live context before every single slot so mid-run scene/character/auth edits apply immediately.
            const ctx = this.contextProvider.getLiveContext()
            const sceneOrder = ctx.sceneMeta.map(m => m.id)
            const charOrder = ctx.characters.map(c => c.id)

            // Mark any waiting jobs already satisfied by fillMode as done.
            const satisfiedIds = this.plan.jobs
                .filter(j => j.state === 'wait' && getJobRemainingCount(j, this.plan.rules, this.plan.baselineExistingByPair) <= 0)
                .map(j => j.id)
            if (satisfiedIds.length > 0) {
                const nowIso = this.nowIso()
                const satSet = new Set(satisfiedIds)
                this.plan = {
                    ...this.plan,
                    jobs: this.plan.jobs.map(j => (satSet.has(j.id) ? { ...j, state: 'done', updatedAt: nowIso } : j)),
                    updatedAt: nowIso,
                }
                await this.enqueuePersist(this.plan)
                this.emit()
            }

            const nextJob = selectNextRunnableJob(
                this.plan.jobs,
                this.plan.rules,
                sceneOrder,
                charOrder,
                this.plan.baselineExistingByPair,
            )

            if (!nextJob) {
                const stats = this.getSnapshot().stats
                if (stats.errors === 0 && stats.done > 0) {
                    this.foregroundGuard?.notifyGenerationCompleted(stats.done, stats.total)
                    this.emitEvent({
                        type: 'completed',
                        title: `대량 생산을 완료했어요 (${stats.done.toLocaleString('ko-KR')}장)`,
                        description: '기록의 대기열 결과에서 바로 검수할 수 있어요.',
                        completedCount: stats.done,
                    })
                } else if (stats.errors > 0) {
                    this.foregroundGuard?.notifyErrorPaused(stats.done, stats.total)
                    this.emitEvent({
                        type: 'paused-error',
                        title: `오류 ${stats.errors.toLocaleString('ko-KR')}건을 남기고 생산을 마쳤어요`,
                        description: '진행 보기의 오류 목록에서 고치거나 다시 시도할 수 있어요.',
                        variant: 'destructive',
                    })
                }
                return
            }

            // 3. Validate live scene & character exist.
            const scene = ctx.scenes[nextJob.sceneId]
            if (!scene) {
                await this.markJobError(nextJob.id, 'missing-scene', '이 조합의 씬을 찾을 수 없어요 (삭제됨)')
                const curStats = this.getSnapshot().stats
                this.foregroundGuard?.notifyErrorPaused(curStats.done, curStats.total)
                this.emitEvent({
                    type: 'paused-error',
                    title: '씬이 삭제되어 생산을 일시정지했어요',
                    variant: 'destructive',
                })
                return
            }
            const swapChar = nextJob.characterId
                ? (ctx.characters.find(c => c.id === nextJob.characterId) ?? null)
                : null
            if (nextJob.characterId && !swapChar) {
                await this.markJobError(nextJob.id, 'missing-character', '이 조합의 캐릭터를 찾을 수 없어요 (삭제됨)')
                const curStats = this.getSnapshot().stats
                this.foregroundGuard?.notifyErrorPaused(curStats.done, curStats.total)
                this.emitEvent({
                    type: 'paused-error',
                    title: '캐릭터가 삭제되어 생산을 일시정지했어요',
                    variant: 'destructive',
                })
                return
            }

            // 4. Mid-run Anlas re-consent guard BEFORE creating queue job.
            const perPairCost = this.computePerPairCosts(ctx, this.plan.jobs, this.plan.rules)
            const nextSlotAnlas = perPairCost[nextJob.pairKey] ?? 0
            const stats = computeProductionStats({
                jobs: this.plan.jobs,
                rules: this.plan.rules,
                baselineExistingByPair: this.plan.baselineExistingByPair,
                perPairCostAnlas: perPairCost,
                recentShots: this.plan.recentShots,
                avgMsPerImage: this.avgMsPerImage,
            })
            const pricingBasis = this.resolvePlanPricingBasis(ctx)
            const reconsent = evaluateProductionReconsent({
                consent: this.plan.consent?.runId === this.plan.runId ? this.plan.consent : null,
                pairJobId: nextJob.id,
                nextSlotAnlas,
                remainingTotalAnlas: stats.totalCostAnlas,
                currentPricingBasis: pricingBasis,
            })
            if (reconsent.required) {
                this.pendingConsent = this.buildConsentPrompt(ctx, reconsent.reason, true, nextSlotAnlas)
                this.emitEvent({
                    type: 'paused-reconsent',
                    title: '예상 Anlas 비용이 바뀌어 생산을 일시정지했어요',
                    description: '바뀐 비용을 확인하고 다시 동의하면 이어서 생성해요.',
                })
                this.emit()
                return
            }

            // 5. Phase 1: persist inFlight BEFORE enqueue (separate slotSeq vs monotonic nextAttemptSeq!).
            const seqState = this.plan.pairSequences[nextJob.pairKey] ?? {
                nextSlotSeq: 0,
                lastRecordedSlotSeq: -1,
                nextAttemptSeq: 0,
                seedOffset: 0,
            }
            const slotSeq = seqState.nextSlotSeq
            const attemptSeq = seqState.nextAttemptSeq
            const identity = makeQueueJobIdentity(this.plan.runId, nextJob.pairKey, slotSeq, attemptSeq)
            const intentRequestId = identity.queueJobId
            if (this.foregroundGuard) {
                const sceneLabel = ctx.sceneMeta.find(m => m.id === nextJob.sceneId)?.name ?? '씬'
                const charLabel = swapChar ? swapChar.name : '씬 그대로'
                const accepted = this.foregroundGuard.tryBeginDispatchIntent({
                    requestId: intentRequestId,
                    path: 'production',
                    label: `${sceneLabel} × ${charLabel}`,
                    startedAtMs: this.nowMs(),
                })
                if (!accepted) {
                    this.stopping = true
                    if (this.foregroundGuard.getSnapshot().isForeground) {
                        this.emitEvent({
                            type: 'notice',
                            title: '다른 생성 작업이 진행 중이어서 생산을 잠시 멈췄어요',
                            description: '진행 중인 1장이 완료된 뒤 다시 이어서 생성해 주세요.',
                        })
                    }
                    this.emit()
                    return
                }
            }
            const nowIso = this.nowIso()
            const approvedSlotAnlas = Math.max(
                nextSlotAnlas,
                this.plan.consent?.approvedPerPairAnlas[nextJob.id] ?? 0,
            )
            const binding: ProductionInFlightBinding = {
                runId: this.plan.runId,
                pairJobId: nextJob.id,
                pairKey: nextJob.pairKey,
                sceneId: nextJob.sceneId,
                characterId: nextJob.characterId,
                slotSeq,
                attemptSeq,
                slotKey: identity.slotKey,
                queueJobId: identity.queueJobId,
                queueBatchId: identity.queueBatchId,
                idempotencyKey: identity.idempotencyKey,
                estimatedAnlas: approvedSlotAnlas,
                dispatchedAt: nowIso,
                spooledPaused: false,
            }

            let intentOutcome: 'saved' | 'failed' | 'outcome_unknown' = 'failed'
            let outcome: ProductionSlotDispatchOutcome
            try {
                this.plan = {
                    ...this.plan,
                    pairSequences: {
                        ...this.plan.pairSequences,
                        [nextJob.pairKey]: {
                            ...seqState,
                            nextAttemptSeq: attemptSeq + 1,
                        },
                    },
                    jobs: this.plan.jobs.map(j => (
                        j.id === nextJob.id
                            ? {
                                ...j,
                                state: 'run',
                                error: null,
                                errorKind: null,
                                diagnosticEventId: null,
                                diagnosticCode: null,
                                httpStatus: null,
                                correlationId: null,
                                updatedAt: nowIso,
                            }
                            : j
                    )),
                    inFlight: binding,
                    updatedAt: nowIso,
                }
                await this.enqueuePersist(this.plan)
                this.emit()

                if (this.onAfterPersistInFlight) {
                    await this.onAfterPersistInFlight(binding)
                }

                // 6. Phase 2: dispatch 1 live-snapshot slot.
                const loc = this.resolveOutputLocation(ctx, nextJob, this.plan.rules)
                const baselineForSeed = this.plan.rules.fillMode === 'fill'
                    ? (this.plan.baselineExistingByPair[nextJob.pairKey] ?? 0)
                    : 0
                const effectiveSeedOffset = baselineForSeed + seqState.seedOffset

                try {
                    outcome = await this.executor.dispatchSlot({
                        runId: this.plan.runId,
                        job: nextJob,
                        inFlight: binding,
                        seedOffset: effectiveSeedOffset,
                        rules: this.plan.rules,
                        approvedAnlas: approvedSlotAnlas,
                        approvedAt: this.plan.consent?.approvedAt ?? nowIso,
                        liveContext: ctx,
                        outputDirectory: loc.outputDirectory,
                        subfolderName: loc.subfolderName,
                        isCustomFolderOverride: loc.isCustomFolderOverride,
                        folderId: loc.folderId,
                    })
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error)
                    const errorKind = classifyThrownDispatchError(message)
                    outcome = errorKind === 'consent-mismatch'
                        ? { kind: 'consent-mismatch', message }
                        : { kind: 'failed', errorKind, message, billingConfirmed: false }
                }

                if (outcome.kind === 'succeeded') {
                    intentOutcome = 'saved'
                } else if (outcome.kind === 'failed' && outcome.errorKind === 'provider-outcome-unknown') {
                    intentOutcome = 'outcome_unknown'
                } else {
                    intentOutcome = 'failed'
                }
            } finally {
                if (this.foregroundGuard) {
                    this.foregroundGuard.settleDispatchIntent(intentRequestId, intentOutcome)
                }
            }

            if (outcome.kind === 'succeeded' && this.onBeforePersistCompletion) {
                await this.onBeforePersistCompletion(binding)
            }

            // 7. Phase 3: record outcome & enforce stopping/retry/error-streak/delay rules.
            const shouldContinue = await this.handleSlotOutcome(binding, outcome, { drainOnly: false })
            if (!shouldContinue) return

            if (this.stopping) return

            // 8. Apply inter-image delay before next slot (only if another runnable slot remains).
            const nextCtx = this.contextProvider.getLiveContext()
            const hasMore = selectNextRunnableJob(
                this.plan.jobs,
                this.plan.rules,
                nextCtx.sceneMeta.map(m => m.id),
                nextCtx.characters.map(c => c.id),
                this.plan.baselineExistingByPair,
            ) !== null
            if (!hasMore) continue

            const delayMs = this.computeInterImageDelayMs(this.plan.rules)
            if (delayMs > 0) {
                this.nextSlotAtMs = this.nowMs() + delayMs
                this.delayController = new AbortController()
                this.emit()
                await this.sleepFn(delayMs, this.delayController.signal)
                this.nextSlotAtMs = null
                this.delayController = null
                this.emit()
            }
        }
    }

    private computeInterImageDelayMs(rules: ProductionRules): number {
        if (rules.delayMode === 'fixed') return Math.max(0, rules.delayFixedSec) * 1_000
        if (rules.delayMode === 'random') {
            const min = Math.max(0, rules.delayRandomMinSec)
            const max = Math.max(min, rules.delayRandomMaxSec)
            const sec = min + this.randomFn() * (max - min)
            return Math.round(sec * 1_000)
        }
        return 0
    }

    private buildRecentShot(
        sceneId: string,
        characterId: string | null,
        pairKey: string,
        outcome: { readonly imageId: string | null; readonly thumbUrl: string | null; readonly createdAt: number },
    ): ProductionRecentShot | null {
        if (!outcome.imageId) return null
        const ctx = this.contextProvider.getLiveContext()
        const sceneName = ctx.sceneMeta.find(m => m.id === sceneId)?.name ?? '씬'
        const charName = characterId
            ? (ctx.characters.find(c => c.id === characterId)?.name ?? '캐릭터')
            : '씬 그대로'
        return {
            imageId: outcome.imageId,
            sceneId,
            characterId,
            pairKey,
            label: `${sceneName} × ${charName}`,
            thumbUrl: outcome.thumbUrl,
            createdAt: outcome.createdAt,
            excluded: false,
        }
    }

    private async handleSlotOutcome(
        binding: ProductionInFlightBinding,
        outcome: ProductionSlotDispatchOutcome,
        options: { readonly drainOnly: boolean },
    ): Promise<boolean> {
        const nowIso = this.nowIso()

        if (outcome.kind === 'succeeded') {
            const ctx = this.contextProvider.getLiveContext()
            const historyWatchingScene = ctx.isHistoryOpenForScene?.(binding.sceneId) ?? false
            const shot = this.buildRecentShot(binding.sceneId, binding.characterId, binding.pairKey, outcome)
            this.plan = recordSlotCompletion(this.plan, {
                pairKey: binding.pairKey,
                slotSeq: binding.slotSeq,
                spentAnlas: outcome.spentAnlas,
                shot,
                markFresh: !historyWatchingScene,
                nowIso,
            })
            await this.enqueuePersist(this.plan)
            this.emit()
            return !options.drainOnly && !this.stopping
        }

        if (outcome.kind === 'spooled-paused') {
            this.plan = {
                ...this.plan,
                inFlight: { ...binding, spooledPaused: true },
                jobs: this.plan.jobs.map(j => (
                    j.pairKey === binding.pairKey
                        ? { ...j, state: 'error', error: outcome.message, errorKind: 'spooled-paused', updatedAt: nowIso }
                        : j
                )),
                updatedAt: nowIso,
            }
            await this.enqueuePersist(this.plan)
            const curStats = this.getSnapshot().stats
            this.foregroundGuard?.notifyErrorPaused(curStats.done, curStats.total)
            this.emitEvent({
                type: 'paused-error',
                title: '저장 오류로 생산을 일시정지했어요',
                description: '이미 생성된 결과는 보관 중이에요. 다시 시도하면 과금 없이 저장만 이어가요.',
                variant: 'destructive',
            })
            this.emit()
            return false
        }

        if (outcome.kind === 'consent-mismatch') {
            const ctx = this.contextProvider.getLiveContext()
            this.plan = {
                ...this.plan,
                jobs: this.plan.jobs.map(j => (
                    j.pairKey === binding.pairKey && j.state === 'run'
                        ? { ...j, state: 'wait', updatedAt: nowIso }
                        : j
                )),
                inFlight: null,
                updatedAt: nowIso,
            }
            await this.enqueuePersist(this.plan)
            this.pendingConsent = this.buildConsentPrompt(
                ctx,
                'pricing-basis-changed',
                true,
                outcome.actualSlotAnlas ?? binding.estimatedAnlas,
                outcome.actualSlotAnlas !== undefined
                    ? { jobId: binding.pairJobId, pairKey: binding.pairKey, actualAnlas: outcome.actualSlotAnlas }
                    : undefined,
            )
            this.emitEvent({
                type: 'paused-reconsent',
                title: '요금 기준이 바뀌어 생산을 일시정지했어요',
                description: '예상 Anlas를 다시 확인하고 동의해 주세요.',
            })
            this.emit()
            return false
        }

        // outcome.kind === 'failed'
        const nextConsent = outcome.billingConfirmed && this.plan.consent
            ? { ...this.plan.consent, spentAnlas: this.plan.consent.spentAnlas + binding.estimatedAnlas }
            : this.plan.consent

        const currentJob = findJobByPair(this.plan.jobs, binding.sceneId, binding.characterId)
        const nextAttempts = (currentJob?.attemptsOnCurrentSlot ?? binding.attemptSeq) + 1
        const canRetry = !options.drainOnly
            && !this.stopping
            && isRetryableTransientError(outcome.errorKind)
            && !isFatalStopQueueError(outcome.errorKind)
            && nextAttempts <= this.plan.rules.retryPerJob

        if (canRetry) {
            this.plan = {
                ...this.plan,
                jobs: this.plan.jobs.map(j => (
                    j.pairKey === binding.pairKey
                        ? {
                            ...j,
                            state: 'wait',
                            error: outcome.message,
                            errorKind: outcome.errorKind,
                            attemptsOnCurrentSlot: nextAttempts,
                            updatedAt: nowIso,
                        }
                        : j
                )),
                inFlight: null,
                consent: nextConsent,
                updatedAt: nowIso,
            }
            await this.enqueuePersist(this.plan)
            this.emit()
            return true
        }

        const nextStreak = this.plan.errorStreak + 1
        const mustPause = options.drainOnly
            || this.stopping
            || isFatalStopQueueError(outcome.errorKind)
            || outcome.errorKind === 'concurrent-generation'
            || nextStreak >= this.plan.rules.pauseOnErrorStreak

        this.plan = {
            ...this.plan,
            jobs: this.plan.jobs.map(j => (
                j.pairKey === binding.pairKey
                    ? {
                        ...j,
                        state: 'error',
                        error: outcome.message,
                        errorKind: outcome.errorKind,
                        diagnosticEventId: outcome.diagnosticEventId ?? null,
                        diagnosticCode: outcome.diagnosticCode ?? null,
                        httpStatus: outcome.httpStatus ?? null,
                        correlationId: outcome.correlationId ?? null,
                        attemptsOnCurrentSlot: nextAttempts,
                        updatedAt: nowIso,
                    }
                    : j
            )),
            inFlight: null,
            consent: nextConsent,
            errorStreak: nextStreak,
            updatedAt: nowIso,
        }
        await this.enqueuePersist(this.plan)

        if (mustPause && !this.stopping && !options.drainOnly) {
            const curStats = this.getSnapshot().stats
            this.foregroundGuard?.notifyErrorPaused(curStats.done, curStats.total)
            const guidance = resolveGuidanceForProductionError(outcome.errorKind, outcome.diagnosticCode)
            const title = outcome.errorKind === 'insufficient-anlas'
                ? 'Anlas가 부족해 생산을 멈췄어요'
                : outcome.errorKind === 'authentication'
                    ? 'NovelAI 인증에 실패해 생산을 멈췄어요'
                    : outcome.errorKind === 'concurrent-generation'
                        ? '다른 곳에서 생성이 진행 중이라 일시정지했어요'
                        : nextStreak >= this.plan.rules.pauseOnErrorStreak
                            ? `연속 오류 ${nextStreak}회로 생산을 일시정지했어요`
                            : guidance.title
            this.emitEvent({
                type: 'paused-error',
                title,
                description: guidance.cause,
                variant: 'destructive',
            })
        }
        this.emit()
        return !mustPause
    }

    private async markJobError(jobId: string, errorKind: ProductionErrorKind, message: string): Promise<void> {
        const nowIso = this.nowIso()
        this.plan = {
            ...this.plan,
            jobs: this.plan.jobs.map(j => (
                j.id === jobId ? { ...j, state: 'error', error: message, errorKind, updatedAt: nowIso } : j
            )),
            inFlight: null,
            updatedAt: nowIso,
        }
        await this.enqueuePersist(this.plan)
        this.emit()
    }
}

export function classifyThrownDispatchError(message: string): ProductionErrorKind {
    if (/pricing.*changed|consent.*(?:exceeded|expired|mismatch)|re-?consent|승인된 anlas|예상 비용.*승인|예상 anlas.*바뀌/i.test(message)) return 'consent-mismatch'
    if (/\b(?:http\s*)?402\b|insufficient.*anlas|anlas.*부족/i.test(message)) return 'insufficient-anlas'
    if (/\b(?:http\s*)?401\b|authentication failed|인증에 실패|토큰/i.test(message)) return 'authentication'
    if (/\b(?:http\s*)?429\b|rate.?limit/i.test(message)) return 'rate-limited'
    if (/\b(?:http\s*)?409\b|concurrent/i.test(message)) return 'concurrent-generation'
    if (/원본 이미지|자산을 찾지 못|사전 인코딩이 없/i.test(message)) return 'missing-reference'
    if (/enospc|disk\s*full|폴더 경로|storage/i.test(message)) return 'local-io'
    if (/\btimeout\b|timed out/i.test(message)) return 'timeout'
    if (/\bnetwork\b|failed to fetch|\boffline\b/i.test(message)) return 'network'
    return 'fatal'
}

export function getPairKeyFor(sceneId: string, characterId: string | null): string {
    return makePairKey(sceneId, characterId)
}
