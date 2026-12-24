/**
 * Pure 2D De Stijl Mondrian Composite Bento planner for mixed-aspect-ratio galleries
 * (`/` scenes/images and `/characters` cards).
 *
 * Guarantees:
 * - Strictly even column counts (`2` when the gallery is narrow, `4` when wide) — never odd (3/5/7).
 * - Uniform-aspect collections render as clean even-column uniform grids (0px column drift across all rows).
 * - Mixed-aspect collections pack 1 portrait (`row-span: 2`) beside 2 stacked landscape/square cards
 *   (`row-span: 1` x 2) inside a 2-column CSS Grid module so `H_portrait === H_top + gap + H_bottom`.
 * - Provides 2D spatial keyboard navigation (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`).
 * - Pure domain module: zero React, DOM, or external imports.
 */

export type MondrianOrientation = 'portrait' | 'landscape' | 'square'
export type MondrianEvenCols = 2 | 4

export interface MondrianInputItem {
    readonly id: string
    readonly aspectRatio: number
}

export type MondrianCellRole = 'tall' | 'stacked-top' | 'stacked-bottom' | 'uniform'

export interface MondrianCell<T extends MondrianInputItem> {
    readonly item: T
    readonly sourceIndex: number
    readonly visualIndex: number
    readonly bandIndex: number
    readonly moduleIndexInBand: number
    readonly orientation: MondrianOrientation
    readonly role: MondrianCellRole
    /** Column within the 2-column module (0 or 1). */
    readonly col: 0 | 1
    /** Global column across the band (0..cols-1). */
    readonly globalCol: number
    /** Vertical track within the module (0 or 1). */
    readonly row: 0 | 1
    readonly rowSpan: 1 | 2
}

export type MondrianModuleKind =
    | 'portrait-left-pair'
    | 'portrait-right-pair'
    | 'pair-row'
    | 'single-cell'

export interface MondrianModule<T extends MondrianInputItem> {
    readonly kind: MondrianModuleKind
    readonly isComposite: boolean
    readonly cells: readonly MondrianCell<T>[]
}

export interface MondrianBand<T extends MondrianInputItem> {
    readonly bandIndex: number
    readonly isUniform: boolean
    readonly modules: readonly MondrianModule<T>[]
}

export interface MondrianLayout<T extends MondrianInputItem> {
    readonly cols: MondrianEvenCols
    readonly isUniform: boolean
    readonly uniformOrientation: MondrianOrientation | null
    readonly bands: readonly MondrianBand<T>[]
    readonly visualItems: readonly MondrianCell<T>[]
}

export function classifyMondrianOrientation(aspectRatio: number): MondrianOrientation {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return 'square'
    if (aspectRatio < 0.88) return 'portrait'
    if (aspectRatio > 1.12) return 'landscape'
    return 'square'
}

export const MONDRIAN_FOUR_COL_MIN_WIDTH = 800

/** An unmeasured width (0, negative, non-finite) does not narrow the grid. */
export function canUseFourCols(containerWidthPx: number): boolean {
    return !Number.isFinite(containerWidthPx) || containerWidthPx <= 0
        ? true
        : containerWidthPx >= MONDRIAN_FOUR_COL_MIN_WIDTH
}

export function normalizeEvenCols(requestedCols: number, narrowOrSheetOpen: boolean): MondrianEvenCols {
    if (narrowOrSheetOpen) return 2
    return requestedCols <= 2 ? 2 : 4
}

interface TaggedEntry<T extends MondrianInputItem> {
    readonly item: T
    readonly sourceIndex: number
    readonly orientation: MondrianOrientation
}

interface DraftModule<T extends MondrianInputItem> {
    readonly kind: MondrianModuleKind
    readonly isComposite: boolean
    readonly rawCells: readonly {
        readonly entry: TaggedEntry<T>
        readonly role: MondrianCellRole
        readonly col: 0 | 1
        readonly row: 0 | 1
        readonly rowSpan: 1 | 2
    }[]
}

