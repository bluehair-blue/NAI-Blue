import { evaluateQueueRetry } from '@/domain/queue/retry-policy'
import { isTerminalJobState } from '@/domain/queue/state-machine'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import type { QueueTokenSlot } from '@/application/queue/queue-token-provider'
import {
    isQueueCancelReason,
    type GenerationAttempt,
    type GenerationJob,
    type GenerationJobProgress,
    type GenerationWorkflow,
    type QueueArtifactReference,
    type QueueBlockReason,
    type QueueCancelReason,
    type QueueFailureKind,
    type OutputReservation,
} from '@/domain/queue/types'
import type { ProviderAttemptEvidence } from '@/domain/queue/provider-result'
import type { IndexedDBQueueRepository } from './indexeddb-queue-repository'
import { queueLivePreview } from './queue-live-preview'

export interface QueueExecutorContext {
    /** Storage-only resumes consume a verified spool and must never dispatch Provider transport. */
    readonly executionMode: 'provider' | 'storage-only'
    readonly tokenSlotId: string
    readonly token: string
    /** Present on current runtime leases; absent only in legacy test/provider adapters. */
    readonly activeCredentialsAreOpus?: boolean
    /** True only when V5 Opus allowance has been verified as still available. */
    readonly v5OpusAllowanceAvailable?: boolean
    readonly signal: AbortSignal
    readonly providerAttempt: GenerationAttempt
    canCommit(): boolean
    updateProgress(stage: string, current: number, total: number): Promise<void>
    /** Transient Provider frame; never persisted with durable progress. */
    reportPreview?(preview: string | undefined): void
    bindOutput(transactionId: string, artifactReference: QueueArtifactReference): Promise<void>
    commitOutput(transactionId: string, artifactReference: QueueArtifactReference): Promise<void>
    getOutputReservation?(reservationId: string): Promise<OutputReservation | null>
    transitionOutputReservation?(input: {
        reservationId: string
        owner: Pick<OutputReservation, 'batchId' | 'jobId' | 'directoryIdentity' | 'relativePath'>
        expectedState: OutputReservation['state']
        expectedVersion?: number
        state: OutputReservation['state']
    }): Promise<OutputReservation>
    recordProviderTransition(
        nextEvidence: ProviderAttemptEvidence,
        options?: {
            diagnosticEventId?: string | null
            blockReason?: Extract<QueueBlockReason, 'provider-outcome-unknown' | 'provider-result-lost'>
        },
    ): Promise<GenerationAttempt>
    requeueSpooledResult(options?: {
        diagnosticEventId?: string | null
        readyAt?: string
        pauseReason?: 'local-io' | 'compatibility' | 'fatal'
    }): Promise<void>
}

export interface DurableQueueJobExecutor {
    execute(job: GenerationJob, context: QueueExecutorContext): Promise<void>
}

export class QueueExecutionError extends Error {
    readonly httpStatus?: number
    readonly correlationId?: string

    constructor(
        readonly kind: QueueFailureKind,
        message: string,
        readonly options: {
            retryAfterMs?: number
            diagnosticEventId?: string
            httpStatus?: number
            correlationId?: string
        } = {},
    ) {
        super(message)
        this.name = 'QueueExecutionError'
        this.httpStatus = options.httpStatus
        this.correlationId = options.correlationId
    }
}

export type QueueLifecycleState = 'queued' | 'running' | 'persisted' | 'failed' | 'blocked' | 'cancelled'

/**
 * Emitted only after the durable write it describes has committed. `jobId: null` marks a
 * batch-wide control change; listeners re-read the batch for counts and aggregate state.
 */
export interface QueueLifecycleEvent {
    readonly transition: 'leased' | 'started' | 'progress' | 'succeeded' | 'settled' | 'skipped' | 'cancelled'
    readonly batchId: string
    readonly jobId: string | null
    readonly workflow: GenerationWorkflow | null
    readonly sceneId: string | null
    readonly folderId: string | null
    readonly state: QueueLifecycleState
    readonly progress: GenerationJobProgress | null
    readonly artifactId: string | null
    readonly errorMessage: string | null
    readonly occurredAt: string
}

export interface DurableQueueCoordinatorOptions {
    repository: IndexedDBQueueRepository
    tokenProvider: () => readonly QueueTokenSlot[]
    executor: DurableQueueJobExecutor
    now?: () => string
    leaseTtlMs?: number
    startup?: () => Promise<unknown>
    generationDelayMs?: () => number
}

