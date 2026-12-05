/**
 * NAI Image Metadata Parser
 *
 * NovelAI embeds metadata in PNG images via:
 * 1. Standard PNG tEXt chunks (Comment field with JSON)
 * 2. Stealth PNGInfo in alpha channel (for persistence through SNS)
 *
 * This parser extracts metadata from both sources.
 */

import {
    readNaiBlueParams,
    readNaiBlueSidecar,
    type NaiBlueParams,
} from '@/lib/nai-blue-metadata'
import {
    QUALITY_TAGS_BY_SELECTABLE_MODEL,
    UC_PRESETS_BY_SELECTABLE_MODEL,
    UC_PRESETS_V45_FULL,
    UC_PRESETS_V5,
} from '@/lib/nai-preset-text'
import type { MetadataConvertInput } from '@/domain/workbench/metadata-converter'

async function decompressZlib(data: Uint8Array): Promise<Uint8Array> {
    try {
        if (typeof DecompressionStream !== 'undefined') {
            const stream = new DecompressionStream('deflate')
            const writer = stream.writable.getWriter()
            void writer.write(new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)).catch(() => undefined)
            void writer.close().catch(() => undefined)

            const reader = stream.readable.getReader()
            const chunks: Uint8Array[] = []
            while (true) {
                const { done, value } = await reader.read()
                if (done) break
                chunks.push(value)
            }
            const total = chunks.reduce((acc, c) => acc + c.length, 0)
            const out = new Uint8Array(total)
            let off = 0
            for (const c of chunks) {
                out.set(c, off)
                off += c.length
            }
            return out
        }
    } catch {
        // fallback below
    }
    const pako = await import('pako')
    return pako.inflate(data)
}

/**
 * Decompress gzip data using native Web API or fallback
 */
async function decompressGzip(data: Uint8Array): Promise<string> {
    try {
        // Try native DecompressionStream (modern browsers)
        if (typeof DecompressionStream !== 'undefined') {
            const stream = new DecompressionStream('gzip')
            const writer = stream.writable.getWriter()
            void writer.write(new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)).catch(() => undefined)
            void writer.close().catch(() => undefined)

            const reader = stream.readable.getReader()
            const chunks: Uint8Array[] = []

            while (true) {
                const { done, value } = await reader.read()
                if (done) break
                chunks.push(value)
            }

            const totalLength = chunks.reduce((acc, chunk) => acc + chunk.length, 0)
            const result = new Uint8Array(totalLength)
            let offset = 0
            for (const chunk of chunks) {
                result.set(chunk, offset)
                offset += chunk.length
            }

            return new TextDecoder('utf-8').decode(result)
        }
    } catch (e) {
        console.log('Native decompression failed, trying pako fallback:', e)
    }

    // Fallback to pako if available
    try {
        const pako = await import('pako')
        return pako.ungzip(data, { toText: true })
    } catch (e) {
        console.error('Gzip decompression failed:', e)
        throw new Error('Failed to decompress gzip data')
    }
}

export interface NAIMetadata {
    /** NAI Blue contract. `version: 2` selects repository change-set apply. */
    naiBlue?: NaiBlueParams
    metadataVersion?: 1 | 2
    // Basic params
    prompt?: string
    negativePrompt?: string  // "uc" in NAI format

    // Generation settings
    model?: string  // Extracted from "Source" PNG tEXt chunk
    steps?: number
    cfgScale?: number  // "scale" in NAI
    cfgRescale?: number
    seed?: number
    sampler?: string
    scheduler?: string  // "noise_schedule" in NAI

    // SMEA
    smea?: boolean  // "sm" in NAI
    smeaDyn?: boolean  // "sm_dyn" in NAI
    variety?: boolean // Derived from "skip_cfg_above_sigma"
    qualityToggle?: boolean // "qualityToggle" - Add Quality Tags
    ucPreset?: number // "ucPreset" - Undesired Content Preset (0=Heavy, 1=Light, 2=Furry, 3=Human, 4=None)
    transparentBackground?: boolean // NAI Blue v2 V5 generation option

    // Resolution
    width?: number
    height?: number

    // V4 specific
    v4_prompt?: {
        use_coords?: boolean
        use_order?: boolean
        caption?: {
            base_caption?: string
            char_captions?: Array<{
                char_caption: string
                centers: Array<{ x: number, y: number }>
            }>
        }
    }
    v4_negative_prompt?: {
        caption?: {
            base_caption?: string
            char_captions?: Array<{
                char_caption: string
                centers: Array<{ x: number, y: number }>
            }>
        }
    }

    // Reference images (metadata only, not actual images)
    hasVibeTransfer?: boolean
    hasCharacterReference?: boolean

    // i2i settings
    strength?: number
    noise?: number

    // EXIF orientation (1..=8)
    exifOrientation?: number

    // Vibe Transfer details (strength, info_extracted per image)
    vibeTransferInfo?: Array<{
        strength: number
        informationExtracted: number
    }>

    // Pre-encoded vibe data (for reuse without re-encoding)
    encodedVibes?: string[]

    // Character Reference details
    characterReferenceInfo?: Array<{
        strength: number
        informationExtracted: number
    }>

    // Source info
    source?: 'text_chunk' | 'stealth_alpha' | 'stealth_rgb' | 'exif' | 'sidecar'

    // Raw data for debugging
    raw?: Record<string, unknown>

    // Original split prompt sections, including supported external automation metadata.
    promptParts?: {
        base: string
        additional: string
        detail: string
        negative?: string
        inpainting?: string
        workflow?: string
    }
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function parsedJsonString(value: unknown): unknown {
    if (typeof value !== 'string') return value
    try {
        return JSON.parse(value) as unknown
    } catch {
        return value
    }
}

const EXTERNAL_AUTOMATION_LOCAL_FIELDS = ['nais3', 'nais2'] as const
const EXTERNAL_AUTOMATION_PNG_KEYWORDS = new Set(['nais3-params', 'nais2-params'])

function promptPartsFrom(value: unknown): NAIMetadata['promptParts'] | null {
    const source = jsonRecord(value)
    if (source === null) return null
    const keys = ['base', 'additional', 'detail', 'negative', 'inpainting', 'workflow'] as const
    if (!keys.some(key => typeof source[key] === 'string')) return null
    return {
        base: typeof source.base === 'string' ? source.base : '',
        additional: typeof source.additional === 'string' ? source.additional : '',
        detail: typeof source.detail === 'string' ? source.detail : '',
        ...(typeof source.negative === 'string' ? { negative: source.negative } : {}),
        ...(typeof source.inpainting === 'string' ? { inpainting: source.inpainting } : {}),
        ...(typeof source.workflow === 'string' ? { workflow: source.workflow } : {}),
    }
}

function externalAutomationPromptParts(value: Record<string, unknown>): NAIMetadata['promptParts'] | null {
    const direct = promptPartsFrom(value.promptParts)
    if (direct !== null) return direct
    for (const field of EXTERNAL_AUTOMATION_LOCAL_FIELDS) {
        const local = jsonRecord(value[field])
        const parts = promptPartsFrom(local?.promptParts)
        if (parts !== null) return parts
    }
    return null
}

function parseExternalAutomationChunk(value: string): NAIMetadata['promptParts'] | null {
    for (const candidate of [value, (() => {
        try {
            const binary = atob(value)
            return new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0)))
        } catch {
            return ''
        }
    })()]) {
        if (!candidate) continue
        try {
            const parsed = jsonRecord(JSON.parse(candidate) as unknown)
            if (parsed !== null) {
                const parts = externalAutomationPromptParts(parsed)
                if (parts !== null) return parts
            }
        } catch {
            continue
        }
    }
    return null
}

