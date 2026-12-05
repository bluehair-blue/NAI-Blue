/**
 * Reusable reference image & `.naiv4vibe` intake and explicit Vibe encoding service
 * (shared by Phase 5 Images Screen and Phase 7 Characters Screen).
 *
 * Dependencies: domain/*, platform/native-file-system.ts, services/nai/refs.ts, services/workbench/reference-asset-store.ts.
 * Interacts with: useWorkbenchImagesRuntime, EditorBlock Step 4, HistoryBlock send-to-ref.
 */

import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import type { WorkbenchRefImageItem, WorkbenchRefKind } from '@/domain/workbench/types'
import { parseNaiv4VibeJson, selectVibeEncodingForModel } from '@/domain/workbench/vibe-file'
import { readNativeBinaryFile } from '@/platform/native-file-system'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import {
    encodeVibeImage,
    type VibeEncodeBillingOptions,
} from '@/services/nai/refs'
import {
    getReferenceAsset,
    getVibeEncoding,
    makeVibeModelIeKey,
    putReferenceAsset,
    putVibeEncoding,
} from './reference-asset-store'

const THUMB_MAX_DIM = 160
const MAX_REF_FILE_BYTES = 25 * 1024 * 1024
const ALLOWED_IMAGE_EXT = /\.(?:png|jpe?g|webp)$/i

function createId(prefix: string): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefix}-${globalThis.crypto.randomUUID()}`
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error('파일을 읽지 못했어요.'))
        reader.readAsDataURL(file)
    })
}

async function decodeAndThumbDataUrl(dataUrl: string): Promise<{
    readonly width: number
    readonly height: number
    readonly thumbnail: string
}> {
    if (typeof Image === 'undefined' || typeof document === 'undefined') {
        return { width: 832, height: 1216, thumbnail: dataUrl }
    }
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => {
            const width = img.naturalWidth
            const height = img.naturalHeight
            if (!width || !height) {
                reject(new Error('이미지 크기를 확인하지 못했어요.'))
                return
            }
            try {
                const scale = Math.min(1, THUMB_MAX_DIM / Math.max(width, height))
                const tw = Math.max(1, Math.round(width * scale))
                const th = Math.max(1, Math.round(height * scale))
                const canvas = document.createElement('canvas')
                canvas.width = tw
                canvas.height = th
                const ctx = canvas.getContext('2d')
                if (ctx) {
                    ctx.drawImage(img, 0, 0, tw, th)
                    const thumb = canvas.toDataURL('image/webp', 0.8) || canvas.toDataURL('image/png')
                    resolve({ width, height, thumbnail: thumb })
                    return
                }
            } catch {
                // Canvas unavailable; fail closed rather than embedding multi-MB raw dataUrl into scene docs.
            }
            resolve({ width, height, thumbnail: '' })
        }
        img.onerror = () => reject(new Error('올바른 이미지 파일이 아니거나 손상되었어요.'))
        img.src = dataUrl
    })
}

function createPlaceholderVibeThumb(label: string): string {
    const safe = label.replace(/[<>&"]/g, '').slice(0, 14) || 'VIBE'
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" rx="12" fill="oklch(0.24 0.03 255)"/><text x="80" y="76" text-anchor="middle" fill="oklch(0.78 0.12 245)" font-family="sans-serif" font-size="14" font-weight="700">.naiv4vibe</text><text x="80" y="100" text-anchor="middle" fill="oklch(0.86 0.02 250)" font-family="sans-serif" font-size="11">${safe}</text></svg>`
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = ''
    const chunkSize = 0x8000
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
    }
    return btoa(binary)
}

/**
 * Reads the original full-resolution image file from disk (desktop/mobile) as a data URL
 * so "기록에서 가져오기" copies original bytes rather than a 480px thumbnail.
 */