interface ActiveExecution {
    job: GenerationJob
    slotId: string
    holdsPreviewStreamLock: boolean
    controller: AbortController
    abortMode: 'none' | 'cancel' | 'shutdown'
    promise: Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** OutputWriter records platform failures first; its stable ID prevents a second Queue toast. */
function recordedDiagnosticEventId(error: unknown): string | undefined {
    if (!isRecord(error)) return undefined
    const value = error.diagnosticEventId
    return typeof value === 'string' && value.length > 0 && value.length <= 256
        ? value
        : undefined
}

function failureText(value: unknown, depth = 0, seen = new Set<object>()): string {
    if (depth > 4 || value === null || typeof value !== 'object' || seen.has(value)) return ''
    seen.add(value)
    const record = value as Record<string, unknown>
    const own = [record.name, record.message, record.code]
        .filter(part => typeof part === 'string')
        .join(' ')
    const nested = ['cause', 'transactionError', 'cleanupError']
        .map(key => failureText(record[key], depth + 1, seen))
        .filter(Boolean)
        .join(' ')
    return `${own} ${nested}`.trim()
}

export function lifecycleFolderId(job: GenerationJob): string | null {
    const parameters = job.snapshot.parameters
    if (!isRecord(parameters)) return null
    const output = job.workflow === 'main' && isRecord(parameters.mainWorkflow)
        ? parameters.mainWorkflow.output
        : job.workflow === 'scene' && isRecord(parameters.sceneWorkflow)
            ? parameters.sceneWorkflow.outputContext
            : undefined
    return isRecord(output) && typeof output.generationFolderId === 'string' ? output.generationFolderId : null
}

function lifecycleState(state: GenerationJob['state']): QueueLifecycleState {
    switch (state) {
        case 'queued':
        case 'leased':
            return 'queued'
        case 'running':
        case 'recovering':
            return 'running'
        case 'succeeded':
            return 'persisted'
        case 'failed':
            return 'failed'
        case 'blocked':
            return 'blocked'
        case 'cancelled':
        case 'skipped':
            return 'cancelled'
    }
}

function requiresPreviewStreamLock(job: GenerationJob): boolean {
    const parameters = job.snapshot.parameters
    if (!isRecord(parameters) || !isRecord(parameters.queueExecution)) return false
    return parameters.queueExecution.streaming === true && parameters.queueExecution.sourceEdit !== true
}

function isMainSequenceDependent(job: GenerationJob): boolean {
    if (job.workflow !== 'main') return false
    const parameters = job.snapshot.parameters
    if (!isRecord(parameters) || !isRecord(parameters.mainWorkflow)) return false
    const proposal = parameters.mainWorkflow.sequenceCommitProposal
    // Main snapshot parameters own the durable proposal; a non-empty change list links
    // this job to lower-ordinal proposals whose CAS commits must complete first.
    return isRecord(proposal) && Array.isArray(proposal.changes) && proposal.changes.length > 0
}

type SequenceDependencyDisposition = 'ready' | 'wait' | 'skip'

function sequenceDependencyDisposition(
    candidate: GenerationJob,
    batchJobs: readonly GenerationJob[],
): SequenceDependencyDisposition {
    let waitsForPredecessor = false
    for (const predecessor of batchJobs) {
        if (predecessor.ordinal >= candidate.ordinal || !isMainSequenceDependent(predecessor)) continue
        if (predecessor.state === 'failed'
            || predecessor.state === 'cancelled'
            || predecessor.state === 'skipped') return 'skip'
        if (predecessor.state !== 'succeeded') waitsForPredecessor = true
    }
    return waitsForPredecessor ? 'wait' : 'ready'
}

function executionLimit(_workflow: GenerationWorkflow): number {
    // Phase 1 single-request gate: never allow more than 1 concurrent Provider request.
    return 1
}

interface ScheduledExecutionSlot {
    readonly slot: QueueTokenSlot
    readonly executionMode: QueueExecutorContext['executionMode']
}

function classifyFailure(error: unknown): QueueExecutionError {
    if (error instanceof QueueExecutionError) return error
    if (isRecord(error) && error.status === 401) {
        return new QueueExecutionError('authentication', 'Provider authentication failed')
    }
    if (isRecord(error) && error.status === 402) {
        return new QueueExecutionError('insufficient-anlas', 'Provider Anlas balance is insufficient')
    }
    if (isRecord(error) && error.status === 409) {
        return new QueueExecutionError('concurrent-generation', 'Provider concurrent generation lock (409)')
    }
    if (isRecord(error) && error.status === 429) {
        return new QueueExecutionError('rate-limited', 'Provider rate limit reached')
    }
    const message = failureText(error)
    if (/(?:enospc|disk\s*full|no\s*space\s*left)/i.test(message)) {
        return new QueueExecutionError('local-io', 'Output storage is unavailable')
    }
    if (/(?:decode|invalid image|invalid zip|archive)/i.test(message)) {
        return new QueueExecutionError('decode', 'Provider image response could not be decoded')
    }
    if (isRecord(error) && error.name === 'TimeoutError') {
        return new QueueExecutionError('timeout', 'Provider request reached its bounded timeout')
    }
    return new QueueExecutionError('fatal', 'Generation executor failed')
}

function classifyBlockReason(error: unknown): QueueBlockReason | null {
    if (!isRecord(error)) return null
    if (error.code === 'E_QUEUE_RESOURCE_MISSING') return 'missing-resource'
    if (error.code === 'E_QUEUE_RESOURCE_DIGEST_MISMATCH') return 'digest-mismatch'
    return null
}

function providerEvidenceForbidsGenericRetry(evidence: ProviderAttemptEvidence | null): boolean {
    if (evidence === null) return false
    return evidence.providerOutcome === 'unknown'
        || evidence.dispatchState === 'possibly-dispatched'
        || evidence.dispatchState === 'response-started'
        || evidence.dispatchState === 'result-spooled'
        || evidence.dispatchState === 'result-lost'
        || (evidence.dispatchState === 'response-complete' && evidence.providerOutcome === 'succeeded')
}

export class DurableQueueCoordinator {
    private readonly repository: IndexedDBQueueRepository
    private readonly tokenProvider: () => readonly QueueTokenSlot[]
    private readonly executor: DurableQueueJobExecutor
    private readonly now: () => string
    private readonly leaseTtlMs: number
    private readonly startup: () => Promise<unknown>
    private readonly generationDelayMs: () => number
    private readonly ownerPrefix: string
    private readonly active = new Map<string, ActiveExecution>()
    private drainPromise: Promise<void> | null = null
    private polling = false
    private stopped = false
    private pollTimer: ReturnType<typeof setTimeout> | null = null
    private readonly lifecycleListeners = new Set<(event: QueueLifecycleEvent) => void>()
    private readonly startupListeners = new Set<() => void>()
    private startupSettled = false

