import { afterEach, describe, expect, it, vi } from 'vitest'

import {
    clearInMemoryNaiAuditLog,
    getInMemoryNaiAuditLog,
} from '@/services/nai/audit-log'
import {
    NAI_GATE_409_COOLDOWN_MS,
    NAI_GATE_ABNORMAL_INFLIGHT_WINDOW_MS,
    NAI_GATE_TIMEOUT_COOLDOWN_MS,
    NaiGateTicketError,
    NaiGateWaitCancelledError,
    NaiRequestGate,
    setNaiRequestGateForTests,
    type NaiGatePersistenceStorage,
    type NaiGateTicket,
} from '@/services/nai/request-gate'
import {
    NaiTransportBusyError,
    createFetchNaiTransport,
    createRustNaiTransport,
} from '@/services/nai/transport'
import { diagnoseError } from '@/services/diagnostics/error-registry'
import { NovelAIHttpError } from '@/services/novelai-types'
import { analyzeAuditRecords } from '../../scripts/qa/check-audit-overlap.mjs'

function createMemoryStorage(): NaiGatePersistenceStorage & { store: Map<string, string> } {
    const store = new Map<string, string>()
    return {
        store,
        getItem: key => store.get(key) ?? null,
        setItem: (key, value) => { store.set(key, value) },
        removeItem: key => { store.delete(key) },
    }
}

afterEach(() => {
    setNaiRequestGateForTests(null)
    clearInMemoryNaiAuditLog()
})

