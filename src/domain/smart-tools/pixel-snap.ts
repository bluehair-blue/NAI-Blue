/**
 * Pure local Pixel Snap engine (0 Anlas, zero network calls).
 *
 * Detects the underlying pixel-art cell period from horizontal/vertical edge energy,
 * snaps each grid cell to its representative color (preserving transparency),
 * optionally quantizes colors via median-cut (`off` | `auto` | `custom` 16..256),
 * and optionally restores output dimensions via crisp nearest-neighbor upscale.
 *
 * Dependencies: types.ts (pure domain). Operates directly on RGBA Uint8ClampedArray buffers
 * so it runs identically in browser canvases and Node/Vitest unit tests.
 */

import type { SmartToolPixelSnapOptions } from './types'

export interface RgbaImageBuffer {
    readonly width: number
    readonly height: number
    readonly data: Uint8ClampedArray
}

export interface PixelSnapResult {
    readonly image: RgbaImageBuffer
    readonly detectedCellWidth: number
    readonly detectedCellHeight: number
    readonly gridWidth: number
    readonly gridHeight: number
    readonly paletteSize: number
}

const MIN_GRID_CELL = 2
const MAX_GRID_CELL = 32

function estimateAxisPeriod(
    profile: Float64Array,
    length: number,
    avoidOverRefining: boolean,
): number {
    if (length < 16) return 1
    const maxPeriod = Math.min(MAX_GRID_CELL, Math.floor(length / 8))
    if (maxPeriod < MIN_GRID_CELL) return 1

    // Normalize profile energy across valid interior positions [1..length-1] (index 0 has no left/top neighbor).
    let sum = 0
    for (let i = 1; i < length; i += 1) sum += profile[i]
    const mean = sum / Math.max(1, length - 1)
    if (mean <= 1e-4) return 1

    const minP = avoidOverRefining ? 4 : MIN_GRID_CELL
    const peakByPeriod = new Map<number, number>()
    let bestPeriod = 1
    let bestScore = 0

    for (let p = minP; p <= maxPeriod; p += 1) {
        let bestPhaseAvg = 0
        for (let phase = 0; phase < p; phase += 1) {
            let phaseSum = 0
            let phaseCount = 0
            // Skip pos === 0 where gradient diff is structurally 0 so multiples don't gain a fake edge.
            const startPos = phase === 0 ? p : phase
            for (let pos = startPos; pos < length; pos += p) {
                phaseSum += profile[pos]
                phaseCount += 1
            }
            if (phaseCount > 0) {
                const avg = phaseSum / phaseCount
                if (avg > bestPhaseAvg) bestPhaseAvg = avg
            }
        }
        const periodPeak = bestPhaseAvg / mean
        peakByPeriod.set(p, periodPeak)

        // Do not let a harmonic multiple (e.g. 8px) supersede a strong fundamental period (e.g. 4px).
        let suppressedByFundamental = false
        for (let d = minP; d < p; d += 1) {
            if (p % d !== 0) continue
            const fundamentalPeak = peakByPeriod.get(d) ?? 0
            if (fundamentalPeak >= 1.25 && fundamentalPeak >= periodPeak * 0.92) {
                suppressedByFundamental = true
                break
            }
        }
        if (suppressedByFundamental) continue

        // Slightly prefer coarser non-harmonic periods when avoidOverRefining is enabled.
        const coarseBonus = avoidOverRefining ? 1 + Math.min(0.12, p * 0.008) : 1
        const score = periodPeak * coarseBonus
        if (score > bestScore) {
            bestScore = score
            bestPeriod = p
        }
    }

    // Require clear periodic edge alignment (> 1.25x mean edge energy), otherwise keep 1:1
    return bestScore >= 1.25 ? bestPeriod : 1
}