    constructor(options: DurableQueueCoordinatorOptions) {
        this.repository = options.repository
        this.tokenProvider = options.tokenProvider
        this.executor = options.executor
        this.now = options.now ?? (() => new Date().toISOString())
        this.leaseTtlMs = options.leaseTtlMs ?? 60_000
        this.startup = options.startup ?? (() => this.repository.initialize())
        this.generationDelayMs = options.generationDelayMs ?? (() => 0)
        this.ownerPrefix = `queue-worker:${globalThis.crypto?.randomUUID?.() ?? Date.now()}`
    }

    get activeCount(): number {
        return this.active.size
    }

    /** Observers run synchronously after durable writes; a throwing observer never affects execution. */
    subscribeLifecycle(listener: (event: QueueLifecycleEvent) => void): () => void {
        this.lifecycleListeners.add(listener)
        return () => { this.lifecycleListeners.delete(listener) }
    }

    /**
     * Fires once after the first drain's restart recovery settles. Recovery rewrites prior-process
     * leases without lifecycle events, so observers re-read Queue state here.
     */
    onStartupSettled(listener: () => void): () => void {
        if (this.startupSettled) {
            queueMicrotask(listener)
            return () => undefined
        }
        this.startupListeners.add(listener)
        return () => { this.startupListeners.delete(listener) }
    }

    private emitLifecycle(
        job: GenerationJob,
        transition: QueueLifecycleEvent['transition'],
        state: QueueLifecycleState,
        detail: { progress?: GenerationJobProgress; artifactId?: string; errorMessage?: string | null } = {},
    ): void {
        this.publishLifecycle({
            transition,
            batchId: job.batchId,
            jobId: job.id,
            workflow: job.workflow,
            sceneId: job.sceneId,
            folderId: lifecycleFolderId(job),
            state,
            progress: detail.progress ?? null,
            artifactId: detail.artifactId ?? null,
            errorMessage: detail.errorMessage ?? null,
            occurredAt: this.now(),
        })
    }

    private publishLifecycle(event: QueueLifecycleEvent): void {
        for (const listener of [...this.lifecycleListeners]) {
            try {
                listener(event)
            } catch (error) {
                reportDiagnostic(error, {
                    operation: 'queue.lifecycle', stage: 'listener', severity: 'warning', recoverable: true,
                })
            }
        }
    }

    async cancelJob(jobId: string, reason: QueueCancelReason = 'user'): Promise<void> {
        if (!isQueueCancelReason(reason)) throw new TypeError('Queue cancellation reason is invalid')
        // Decision 10 / Phase 1: persist the cancellation marker and cancel queued
        // work immediately, while letting an already-dispatched in-flight image finish
        // and save instead of aborting mid-flight.
        const job = await this.repository.requestCancel({ jobId, now: this.now(), reason })
        if (job.state === 'cancelled') this.emitLifecycle(job, 'cancelled', 'cancelled')
    }

