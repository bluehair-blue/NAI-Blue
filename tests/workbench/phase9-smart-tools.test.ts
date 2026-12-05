import { describe, expect, it, vi, afterEach } from 'vitest'
import JSZip from 'jszip'
import {
    createDefaultSmartToolOptions,
    SMART_TOOLS_CATALOG,
} from '@/domain/smart-tools/catalog'
import {
    buildExpandedMaskGrid,
    computeCanvasExpansionLayout,
    computeFocusedInpaintCrop,
    computeMaskBoundsPx,
    computeSquareExpansionPreset,
    countMaskedCells,
    createEmptyMaskGrid,
    fitDimensionsToNaiLimit,
    hasCanvasExpansion,
    paintMaskBrushCell,
    paintMaskLine,
    projectMaskToFocusedTarget,
} from '@/domain/smart-tools/inpaint-geometry'
import { runPixelSnapBuffer } from '@/domain/smart-tools/pixel-snap'
import {
    OFFICIAL_EMOTION_STRENGTHS,
    OFFICIAL_EMOTIONS,
} from '@/domain/smart-tools/types'
import { resolveKeymap } from '@/domain/shortcuts/conflicts'
import { allZipEntriesBase64 } from '@/services/nai/client'
import { snapNaiResolution } from '@/services/nai/refs'
import {
    applyMosaicToRgbaBuffer,
    blendFocusedInpaintCropBuffer,
} from '@/services/smart-tools-canvas'
import { estimateSmartToolQuote } from '@/services/smart-tools-quote'
import { labelBgRemovalOutputs, smartTools } from '@/services/smart-tools'
import { smartToolsRuntime } from '@/services/smart-tools-runtime'
import { useAuthStore } from '@/stores/auth-store'
import { useToolsStore } from '@/stores/tools-store'

