/**
 * Format-converting image import service & OS file reveal helper for Phase 6.
 *
 * Guarantees:
 * - Never mutates or overwrites original source files.
 * - Preserves full metadata (PNG tEXt/iTXt, WebP VP8X+EXIF JSON, and optional
 *   `.nai-blue.json` sidecar) across PNG <-> WebP conversions when `preserveMetadata` is true.
 * - Explicitly verifies `blob.type` after Canvas transcode so WebP never silently
 *   falls back to PNG bytes under a `.webp` extension.
 * - Keeps all `@tauri-apps/*` imports out of presentation components.
 */

import { splitFileName, validateFileName } from '@/domain/image-index/rename-template'
import type { ImageIndexPort } from '@/application/image-index/image-index-port'
import {
    detectImageContainerFormat,
    extractImageHeaderDimensions,
    extractPngPortableTextEntries,
    extractWebPPortableTextEntries,
    injectPngPortableMetadata,
    injectWebPPortableMetadata,
    stripPngMetadataChunks,
    stripWebPMetadataChunks,
    synthesizePortableEntriesFromMetadata,
} from '@/lib/image-metadata-transfer'
import { parseNAIMetadata, type NAIMetadata } from '@/lib/metadata-parser'
import { encodeNaiBlueSidecar } from '@/lib/nai-blue-metadata'
import { isDesktopRuntime } from '@/platform/runtime'
import { MEDIA_STORAGE_BASE_DIRECTORY, getMediaStorageRoot } from '@/platform/storage'
import { notifyImageIndexChanged } from '@/services/workbench/image-index-events'

export type ImportTargetFormat = 'keep' | 'png' | 'webp'

export interface PreparedImportOutput {
    readonly fileName: string
    readonly bytes: Uint8Array
    readonly format: 'png' | 'webp' | 'jpeg' | 'unknown'
    readonly width: number
    readonly height: number
    readonly parsedMetadata: NAIMetadata | null
    readonly sidecarFileName: string | null
    readonly sidecarBytes: Uint8Array | null
}

export type PixelTranscodeFn = (
    sourceBytes: Uint8Array,
    targetFormat: 'png' | 'webp',
) => Promise<{ readonly bytes: Uint8Array; readonly width: number; readonly height: number }>

async function defaultCanvasTranscode(
    sourceBytes: Uint8Array,
    targetFormat: 'png' | 'webp',
): Promise<{ readonly bytes: Uint8Array; readonly width: number; readonly height: number }> {
    const sourceContainer = detectImageContainerFormat(sourceBytes)
    const srcMime = sourceContainer === 'png'
        ? 'image/png'
        : sourceContainer === 'webp'
            ? 'image/webp'
            : sourceContainer === 'jpeg'
                ? 'image/jpeg'
                : 'application/octet-stream'

    const safeCopy = new Uint8Array(sourceBytes.byteLength)
    safeCopy.set(sourceBytes)
    const srcBlob = new Blob([safeCopy], { type: srcMime })
    const bitmap = typeof createImageBitmap === 'function'
        ? await createImageBitmap(srcBlob)
        : await new Promise<HTMLImageElement>((resolve, reject) => {
            const url = URL.createObjectURL(srcBlob)
            const img = new Image()
            img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
            img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지를 디코딩할 수 없어요.')) }
            img.src = url
        })

    const width = 'width' in bitmap ? bitmap.width : (bitmap as HTMLImageElement).naturalWidth
    const height = 'height' in bitmap ? bitmap.height : (bitmap as HTMLImageElement).naturalHeight

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
        if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close()
        throw new Error('2D 캔버스 컨텍스트를 열 수 없어요.')
    }
    ctx.drawImage(bitmap as CanvasImageSource, 0, 0)
    if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close()

    const targetMime = targetFormat === 'webp' ? 'image/webp' : 'image/png'
    const quality = targetFormat === 'webp' ? 0.92 : undefined
    const outBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
            blob => (blob ? resolve(blob) : reject(new Error(`${targetFormat.toUpperCase()} 변환에 실패했어요.`))),
            targetMime,
            quality,
        )
    })

    // Guard against silent browser fallback (e.g., toBlob('image/webp') returning image/png).
    if (outBlob.type && outBlob.type !== targetMime) {
        throw new Error(`이 환경은 ${targetFormat.toUpperCase()} 인코딩을 지원하지 않아요 (반환 형식: ${outBlob.type}).`)
    }

    const bytes = new Uint8Array(await outBlob.arrayBuffer())
    return { bytes, width, height }
}

