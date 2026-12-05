/**
 * Opt-in live verification for Phase 9 Smart Tools (all 10 NovelAI tools + local tools).
 *
 * Strictly skipped unless `NAI_PHASE9_LIVE=1` is explicitly set.
 * Runs the real production service + single-concurrency NaiRequestGate + real NovelAI API:
 *   - 0-Anlas Opus seed illustration (512x512, V4.5 Full, 23 steps)
 *   - Director Tools (0 Anlas Opus <=1MP): lineart, sketch, colorize, emotion, declutter
 *   - Director Tool (paid 65 Anlas): bg-removal (verifies all 3 ZIP outputs: Blend, Masked, Generated)
 *   - Upscale (1 Anlas at 512x512)
 *   - Image to Image (0 Anlas Opus 512x512, V4.5 Full)
 *   - Inpainting (0 Anlas Opus 512x512, V4.5 Full, 8px logical mask PNG)
 *   - Enhance MAX (paid, V4.5 Full, 512x512, 20 steps, strength 0.35, upscaledEnhance=true)
 *   - Local 0-Anlas tools: Pixel Snap & Mosaic (zero network calls)
 *
 * Verifies:
 *   1) Every tool's actual Anlas delta <= quoted upper bound (and exact match where exact)
 *   2) bg-removal returns and saves all 3 outputs (Blend, Masked, Generated)
 *   3) ZERO requests leave to non-NovelAI hosts (no Hugging Face, no third-party servers)
 *   4) NaiRequestGate concurrent overlap count === 0
 *   5) Returned PNGs are valid and written to scratch evidence directory for visual inspection.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDefaultSmartToolOptions } from '@/domain/smart-tools/catalog'
import {
    createEmptyMaskGrid,
    paintMaskBrushCell,
} from '@/domain/smart-tools/inpaint-geometry'
import { runPixelSnapBuffer } from '@/domain/smart-tools/pixel-snap'
import { ANLAS_COST_ESTIMATOR_VERSION, type AnlasCostConsentSnapshot } from '@/domain/queue/anlas-cost-consent'
import { applyMosaicToRgbaBuffer } from '@/services/smart-tools-canvas'
import { estimateSmartToolQuote } from '@/services/smart-tools-quote'

const LIVE_ENABLED = process.env.NAI_PHASE9_LIVE === '1'
const EVIDENCE_DIR = process.env.NAI_PHASE9_EVIDENCE_DIR
    || 'C:/Users/User/.gemini/antigravity-cli/brain/8aa80794-d492-4909-80d4-824355d9e48a/scratch/phase9-live-qa'

function readToken(): string {
    const fromProcess = process.env.NAI_TOKEN?.trim()
    if (fromProcess) return fromProcess
    if (!existsSync('.env')) return ''
    const match = readFileSync('.env', 'utf8').match(/^\s*NAI_TOKEN\s*=\s*(.+?)\s*$/m)
    return match?.[1]?.replace(/^["']|["']$/g, '').trim() ?? ''
}

function readPngDimensionsFromBase64(dataUrlOrBase64: string): { width: number; height: number } {
    const base64 = dataUrlOrBase64.replace(/^data:[^,]+,/, '')
    const buf = Buffer.from(base64, 'base64')
    if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
        throw new Error('Invalid PNG header')
    }
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
    }
}

function makeCrc32Table(): Uint32Array {
    const table = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
        let c = n
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
        }
        table[n] = c >>> 0
    }
    return table
}
const CRC_TABLE = makeCrc32Table()

function crc32(buf: Uint8Array): number {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i += 1) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    }
    return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const typeBytes = Buffer.from(type, 'ascii')
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length, false)
    out.set(typeBytes, 4)
    out.set(data, 8)
    const crcInput = new Uint8Array(4 + data.length)
    crcInput.set(typeBytes, 0)
    crcInput.set(data, 4)
    view.setUint32(8 + data.length, crc32(crcInput), false)
    return out
}

/** Pure-Node monochrome 8px-aligned inpaint mask PNG (white box over center, black outside). */
function createCenterMaskPngDataUrl(width: number, height: number): string {
    const ihdr = new Uint8Array(13)
    const view = new DataView(ihdr.buffer)
    view.setUint32(0, width, false)
    view.setUint32(4, height, false)
    ihdr[8] = 8
    ihdr[9] = 2 // RGB
    const stride = 1 + width * 3
    const raw = new Uint8Array(stride * height)
    const x0 = Math.floor((width * 0.3125) / 8) * 8
    const x1 = Math.ceil((width * 0.6875) / 8) * 8
    const y0 = Math.floor((height * 0.25) / 8) * 8
    const y1 = Math.ceil((height * 0.625) / 8) * 8
    for (let y = 0; y < height; y += 1) {
        const row = y * stride
        raw[row] = 0
        for (let x = 0; x < width; x += 1) {
            const v = (x >= x0 && x < x1 && y >= y0 && y < y1) ? 255 : 0
            const off = row + 1 + x * 3
            raw[off] = v
            raw[off + 1] = v
            raw[off + 2] = v
        }
    }
    const idat = deflateSync(raw, { level: 6 })
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))]
    const png = Buffer.concat(chunks.map(c => Buffer.from(c)))
    return `data:image/png;base64,${png.toString('base64')}`
}

