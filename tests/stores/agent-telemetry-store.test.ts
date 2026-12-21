import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// core-runtime wires the whole app; only its telemetry functions are exercised here.
vi.mock('@/services/output/tauri-output-adapter', () => ({ createRuntimeOutputPlatformAdapter: vi.fn() }))
vi.mock('@/services/output/output-writer', () => ({ getRuntimeOutputWriter: vi.fn() }))
vi.mock('@/stores/auth-store', () => ({
    selectActiveCredentialsAreOpus: () => false,
    selectV5OpusAllowanceAvailable: () => false,
    useAuthStore: { getState: () => ({ getActiveTokens: () => [] }) },
}))
vi.mock('@/stores/settings-store', () => ({ useSettingsStore: { getState: () => ({}) } }))
vi.mock('@/services/queue/runtime', () => ({
    configureRuntimeQueueDependencies: vi.fn(),
    getRuntimeDurableQueueCoordinator: vi.fn(),
}))
vi.mock('@/presentation/generation/zustand-main-batch-planner', () => ({ createZustandMainBatchPlanner: vi.fn() }))
vi.mock('@/presentation/queue/zustand-main-queue-presentation', () => ({ createZustandMainQueuePresentation: vi.fn() }))
vi.mock('@/presentation/queue/zustand-style-lab-queue-presentation', () => ({ createZustandStyleLabQueuePresentation: vi.fn() }))
vi.mock('@/presentation/scene/zustand-scene-result-presentation', () => ({ createZustandSceneResultPresentation: vi.fn() }))
vi.mock('@/adapters/generation/desktop-provider-result-spool', () => ({ DesktopProviderResultSpool: class {} }))
vi.mock('@/application/folder/generation-folder-binding', () => ({ createGenerationFolderDocumentBinding: vi.fn() }))

import {
    nextAgentTelemetrySeq,
    useAgentTelemetryStore,
    type AgentQueueLifecycleEvent,
    type AgentTrackedRun,
} from '@/stores/agent-telemetry-store'
import {
    agentRunStateFromBatch,
    applyQueueLifecycleToAgentTelemetry,
    hydrateAgentTelemetryFromQueueRepository,
    pushLivePreviewToAgentTelemetry,
} from '@/composition-root/core-runtime'
import { DurableQueueCoordinator } from '@/services/queue/durable-queue-coordinator'
import { IndexedDBQueueRepository } from '@/services/queue/indexeddb-queue-repository'
import { createGenerationJobSnapshot } from '@/services/queue/job-snapshot'
import type { GenerationBatch } from '@/domain/queue/types'

const store = () => useAgentTelemetryStore.getState()
const NOW = '2026-12-21T08:00:00.000Z'
let databaseCounter = 0

function run(overrides: Partial<AgentTrackedRun> & Pick<AgentTrackedRun, 'batchId' | 'seq'>): AgentTrackedRun {
    return {
        requestId: null, clientId: null, clientLabel: null, workflow: 'main', sceneId: null, folderId: null,
        state: 'queued', progress: null, previewUrl: null, latestArtifactId: null, latestImageId: null,
        totalJobs: 0, completedJobs: 0, failedJobs: 0, errorMessage: null, updatedAtMs: 1_000,
        ...overrides,
    }
}

function event(overrides: Partial<AgentQueueLifecycleEvent> & Pick<AgentQueueLifecycleEvent, 'batchId' | 'seq' | 'state'>): AgentQueueLifecycleEvent {
    return { jobId: `${overrides.batchId}:job`, workflow: 'main', sceneId: null, updatedAtMs: 2_000, ...overrides }
}

beforeEach(() => { store().resetForTests() })