function looksLikeNaiMetadata(value: Record<string, unknown>): boolean {
    return typeof value.prompt === 'string'
        || typeof value.uc === 'string'
        || typeof value.negative_prompt === 'string'
        || jsonRecord(value.v4_prompt) !== null
        || jsonRecord(value.v4_negative_prompt) !== null
}

/**
 * Finds a preserved NovelAI payload without treating unrelated JSON fields as
 * prompts. The bounded traversal covers image-metadata-release sidecars at
 * `source.stealth_payloads[].parsed_json.Comment` and direct NAI request JSON.
 */
function findExternalNaiMetadata(value: unknown): Record<string, unknown> | null {
    const seen = new Set<object>()
    let remaining = 128

    const visit = (candidate: unknown, depth: number): Record<string, unknown> | null => {
        if (depth > 8 || remaining <= 0) return null
        const parsed = parsedJsonString(candidate)
        const source = jsonRecord(parsed)
        if (source === null || seen.has(source)) return null
        seen.add(source)
        remaining -= 1

        const parameters = jsonRecord(source.parameters)
        if (parameters !== null && (typeof source.input === 'string' || looksLikeNaiMetadata(parameters))) {
            const promptParts = externalAutomationPromptParts(source)
            return {
                ...parameters,
                ...(typeof source.input === 'string' ? { prompt: source.input } : {}),
                ...(promptParts === null ? {} : { promptParts }),
            }
        }
        if (looksLikeNaiMetadata(source)) return source

        const comment = visit(source.Comment ?? source.comment, depth + 1)
        if (comment !== null) return comment

        for (const key of ['parsed_json', 'metadata', 'settings', 'payload', 'source', 'container_metadata']) {
            const nested = visit(source[key], depth + 1)
            if (nested !== null) return nested
        }

        const stealthPayloads = source.stealth_payloads
        if (Array.isArray(stealthPayloads)) {
            for (const payload of stealthPayloads) {
                const nested = visit(payload, depth + 1)
                if (nested !== null) return nested
            }
        }
        return null
    }

    return visit(value, 0)
}



async function extractStealthChannel(
    pixels: Uint8ClampedArray | Uint8Array,
    width: number,
    height: number,
    mode: 'alpha' | 'rgb',
    stride = 4,
): Promise<NAIMetadata | null> {
    try {
        const expectedUncomp = mode === 'alpha' ? 'stealth_pnginfo' : 'stealth_rgbinfo'
        const expectedComp = mode === 'alpha' ? 'stealth_pngcomp' : 'stealth_rgbcomp'
        const outBytes: number[] = []
        let curByte = 0
        let bitCount = 0
        let magicChecked = false
        let compressed = false
        let payloadLenBytes = -1

        const pushBit = (bit: number): 'continue' | 'abort' | 'done' => {
            curByte = (curByte << 1) | (bit & 1)
            bitCount += 1
            if (bitCount < 8) return 'continue'
            outBytes.push(curByte)
            curByte = 0
            bitCount = 0

            if (!magicChecked && outBytes.length === 15) {
                const sig = String.fromCharCode(...outBytes)
                if (sig === expectedComp) {
                    magicChecked = true
                    compressed = true
                } else if (sig === expectedUncomp) {
                    magicChecked = true
                    compressed = false
                } else {
                    return 'abort'
                }
            } else if (magicChecked && payloadLenBytes < 0 && outBytes.length === 19) {
                const bitLen = ((outBytes[15] << 24) | (outBytes[16] << 16) | (outBytes[17] << 8) | outBytes[18]) >>> 0
                const byteLen = Math.floor(bitLen / 8)
                if (byteLen <= 0 || byteLen > 2 * 1024 * 1024) return 'abort'
                payloadLenBytes = byteLen
            } else if (payloadLenBytes > 0 && outBytes.length >= 19 + payloadLenBytes) {
                return 'done'
            }
            return 'continue'
        }

        let finished = false
        outer: for (let x = 0; x < width; x++) {
            for (let y = 0; y < height; y++) {
                const base = (y * width + x) * stride
                if (mode === 'alpha') {
                    const state = pushBit(pixels[base + 3] & 1)
                    if (state === 'abort') return null
                    if (state === 'done') { finished = true; break outer }
                } else {
                    for (let c = 0; c < 3; c++) {
                        const state = pushBit(pixels[base + c] & 1)
                        if (state === 'abort') return null
                        if (state === 'done') { finished = true; break outer }
                    }
                }
            }
        }

        if (!finished || payloadLenBytes <= 0) return null
        const payload = new Uint8Array(outBytes.slice(19, 19 + payloadLenBytes))
        const jsonString = compressed
            ? await decompressGzip(payload)
            : new TextDecoder('utf-8').decode(payload)

        const jsonData = JSON.parse(jsonString) as Record<string, unknown>
        const sourceHint = typeof jsonData.Source === 'string' ? jsonData.Source : undefined
        let sourceData: Record<string, unknown> = jsonData
        if (typeof jsonData.Comment === 'string') {
            try {
                sourceData = JSON.parse(jsonData.Comment) as Record<string, unknown>
            } catch { /* ignore */ }
        } else if (jsonRecord(jsonData.Comment) !== null) {
            sourceData = jsonData.Comment as Record<string, unknown>
        }

        const metadata = convertNAIFormat(sourceData)
        if (sourceHint && !metadata.model) metadata.model = sourceHint
        metadata.source = mode === 'alpha' ? 'stealth_alpha' : 'stealth_rgb'
        applyInferredNAIPresets(metadata)
        return metadata
    } catch {
        return null
    }
}

/**
 * Pure-JS PNG scanline decoder (8-bit RGB/RGBA, filters 0-4) used in headless/Node
 * environments where browser Canvas `Image` decoding is unavailable.
 */
