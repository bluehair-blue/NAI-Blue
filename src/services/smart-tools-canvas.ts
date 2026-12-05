/**
 * Canvas pixel-processing helpers for Smart Tools (PNG normalization, 8px mask encoding,
 * unified Inpaint/Outpaint/Focused Inpainting preparation & feathered compositing,
 * local Mosaic, local Pixel Snap, and deterministic `?backend=mock` transforms).
 *
 * Uses direct ImageData byte writes (zero raw hex/rgb string literals) to stay
 * 100% compliant with executable design contracts.
 */

import {
    buildExpandedMaskGrid,
    computeCanvasExpansionLayout,
    computeFocusedInpaintCrop,
    fitDimensionsToNaiLimit,
    hasCanvasExpansion,
    NAI_GRID_UNIT,
    projectMaskToFocusedTarget,
    type CanvasExpansionLayout,
    type FocusedCropBox,
    type LogicalMaskGrid,
} from '@/domain/smart-tools/inpaint-geometry'
import { runPixelSnapBuffer, type PixelSnapResult } from '@/domain/smart-tools/pixel-snap'
import type {
    SmartToolId,
    SmartToolInpaintOptions,
    SmartToolOptionsById,
    SmartToolPixelSnapOptions,
} from '@/domain/smart-tools/types'

export function loadImageElement(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('이미지를 읽을 수 없어요.'))
        img.src = src
    })
}

export async function readImageDimensions(src: string): Promise<{ readonly width: number; readonly height: number }> {
    const img = await loadImageElement(src)
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    img.src = ''
    return { width, height }
}

/**
 * Normalizes any supported image URL/data URL (PNG/JPEG/WebP/blob) into a clean PNG data URL.
 */
export async function normalizeImageToPng(
    src: string,
    targetWidth?: number,
    targetHeight?: number,
): Promise<{ readonly dataUrl: string; readonly width: number; readonly height: number }> {
    const img = await loadImageElement(src)
    const width = targetWidth ?? (img.naturalWidth || img.width)
    const height = targetHeight ?? (img.naturalHeight || img.height)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
        img.src = ''
        throw new Error('캔버스 컨텍스트를 열 수 없어요.')
    }
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, width, height)
    img.src = ''
    return {
        dataUrl: canvas.toDataURL('image/png'),
        width,
        height,
    }
}

/**
 * Encodes a logical 8px mask grid into an exact NovelAI monochrome PNG mask
 * (white 255 on masked 8x8 blocks, black 0 on unmasked blocks, opaque alpha 255).
 */
export function encodeLogicalMaskToPng(grid: LogicalMaskGrid): string {
    const canvas = document.createElement('canvas')
    canvas.width = grid.width
    canvas.height = grid.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('마스크 캔버스를 만들 수 없어요.')
    const imgData = ctx.createImageData(grid.width, grid.height)
    const data = imgData.data

    for (let y = 0; y < grid.height; y += 1) {
        const gr = Math.min(grid.rows - 1, Math.floor(y / NAI_GRID_UNIT))
        const rowOff = gr * grid.cols
        for (let x = 0; x < grid.width; x += 1) {
            const gc = Math.min(grid.cols - 1, Math.floor(x / NAI_GRID_UNIT))
            const val = grid.cells[rowOff + gc] !== 0 ? 255 : 0
            const off = (y * grid.width + x) * 4
            data[off] = val
            data[off + 1] = val
            data[off + 2] = val
            data[off + 3] = 255
        }
    }
    ctx.putImageData(imgData, 0, 0)
    return canvas.toDataURL('image/png')
}

export interface PreparedInpaintSubmission {
    readonly sourcePngDataUrl: string
    readonly maskPngDataUrl: string
    readonly sendWidth: number
    readonly sendHeight: number
    readonly basePngDataUrl: string
    readonly baseWidth: number
    readonly baseHeight: number
    readonly expansionLayout: CanvasExpansionLayout
    readonly focusedCrop: FocusedCropBox | null
    readonly fullMaskGrid: LogicalMaskGrid
}

/**
 * Unified preparation pipeline for Inpainting, Focused Inpainting, and Canvas Expansion (Outpaint).
 * One single coordinate calculation feeds both preview/cost quote and the exact PNG bytes sent to NovelAI.
 */
