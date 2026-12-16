import { assertAgentAuthoringTarget, isAgentAuthoringResult, type AgentAuthoringCommand, type AgentAuthoringGrant, type AgentAuthoringTarget } from './agent-authoring-contract'
import { getAgentCommandInputContract } from './agent-command-input'
import { canonicalSerialize, hashCanonicalValue } from '@/domain/composition/canonical-serialize'
import type { JsonObject } from '@/domain/composition/types'
import type { Sha256Digest } from '@/application/generation/generation-plan-contract'
import { AgentCommandError, agentRequestHash, assertAgentPublicValue, assertAgentRequestId, parseAgentCommandEnvelope, type AgentCommandEnvelope } from './agent-command-contract'
import { assertAgentCancellationTarget, isAgentCancellationResult, sameAgentCancellationTarget, type AgentCancellationGrant, type AgentCancellationTarget } from './agent-cancellation-contract'
import { assertAgentStorageRetryTarget, isAgentStorageRetryResult, type AgentStorageRetryGrant, type AgentStorageRetryTarget } from './agent-storage-retry-contract'
import { assertAgentUpscaleTarget, isAgentUpscaleResult, type AgentUpscaleGrant, type AgentUpscaleStage, type AgentUpscaleTarget } from './agent-upscale-contract'

export const MAX_AGENT_CANARY_ANLAS = 17

