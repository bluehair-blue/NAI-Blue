import type { ReactNode } from 'react'
import { History, Pencil, X } from 'lucide-react'
import { SafeThumbImage } from '@/components/workbench/SafeThumbImage'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SplitHandle } from '@/components/workbench/SplitHandle'

export interface SheetHistoryThumb {
    readonly id: string
    readonly url: string | null
    readonly seed: number | null
}

export interface EditSheetProps {
    readonly open: boolean
    readonly kind: 'scene' | 'character'
    readonly boardOpen: boolean
    readonly historyOpen: boolean
    readonly title: string
    readonly fromProduction?: boolean
    readonly recentThumbs: readonly SheetHistoryThumb[]
    readonly activeHistoryImageId: string | null
    readonly totalShotCount: number
    readonly onWidthCommit: (width: number | null) => void
    readonly onRename: () => void
    readonly onSelectThumb: (imageId: string) => void
    readonly onDoubleClickThumb: (imageId: string) => void
    readonly onToggleHistory: () => void
    readonly onClose: () => void
    readonly children: ReactNode
}

export function EditSheet({
    open,
    kind,
    boardOpen,
    historyOpen,
    title,
    fromProduction = false,
    recentThumbs,
    activeHistoryImageId,
    totalShotCount,
    onWidthCommit,
    onRename,
    onSelectThumb,
    onDoubleClickThumb,
    onToggleHistory,
    onClose,
    children,
}: EditSheetProps) {
    return (
        <aside
            data-block="sheet"
            data-kind={kind}
            data-open={open ? 'true' : 'false'}
            data-board-open={boardOpen ? 'true' : undefined}
            aria-label={kind === 'character' ? '캐릭터 편집 시트' : '씬 편집 시트'}
            className="nb-sheet"
        >
            {open && (
                <SplitHandle
                    axis="vertical"
                    edge="right"
                    targetSelector=".nb-sheet"
                    cssVar="--sheet-set"
                    onCommit={onWidthCommit}
                    ariaLabel="편집 시트 너비 조절"
                />
            )}

            <header className="nb-sheet-head">
                <div className="nb-sheet-title-group">
                    <b className="nb-sheet-title" title={title}>{title}</b>
                    <button
                        type="button"
                        aria-label="이름 바꾸기"
                        data-testid="sheet-rename-btn"
                        className="nb-sheet-rename-btn"
                        onClick={onRename}
                    >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <small className="shrink-0 text-xs font-medium text-muted-foreground">
                        {kind === 'character' ? '캐릭터' : '씬'}
                    </small>
                </div>

                {fromProduction && (
                    <span className="nb-sheet-from">생산에서 엶 · Esc로 돌아가기</span>
                )}

                <div className="nb-sheet-head-right">
                    {kind === 'scene' && (
                        <>
                            <div className="nb-sheet-strip" aria-label="최근 생성 결과">
                                {recentThumbs.slice(0, 12).map(thumb => (
                                    <button
                                        key={thumb.id}
                                        type="button"
                                        data-current={thumb.id === activeHistoryImageId ? 'true' : undefined}
                                        className="nb-sheet-thumb"
                                        title={thumb.seed !== null ? `시드 ${thumb.seed} · 클릭해 기록 보기 / 더블클릭해 설정 불러오기` : '클릭해 기록 보기'}
                                        onClick={() => onSelectThumb(thumb.id)}
                                        onDoubleClick={() => onDoubleClickThumb(thumb.id)}
                                    >
                                        <SafeThumbImage src={thumb.url} alt="" fallbackSize="compact" loading="lazy" />
                                    </button>
                                ))}
                            </div>

                            <button
                                type="button"
                                className="nb-act shrink-0 min-h-8 px-2.5 text-xs"
                                data-current={historyOpen ? 'true' : undefined}
                                onClick={onToggleHistory}
                            >
                                <History className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>기록 {totalShotCount}</span>
                                <ShortcutBadge actionId="zone.side" />
                            </button>
                        </>
                    )}

                    <button
                        type="button"
                        aria-label="편집 시트 닫기"
                        className="nb-act shrink-0 min-h-8 px-2"
                        onClick={onClose}
                    >
                        <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                </div>
            </header>

            <div className="nb-sheet-body">
                {children}
            </div>
        </aside>
    )
}
