/**
 * Browser / WebView runtime client for off-thread NovelAI tokenizers (Qwen 3.5 & T5).
 *
 * Zero Node.js imports (100% WebView + Android safe). Tests inject engines via
 * `setTokenizerTestEngines(...)` without touching production bundle dependencies.
 */

import { computeSceneTokenBreakdown } from '@/domain/tokenizer/breakdown'
import {
    resolveModelTokenSpec,
    type PureTokenizerEngine,
    type SceneTokenBreakdown,
    type TokenizeResult,
    type TokenizerFamily,
} from '@/domain/tokenizer/types'
import { resolveEffectiveSceneParts } from '@/domain/workbench/prompt-flow'
import type {
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import type {
    TokenizerWorkerRequest,
    TokenizerWorkerResponse,
} from '@/workers/tokenizer.worker'

interface PendingCall {
    readonly resolve: (value: TokenizerWorkerResponse) => void
    readonly reject: (reason: Error) => void
}

let workerInstance: Worker | null = null
let workerFailed = false
let nextRequestId = 1
const pendingCalls = new Map<number, PendingCall>()
const testEngines = new Map<TokenizerFamily, PureTokenizerEngine>()

function resolveRuntimeBaseUrl(): string {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
        return `${window.location.origin}/`
    }
    if (typeof globalThis.location?.href === 'string') {
        try {
            return new URL('./', globalThis.location.href).toString()
        } catch {
            return ''
        }
    }
    return ''
}

function getOrCreateWorker(): Worker | null {
    if (workerFailed || typeof Worker === 'undefined') return null
    if (workerInstance) return workerInstance
    try {
        const worker = new Worker(
            new URL('../../workers/tokenizer.worker.ts', import.meta.url),
            { type: 'module' },
        )
        worker.onmessage = (event: MessageEvent<TokenizerWorkerResponse>) => {
            const msg = event.data
            const pending = pendingCalls.get(msg.id)
            if (!pending) return
            pendingCalls.delete(msg.id)
            if (msg.ok) pending.resolve(msg)
            else pending.reject(new Error(msg.error))
        }
        worker.onerror = (event) => {
            const err = new Error(event.message || 'Tokenizer worker failed')
            for (const pending of pendingCalls.values()) pending.reject(err)
            pendingCalls.clear()
            workerInstance = null
            workerFailed = true
        }
        workerInstance = worker
        return worker
    } catch {
        workerFailed = true
        return null
    }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

function callWorker(req: DistributiveOmit<TokenizerWorkerRequest, 'id'>): Promise<TokenizerWorkerResponse> {
    const worker = getOrCreateWorker()
    if (!worker) {
        return Promise.reject(new Error('Tokenizer Web Worker is unavailable'))
    }
    const id = nextRequestId++
    return new Promise((resolve, reject) => {
        pendingCalls.set(id, { resolve, reject })
        try {
            worker.postMessage({ ...req, id })
        } catch (error) {
            pendingCalls.delete(id)
            reject(error instanceof Error ? error : new Error(String(error)))
        }
    })
}

/** Test-only seam for Vitest to inject loaded T5 / Qwen 3.5 engines without Node imports here. */
export function setTokenizerTestEngines(engines: Partial<Record<TokenizerFamily, PureTokenizerEngine>> | null): void {
    testEngines.clear()
    if (!engines) return
    if (engines.t5) testEngines.set('t5', engines.t5)
    if (engines.qwen35) testEngines.set('qwen35', engines.qwen35)
}

export async function preloadTokenizerForModel(modelId: string): Promise<void> {
    const spec = resolveModelTokenSpec(modelId)
    if (!spec.tokenizer) return
    if (testEngines.has(spec.tokenizer)) return
    try {
        await callWorker({
            kind: 'preload',
            family: spec.tokenizer,
            baseUrl: resolveRuntimeBaseUrl(),
        })
    } catch {
        // Non-fatal; counting degrades cleanly if worker is unavailable.
    }
}

export async function countTokensForModel(modelId: string, text: string): Promise<TokenizeResult> {
    const spec = resolveModelTokenSpec(modelId)
    if (!spec.tokenizer) {
        return {
            count: 0,
            pieces: [],
            hasRandomizer: false,
            hasComment: false,
            classification: 'unavailable',
        }
    }
    const injected = testEngines.get(spec.tokenizer)
    if (injected) return injected.encode(text)

    const response = await callWorker({
        kind: 'count',
        model: spec.model,
        text,
        baseUrl: resolveRuntimeBaseUrl(),
    })
    if (response.ok && response.kind === 'count') {
        return response.result
    }
    throw new Error('Unexpected tokenizer worker response')
}

export async function computeSceneTokenBreakdownAsync(input: {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
}): Promise<SceneTokenBreakdown> {
    const model = resolveEffectiveSceneParts(input.state, input.scene).settings.model
    const spec = resolveModelTokenSpec(model)
    const injected = spec.tokenizer ? (testEngines.get(spec.tokenizer) ?? null) : null
    if (injected || testEngines.size > 0) {
        return computeSceneTokenBreakdown({
            ...input,
            engine: injected,
        })
    }

    const response = await callWorker({
        kind: 'breakdown',
        baseUrl: resolveRuntimeBaseUrl(),
        state: input.state,
        scene: input.scene,
        presets: input.presets,
        characters: input.characters,
    })
    if (response.ok && response.kind === 'breakdown') {
        return response.result
    }
    throw new Error('Unexpected tokenizer breakdown response')
}