export function computeMondrianLayout<T extends MondrianInputItem>(
    items: readonly T[],
    cols: MondrianEvenCols,
): MondrianLayout<T> {
    if (items.length === 0) {
        return {
            cols,
            isUniform: true,
            uniformOrientation: null,
            bands: [],
            visualItems: [],
        }
    }

    const tagged: TaggedEntry<T>[] = items.map((item, sourceIndex) => ({
        item,
        sourceIndex,
        orientation: classifyMondrianOrientation(item.aspectRatio),
    }))

    const firstOrientation = tagged[0].orientation
    const allSameOrientation = tagged.every(e => e.orientation === firstOrientation)
    const portraits = tagged.filter(e => e.orientation === 'portrait')
    const compact = tagged.filter(e => e.orientation !== 'portrait')
    const canFormComposite = !allSameOrientation && portraits.length >= 1 && compact.length >= 2

    const modulesPerBand = cols === 4 ? 2 : 1
    const draftModules: DraftModule<T>[] = []

    if (!canFormComposite) {
        for (let i = 0; i < tagged.length; i += 2) {
            const first = tagged[i]
            const second = tagged[i + 1]
            if (second) {
                draftModules.push({
                    kind: 'pair-row',
                    isComposite: false,
                    rawCells: [
                        { entry: first, role: 'uniform', col: 0, row: 0, rowSpan: 1 },
                        { entry: second, role: 'uniform', col: 1, row: 0, rowSpan: 1 },
                    ],
                })
            } else {
                draftModules.push({
                    kind: 'single-cell',
                    isComposite: false,
                    rawCells: [
                        { entry: first, role: 'uniform', col: 0, row: 0, rowSpan: 1 },
                    ],
                })
            }
        }
    } else {
        let pIdx = 0
        let cIdx = 0
        let compositeCount = 0

        while (pIdx < portraits.length && cIdx + 1 < compact.length) {
            const portrait = portraits[pIdx++]
            const top = compact[cIdx++]
            const bottom = compact[cIdx++]
            // Module 0 is always portrait-left-pair; in 4-col bands alternate the right half
            // to portrait-right-pair for balanced asymmetric De Stijl rhythm.
            const mirrorRight = modulesPerBand === 2 && compositeCount % 2 === 1
            compositeCount += 1

            if (mirrorRight) {
                draftModules.push({
                    kind: 'portrait-right-pair',
                    isComposite: true,
                    rawCells: [
                        { entry: top, role: 'stacked-top', col: 0, row: 0, rowSpan: 1 },
                        { entry: bottom, role: 'stacked-bottom', col: 0, row: 1, rowSpan: 1 },
                        { entry: portrait, role: 'tall', col: 1, row: 0, rowSpan: 2 },
                    ],
                })
            } else {
                draftModules.push({
                    kind: 'portrait-left-pair',
                    isComposite: true,
                    rawCells: [
                        { entry: portrait, role: 'tall', col: 0, row: 0, rowSpan: 2 },
                        { entry: top, role: 'stacked-top', col: 1, row: 0, rowSpan: 1 },
                        { entry: bottom, role: 'stacked-bottom', col: 1, row: 1, rowSpan: 1 },
                    ],
                })
            }
        }

        const leftovers: TaggedEntry<T>[] = [
            ...portraits.slice(pIdx),
            ...compact.slice(cIdx),
        ].sort((a, b) => a.sourceIndex - b.sourceIndex)

        for (let i = 0; i < leftovers.length; i += 2) {
            const first = leftovers[i]
            const second = leftovers[i + 1]
            if (second) {
                draftModules.push({
                    kind: 'pair-row',
                    isComposite: false,
                    rawCells: [
                        { entry: first, role: 'uniform', col: 0, row: 0, rowSpan: 1 },
                        { entry: second, role: 'uniform', col: 1, row: 0, rowSpan: 1 },
                    ],
                })
            } else {
                draftModules.push({
                    kind: 'single-cell',
                    isComposite: false,
                    rawCells: [
                        { entry: first, role: 'uniform', col: 0, row: 0, rowSpan: 1 },
                    ],
                })
            }
        }
    }

    const bands: MondrianBand<T>[] = []
    const visualItems: MondrianCell<T>[] = []
    let visualIndex = 0

    // Group modules into bands of at most `modulesPerBand` while keeping tall composite modules
    // separated from half-height non-composite pairs so 4-column grids never show a mid-grid hole.
    let cursor = 0
    while (cursor < draftModules.length) {
        const bandIndex = bands.length
        const first = draftModules[cursor]
        const slice: DraftModule<T>[] = [first]
        cursor += 1
        if (modulesPerBand === 2 && cursor < draftModules.length) {
            const second = draftModules[cursor]
            const compatibleHeights = first.isComposite === second.isComposite
                || (first.isComposite && second.kind === 'single-cell' && second.rawCells[0]?.entry.orientation === 'portrait')
            if (compatibleHeights) {
                slice.push(second)
                cursor += 1
            }
        }
        const materializedModules: MondrianModule<T>[] = slice.map((mod, moduleIndexInBand) => {
            const cells: MondrianCell<T>[] = mod.rawCells.map(raw => {
                const cell: MondrianCell<T> = {
                    item: raw.entry.item,
                    sourceIndex: raw.entry.sourceIndex,
                    visualIndex,
                    bandIndex,
                    moduleIndexInBand,
                    orientation: raw.entry.orientation,
                    role: raw.role,
                    col: raw.col,
                    globalCol: moduleIndexInBand * 2 + raw.col,
                    row: raw.row,
                    rowSpan: raw.rowSpan,
                }
                visualItems.push(cell)
                visualIndex += 1
                return cell
            })
            return {
                kind: mod.kind,
                isComposite: mod.isComposite,
                cells,
            }
        })

        bands.push({
            bandIndex,
            isUniform: allSameOrientation,
            modules: materializedModules,
        })
    }

    return {
        cols,
        isUniform: allSameOrientation,
        uniformOrientation: allSameOrientation ? firstOrientation : null,
        bands,
        visualItems,
    }
}