describe('agent telemetry store: initial hydration and monotonic push merge', () => {
    it('keeps a newer pushed event over a stale hydration snapshot and backfills only missing identity', () => {
        // Hydration takes its seq before the IndexedDB read; the push lands while the read is in flight.
        const snapshotSeq = nextAgentTelemetrySeq()
        store().registerAgentBatch({ batchId: 'batch-a', requestId: 'req-a', clientId: 'client-1', clientLabel: 'Claude', updatedAtMs: 1_500 })
        store().applyQueueEvent(event({ batchId: 'batch-a', seq: nextAgentTelemetrySeq(), state: 'running',
            progress: { stage: 'stream', current: 7, total: 28 }, totalJobs: 4, completedJobs: 1 }))

        store().hydrateSnapshot({ snapshotSeq, runs: [run({ batchId: 'batch-a', seq: snapshotSeq, state: 'queued',
            totalJobs: 4, completedJobs: 0, folderId: 'folder-a', clientLabel: 'stale label' })] })

        const current = store().activeRuns['batch-a']
        expect(current).toMatchObject({
            state: 'running', progress: { stage: 'stream', current: 7, total: 28 }, completedJobs: 1, seq: 2,
            requestId: 'req-a', clientId: 'client-1', clientLabel: 'Claude', folderId: 'folder-a',
        })
        expect(store()).toMatchObject({ hydrated: true, hydratedAtSeq: snapshotSeq, latestSeq: 2 })
    })

    it('lets a newer snapshot replace a registration placeholder while keeping the agent identity', () => {
        store().registerAgentBatch({ batchId: 'batch-b', requestId: 'req-b', clientId: 'client-1', clientLabel: 'Claude', totalJobs: 2, updatedAtMs: 1_000 })
        expect(store().activeRuns['batch-b']).toMatchObject({ state: 'queued', seq: 0, totalJobs: 2 })
        const snapshotSeq = nextAgentTelemetrySeq()
        store().hydrateSnapshot({ snapshotSeq, runs: [run({ batchId: 'batch-b', seq: snapshotSeq, state: 'persisted',
            totalJobs: 2, completedJobs: 2, latestArtifactId: 'artifact:job-2' })] })
        expect(store().activeRuns['batch-b']).toBeUndefined()
        expect(store().recentRuns[0]).toMatchObject({ batchId: 'batch-b', state: 'persisted', completedJobs: 2,
            requestId: 'req-b', clientLabel: 'Claude', latestArtifactId: 'artifact:job-2' })
    })

    it('ignores stale events, clears live frames on completion and keeps the newest 12 finished runs', () => {
        store().applyQueueEvent(event({ batchId: 'batch-c', seq: 5, state: 'running', previewUrl: 'data:image/png;base64,YQ==' }))
        store().applyQueueEvent(event({ batchId: 'batch-c', seq: 3, state: 'failed', errorMessage: 'late' }))
        expect(store().activeRuns['batch-c']).toMatchObject({ state: 'running', seq: 5, errorMessage: null })
        store().applyQueueEvent(event({ batchId: 'batch-c', seq: 6, state: 'persisted', artifactId: 'artifact:c', completedJobs: 1 }))
        expect(store().activeRuns['batch-c']).toBeUndefined()
        expect(store().recentRuns[0]).toMatchObject({ batchId: 'batch-c', state: 'persisted', previewUrl: null, latestArtifactId: 'artifact:c' })

        for (let index = 0; index < 13; index += 1) {
            store().applyQueueEvent(event({ batchId: `batch-${index}`, seq: 10 + index, state: 'failed', updatedAtMs: 10_000 + index }))
        }
        expect(store().recentRuns).toHaveLength(12)
        expect(store().recentRuns[0].batchId).toBe('batch-12')
        expect(store().recentRuns.some(item => item.batchId === 'batch-c')).toBe(false)
        store().dismissRecentRun('batch-12')
        expect(store().recentRuns[0].batchId).toBe('batch-11')
    })

    it('keeps runtime status and approvals delivered after the snapshot seq', () => {
        const approval = { requestId: 'req-1', command: 'generation.enqueue', clientId: 'client-1', clientLabel: 'Claude',
            imageCount: 2, estimatedAnlas: 34, expiresAt: NOW }
        store().syncAgentRuntime({ runtimeStatus: 'ready', pendingApprovals: [approval], seq: 5 })
        store().hydrateSnapshot({ snapshotSeq: 3, runs: [], runtimeStatus: 'stopped', pendingApprovals: [] })
        expect(store()).toMatchObject({ runtimeStatus: 'ready', pendingApprovals: [approval] })
        store().syncAgentRuntime({ runtimeStatus: 'busy', pendingApprovals: [], seq: 4 })
        expect(store().runtimeStatus).toBe('ready')
        store().hydrateSnapshot({ snapshotSeq: 7, runs: [], runtimeStatus: 'app-unavailable', pendingApprovals: [] })
        expect(store()).toMatchObject({ runtimeStatus: 'app-unavailable', pendingApprovals: [] })
    })

    it('issues seqs above every seq the store has already seen', () => {
        store().applyQueueEvent(event({ batchId: 'batch-d', seq: 100, state: 'running' }))
        const first = nextAgentTelemetrySeq()
        expect(first).toBeGreaterThan(100)
        expect(nextAgentTelemetrySeq()).toBe(first + 1)
    })
})

