import { BaseDirectory, mkdir, readDir, remove, stat, writeTextFile } from '@tauri-apps/plugin-fs'
import { canonicalSerialize } from '@/domain/composition/canonical-serialize'
import type { AgentRuntimeIdentity } from '@/application/agent/runtime-capability-registry'
import { AgentCommandDispatcher, configureAgentSpans } from '@/application/agent/agent-command-dispatcher'
import { assertAgentRequestId } from '@/application/agent/agent-command-contract'
import { markSpans, measureSpan, measureSpanSync, spansSince } from '@/lib/user-timing'
import { MCP_POLL_REQUEST_ID_PREFIX, type CommandReceiptRepository } from '@/application/agent/command-receipt-repository'
import { AGENT_COMMAND_EFFECTS, describeAgentCommandCapabilities, type AgentCommandHandler, type RuntimeCapabilityDescriptor } from '@/application/agent/runtime-capability-registry'
import { processAgentInboxFile } from '@/adapters/agent/inbox/process-agent-inbox-file'
import type { AgentClientRegistration, NativeAgentCommands } from '@/adapters/agent/native-agent-commands'
import { initializeAgentCommandRuntime } from './agent-command-runtime'
import { DEFAULT_AGENT_EXECUTION_POLICY, effectiveAgentExecutionPolicy, type AgentExecutionPolicy } from '@/application/agent/agent-execution-policy'
import type { AgentApprovalExpectation, AgentExecutionCoordinator, AgentPendingApproval } from '@/application/agent/agent-execution-coordinator'
import type { AgentCommandEnvelope } from '@/application/agent/agent-command-contract'
import type { AgentCommandReceipt } from '@/application/agent/command-receipt-repository'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { DEFAULT_AGENT_AUTHORING_CONSENT, type AgentAuthoringConsent } from '@/application/agent/agent-authoring-consent'
import { DEFAULT_AGENT_GENERATION_CONSENT, type AgentGenerationConsent } from '@/application/agent/agent-generation-consent'
import { nextAgentTelemetrySeq, useAgentTelemetryStore, type AgentPendingApprovalSummary } from '@/stores/agent-telemetry-store'

export interface ForegroundAgentSnapshot {
    readonly status: 'unsupported' | 'starting' | 'ready' | 'busy' | 'app-unavailable' | 'stopping' | 'stopped'
    readonly workspaceId: string | null
    readonly clients: readonly AgentClientRegistration[]
    readonly capabilities: readonly RuntimeCapabilityDescriptor[]
    readonly changingClient: boolean
    readonly changingExecution: boolean
    readonly policy: AgentExecutionPolicy
    readonly authoringConsent: AgentAuthoringConsent
    readonly generationConsent: AgentGenerationConsent
    readonly pendingApprovals: readonly AgentPendingApproval[]
    readonly recent: readonly { requestId: string; state: string; batchId?: string; cancelRequested?: boolean; storageRegistered?: boolean }[]
}

/** Per-request span files under the app data directory, so a release build without DevTools still shows where time went. */
export interface AgentCommandTimingStore {
    write(requestId: string, content: string): Promise<void>
    /** Keeps only the newest files; called rarely and never awaited by request processing. */
    prune(): Promise<void>
}

const TIMINGS_DIRECTORY = 'agent-commands/timings'
const KEEP_TIMING_FILES = 500
const PRUNE_EVERY_WRITES = 100
const KEEP_POLL_RECORDS = 24
const PRUNE_EVERY_POLL_RECORDS = 20
/** With a native push the timer is only a safety net for a missed event. */
const PUSH_SAFETY_POLL_MS = 15_000
const FALLBACK_POLL_MS = 1_000
const round = (value: number) => Math.round(value * 10) / 10

function summarizeApproval(
    review: AgentPendingApproval,
    clients: readonly AgentClientRegistration[],
): AgentPendingApprovalSummary {
    return {
        requestId: review.requestId,
        command: review.command ?? 'generation.enqueue',
        clientId: review.clientId,
        clientLabel: clients.find(client => client.clientId === review.clientId)?.label ?? review.clientId,
        ...('imageCount' in review ? { imageCount: review.imageCount } : {}),
        ...('estimatedAnlas' in review ? { estimatedAnlas: review.estimatedAnlas } : {}),
        expiresAt: review.expiresAt,
    }
}