export async function prepareInpaintSubmission(
    src: string,
    sourceWidth: number,
    sourceHeight: number,
    userMaskGrid: LogicalMaskGrid | null,
    options: SmartToolInpaintOptions,
): Promise<PreparedInpaintSubmission> {
    const layout = computeCanvasExpansionLayout(sourceWidth, sourceHeight, options.expand)
    const expandActive = hasCanvasExpansion(options.expand)

    // 1. Build base canvas at exact layout.sendWidth x layout.sendHeight
    const img = await loadImageElement(src)
    const baseCanvas = document.createElement('canvas')
    baseCanvas.width = layout.sendWidth
    baseCanvas.height = layout.sendHeight
    const baseCtx = baseCanvas.getContext('2d')
    if (!baseCtx) {
        img.src = ''
        throw new Error('인페인트 캔버스를 만들 수 없어요.')
    }
    baseCtx.imageSmoothingQuality = 'high'
    baseCtx.drawImage(img, layout.offsetX, layout.offsetY, layout.drawWidth, layout.drawHeight)
    img.src = ''
    const basePngDataUrl = baseCanvas.toDataURL('image/png')

    // 2. Build full logical 8px mask grid aligned to baseCanvas.
    // While Canvas Expansion is active, the mask brush UI is hidden and ONLY the expanded
    // border is masked so previously painted invisible brush strokes never leak into outpaint.
    const fullMaskGrid = expandActive
        ? buildExpandedMaskGrid(layout, null)
        : (userMaskGrid && userMaskGrid.width === layout.sendWidth && userMaskGrid.height === layout.sendHeight
            ? userMaskGrid
            : buildExpandedMaskGrid(layout, userMaskGrid))

    // 3. Optional Focused Inpainting crop (disabled while outpaint expansion is active)
    const focusedCrop = !expandActive && options.focusedInpaint
        ? computeFocusedInpaintCrop(layout.sendWidth, layout.sendHeight, fullMaskGrid)
        : null

    if (focusedCrop) {
        const cropCanvas = document.createElement('canvas')
        cropCanvas.width = focusedCrop.targetWidth
        cropCanvas.height = focusedCrop.targetHeight
        const cropCtx = cropCanvas.getContext('2d')
        if (!cropCtx) throw new Error('확대 크롭 캔버스를 만들 수 없어요.')
        cropCtx.imageSmoothingQuality = 'high'
        cropCtx.drawImage(
            baseCanvas,
            focusedCrop.cropX,
            focusedCrop.cropY,
            focusedCrop.cropWidth,
            focusedCrop.cropHeight,
            0,
            0,
            focusedCrop.targetWidth,
            focusedCrop.targetHeight,
        )
        const targetMask = projectMaskToFocusedTarget(fullMaskGrid, focusedCrop)
        return {
            sourcePngDataUrl: cropCanvas.toDataURL('image/png'),
            maskPngDataUrl: encodeLogicalMaskToPng(targetMask),
            sendWidth: focusedCrop.targetWidth,
            sendHeight: focusedCrop.targetHeight,
            basePngDataUrl,
            baseWidth: layout.sendWidth,
            baseHeight: layout.sendHeight,
            expansionLayout: layout,
            focusedCrop,
            fullMaskGrid,
        }
    }

    return {
        sourcePngDataUrl: basePngDataUrl,
        maskPngDataUrl: encodeLogicalMaskToPng(fullMaskGrid),
        sendWidth: layout.sendWidth,
        sendHeight: layout.sendHeight,
        basePngDataUrl,
        baseWidth: layout.sendWidth,
        baseHeight: layout.sendHeight,
        expansionLayout: layout,
        focusedCrop: null,
        fullMaskGrid,
    }
}

/**
 * Pure RGBA buffer blender for Focused Inpainting compositing.
 * Measures exact Euclidean distance to the nearest masked 8px cell EDGE (not cell center)
 * so alpha decays smoothly from 1.0 right at the mask boundary to 0.0 at `featherPx` away,
 * and precomputes a cell-level proximity bitmap so pixels outside the feather band skip in O(1).
 */
