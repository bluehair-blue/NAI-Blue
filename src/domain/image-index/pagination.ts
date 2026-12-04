/**
 * Pure pagination, thumbnail tier, and anchor-ID preservation rules (ADR-022 #4, Decision 14/23/30).
 *
 * Dependencies: domain/image-index/types.ts and domain/workbench/types.ts only.
 */

import type { GalleryGridCols, GalleryViewMode } from '@/domain/workbench/types'
import { THUMB_TIER_LG, THUMB_TIER_SM, type ThumbTier } from './types'

export const ROWS_PER_GRID_PAGE = 6 as const
export const LIST_VIEW_PAGE_SIZE = 24 as const
export const MOBILE_MAX_PAGE_SIZE = 24 as const

/**
 * Column-linked 6-row rule (`2 cols -> 12`, `4 cols -> 24`, `8 cols -> 48`, list -> `24`),
 * provisionally capped at 24 on mobile until Phase 13 `s24-ultra` measurements.
 */
export function resolveGalleryPageSize(
    view: GalleryViewMode,
    cols: GalleryGridCols,
    isMobile = false,
): number {
    if (view === 'list') return LIST_VIEW_PAGE_SIZE
    const raw = cols * ROWS_PER_GRID_PAGE
    return isMobile ? Math.min(raw, MOBILE_MAX_PAGE_SIZE) : raw
}

/**
 * 2-tier thumbnail resolution (Decision 30):
 * - 480px long edge default for 4/8-col grids, list, and mobile (crisp at 150% HiDPI).
 * - 960px long edge on-demand for 2-col desktop grid only.
 */
export function resolveThumbTierForView(
    view: GalleryViewMode,
    cols: GalleryGridCols,
    isMobile = false,
): ThumbTier {
    if (!isMobile && view === 'grid' && cols === 2) {
        return THUMB_TIER_LG
    }
    return THUMB_TIER_SM
}

export interface AnchorResolutionInput {
    readonly focusedImageId?: string | null
    readonly lastSelectedImageId?: string | null
    readonly firstVisibleViewportImageId?: string | null
    readonly currentPageImageIds: readonly string[]
}

/**
 * Picks the anchor image ID before switching column count or grid/list view:
 * 1) focused item in current page
 * 2) last active multi-selected item in current page
 * 3) first item visible at the top of the scroll viewport
 * 4) first item on the current page
 */
export function resolveAnchorImageId(input: AnchorResolutionInput): string | null {
    const pageSet = new Set(input.currentPageImageIds)
    if (input.focusedImageId && pageSet.has(input.focusedImageId)) {
        return input.focusedImageId
    }
    if (input.lastSelectedImageId && pageSet.has(input.lastSelectedImageId)) {
        return input.lastSelectedImageId
    }
    if (input.firstVisibleViewportImageId && pageSet.has(input.firstVisibleViewportImageId)) {
        return input.firstVisibleViewportImageId
    }
    return input.currentPageImageIds[0] ?? null
}

/** Computes the 1-based page number containing `rank` under `newPageSize`. */
export function computePageForItemRank(
    rank: number | null,
    newPageSize: number,
    fallbackPage = 1,
): number {
    const safeSize = Math.max(1, Math.floor(newPageSize))
    if (rank === null || !Number.isSafeInteger(rank) || rank < 0) {
        return Math.max(1, Math.floor(fallbackPage))
    }
    return Math.floor(rank / safeSize) + 1
}
