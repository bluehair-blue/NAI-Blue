/**
 * Pure Phase 10 Style Lab workflow domain logic.
 *
 * Dependencies: NONE outside src/domain/. Uses structural interfaces so both
 * Zustand stores and unit tests plug in cleanly without cross-layer coupling.
 */

export type StyleLabStepId =
    | 'artists'
    | 'combos'
    | 'sample'
    | 'duel'
    | 'evolve'
    | 'pick'
    | 'stats'

export type StyleLabPickFilter = 'all' | 'favorite' | 'fresh'

export interface StyleLabStepDef {
    readonly id: StyleLabStepId
    readonly label: string
    readonly group: 'workflow' | 'inspect'
    readonly number: number | null
}

export const STYLE_LAB_STEPS: readonly StyleLabStepDef[] = [
    { id: 'artists', label: '작가 모으기', group: 'workflow', number: 1 },
    { id: 'combos', label: '조합 만들기', group: 'workflow', number: 2 },
    { id: 'sample', label: '견본 뽑기', group: 'workflow', number: 3 },
    { id: 'duel', label: '겨루기', group: 'workflow', number: 4 },
    { id: 'evolve', label: '키우기', group: 'workflow', number: 5 },
    { id: 'pick', label: '고르기', group: 'workflow', number: 6 },
    { id: 'stats', label: '통계 · 정리', group: 'inspect', number: null },
] as const

export const STYLE_LAB_PICK_FILTERS: readonly { readonly id: StyleLabPickFilter; readonly label: string }[] = [
    { id: 'all', label: '전체' },
    { id: 'favorite', label: '즐겨찾기' },
    { id: 'fresh', label: '새 후보' },
] as const

/** Minimum battles before a combination's Elo rank is considered settled. */
export const STYLE_LAB_SETTLED_BATTLES = 4
export const STYLE_LAB_PAGE_SIZE = 50
export const STYLE_LAB_MAX_DUEL_UNDO = 50

export interface StyleLabComboTagLike {
    readonly tag: string
    readonly weight: number
    readonly kind?: string
}

export interface StyleLabComboLike {
    readonly id: string
    readonly tags: readonly StyleLabComboTagLike[]
    readonly elo: number
    readonly legacyElo?: number
    readonly wins: number
    readonly losses: number
    readonly ties: number
    readonly battles: number
    readonly legacyBattles?: number
    readonly favorite: boolean
    readonly locked: boolean
    readonly generation: number
    readonly createdAt: number
    readonly updatedAt?: number
    readonly previewImage?: string
    readonly previewPath?: string
    readonly previewThumbnail?: string
    readonly previewContextId?: string
    readonly isPreviewing?: boolean
    readonly lifecycle?: string
}

export interface DuelCombatantSnapshot {
    readonly id: string
    readonly elo: number
    readonly legacyElo: number
    readonly wins: number
    readonly losses: number
    readonly ties: number
    readonly battles: number
    readonly legacyBattles: number
    readonly updatedAt: number
}

export type DuelVoteValue = 1 | 0 | 0.5 | null

export interface DuelUndoEntry {
    readonly pair: readonly [string, string]
    readonly result: DuelVoteValue
    readonly before: readonly [DuelCombatantSnapshot, DuelCombatantSnapshot]
    readonly previousComboId: string | null
    readonly previousLastPair: readonly string[]
    readonly preferenceEventId: string | null
    readonly contextId: string | null
}

/**
 * True when a combination has a displayable preview image for the current runtime.
 * Excludes `memory://` temporary paths and non-native disk-only paths without a thumbnail.
 */
export function hasComboSample(
    combo: Pick<StyleLabComboLike, 'previewImage' | 'previewPath' | 'previewThumbnail' | 'lifecycle'>,
    nativeAssetSupported = true,
): boolean {
    if (combo.lifecycle === 'archived') return false
    if (combo.previewImage || combo.previewThumbnail) return true
    if (combo.previewPath && !combo.previewPath.startsWith('memory://') && nativeAssetSupported) {
        return true
    }
    return false
}

export function makeDuelPairKey(aId: string, bId: string): string {
    return aId < bId ? `${aId}\0${bId}` : `${bId}\0${aId}`
}

/** True when a combination has not yet been compared in any duel. */
export function isFreshCombo(combo: Pick<StyleLabComboLike, 'battles' | 'wins' | 'losses' | 'ties'>): boolean {
    return (combo.battles || (combo.wins + combo.losses + combo.ties)) === 0
}

export function totalComboBattles(combo: Pick<StyleLabComboLike, 'battles' | 'wins' | 'losses' | 'ties'>): number {
    return Math.max(combo.battles, combo.wins + combo.losses + combo.ties)
}

export function rankStyleLabCombinations<T extends StyleLabComboLike>(combos: readonly T[]): T[] {
    return [...combos].sort((a, b) => (
        b.elo - a.elo
        || totalComboBattles(b) - totalComboBattles(a)
        || b.createdAt - a.createdAt
        || a.id.localeCompare(b.id)
    ))
}

export function filterPickCombinations<T extends StyleLabComboLike>(
    combos: readonly T[],
    filter: StyleLabPickFilter,
): T[] {
    const ranked = rankStyleLabCombinations(combos)
    if (filter === 'favorite') return ranked.filter(c => c.favorite)
    if (filter === 'fresh') return ranked.filter(c => isFreshCombo(c))
    return ranked
}