export function blendFocusedInpaintCropBuffer(
    baseRgba: Uint8ClampedArray,
    patchRgba: Uint8ClampedArray,
    crop: FocusedCropBox,
    fullMaskGrid: LogicalMaskGrid,
): void {
    const feather = Math.max(4, crop.featherPx)
    const featherSq = feather * feather
    const featherCells = Math.ceil(feather / NAI_GRID_UNIT)

    const cropMinC = Math.max(0, Math.floor(crop.cropX / NAI_GRID_UNIT))
    const cropMaxC = Math.min(fullMaskGrid.cols - 1, Math.floor((crop.cropX + crop.cropWidth - 1) / NAI_GRID_UNIT))
    const cropMinR = Math.max(0, Math.floor(crop.cropY / NAI_GRID_UNIT))
    const cropMaxR = Math.min(fullMaskGrid.rows - 1, Math.floor((crop.cropY + crop.cropHeight - 1) / NAI_GRID_UNIT))

    // Precompute cell-level flags: 2 = masked, 1 = within featherCells of a masked cell, 0 = untouched
    const cellState = new Uint8Array(fullMaskGrid.cols * fullMaskGrid.rows)
    for (let r = Math.max(0, cropMinR - featherCells); r <= Math.min(fullMaskGrid.rows - 1, cropMaxR + featherCells); r += 1) {
        const rowOff = r * fullMaskGrid.cols
        for (let c = Math.max(0, cropMinC - featherCells); c <= Math.min(fullMaskGrid.cols - 1, cropMaxC + featherCells); c += 1) {
            if (fullMaskGrid.cells[rowOff + c] === 0) continue
            cellState[rowOff + c] = 2
            const r0 = Math.max(cropMinR, r - featherCells)
            const r1 = Math.min(cropMaxR, r + featherCells)
            const c0 = Math.max(cropMinC, c - featherCells)
            const c1 = Math.min(cropMaxC, c + featherCells)
            for (let nr = r0; nr <= r1; nr += 1) {
                const nOff = nr * fullMaskGrid.cols
                for (let nc = c0; nc <= c1; nc += 1) {
                    if (cellState[nOff + nc] === 0) cellState[nOff + nc] = 1
                }
            }
        }
    }

    for (let y = 0; y < crop.cropHeight; y += 1) {
        const fullY = crop.cropY + y
        const gr = Math.min(fullMaskGrid.rows - 1, Math.floor(fullY / NAI_GRID_UNIT))
        const rowGridOff = gr * fullMaskGrid.cols
        for (let x = 0; x < crop.cropWidth; x += 1) {
            const fullX = crop.cropX + x
            const gc = Math.min(fullMaskGrid.cols - 1, Math.floor(fullX / NAI_GRID_UNIT))
            const state = cellState[rowGridOff + gc]
            if (state === 0) continue

            let alphaWeight = 0
            if (state === 2) {
                alphaWeight = 1
            } else {
                // Distance from pixel center (fullX + 0.5, fullY + 0.5) to nearest masked cell rectangle edge.
                const px = fullX + 0.5
                const py = fullY + 0.5
                let minDistSq = featherSq + 1
                const rMin = Math.max(0, gr - featherCells)
                const rMax = Math.min(fullMaskGrid.rows - 1, gr + featherCells)
                const cMin = Math.max(0, gc - featherCells)
                const cMax = Math.min(fullMaskGrid.cols - 1, gc + featherCells)
                for (let rr = rMin; rr <= rMax; rr += 1) {
                    const rowOff = rr * fullMaskGrid.cols
                    const cellTop = rr * NAI_GRID_UNIT
                    const cellBottom = cellTop + NAI_GRID_UNIT
                    const clampedY = py < cellTop ? cellTop : py > cellBottom ? cellBottom : py
                    const dy = py - clampedY
                    const dySq = dy * dy
                    if (dySq >= minDistSq) continue
                    for (let cc = cMin; cc <= cMax; cc += 1) {
                        if (fullMaskGrid.cells[rowOff + cc] === 0) continue
                        const cellLeft = cc * NAI_GRID_UNIT
                        const cellRight = cellLeft + NAI_GRID_UNIT
                        const clampedX = px < cellLeft ? cellLeft : px > cellRight ? cellRight : px
                        const dx = px - clampedX
                        const d2 = dx * dx + dySq
                        if (d2 < minDistSq) minDistSq = d2
                    }
                }
                if (minDistSq < featherSq) {
                    const dist = Math.sqrt(minDistSq)
                    alphaWeight = Math.max(0, Math.min(1, 1 - dist / feather))
                }
            }

            if (alphaWeight <= 0) continue
            const off = (y * crop.cropWidth + x) * 4
            const inv = 1 - alphaWeight
            baseRgba[off] = Math.round(baseRgba[off] * inv + patchRgba[off] * alphaWeight)
            baseRgba[off + 1] = Math.round(baseRgba[off + 1] * inv + patchRgba[off + 1] * alphaWeight)
            baseRgba[off + 2] = Math.round(baseRgba[off + 2] * inv + patchRgba[off + 2] * alphaWeight)
            baseRgba[off + 3] = Math.round(baseRgba[off + 3] * inv + patchRgba[off + 3] * alphaWeight)
        }
    }
}

