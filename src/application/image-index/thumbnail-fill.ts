/**
 * On-demand thumbnail fill for image lists that arrive from the index without a cached thumbnail
 * (legacy-migrated rows carry a thumb key but no thumbnail file until someone asks for one).
 *
 * Dependencies: domain/image-index types only; the caller supplies the index call and URL mapping.
 */

import type {
    ImageIndexItem,
    ThumbBatchResult,
    ThumbReadyItem,
    ThumbTier,
} from '@/domain/image-index/types'

export type EnsureThumbnails = (
    imageIds: readonly string[],
    tier: ThumbTier,
    priority: 0 | 1 | 2,
) => Promise<ThumbBatchResult>

export interface ThumbnailFillOutcome {
    readonly ready: readonly ThumbReadyItem[]
    /** The source could not be read or decoded; asking again will not help until the file changes. */
    readonly failedIds: readonly string[]
    /** Neither produced nor failed: a higher-priority request preempted the batch or the cache cap paused it. */
    readonly pendingIds: readonly string[]
    readonly errors: readonly unknown[]
}

type ThumbnailCarrier = Pick<ImageIndexItem, 'id' | 'thumbUrl' | 'thumbPath'>

export function selectMissingThumbnailIds(
    items: readonly ThumbnailCarrier[],
    shouldSkip: (imageId: string) => boolean = () => false,
): string[] {
    const ids = new Set<string>()
    for (const item of items) {
        if (!item.thumbUrl && !item.thumbPath && !shouldSkip(item.id)) ids.add(item.id)
    }
    return [...ids]
}

/**
 * The batch result reports failures only as a count, so a batch that mixes failed and
 * preempted images is re-asked one image at a time to learn which is which.
 */
export async function ensureMissingThumbnails(input: {
    readonly imageIds: readonly string[]
    readonly ensureThumbnails: EnsureThumbnails
    readonly tier: ThumbTier
    readonly priority: 0 | 1 | 2
}): Promise<ThumbnailFillOutcome> {
    const { imageIds, ensureThumbnails, tier, priority } = input
    if (imageIds.length === 0) return { ready: [], failedIds: [], pendingIds: [], errors: [] }

    let batch: ThumbBatchResult
    try {
        batch = await ensureThumbnails(imageIds, tier, priority)
    } catch (error) {
        return { ready: [], failedIds: [...imageIds], pendingIds: [], errors: [error] }
    }

    const ready = [...batch.items]
    const readyIds = new Set(ready.map(item => item.imageId))
    const unresolved = imageIds.filter(id => !readyIds.has(id))
    if (unresolved.length === 0) return { ready, failedIds: [], pendingIds: [], errors: [] }
    if (batch.pausedByCap || batch.failed <= 0) {
        return { ready, failedIds: [], pendingIds: unresolved, errors: [] }
    }
    if (batch.failed >= unresolved.length) {
        return { ready, failedIds: unresolved, pendingIds: [], errors: [] }
    }

    const failedIds: string[] = []
    const pendingIds: string[] = []
    const errors: unknown[] = []
    for (const imageId of unresolved) {
        try {
            const single = await ensureThumbnails([imageId], tier, priority)
            const item = single.items.find(candidate => candidate.imageId === imageId)
            if (item) ready.push(item)
            else if (single.failed > 0) failedIds.push(imageId)
            else pendingIds.push(imageId)
        } catch (error) {
            failedIds.push(imageId)
            errors.push(error)
        }
    }
    return { ready, failedIds, pendingIds, errors }
}

/** Returns the same array when no item changed so callers can keep referential equality. */
export function patchItemsWithReadyThumbnails<T extends ImageIndexItem>(
    items: readonly T[],
    readyById: ReadonlyMap<string, ThumbReadyItem>,
    toAssetUrl: (thumbPath: string) => string,
): readonly T[] {
    let changed = false
    const next = items.map(item => {
        const ready = readyById.get(item.id)
        if (!ready) return item
        changed = true
        return {
            ...item,
            thumbKey: ready.thumbKey,
            thumbPath: ready.thumbPath,
            thumbUrl: ready.thumbUrl ?? (ready.thumbPath ? toAssetUrl(ready.thumbPath) : item.thumbUrl),
            thumbRev: ready.thumbRev,
        }
    })
    return changed ? next : items
}

/**
 * A scene grid can show well over a hundred covers, so a cover waits for its thumbnail instead of
 * decoding the full-resolution original; the original is used only once the thumbnail is known to have failed.
 */
export function resolveSceneCoverUrl<T extends ThumbnailCarrier>(
    shot: T | null | undefined,
    thumbFailedIds: ReadonlySet<string>,
    resolveDisplayUrl: (shot: T) => string | null,
): string | null {
    if (!shot) return null
    if (shot.thumbUrl) return shot.thumbUrl
    return thumbFailedIds.has(shot.id) ? resolveDisplayUrl(shot) : null
}
