import { describe, expect, it } from 'vitest'
import {
    clampAspectRatio,
    computeJustifiedRows,
    findNearestIndexInRow,
} from '@/domain/workbench/justified-rows'

describe('justified-rows (Mondrian orthogonal aspect-aware layout)', () => {
    it('clamps extreme and invalid aspect ratios safely to [0.60, 1.80]', () => {
        expect(clampAspectRatio(0)).toBe(1)
        expect(clampAspectRatio(Number.NaN)).toBe(1)
        expect(clampAspectRatio(-2)).toBe(1)
        expect(clampAspectRatio(0.25)).toBe(0.6)
        expect(clampAspectRatio(4.5)).toBe(1.8)
        expect(clampAspectRatio(832 / 1216)).toBeCloseTo(832 / 1216, 4)
        expect(clampAspectRatio(1216 / 832)).toBeCloseTo(1216 / 832, 4)
    })

    it('packs mixed 2:3, 1:1, and 3:2 items into flush orthogonal rows preserving reading order', () => {
        const items = [
            { id: 'a', aspectRatio: 832 / 1216 }, // portrait ~0.684
            { id: 'b', aspectRatio: 1 },          // square
            { id: 'c', aspectRatio: 1216 / 832 }, // landscape ~1.46
            { id: 'd', aspectRatio: 832 / 1216 },
            { id: 'e', aspectRatio: 832 / 1216 },
            { id: 'f', aspectRatio: 1 },
            { id: 'g', aspectRatio: 1216 / 832 },
        ]
        const containerWidth = 1040
        const gap = 12
        const rows = computeJustifiedRows({
            items,
            containerWidth,
            targetRowHeight: 228,
            maxRowHeight: 300,
            gap,
        })

        expect(rows.length).toBeGreaterThanOrEqual(2)

        // Reading order must remain strictly sequential 0..N-1.
        const flatIndices = rows.flatMap(r => r.items.map(i => i.index))
        expect(flatIndices).toEqual([0, 1, 2, 3, 4, 5, 6])

        // Non-last justified rows must match containerWidth within 1px and never exceed maxRowHeight.
        for (const row of rows.slice(0, -1)) {
            expect(row.height).toBeLessThanOrEqual(300)
            if (row.justified) {
                expect(Math.abs(row.totalWidth - containerWidth)).toBeLessThanOrEqual(1)
            }
            for (const entry of row.items) {
                expect(entry.height).toBe(row.height)
            }
        }
    })

    it('enforces maxRowHeight on single-card rows in narrow mobile/EditSheet viewports', () => {
        const items = [
            { id: 'portrait-1', aspectRatio: 832 / 1216 },
        ]
        const rows = computeJustifiedRows({
            items,
            containerWidth: 366,
            targetRowHeight: 210,
            maxRowHeight: 280,
            gap: 10,
        })
        expect(rows).toHaveLength(1)
        expect(rows[0].height).toBeLessThanOrEqual(280)
        expect(rows[0].items[0].width).toBeLessThanOrEqual(366)
    })

    it('keeps a sparse trailing row from stretching a single portrait to 100% width', () => {
        const items = [
            { id: '1', aspectRatio: 1216 / 832 },
            { id: '2', aspectRatio: 1216 / 832 },
            { id: '3', aspectRatio: 1216 / 832 },
            { id: '4', aspectRatio: 832 / 1216 },
        ]
        const rows = computeJustifiedRows({
            items,
            containerWidth: 1000,
            targetRowHeight: 220,
            maxRowHeight: 290,
            gap: 12,
        })
        const lastRow = rows[rows.length - 1]
        expect(lastRow.items).toHaveLength(1)
        expect(lastRow.justified).toBe(false)
        expect(lastRow.height).toBe(rows[0].height)
        expect(lastRow.height).toBeLessThanOrEqual(290)
        expect(lastRow.items[0].width).toBeLessThan(260)
    })

    it('inherits previous row height on an incomplete tail row so uniform 2:3 cards align columns within 1px', () => {
        const items = Array.from({ length: 10 }, (_, idx) => ({
            id: `scene-${idx + 1}`,
            aspectRatio: 832 / 1216,
        }))
        const rows = computeJustifiedRows({
            items,
            containerWidth: 1094,
            targetRowHeight: 228,
            maxRowHeight: 300,
            gap: 12,
        })
        expect(rows).toHaveLength(2)
        expect(rows[0].justified).toBe(true)
        expect(rows[1].justified).toBe(false)
        expect(rows[1].height).toBe(rows[0].height)
        for (let i = 0; i < rows[1].items.length; i += 1) {
            expect(Math.abs(rows[0].items[i].width - rows[1].items[i].width)).toBeLessThanOrEqual(1)
            expect(Math.abs(rows[0].items[i].x - rows[1].items[i].x)).toBeLessThanOrEqual(1)
        }
    })

    it('keeps near-full uniform tail rows (13 and 20 items, one short of full row) aligned <= 1px without stretching', () => {
        for (const total of [13, 20]) {
            const items = Array.from({ length: total }, (_, idx) => ({
                id: `img-${idx + 1}`,
                aspectRatio: 832 / 1216,
            }))
            const rows = computeJustifiedRows({
                items,
                containerWidth: 1094,
                targetRowHeight: 224,
                maxRowHeight: 292,
                gap: 12,
            })
            const first = rows[0]
            const last = rows[rows.length - 1]
            expect(last.justified).toBe(false)
            expect(last.height).toBe(first.height)
            for (let i = 0; i < last.items.length; i += 1) {
                expect(Math.abs(first.items[i].width - last.items[i].width)).toBeLessThanOrEqual(1)
                expect(Math.abs(first.items[i].x - last.items[i].x)).toBeLessThanOrEqual(1)
            }
        }
    })

    it('navigates vertically to the spatially nearest centerX across variable-column rows', () => {
        const items = [
            // Row 0: two landscapes (0 on left, 1 on right)
            { id: '0', aspectRatio: 1.5 },
            { id: '1', aspectRatio: 1.5 },
            // Row 1: four portraits (2 far-left, 3 mid-left, 4 mid-right, 5 far-right)
            { id: '2', aspectRatio: 0.7 },
            { id: '3', aspectRatio: 0.7 },
            { id: '4', aspectRatio: 0.7 },
            { id: '5', aspectRatio: 0.7 },
        ]
        const rows = computeJustifiedRows({
            items,
            containerWidth: 720,
            targetRowHeight: 230,
            maxRowHeight: 300,
            gap: 12,
        })
        expect(rows).toHaveLength(2)
        expect(rows[0].items.map(i => i.index)).toEqual([0, 1])
        expect(rows[1].items.map(i => i.index)).toEqual([2, 3, 4, 5])

        // Moving down from right landscape (1) lands on mid-right or far-right portrait (4 or 5), not left (2)
        const downFromRight = findNearestIndexInRow(rows, 1, 1)
        expect([4, 5]).toContain(downFromRight)

        // Moving up from far-left portrait (2) lands on left landscape (0)
        expect(findNearestIndexInRow(rows, 2, -1)).toBe(0)
        // Moving up from far-right portrait (5) lands on right landscape (1)
        expect(findNearestIndexInRow(rows, 5, -1)).toBe(1)
        // Out-of-bounds stays put
        expect(findNearestIndexInRow(rows, 0, -1)).toBe(0)
        expect(findNearestIndexInRow(rows, 5, 1)).toBe(5)
    })
})
