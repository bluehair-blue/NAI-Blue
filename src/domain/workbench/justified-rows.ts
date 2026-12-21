/**
 * Pure De Stijl orthogonal justified-row layout math for mixed-aspect-ratio cards
 * (2:3 portraits, 1:1 squares, 3:2 landscapes) on `/` and `/characters`.
 *
 * Guarantees:
 * - Preserves visual reading order (left-to-right, top-to-bottom), unlike CSS `columns`.
 * - Every row shares a uniform image height and orthogonal gutter rhythm.
 * - Caps single-card / sparse rows with `maxRowHeight` so narrow containers (EditSheet
 *   open or 390px mobile) never stretch portrait cards into overly tall towers.
 * - Provides Spatial Nearest-X lookup for `ArrowUp` / `ArrowDown` keyboard navigation.
 */

export const DEFAULT_MIN_ASPECT = 0.60
export const DEFAULT_MAX_ASPECT = 1.80

export interface JustifiedRowInputItem {
    readonly id: string
    readonly aspectRatio: number
}

export interface JustifiedRowConfig<T extends JustifiedRowInputItem> {
    readonly items: readonly T[]
    readonly containerWidth: number
    readonly targetRowHeight: number
    readonly maxRowHeight: number
    readonly gap: number
    readonly minAspect?: number
    readonly maxAspect?: number
    /** Fraction of containerWidth above which an incomplete last row justifies flush to the right edge. */
    readonly lastRowJustifyThreshold?: number
}

export interface JustifiedPlacedItem<T extends JustifiedRowInputItem> {
    readonly item: T
    readonly index: number
    readonly rowIndex: number
    readonly colIndex: number
    readonly aspectRatio: number
    readonly width: number
    readonly height: number
    readonly x: number
    readonly centerX: number
}

export interface JustifiedRow<T extends JustifiedRowInputItem> {
    readonly rowIndex: number
    readonly height: number
    readonly totalWidth: number
    readonly justified: boolean
    readonly items: readonly JustifiedPlacedItem<T>[]
}

export function clampAspectRatio(
    aspectRatio: number,
    minAspect = DEFAULT_MIN_ASPECT,
    maxAspect = DEFAULT_MAX_ASPECT,
): number {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return 1
    return Math.min(maxAspect, Math.max(minAspect, aspectRatio))
}

interface PendingEntry<T extends JustifiedRowInputItem> {
    readonly item: T
    readonly index: number
    readonly aspect: number
}

function finalizeRow<T extends JustifiedRowInputItem>(
    entries: readonly PendingEntry<T>[],
    rowIndex: number,
    containerWidth: number,
    targetRowHeight: number,
    maxRowHeight: number,
    gap: number,
    isLastRow: boolean,
    lastRowJustifyThreshold: number,
    prevRow: JustifiedRow<T> | null,
): JustifiedRow<T> {
    const count = entries.length
    const gapTotal = Math.max(0, count - 1) * gap
    const availableWidth = Math.max(1, containerWidth - gapTotal)
    const sumAspect = entries.reduce((acc, entry) => acc + entry.aspect, 0)
    const safeSumAspect = sumAspect > 0 ? sumAspect : count

    const naturalJustifiedHeight = availableWidth / safeSumAspect
    const naturalWidthAtTarget = safeSumAspect * targetRowHeight + gapTotal

    const prevRowHeight = prevRow ? prevRow.height : null
    // Detect an incomplete tail row continuing the exact same column aspect sequence as the previous row
    // (e.g. 13 uniform 2:3 cards -> 7 on Row 0, 6 on Row 1) so it keeps vertical column edges aligned <= 1px
    // instead of stretching to fill the container when >= 78% full.
    const isMatchingPartialColumnRow = Boolean(
        isLastRow
        && prevRow
        && count < prevRow.items.length
        && entries.every((entry, idx) => Math.abs(prevRow.items[idx].aspectRatio - entry.aspect) < 0.02),
    )

    let rowHeight: number
    let justified: boolean

    if (isLastRow) {
        if (isMatchingPartialColumnRow && prevRowHeight !== null) {
            rowHeight = Math.min(prevRowHeight, maxRowHeight, naturalJustifiedHeight)
            justified = false
        } else if (naturalWidthAtTarget >= containerWidth * lastRowJustifyThreshold) {
            rowHeight = Math.min(maxRowHeight, naturalJustifiedHeight)
            justified = rowHeight === naturalJustifiedHeight
        } else {
            const preferredHeight = prevRowHeight ?? targetRowHeight
            rowHeight = Math.min(preferredHeight, maxRowHeight, naturalJustifiedHeight)
            justified = false
        }
    } else {
        rowHeight = Math.min(maxRowHeight, naturalJustifiedHeight)
        justified = Math.abs(rowHeight - naturalJustifiedHeight) < 0.01
    }

    rowHeight = Math.max(48, Math.round(rowHeight))

    // Distribute widths cleanly; if justified, absorb sub-pixel rounding on the last card
    // so the right edge stays flush with containerWidth.
    const rawWidths = entries.map(entry => Math.max(32, Math.round(entry.aspect * rowHeight)))
    if (justified && count > 0) {
        const currentTotal = rawWidths.reduce((a, b) => a + b, 0) + gapTotal
        const diff = Math.round(containerWidth - currentTotal)
        if (Math.abs(diff) <= count + 4) {
            rawWidths[count - 1] = Math.max(32, rawWidths[count - 1] + diff)
        }
    } else if (count === 1 && rawWidths[0] > containerWidth) {
        rawWidths[0] = Math.max(32, Math.floor(containerWidth))
    }

    let cursorX = 0
    const placed: JustifiedPlacedItem<T>[] = entries.map((entry, colIndex) => {
        const width = rawWidths[colIndex]
        const x = cursorX
        cursorX += width + gap
        return {
            item: entry.item,
            index: entry.index,
            rowIndex,
            colIndex,
            aspectRatio: entry.aspect,
            width,
            height: rowHeight,
            x,
            centerX: x + width / 2,
        }
    })

    const totalWidth = placed.length > 0
        ? placed[placed.length - 1].x + placed[placed.length - 1].width
        : 0

    return {
        rowIndex,
        height: rowHeight,
        totalWidth,
        justified,
        items: placed,
    }
}

