import { webcrypto } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForegroundAgentCommandRuntime } from '@/composition-root/foreground-agent-command-runtime'
import type { NativeAgentCommands, AgentClientRegistration } from '@/adapters/agent/native-agent-commands'
import { WebCryptoAgentAuthentication } from '@/adapters/agent/webcrypto-agent-authentication'
import { IndexedDbCommandReceiptRepository } from '@/adapters/agent/indexeddb-command-receipt-repository'
import { AgentCommandError, agentRequestHash, canonicalAgentSigningPayload, type AgentCommandEnvelope } from '@/application/agent/agent-command-contract'
import { resetIndexedDBConnectionForRetry } from '@/lib/indexed-db'
import { createAgentExecutionCoordinator } from '@/application/agent/agent-execution-coordinator'
import { IndexedDbAgentExecutionRepository } from '@/adapters/agent/indexeddb-agent-execution-repository'
import { DEFAULT_AGENT_EXECUTION_POLICY } from '@/application/agent/agent-execution-policy'
import { DEFAULT_AGENT_AUTHORING_CONSENT, updateAgentAuthoringConsent } from '@/application/agent/agent-authoring-consent'
import { DEFAULT_AGENT_GENERATION_CONSENT, updateAgentGenerationConsent } from '@/application/agent/agent-generation-consent'
import type { GenerationPlan } from '@/application/generation/generation-plan-contract'
import type { JsonObject } from '@/domain/composition/types'
import type { AgentCancellationGrant, AgentCancellationTarget } from '@/application/agent/agent-cancellation-contract'
import type { AgentStorageRetryGrant, AgentStorageRetryTarget, AgentStorageRetryResult } from '@/application/agent/agent-storage-retry-contract'
import { useAgentTelemetryStore } from '@/stores/agent-telemetry-store'

const runtimes: ForegroundAgentCommandRuntime[] = []
const subtle = webcrypto.subtle as unknown as SubtleCrypto
async function fixture() {
    const key = await subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    let clients: AgentClientRegistration[] = [{ clientId: 'client-1', keyId: 'key-1', label: 'Local reviewer', actorKind: 'agent', createdAt: new Date().toISOString(), revokedAt: null }]
    const ready = new Map<string, string>()
    const results = new Map<string, unknown>()
    let owner: string | null = null
    const authentication = new WebCryptoAgentAuthentication(async (clientId, keyId) => {
        const client = clients.find(item => item.clientId === clientId && item.keyId === keyId)
        return client ? { ...client, key } : null
    }, subtle)
    const native: NativeAgentCommands = {
        initialize: vi.fn(async () => ({ available: true, workspaceId: 'workspace-1', clients })),
        acquire: vi.fn(async () => { if (owner !== null) return null; owner = 'owner-1'; return owner }),
        release: vi.fn(async () => { owner = null }),
        register: vi.fn(async (label, actorKind) => { const client = { ...clients[0], clientId: 'client-2', label, actorKind }; clients = [...clients, client]; return client }),
        rotate: vi.fn(async clientId => { clients = clients.map(client => client.clientId === clientId ? { ...client, keyId: 'key-2' } : client); return clients[0] }),
        revoke: vi.fn(async clientId => { clients = clients.map(client => client.clientId === clientId ? { ...client, revokedAt: new Date().toISOString() } : client); return clients[0] }),
        list: vi.fn(async () => [...ready.keys()].map(id => `${id}.ready.json`)),
        read: vi.fn(async (_token, id) => ready.get(id)!),
        publish: vi.fn(async (_token, id, serialized) => { results.set(id, JSON.parse(serialized)) }),
        reject: vi.fn(async (_token, id, serialized) => { results.set(id, JSON.parse(serialized)) }),
        retire: vi.fn(async (_token, id) => { ready.delete(id) }),
        authentication: () => authentication,
    }
    const execute = vi.fn(async () => ({ totalDrafts: 0 }))
    const createHandlers = vi.fn(async () => [{ command: 'workspace.get_snapshot' as const, effect: 'read' as const, validate: (input: {}) => input, execute }])
    const createRuntime = (overrides: Partial<ConstructorParameters<typeof ForegroundAgentCommandRuntime>[0]> = {}) => {
        const runtime = new ForegroundAgentCommandRuntime({ native, receipts: new IndexedDbCommandReceiptRepository(), createHandlers, ...overrides })
        runtimes.push(runtime)
        return runtime
    }
    const submit = async (id: string, command: AgentCommandEnvelope['command'] = { name: 'workspace.get_snapshot', input: {} }) => {
        const request: AgentCommandEnvelope = { schemaVersion: 1, requestId: id, requestHash: `sha256:${'0'.repeat(64)}`,
            submittedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
            context: { apiVersion: 'nai-blue.agent/v1alpha1', workspaceId: 'workspace-1', clientId: 'client-1', actor: { kind: 'agent' }, idempotencyKey: id },
            command,
            authentication: { scheme: 'hmac-sha256', keyId: 'key-1', signature: `hmac-sha256:${'0'.repeat(64)}` } }
        const hashed = { ...request, requestHash: agentRequestHash(request) }
        const signature = await subtle.sign('HMAC', key, new TextEncoder().encode(canonicalAgentSigningPayload(hashed)))
        const signed = { ...hashed, authentication: { ...hashed.authentication, signature: `hmac-sha256:${Buffer.from(signature).toString('hex')}` } }
        ready.set(id, JSON.stringify(signed))
    }
    return { native, execute, createHandlers, createRuntime, submit, ready, results }
}