async function decodePngPixelsForStealth(
    bytes: Uint8Array,
): Promise<{ pixels: Uint8Array; width: number; height: number; stride: 3 | 4 } | null> {
    if (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null
    let width = 0
    let height = 0
    let bitDepth = 0
    let colorType = 0
    const idatChunks: Uint8Array[] = []
    let pos = 8
    while (pos + 12 <= bytes.length) {
        const len = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0
        const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
        const dataStart = pos + 8
        const dataEnd = dataStart + len
        if (dataEnd + 4 > bytes.length) break
        if (type === 'IHDR' && len >= 13) {
            width = ((bytes[dataStart] << 24) | (bytes[dataStart + 1] << 16) | (bytes[dataStart + 2] << 8) | bytes[dataStart + 3]) >>> 0
            height = ((bytes[dataStart + 4] << 24) | (bytes[dataStart + 5] << 16) | (bytes[dataStart + 6] << 8) | bytes[dataStart + 7]) >>> 0
            bitDepth = bytes[dataStart + 8]
            colorType = bytes[dataStart + 9]
        } else if (type === 'IDAT') {
            idatChunks.push(bytes.subarray(dataStart, dataEnd))
        } else if (type === 'IEND') {
            break
        }
        pos = dataEnd + 4
    }
    if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || width === 0 || height === 0 || idatChunks.length === 0) {
        return null
    }
    const stride: 3 | 4 = colorType === 6 ? 4 : 3
    const totalIdat = idatChunks.reduce((acc, c) => acc + c.length, 0)
    const joined = new Uint8Array(totalIdat)
    let off = 0
    for (const c of idatChunks) {
        joined.set(c, off)
        off += c.length
    }
    let raw: Uint8Array
    try {
        raw = await decompressZlib(joined)
    } catch {
        return null
    }
    const rowBytes = width * stride
    if (raw.length < height * (rowBytes + 1)) return null
    const pixels = new Uint8Array(height * rowBytes)
    const paeth = (a: number, b: number, c: number) => {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
    }
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (rowBytes + 1)]
        const srcRow = y * (rowBytes + 1) + 1
        const dstRow = y * rowBytes
        for (let x = 0; x < rowBytes; x++) {
            const val = raw[srcRow + x]
            const a = x >= stride ? pixels[dstRow + x - stride] : 0
            const b = y > 0 ? pixels[dstRow - rowBytes + x] : 0
            const c = x >= stride && y > 0 ? pixels[dstRow - rowBytes + x - stride] : 0
            let recon = val
            if (filter === 1) recon = (val + a) & 0xff
            else if (filter === 2) recon = (val + b) & 0xff
            else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff
            else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff
            pixels[dstRow + x] = recon
        }
    }
    return { pixels, width, height, stride }
}

/**
 * Extract metadata from alpha channel (stealth_pnginfo/stealth_pngcomp) or RGB channel (stealth_rgbinfo/stealth_rgbcomp).
 */
async function extractStealthMetadata(imageData: ImageData): Promise<NAIMetadata | null> {
    const alphaMeta = await extractStealthChannel(imageData.data, imageData.width, imageData.height, 'alpha', 4)
    if (alphaMeta) return alphaMeta
    return extractStealthChannel(imageData.data, imageData.width, imageData.height, 'rgb', 4)
}

/**
 * Detect image MIME type from bytes
 */
function detectImageType(bytes: Uint8Array): string {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
        return 'image/png'
    }
    // WebP: RIFF....WEBP
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
        return 'image/webp'
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
        return 'image/jpeg'
    }
    // Default to PNG
    return 'image/png'
}

/**
 * Load image and get ImageData using Canvas API
 * Supports PNG, WebP, JPEG
 */
async function getImageData(imageBytes: Uint8Array): Promise<ImageData | null> {
    return new Promise((resolve) => {
        const mimeType = detectImageType(imageBytes)
        const blob = new Blob([new Uint8Array(imageBytes.buffer as ArrayBuffer, imageBytes.byteOffset, imageBytes.byteLength)], { type: mimeType })
        const url = URL.createObjectURL(blob)
        const img = new Image()

        img.onload = () => {
            let canvas: HTMLCanvasElement | null = document.createElement('canvas')
            canvas.width = img.width
            canvas.height = img.height
            const ctx = canvas.getContext('2d')

            if (!ctx) {
                URL.revokeObjectURL(url)
                img.src = '' // Clear image reference
                canvas.width = 0 // Release canvas memory
                canvas.height = 0
                resolve(null)
                return
            }

            ctx.drawImage(img, 0, 0)
            const imageData = ctx.getImageData(0, 0, img.width, img.height)
            
            // CRITICAL: Release resources to prevent OOM
            URL.revokeObjectURL(url)
            img.src = ''
            canvas.width = 0
            canvas.height = 0
            canvas = null
            
            resolve(imageData)
        }

        img.onerror = () => {
            URL.revokeObjectURL(url)
            img.src = ''
            resolve(null)
        }

        img.src = url
    })
}

/**
 * Parse image metadata (PNG tEXt/iTXt/zTXt, WebP EXIF/XMP, JPEG EXIF/COM/XMP, NAIS3, NAIA/ComfyUI, alpha/RGB stealth).
 */
export async function parseNAIMetadata(imageData: ArrayBuffer | Uint8Array): Promise<NAIMetadata | null> {
    try {
        const bytes = imageData instanceof ArrayBuffer ? new Uint8Array(imageData) : imageData
        const imageType = detectImageType(bytes)

        let metadata: NAIMetadata | null = null

        if (imageType === 'image/png') {
            metadata = await extractTextChunkMetadata(bytes)
        } else if (imageType === 'image/webp') {
            metadata = extractWebpExifMetadata(bytes)
        } else if (imageType === 'image/jpeg') {
            metadata = extractJpegMetadata(bytes)
        }

        // If no container metadata found yet, try alpha/RGB stealth (PNG/WebP).
        if (!metadata && imageType !== 'image/jpeg') {
            if (imageType === 'image/png') {
                const decoded = await decodePngPixelsForStealth(bytes)
                if (decoded) {
                    if (decoded.stride === 4) {
                        metadata = await extractStealthChannel(decoded.pixels, decoded.width, decoded.height, 'alpha', 4)
                    }
                    if (!metadata) {
                        metadata = await extractStealthChannel(decoded.pixels, decoded.width, decoded.height, 'rgb', decoded.stride)
                    }
                }
            }
            if (!metadata && typeof document !== 'undefined') {
                const imgData = await getImageData(bytes)
                if (imgData) {
                    metadata = await extractStealthMetadata(imgData)
                }
            }
        }

        return metadata
    } catch (error) {
        console.error('Failed to parse metadata:', error)
        return null
    }
}

interface TiffExifExtracted {
    orientation: number
    texts: string[]
}

function parseTiffExifBytes(rawBytes: Uint8Array): TiffExifExtracted {
    const out: TiffExifExtracted = { orientation: 1, texts: [] }
    let base = rawBytes
    if (base.length >= 6 && String.fromCharCode(...base.subarray(0, 6)) === 'Exif\0\0') {
        base = base.subarray(6)
    }
    if (base.length < 8) return out
    const view = new DataView(base.buffer, base.byteOffset, base.byteLength)
    const le = base[0] === 0x49 && base[1] === 0x49
    const be = base[0] === 0x4d && base[1] === 0x4d
    if (!le && !be) return out
    if (view.getUint16(2, le) !== 42) return out

    const visited = [view.getUint32(4, le)]
    for (let idx = 0; idx < visited.length && visited.length < 8; idx++) {
        const ifd = visited[idx]
        if (ifd + 2 > base.length) continue
        const count = Math.min(256, view.getUint16(ifd, le))
        for (let i = 0; i < count; i++) {
            const off = ifd + 2 + i * 12
            if (off + 12 > base.length) break
            const tag = view.getUint16(off, le)
            const fieldType = view.getUint16(off + 2, le)
            const valCount = view.getUint32(off + 4, le)
            if (tag === 0x0112) {
                const orient = view.getUint16(off + 8, le)
                if (orient >= 1 && orient <= 8) out.orientation = orient
                continue
            }
            if (tag === 0x8769) {
                const sub = view.getUint32(off + 8, le)
                if (!visited.includes(sub)) visited.push(sub)
                continue
            }
            if (tag === 0x010e || tag === 0x010f || tag === 0x0110 || tag === 0x0131 || tag === 0x9286 || tag === 0x9c9c) {
                const unitSize = fieldType === 3 ? 2 : fieldType === 4 ? 4 : 1
                const byteLen = valCount * unitSize
                if (byteLen <= 0 || byteLen > 2 * 1024 * 1024) continue
                const slice = byteLen <= 4
                    ? base.subarray(off + 8, off + 8 + byteLen)
                    : (() => {
                        const ptr = view.getUint32(off + 8, le)
                        return ptr + byteLen <= base.length ? base.subarray(ptr, ptr + byteLen) : null
                    })()
                if (!slice) continue
                let text = ''
                if (tag === 0x9286 && slice.length >= 8) {
                    const prefix = String.fromCharCode(...slice.subarray(0, 6))
                    if (prefix === 'ASCII\0') {
                        text = new TextDecoder('utf-8').decode(slice.subarray(8)).replace(/\0+$/, '')
                    } else if (prefix.startsWith('UNICOD')) {
                        const beStr = new TextDecoder('utf-16be').decode(slice.subarray(8)).replace(/\0+$/, '')
                        text = (beStr.includes('{') || beStr.includes(':'))
                            ? beStr
                            : new TextDecoder('utf-16le').decode(slice.subarray(8)).replace(/\0+$/, '')
                    } else {
                        text = new TextDecoder('utf-8').decode(slice).replace(/\0+$/, '')
                    }
                } else if (tag === 0x9c9c) {
                    text = new TextDecoder('utf-16le').decode(slice).replace(/\0+$/, '')
                } else {
                    text = new TextDecoder('utf-8').decode(slice).replace(/\0+$/, '')
                }
                if (text.trim()) out.texts.push(text)
            }
        }
    }
    return out
}