/**
 * Composites a Focused Inpainting result back onto the prepared base image ONLY inside masked
 * cells plus a smooth edge-distance feather so untouched base pixels outside the band stay intact.
 */
export async function compositeFocusedInpaintResult(
    basePngDataUrl: string,
    inpaintedCropDataUrl: string,
    crop: FocusedCropBox,
    fullMaskGrid: LogicalMaskGrid,
): Promise<{ readonly dataUrl: string; readonly width: number; readonly height: number }> {
    const [baseImg, cropImg] = await Promise.all([
        loadImageElement(basePngDataUrl),
        loadImageElement(inpaintedCropDataUrl),
    ])
    const width = baseImg.naturalWidth || baseImg.width
    const height = baseImg.naturalHeight || baseImg.height

    const outCanvas = document.createElement('canvas')
    outCanvas.width = width
    outCanvas.height = height
    const outCtx = outCanvas.getContext('2d')
    if (!outCtx) throw new Error('합성 캔버스를 열 수 없어요.')
    outCtx.drawImage(baseImg, 0, 0, width, height)

    const patchCanvas = document.createElement('canvas')
    patchCanvas.width = crop.cropWidth
    patchCanvas.height = crop.cropHeight
    const patchCtx = patchCanvas.getContext('2d')
    if (!patchCtx) throw new Error('패치 캔버스를 열 수 없어요.')
    patchCtx.imageSmoothingQuality = 'high'
    patchCtx.drawImage(cropImg, 0, 0, crop.cropWidth, crop.cropHeight)

    baseImg.src = ''
    cropImg.src = ''

    const baseData = outCtx.getImageData(crop.cropX, crop.cropY, crop.cropWidth, crop.cropHeight)
    const patchData = patchCtx.getImageData(0, 0, crop.cropWidth, crop.cropHeight)
    blendFocusedInpaintCropBuffer(baseData.data, patchData.data, crop, fullMaskGrid)

    outCtx.putImageData(baseData, crop.cropX, crop.cropY)
    return {
        dataUrl: outCanvas.toDataURL('image/png'),
        width,
        height,
    }
}

/**
 * Pure RGBA buffer block mosaic over every block overlapping at least one masked logical cell.
 */
export function applyMosaicToRgbaBuffer(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    maskGrid: LogicalMaskGrid,
    pixelSizeInput: number,
): void {
    const pixelSize = Math.max(4, Math.min(64, Math.round(pixelSizeInput)))
    const srcCopy = new Uint8ClampedArray(rgba)

    for (let by = 0; by < height; by += pixelSize) {
        const yEnd = Math.min(height, by + pixelSize)
        const gr0 = Math.min(maskGrid.rows - 1, Math.floor((by / height) * maskGrid.rows))
        const gr1 = Math.min(maskGrid.rows - 1, Math.max(gr0, Math.ceil((yEnd / height) * maskGrid.rows) - 1))
        for (let bx = 0; bx < width; bx += pixelSize) {
            const xEnd = Math.min(width, bx + pixelSize)
            const gc0 = Math.min(maskGrid.cols - 1, Math.floor((bx / width) * maskGrid.cols))
            const gc1 = Math.min(maskGrid.cols - 1, Math.max(gc0, Math.ceil((xEnd / width) * maskGrid.cols) - 1))

            // Apply mosaic whenever ANY logical mask cell overlaps this block.
            let touchesMask = false
            for (let gr = gr0; gr <= gr1 && !touchesMask; gr += 1) {
                const rowOff = gr * maskGrid.cols
                for (let gc = gc0; gc <= gc1; gc += 1) {
                    if (maskGrid.cells[rowOff + gc] !== 0) {
                        touchesMask = true
                        break
                    }
                }
            }
            if (!touchesMask) continue

            let rSum = 0
            let gSum = 0
            let bSum = 0
            let aSum = 0
            let count = 0
            for (let y = by; y < yEnd; y += 1) {
                for (let x = bx; x < xEnd; x += 1) {
                    const off = (y * width + x) * 4
                    rSum += srcCopy[off]
                    gSum += srcCopy[off + 1]
                    bSum += srcCopy[off + 2]
                    aSum += srcCopy[off + 3]
                    count += 1
                }
            }
            const r = Math.round(rSum / count)
            const g = Math.round(gSum / count)
            const b = Math.round(bSum / count)
            const a = Math.round(aSum / count)
            for (let y = by; y < yEnd; y += 1) {
                for (let x = bx; x < xEnd; x += 1) {
                    const off = (y * width + x) * 4
                    rgba[off] = r
                    rgba[off + 1] = g
                    rgba[off + 2] = b
                    rgba[off + 3] = a
                }
            }
        }
    }
}