async function executionFixture(command?: 'generation.cancel' | 'generation.retry_storage') {
    const f = await fixture()
    const digest = `sha256:${'a'.repeat(64)}` as const
    const plan = { planId: digest, planHash: digest, jobs: [{ semantic: { prompt: 'agent-approved prompt', negativePrompt: 'blur',
        model: 'nai-diffusion-5-full', width: 832, height: 1216, steps: 28, seed: 1,
        generationParameters: { cfgScale: 5, sampler: 'k_euler_ancestral', characterPrompts: [] } }, compatibility: { status: 'captured-pass' },
        destination: { collisionPolicy: 'fail' } }], estimatedAnlas: 7, requiredApprovals: [],
        sourceBindings: [{ resourceId: 'draft-1' }], budget: { maxImages: 1, maxAnlas: 7 },
        executionPolicy: { maxConcurrency: 1 } } as unknown as GenerationPlan
    let policy = structuredClone(DEFAULT_AGENT_EXECUTION_POLICY)
    let generationConsent = structuredClone(DEFAULT_AGENT_GENERATION_CONSENT)
    let saving = false
    const listeners = new Set<() => void>()
    const receipts = new IndexedDbCommandReceiptRepository()
    const cancellationTarget: AgentCancellationTarget = { runId: 'batch-cancel', batchId: 'batch-cancel',
        jobIds: ['job-cancel'], targetHash: digest, previouslyStoppedJobIds: [] }
    const cancellations = new Map<string, { status: 'cancel-requested'; runId: string; batchId: string; jobIds: string[] }>()
    const storageTarget: AgentStorageRetryTarget = { runId: 'batch-storage', batchId: 'batch-storage', jobId: 'job-storage',
        outputTransactionId: 'output-storage', artifactId: 'artifact-storage', targetHash: digest }
    const storageFacts = new Map<string, AgentStorageRetryResult>()
    const retryStorage = vi.fn(async (target: AgentStorageRetryTarget, grant: AgentStorageRetryGrant) => {
        const result: AgentStorageRetryResult = { status: 'storage-registered', runId: target.runId,
            batchId: target.batchId, jobId: target.jobId, artifactId: target.artifactId }
        storageFacts.set(grant.requestId, result)
        return result
    })
    const cancel = vi.fn(async (target: AgentCancellationTarget, grant: AgentCancellationGrant) => {
        const result = { status: 'cancel-requested' as const, runId: target.runId, batchId: target.batchId, jobIds: [...target.jobIds] }
        cancellations.set(grant.requestId, result)
        return result
    })
    const facts = new Map<string, JsonObject>()
    const enqueue = vi.fn(async (_plan: GenerationPlan, grant: { scopeId: string }) => {
        const batchId = `main-batch-${grant.scopeId}`
        const result = { status: 'ready', batchId, runId: batchId, jobIds: [`main-job-${grant.scopeId}-0`] }
        facts.set(grant.scopeId, result)
        return result
    })
    const persistPolicy = vi.fn(async (expected: number, next: typeof policy) => {
        if (expected !== policy.revision) throw new Error('stale policy')
        policy = { ...next, revision: expected + 1 }
        for (const listener of listeners) listener()
        return policy
    })
    const createRuntime = (overrides: Partial<ConstructorParameters<typeof ForegroundAgentCommandRuntime>[0]> = {}) => f.createRuntime({ ...overrides, receipts, policy: {
        get: () => policy, set: persistPolicy, isSaving: () => saving,
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }, generationConsent: {
        get: () => generationConsent,
        set: async (revision, workspaceId, clientId, enabled) => {
            generationConsent = updateAgentGenerationConsent(generationConsent, revision, workspaceId, clientId, enabled)
            return generationConsent
        },
    }, createExecution: async (workspaceId, isClientAuthorized) => createAgentExecutionCoordinator({
        workspaceId, isClientAuthorized, receipts, repository: new IndexedDbAgentExecutionRepository(),
        plans: { get: async () => plan, putIfAbsent: async () => 'same' }, getPolicy: () => policy,
        getGenerationConsent: () => generationConsent,
        ports: { enqueue, validate: async () => true, reconcile: async grant => facts.get(grant.scopeId) ?? null,
            isOutstanding: async () => false },
        ...(command === 'generation.cancel' ? { cancellation: { inspect: async () => cancellationTarget, cancel,
            reconcile: async (grant: AgentCancellationGrant) => cancellations.get(grant.requestId) ?? null } } : {}),
        ...(command === 'generation.retry_storage' ? { storageRetry: { inspect: async () => storageTarget, retry: retryStorage,
            reconcile: async (grant: AgentStorageRetryGrant) => storageFacts.get(grant.requestId) ?? null } } : {}),
    }) })
    return { ...f, createRuntime, receipts, enqueue, cancel, retryStorage, persistPolicy, plan,
        getPolicy: () => policy, setSaving: (value: boolean) => { saving = value },
        submitEnqueue: (id: string) => f.submit(id, { name: 'generation.enqueue', input: { planId: digest, planHash: digest } }) }
}
beforeEach(() => { resetIndexedDBConnectionForRetry(); vi.stubGlobal('indexedDB', new IDBFactory()) })
afterEach(async () => {
    await Promise.all(runtimes.splice(0).map(runtime => runtime.stop().catch(() => undefined)))
    resetIndexedDBConnectionForRetry(); vi.unstubAllGlobals()
})