    async cancelBatch(batchId: string, reason: QueueCancelReason = 'batch'): Promise<void> {
        if (!isQueueCancelReason(reason)) throw new TypeError('Queue cancellation reason is invalid')
        // Decision 10 / Phase 1: finish the single in-flight image and cancel remaining queued jobs.
        const changed = await this.repository.requestCancelBatch({ batchId, now: this.now(), reason })
        if (changed > 0) {
            this.publishLifecycle({
                transition: 'cancelled', batchId, jobId: null, workflow: null, sceneId: null, folderId: null,
                state: 'cancelled', progress: null, artifactId: null, errorMessage: null, occurredAt: this.now(),
            })
        }
    }

    async cancelWorkflow(workflow: GenerationWorkflow): Promise<void> {
        // Decision 10 / Phase 1: mark running jobs and cancel queued jobs without aborting in-flight generation.
        let cursor: string | null = null
        do {
            const page = await this.repository.listJobs({ cursor, limit: 250 })
            for (const job of page.items) {
                if (job.workflow !== workflow || isTerminalJobState(job.state)) continue
                const cancelled = await this.repository.requestCancel({ jobId: job.id, now: this.now(), reason: 'user' })
                if (cancelled.state === 'cancelled') this.emitLifecycle(cancelled, 'cancelled', 'cancelled')
            }
            cursor = page.nextCursor
        } while (cursor !== null)
    }

    async pauseBatch(batchId: string): Promise<void> {
        await this.repository.setBatchControl({ batchId, state: 'paused', now: this.now(), reason: 'user' })
    }

    async resumeBatch(batchId: string): Promise<void> {
        await this.repository.setBatchControl({ batchId, state: 'active', now: this.now() })
        if (this.polling) void this.drain()
    }

    async drain(): Promise<void> {
        this.drainPromise ??= this.drainInternal().finally(() => {
            this.drainPromise = null
        })
        return this.drainPromise
    }

    hasActiveExecutions(): boolean {
        return this.active.size > 0
    }

    start(pollIntervalMs = 750): void {
        if (this.polling) return
        this.stopped = false
        this.polling = true
        const poll = async (): Promise<void> => {
            if (!this.polling) return
            await this.drain().catch(() => undefined)
            if (!this.polling) return
            this.pollTimer = setTimeout(() => void poll(), pollIntervalMs)
        }
        void poll()
    }

    stop(): void {
        this.stopped = true
        this.polling = false
        if (this.pollTimer !== null) clearTimeout(this.pollTimer)
        this.pollTimer = null
        for (const execution of this.active.values()) {
            execution.abortMode = 'shutdown'
            execution.controller.abort('durable-queue-stopped')
        }
    }

    private async drainInternal(): Promise<void> {
        await this.startup()
        if (!this.startupSettled) {
            this.startupSettled = true
            const listeners = [...this.startupListeners]
            this.startupListeners.clear()
            for (const listener of listeners) {
                try {
                    listener()
                } catch (error) {
                    reportDiagnostic(error, {
                        operation: 'queue.lifecycle', stage: 'startup-listener', severity: 'warning', recoverable: true,
                    })
                }
            }
        }
        let cycles = 0
        while (cycles < 100_000) {
            if (this.stopped) return
            cycles += 1
            await this.scheduleAvailable()
            if (this.active.size === 0) return
            await Promise.race([...this.active.values()].map(execution => execution.promise))
        }
        throw new Error('Durable queue drain exceeded its bounded scheduling cycle count')
    }