function createTauriTimingStore(): AgentCommandTimingStore {
    const baseDir = BaseDirectory.AppData
    let directory: Promise<void> | null = null
    return {
        async write(requestId, content) {
            directory ??= mkdir(TIMINGS_DIRECTORY, { baseDir, recursive: true }).catch(error => { directory = null; throw error })
            await directory
            await writeTextFile(`${TIMINGS_DIRECTORY}/${requestId}.json`, content, { baseDir })
        },
        async prune() {
            const files = (await readDir(TIMINGS_DIRECTORY, { baseDir })).filter(entry => entry.isFile && entry.name.endsWith('.json'))
            if (files.length <= KEEP_TIMING_FILES) return
            // File names are request IDs, not times; only the modification time orders them.
            const dated = await Promise.all(files.map(async entry => ({ name: entry.name,
                time: (await stat(`${TIMINGS_DIRECTORY}/${entry.name}`, { baseDir }).catch(() => null))?.mtime?.getTime() ?? 0 })))
            dated.sort((left, right) => right.time - left.time)
            for (const { name } of dated.slice(KEEP_TIMING_FILES)) await remove(`${TIMINGS_DIRECTORY}/${name}`, { baseDir }).catch(() => undefined)
        },
    }
}

/** One foreground owner uses the same dispatcher for processing and UI capability snapshots. */
export class ForegroundAgentCommandRuntime {
    private snapshot: ForegroundAgentSnapshot = { status: 'unsupported', workspaceId: null, clients: [],
        capabilities: describeAgentCommandCapabilities([], { ready: false, mode: 'suggest', globalPause: false }),
        changingClient: false, changingExecution: false, policy: structuredClone(DEFAULT_AGENT_EXECUTION_POLICY),
        authoringConsent: structuredClone(DEFAULT_AGENT_AUTHORING_CONSENT),
        generationConsent: structuredClone(DEFAULT_AGENT_GENERATION_CONSENT), pendingApprovals: [], recent: [] }
    private listeners = new Set<() => void>()
    private dispatcher: AgentCommandDispatcher | null = null
    private runtimeIdentity: AgentRuntimeIdentity | null = null
    private owner: string | null = null
    private timer: ReturnType<typeof setTimeout> | undefined
    private polling: Promise<void> | null = null
    private starting: Promise<void> | null = null
    private stopping: Promise<void> | null = null
    private stopRequested = false
    private recovery: Promise<{ inboxReady: boolean }> | null = null
    private running = false
    private execution: AgentExecutionCoordinator | null = null
    private humanWork: Promise<void> | null = null
    private unsubscribePolicy: (() => void) | null = null
    private readonly timings: AgentCommandTimingStore | null
    private timingWrites = 0
    private pollRecords = 0
    private pollPruning: Promise<void> | null = null
    private telemetryKey = ''
    /** A wakeup that arrived while a poll was running; the poll re-runs once it settles. */
    private pendingRepoll = false
    private unsubscribeInboxPush: (() => void) | null = null
    private pushActive = false

    constructor(private readonly dependencies: {
        readonly native: NativeAgentCommands
        readonly receipts: CommandReceiptRepository
        readonly createHandlers: (workspaceId: string) => Promise<readonly AgentCommandHandler[]>
        readonly createExecution?: (workspaceId: string, isClientAuthorized: (envelope: AgentCommandEnvelope) => Promise<boolean>) => Promise<AgentExecutionCoordinator>
        readonly policy?: {
            get(): AgentExecutionPolicy
            set(expectedRevision: number, next: AgentExecutionPolicy): Promise<AgentExecutionPolicy>
            subscribe(listener: () => void): () => void
            isSaving(): boolean
        }
        readonly authoringConsent?: {
            get(): AgentAuthoringConsent
            set(expectedRevision: number, workspaceId: string, clientId: string, enabled: boolean): Promise<AgentAuthoringConsent>
        }
        readonly generationConsent?: {
            get(): AgentGenerationConsent
            set(expectedRevision: number, workspaceId: string, clientId: string, enabled: boolean): Promise<AgentGenerationConsent>
        }
        /** Defaults to the app data directory; null records nothing. */
        readonly timings?: AgentCommandTimingStore | null
    }) {
        this.timings = dependencies.timings === undefined ? createTauriTimingStore() : dependencies.timings
        // The coordinator and authoring service are built by another composition module; they share this one recorder.
        configureAgentSpans({ span: measureSpan, spanSync: measureSpanSync })
    }

