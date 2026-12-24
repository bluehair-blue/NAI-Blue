import { describe, expect, it } from 'vitest'
import {
    canUseFourCols,
    classifyMondrianOrientation,
    computeMondrianLayout,
    findNextMondrianIndex,
    normalizeEvenCols,
} from '@/domain/workbench/mondrian-grid'

describe('mondrian-grid (2D De Stijl Composite Bento)', () => {
    it('classifies portrait, square, and landscape orientations cleanly', () => {
        expect(classifyMondrianOrientation(832 / 1216)).toBe('portrait')
        expect(classifyMondrianOrientation(1024 / 1024)).toBe('square')
        expect(classifyMondrianOrientation(1216 / 832)).toBe('landscape')
        expect(classifyMondrianOrientation(0)).toBe('square')
        expect(classifyMondrianOrientation(Number.NaN)).toBe('square')
    })

    it('allows four columns from 800px of container width, and while the width is unmeasured', () => {
        expect(canUseFourCols(799)).toBe(false)
        expect(canUseFourCols(800)).toBe(true)
        expect(canUseFourCols(1600)).toBe(true)
        expect(canUseFourCols(1)).toBe(false)
        expect(canUseFourCols(0)).toBe(true)
        expect(canUseFourCols(-10)).toBe(true)
        expect(canUseFourCols(Number.NaN)).toBe(true)
        expect(canUseFourCols(Number.POSITIVE_INFINITY)).toBe(true)
    })

    it('enforces strictly even columns (2 when EditSheet open, 2 or 4 when closed)', () => {
        expect(normalizeEvenCols(4, true)).toBe(2)
        expect(normalizeEvenCols(8, true)).toBe(2)
        expect(normalizeEvenCols(2, false)).toBe(2)
        expect(normalizeEvenCols(4, false)).toBe(4)
        expect(normalizeEvenCols(8, false)).toBe(4)
    })

    it('keeps uniform-aspect collections on an even-column uniform grid (4-col closed, 2-col open)', () => {
        const items = Array.from({ length: 10 }, (_, idx) => ({
            id: `scene-${idx + 1}`,
            aspectRatio: 832 / 1216,
        }))

        const layout4 = computeMondrianLayout(items, 4)
        expect(layout4.isUniform).toBe(true)
        expect(layout4.uniformOrientation).toBe('portrait')
        expect(layout4.bands).toHaveLength(3) // 4 + 4 + 2
        expect(layout4.bands[0].modules).toHaveLength(2)
        expect(layout4.bands[2].modules).toHaveLength(1)
        expect(layout4.visualItems.map(c => c.item.id)).toEqual(items.map(i => i.id))

        const layout2 = computeMondrianLayout(items, 2)
        expect(layout2.isUniform).toBe(true)
        expect(layout2.bands).toHaveLength(5) // 2 x 5
    })

    it('packs mixed 2:3 + 3:2 + 1:1 items into 2D composite modules (1 tall row-span:2 beside 2 stacked cards)', () => {
        const items = [
            { id: 's1', aspectRatio: 832 / 1216 },  // portrait
            { id: 's2', aspectRatio: 1216 / 832 },  // landscape
            { id: 's3', aspectRatio: 1 },           // square
            { id: 's4', aspectRatio: 832 / 1216 },  // portrait
            { id: 's5', aspectRatio: 1216 / 832 },  // landscape
            { id: 's6', aspectRatio: 1 },           // square
            { id: 's7', aspectRatio: 832 / 1216 },  // portrait
            { id: 's8', aspectRatio: 1216 / 832 },  // landscape
            { id: 's9', aspectRatio: 1 },           // square
            { id: 's10', aspectRatio: 832 / 1216 }, // leftover portrait
        ]

        const layout4 = computeMondrianLayout(items, 4)
        expect(layout4.isUniform).toBe(false)
        expect(layout4.bands).toHaveLength(2)

        // Band 0: two mirrored composite modules side-by-side across 4 columns
        const mod0 = layout4.bands[0].modules[0]
        const mod1 = layout4.bands[0].modules[1]
        expect(mod0.kind).toBe('portrait-left-pair')
        expect(mod0.cells.find(c => c.role === 'tall')).toMatchObject({ col: 0, rowSpan: 2, item: { id: 's1' } })
        expect(mod0.cells.find(c => c.role === 'stacked-top')).toMatchObject({ col: 1, row: 0, rowSpan: 1, item: { id: 's2' } })
        expect(mod0.cells.find(c => c.role === 'stacked-bottom')).toMatchObject({ col: 1, row: 1, rowSpan: 1, item: { id: 's3' } })

        expect(mod1.kind).toBe('portrait-right-pair')
        expect(mod1.cells.find(c => c.role === 'tall')).toMatchObject({ col: 1, rowSpan: 2, item: { id: 's4' } })

        // Every input item is placed exactly once
        expect(new Set(layout4.visualItems.map(c => c.item.id)).size).toBe(items.length)
    })

    it('separates an odd composite module from half-height leftover landscape pairs and marks mixed non-portrait collections non-uniform', () => {
        const items = [
            { id: 'p1', aspectRatio: 832 / 1216 },
            { id: 'l1', aspectRatio: 1216 / 832 },
            { id: 'l2', aspectRatio: 1216 / 832 },
            { id: 'l3', aspectRatio: 1216 / 832 },
            { id: 'l4', aspectRatio: 1216 / 832 },
        ]
        const layout4 = computeMondrianLayout(items, 4)
        expect(layout4.bands).toHaveLength(2)
        expect(layout4.bands[0].modules).toHaveLength(1)
        expect(layout4.bands[0].modules[0].isComposite).toBe(true)
        expect(layout4.bands[1].modules[0].isComposite).toBe(false)

        const landAndSquare = computeMondrianLayout([
            { id: 'a', aspectRatio: 1216 / 832 },
            { id: 'b', aspectRatio: 1 },
        ], 4)
        expect(landAndSquare.isUniform).toBe(false)
    })

    it('navigates spatially in 2D across stacked cells and composite bands', () => {
        const items = [
            { id: 'p1', aspectRatio: 832 / 1216 },
            { id: 'l1', aspectRatio: 1216 / 832 },
            { id: 'q1', aspectRatio: 1 },
            { id: 'p2', aspectRatio: 832 / 1216 },
            { id: 'l2', aspectRatio: 1216 / 832 },
            { id: 'q2', aspectRatio: 1 },
        ]
        const layout2 = computeMondrianLayout(items, 2)
        // Band 0: [0: p1 tall col 0, 1: l1 top col 1, 2: q1 bottom col 1]
        // Band 1: [3: p2 tall col 0, 4: l2 top col 1, 5: q2 bottom col 1]
        expect(findNextMondrianIndex(layout2, 1, 'down')).toBe(2) // stacked-top -> stacked-bottom
        expect(findNextMondrianIndex(layout2, 2, 'up')).toBe(1)   // stacked-bottom -> stacked-top
        expect(findNextMondrianIndex(layout2, 2, 'down')).toBe(4) // bottom of band 0 col 1 -> top of band 1 col 1
        expect(findNextMondrianIndex(layout2, 0, 'down')).toBe(3) // tall col 0 -> tall col 0 next band
        expect(findNextMondrianIndex(layout2, 4, 'up')).toBe(2)   // top of band 1 col 1 -> bottom of band 0 col 1
    })
})