    private async scheduleAvailable(): Promise<void> {
        const occupiedSlots = new Set([...this.active.values()].map(active => active.slotId))
        const uniqueTokens = new Set<string>()
        const providerSlots = this.tokenProvider().filter(slot => {
            const token = slot.token.trim()
            if (token.length === 0 || uniqueTokens.has(token)) return false
            uniqueTokens.add(token)
            return !occupiedSlots.has(slot.slotId)
        })

        let cursor: string | null = null
        let providerSlotIndex = 0
        const batchJobsById = new Map<string, GenerationJob[]>()
        do {
            const page = await this.repository.listJobs({ states: ['queued'], cursor, limit: 250 })
            for (const candidate of page.items) {
                if (candidate.cancelRequestedAt !== null) continue
                const sequenceDependent = isMainSequenceDependent(candidate)
                if (sequenceDependent) {
                    let batchJobs = batchJobsById.get(candidate.batchId)
                    if (batchJobs === undefined) {
                        batchJobs = await this.listBatchJobs(candidate.batchId)
                        batchJobsById.set(candidate.batchId, batchJobs)
                    }
                    const disposition = sequenceDependencyDisposition(candidate, batchJobs)
                    if (disposition === 'wait') continue
                    if (disposition === 'skip') {
                        // IndexedDB's queued->skipped transition terminalizes the dependent tail
                        // without leasing a provider token; later jobs observe the same failed ancestor.
                        const skipped = await this.repository.transitionJob({
                            jobId: candidate.id,
                            to: 'skipped',
                            now: this.now(),
                            expectedVersion: candidate.version,
                        })
                        this.emitLifecycle(skipped, 'skipped', 'cancelled')
                        continue
                    }
                }
                if (Date.parse(candidate.readyAt) > Date.parse(this.now())) continue
                const attempts = await this.repository.listAttempts(candidate.id)
                const resumableAttempt = attempts.length === 0 ? undefined : attempts[attempts.length - 1]
                const isStorageOnly = resumableAttempt?.outcome === 'running'
                    && resumableAttempt.providerEvidence?.dispatchState === 'result-spooled'
                    && resumableAttempt.providerEvidence.spoolReceipt !== null
                const scheduled: ScheduledExecutionSlot | null = isStorageOnly
                    ? {
                        slot: { slotId: `storage-only:${candidate.id}`, token: '' },
                        executionMode: 'storage-only',
                    }
                    : providerSlotIndex < providerSlots.length
                        ? { slot: providerSlots[providerSlotIndex], executionMode: 'provider' }
                        : null
                if (scheduled === null) continue
                const activeExecutions = [...this.active.values()]
                const previewStreamActive = activeExecutions.some(execution => execution.holdsPreviewStreamLock)
                const needsPreviewStreamLock = requiresPreviewStreamLock(candidate)
                const activeMainSequence = activeExecutions.some(execution => (
                    isMainSequenceDependent(execution.job)
                ))
                const activeProviderCount = activeExecutions.filter(execution => (
                    !execution.slotId.startsWith('storage-only:')
                )).length
                const activeForWorkflow = activeExecutions.filter(execution => (
                    execution.job.workflow === candidate.workflow
                )).length
                // App-wide single-request limit: never run more than 1 provider execution across all workflows/slots.
                if (scheduled.executionMode === 'provider' && activeProviderCount >= 1) continue
                if (previewStreamActive && needsPreviewStreamLock) continue
                if (sequenceDependent && activeMainSequence) continue
                if (activeForWorkflow >= executionLimit(candidate.workflow)) continue

                const { slot, executionMode } = scheduled
                const owner = `${this.ownerPrefix}:${slot.slotId}`
                const leased = await this.repository.acquireLease({
                    jobId: candidate.id,
                    owner,
                    now: this.now(),
                    ttlMs: this.leaseTtlMs,
                })
                if (leased === null) continue
                this.emitLifecycle(leased, 'leased', lifecycleState(leased.state))
                if (executionMode === 'provider') providerSlotIndex += 1
                this.launch(leased, slot, owner, needsPreviewStreamLock, executionMode)
            }
            cursor = page.nextCursor
        } while (cursor !== null)
    }

    private async listBatchJobs(batchId: string): Promise<GenerationJob[]> {
        const jobs: GenerationJob[] = []
        let cursor: string | null = null
        do {
            // The repository batch index is the durable authority across retries and restarts;
            // paging it prevents a readyAt-filtered queue scan from hiding a predecessor.
            const page = await this.repository.listJobs({ batchId, cursor, limit: 250 })
            jobs.push(...page.items)
            cursor = page.nextCursor
        } while (cursor !== null)
        return jobs
    }

    private launch(
        job: GenerationJob,
        slot: QueueTokenSlot,
        owner: string,
        holdsPreviewStreamLock: boolean,
        executionMode: QueueExecutorContext['executionMode'],
    ): void {
        const controller = new AbortController()
        const active: ActiveExecution = {
            job,
            slotId: slot.slotId,
            holdsPreviewStreamLock,
            controller,
            abortMode: 'none',
            promise: Promise.resolve(),
        }
        this.active.set(job.id, active)
        active.promise = this.executeClaimed(job, slot, owner, controller, executionMode)
            .catch(() => undefined)
            .finally(async () => {
                // Retain the token slot between requests so ordered work cannot
                // skip the user's pacing delay. Storage-only recovery needs no wait.
                try {
                    const delay = this.generationDelayMs()
                    if (executionMode === 'provider' && Number.isFinite(delay) && delay > 0 && !controller.signal.aborted) {
                        await new Promise<void>(resolve => {
                            const finish = () => {
                                clearTimeout(timer)
                                controller.signal.removeEventListener('abort', finish)
                                resolve()
                            }
                            const timer = setTimeout(finish, Math.min(5_000, delay))
                            controller.signal.addEventListener('abort', finish, { once: true })
                        })
                    }
                } finally { this.active.delete(job.id) }
            })
    }