export async function readOriginalImageAsDataUrl(
    filePath: string | null | undefined,
    fallbackDataUrl: string | null | undefined,
): Promise<string> {
    if ((isDesktopRuntime || isMobileRuntime) && filePath && !filePath.startsWith('memory:')) {
        const bytes = await readNativeBinaryFile(filePath)
        const lower = filePath.toLowerCase()
        const mime = lower.endsWith('.webp')
            ? 'image/webp'
            : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
                ? 'image/jpeg'
                : 'image/png'
        return `data:${mime};base64,${bytesToBase64(bytes)}`
    }
    if (fallbackDataUrl && fallbackDataUrl.startsWith('data:')) {
        return fallbackDataUrl
    }
    throw new Error('원본 이미지 파일을 읽지 못했어요.')
}

export interface IngestReferenceOptions {
    readonly kind: WorkbenchRefKind
    readonly persistent: boolean
    readonly modelId?: string
    readonly defaultStrength?: number
}

/**
 * Validates and ingests a local `File` (PNG/JPEG/WebP image or `.naiv4vibe` for Vibe Transfer)
 * into the content-addressed asset store and returns a lightweight `WorkbenchRefImageItem`.
 */
export async function ingestReferenceFile(
    file: File,
    options: IngestReferenceOptions,
): Promise<WorkbenchRefImageItem> {
    if (file.size > MAX_REF_FILE_BYTES) {
        throw new Error('파일 크기는 25MB 이하만 첨부할 수 있어요.')
    }
    const lowerName = file.name.toLowerCase()
    if (lowerName.endsWith('.naiv4vibe')) {
        if (options.kind !== 'vibe') {
            throw new Error('.naiv4vibe 파일은 Vibe Transfer에만 넣을 수 있어요.')
        }
        const rawText = await file.text()
        const bundle = parseNaiv4VibeJson(rawText, file.name.replace(/\.naiv4vibe$/i, ''))
        if (!bundle) {
            throw new Error('올바른 .naiv4vibe 파일이 아니에요.')
        }
        const hasRealPreview = Boolean(bundle.previewImageBase64)
        const thumbnail = hasRealPreview
            ? (await decodeAndThumbDataUrl(bundle.previewImageBase64!)).thumbnail
            : createPlaceholderVibeThumb(bundle.name)

        // Hash encodings payload (never the truncated placeholder SVG) so distinct vibes never collide.
        let assetId: string
        let width = 832
        let height = 1216
        if (hasRealPreview) {
            const decoded = await decodeAndThumbDataUrl(bundle.previewImageBase64!)
            width = decoded.width
            height = decoded.height
            const stored = await putReferenceAsset(
                { dataUrl: bundle.previewImageBase64!, width, height },
                { persistent: options.persistent },
            )
            assetId = stored.assetId
        } else {
            assetId = `sha256:vibe-${sha256Utf8(JSON.stringify(bundle.encodings))}`
        }

        const encodedKeys: string[] = []
        for (const enc of bundle.encodings) {
            for (const modelId of enc.modelIds) {
                const key = await putVibeEncoding(
                    {
                        assetId,
                        modelId,
                        informationExtracted: enc.informationExtracted,
                        encodingBase64: enc.encodingBase64,
                    },
                    { persistent: options.persistent },
                )
                if (!encodedKeys.includes(key)) encodedKeys.push(key)
            }
        }

        const preferred = options.modelId
            ? selectVibeEncodingForModel(bundle.encodings, options.modelId, 0.7)
            : null
        const initialIe = preferred?.informationExtracted ?? bundle.encodings[0]?.informationExtracted ?? 0.7

        return {
            id: createId('ref'),
            name: bundle.name,
            assetId,
            enabled: true,
            width,
            height,
            thumbnail,
            strength: options.defaultStrength ?? 0.6,
            informationExtracted: initialIe,
            encodedKeys,
            preEncodedOnly: !hasRealPreview,
        }
    }

    const isImageMime = file.type.startsWith('image/png') || file.type.startsWith('image/jpeg') || file.type.startsWith('image/webp')
    if (!isImageMime && !ALLOWED_IMAGE_EXT.test(lowerName)) {
        throw new Error('PNG, JPEG, WebP 이미지만 첨부할 수 있어요.')
    }

    const dataUrl = await readFileAsDataUrl(file)
    return ingestReferenceFromDataUrl(file.name, dataUrl, options)
}