/** Durable authority is local: public inbox results contain only a projection of these records. */
export interface AgentExecutionGrant {
    readonly requestId: string
    readonly requestHash: Sha256Digest
    readonly workspaceId: string
    readonly clientId: string
    readonly actorKind: 'agent' | 'service'
    readonly planId: Sha256Digest
    readonly planHash: Sha256Digest
    readonly scopeId: string
    readonly policyRevision: number
    readonly consentedAt: string
    readonly authorization: 'human' | 'bounded-auto' | 'human-canary' | 'client-always-generate'
    readonly consentRevision?: number
    readonly estimatedAnlas: number
    readonly imageCount: number
}
export interface AgentGenerationExecutionRecord {
    readonly envelope: AgentCommandEnvelope
    readonly originalPolicyRevision: number
    readonly policyRevision: number
    /** Present only when this new request was admitted with saved generation consent. */
    readonly consentRevision?: number
    readonly expiresAt: string
    readonly estimatedAnlas: number
    readonly imageCount: number
    /** First exact Queue observation that all jobs settled; estimates are retained for full rolling windows from here. */
    readonly exposureSettledAt: string | null
    readonly state: 'pending' | 'reserved' | 'unknown' | 'completed' | 'rejected'
    readonly grant: AgentExecutionGrant | null
    readonly result: JsonObject
}
/** Cancellation shares durable request history without pretending to reserve generation spend. */
export interface AgentCancellationRecord {
    readonly command: 'generation.cancel'
    readonly envelope: AgentCommandEnvelope
    readonly originalPolicyRevision: number
    readonly policyRevision: number
    readonly expiresAt: string
    readonly target: AgentCancellationTarget
    readonly state: AgentGenerationExecutionRecord['state']
    readonly grant: AgentCancellationGrant | null
    readonly result: JsonObject
}
export interface AgentStorageRetryRecord extends Omit<AgentCancellationRecord, 'command' | 'target' | 'grant'> {
    readonly command: 'generation.retry_storage'
    readonly target: AgentStorageRetryTarget
    readonly grant: AgentStorageRetryGrant | null
}
export type AgentQueueRepairRecord = AgentCancellationRecord | AgentStorageRetryRecord
export interface AgentAuthoringRecord extends Omit<AgentCancellationRecord, 'command' | 'target' | 'grant'> {
    readonly command: AgentAuthoringCommand
    readonly target: AgentAuthoringTarget
    readonly grant: AgentAuthoringGrant | null
}
export interface AgentUpscaleRecord extends Omit<AgentCancellationRecord, 'command' | 'target' | 'grant'> {
    readonly command: 'artifact.upscale'
    readonly consentRevision?: number
    readonly target: AgentUpscaleTarget
    readonly grant: AgentUpscaleGrant | null
    readonly stage?: AgentUpscaleStage
    readonly receivedChecksum?: Sha256Digest
}
export type AgentExecutionRecord = AgentGenerationExecutionRecord | AgentQueueRepairRecord | AgentAuthoringRecord | AgentUpscaleRecord
export function isAgentAuthoringRecord(record: AgentExecutionRecord): record is AgentAuthoringRecord {
    return 'command' in record && ['scene.patch_many', 'folder.apply_changes'].includes(record.command)
}
export function isAgentCancellationRecord(record: AgentExecutionRecord): record is AgentCancellationRecord {
    return 'command' in record && record.command === 'generation.cancel'
}
export function isAgentGenerationRecord(record: AgentExecutionRecord): record is AgentGenerationExecutionRecord {
    return !('command' in record)
}
export function isAgentStorageRetryRecord(record: AgentExecutionRecord): record is AgentStorageRetryRecord {
    return 'command' in record && record.command === 'generation.retry_storage'
}
export function isAgentUpscaleRecord(record: AgentExecutionRecord): record is AgentUpscaleRecord {
    return 'command' in record && record.command === 'artifact.upscale'
}
/** Operation identity of a terminal record whose full body left the ledger after its final receipt was saved. */
export interface AgentCompactedRequest {
    readonly requestId: string
    readonly clientId: string
    readonly idempotencyKey: string
}
export const MAX_AGENT_COMPACTED_REQUESTS = 5_000
/** Version 1 is the pre-compaction shape; version 2 adds a non-empty `compacted` identity list (oldest first). */
export interface AgentExecutionLedger {
    readonly schemaVersion: 1 | 2
    readonly workspaceId: string
    readonly revision: number
    readonly records: readonly AgentExecutionRecord[]
    readonly compacted?: readonly AgentCompactedRequest[]
}
export interface AgentExecutionRepository {
    get(workspaceId: string): Promise<AgentExecutionLedger | null>
    compareAndSet(expected: AgentExecutionLedger | null, next: AgentExecutionLedger): Promise<boolean>
}
export function agentExecutionScope(envelope: AgentCommandEnvelope): string {
    return `agent-${hashCanonicalValue({ workspaceId: envelope.context.workspaceId,
        clientId: envelope.context.clientId, requestId: envelope.requestId, requestHash: envelope.requestHash,
        planHash: envelope.command.input.planHash })}`
}
/** Public commit facts still bind to the exact reserved batch and ordered job count. */
export function isAgentExecutionCommitResult(result: JsonObject, grant: AgentExecutionGrant): boolean {
    const scene = result.batchId === `scene-batch-${grant.scopeId}`
    return result.status === 'ready' && (scene || result.batchId === `main-batch-${grant.scopeId}`) && result.runId === result.batchId
        && Array.isArray(result.jobIds) && result.jobIds.length === grant.imageCount
        && result.jobIds.every((id, ordinal) => typeof id === 'string' && id.length > 0
            && (!scene || id === `scene-job-${grant.scopeId}-${ordinal}`))
        && new Set(result.jobIds).size === result.jobIds.length
}

