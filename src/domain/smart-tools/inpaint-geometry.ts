/**
 * Pure geometry and logical 8px grid mask math for Smart Tools Inpainting,
 * Focused Inpainting, Canvas Expansion (Outpaint), and Mosaic.
 *
 * Dependencies: types.ts (pure domain).
 * Why: Keeping mask state in a logical (w/8 x h/8) grid eliminates CSS/DPI scaling drift
 * and guarantees exact coordinate parity between preview, cost quote, and NAI payload.
 */

import type { SmartToolCanvasExpand } from './types'

export const NAI_GRID_UNIT = 8
export const NAI_RESOLUTION_STEP = 64
export const NAI_MIN_DIMENSION = 64
export const NAI_MAX_PIXELS = 3_145_728
export const NAI_OPUS_FREE_PIXELS = 1_048_576
export const MAX_EXPAND_SIDE = 512

export interface LogicalMaskGrid {
    readonly cols: number
    readonly rows: number
    readonly width: number
    readonly height: number
    /** 1 = masked, 0 = unmasked. Length === cols * rows. */
    readonly cells: Uint8Array
}

export interface MaskBoundsPx {
    readonly minX: number
    readonly minY: number
    readonly maxX: number
    readonly maxY: number
    readonly width: number
    readonly height: number
}

export interface CanvasExpansionLayout {
    readonly sourceWidth: number
    readonly sourceHeight: number
    readonly baseWidth: number
    readonly baseHeight: number
    readonly sendWidth: number
    readonly sendHeight: number
    readonly offsetX: number
    readonly offsetY: number
    readonly drawWidth: number
    readonly drawHeight: number
    readonly appliedExpand: SmartToolCanvasExpand
    readonly hasExpansion: boolean
}

export interface FocusedCropBox {
    /** 8px-aligned origin inside the prepared (expanded) image. */
    readonly cropX: number
    readonly cropY: number
    readonly cropWidth: number
    readonly cropHeight: number
    /** 64px-aligned NovelAI target resolution for the focused inpaint call. */
    readonly targetWidth: number
    readonly targetHeight: number
    /** Feather radius in source pixels used ONLY around masked cells when compositing back. */
    readonly featherPx: number
}