describe('Phase 9: Smart Tools Domain, Geometry, Pixel Snap, Multi-Output ZIP & Quoting', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.clearAllMocks()
    })

    it('registers all 13 Smart Tools, 24 official emotions, 6-step strength levels, and conflict-free shortcuts', () => {
        expect(SMART_TOOLS_CATALOG).toHaveLength(13)
        expect(SMART_TOOLS_CATALOG.map(t => t.id)).toEqual([
            'inpaint', 'i2i', 'mosaic',
            'upscale', 'enhance',
            'lineart', 'sketch', 'colorize', 'emotion', 'declutter', 'pixel-snap',
            'bg-removal', 'style',
        ])
        // Verify bg-removal is now NovelAI (not remote external HF), and style is external
        expect(SMART_TOOLS_CATALOG.find(t => t.id === 'bg-removal')?.remoteExternal).toBe(false)
        expect(SMART_TOOLS_CATALOG.find(t => t.id === 'bg-removal')?.usesNovelAi).toBe(true)
        expect(SMART_TOOLS_CATALOG.find(t => t.id === 'style')?.remoteExternal).toBe(true)
        expect(SMART_TOOLS_CATALOG.find(t => t.id === 'pixel-snap')?.usesNovelAi).toBe(false)

        expect(OFFICIAL_EMOTIONS).toHaveLength(24)
        expect(OFFICIAL_EMOTIONS).toContain('aroused')
        expect(OFFICIAL_EMOTIONS).toContain('hurt')
        expect(OFFICIAL_EMOTIONS).toContain('playful')
        expect(OFFICIAL_EMOTION_STRENGTHS).toHaveLength(6)
        expect(OFFICIAL_EMOTION_STRENGTHS.map(s => s.defry)).toEqual([0, 1, 2, 3, 4, 5])

        const resolved = resolveKeymap({})
        expect(resolved.upgradeConflicts).toHaveLength(0)
        expect(resolved.bindings['tools.openImage']).toBe('Ctrl+O')
        expect(resolved.bindings['tools.saveImage']).toBe('Ctrl+S')
        expect(resolved.bindings['tools.compareView']).toBe('C')
        expect(resolved.bindings['tools.brushSmaller']).toBe('[')
        expect(resolved.bindings['tools.brushLarger']).toBe(']')
        expect(resolved.bindings['tools.clearMask']).toBe('X')
        expect(resolved.bindings['tools.deleteStep']).toBe('Delete')
    })

    it('extracts all 3 bg-removal ZIP entries in deterministic numeric order and labels Blend first', async () => {
        const zip = new JSZip()
        zip.file('image_2.png', Uint8Array.from([3, 3, 3]))
        zip.file('image_0.png', Uint8Array.from([1, 1, 1]))
        zip.file('image_1.png', Uint8Array.from([2, 2, 2]))
        const buf = await zip.generateAsync({ type: 'arraybuffer' })

        const extracted = await allZipEntriesBase64(buf, 'empty')
        expect(extracted.map(e => e.name)).toEqual(['image_0.png', 'image_1.png', 'image_2.png'])

        const labeled = labelBgRemovalOutputs(extracted)
        expect(labeled.map(l => l.label)).toEqual(['Blend', 'Masked', 'Generated'])
        expect(labeled[0].fileName).toBe('image_2.png')
    })

    it('preserves 3MP resolution up to 1536x2048 without silently shrinking to 1216x1216', () => {
        expect(snapNaiResolution(1536, 2048)).toEqual({ width: 1536, height: 2048 })
        expect(fitDimensionsToNaiLimit(1536, 2048)).toEqual({ width: 1536, height: 2048 })
        const huge = snapNaiResolution(3000, 3000)
        expect(huge.width % 64).toBe(0)
        expect(huge.height % 64).toBe(0)
        expect(huge.width * huge.height).toBeLessThanOrEqual(3_145_728)
    })

    it('computes logical 8px mask grid, Canvas Expansion borders, and Focused Inpainting 8px/64px crops accurately', () => {
        // Logical 8px mask grid painting & bounding box
        const grid = createEmptyMaskGrid(832, 1216)
        expect(grid.cols).toBe(104)
        expect(grid.rows).toBe(152)
        expect(countMaskedCells(grid)).toBe(0)

        paintMaskLine(grid, 20, 30, 30, 40, 32, false)
        expect(countMaskedCells(grid)).toBeGreaterThan(20)
        const bounds = computeMaskBoundsPx(grid)
        expect(bounds).not.toBeNull()
        expect(bounds!.minX % 8).toBe(0)
        expect(bounds!.minY % 8).toBe(0)

        // Focused Inpainting crop: 8px-aligned origin, 64px-aligned target within Opus 1MP budget
        const focused = computeFocusedInpaintCrop(832, 1216, grid)
        expect(focused).not.toBeNull()
        expect(focused!.cropX % 8).toBe(0)
        expect(focused!.cropY % 8).toBe(0)
        expect(focused!.targetWidth % 64).toBe(0)
        expect(focused!.targetHeight % 64).toBe(0)
        expect(focused!.targetWidth * focused!.targetHeight).toBeLessThanOrEqual(1_048_576)

        const projected = projectMaskToFocusedTarget(grid, focused!)
        expect(countMaskedCells(projected)).toBeGreaterThan(0)

        // Canvas Expansion (Outpaint) layout & combined mask
        const sq = computeSquareExpansionPreset(832, 1216)
        expect(sq.left + sq.right).toBe(384)
        expect(sq.top).toBe(0)
        expect(sq.bottom).toBe(0)

        const layout = computeCanvasExpansionLayout(832, 1216, sq)
        expect(layout.hasExpansion).toBe(true)
        expect(layout.sendWidth).toBe(1216)
        expect(layout.sendHeight).toBe(1216)
        expect(layout.offsetX % 8).toBe(0)
        expect(layout.offsetY % 8).toBe(0)

        const expandedMask = buildExpandedMaskGrid(layout, grid)
        // Outer left border cell (0,0) must be masked for outpaint
        expect(expandedMask.cells[0]).toBe(1)
        // Untouched top-left inside source image (offsetX/8 + 1, 1) stays unmasked
        const innerC = Math.floor(layout.offsetX / 8) + 1
        expect(expandedMask.cells[1 * expandedMask.cols + innerC]).toBe(0)
    })

    it('runs Pixel Snap locally with period detection, alpha preservation, custom palette quantization, and nearest upscale', () => {
        // Build a synthetic 32x32 image composed of 4x4 crisp pixel blocks with 8 colors + transparent corner
        const width = 32
        const height = 32
        const data = new Uint8ClampedArray(width * height * 4)
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const bx = Math.floor(x / 4)
                const by = Math.floor(y / 4)
                const off = (y * width + x) * 4
                if (bx === 0 && by === 0) {
                    data[off + 3] = 0
                } else {
                    data[off] = (bx * 31) % 256
                    data[off + 1] = (by * 31) % 256
                    data[off + 2] = ((bx + by) * 19) % 256
                    data[off + 3] = 255
                }
            }
        }

        const snapped = runPixelSnapBuffer(
            { width, height, data },
            { palettize: 'custom', colors: 16, avoidOverRefining: false, upscale: false },
        )
        expect(snapped.detectedCellWidth).toBe(4)
        expect(snapped.gridWidth).toBe(8)
        expect(snapped.gridHeight).toBe(8)
        expect(snapped.image.width).toBe(8)
        // Top-left cell stays transparent
        expect(snapped.image.data[3]).toBe(0)
        expect(snapped.paletteSize).toBeLessThanOrEqual(16)

        const upscaled = runPixelSnapBuffer(
            { width, height, data },
            { palettize: 'off', colors: 64, avoidOverRefining: false, upscale: true },
        )
        expect(upscaled.image.width).toBe(32)
        expect(upscaled.image.height).toBe(32)
        expect(upscaled.image.data[3]).toBe(0)
    })

    it('quotes eligibility and exact Anlas consistently across tools, consent gates, and 3MP limits', () => {
        const opts = createDefaultSmartToolOptions('nai-diffusion-4-5-full')
        const base = {
            options: opts,
            imageWidth: 832,
            imageHeight: 1216,
            hasImage: true,
            hasPaintedMask: false,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            remoteConsentAccepted: false,
            isMockMode: false,
            hasToken: true,
        }

        // bg-removal: 65 Anlas on 832x1216 Opus
        const bgQuote = estimateSmartToolQuote({ ...base, toolId: 'bg-removal' })
        expect(bgQuote.eligible).toBe(true)
        expect(bgQuote.estimatedAnlas).toBe(65)

        // lineart: 0 Anlas on Opus <= 1MP, blocked > 3MP
        const lineartFree = estimateSmartToolQuote({ ...base, toolId: 'lineart' })
        expect(lineartFree.eligible).toBe(true)
        expect(lineartFree.estimatedAnlas).toBe(0)
        const lineartTooBig = estimateSmartToolQuote({ ...base, toolId: 'lineart', imageWidth: 2048, imageHeight: 2048 })
        expect(lineartTooBig.eligible).toBe(false)

        // style: blocked until remote consent accepted
        expect(estimateSmartToolQuote({ ...base, toolId: 'style', remoteConsentAccepted: false }).eligible).toBe(false)
        expect(estimateSmartToolQuote({ ...base, toolId: 'style', remoteConsentAccepted: true }).eligible).toBe(true)

        // pixel-snap: local 0 Anlas even without token
        const psQuote = estimateSmartToolQuote({ ...base, toolId: 'pixel-snap', hasToken: false })
        expect(psQuote.eligible).toBe(true)
        expect(psQuote.estimatedAnlas).toBe(0)

        // inpaint: blocked with empty mask & no expansion; eligible when expansion > 0
        expect(estimateSmartToolQuote({ ...base, toolId: 'inpaint' }).eligible).toBe(false)
        const expandedOpts = {
            ...opts,
            inpaint: { ...opts.inpaint, expand: { top: 0, bottom: 0, left: 128, right: 128 } },
        }
        const expandQuote = estimateSmartToolQuote({ ...base, options: expandedOpts, toolId: 'inpaint' })
        expect(expandQuote.eligible).toBe(true)
        expect(expandQuote.sendWidth).toBe(1088)
        expect(expandQuote.sendHeight).toBe(1216)
        expect(expandQuote.estimatedAnlas).toBeGreaterThan(0)

        // Corrupted non-multiple expand value (e.g. 16) normalizes to 0 and does not bypass mask requirement
        expect(hasCanvasExpansion({ top: 16, bottom: 0, left: 0, right: 0 })).toBe(false)
        const corruptedOpts = {
            ...opts,
            inpaint: { ...opts.inpaint, expand: { top: 16, bottom: 0, left: 0, right: 0 } },
        }
        expect(estimateSmartToolQuote({ ...base, options: corruptedOpts, toolId: 'inpaint' }).eligible).toBe(false)
    })

    it('detects 4px fundamental period on 64x64 pixel art without harmonic doubling to 8px', () => {
        const width = 64
        const height = 64
        const data = new Uint8ClampedArray(width * height * 4)
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const bx = Math.floor(x / 4)
                const by = Math.floor(y / 4)
                const off = (y * width + x) * 4
                const checker = (bx + by) % 2 === 0
                data[off] = checker ? 220 : 40
                data[off + 1] = checker ? 80 : 190
                data[off + 2] = ((bx * 29 + by * 17) % 256)
                data[off + 3] = 255
            }
        }

        const snapped = runPixelSnapBuffer(
            { width, height, data },
            { palettize: 'off', colors: 64, avoidOverRefining: false, upscale: false },
        )
        expect(snapped.detectedCellWidth).toBe(4)
        expect(snapped.detectedCellHeight).toBe(4)
        expect(snapped.gridWidth).toBe(16)
        expect(snapped.gridHeight).toBe(16)
    })

    it('applies 64px mosaic block whenever ANY overlapping logical mask cell is painted (including thin 8px stroke)', () => {
        const width = 128
        const height = 128
        const rgba = new Uint8ClampedArray(width * height * 4)
        // Fill gradient so mosaic averaging noticeably changes corner pixel (0,0)
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const off = (y * width + x) * 4
                rgba[off] = x * 2
                rgba[off + 1] = y * 2
                rgba[off + 2] = 100
                rgba[off + 3] = 255
            }
        }
        const grid = createEmptyMaskGrid(width, height)
        // Paint only top-left single 8px cell (0,0) inside the [0..64)x[0..64) mosaic block
        expect(paintMaskBrushCell(grid, 0, 0, 8, false)).toBe(true)
        expect(countMaskedCells(grid)).toBe(1)

        // Verify 16px brush paints 2x2 (4 cells), never 3x3 (9 cells)
        const brush16Grid = createEmptyMaskGrid(width, height)
        paintMaskBrushCell(brush16Grid, 4, 4, 16, false)
        expect(countMaskedCells(brush16Grid)).toBe(4)

        applyMosaicToRgbaBuffer(rgba, width, height, grid, 64)
        // Pixel (0,0) originally had R=0; after 64x64 mosaic average it must be ~63
        expect(rgba[0]).toBeGreaterThan(40)
        // Unmasked block [64..128)x[64..128) pixel (64,64) must remain untouched (R=128)
        const untouchedOff = (64 * width + 64) * 4
        expect(rgba[untouchedOff]).toBe(128)
    })

    it('keeps Focused Inpainting crop >= 1MP un-shrunk and blends edge-distance feather smoothly without 0.5 boundary jump', () => {
        // Large 1536x2048 image with a large >1MP masked area: focused crop should return null instead of shrinking
        const largeGrid = createEmptyMaskGrid(1536, 2048)
        for (let r = 10; r < 140; r += 1) {
            for (let c = 10; c < 140; c += 1) {
                largeGrid.cells[r * largeGrid.cols + c] = 1
            }
        }
        expect(computeFocusedInpaintCrop(1536, 2048, largeGrid)).toBeNull()

        // Edge-based feathering test: 64x64 crop with a single masked cell at (2,2) -> px [16..24) x [16..24)
        const grid = createEmptyMaskGrid(64, 64)
        grid.cells[2 * grid.cols + 2] = 1
        const crop = {
            cropX: 0,
            cropY: 0,
            cropWidth: 64,
            cropHeight: 64,
            targetWidth: 64,
            targetHeight: 64,
            featherPx: 10,
        }
        const base = new Uint8ClampedArray(64 * 64 * 4)
        const patch = new Uint8ClampedArray(64 * 64 * 4)
        for (let i = 0; i < 64 * 64; i += 1) {
            base[i * 4 + 3] = 255
            patch[i * 4] = 200
            patch[i * 4 + 3] = 255
        }
        blendFocusedInpaintCropBuffer(base, patch, crop, grid)

        // Inside masked cell (20,20): full patch value 200
        expect(base[(20 * 64 + 20) * 4]).toBe(200)
        // Immediately outside right edge at (24,20) (distance 0.5px from edge x=24): alpha ~0.95 -> R ~190 (NOT ~100!)
        expect(base[(20 * 64 + 24) * 4]).toBeGreaterThan(175)
        // Far outside feather at (50,50): untouched base value 0
        expect(base[(50 * 64 + 50) * 4]).toBe(0)
    })

    it('enforces bound Anlas consent, preserves paid outputs even if disk save fails, and keeps mask/lineage intact', async () => {
        smartToolsRuntime.resetForTests()
        useToolsStore.getState().setSelectedToolId('bg-removal')

        // Minimal Image stub so openImageSource & readImageDimensions succeed in Node/Vitest
        class FakeImage {
            naturalWidth = 832
            naturalHeight = 1216
            width = 832
            height = 1216
            onload: (() => void) | null = null
            onerror: (() => void) | null = null
            set src(v: string) {
                if (v) queueMicrotask(() => this.onload?.())
            }
        }
        vi.stubGlobal('Image', FakeImage)

        // Provide active Opus token
        const prevAuth = useAuthStore.getState()
        useAuthStore.setState({
            token: 'pst-test-token',
            slot1Enabled: true,
            tier: 'opus',
            isVerified: true,
            anlas: { fixed: 10000, purchased: 0, total: 10000 },
        })

        try {
            const dummyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
            expect(await smartToolsRuntime.openImageSource(dummyPng, 'sample.png')).toBe(true)

            // Paint a stroke, verify empty stroke does not inflate undo stack, and switching tools keeps mask
            smartToolsRuntime.beginMaskStroke()
            expect(smartToolsRuntime.paintMaskSegment(10, 10, 10, 10, 8, false)).toBe(true)
            expect(smartToolsRuntime.getSnapshot().canUndoMask).toBe(true)
            smartToolsRuntime.beginMaskStroke()
            // Painting the exact same cell again changes 0 cells -> undo stack stays depth 1
            expect(smartToolsRuntime.paintMaskSegment(10, 10, 10, 10, 8, false)).toBe(false)
            expect(smartToolsRuntime.undoMask()).toBe(true)
            expect(smartToolsRuntime.getSnapshot().canUndoMask).toBe(false)

            // Re-paint mask, switch tool -> mask survives tool browsing!
            smartToolsRuntime.beginMaskStroke()
            smartToolsRuntime.paintMaskSegment(10, 10, 12, 12, 16, false)
            const paintedBeforeSwitch = smartToolsRuntime.getSnapshot().maskPaintedCount
            smartToolsRuntime.selectTool('bg-removal')
            expect(smartToolsRuntime.getSnapshot().maskPaintedCount).toBe(paintedBeforeSwitch)

            // Paid tool (bg-removal = 65 Anlas) opens pendingConsent bound to trailId & stepId
            await smartToolsRuntime.requestRun(false)
            const pending = smartToolsRuntime.getSnapshot().pendingConsent
            expect(pending).not.toBeNull()
            expect(pending!.quote.estimatedAnlas).toBe(65)
            expect(pending!.trailId).toBe(smartToolsRuntime.getSnapshot().trailId)
            expect(pending!.stepId).toBe(smartToolsRuntime.getSnapshot().activeStep!.id)

            // Switching tool invalidates stale pendingConsent immediately
            smartToolsRuntime.selectTool('upscale')
            expect(smartToolsRuntime.getSnapshot().pendingConsent).toBeNull()

            // Paid upscale result arrival when native FS is unavailable (throws on disk write):
            // MUST STILL append step to trail with savedPath: null and destructive save-failure notice!
            const notices: Array<{ title: string; variant?: string }> = []
            const unsub = smartToolsRuntime.subscribeNotices(n => notices.push({ title: n.title, variant: n.variant }))
            const upscaleSpy = vi.spyOn(smartTools, 'upscale').mockResolvedValue(dummyPng)

            // Stub minimal canvas for normalizeImageToPng
            vi.stubGlobal('document', {
                createElement: () => ({
                    width: 0,
                    height: 0,
                    getContext: () => ({ drawImage: () => undefined }),
                    toDataURL: () => dummyPng,
                }),
            })

            await smartToolsRuntime.requestRun(false)
            expect(smartToolsRuntime.getSnapshot().pendingConsent?.toolId).toBe('upscale')
            await smartToolsRuntime.confirmPendingConsent()

            expect(upscaleSpy).toHaveBeenCalledOnce()
            const snapAfter = smartToolsRuntime.getSnapshot()
            // Result was NOT discarded despite native FS save throwing!
            expect(snapAfter.trail).toHaveLength(2)
            expect(snapAfter.activeStep?.toolId).toBe('upscale')
            expect(snapAfter.activeStep?.savedPath).toBeNull()
            expect(notices.some(n => n.variant === 'destructive' && n.title.includes('저장 실패'))).toBe(true)

            // Zero-Anlas Opus lineart MUST NOT synthesize fake costConsent.approvedAt
            const directorSpy = vi.spyOn(smartTools, 'directorToolAll').mockResolvedValue([
                { id: 'output-0', label: 'lineart', fileName: 'image_0.png', dataUrl: dummyPng },
            ])
            smartToolsRuntime.selectTool('lineart')
            await smartToolsRuntime.requestRun(false)
            expect(directorSpy).toHaveBeenCalledOnce()
            const passedBilling = directorSpy.mock.calls[0][3]?.billing
            expect(passedBilling?.costConsent).toBeUndefined()
            expect(passedBilling?.requireExplicitConsent).toBe(true)

            // Trail lineage: create step 2 from step 1, then delete step 1 -> step 2's parent becomes step 0 (step 1's parent)
            expect(smartToolsRuntime.getSnapshot().trail).toHaveLength(3)
            expect(smartToolsRuntime.getSnapshot().trail[2].fromIndex).toBe(1)
            smartToolsRuntime.goToStep(1)
            expect(smartToolsRuntime.deleteActiveStep()).toBe(true)
            expect(smartToolsRuntime.getSnapshot().trail).toHaveLength(2)
            expect(smartToolsRuntime.getSnapshot().trail[1].fromIndex).toBe(0)

            unsub()
        } finally {
            useAuthStore.setState({
                token: prevAuth.token,
                slot1Enabled: prevAuth.slot1Enabled,
                tier: prevAuth.tier,
                isVerified: prevAuth.isVerified,
                anlas: prevAuth.anlas,
            })
            smartToolsRuntime.resetForTests()
        }
    })
})