describe('foreground native inbox composition', () => {
    it('processes signed commands while the window is hidden and unfocused', async () => {
        vi.stubGlobal('document', { visibilityState: 'hidden', hidden: true, hasFocus: () => false })
        const f = await fixture()
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await f.submit('hidden-unfocused-read')
        await runtime.poll()
        expect(runtime.getSnapshot().status).toBe('ready')
        expect(f.results.get('hidden-unfocused-read')).toMatchObject({ state: 'completed' })
        expect(f.execute).toHaveBeenCalledTimes(1)
    })

    it('only the human registered-client action enables future signed generation and never replays pending work', async () => {
        const f = await executionFixture()
        ;(f.plan.jobs[0].compatibility as { status: string }).status = 'synthetic-only'
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await f.submitEnqueue('signed-before-generation-on')
        await runtime.poll()
        await expect(runtime.changeGenerationApproval(0, 'unknown', true)).rejects.toThrow('unavailable')
        await runtime.changeGenerationApproval(0, 'client-1', true)
        expect(runtime.getSnapshot().generationConsent).toMatchObject({ revision: 1,
            approvedClients: [{ workspaceId: 'workspace-1', clientId: 'client-1' }] })
        expect(f.enqueue).not.toHaveBeenCalled()
        expect(runtime.getSnapshot().pendingApprovals.map(item => item.requestId)).toContain('signed-before-generation-on')
        await f.submitEnqueue('signed-generation-first')
        await f.submitEnqueue('signed-generation-second')
        await runtime.poll()
        expect(f.enqueue).toHaveBeenCalledTimes(2)
        await runtime.stop()
        const reopened = f.createRuntime()
        await reopened.start(Promise.resolve({ inboxReady: true }))
        expect(reopened.getSnapshot().generationConsent.revision).toBe(1)
        await reopened.changeGenerationApproval(1, 'client-1', false)
        await f.submitEnqueue('signed-after-generation-off')
        await reopened.poll()
        expect(f.enqueue).toHaveBeenCalledTimes(2)
        await reopened.changeClient('revoke', 'client-1')
        await expect(reopened.changeGenerationApproval(2, 'client-1', true)).rejects.toThrow('unavailable')
        expect(reopened.getSnapshot().policy).toEqual(DEFAULT_AGENT_EXECUTION_POLICY)
        expect(reopened.getSnapshot().authoringConsent).toEqual(DEFAULT_AGENT_AUTHORING_CONSENT)
    })
    it('allows only a current registered client to receive human editing consent and leaves policy/revoked/new clients unchanged', async () => {
        const f = await fixture()
        let consent = structuredClone(DEFAULT_AGENT_AUTHORING_CONSENT)
        const set = vi.fn(async (revision, workspaceId, clientId, enabled) => {
            consent = updateAgentAuthoringConsent(consent, revision, workspaceId, clientId, enabled)
            return consent
        })
        const runtime = f.createRuntime({ authoringConsent: { get: () => consent, set } })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await expect(runtime.changeAuthoringApproval(0, 'unknown', true)).rejects.toThrow('unavailable')
        expect(set).not.toHaveBeenCalled()
        await runtime.changeAuthoringApproval(0, 'client-1', true)
        expect(runtime.getSnapshot().authoringConsent).toEqual({ schemaVersion: 1, revision: 1,
            approvedClients: [{ workspaceId: 'workspace-1', clientId: 'client-1' }] })
        expect(runtime.getSnapshot().policy).toEqual(DEFAULT_AGENT_EXECUTION_POLICY)
        await runtime.changeClient('register', 'New connection')
        expect(runtime.getSnapshot().authoringConsent.approvedClients).toHaveLength(1)
        await runtime.changeAuthoringApproval(1, 'client-1', false)
        expect(runtime.getSnapshot().authoringConsent.approvedClients).toEqual([])
        await runtime.changeClient('revoke', 'client-1')
        await expect(runtime.changeAuthoringApproval(2, 'client-1', true)).rejects.toThrow('unavailable')
        expect(set).toHaveBeenCalledTimes(2)
    })
    it('routes the separate human canary decision through the signed request and normal receipt publication', async () => {
        const f = await executionFixture()
        ;(f.plan.jobs[0].compatibility as { status: string }).status = 'synthetic-only'
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await f.submitEnqueue('signed-canary')
        await runtime.poll()
        const [review] = runtime.getSnapshot().pendingApprovals
        expect(review).toMatchObject({ canaryEligible: true, reasons: ['AGENT_COMPATIBILITY_DENIED'] })
        expect(f.enqueue).not.toHaveBeenCalled()
        await runtime.decideApproval(review.requestId, 'approve-canary', review)
        expect(f.enqueue).toHaveBeenCalledTimes(1)
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'completed' })
        expect(f.getPolicy().generation.allowedCompatibilityStatuses).toEqual(['captured-pass', 'live-canary-pass'])
    })
    it('restores signed storage review and publishes its exact completion without generating work', async () => {
        const f = await executionFixture('generation.retry_storage')
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await runtime.changePolicy(0, { ...f.getPolicy(), globalPause: true })
        await f.submit('storage-after-restart', { name: 'generation.retry_storage', input: { runId: 'batch-storage', jobId: 'job-storage' } })
        await runtime.poll()
        expect(f.results.get('storage-after-restart')).toMatchObject({ state: 'needs-input' })
        expect(f.retryStorage).not.toHaveBeenCalled()
        await runtime.stop()
        resetIndexedDBConnectionForRetry()
        const reopened = f.createRuntime()
        await reopened.start(Promise.resolve({ inboxReady: true }))
        const [review] = reopened.getSnapshot().pendingApprovals
        expect(review).toMatchObject({ command: 'generation.retry_storage', runId: 'batch-storage', jobId: 'job-storage', artifactId: 'artifact-storage' })
        await reopened.decideApproval(review.requestId, 'approve', review)
        expect(f.retryStorage).toHaveBeenCalledTimes(1)
        expect(f.enqueue).not.toHaveBeenCalled()
        expect(f.cancel).not.toHaveBeenCalled()
        expect(f.results.get(review.requestId)).toEqual(await f.receipts.get(review.requestId))
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'completed', result: { status: 'storage-registered' } })
        expect(reopened.getSnapshot().recent[0]).toMatchObject({ batchId: 'batch-storage', storageRegistered: true })
        await reopened.decideApproval(review.requestId, 'approve', review)
        expect(f.retryStorage).toHaveBeenCalledTimes(1)
    })

    it('restores authenticated cancellation review and publishes its durable acknowledgement during global pause', async () => {
        const f = await executionFixture('generation.cancel')
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await runtime.changePolicy(0, { ...f.getPolicy(), globalPause: true })
        await f.submit('cancel-after-restart', { name: 'generation.cancel', input: { runId: 'batch-cancel' } })
        await runtime.poll()
        expect(f.results.get('cancel-after-restart')).toMatchObject({ state: 'needs-input' })
        expect(f.cancel).not.toHaveBeenCalled()
        await runtime.stop()
        resetIndexedDBConnectionForRetry()
        const reopened = f.createRuntime()
        await reopened.start(Promise.resolve({ inboxReady: true }))
        const [review] = reopened.getSnapshot().pendingApprovals
        expect(review).toMatchObject({ command: 'generation.cancel', runId: 'batch-cancel' })
        await reopened.decideApproval(review.requestId, 'approve', review)
        expect(f.cancel).toHaveBeenCalledTimes(1)
        expect(f.enqueue).not.toHaveBeenCalled()
        expect(f.results.get(review.requestId)).toEqual(await f.receipts.get(review.requestId))
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'completed', result: { status: 'cancel-requested' } })
        expect(reopened.getSnapshot().recent[0]).toMatchObject({ batchId: 'batch-cancel', cancelRequested: true })
        await reopened.decideApproval(review.requestId, 'approve', review)
        expect(f.cancel).toHaveBeenCalledTimes(1)
    })

    it('rechecks the registered client before a pending cancellation can execute', async () => {
        const f = await executionFixture('generation.cancel')
        await f.submit('cancel-revoked', { name: 'generation.cancel', input: { runId: 'batch-cancel' } })
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        const [review] = runtime.getSnapshot().pendingApprovals
        await runtime.changeClient('revoke', 'client-1')
        await runtime.decideApproval(review.requestId, 'approve', review)
        expect(f.cancel).not.toHaveBeenCalled()
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'rejected' })
    })

    it('rechecks pending policy persistence after asynchronous native authentication', async () => {
        const f = await executionFixture()
        const original = f.native.authentication(() => 'owner-1')
        let blocked = false
        let release!: () => void
        let entered!: () => void
        const waiting = new Promise<void>(resolve => { entered = resolve })
        f.native.authentication = () => ({ authenticate: async (...args) => {
            const identity = await original.authenticate(...args)
            if (blocked) {
                entered()
                await new Promise<void>(resolve => { release = resolve })
            }
            return identity
        } })
        const runtime = f.createRuntime()
        await f.submitEnqueue('policy-save-during-auth')
        await runtime.start(Promise.resolve({ inboxReady: true }))
        const [review] = runtime.getSnapshot().pendingApprovals
        blocked = true
        const approving = runtime.decideApproval(review.requestId, 'approve', review)
        await waiting
        f.setSaving(true); release()
        await approving
        f.setSaving(false)
        expect(f.enqueue).not.toHaveBeenCalled()
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'rejected' })
    })

    it('restores retired approval requests, publishes the same receipt on approval, and exposes its Queue batch', async () => {
        const f = await executionFixture()
        await f.submitEnqueue('review-after-restart')
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        expect(f.ready.size).toBe(0)
        expect(f.results.get('review-after-restart')).toMatchObject({ state: 'needs-input' })
        expect(runtime.getSnapshot().pendingApprovals).toHaveLength(1)
        await runtime.stop()
        resetIndexedDBConnectionForRetry()
        const reopened = f.createRuntime()
        await reopened.start(Promise.resolve({ inboxReady: true }))
        const [review] = reopened.getSnapshot().pendingApprovals
        await reopened.decideApproval(review.requestId, 'approve', review)
        expect(f.enqueue).toHaveBeenCalledTimes(1)
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'completed', result: { status: 'ready' } })
        expect(reopened.getSnapshot().recent[0].batchId).toMatch(/^main-batch-agent-/)
        expect(reopened.getSnapshot().pendingApprovals).toEqual([])
        await reopened.decideApproval(review.requestId, 'approve', review)
        expect(f.enqueue).toHaveBeenCalledTimes(1)
    })

    it('recovers a failed approval projection without another Queue write', async () => {
        const f = await executionFixture(); const runtime = f.createRuntime()
        await f.submitEnqueue('approval-projection')
        await runtime.start(Promise.resolve({ inboxReady: true }))
        const [review] = runtime.getSnapshot().pendingApprovals
        vi.mocked(f.native.publish).mockRejectedValueOnce(new Error('projection failed'))
        await expect(runtime.decideApproval(review.requestId, 'approve', review)).rejects.toThrow('projection failed')
        expect(runtime.getSnapshot().status).toBe('app-unavailable')
        expect(f.enqueue).toHaveBeenCalledTimes(1)
        await runtime.start()
        expect(f.results.get(review.requestId)).toMatchObject({ state: 'completed' })
        expect(f.enqueue).toHaveBeenCalledTimes(1)
    })

    it('gates dispatch while policy persistence is pending and refreshes capabilities when policy changes', async () => {
        const f = await executionFixture(); const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        let finish!: () => void
        f.persistPolicy.mockImplementationOnce(async (revision, next) => {
            f.setSaving(true)
            await new Promise<void>(resolve => { finish = resolve })
            f.setSaving(false)
            return { ...next, revision: revision + 1 }
        })
        const changing = runtime.changePolicy(0, f.getPolicy())
        await vi.waitFor(() => expect(f.persistPolicy).toHaveBeenCalled())
        await f.submitEnqueue('during-policy-save'); await runtime.poll()
        expect(f.ready.has('during-policy-save')).toBe(true)
        expect(runtime.getSnapshot().changingExecution).toBe(true)
        await expect(runtime.changeClient('rotate', 'client-1')).rejects.toThrow()
        finish(); await changing
        await runtime.changePolicy(0, { ...f.getPolicy(), mode: 'observe' })
        expect(runtime.getSnapshot().capabilities.find(item => item.command === 'generation.enqueue')?.available).toBe(false)
        expect(runtime.getSnapshot().capabilities.find(item => item.command === 'workspace.get_snapshot')?.available).toBe(true)
        await runtime.poll()
        expect(f.enqueue).not.toHaveBeenCalled()
    })

    it('stop waits for a local decision and prevents an enqueue whose final authentication crossed stop', async () => {
        const f = await executionFixture(); const runtime = f.createRuntime()
        await f.submitEnqueue('stop-before-approval')
        await runtime.start(Promise.resolve({ inboxReady: true }))
        const [review] = runtime.getSnapshot().pendingApprovals
        const deciding = runtime.decideApproval(review.requestId, 'approve', review)
        const stopped = runtime.stop()
        await expect(deciding).rejects.toThrow('Agent inbox stopped')
        await stopped
        expect(f.enqueue).not.toHaveBeenCalled()
        expect(runtime.getSnapshot().status).toBe('stopped')
    })

    it('retires rejected oversized and invalid-encoding files and continues with a valid request', async () => {
        const f = await fixture()
        f.ready.set('oversized', 'native bounded read fixture')
        f.ready.set('invalid-encoding', 'native encoding fixture')
        await f.submit('valid-after-rejections')
        const read = f.native.read
        f.native.read = vi.fn(async (token, id, max) => {
            if (id === 'oversized') throw new AgentCommandError('REQUEST_TOO_LARGE')
            if (id === 'invalid-encoding') throw new AgentCommandError('INVALID_ENVELOPE')
            return read(token, id, max)
        })
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        expect(runtime.getSnapshot().status).toBe('ready')
        expect(f.results.get('oversized')).toEqual({ accepted: false, code: 'REQUEST_TOO_LARGE' })
        expect(f.results.get('invalid-encoding')).toEqual({ accepted: false, code: 'INVALID_ENVELOPE' })
        expect(f.results.get('valid-after-rejections')).toMatchObject({ state: 'completed' })
        expect(f.ready.size).toBe(0)
        expect(f.execute).toHaveBeenCalledTimes(1)
    })

    it('stops the initial scan immediately after in-flight work and serializes resume behind owner cleanup', async () => {
        const f = await fixture(); const runtime = f.createRuntime()
        let finishHandler!: () => void
        const handlerGate = new Promise<void>(resolve => { finishHandler = resolve })
        f.execute.mockImplementationOnce(async () => { await handlerGate; return { totalDrafts: 0 } })
        await f.submit('first-on-start'); await f.submit('second-on-start')
        const starting = runtime.start(Promise.resolve({ inboxReady: true }))
        await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1))
        let finishRelease!: () => void
        const releaseGate = new Promise<void>(resolve => { finishRelease = resolve })
        const originalRelease = f.native.release
        f.native.release = vi.fn(async token => { await releaseGate; await originalRelease(token) })
        const stopping = runtime.stop()
        expect(runtime.getSnapshot().status).toBe('stopping')
        const resuming = runtime.start()
        finishHandler(); await starting
        expect(f.execute).toHaveBeenCalledTimes(1)
        expect(f.native.acquire).toHaveBeenCalledTimes(1)
        finishRelease(); await stopping; await resuming
        expect(f.native.acquire).toHaveBeenCalledTimes(2)
        expect(f.execute).toHaveBeenCalledTimes(2)
        expect(runtime.getSnapshot().status).toBe('ready')
    })

    it('waits for successful recovery before hydration/ownership and rejects both resolved and thrown failures', async () => {
        const f = await fixture()
        let release!: (value: { inboxReady: boolean }) => void
        const recovery = new Promise<{ inboxReady: boolean }>(resolve => { release = resolve })
        const runtime = f.createRuntime()
        const starting = runtime.start(recovery)
        await vi.waitFor(() => expect(f.native.initialize).toHaveBeenCalled())
        expect(f.createHandlers).not.toHaveBeenCalled(); expect(f.native.acquire).not.toHaveBeenCalled()
        expect(runtime.getSnapshot().capabilities.every(item => !item.available)).toBe(true)
        release({ inboxReady: false }); await starting
        expect(runtime.getSnapshot().status).toBe('app-unavailable')
        expect(f.native.list).not.toHaveBeenCalled()
        await f.createRuntime().start(Promise.reject(new Error('recovery failed')))
        expect(f.native.acquire).not.toHaveBeenCalled()
    })
    it('processes separate requests, projects the dispatcher registry and preserves stop/resume ownership', async () => {
        const f = await fixture(); const runtime = f.createRuntime()
        await f.submit('first'); await f.submit('second')
        await runtime.start(Promise.resolve({ inboxReady: true }))
        expect(runtime.getSnapshot().status).toBe('ready')
        expect(f.execute).toHaveBeenCalledTimes(2); expect(f.results.size).toBe(2); expect(f.ready.size).toBe(0)
        expect(runtime.getSnapshot().capabilities.find(item => item.command === 'workspace.get_snapshot')?.available).toBe(true)
        expect(runtime.getSnapshot().capabilities.find(item => item.command === 'generation.enqueue')?.available).toBe(false)
        await runtime.stop()
        expect(runtime.getSnapshot().capabilities.every(item => !item.available)).toBe(true)
        await runtime.start()
        expect(runtime.getSnapshot().status).toBe('ready'); expect(f.execute).toHaveBeenCalledTimes(2)
        expect(f.native.acquire).toHaveBeenCalledTimes(2)
    })
    it('recovers failed publication through an exact saved receipt without entering the handler twice', async () => {
        const f = await fixture(); await f.submit('durable-result')
        vi.mocked(f.native.publish).mockRejectedValueOnce(new Error('disk failed'))
        const runtime = f.createRuntime(); await runtime.start(Promise.resolve({ inboxReady: true }))
        expect(runtime.getSnapshot().status).toBe('app-unavailable'); expect(f.execute).toHaveBeenCalledTimes(1)
        expect(f.native.reject).not.toHaveBeenCalled(); expect(f.ready.has('durable-result')).toBe(true)
        resetIndexedDBConnectionForRetry()
        const reopened = f.createRuntime(); await reopened.start(Promise.resolve({ inboxReady: true }))
        expect(reopened.getSnapshot().status).toBe('ready')
        expect(f.results.get('durable-result')).toMatchObject({ state: 'completed' })
        expect(f.execute).toHaveBeenCalledTimes(1)
    })
    it('drains in-flight planning before a human revokes the client and rejects subsequent signed requests', async () => {
        const f = await fixture(); const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        let release!: () => void
        const pending = new Promise<void>(resolve => { release = resolve })
        f.execute.mockImplementationOnce(async () => { await pending; return { totalDrafts: 0 } })
        await f.submit('inflight'); const polling = runtime.poll()
        await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1))
        const revoking = runtime.changeClient('revoke', 'client-1')
        expect(f.native.revoke).not.toHaveBeenCalled()
        release(); await polling; await revoking
        expect(f.native.revoke).toHaveBeenCalledTimes(1)
        await f.submit('after-revoke'); await runtime.poll()
        expect(f.results.get('after-revoke')).toMatchObject({ accepted: false, code: 'AUTHENTICATION_FAILED' })
        expect(f.execute).toHaveBeenCalledTimes(1)
    })
    it('fails closed before processing when another owner is present or native initialization fails', async () => {
        const f = await fixture(); vi.mocked(f.native.acquire).mockResolvedValueOnce(null)
        const runtime = f.createRuntime(); await runtime.start(Promise.resolve({ inboxReady: true }))
        expect(runtime.getSnapshot().status).toBe('busy'); expect(f.native.list).not.toHaveBeenCalled()
        vi.mocked(f.native.initialize).mockRejectedValueOnce(new Error('ACL is not private'))
        const denied = f.createRuntime(); await denied.start(Promise.resolve({ inboxReady: true }))
        expect(denied.getSnapshot().status).toBe('app-unavailable'); expect(f.execute).not.toHaveBeenCalled()
    })
})

