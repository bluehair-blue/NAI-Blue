import { describe, expect, it, vi } from 'vitest'
import { createAgentArtifactUpscalePort, AGENT_UPSCALE_DIRECTORY } from '@/composition-root/agent-artifact-upscale'
import { createAgentExecutionCoordinator } from '@/application/agent/agent-execution-coordinator'
import { agentRequestHash, assertAgentPublicValue, type AgentCommandEnvelope } from '@/application/agent/agent-command-contract'
import type { AgentCommandReceipt, CommandReceiptRepository } from '@/application/agent/command-receipt-repository'
import { DEFAULT_AGENT_EXECUTION_POLICY, type AgentExecutionPolicy } from '@/application/agent/agent-execution-policy'
import {
    DEFAULT_AGENT_GENERATION_CONSENT,
    updateAgentGenerationConsent,
    type AgentGenerationConsent,
} from '@/application/agent/agent-generation-consent'
import { parseAgentExecutionLedger, type AgentExecutionLedger, type AgentExecutionRepository } from '@/application/agent/agent-execution-repository'
import type { GenerationPlanRepository } from '@/application/generation/generation-plan-repository'
import type { ArtifactRecord, CreateArtifactRecordInput } from '@/domain/organizer/types'
import { sha256Bytes } from '@/lib/binary-digest'
import { SmartToolHttpError } from '@/services/smart-tools'
import type { OutputFileRef } from '@/services/output/platform-adapter'
import type { JsonObject } from '@/domain/composition/types'

const WORKSPACE = 'workspace-upscale'
const CLIENT = 'client-upscale'
const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const makePng = (seed: number, extraLength = 16): Uint8Array => {
    const out = new Uint8Array(PNG_HEADER.length + extraLength)
    out.set(PNG_HEADER, 0)
    out.fill(seed & 0xff, PNG_HEADER.length)
    return out
}
const toDataUrl = (bytes: Uint8Array) => {
    let bin = ''
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i])
    return `data:image/png;base64,${btoa(bin)}`
}

function memoryPlatform() {
    const files = new Map<string, Uint8Array>()
    return {
        files,
        resolveDirectory: async () => ({ path: 'Pictures/NAI_Blue_Upscale', displayPath: 'Pictures/NAI_Blue_Upscale' }),
        ensureDirectory: async () => undefined,
        exists: async (file: OutputFileRef) => files.has(file.path),
        readFile: async (file: OutputFileRef) => {
            const bytes = files.get(file.path)
            if (!bytes) throw new Error('ENOENT')
            return new Uint8Array(bytes)
        },
        writeFile: async (file: OutputFileRef, bytes: Uint8Array) => { files.set(file.path, new Uint8Array(bytes)) },
        commitSiblingIfAbsent: async (from: OutputFileRef, to: OutputFileRef) => {
            if (files.has(to.path)) return { status: 'destination-exists' as const }
            const bytes = files.get(from.path)
            if (!bytes) throw new Error('ENOENT')
            files.set(to.path, new Uint8Array(bytes))
            files.delete(from.path)
            return { status: 'committed' as const }
        },
        remove: async (file: OutputFileRef) => { files.delete(file.path) },
    }
}

function memoryReceipts(): CommandReceiptRepository & { map: Map<string, AgentCommandReceipt> } {
    const map = new Map<string, AgentCommandReceipt>()
    return {
        map,
        get: async id => map.get(id) ?? null,
        claim: async receipt => {
            const existing = map.get(receipt.requestId)
            if (existing) return { status: 'existing', receipt: existing }
            map.set(receipt.requestId, receipt)
            return { status: 'claimed', receipt }
        },
        finish: async (_expected, next) => { map.set(next.requestId, next); return next },
    }
}

function memoryLedger(): AgentExecutionRepository & { current: AgentExecutionLedger | null } {
    const store = { current: null as AgentExecutionLedger | null }
    return {
        get current() { return store.current },
        set current(val) { store.current = val },
        get: async ws => store.current ? parseAgentExecutionLedger(structuredClone(store.current), ws) : null,
        compareAndSet: async (expected, next) => {
            if ((expected?.revision ?? -1) !== (store.current?.revision ?? -1)) return false
            store.current = parseAgentExecutionLedger(structuredClone(next), next.workspaceId)
            return true
        },
    }
}