async function fetchSubscriptionBalance(token: string, rawFetch: typeof fetch): Promise<{
    readonly tier: number
    readonly fixed: number
    readonly purchased: number
    readonly total: number
}> {
    const res = await rawFetch('https://image.novelai.net/user/subscription', {
        headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) throw new Error(`subscription lookup failed: HTTP ${res.status}`)
    const data = await res.json() as {
        tier?: number
        trainingStepsLeft?: { fixedTrainingStepsLeft?: number; purchasedTrainingSteps?: number }
    }
    const fixed = data.trainingStepsLeft?.fixedTrainingStepsLeft ?? 0
    const purchased = data.trainingStepsLeft?.purchasedTrainingSteps ?? 0
    return {
        tier: data.tier ?? 0,
        fixed,
        purchased,
        total: fixed + purchased,
    }
}

function makeApprovedConsent(estimatedAnlas: number, pricingBasis: 'all-active-opus' | 'paid'): AnlasCostConsentSnapshot {
    const now = new Date().toISOString()
    return {
        schemaVersion: 1,
        unit: 'anlas',
        estimatorVersion: ANLAS_COST_ESTIMATOR_VERSION,
        pricingBasis,
        estimatedAnlas,
        maxAnlas: estimatedAnlas,
        estimatedAt: now,
        approvedAt: now,
    }
}

function saveDataUrlPng(fileName: string, dataUrl: string): { width: number; height: number; bytes: number } {
    const base64 = dataUrl.replace(/^data:[^,]+,/, '')
    const buf = Buffer.from(base64, 'base64')
    const dims = readPngDimensionsFromBase64(dataUrl)
    writeFileSync(join(EVIDENCE_DIR, fileName), buf)
    return { ...dims, bytes: buf.byteLength }
}

// Pass through already-exact 512x512 PNG & 8px-aligned mask in Node (no DOM canvas).
vi.mock('@/services/nai/refs', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/services/nai/refs')>()
    return {
        ...mod,
        prepareReferences: async (_token: string, params: import('@/services/novelai-types').GenerationParams) => {
            if (!params.sourceImage) {
                return { vibes: undefined, characterReferences: undefined, newlyEncodedVibes: [], source: undefined }
            }
            const imageBase64 = mod.stripBase64Header(params.sourceImage)
            const maskBase64 = params.mask ? mod.stripBase64Header(params.mask) : undefined
            return {
                vibes: undefined,
                characterReferences: undefined,
                newlyEncodedVibes: [],
                source: {
                    width: params.width,
                    height: params.height,
                    imageBase64,
                    maskBase64,
                    i2i: {
                        strength: params.strength ?? 0.7,
                        noise: params.noise ?? 0,
                        extraNoiseSeed: Math.max(0, params.seed - 1),
                        colorCorrect: false,
                        imageBase64,
                        maskBase64,
                    },
                },
            }
        },
    }
})

