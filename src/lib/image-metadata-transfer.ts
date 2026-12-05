/**
 * Lossless metadata extraction, stripping, and re-injection for PNG <-> WebP
 * format-converting imports.
 *
 * - Never mutates input buffers.
 * - Writes UTF-8 safe PNG `iTXt` chunks whenever non-Latin-1 text (e.g. Korean
 *   prompts) is present, and standard `tEXt` chunks for Latin-1 safe values.
 * - Constructs valid RIFF WebP containers with full `VP8X` headers (preserving
 *   canvas dimensions and alpha flag while setting the EXIF flag `0x08`) and
 *   even-byte-aligned `EXIF` payloads readable by `parseNAIMetadata` and standard
 *   NovelAI / EXIF metadata readers.
 */

import type { NAIMetadata } from '@/lib/metadata-parser'
import { NAI_BLUE_PNG_KEYWORD } from '@/lib/nai-blue-metadata'

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
const WEBP_METADATA_FOURCCS = new Set(['EXIF', 'XMP '])
const PRESERVED_PNG_TEXT_KEYWORDS = new Set([
    'Title',
    'Description',
    'Software',
    'Source',
    'Comment',
    'Generation time',
    'parameters',
    'prompt',
    'workflow',
    NAI_BLUE_PNG_KEYWORD,
    'nais2-params',
])

const CRC_TABLE = (() => {
    const table = new Uint32Array(256)
    for (let index = 0; index < table.length; index += 1) {
        let value = index
        for (let bit = 0; bit < 8; bit += 1) {
            value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
        }
        table[index] = value >>> 0
    }
    return table
})()

interface PngChunk {
    readonly type: string
    readonly data: Uint8Array
}

interface WebPChunk {
    readonly fourcc: string
    readonly payload: Uint8Array
}

export interface PortableTextEntry {
    readonly keyword: string
    readonly value: string
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
    const total = parts.reduce((sum, part) => sum + part.length, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
        out.set(part, offset)
        offset += part.length
    }
    return out
}

function asciiBytes(value: string): Uint8Array {
    return Uint8Array.from(value, ch => ch.charCodeAt(0) & 0xff)
}

function decodeAscii(bytes: Uint8Array): string {
    return String.fromCharCode(...bytes)
}

