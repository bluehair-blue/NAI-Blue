/**
 * Off-thread Web Worker for local tag autocomplete indexing and querying.
 *
 * Strictly imports pure `src/domain/autocomplete/tag-index.ts` only.
 * Lazily fetches `/tags/tags.json` (replaceable file, never bundled in JS) on
 * first preload/search so app startup time is completely unaffected even for 2x (600k) lists.
 */

import {
    FastTagIndex,
    type RawTagEntry,
    type TagSearchMatch,
} from '@/domain/autocomplete/tag-index'

export type TagWorkerRequest =
    | { readonly id: number; readonly kind: 'preload'; readonly tagsUrl: string }
    | { readonly id: number; readonly kind: 'search'; readonly tagsUrl: string; readonly query: string; readonly limit: number }

export type TagWorkerResponse =
    | { readonly id: number; readonly ok: true; readonly kind: 'preload'; readonly count: number }
    | { readonly id: number; readonly ok: true; readonly kind: 'search'; readonly items: readonly TagSearchMatch[] }
    | { readonly id: number; readonly ok: false; readonly error: string }

let indexPromise: Promise<FastTagIndex> | null = null
let loadedUrl: string | null = null

function getOrLoadIndex(tagsUrl: string): Promise<FastTagIndex> {
    if (indexPromise && loadedUrl === tagsUrl) return indexPromise
    loadedUrl = tagsUrl
    indexPromise = (async () => {
        const res = await fetch(tagsUrl)
        if (!res.ok) {
            throw new Error(`Failed to fetch tags.json (${res.status}): ${tagsUrl}`)
        }
        const entries = (await res.json()) as readonly RawTagEntry[]
        return new FastTagIndex(entries)
    })().catch((error) => {
        indexPromise = null
        loadedUrl = null
        throw error
    })
    return indexPromise
}

const workerScope = self as unknown as {
    onmessage: ((event: MessageEvent<TagWorkerRequest>) => void) | null
    postMessage: (message: TagWorkerResponse) => void
}

workerScope.onmessage = (event: MessageEvent<TagWorkerRequest>) => {
    const req = event.data
    void (async () => {
        try {
            const index = await getOrLoadIndex(req.tagsUrl)
            if (req.kind === 'preload') {
                workerScope.postMessage({ id: req.id, ok: true, kind: 'preload', count: index.size })
                return
            }
            const items = index.search(req.query, req.limit)
            workerScope.postMessage({ id: req.id, ok: true, kind: 'search', items })
        } catch (error) {
            workerScope.postMessage({
                id: req.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
            })
        }
    })()
}
