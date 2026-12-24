import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
    Check,
    ChevronDown,
    Copy,
    Download,
    Folder,
    FolderInput,
    HelpCircle,
    Menu,
    MoreHorizontal,
    Plus,
    Search,
    Trash2,
    Upload,
    X,
} from 'lucide-react'
import {
    PageMain,
    useFocusZone,
    useWorkbenchAction,
    ZoneHead,
} from '@/components/workbench/PageFrame'
import { Pager, paginateList } from '@/components/workbench/Pager'
import { OverflowItem, OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import type { WorkbenchPageId } from '@/domain/shortcuts/types'
import {
    computeMondrianLayout,
    findNextMondrianIndex,
    type MondrianEvenCols,
    type MondrianLayout,
} from '@/domain/workbench/mondrian-grid'
import { displayItemName } from '@/domain/workbench/item-name'
import { DEFAULT_LIBRARY_FOLDER_NAME } from '@/domain/workbench/types'
import { useJustifiedContainerWidth } from '@/hooks/useJustifiedContainerWidth'
import { isEditableTarget } from '@/lib/keyboard/shortcut-scope'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import type { LibraryItemKind } from '@/domain/workbench/library-json-codec'
import type { LibraryViewMode } from '@/hooks/useLibraryWorkbenchRuntime'

export interface LibraryListRowItem {
    readonly id: string
    readonly name: string
    readonly folder: string
    readonly summary: string
    readonly cover?: string
    readonly usedCount: number
    readonly badgeText?: string
}

export interface LibraryListBlockProps {
    readonly kind: LibraryItemKind
    readonly pageId: WorkbenchPageId
    readonly activeFolder: string
    readonly items: readonly LibraryListRowItem[]
    readonly activeItemId: string | null
    readonly viewMode: LibraryViewMode
    readonly searchQuery: string
    readonly page: number
    readonly selectedIds: ReadonlySet<string>
    readonly onSelectItem: (id: string) => void
    readonly onTapItem?: (id: string) => void
    readonly onOpenEditor: (id: string, target: 'prompt' | 'name') => void
    readonly mobileFoldersOpen?: boolean
    readonly onToggleMobileFolders?: () => void
    readonly mobileRemoteOpen?: boolean
    readonly onToggleMobileRemote?: () => void
    readonly mobileMoreTriggerRef?: RefObject<HTMLButtonElement | null>
    readonly onViewModeChange: (mode: LibraryViewMode) => void
    readonly onSearchChange: (q: string) => void
    readonly onPageChange: (page: number) => void
    readonly onSelectedIdsChange: (next: ReadonlySet<string>) => void
    readonly onNewItem: () => void
    readonly onMoveItems: (ids: readonly string[]) => void
    readonly onDuplicateItems: (ids: readonly string[]) => void
    readonly onTrashItems: (ids: readonly string[]) => void
    readonly onImportJsonFile: (file: File) => void
    readonly onExportJson: (ids?: readonly string[]) => void
}

const GUIDE_STEPS: Readonly<Record<LibraryItemKind, readonly { readonly title: string; readonly desc: string }[]>> = {
    preset: [
        { title: '폴더에서 찾기', desc: '왼쪽 폴더 목록에서 그림체·구도·조명 같은 묶음을 고르거나 `/`로 이름과 프롬프트를 찾아요.' },
        { title: '고르기 · 일괄 작업', desc: '`Space`나 `Ctrl+A`로 여러 프리셋을 골라 폴더 옮기기(`M`), 복제(`Ctrl+D`), 삭제(`Delete`)를 한꺼번에 할 수 있어요.' },
        { title: '고치기와 쓰는 곳 확인', desc: '`Enter`로 오른쪽 편집기에서 프롬프트와 UC를 고치고, `3 쓰는 곳`에서 연결된 씬과 캐릭터로 바로 이동해요.' },
    ],
    character: [
        { title: '캐릭터 만들고 프롬프트 조립', desc: '`Alt+N`으로 새 캐릭터를 만들고 1·2단계 통합 편집기에서 프리셋 연결과 `순서` 모드(`Alt+O`)를 자유롭게 다뤄요.' },
        { title: 'Precise Reference 연결', desc: '3단계에서 캐릭터 기준 이미지를 최대 10장까지 붙이고 모델별 강도·충실도·참조 타입을 조절해요.' },
        { title: '시험 생성과 대표 이미지 지정', desc: '4단계(`Alt+4`)에서 글로벌 베이스와 이 캐릭터만으로 1장을 시험 생성하고, 결과를 눌러 카드 대표 이미지로 지정해요.' },
    ],
}

/** Cuts a list into runs of the same badge without reordering it, so keyboard order stays the DOM order. */
function badgeRuns(items: readonly LibraryListRowItem[]) {
    const runs: { readonly badge: string; readonly items: LibraryListRowItem[] }[] = []
    for (const item of items) {
        const badge = item.badgeText ?? ''
        const last = runs[runs.length - 1]
        if (last && last.badge === badge) last.items.push(item)
        else runs.push({ badge, items: [item] })
    }
    return runs
}

export function LibraryListBlock({
    kind,
    pageId,
    activeFolder,
    items,
    activeItemId,
    viewMode,
    searchQuery,
    page,
    selectedIds,
    onSelectItem,
    onTapItem,
    onOpenEditor,
    mobileFoldersOpen = false,
    onToggleMobileFolders,
    mobileRemoteOpen = false,
    onToggleMobileRemote,
    mobileMoreTriggerRef,
    onViewModeChange,
    onSearchChange,
    onPageChange,
    onSelectedIdsChange,
    onNewItem,
    onMoveItems,
    onDuplicateItems,
    onTrashItems,
    onImportJsonFile,
    onExportJson,
}: LibraryListBlockProps) {
    const mainRef = useRef<HTMLElement | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const searchInputRef = useRef<HTMLInputElement | null>(null)
    const importInputRef = useRef<HTMLInputElement | null>(null)
    const moreBtnRef = useRef<HTMLButtonElement | null>(null)
    const moreMenuRef = useRef<HTMLDivElement | null>(null)
    const [guideOpen, setGuideOpen] = useState(false)
    const [moreMenuOpen, setMoreMenuOpen] = useState(false)
    const [coverAspects, setCoverAspects] = useState<Readonly<Record<string, number>>>({})

    const recordCoverAspect = useCallback((id: string, img: HTMLImageElement) => {
        if (!img.naturalWidth || !img.naturalHeight) return
        const ratio = img.naturalWidth / img.naturalHeight
        setCoverAspects(prev => {
            const existing = prev[id]
            if (existing !== undefined && Math.abs(existing - ratio) < 0.02) return prev
            return { ...prev, [id]: ratio }
        })
    }, [])

    useEffect(() => {
        if (!moreMenuOpen) return
        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target as Node | null
            if (!target) return
            if (moreMenuRef.current?.contains(target) || moreBtnRef.current?.contains(target)) return
            setMoreMenuOpen(false)
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing) return
            if (event.key === 'Escape') {
                event.preventDefault()
                setMoreMenuOpen(false)
                requestAnimationFrame(() => moreBtnRef.current?.focus())
            }
        }
        document.addEventListener('pointerdown', handlePointerDown, true)
        window.addEventListener('keydown', handleKeyDown, true)
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown, true)
            window.removeEventListener('keydown', handleKeyDown, true)
        }
    }, [moreMenuOpen])

    const isPreset = kind === 'preset'
    const title = isPreset ? '프리셋' : '캐릭터'
    const newLabel = isPreset ? '새 프리셋' : '새 캐릭터'
    const pageSize = viewMode === 'card' ? 16 : 24
    const paged = useMemo(() => paginateList(items, page, pageSize), [items, page, pageSize])

    const cardContainerWidth = useJustifiedContainerWidth(scrollRef, viewMode === 'card' && !isPreset)
    const cardEvenCols: MondrianEvenCols = cardContainerWidth >= 960 ? 4 : 2
    const cardMondrianGap = cardContainerWidth > 0 && cardContainerWidth < 460 ? 10 : 14

    const computeGroupMondrianLayout = useCallback((
        groupItems: readonly LibraryListRowItem[],
    ): MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly row: LibraryListRowItem }> => {
        if (viewMode !== 'card' || isPreset) return computeMondrianLayout([], cardEvenCols)
        return computeMondrianLayout(
            groupItems.map(row => ({
                id: row.id,
                // Coverless monogram cards default to 1:1 square; covered cards use measured natural aspect (fallback 2:3).
                aspectRatio: row.cover ? (coverAspects[row.id] ?? (832 / 1216)) : 1,
                row,
            })),
            cardEvenCols,
        )
    }, [viewMode, isPreset, coverAspects, cardEvenCols])

    // Group paged items by folder when viewing '전체'
    const groups = useMemo(() => {
        if (activeFolder !== 'ALL') {
            return [{ folder: activeFolder, items: paged.items }]
        }
        const byFolder = new Map<string, LibraryListRowItem[]>()
        for (const item of paged.items) {
            const key = item.folder || DEFAULT_LIBRARY_FOLDER_NAME
            const bucket = byFolder.get(key) ?? []
            bucket.push(item)
            byFolder.set(key, bucket)
        }
        return Array.from(byFolder.entries()).map(([folder, list]) => ({ folder, items: list }))
    }, [activeFolder, paged.items])

    // Compute per-group 2D Mondrian Composite Bento layouts + unified visual order for keyboard navigation.
    const {
        visualOrderItems,
        groupEntries,
        combinedLayout,
    } = useMemo(() => {
        const flatVisual: LibraryListRowItem[] = []
        const entries: Array<{
            readonly folder: string
            readonly items: readonly LibraryListRowItem[]
            readonly layout: MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly row: LibraryListRowItem }>
        }> = []
        const allBands: MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly row: LibraryListRowItem }>['bands'][number][] = []
        const allVisualCells: MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly row: LibraryListRowItem }>['visualItems'][number][] = []

        for (const group of groups) {
            const layout = computeGroupMondrianLayout(group.items)
            entries.push({ folder: group.folder, items: group.items, layout })
            if (viewMode === 'card' && !isPreset && layout.visualItems.length > 0) {
                for (const band of layout.bands) {
                    const nextBandIndex = allBands.length
                    const remappedModules = band.modules.map(mod => ({
                        ...mod,
                        cells: mod.cells.map(cell => {
                            const visualIndex = allVisualCells.length
                            const remapped = {
                                ...cell,
                                bandIndex: nextBandIndex,
                                visualIndex,
                            }
                            allVisualCells.push(remapped)
                            flatVisual.push(cell.item.row)
                            return remapped
                        }),
                    }))
                    allBands.push({
                        ...band,
                        bandIndex: nextBandIndex,
                        modules: remappedModules,
                    })
                }
            } else {
                for (const item of group.items) flatVisual.push(item)
            }
        }
        return {
            visualOrderItems: flatVisual,
            groupEntries: entries,
            combinedLayout: {
                cols: cardEvenCols,
                isUniform: allBands.every(b => b.isUniform),
                uniformOrientation: null,
                bands: allBands,
                visualItems: allVisualCells,
            } satisfies MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly row: LibraryListRowItem }>,
        }
    }, [groups, computeGroupMondrianLayout, viewMode, isPreset, cardEvenCols])

    const targetIdsForAction = (): readonly string[] => {
        if (selectedIds.size > 0) return Array.from(selectedIds)
        return activeItemId ? [activeItemId] : []
    }

    useFocusZone({
        id: 'lib-list',
        title,
        slot: 'main',
        page: pageId,
        home: true,
        ref: mainRef,
        onFocus: () => {
            const current = activeItemId
                ? mainRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(activeItemId)}"]`)
                : null
            if (current) current.focus()
            else mainRef.current?.focus()
        },
        onLeave: () => {
            if (guideOpen) {
                setGuideOpen(false)
                return true
            }
            if (searchQuery) {
                onSearchChange('')
                return true
            }
            if (selectedIds.size > 0) {
                onSelectedIdsChange(new Set())
                return true
            }
            workbenchFocusRegistry.goToZone('lib-folders', false)
            return true
        },
        canLeave: () => true,
    })

    useWorkbenchAction({
        actionId: 'lib.newItem',
        blockId: 'lib-list',
        page: pageId,
        run: () => {
            onNewItem()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.search',
        blockId: 'lib-list',
        page: pageId,
        run: () => {
            searchInputRef.current?.focus()
            searchInputRef.current?.select()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.toggleView',
        blockId: 'lib-list',
        page: pageId,
        run: () => {
            onViewModeChange(viewMode === 'list' ? 'card' : 'list')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.moveFolder',
        blockId: 'lib-list',
        page: pageId,
        when: () => targetIdsForAction().length > 0 && !guideOpen,
        run: () => {
            const ids = targetIdsForAction()
            if (ids.length === 0) return false
            onMoveItems(ids)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.duplicate',
        blockId: 'lib-list',
        page: pageId,
        when: () => targetIdsForAction().length > 0 && !guideOpen,
        run: () => {
            const ids = targetIdsForAction()
            if (ids.length === 0) return false
            onDuplicateItems(ids)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.delete',
        blockId: 'lib-list',
        page: pageId,
        when: () => targetIdsForAction().length > 0 && !guideOpen,
        run: () => {
            const ids = targetIdsForAction()
            if (ids.length === 0) return false
            onTrashItems(ids)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.import',
        blockId: 'lib-list',
        page: pageId,
        run: () => {
            importInputRef.current?.click()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.export',
        blockId: 'lib-list',
        page: pageId,
        when: () => items.length > 0,
        run: () => {
            onExportJson(selectedIds.size > 0 ? Array.from(selectedIds) : undefined)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'global.help',
        blockId: '*',
        page: pageId,
        run: () => {
            setGuideOpen(prev => !prev)
            return true
        },
    })

    const toggleSelectId = (id: string) => {
        const next = new Set(selectedIds)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        onSelectedIdsChange(next)
    }

    const handleListKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (guideOpen) {
            if (event.key === 'Escape') {
                event.preventDefault()
                setGuideOpen(false)
            }
            return
        }
        if (isEditableTarget(event.target)) return
        if (visualOrderItems.length === 0) return

        const currentIndex = activeItemId
            ? visualOrderItems.findIndex(item => item.id === activeItemId)
            : 0
        const safeIndex = currentIndex < 0 ? 0 : currentIndex

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (viewMode === 'card' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))) {
            event.preventDefault()
            let nextIdx = safeIndex
            if (viewMode === 'list') {
                nextIdx = safeIndex + (event.key === 'ArrowDown' ? 1 : -1)
            } else if (event.key === 'ArrowRight') {
                nextIdx = safeIndex + 1
            } else if (event.key === 'ArrowLeft') {
                nextIdx = safeIndex - 1
            } else if (!isPreset && combinedLayout.visualItems.length > 0) {
                nextIdx = findNextMondrianIndex(
                    combinedLayout,
                    safeIndex,
                    event.key === 'ArrowDown' ? 'down' : 'up',
                )
            } else {
                const cardsEl = mainRef.current?.querySelector<HTMLElement>('.nb-lib-cards')
                const cols = cardsEl ? Math.max(1, Math.floor((cardsEl.clientWidth + 14) / 190)) : cardEvenCols
                nextIdx = safeIndex + (event.key === 'ArrowDown' ? cols : -cols)
            }
            nextIdx = Math.max(0, Math.min(visualOrderItems.length - 1, nextIdx))
            const nextItem = visualOrderItems[nextIdx]
            if (nextItem) {
                onSelectItem(nextItem.id)
                requestAnimationFrame(() => {
                    const el = mainRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(nextItem.id)}"]`)
                    el?.scrollIntoView({ block: 'nearest' })
                    el?.focus()
                })
            }
        } else if (event.key === ' ' && !event.ctrlKey && !event.altKey) {
            event.preventDefault()
            const target = visualOrderItems[safeIndex]
            if (target) toggleSelectId(target.id)
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault()
            const allSelected = visualOrderItems.every(i => selectedIds.has(i.id))
            onSelectedIdsChange(allSelected ? new Set() : new Set(visualOrderItems.map(i => i.id)))
        } else if (event.key === 'Enter' && !event.ctrlKey && !event.altKey) {
            event.preventDefault()
            const target = visualOrderItems[safeIndex]
            if (target) onOpenEditor(target.id, 'prompt')
        } else if (event.key === 'F2') {
            event.preventDefault()
            const target = visualOrderItems[safeIndex]
            if (target) onOpenEditor(target.id, 'name')
        }
    }

    const showEmptyGuide = items.length === 0 && !searchQuery.trim()
    const steps = GUIDE_STEPS[kind]

    return (
        <PageMain
            blockId="lib-list"
            elementRef={mainRef}
            light={showEmptyGuide}
            className="relative"
        >
            <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={event => {
                    const file = event.target.files?.[0]
                    if (file) onImportJsonFile(file)
                    event.target.value = ''
                }}
            />

            <ZoneHead
                title={title}
                zoneId="lib-list"
                slot="main"
                className="nb-lib-main-head"
                actions={
                    <OverflowRow label={title}>
                        <OverflowItem key="view" keep={1} className="nb-lib-desktop-only">
                            <SwitchControl
                                ariaLabel="보기 방식 전환"
                                actionId="lib.toggleView"
                                zoneOnly="lib-list"
                                value={viewMode}
                                options={[
                                    { value: 'list', label: '목록' },
                                    { value: 'card', label: '카드' },
                                ]}
                                onChange={onViewModeChange}
                            />
                        </OverflowItem>
                        <OverflowItem key="new" keep={3}>
                            <button
                                type="button"
                                className="nb-act text-xs font-semibold"
                                onClick={onNewItem}
                            >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{newLabel}</span>
                                <ShortcutBadge actionId="lib.newItem" zoneOnly="lib-list" />
                            </button>
                        </OverflowItem>
                        <OverflowItem key="help" menuLabel="진행 순서 안내" className="nb-lib-desktop-only">
                            <button
                                type="button"
                                aria-label="진행 순서 안내"
                                data-current={guideOpen ? 'true' : undefined}
                                className="nb-act text-xs"
                                onClick={() => setGuideOpen(prev => !prev)}
                            >
                                <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <ShortcutBadge actionId="global.help" />
                            </button>
                        </OverflowItem>
                        {onToggleMobileRemote && (
                            <OverflowItem key="remote" keep={9} className="nb-lib-mobile-only">
                                <button
                                    ref={mobileMoreTriggerRef}
                                    type="button"
                                    className="nb-act"
                                    aria-expanded={mobileRemoteOpen}
                                    aria-label="보기 설정 및 리모컨 열기"
                                    data-testid={`lib-mobile-more-${kind}`}
                                    onClick={onToggleMobileRemote}
                                >
                                    <Menu className="h-4 w-4" aria-hidden="true" />
                                </button>
                            </OverflowItem>
                        )}
                    </OverflowRow>
                }
            />

            {selectedIds.size > 0 ? (
                <div className="nb-lib-head-bar nb-lib-batch-bar" role="region" aria-label="선택 항목 일괄 작업">
                    <OverflowRow label="고른 항목">
                        <OverflowItem key="count" keep={8} className="nb-overflow-lead">
                            <span className="nb-batch-count">{selectedIds.size}개 선택</span>
                        </OverflowItem>
                        {searchQuery.trim() && (
                            <button
                                type="button"
                                className="nb-act text-xs"
                                aria-label="검색 필터 지우기"
                                onClick={() => onSearchChange('')}
                            >
                                <span className="max-w-[120px] truncate">검색: {searchQuery}</span>
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                        )}
                        <button
                            type="button"
                            className="nb-act text-xs"
                            onClick={() => onMoveItems(Array.from(selectedIds))}
                        >
                            <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>폴더 옮기기</span>
                            <ShortcutBadge actionId="lib.moveFolder" zoneOnly="lib-list" />
                        </button>
                        <button
                            type="button"
                            className="nb-act text-xs"
                            onClick={() => onDuplicateItems(Array.from(selectedIds))}
                        >
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>복제</span>
                            <ShortcutBadge actionId="lib.duplicate" zoneOnly="lib-list" />
                        </button>
                        <button
                            type="button"
                            className="nb-act text-xs text-destructive"
                            onClick={() => onTrashItems(Array.from(selectedIds))}
                        >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>삭제</span>
                            <ShortcutBadge actionId="lib.delete" zoneOnly="lib-list" />
                        </button>
                        <OverflowItem key="clear" keep={9}>
                            <button
                                type="button"
                                className="nb-act text-xs"
                                onClick={() => onSelectedIdsChange(new Set())}
                            >
                                선택 해제
                            </button>
                        </OverflowItem>
                    </OverflowRow>
                </div>
            ) : (
                <div className="nb-lib-head-bar">
                    {onToggleMobileFolders && (
                        <button
                            type="button"
                            className="nb-act nb-lib-mobile-folder-btn text-xs font-semibold"
                            aria-expanded={mobileFoldersOpen}
                            aria-label="폴더 목록 열기"
                            data-testid="lib-mobile-folder-trigger"
                            onClick={onToggleMobileFolders}
                        >
                            <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />
                            <span className="truncate">{activeFolder === 'ALL' ? '전체' : activeFolder}</span>
                            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                        </button>
                    )}

                    <div className="nb-lib-search-wrap">
                        <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        <input
                            ref={searchInputRef}
                            type="search"
                            value={searchQuery}
                            placeholder={`${title} 이름이나 프롬프트 찾기`}
                            aria-label={`${title} 검색`}
                            className="nb-lib-search-input"
                            onChange={e => onSearchChange(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault()
                                    const first = paged.items[0]
                                    if (first) {
                                        onSelectItem(first.id)
                                        requestAnimationFrame(() => {
                                            mainRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(first.id)}"]`)?.focus()
                                        })
                                    }
                                } else if (e.key === 'Escape') {
                                    e.preventDefault()
                                    if (searchQuery) onSearchChange('')
                                    else mainRef.current?.focus()
                                }
                            }}
                        />
                        {searchQuery ? (
                            <button
                                type="button"
                                aria-label="검색어 지우기"
                                className="absolute right-2 inline-grid h-6 w-6 place-items-center rounded text-muted-foreground hover:text-foreground"
                                onClick={() => onSearchChange('')}
                            >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                        ) : (
                            <span className="pointer-events-none absolute right-2">
                                <ShortcutBadge actionId="lib.search" zoneOnly="lib-list" />
                            </span>
                        )}
                    </div>

                    <div className="nb-lib-head-actions">
                        {(searchQuery.trim() || activeFolder === 'ALL') && (
                            <span className="nb-lib-head-count">
                                {searchQuery.trim() ? `검색 ${items.length}` : `${items.length}`}
                            </span>
                        )}
                        <div className="relative">
                            <button
                                ref={moreBtnRef}
                                type="button"
                                className="nb-act text-xs"
                                aria-expanded={moreMenuOpen}
                                aria-haspopup="menu"
                                aria-label="가져오기 및 내보내기 메뉴"
                                data-testid={`lib-more-menu-${kind}`}
                                onClick={() => setMoreMenuOpen(prev => !prev)}
                            >
                                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                                <span className="nb-lib-more-label">더보기</span>
                            </button>
                            {moreMenuOpen && (
                                <div
                                    ref={moreMenuRef}
                                    role="menu"
                                    aria-label="가져오기 및 내보내기"
                                    className="nb-lib-more-pop"
                                >
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="nb-pop-item"
                                        onClick={() => {
                                            setMoreMenuOpen(false)
                                            importInputRef.current?.click()
                                        }}
                                    >
                                        <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                        <span>JSON 가져오기</span>
                                        <ShortcutBadge actionId="lib.import" zoneOnly="lib-list" />
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="nb-pop-item"
                                        aria-disabled={items.length === 0 ? 'true' : undefined}
                                        onClick={() => {
                                            setMoreMenuOpen(false)
                                            if (items.length > 0) onExportJson(undefined)
                                        }}
                                    >
                                        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                        <span>JSON 내보내기</span>
                                        <ShortcutBadge actionId="lib.export" zoneOnly="lib-list" />
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <div ref={scrollRef} className="nb-lib-list-scroll nb-scroll-hint" onKeyDown={handleListKeyDown}>
                {showEmptyGuide ? (
                    <div className="nb-guide">
                        <h3>{title} 시작하기</h3>
                        <ol>
                            {steps.map(step => (
                                <li key={step.title}>
                                    <b>{step.title}</b>
                                    <p>{step.desc}</p>
                                </li>
                            ))}
                        </ol>
                        <button type="button" className="nb-primary" onClick={onNewItem}>
                            <Plus className="h-4 w-4" aria-hidden="true" />
                            <span>{newLabel} 만들기</span>
                        </button>
                    </div>
                ) : items.length === 0 ? (
                    <div className="py-12 text-sm text-muted-foreground">
                        ‘{searchQuery}’와 일치하는 {title} 항목이 없어요.
                    </div>
                ) : (
                    groupEntries.map(group => (
                        <section key={group.folder} className="nb-lib-group">
                            {activeFolder === 'ALL' && (
                                <h3 className="nb-lib-group-head">
                                    <span>{group.folder}</span>
                                    <span className="tabular-nums text-xs">{group.items.length}</span>
                                </h3>
                            )}

                            {viewMode === 'list' ? (() => {
                                const hasBadge = group.items.some(item => item.badgeText)
                                const renderRow = (item: LibraryListRowItem) => {
                                    const isCurrent = item.id === activeItemId
                                    const isSelected = selectedIds.has(item.id)
                                    return (
                                        <div
                                            key={item.id}
                                            role="option"
                                            tabIndex={isCurrent ? 0 : -1}
                                            aria-selected={isCurrent}
                                            data-item-id={item.id}
                                            data-current={isCurrent ? 'true' : undefined}
                                            data-selected={isSelected ? 'true' : undefined}
                                            data-has-thumb={!isPreset ? 'true' : undefined}
                                            className="nb-stack-row nb-lib-row"
                                            onClick={() => (onTapItem ? onTapItem(item.id) : onSelectItem(item.id))}
                                            onDoubleClick={() => onOpenEditor(item.id, 'prompt')}
                                        >
                                            <button
                                                type="button"
                                                tabIndex={-1}
                                                aria-label={`${displayItemName(item.name)} 선택`}
                                                aria-pressed={isSelected}
                                                className="nb-lib-row-check"
                                                data-selected={isSelected ? 'true' : undefined}
                                                onClick={e => {
                                                    e.stopPropagation()
                                                    toggleSelectId(item.id)
                                                }}
                                            >
                                                <span className="nb-lib-check-visual">
                                                    {isSelected && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                                                </span>
                                            </button>
                                            {!isPreset && (
                                                <span className="nb-lib-row-thumb" aria-hidden="true">
                                                    {item.cover ? (
                                                        <img src={item.cover} alt="" loading="lazy" />
                                                    ) : (
                                                        <span>{item.name.trim().slice(0, 1) || '?'}</span>
                                                    )}
                                                </span>
                                            )}
                                            <span className="nb-lib-row-name">
                                                <span className="truncate">{displayItemName(item.name)}</span>
                                            </span>
                                            <span className="nb-lib-row-summary" title={item.summary}>
                                                {item.summary || '(비어 있음)'}
                                            </span>
                                            {item.usedCount > 0 && (
                                                <span className="nb-lib-row-meta">쓰는 곳 {item.usedCount}</span>
                                            )}
                                        </div>
                                    )
                                }
                                return (
                                    <div className="nb-stack-list" role="listbox" aria-label={`${group.folder} 목록`}>
                                        {hasBadge
                                            ? badgeRuns(group.items).map(run => {
                                                const label = run.badge || '참조 없음'
                                                return (
                                                    <div key={run.items[0].id} role="group" aria-label={label} className="nb-stack-list nb-lib-run">
                                                        <div className="nb-stratum-head" aria-hidden="true">
                                                            <span className="nb-stratum-title">{label}</span>
                                                            <span className="nb-stratum-meta">{run.items.length}개</span>
                                                        </div>
                                                        {run.items.map(renderRow)}
                                                    </div>
                                                )
                                            })
                                            : group.items.map(renderRow)}
                                    </div>
                                )
                            })() : (() => {
                                const groupLayout = group.layout
                                const renderCard = (item: LibraryListRowItem) => {
                                    const isCurrent = item.id === activeItemId
                                    const isSelected = selectedIds.has(item.id)
                                    return (
                                        <div
                                            key={item.id}
                                            role="option"
                                            tabIndex={isCurrent ? 0 : -1}
                                            aria-selected={isCurrent}
                                            data-item-id={item.id}
                                            data-current={isCurrent ? 'true' : undefined}
                                            data-selected={isSelected ? 'true' : undefined}
                                            className="nb-lib-card"
                                            onClick={() => (onTapItem ? onTapItem(item.id) : onSelectItem(item.id))}
                                            onDoubleClick={() => onOpenEditor(item.id, 'prompt')}
                                        >
                                            <div
                                                className="nb-lib-card-cover"
                                                data-coverless={item.cover ? undefined : 'true'}
                                            >
                                                {item.cover ? (
                                                    <img
                                                        src={item.cover}
                                                        alt={displayItemName(item.name)}
                                                        loading="lazy"
                                                        onLoad={e => recordCoverAspect(item.id, e.currentTarget)}
                                                    />
                                                ) : (
                                                    <span className="nb-lib-card-monogram">
                                                        {item.name.trim().slice(0, 1) || '?'}
                                                    </span>
                                                )}
                                                <button
                                                    type="button"
                                                    tabIndex={-1}
                                                    aria-label={`${displayItemName(item.name)} 선택`}
                                                    aria-pressed={isSelected}
                                                    className="nb-lib-card-check"
                                                    onClick={e => {
                                                        e.stopPropagation()
                                                        toggleSelectId(item.id)
                                                    }}
                                                >
                                                    <span className="nb-lib-card-check-visual">
                                                        {isSelected && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                                                    </span>
                                                </button>
                                            </div>
                                            <div className="nb-lib-card-body">
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="nb-lib-card-name">{displayItemName(item.name)}</span>
                                                    <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-xs text-muted-foreground">
                                                        {item.badgeText && (
                                                            <span className="nb-lib-card-badge">{item.badgeText}</span>
                                                        )}
                                                        {item.usedCount > 0 ? `씬 ${item.usedCount}` : ''}
                                                    </span>
                                                </div>
                                                <p className="nb-lib-card-sub">{item.summary || '(프롬프트 없음)'}</p>
                                            </div>
                                        </div>
                                    )
                                }
                                if (!isPreset && groupLayout.bands.length > 0) {
                                    return (
                                        <div
                                            className="nb-mondrian-grid"
                                            role="listbox"
                                            aria-label={`${group.folder} 카드 목록`}
                                            data-uniform={groupLayout.isUniform ? 'true' : 'false'}
                                            data-cols={groupLayout.cols}
                                            style={{ ['--mondrian-gap' as string]: `${cardMondrianGap}px` }}
                                        >
                                            {groupLayout.bands.map(band => (
                                                <div
                                                    key={band.bandIndex}
                                                    className="nb-mondrian-band"
                                                    style={{ ['--band-modules' as string]: groupLayout.cols === 4 ? 2 : 1 }}
                                                >
                                                    {band.modules.map((mod, mIdx) => (
                                                        <div
                                                            key={`${band.bandIndex}-${mIdx}`}
                                                            className="nb-mondrian-module"
                                                            data-composite={mod.isComposite ? 'true' : 'false'}
                                                            data-kind={mod.kind}
                                                        >
                                                            {mod.cells.map(cell => (
                                                                <div
                                                                    key={cell.item.id}
                                                                    className="nb-mondrian-cell"
                                                                    data-mondrian-role={cell.role}
                                                                    data-orientation={cell.orientation}
                                                                >
                                                                    {renderCard(cell.item.row)}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    ))}
                                                </div>
                                            ))}
                                        </div>
                                    )
                                }
                                return (
                                    <div className="nb-lib-cards" role="listbox" aria-label={`${group.folder} 카드 목록`}>
                                        {group.items.map(item => renderCard(item))}
                                    </div>
                                )
                            })()}
                        </section>
                    ))
                )}
            </div>

            {paged.pages > 1 && (
                <div className="nb-lib-list-foot">
                    <Pager page={paged.page} pages={paged.pages} onPageChange={onPageChange} zoneId="lib-list" />
                </div>
            )}

            {guideOpen && !showEmptyGuide && (
                <div
                    className="nb-guide-over"
                    role="dialog"
                    aria-label={`${title} 진행 순서 안내`}
                    tabIndex={-1}
                    onKeyDown={e => {
                        if (e.key === 'Escape') {
                            e.preventDefault()
                            setGuideOpen(false)
                        }
                    }}
                >
                    <div className="nb-guide">
                        <div className="mb-4 flex items-center justify-between">
                            <h3 className="mb-0">{title} 사용 순서</h3>
                            <button type="button" className="nb-act min-h-8 px-3 text-xs" onClick={() => setGuideOpen(false)}>
                                닫기 (Esc)
                            </button>
                        </div>
                        <ol>
                            {steps.map(step => (
                                <li key={step.title}>
                                    <b>{step.title}</b>
                                    <p>{step.desc}</p>
                                </li>
                            ))}
                        </ol>
                    </div>
                </div>
            )}
        </PageMain>
    )
}