/**
 * Ingests an image data URL into the content-addressed asset store so later file moves/deletes
 * never break the reference. Does NOT hardcode `strength` on i2i items so `refs.i2iStrength` applies.
 */
export async function ingestReferenceFromDataUrl(
    name: string,
    dataUrl: string,
    options: IngestReferenceOptions,
): Promise<WorkbenchRefImageItem> {
    const decoded = await decodeAndThumbDataUrl(dataUrl)
    const asset = await putReferenceAsset(
        { dataUrl, width: decoded.width, height: decoded.height },
        { persistent: options.persistent },
    )
    return {
        id: createId('ref'),
        name,
        assetId: asset.assetId,
        enabled: true,
        width: asset.width,
        height: asset.height,
        thumbnail: decoded.thumbnail,
        ...(options.kind === 'precise'
            ? {
                referenceType: 'character&style',
                preferSameOutfit: true,
                strength: options.defaultStrength ?? 1,
                fidelity: 1,
            }
            : options.kind === 'vibe'
                ? {
                    strength: options.defaultStrength ?? 0.6,
                    informationExtracted: 0.7,
                    encodedKeys: [],
                }
                : {}),
    }
}

/**
 * Explicitly encodes a Vibe Transfer item through the Phase 1 single request gate
 * with Anlas consent, checking the `(assetId, modelId, ie)` cache first to prevent duplicate charges.
 */
export async function encodeWorkbenchVibeItem(input: {
    readonly item: WorkbenchRefImageItem
    readonly modelId: string
    readonly token: string
    readonly persistent: boolean
    readonly mockMode: boolean
    readonly billing?: VibeEncodeBillingOptions
}): Promise<{ readonly encodedKey: string; readonly fromCache: boolean; readonly nextItem: WorkbenchRefImageItem }> {
    const ie = input.item.informationExtracted ?? 0.7
    if (!input.item.assetId) {
        throw new Error('인코딩할 원본 이미지 자산이 없어요.')
    }

    // Check cache first so attaching the same image to another scene never double-charges 2 Anlas.
    const existing = await getVibeEncoding(
        { assetId: input.item.assetId, modelId: input.modelId, informationExtracted: ie },
        { persistent: input.persistent },
    )
    if (existing) {
        const encodedKey = makeVibeModelIeKey(input.modelId, ie)
        const nextKeys = [...new Set([...(input.item.encodedKeys ?? []), encodedKey])]
        return {
            encodedKey,
            fromCache: true,
            nextItem: { ...input.item, encodedKeys: nextKeys },
        }
    }

    if (input.item.preEncodedOnly) {
        throw new Error('원본 이미지가 없는 .naiv4vibe 파일은 다른 모델·IE로 다시 인코딩할 수 없어요.')
    }

    const asset = await getReferenceAsset(input.item.assetId, { persistent: input.persistent })
    if (!asset) {
        throw new Error('원본 이미지 자산을 찾지 못했어요. 이미지를 다시 첨부해 주세요.')
    }

    let encodingBase64: string
    if (input.mockMode) {
        await new Promise(resolve => setTimeout(resolve, 180))
        encodingBase64 = btoa(`mock-vibe:${asset.assetId}:${input.modelId}:${ie.toFixed(2)}`)
    } else {
        encodingBase64 = await encodeVibeImage(
            input.token,
            asset.dataUrl,
            ie,
            input.modelId,
            undefined,
            input.billing,
        )
    }

    const encodedKey = await putVibeEncoding(
        {
            assetId: asset.assetId,
            modelId: input.modelId,
            informationExtracted: ie,
            encodingBase64,
        },
        { persistent: input.persistent },
    )
    const nextKeys = [...new Set([...(input.item.encodedKeys ?? []), encodedKey])]
    return {
        encodedKey,
        fromCache: false,
        nextItem: {
            ...input.item,
            encodedKeys: nextKeys,
        },
    }
}

export function isVibeItemEncodedFor(
    item: WorkbenchRefImageItem,
    modelId: string,
): boolean {
    const ie = item.informationExtracted ?? 0.7
    const key = makeVibeModelIeKey(modelId, ie)
    return Boolean(item.encodedKeys?.includes(key))
}
