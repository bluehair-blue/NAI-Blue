import { describe, expect, it } from 'vitest'
import { nextFocusIndex, type FocusDirection, type FocusRect } from '@/domain/workbench/spatial-focus'

const at = (left: number, top: number, width = 100, height = 44): FocusRect => (
    { left, top, right: left + width, bottom: top + height }
)

/** The model card: scope switch at the top right, one wide select, then two switches side by side. */
const card = [
    at(500, 0, 60, 36), at(560, 0, 80, 36),
    at(0, 80, 640),
    at(0, 170, 150), at(150, 170, 150), at(340, 170, 150), at(490, 170, 150),
]
const walk = (rects: readonly FocusRect[], from: number, ...directions: FocusDirection[]) => (
    directions.reduce((index, direction) => nextFocusIndex(rects, index, direction), from)
)

describe('arrow keys between controls', () => {
    it('reaches every control with the right key alone, and with the left key back', () => {
        const forward = [0]
        while (forward.length < 20 && nextFocusIndex(card, forward.at(-1)!, 'right') !== forward.at(-1)) {
            forward.push(nextFocusIndex(card, forward.at(-1)!, 'right'))
        }
        expect(forward).toEqual([0, 1, 2, 3, 4, 5, 6])

        const backward = [6]
        while (backward.length < 20 && nextFocusIndex(card, backward.at(-1)!, 'left') !== backward.at(-1)) {
            backward.push(nextFocusIndex(card, backward.at(-1)!, 'left'))
        }
        expect(backward).toEqual([6, 5, 4, 3, 2, 1, 0])
    })

    it('moves up and down to the control under or over the current one', () => {
        expect(walk(card, 1, 'down')).toBe(2)
        expect(walk(card, 2, 'down')).toBe(4)
        expect(walk(card, 6, 'up', 'up')).toBe(0)
        expect(walk(card, 5, 'up')).toBe(2)
    })

    it('stays put at the edges', () => {
        expect(walk(card, 6, 'down')).toBe(6)
        expect(walk(card, 0, 'up')).toBe(0)
        expect(walk(card, 6, 'right')).toBe(6)
        expect(walk(card, 0, 'left')).toBe(0)
    })

    it('treats a small button beside a tall field as the same row', () => {
        const size = [at(0, 0, 200, 44), at(210, 8, 40, 28), at(260, 0, 200, 44), at(0, 90, 460)]
        expect(walk(size, 0, 'right')).toBe(1)
        expect(walk(size, 1, 'right')).toBe(2)
        expect(walk(size, 1, 'down')).toBe(3)
    })

    it('starts at the first control when nothing has focus', () => {
        expect(nextFocusIndex(card, -1, 'down')).toBe(0)
        expect(nextFocusIndex([], 0, 'down')).toBe(-1)
    })
})