function resolveUniqueFileName(desired: string, existingLower: Set<string>): string {
    if (!existingLower.has(desired.toLowerCase())) {
        existingLower.add(desired.toLowerCase())
        return desired
    }
    const { stem, ext } = splitFileName(desired)
    for (let i = 1; i < 10_000; i += 1) {
        const candidate = `${stem}_${i}${ext}`
        if (!existingLower.has(candidate.toLowerCase())) {
            existingLower.add(candidate.toLowerCase())
            return candidate
        }
    }
    const fallback = `${stem}_${Date.now()}${ext}`
    existingLower.add(fallback.toLowerCase())
    return fallback
}

function sanitizeStem(rawStem: string): string {
    const cleaned = rawStem
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/\.\./g, '_')
        .replace(/[.\s]+$/g, '')
        .trim()
    if (!cleaned || validateFileName(`${cleaned}.png`) !== null) {
        return 'imported_image'
    }
    return cleaned.slice(0, 160)
}

function extForFormat(format: 'png' | 'webp' | 'jpeg' | 'unknown', originalExt: string): string {
    if (format === 'png') return '.png'
    if (format === 'webp') return '.webp'
    if (format === 'jpeg') return originalExt || '.jpg'
    return originalExt || '.png'
}

/**
 * Prepares converted/metadata-preserved output bytes from a read-only source buffer.
 * Source bytes are never modified.
 */
export async function prepareImportedImageBytes(options: {
    readonly sourceFileName: string
    readonly sourceBytes: Uint8Array
    readonly targetFormat: ImportTargetFormat
    readonly preserveMetadata: boolean
    readonly transcode?: PixelTranscodeFn
}): Promise<PreparedImportOutput> {
    const {
        sourceFileName,
        sourceBytes,
        targetFormat,
        preserveMetadata,
        transcode = defaultCanvasTranscode,
    } = options

    const sourceContainer = detectImageContainerFormat(sourceBytes)
    const parsedMetadata = await parseNAIMetadata(sourceBytes).catch(() => null)
    const rawEntries = sourceContainer === 'png'
        ? extractPngPortableTextEntries(sourceBytes)
        : sourceContainer === 'webp'
            ? extractWebPPortableTextEntries(sourceBytes)
            : []
    const portableEntries = rawEntries.length > 0
        ? rawEntries
        : synthesizePortableEntriesFromMetadata(parsedMetadata)

    let effectiveFormat: 'png' | 'webp' | 'jpeg' | 'unknown' = targetFormat === 'keep'
        ? sourceContainer
        : targetFormat

    const { stem: rawStem, ext } = splitFileName(sourceFileName)
    const safeStem = sanitizeStem(rawStem)

    let outBytes: Uint8Array
    const headerDims = extractImageHeaderDimensions(sourceBytes)
    let width = parsedMetadata?.width || headerDims?.width || 0
    let height = parsedMetadata?.height || headerDims?.height || 0

    // Short-circuit: same format (or keep) with preserveMetadata ON -> lossless byte-exact copy!
    const sameFormat = targetFormat === 'keep' || effectiveFormat === sourceContainer
    if (sameFormat && preserveMetadata) {
        outBytes = sourceBytes.slice()
    } else if (sameFormat && !preserveMetadata) {
        if (sourceContainer === 'png') {
            outBytes = stripPngMetadataChunks(sourceBytes)
        } else if (sourceContainer === 'webp') {
            outBytes = stripWebPMetadataChunks(sourceBytes)
        } else {
            // Re-encoding JPEG/unknown strips EXIF/COM; emit true `.png` extension & format matching output bytes.
            const transcoded = await transcode(sourceBytes, 'png')
            outBytes = transcoded.bytes
            width = transcoded.width
            height = transcoded.height
            effectiveFormat = 'png'
        }
    } else {
        const target = effectiveFormat === 'webp' ? 'webp' : 'png'
        const transcoded = await transcode(sourceBytes, target)
        width = transcoded.width
        height = transcoded.height
        effectiveFormat = target
        if (preserveMetadata && portableEntries.length > 0) {
            outBytes = target === 'png'
                ? injectPngPortableMetadata(transcoded.bytes, portableEntries)
                : injectWebPPortableMetadata(transcoded.bytes, portableEntries)
        } else {
            outBytes = transcoded.bytes
        }
    }

    const finalFileName = `${safeStem}${extForFormat(effectiveFormat, ext)}`
    const outDims = width > 0 && height > 0 ? null : extractImageHeaderDimensions(outBytes)
    const finalWidth = width || outDims?.width || 0
    const finalHeight = height || outDims?.height || 0

    const needsSidecar = preserveMetadata
        && effectiveFormat === 'webp'
        && Boolean(parsedMetadata?.naiBlue)

    return {
        fileName: finalFileName,
        bytes: outBytes,
        format: effectiveFormat,
        width: finalWidth,
        height: finalHeight,
        parsedMetadata,
        sidecarFileName: needsSidecar ? `${finalFileName}.nai-blue.json` : null,
        sidecarBytes: needsSidecar && parsedMetadata?.naiBlue
            ? encodeNaiBlueSidecar(parsedMetadata.naiBlue)
            : null,
    }
}