    private async executeClaimed(
        leased: GenerationJob,
        slot: QueueTokenSlot,
        owner: string,
        controller: AbortController,
        executionMode: QueueExecutorContext['executionMode'],
    ): Promise<void> {
        const token = leased.leaseToken
        if (token === null) return
        let terminalCommitted = false
        let persistedEmitted = false
        let failureMessage: string | null = null
        const attemptsBeforeStart = await this.repository.listAttempts(leased.id)
        const resumableAttempt = attemptsBeforeStart.length === 0
            ? undefined
            : attemptsBeforeStart[attemptsBeforeStart.length - 1]
        const running = resumableAttempt?.outcome === 'running'
            && resumableAttempt.providerEvidence?.dispatchState === 'result-spooled'
            ? await this.repository.resumeSpooledAttempt({
                jobId: leased.id,
                attemptNumber: resumableAttempt.attemptNumber,
                now: this.now(),
                leaseOwner: owner,
                leaseToken: token,
            })
            : await this.repository.transitionJob({
                jobId: leased.id,
                to: 'running',
                now: this.now(),
                leaseOwner: owner,
                leaseToken: token,
            })
        this.emitLifecycle(running, 'started', 'running', { progress: running.progress })
        const runningAttempts = await this.repository.listAttempts(running.id)
        const activeAttempt = runningAttempts.find(attempt => attempt.attemptNumber === running.attemptCount)
        if (activeAttempt === undefined) {
            throw new QueueExecutionError('fatal', 'Active queue attempt is missing')
        }
        let providerAttempt: GenerationAttempt = activeAttempt
        let spooledRequeueAttempted = false
        const heartbeatMs = Math.max(1_000, Math.min(30_000, Math.floor(this.leaseTtlMs / 3)))
        const heartbeat = setInterval(() => {
            void this.repository.heartbeatLease({
                jobId: leased.id,
                owner,
                token,
                now: this.now(),
                ttlMs: this.leaseTtlMs,
            }).catch(() => controller.abort('durable-queue-lease-lost'))
        }, heartbeatMs)

        queueLivePreview.begin(running)
        const context: QueueExecutorContext = {
            executionMode,
            tokenSlotId: slot.slotId,
            token: slot.token,
            ...(slot.activeCredentialsAreOpus === undefined
                ? {}
                : { activeCredentialsAreOpus: slot.activeCredentialsAreOpus }),
            ...(slot.v5OpusAllowanceAvailable === undefined
                ? {}
                : { v5OpusAllowanceAvailable: slot.v5OpusAllowanceAvailable }),
            signal: controller.signal,
            providerAttempt,
            canCommit: () => !controller.signal.aborted && !terminalCommitted,
            reportPreview: preview => {
                if (!controller.signal.aborted && !terminalCommitted) queueLivePreview.frame(leased.id, preview)
            },
            updateProgress: async (stage, current, total) => {
                await this.repository.updateProgress({
                    jobId: leased.id,
                    leaseOwner: owner,
                    leaseToken: token,
                    now: this.now(),
                    progress: { stage, current, total },
                })
                queueLivePreview.progress(leased.id, { stage, current, total })
                this.emitLifecycle(running, 'progress', 'running', { progress: { stage, current, total } })
            },
            bindOutput: async (transactionId, artifactReference) => {
                await this.repository.bindOutputTransaction({
                    jobId: leased.id,
                    leaseOwner: owner,
                    leaseToken: token,
                    now: this.now(),
                    outputTransactionId: transactionId,
                    artifactReference,
                })
            },
            commitOutput: async (transactionId, artifactReference) => {
                const committed = await this.repository.completeSucceeded({
                    jobId: leased.id,
                    leaseOwner: owner,
                    leaseToken: token,
                    now: this.now(),
                    outputTransactionId: transactionId,
                    artifactReference,
                })
                terminalCommitted = true
                persistedEmitted = true
                this.emitLifecycle(committed, 'succeeded', 'persisted', { artifactId: artifactReference.artifactId })
            },
            getOutputReservation: reservationId => this.repository.getOutputReservation(reservationId),
            transitionOutputReservation: input => this.repository.transitionOutputReservation(input),
            recordProviderTransition: async (nextEvidence, options = {}) => {
                if (providerAttempt.providerEvidence === null) {
                    throw new QueueExecutionError('fatal', 'Legacy queue attempt cannot record Provider evidence')
                }
                providerAttempt = await this.repository.recordProviderAttemptTransition({
                    jobId: leased.id,
                    attemptNumber: providerAttempt.attemptNumber,
                    leaseOwner: owner,
                    leaseToken: token,
                    now: this.now(),
                    expectedEvidence: providerAttempt.providerEvidence,
                    nextEvidence,
                    diagnosticEventId: options.diagnosticEventId,
                    blockReason: options.blockReason,
                })
                return providerAttempt
            },
            requeueSpooledResult: async (options = {}) => {
                spooledRequeueAttempted = true
                const now = this.now()
                if (options.pauseReason !== undefined) {
                    await this.repository.setBatchControl({
                        batchId: leased.batchId,
                        state: 'paused',
                        now,
                        reason: options.pauseReason,
                    })
                }
                await this.repository.requeueSpooledResult({
                    jobId: leased.id,
                    attemptNumber: providerAttempt.attemptNumber,
                    leaseOwner: owner,
                    leaseToken: token,
                    now,
                    readyAt: options.readyAt ?? now,
                    lastDiagnosticEventId: options.diagnosticEventId,
                })
            },
        }

        try {
            await this.executor.execute(running, context)
            const current = await this.repository.getJob(leased.id)
            if (current?.state === 'succeeded' || current?.state === 'blocked' || current?.state === 'queued') return
            if (controller.signal.aborted || current?.cancelRequestedAt !== null) {
                if (current?.state === 'running') {
                    await this.finishAbortedExecution(current, owner, token, providerAttempt)
                }
                return
            }
            throw new QueueExecutionError('fatal', 'Executor returned without an OutputWriter commit')
        } catch (error) {
            failureMessage = classifyFailure(error).message
            const current = await this.repository.getJob(leased.id)
            if (current === null || isTerminalJobState(current.state) || current.state === 'blocked' || current.state === 'queued') return
            if (current.snapshot.providerExecutionEnvelope !== undefined) {
                try {
                    const attempts = await this.repository.listAttempts(current.id)
                    const latest = attempts.find(attempt => attempt.attemptNumber === current.attemptCount)
                    if (latest === undefined) return
                    providerAttempt = latest
                } catch {
                    // A journal read failure cannot safely authorize another Provider attempt.
                    return
                }
                if (controller.signal.aborted && providerAttempt.providerEvidence?.dispatchState !== 'result-spooled') {
                    if (current.state === 'running') {
                        await this.finishAbortedExecution(current, owner, token, providerAttempt)
                    }
                    return
                }
                if (providerAttempt.providerEvidence?.dispatchState === 'result-spooled') {
                    if (spooledRequeueAttempted) return
                    const diagnosticEventId = recordedDiagnosticEventId(error)
                        ?? reportDiagnostic(error, {
                            operation: `queue.execute.${current.workflow}`,
                            stage: 'spooled-downstream',
                        }).eventId
                    const failure = classifyFailure(error)
                    await context.requeueSpooledResult({
                        diagnosticEventId,
                        pauseReason: failure.kind === 'compatibility'
                            ? 'compatibility'
                            : failure.kind === 'local-io' ? 'local-io' : 'fatal',
                    })
                    return
                }
                if (providerEvidenceForbidsGenericRetry(providerAttempt.providerEvidence)) return
            }
            if (controller.signal.aborted || current.cancelRequestedAt !== null) {
                if (current.state === 'running') {
                    await this.finishAbortedExecution(current, owner, token, providerAttempt)
                }
                return
            }
            const diagnosticEventId = recordedDiagnosticEventId(error)
                ?? reportDiagnostic(error, {
                    operation: `queue.execute.${current.workflow}`,
                    stage: 'executor',
                }).eventId
            const blockReason = classifyBlockReason(error)
            if (blockReason !== null) {
                failureMessage = blockReason
                await this.repository.transitionJob({
                    jobId: current.id,
                    to: 'blocked',
                    now: this.now(),
                    leaseOwner: owner,
                    leaseToken: token,
                    blockReason,
                    lastDiagnosticEventId: diagnosticEventId,
                })
                return
            }
            const classified = classifyFailure(error)
            await this.handleFailure(current, owner, token, classified.options.diagnosticEventId === undefined
                ? new QueueExecutionError(classified.kind, classified.message, {
                    ...classified.options,
                    diagnosticEventId,
                })
                : classified)
        } finally {
            clearInterval(heartbeat)
            queueLivePreview.finish(leased.id)
            // Provider failure/spool handling can leave running through its own durable transition.
            // Finish the pending scheduling cancellation only after that journal has settled.
            let settled = await this.repository.getJob(leased.id)
            if (settled !== null && settled.cancelRequestedAt !== null
                && settled.state !== 'running' && !isTerminalJobState(settled.state)) {
                settled = await this.repository.requestCancel({ jobId: settled.id, now: this.now() })
            }
            // One settle event covers every failure, block, requeue and cancel path after their writes.
            if (settled !== null && settled.state !== 'running' && !(settled.state === 'succeeded' && persistedEmitted)) {
                const state = lifecycleState(settled.state)
                this.emitLifecycle(settled, 'settled', state, state === 'persisted'
                    ? { artifactId: settled.artifactReference?.artifactId }
                    : { errorMessage: state === 'cancelled' ? null : failureMessage })
            }
        }
    }

