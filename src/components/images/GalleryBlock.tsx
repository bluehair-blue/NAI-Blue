import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Image as ImageIcon, LayoutGrid, List, Plus } from 'lucide-react'
import type {
    GalleryContentMode,
    GalleryGridCols,
    GalleryViewMode,
} from '@/domain/workbench/types'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { Pager, paginateList } from '@/components/workbench/Pager'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'

export interface GallerySceneCardItem {
    readonly id: string
    readonly name: string
    readonly folderName: string
    readonly coverUrl: string | null
    readonly livePreviewUrl: string | null
    readonly isGenerating: boolean
    readonly shotCount: number
    readonly linkLabels: readonly string[]
    readonly paramsSummary: string
}

export interface GalleryBlockProps {
    readonly folderName: string
    readonly folderBreadcrumb: string
    readonly scenes: readonly GallerySceneCardItem[]
    readonly activeSceneId: string | null
    readonly viewMode: GalleryViewMode
    readonly galleryMode: GalleryContentMode
    readonly galleryCols: GalleryGridCols
    readonly sheetOpen: boolean
    readonly onViewModeChange: (next: GalleryViewMode) => void
    readonly onGalleryModeChange: (next: GalleryContentMode) => void
    readonly onGalleryColsChange: (next: GalleryGridCols) => void
    readonly onSelectScene: (sceneId: string, openSheet?: boolean) => void
    readonly onOpenHistory: (sceneId: string) => void
    readonly onNewScene: () => void
    readonly onRenameScene: (sceneId: string) => void
    readonly onStepFolder: (delta: -1 | 1) => void
    readonly onCloseSheet: () => void
}

const PAGE_SIZE_BY_COLS: Readonly<Record<GalleryGridCols, number>> = {
    2: 12,
    4: 24,
    8: 48,
}

function formatLinkSummary(labels: readonly string[]): { readonly line: string; readonly full: string } {
    if (labels.length === 0) return { line: '', full: '' }
    const full = labels.join(' · ')
    if (labels.length <= 2) return { line: full, full }
    return { line: `${labels[0]} · ${labels[1]} +${labels.length - 2}`, full }
}