function queueRepository(label: string): IndexedDBQueueRepository {
    databaseCounter += 1
    return new IndexedDBQueueRepository({
        factory: new IDBFactory() as unknown as globalThis.IDBFactory,
        keyRange: IDBKeyRange as unknown as typeof globalThis.IDBKeyRange,
        databaseName: `agent-telemetry-${label}-${databaseCounter}`,
    })
}

async function enqueueBatch(queue: IndexedDBQueueRepository, batchId: string, count: number): Promise<void> {
    await queue.createBatchAndEnqueue({
        batch: { id: batchId, workflow: 'main', createdAt: NOW, failurePolicy: 'continue', origin: 'fresh', idempotencyKey: `key:${batchId}` },
        jobs: Array.from({ length: count }, (_, index) => ({
            id: `${batchId}:job:${index}`, batchId, workflow: 'main' as const, sceneId: null, createdAt: NOW, priority: 0,
            ordinal: index, compositionPlanHash: null, maxAttempts: 3, idempotencyKey: `${batchId}:key:${index}`,
            snapshot: createGenerationJobSnapshot({
                prompt: { positive: 'telemetry prompt', negative: '' },
                parameters: { queueExecution: { streaming: false, sourceEdit: false },
                    mainWorkflow: { output: { generationFolderId: 'folder-telemetry' } } },
                outputPolicy: { format: 'png' }, resources: [], resumability: 'resumable',
            }),
        })),
    })
}