function parseNaiaOrComfyJson(raw: string): NAIMetadata | null {
    try {
        const parsed = JSON.parse(raw) as unknown
        const rec = jsonRecord(parsed)
        if (!rec) return null
        // NAIA 2.0 `naia_generation_params`
        if (typeof rec.input === 'string' || typeof rec.negative_prompt === 'string' || typeof rec.positive === 'string') {
            const meta = convertNAIFormat({
                ...rec,
                prompt: rec.input ?? rec.prompt ?? rec.positive,
                uc: rec.negative_prompt ?? rec.uc ?? rec.negative,
                scale: rec.cfg_scale ?? rec.scale,
                noise_schedule: rec.scheduler ?? rec.noise_schedule,
            })
            if (typeof rec.model === 'string') meta.model = rec.model
            return meta
        }
        // ComfyUI node graph
        let prompt = ''
        let negativePrompt = ''
        let steps: number | undefined
        let cfgScale: number | undefined
        let seed: number | undefined
        let sampler: string | undefined
        let scheduler: string | undefined
        for (const node of Object.values(rec)) {
            const n = jsonRecord(node)
            if (!n) continue
            const ct = typeof n.class_type === 'string' ? n.class_type : ''
            const inputs = jsonRecord(n.inputs)
            if (!inputs) continue
            if (ct.includes('CLIPTextEncode') && typeof inputs.text === 'string') {
                if (!prompt) prompt = inputs.text
                else if (!negativePrompt) negativePrompt = inputs.text
            } else if (ct.includes('KSampler')) {
                if (seed === undefined && typeof (inputs.seed ?? inputs.noise_seed) === 'number') {
                    seed = Number(inputs.seed ?? inputs.noise_seed)
                }
                if (steps === undefined && typeof inputs.steps === 'number') steps = inputs.steps
                if (cfgScale === undefined && typeof inputs.cfg === 'number') cfgScale = inputs.cfg
                if (!sampler && typeof inputs.sampler_name === 'string') sampler = inputs.sampler_name
                if (!scheduler && typeof inputs.scheduler === 'string') scheduler = inputs.scheduler
            }
        }
        if (prompt || seed !== undefined) {
            return { prompt, negativePrompt, steps, cfgScale, seed, sampler, scheduler, source: 'text_chunk', raw: rec }
        }
    } catch { /* ignore */ }
    return null
}

function parseUnstructuredExifText(text: string): NAIMetadata | null {
    const trimmed = text.trim()
    if (!trimmed) return null
    for (const prefix of ['prompt:', 'workflow_api:', 'workflow:']) {
        if (trimmed.startsWith(prefix)) {
            const comfy = parseNaiaOrComfyJson(trimmed.slice(prefix.length).trim())
            if (comfy) return comfy
        }
    }
    if (trimmed.startsWith('{')) {
        try {
            const outer = JSON.parse(trimmed) as Record<string, unknown>
            if (typeof outer.Comment === 'string') {
                const inner = JSON.parse(outer.Comment) as Record<string, unknown>
                const meta = convertNAIFormat(inner)
                if (typeof outer.Source === 'string') meta.model = outer.Source
                meta.source = 'exif'
                applyInferredNAIPresets(meta)
                return meta
            }
            if (jsonRecord(outer.Comment) !== null) {
                const meta = convertNAIFormat(outer.Comment as Record<string, unknown>)
                if (typeof outer.Source === 'string') meta.model = outer.Source
                meta.source = 'exif'
                applyInferredNAIPresets(meta)
                return meta
            }
            if (looksLikeNaiMetadata(outer)) {
                const meta = convertNAIFormat(outer)
                meta.source = 'exif'
                applyInferredNAIPresets(meta)
                return meta
            }
            const naia = parseNaiaOrComfyJson(trimmed)
            if (naia) {
                naia.source = 'exif'
                return naia
            }
        } catch { /* ignore */ }
    }
    if (trimmed.includes('Steps:')) {
        const a1111 = parseA1111Format(trimmed)
        if (a1111) {
            a1111.source = 'exif'
            return a1111
        }
    }
    return null
}

function extractJpegMetadata(bytes: Uint8Array): NAIMetadata | null {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
    let pos = 2
    let orientation = 1
    let metadata: NAIMetadata | null = null
    while (pos + 4 <= bytes.length) {
        if (bytes[pos] !== 0xff) break
        while (pos < bytes.length && bytes[pos] === 0xff) pos += 1
        if (pos >= bytes.length) break
        const marker = bytes[pos++]
        if (marker === 0xd9 || marker === 0xda) break
        if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue
        if (pos + 2 > bytes.length) break
        const segLen = (bytes[pos] << 8) | bytes[pos + 1]
        if (segLen < 2 || pos + segLen > bytes.length) break
        const payload = bytes.subarray(pos + 2, pos + segLen)
        if (marker === 0xe1) {
            const head6 = String.fromCharCode(...payload.subarray(0, Math.min(6, payload.length)))
            if (head6 === 'Exif\0\0') {
                const ex = parseTiffExifBytes(payload)
                orientation = ex.orientation
                for (const t of ex.texts) {
                    if (!metadata) metadata = parseUnstructuredExifText(t)
                }
            } else {
                const text = new TextDecoder('utf-8').decode(payload)
                if (!metadata) metadata = parseUnstructuredExifText(text)
            }
        } else if (marker === 0xfe && !metadata) {
            const text = new TextDecoder('utf-8').decode(payload)
            metadata = parseUnstructuredExifText(text)
        }
        pos += segLen
    }
    if (metadata) {
        metadata.exifOrientation = orientation
    }
    return metadata
}

/**
 * Extract NAI metadata from a WebP file's EXIF chunk.
 *
 * NAI v4+ stores a single JSON object in the EXIF chunk with the shape:
 *   { "Comment": "<nested JSON string>", "Description": "...", "Software": "NovelAI",
 *     "Source": "NovelAI Diffusion V4.5 XXXXX", "Title": "...", "Generation time": "..." }
 *
 * We locate the outer JSON by brace-balance (rather than parsing full EXIF/TIFF),
 * then feed the inner Comment JSON to convertNAIFormat.
 */
