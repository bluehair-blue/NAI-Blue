import { canonicalSerialize } from '@/domain/composition/canonical-serialize'
import { compareAndSetIndexedDBItem, getIndexedDBItemStrict, listRawIndexedDBKeys } from '@/lib/indexed-db'
import { AgentCommandError, assertAgentRequestId } from '@/application/agent/agent-command-contract'
import {
    MCP_POLL_REQUEST_ID_PREFIX,
    parseAgentCommandReceipt,
    type AgentCommandReceipt,
    type CommandReceiptRepository,
} from '@/application/agent/command-receipt-repository'

const RECEIPT_KEY_PREFIX = 'nai-blue-agent-command-receipt:'
const POLL_RECEIPT_KEY_PREFIX = `${RECEIPT_KEY_PREFIX}${MCP_POLL_REQUEST_ID_PREFIX}`
const DEFAULT_KEPT_POLL_RECEIPTS = 24

export function agentCommandReceiptKey(requestId: string): string {
    assertAgentRequestId(requestId)
    return `${RECEIPT_KEY_PREFIX}${requestId}`
}

export interface CommandReceiptPersistence {
    getItem(name: string): Promise<string | null>
    compareAndSet(name: string, expected: string | null, next: string | null): Promise<boolean>
    /** Without key listing (injected test stores) poll pruning is a no-op. */
    listKeys?(): Promise<string[]>
}

function parsePollReceiptMeta(serialized: string): { readonly isPollCommand: boolean; readonly observedAt: number } {
    try {
        const parsed = JSON.parse(serialized) as { command?: unknown; observedAt?: unknown }
        const value = typeof parsed.observedAt === 'string' ? Date.parse(parsed.observedAt) : NaN
        return {
            isPollCommand: parsed.command === 'generation.get_run',
            observedAt: Number.isFinite(value) ? value : 0,
        }
    } catch {
        return { isPollCommand: false, observedAt: 0 }
    }
}

function read(serialized: string, requestId: string): AgentCommandReceipt {
    try {
        const receipt = parseAgentCommandReceipt(JSON.parse(serialized))
        if (receipt.requestId !== requestId) throw new AgentCommandError('INVALID_RECEIPT')
        return receipt
    } catch {
        // Persisted contents and parser exception messages may contain private material.
        throw new AgentCommandError('INVALID_RECEIPT')
    }
}

/** Native IndexedDB CAS commits the claim before execution, across repository instances. */
export class IndexedDbCommandReceiptRepository implements CommandReceiptRepository {
    constructor(private readonly persistence: CommandReceiptPersistence = {
        getItem: getIndexedDBItemStrict,
        compareAndSet: compareAndSetIndexedDBItem,
        listKeys: listRawIndexedDBKeys,
    }) {}

    /**
     * Monitor polls are reads whose replay is harmless, so only their receipts are deleted.
     * Each delete is a CAS against the value just read, so a concurrent rewrite survives.
     */
    async prunePollReceipts(maxKeep = DEFAULT_KEPT_POLL_RECEIPTS): Promise<number> {
        if (this.persistence.listKeys === undefined) return 0
        const keep = Math.max(0, Math.floor(maxKeep))
        const keys = (await this.persistence.listKeys()).filter(key => key.startsWith(POLL_RECEIPT_KEY_PREFIX))
        if (keys.length <= keep) return 0
        const rows = (await Promise.all(keys.map(async key => {
            const serialized = await this.persistence.getItem(key)
            if (serialized === null) return null
            const meta = parsePollReceiptMeta(serialized)
            // Never prune non-poll commands even if an authenticated caller chose an `mcp-poll-` requestId.
            if (!meta.isPollCommand) return null
            return { key, serialized, observedAt: meta.observedAt }
        }))).filter((row): row is { key: string; serialized: string; observedAt: number } => row !== null)
        if (rows.length <= keep) return 0
        rows.sort((left, right) => right.observedAt - left.observedAt || right.key.localeCompare(left.key))
        let removed = 0
        for (const row of rows.slice(keep)) {
            if (await this.persistence.compareAndSet(row.key, row.serialized, null)) removed += 1
        }
        return removed
    }

    async get(requestId: string): Promise<AgentCommandReceipt | null> {
        const serialized = await this.persistence.getItem(agentCommandReceiptKey(requestId))
        return serialized === null ? null : read(serialized, requestId)
    }

    async claim(input: AgentCommandReceipt): ReturnType<CommandReceiptRepository['claim']> {
        const receipt = parseAgentCommandReceipt(input)
        if (receipt.state !== 'accepted') throw new AgentCommandError('INVALID_RECEIPT_TRANSITION')
        const key = agentCommandReceiptKey(receipt.requestId)
        if (await this.persistence.compareAndSet(key, null, canonicalSerialize(receipt))) {
            return { status: 'claimed', receipt }
        }
        const existing = await this.get(receipt.requestId)
        if (existing === null) throw new AgentCommandError('RECEIPT_STORAGE_CONFLICT')
        const same = existing.requestHash === receipt.requestHash
            && existing.authenticatedClientId === receipt.authenticatedClientId
            && existing.command === receipt.command
        return { status: same ? 'existing' : 'conflict', receipt: existing }
    }

    async finish(expectedInput: AgentCommandReceipt, nextInput: AgentCommandReceipt): Promise<AgentCommandReceipt> {
        const expected = parseAgentCommandReceipt(expectedInput)
        const next = parseAgentCommandReceipt(nextInput)
        const { state: _state, result: _result, resultDigest: _digest, ...binding } = next
        const resumable = ['generation.enqueue', 'generation.cancel', 'generation.retry_storage', 'scene.patch_many', 'folder.apply_changes'].includes(expected.command) && expected.state === 'needs-input'
            && (['AGENT_APPROVAL_REQUIRED', 'AGENT_EXECUTION_UNKNOWN'].includes(String(expected.result?.code))
                || (expected.result?.code === 'COMMAND_OUTCOME_UNKNOWN' && next.state === 'completed'))
        const { state: _expectedState, result: _expectedResult, resultDigest: _expectedDigest, ...expectedBinding } = expected
        if ((expected.state !== 'accepted' && !resumable) || next.state === 'accepted'
            || canonicalSerialize(binding) !== canonicalSerialize(expectedBinding)) {
            throw new AgentCommandError('INVALID_RECEIPT_TRANSITION')
        }
        const key = agentCommandReceiptKey(expected.requestId)
        if (await this.persistence.compareAndSet(key, canonicalSerialize(expected), canonicalSerialize(next))) return next
        const existing = await this.get(expected.requestId)
        if (existing !== null && canonicalSerialize(existing) === canonicalSerialize(next)) return existing
        throw new AgentCommandError('RECEIPT_STORAGE_CONFLICT')
    }
}