/**
 * Applies local block mosaic ONLY over blocks overlapping masked cells using original image pixels.
 */
export async function applyMosaicWithMask(
    src: string,
    maskGrid: LogicalMaskGrid,
    pixelSizeInput: number,
): Promise<{ readonly dataUrl: string; readonly width: number; readonly height: number }> {
    const img = await loadImageElement(src)
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
        img.src = ''
        throw new Error('모자이크 캔버스를 열 수 없어요.')
    }
    ctx.drawImage(img, 0, 0, width, height)
    img.src = ''

    const imageData = ctx.getImageData(0, 0, width, height)
    applyMosaicToRgbaBuffer(imageData.data, width, height, maskGrid, pixelSizeInput)
    ctx.putImageData(imageData, 0, 0)
    return {
        dataUrl: canvas.toDataURL('image/png'),
        width,
        height,
    }
}

/**
 * Runs local Pixel Snap (0 Anlas, zero network) over a canvas image.
 */
export async function applyPixelSnapToImage(
    src: string,
    options: SmartToolPixelSnapOptions,
): Promise<{ readonly dataUrl: string; readonly width: number; readonly height: number; readonly meta: PixelSnapResult }> {
    const img = await loadImageElement(src)
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
        img.src = ''
        throw new Error('Pixel Snap 캔버스를 열 수 없어요.')
    }
    ctx.drawImage(img, 0, 0, width, height)
    img.src = ''

    const raw = ctx.getImageData(0, 0, width, height)
    const result = runPixelSnapBuffer({ width, height, data: raw.data }, options)

    const outCanvas = document.createElement('canvas')
    outCanvas.width = result.image.width
    outCanvas.height = result.image.height
    const outCtx = outCanvas.getContext('2d')
    if (!outCtx) throw new Error('Pixel Snap 출력 캔버스를 열 수 없어요.')
    const outData = outCtx.createImageData(result.image.width, result.image.height)
    outData.data.set(result.image.data)
    outCtx.putImageData(outData, 0, 0)

    return {
        dataUrl: outCanvas.toDataURL('image/png'),
        width: result.image.width,
        height: result.image.height,
        meta: result,
    }
}

/**
 * Deterministic canvas transform used ONLY when `?backend=mock` is active (zero network calls).
 */