function extractWebpExifMetadata(bytes: Uint8Array): NAIMetadata | null {
    // RIFF header: "RIFF" <size:u32le> "WEBP"
    if (bytes.length < 12) return null
    if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46) return null
    if (bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) return null

    const decoder = new TextDecoder('utf-8')
    let off = 12
    while (off + 8 <= bytes.length) {
        const fourcc = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3])
        const size = bytes[off + 4] | (bytes[off + 5] << 8) | (bytes[off + 6] << 16) | (bytes[off + 7] << 24)
        const dataStart = off + 8
        const dataEnd = dataStart + size
        if (dataEnd > bytes.length) break

        if (fourcc === 'EXIF') {
            const exifSlice = bytes.subarray(dataStart, dataEnd)
            const tiffEx = parseTiffExifBytes(exifSlice)
            for (const t of tiffEx.texts) {
                const parsed = parseUnstructuredExifText(t)
                if (parsed) {
                    parsed.exifOrientation = tiffEx.orientation
                    parsed.source = 'text_chunk'
                    return parsed
                }
            }
            const exifText = decoder.decode(exifSlice)
            // Locate the outer JSON object by finding the first '{' and balancing braces.
            const jsonStart = exifText.indexOf('{"Comment"')
            if (jsonStart >= 0) {
                let depth = 0
                let inString = false
                let escape = false
                let jsonEnd = -1
                for (let i = jsonStart; i < exifText.length; i++) {
                    const ch = exifText[i]
                    if (escape) { escape = false; continue }
                    if (ch === '\\') { escape = true; continue }
                    if (ch === '"') { inString = !inString; continue }
                    if (inString) continue
                    if (ch === '{') depth++
                    else if (ch === '}') {
                        depth--
                        if (depth === 0) { jsonEnd = i + 1; break }
                    }
                }
                if (jsonEnd > jsonStart) {
                    try {
                        const outer = JSON.parse(exifText.slice(jsonStart, jsonEnd))
                        if (typeof outer.Comment === 'string') {
                            const inner = JSON.parse(outer.Comment)
                            const metadata = convertNAIFormat(inner)
                            metadata.source = 'text_chunk'
                            metadata.exifOrientation = tiffEx.orientation
                            if (typeof outer.Source === 'string') metadata.model = outer.Source
                            applyInferredNAIPresets(metadata)
                            return metadata
                        }
                    } catch (e) {
                        console.error('[WebP EXIF] JSON parse failed:', e)
                    }
                }
            }
        }

        // Chunks are padded to even byte boundary.
        off = dataEnd + (size & 1)
    }
    return null
}

function applyNaiBlueOverlay(metadata: NAIMetadata, naiBlue: NaiBlueParams): NAIMetadata {
    metadata.naiBlue = naiBlue
    metadata.metadataVersion = naiBlue.version === 2 ? 2 : 1
    if (typeof naiBlue.qualityToggle === 'boolean') metadata.qualityToggle = naiBlue.qualityToggle
    if (typeof naiBlue.ucPreset === 'number') metadata.ucPreset = naiBlue.ucPreset

    if (naiBlue.promptParts) {
        metadata.promptParts = {
            base: naiBlue.promptParts.base ?? '',
            additional: naiBlue.promptParts.additional ?? '',
            detail: naiBlue.promptParts.detail ?? '',
            negative: naiBlue.promptParts.negative,
            inpainting: naiBlue.promptParts.inpainting,
            workflow: naiBlue.promptParts.workflow,
        }
        metadata.prompt = naiBlue.promptParts.base
        if (naiBlue.promptParts.negative !== undefined) {
            metadata.negativePrompt = naiBlue.promptParts.negative
        }
    }

    if (naiBlue.version === 2) {
        const resolved = naiBlue.resolvedParams
        metadata.model = resolved.model
        metadata.width = resolved.width
        metadata.height = resolved.height
        metadata.steps = resolved.steps
        metadata.cfgScale = resolved.cfgScale
        metadata.cfgRescale = resolved.cfgRescale
        metadata.sampler = resolved.sampler
        metadata.scheduler = resolved.scheduler
        metadata.smea = resolved.smea
        metadata.smeaDyn = resolved.smeaDyn
        metadata.variety = resolved.variety
        metadata.seed = resolved.seed
        if (typeof resolved.qualityToggle === 'boolean') metadata.qualityToggle = resolved.qualityToggle
        if (typeof resolved.ucPreset === 'number') metadata.ucPreset = resolved.ucPreset
        if (typeof resolved.transparentBackground === 'boolean') {
            metadata.transparentBackground = resolved.transparentBackground
        }

        if (naiBlue.characters.length > 0) {
            metadata.v4_prompt = {
                caption: {
                    base_caption: naiBlue.promptParts.base,
                    char_captions: naiBlue.characters.map(character => ({
                        char_caption: character.prompt,
                        centers: character.positions.map(position => ({ ...position })),
                    })),
                },
            }
            metadata.v4_negative_prompt = {
                caption: {
                    base_caption: naiBlue.promptParts.negative ?? '',
                    char_captions: naiBlue.characters.map(character => ({
                        char_caption: character.negative,
                        centers: character.positions.map(position => ({ ...position })),
                    })),
                },
            }
        }
    }
    return metadata
}

function metadataFromNaiBlue(naiBlue: NaiBlueParams): NAIMetadata {
    return applyNaiBlueOverlay({}, naiBlue)
}

export function parseNaiBlueSidecarMetadata(sidecar: Uint8Array | string): NAIMetadata | null {
    const naiBlue = readNaiBlueSidecar(sidecar)
    return naiBlue ? metadataFromNaiBlue(naiBlue) : null
}

/** Normalizes direct NAI JSON and preserved image-release audit sidecars. */
export function parseExternalMetadataJson(json: string): NAIMetadata | null {
    try {
        const source = findExternalNaiMetadata(JSON.parse(json) as unknown)
        return source === null ? null : convertNAIFormat(source)
    } catch {
        return null
    }
}

/**
 * Extract metadata from PNG tEXt chunks
 */