    private async finishAbortedExecution(
        job: GenerationJob,
        owner: string,
        token: string,
        attempt: GenerationAttempt,
    ): Promise<void> {
        const mode = this.active.get(job.id)?.abortMode ?? 'cancel'
        if (mode === 'shutdown' && job.cancelRequestedAt === null) {
            const now = this.now()
            if (attempt.providerEvidence?.dispatchState === 'result-spooled') {
                await this.repository.requeueSpooledResult({
                    jobId: job.id,
                    attemptNumber: attempt.attemptNumber,
                    leaseOwner: owner,
                    leaseToken: token,
                    now,
                    readyAt: now,
                })
                return
            }
            if (providerEvidenceForbidsGenericRetry(attempt.providerEvidence)) return
            await this.repository.requeueAfterFailure({
                jobId: job.id,
                leaseOwner: owner,
                leaseToken: token,
                now,
                readyAt: now,
                failureKind: 'transient',
            })
            return
        }
        if (attempt.providerEvidence?.dispatchState === 'result-spooled') {
            // Preserve the succeeded Provider fact and spool attempt; cancellation ends only Queue work.
            const now = this.now()
            await this.repository.requeueSpooledResult({
                jobId: job.id, attemptNumber: attempt.attemptNumber, leaseOwner: owner, leaseToken: token,
                now, readyAt: now,
            })
            await this.repository.requestCancel({ jobId: job.id, now })
            return
        }
        await this.repository.transitionJob({
            jobId: job.id,
            to: 'cancelled',
            now: this.now(),
            leaseOwner: owner,
            leaseToken: token,
        })
    }