export async function runMockSmartToolTransform(
    toolId: SmartToolId,
    src: string,
    width: number,
    height: number,
    options: SmartToolOptionsById,
    maskGrid: LogicalMaskGrid | null,
): Promise<readonly { readonly id: string; readonly label: string; readonly dataUrl: string; readonly width: number; readonly height: number }[]> {
    if (toolId === 'mosaic' && maskGrid) {
        const res = await applyMosaicWithMask(src, maskGrid, options.mosaic.pixelSize)
        return [{ id: 'mosaic', label: '모자이크', ...res }]
    }
    if (toolId === 'pixel-snap') {
        const res = await applyPixelSnapToImage(src, options['pixel-snap'])
        return [{ id: 'pixel-snap', label: 'Pixel Snap', dataUrl: res.dataUrl, width: res.width, height: res.height }]
    }

    const img = await loadImageElement(src)
    let outW = width
    let outH = height
    if (toolId === 'upscale' || toolId === 'enhance') {
        const targetScale = Math.min(2, Math.sqrt(3_145_728 / Math.max(1, width * height)))
        const fitted = fitDimensionsToNaiLimit(width * targetScale, height * targetScale)
        outW = fitted.width
        outH = fitted.height
    } else if (toolId === 'inpaint') {
        const layout = computeCanvasExpansionLayout(width, height, options.inpaint.expand)
        outW = layout.sendWidth
        outH = layout.sendHeight
    } else if (toolId === 'i2i') {
        const fitted = fitDimensionsToNaiLimit(width, height)
        outW = fitted.width
        outH = fitted.height
    }

    const makeVariant = (variantId: string, label: string, transform: (data: Uint8ClampedArray, w: number, h: number) => void) => {
        const canvas = document.createElement('canvas')
        canvas.width = outW
        canvas.height = outH
        const ctx = canvas.getContext('2d')!
        if (toolId === 'inpaint' && hasCanvasExpansion(options.inpaint.expand)) {
            const layout = computeCanvasExpansionLayout(width, height, options.inpaint.expand)
            ctx.drawImage(img, layout.offsetX, layout.offsetY, layout.drawWidth, layout.drawHeight)
        } else {
            ctx.drawImage(img, 0, 0, outW, outH)
        }
        const imgData = ctx.getImageData(0, 0, outW, outH)
        transform(imgData.data, outW, outH)
        ctx.putImageData(imgData, 0, 0)
        return { id: variantId, label, dataUrl: canvas.toDataURL('image/png'), width: outW, height: outH }
    }

    if (toolId === 'bg-removal') {
        const variants = [
            makeVariant('blend', 'Blend', (d, w, h) => {
                for (let y = 0; y < h; y += 1) {
                    for (let x = 0; x < w; x += 1) {
                        const nx = (x - w / 2) / (w * 0.38)
                        const ny = (y - h / 2) / (h * 0.42)
                        const dist = nx * nx + ny * ny
                        if (dist > 1) d[(y * w + x) * 4 + 3] = 0
                    }
                }
            }),
            makeVariant('masked', 'Masked', (d, w, h) => {
                for (let y = 0; y < h; y += 1) {
                    for (let x = 0; x < w; x += 1) {
                        const nx = (x - w / 2) / (w * 0.34)
                        const ny = (y - h / 2) / (h * 0.38)
                        if (nx * nx + ny * ny > 1) d[(y * w + x) * 4 + 3] = 0
                    }
                }
            }),
            makeVariant('generated', 'Generated', (d, w, h) => {
                for (let y = 0; y < h; y += 1) {
                    for (let x = 0; x < w; x += 1) {
                        const nx = (x - w / 2) / (w * 0.42)
                        const ny = (y - h / 2) / (h * 0.45)
                        const off = (y * w + x) * 4
                        if (nx * nx + ny * ny > 1) {
                            d[off + 3] = 0
                        } else {
                            d[off] = Math.min(255, d[off] + 10)
                        }
                    }
                }
            }),
        ]
        img.src = ''
        return variants
    }

    const single = makeVariant(toolId, toolId, (d) => {
        for (let i = 0; i < d.length; i += 4) {
            if (toolId === 'lineart' || toolId === 'sketch') {
                const luma = Math.round(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114)
                const v = toolId === 'lineart' ? (luma > 120 ? 242 : 32) : Math.min(255, Math.round(luma * 1.08))
                d[i] = v
                d[i + 1] = v
                d[i + 2] = v
            } else if (toolId === 'colorize') {
                d[i] = Math.min(255, Math.round(d[i] * 1.08 + 10))
                d[i + 2] = Math.min(255, Math.round(d[i + 2] * 1.12))
            } else if (toolId === 'emotion') {
                d[i] = Math.min(255, d[i] + 12)
                d[i + 1] = Math.min(255, d[i + 1] + 6)
            } else if (toolId === 'declutter') {
                d[i] = Math.min(255, d[i] + 6)
                d[i + 1] = Math.min(255, d[i + 1] + 6)
                d[i + 2] = Math.min(255, d[i + 2] + 6)
            } else if (toolId === 'inpaint' || toolId === 'i2i') {
                d[i] = Math.min(255, d[i] + 8)
                d[i + 2] = Math.min(255, d[i + 2] + 12)
            }
        }
    })
    img.src = ''
    return [single]
}