export function computeJustifiedRows<T extends JustifiedRowInputItem>(
    config: JustifiedRowConfig<T>,
): readonly JustifiedRow<T>[] {
    const {
        items,
        containerWidth,
        targetRowHeight,
        maxRowHeight,
        gap,
        minAspect = DEFAULT_MIN_ASPECT,
        maxAspect = DEFAULT_MAX_ASPECT,
        lastRowJustifyThreshold = 0.78,
    } = config

    if (items.length === 0 || !Number.isFinite(containerWidth) || containerWidth <= 0) {
        return []
    }

    const safeTarget = Math.max(64, targetRowHeight)
    const safeMax = Math.max(safeTarget, maxRowHeight)
    const safeGap = Math.max(0, gap)

    const rows: JustifiedRow<T>[] = []
    let buffer: PendingEntry<T>[] = []
    let sumAspect = 0

    for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        const aspect = clampAspectRatio(item.aspectRatio, minAspect, maxAspect)
        const nextEntry: PendingEntry<T> = { item, index: i, aspect }

        if (buffer.length === 0) {
            buffer.push(nextEntry)
            sumAspect = aspect
            // If a single wide card already fills or exceeds the row at target height, flush immediately.
            if (aspect * safeTarget >= containerWidth) {
                const prevRow = rows.length > 0 ? rows[rows.length - 1] : null
                rows.push(finalizeRow(
                    buffer,
                    rows.length,
                    containerWidth,
                    safeTarget,
                    safeMax,
                    safeGap,
                    i === items.length - 1,
                    lastRowJustifyThreshold,
                    prevRow,
                ))
                buffer = []
                sumAspect = 0
            }
            continue
        }

        const countWithNext = buffer.length + 1
        const availWithNext = Math.max(1, containerWidth - (countWithNext - 1) * safeGap)
        const heightWithNext = availWithNext / (sumAspect + aspect)

        if (heightWithNext >= safeTarget) {
            buffer.push(nextEntry)
            sumAspect += aspect
            continue
        }

        const availWithoutNext = Math.max(1, containerWidth - (buffer.length - 1) * safeGap)
        const heightWithoutNext = availWithoutNext / sumAspect

        const errWithout = Math.abs(heightWithoutNext - safeTarget)
        const errWith = Math.abs(heightWithNext - safeTarget)

        const prevRow = rows.length > 0 ? rows[rows.length - 1] : null
        if (heightWithoutNext <= safeMax && errWithout <= errWith) {
            rows.push(finalizeRow(
                buffer,
                rows.length,
                containerWidth,
                safeTarget,
                safeMax,
                safeGap,
                false,
                lastRowJustifyThreshold,
                prevRow,
            ))
            buffer = [nextEntry]
            sumAspect = aspect
        } else {
            buffer.push(nextEntry)
            rows.push(finalizeRow(
                buffer,
                rows.length,
                containerWidth,
                safeTarget,
                safeMax,
                safeGap,
                i === items.length - 1,
                lastRowJustifyThreshold,
                prevRow,
            ))
            buffer = []
            sumAspect = 0
        }
    }

    if (buffer.length > 0) {
        const prevRow = rows.length > 0 ? rows[rows.length - 1] : null
        rows.push(finalizeRow(
            buffer,
            rows.length,
            containerWidth,
            safeTarget,
            safeMax,
            safeGap,
            true,
            lastRowJustifyThreshold,
            prevRow,
        ))
    }

    return rows
}

/**
 * Spatial Nearest-X vertical keyboard navigation for variable-column justified rows.
 * Moves up (-1) or down (+1) to the item in the adjacent row whose horizontal center
 * is closest to the current item's horizontal center.
 */
export function findNearestIndexInRow<T extends JustifiedRowInputItem>(
    rows: readonly JustifiedRow<T>[],
    currentIndex: number,
    deltaRow: -1 | 1,
): number {
    if (rows.length === 0) return currentIndex

    let currentItem: JustifiedPlacedItem<T> | null = null
    let currentRowIdx = -1
    for (let r = 0; r < rows.length; r += 1) {
        const found = rows[r].items.find(entry => entry.index === currentIndex)
        if (found) {
            currentItem = found
            currentRowIdx = r
            break
        }
    }

    if (!currentItem || currentRowIdx < 0) return currentIndex
    const targetRowIdx = currentRowIdx + deltaRow
    if (targetRowIdx < 0 || targetRowIdx >= rows.length) return currentIndex

    const targetRow = rows[targetRowIdx]
    if (targetRow.items.length === 0) return currentIndex

    let best = targetRow.items[0]
    let bestDist = Math.abs(best.centerX - currentItem.centerX)
    for (let c = 1; c < targetRow.items.length; c += 1) {
        const candidate = targetRow.items[c]
        const dist = Math.abs(candidate.centerX - currentItem.centerX)
        if (dist < bestDist) {
            best = candidate
            bestDist = dist
        }
    }
    return best.index
}