function joinDiskPath(dirPath: string, fileName: string): string {
    const clean = dirPath.replace(/[\\/]+$/, '')
    const sep = clean.includes('\\') ? '\\' : '/'
    return `${clean}${sep}${fileName}`
}

function bytesToBase64(bytes: Uint8Array): string {
    let bin = ''
    const chunk = 32_768
    for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)))
    }
    return btoa(bin)
}

export function isAbsoluteDiskPath(path: string): boolean {
    return /^[A-Za-z]:[/\\]|^\\\\|^\/|^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(path)
}

export interface WriteImportedFilePort {
    writeBytes(path: string, bytes: Uint8Array): Promise<void>
    exists?(path: string): Promise<boolean>
    ensureDir?(dirPath: string): Promise<void>
    listFileNames?(dirPath: string): Promise<readonly string[]>
    resolveIndexedPath?(path: string): Promise<string>
}

async function createTauriFileWriter(): Promise<WriteImportedFilePort> {
    const fsMod = await import('@tauri-apps/plugin-fs')
    const baseDir = MEDIA_STORAGE_BASE_DIRECTORY
    const optsFor = (path: string) => (isAbsoluteDiskPath(path) ? undefined : { baseDir })
    let cachedRoot: string | null = null

    const getRoot = async (): Promise<string> => {
        if (cachedRoot) return cachedRoot
        const resolved = (await getMediaStorageRoot()).trim()
        if (!resolved) {
            throw new Error('앱 미디어 저장소 루트 경로를 확인할 수 없어요.')
        }
        cachedRoot = resolved
        return resolved
    }

    return {
        async writeBytes(path: string, bytes: Uint8Array) {
            await fsMod.writeFile(path, bytes, optsFor(path))
        },
        async exists(path: string) {
            return await fsMod.exists(path, optsFor(path))
        },
        async ensureDir(dirPath: string) {
            const opts = optsFor(dirPath)
            if (opts) {
                await fsMod.mkdir(dirPath, { ...opts, recursive: true })
            }
        },
        async listFileNames(dirPath: string) {
            const opts = optsFor(dirPath)
            // First import into an app-scoped relative folder may run before any file creates it;
            // keep inspection side-effect free by returning empty instead of creating folders early.
            if (opts && !(await fsMod.exists(dirPath, opts))) {
                return []
            }
            // Fail closed (throw) if target folder cannot be inspected, preventing accidental overwrite.
            const entries = await fsMod.readDir(dirPath, opts)
            return entries.map(e => e.name)
        },
        async resolveIndexedPath(path: string) {
            if (isAbsoluteDiskPath(path)) return path
            const root = await getRoot()
            return joinDiskPath(root, path)
        },
    }
}

export interface ImportImagesToFolderResult {
    readonly importedCount: number
    readonly failedCount: number
    readonly importedPaths: readonly string[]
    readonly errors: readonly string[]
}

/**
 * Imports one or more image files into a target folder with optional PNG/WebP
 * format conversion and metadata preservation, then updates the Phase 4 image index.
 */
