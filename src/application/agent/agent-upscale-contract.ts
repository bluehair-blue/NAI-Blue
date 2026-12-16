import { canonicalSerialize } from '@/domain/composition/canonical-serialize'
import type { JsonObject } from '@/domain/composition/types'
import type { Sha256Digest } from '@/application/generation/generation-plan-contract'
import { AgentCommandError, assertAgentPublicValue } from './agent-command-contract'

export interface AgentUpscaleInput {
    readonly artifactId: string
    readonly contentChecksum: Sha256Digest
    readonly maxAnlas: number
}

/** Public immutable bindings for one verified source artifact before spending Anlas. */
export interface AgentUpscaleTarget extends AgentUpscaleInput {
    readonly width: number
    readonly height: number
    readonly estimatedAnlas: number
    readonly targetHash: Sha256Digest
}

export interface AgentUpscaleRefusal {
    readonly refused: string
    readonly estimatedAnlas?: number
}

export interface AgentUpscaleGrant {
    readonly requestId: string
    readonly requestHash: Sha256Digest
    readonly workspaceId: string
    readonly clientId: string
    readonly actorKind: 'agent' | 'service'
    readonly policyRevision: number
    readonly consentedAt: string
    readonly expiresAt: string
    readonly authorization: 'human' | 'bounded-auto' | 'client-always-generate'
    readonly consentRevision?: number
    readonly target: AgentUpscaleTarget
}

export interface AgentUpscaleResult {
    readonly status: 'upscaled'
    readonly artifactId: string
    readonly contentChecksum: Sha256Digest
    readonly width: number
    readonly height: number
    readonly sourceWidth: number
    readonly sourceHeight: number
    readonly format: 'png'
    readonly byteLength: number
    readonly fileName: string
    readonly directory: { readonly root: string; readonly segments: readonly string[] }
    readonly estimatedAnlas: number
    readonly exceedsPreviewLimit?: true
}

export type AgentUpscaleStage = 'reserved' | 'dispatched' | 'received'

export type AgentUpscaleExecutionOutcome =
    | { readonly kind: 'completed'; readonly result: AgentUpscaleResult }
    | { readonly kind: 'rejected'; readonly code: string; readonly httpStatus?: number; readonly estimatedAnlas?: number }
    | { readonly kind: 'unknown'; readonly code: string }

export interface AgentUpscaleExecutionHooks {
    /** Called inside the request gate right before sending bytes to NovelAI; returning false aborts without dispatching. */
    readonly confirmDispatch: () => Promise<boolean>
    /** Persisted durably before the provider call leaves the process. */
    readonly onDispatched: () => Promise<void>
    /** Persisted durably once the provider PNG bytes are safely written to the request's temp sibling file. */
    readonly onReceived: (checksum: Sha256Digest) => Promise<void>
}

export interface AgentUpscalePorts {
    inspect(input: AgentUpscaleInput): Promise<AgentUpscaleTarget | AgentUpscaleRefusal | null>
    execute(target: AgentUpscaleTarget, grant: AgentUpscaleGrant, hooks: AgentUpscaleExecutionHooks): Promise<AgentUpscaleExecutionOutcome>
    /** Finalizes storage from the saved temp file or confirms an already-committed artifact; never calls NovelAI. */
    reconcile(grant: AgentUpscaleGrant, stage: AgentUpscaleStage, receivedChecksum?: Sha256Digest, existingResult?: JsonObject): Promise<AgentUpscaleResult | null>
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/
const SHA256_RE = /^sha256:[a-f0-9]{64}$/

export function isAgentUpscaleRefusal(value: AgentUpscaleTarget | AgentUpscaleRefusal | null): value is AgentUpscaleRefusal {
    return value !== null && 'refused' in value
}

export function assertAgentUpscaleTarget(value: unknown): asserts value is AgentUpscaleTarget {
    const target = value as AgentUpscaleTarget
    if (!target || typeof target !== 'object' || Array.isArray(target)
        || Object.keys(target).sort().join() !== 'artifactId,contentChecksum,estimatedAnlas,height,maxAnlas,targetHash,width'
        || typeof target.artifactId !== 'string' || !ID_RE.test(target.artifactId)
        || typeof target.contentChecksum !== 'string' || !SHA256_RE.test(target.contentChecksum)
        || typeof target.targetHash !== 'string' || !SHA256_RE.test(target.targetHash)
        || !Number.isSafeInteger(target.width) || target.width < 1
        || !Number.isSafeInteger(target.height) || target.height < 1
        || !Number.isSafeInteger(target.estimatedAnlas) || target.estimatedAnlas < 0
        || !Number.isSafeInteger(target.maxAnlas) || target.maxAnlas < 0 || target.maxAnlas > 100
        || target.estimatedAnlas > target.maxAnlas) {
        throw new AgentCommandError('INVALID_UPSCALE_TARGET')
    }
    assertAgentPublicValue(target as unknown as JsonObject)
}

export function sameAgentUpscaleTarget(left: AgentUpscaleTarget, right: AgentUpscaleTarget): boolean {
    return canonicalSerialize(left) === canonicalSerialize(right)
}

export function isAgentUpscaleResult(value: unknown, grant: AgentUpscaleGrant): value is AgentUpscaleResult {
    const result = value as AgentUpscaleResult
    if (!result || typeof result !== 'object' || Array.isArray(result)) return false
    const keys = Object.keys(result).filter(key => key !== 'exceedsPreviewLimit').sort().join()
    if (keys !== 'artifactId,byteLength,contentChecksum,directory,estimatedAnlas,fileName,format,height,sourceHeight,sourceWidth,status,width') return false
    if (result.exceedsPreviewLimit !== undefined && result.exceedsPreviewLimit !== true) return false
    const dir = result.directory
    if (!dir || typeof dir !== 'object' || Array.isArray(dir) || Object.keys(dir).sort().join() !== 'root,segments'
        || typeof dir.root !== 'string' || !dir.root || !Array.isArray(dir.segments)
        || dir.segments.some(segment => typeof segment !== 'string' || !segment)) return false
    return result.status === 'upscaled'
        && typeof result.artifactId === 'string' && ID_RE.test(result.artifactId)
        && typeof result.contentChecksum === 'string' && SHA256_RE.test(result.contentChecksum)
        && result.format === 'png'
        && Number.isSafeInteger(result.width) && result.width >= 1
        && Number.isSafeInteger(result.height) && result.height >= 1
        && result.sourceWidth === grant.target.width && result.sourceHeight === grant.target.height
        && Number.isSafeInteger(result.byteLength) && result.byteLength >= 1
        && typeof result.fileName === 'string' && result.fileName.length >= 5 && result.fileName.endsWith('.png')
        && (result.estimatedAnlas === grant.target.estimatedAnlas || result.estimatedAnlas === 0)
}