describe('agent activity, telemetry and poll-receipt bounds', () => {
    beforeEach(() => { useAgentTelemetryStore.getState().resetForTests() })

    const getRunHandler = (execute = vi.fn(async () => ({ found: false }))) => ({
        command: 'generation.get_run' as const, effect: 'read' as const, validate: (input: {}) => input, execute,
    })

    it('keeps read commands out of recent activity while recording mutations and registering the Queue batch', async () => {
        const f = await executionFixture()
        const runtime = f.createRuntime({ createHandlers: async () => [
            { command: 'workspace.get_snapshot' as const, effect: 'read' as const, validate: (input: {}) => input, execute: f.execute },
            getRunHandler(),
        ] })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await runtime.changePolicy(0, { ...f.getPolicy(), mode: 'bounded-auto', boundedAutoExpiresAt: new Date(Date.now() + 3_600_000).toISOString() })
        await f.submit('read-snapshot')
        await f.submit('mcp-poll-read-run', { name: 'generation.get_run', input: { runId: 'batch-1' } })
        await f.submitEnqueue('auto-enqueue')
        await runtime.poll()

        expect(f.results.get('read-snapshot')).toMatchObject({ state: 'completed' })
        expect(f.results.get('mcp-poll-read-run')).toMatchObject({ state: 'completed', command: 'generation.get_run' })
        const recent = runtime.getSnapshot().recent
        expect(recent.map(item => item.requestId)).toEqual(['auto-enqueue'])
        expect(recent[0].batchId).toMatch(/^main-batch-agent-/)
        const batchId = recent[0].batchId!
        expect(useAgentTelemetryStore.getState().activeRuns[batchId]).toMatchObject({
            batchId, requestId: 'auto-enqueue', clientId: 'client-1', clientLabel: 'Local reviewer', state: 'queued', totalJobs: 1,
        })
        expect(useAgentTelemetryStore.getState().runtimeStatus).toBe('ready')
    })

    it('publishes pending approvals to the telemetry store with the client label', async () => {
        const f = await executionFixture()
        const runtime = f.createRuntime()
        await f.submitEnqueue('awaiting-approval')
        await runtime.start(Promise.resolve({ inboxReady: true }))
        expect(useAgentTelemetryStore.getState().pendingApprovals).toEqual([expect.objectContaining({
            requestId: 'awaiting-approval', command: 'generation.enqueue', clientId: 'client-1', clientLabel: 'Local reviewer',
            imageCount: 1, estimatedAnlas: 7,
        })])
        const [review] = runtime.getSnapshot().pendingApprovals
        await runtime.decideApproval(review.requestId, 'approve', review)
        expect(useAgentTelemetryStore.getState().pendingApprovals).toEqual([])
    })

    it('prunes only mcp-poll receipts to the newest bound and never deletes mutation receipts', async () => {
        const receipts = new IndexedDbCommandReceiptRepository()
        const claim = (requestId: string, command: 'generation.get_run' | 'generation.enqueue', observedAt: string) => receipts.claim({
            schemaVersion: 1, requestId, requestHash: `sha256:${'b'.repeat(64)}`, authenticatedClientId: 'client-1', command,
            state: 'accepted', observedAt, resultSchemaVersion: 1, result: null, resultDigest: null,
        })
        const base = Date.parse('2026-12-21T00:00:00.000Z')
        for (let index = 0; index < 30; index += 1) {
            await claim(`mcp-poll-${String(index).padStart(2, '0')}`, 'generation.get_run', new Date(base + index * 1_000).toISOString())
        }
        await claim('enqueue-old', 'generation.enqueue', new Date(base - 60_000).toISOString())
        await claim('mcp-poll-mutation', 'generation.enqueue', new Date(base - 60_000).toISOString())
        await claim('first-poll-not-mcp', 'generation.get_run', new Date(base - 60_000).toISOString())

        expect(await receipts.prunePollReceipts(24)).toBe(6)
        for (let index = 0; index < 6; index += 1) expect(await receipts.get(`mcp-poll-0${index}`)).toBeNull()
        for (let index = 6; index < 30; index += 1) {
            expect(await receipts.get(`mcp-poll-${String(index).padStart(2, '0')}`)).toMatchObject({ schemaVersion: 1, command: 'generation.get_run' })
        }
        expect(await receipts.get('enqueue-old')).toMatchObject({ schemaVersion: 1, command: 'generation.enqueue', state: 'accepted' })
        expect(await receipts.get('mcp-poll-mutation')).toMatchObject({ schemaVersion: 1, command: 'generation.enqueue', state: 'accepted' })
        expect(await receipts.get('first-poll-not-mcp')).toMatchObject({ command: 'generation.get_run' })
        expect(await receipts.prunePollReceipts(24)).toBe(0)
    })

    it('starts receipt and native result pruning from the inbox loop without waiting for it', async () => {
        const f = await fixture()
        const receipts = new IndexedDbCommandReceiptRepository()
        let finishPrune!: (removed: number) => void
        const prunePollReceipts = vi.spyOn(receipts, 'prunePollReceipts').mockImplementation(() => new Promise(resolve => { finishPrune = resolve }))
        const prunePollResults = vi.fn(async () => { throw new Error('native prune failed') })
        f.native.prunePollResults = prunePollResults
        const runtime = f.createRuntime({ receipts, createHandlers: async () => [getRunHandler()] })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        for (let index = 0; index < 21; index += 1) {
            await f.submit(`mcp-poll-loop-${index}`, { name: 'generation.get_run', input: { runId: 'batch-1' } })
            await runtime.poll()
        }
        expect(f.results.get('mcp-poll-loop-20')).toMatchObject({ state: 'completed' })
        expect(prunePollReceipts).toHaveBeenCalledTimes(1)
        expect(prunePollReceipts).toHaveBeenCalledWith(24)
        expect(prunePollResults).toHaveBeenCalledWith('owner-1', 24)
        expect(runtime.getSnapshot().recent).toEqual([])
        finishPrune(0)
        expect(runtime.getSnapshot().status).toBe('ready')
    })
})