async function extractTextChunkMetadata(bytes: Uint8Array): Promise<NAIMetadata | null> {
    let offset = 8
    let metadata: NAIMetadata | null = null
    let modelSource: string | null = null
    let externalPromptParts: NAIMetadata['promptParts'] | null = null

    while (offset < bytes.length) {
        // Read chunk length (4 bytes, big-endian)
        const length = (bytes[offset] << 24) | (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) | bytes[offset + 3]
        offset += 4

        // Read chunk type (4 bytes)
        const type = String.fromCharCode(bytes[offset], bytes[offset + 1],
            bytes[offset + 2], bytes[offset + 3])
        offset += 4

        if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
            const chunkData = bytes.subarray(offset, offset + length)
            const nullIndex = chunkData.indexOf(0)
            if (nullIndex !== -1) {
                const keyword = new TextDecoder('latin1').decode(chunkData.subarray(0, nullIndex))
                let value: string | null = null

                if (type === 'tEXt') {
                    value = new TextDecoder('utf-8').decode(chunkData.subarray(nullIndex + 1))
                } else if (type === 'zTXt') {
                    if (nullIndex + 2 <= chunkData.length && chunkData[nullIndex + 1] === 0) {
                        try {
                            const inflated = await decompressZlib(chunkData.subarray(nullIndex + 2))
                            value = new TextDecoder('utf-8').decode(inflated)
                        } catch {
                            value = null
                        }
                    }
                } else if (type === 'iTXt') {
                    if (nullIndex + 3 <= chunkData.length) {
                        const compFlag = chunkData[nullIndex + 1]
                        let cursor = nullIndex + 3
                        const n2 = chunkData.indexOf(0, cursor)
                        if (n2 !== -1) {
                            const n3 = chunkData.indexOf(0, n2 + 1)
                            if (n3 !== -1) {
                                const payload = chunkData.subarray(n3 + 1)
                                if (compFlag === 1) {
                                    try {
                                        const inflated = await decompressZlib(payload)
                                        value = new TextDecoder('utf-8').decode(inflated)
                                    } catch {
                                        value = null
                                    }
                                } else {
                                    value = new TextDecoder('utf-8').decode(payload)
                                }
                            }
                        }
                    }
                }

                if (value !== null) {
                    if (keyword === 'Comment' || keyword === 'parameters') {
                        try {
                            const parsed = JSON.parse(value)
                            metadata = convertNAIFormat(parsed)
                            metadata.source = 'text_chunk'
                        } catch {
                            metadata = parseA1111Format(value)
                            if (metadata) metadata.source = 'text_chunk'
                        }
                    } else if (keyword === 'Source') {
                        modelSource = value
                    } else if (EXTERNAL_AUTOMATION_PNG_KEYWORDS.has(keyword)) {
                        externalPromptParts = parseExternalAutomationChunk(value)
                    } else if ((keyword === 'naia_generation_params' || keyword === 'prompt' || keyword === 'workflow_api') && !metadata) {
                        const naia = parseNaiaOrComfyJson(value)
                        if (naia) {
                            naia.source = 'text_chunk'
                            metadata = naia
                        }
                    }
                }
            }
        }

        // Skip chunk data and CRC
        offset += length + 4

        // Stop at IEND
        if (type === 'IEND') break
    }

    // Add model source if found
    if (metadata && modelSource) {
        metadata.model = modelSource
    }

    // NAI Blue metadata is authoritative and may be the only metadata chunk when
    // image metadata stripping is combined with a later re-embed operation.
    const naiBlue = readNaiBlueParams(bytes)
    if (naiBlue) metadata = applyNaiBlueOverlay(metadata ?? {}, naiBlue)
    if (metadata && !metadata.promptParts && externalPromptParts) {
        metadata.promptParts = externalPromptParts
    }

    // Heuristically recover qualityToggle / ucPreset from prompt/uc text only
    // when an embedded NAI Blue chunk did not supply them (images from NAI web,
    // third-party tools, etc.). NAI v4/v4.5 never embeds these flags in the
    // Comment JSON.
    if (metadata) {
        applyInferredNAIPresets(metadata)
    }

    return metadata
}

/**
 * NAI preset text tables (from official docs).
 * NAI embeds these into prompt/uc at generation time but does NOT write
 * qualityToggle/ucPreset into the PNG Comment JSON — they must be heuristically
 * recovered by matching the known texts.
 *
 * Source: https://docs.novelai.net/en/image/qualitytags
 *         https://docs.novelai.net/en/image/undesiredcontent
 */

// Complete comma-delimited signatures that indicate qualityToggle=true.
// NAI may include fuller variants (e.g. V4.5 Full prepends "location, ..."),
// so we match the stable signatures. Multiple entries cover canonical and
// shortened variants seen in real exports.
const QUALITY_TAG_SIGNATURES: Record<string, string[]> = {
    v5: [QUALITY_TAGS_BY_SELECTABLE_MODEL['nai-diffusion-5-full']],
    v45_full: [QUALITY_TAGS_BY_SELECTABLE_MODEL['nai-diffusion-4-5-full']],
    v45_curated: [
        QUALITY_TAGS_BY_SELECTABLE_MODEL['nai-diffusion-4-5-curated'],
        'masterpiece, no text, -0.8::feet::, rating:general',
        'rating:general',
    ],
    v4_full: [
        QUALITY_TAGS_BY_SELECTABLE_MODEL['nai-diffusion-4-full'],
        'best quality, very aesthetic, absurdres',
    ],
    v4_curated: [
        QUALITY_TAGS_BY_SELECTABLE_MODEL['nai-diffusion-4-curated-preview'],
        'rating:general, amazing quality, very aesthetic, absurdres',
    ],
    v3_anime: ['best quality, amazing quality, very aesthetic, absurdres'],
    v3_furry: ['{best quality}, {amazing quality}'],
}

// UC preset texts prepended to uc when ucPreset=N. Index = preset number.
// Payload assembly and metadata import share the official model-scoped tables.
const UC_PRESET_PREFIXES: Readonly<Record<string, Readonly<Record<number, string>>>> = {
    v5: UC_PRESETS_V5,
    v45_full: UC_PRESETS_V45_FULL,
    v45_curated: UC_PRESETS_BY_SELECTABLE_MODEL['nai-diffusion-4-5-curated'],
    v4_full: UC_PRESETS_BY_SELECTABLE_MODEL['nai-diffusion-4-full'],
    v4_curated: UC_PRESETS_BY_SELECTABLE_MODEL['nai-diffusion-4-curated-preview'],
    v3_anime: {
        0: 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract],',
        1: 'lowres, jpeg artifacts, worst quality, watermark, blurry, very displeasing,',
        2: 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract], bad anatomy, bad hands, @_@, mismatched pupils, heart-shaped pupils, glowing eyes,',
    },
}

// Map "Source" tEXt/EXIF field to our preset table key.
function detectModelKey(source: string | null | undefined): string | null {
    if (!source) return null
    const s = source.toLowerCase()
    if (s.includes('v4.5') || s.includes('4-5')) {
        return s.includes('curated') ? 'v45_curated' : 'v45_full'
    }
    if (s.includes('v5') || /\b5\b/.test(s)) return 'v5'
    if (s.includes('v4')) return s.includes('curated') ? 'v4_curated' : 'v4_full'
    if (s.includes('furry') && s.includes('v3')) return 'v3_furry'
    if (s.includes('v3')) return 'v3_anime'
    return null
}

// Returns { qualityToggle, ucPreset } inferred from prompt/uc text.
// Only sets a field when a preset match is found.
interface InferredNAIPresets {
    qualityToggle?: boolean
    ucPreset?: number
    prompt?: string
    negativePrompt?: string
    qualitySignature?: string
    ucPrefix?: string
}

function stripQualityPresetText(input: string, signature: string): string | null {
    let index = input.indexOf(signature)
    while (index >= 0) {
        const before = input.slice(0, index)
        const after = input.slice(index + signature.length)
        const beforeBoundary = before.trim().length === 0 || before.trimEnd().endsWith(',')
        const afterBoundary = after.trim().length === 0 || after.trimStart().startsWith(',')
        if (beforeBoundary && afterBoundary) {
            return stripEmbeddedPresetText(input, index, signature)
        }
        index = input.indexOf(signature, index + 1)
    }
    return null
}

function stripEmbeddedPresetText(input: string, index: number, prefix: string): string {
    const before = input.slice(0, index).replace(/[,\s]+$/, '')
    const after = input.slice(index + prefix.length).replace(/^[,\s]+/, '')
    return [before, after].filter(Boolean).join(', ')
}

