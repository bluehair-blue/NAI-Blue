import { useCallback } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useWorkbenchAction } from './PageFrame'
import { ShortcutBadge } from './ShortcutBadge'

export interface PaginatedSlice<T> {
    readonly items: readonly T[]
    readonly page: number
    readonly pages: number
    readonly total: number
}

/** Slices a list for a caller-supplied page size (page size rules belong to ADR-022). */
export function paginateList<T>(list: readonly T[], page: number, pageSize: number): PaginatedSlice<T> {
    const safeSize = Math.max(1, Math.floor(pageSize))
    const pages = Math.max(1, Math.ceil(list.length / safeSize))
    const current = Math.max(1, Math.min(pages, Math.round(page) || 1))
    return {
        items: list.slice((current - 1) * safeSize, current * safeSize),
        page: current,
        pages,
        total: list.length,
    }
}

export interface PagerProps {
    readonly page: number
    readonly pages: number
    readonly onPageChange: (nextPage: number) => void
    /** Optional zone id to dim badges when outside that zone; defaults to shared center-pager binding. */
    readonly zoneId?: string
    readonly className?: string
}

/**
 * Page-size-agnostic pager component.
 * Automatically binds `pager.prev` (default Ctrl+←) and `pager.next` (default Ctrl+→)
 * when focus is inside a center section (disabled while typing inside editable fields).
 */
export function Pager({ page, pages, onPageChange, zoneId, className }: PagerProps) {
    const goPrev = useCallback(() => {
        if (page <= 1) return false
        onPageChange(page - 1)
        return true
    }, [page, onPageChange])

    const goNext = useCallback(() => {
        if (page >= pages) return false
        onPageChange(page + 1)
        return true
    }, [page, pages, onPageChange])

    useWorkbenchAction({
        actionId: 'pager.prev',
        blockId: zoneId ?? 'center-pager',
        when: () => pages > 1 && page > 1,
        run: goPrev,
    })

    useWorkbenchAction({
        actionId: 'pager.next',
        blockId: zoneId ?? 'center-pager',
        when: () => pages > 1 && page < pages,
        run: goNext,
    })

    if (pages <= 1) return null

    return (
        <div className={cn('nb-pager', className)} role="navigation" aria-label="페이지 이동">
            <button
                type="button"
                tabIndex={-1}
                className="nb-pager-btn"
                aria-disabled={page <= 1 ? 'true' : undefined}
                aria-label="이전 페이지"
                onClick={() => { if (page > 1) onPageChange(page - 1) }}
            >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                <ShortcutBadge actionId="pager.prev" zoneOnly={zoneId} />
            </button>
            <span className="nb-pager-at">
                <b>{page.toLocaleString('ko-KR')}</b> / {pages.toLocaleString('ko-KR')}
            </span>
            <button
                type="button"
                tabIndex={-1}
                className="nb-pager-btn"
                aria-disabled={page >= pages ? 'true' : undefined}
                aria-label="다음 페이지"
                onClick={() => { if (page < pages) onPageChange(page + 1) }}
            >
                <ShortcutBadge actionId="pager.next" zoneOnly={zoneId} />
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
        </div>
    )
}