describe('native inbox push wakeups', () => {
    const withPush = async () => {
        const f = await fixture()
        const push = { fire: (): void => { throw new Error('push listener was not attached') } }
        const unlisten = vi.fn()
        f.native.subscribeInboxReady = vi.fn(async (onReady: () => void) => { push.fire = onReady; return unlisten })
        return { ...f, push, unlisten }
    }

    it('re-polls after a push that lands mid-scan so the new request is handled within one cycle', async () => {
        const f = await withPush()
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        let finishSlow!: () => void
        const slowGate = new Promise<void>(resolve => { finishSlow = resolve })
        f.execute.mockImplementationOnce(async () => { await slowGate; return { totalDrafts: 0 } })
        await f.submit('slow-first')
        const firstScan = runtime.poll()
        await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1))
        const listsBeforePush = vi.mocked(f.native.list).mock.calls.length

        // The running scan already listed the inbox, so only the push can bring this request in before the 15 s tick.
        await f.submit('arrived-mid-scan')
        f.push.fire()
        expect(vi.mocked(f.native.list).mock.calls.length).toBe(listsBeforePush)
        finishSlow(); await firstScan

        await vi.waitFor(() => expect(f.results.get('arrived-mid-scan')).toMatchObject({ state: 'completed' }))
        expect(f.results.get('slow-first')).toMatchObject({ state: 'completed' })
        expect(f.execute).toHaveBeenCalledTimes(2)
        expect(vi.mocked(f.native.list).mock.calls.length).toBe(listsBeforePush + 1)
        expect(f.ready.size).toBe(0)
    })

    it('uses a 15 s safety tick with native push, keeps 1 s without it, and unlistens on stop', async () => {
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
        const pollDelays = () => setTimeoutSpy.mock.calls.map(call => call[1]).filter(delay => delay === 15_000 || delay === 1_000)

        const pushed = await withPush()
        const pushedRuntime = pushed.createRuntime()
        await pushedRuntime.start(Promise.resolve({ inboxReady: true }))
        expect(pushed.native.subscribeInboxReady).toHaveBeenCalledTimes(1)
        expect(pollDelays()).toEqual([15_000])
        await pushedRuntime.stop()
        expect(pushed.unlisten).toHaveBeenCalledTimes(1)

        setTimeoutSpy.mockClear()
        const fallback = await fixture()
        fallback.native.subscribeInboxReady = vi.fn(async () => null)
        const fallbackRuntime = fallback.createRuntime()
        await fallbackRuntime.start(Promise.resolve({ inboxReady: true }))
        expect(pollDelays()).toEqual([1_000])
        await fallbackRuntime.stop()

        // A push subscription that throws is treated as unavailable and never blocks startup.
        setTimeoutSpy.mockClear()
        const broken = await fixture()
        broken.native.subscribeInboxReady = vi.fn(async () => { throw new Error('event plugin missing') })
        const brokenRuntime = broken.createRuntime()
        await brokenRuntime.start(Promise.resolve({ inboxReady: true }))
        expect(brokenRuntime.getSnapshot().status).toBe('ready')
        expect(pollDelays()).toEqual([1_000])
    })

    it('handles a push immediately while the window is hidden and unfocused', async () => {
        vi.stubGlobal('document', { visibilityState: 'hidden', hidden: true, hasFocus: () => false })
        const f = await withPush()
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await f.submit('hidden-push')
        f.push.fire()
        await vi.waitFor(() => expect(f.results.get('hidden-push')).toMatchObject({ state: 'completed' }))
        expect(runtime.getSnapshot().status).toBe('ready')
    })

    it('keeps a push that arrives during a client change and polls right after it', async () => {
        const f = await withPush()
        const runtime = f.createRuntime()
        await runtime.start(Promise.resolve({ inboxReady: true }))
        let finishRegister!: () => void
        const registerGate = new Promise<void>(resolve => { finishRegister = resolve })
        const originalRegister = f.native.register
        f.native.register = vi.fn(async (label: string, actorKind: 'agent' | 'service') => { await registerGate; return originalRegister(label, actorKind) })
        const changing = runtime.changeClient('register', 'Second helper')
        await f.submit('during-client-change')
        f.push.fire()
        await Promise.resolve()
        expect(f.results.has('during-client-change')).toBe(false)
        finishRegister(); await changing
        await vi.waitFor(() => expect(f.results.get('during-client-change')).toMatchObject({ state: 'completed' }))
    })
})