describe('NaiRequestGate concurrency, cooldown, watchdog, and audit contract', () => {
    it('serializes mixed concurrent callers to at most 1 in-flight request with zero audit overlap', async () => {
        clearInMemoryNaiAuditLog()
        const gate = new NaiRequestGate({ minIntervalMs: 0, storage: null })
        let inFlight = 0
        let maxInFlight = 0

        const transport = createFetchNaiTransport('browser-fetch', async () => {
            inFlight += 1
            maxInFlight = Math.max(maxInFlight, inFlight)
            await new Promise(resolve => setTimeout(resolve, 10))
            inFlight -= 1
            return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        })

        const kinds = ['generate', 'generate-stream', 'augment', 'upscale', 'encode-vibe', 'generate'] as const
        await Promise.all(kinds.map(kind => gate.runWithTicket(
            { kind, model: 'nai-diffusion-5-curated' },
            async (ticket, signal) => {
                const endpoint = kind === 'generate'
                    ? 'standard'
                    : kind === 'generate-stream'
                        ? 'stream'
                        : kind
                const res = await transport.request({
                    endpoint,
                    token: 'test-token',
                    payload: '{}',
                    ...(endpoint === 'augment' || endpoint === 'upscale' ? { imageBase64: btoa('png') } : {}),
                    timeoutMs: 1_000,
                    ticket,
                    signal,
                })
                await res.arrayBuffer()
                return { result: res.status, outcome: { status: 'ok' as const, httpStatus: res.status } }
            },
        )))

        expect(maxInFlight).toBe(1)
        const records = getInMemoryNaiAuditLog()
        expect(records).toHaveLength(kinds.length * 2)
        const report = analyzeAuditRecords(records)
        expect(report.ok).toBe(true)
        expect(report.overlapCount).toBe(0)
        expect(report.unclosedCount).toBe(0)
        expect(report.gateBypassCount).toBe(0)
        gate.dispose()
    })

    it('enforces cooldown immediately after a timeout and after app restart with an in-flight marker', async () => {
        let nowMs = 1_000_000
        const slept: number[] = []
        const storage = createMemoryStorage()
        const gate = new NaiRequestGate({
            now: () => nowMs,
            minIntervalMs: 0,
            storage,
            sleep: async ms => {
                slept.push(ms)
                nowMs += ms
            },
        })

        const first = await gate.acquire({ kind: 'generate', model: 'nai-diffusion-5-full' })
        first.release({ status: 'timeout' })

        const second = await gate.acquire({ kind: 'generate', model: 'nai-diffusion-5-full' })
        expect(slept).toEqual([NAI_GATE_TIMEOUT_COOLDOWN_MS])
        second.release({ status: 'ok' })

        // Simulate crash while a third request is in flight: leave the persisted marker intact.
        await gate.acquire({ kind: 'generate', model: 'nai-diffusion-5-full' })
        expect(storage.store.size).toBe(1)

        // Advance 20s before restart; remaining cooldown should be 60s - 20s = 40s.
        nowMs += 20_000
        const sleptAfterRestart: number[] = []
        const restartedGate = new NaiRequestGate({
            now: () => nowMs,
            minIntervalMs: 0,
            storage,
            sleep: async ms => {
                sleptAfterRestart.push(ms)
                nowMs += ms
            },
        })

        const afterRestart = await restartedGate.acquire({ kind: 'generate', model: 'nai-diffusion-5-full' })
        expect(sleptAfterRestart).toEqual([NAI_GATE_ABNORMAL_INFLIGHT_WINDOW_MS - 20_000])
        afterRestart.release({ status: 'ok' })

        gate.dispose()
        restartedGate.dispose()
    })

    it('applies 409 cooldown and honors Retry-After on 429', async () => {
        let nowMs = 2_000_000
        const slept: number[] = []
        const gate = new NaiRequestGate({
            now: () => nowMs,
            minIntervalMs: 0,
            storage: null,
            sleep: async ms => {
                slept.push(ms)
                nowMs += ms
            },
        })

        const t1 = await gate.acquire({ kind: 'generate' })
        t1.release({ status: 'http_error', httpStatus: 409 })
        const t2 = await gate.acquire({ kind: 'generate' })
        expect(slept[0]).toBe(NAI_GATE_409_COOLDOWN_MS)

        t2.release({ status: 'http_error', httpStatus: 429, retryAfter: '9' })
        const t3 = await gate.acquire({ kind: 'generate' })
        expect(slept[1]).toBe(9_000)
        t3.release({ status: 'ok' })
        gate.dispose()
    })

    it('removes cancelled waiters from the queue without blocking subsequent requests', async () => {
        const gate = new NaiRequestGate({ minIntervalMs: 0, storage: null })
        const t1 = await gate.acquire({ kind: 'generate' })

        const controller = new AbortController()
        const cancelledWaiter = gate.acquire({ kind: 'generate', signal: controller.signal })
        const validWaiter = gate.acquire({ kind: 'augment' })

        controller.abort()
        await expect(cancelledWaiter).rejects.toBeInstanceOf(NaiGateWaitCancelledError)

        t1.release({ status: 'ok' })
        const t2 = await validWaiter
        expect(t2.kind).toBe('augment')
        t2.release({ status: 'ok' })
        gate.dispose()
    })

    it('reclaims a leaked ticket via watchdog and aborts its lease controller', async () => {
        vi.useFakeTimers()
        try {
            const gate = new NaiRequestGate({ minIntervalMs: 0, watchdogMs: 50, storage: null })
            const leaseController = new AbortController()
            const leaked = await gate.acquire({ kind: 'generate', leaseController })
            expect(leaked.isReleased()).toBe(false)

            vi.advanceTimersByTime(60)
            expect(leaked.isReleased()).toBe(true)
            expect(leaseController.signal.aborted).toBe(true)
            gate.dispose()
        } finally {
            vi.useRealTimers()
        }
    })

    it('refuses forged or already-released tickets at the transport boundary', async () => {
        const fetchImpl = vi.fn<typeof fetch>()
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        await expect(transport.request({
            endpoint: 'standard',
            token: 'token',
            payload: '{}',
            timeoutMs: 1_000,
            ticket: { ticketId: 'fake' } as unknown as NaiGateTicket,
        })).rejects.toBeInstanceOf(NaiGateTicketError)

        const gate = new NaiRequestGate({ minIntervalMs: 0, storage: null })
        const released = await gate.acquire({ kind: 'generate' })
        released.release({ status: 'ok' })

        await expect(transport.request({
            endpoint: 'standard',
            token: 'token',
            payload: '{}',
            timeoutMs: 1_000,
            ticket: released,
        })).rejects.toBeInstanceOf(NaiGateTicketError)
        expect(fetchImpl).not.toHaveBeenCalled()
        gate.dispose()
    })

    it('surfaces Rust E_NATIVE_TRANSPORT_BUSY without marking possibly-dispatched, applies busy cooldown, and forwards Retry-After', async () => {
        clearInMemoryNaiAuditLog()
        let nowMs = 3_000_000
        const slept: number[] = []
        const gate = new NaiRequestGate({
            now: () => nowMs,
            minIntervalMs: 0,
            storage: null,
            sleep: async ms => {
                slept.push(ms)
                nowMs += ms
            },
        })
        const t1 = await gate.acquire({ kind: 'generate' })
        const observedStages: string[] = []
        const busyTransport = createRustNaiTransport({
            createChannel: onmessage => ({ onmessage }),
            invoke: async () => {
                throw new Error('E_NATIVE_TRANSPORT_BUSY: Another NovelAI request is already in flight')
            },
        })

        await expect(busyTransport.request({
            endpoint: 'standard',
            token: 'token',
            payload: '{}',
            timeoutMs: 1_000,
            ticket: t1,
            observer: obs => { observedStages.push(obs.stage) },
        })).rejects.toBeInstanceOf(NaiTransportBusyError)
        expect(observedStages).toEqual(['before-request', 'possibly-dispatched'])
        expect(getInMemoryNaiAuditLog()).toHaveLength(0)
        t1.release({ status: 'not_dispatched' })

        const t2 = await gate.acquire({ kind: 'generate' })
        expect(slept).toEqual([5_000])
        const retryTransport = createRustNaiTransport({
            createChannel: onmessage => ({ onmessage }),
            invoke: async (command, args) => {
                if (command !== 'nai_generate_request') return false as never
                const channel = args.onEvent as { onmessage: (ev: unknown) => void }
                channel.onmessage({ type: 'response-headers', status: 429, contentType: 'text/plain', retryAfter: '12' })
                channel.onmessage({ type: 'end' })
                return undefined as never
            },
        })
        const res = await retryTransport.request({
            endpoint: 'standard',
            token: 'token',
            payload: '{}',
            timeoutMs: 1_000,
            ticket: t2,
        })
        expect(res.status).toBe(429)
        expect(res.headers.get('Retry-After')).toBe('12')
        t2.release({ status: 'ok' })
        gate.dispose()
    })
})

