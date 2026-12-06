/**
 * Pure domain helpers for Android MediaStore gallery export (Phase 13, Decision 31).
 *
 * Keeps filename deduplication deterministic and non-nesting ("shot (2).png", never
 * "shot (2) (2).png", while preserving 4-digit parenthesized numbers like "(2024)"),
 * matches Rust UTF-8 byte limits and forbidden-char rules, chunks large folder exports
 * for progress & cancellation, and surfaces duplicate-numbered outputs for 1-tap rename.
 */

export type GalleryMimeType = 'image/png' | 'image/webp' | 'image/jpeg'

export interface GalleryExportItemSpec {
    readonly relativePath: string
    readonly albumSubdir: string | null
    readonly displayName: string
    readonly mimeType: GalleryMimeType
}

export interface GalleryExportedRecord {
    readonly relativePath: string
    readonly originalDisplayName: string
    readonly savedDisplayName: string
    readonly albumPath: string
    readonly mediaUri: string | null
    readonly wasDuplicate: boolean
}

export interface GalleryExportFailedRecord {
    readonly relativePath: string
    readonly displayName: string
    readonly code: string
}

export interface GalleryExportSummary {
    readonly totalRequested: number
    readonly exportedCount: number
    readonly failedCount: number
    readonly duplicateCount: number
    readonly duplicates: readonly GalleryExportedRecord[]
    readonly failed: readonly GalleryExportFailedRecord[]
    readonly cancelled: boolean
}

export const GALLERY_EXPORT_CHUNK_SIZE = 20
export const GALLERY_CLOUD_BACKUP_NOTICE_STORAGE_KEY = 'nai-blue-mobile-gallery-notice-seen-v1'
export const MAX_GALLERY_FILENAME_BYTES = 180
export const MAX_GALLERY_SUBDIR_BYTES = 120

// Matches Kotlin GalleryExporter.DUPLICATE_SUFFIX_RE: copy indices 2..999 with ASCII space.
const DUPLICATE_SUFFIX_RE = / \(([2-9]|[1-9]\d{1,2})\)$/
const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f\x7f]/g
const utf8Encoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
    return utf8Encoder.encode(value).length
}

/** Truncates a string to fit within `maxBytes` of UTF-8 without splitting surrogate pairs. */
export function truncateUtf8ByBytes(value: string, maxBytes: number): string {
    if (maxBytes <= 0 || value.length === 0) return ''
    if (utf8ByteLength(value) <= maxBytes) return value
    let out = ''
    let used = 0
    for (const ch of value) {
        const chBytes = utf8ByteLength(ch)
        if (used + chBytes > maxBytes) break
        out += ch
        used += chBytes
    }
    return out
}

export function inferGalleryMimeType(fileName: string): GalleryMimeType {
    const lower = fileName.toLowerCase()
    if (lower.endsWith('.webp')) return 'image/webp'
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
    return 'image/png'
}

export function splitFilenameStemAndExt(fileName: string): { readonly stem: string; readonly ext: string } {
    const dot = fileName.lastIndexOf('.')
    if (dot <= 0) return { stem: fileName, ext: '' }
    return {
        stem: fileName.slice(0, dot),
        ext: fileName.slice(dot),
    }
}

export function getAllowedImageExtension(fileName: string, fallbackExt = '.png'): string {
    const lower = fileName.toLowerCase()
    if (lower.endsWith('.webp')) return '.webp'
    if (lower.endsWith('.jpeg')) return '.jpeg'
    if (lower.endsWith('.jpg')) return '.jpg'
    if (lower.endsWith('.png')) return '.png'
    return fallbackExt
}

/** Strips trailing " (2)".." (999)" copy counters while keeping 4-digit numbers like "(2024)". */
export function stripDuplicateNumberSuffix(stem: string): string {
    return stem.replace(DUPLICATE_SUFFIX_RE, '').trimEnd()
}

export function sanitizeGalleryDisplayName(rawName: string, fallbackExt = '.png'): string {
    const safeExt = getAllowedImageExtension(`a${fallbackExt}`, '.png')
    const cleaned = rawName
        .trim()
        .replace(INVALID_FILENAME_CHARS_RE, '_')
        .replace(/\.{2,}/g, '.')
        .replace(/^\.+/, '')
        .replace(/\.+$/, '')
    const base = cleaned || `image${safeExt}`
    const lower = base.toLowerCase()
    const hasImageExt = lower.endsWith('.png')
        || lower.endsWith('.webp')
        || lower.endsWith('.jpg')
        || lower.endsWith('.jpeg')
    const withExt = hasImageExt ? base : `${base}${safeExt}`
    if (utf8ByteLength(withExt) <= MAX_GALLERY_FILENAME_BYTES) return withExt
    const { stem, ext } = splitFilenameStemAndExt(withExt)
    const maxStemBytes = Math.max(1, MAX_GALLERY_FILENAME_BYTES - utf8ByteLength(ext))
    const trimmedStem = truncateUtf8ByBytes(stem, maxStemBytes).replace(/\.+$/, '') || 'image'
    return `${trimmedStem}${ext}`
}