function detectCellSize(
    image: RgbaImageBuffer,
    avoidOverRefining: boolean,
): { readonly cellW: number; readonly cellH: number } {
    const { width, height, data } = image
    if (width < 16 || height < 16) return { cellW: 1, cellH: 1 }

    // Downsample stride for gradient analysis on huge images so analysis stays under ~15ms
    const strideY = Math.max(1, Math.floor(height / 256))
    const strideX = Math.max(1, Math.floor(width / 256))
    const colEnergy = new Float64Array(width)
    const rowEnergy = new Float64Array(height)

    for (let y = 0; y < height; y += strideY) {
        const rowOff = y * width * 4
        for (let x = 1; x < width; x += 1) {
            const idx = rowOff + x * 4
            const prev = idx - 4
            const diff = Math.abs(data[idx] - data[prev])
                + Math.abs(data[idx + 1] - data[prev + 1])
                + Math.abs(data[idx + 2] - data[prev + 2])
                + Math.abs(data[idx + 3] - data[prev + 3])
            colEnergy[x] += diff
        }
    }

    for (let x = 0; x < width; x += strideX) {
        for (let y = 1; y < height; y += 1) {
            const idx = (y * width + x) * 4
            const prev = idx - width * 4
            const diff = Math.abs(data[idx] - data[prev])
                + Math.abs(data[idx + 1] - data[prev + 1])
                + Math.abs(data[idx + 2] - data[prev + 2])
                + Math.abs(data[idx + 3] - data[prev + 3])
            rowEnergy[y] += diff
        }
    }

    let cellW = estimateAxisPeriod(colEnergy, width, avoidOverRefining)
    let cellH = estimateAxisPeriod(rowEnergy, height, avoidOverRefining)

    // Most pixel art uses square pixels; snap close W/H estimates together cleanly
    if (cellW > 1 && cellH > 1 && Math.abs(cellW - cellH) <= 2) {
        const unified = Math.round((cellW + cellH) / 2)
        cellW = unified
        cellH = unified
    } else if (cellW === 1 && cellH > 1) {
        cellW = cellH
    } else if (cellH === 1 && cellW > 1) {
        cellH = cellW
    }

    // Fallback: if input looks like non-snapped high-res art, apply gentle grid snap
    if (cellW === 1 && cellH === 1 && Math.min(width, height) >= 64) {
        const fallback = avoidOverRefining ? 6 : 4
        cellW = fallback
        cellH = fallback
    }

    return { cellW, cellH }
}

interface ColorBucket {
    readonly indices: number[]
}

function quantizePaletteMedianCut(
    data: Uint8ClampedArray,
    maxColors: number,
): number {
    const pixelCount = data.length / 4
    const opaqueIndices: number[] = []
    for (let i = 0; i < pixelCount; i += 1) {
        if (data[i * 4 + 3] >= 128) opaqueIndices.push(i)
    }
    if (opaqueIndices.length === 0) return 0

    const target = Math.max(2, Math.min(256, Math.round(maxColors)))
    const buckets: ColorBucket[] = [{ indices: opaqueIndices }]

    const bucketRange = (bucket: ColorBucket): { channel: 0 | 1 | 2; span: number } => {
        let rMin = 255
        let rMax = 0
        let gMin = 255
        let gMax = 0
        let bMin = 255
        let bMax = 0
        for (const idx of bucket.indices) {
            const off = idx * 4
            const r = data[off]
            const g = data[off + 1]
            const b = data[off + 2]
            if (r < rMin) rMin = r
            if (r > rMax) rMax = r
            if (g < gMin) gMin = g
            if (g > gMax) gMax = g
            if (b < bMin) bMin = b
            if (b > bMax) bMax = b
        }
        const rSpan = rMax - rMin
        const gSpan = gMax - gMin
        const bSpan = bMax - bMin
        if (rSpan >= gSpan && rSpan >= bSpan) return { channel: 0, span: rSpan }
        if (gSpan >= rSpan && gSpan >= bSpan) return { channel: 1, span: gSpan }
        return { channel: 2, span: bSpan }
    }

    while (buckets.length < target) {
        let splitIdx = -1
        let bestSpan = 0
        let bestChannel: 0 | 1 | 2 = 0
        for (let i = 0; i < buckets.length; i += 1) {
            if (buckets[i].indices.length < 2) continue
            const { channel, span } = bucketRange(buckets[i])
            if (span > bestSpan) {
                bestSpan = span
                bestChannel = channel
                splitIdx = i
            }
        }
        if (splitIdx < 0 || bestSpan === 0) break
        const bucket = buckets.splice(splitIdx, 1)[0]
        bucket.indices.sort((a, b) => data[a * 4 + bestChannel] - data[b * 4 + bestChannel])
        const mid = Math.floor(bucket.indices.length / 2)
        buckets.push(
            { indices: bucket.indices.slice(0, mid) },
            { indices: bucket.indices.slice(mid) },
        )
    }

    for (const bucket of buckets) {
        let rSum = 0
        let gSum = 0
        let bSum = 0
        for (const idx of bucket.indices) {
            const off = idx * 4
            rSum += data[off]
            gSum += data[off + 1]
            bSum += data[off + 2]
        }
        const len = bucket.indices.length
        const rAvg = Math.round(rSum / len)
        const gAvg = Math.round(gSum / len)
        const bAvg = Math.round(bSum / len)
        for (const idx of bucket.indices) {
            const off = idx * 4
            data[off] = rAvg
            data[off + 1] = gAvg
            data[off + 2] = bAvg
            data[off + 3] = 255
        }
    }

    return buckets.length
}