function inferNAIPresets(
    prompt: string | undefined,
    uc: string | undefined,
    modelKey: string | null
): InferredNAIPresets {
    const out: InferredNAIPresets = {}

    // Provider-expanded quality text may precede later user text in legacy files.
    // Remove exactly one complete comma-delimited signature and preserve the rest.
    if (prompt) {
        // Prefer model-matched signature; fall back to other known signatures.
        const keys = modelKey
            ? [modelKey, ...Object.keys(QUALITY_TAG_SIGNATURES).filter(k => k !== modelKey)]
            : Object.keys(QUALITY_TAG_SIGNATURES)
        outer: for (const k of keys) {
            for (const sig of QUALITY_TAG_SIGNATURES[k] || []) {
                const strippedPrompt = stripQualityPresetText(prompt, sig)
                if (strippedPrompt !== null) {
                    out.qualityToggle = true
                    out.qualitySignature = sig
                    out.prompt = strippedPrompt
                    break outer
                }
            }
        }
        if (out.qualityToggle === undefined && modelKey && QUALITY_TAG_SIGNATURES[modelKey]) {
            // Explicit false only when we had a model match and no signature hit.
            out.qualityToggle = false
        }
    }

    // UC Preset: look for preset prefix near the start of uc (allow short custom
    // prefix like "nsfw, " before the preset text — NAI web does the same).
    if (uc && modelKey && UC_PRESET_PREFIXES[modelKey]) {
        const table = UC_PRESET_PREFIXES[modelKey]
        // Sort keys by prefix length desc so longer / more-specific presets win
        // (Human Focus is a superset of Heavy on v4.5 Full).
        const orderedPresets = Object.entries(table)
            .filter(([, prefix]) => prefix.length > 0)
            .sort(([, a], [, b]) => b.length - a.length)
        for (const [numStr, prefix] of orderedPresets) {
            const idx = uc.indexOf(prefix)
            if (idx >= 0 && idx <= 50) {
                out.ucPreset = Number(numStr)
                out.ucPrefix = prefix
                out.negativePrompt = stripEmbeddedPresetText(uc, idx, prefix)
                break
            }
        }
    }

    return out
}

/**
 * Depends on the same preset text used by NAI payload assembly and supports
 * external images that omit UI flags. It restores the flags while removing
 * provider-expanded text, so importing and regenerating cannot duplicate tags.
 */
export function inferNAIPresetImport(
    prompt: string | undefined,
    negativePrompt: string | undefined,
    modelSource: string | null | undefined,
): InferredNAIPresets {
    return inferNAIPresets(prompt, negativePrompt, detectModelKey(modelSource))
}

function applyInferredNAIPresets(metadata: NAIMetadata): void {
    const positive = metadata.prompt ?? metadata.v4_prompt?.caption?.base_caption
    const negative = metadata.negativePrompt ?? metadata.v4_negative_prompt?.caption?.base_caption
    const inferred = inferNAIPresetImport(positive, negative, metadata.model)

    if (metadata.qualityToggle === undefined && inferred.qualityToggle !== undefined) {
        metadata.qualityToggle = inferred.qualityToggle
    }
    if (metadata.qualityToggle === true && inferred.prompt !== undefined) {
        metadata.prompt = inferred.prompt
        const caption = metadata.v4_prompt?.caption
        if (caption?.base_caption && inferred.qualitySignature) {
            const strippedCaption = stripQualityPresetText(
                caption.base_caption,
                inferred.qualitySignature,
            )
            if (strippedCaption !== null) {
                metadata.v4_prompt = {
                    ...metadata.v4_prompt,
                    caption: {
                        ...caption,
                        base_caption: strippedCaption,
                    },
                }
            }
        }
    }

    if (metadata.transparentBackground === true) {
        const transparentSignature = 'transparent background'
        const currentPrompt = metadata.prompt ?? metadata.v4_prompt?.caption?.base_caption
        const strippedPrompt = currentPrompt === undefined
            ? null
            : stripQualityPresetText(currentPrompt, transparentSignature)
        if (strippedPrompt !== null) metadata.prompt = strippedPrompt

        const caption = metadata.v4_prompt?.caption
        if (caption?.base_caption) {
            const strippedCaption = stripQualityPresetText(
                caption.base_caption,
                transparentSignature,
            )
            if (strippedCaption !== null) {
                metadata.v4_prompt = {
                    ...metadata.v4_prompt,
                    caption: { ...caption, base_caption: strippedCaption },
                }
            }
        }
    }

    if (metadata.ucPreset === undefined && inferred.ucPreset !== undefined) {
        metadata.ucPreset = inferred.ucPreset
        if (inferred.negativePrompt !== undefined) metadata.negativePrompt = inferred.negativePrompt
        const caption = metadata.v4_negative_prompt?.caption
        if (caption?.base_caption && inferred.ucPrefix) {
            const prefixIndex = caption.base_caption.indexOf(inferred.ucPrefix)
            if (prefixIndex >= 0 && prefixIndex <= 50) {
                metadata.v4_negative_prompt = {
                    ...metadata.v4_negative_prompt,
                    caption: {
                        ...caption,
                        base_caption: stripEmbeddedPresetText(caption.base_caption, prefixIndex, inferred.ucPrefix),
                    },
                }
            }
        }
    }
}

/**
 * Convert NAI's internal format to our format
 */