    getSnapshot = (): ForegroundAgentSnapshot => this.snapshot
    subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

    private update(patch: Partial<ForegroundAgentSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch, policy: this.dependencies.policy?.get() ?? this.snapshot.policy,
            authoringConsent: this.dependencies.authoringConsent?.get() ?? this.snapshot.authoringConsent,
            generationConsent: this.dependencies.generationConsent?.get() ?? this.snapshot.generationConsent }
        this.snapshot = { ...this.snapshot, capabilities: this.dispatcher?.capabilities()
            ?? describeAgentCommandCapabilities([], { ready: false, mode: 'suggest', globalPause: false }) }
        for (const listener of this.listeners) listener()
        this.publishTelemetry()
    }

    /** Approvals refresh every poll; only a changed projection reaches the shared store. */
    private publishTelemetry(): void {
        const pendingApprovals = this.snapshot.pendingApprovals.map(review => summarizeApproval(review, this.snapshot.clients))
        const key = JSON.stringify([this.snapshot.status, pendingApprovals])
        if (key === this.telemetryKey) return
        this.telemetryKey = key
        useAgentTelemetryStore.getState().syncAgentRuntime({
            runtimeStatus: this.snapshot.status, pendingApprovals, seq: nextAgentTelemetrySeq(),
        })
    }

    private runtimeState() {
        const policy = effectiveAgentExecutionPolicy(this.dependencies.policy?.get() ?? DEFAULT_AGENT_EXECUTION_POLICY)
        return { ready: this.running && !this.snapshot.changingClient && !this.snapshot.changingExecution
            && !this.dependencies.policy?.isSaving(), mode: policy.mode, globalPause: policy.globalPause,
            allowSceneChanges: policy.authoring.allowSceneChanges }
    }

    private async refreshApprovals(): Promise<void> {
        this.update({ pendingApprovals: await this.execution?.pending() ?? [] })
    }

    /** Publication is a projection of the durable receipt, including after a local approval. */
    private async publishReceipt(receipt: AgentCommandReceipt, options?: { readonly fromRecovery?: boolean }): Promise<void> {
        if (this.owner === null) throw new Error('Agent inbox has no owner')
        try { await this.dependencies.native.publish(this.owner, receipt.requestId, canonicalSerialize(receipt)) }
        catch (error) {
            this.running = false
            this.update({ status: 'app-unavailable' })
            throw error
        }
        this.recordActivity(receipt.requestId, receipt.state, receipt, options)
    }

    private recordActivity(
        requestId: string,
        state: string,
        receipt?: AgentCommandReceipt,
        options?: { readonly fromRecovery?: boolean },
    ): void {
        // Monitor reads (get_run polls every few seconds) would push real work out of the 20-row list.
        if (receipt !== undefined && AGENT_COMMAND_EFFECTS[receipt.command] === 'read') return
        const batchId = receipt?.result?.batchId
        if (receipt?.command === 'generation.enqueue' && typeof batchId === 'string') {
            const clientId = receipt.authenticatedClientId
            const jobIds = receipt.result?.jobIds
            useAgentTelemetryStore.getState().registerAgentBatch({
                batchId, requestId, clientId,
                clientLabel: this.snapshot.clients.find(client => client.clientId === clientId)?.label ?? null,
                ...(Array.isArray(jobIds) ? { totalJobs: jobIds.length } : {}),
                updatedAtMs: Date.now(),
                createIfMissing: options?.fromRecovery !== true,
            })
        }
        this.update({ recent: [{ requestId, state, ...(typeof batchId === 'string' ? { batchId } : {}),
            ...(receipt?.result?.status === 'cancel-requested' ? { cancelRequested: true } : {}),
            ...(receipt?.result?.status === 'storage-registered' ? { storageRegistered: true } : {}) },
            ...this.snapshot.recent.filter(item => item.requestId !== requestId)].slice(0, 20) })
    }

    start(recovery = this.recovery): Promise<void> {
        if (this.stopping !== null) return this.stopping.then(() => this.start(recovery))
        if (this.starting !== null) return this.starting
        if (this.running || recovery === null) return Promise.resolve()
        this.stopRequested = false
        this.recovery = recovery
        const reportStartupFailure = (stage: string, error: unknown): void => {
            reportDiagnostic(error, {
                operation: 'startup.agent-commands', stage, category: 'persistence',
                severity: 'error', recoverable: true,
            })
        }
        // Attach immediately: Queue failure must not become an unhandled rejection
        // while native metadata initialization is still pending.
        const recovered = recovery.then(value => value.inboxReady, () => false)
        this.starting = (async () => {
            this.update({ status: 'starting' })
            const native = this.dependencies.native
            const result = await initializeAgentCommandRuntime({
                migrate: async () => {
                    try {
                        const workspace = await native.initialize()
                        this.runtimeIdentity = workspace.runtimeIdentity ?? null
                        this.update({ workspaceId: workspace.workspaceId, clients: workspace.clients })
                    } catch (error) {
                        reportStartupFailure('native-initialize', error)
                        throw error
                    }
                },
                recover: async () => ({ ready: await recovered }),
                hydrate: async () => {
                    try {
                        const workspaceId = this.snapshot.workspaceId!
                        const handlers = await this.dependencies.createHandlers(workspaceId)
                        const authentication = native.authentication(() => {
                            if (this.owner === null) throw new Error('Agent inbox has no owner')
                            return this.owner
                        })
                        this.execution = await this.dependencies.createExecution?.(workspaceId, async envelope => {
                            // Stop/revoke cannot open a new execution after the final asynchronous authorization check.
                            if (!this.running || this.stopRequested || this.dependencies.policy?.isSaving()) return false
                            try {
                                const identity = await authentication.authenticate(envelope, new Date().toISOString(), { allowExpiredReplay: true })
                                return this.running && !this.stopRequested && !this.dependencies.policy?.isSaving()
                                    && identity.clientId === envelope.context.clientId
                                    && identity.actor.kind === envelope.context.actor.kind && identity.actor.id === `client:${identity.clientId}`
                            } catch { return false }
                        }) ?? null
                        this.dispatcher = new AgentCommandDispatcher({ workspaceId,
                            handlers: [...handlers, ...(this.execution === null ? [] : [this.execution.handler]),
                                ...(this.execution?.cancelHandler === undefined ? [] : [this.execution.cancelHandler]),
                                ...(this.execution?.storageRetryHandler === undefined ? [] : [this.execution.storageRetryHandler]),
                                ...(this.execution?.upscaleHandler === undefined ? [] : [this.execution.upscaleHandler]),
                                ...(this.execution?.authoringHandlers ?? [])],
                            authentication, receipts: this.dependencies.receipts, runtime: () => this.runtimeState(),
                            runtimeIdentity: () => this.runtimeIdentity,
                        })
                        this.unsubscribePolicy?.()
                        this.unsubscribePolicy = this.dependencies.policy?.subscribe(() => this.update({})) ?? null
                    } catch (error) {
                        reportStartupFailure('hydrate', error)
                        throw error
                    }
                },
                acquireOwner: async () => {
                    try {
                        this.owner = await native.acquire()
                        if (this.owner === null) return null
                        const token = this.owner
                        return { release: async () => { await native.release(token); if (this.owner === token) this.owner = null } }
                    } catch (error) {
                        reportStartupFailure('acquire-owner', error)
                        throw error
                    }
                },
                processReadyRequests: async () => {
                    try {
                        if (this.stopRequested) return
                        this.running = true
                        // Queue recovery already completed. Execution recovery reads its committed facts;
                        // it never treats an unresolved request as permission to enqueue again.
                        for (const receipt of await this.execution?.recover() ?? []) {
                            await this.publishReceipt(receipt, { fromRecovery: true })
                        }
                        await this.refreshApprovals()
                        if (this.stopRequested) return
                        await this.attachInboxPush()
                        if (this.stopRequested) return
                        this.update({ status: 'ready' }); await this.poll()
                    } catch (error) {
                        reportStartupFailure('process-ready-requests', error)
                        throw error
                    }
                },
            })
            if (result.status !== 'ready') {
                this.running = false
                this.detachInboxPush()
                this.update({ status: result.status })
                if (result.status === 'app-unavailable') {
                    reportStartupFailure('result-app-unavailable', new Error('Agent command startup did not reach ready state.'))
                }
            } else this.schedule()
        })().finally(() => { this.starting = null })
        return this.starting
    }

    /** Subscribed before the first scan, so a request written during it is never left for the safety timer. */
    private async attachInboxPush(): Promise<void> {
        this.detachInboxPush()
        let unsubscribe: (() => void) | null = null
        try {
            unsubscribe = await this.dependencies.native.subscribeInboxReady?.(() => { void this.wakeFromInboxEvent() }) ?? null
        } catch { unsubscribe = null }
        if (this.stopRequested) { unsubscribe?.(); return }
        this.unsubscribeInboxPush = unsubscribe
        this.pushActive = unsubscribe !== null
    }

    private detachInboxPush(): void {
        const unsubscribe = this.unsubscribeInboxPush
        this.unsubscribeInboxPush = null
        this.pushActive = false
        this.pendingRepoll = false
        try { unsubscribe?.() } catch { /* the listener is already gone */ }
    }

    /** Hidden or minimized windows still run this: the push arrives as a native event, not a render. */
    private wakeFromInboxEvent(): Promise<void> {
        if (!this.running) return Promise.resolve()
        if (!this.runtimeState().ready) {
            // Human work holds the inbox; schedule() polls right after it instead of waiting for the safety tick.
            this.pendingRepoll = true
            return Promise.resolve()
        }
        return this.pollOrFail()
    }

    /** Timer, push and re-poll share one failure path: a broken owner leaves the inbox app-unavailable. */
    private pollOrFail(): Promise<void> {
        return this.poll().catch(async () => {
            this.running = false
            this.update({ status: 'app-unavailable' })
            await this.releaseOwner().catch(() => undefined)
        })
    }

    private schedule(): void {
        if (!this.running || this.snapshot.changingClient || this.snapshot.changingExecution) return
        clearTimeout(this.timer)
        this.timer = setTimeout(() => {
            void this.pollOrFail().finally(() => this.schedule())
        }, this.pendingRepoll ? 0 : this.pushActive ? PUSH_SAFETY_POLL_MS : FALLBACK_POLL_MS)
    }

    /** Serial polling matches the existing Main planner and avoids concurrent preparation. */
    poll(): Promise<void> {
        if (this.polling !== null) {
            // The running scan already listed the inbox; a request written after that needs one more pass.
            this.pendingRepoll = true
            return this.polling
        }
        if (!this.runtimeState().ready || this.dispatcher === null || this.owner === null) return Promise.resolve()
        const token = this.owner
        const native = this.dependencies.native
        const dispatcher = this.dispatcher
        const pass = (async () => {
            this.pendingRepoll = false
            for (const file of await native.list(token)) {
                if (!this.runtimeState().ready) break
                const startedAt = markSpans()
                let command: string | undefined
                let outcome: 'ignored' | 'projected' | 'rejected' | 'failed' = 'failed'
                try {
                    outcome = await processAgentInboxFile(file, {
                        readReady: (id, max) => measureSpan('agent-inbox:read', () => native.read(token, id, max)),
                        publishResult: (id, receipt) => measureSpan('agent-inbox:publish-result', async () => {
                            command = receipt.command
                            await native.publish(token, id, canonicalSerialize(receipt)); this.recordActivity(id, receipt.state, receipt)
                        }),
                        publishRejection: (id, rejection) => measureSpan('agent-inbox:publish-rejection', async () => {
                            await native.reject(token, id, canonicalSerialize(rejection)); this.recordActivity(id, 'rejected')
                        }),
                    }, dispatcher)
                    if (outcome !== 'ignored') await measureSpan('agent-inbox:retire', () => native.retire(token, file.slice(0, -'.ready.json'.length)))
                } finally {
                    if (outcome !== 'ignored') this.recordTimings(file.slice(0, -'.ready.json'.length), startedAt, command, outcome)
                }
                if (outcome !== 'ignored' && file.startsWith(MCP_POLL_REQUEST_ID_PREFIX)) this.prunePollRecords(token)
            }
            await this.refreshApprovals()
        })()
        this.polling = pass.finally(() => { this.polling = null })
        // Registered after the reset above, so the follow-up pass starts with `polling` cleared; a failed pass never repeats.
        void pass.then(() => {
            if (!this.pendingRepoll || !this.running || !this.runtimeState().ready) return
            this.pendingRepoll = false
            void this.pollOrFail()
        }, () => undefined)
        return this.polling
    }

    /** Runs on the first poll record and then every N; never awaited by request processing. */
    private prunePollRecords(ownerToken: string): void {
        if (this.pollRecords++ % PRUNE_EVERY_POLL_RECORDS !== 0 || this.pollPruning !== null) return
        this.pollPruning = Promise.allSettled([
            this.dependencies.receipts.prunePollReceipts?.(KEEP_POLL_RECORDS),
            this.dependencies.native.prunePollResults?.(ownerToken, KEEP_POLL_RECORDS),
        ]).then(() => { this.pollPruning = null })
    }

    /** Writes after the result is published and never waits on the write: a slow or failing disk cannot hold the inbox. */
    private recordTimings(requestId: string, startedAt: number, command: string | undefined, outcome: string): void {
        const store = this.timings
        if (store === null) return
        try {
            assertAgentRequestId(requestId)
            const totalMs = markSpans() - startedAt
            const spans = spansSince(startedAt).sort((left, right) => left.startMs - right.startMs).map(span => ({
                name: span.name, offsetMs: round(span.startMs - startedAt), ms: round(span.ms),
                ...(span.detail === undefined ? {} : { detail: Object.fromEntries(Object.entries(span.detail).map(([key, value]) => [key, round(value)])) }),
            }))
            const content = JSON.stringify({ schemaVersion: 1, requestId,
                ...(command !== undefined && /^[a-z_]+\.[a-z_]+$/.test(command) ? { command } : {}),
                outcome, totalMs: round(totalMs), spans })
            const prune = this.timingWrites++ % PRUNE_EVERY_WRITES === 0
            void store.write(requestId, content).then(() => prune ? store.prune() : undefined).catch(() => undefined)
        } catch { /* diagnostics only */ }
    }

    private async releaseOwner(): Promise<void> {
        this.detachInboxPush()
        if (this.owner === null) return
        const token = this.owner
        await this.dependencies.native.release(token)
        if (this.owner === token) this.owner = null
    }

    stop(): Promise<void> {
        if (this.stopping !== null) return this.stopping
        this.stopRequested = true
        this.running = false
        clearTimeout(this.timer)
        this.detachInboxPush()
        this.update({ status: 'stopping' })
        this.stopping = (async () => {
            try {
                await this.starting
                try { await this.polling; await this.humanWork } finally { await this.releaseOwner() }
                this.unsubscribePolicy?.(); this.unsubscribePolicy = null
                this.update({ status: 'stopped' })
            } catch (error) {
                this.update({ status: 'app-unavailable' })
                throw error
            } finally { this.running = false; this.stopping = null }
        })()
        return this.stopping
    }

    /** Human decisions and policy writes share the foreground drain with client changes and stop. */
    private runHumanExecution(action: () => Promise<void>): Promise<void> {
        if (!this.running || this.snapshot.changingClient || this.humanWork !== null) return Promise.reject(new Error('Agent inbox is not ready'))
        clearTimeout(this.timer)
        this.update({ changingExecution: true })
        this.humanWork = (async () => {
            await this.polling
            if (!this.running || this.stopRequested) throw new Error('Agent inbox stopped')
            await action()
            await this.refreshApprovals()
        })().finally(async () => {
            this.humanWork = null
            this.update({ changingExecution: false })
            if (!this.running) await this.releaseOwner()
            this.schedule()
        })
        return this.humanWork
    }

    changePolicy(expectedRevision: number, next: AgentExecutionPolicy): Promise<void> {
        return this.runHumanExecution(async () => {
            if (this.dependencies.policy === undefined) throw new Error('Agent policy is unavailable')
            await this.dependencies.policy.set(expectedRevision, next)
        })
    }

    /** Human-only client control; draining dispatch and re-reading registration prevents stale-row grants. */
    changeAuthoringApproval(expectedRevision: number, clientId: string, enabled: boolean): Promise<void> {
        return this.runHumanExecution(async () => {
            if (!this.dependencies.authoringConsent) throw new Error('Editing consent is unavailable')
            const workspace = await this.dependencies.native.initialize()
            if (workspace.workspaceId !== this.snapshot.workspaceId
                || !workspace.clients.some(client => client.clientId === clientId && client.revokedAt === null)) {
                throw new Error('Registered AI client is unavailable')
            }
            await this.dependencies.authoringConsent.set(expectedRevision, workspace.workspaceId, clientId, enabled)
            this.update({ clients: workspace.clients })
        })
    }

    /** Changing the future-request grant never decides or replays existing approvals. */
    changeGenerationApproval(expectedRevision: number, clientId: string, enabled: boolean): Promise<void> {
        return this.runHumanExecution(async () => {
            if (!this.dependencies.generationConsent) throw new Error('Generation consent is unavailable')
            const workspace = await this.dependencies.native.initialize()
            if (workspace.workspaceId !== this.snapshot.workspaceId
                || !workspace.clients.some(client => client.clientId === clientId && client.revokedAt === null)) {
                throw new Error('Registered AI client is unavailable')
            }
            await this.dependencies.generationConsent.set(expectedRevision, workspace.workspaceId, clientId, enabled)
            this.update({ clients: workspace.clients })
        })
    }

    decideApproval(requestId: string, decision: 'approve' | 'approve-canary' | 'reject', expected: AgentApprovalExpectation): Promise<void> {
        return this.runHumanExecution(async () => {
            if (this.execution === null) throw new Error('Agent approval is unavailable')
            if (decision === 'approve') await this.execution.approve(requestId, expected)
            else if (decision === 'approve-canary' && 'planHash' in expected) await this.execution.approveCanary(requestId, expected)
            else await this.execution.reject(requestId, expected)
            const receipt = await this.dependencies.receipts.get(requestId)
            if (receipt === null) throw new Error('Agent receipt is unavailable')
            await this.publishReceipt(receipt)
        })
    }

    /** Human UI changes wait for in-flight work; no command can race a key rotation. */
    async changeClient(action: 'register' | 'rotate' | 'revoke', value: string, actorKind: 'agent' | 'service' = 'agent'): Promise<void> {
        if (!this.running || this.snapshot.changingClient || this.snapshot.changingExecution) throw new Error('Agent inbox is not ready')
        clearTimeout(this.timer)
        this.update({ changingClient: true })
        try {
            await this.polling
            const native = this.dependencies.native
            if (action === 'register') await native.register(value, actorKind)
            else if (action === 'rotate') await native.rotate(value)
            else await native.revoke(value)
            const workspace = await native.initialize()
            if (workspace.workspaceId !== this.snapshot.workspaceId) throw new Error('Agent workspace identity changed')
            this.update({ clients: workspace.clients })
        } finally {
            this.update({ changingClient: false })
            this.schedule()
        }
    }
}