    private async handleFailure(
        job: GenerationJob,
        owner: string,
        token: string,
        failure: QueueExecutionError,
    ): Promise<void> {
        const now = this.now()
        const diagnostic = failure.options.diagnosticEventId
        if (failure.kind === 'authentication'
            || failure.kind === 'insufficient-anlas'
            || failure.kind === 'concurrent-generation'
            || failure.kind === 'r2-readiness'
            || failure.kind === 'local-io'
            || failure.kind === 'compatibility') {
            await this.repository.requeueAfterFailure({
                jobId: job.id,
                leaseOwner: owner,
                leaseToken: token,
                now,
                readyAt: now,
                failureKind: failure.kind,
                lastDiagnosticEventId: diagnostic,
            })
            await this.repository.setBatchControl({
                batchId: job.batchId,
                state: 'paused',
                now,
                reason: failure.kind,
            })
            return
        }

        if (failure.kind === 'rate-limited' || failure.kind === 'timeout' || failure.kind === 'transient') {
            const policy = evaluateQueueRetry({
                attemptCount: job.attemptCount,
                maxAttempts: job.maxAttempts,
                failureKind: failure.kind,
                now,
                retryAfterMs: failure.options.retryAfterMs,
            })
            if (policy.decision === 'retry') {
                await this.repository.requeueAfterFailure({
                    jobId: job.id,
                    leaseOwner: owner,
                    leaseToken: token,
                    now,
                    readyAt: policy.nextAttemptAt,
                    failureKind: failure.kind,
                    lastDiagnosticEventId: diagnostic,
                })
                return
            }
        }

        await this.repository.transitionJob({
            jobId: job.id,
            to: 'failed',
            now,
            leaseOwner: owner,
            leaseToken: token,
            lastDiagnosticEventId: diagnostic,
            failureKind: failure.kind,
        })
        const batch = await this.repository.getBatch(job.batchId)
        if (batch?.failurePolicy === 'stop-on-first-error') {
            await this.repository.setBatchControl({
                batchId: job.batchId,
                state: 'stopped',
                now,
                reason: 'first-error',
            })
        } else if (batch?.failurePolicy === 'pause-on-fatal' && failure.kind === 'fatal') {
            await this.repository.setBatchControl({
                batchId: job.batchId,
                state: 'paused',
                now,
                reason: 'fatal',
            })
        }
    }
}