function readU32Big(bytes: Uint8Array, offset: number): number {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function u32Big(value: number): Uint8Array {
    return Uint8Array.of(value >>> 24, value >>> 16, value >>> 8, value)
}

function readU32Little(bytes: Uint8Array, offset: number): number {
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

function u32Little(value: number): Uint8Array {
    return Uint8Array.of(value, value >>> 8, value >>> 16, value >>> 24)
}

function crc32(bytes: Uint8Array): number {
    let value = 0xffff_ffff
    for (let i = 0; i < bytes.length; i += 1) {
        value = CRC_TABLE[(value ^ bytes[i]) & 0xff] ^ (value >>> 8)
    }
    return (value ^ 0xffff_ffff) >>> 0
}

export function detectImageContainerFormat(bytes: Uint8Array): 'png' | 'webp' | 'jpeg' | 'unknown' {
    if (bytes.length >= 8 && PNG_SIGNATURE.every((b, idx) => bytes[idx] === b)) return 'png'
    if (
        bytes.length >= 12
        && decodeAscii(bytes.subarray(0, 4)) === 'RIFF'
        && decodeAscii(bytes.subarray(8, 12)) === 'WEBP'
    ) {
        return 'webp'
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'jpeg'
    }
    return 'unknown'
}

/** Extracts pixel width & height directly from PNG, WebP, or JPEG container headers without full decode. */
export function extractImageHeaderDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
    const fmt = detectImageContainerFormat(bytes)
    if (fmt === 'png' && bytes.length >= 24) {
        const width = readU32Big(bytes, 16)
        const height = readU32Big(bytes, 20)
        return width > 0 && height > 0 ? { width, height } : null
    }
    if (fmt === 'webp') {
        try {
            const info = extractWebPCanvasInfo(parseWebPChunks(bytes))
            return info.width > 0 && info.height > 0 ? { width: info.width, height: info.height } : null
        } catch {
            return null
        }
    }
    if (fmt === 'jpeg') {
        let off = 2
        while (off + 9 < bytes.length) {
            if (bytes[off] !== 0xff) break
            const marker = bytes[off + 1]
            off += 2
            if (marker === 0xd9 || marker === 0xda) break
            if (off + 2 > bytes.length) break
            const segLen = (bytes[off] << 8) | bytes[off + 1]
            if (segLen < 2 || off + segLen > bytes.length) break
            // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
            if (
                (marker >= 0xc0 && marker <= 0xc3)
                || (marker >= 0xc5 && marker <= 0xc7)
                || (marker >= 0xc9 && marker <= 0xcb)
                || (marker >= 0xcd && marker <= 0xcf)
            ) {
                const height = (bytes[off + 3] << 8) | bytes[off + 4]
                const width = (bytes[off + 5] << 8) | bytes[off + 6]
                return width > 0 && height > 0 ? { width, height } : null
            }
            off += segLen
        }
    }
    return null
}

/** Extracts preserved key/value entries directly from a WebP EXIF JSON chunk when present. */
export function extractWebPPortableTextEntries(bytes: Uint8Array): PortableTextEntry[] {
    if (detectImageContainerFormat(bytes) !== 'webp') return []
    try {
        const chunks = parseWebPChunks(bytes)
        const exif = chunks.find(c => c.fourcc === 'EXIF')
        if (!exif) return []
        const text = new TextDecoder('utf-8').decode(exif.payload)
        const start = text.indexOf('{')
        const end = text.lastIndexOf('}')
        if (start < 0 || end <= start) return []
        const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
        const out: PortableTextEntry[] = []
        for (const [keyword, val] of Object.entries(parsed)) {
            if (!PRESERVED_PNG_TEXT_KEYWORDS.has(keyword)) continue
            if (typeof val === 'string') out.push({ keyword, value: val })
        }
        return out
    } catch {
        return []
    }
}

function isLatin1Safe(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
        if (value.charCodeAt(i) > 0xff) return false
    }
    return true
}

function parsePngChunks(bytes: Uint8Array): PngChunk[] {
    if (detectImageContainerFormat(bytes) !== 'png') {
        throw new TypeError('Invalid PNG signature')
    }
    const chunks: PngChunk[] = []
    let offset = 8
    while (offset + 12 <= bytes.length) {
        const size = readU32Big(bytes, offset)
        const end = offset + 12 + size
        if (end > bytes.length) break
        const type = decodeAscii(bytes.subarray(offset + 4, offset + 8))
        const data = bytes.slice(offset + 8, offset + 8 + size)
        chunks.push({ type, data })
        offset = end
        if (type === 'IEND') break
    }
    return chunks
}

function packPngChunk(chunk: PngChunk): Uint8Array {
    const typeBytes = asciiBytes(chunk.type)
    const checksum = crc32(concatBytes([typeBytes, chunk.data]))
    return concatBytes([u32Big(chunk.data.length), typeBytes, chunk.data, u32Big(checksum)])
}

function buildPngTextOrItxtChunk(keyword: string, value: string): PngChunk {
    const keyBytes = asciiBytes(keyword)
    if (isLatin1Safe(value)) {
        const valBytes = asciiBytes(value)
        return {
            type: 'tEXt',
            data: concatBytes([keyBytes, Uint8Array.of(0), valBytes]),
        }
    }
    // Uncompressed UTF-8 iTXt: keyword \0 compressionFlag(0) compressionMethod(0) langTag \0 translatedKey \0 text(UTF-8)
    const utf8Bytes = new TextEncoder().encode(value)
    return {
        type: 'iTXt',
        data: concatBytes([keyBytes, Uint8Array.of(0, 0, 0, 0, 0), utf8Bytes]),
    }
}

