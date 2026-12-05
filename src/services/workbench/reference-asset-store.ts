/**
 * Content-addressed storage for workbench reference image originals and model-keyed Vibe encodings.
 *
 * Dependencies: domain/composition/canonical-serialize.ts, lib/indexed-db.ts only.
 * Interacts with: services/workbench/{reference-image-service,workbench-scene-generation}.ts.
 * Why: keeps multi-MB base64 payloads out of `nai-blue-workbench-scenes` and
 * `nai-blue-workbench-state` so scene edits stay fast, and scopes Vibe caches to
 * `(assetId, modelId, informationExtracted)` so switching models never reuses wrong encodings.
 */

import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import {
    getIndexedDBItemStrict,
    setIndexedDBItemStrict,
} from '@/lib/indexed-db'

const REF_ASSET_KEY_PREFIX = 'nai-blue-ref-asset:'
const VIBE_CACHE_KEY_PREFIX = 'nai-blue-vibe-cache:'

export interface StoredReferenceAsset {
    readonly assetId: string
    readonly mediaType: string
    readonly dataUrl: string
    readonly width: number
    readonly height: number
}

// Memory-only store used in mock mode (never pollutes IndexedDB) and as a hot read cache.
const memoryAssets = new Map<string, StoredReferenceAsset>()
const memoryVibes = new Map<string, string>()

export function formatIeBucket(ie: number): string {
    const clamped = Math.max(0.01, Math.min(1, Number.isFinite(ie) ? ie : 0.7))
    return clamped.toFixed(2)
}

export function makeVibeModelIeKey(modelId: string, informationExtracted: number): string {
    return `${modelId}@${formatIeBucket(informationExtracted)}`
}

function makeVibeStorageKey(assetId: string, modelId: string, informationExtracted: number): string {
    return `${VIBE_CACHE_KEY_PREFIX}${assetId}:${makeVibeModelIeKey(modelId, informationExtracted)}`
}

export function computeReferenceAssetId(dataUrl: string): string {
    return `sha256:${sha256Utf8(dataUrl)}`
}

export async function putReferenceAsset(
    input: {
        readonly dataUrl: string
        readonly mediaType?: string
        readonly width: number
        readonly height: number
    },
    options?: { readonly persistent?: boolean },
): Promise<StoredReferenceAsset> {
    const assetId = computeReferenceAssetId(input.dataUrl)
    const mediaType = input.mediaType
        ?? (/^data:([^;]+);base64,/i.exec(input.dataUrl)?.[1] || 'image/png')
    const record: StoredReferenceAsset = {
        assetId,
        mediaType,
        dataUrl: input.dataUrl,
        width: input.width,
        height: input.height,
    }
    memoryAssets.set(assetId, record)
    if (options?.persistent !== false) {
        await setIndexedDBItemStrict(`${REF_ASSET_KEY_PREFIX}${assetId}`, JSON.stringify(record))
    }
    return record
}

export async function getReferenceAsset(
    assetId: string,
    options?: { readonly persistent?: boolean },
): Promise<StoredReferenceAsset | null> {
    const cached = memoryAssets.get(assetId)
    if (cached) return cached
    if (options?.persistent === false) return null
    const raw = await getIndexedDBItemStrict(`${REF_ASSET_KEY_PREFIX}${assetId}`)
    if (!raw) return null
    try {
        const parsed = JSON.parse(raw) as StoredReferenceAsset
        if (parsed && typeof parsed.dataUrl === 'string' && parsed.assetId === assetId) {
            memoryAssets.set(assetId, parsed)
            return parsed
        }
    } catch {
        // Ignore corrupt individual asset entry.
    }
    return null
}

export async function putVibeEncoding(
    input: {
        readonly assetId: string
        readonly modelId: string
        readonly informationExtracted: number
        readonly encodingBase64: string
    },
    options?: { readonly persistent?: boolean },
): Promise<string> {
    const key = makeVibeStorageKey(input.assetId, input.modelId, input.informationExtracted)
    memoryVibes.set(key, input.encodingBase64)
    if (options?.persistent !== false) {
        await setIndexedDBItemStrict(key, input.encodingBase64)
    }
    return makeVibeModelIeKey(input.modelId, input.informationExtracted)
}

export async function getVibeEncoding(
    input: {
        readonly assetId: string
        readonly modelId: string
        readonly informationExtracted: number
    },
    options?: { readonly persistent?: boolean },
): Promise<string | null> {
    const key = makeVibeStorageKey(input.assetId, input.modelId, input.informationExtracted)
    const cached = memoryVibes.get(key)
    if (cached) return cached
    if (options?.persistent === false) return null
    const raw = await getIndexedDBItemStrict(key)
    if (!raw) return null
    memoryVibes.set(key, raw)
    return raw
}

export function clearMemoryReferenceAssetsForTests(): void {
    memoryAssets.clear()
    memoryVibes.clear()
}