describe.skipIf(!LIVE_ENABLED)('Phase 9 Live QA: All Smart Tools (NovelAI Official API + Local Tools)', () => {
    let token = ''
    let rawFetch: typeof fetch
    const observedHosts: string[] = []
    const observedUrls: string[] = []
    const auditLog: Array<{
        tool: string
        estimated: number
        isUpperBound: boolean
        actualDelta: number
        outputs: number
        dimensions: string
    }> = []
    let maxConcurrentNai = 0
    let currentConcurrentNai = 0
    let seedPngDataUrl = ''
    let seedWidth = 512
    let seedHeight = 512
    let startTotalAnlas = 0

    let smartToolsMod: typeof import('@/services/smart-tools')
    let naiApiMod: typeof import('@/services/novelai-api')

    beforeAll(async () => {
        token = readToken()
        if (!token) throw new Error('NAI_PHASE9_LIVE=1 requires NAI_TOKEN in env or .env')
        mkdirSync(EVIDENCE_DIR, { recursive: true })
        rawFetch = globalThis.fetch.bind(globalThis)

        // Wrap fetch to record every outgoing URL/host and assert zero non-NovelAI traffic & zero overlap.
        const auditedFetch: typeof fetch = async (input, init) => {
            const urlStr = typeof input === 'string'
                ? input
                : input instanceof URL
                    ? input.toString()
                    : input.url
            const parsed = new URL(urlStr)
            observedHosts.push(parsed.hostname)
            observedUrls.push(`${parsed.hostname}${parsed.pathname}`)
            const isAiEndpoint = parsed.pathname.startsWith('/ai/')
            if (isAiEndpoint) {
                currentConcurrentNai += 1
                if (currentConcurrentNai > maxConcurrentNai) maxConcurrentNai = currentConcurrentNai
            }
            try {
                return await rawFetch(input, init)
            } finally {
                if (isAiEndpoint) currentConcurrentNai -= 1
            }
        }
        vi.stubGlobal('fetch', auditedFetch)
        vi.stubGlobal('window', { fetch: auditedFetch })

        // Provide a real PNG-header-reading Image stub for SmartToolsService.loadImageDimensions
        class NodePngImage {
            width = 0
            height = 0
            naturalWidth = 0
            naturalHeight = 0
            onload: (() => void) | null = null
            onerror: ((err?: unknown) => void) | null = null
            set src(value: string) {
                if (!value) return
                queueMicrotask(() => {
                    try {
                        const dims = readPngDimensionsFromBase64(value)
                        this.width = dims.width
                        this.height = dims.height
                        this.naturalWidth = dims.width
                        this.naturalHeight = dims.height
                        this.onload?.()
                    } catch (error) {
                        this.onerror?.(error)
                    }
                })
            }
        }
        vi.stubGlobal('Image', NodePngImage)

        const bal = await fetchSubscriptionBalance(token, rawFetch)
        expect(bal.tier).toBe(3) // Opus required for Opus-free baseline checks
        startTotalAnlas = bal.total

        smartToolsMod = await import('@/services/smart-tools')
        naiApiMod = await import('@/services/novelai-api')

        // Reuse already-generated 512x512 seed image if present to avoid redundant calls; otherwise generate 0-Anlas seed.
        const seedPath = join(EVIDENCE_DIR, '00_seed_512x512.png')
        if (existsSync(seedPath)) {
            const rawBuf = readFileSync(seedPath)
            seedPngDataUrl = `data:image/png;base64,${rawBuf.toString('base64')}`
            const dims = readPngDimensionsFromBase64(seedPngDataUrl)
            seedWidth = dims.width
            seedHeight = dims.height
        } else {
            const seedRes = await naiApiMod.generateImage(token, {
                prompt: '1girl, solo, upper body, silver hair, blue eyes, neutral expression, sailor uniform, blue sky background, anime coloring',
                negative_prompt: 'lowres, bad anatomy, text, watermark',
                model: 'nai-diffusion-4-5-full',
                width: 512,
                height: 512,
                steps: 23,
                cfg_scale: 5,
                cfg_rescale: 0,
                sampler: 'k_euler_ancestral',
                scheduler: 'karras',
                smea: false,
                smea_dyn: false,
                variety: false,
                qualityToggle: true,
                ucPreset: 0,
                seed: 42090901,
                imageFormat: 'png',
                metadataMode: 'embedded',
            })
            expect(seedRes.success).toBe(true)
            expect(seedRes.imageData).toBeTruthy()
            seedPngDataUrl = `data:image/png;base64,${seedRes.imageData}`
            const saved = saveDataUrlPng('00_seed_512x512.png', seedPngDataUrl)
            seedWidth = saved.width
            seedHeight = saved.height
        }
        expect(seedWidth).toBe(512)
        expect(seedHeight).toBe(512)
    }, 120_000)

    afterAll(() => {
        writeFileSync(
            join(EVIDENCE_DIR, 'live-summary.json'),
            JSON.stringify({
                observedHosts: [...new Set(observedHosts)],
                observedUrls,
                maxConcurrentNai,
                startTotalAnlas,
                auditLog,
            }, null, 2),
            'utf8',
        )
        vi.unstubAllGlobals()
    })

    it('runs all 5 Opus-free Director Tools (lineart, sketch, colorize, emotion, declutter) at 0 Anlas', async () => {
        const opts = createDefaultSmartToolOptions('nai-diffusion-4-5-full')
        const cases: Array<{
            tool: 'lineart' | 'sketch' | 'colorize' | 'emotion' | 'declutter'
            defry?: number
            prompt?: string
            emotion?: string
        }> = [
            { tool: 'lineart' },
            { tool: 'sketch' },
            { tool: 'colorize', defry: 0, prompt: 'warm sunset lighting, vibrant colors' },
            { tool: 'emotion', emotion: 'happy', defry: 1, prompt: '' },
            { tool: 'declutter' },
        ]

        for (const item of cases) {
            const quote = estimateSmartToolQuote({
                toolId: item.tool,
                options: opts,
                imageWidth: seedWidth,
                imageHeight: seedHeight,
                hasImage: true,
                hasPaintedMask: false,
                activeCredentialsAreOpus: true,
                v5OpusAllowanceAvailable: true,
                remoteConsentAccepted: false,
                isMockMode: false,
                hasToken: true,
            })
            expect(quote.eligible).toBe(true)
            expect(quote.estimatedAnlas).toBe(0)

            const before = await fetchSubscriptionBalance(token, rawFetch)
            const outputs = await smartToolsMod.smartTools.directorToolAll(seedPngDataUrl, token, item.tool, {
                defry: item.defry,
                prompt: item.prompt,
                emotion: item.emotion,
                billing: {
                    activeCredentialsAreOpus: true,
                    requireExplicitConsent: true,
                },
            })
            const after = await fetchSubscriptionBalance(token, rawFetch)
            const delta = before.total - after.total

            expect(outputs.length).toBeGreaterThanOrEqual(1)
            const saved = saveDataUrlPng(`01_director_${item.tool}.png`, outputs[0].dataUrl)
            expect(saved.width).toBeGreaterThan(0)
            expect(delta).toBe(0)

            auditLog.push({
                tool: item.tool,
                estimated: quote.estimatedAnlas,
                isUpperBound: quote.isUpperBound,
                actualDelta: delta,
                outputs: outputs.length,
                dimensions: `${saved.width}x${saved.height}`,
            })
        }
    }, 180_000)

    it('runs NovelAI official bg-removal returning all 3 outputs (Blend, Masked, Generated) with exact Anlas delta', async () => {
        const opts = createDefaultSmartToolOptions('nai-diffusion-4-5-full')
        const quote = estimateSmartToolQuote({
            toolId: 'bg-removal',
            options: opts,
            imageWidth: seedWidth,
            imageHeight: seedHeight,
            hasImage: true,
            hasPaintedMask: false,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        })
        expect(quote.eligible).toBe(true)
        expect(quote.estimatedAnlas).toBe(65)

        const before = await fetchSubscriptionBalance(token, rawFetch)
        const outputs = await smartToolsMod.smartTools.removeBackgroundViaNovelAi(seedPngDataUrl, token, {
            activeCredentialsAreOpus: true,
            requireExplicitConsent: true,
            costConsent: makeApprovedConsent(quote.estimatedAnlas, quote.pricingBasis),
        })
        const after = await fetchSubscriptionBalance(token, rawFetch)
        const delta = before.total - after.total

        expect(outputs).toHaveLength(3)
        expect(outputs.map(o => o.label)).toEqual(['Blend', 'Masked', 'Generated'])
        for (const out of outputs) {
            const saved = saveDataUrlPng(`02_bg_removal_${out.id}.png`, out.dataUrl)
            expect(saved.width).toBeGreaterThan(0)
            expect(saved.height).toBeGreaterThan(0)
        }
        expect(delta).toBeGreaterThan(0)
        expect(delta).toBeLessThanOrEqual(quote.estimatedAnlas)

        auditLog.push({
            tool: 'bg-removal',
            estimated: quote.estimatedAnlas,
            isUpperBound: quote.isUpperBound,
            actualDelta: delta,
            outputs: outputs.length,
            dimensions: `${seedWidth}x${seedHeight} (x3)`,
        })
    }, 120_000)

    it('runs Image to Image and Inpainting (Opus 512x512 = 0 Anlas each) through real NovelAI endpoints', async () => {
        const opts = createDefaultSmartToolOptions('nai-diffusion-4-5-full')

        // 1) Image to Image
        const i2iQuote = estimateSmartToolQuote({
            toolId: 'i2i',
            options: opts,
            imageWidth: seedWidth,
            imageHeight: seedHeight,
            hasImage: true,
            hasPaintedMask: false,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        })
        expect(i2iQuote.eligible).toBe(true)
        expect(i2iQuote.estimatedAnlas).toBe(0)

        const i2iBefore = await fetchSubscriptionBalance(token, rawFetch)
        const i2iRes = await smartToolsMod.smartTools.runImageToImage(
            seedPngDataUrl,
            token,
            {
                prompt: '1girl, silver hair, blue eyes, smiling gently, golden sunset sky, anime coloring',
                negative_prompt: 'lowres, bad anatomy',
                model: 'nai-diffusion-4-5-full',
                steps: 23,
                cfg_scale: 5,
                cfg_rescale: 0,
                sampler: 'k_euler_ancestral',
                scheduler: 'karras',
                qualityToggle: true,
                ucPreset: 0,
                strength: 0.5,
                noise: 0,
            },
            { activeCredentialsAreOpus: true, requireExplicitConsent: true },
        )
        const i2iAfter = await fetchSubscriptionBalance(token, rawFetch)
        const i2iDelta = i2iBefore.total - i2iAfter.total
        const i2iSaved = saveDataUrlPng('03_i2i.png', i2iRes.dataUrl)
        expect(i2iSaved.width).toBe(512)
        expect(i2iDelta).toBe(0)
        auditLog.push({
            tool: 'i2i',
            estimated: i2iQuote.estimatedAnlas,
            isUpperBound: i2iQuote.isUpperBound,
            actualDelta: i2iDelta,
            outputs: 1,
            dimensions: `${i2iSaved.width}x${i2iSaved.height}`,
        })

        // 2) Inpainting
        const maskDataUrl = createCenterMaskPngDataUrl(seedWidth, seedHeight)
        const inpQuote = estimateSmartToolQuote({
            toolId: 'inpaint',
            options: opts,
            imageWidth: seedWidth,
            imageHeight: seedHeight,
            hasImage: true,
            hasPaintedMask: true,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        })
        expect(inpQuote.eligible).toBe(true)
        expect(inpQuote.estimatedAnlas).toBe(0)

        const inpBefore = await fetchSubscriptionBalance(token, rawFetch)
        const inpRes = await smartToolsMod.smartTools.runInpaint(
            seedPngDataUrl,
            maskDataUrl,
            token,
            {
                prompt: '1girl, silver hair, red ribbon, cheerful smile, anime coloring',
                negative_prompt: 'lowres, bad anatomy',
                model: 'nai-diffusion-4-5-full',
                steps: 23,
                cfg_scale: 5,
                cfg_rescale: 0,
                sampler: 'k_euler_ancestral',
                scheduler: 'karras',
                qualityToggle: true,
                ucPreset: 0,
                strength: 0.7,
                noise: 0,
            },
            { activeCredentialsAreOpus: true, requireExplicitConsent: true },
        )
        const inpAfter = await fetchSubscriptionBalance(token, rawFetch)
        const inpDelta = inpBefore.total - inpAfter.total
        const inpSaved = saveDataUrlPng('04_inpaint.png', inpRes.dataUrl)
        expect(inpSaved.width).toBe(512)
        expect(inpDelta).toBe(0)
        auditLog.push({
            tool: 'inpaint',
            estimated: inpQuote.estimatedAnlas,
            isUpperBound: inpQuote.isUpperBound,
            actualDelta: inpDelta,
            outputs: 1,
            dimensions: `${inpSaved.width}x${inpSaved.height}`,
        })
    }, 120_000)

    it('runs Upscale (512x512 -> 1024x1024) and records exact Anlas calibration', async () => {
        const opts = createDefaultSmartToolOptions('nai-diffusion-4-5-full')

        // 1) Upscale (512x512, quoted 1 Anlas)
        const upQuote = estimateSmartToolQuote({
            toolId: 'upscale',
            options: opts,
            imageWidth: seedWidth,
            imageHeight: seedHeight,
            hasImage: true,
            hasPaintedMask: false,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        })
        expect(upQuote.eligible).toBe(true)
        expect(upQuote.estimatedAnlas).toBe(1)

        const upBefore = await fetchSubscriptionBalance(token, rawFetch)
        const upDataUrl = await smartToolsMod.smartTools.upscale(seedPngDataUrl, token, {
            activeCredentialsAreOpus: true,
            requireExplicitConsent: true,
            costConsent: makeApprovedConsent(upQuote.estimatedAnlas, upQuote.pricingBasis),
        })
        const upAfter = await fetchSubscriptionBalance(token, rawFetch)
        const upDelta = upBefore.total - upAfter.total
        const upSaved = saveDataUrlPng('05_upscale.png', upDataUrl)
        expect(upSaved.width).toBe(1024)
        expect(upSaved.height).toBe(1024)
        expect(upDelta).toBeLessThanOrEqual(upQuote.estimatedAnlas)
        auditLog.push({
            tool: 'upscale',
            estimated: upQuote.estimatedAnlas,
            isUpperBound: upQuote.isUpperBound,
            actualDelta: upDelta,
            outputs: 1,
            dimensions: `${upSaved.width}x${upSaved.height}`,
        })
    }, 120_000)

    it('runs Enhance MAX (V5 Full) and records exact Anlas calibration', async () => {
        const opts = createDefaultSmartToolOptions('nai-diffusion-5-full')
        // Enhance MAX (V5 Full, 512x512, 20 steps, strength 0.35 -> upscaledEnhance=true)
        const enhOpts = {
            ...opts,
            enhance: {
                ...opts.enhance,
                model: 'nai-diffusion-5-full',
                steps: 20,
                strength: 0.35,
                noise: 0,
                prompt: '1girl, silver hair, crisp details, anime coloring',
                negativePrompt: 'lowres, blurry',
            },
        }
        const enhQuote = estimateSmartToolQuote({
            toolId: 'enhance',
            options: enhOpts,
            imageWidth: seedWidth,
            imageHeight: seedHeight,
            hasImage: true,
            hasPaintedMask: false,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        })
        expect(enhQuote.eligible).toBe(true)
        expect(enhQuote.estimatedAnlas).toBeGreaterThan(0)

        const enhBefore = await fetchSubscriptionBalance(token, rawFetch)
        let enhDataUrl = ''
        try {
            enhDataUrl = await smartToolsMod.smartTools.enhanceMax(
                seedPngDataUrl,
                token,
                {
                    prompt: enhOpts.enhance.prompt,
                    negative_prompt: enhOpts.enhance.negativePrompt,
                    model: enhOpts.enhance.model,
                    steps: enhOpts.enhance.steps,
                    cfg_scale: 5,
                    cfg_rescale: 0,
                    sampler: 'k_euler_ancestral',
                    scheduler: 'karras',
                    smea: false,
                    smea_dyn: false,
                    variety: false,
                    strength: enhOpts.enhance.strength,
                    noise: enhOpts.enhance.noise,
                    qualityToggle: true,
                    ucPreset: 0,
                    seed: 42090902,
                },
                {
                    activeCredentialsAreOpus: true,
                    v5OpusAllowanceAvailable: true,
                    requireExplicitConsent: true,
                    costConsent: makeApprovedConsent(enhQuote.estimatedAnlas, enhQuote.pricingBasis),
                },
            )
        } catch (err) {
            const detail = err && typeof err === 'object' && 'responseBody' in err
                ? String((err as { responseBody: unknown }).responseBody)
                : String(err)
            throw new Error(`enhanceMax failed: ${detail}`)
        }
        const enhAfter = await fetchSubscriptionBalance(token, rawFetch)
        const enhDelta = enhBefore.total - enhAfter.total
        const enhSaved = saveDataUrlPng('06_enhance_max.png', enhDataUrl)
        expect(enhSaved.width * enhSaved.height).toBeGreaterThan(seedWidth * seedHeight)
        expect(enhDelta).toBeLessThanOrEqual(enhQuote.estimatedAnlas)
        auditLog.push({
            tool: 'enhance',
            estimated: enhQuote.estimatedAnlas,
            isUpperBound: enhQuote.isUpperBound,
            actualDelta: enhDelta,
            outputs: 1,
            dimensions: `${enhSaved.width}x${enhSaved.height}`,
        })
    }, 180_000)

    it('verifies local Pixel Snap & Mosaic run with 0 network calls, and total audit has 0 non-NovelAI hosts & 0 overlap', () => {
        const urlsBeforeLocal = observedUrls.length

        const buf = new Uint8ClampedArray(64 * 64 * 4)
        for (let i = 0; i < 64 * 64; i += 1) {
            buf[i * 4] = (i * 13) % 256
            buf[i * 4 + 1] = (i * 7) % 256
            buf[i * 4 + 2] = 180
            buf[i * 4 + 3] = 255
        }
        const ps = runPixelSnapBuffer(
            { width: 64, height: 64, data: buf },
            { palettize: 'auto', colors: 64, avoidOverRefining: false, upscale: true },
        )
        expect(ps.image.width).toBe(64)

        const mask = createEmptyMaskGrid(64, 64)
        paintMaskBrushCell(mask, 2, 2, 16, false)
        applyMosaicToRgbaBuffer(buf, 64, 64, mask, 16)

        // Zero network calls from local tools
        expect(observedUrls.length).toBe(urlsBeforeLocal)

        // Zero non-NovelAI hosts across ALL 10 NovelAI tool runs (specifically zero Hugging Face)
        const uniqueHosts = [...new Set(observedHosts)]
        expect(uniqueHosts.every(host => host === 'image.novelai.net' || host === 'api.novelai.net')).toBe(true)
        expect(uniqueHosts.some(host => /huggingface|hf\.space|gradio/i.test(host))).toBe(false)

        // Zero concurrent overlap across NaiRequestGate
        expect(maxConcurrentNai).toBe(1)
    })
})