/** Extracts preserved text metadata entries from a PNG buffer (tEXt and uncompressed iTXt). */
export function extractPngPortableTextEntries(bytes: Uint8Array): PortableTextEntry[] {
    if (detectImageContainerFormat(bytes) !== 'png') return []
    const chunks = parsePngChunks(bytes)
    const entries: PortableTextEntry[] = []

    for (const chunk of chunks) {
        if (chunk.type === 'tEXt') {
            const sep = chunk.data.indexOf(0)
            if (sep <= 0) continue
            const keyword = new TextDecoder('latin1').decode(chunk.data.subarray(0, sep))
            if (!PRESERVED_PNG_TEXT_KEYWORDS.has(keyword)) continue
            const value = new TextDecoder('latin1').decode(chunk.data.subarray(sep + 1))
            entries.push({ keyword, value })
        } else if (chunk.type === 'iTXt') {
            const sep = chunk.data.indexOf(0)
            if (sep <= 0 || sep + 3 > chunk.data.length) continue
            const keyword = new TextDecoder('latin1').decode(chunk.data.subarray(0, sep))
            if (!PRESERVED_PNG_TEXT_KEYWORDS.has(keyword)) continue
            const compressionFlag = chunk.data[sep + 1]
            if (compressionFlag !== 0) continue
            // Skip compressionFlag(1) + compressionMethod(1) + langTag\0 + translatedKeyword\0
            const langEnd = chunk.data.indexOf(0, sep + 3)
            if (langEnd < 0) continue
            const transEnd = chunk.data.indexOf(0, langEnd + 1)
            if (transEnd < 0) continue
            const value = new TextDecoder('utf-8').decode(chunk.data.subarray(transEnd + 1))
            entries.push({ keyword, value })
        }
    }
    return entries
}

/** Synthesizes standard NAI Comment/Description/Source entries from parsed NAIMetadata when raw PNG chunks are absent. */
export function synthesizePortableEntriesFromMetadata(meta: NAIMetadata | null): PortableTextEntry[] {
    if (!meta) return []
    const commentObj: Record<string, unknown> = {}
    if (meta.prompt !== undefined) commentObj.prompt = meta.prompt
    if (meta.negativePrompt !== undefined) commentObj.uc = meta.negativePrompt
    if (meta.steps !== undefined) commentObj.steps = meta.steps
    if (meta.cfgScale !== undefined) commentObj.scale = meta.cfgScale
    if (meta.cfgRescale !== undefined) commentObj.cfg_rescale = meta.cfgRescale
    if (meta.seed !== undefined) commentObj.seed = meta.seed
    if (meta.sampler !== undefined) commentObj.sampler = meta.sampler
    if (meta.scheduler !== undefined) commentObj.noise_schedule = meta.scheduler
    if (meta.smea !== undefined) commentObj.sm = meta.smea
    if (meta.smeaDyn !== undefined) commentObj.sm_dyn = meta.smeaDyn
    if (meta.width !== undefined) commentObj.width = meta.width
    if (meta.height !== undefined) commentObj.height = meta.height
    if (meta.strength !== undefined) commentObj.strength = meta.strength
    if (meta.noise !== undefined) commentObj.noise = meta.noise
    if (meta.v4_prompt) {
        commentObj.v4_prompt = meta.v4_prompt
    }
    if (meta.v4_negative_prompt) {
        commentObj.v4_negative_prompt = meta.v4_negative_prompt
    }

    const entries: PortableTextEntry[] = []
    if (Object.keys(commentObj).length > 0) {
        entries.push({ keyword: 'Software', value: 'NovelAI' })
        if (meta.model) entries.push({ keyword: 'Source', value: meta.model })
        if (meta.prompt) entries.push({ keyword: 'Description', value: meta.prompt })
        entries.push({ keyword: 'Comment', value: JSON.stringify(commentObj) })
    }
    if (meta.naiBlue) {
        const utf8 = new TextEncoder().encode(JSON.stringify(meta.naiBlue))
        let bin = ''
        for (let i = 0; i < utf8.length; i += 1) bin += String.fromCharCode(utf8[i])
        entries.push({ keyword: NAI_BLUE_PNG_KEYWORD, value: btoa(bin) })
    }
    return entries
}