describe('NovelAI HTTP 400, 402, 409 diagnostic classification and overlap analyzer', () => {
    it('classifies HTTP 400, 402, and 409 distinctly instead of unknown', () => {
        expect(diagnoseError(new NovelAIHttpError(400, 'bad'), { operation: 'nai.generate' }))
            .toMatchObject({ category: 'invalid_request', code: 'NOVELAI_INVALID_REQUEST', httpStatus: 400 })
        expect(diagnoseError(new NovelAIHttpError(402, 'no anlas'), { operation: 'nai.generate' }))
            .toMatchObject({ category: 'insufficient_anlas', code: 'NOVELAI_INSUFFICIENT_ANLAS', httpStatus: 402 })
        expect(diagnoseError(new NovelAIHttpError(409, 'busy'), { operation: 'nai.generate' }))
            .toMatchObject({ category: 'concurrent_generation', code: 'NOVELAI_CONCURRENT_GENERATION', httpStatus: 409 })
    })

    it('detects overlapping intervals, unclosed starts, and Rust gate bypasses in audit logs', () => {
        const overlapping = analyzeAuditRecords([
            { schemaVersion: 1, event: 'start', layer: 'rust', pid: 1, seq: 1, monoMs: 10, requestId: 'r1', gateTicketId: 't1', kind: 'generate' },
            { schemaVersion: 1, event: 'start', layer: 'rust', pid: 1, seq: 2, monoMs: 15, requestId: 'r2', gateTicketId: 't2', kind: 'generate' },
            { schemaVersion: 1, event: 'end', layer: 'rust', pid: 1, seq: 3, monoMs: 20, requestId: 'r1', gateTicketId: 't1', kind: 'generate' },
            { schemaVersion: 1, event: 'end', layer: 'rust', pid: 1, seq: 4, monoMs: 25, requestId: 'r2', gateTicketId: 't2', kind: 'generate' },
            { schemaVersion: 1, event: 'start', layer: 'js', pid: 1, seq: 1, monoMs: 10, requestId: 'r1', gateTicketId: 't1', kind: 'generate' },
            { schemaVersion: 1, event: 'end', layer: 'js', pid: 1, seq: 2, monoMs: 20, requestId: 'r1', gateTicketId: 't1', kind: 'generate' },
        ])
        expect(overlapping.ok).toBe(false)
        expect(overlapping.overlapCount).toBe(1)
        expect(overlapping.gateBypassCount).toBe(1)

        const unclosed = analyzeAuditRecords([
            { schemaVersion: 1, event: 'start', layer: 'js', pid: 1, seq: 1, monoMs: 10, requestId: 'r3', gateTicketId: 't3', kind: 'generate' },
        ])
        expect(unclosed.ok).toBe(false)
        expect(unclosed.unclosedCount).toBe(1)
    })
})