function upscaleNearest(
    grid: RgbaImageBuffer,
    outWidth: number,
    outHeight: number,
): RgbaImageBuffer {
    const out = new Uint8ClampedArray(outWidth * outHeight * 4)
    for (let y = 0; y < outHeight; y += 1) {
        const sy = Math.min(grid.height - 1, Math.floor((y / outHeight) * grid.height))
        for (let x = 0; x < outWidth; x += 1) {
            const sx = Math.min(grid.width - 1, Math.floor((x / outWidth) * grid.width))
            const srcOff = (sy * grid.width + sx) * 4
            const dstOff = (y * outWidth + x) * 4
            out[dstOff] = grid.data[srcOff]
            out[dstOff + 1] = grid.data[srcOff + 1]
            out[dstOff + 2] = grid.data[srcOff + 2]
            out[dstOff + 3] = grid.data[srcOff + 3]
        }
    }
    return { width: outWidth, height: outHeight, data: out }
}

/**
 * Runs deterministic Pixel Snap over an RGBA pixel buffer.
 */
export function runPixelSnapBuffer(
    input: RgbaImageBuffer,
    options: SmartToolPixelSnapOptions,
): PixelSnapResult {
    const { width, height, data } = input
    if (width < 4 || height < 4) {
        return {
            image: { width, height, data: new Uint8ClampedArray(data) },
            detectedCellWidth: 1,
            detectedCellHeight: 1,
            gridWidth: width,
            gridHeight: height,
            paletteSize: 0,
        }
    }

    const { cellW, cellH } = detectCellSize(input, options.avoidOverRefining)
    const gridW = Math.max(1, Math.round(width / cellW))
    const gridH = Math.max(1, Math.round(height / cellH))
    const snapped = new Uint8ClampedArray(gridW * gridH * 4)

    // Sample inner core of each cell (ignoring 1px edge bleed where possible) via center-weighted average
    for (let gy = 0; gy < gridH; gy += 1) {
        const y0 = Math.floor((gy * height) / gridH)
        const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gridH))
        const insetY = y1 - y0 >= 4 ? 1 : 0
        for (let gx = 0; gx < gridW; gx += 1) {
            const x0 = Math.floor((gx * width) / gridW)
            const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gridW))
            const insetX = x1 - x0 >= 4 ? 1 : 0

            let rSum = 0
            let gSum = 0
            let bSum = 0
            let aSum = 0
            let opaqueCount = 0
            let totalCount = 0
            for (let y = y0 + insetY; y < y1 - insetY; y += 1) {
                for (let x = x0 + insetX; x < x1 - insetX; x += 1) {
                    const off = (y * width + x) * 4
                    const a = data[off + 3]
                    aSum += a
                    totalCount += 1
                    if (a >= 128) {
                        rSum += data[off]
                        gSum += data[off + 1]
                        bSum += data[off + 2]
                        opaqueCount += 1
                    }
                }
            }

            const dst = (gy * gridW + gx) * 4
            const avgAlpha = totalCount > 0 ? aSum / totalCount : 0
            if (avgAlpha < 128 || opaqueCount === 0) {
                snapped[dst] = 0
                snapped[dst + 1] = 0
                snapped[dst + 2] = 0
                snapped[dst + 3] = 0
            } else {
                snapped[dst] = Math.round(rSum / opaqueCount)
                snapped[dst + 1] = Math.round(gSum / opaqueCount)
                snapped[dst + 2] = Math.round(bSum / opaqueCount)
                snapped[dst + 3] = 255
            }
        }
    }

    let paletteSize = 0
    if (options.palettize === 'auto') {
        paletteSize = quantizePaletteMedianCut(snapped, 32)
    } else if (options.palettize === 'custom') {
        const clampedColors = Math.max(16, Math.min(256, Math.round(options.colors / 16) * 16))
        paletteSize = quantizePaletteMedianCut(snapped, clampedColors)
    }

    const gridImage: RgbaImageBuffer = { width: gridW, height: gridH, data: snapped }
    const finalImage = options.upscale ? upscaleNearest(gridImage, width, height) : gridImage

    return {
        image: finalImage,
        detectedCellWidth: cellW,
        detectedCellHeight: cellH,
        gridWidth: gridW,
        gridHeight: gridH,
        paletteSize,
    }
}