/** A corrupt reservation is never replaced by an empty ledger (which would restore spend authority). */
export function parseAgentExecutionLedger(value: unknown, workspaceId: string): AgentExecutionLedger {
    try {
        const ledger = value as AgentExecutionLedger
        if (!ledger || (ledger.schemaVersion !== 1 && ledger.schemaVersion !== 2) || ledger.workspaceId !== workspaceId
            || !Number.isSafeInteger(ledger.revision) || ledger.revision < 0 || !Array.isArray(ledger.records)
            || Object.keys(ledger).sort().join() !== (ledger.schemaVersion === 2
                ? 'compacted,records,revision,schemaVersion,workspaceId' : 'records,revision,schemaVersion,workspaceId')) throw new Error()
        const ids = new Set<string>()
        if (ledger.schemaVersion === 2) {
            const compacted = ledger.compacted
            if (!Array.isArray(compacted) || compacted.length < 1 || compacted.length > MAX_AGENT_COMPACTED_REQUESTS) throw new Error()
            // A compacted ID still owns its requestId; no full record may reuse it.
            for (const entry of compacted) {
                if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join() !== 'clientId,idempotencyKey,requestId'
                    || ![entry.clientId, entry.idempotencyKey].every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(id))
                    || ids.has(entry.requestId)) throw new Error()
                assertAgentRequestId(entry.requestId)
                ids.add(entry.requestId)
            }
        }
        for (const record of ledger.records) {
            const envelope = parseAgentCommandEnvelope(record.envelope)
            if (isAgentAuthoringRecord(record)) {
                validateAuthoringRecord(record, envelope, workspaceId)
                if (ids.has(envelope.requestId)) throw new Error()
                ids.add(envelope.requestId)
                continue
            }
            if (isAgentUpscaleRecord(record)) {
                validateUpscaleRecord(record, envelope, workspaceId)
                if (ids.has(envelope.requestId)) throw new Error()
                ids.add(envelope.requestId)
                continue
            }
            if (!isAgentGenerationRecord(record)) {
                validateQueueRepairRecord(record, envelope, workspaceId)
                if (ids.has(envelope.requestId)) throw new Error()
                ids.add(envelope.requestId)
                continue
            }
            if (envelope.context.workspaceId !== workspaceId || envelope.command.name !== 'generation.enqueue'
                || agentRequestHash(envelope) !== envelope.requestHash || ids.has(envelope.requestId)
                || Object.keys(envelope.command.input).sort().join() !== 'planHash,planId'
                || !['planId', 'planHash'].every(key => /^sha256:[a-f0-9]{64}$/.test(String(envelope.command.input[key])))
                || !Number.isSafeInteger(record.policyRevision) || record.policyRevision < 0
                || !Number.isSafeInteger(record.originalPolicyRevision) || record.originalPolicyRevision < 0
                || record.originalPolicyRevision > record.policyRevision
                || (record.consentRevision !== undefined && (!Number.isSafeInteger(record.consentRevision) || record.consentRevision < 1))
                || !Number.isSafeInteger(record.imageCount) || record.imageCount < 1
                || !Number.isFinite(record.estimatedAnlas) || record.estimatedAnlas < 0
                || !Number.isFinite(Date.parse(record.expiresAt)) || new Date(record.expiresAt).toISOString() !== record.expiresAt
                || record.expiresAt !== envelope.expiresAt
                || !['pending', 'reserved', 'unknown', 'completed', 'rejected'].includes(record.state)
                || Object.keys(record).filter(key => key !== 'consentRevision').sort().join() !== 'envelope,estimatedAnlas,expiresAt,exposureSettledAt,grant,imageCount,originalPolicyRevision,policyRevision,result,state') throw new Error()
            ids.add(envelope.requestId)
            assertAgentPublicValue(record.result)
            if (record.state === 'pending' && (record.grant !== null || record.result.code !== 'AGENT_APPROVAL_REQUIRED')) throw new Error()
            if ((record.state === 'reserved' || record.state === 'unknown') && record.result.code !== 'AGENT_EXECUTION_UNKNOWN') throw new Error()
            if (record.exposureSettledAt !== null && (record.state !== 'completed' || !record.grant
                || !Number.isFinite(Date.parse(record.exposureSettledAt))
                || new Date(record.exposureSettledAt).toISOString() !== record.exposureSettledAt
                || record.exposureSettledAt < record.grant.consentedAt)) throw new Error()
            if (['reserved', 'unknown', 'completed'].includes(record.state) && !record.grant) throw new Error()
            if (record.grant) {
                const grant = record.grant
                if (grant.requestId !== envelope.requestId || grant.requestHash !== envelope.requestHash
                    || grant.workspaceId !== workspaceId || grant.clientId !== envelope.context.clientId
                    || grant.actorKind !== envelope.context.actor.kind
                    || grant.planId !== envelope.command.input.planId || grant.planHash !== envelope.command.input.planHash
                    || grant.scopeId !== agentExecutionScope(envelope) || grant.policyRevision !== record.policyRevision
                    || grant.estimatedAnlas !== record.estimatedAnlas || grant.imageCount !== record.imageCount
                    || !['human', 'bounded-auto', 'human-canary', 'client-always-generate'].includes(grant.authorization)
                    || (grant.authorization === 'client-always-generate'
                        ? !Number.isSafeInteger(grant.consentRevision) || grant.consentRevision !== record.consentRevision
                        : grant.consentRevision !== undefined)
                    || (grant.authorization === 'human-canary' && (grant.imageCount !== 1 || grant.estimatedAnlas > MAX_AGENT_CANARY_ANLAS))
                    || !Number.isFinite(Date.parse(grant.consentedAt))
                    || new Date(grant.consentedAt).toISOString() !== grant.consentedAt
                    || grant.consentedAt < envelope.submittedAt || grant.consentedAt >= record.expiresAt
                    || Object.keys(grant).filter(key => key !== 'consentRevision').sort().join() !== 'actorKind,authorization,clientId,consentedAt,estimatedAnlas,imageCount,planHash,planId,policyRevision,requestHash,requestId,scopeId,workspaceId') throw new Error()
                if (record.state === 'completed' && !isAgentExecutionCommitResult(record.result, grant)) throw new Error()
            }
        }
        return JSON.parse(canonicalSerialize(ledger)) as AgentExecutionLedger
    } catch { throw new AgentCommandError('INVALID_EXECUTION_STORE') }
}