export function applyExportFilenamePrefix(fileName: string, prefix: string): string {
    const fallbackExt = getAllowedImageExtension(fileName, '.png')
    const cleanPrefix = prefix
        .trim()
        .replace(INVALID_FILENAME_CHARS_RE, '_')
        .replace(/\.{2,}/g, '.')
        .replace(/^\.+/, '')
    if (!cleanPrefix) return sanitizeGalleryDisplayName(fileName, fallbackExt)
    return sanitizeGalleryDisplayName(`${cleanPrefix}_${fileName}`, fallbackExt)
}

export function sanitizeAlbumSubdir(raw: string | null | undefined): string | null {
    if (!raw) return null
    const segments = raw
        .replace(/\\/g, '/')
        .split('/')
        .map(seg => seg.trim().replace(INVALID_FILENAME_CHARS_RE, '_').replace(/^\.+/, ''))
        .filter(seg => seg.length > 0 && seg !== '.' && seg !== '..')
    if (segments.length === 0) return null
    const joined = segments.join('/')
    if (utf8ByteLength(joined) <= MAX_GALLERY_SUBDIR_BYTES) return joined
    const truncated = truncateUtf8ByBytes(joined, MAX_GALLERY_SUBDIR_BYTES)
        .split('/')
        .map(seg => seg.trim().replace(/^\.+/, ''))
        .filter(seg => seg.length > 0 && seg !== '.' && seg !== '..')
        .join('/')
    return truncated || null
}

/**
 * Computes the unique filename matching Kotlin GalleryExporter.pickUniqueDisplayName
 * for already-sanitized display names.
 */
export function computeUniqueGalleryFilename(
    requestedName: string,
    existingNames: ReadonlySet<string> | readonly string[],
): { readonly savedName: string; readonly wasDuplicate: boolean } {
    const lowerExisting = new Set<string>()
    for (const name of existingNames) {
        lowerExisting.add(name.toLowerCase())
    }
    const cleanRequested = sanitizeGalleryDisplayName(requestedName)
    if (!lowerExisting.has(cleanRequested.toLowerCase())) {
        return { savedName: cleanRequested, wasDuplicate: false }
    }
    const { stem, ext } = splitFilenameStemAndExt(cleanRequested)
    const baseStem = stripDuplicateNumberSuffix(stem)
    for (let counter = 2; counter < 10_000; counter += 1) {
        const suffix = ` (${counter})${ext}`
        const maxStemBytes = Math.max(1, MAX_GALLERY_FILENAME_BYTES - utf8ByteLength(suffix))
        const fittedStem = truncateUtf8ByBytes(baseStem, maxStemBytes).replace(/\.+$/, '') || 'image'
        const candidate = `${fittedStem}${suffix}`
        if (!lowerExisting.has(candidate.toLowerCase())) {
            return { savedName: candidate, wasDuplicate: true }
        }
    }
    throw new Error('Exhausted unique gallery filename slots')
}

export function chunkGalleryExportItems<T>(
    items: readonly T[],
    chunkSize = GALLERY_EXPORT_CHUNK_SIZE,
): readonly (readonly T[])[] {
    const size = Number.isFinite(chunkSize) && chunkSize >= 1
        ? Math.floor(chunkSize)
        : GALLERY_EXPORT_CHUNK_SIZE
    const chunks: T[][] = []
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size))
    }
    return chunks
}

export function summarizeGalleryExportResult(
    totalRequested: number,
    exported: readonly GalleryExportedRecord[],
    failed: readonly GalleryExportFailedRecord[],
    cancelled = false,
): GalleryExportSummary {
    const duplicates = exported.filter(item => item.wasDuplicate)
    return {
        totalRequested,
        exportedCount: exported.length,
        failedCount: failed.length,
        duplicateCount: duplicates.length,
        duplicates,
        failed,
        cancelled,
    }
}

export function describeGalleryExportErrorCode(code: string): string {
    switch (code) {
        case 'E_EXPORT_DISK_FULL':
            return '저장 공간이 부족해요'
        case 'E_EXPORT_PERMISSION':
            return '갤러리 쓰기 권한이 거부됐어요'
        case 'E_EXPORT_INVALID':
            return '파일 경로 또는 이미지 형식이 올바르지 않아요'
        case 'E_EXPORT_IO':
            return '파일 복사 중 입출력 오류가 났어요'
        case 'E_TRANSFER_UNSUPPORTED':
            return 'Android 기기에서만 사진 보관함 내보내기를 지원해요'
        default:
            return '내보내기 중 오류가 났어요'
    }
}