export function findNextMondrianIndex<T extends MondrianInputItem>(
    layout: MondrianLayout<T>,
    currentVisualIndex: number,
    direction: 'left' | 'right' | 'up' | 'down',
): number {
    const { visualItems, bands } = layout
    if (visualItems.length === 0) return currentVisualIndex
    const current = visualItems[currentVisualIndex]
    if (!current) return 0

    if (direction === 'left') {
        return Math.max(0, currentVisualIndex - 1)
    }
    if (direction === 'right') {
        return Math.min(visualItems.length - 1, currentVisualIndex + 1)
    }

    const currentBand = bands[current.bandIndex]
    const currentModule = currentBand?.modules[current.moduleIndexInBand]

    // Within a 2-track composite module, Down from stacked-top lands on stacked-bottom and vice versa.
    if (currentModule?.isComposite) {
        if (direction === 'down' && current.role === 'stacked-top') {
            const sibling = currentModule.cells.find(c => c.role === 'stacked-bottom')
            if (sibling) return sibling.visualIndex
        }
        if (direction === 'up' && current.role === 'stacked-bottom') {
            const sibling = currentModule.cells.find(c => c.role === 'stacked-top')
            if (sibling) return sibling.visualIndex
        }
    }

    const targetBandIndex = current.bandIndex + (direction === 'down' ? 1 : -1)
    if (targetBandIndex < 0 || targetBandIndex >= bands.length) {
        return currentVisualIndex
    }

    const targetBand = bands[targetBandIndex]
    const candidates = targetBand.modules.flatMap(m => m.cells)
    if (candidates.length === 0) return currentVisualIndex

    // Prefer landing on the edge closest to the incoming direction (top when moving down, bottom when moving up).
    const preferredRow = direction === 'down' ? 0 : 1
    let best = candidates[0]
    let bestScore = Number.POSITIVE_INFINITY
    for (const candidate of candidates) {
        const colDist = Math.abs(candidate.globalCol - current.globalCol)
        const rowPenalty = candidate.rowSpan === 2 || candidate.row === preferredRow ? 0 : 0.25
        const score = colDist + rowPenalty
        if (score < bestScore) {
            best = candidate
            bestScore = score
        }
    }
    return best.visualIndex
}
