/**
 * Decides which controls of a one-row bar stay visible and which move into its menu.
 *
 * Dependencies: none.
 * Interacts with: components/workbench/OverflowRow.tsx (measures widths and renders the result).
 */

export interface OverflowFitItem {
    readonly key: string
    /** Higher values stay in the row longer; equal values leave from the end of the row. */
    readonly keep: number
    /** Always lives in the menu. */
    readonly menuOnly?: boolean
    /** Width with shortcut badges; undefined until measured, 0 while CSS hides the control. */
    readonly full?: number
    /** Width without shortcut badges. */
    readonly compact?: number
}

export interface OverflowFit {
    /** Shortcut badges give way before any control does. */
    readonly compact: boolean
    readonly hidden: readonly string[]
}

export function fitOverflowRow(input: {
    readonly items: readonly OverflowFitItem[]
    readonly room: number
    readonly gap: number
    readonly moreWidth: number
}): OverflowFit {
    const { items, room, gap, moreWidth } = input
    const hidden = new Set(items.filter(item => item.menuOnly).map(item => item.key))

    // An unmeasured control counts as fitting: it is then rendered, measured, and judged again.
    const used = (compact: boolean): number => {
        const widths = items
            .filter(item => !hidden.has(item.key))
            .map(item => (compact ? item.compact : item.full) ?? 0)
            .filter(width => width > 0)
        if (hidden.size > 0) widths.push(moreWidth)
        return widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * gap
    }

    if (used(false) <= room) return { compact: false, hidden: [...hidden] }
    while (used(true) > room) {
        let candidate: OverflowFitItem | undefined
        for (const item of items) {
            if (hidden.has(item.key) || item.compact === 0) continue
            if (candidate === undefined || item.keep <= candidate.keep) candidate = item
        }
        if (candidate === undefined) break
        hidden.add(candidate.key)
    }
    // Dropping one wide control can leave room for narrower ones that went first.
    const dropped = items.filter(item => hidden.has(item.key) && !item.menuOnly).sort((a, b) => b.keep - a.keep)
    for (const item of dropped) {
        hidden.delete(item.key)
        if (used(true) > room) hidden.add(item.key)
    }
    return { compact: true, hidden: [...hidden] }
}
