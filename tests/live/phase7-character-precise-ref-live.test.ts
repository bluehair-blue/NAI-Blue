/**
 * Opt-in live verification for Phase 7 Character Precise Reference & Test Generation
 * (1x V4.5 Full + 1x V5 Full = 10 Anlas total on Opus).
 *
 * Strictly skipped unless `NAI_PHASE7_LIVE=1` is explicitly set.
 * Runs the real production pipeline:
 *   buildCharacterTestPlan -> estimateCharacterTestCost -> runCharacterTestGeneration
 *   -> generateImage -> NaiRequestGate -> buildGenerateImagePayload -> NovelAI API
 * and verifies:
 *   1) Exact Anlas balance delta matches estimated cost (5 + 5 = 10 Anlas)
 *   2) Reordered character prompt/UC flow arrives intact in PNG metadata
 *   3) V4.5 (`character&style`, strength/fidelity) & V5 (`outfit` -> `costume`, strength 1.5) both succeed
 *   4) Character Test Generation saves PNG bytes to disk + Phase 4 imageIndex while leaving durable queue untouched.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type PromptPresetRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { linkPresetInOwner, moveFlowItemInOwner, type FlowContext } from '@/domain/workbench/prompt-flow'
import { buildPresetLookup } from '@/application/workbench/workbench-commands'
import type { WorkbenchDiskPort, WorkbenchStorageRoots } from '@/application/workbench/workbench-repository'
import { fitV5ReferenceBucket } from '@/services/nai/reference-bucket'
import { parseNAIMetadata } from '@/lib/metadata-parser'
import { putReferenceAsset } from '@/services/workbench/reference-asset-store'
import { useQueueStore } from '@/stores/queue-store'

const LIVE_ENABLED = process.env.NAI_PHASE7_LIVE === '1'
const EVIDENCE_DIR = process.env.NAI_PHASE7_EVIDENCE_DIR
    || 'C:/Users/User/.gemini/antigravity-cli/brain/8aa80794-d492-4909-80d4-824355d9e48a/scratch/phase7-live-qa'

function readToken(): string {
    const fromProcess = process.env.NAI_TOKEN?.trim()
    if (fromProcess) return fromProcess
    if (!existsSync('.env')) return ''
    const match = readFileSync('.env', 'utf8').match(/^\s*NAI_TOKEN\s*=\s*(.+?)\s*$/m)
    return match?.[1]?.replace(/^["']|["']$/g, '').trim() ?? ''
}

// Pure-Node deterministic 1472x1472 PNG generator (matches NovelAI Precise Reference canvas size).
function makeCrc32Table(): Uint32Array {
    const table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
        let c = n
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
        }
        table[n] = c >>> 0
    }
    return table
}
const CRC_TABLE = makeCrc32Table()

function crc32(buf: Uint8Array): number {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) {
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

function createSolidCharacterRefPngBase64(width = 1472, height = 1472): string {
    const ihdr = new Uint8Array(13)
    const ihdrView = new DataView(ihdr.buffer)
    ihdrView.setUint32(0, width, false)
    ihdrView.setUint32(4, height, false)
    ihdr[8] = 8 // bit depth
    ihdr[9] = 2 // RGB
    ihdr[10] = 0
    ihdr[11] = 0
    ihdr[12] = 0

    // Simple recognizable silhouette + blue outfit palette so NovelAI reference encoder has clean visual signal
    const stride = 1 + width * 3
    const raw = new Uint8Array(stride * height)
    const cx = width / 2
    for (let y = 0; y < height; y++) {
        const rowStart = y * stride
        raw[rowStart] = 0 // filter none
        const isHead = (y >= 260 && y <= 620)
        const isBody = (y > 620 && y <= 1340)
        for (let x = 0; x < width; x++) {
            const p = rowStart + 1 + x * 3
            const dx = x - cx
            let r = 232, g = 238, b = 246 // soft bright studio backdrop
            if (isHead && dx * dx + (y - 440) * (y - 440) <= 170 * 170) {
                // Silver hair & face region
                r = y < 400 ? 205 : 246
                g = y < 400 ? 214 : 226
                b = y < 400 ? 228 : 216
            } else if (isBody && Math.abs(dx) <= 220 + (y - 620) * 0.12) {
                // Navy blazer + white collar
                if (y < 760 && Math.abs(dx) < 85) {
                    r = 248; g = 250; b = 255
                } else {
                    r = 38; g = 58; b = 108
                }
            }
            raw[p] = r
            raw[p + 1] = g
            raw[p + 2] = b
        }
    }

    const idat = deflateSync(raw, { level: 6 })
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))]
    const total = chunks.reduce((sum, c) => sum + c.length, 0)
    const png = new Uint8Array(total)
    let offset = 0
    for (const c of chunks) {
        png.set(c, offset)
        offset += c.length
    }
    return Buffer.from(png).toString('base64')
}

async function fetchSubscriptionBalance(token: string): Promise<{
    readonly tier: number
    readonly fixed: number
    readonly purchased: number
    readonly total: number
}> {
    const res = await fetch('https://image.novelai.net/user/subscription', {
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

// Keep all other exports of refs.ts intact; pass through already-exact bucket-sized PNGs in Node (no DOM canvas).
vi.mock('@/services/nai/refs', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/services/nai/refs')>()
    return {
        ...mod,
        prepareReferences: async (_token: string, params: import('@/services/novelai-types').GenerationParams) => {
            const charImages = params.charImages ?? []
            const characterReferences = charImages.map((img, index) => {
                const cacheSecretKey = params.charCacheKeys?.[index] ?? undefined
                return {
                    referenceType: params.charReferenceType?.[index] ?? 'character&style',
                    strength: params.charStrength?.[index] ?? 0.6,
                    fidelity: params.charFidelity?.[index] ?? 0.6,
                    cacheSecretKey,
                    imageBase64: cacheSecretKey ? undefined : mod.stripBase64Header(img),
                }
            })
            return {
                vibes: undefined,
                characterReferences: characterReferences.length > 0 ? characterReferences : undefined,
                newlyEncodedVibes: [],
                source: undefined,
            }
        },
    }
})

describe.skipIf(!LIVE_ENABLED)('Phase 7 Live QA: Character Precise Reference (V4.5 + V5, 10 Anlas total)', () => {
    let token = ''
    let refDataUrl = ''
    let storedAssetId = ''
    let storedV5AssetId = ''
    const savedFiles = new Map<string, Uint8Array>()
    let ctg: typeof import('@/services/workbench/character-test-generation')
    let gateMod: typeof import('@/services/nai/request-gate')

    const makeEvidenceDisk = (): WorkbenchDiskPort => {
        const roots: WorkbenchStorageRoots = {
            outputRoot: join(EVIDENCE_DIR, 'output').replace(/\\/g, '/'),
            presetsRoot: join(EVIDENCE_DIR, 'library/Presets').replace(/\\/g, '/'),
            charactersRoot: join(EVIDENCE_DIR, 'library/Characters').replace(/\\/g, '/'),
            isMobile: false,
            isQaBuild: true,
        }
        const dirs = new Set<string>([roots.outputRoot, roots.presetsRoot, roots.charactersRoot])
        return {
            getStorageRoots: async () => roots,
            exists: async p => dirs.has(p) || existsSync(p),
            mkdir: async p => {
                dirs.add(p)
                mkdirSync(p, { recursive: true })
            },
            renameDir: async () => undefined,
            isEmptyDir: async () => false,
            removeEmptyDir: async () => undefined,
            authorizeDirectory: async () => undefined,
            writeBinaryFile: async (p, bytes) => {
                savedFiles.set(p, bytes)
                writeFileSync(p, bytes)
            },
        }
    }

    beforeAll(async () => {
        token = readToken()
        if (!token) throw new Error('NAI_PHASE7_LIVE=1 requires NAI_TOKEN in env or .env')
        mkdirSync(EVIDENCE_DIR, { recursive: true })
        vi.stubGlobal('window', { fetch: globalThis.fetch.bind(globalThis) })
        ctg = await import('@/services/workbench/character-test-generation')
        gateMod = await import('@/services/nai/request-gate')
        const refBase64 = createSolidCharacterRefPngBase64(1472, 1472)
        refDataUrl = `data:image/png;base64,${refBase64}`
        const stored = await putReferenceAsset(
            { dataUrl: refDataUrl, width: 1472, height: 1472 },
            { persistent: false },
        )
        storedAssetId = stored.assetId
        const v5Fit = fitV5ReferenceBucket(1472, 1472)
        const v5RefBase64 = createSolidCharacterRefPngBase64(v5Fit.width, v5Fit.height)
        const storedV5 = await putReferenceAsset(
            { dataUrl: `data:image/png;base64,${v5RefBase64}`, width: v5Fit.width, height: v5Fit.height },
            { persistent: false },
        )
        storedV5AssetId = storedV5.assetId
        ctg.resetCharacterTestStateForTest()
    })

    afterAll(() => {
        token = ''
        vi.unstubAllGlobals()
    })

    it('V4.5 Full: runs Character Precise Reference test generation and verifies exact 5 Anlas delta', async () => {
        const before = await fetchSubscriptionBalance(token)
        const isOpus = before.tier >= 3
        expect(isOpus, `Expected Opus tier (>=3) for 5 Anlas/ref baseline, got tier=${before.tier}`).toBe(true)

        const preset: PromptPresetRecord = {
            id: 'live-p-watercolor',
            folder: '그림체',
            name: '수채화',
            prompt: 'watercolor (medium), soft light',
            uc: 'harsh shadows',
            createdAt: '2026-12-05T00:00:00.000Z',
            updatedAt: '2026-12-05T00:00:00.000Z',
        }
        const flowCtx: FlowContext = { base: '', uc: '', presetById: buildPresetLookup([preset]) }

        let baseChar: WorkbenchCharacterRecord = {
            id: 'live-char-sora',
            folder: '주연',
            name: '소라',
            prompt: '1girl, silver hair, blue eyes, navy blazer',
            uc: 'red eyes',
            flow: [
                { kind: 'tag', text: '1girl' },
                { kind: 'tag', text: 'silver hair' },
                { kind: 'tag', text: 'blue eyes' },
                { kind: 'tag', text: 'navy blazer' },
            ],
            ucFlow: [{ kind: 'tag', text: 'red eyes' }],
            ucUnpacked: [],
            cover: '',
            precise: true,
            preciseStrength: 0.85,
            refImages: [
                {
                    id: 'live-ref-1',
                    name: 'sora_canvas.png',
                    assetId: storedAssetId,
                    enabled: true,
                    referenceType: 'character&style',
                    strength: 0.85,
                    fidelity: 0.75,
                },
            ],
            createdAt: '2026-12-05T00:00:00.000Z',
            updatedAt: '2026-12-05T00:00:00.000Z',
        }
        baseChar = linkPresetInOwner(baseChar, preset.id, flowCtx).owner
        baseChar = moveFlowItemInOwner(baseChar, 'prompt', 0, 4, flowCtx).owner

        const disk = makeEvidenceDisk()
        let sawGateActive = false
        const unsubGate = gateMod.getNaiRequestGate().subscribe(snap => {
            if (snap.activeRequest) sawGateActive = true
        })

        try {
            const stateV45: WorkbenchStateDocument = {
                ...createDefaultWorkbenchState('2026-12-05T00:00:00.000Z'),
                base: 'simple studio background, portrait',
                uc: 'lowres, bad anatomy',
                shared: createDefaultWorkbenchParts({
                    settings: { model: 'nai-diffusion-4-5-full', steps: 23, guidance: 5, quality: 'standard', ucPreset: 'heavy' },
                    size: { width: 512, height: 768 },
                }),
            }
            const planV45 = await ctg.buildCharacterTestPlan({
                state: stateV45,
                character: baseChar,
                presets: [preset],
                activeCredentialsAreOpus: isOpus,
                v5OpusAllowanceAvailable: true,
                persistentAssets: false,
                seed: 707045,
                imageFormat: 'png',
            })
            expect(planV45.cost.totalAnlas).toBe(5)
            expect(planV45.params.characterPrompts?.[0].prompt).toBe(
                '1girl, silver hair, blue eyes, navy blazer, watercolor (medium), soft light',
            )

            const savedV45 = await ctg.runCharacterTestGeneration({
                mode: 'real',
                token,
                plan: planV45,
                approvedTotalAnlas: planV45.cost.totalAnlas,
                streaming: false,
                disk,
            })
            const afterV45 = await fetchSubscriptionBalance(token)
            const deltaV45 = before.total - afterV45.total
            expect(deltaV45).toBe(5)
            expect(savedV45.folderId).toBe(ctg.CHARACTER_TEST_FOLDER_ID)
            expect(savedV45.primarySceneId).toBe(ctg.characterTestSceneId(baseChar.id))
            expect(sawGateActive).toBe(true)
            expect(useQueueStore.getState().pendingEnqueueOperationIds).toEqual({ main: null, scene: null })

            const v45Bytes = savedFiles.get(savedV45.filePath)!
            expect(v45Bytes).toBeDefined()
            expect([...v45Bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
            const v45Meta = await parseNAIMetadata(v45Bytes)
            expect(v45Meta?.characterPrompts?.[0]?.prompt).toContain('navy blazer, watercolor (medium), soft light')
            writeFileSync(
                join(EVIDENCE_DIR, 'live-v45-report.json'),
                JSON.stringify({ before, afterV45, deltaV45, filePath: savedV45.filePath, bytes: v45Bytes.length, charPrompt: v45Meta?.characterPrompts?.[0]?.prompt }, null, 2),
                'utf8',
            )
        } finally {
            unsubGate()
        }
    }, 120_000)

    it('V5 Full: runs Character Precise Reference (outfit -> costume, strength 1.5) and verifies exact 5 Anlas delta', async () => {
        const before = await fetchSubscriptionBalance(token)
        const isOpus = before.tier >= 3
        expect(isOpus, `Expected Opus tier (>=3) for 5 Anlas/ref baseline, got tier=${before.tier}`).toBe(true)

        const preset: PromptPresetRecord = {
            id: 'live-p-watercolor',
            folder: '그림체',
            name: '수채화',
            prompt: 'watercolor (medium), soft light',
            uc: 'harsh shadows',
            createdAt: '2026-12-05T00:00:00.000Z',
            updatedAt: '2026-12-05T00:00:00.000Z',
        }
        const flowCtx: FlowContext = { base: '', uc: '', presetById: buildPresetLookup([preset]) }

        let v5Char: WorkbenchCharacterRecord = {
            id: 'live-char-sora',
            folder: '주연',
            name: '소라',
            prompt: '1girl, silver hair, blue eyes, navy blazer',
            uc: 'red eyes',
            flow: [
                { kind: 'tag', text: '1girl' },
                { kind: 'tag', text: 'silver hair' },
                { kind: 'tag', text: 'blue eyes' },
                { kind: 'tag', text: 'navy blazer' },
            ],
            ucFlow: [{ kind: 'tag', text: 'red eyes' }],
            ucUnpacked: [],
            cover: '',
            precise: true,
            preciseStrength: 1.5,
            refImages: [
                {
                    id: 'live-ref-v5',
                    name: 'sora_outfit.png',
                    assetId: storedV5AssetId,
                    enabled: true,
                    referenceType: 'outfit',
                    preferSameOutfit: true,
                    strength: 1.5,
                    fidelity: 1,
                },
            ],
            createdAt: '2026-12-05T00:00:00.000Z',
            updatedAt: '2026-12-05T00:00:00.000Z',
        }
        v5Char = linkPresetInOwner(v5Char, preset.id, flowCtx).owner
        v5Char = moveFlowItemInOwner(v5Char, 'prompt', 0, 4, flowCtx).owner

        const disk = makeEvidenceDisk()
        let sawGateActive = false
        const unsubGate = gateMod.getNaiRequestGate().subscribe(snap => {
            if (snap.activeRequest) sawGateActive = true
        })

        try {
            const stateV5: WorkbenchStateDocument = {
                ...createDefaultWorkbenchState('2026-12-05T00:00:00.000Z'),
                base: 'simple studio background, portrait',
                uc: 'lowres, bad anatomy',
                shared: createDefaultWorkbenchParts({
                    settings: { model: 'nai-diffusion-5-full', steps: 23, guidance: 5, quality: 'standard', ucPreset: 'heavy' },
                    size: { width: 512, height: 768 },
                }),
            }
            const planV5 = await ctg.buildCharacterTestPlan({
                state: stateV5,
                character: v5Char,
                presets: [preset],
                activeCredentialsAreOpus: isOpus,
                v5OpusAllowanceAvailable: true,
                persistentAssets: false,
                seed: 707050,
                imageFormat: 'png',
            })
            expect(planV5.cost.totalAnlas).toBe(5)
            expect(planV5.params.charReferenceType).toEqual(['costume'])
            expect(planV5.params.charStrength).toEqual([1.5])
            expect(planV5.params.characterPrompts?.[0].prompt).toBe(
                '1girl, silver hair, blue eyes, navy blazer, watercolor (medium), soft light',
            )

            const savedV5 = await ctg.runCharacterTestGeneration({
                mode: 'real',
                token,
                plan: planV5,
                approvedTotalAnlas: planV5.cost.totalAnlas,
                streaming: false,
                disk,
            })
            const afterV5 = await fetchSubscriptionBalance(token)
            const deltaV5 = before.total - afterV5.total

            expect(deltaV5).toBe(5)
            expect(savedV5.folderId).toBe(ctg.CHARACTER_TEST_FOLDER_ID)
            expect(savedV5.primarySceneId).toBe(ctg.characterTestSceneId(v5Char.id))
            expect(sawGateActive).toBe(true)
            expect(useQueueStore.getState().pendingEnqueueOperationIds).toEqual({ main: null, scene: null })

            const v5Bytes = savedFiles.get(savedV5.filePath)!
            expect(v5Bytes).toBeDefined()
            expect([...v5Bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
            const v5Meta = await parseNAIMetadata(v5Bytes)
            expect(v5Meta).toBeTruthy()
            expect(v5Meta?.characterPrompts?.[0]?.prompt).toContain('navy blazer, watercolor (medium), soft light')

            const indexed = await ctg.loadCharacterTestImages(v5Char.id)
            expect(indexed.length).toBeGreaterThanOrEqual(1)

            const report = {
                before,
                afterV5,
                deltaV5,
                filePath: savedV5.filePath,
                bytes: v5Bytes.length,
                model: planV5.params.model,
                wireRefType: planV5.params.charReferenceType,
                strength: planV5.params.charStrength,
                charPrompt: v5Meta?.characterPrompts?.[0]?.prompt ?? null,
                sawGateActive,
                indexedCount: indexed.length,
            }
            writeFileSync(join(EVIDENCE_DIR, 'live-v5-report.json'), JSON.stringify(report, null, 2), 'utf8')
            console.log('[Phase7 Live V5 Report]', JSON.stringify(report))
        } finally {
            unsubGate()
        }
    }, 120_000)
})