describe('Mixed concurrency stress: 2-slot queue + pause/resume + retry + smart tools + rapid clicks', () => {
    it('never exceeds 1 concurrent in-flight NovelAI request and records zero audit overlaps', async () => {
        const { IDBFactory, IDBKeyRange } = await import('fake-indexeddb')
        const { createGenerationJobSnapshot } = await import('@/services/queue/job-snapshot')
        const { IndexedDBQueueRepository } = await import('@/services/queue/indexeddb-queue-repository')
        const { DurableQueueCoordinator, QueueExecutionError } = await import('@/services/queue/durable-queue-coordinator')

        clearInMemoryNaiAuditLog()
        const gate = new NaiRequestGate({ minIntervalMs: 0, storage: null })
        setNaiRequestGateForTests(gate)

        let inFlight = 0
        let maxInFlight = 0
        let totalTransportCalls = 0
        const transport = createFetchNaiTransport('browser-fetch', async () => {
            inFlight += 1
            totalTransportCalls += 1
            maxInFlight = Math.max(maxInFlight, inFlight)
            await new Promise(resolve => setTimeout(resolve, 12))
            inFlight -= 1
            return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        })

        const dispatchThroughGate = (kind: 'generate' | 'augment' | 'upscale' | 'encode-vibe') =>
            gate.runWithTicket(
                { kind, model: 'nai-diffusion-5-curated' },
                async (ticket, signal) => {
                    const endpoint = kind === 'generate' ? 'standard' : kind
                    const res = await transport.request({
                        endpoint,
                        token: 'token',
                        payload: '{}',
                        ...(endpoint === 'augment' || endpoint === 'upscale' ? { imageBase64: btoa('png') } : {}),
                        timeoutMs: 2_000,
                        ticket,
                        signal,
                    })
                    await res.arrayBuffer()
                    return { result: res.status, outcome: { status: 'ok' as const, httpStatus: res.status } }
                },
            )

        const repo = new IndexedDBQueueRepository({
            factory: new IDBFactory(),
            keyRange: IDBKeyRange,
            databaseName: `stress-gate-${Date.now()}-${Math.random()}`,
        })
        const createdAt = new Date().toISOString()
        await repo.createBatchAndEnqueue({
            batch: {
                id: 'stress-batch',
                workflow: 'main',
                createdAt,
                failurePolicy: 'continue',
                origin: 'fresh',
                idempotencyKey: 'stress-batch-key',
            },
            jobs: [0, 1, 2].map(ordinal => ({
                id: `stress-job-${ordinal}`,
                batchId: 'stress-batch',
                workflow: 'main',
                sceneId: null,
                createdAt,
                priority: 0,
                ordinal,
                snapshot: createGenerationJobSnapshot({
                    prompt: { positive: 'test', negative: '' },
                    parameters: { model: 'nai-diffusion-5-curated', width: 832, height: 1216, steps: 23, seed: ordinal + 1 },
                    resources: [],
                    outputPolicy: { directory: 'out', format: 'png', metadataMode: 'embedded' },
                    resumability: 'resumable',
                }),
                compositionPlanHash: `sha256:${String(ordinal).repeat(64)}`,
                maxAttempts: 2,
                idempotencyKey: `stress-job-key-${ordinal}`,
            })),
        })

        let retriedOnce = false
        const coordinator = new DurableQueueCoordinator({
            repository: repo,
            generationDelayMs: () => 0,
            tokenProvider: () => [
                { slotId: 'slot-1', token: 'token-1', activeCredentialsAreOpus: true },
                { slotId: 'slot-2', token: 'token-2', activeCredentialsAreOpus: true },
            ],
            executor: {
                async execute(job, context) {
                    if (job.id === 'stress-job-0' && !retriedOnce) {
                        retriedOnce = true
                        await dispatchThroughGate('generate')
                        throw new QueueExecutionError('rate-limited', 'simulated retryable error', { retryAfterMs: 10 })
                    }
                    await dispatchThroughGate('generate')
                    const txId = `tx-${job.id}`
                    const artifact = {
                        kind: 'output-writer' as const,
                        artifactId: `artifact-${job.id}`,
                        digest: `sha256:${'a'.repeat(64)}` as const,
                        mimeType: 'image/png',
                    }
                    await context.bindOutput(txId, artifact)
                    await context.commitOutput(txId, artifact)
                },
            },
        })

        try {
            coordinator.start()
            const burst = Promise.all([
                dispatchThroughGate('augment'),
                dispatchThroughGate('upscale'),
                dispatchThroughGate('encode-vibe'),
                dispatchThroughGate('generate'),
                dispatchThroughGate('generate'),
                (async () => {
                    await new Promise(resolve => setTimeout(resolve, 15))
                    await coordinator.pauseBatch('stress-batch')
                    await new Promise(resolve => setTimeout(resolve, 15))
                    await coordinator.resumeBatch('stress-batch')
                })(),
            ])

            const waitForQueue = async () => {
                for (let attempt = 0; attempt < 200; attempt += 1) {
                    const jobs = (await repo.listJobs({ batchId: 'stress-batch' })).items
                    if (jobs.every(job => job.state === 'succeeded')) return
                    await new Promise(resolve => setTimeout(resolve, 15))
                }
                throw new Error('Stress queue jobs did not finish in time')
            }

            await Promise.all([burst, waitForQueue()])

            expect(maxInFlight).toBe(1)
            expect(totalTransportCalls).toBe(9) // 3 queue jobs + 1 retry + 5 burst calls
            const report = analyzeAuditRecords(getInMemoryNaiAuditLog())
            expect(report.ok).toBe(true)
            expect(report.overlapCount).toBe(0)
            expect(report.unclosedCount).toBe(0)
        } finally {
            coordinator.stop()
            repo.close()
            gate.dispose()
        }
    })
})