export async function importImagesToFolder(options: {
    readonly files: readonly File[]
    readonly targetFormat: ImportTargetFormat
    readonly preserveMetadata: boolean
    readonly targetFolderId: string
    readonly targetFolderPath: string
    readonly imageIndex: ImageIndexPort | null
    readonly isMock?: boolean
    readonly writer?: WriteImportedFilePort
    readonly transcode?: PixelTranscodeFn
}): Promise<ImportImagesToFolderResult> {
    const {
        files,
        targetFormat,
        preserveMetadata,
        targetFolderId,
        targetFolderPath,
        imageIndex,
        isMock = false,
        transcode,
    } = options

    const writer = options.writer ?? (!isMock ? await createTauriFileWriter() : null)
    let existingNames: readonly string[] = []
    if (writer?.listFileNames) {
        try {
            existingNames = await writer.listFileNames(targetFolderPath)
        } catch (err) {
            return {
                importedCount: 0,
                failedCount: files.length,
                importedPaths: [],
                errors: [`대상 폴더를 확인할 수 없어 원본 보호를 위해 가져오기를 중단했어요: ${err instanceof Error ? err.message : String(err)}`],
            }
        }
    }
    const existingLower = new Set(existingNames.map(n => n.toLowerCase()))

    const importedPaths: string[] = []
    const errors: string[] = []

    for (const file of files) {
        try {
            const sourceBytes = new Uint8Array(await file.arrayBuffer())
            const prepared = await prepareImportedImageBytes({
                sourceFileName: file.name,
                sourceBytes,
                targetFormat,
                preserveMetadata,
                transcode,
            })

            let uniqueName = resolveUniqueFileName(prepared.fileName, existingLower)
            let destPath = joinDiskPath(targetFolderPath, uniqueName)
            // Secondary per-file existence check guarantees an existing file is never overwritten.
            if (writer?.exists) {
                while (await writer.exists(destPath)) {
                    uniqueName = resolveUniqueFileName(prepared.fileName, existingLower)
                    destPath = joinDiskPath(targetFolderPath, uniqueName)
                }
            }

            // Resolve indexed path before writing so root-lookup errors fail cleanly without leaving orphan files.
            const indexedFilePath = writer?.resolveIndexedPath
                ? await writer.resolveIndexedPath(destPath)
                : destPath

            if (writer) {
                if (writer.ensureDir) {
                    await writer.ensureDir(targetFolderPath)
                }
                await writer.writeBytes(destPath, prepared.bytes)
                if (prepared.sidecarFileName && prepared.sidecarBytes) {
                    const sidecarPath = joinDiskPath(targetFolderPath, `${uniqueName}.nai-blue.json`)
                    await writer.writeBytes(sidecarPath, prepared.sidecarBytes)
                }
            }

            if (imageIndex) {
                const now = Date.now()
                const id = typeof crypto?.randomUUID === 'function'
                    ? `import-${crypto.randomUUID()}`
                    : `import-${now}-${Math.random().toString(36).slice(2, 8)}`
                const meta = prepared.parsedMetadata
                await imageIndex.ingestGeneratedImage(
                    {
                        id,
                        folderId: targetFolderId,
                        sceneIds: [],
                        fileName: uniqueName,
                        filePath: indexedFilePath,
                        fileSize: prepared.bytes.byteLength,
                        mtimeMs: now,
                        createdAt: now,
                        width: prepared.width || 832,
                        height: prepared.height || 1216,
                        format: prepared.format === 'unknown' ? 'png' : prepared.format,
                        contentSha256: null,
                        seed: meta?.seed ?? null,
                        model: meta?.model ?? '',
                        prompt: meta?.prompt ?? '',
                        negativePrompt: meta?.negativePrompt ?? '',
                        parsedParamsJson: meta ? JSON.stringify(meta) : null,
                        rawFormat: meta?.source ?? null,
                        source: 'imported',
                        productionRunId: null,
                        productionJobKey: null,
                        excluded: false,
                        seen: true,
                        favorite: false,
                        sidecarPath: prepared.sidecarBytes ? `${indexedFilePath}.nai-blue.json` : null,
                        artifactId: null,
                        sourceJobId: null,
                    },
                    bytesToBase64(prepared.bytes),
                )
            }

            importedPaths.push(indexedFilePath)
        } catch (err) {
            errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`)
        }
    }

    if (importedPaths.length > 0) {
        notifyImageIndexChanged({ sceneId: null, folderId: targetFolderId })
    }

    return {
        importedCount: importedPaths.length,
        failedCount: errors.length,
        importedPaths,
        errors,
    }
}

/** Reveals an image file in the OS file explorer (desktop Tauri only). */
export async function revealImageFileInExplorer(filePath: string): Promise<boolean> {
    if (!isDesktopRuntime || !filePath) return false
    try {
        const opener = await import('@tauri-apps/plugin-opener')
        if (typeof opener.revealItemInDir === 'function') {
            await opener.revealItemInDir(filePath)
            return true
        }
        return false
    } catch {
        return false
    }
}