/** The two human Queue operations share authority fields while retaining exact command-specific target validators. */
function validateQueueRepairRecord(record: AgentQueueRepairRecord, envelope: AgentCommandEnvelope, workspaceId: string): void {
    if (Object.keys(record).sort().join() !== 'command,envelope,expiresAt,grant,originalPolicyRevision,policyRevision,result,state,target'
        || envelope.command.name !== record.command || envelope.context.workspaceId !== workspaceId
        || agentRequestHash(envelope) !== envelope.requestHash
        || !Number.isSafeInteger(record.policyRevision) || record.policyRevision < 0
        || !Number.isSafeInteger(record.originalPolicyRevision) || record.originalPolicyRevision < 0
        || record.originalPolicyRevision > record.policyRevision || record.expiresAt !== envelope.expiresAt
        || !Number.isFinite(Date.parse(record.expiresAt)) || new Date(record.expiresAt).toISOString() !== record.expiresAt
        || !['pending', 'reserved', 'unknown', 'completed', 'rejected'].includes(record.state)) throw new Error()
    if (record.command === 'generation.cancel') {
        if (Object.keys(envelope.command.input).join() !== 'runId') throw new Error()
        assertAgentCancellationTarget(record.target)
    } else {
        if (Object.keys(envelope.command.input).sort().join() !== 'jobId,runId') throw new Error()
        assertAgentStorageRetryTarget(record.target)
        if (record.target.jobId !== envelope.command.input.jobId) throw new Error()
    }
    if (record.target.runId !== envelope.command.input.runId) throw new Error()
    assertAgentPublicValue(record.result)
    if (record.state === 'pending' && (record.grant !== null || record.result.code !== 'AGENT_APPROVAL_REQUIRED')) throw new Error()
    if ((record.state === 'reserved' || record.state === 'unknown') && record.result.code !== 'AGENT_EXECUTION_UNKNOWN') throw new Error()
    if (['reserved', 'unknown', 'completed'].includes(record.state) && !record.grant) throw new Error()
    if (!record.grant) return
    const grant = record.grant
    if (record.command === 'generation.cancel') {
        assertAgentCancellationTarget(record.grant.target)
        if (!sameAgentCancellationTarget(record.target, record.grant.target)
            || (record.state === 'completed' && !isAgentCancellationResult(record.result, record.grant))) throw new Error()
    } else {
        assertAgentStorageRetryTarget(record.grant.target)
        if (record.state === 'completed' && !isAgentStorageRetryResult(record.result, record.grant)) throw new Error()
    }
    if (Object.keys(grant).sort().join() !== 'actorKind,authorization,clientId,consentedAt,expiresAt,policyRevision,requestHash,requestId,target,workspaceId'
        || grant.requestId !== envelope.requestId || grant.requestHash !== envelope.requestHash
        || grant.workspaceId !== workspaceId || grant.clientId !== envelope.context.clientId
        || grant.actorKind !== envelope.context.actor.kind || grant.authorization !== 'human'
        || grant.policyRevision !== record.policyRevision || grant.expiresAt !== record.expiresAt
        || canonicalSerialize(record.target) !== canonicalSerialize(grant.target)
        || !Number.isFinite(Date.parse(grant.consentedAt)) || new Date(grant.consentedAt).toISOString() !== grant.consentedAt
        || grant.consentedAt < envelope.submittedAt || grant.consentedAt >= record.expiresAt) throw new Error()
}