function convertNAIFormat(data: Record<string, unknown>): NAIMetadata {
    const metadata: NAIMetadata = {
        raw: data
    }

    // Basic prompts
    if (data.prompt) metadata.prompt = String(data.prompt)

    // V4 negative prompt has higher priority than legacy 'uc'
    const v4NegPrompt = data.v4_negative_prompt as NAIMetadata['v4_negative_prompt'] | undefined
    if (v4NegPrompt?.caption?.base_caption) {
        metadata.negativePrompt = String(v4NegPrompt.caption.base_caption)
    } else if (data.uc) {
        metadata.negativePrompt = String(data.uc)
    } else if (data.negative_prompt) {
        metadata.negativePrompt = String(data.negative_prompt)
    } else if (data.undesired_content) {
        metadata.negativePrompt = String(data.undesired_content)
    }

    // Generation params
    if (data.steps) metadata.steps = Number(data.steps)
    if (data.scale) metadata.cfgScale = Number(data.scale)
    if (data.cfg_rescale) metadata.cfgRescale = Number(data.cfg_rescale)
    if (data.seed) metadata.seed = Number(data.seed)
    if (data.sampler) metadata.sampler = String(data.sampler)
    if (data.noise_schedule) metadata.scheduler = String(data.noise_schedule)

    // SMEA
    if (typeof data.sm === 'boolean') metadata.smea = data.sm
    if (typeof data.sm_dyn === 'boolean') metadata.smeaDyn = data.sm_dyn
    if (data.skip_cfg_above_sigma !== undefined && data.skip_cfg_above_sigma !== null) metadata.variety = true

    // NAI UI options — check camelCase, snake_case, and alternative names
    const rawQualityToggle =
        data.qualityToggle ??
        data.quality_toggle ??
        data.add_quality_tags ??
        data.addQualityTags
    if (typeof rawQualityToggle === 'boolean') metadata.qualityToggle = rawQualityToggle

    const rawUcPreset =
        data.ucPreset ??
        data.uc_preset ??
        data.undesired_content_preset ??
        data.undesiredContentPreset
    if (typeof rawUcPreset === 'number') metadata.ucPreset = rawUcPreset

    const rawTransparentBackground =
        data.transparentBackground ??
        data.transparent_background ??
        data.tag_hint_transparent_background ??
        data.straight_alpha
    if (typeof rawTransparentBackground === 'boolean') {
        metadata.transparentBackground = rawTransparentBackground
    }

    // Resolution
    if (data.width) metadata.width = Number(data.width)
    if (data.height) metadata.height = Number(data.height)

    // i2i strength & noise
    if (typeof data.strength === 'number' && Number.isFinite(data.strength)) {
        metadata.strength = data.strength
    }
    if (typeof data.noise === 'number' && Number.isFinite(data.noise)) {
        metadata.noise = data.noise
    }

    // V4 prompts (if available)
    if (data.v4_prompt) {
        metadata.v4_prompt = data.v4_prompt as NAIMetadata['v4_prompt']
    }
    if (data.v4_negative_prompt) {
        metadata.v4_negative_prompt = data.v4_negative_prompt as NAIMetadata['v4_negative_prompt']
    }

    const promptParts = promptPartsFrom(data.promptParts)
    if (promptParts !== null) metadata.promptParts = promptParts

    // Reference images - Vibe Transfer
    if (data.reference_image_multiple && Array.isArray(data.reference_image_multiple) && data.reference_image_multiple.length > 0) {
        metadata.hasVibeTransfer = true
        metadata.encodedVibes = data.reference_image_multiple as string[]
    }
    if (data.reference_strength_multiple && Array.isArray(data.reference_strength_multiple) && data.reference_strength_multiple.length > 0) {
        metadata.hasVibeTransfer = true

        // Build detailed Vibe Transfer info
        const strengths = data.reference_strength_multiple as number[]
        const infoExtracted = (data.reference_information_extracted_multiple as number[]) || []

        metadata.vibeTransferInfo = strengths.map((strength, i) => ({
            strength,
            informationExtracted: infoExtracted[i] ?? 1.0
        }))
    }

    // Character Reference (director tools)
    if (data.director_reference_strengths && Array.isArray(data.director_reference_strengths) && (data.director_reference_strengths as unknown[]).length > 0) {
        metadata.hasCharacterReference = true

        const strengths = data.director_reference_strengths as number[]
        const secondary = (data.director_reference_secondary_strengths as number[]) || []

        metadata.characterReferenceInfo = strengths.map((strength, i) => ({
            strength,
            informationExtracted: secondary[i] ?? 1.0
        }))
    }

    return metadata
}

/**
 * Parse A1111 format (Stable Diffusion WebUI format)
 * Format: prompt\nNegative prompt: neg\nSteps: X, Sampler: Y, ...
 */
function parseA1111Format(text: string): NAIMetadata | null {
    const lines = text.split('\n')
    if (lines.length < 2) return null

    const metadata: NAIMetadata = {}

    let negativeStart = -1
    let paramsStart = -1

    for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('Negative prompt:')) {
            negativeStart = i
        } else if (lines[i].match(/^Steps:/)) {
            paramsStart = i
            break
        }
    }

    if (negativeStart === -1 && paramsStart === -1) return null

    // Extract prompt
    const promptEnd = negativeStart !== -1 ? negativeStart : paramsStart
    if (promptEnd > 0) {
        metadata.prompt = lines.slice(0, promptEnd).join('\n')
    }

    // Extract negative prompt
    if (negativeStart !== -1 && paramsStart !== -1) {
        const negLines = lines.slice(negativeStart, paramsStart)
        negLines[0] = negLines[0].replace('Negative prompt: ', '')
        metadata.negativePrompt = negLines.join('\n')
    }

    // Parse params line
    if (paramsStart !== -1) {
        const paramsLine = lines[paramsStart]
        const params = paramsLine.split(', ')

        for (const param of params) {
            const [key, value] = param.split(': ')
            if (!key || !value) continue

            switch (key.trim()) {
                case 'Steps':
                    metadata.steps = parseInt(value)
                    break
                case 'Sampler':
                    metadata.sampler = value
                    break
                case 'CFG scale':
                    metadata.cfgScale = parseFloat(value)
                    break
                case 'Seed':
                    metadata.seed = parseInt(value)
                    break
                case 'Size':
                    const [w, h] = value.split('x')
                    metadata.width = parseInt(w)
                    metadata.height = parseInt(h)
                    break
            }
        }
    }

    return metadata
}

/**
 * Parse metadata from a File object
 */
export async function parseMetadataFromFile(file: File): Promise<NAIMetadata | null> {
    const buffer = await file.arrayBuffer()
    const lowerName = file.name.toLowerCase()
    if (lowerName.endsWith('.nai-blue.json')
        || lowerName.endsWith('.nais2.json')
        || file.type === 'application/json') {
        const bytes = new Uint8Array(buffer)
        const json = new TextDecoder().decode(bytes)
        return parseExternalMetadataJson(json) ?? parseNaiBlueSidecarMetadata(bytes)
    }
    return parseNAIMetadata(buffer)
}

/**
 * Parse metadata from a base64 string
 */
export async function parseMetadataFromBase64(base64: string): Promise<NAIMetadata | null> {
    // Remove data URL prefix if present
    const base64Data = base64.replace(/^data:image\/\w+;base64,/, '')

    // Convert base64 to ArrayBuffer
    const binaryString = atob(base64Data)
    const bytes = new Uint8Array(binaryString.length)
    for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i)
    }

    return parseNAIMetadata(bytes)
}

/** Maps parsed `NAIMetadata` to the pure domain converter input (including coords, i2i, Vibe, Precise Ref). */
export function toMetadataConvertInput(
    meta: NAIMetadata,
    source?: { readonly filePath?: string; readonly fileName?: string },
): MetadataConvertInput {
    const posChars = meta.v4_prompt?.caption?.char_captions ?? []
    const negChars = meta.v4_negative_prompt?.caption?.char_captions ?? []
    const characters = posChars.map((ch, idx) => ({
        prompt: ch.char_caption,
        negativePrompt: negChars[idx]?.char_caption ?? '',
        centers: ch.centers,
    }))

    return {
        prompt: meta.prompt ?? meta.v4_prompt?.caption?.base_caption,
        negativePrompt: meta.negativePrompt ?? meta.v4_negative_prompt?.caption?.base_caption,
        model: meta.model,
        steps: meta.steps,
        cfgScale: meta.cfgScale,
        cfgRescale: meta.cfgRescale,
        seed: meta.seed,
        sampler: meta.sampler,
        scheduler: meta.scheduler,
        variety: meta.variety,
        qualityToggle: meta.qualityToggle,
        ucPreset: meta.ucPreset,
        transparentBackground: meta.transparentBackground,
        width: meta.width,
        height: meta.height,
        useCoords: meta.v4_prompt?.use_coords === true,
        characters: characters.length > 0 ? characters : undefined,
        strength: meta.strength,
        noise: meta.noise,
        sourceImagePath: source?.filePath,
        sourceImageName: source?.fileName,
        vibeTransferInfo: meta.vibeTransferInfo,
        encodedVibes: meta.encodedVibes,
        characterReferenceInfo: meta.characterReferenceInfo,
        promptParts: meta.promptParts,
    }
}
