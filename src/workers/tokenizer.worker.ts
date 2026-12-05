/**
 * Off-thread tokenizer Web Worker for NovelAI V5 (Qwen 3.5) and V4/V4.5 (T5).
 *
 * Strictly imports pure `src/domain/*` modules (plus lazy `pako` fallback only if
 * `DecompressionStream` is unavailable). Never imports stores, React, or Tauri.
 */

import { computeSceneTokenBreakdown } from '@/domain/tokenizer/breakdown'
import { createQwen35BpeTokenizer } from '@/domain/tokenizer/qwen35-bpe'
import { createT5UnigramTokenizer, type T5VocabEntry } from '@/domain/tokenizer/t5-unigram'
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

export type TokenizerWorkerRequest =
    | { readonly id: number; readonly kind: 'preload'; readonly family: TokenizerFamily; readonly baseUrl: string }
    | { readonly id: number; readonly kind: 'count'; readonly model: string; readonly text: string; readonly baseUrl: string }
    | {
        readonly id: number
        readonly kind: 'breakdown'
        readonly baseUrl: string
        readonly state: WorkbenchStateDocument
        readonly scene: SceneWorkbenchRecord
        readonly presets: readonly PromptPresetRecord[]
        readonly characters: readonly WorkbenchCharacterRecord[]
    }

export type TokenizerWorkerResponse =
    | { readonly id: number; readonly ok: true; readonly kind: 'preload' }
    | { readonly id: number; readonly ok: true; readonly kind: 'count'; readonly result: TokenizeResult }
    | { readonly id: number; readonly ok: true; readonly kind: 'breakdown'; readonly result: SceneTokenBreakdown }
    | { readonly id: number; readonly ok: false; readonly error: string }

const engineCache = new Map<TokenizerFamily, Promise<PureTokenizerEngine>>()

function isGzipBytes(bytes: Uint8Array): boolean {
    return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

async function gunzipToUtf8(bytes: Uint8Array): Promise<string> {
    if (!isGzipBytes(bytes)) {
        // Server or Tauri asset handler already transparently decompressed the response.
        return new TextDecoder('utf-8').decode(bytes)
    }

    if (typeof DecompressionStream !== 'undefined') {
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        // Pipe via Blob.stream() -> Response.text() so readable & writable run concurrently without backpressure deadlock.
        const decompressedStream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'))
        return await new Response(decompressedStream).text()
    }

    const pako = await import('pako')
    return pako.ungzip(bytes, { toText: true })
}

function resolveAssetUrl(baseUrl: string, assetRelPath: string): string {
    const cleanRel = assetRelPath.replace(/^\/+/, '')
    if (!baseUrl) return `/${cleanRel}`
    try {
        return new URL(cleanRel, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString()
    } catch {
        return `/${cleanRel}`
    }
}

function getEngine(family: TokenizerFamily, baseUrl: string): Promise<PureTokenizerEngine> {
    const existing = engineCache.get(family)
    if (existing) return existing

    const promise = (async () => {
        const relPath = family === 't5'
            ? 'tokenizers/t5-unigram.json.gz'
            : 'tokenizers/qwen35-merges.txt.gz'
        const url = resolveAssetUrl(baseUrl, relPath)
        const response = await fetch(url)
        if (!response.ok) {
            throw new Error(`Failed to fetch tokenizer table (${response.status}): ${url}`)
        }
        const buffer = await response.arrayBuffer()
        const text = await gunzipToUtf8(new Uint8Array(buffer))
        if (family === 't5') {
            const parsed = JSON.parse(text) as readonly T5VocabEntry[]
            return createT5UnigramTokenizer(parsed)
        }
        return createQwen35BpeTokenizer(text)
    })().catch((error) => {
        engineCache.delete(family)
        throw error
    })

    engineCache.set(family, promise)
    return promise
}

const workerScope = self as unknown as {
    onmessage: ((event: MessageEvent<TokenizerWorkerRequest>) => void) | null
    postMessage: (message: TokenizerWorkerResponse) => void
}

workerScope.onmessage = (event: MessageEvent<TokenizerWorkerRequest>) => {
    const req = event.data
    void (async () => {
        try {
            if (req.kind === 'preload') {
                await getEngine(req.family, req.baseUrl)
                workerScope.postMessage({ id: req.id, ok: true, kind: 'preload' })
                return
            }

            if (req.kind === 'count') {
                const spec = resolveModelTokenSpec(req.model)
                if (!spec.tokenizer) {
                    workerScope.postMessage({
                        id: req.id,
                        ok: true,
                        kind: 'count',
                        result: {
                            count: 0,
                            pieces: [],
                            hasRandomizer: false,
                            hasComment: false,
                            classification: 'unavailable',
                        },
                    })
                    return
                }
                const engine = await getEngine(spec.tokenizer, req.baseUrl)
                const result = engine.encode(req.text)
                workerScope.postMessage({ id: req.id, ok: true, kind: 'count', result })
                return
            }

            if (req.kind === 'breakdown') {
                const model = resolveEffectiveSceneParts(req.state, req.scene).settings.model
                const spec = resolveModelTokenSpec(model)
                const engine = spec.tokenizer ? await getEngine(spec.tokenizer, req.baseUrl) : null
                const result = computeSceneTokenBreakdown({
                    state: req.state,
                    scene: req.scene,
                    presets: req.presets,
                    characters: req.characters,
                    engine,
                })
                workerScope.postMessage({ id: req.id, ok: true, kind: 'breakdown', result })
            }
        } catch (error) {
            workerScope.postMessage({
                id: req.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
            })
        }
    })()
}