/** Authoring history shares the execution ledger and binds command, target, consent and result. */
function validateAuthoringRecord(record: AgentAuthoringRecord, envelope: AgentCommandEnvelope, workspaceId: string): void {
    if (Object.keys(record).sort().join() !== 'command,envelope,expiresAt,grant,originalPolicyRevision,policyRevision,result,state,target'
        || envelope.command.name !== record.command || envelope.context.workspaceId !== workspaceId
        || agentRequestHash(envelope) !== envelope.requestHash
        || !Number.isSafeInteger(record.policyRevision) || record.policyRevision < 0
        || !Number.isSafeInteger(record.originalPolicyRevision) || record.originalPolicyRevision < 0
        || record.originalPolicyRevision > record.policyRevision || record.expiresAt !== envelope.expiresAt
        || !Number.isFinite(Date.parse(record.expiresAt)) || new Date(record.expiresAt).toISOString() !== record.expiresAt
        || !['pending', 'reserved', 'unknown', 'completed', 'rejected'].includes(record.state)) throw new Error()
    getAgentCommandInputContract(record.command)!.validate(envelope.command.input)
    assertAgentAuthoringTarget(record.target)
    if (record.target.command !== record.command || record.target.expectedRevision !== envelope.command.input.expectedRevision
        || record.target.changeCount !== (envelope.command.input.changes as unknown[]).length
        || (record.command === 'scene.patch_many' && record.target.resourceId !== envelope.command.input.presetId)) throw new Error()
    assertAgentPublicValue(record.result)
    if (record.state === 'pending' && (record.grant !== null || record.result.code !== 'AGENT_APPROVAL_REQUIRED')) throw new Error()
    if (['reserved', 'unknown'].includes(record.state) && record.result.code !== 'AGENT_EXECUTION_UNKNOWN') throw new Error()
    if (['reserved', 'unknown', 'completed'].includes(record.state) && !record.grant) throw new Error()
    const grant = record.grant
    if (!grant) return
    assertAgentAuthoringTarget(grant.target)
    const alwaysEdit = grant.authorization === 'client-always-edit'
    const grantKeys = alwaysEdit
        ? 'actorKind,authorization,clientId,consentRevision,consentedAt,expiresAt,policyRevision,requestHash,requestId,target,workspaceId'
        : 'actorKind,authorization,clientId,consentedAt,expiresAt,policyRevision,requestHash,requestId,target,workspaceId'
    if (Object.keys(grant).sort().join() !== grantKeys
        || (alwaysEdit && (!Number.isSafeInteger(grant.consentRevision) || grant.consentRevision! < 1 || grant.consentRevision! >= Number.MAX_SAFE_INTEGER))
        || grant.requestId !== envelope.requestId || grant.requestHash !== envelope.requestHash
        || grant.workspaceId !== workspaceId || grant.clientId !== envelope.context.clientId
        || grant.actorKind !== envelope.context.actor.kind || !['human', 'bounded-auto', 'client-always-edit'].includes(grant.authorization)
        || grant.policyRevision !== record.policyRevision || grant.expiresAt !== record.expiresAt
        || canonicalSerialize(grant.target) !== canonicalSerialize(record.target)
        || !Number.isFinite(Date.parse(grant.consentedAt)) || new Date(grant.consentedAt).toISOString() !== grant.consentedAt
        || grant.consentedAt < envelope.submittedAt || grant.consentedAt >= record.expiresAt
        || (record.state === 'completed' && !isAgentAuthoringResult(record.result, grant))) throw new Error()
}