/**
 * Selects the next fair duel pair from sampled combinations:
 * - Prefers pairs sharing the same `previewContextId` when available; falls back across contexts
 *   only when no same-context pair exists (so legacy or single-item previews remain comparable).
 * - Prioritizes the least-compared combination against its closest-Elo opponent.
 * - Avoids immediately repeating `lastPairIds` (including skipped rounds) when >= 3 combos exist;
 *   gracefully falls back to `[pool[0], pool[1]]` when exactly 2 sampled combos exist.
 */
export function selectDuelPair(
    combos: readonly StyleLabComboLike[],
    skipIds: readonly string[] = [],
    lastPairIds: readonly string[] = [],
    options?: {
        readonly nativeAssetSupported?: boolean
        readonly pairHistory?: ReadonlyMap<string, number>
    },
): readonly [string, string] | null {
    const skip = new Set(skipIds)
    const nativeAssetSupported = options?.nativeAssetSupported ?? true
    const pairHistory = options?.pairHistory
    const pool = combos
        .filter(c => hasComboSample(c, nativeAssetSupported) && !skip.has(c.id))
        .sort((a, b) => (
            totalComboBattles(a) - totalComboBattles(b)
            || a.createdAt - b.createdAt
            || a.id.localeCompare(b.id)
        ))

    if (pool.length < 2) return null

    const isLastPair = (aId: string, bId: string): boolean => (
        lastPairIds.length === 2
        && lastPairIds.includes(aId)
        && lastPairIds.includes(bId)
    )
    const pairMeetings = (aId: string, bId: string): number => (
        pairHistory?.get(makeDuelPairKey(aId, bId)) ?? 0
    )

    // Pass 1: same previewContextId + avoid immediate repeat, preferring least-met opponents then closest Elo
    for (const first of pool) {
        const sameCtx = pool
            .filter(other => (
                other.id !== first.id
                && !isLastPair(first.id, other.id)
                && (first.previewContextId ?? '') === (other.previewContextId ?? '')
            ))
            .sort((a, b) => (
                pairMeetings(first.id, a.id) - pairMeetings(first.id, b.id)
                || Math.abs(a.elo - first.elo) - Math.abs(b.elo - first.elo)
            ))
        if (sameCtx[0]) return [first.id, sameCtx[0].id]
    }

    // Pass 2: any sampled pair avoiding immediate repeat, preferring least-met opponents then closest Elo
    for (const first of pool) {
        const candidates = pool
            .filter(other => other.id !== first.id && !isLastPair(first.id, other.id))
            .sort((a, b) => (
                pairMeetings(first.id, a.id) - pairMeetings(first.id, b.id)
                || Math.abs(a.elo - first.elo) - Math.abs(b.elo - first.elo)
            ))
        if (candidates[0]) return [first.id, candidates[0].id]
    }

    // Pass 3: exact 2-combination fallback (required for 2-sample QA and small labs)
    return [pool[0].id, pool[1].id]
}

/**
 * Selects a non-overlapping upcoming preview pair shown dimmed below the active duel.
 * Returns null unless >= 4 sampled combinations exist (zero overlap with currentPair).
 */
export function selectUpcomingDuelPair(
    combos: readonly StyleLabComboLike[],
    currentPair: readonly [string, string] | null,
    lastPairIds: readonly string[] = [],
    options?: {
        readonly nativeAssetSupported?: boolean
        readonly pairHistory?: ReadonlyMap<string, number>
    },
): readonly [string, string] | null {
    if (!currentPair) return null
    return selectDuelPair(combos, currentPair, lastPairIds, options)
}

/** Assigns stable 1-based display numbers ordered by creation time (`조합 1`, `조합 2`, ...). */
export function buildComboDisplayNumbers(combos: readonly Pick<StyleLabComboLike, 'id' | 'createdAt'>[]): Map<string, number> {
    const ordered = [...combos].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    const map = new Map<string, number>()
    ordered.forEach((combo, idx) => {
        map.set(combo.id, idx + 1)
    })
    return map
}

export function formatComboShortLabel(tags: readonly StyleLabComboTagLike[]): string {
    return tags
        .map(t => {
            const w = Math.round(t.weight * 100) / 100
            return w === 1 ? t.tag : `${t.tag} ${w}`
        })
        .join(' · ')
}

export function paginateList<T>(
    items: readonly T[],
    page: number,
    pageSize = STYLE_LAB_PAGE_SIZE,
): {
    readonly items: readonly T[]
    readonly page: number
    readonly totalPages: number
    readonly startIndex: number
} {
    const safeSize = Math.max(1, pageSize)
    const totalPages = Math.max(1, Math.ceil(items.length / safeSize))
    const clampedPage = Math.max(1, Math.min(totalPages, Math.floor(page) || 1))
    const startIndex = (clampedPage - 1) * safeSize
    return {
        items: items.slice(startIndex, startIndex + safeSize),
        page: clampedPage,
        totalPages,
        startIndex,
    }
}

export function describeDuelUndoResult(
    entry: DuelUndoEntry | null,
    displayNumbers: ReadonlyMap<string, number>,
): string {
    if (!entry) return ''
    if (entry.result === null) return '방금 건너뜀'
    if (entry.result === 0.5) return '방금 비슷함'
    const winnerId = entry.result === 1 ? entry.pair[0] : entry.pair[1]
    const num = displayNumbers.get(winnerId)
    return num ? `방금 조합 ${num} 승` : '방금 판정 완료'
}