describe('core-runtime agent telemetry wiring', () => {
    it('derives batch state from the Queue summary rather than from one job', () => {
        const batch = (states: Partial<GenerationBatch['projectionSummary']['states']>, state: GenerationBatch['state'] = 'active') => ({
            state,
            projectionSummary: { states: { queued: 0, leased: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0,
                skipped: 0, blocked: 0, recovering: 0, ...states } },
        }) as GenerationBatch
        expect(agentRunStateFromBatch(batch({ queued: 3 }))).toBe('queued')
        expect(agentRunStateFromBatch(batch({ queued: 2, succeeded: 1 }))).toBe('running')
        expect(agentRunStateFromBatch(batch({ queued: 2, succeeded: 1 }, 'paused'))).toBe('queued')
        expect(agentRunStateFromBatch(batch({ queued: 2, failed: 1 }, 'stopped'))).toBe('failed')
        expect(agentRunStateFromBatch(batch({ succeeded: 3 }))).toBe('persisted')
        expect(agentRunStateFromBatch(batch({ succeeded: 1, cancelled: 2 }))).toBe('cancelled')
        expect(agentRunStateFromBatch(batch({ succeeded: 1, blocked: 1 }))).toBe('blocked')
    })

    it('never lets the initial snapshot overwrite lifecycle pushes that land during its IndexedDB read', async () => {
        const queue = queueRepository('hydration-race')
        await enqueueBatch(queue, 'batch:race', 2)
        let releaseRead!: () => void
        const readGate = new Promise<void>(resolve => { releaseRead = resolve })
        const slowQueue = {
            getBatch: (id: string) => queue.getBatch(id),
            listJobs: (input: Parameters<IndexedDBQueueRepository['listJobs']>[0]) => queue.listJobs(input),
            listBatches: async () => { const batches = await queue.listBatches(); await readGate; return batches },
        }
        const hydrating = hydrateAgentTelemetryFromQueueRepository(slowQueue)
        store().registerAgentBatch({ batchId: 'batch:race', requestId: 'req-race', clientId: 'client-1', clientLabel: 'Claude', updatedAtMs: Date.now() })

        const coordinator = new DurableQueueCoordinator({
            repository: queue, tokenProvider: () => [{ slotId: 'slot-1', token: 'token' }], now: () => NOW,
            executor: { execute: async (job, context) => {
                await context.updateProgress('stream', 14, 28)
                const reference = { kind: 'output-writer' as const, artifactId: `artifact:${job.id}`, digest: `sha256:${job.id}`, mimeType: 'image/png' }
                await context.bindOutput(`txn-${job.ordinal}`, reference)
                await context.commitOutput(`txn-${job.ordinal}`, reference)
            } },
        })
        coordinator.subscribeLifecycle(lifecycle => applyQueueLifecycleToAgentTelemetry(lifecycle, queue))
        await coordinator.drain()
        await vi.waitFor(() => expect(store().recentRuns[0]).toMatchObject({ batchId: 'batch:race', state: 'persisted', completedJobs: 2 }))

        releaseRead()
        await hydrating
        expect(store().activeRuns['batch:race']).toBeUndefined()
        expect(store().recentRuns.filter(item => item.batchId === 'batch:race')).toEqual([expect.objectContaining({
            state: 'persisted', totalJobs: 2, completedJobs: 2, failedJobs: 0, progress: null,
            latestArtifactId: 'artifact:batch:race:job:1', folderId: 'folder-telemetry',
            requestId: 'req-race', clientLabel: 'Claude',
        })])
        expect(store().hydrated).toBe(true)
        queue.close()
    })

    it('hydrates active and finished batches with counts, folder and in-flight progress', async () => {
        const queue = queueRepository('hydration-counts')
        await enqueueBatch(queue, 'batch:active', 3)
        const leased = await queue.acquireLease({ jobId: 'batch:active:job:0', owner: 'owner', now: NOW, ttlMs: 60_000 })
        await queue.transitionJob({ jobId: leased!.id, to: 'running', now: NOW, leaseOwner: 'owner', leaseToken: leased!.leaseToken! })
        await queue.updateProgress({ jobId: leased!.id, leaseOwner: 'owner', leaseToken: leased!.leaseToken!, now: NOW,
            progress: { stage: 'stream', current: 3, total: 28 } })
        await hydrateAgentTelemetryFromQueueRepository(queue)
        expect(store().activeRuns['batch:active']).toMatchObject({ state: 'running', totalJobs: 3, completedJobs: 0,
            folderId: 'folder-telemetry', progress: { stage: 'stream', current: 3, total: 28 } })
        queue.close()
    })

    it('does not let a late provider frame reopen a job whose terminal write was observed', async () => {
        const finished = { id: 'batch:frame', workflow: 'main', state: 'active',
            projectionSummary: { total: 1, states: { queued: 0, leased: 0, running: 0, succeeded: 1, failed: 0,
                cancelled: 0, skipped: 0, blocked: 0, recovering: 0 } } } as unknown as GenerationBatch
        applyQueueLifecycleToAgentTelemetry({ transition: 'succeeded', batchId: 'batch:frame', jobId: 'job:frame',
            workflow: 'main', sceneId: null, folderId: null, state: 'persisted', progress: null,
            artifactId: 'artifact:job:frame', errorMessage: null, occurredAt: NOW }, { getBatch: async () => finished })
        await vi.waitFor(() => expect(store().recentRuns[0]).toMatchObject({ batchId: 'batch:frame', state: 'persisted' }))
        pushLivePreviewToAgentTelemetry(new Map(), [{ jobId: 'job:frame', batchId: 'batch:frame', sceneId: null,
            workflow: 'main', progress: { stage: 'stream', current: 28, total: 28 }, preview: 'data:image/png;base64,YQ==' }])
        expect(store().activeRuns['batch:frame']).toBeUndefined()
        expect(store().recentRuns[0]).toMatchObject({ state: 'persisted', previewUrl: null })
    })

    it('never creates phantom queued runs during recovery replay when createIfMissing is false', () => {
        store().registerAgentBatch({
            batchId: 'batch:historical-old',
            requestId: 'req-historical',
            clientId: 'client-1',
            clientLabel: 'Claude',
            updatedAtMs: 1_000,
            createIfMissing: false,
        })
        expect(store().activeRuns['batch:historical-old']).toBeUndefined()
        expect(store().recentRuns).toEqual([])

        // Still attaches identity when the run was already hydrated into recentRuns.
        store().hydrateSnapshot({
            snapshotSeq: 1,
            runs: [{
                batchId: 'batch:historical-recent',
                requestId: null,
                clientId: null,
                clientLabel: null,
                workflow: 'main',
                sceneId: null,
                folderId: null,
                state: 'persisted',
                progress: null,
                previewUrl: null,
                latestArtifactId: 'artifact:1',
                latestImageId: null,
                totalJobs: 1,
                completedJobs: 1,
                failedJobs: 0,
                errorMessage: null,
                seq: 1,
                updatedAtMs: 2_000,
            }],
        })
        store().registerAgentBatch({
            batchId: 'batch:historical-recent',
            requestId: 'req-recent',
            clientId: 'client-1',
            clientLabel: 'Claude',
            updatedAtMs: 2_000,
            createIfMissing: false,
        })
        expect(store().activeRuns['batch:historical-recent']).toBeUndefined()
        expect(store().recentRuns[0]).toMatchObject({
            batchId: 'batch:historical-recent',
            state: 'persisted',
            requestId: 'req-recent',
            clientLabel: 'Claude',
        })
    })
})