/** Upscale history binds verified source checksum, Anlas budget, durable dispatch stage, and saved output. */
function validateUpscaleRecord(record: AgentUpscaleRecord, envelope: AgentCommandEnvelope, workspaceId: string): void {
    const optionalKeys = new Set(['consentRevision', 'stage', 'receivedChecksum'])
    if (Object.keys(record).filter(key => !optionalKeys.has(key)).sort().join() !== 'command,envelope,expiresAt,grant,originalPolicyRevision,policyRevision,result,state,target'
        || envelope.command.name !== 'artifact.upscale' || envelope.context.workspaceId !== workspaceId
        || agentRequestHash(envelope) !== envelope.requestHash
        || !Number.isSafeInteger(record.policyRevision) || record.policyRevision < 0
        || !Number.isSafeInteger(record.originalPolicyRevision) || record.originalPolicyRevision < 0
        || record.originalPolicyRevision > record.policyRevision || record.expiresAt !== envelope.expiresAt
        || (record.consentRevision !== undefined && (!Number.isSafeInteger(record.consentRevision) || record.consentRevision < 1))
        || (record.stage !== undefined && !['reserved', 'dispatched', 'received'].includes(record.stage))
        || (record.receivedChecksum !== undefined && !/^sha256:[a-f0-9]{64}$/.test(record.receivedChecksum))
        || (record.stage === 'received' ? record.receivedChecksum === undefined : record.receivedChecksum !== undefined)
        || !Number.isFinite(Date.parse(record.expiresAt)) || new Date(record.expiresAt).toISOString() !== record.expiresAt
        || !['pending', 'reserved', 'unknown', 'completed', 'rejected'].includes(record.state)) throw new Error()
    getAgentCommandInputContract('artifact.upscale')!.validate(envelope.command.input)
    assertAgentUpscaleTarget(record.target)
    if (record.target.artifactId !== envelope.command.input.artifactId
        || record.target.contentChecksum !== envelope.command.input.contentChecksum
        || record.target.maxAnlas !== envelope.command.input.maxAnlas) throw new Error()
    assertAgentPublicValue(record.result)
    if (record.state === 'pending' && (record.grant !== null || record.stage !== undefined || record.result.code !== 'AGENT_APPROVAL_REQUIRED')) throw new Error()
    if (record.state === 'reserved' && (record.stage === undefined || record.result.code !== 'AGENT_EXECUTION_UNKNOWN')) throw new Error()
    if (record.state === 'unknown' && !['AGENT_EXECUTION_UNKNOWN', 'UPSCALE_STORAGE_FAILED'].includes(String(record.result.code))) throw new Error()
    if (['reserved', 'unknown', 'completed'].includes(record.state) && !record.grant) throw new Error()
    const grant = record.grant
    if (!grant) return
    assertAgentUpscaleTarget(grant.target)
    const alwaysGenerate = grant.authorization === 'client-always-generate'
    const grantKeys = alwaysGenerate
        ? 'actorKind,authorization,clientId,consentRevision,consentedAt,expiresAt,policyRevision,requestHash,requestId,target,workspaceId'
        : 'actorKind,authorization,clientId,consentedAt,expiresAt,policyRevision,requestHash,requestId,target,workspaceId'
    if (Object.keys(grant).sort().join() !== grantKeys
        || (alwaysGenerate && (!Number.isSafeInteger(grant.consentRevision) || grant.consentRevision !== record.consentRevision))
        || grant.requestId !== envelope.requestId || grant.requestHash !== envelope.requestHash
        || grant.workspaceId !== workspaceId || grant.clientId !== envelope.context.clientId
        || grant.actorKind !== envelope.context.actor.kind || !['human', 'bounded-auto', 'client-always-generate'].includes(grant.authorization)
        || grant.policyRevision !== record.policyRevision || grant.expiresAt !== record.expiresAt
        || canonicalSerialize(grant.target) !== canonicalSerialize(record.target)
        || !Number.isFinite(Date.parse(grant.consentedAt)) || new Date(grant.consentedAt).toISOString() !== grant.consentedAt
        || grant.consentedAt < envelope.submittedAt || grant.consentedAt >= record.expiresAt
        || (record.state === 'completed' && !isAgentUpscaleResult(record.result, grant))) throw new Error()
}
