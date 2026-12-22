import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Ban, ChevronLeft, ChevronRight, Image as ImageIcon, Maximize2, Minimize2, MoreHorizontal, Sparkles, Undo2, X } from 'lucide-react'
import type { WorkbenchRefKind } from '@/domain/workbench/types'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { Pager, paginateList } from '@/components/workbench/Pager'
import { SafeThumbImage } from '@/components/workbench/SafeThumbImage'
import { OverflowItem, overflowNote, OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import {
    getKeyboardMenuAnchor,
    type ImageContextMenuTarget,
} from './ImageContextMenu'

export type HistoryScopeMode = 'scene' | 'queue'

export interface HistoryShotViewItem {
    readonly id: string
    readonly fileName: string
    readonly thumbUrl: string | null
    readonly fullUrl: string | null
    readonly width: number
    readonly height: number
    readonly seed: number | null
    readonly model: string
    readonly createdAt: number
    readonly prompt: string
    readonly negativePrompt: string
    readonly matchesEditor: boolean
    readonly excluded?: boolean
    readonly pairLabel?: string | null
}

export interface HistoryBlockProps {
    readonly open: boolean
    readonly sceneName: string
    readonly historyScope?: HistoryScopeMode
    readonly onHistoryScopeChange?: (next: HistoryScopeMode) => void
    readonly shots: readonly HistoryShotViewItem[]
    readonly activeShotId: string | null
    readonly canOpenFolder?: boolean
    readonly onSelectShot: (shotId: string) => void
    readonly onLoadSettings: (shotId: string) => void
    readonly onApplySeed: (seed: number) => void
    readonly onSendToReference: (shotId: string, kind: WorkbenchRefKind) => void
    readonly supportsPreciseRef?: boolean
    readonly supportsVibeRef?: boolean
    readonly activeModelName?: string
    readonly onToggleExcludeShot?: (shotId: string) => void
    readonly onOpenImageContextMenu?: (target: ImageContextMenuTarget) => void
    readonly onStepScene: (delta: -1 | 1) => void
    readonly onClose: () => void
}

const ALL_VIEW_PAGE_SIZE = 24
const STRIP_PAGE_SIZE = 32
const DRAG_PAN_THRESHOLD_PX = 4
const HISTORY_LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_LIMIT_PX = 10

export function HistoryBlock({
    open,
    sceneName,
    historyScope = 'scene',
    onHistoryScopeChange,
    shots,
    activeShotId,
    canOpenFolder = false,
    onSelectShot,
    onLoadSettings,
    onApplySeed,
    onSendToReference,
    supportsPreciseRef = true,
    supportsVibeRef = true,
    activeModelName,
    onToggleExcludeShot,
    onOpenImageContextMenu,
    onStepScene,
    onClose,
}: HistoryBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const stageRef = useRef<HTMLDivElement | null>(null)
    const imgRef = useRef<HTMLImageElement | null>(null)
    const swallowContextMenuUntilRef = useRef(0)
    const suppressClickUntilRef = useRef(0)
    const longPressRef = useRef<{
        timer: number | null
        startX: number
        startY: number
    }>({ timer: null, startX: 0, startY: 0 })
    const [viewMode, setViewMode] = useState<'one' | 'all'>('one')
    const [actualSize, setActualSize] = useState(false)
    const [panning, setPanning] = useState(false)
    const [page, setPage] = useState(1)
    const dragRef = useRef<{
        active: boolean
        moved: boolean
        startX: number
        startY: number
        scrollLeft: number
        scrollTop: number
    }>({ active: false, moved: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 })

    const currentIndex = useMemo(() => {
        if (shots.length === 0) return -1
        const found = shots.findIndex(s => s.id === activeShotId)
        return found >= 0 ? found : 0
    }, [shots, activeShotId])

    const currentShot = currentIndex >= 0 ? shots[currentIndex] : null
    const pageSize = viewMode === 'all' ? ALL_VIEW_PAGE_SIZE : STRIP_PAGE_SIZE
    const slice = useMemo(() => paginateList(shots, page, pageSize), [shots, page, pageSize])

    useEffect(() => {
        if (!open) setActualSize(false)
    }, [open])

    useEffect(() => {
        setActualSize(false)
    }, [activeShotId])

    // Auto-select newly arrived top shot while History is open on the same scene/scope.
    const prevShotsHeadRef = useRef<{ readonly scopeKey: string; readonly firstId: string | null; readonly count: number }>({
        scopeKey: `${historyScope}:${sceneName}`,
        firstId: shots[0]?.id ?? null,
        count: shots.length,
    })
    const onSelectShotRef = useRef(onSelectShot)
    onSelectShotRef.current = onSelectShot
    useEffect(() => {
        const scopeKey = `${historyScope}:${sceneName}`
        const firstId = shots[0]?.id ?? null
        const prev = prevShotsHeadRef.current
        if (
            open
            && prev.scopeKey === scopeKey
            && firstId !== null
            && firstId !== prev.firstId
            && shots.length > prev.count
        ) {
            setPage(1)
            onSelectShotRef.current(firstId)
        }
        prevShotsHeadRef.current = { scopeKey, firstId, count: shots.length }
    }, [open, historyScope, sceneName, shots])

    const focusHistory = useCallback(() => {
        blockRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'history',
        title: '기록',
        slot: 'side',
        page: 'images',
        ref: blockRef,
        onFocus: focusHistory,
        canLeave: () => open,
        onLeave: () => {
            if (!open) return false
            onClose()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'history.toggleView',
        blockId: 'history',
        page: 'images',
        when: () => open,
        run: () => {
            setViewMode(prev => (prev === 'one' ? 'all' : 'one'))
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'history.toggleZoom',
        blockId: 'history',
        page: 'images',
        when: () => open && viewMode === 'one' && Boolean(currentShot),
        run: () => {
            setActualSize(prev => !prev)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'history.applySeed',
        blockId: 'history',
        page: 'images',
        when: () => open && currentShot?.seed !== null && currentShot?.seed !== undefined,
        run: () => {
            if (currentShot?.seed !== null && currentShot?.seed !== undefined) {
                onApplySeed(currentShot.seed)
                return true
            }
            return false
        },
    })

    const cancelLongPress = useCallback(() => {
        if (longPressRef.current.timer !== null) {
            window.clearTimeout(longPressRef.current.timer)
            longPressRef.current.timer = null
        }
    }, [])

    useEffect(() => () => cancelLongPress(), [cancelLongPress])

    const openMenuForShot = useCallback((
        shot: HistoryShotViewItem,
        coords: { readonly x: number; readonly y: number },
    ) => {
        if (!onOpenImageContextMenu) return
        onSelectShot(shot.id)
        onOpenImageContextMenu({
            anchorImageId: shot.id,
            selectedImageIds: [shot.id],
            hasMetadata: Boolean(shot.prompt || shot.negativePrompt || shot.model || shot.seed !== null),
            hasSeed: shot.seed !== null,
            canOpenFolder,
            canExportToGallery: true,
            openerActionId: 'history.contextMenu',
            x: coords.x,
            y: coords.y,
        })
    }, [onOpenImageContextMenu, onSelectShot, canOpenFolder])

    const startShotLongPress = useCallback((
        shot: HistoryShotViewItem,
        event: React.TouchEvent,
    ) => {
        if (!onOpenImageContextMenu || event.touches.length !== 1) return
        const touch = event.touches[0]
        cancelLongPress()
        longPressRef.current = {
            startX: touch.clientX,
            startY: touch.clientY,
            timer: window.setTimeout(() => {
                longPressRef.current.timer = null
                suppressClickUntilRef.current = Date.now() + 450
                swallowContextMenuUntilRef.current = Date.now() + 650
                openMenuForShot(shot, { x: touch.clientX, y: touch.clientY })
            }, HISTORY_LONG_PRESS_MS),
        }
    }, [onOpenImageContextMenu, cancelLongPress, openMenuForShot])

    const moveShotLongPress = useCallback((event: React.TouchEvent) => {
        if (longPressRef.current.timer === null || event.touches.length !== 1) return
        const touch = event.touches[0]
        const dx = touch.clientX - longPressRef.current.startX
        const dy = touch.clientY - longPressRef.current.startY
        if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_LIMIT_PX) {
            cancelLongPress()
        }
    }, [cancelLongPress])

    useWorkbenchAction({
        actionId: 'history.toggleScope',
        blockId: 'history',
        page: 'images',
        when: () => open && Boolean(onHistoryScopeChange),
        run: () => {
            onHistoryScopeChange?.(historyScope === 'scene' ? 'queue' : 'scene')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'history.excludeResult',
        blockId: 'history',
        page: 'images',
        when: () => open && historyScope === 'queue' && Boolean(currentShot) && Boolean(onToggleExcludeShot),
        run: () => {
            if (!currentShot || !onToggleExcludeShot) return false
            onToggleExcludeShot(currentShot.id)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'history.contextMenu',
        blockId: 'history',
        page: 'images',
        when: () => open && Boolean(currentShot) && Boolean(onOpenImageContextMenu),
        run: () => {
            if (!currentShot) return false
            swallowContextMenuUntilRef.current = Date.now() + 250
            openMenuForShot(currentShot, getKeyboardMenuAnchor(imgRef.current ?? stageRef.current))
            return true
        },
    })

    const toggleZoomAtPoint = (clientX?: number, clientY?: number) => {
        const stage = stageRef.current
        const img = imgRef.current
        if (!stage || !img) {
            setActualSize(prev => !prev)
            return
        }
        if (actualSize) {
            setActualSize(false)
            return
        }
        // Preserve cursor's relative image position when zooming from fit -> 1:1 original size.
        const imgRect = img.getBoundingClientRect()
        const relX = clientX !== undefined && imgRect.width > 0
            ? Math.max(0, Math.min(1, (clientX - imgRect.left) / imgRect.width))
            : 0.5
        const relY = clientY !== undefined && imgRect.height > 0
            ? Math.max(0, Math.min(1, (clientY - imgRect.top) / imgRect.height))
            : 0.5
        const stageRect = stage.getBoundingClientRect()
        const offsetX = clientX !== undefined ? clientX - stageRect.left : stageRect.width / 2
        const offsetY = clientY !== undefined ? clientY - stageRect.top : stageRect.height / 2

        setActualSize(true)
        requestAnimationFrame(() => {
            const natW = img.naturalWidth || img.offsetWidth
            const natH = img.naturalHeight || img.offsetHeight
            stage.scrollLeft = Math.max(0, natW * relX - offsetX)
            stage.scrollTop = Math.max(0, natH * relY - offsetY)
        })
    }

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (!open) return
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && currentShot && onOpenImageContextMenu) {
            event.preventDefault()
            event.stopPropagation()
            swallowContextMenuUntilRef.current = Date.now() + 250
            openMenuForShot(currentShot, getKeyboardMenuAnchor(imgRef.current ?? stageRef.current))
            return
        }
        if (event.key === 'ArrowRight' && shots.length > 0) {
            event.preventDefault()
            const next = shots[Math.min(shots.length - 1, currentIndex + 1)]
            if (next) onSelectShot(next.id)
        } else if (event.key === 'ArrowLeft' && shots.length > 0) {
            event.preventDefault()
            const prev = shots[Math.max(0, currentIndex - 1)]
            if (prev) onSelectShot(prev.id)
        } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            if (viewMode === 'one') onStepScene(-1)
            else if (shots.length > 0) {
                const prev = shots[Math.max(0, currentIndex - 4)]
                if (prev) onSelectShot(prev.id)
            }
        } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            if (viewMode === 'one') onStepScene(1)
            else if (shots.length > 0) {
                const next = shots[Math.min(shots.length - 1, currentIndex + 4)]
                if (next) onSelectShot(next.id)
            }
        } else if (
            event.key === 'Enter'
            && !event.ctrlKey
            && !event.metaKey
            && !event.altKey
            && !(event.target instanceof Element && event.target.closest('button, a, input, select, textarea'))
            && currentShot
        ) {
            event.preventDefault()
            if (viewMode === 'all') {
                setViewMode('one')
            } else {
                onLoadSettings(currentShot.id)
            }
        }
    }

    const handleStageMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
        if (!actualSize || event.button !== 0) return
        const stage = stageRef.current
        if (!stage) return
        dragRef.current = {
            active: true,
            moved: false,
            startX: event.clientX,
            startY: event.clientY,
            scrollLeft: stage.scrollLeft,
            scrollTop: stage.scrollTop,
        }
    }

    const handleStageMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
        const drag = dragRef.current
        const stage = stageRef.current
        if (!drag.active || !stage) return
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (!drag.moved && Math.hypot(dx, dy) >= DRAG_PAN_THRESHOLD_PX) {
            drag.moved = true
            setPanning(true)
        }
        if (drag.moved) {
            stage.scrollLeft = drag.scrollLeft - dx
            stage.scrollTop = drag.scrollTop - dy
        }
    }

    const handleStageMouseUp = () => {
        if (dragRef.current.active) {
            dragRef.current.active = false
            setPanning(false)
        }
    }

    return (
        <section
            ref={blockRef}
            data-block="history"
            data-open={open ? 'true' : 'false'}
            data-view={viewMode}
            tabIndex={-1}
            aria-label="생성 기록"
            className="nb-history-block"
            onKeyDown={handleKeyDown}
            onContextMenu={(event) => {
                if (Date.now() < swallowContextMenuUntilRef.current) {
                    event.preventDefault()
                }
            }}
        >
            <header className="nb-rec-head">
                <ZoneHead title="기록" zoneId="history" slot="side" />

                <div className="nb-rec-scene">
                    <button
                        type="button"
                        aria-label="이전 씬"
                        data-icon-only="true"
                        className="nb-act min-h-7"
                        onClick={() => onStepScene(-1)}
                    >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <b title={sceneName}>
                        {sceneName}
                    </b>
                    <button
                        type="button"
                        aria-label="다음 씬"
                        data-icon-only="true"
                        className="nb-act min-h-7"
                        onClick={() => onStepScene(1)}
                    >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <span className="text-xs text-muted-foreground whitespace-nowrap">
                        {shots.length > 0 ? `${currentIndex + 1} / ${shots.length}` : '0장'}
                    </span>
                </div>

                <OverflowRow label="기록">
                    {onHistoryScopeChange && (
                        <SwitchControl<HistoryScopeMode>
                            ariaLabel="기록 범위"
                            value={historyScope}
                            onChange={onHistoryScopeChange}
                            actionId="history.toggleScope"
                            zoneOnly="history"
                            options={[
                                { value: 'scene', label: '이 씬' },
                                { value: 'queue', label: '대기열 결과' },
                            ]}
                        />
                    )}
                    <SwitchControl
                        ariaLabel="기록 보기 방식"
                        value={viewMode}
                        onChange={setViewMode}
                        actionId="history.toggleView"
                        zoneOnly="history"
                        options={[
                            { value: 'one', label: '한 장' },
                            { value: 'all', label: '전체' },
                        ]}
                    />
                    <OverflowItem key="close" keep={9}>
                        <button
                            type="button"
                            className="nb-act text-xs"
                            onClick={onClose}
                        >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>닫기</span>
                            <kbd className="nb-kbd">Esc</kbd>
                        </button>
                    </OverflowItem>
                </OverflowRow>
            </header>

            {viewMode === 'one' && (
                <>
                    <div
                        ref={stageRef}
                        className="nb-rec-stage"
                        data-empty={!currentShot ? 'true' : undefined}
                        data-actual={actualSize ? 'true' : undefined}
                        data-panning={panning ? 'true' : undefined}
                        onMouseDown={handleStageMouseDown}
                        onMouseMove={handleStageMouseMove}
                        onMouseUp={handleStageMouseUp}
                        onMouseLeave={handleStageMouseUp}
                    >
                        {currentShot ? (
                            <SafeThumbImage
                                imgRef={imgRef}
                                src={currentShot.fullUrl ?? currentShot.thumbUrl}
                                alt={currentShot.fileName}
                                fallbackSize="stage"
                                fallbackLabel="이미지 파일을 불러올 수 없어요"
                                draggable={false}
                                onClick={(event) => {
                                    if (Date.now() < suppressClickUntilRef.current) return
                                    if (dragRef.current.moved) {
                                        dragRef.current.moved = false
                                        return
                                    }
                                    toggleZoomAtPoint(event.clientX, event.clientY)
                                }}
                                onTouchStart={event => startShotLongPress(currentShot, event)}
                                onTouchMove={moveShotLongPress}
                                onTouchEnd={cancelLongPress}
                                onTouchCancel={cancelLongPress}
                                onContextMenu={(event) => {
                                    if (!currentShot || !onOpenImageContextMenu) return
                                    event.preventDefault()
                                    if (Date.now() < swallowContextMenuUntilRef.current) return
                                    openMenuForShot(currentShot, { x: event.clientX, y: event.clientY })
                                }}
                            />
                        ) : (
                            <div className="m-auto flex flex-col items-center gap-2 text-muted-foreground">
                                <ImageIcon className="h-10 w-10 opacity-45" aria-hidden="true" />
                                <span className="text-sm">아직 이 씬의 생성 기록이 없어요.</span>
                            </div>
                        )}
                    </div>

                    {currentShot && (
                        <div className="nb-rec-info">
                            {currentShot.excluded && (
                                <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-destructive/15 px-2 py-0.5 text-xs font-semibold text-destructive">
                                    제외됨 (다시 생성 대기)
                                </span>
                            )}

                            <OverflowRow label="이 이미지">
                                {overflowNote([
                                    currentShot.pairLabel,
                                    `${currentShot.width}×${currentShot.height}`,
                                    currentShot.seed !== null ? `seed ${currentShot.seed}` : null,
                                    currentShot.model,
                                ].filter(Boolean).join(' · '))}
                                {historyScope === 'queue' && onToggleExcludeShot && (
                                    <button
                                        type="button"
                                        className="nb-act text-xs"
                                        data-current={currentShot.excluded ? 'true' : undefined}
                                        onClick={() => onToggleExcludeShot(currentShot.id)}
                                    >
                                        {currentShot.excluded ? (
                                            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                                        ) : (
                                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                                        )}
                                        <span>{currentShot.excluded ? '제외 해제' : '제외'}</span>
                                        <ShortcutBadge actionId="history.excludeResult" zoneOnly="history" />
                                    </button>
                                )}

                                <button
                                    type="button"
                                    className="nb-act text-xs"
                                    onClick={() => toggleZoomAtPoint()}
                                >
                                    {actualSize ? (
                                        <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    ) : (
                                        <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                    <span>{actualSize ? '화면 맞춤' : '원본 크기(1:1)'}</span>
                                    <ShortcutBadge actionId="history.toggleZoom" zoneOnly="history" />
                                </button>

                                {currentShot.seed !== null && (
                                    <button
                                        type="button"
                                        className="nb-act text-xs"
                                        onClick={() => onApplySeed(currentShot.seed!)}
                                    >
                                        <span>이 시드 적용</span>
                                        <ShortcutBadge actionId="history.applySeed" zoneOnly="history" />
                                    </button>
                                )}

                                <div className="inline-flex items-center gap-1.5 rounded-md bg-card px-2 py-0.5">
                                    <span className="px-0.5 text-xs text-muted-foreground">레퍼런스로:</span>
                                    <button
                                        type="button"
                                        className="nb-act min-h-7 text-xs"
                                        disabled={!supportsPreciseRef}
                                        title={!supportsPreciseRef ? `${activeModelName ?? '현재 모델'}에서는 Precise Reference를 지원하지 않아요` : undefined}
                                        onClick={() => onSendToReference(currentShot.id, 'precise')}
                                    >
                                        Precise
                                    </button>
                                    <button
                                        type="button"
                                        className="nb-act min-h-7 text-xs"
                                        disabled={!supportsVibeRef}
                                        title={!supportsVibeRef ? `${activeModelName ?? '현재 모델'}에서는 Vibe Transfer를 지원하지 않아요` : undefined}
                                        onClick={() => onSendToReference(currentShot.id, 'vibe')}
                                    >
                                        Vibe
                                    </button>
                                    <button
                                        type="button"
                                        className="nb-act min-h-7 text-xs"
                                        onClick={() => onSendToReference(currentShot.id, 'i2i')}
                                    >
                                        i2i
                                    </button>
                                </div>

                                {onOpenImageContextMenu && (
                                    <OverflowItem key="menu" keep={5}>
                                        <button
                                            type="button"
                                            className="nb-act text-xs"
                                            onClick={(event) => {
                                                const rect = event.currentTarget.getBoundingClientRect()
                                                openMenuForShot(currentShot, { x: rect.left, y: rect.bottom + 4 })
                                            }}
                                        >
                                            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                            <span>메뉴</span>
                                            <ShortcutBadge actionId="history.contextMenu" zoneOnly="history" />
                                        </button>
                                    </OverflowItem>
                                )}

                                {currentShot.matchesEditor ? (
                                    <span className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs font-semibold text-primary">
                                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                        현재 편집과 같음
                                    </span>
                                ) : (
                                    <button
                                        type="button"
                                        className="nb-primary h-8 px-3 text-xs"
                                        onClick={() => onLoadSettings(currentShot.id)}
                                    >
                                        <span>이 설정으로 편집</span>
                                        <kbd className="nb-kbd">Enter</kbd>
                                    </button>
                                )}
                            </OverflowRow>

                            {currentShot.prompt && (
                                <p className="w-full truncate text-xs text-muted-foreground" title={currentShot.prompt}>
                                    {currentShot.prompt}
                                </p>
                            )}
                        </div>
                    )}
                </>
            )}

            <div className={viewMode === 'all' ? 'nb-rec-grid' : 'nb-rec-strip'}>
                {slice.items.length === 0 ? (
                    <p className="col-span-full m-auto py-4 text-sm text-muted-foreground">기록이 없어요.</p>
                ) : (
                    slice.items.map(shot => (
                        <button
                            key={shot.id}
                            type="button"
                            data-current={shot.id === currentShot?.id ? 'true' : undefined}
                            data-excluded={shot.excluded ? 'true' : undefined}
                            className="nb-rec-shot"
                            style={shot.excluded ? { opacity: 0.48 } : undefined}
                            title={`${shot.pairLabel ? `${shot.pairLabel} · ` : ''}${shot.seed !== null ? `seed ${shot.seed}` : shot.fileName}${shot.excluded ? ' (제외됨)' : ''}`}
                            onClick={() => {
                                if (Date.now() < suppressClickUntilRef.current) return
                                onSelectShot(shot.id)
                                if (viewMode === 'all') setViewMode('one')
                            }}
                            onTouchStart={event => startShotLongPress(shot, event)}
                            onTouchMove={moveShotLongPress}
                            onTouchEnd={cancelLongPress}
                            onTouchCancel={cancelLongPress}
                            onContextMenu={(event) => {
                                if (!onOpenImageContextMenu) return
                                event.preventDefault()
                                if (Date.now() < swallowContextMenuUntilRef.current) return
                                openMenuForShot(shot, { x: event.clientX, y: event.clientY })
                            }}
                        >
                            <SafeThumbImage
                                src={shot.thumbUrl ?? shot.fullUrl}
                                alt={shot.fileName}
                                fallbackSize="compact"
                                loading="lazy"
                            />
                            {shot.excluded && (
                                <span
                                    className="absolute top-1 left-1 rounded bg-destructive px-1.5 py-0.5 text-[10px] font-bold text-destructive-foreground"
                                    title="제외됨"
                                >
                                    제외
                                </span>
                            )}
                            {shot.matchesEditor && (
                                <span className="nb-rec-match-dot" title="현재 편집과 같음">
                                    {viewMode === 'all' ? '일치' : ''}
                                </span>
                            )}
                        </button>
                    ))
                )}
            </div>

            {slice.pages > 1 && (
                <div className="flex justify-center pb-3">
                    <Pager page={slice.page} pages={slice.pages} onPageChange={setPage} zoneId="history" />
                </div>
            )}
        </section>
    )
}
