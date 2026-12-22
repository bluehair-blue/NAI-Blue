/**
 * Picks the control an arrow key should reach from where the controls sit on screen.
 *
 * Dependencies: none.
 * Interacts with: components/workbench/SettingsBox.tsx (measures the controls and moves focus).
 */

export type FocusDirection = 'left' | 'right' | 'up' | 'down'

export interface FocusRect {
    readonly top: number
    readonly bottom: number
    readonly left: number
    readonly right: number
}

const centerX = (rect: FocusRect) => (rect.left + rect.right) / 2
const centerY = (rect: FocusRect) => (rect.top + rect.bottom) / 2

function shareRow(a: FocusRect, b: FocusRect): boolean {
    const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    return overlap > Math.min(a.bottom - a.top, b.bottom - b.top) / 2
}

function closest(indexes: readonly number[], distance: (index: number) => number): number | null {
    return indexes.reduce<number | null>((best, index) => (
        best === null || distance(index) < distance(best) ? index : best
    ), null)
}

/**
 * Left and right walk the row and then continue in reading order, so every control can be reached
 * with one key; up and down go to the nearest row. Returns `from` at the edges.
 */
export function nextFocusIndex(rects: readonly FocusRect[], from: number, direction: FocusDirection): number {
    const origin = rects[from]
    if (!origin) return rects.length > 0 ? 0 : -1
    const others = rects.map((_, index) => index).filter(index => index !== from)

    if (direction === 'left' || direction === 'right') {
        const sign = direction === 'right' ? 1 : -1
        const inRow = others.filter(index => (
            shareRow(origin, rects[index]) && (centerX(rects[index]) - centerX(origin)) * sign > 0
        ))
        return closest(inRow, index => Math.abs(centerX(rects[index]) - centerX(origin)))
            ?? Math.max(0, Math.min(rects.length - 1, from + sign))
    }

    const sign = direction === 'down' ? 1 : -1
    const beyond = others.filter(index => (
        !shareRow(origin, rects[index]) && (centerY(rects[index]) - centerY(origin)) * sign > 0
    ))
    const nearest = closest(beyond, index => Math.abs(centerY(rects[index]) - centerY(origin)))
    if (nearest === null) return from
    const row = beyond.filter(index => index === nearest || shareRow(rects[nearest], rects[index]))
    return closest(row, index => Math.max(
        0,
        rects[index].left - centerX(origin),
        centerX(origin) - rects[index].right,
    )) ?? from
}