describe('per-request timing files', () => {
    const timingStore = () => {
        const files = new Map<string, Record<string, unknown> & { spans: { name: string; offsetMs: number; ms: number; detail?: Record<string, number> }[] }>()
        return { files, write: vi.fn(async (requestId: string, content: string) => { files.set(requestId, JSON.parse(content)) }), prune: vi.fn(async () => undefined) }
    }

    it('writes one file per processed request with that request\'s spans, offsets from its start, and no text', async () => {
        const f = await executionFixture()
        const timings = timingStore()
        const runtime = f.createRuntime({ timings })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await f.submit('timed-read')
        await f.submitEnqueue('timed-enqueue')
        await runtime.poll()
        await vi.waitFor(() => expect(timings.write).toHaveBeenCalledTimes(2))
        expect([...timings.files.keys()].sort()).toEqual(['timed-enqueue', 'timed-read'])
        const read = timings.files.get('timed-read')!
        expect(read).toMatchObject({ schemaVersion: 1, requestId: 'timed-read', command: 'workspace.get_snapshot', outcome: 'projected' })
        expect(read.spans.map(span => span.name)).toEqual(expect.arrayContaining(['agent-inbox:read', 'agent-dispatch:total',
            'agent-dispatch:authenticate', 'agent-dispatch:receipt-claim', 'agent-dispatch:handler', 'agent-dispatch:receipt-finish',
            'agent-inbox:publish-result', 'agent-inbox:retire']))
        // Spans of the other request never leak into this file.
        expect(read.spans.some(span => span.name.startsWith('agent-exec:'))).toBe(false)
        const enqueue = timings.files.get('timed-enqueue')!
        expect(enqueue.command).toBe('generation.enqueue')
        const names = enqueue.spans.map(span => span.name)
        // The default policy stores the request for approval: admission spans, no reservation or Queue call.
        expect(names).toEqual(expect.arrayContaining(['agent-exec:plan-get', 'agent-exec:eligibility', 'agent-exec:client-authorized',
            'agent-exec:validate', 'agent-exec:refresh-exposure', 'agent-exec:store-pending', 'agent-exec:ledger-change',
            'agent-ledger:get', 'agent-ledger:read', 'agent-ledger:validation', 'agent-ledger:compare-and-set', 'agent-ledger:cas-write']))
        expect(names).not.toContain('agent-exec:enqueue')
        expect(enqueue.spans.find(span => span.name === 'agent-ledger:validation')?.detail).toMatchObject({ worker: 0, compacted: 0 })
        expect(enqueue.spans.find(span => span.name === 'agent-ledger:get')?.detail).toHaveProperty('cacheHit')
        for (const file of [read, enqueue]) {
            expect(file.totalMs).toBeGreaterThanOrEqual(0)
            for (const span of file.spans) {
                expect(span.offsetMs).toBeGreaterThanOrEqual(0)
                expect(span.offsetMs + span.ms).toBeLessThanOrEqual(Number(file.totalMs) + 0.2)
                expect(Object.values(span.detail ?? {}).every(value => typeof value === 'number')).toBe(true)
            }
            // The handler is nested inside the dispatcher's total span.
            const total = file.spans.find(span => span.name === 'agent-dispatch:total')!
            const handler = file.spans.find(span => span.name === 'agent-dispatch:handler')!
            expect(handler.offsetMs).toBeGreaterThanOrEqual(total.offsetMs)
            expect(handler.offsetMs + handler.ms).toBeLessThanOrEqual(total.offsetMs + total.ms + 0.2)
        }
        // Pruning runs on the first write of a session, not on every request.
        expect(timings.prune).toHaveBeenCalledTimes(1)
    })

    it('separates reservation, the Queue call and settlement on the automatic enqueue path', async () => {
        const f = await executionFixture()
        const timings = timingStore()
        const runtime = f.createRuntime({ timings })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await runtime.changePolicy(0, { ...f.getPolicy(), mode: 'bounded-auto', boundedAutoExpiresAt: new Date(Date.now() + 3_600_000).toISOString() })
        await f.submitEnqueue('timed-auto-enqueue')
        await runtime.poll()
        expect(f.enqueue).toHaveBeenCalledTimes(1)
        await vi.waitFor(() => expect(timings.files.has('timed-auto-enqueue')).toBe(true))
        const spans = timings.files.get('timed-auto-enqueue')!.spans
        expect(spans.map(span => span.name)).toEqual(expect.arrayContaining(['agent-exec:execute', 'agent-exec:reserve',
            'agent-exec:enqueue', 'agent-exec:settle', 'agent-exec:receipt-publish']))
        // The handler's eligibility result is reused: one eligibility pass, one plan validation.
        expect(spans.filter(span => span.name === 'agent-exec:eligibility')).toHaveLength(1)
        expect(spans.filter(span => span.name === 'agent-exec:ledger-change').length).toBeGreaterThanOrEqual(3)
    })

    it('records a pre-acceptance rejection without a command name', async () => {
        const f = await fixture()
        const timings = timingStore()
        const runtime = f.createRuntime({ timings })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        f.ready.set('timed-invalid', '{"requestId":"timed-invalid"}')
        await runtime.poll()
        await vi.waitFor(() => expect(timings.files.get('timed-invalid')).toMatchObject({ outcome: 'rejected' }))
        expect(timings.files.get('timed-invalid')).not.toHaveProperty('command')
        expect(timings.files.get('timed-invalid')!.spans.map(span => span.name)).toContain('agent-inbox:publish-rejection')
    })

    it.each([
        ['rejects', () => Promise.reject(new Error('disk full'))],
        ['throws', () => { throw new Error('no fs') }],
        ['never settles', () => new Promise<void>(() => undefined)],
    ])('leaves the request outcome unchanged when the writer %s', async (_label, write) => {
        const f = await fixture()
        const prune = vi.fn(async () => { throw new Error('prune failed') })
        const runtime = f.createRuntime({ timings: { write: vi.fn(write), prune } })
        await runtime.start(Promise.resolve({ inboxReady: true }))
        await f.submit('timed-write-fails')
        await runtime.poll()
        expect(f.results.get('timed-write-fails')).toMatchObject({ state: 'completed', command: 'workspace.get_snapshot' })
        expect(f.native.retire).toHaveBeenCalledWith('owner-1', 'timed-write-fails')
        expect(runtime.getSnapshot().status).toBe('ready')
        await f.submit('timed-after-failure')
        await runtime.poll()
        expect(f.results.get('timed-after-failure')).toMatchObject({ state: 'completed' })
        expect(f.execute).toHaveBeenCalledTimes(2)
    })
})