/** Strips PNG textual/EXIF metadata chunks while preserving all image pixels/IHDR/IDAT/IEND. */
export function stripPngMetadataChunks(pngBytes: Uint8Array): Uint8Array {
    const chunks = parsePngChunks(pngBytes).filter(chunk => (
        chunk.type !== 'tEXt'
        && chunk.type !== 'iTXt'
        && chunk.type !== 'zTXt'
        && chunk.type !== 'eXIf'
    ))
    return concatBytes([PNG_SIGNATURE, ...chunks.map(packPngChunk)])
}

/** Injects portable text entries into a PNG buffer before `IEND`, replacing any duplicate keywords. */
export function injectPngPortableMetadata(
    pngBytes: Uint8Array,
    entries: readonly PortableTextEntry[],
): Uint8Array {
    if (entries.length === 0) return pngBytes
    const replaceKeywords = new Set(entries.map(e => e.keyword))
    const chunks = parsePngChunks(pngBytes).filter(chunk => {
        if (chunk.type !== 'tEXt' && chunk.type !== 'iTXt' && chunk.type !== 'zTXt') return true
        const sep = chunk.data.indexOf(0)
        if (sep <= 0) return true
        const key = new TextDecoder('latin1').decode(chunk.data.subarray(0, sep))
        return !replaceKeywords.has(key)
    })
    const iendIdx = chunks.findIndex(c => c.type === 'IEND')
    const built = entries.map(e => buildPngTextOrItxtChunk(e.keyword, e.value))
    if (iendIdx >= 0) {
        chunks.splice(iendIdx, 0, ...built)
    } else {
        chunks.push(...built)
    }
    return concatBytes([PNG_SIGNATURE, ...chunks.map(packPngChunk)])
}

function parseWebPChunks(bytes: Uint8Array): WebPChunk[] {
    if (detectImageContainerFormat(bytes) !== 'webp') {
        throw new TypeError('Invalid WebP RIFF container')
    }
    const chunks: WebPChunk[] = []
    let offset = 12
    while (offset + 8 <= bytes.length) {
        const fourcc = decodeAscii(bytes.subarray(offset, offset + 4))
        const size = readU32Little(bytes, offset + 4)
        const payloadEnd = offset + 8 + size
        const paddedEnd = payloadEnd + (size & 1)
        if (payloadEnd > bytes.length) break
        chunks.push({ fourcc, payload: bytes.slice(offset + 8, payloadEnd) })
        offset = paddedEnd
    }
    return chunks
}

function extractWebPCanvasInfo(chunks: readonly WebPChunk[]): {
    readonly width: number
    readonly height: number
    readonly hasAlpha: boolean
} {
    const vp8x = chunks.find(c => c.fourcc === 'VP8X')
    if (vp8x && vp8x.payload.length >= 10) {
        return {
            width: 1 + vp8x.payload[4] + (vp8x.payload[5] << 8) + (vp8x.payload[6] << 16),
            height: 1 + vp8x.payload[7] + (vp8x.payload[8] << 8) + (vp8x.payload[9] << 16),
            hasAlpha: (vp8x.payload[0] & 0x10) !== 0 || chunks.some(c => c.fourcc === 'ALPH'),
        }
    }
    const vp8 = chunks.find(c => c.fourcc === 'VP8 ')
    if (vp8 && vp8.payload.length >= 10 && vp8.payload[3] === 0x9d && vp8.payload[4] === 0x01 && vp8.payload[5] === 0x2a) {
        return {
            width: (vp8.payload[6] | (vp8.payload[7] << 8)) & 0x3fff,
            height: (vp8.payload[8] | (vp8.payload[9] << 8)) & 0x3fff,
            hasAlpha: chunks.some(c => c.fourcc === 'ALPH'),
        }
    }
    const vp8l = chunks.find(c => c.fourcc === 'VP8L')
    if (vp8l && vp8l.payload.length >= 5 && vp8l.payload[0] === 0x2f) {
        const bits = readU32Little(vp8l.payload, 1)
        return {
            width: (bits & 0x3fff) + 1,
            height: ((bits >>> 14) & 0x3fff) + 1,
            hasAlpha: ((bits >>> 28) & 1) === 1,
        }
    }
    throw new TypeError('WebP container has no decodable VP8/VP8L/VP8X canvas header')
}