function makeEnvelope(requestId: string, input: JsonObject, expiresAt = '2026-12-16T05:00:00.000Z'): AgentCommandEnvelope {
    const unsigned = {
        schemaVersion: 1 as const,
        requestId,
        submittedAt: '2026-12-16T04:00:00.000Z',
        expiresAt,
        context: { apiVersion: 'nai-blue.agent/v1alpha1' as const, workspaceId: WORKSPACE, clientId: CLIENT, actor: { kind: 'agent' as const }, idempotencyKey: requestId },
        command: { name: 'artifact.upscale' as const, input },
    }
    return {
        ...unsigned,
        requestHash: agentRequestHash({ ...unsigned, requestHash: `sha256:${'0'.repeat(64)}`, authentication: { scheme: 'hmac-sha256', keyId: 'k1', signature: `hmac-sha256:${'0'.repeat(64)}` } }),
        authentication: { scheme: 'hmac-sha256', keyId: 'k1', signature: `hmac-sha256:${'1'.repeat(64)}` },
    }
}

async function setup(overrides: {
    policy?: Partial<AgentExecutionPolicy>
    consent?: boolean
    sourceDims?: { width: number; height: number }
    outputDims?: { width: number; height: number }
    gateBusy?: boolean
    hasToken?: boolean
    upscaleImpl?: (dataUrl: string, token: string, billing?: Parameters<NonNullable<Parameters<typeof createAgentArtifactUpscalePort>[0]['upscale']>>[2]) => Promise<string>
} = {}) {
    const sourceBytes = makePng(11, 64)
    const sourceChecksum = await sha256Bytes(sourceBytes) as `sha256:${string}`
    const outputBytes = makePng(22, 128)
    const outputChecksum = await sha256Bytes(outputBytes) as `sha256:${string}`
    const artifactsMap = new Map<string, ArtifactRecord>()
    const artifacts = {
        get: async (id: string) => artifactsMap.get(id) ?? null,
        putOriginal: async (input: CreateArtifactRecordInput): Promise<ArtifactRecord> => {
            const record: ArtifactRecord = {
                artifactId: input.artifactId,
                schemaVersion: 1,
                sourceJobId: input.sourceJobId,
                sourceSceneId: input.sourceSceneId,
                createdAt: 1,
                updatedAt: 1,
                original: { file: input.file, format: input.format, contentChecksum: input.contentChecksum, size: input.size },
                derivatives: [],
            }
            artifactsMap.set(record.artifactId, record)
            return record
        },
    }
    const platform = memoryPlatform()
    const receipts = memoryReceipts()
    const ledgerRepo = memoryLedger()
    let currentPolicy: AgentExecutionPolicy = { ...structuredClone(DEFAULT_AGENT_EXECUTION_POLICY), mode: 'suggest', ...overrides.policy }
    let currentConsent: AgentGenerationConsent = overrides.consent === false
        ? structuredClone(DEFAULT_AGENT_GENERATION_CONSENT)
        : updateAgentGenerationConsent(DEFAULT_AGENT_GENERATION_CONSENT, 0, WORKSPACE, CLIENT, true)
    const sourceDims = overrides.sourceDims ?? { width: 832, height: 1216 }
    const outputDims = overrides.outputDims ?? { width: 1664, height: 2432 }
    const upscaleSpy = vi.fn(overrides.upscaleImpl ?? (async (_dataUrl, _token, billing) => {
        if (billing?.beforeDispatch && !await billing.beforeDispatch()) throw new SmartToolHttpError('aborted', undefined, true)
        return toDataUrl(outputBytes)
    }))
    let gateBusy = overrides.gateBusy === true
    const port = createAgentArtifactUpscalePort({
        artifacts,
        platform,
        readSource: async (artifactId, checksum) => {
            if (artifactId !== 'artifact:src-1' || checksum !== sourceChecksum) throw new Error('missing')
            return { bytes: sourceBytes, mimeType: 'image/png', checksum: sourceChecksum }
        },
        decode: async bytes => bytes.length === sourceBytes.length ? sourceDims : outputDims,
        normalizePng: async dataUrl => ({ dataUrl, width: sourceDims.width, height: sourceDims.height }),
        upscale: upscaleSpy,
        getToken: () => overrides.hasToken === false ? null : { token: 'test-token', activeCredentialsAreOpus: true },
        isGateBusy: () => gateBusy,
        onBalanceRefresh: () => undefined,
        ingestIndex: async () => undefined,
    })
    const plans: GenerationPlanRepository = { get: async () => null, save: async () => undefined, list: async () => [] }
    const coordinator = createAgentExecutionCoordinator({
        workspaceId: WORKSPACE,
        repository: ledgerRepo,
        receipts,
        plans,
        getPolicy: () => currentPolicy,
        getGenerationConsent: () => currentConsent,
        now: () => '2026-12-16T04:10:00.000Z',
        isClientAuthorized: async () => true,
        ports: { validate: async () => false, enqueue: async () => ({}), reconcile: async () => null },
        upscale: port,
    })
    const invoke = async (requestId: string, maxAnlas = 5, artifactId = 'artifact:src-1', checksum = sourceChecksum) => {
        const envelope = makeEnvelope(requestId, { artifactId, contentChecksum: checksum, maxAnlas })
        await receipts.claim({ schemaVersion: 1, requestId, requestHash: envelope.requestHash, authenticatedClientId: CLIENT,
            command: 'artifact.upscale', state: 'accepted', observedAt: envelope.submittedAt, resultSchemaVersion: 1, result: null, resultDigest: null })
        const result = await coordinator.upscaleHandler!.execute(envelope.command.input, {
            envelope, identity: { clientId: CLIENT, actor: { kind: 'agent', id: `client:${CLIENT}` } },
        })
        await receipts.finish(receipts.map.get(requestId)!, {
            ...receipts.map.get(requestId)!, state: coordinator.upscaleHandler!.receiptState!(result), result, resultDigest: `sha256:${'f'.repeat(64)}`,
        })
        return result
    }
    return { coordinator, invoke, upscaleSpy, platform, artifacts, artifactsMap, receipts, ledgerRepo, sourceChecksum, outputChecksum, outputBytes,
        setGateBusy: (busy: boolean) => { gateBusy = busy },
        setPolicy: (p: AgentExecutionPolicy) => { currentPolicy = p },
        setConsent: (c: AgentGenerationConsent) => { currentConsent = c } }
}