export function GalleryBlock({
    folderName,
    folderBreadcrumb,
    scenes,
    activeSceneId,
    viewMode,
    galleryMode,
    galleryCols,
    sheetOpen,
    onViewModeChange,
    onGalleryModeChange,
    onGalleryColsChange,
    onSelectScene,
    onOpenHistory,
    onNewScene,
    onRenameScene,
    onStepFolder,
    onCloseSheet,
}: GalleryBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const [page, setPage] = useState(1)
    const [hasMoreBelow, setHasMoreBelow] = useState(false)

    const pageSize = viewMode === 'list' ? 24 : PAGE_SIZE_BY_COLS[galleryCols]
    const slice = useMemo(() => paginateList(scenes, page, pageSize), [scenes, page, pageSize])

    useEffect(() => {
        if (page !== slice.page) setPage(slice.page)
    }, [page, slice.page])

    // Sync bottom-center scroll cue visibility when content overflows vertically.
    const updateScrollCue = useCallback(() => {
        const el = scrollRef.current
        if (!el) {
            setHasMoreBelow(false)
            return
        }
        setHasMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 12)
    }, [])

    useEffect(() => {
        updateScrollCue()
        const el = scrollRef.current
        if (!el || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(updateScrollCue)
        observer.observe(el)
        return () => observer.disconnect()
    }, [updateScrollCue, slice.items.length, galleryCols, viewMode, galleryMode])

    const focusGallery = useCallback(() => {
        scrollRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'gallery',
        title: '이미지',
        slot: 'main',
        page: 'images',
        home: true,
        ref: blockRef,
        onFocus: focusGallery,
        canLeave: () => sheetOpen,
        onLeave: () => {
            if (!sheetOpen) return false
            onCloseSheet()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.newScene',
        blockId: 'gallery',
        page: 'images',
        run: () => {
            onNewScene()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.toggleView',
        blockId: 'gallery',
        page: 'images',
        run: () => {
            onViewModeChange(viewMode === 'grid' ? 'list' : 'grid')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.toggleMode',
        blockId: 'gallery',
        page: 'images',
        run: () => {
            onGalleryModeChange(galleryMode === 'scenes' ? 'images' : 'scenes')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.prevFolder',
        blockId: 'gallery',
        page: 'images',
        run: () => {
            onStepFolder(-1)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.nextFolder',
        blockId: 'gallery',
        page: 'images',
        run: () => {
            onStepFolder(1)
            return true
        },
    })

    const handleGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (galleryMode !== 'scenes' || slice.items.length === 0) return
        const currentIdx = Math.max(0, slice.items.findIndex(item => item.id === activeSceneId))
        const stepCols = viewMode === 'list' ? 1 : galleryCols

        if (event.key === 'ArrowRight') {
            event.preventDefault()
            const next = slice.items[Math.min(slice.items.length - 1, currentIdx + 1)]
            if (next) onSelectScene(next.id, false)
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault()
            const next = slice.items[Math.max(0, currentIdx - 1)]
            if (next) onSelectScene(next.id, false)
        } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            const next = slice.items[Math.min(slice.items.length - 1, currentIdx + stepCols)]
            if (next) onSelectScene(next.id, false)
        } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            const next = slice.items[Math.max(0, currentIdx - stepCols)]
            if (next) onSelectScene(next.id, false)
        } else if (event.key === 'Enter') {
            event.preventDefault()
            const target = slice.items[currentIdx]
            if (target) onSelectScene(target.id, true)
        } else if (event.key === 'F2') {
            event.preventDefault()
            const target = slice.items[currentIdx]
            if (target) onRenameScene(target.id)
        }
    }

    const scrollDownOneStep = () => {
        const el = scrollRef.current
        if (!el) return
        el.scrollBy({ top: Math.max(240, Math.round(el.clientHeight * 0.72)), behavior: 'smooth' })
    }

    return (
        <main
            ref={blockRef}
            data-block="gallery"
            className="nb-gallery-block"
            aria-label="이미지 갤러리"
            tabIndex={-1}
        >
            <div className="nb-gallery-head">
                <ZoneHead title="이미지" zoneId="gallery" slot="main" />
                {folderBreadcrumb && (
                    <span className="truncate text-xs text-muted-foreground" title={folderBreadcrumb}>
                        {folderBreadcrumb} ›
                    </span>
                )}
                <b className="nb-gallery-folder" title={folderName}>{folderName}</b>
                <span className="inline-flex items-center gap-1">
                    <ShortcutBadge actionId="gallery.prevFolder" zoneOnly="gallery" />
                    <ShortcutBadge actionId="gallery.nextFolder" zoneOnly="gallery" />
                </span>
                <span className="nb-gallery-meta">{scenes.length.toLocaleString('ko-KR')}개 씬</span>

                <div className="ml-auto flex flex-wrap items-center gap-2.5">
                    <SwitchControl
                        ariaLabel="갤러리 보기 대상"
                        value={galleryMode}
                        onChange={onGalleryModeChange}
                        actionId="gallery.toggleMode"
                        zoneOnly="gallery"
                        options={[
                            { value: 'scenes', label: '씬' },
                            { value: 'images', label: '이미지' },
                        ]}
                    />

                    <button
                        type="button"
                        className="nb-act min-h-8 px-3 text-sm"
                        onClick={onNewScene}
                    >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>새 씬</span>
                        <ShortcutBadge actionId="gallery.newScene" zoneOnly="gallery" />
                    </button>

                    <div className="nb-switch" role="radiogroup" aria-label="배치 방식">
                        <button
                            type="button"
                            role="radio"
                            aria-checked={viewMode === 'grid'}
                            aria-label="카드 보기"
                            data-current={viewMode === 'grid' ? 'true' : undefined}
                            className="nb-switch-opt px-2"
                            onClick={() => onViewModeChange('grid')}
                        >
                            <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            role="radio"
                            aria-checked={viewMode === 'list'}
                            aria-label="목록 보기"
                            data-current={viewMode === 'list' ? 'true' : undefined}
                            className="nb-switch-opt px-2"
                            onClick={() => onViewModeChange('list')}
                        >
                            <List className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <ShortcutBadge actionId="gallery.toggleView" zoneOnly="gallery" />
                    </div>
                </div>
            </div>

            <div className="nb-gallery-stage" data-more={hasMoreBelow ? 'true' : undefined}>
                {galleryMode === 'scenes' && viewMode === 'grid' && (
                    <div className="nb-cols-float">
                        <div className="nb-cols-toggle" role="radiogroup" aria-label="한 줄당 카드 개수">
                            {([2, 4, 8] as const).map(col => (
                                <button
                                    key={col}
                                    type="button"
                                    role="radio"
                                    aria-checked={galleryCols === col}
                                    data-current={galleryCols === col ? 'true' : undefined}
                                    onClick={() => onGalleryColsChange(col)}
                                >
                                    {col}
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {galleryMode === 'images' ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                        <ImageIcon className="h-10 w-10 text-muted-foreground/60" aria-hidden="true" />
                        <p className="text-base font-semibold text-foreground">이미지 보기는 6단계에서 연결돼요</p>
                        <p className="max-w-md text-sm text-muted-foreground">
                            지금은 씬 보기에서 씬을 고르거나 기록(Alt+S)으로 생성된 이미지를 확인할 수 있어요.
                        </p>
                        <button
                            type="button"
                            className="nb-act min-h-9 px-3.5"
                            onClick={() => onGalleryModeChange('scenes')}
                        >
                            <span>씬 보기로 돌아가기</span>
                        </button>
                    </div>
                ) : (
                    <div
                        ref={scrollRef}
                        tabIndex={0}
                        className="nb-gallery-grid"
                        data-view={viewMode}
                        data-cols={galleryCols}
                        style={{ ['--cols' as string]: galleryCols }}
                        onScroll={updateScrollCue}
                        onKeyDown={handleGridKeyDown}
                    >
                        {slice.items.length === 0 ? (
                            <div className="col-span-full flex flex-col items-start gap-3 py-8">
                                <p className="text-base font-medium text-foreground">이 폴더에 씬이 아직 없어요.</p>
                                <button type="button" className="nb-primary h-10 px-4 text-sm" onClick={onNewScene}>
                                    <Plus className="h-4 w-4" aria-hidden="true" />
                                    <span>첫 씬 만들기</span>
                                    <ShortcutBadge actionId="gallery.newScene" zoneOnly="gallery" />
                                </button>
                            </div>
                        ) : viewMode === 'list' ? (
                            slice.items.map(scene => {
                                const links = formatLinkSummary(scene.linkLabels)
                                const displayImg = scene.livePreviewUrl ?? scene.coverUrl
                                return (
                                    <div
                                        key={scene.id}
                                        role="button"
                                        tabIndex={-1}
                                        data-current={scene.id === activeSceneId ? 'true' : undefined}
                                        className="nb-scene-row"
                                        onClick={() => onSelectScene(scene.id, true)}
                                    >
                                        <div className="nb-scene-shot w-10">
                                            {displayImg ? (
                                                <img src={displayImg} alt={scene.name} loading="lazy" />
                                            ) : (
                                                <ImageIcon className="h-4 w-4 text-muted-foreground/50" aria-hidden="true" />
                                            )}
                                        </div>
                                        <div className="min-w-0">
                                            <p className="truncate font-semibold text-foreground">{scene.name}</p>
                                            <p className="truncate text-xs text-muted-foreground">{scene.folderName}</p>
                                        </div>
                                        <span className="truncate text-sm text-muted-foreground" title={links.full}>
                                            {links.line || '연결 없음'}
                                        </span>
                                        <span className="truncate font-mono text-xs text-muted-foreground">
                                            {scene.paramsSummary}
                                        </span>
                                        <button
                                            type="button"
                                            className="nb-act min-h-7 justify-center px-2 font-mono text-xs"
                                            onClick={(event) => {
                                                event.stopPropagation()
                                                onOpenHistory(scene.id)
                                            }}
                                        >
                                            {scene.shotCount}장
                                        </button>
                                    </div>
                                )
                            })
                        ) : (
                            slice.items.map(scene => {
                                const links = formatLinkSummary(scene.linkLabels)
                                const displayImg = scene.livePreviewUrl ?? scene.coverUrl
                                return (
                                    <div
                                        key={scene.id}
                                        role="button"
                                        tabIndex={-1}
                                        data-scene-card={scene.id}
                                        data-current={scene.id === activeSceneId ? 'true' : undefined}
                                        data-generating={scene.isGenerating ? 'true' : undefined}
                                        className="nb-scene-card"
                                        onClick={() => onSelectScene(scene.id, true)}
                                    >
                                        <div className="nb-scene-shot">
                                            {displayImg ? (
                                                <img src={displayImg} alt={scene.name} loading="lazy" />
                                            ) : (
                                                <ImageIcon className="h-8 w-8 text-muted-foreground/50" aria-hidden="true" />
                                            )}
                                            {/* Phase 8 visual selection slot placeholder (non-interactive in Phase 5). */}
                                            <span className="nb-scene-pick-slot" aria-hidden="true" />
                                            {scene.shotCount > 0 && (
                                                <button
                                                    type="button"
                                                    tabIndex={-1}
                                                    className="nb-shot-count"
                                                    title={`${scene.name} 기록 ${scene.shotCount}장 열기`}
                                                    onClick={(event) => {
                                                        event.stopPropagation()
                                                        onOpenHistory(scene.id)
                                                    }}
                                                >
                                                    {scene.shotCount}
                                                </button>
                                            )}
                                        </div>
                                        <b className="nb-scene-title" title={scene.name}>{scene.name}</b>
                                        <span
                                            className="nb-scene-links"
                                            title={links.full || undefined}
                                        >
                                            {links.line || '\u00A0'}
                                        </span>
                                    </div>
                                )
                            })
                        )}
                    </div>
                )}

                {hasMoreBelow && galleryMode === 'scenes' && (
                    <button
                        type="button"
                        aria-label="아래 씬 더 보기"
                        className="nb-scroll-cue"
                        onClick={scrollDownOneStep}
                    >
                        <span className="nb-scroll-tri" aria-hidden="true" />
                    </button>
                )}
            </div>

            {galleryMode === 'scenes' && slice.pages > 1 && (
                <div className="nb-gallery-foot">
                    <Pager page={slice.page} pages={slice.pages} onPageChange={setPage} zoneId="gallery" />
                </div>
            )}
        </main>
    )
}