export function snapDimensionTo64(value: number): number {
    if (!Number.isFinite(value) || value <= NAI_MIN_DIMENSION) return NAI_MIN_DIMENSION
    return Math.max(NAI_MIN_DIMENSION, Math.round(value / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
}

/**
 * Computes the exact 64px-multiple NovelAI send dimensions <= 3MP preserving aspect ratio.
 */
export function fitDimensionsToNaiLimit(
    width: number,
    height: number,
    maxPixels: number = NAI_MAX_PIXELS,
): { readonly width: number; readonly height: number } {
    let w = Math.max(NAI_MIN_DIMENSION, Math.round(width))
    let h = Math.max(NAI_MIN_DIMENSION, Math.round(height))
    if (w * h > maxPixels) {
        const scale = Math.sqrt(maxPixels / (w * h))
        w = Math.max(NAI_MIN_DIMENSION, Math.floor((w * scale) / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
        h = Math.max(NAI_MIN_DIMENSION, Math.floor((h * scale) / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
    } else {
        w = snapDimensionTo64(w)
        h = snapDimensionTo64(h)
        while (w * h > maxPixels && (w > NAI_MIN_DIMENSION || h > NAI_MIN_DIMENSION)) {
            if (w >= h && w > NAI_MIN_DIMENSION) w -= NAI_RESOLUTION_STEP
            else if (h > NAI_MIN_DIMENSION) h -= NAI_RESOLUTION_STEP
            else break
        }
    }
    return { width: Math.max(NAI_MIN_DIMENSION, w), height: Math.max(NAI_MIN_DIMENSION, h) }
}

export function clampExpandValue(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 0
    const snapped = Math.round(value / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP
    return Math.max(0, Math.min(MAX_EXPAND_SIDE, snapped))
}

export function normalizeCanvasExpand(expand: Partial<SmartToolCanvasExpand> | undefined): SmartToolCanvasExpand {
    return {
        top: clampExpandValue(expand?.top ?? 0),
        bottom: clampExpandValue(expand?.bottom ?? 0),
        left: clampExpandValue(expand?.left ?? 0),
        right: clampExpandValue(expand?.right ?? 0),
    }
}

export function hasCanvasExpansion(expand: SmartToolCanvasExpand): boolean {
    const normalized = normalizeCanvasExpand(expand)
    return normalized.top > 0 || normalized.bottom > 0 || normalized.left > 0 || normalized.right > 0
}

/**
 * Computes the square-fit expansion preset (adds symmetric padding to the shorter axis in 64px steps).
 */
export function computeSquareExpansionPreset(width: number, height: number): SmartToolCanvasExpand {
    const fitted = fitDimensionsToNaiLimit(width, height)
    if (fitted.width === fitted.height) return { top: 0, bottom: 0, left: 0, right: 0 }
    if (fitted.width < fitted.height) {
        const diff = fitted.height - fitted.width
        const left = clampExpandValue(Math.floor(diff / 2 / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
        const right = clampExpandValue(diff - left)
        return { top: 0, bottom: 0, left, right }
    }
    const diff = fitted.width - fitted.height
    const top = clampExpandValue(Math.floor(diff / 2 / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
    const bottom = clampExpandValue(diff - top)
    return { top, bottom, left: 0, right: 0 }
}

/**
 * Unified canvas layout calculation for Inpainting + Canvas Expansion (Outpaint).
 * Ensures the sent canvas is always 64px-aligned and <= 3MP so preview, mask, and Anlas quote
 * share one authoritative coordinate space.
 */
export function computeCanvasExpansionLayout(
    sourceWidth: number,
    sourceHeight: number,
    expandInput: SmartToolCanvasExpand,
): CanvasExpansionLayout {
    const base = fitDimensionsToNaiLimit(sourceWidth, sourceHeight)
    const applied = normalizeCanvasExpand(expandInput)
    const expanded = hasCanvasExpansion(applied)
    if (!expanded) {
        return {
            sourceWidth,
            sourceHeight,
            baseWidth: base.width,
            baseHeight: base.height,
            sendWidth: base.width,
            sendHeight: base.height,
            offsetX: 0,
            offsetY: 0,
            drawWidth: base.width,
            drawHeight: base.height,
            appliedExpand: applied,
            hasExpansion: false,
        }
    }

    const rawW = base.width + applied.left + applied.right
    const rawH = base.height + applied.top + applied.bottom
    const send = fitDimensionsToNaiLimit(rawW, rawH, NAI_MAX_PIXELS)
    const scaleX = send.width / rawW
    const scaleY = send.height / rawH
    // Snap placement to 8px mask grid so outpaint mask borders never bleed into untouched source pixels.
    const offsetX = Math.round((applied.left * scaleX) / NAI_GRID_UNIT) * NAI_GRID_UNIT
    const offsetY = Math.round((applied.top * scaleY) / NAI_GRID_UNIT) * NAI_GRID_UNIT
    const rightPad = Math.round((applied.right * scaleX) / NAI_GRID_UNIT) * NAI_GRID_UNIT
    const bottomPad = Math.round((applied.bottom * scaleY) / NAI_GRID_UNIT) * NAI_GRID_UNIT
    const drawWidth = Math.max(NAI_GRID_UNIT, send.width - offsetX - rightPad)
    const drawHeight = Math.max(NAI_GRID_UNIT, send.height - offsetY - bottomPad)

    return {
        sourceWidth,
        sourceHeight,
        baseWidth: base.width,
        baseHeight: base.height,
        sendWidth: send.width,
        sendHeight: send.height,
        offsetX,
        offsetY,
        drawWidth,
        drawHeight,
        appliedExpand: applied,
        hasExpansion: true,
    }
}

export function createEmptyMaskGrid(width: number, height: number): LogicalMaskGrid {
    const safeW = Math.max(NAI_GRID_UNIT, Math.round(width))
    const safeH = Math.max(NAI_GRID_UNIT, Math.round(height))
    const cols = Math.max(1, Math.floor(safeW / NAI_GRID_UNIT))
    const rows = Math.max(1, Math.floor(safeH / NAI_GRID_UNIT))
    return {
        cols,
        rows,
        width: cols * NAI_GRID_UNIT,
        height: rows * NAI_GRID_UNIT,
        cells: new Uint8Array(cols * rows),
    }
}

export function cloneMaskGrid(grid: LogicalMaskGrid): LogicalMaskGrid {
    return {
        ...grid,
        cells: new Uint8Array(grid.cells),
    }
}

export function countMaskedCells(grid: LogicalMaskGrid): number {
    let count = 0
    for (let i = 0; i < grid.cells.length; i += 1) {
        if (grid.cells[i] !== 0) count += 1
    }
    return count
}

export function paintMaskBrushCell(
    grid: LogicalMaskGrid,
    gx: number,
    gy: number,
    brushPx: number,
    erase: boolean,
): boolean {
    const brushCells = Math.max(1, Math.round(brushPx / NAI_GRID_UNIT))
    const val = erase ? 0 : 1
    let changed = false

    if (brushCells === 1) {
        if (gx >= 0 && gx < grid.cols && gy >= 0 && gy < grid.rows) {
            const idx = gy * grid.cols + gx
            if (grid.cells[idx] !== val) {
                grid.cells[idx] = val
                changed = true
            }
        }
        return changed
    }

    if (brushCells === 2) {
        const minX = Math.max(0, gx)
        const maxX = Math.min(grid.cols - 1, gx + 1)
        const minY = Math.max(0, gy)
        const maxY = Math.min(grid.rows - 1, gy + 1)
        for (let y = minY; y <= maxY; y += 1) {
            for (let x = minX; x <= maxX; x += 1) {
                const idx = y * grid.cols + x
                if (grid.cells[idx] !== val) {
                    grid.cells[idx] = val
                    changed = true
                }
            }
        }
        return changed
    }

    const radius = brushCells / 2
    const rSq = radius * radius
    const minX = Math.max(0, Math.floor(gx - radius))
    const maxX = Math.min(grid.cols - 1, Math.ceil(gx + radius))
    const minY = Math.max(0, Math.floor(gy - radius))
    const maxY = Math.min(grid.rows - 1, Math.ceil(gy + radius))
    for (let y = minY; y <= maxY; y += 1) {
        const dy = y - gy
        for (let x = minX; x <= maxX; x += 1) {
            const dx = x - gx
            if (dx * dx + dy * dy > rSq) continue
            const idx = y * grid.cols + x
            if (grid.cells[idx] !== val) {
                grid.cells[idx] = val
                changed = true
            }
        }
    }
    return changed
}

export function paintMaskLine(
    grid: LogicalMaskGrid,
    startGx: number,
    startGy: number,
    endGx: number,
    endGy: number,
    brushPx: number,
    erase: boolean,
): boolean {
    let x0 = Math.max(0, Math.min(grid.cols - 1, startGx))
    let y0 = Math.max(0, Math.min(grid.rows - 1, startGy))
    const x1 = Math.max(0, Math.min(grid.cols - 1, endGx))
    const y1 = Math.max(0, Math.min(grid.rows - 1, endGy))
    const dx = Math.abs(x1 - x0)
    const dy = Math.abs(y1 - y0)
    const sx = x0 < x1 ? 1 : -1
    const sy = y0 < y1 ? 1 : -1
    let err = dx - dy
    let changed = false

    while (true) {
        if (paintMaskBrushCell(grid, x0, y0, brushPx, erase)) changed = true
        if (x0 === x1 && y0 === y1) break
        const e2 = 2 * err
        if (e2 > -dy) {
            err -= dy
            x0 += sx
        }
        if (e2 < dx) {
            err += dx
            y0 += sy
        }
    }
    return changed
}

export function computeMaskBoundsPx(grid: LogicalMaskGrid): MaskBoundsPx | null {
    let minC = grid.cols
    let minR = grid.rows
    let maxC = -1
    let maxR = -1
    for (let r = 0; r < grid.rows; r += 1) {
        const rowOffset = r * grid.cols
        for (let c = 0; c < grid.cols; c += 1) {
            if (grid.cells[rowOffset + c] !== 0) {
                if (c < minC) minC = c
                if (c > maxC) maxC = c
                if (r < minR) minR = r
                if (r > maxR) maxR = r
            }
        }
    }
    if (maxC < minC || maxR < minR) return null
    const minX = minC * NAI_GRID_UNIT
    const minY = minR * NAI_GRID_UNIT
    const maxX = (maxC + 1) * NAI_GRID_UNIT
    const maxY = (maxR + 1) * NAI_GRID_UNIT
    return {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY,
    }
}

/**
 * Builds the combined logical 8px mask grid for an expanded canvas:
 * - Every cell outside the inner source rectangle is masked (1) for outpainting.
 * - Any user-painted cells in the source grid are mapped accurately onto the inner rectangle.
 */
export function buildExpandedMaskGrid(
    layout: CanvasExpansionLayout,
    sourceMask: LogicalMaskGrid | null,
): LogicalMaskGrid {
    const out = createEmptyMaskGrid(layout.sendWidth, layout.sendHeight)
    const innerMinC = Math.floor(layout.offsetX / NAI_GRID_UNIT)
    const innerMinR = Math.floor(layout.offsetY / NAI_GRID_UNIT)
    const innerMaxC = Math.ceil((layout.offsetX + layout.drawWidth) / NAI_GRID_UNIT)
    const innerMaxR = Math.ceil((layout.offsetY + layout.drawHeight) / NAI_GRID_UNIT)

    for (let r = 0; r < out.rows; r += 1) {
        for (let c = 0; c < out.cols; c += 1) {
            const insideSource = c >= innerMinC && c < innerMaxC && r >= innerMinR && r < innerMaxR
            if (!insideSource) {
                out.cells[r * out.cols + c] = 1
            } else if (sourceMask && sourceMask.cols > 0 && sourceMask.rows > 0) {
                const srcC = Math.min(
                    sourceMask.cols - 1,
                    Math.floor(((c - innerMinC) / Math.max(1, innerMaxC - innerMinC)) * sourceMask.cols),
                )
                const srcR = Math.min(
                    sourceMask.rows - 1,
                    Math.floor(((r - innerMinR) / Math.max(1, innerMaxR - innerMinR)) * sourceMask.rows),
                )
                if (sourceMask.cells[srcR * sourceMask.cols + srcC] !== 0) {
                    out.cells[r * out.cols + c] = 1
                }
            }
        }
    }
    return out
}

/**
 * Computes Focused Inpainting crop & upscaled target resolution from the mask bounding box.
 * Returns null if mask is empty, already covers >= 80% of the image area, or if the crop is
 * already >= 1MP (where focusing into 1MP would lose detail compared to full-image inpaint).
 */
export function computeFocusedInpaintCrop(
    imageWidth: number,
    imageHeight: number,
    maskGrid: LogicalMaskGrid,
): FocusedCropBox | null {
    const bounds = computeMaskBoundsPx(maskGrid)
    if (!bounds) return null

    // Add generous context margin around the painted region (at least 64px or 35% of mask span).
    const padX = Math.max(64, Math.ceil((bounds.width * 0.35) / NAI_GRID_UNIT) * NAI_GRID_UNIT)
    const padY = Math.max(64, Math.ceil((bounds.height * 0.35) / NAI_GRID_UNIT) * NAI_GRID_UNIT)

    let left = Math.max(0, Math.floor((bounds.minX - padX) / NAI_GRID_UNIT) * NAI_GRID_UNIT)
    let top = Math.max(0, Math.floor((bounds.minY - padY) / NAI_GRID_UNIT) * NAI_GRID_UNIT)
    let right = Math.min(imageWidth, Math.ceil((bounds.maxX + padX) / NAI_GRID_UNIT) * NAI_GRID_UNIT)
    let bottom = Math.min(imageHeight, Math.ceil((bounds.maxY + padY) / NAI_GRID_UNIT) * NAI_GRID_UNIT)

    let cropW = right - left
    let cropH = bottom - top

    // Enforce minimum 256px crop (or full image side if image is smaller) centered on mask.
    const minCropW = Math.min(imageWidth, 256)
    const minCropH = Math.min(imageHeight, 256)
    if (cropW < minCropW) {
        const cx = (left + right) / 2
        left = Math.max(0, Math.min(imageWidth - minCropW, Math.round((cx - minCropW / 2) / NAI_GRID_UNIT) * NAI_GRID_UNIT))
        cropW = minCropW
        right = left + cropW
    }
    if (cropH < minCropH) {
        const cy = (top + bottom) / 2
        top = Math.max(0, Math.min(imageHeight - minCropH, Math.round((cy - minCropH / 2) / NAI_GRID_UNIT) * NAI_GRID_UNIT))
        cropH = minCropH
        bottom = top + cropH
    }

    // Align crop dimensions down to 8px grid cleanly.
    cropW = Math.max(NAI_GRID_UNIT, Math.floor(cropW / NAI_GRID_UNIT) * NAI_GRID_UNIT)
    cropH = Math.max(NAI_GRID_UNIT, Math.floor(cropH / NAI_GRID_UNIT) * NAI_GRID_UNIT)

    // If crop covers >= 80% of the entire image or is already >= 1MP, full-image inpaint preserves equal or better detail.
    if (
        (cropW * cropH) / Math.max(1, imageWidth * imageHeight) >= 0.8
        || cropW * cropH >= NAI_OPUS_FREE_PIXELS
    ) {
        return null
    }

    // Scale crop up into Opus-free 1MP detail budget (e.g. 1024x1024 / 832x1216) in 64px multiples.
    const aspect = cropW / Math.max(1, cropH)
    const targetPixels = Math.min(NAI_OPUS_FREE_PIXELS, Math.max(512 * 512, cropW * cropH * 2))
    const rawTargetW = Math.sqrt(targetPixels * aspect)
    const rawTargetH = rawTargetW / aspect
    const target = fitDimensionsToNaiLimit(rawTargetW, rawTargetH, NAI_OPUS_FREE_PIXELS)

    // Guard against rounding into smaller dimensions than the source crop.
    if (target.width * target.height <= cropW * cropH) {
        return null
    }

    return {
        cropX: left,
        cropY: top,
        cropWidth: cropW,
        cropHeight: cropH,
        targetWidth: target.width,
        targetHeight: target.height,
        featherPx: Math.max(8, Math.min(24, Math.round(Math.min(cropW, cropH) * 0.04))),
    }
}

/**
 * Extracts the sub-grid of mask cells inside a FocusedCropBox and projects it onto
 * targetWidth x targetHeight's 8px grid using full area-overlap so thin strokes never drop.
 */
export function projectMaskToFocusedTarget(
    sourceMask: LogicalMaskGrid,
    crop: FocusedCropBox,
): LogicalMaskGrid {
    const out = createEmptyMaskGrid(crop.targetWidth, crop.targetHeight)
    const startC = Math.floor(crop.cropX / NAI_GRID_UNIT)
    const startR = Math.floor(crop.cropY / NAI_GRID_UNIT)
    const spanC = Math.max(1, Math.floor(crop.cropWidth / NAI_GRID_UNIT))
    const spanR = Math.max(1, Math.floor(crop.cropHeight / NAI_GRID_UNIT))

    for (let r = 0; r < out.rows; r += 1) {
        const srcR0 = Math.min(sourceMask.rows - 1, startR + Math.floor((r / out.rows) * spanR))
        const srcR1 = Math.min(sourceMask.rows - 1, Math.max(srcR0, startR + Math.ceil(((r + 1) / out.rows) * spanR) - 1))
        for (let c = 0; c < out.cols; c += 1) {
            const srcC0 = Math.min(sourceMask.cols - 1, startC + Math.floor((c / out.cols) * spanC))
            const srcC1 = Math.min(sourceMask.cols - 1, Math.max(srcC0, startC + Math.ceil(((c + 1) / out.cols) * spanC) - 1))
            let hit = false
            for (let sr = srcR0; sr <= srcR1 && !hit; sr += 1) {
                const rowOff = sr * sourceMask.cols
                for (let sc = srcC0; sc <= srcC1; sc += 1) {
                    if (sourceMask.cells[rowOff + sc] !== 0) {
                        hit = true
                        break
                    }
                }
            }
            if (hit) {
                out.cells[r * out.cols + c] = 1
            }
        }
    }
    return out
}
