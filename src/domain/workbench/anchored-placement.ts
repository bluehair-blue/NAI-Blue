/**
 * Places a floating card next to its trigger without leaving the viewport.
 *
 * Dependencies: none.
 * Interacts with: lib/workbench/use-anchored-card.ts (measures the card and applies the result).
 */

export interface PlacementRect {
    readonly top: number
    readonly bottom: number
    readonly left: number
    readonly right: number
}

export interface PlacementViewport {
    readonly top: number
    readonly left: number
    readonly width: number
    readonly height: number
}

export type PlacementSide = 'below' | 'above'

export const CARD_VIEWPORT_MARGIN = 12
const CARD_ANCHOR_GAP = 8

export interface CardPlacement {
    readonly side: PlacementSide
    readonly top: number
    readonly left: number
    readonly maxHeight: number
}

export function placeAnchoredCard(input: {
    readonly anchor: PlacementRect
    readonly card: { readonly width: number; readonly height: number }
    readonly viewport: PlacementViewport
    readonly align?: 'start' | 'end'
    /** Side picked when the card opened; keeps a growing card from jumping across its trigger. */
    readonly side?: PlacementSide
}): CardPlacement {
    const { anchor, viewport } = input
    const minTop = viewport.top + CARD_VIEWPORT_MARGIN
    const maxBottom = viewport.top + viewport.height - CARD_VIEWPORT_MARGIN
    const maxHeight = Math.max(0, maxBottom - minTop)
    const height = Math.min(input.card.height, maxHeight)

    const below = maxBottom - (anchor.bottom + CARD_ANCHOR_GAP)
    const above = anchor.top - CARD_ANCHOR_GAP - minTop
    const side = input.side ?? (height <= below || below >= above ? 'below' : 'above')
    const wanted = side === 'below' ? anchor.bottom + CARD_ANCHOR_GAP : anchor.top - CARD_ANCHOR_GAP - height

    const minLeft = viewport.left + CARD_VIEWPORT_MARGIN
    const maxLeft = Math.max(minLeft, viewport.left + viewport.width - CARD_VIEWPORT_MARGIN - input.card.width)
    const wantedLeft = input.align === 'end' ? anchor.right - input.card.width : anchor.left
    return {
        side,
        top: Math.max(minTop, Math.min(maxBottom - height, wanted)),
        left: Math.max(minLeft, Math.min(maxLeft, wantedLeft)),
        maxHeight,
    }
}