describe('artifact.upscale durable execution, safety, dedup and crash recovery', () => {
    it('executes with active generation consent, saves non-overwriting PNG, passes public-value check and deduplicates same source', async () => {
        const ctx = await setup()
        const first = await ctx.invoke('req-1', 1)
        expect(() => assertAgentPublicValue(first)).not.toThrow()
        expect(first).toMatchObject({
            status: 'upscaled',
            contentChecksum: ctx.outputChecksum,
            width: 1664, height: 2432, sourceWidth: 832, sourceHeight: 1216,
            format: 'png', estimatedAnlas: 1,
            directory: { root: AGENT_UPSCALE_DIRECTORY.root, segments: ['NAI_Blue_Upscale'] },
        })
        expect(first).not.toHaveProperty('sourceArtifactId')
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)
        expect(ctx.platform.files.size).toBe(1)

        // Second call with a new requestId for the exact same source reuses committed output with 0 Anlas and 0 provider calls.
        const second = await ctx.invoke('req-2', 1)
        expect(second).toMatchObject({ status: 'upscaled', artifactId: first.artifactId, contentChecksum: ctx.outputChecksum, estimatedAnlas: 0 })
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)
    })

    it('parks for in-app human approval when generation consent is off, then completes upon bound approval', async () => {
        const ctx = await setup({ consent: false })
        const pending = await ctx.invoke('req-approve', 5)
        expect(pending).toEqual({ code: 'AGENT_APPROVAL_REQUIRED' })
        expect(ctx.upscaleSpy).not.toHaveBeenCalled()
        const reviews = await ctx.coordinator.pending()
        expect(reviews).toHaveLength(1)
        const review = reviews[0]
        expect(review).toMatchObject({ command: 'artifact.upscale', requestId: 'req-approve', width: 832, height: 1216, estimatedAnlas: 1, maxAnlas: 5 })
        if (review.command !== 'artifact.upscale') throw new Error('expected upscale review')
        const approved = await ctx.coordinator.approve(review.requestId, {
            requestHash: review.requestHash, artifactId: review.artifactId, contentChecksum: review.contentChecksum,
            targetHash: review.targetHash, policyRevision: review.policyRevision,
        })
        expect(approved).toMatchObject({ status: 'upscaled', contentChecksum: ctx.outputChecksum, estimatedAnlas: 1 })
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)
    })

    it('rejects deterministically before calling NovelAI when budget, 3MP, gate busy, credentials or observe mode fail', async () => {
        const overBudget = await setup({ sourceDims: { width: 1500, height: 1500 } }) // 2.25MP -> ceil(2.25*7)=16 Anlas
        expect(await overBudget.invoke('req-budget', 5)).toEqual({ code: 'UPSCALE_BUDGET_EXCEEDED', estimatedAnlas: 16 })
        expect(overBudget.upscaleSpy).not.toHaveBeenCalled()

        const tooLarge = await setup({ sourceDims: { width: 2048, height: 2048 } }) // 4MP > 3MP
        expect(await tooLarge.invoke('req-3mp', 50)).toEqual({ code: 'UPSCALE_TOO_LARGE' })
        expect(tooLarge.upscaleSpy).not.toHaveBeenCalled()

        const busy = await setup({ gateBusy: true })
        expect(await busy.invoke('req-busy', 5)).toEqual({ code: 'UPSCALE_PROVIDER_BUSY' })
        expect(busy.upscaleSpy).not.toHaveBeenCalled()

        const noToken = await setup({ hasToken: false })
        expect(await noToken.invoke('req-token', 5)).toEqual({ code: 'UPSCALE_CREDENTIALS_MISSING' })

        const observe = await setup({ policy: { mode: 'observe' } })
        expect(await observe.invoke('req-obs', 5)).toEqual({ code: 'AGENT_OBSERVE_ONLY' })
    })

    it('distinguishes deterministic 4xx refusals from unknown 5xx/network outcomes and blocks duplicate source calls on unknown', async () => {
        const refused = await setup({
            upscaleImpl: async (_d, _t, billing) => {
                await billing?.beforeDispatch?.()
                throw new SmartToolHttpError('insufficient anlas', 402)
            },
        })
        expect(await refused.invoke('req-402', 5)).toEqual({ code: 'UPSCALE_PROVIDER_REJECTED', httpStatus: 402 })

        const uncertain = await setup({
            upscaleImpl: async (_d, _t, billing) => {
                await billing?.beforeDispatch?.()
                throw new SmartToolHttpError('gateway timeout', 504)
            },
        })
        expect(await uncertain.invoke('req-504', 5)).toEqual({ code: 'AGENT_EXECUTION_UNKNOWN' })
        // Same source must now be blocked fail-closed until reconciled.
        expect(await uncertain.invoke('req-504-retry', 5)).toEqual({ code: 'UPSCALE_SOURCE_OUTCOME_UNKNOWN' })
        expect(uncertain.upscaleSpy).toHaveBeenCalledTimes(1)
    })

    it('recovers crashed received outputs from temp file without re-charging and rejects crashed pre-dispatch reservations', async () => {
        const ctx = await setup()
        // Simulate a request that received PNG bytes, wrote temp file, persisted stage='received', then failed storage commit.
        const originalCommit = ctx.platform.commitSiblingIfAbsent
        ctx.platform.commitSiblingIfAbsent = async () => { throw new Error('disk full') }
        const failed = await ctx.invoke('req-recover', 5)
        expect(failed).toEqual({ code: 'UPSCALE_STORAGE_FAILED' })
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)
        expect(ctx.platform.files.has('Pictures/NAI_Blue_Upscale/.upscale-req-recover.tmp')).toBe(true)

        // Restore disk and run startup recovery -> finishes commit without calling NovelAI again.
        ctx.platform.commitSiblingIfAbsent = originalCommit
        await ctx.coordinator.recover()
        const receipt = ctx.receipts.map.get('req-recover')
        expect(receipt?.state).toBe('completed')
        expect(receipt?.result).toMatchObject({ status: 'upscaled', contentChecksum: ctx.outputChecksum })
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)

        // Pre-dispatch crash recovery: reserved + stage='reserved' -> UPSCALE_NOT_DISPATCHED (rejected).
        const preCrash = await setup({
            upscaleImpl: async () => { throw new Error('process crashed before dispatch') },
        })
        const preResult = await preCrash.invoke('req-pre-crash', 5)
        expect(preResult).toEqual({ code: 'UPSCALE_NOT_DISPATCHED' })

        // Simulate persisted reserved record at stage='reserved' and stage='dispatched' on cold startup recovery.
        const cold = await setup()
        const savedOk = await cold.invoke('req-seed', 5)
        expect(savedOk).toMatchObject({ status: 'upscaled' })
        const ledger = await cold.ledgerRepo.get(WORKSPACE)
        const baseRecord = ledger!.records[0]
        if (baseRecord.command !== 'artifact.upscale' || !baseRecord.grant) throw new Error('expected upscale record')
        const reservedEnv = makeEnvelope('req-cold-reserved', { artifactId: 'artifact:src-1', contentChecksum: cold.sourceChecksum, maxAnlas: 5 })
        const dispatchedEnv = makeEnvelope('req-cold-dispatched', { artifactId: 'artifact:src-1', contentChecksum: cold.sourceChecksum, maxAnlas: 5 })
        await cold.receipts.claim({ schemaVersion: 1, requestId: reservedEnv.requestId, requestHash: reservedEnv.requestHash, authenticatedClientId: CLIENT,
            command: 'artifact.upscale', state: 'accepted', observedAt: reservedEnv.submittedAt, resultSchemaVersion: 1, result: null, resultDigest: null })
        await cold.receipts.claim({ schemaVersion: 1, requestId: dispatchedEnv.requestId, requestHash: dispatchedEnv.requestHash, authenticatedClientId: CLIENT,
            command: 'artifact.upscale', state: 'accepted', observedAt: dispatchedEnv.submittedAt, resultSchemaVersion: 1, result: null, resultDigest: null })
        const { receivedChecksum: _omit, ...withoutReceived } = baseRecord
        void _omit
        await cold.ledgerRepo.compareAndSet(ledger, {
            ...ledger!,
            revision: ledger!.revision + 1,
            records: [
                { ...withoutReceived, envelope: reservedEnv, state: 'reserved', stage: 'reserved',
                    grant: { ...baseRecord.grant, requestId: reservedEnv.requestId, requestHash: reservedEnv.requestHash },
                    result: { code: 'AGENT_EXECUTION_UNKNOWN' } },
                { ...withoutReceived, envelope: dispatchedEnv, state: 'reserved', stage: 'dispatched',
                    grant: { ...baseRecord.grant, requestId: dispatchedEnv.requestId, requestHash: dispatchedEnv.requestHash },
                    result: { code: 'AGENT_EXECUTION_UNKNOWN' } },
            ],
        })
        await cold.coordinator.recover()
        expect(cold.receipts.map.get('req-cold-reserved')).toMatchObject({ state: 'rejected', result: { code: 'UPSCALE_NOT_DISPATCHED' } })
        expect(cold.receipts.map.get('req-cold-dispatched')).toMatchObject({ state: 'needs-input', result: { code: 'AGENT_EXECUTION_UNKNOWN' } })
    })

    it('aborts pre-dispatch when consent is revoked before HTTP send and flags >16MP outputs with exceedsPreviewLimit', async () => {
        let revoke!: () => void
        const revoked = await setup({
            upscaleImpl: async (_d, _t, billing) => {
                revoke()
                if (billing?.beforeDispatch && !await billing.beforeDispatch()) {
                    throw new SmartToolHttpError('aborted pre-dispatch', undefined, true)
                }
                return toDataUrl(makePng(99, 64))
            },
        })
        revoke = () => revoked.setConsent(structuredClone(DEFAULT_AGENT_GENERATION_CONSENT))
        expect(await revoked.invoke('req-revoked', 5)).toEqual({ code: 'AGENT_AUTHORITY_CHANGED' })

        // 2MP source (1400x1400) -> 4x4 (5600x5600 = 31.36MP > 16MP preview cap) still saves and flags exceedsPreviewLimit.
        const large = await setup({
            sourceDims: { width: 1400, height: 1400 },
            outputDims: { width: 5600, height: 5600 },
        })
        const res = await large.invoke('req-large', 20)
        expect(res).toMatchObject({ status: 'upscaled', width: 5600, height: 5600, exceedsPreviewLimit: true })
    })

    it('recovers when putOriginal fails after final-file rename, and recovers temp files left at dispatched stage', async () => {
        // Case 1: rename succeeded (temp gone, final file on disk) but putOriginal threw.
        const ctx = await setup()
        const originalPut = ctx.artifacts.putOriginal
        ctx.artifacts.putOriginal = async () => { throw new Error('indexeddb unavailable') }
        expect(await ctx.invoke('req-after-rename', 5)).toEqual({ code: 'UPSCALE_STORAGE_FAILED' })
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)
        expect(ctx.platform.files.has('Pictures/NAI_Blue_Upscale/.upscale-req-after-rename.tmp')).toBe(false)
        expect(ctx.artifactsMap.size).toBe(0)

        ctx.artifacts.putOriginal = originalPut
        await ctx.coordinator.recover()
        expect(ctx.receipts.map.get('req-after-rename')).toMatchObject({
            state: 'completed',
            result: { status: 'upscaled', contentChecksum: ctx.outputChecksum },
        })
        expect(ctx.artifactsMap.size).toBe(1)
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)

        // Case 2: crash between writeFile(tmp) and onReceived -> stage='dispatched' with intact temp file on disk.
        const cold = await setup()
        expect(await cold.invoke('req-seed-2', 5)).toMatchObject({ status: 'upscaled' })
        const ledger = await cold.ledgerRepo.get(WORKSPACE)
        const base = ledger!.records[0]
        if (base.command !== 'artifact.upscale' || !base.grant) throw new Error('expected upscale record')
        const { receivedChecksum: _omit2, ...withoutRec } = base
        void _omit2
        const env = makeEnvelope('req-dispatched-tmp', { artifactId: 'artifact:src-1', contentChecksum: cold.sourceChecksum, maxAnlas: 5 })
        await cold.receipts.claim({ schemaVersion: 1, requestId: env.requestId, requestHash: env.requestHash, authenticatedClientId: CLIENT,
            command: 'artifact.upscale', state: 'accepted', observedAt: env.submittedAt, resultSchemaVersion: 1, result: null, resultDigest: null })
        cold.platform.files.clear()
        cold.artifactsMap.clear()
        cold.platform.files.set('Pictures/NAI_Blue_Upscale/.upscale-req-dispatched-tmp.tmp', cold.outputBytes)
        await cold.ledgerRepo.compareAndSet(ledger, {
            ...ledger!,
            revision: ledger!.revision + 1,
            records: [{ ...withoutRec, envelope: env, state: 'reserved', stage: 'dispatched',
                grant: { ...base.grant, requestId: env.requestId, requestHash: env.requestHash },
                result: { code: 'AGENT_EXECUTION_UNKNOWN' } }],
        })
        await cold.coordinator.recover()
        expect(cold.receipts.map.get('req-dispatched-tmp')).toMatchObject({
            state: 'completed',
            result: { status: 'upscaled', contentChecksum: cold.outputChecksum },
        })
    })

    it('deduplicates two pending approvals for one source, keeps pending when busy at approval, and rejects post-onDispatched transport busy', async () => {
        const ctx = await setup({ consent: false })
        expect(await ctx.invoke('req-p1', 5)).toEqual({ code: 'AGENT_APPROVAL_REQUIRED' })
        expect(await ctx.invoke('req-p2', 5)).toEqual({ code: 'AGENT_APPROVAL_REQUIRED' })
        const pending = await ctx.coordinator.pending()
        expect(pending).toHaveLength(2)
        const [r1, r2] = pending
        if (r1.command !== 'artifact.upscale' || r2.command !== 'artifact.upscale') throw new Error('expected upscale reviews')

        // Busy at approval time keeps request pending instead of rejecting it.
        ctx.setGateBusy(true)
        const busyRes = await ctx.coordinator.approve(r1.requestId, {
            requestHash: r1.requestHash, artifactId: r1.artifactId, contentChecksum: r1.contentChecksum,
            targetHash: r1.targetHash, policyRevision: r1.policyRevision,
        })
        expect(busyRes).toMatchObject({ code: 'AGENT_APPROVAL_REQUIRED' })
        expect(await ctx.coordinator.pending()).toHaveLength(2)

        // Clear busy: approve r1 -> spends 1 Anlas; approve r2 -> reuses output with 0 Anlas and 0 extra provider calls.
        ctx.setGateBusy(false)
        const done1 = await ctx.coordinator.approve(r1.requestId, {
            requestHash: r1.requestHash, artifactId: r1.artifactId, contentChecksum: r1.contentChecksum,
            targetHash: r1.targetHash, policyRevision: r1.policyRevision,
        })
        expect(done1).toMatchObject({ status: 'upscaled', estimatedAnlas: 1 })
        const done2 = await ctx.coordinator.approve(r2.requestId, {
            requestHash: r2.requestHash, artifactId: r2.artifactId, contentChecksum: r2.contentChecksum,
            targetHash: r2.targetHash, policyRevision: r2.policyRevision,
        })
        expect(done2).toMatchObject({ status: 'upscaled', artifactId: done1.artifactId, estimatedAnlas: 0 })
        expect(ctx.upscaleSpy).toHaveBeenCalledTimes(1)

        // NaiTransportBusyError (notDispatched=true) after onDispatched is rejected, not unknown.
        const busyAfterHook = await setup({
            upscaleImpl: async (_d, _t, billing) => {
                await billing?.beforeDispatch?.()
                throw new SmartToolHttpError('native transport busy', undefined, true)
            },
        })
        expect(await busyAfterHook.invoke('req-transport-busy', 5)).toEqual({ code: 'UPSCALE_NOT_DISPATCHED' })
    })
})
