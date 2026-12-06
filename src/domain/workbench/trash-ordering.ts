/**
 * Pure domain helpers for unified Data > Trash filtering, 30-day countdown,
 * and deterministic parent-first multi-item restore ordering.
 *
 * Dependencies: none (pure domain).
 */

export type TrashFilterKind = 'all' | 'image' | 'scene' | 'folder' | 'preset' | 'character'

export const TRASH_FILTER_OPTIONS: readonly { readonly id: TrashFilterKind; readonly label: string }[] = Object.freeze([
    { id: 'all', label: '전체' },
    { id: 'image', label: '이미지' },
    { id: 'scene', label: '씬' },
    { id: 'folder', label: '폴더' },
    { id: 'preset', label: '프리셋' },
    { id: 'character', label: '캐릭터' },
])

export type UnifiedTrashSource = 'store' | 'draft'

export interface UnifiedTrashRow {
    readonly id: string
    readonly source: UnifiedTrashSource
    readonly sourceId: string
    readonly kind: Exclude<TrashFilterKind, 'all'>
    readonly kindLabel: string
    readonly title: string
    readonly location: string
    readonly deletedAt: number
    readonly expiresAt: number
    /** Path depth used so parent folders always restore before child folders. */
    readonly folderDepth: number
    readonly previewUrl?: string | null
    readonly promptSummary?: string | null
    readonly negativePromptSummary?: string | null
    readonly imageCount?: number
    readonly linkedSceneCount?: number
}

const DAY_MS = 86_400_000

export function daysRemainingUntilExpiry(expiresAtMs: number, nowMs: number = Date.now()): number {
    return Math.max(0, Math.ceil((expiresAtMs - nowMs) / DAY_MS))
}

const RESTORE_PRIORITY: Readonly<Record<UnifiedTrashRow['kind'], number>> = {
    folder: 0,
    scene: 1,
    preset: 2,
    character: 3,
    image: 4,
}

/**
 * Deterministic parent-first restore ordering so multi-item restores never fail
 * due to missing parent folders or scenes (presets/characters hold scene links):
 * folder (shallowest depth first) -> scene/draft -> preset -> character -> image.
 */
export function sortTrashRowsForRestore<T extends Pick<UnifiedTrashRow, 'kind' | 'folderDepth' | 'deletedAt' | 'id'>>(
    rows: readonly T[],
): T[] {
    return [...rows].sort((a, b) => {
        const pDiff = RESTORE_PRIORITY[a.kind] - RESTORE_PRIORITY[b.kind]
        if (pDiff !== 0) return pDiff
        if (a.kind === 'folder' && b.kind === 'folder') {
            const depthDiff = a.folderDepth - b.folderDepth
            if (depthDiff !== 0) return depthDiff
        }
        // Older deletions first within the same kind for deterministic ordering.
        if (a.deletedAt !== b.deletedAt) return a.deletedAt - b.deletedAt
        return a.id.localeCompare(b.id)
    })
}

export function computeFolderDepth(pathLike: string | null | undefined): number {
    if (!pathLike) return 0
    return pathLike
        .replace(/\\/g, '/')
        .split('/')
        .filter(segment => segment.trim().length > 0)
        .length
}

export function filterTrashRows(
    rows: readonly UnifiedTrashRow[],
    filter: TrashFilterKind,
): UnifiedTrashRow[] {
    if (filter === 'all') return [...rows]
    return rows.filter(row => row.kind === filter)
}

export function nextTrashFilter(current: TrashFilterKind): TrashFilterKind {
    const idx = TRASH_FILTER_OPTIONS.findIndex(opt => opt.id === current)
    return TRASH_FILTER_OPTIONS[(idx + 1) % TRASH_FILTER_OPTIONS.length].id
}