function packWebPChunks(chunks: readonly WebPChunk[]): Uint8Array {
    const packed = chunks.map(chunk => concatBytes([
        asciiBytes(chunk.fourcc),
        u32Little(chunk.payload.length),
        chunk.payload,
        ...(chunk.payload.length % 2 === 1 ? [Uint8Array.of(0)] : []),
    ]))
    const body = concatBytes([asciiBytes('WEBP'), ...packed])
    return concatBytes([asciiBytes('RIFF'), u32Little(body.length), body])
}

/** Strips WebP EXIF and XMP metadata chunks cleanly while preserving pixel data. */
export function stripWebPMetadataChunks(webpBytes: Uint8Array): Uint8Array {
    const parsed = parseWebPChunks(webpBytes)
    const kept = parsed.flatMap(chunk => {
        if (WEBP_METADATA_FOURCCS.has(chunk.fourcc)) return []
        if (chunk.fourcc === 'VP8X' && chunk.payload.length === 10) {
            const payload = chunk.payload.slice()
            // Clear EXIF (0x08) and XMP (0x04) bits.
            payload[0] = payload[0] & ~(0x08 | 0x04)
            return [{ fourcc: 'VP8X', payload }]
        }
        return [chunk]
    })
    return packWebPChunks(kept)
}

/**
 * Injects portable metadata entries into a WebP container as an `EXIF` chunk
 * (with valid `VP8X` header creation/update, alpha bit preservation, and EXIF
 * flag `0x08`), matching `extractWebpExifMetadata` in `metadata-parser.ts`.
 */
export function injectWebPPortableMetadata(
    webpBytes: Uint8Array,
    entries: readonly PortableTextEntry[],
): Uint8Array {
    if (entries.length === 0) return webpBytes
    const jsonMap: Record<string, string> = {}
    // Place "Comment" first so the JSON starts with `{"Comment":...}` matching NovelAI's official WebP EXIF format.
    const commentEntry = entries.find(e => e.keyword === 'Comment')
    if (commentEntry) jsonMap.Comment = commentEntry.value
    for (const entry of entries) {
        if (entry.keyword === 'Comment') continue
        jsonMap[entry.keyword] = entry.value
    }
    const exifPayload = new TextEncoder().encode(JSON.stringify(jsonMap))

    const parsed = parseWebPChunks(webpBytes)
    const canvas = extractWebPCanvasInfo(parsed)
    let vp8xSeen = false
    const kept = parsed.flatMap(chunk => {
        if (chunk.fourcc === 'EXIF') return []
        if (chunk.fourcc === 'VP8X' && chunk.payload.length === 10) {
            vp8xSeen = true
            const payload = chunk.payload.slice()
            payload[0] |= 0x08 // EXIF flag
            if (canvas.hasAlpha) payload[0] |= 0x10
            return [{ fourcc: 'VP8X', payload }]
        }
        return [chunk]
    })

    if (!vp8xSeen) {
        const flags = 0x08 | (canvas.hasAlpha ? 0x10 : 0) | (kept.some(c => c.fourcc === 'XMP ') ? 0x04 : 0) | (kept.some(c => c.fourcc === 'ICCP') ? 0x20 : 0)
        const w = canvas.width - 1
        const h = canvas.height - 1
        const vp8xPayload = Uint8Array.of(
            flags, 0, 0, 0,
            w & 0xff, (w >>> 8) & 0xff, (w >>> 16) & 0xff,
            h & 0xff, (h >>> 8) & 0xff, (h >>> 16) & 0xff,
        )
        kept.unshift({ fourcc: 'VP8X', payload: vp8xPayload })
    }

    kept.push({ fourcc: 'EXIF', payload: exifPayload })
    return packWebPChunks(kept)
}
