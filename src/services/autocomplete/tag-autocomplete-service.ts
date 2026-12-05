/**
 * Runtime implementation of `TagAutocompletePort`:
 * - Local tag search runs off the main thread in `tag-autocomplete.worker.ts`
 *   fetching the replaceable `/tags/tags.json` asset lazily (zero startup cost).
 * - Remote suggestions call NovelAI's `suggest-tags` endpoint via `fetchSuggestedTags`
 *   ONLY when `remoteTagAutocompleteEnabled` is true and the browser is online.
 *   When disabled or offline, zero network requests are issued.
 */

import type {
    RemoteTagSearchOptions,
    TagAutocompletePort,
    TagSuggestion,
} from '@/application/autocomplete/tag-autocomplete-port'
import { FastTagIndex, type RawTagEntry } from '@/domain/autocomplete/tag-index'
import { fetchSuggestedTags } from '@/services/nai/client'
import { useAuthStore } from '@/stores/auth-store'
import { useSettingsStore } from '@/stores/settings-store'
import type {
    TagWorkerRequest,
    TagWorkerResponse,
} from '@/workers/tag-autocomplete.worker'

interface PendingWorkerRequest {
    readonly resolve: (value: TagWorkerResponse) => void
    readonly reject: (reason: Error) => void
}

export interface TagAutocompleteServiceDeps {
    readonly isRemoteEnabled?: () => boolean
    readonly setRemoteEnabled?: (enabled: boolean) => void
    readonly isOnline?: () => boolean
    readonly getToken?: () => string | null
    readonly fetchRemote?: typeof fetchSuggestedTags
    readonly localIndexOverride?: FastTagIndex | null
    readonly tagsUrl?: string
}

function resolveDefaultTagsUrl(): string {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
        return new URL('/tags/tags.json', window.location.origin).toString()
    }
    return '/tags/tags.json'
}

export function createTagAutocompleteService(deps: TagAutocompleteServiceDeps = {}): TagAutocompletePort {
    let worker: Worker | null = null
    let workerUnavailable = false
    let nextId = 1
    const pending = new Map<number, PendingWorkerRequest>()
    let fallbackIndexPromise: Promise<FastTagIndex> | null = null

    const getTagsUrl = () => deps.tagsUrl ?? resolveDefaultTagsUrl()
    const isRemoteEnabled = () => deps.isRemoteEnabled
        ? deps.isRemoteEnabled()
        : useSettingsStore.getState().remoteTagAutocompleteEnabled
    const setRemoteEnabled = (enabled: boolean) => {
        if (deps.setRemoteEnabled) deps.setRemoteEnabled(enabled)
        else useSettingsStore.getState().setRemoteTagAutocompleteEnabled(enabled)
    }
    const isOnline = () => {
        if (deps.isOnline) return deps.isOnline()
        if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
            return navigator.onLine
        }
        return true
    }
    const getToken = () => deps.getToken
        ? deps.getToken()
        : (useAuthStore.getState().getActiveTokens()[0]?.token ?? null)
    const fetchRemote = deps.fetchRemote ?? fetchSuggestedTags

    function ensureWorker(): Worker | null {
        if (deps.localIndexOverride) return null
        if (workerUnavailable || typeof Worker === 'undefined') return null
        if (worker) return worker
        try {
            const instance = new Worker(
                new URL('../../workers/tag-autocomplete.worker.ts', import.meta.url),
                { type: 'module' },
            )
            instance.onmessage = (event: MessageEvent<TagWorkerResponse>) => {
                const msg = event.data
                const entry = pending.get(msg.id)
                if (!entry) return
                pending.delete(msg.id)
                if (msg.ok) entry.resolve(msg)
                else entry.reject(new Error(msg.error))
            }
            instance.onerror = (event) => {
                const err = new Error(event.message || 'Tag autocomplete worker error')
                for (const entry of pending.values()) entry.reject(err)
                pending.clear()
                worker = null
                workerUnavailable = true
            }
            worker = instance
            return instance
        } catch {
            workerUnavailable = true
            return null
        }
    }

    type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

    function sendWorker(req: DistributiveOmit<TagWorkerRequest, 'id'>): Promise<TagWorkerResponse> {
        const w = ensureWorker()
        if (!w) return Promise.reject(new Error('Tag worker unavailable'))
        const id = nextId++
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject })
            w.postMessage({ ...req, id })
        })
    }

    async function loadFallbackIndex(): Promise<FastTagIndex> {
        if (deps.localIndexOverride) return deps.localIndexOverride
        if (!fallbackIndexPromise) {
            fallbackIndexPromise = fetch(getTagsUrl())
                .then(async res => {
                    if (!res.ok) throw new Error(`Failed to fetch tags.json (${res.status})`)
                    return new FastTagIndex((await res.json()) as readonly RawTagEntry[])
                })
                .catch(err => {
                    fallbackIndexPromise = null
                    throw err
                })
        }
        return fallbackIndexPromise
    }

    return {
        preload() {
            if (deps.localIndexOverride) return
            const w = ensureWorker()
            if (w) {
                void sendWorker({ kind: 'preload', tagsUrl: getTagsUrl() }).catch(() => undefined)
            }
        },
        async searchLocal(query: string, limit = 12): Promise<readonly TagSuggestion[]> {
            const trimmed = query.trim()
            if (!trimmed) return []
            if (deps.localIndexOverride) {
                return deps.localIndexOverride.search(trimmed, limit)
            }
            const w = ensureWorker()
            if (w) {
                try {
                    const res = await sendWorker({
                        kind: 'search',
                        tagsUrl: getTagsUrl(),
                        query: trimmed,
                        limit,
                    })
                    if (res.ok && res.kind === 'search') return res.items
                } catch {
                    // Fall through to fetch fallback only if worker crashed.
                }
            }
            try {
                const idx = await loadFallbackIndex()
                return idx.search(trimmed, limit)
            } catch {
                return []
            }
        },
        async searchRemote(query: string, options: RemoteTagSearchOptions): Promise<readonly TagSuggestion[]> {
            // Strictly enforce zero network calls when setting is OFF or offline.
            if (!isRemoteEnabled() || !isOnline()) return []
            const trimmed = query.trim()
            if (trimmed.length < 2) return []
            const remote = await fetchRemote({
                model: options.model,
                prompt: trimmed,
                token: getToken(),
                signal: options.signal,
            })
            return remote.map(item => ({
                label: item.tag,
                value: item.tag,
                count: item.count,
                type: 'remote',
                source: 'remote' as const,
            }))
        },
        isRemoteEnabled,
        setRemoteEnabled,
    }
}

export const defaultTagAutocompleteService: TagAutocompletePort = createTagAutocompleteService()
