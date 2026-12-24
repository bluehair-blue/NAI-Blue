import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
    ArrowUpDown,
    CheckSquare,
    ChevronDown,
    Folder,
    FolderInput,
    ImageDown,
    LayoutGrid,
    List,
    Menu,
    MoreHorizontal,
    PanelRightClose,
    PanelRightOpen,
    Pencil,
    Plus,
    RefreshCw,
    Search,
    Trash2,
    TriangleAlert,
    Upload,
    X,
} from 'lucide-react'
import type { FolderWatchStatus, ImageSortKey } from '@/domain/image-index/types'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import type { ActionId } from '@/domain/shortcuts/types'
import {
    canUseFourCols,
    computeMondrianLayout,
    findNextMondrianIndex,
    normalizeEvenCols,
    type MondrianEvenCols,
    type MondrianLayout,
} from '@/domain/workbench/mondrian-grid'
import type {
    GalleryContentMode,
    GalleryGridCols,
    GalleryViewMode,
} from '@/domain/workbench/types'
import { useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { Pager, paginateList } from '@/components/workbench/Pager'
import { SafeThumbImage } from '@/components/workbench/SafeThumbImage'
import { OverflowItem, OverflowRow, type OverflowRowHandle } from '@/components/workbench/OverflowRow'
import { ShortcutBadge, ZoneKeyBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { useShortcutStore } from '@/stores/shortcut-store'
import {
    getKeyboardMenuAnchor,
    type ImageContextMenuTarget,
} from './ImageContextMenu'

export interface GallerySceneCardItem {
    readonly id: string
    readonly name: string
    readonly folderName: string
    readonly coverUrl: string | null
    readonly aspectRatio?: number
    readonly livePreviewUrl: string | null
    readonly isGenerating: boolean
    readonly shotCount: number
    readonly queuedCount?: number
    readonly sameCount?: number
    readonly freshCount?: number
    readonly linkLabels: readonly string[]
    readonly paramsSummary: string
}

export interface GalleryImageCardItem {
    readonly id: string
    readonly folderId: string
    readonly fileName: string
    readonly filePath: string
    readonly fileSize: number
    readonly width: number
    readonly height: number
    readonly format: string
    readonly seed: number | null
    readonly model: string
    readonly createdAt: number
    readonly mtimeMs: number
    readonly thumbUrl: string | null
    readonly fullUrl: string | null
    readonly hasMetadata: boolean
}

export interface GalleryBlockProps {
    readonly folderName: string
    readonly folderBreadcrumb: string
    readonly scenes: readonly GallerySceneCardItem[]
    readonly activeSceneId: string | null
    readonly viewMode: GalleryViewMode
    readonly galleryMode: GalleryContentMode
    readonly galleryCols: GalleryGridCols
    readonly onViewModeChange: (next: GalleryViewMode) => void
    readonly onGalleryModeChange: (next: GalleryContentMode) => void
    readonly onGalleryColsChange: (next: GalleryGridCols) => void
    readonly onSelectScene: (sceneId: string, openSheet?: boolean) => void
    readonly onOpenHistory: (sceneId: string) => void
    readonly onNewScene: () => void
    readonly onRenameScene: (sceneId: string) => void
    readonly onStepFolder: (delta: -1 | 1) => void
    /** Layers outside the gallery that Escape closes before the gallery's own selection. */
    readonly canEscapeLayer?: () => boolean
    readonly onEscapeLayer?: () => boolean
    /** Rendered before the folder identity, for switching what the center stage shows. */
    readonly centerStageLeading?: ReactNode
    // Phase 6: Images mode props
    readonly images?: readonly GalleryImageCardItem[]
    readonly imagesTotalCount?: number
    readonly imagesPage?: number
    readonly imagesTotalPages?: number
    readonly imagesLoading?: boolean
    readonly imageSort?: ImageSortKey
    readonly imageSearch?: string
    readonly selectedImageIds?: ReadonlySet<string>
    readonly focusedImageId?: string | null
    readonly canOpenFolder?: boolean
    readonly onImagesPageChange?: (page: number) => void
    readonly onImageSortChange?: (sort: ImageSortKey) => void
    readonly onImageSearchChange?: (query: string) => void
    readonly onSelectedImageIdsChange?: (next: ReadonlySet<string>) => void
    readonly onFocusedImageIdChange?: (imageId: string | null) => void
    readonly onOpenImageContextMenu?: (target: ImageContextMenuTarget) => void
    readonly onOpenImageInHistory?: (imageId: string) => void
    readonly onOpenImageInfo?: (imageId: string) => void
    readonly onImportFilesPicked?: (files: readonly File[]) => void
    readonly onBatchRenameImages?: (imageIds: readonly string[]) => void
    readonly onBatchMoveImages?: (imageIds: readonly string[]) => void
    readonly onBatchTrashImages?: (imageIds: readonly string[]) => void
    readonly onBatchExportImages?: (imageIds: readonly string[]) => void
    readonly onExportFolderImages?: () => void
    // Phase 8: Scene Selection Mode & Production Queue binding
    readonly sceneSelectMode?: boolean
    readonly onSceneSelectModeChange?: (next: boolean) => void
    readonly onToggleSceneQueued?: (sceneId: string) => void
    readonly onToggleScenesQueued?: (sceneIds: readonly string[]) => void
    readonly onSetSceneQueueCount?: (sceneId: string, count: number) => void
    readonly onAdjustScenesQueueCount?: (sceneIds: readonly string[], delta: number) => void
    readonly onOpenFreshHistory?: (sceneId: string) => void
    // Phase 13 / UI-UX Overhaul: Mobile 3-B & desktop foldable folder rail
    readonly foldersOverlayOpen?: boolean
    readonly onOpenFoldersOverlay?: () => void
    readonly foldersCollapsed?: boolean
    readonly onToggleFoldersCollapsed?: () => void
    readonly mobileCols?: 1 | 2 | 4
    readonly mobileRemoteOpen?: boolean
    readonly onToggleMobileRemote?: () => void
    readonly mobileMoreTriggerRef?: RefObject<HTMLButtonElement | null>
    /** Native watch health of the shown folder; unsupported or failed watching shows a manual refresh notice. */
    readonly activeFolderWatchStatus?: FolderWatchStatus | null
    readonly onRescanFolder?: () => Promise<void>
    /** Opens the center Launch Center Wiki view when provided. */
    readonly onOpenWiki?: () => void
}

const IMAGE_LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_LIMIT_PX = 10

const PAGE_SIZE_BY_COLS: Readonly<Record<GalleryGridCols | 1, number>> = {
    1: 12,
    2: 12,
    4: 24,
    8: 48,
}

const IMAGE_SORT_OPTIONS: readonly { readonly key: ImageSortKey; readonly label: string }[] = [
    { key: 'created_desc', label: '최신순' },
    { key: 'created_asc', label: '오래된순' },
    { key: 'name_asc', label: '이름순' },
    { key: 'seed_desc', label: '시드순' },
    { key: 'model_asc', label: '모델순' },
]

/** Splits a list into runs of neighbours that share a label, keeping the list's own order and indexes. */
function contiguousRuns<T>(items: readonly T[], labelOf: (item: T) => string) {
    const runs: { label: string; start: number; items: T[] }[] = []
    items.forEach((item, index) => {
        const last = runs[runs.length - 1]
        const label = labelOf(item)
        if (last?.label === label) last.items.push(item)
        else runs.push({ label, start: index, items: [item] })
    })
    return runs
}

function formatLinkSummary(labels: readonly string[]): { readonly line: string; readonly full: string } {
    if (labels.length === 0) return { line: '', full: '' }
    const full = labels.join(' · ')
    if (labels.length <= 2) return { line: full, full }
    return { line: `${labels[0]} · ${labels[1]} +${labels.length - 2}`, full }
}

function formatCompactSize(bytes: number): string {
    if (!bytes || bytes <= 0) return ''
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
    if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`
    return `${bytes}B`
}

// Native reasons: network-unc, network-drive, unsupported-drive, platform-unsupported, os-watch-error.
const NETWORK_WATCH_REASON = /network|smb/i

/** Explains why new files in this folder will not appear on their own; null while the folder is watched. */
export function describeFolderWatchNotice(
    status: FolderWatchStatus | null | undefined,
): { readonly title: string; readonly description: string } | null {
    if (!status || status.status === 'watching') return null
    if (status.status === 'unsupported') {
        return {
            title: '자동 감시 미지원',
            description: NETWORK_WATCH_REASON.test(status.reason ?? '')
                ? '네트워크(SMB) 드라이브는 새 파일 알림을 받을 수 없어요. 다른 프로그램에서 넣은 이미지는 새로고침해야 보여요.'
                : status.reason === 'platform-unsupported'
                    ? '이 운영체제에서는 폴더 자동 감시를 지원하지 않아요. 다른 프로그램에서 넣은 이미지는 새로고침해야 보여요.'
                    : '이 드라이브는 새 파일 알림을 지원하지 않아요. 다른 프로그램에서 넣은 이미지는 새로고침해야 보여요.',
        }
    }
    return {
        title: '자동 감시 중단',
        description: 'Windows가 이 폴더의 변경 알림을 주지 못하고 있어요. 새 이미지는 새로고침해야 보여요.',
    }
}

function FolderWatchNotice({
    status,
    onRescan,
}: {
    readonly status: FolderWatchStatus | null | undefined
    readonly onRescan?: () => Promise<void>
}) {
    const [rescanning, setRescanning] = useState(false)
    const notice = describeFolderWatchNotice(status)
    if (!notice || !status) return null
    const rescan = () => {
        if (!onRescan || rescanning) return
        setRescanning(true)
        void onRescan().finally(() => setRescanning(false))
    }
    return (
        <div
            className="nb-watch-notice"
            role="status"
            data-testid="gallery-watch-notice"
            data-watch-status={status.status}
        >
            <TriangleAlert className="nb-watch-notice-icon" aria-hidden="true" />
            <p className="nb-watch-notice-text">
                <b>{notice.title}</b>
                <span>{notice.description}</span>
            </p>
            {onRescan && (
                <button
                    type="button"
                    className="nb-act nb-watch-notice-act"
                    disabled={rescanning}
                    aria-busy={rescanning || undefined}
                    onClick={rescan}
                >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{rescanning ? '읽는 중' : '새로고침'}</span>
                </button>
            )}
        </div>
    )
}

export function GalleryBlock({
    folderName,
    folderBreadcrumb,
    scenes,
    activeSceneId,
    viewMode,
    galleryMode,
    galleryCols,
    onViewModeChange,
    onGalleryModeChange,
    onGalleryColsChange,
    onSelectScene,
    onOpenHistory,
    onNewScene,
    onRenameScene,
    onStepFolder,
    canEscapeLayer,
    onEscapeLayer,
    centerStageLeading,
    images = [],
    imagesTotalCount = 0,
    imagesPage = 1,
    imagesTotalPages = 1,
    imagesLoading = false,
    imageSort = 'created_desc',
    imageSearch = '',
    selectedImageIds = new Set<string>(),
    focusedImageId = null,
    canOpenFolder = false,
    onImagesPageChange,
    onImageSortChange,
    onImageSearchChange,
    onSelectedImageIdsChange,
    onFocusedImageIdChange,
    onOpenImageContextMenu,
    onOpenImageInHistory,
    onOpenImageInfo,
    onImportFilesPicked,
    onBatchRenameImages,
    onBatchMoveImages,
    onBatchTrashImages,
    onBatchExportImages,
    onExportFolderImages,
    sceneSelectMode: controlledSceneSelectMode,
    onSceneSelectModeChange,
    onToggleSceneQueued,
    onToggleScenesQueued,
    onSetSceneQueueCount,
    onAdjustScenesQueueCount,
    onOpenFreshHistory,
    foldersOverlayOpen = false,
    onOpenFoldersOverlay,
    foldersCollapsed = false,
    onToggleFoldersCollapsed,
    mobileCols: controlledMobileCols,
    mobileRemoteOpen = false,
    onToggleMobileRemote,
    mobileMoreTriggerRef,
    activeFolderWatchStatus = null,
    onRescanFolder,
    onOpenWiki,
}: GalleryBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const stageRef = useRef<HTMLDivElement | null>(null)
    const [containerWidth, setContainerWidth] = useState(0)
    const headActionsRef = useRef<OverflowRowHandle | null>(null)
    const swallowContextMenuUntilRef = useRef(0)
    const suppressClickUntilRef = useRef(0)
    const longPressRef = useRef<{
        timer: number | null
        startX: number
        startY: number
    }>({ timer: null, startX: 0, startY: 0 })
    const lastSelectedAnchorRef = useRef<string | null>(null)
    const lastScenePickAnchorRef = useRef<string | null>(null)
    const [scenePage, setScenePage] = useState(1)
    const [hasMoreBelow, setHasMoreBelow] = useState(false)
    const [internalSceneSelectMode, setInternalSceneSelectMode] = useState(false)
    const [isCompactViewport, setIsCompactViewport] = useState(() => (
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(max-width: 900px)').matches
            : false
    ))
    const mobileCols = controlledMobileCols ?? 2
    const bindings = useShortcutStore(state => state.bindings)
    const shortcutsEnabled = useShortcutStore(state => state.enabled)

    const sceneSelectMode = controlledSceneSelectMode ?? internalSceneSelectMode
    const setSceneSelectMode = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
        if (onSceneSelectModeChange) {
            const resolved = typeof next === 'function' ? next(sceneSelectMode) : next
            onSceneSelectModeChange(resolved)
        } else {
            setInternalSceneSelectMode(next)
        }
    }, [onSceneSelectModeChange, sceneSelectMode])

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
        const mql = window.matchMedia('(max-width: 900px)')
        const sync = () => setIsCompactViewport(mql.matches)
        sync()
        mql.addEventListener('change', sync)
        return () => mql.removeEventListener('change', sync)
    }, [])

    const cancelLongPress = useCallback(() => {
        if (longPressRef.current.timer !== null) {
            window.clearTimeout(longPressRef.current.timer)
            longPressRef.current.timer = null
        }
    }, [])

    useEffect(() => () => cancelLongPress(), [cancelLongPress])

    // The stage, not the scroll area: a scrollbar appearing with 4 columns must not flip the layout back to 2.
    useLayoutEffect(() => {
        const el = stageRef.current
        if (!el || typeof ResizeObserver === 'undefined') return
        const measure = () => setContainerWidth(el.clientWidth)
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
    }, [])
    const isNarrowGallery = containerWidth > 0 ? !canUseFourCols(containerWidth) : false

    const effectiveCols: MondrianEvenCols = isCompactViewport
        ? (mobileCols >= 4 ? 4 : 2)
        : normalizeEvenCols(galleryCols, isNarrowGallery)

    // Exit scene select mode automatically when switching to Images mode.
    useEffect(() => {
        if (galleryMode !== 'scenes' && sceneSelectMode) setSceneSelectMode(false)
    }, [galleryMode, sceneSelectMode, setSceneSelectMode])

    const queuedSceneIdsInFolder = useMemo(
        () => scenes.filter(s => (s.queuedCount ?? 0) > 0).map(s => s.id),
        [scenes],
    )

    const scenePageSize = viewMode === 'list' ? 24 : PAGE_SIZE_BY_COLS[effectiveCols]
    const sceneSlice = useMemo(() => paginateList(scenes, scenePage, scenePageSize), [scenes, scenePage, scenePageSize])

    const mondrianGap = isCompactViewport ? 10 : 16

    const sceneMondrianLayout = useMemo<MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly scene: GallerySceneCardItem }>>(() => {
        if (viewMode !== 'grid' || galleryMode !== 'scenes') {
            return computeMondrianLayout([], effectiveCols)
        }
        return computeMondrianLayout(
            sceneSlice.items.map(scene => ({
                id: scene.id,
                aspectRatio: scene.aspectRatio ?? (832 / 1216),
                scene,
            })),
            effectiveCols,
        )
    }, [viewMode, galleryMode, sceneSlice.items, effectiveCols])

    const imageMondrianLayout = useMemo<MondrianLayout<{ readonly id: string; readonly aspectRatio: number; readonly image: GalleryImageCardItem }>>(() => {
        if (viewMode !== 'grid' || galleryMode !== 'images') {
            return computeMondrianLayout([], effectiveCols)
        }
        return computeMondrianLayout(
            images.map(image => ({
                id: image.id,
                aspectRatio: image.width > 0 && image.height > 0 ? image.width / image.height : (832 / 1216),
                image,
            })),
            effectiveCols,
        )
    }, [viewMode, galleryMode, images, effectiveCols])

    const orderedScenes = useMemo(
        () => (viewMode === 'grid' && sceneMondrianLayout.visualItems.length > 0
            ? sceneMondrianLayout.visualItems.map(c => c.item.scene)
            : sceneSlice.items),
        [viewMode, sceneMondrianLayout.visualItems, sceneSlice.items],
    )

    const orderedImages = useMemo(
        () => (viewMode === 'grid' && imageMondrianLayout.visualItems.length > 0
            ? imageMondrianLayout.visualItems.map(c => c.item.image)
            : images),
        [viewMode, imageMondrianLayout.visualItems, images],
    )

    useEffect(() => {
        if (scenePage !== sceneSlice.page) setScenePage(sceneSlice.page)
    }, [scenePage, sceneSlice.page])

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
    }, [updateScrollCue, sceneSlice.items.length, images.length, effectiveCols, viewMode, galleryMode])

    const focusGallery = useCallback(() => {
        scrollRef.current?.focus()
    }, [])

    const openContextMenuForImage = useCallback((
        img: GalleryImageCardItem,
        coords: { readonly x: number; readonly y: number },
    ) => {
        if (!onOpenImageContextMenu) return
        const isAlreadySelected = selectedImageIds.has(img.id)
        const targetIds = isAlreadySelected && selectedImageIds.size > 0
            ? [...selectedImageIds]
            : [img.id]
        if (!isAlreadySelected) {
            onSelectedImageIdsChange?.(new Set([img.id]))
        }
        onFocusedImageIdChange?.(img.id)
        onOpenImageContextMenu({
            anchorImageId: img.id,
            selectedImageIds: targetIds,
            hasMetadata: img.hasMetadata,
            hasSeed: img.seed !== null,
            canOpenFolder,
            canExportToGallery: true,
            x: coords.x,
            y: coords.y,
        })
    }, [onOpenImageContextMenu, selectedImageIds, onSelectedImageIdsChange, onFocusedImageIdChange, canOpenFolder])

    const startImageLongPress = useCallback((
        img: GalleryImageCardItem,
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
                openContextMenuForImage(img, { x: touch.clientX, y: touch.clientY })
            }, IMAGE_LONG_PRESS_MS),
        }
    }, [onOpenImageContextMenu, cancelLongPress, openContextMenuForImage])

    const moveImageLongPress = useCallback((event: React.TouchEvent) => {
        if (longPressRef.current.timer === null || event.touches.length !== 1) return
        const touch = event.touches[0]
        const dx = touch.clientX - longPressRef.current.startX
        const dy = touch.clientY - longPressRef.current.startY
        if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_LIMIT_PX) {
            cancelLongPress()
        }
    }, [cancelLongPress])

    const openContextMenuByKeyboard = useCallback(() => {
        if (galleryMode !== 'images' || images.length === 0) return false
        const target = images.find(i => i.id === focusedImageId) ?? images[0]
        if (!target) return false
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-image-id="${target.id}"]`) ?? null
        swallowContextMenuUntilRef.current = Date.now() + 250
        openContextMenuForImage(target, getKeyboardMenuAnchor(el))
        return true
    }, [galleryMode, images, focusedImageId, openContextMenuForImage])

    useFocusZone({
        id: 'gallery',
        title: '이미지',
        slot: 'main',
        page: 'images',
        home: true,
        ref: blockRef,
        onFocus: focusGallery,
        canLeave: () => canEscapeLayer?.() || sceneSelectMode || (galleryMode === 'images' && selectedImageIds.size > 0),
        onLeave: () => {
            if (onEscapeLayer?.()) return true
            if (sceneSelectMode) {
                setSceneSelectMode(false)
                return true
            }
            if (galleryMode === 'images' && selectedImageIds.size > 0) {
                onSelectedImageIdsChange?.(new Set())
                return true
            }
            return false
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
        actionId: 'gallery.sortImage',
        blockId: 'gallery',
        page: 'images',
        when: () => galleryMode === 'images',
        run: () => {
            if (!onImageSortChange) return false
            const idx = IMAGE_SORT_OPTIONS.findIndex(o => o.key === imageSort)
            const next = IMAGE_SORT_OPTIONS[(idx + 1) % IMAGE_SORT_OPTIONS.length]
            onImageSortChange(next.key)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.search',
        blockId: 'gallery',
        page: 'images',
        when: () => galleryMode === 'images',
        run: () => {
            headActionsRef.current?.focusItem('search')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.selectMode',
        blockId: 'gallery',
        page: 'images',
        when: () => galleryMode === 'scenes',
        run: () => {
            setSceneSelectMode(prev => !prev)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.selectAll',
        blockId: 'gallery',
        page: 'images',
        when: () => (galleryMode === 'images' && images.length > 0) || (galleryMode === 'scenes' && scenes.length > 0),
        run: () => {
            if (galleryMode === 'scenes') {
                onToggleScenesQueued?.(scenes.map(s => s.id))
                return true
            }
            onSelectedImageIdsChange?.(new Set(images.map(i => i.id)))
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'gallery.contextMenu',
        blockId: 'gallery',
        page: 'images',
        when: () => galleryMode === 'images' && images.length > 0,
        run: () => openContextMenuByKeyboard(),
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

    const handleImageClick = (
        img: GalleryImageCardItem,
        index: number,
        event: React.MouseEvent,
    ) => {
        if (Date.now() < suppressClickUntilRef.current) return
        onFocusedImageIdChange?.(img.id)
        if (event.ctrlKey || event.metaKey) {
            const next = new Set(selectedImageIds)
            if (next.has(img.id)) next.delete(img.id)
            else next.add(img.id)
            onSelectedImageIdsChange?.(next)
            lastSelectedAnchorRef.current = img.id
            return
        }
        if (event.shiftKey && lastSelectedAnchorRef.current) {
            const anchorIdx = orderedImages.findIndex(i => i.id === lastSelectedAnchorRef.current)
            if (anchorIdx >= 0) {
                const start = Math.min(anchorIdx, index)
                const end = Math.max(anchorIdx, index)
                const next = new Set(selectedImageIds)
                for (let i = start; i <= end; i += 1) next.add(orderedImages[i].id)
                onSelectedImageIdsChange?.(next)
                return
            }
        }
        onSelectedImageIdsChange?.(new Set([img.id]))
        lastSelectedAnchorRef.current = img.id
        onOpenImageInHistory?.(img.id)
    }

    const handleGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return

        // Shift+F10 or ContextMenu key opens unified 11-item menu cleanly in Images mode.
        if (galleryMode === 'images' && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
            event.preventDefault()
            event.stopPropagation()
            openContextMenuByKeyboard()
            return
        }

        if (galleryMode === 'scenes') {
            if (sceneSlice.items.length === 0) return
            if (event.target instanceof Element && event.target.closest('input, textarea, select')) return
            if (event.target instanceof Element && event.target.closest('button') && (event.key === ' ' || event.key === 'Enter')) return
            const currentIdx = Math.max(0, orderedScenes.findIndex(item => item.id === activeSceneId))
            const stepCols = viewMode === 'list' ? 1 : effectiveCols

            const moveSceneCursor = (nextIdx: number) => {
                const current = orderedScenes[currentIdx]
                const next = orderedScenes[Math.max(0, Math.min(orderedScenes.length - 1, nextIdx))]
                if (!next) return
                if (event.shiftKey && onToggleScenesQueued) {
                    const start = Math.min(currentIdx, nextIdx)
                    const end = Math.max(currentIdx, nextIdx)
                    const sweepIds: string[] = []
                    for (let i = start; i <= end; i += 1) {
                        const entry = orderedScenes[i]
                        if (entry && (entry.queuedCount ?? 0) === 0) sweepIds.push(entry.id)
                    }
                    if (current && (current.queuedCount ?? 0) === 0 && !sweepIds.includes(current.id)) {
                        sweepIds.unshift(current.id)
                    }
                    if (sweepIds.length > 0) onToggleScenesQueued(sweepIds)
                }
                onSelectScene(next.id, false)
                requestAnimationFrame(() => {
                    scrollRef.current?.querySelector<HTMLElement>(`[data-scene-card="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' })
                })
            }

            if (event.key === 'ArrowRight') {
                event.preventDefault()
                moveSceneCursor(currentIdx + 1)
            } else if (event.key === 'ArrowLeft') {
                event.preventDefault()
                moveSceneCursor(currentIdx - 1)
            } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                const nextIdx = viewMode === 'grid' && sceneMondrianLayout.visualItems.length > 0
                    ? findNextMondrianIndex(sceneMondrianLayout, currentIdx, 'down')
                    : currentIdx + stepCols
                moveSceneCursor(nextIdx)
            } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                const nextIdx = viewMode === 'grid' && sceneMondrianLayout.visualItems.length > 0
                    ? findNextMondrianIndex(sceneMondrianLayout, currentIdx, 'up')
                    : currentIdx - stepCols
                moveSceneCursor(nextIdx)
            } else if (event.key === ' ') {
                event.preventDefault()
                const target = orderedScenes[currentIdx]
                if (target) {
                    onToggleSceneQueued?.(target.id)
                    lastScenePickAnchorRef.current = target.id
                }
            } else if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[1-9]$/.test(event.key)) {
                const target = orderedScenes[currentIdx]
                if (target && (target.queuedCount ?? 0) > 0 && onSetSceneQueueCount) {
                    event.preventDefault()
                    onSetSceneQueueCount(target.id, Number(event.key))
                }
            } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault()
                const target = orderedScenes[currentIdx]
                if (target) onSelectScene(target.id, true)
            } else if (event.key === 'F2') {
                event.preventDefault()
                const target = orderedScenes[currentIdx]
                if (target) onRenameScene(target.id)
            }
            return
        }

        // Images mode keyboard navigation
        if (images.length === 0) return
        const currentIdx = Math.max(0, orderedImages.findIndex(i => i.id === focusedImageId))
        const stepCols = viewMode === 'list' ? 1 : effectiveCols

        const moveFocus = (nextIdx: number) => {
            const target = orderedImages[Math.max(0, Math.min(orderedImages.length - 1, nextIdx))]
            if (!target) return
            onFocusedImageIdChange?.(target.id)
            requestAnimationFrame(() => {
                scrollRef.current?.querySelector<HTMLElement>(`[data-image-id="${CSS.escape(target.id)}"]`)?.scrollIntoView({ block: 'nearest' })
            })
            if (event.shiftKey) {
                const next = new Set(selectedImageIds)
                next.add(target.id)
                onSelectedImageIdsChange?.(next)
            }
        }

        if (event.key === 'ArrowRight') {
            event.preventDefault()
            moveFocus(currentIdx + 1)
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault()
            moveFocus(currentIdx - 1)
        } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            const nextIdx = viewMode === 'grid' && imageMondrianLayout.visualItems.length > 0
                ? findNextMondrianIndex(imageMondrianLayout, currentIdx, 'down')
                : currentIdx + stepCols
            moveFocus(nextIdx)
        } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            const nextIdx = viewMode === 'grid' && imageMondrianLayout.visualItems.length > 0
                ? findNextMondrianIndex(imageMondrianLayout, currentIdx, 'up')
                : currentIdx - stepCols
            moveFocus(nextIdx)
        } else if (event.key === ' ') {
            event.preventDefault()
            const target = orderedImages[currentIdx]
            if (target) {
                const next = new Set(selectedImageIds)
                if (next.has(target.id)) next.delete(target.id)
                else next.add(target.id)
                onSelectedImageIdsChange?.(next)
            }
        } else if (event.key === 'Enter') {
            event.preventDefault()
            const target = orderedImages[currentIdx]
            if (target) onOpenImageInHistory?.(target.id)
        } else if (event.key === 'F2') {
            event.preventDefault()
            const ids = selectedImageIds.size > 0 ? [...selectedImageIds] : (orderedImages[currentIdx] ? [orderedImages[currentIdx].id] : [])
            if (ids.length > 0) onBatchRenameImages?.(ids)
        } else if (event.key === 'Delete') {
            event.preventDefault()
            const ids = selectedImageIds.size > 0 ? [...selectedImageIds] : (orderedImages[currentIdx] ? [orderedImages[currentIdx].id] : [])
            if (ids.length > 0) onBatchTrashImages?.(ids)
        }
    }

    const triggerImportFilePicker = () => {
        if (!onImportFilesPicked) return
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = true
        input.accept = 'image/png,image/webp,image/jpeg'
        input.onchange = () => {
            const picked = Array.from(input.files ?? [])
            if (picked.length > 0) onImportFilesPicked(picked)
        }
        input.click()
    }

    const activeSelectedList = useMemo(() => [...selectedImageIds], [selectedImageIds])

    const renderImageCard = (img: GalleryImageCardItem, idx: number, widthPx?: number, heightPx?: number) => {
        const selected = selectedImageIds.has(img.id)
        const focused = img.id === focusedImageId
        const displayImg = img.thumbUrl ?? img.fullUrl
        return (
            <div
                key={img.id}
                role="button"
                tabIndex={-1}
                data-image-id={img.id}
                data-current={focused ? 'true' : undefined}
                data-selected={selected ? 'true' : undefined}
                className="nb-image-card"
                style={widthPx ? { width: `${widthPx}px` } : undefined}
                title={`${img.fileName}${img.seed !== null ? ` · seed ${img.seed}` : ''}`}
                onClick={e => handleImageClick(img, idx, e)}
                onDoubleClick={() => onOpenImageInfo?.(img.id)}
                onTouchStart={e => startImageLongPress(img, e)}
                onTouchMove={moveImageLongPress}
                onTouchEnd={cancelLongPress}
                onTouchCancel={cancelLongPress}
                onContextMenu={(e) => {
                    e.preventDefault()
                    if (Date.now() < swallowContextMenuUntilRef.current) return
                    openContextMenuForImage(img, { x: e.clientX, y: e.clientY })
                }}
            >
                <div
                    className="nb-scene-shot"
                    style={heightPx ? { height: `${heightPx}px`, aspectRatio: 'auto' } : undefined}
                >
                    <SafeThumbImage
                        src={displayImg}
                        alt={img.fileName}
                        fallbackSize={effectiveCols >= 8 ? 'compact' : 'card'}
                        loading="lazy"
                    />
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={selected ? `${img.fileName} 선택 해제` : `${img.fileName} 선택`}
                        data-selected={selected ? 'true' : undefined}
                        className="nb-image-select-dot"
                        onTouchStart={e => e.stopPropagation()}
                        onClick={(e) => {
                            e.stopPropagation()
                            const next = new Set(selectedImageIds)
                            if (next.has(img.id)) next.delete(img.id)
                            else next.add(img.id)
                            onSelectedImageIdsChange?.(next)
                            lastSelectedAnchorRef.current = img.id
                        }}
                    >
                        <span className="nb-image-select-visual">{selected ? '✓' : ''}</span>
                    </button>
                    {onOpenImageContextMenu && (
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-image-more-btn"
                            aria-label={`${img.fileName} 메뉴 열기`}
                            onTouchStart={e => e.stopPropagation()}
                            onClick={(e) => {
                                e.stopPropagation()
                                const rect = e.currentTarget.getBoundingClientRect()
                                openContextMenuForImage(img, { x: rect.left, y: rect.bottom + 4 })
                            }}
                        >
                            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                        </button>
                    )}
                </div>
                {effectiveCols <= 4 && (
                    <b className="nb-scene-title" title={img.fileName}>{img.fileName}</b>
                )}
            </div>
        )
    }

    const renderSceneCard = (scene: GallerySceneCardItem, idx: number, widthPx?: number, heightPx?: number) => {
        const links = formatLinkSummary(scene.linkLabels)
        const displayImg = scene.livePreviewUrl ?? scene.coverUrl
        const isQueued = (scene.queuedCount ?? 0) > 0
        const sameQueued = (scene.sameCount ?? 0) > 0
        const sameCount = scene.sameCount ?? 0
        const freshCount = scene.freshCount ?? 0

        const handleSceneCardClick = (event: React.MouseEvent) => {
            if (event.shiftKey && lastScenePickAnchorRef.current && onToggleScenesQueued) {
                const anchorIdx = orderedScenes.findIndex(s => s.id === lastScenePickAnchorRef.current)
                if (anchorIdx >= 0) {
                    const start = Math.min(anchorIdx, idx)
                    const end = Math.max(anchorIdx, idx)
                    const rangeIds = orderedScenes.slice(start, end + 1).map(s => s.id)
                    onToggleScenesQueued(rangeIds)
                    onSelectScene(scene.id, false)
                    return
                }
            }
            if (sceneSelectMode || event.ctrlKey || event.metaKey) {
                onToggleSceneQueued?.(scene.id)
                lastScenePickAnchorRef.current = scene.id
                onSelectScene(scene.id, false)
                return
            }
            onSelectScene(scene.id, true)
        }

        return (
            <div
                key={scene.id}
                role="button"
                tabIndex={-1}
                data-scene-card={scene.id}
                data-current={scene.id === activeSceneId ? 'true' : undefined}
                data-generating={scene.isGenerating ? 'true' : undefined}
                data-queued={isQueued ? 'true' : undefined}
                className="nb-scene-card"
                style={widthPx ? { width: `${widthPx}px` } : undefined}
                onClick={handleSceneCardClick}
            >
                <div
                    className="nb-scene-shot"
                    style={heightPx ? { height: `${heightPx}px`, aspectRatio: 'auto' } : undefined}
                >
                    <SafeThumbImage
                        src={displayImg}
                        alt={scene.name}
                        fallbackSize={effectiveCols >= 8 ? 'compact' : 'card'}
                        loading="lazy"
                    />
                    <button
                        type="button"
                        tabIndex={-1}
                        className="nb-scene-pick-btn"
                        data-picked={sameQueued ? 'true' : (isQueued ? 'some' : undefined)}
                        aria-label={sameQueued ? `${scene.name} 씬 그대로 대기열에서 빼기` : `${scene.name} 씬 그대로 대기열에 넣기`}
                        aria-pressed={sameQueued ? 'true' : (isQueued ? 'mixed' : 'false')}
                        onClick={(event) => {
                            event.stopPropagation()
                            onToggleSceneQueued?.(scene.id)
                            lastScenePickAnchorRef.current = scene.id
                        }}
                    >
                        <span className="nb-scene-pick-visual">{sameQueued ? '✓' : (isQueued ? '·' : '')}</span>
                    </button>
                    {freshCount > 0 && (
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-scene-fresh-badge"
                            title={`새 결과 ${freshCount}장 보기`}
                            onClick={(event) => {
                                event.stopPropagation()
                                ;(onOpenFreshHistory ?? onOpenHistory)(scene.id)
                            }}
                        >
                            새 결과 {freshCount}
                        </button>
                    )}
                    {sceneSelectMode && sameQueued ? (
                        <div
                            className="nb-scene-stepper"
                            onClick={event => event.stopPropagation()}
                        >
                            <button
                                type="button"
                                tabIndex={-1}
                                aria-label={`${scene.name} 장수 1 줄이기`}
                                onClick={() => onSetSceneQueueCount?.(scene.id, Math.max(1, sameCount - 1))}
                            >
                                −
                            </button>
                            <span>{sameCount.toLocaleString('ko-KR')}장</span>
                            <button
                                type="button"
                                tabIndex={-1}
                                aria-label={`${scene.name} 장수 1 늘리기`}
                                onClick={() => onSetSceneQueueCount?.(scene.id, sameCount + 1)}
                            >
                                ＋
                            </button>
                        </div>
                    ) : (
                        <>
                            {isQueued && (
                                <span className="nb-scene-queue-badge" title="대기열 예정 장수">
                                    {scene.queuedCount}장 대기
                                </span>
                            )}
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
                        </>
                    )}
                </div>
                <b className="nb-scene-title" title={scene.name}>{scene.name}</b>
                {effectiveCols <= 4 && (
                    <span className="nb-scene-links" title={links.full || undefined}>
                        {links.line || '\u00A0'}
                    </span>
                )}
            </div>
        )
    }

    const keyHint = (actionId: ActionId) => (shortcutsEnabled ? formatKeyChordDisplay(bindings[actionId]) : '')
    const foldersKey = keyHint('zone.left')
    const foldersToggleHint = `${foldersCollapsed ? '폴더 패널 펼치기' : '폴더 패널 접기'}${foldersKey ? ` (${foldersKey})` : ''}`
    const prevFolderKey = keyHint('gallery.prevFolder')
    const nextFolderKey = keyHint('gallery.nextFolder')
    const folderHint = [
        folderBreadcrumb ? `${folderBreadcrumb} › ${folderName}` : folderName,
        [prevFolderKey && `이전 폴더 ${prevFolderKey}`, nextFolderKey && `다음 폴더 ${nextFolderKey}`].filter(Boolean).join(' · '),
    ].filter(Boolean).join('\n')

    return (
        <main
            ref={blockRef}
            data-block="gallery"
            className="nb-gallery-block"
            aria-label="이미지 갤러리"
            tabIndex={-1}
            onContextMenu={(event) => {
                if (Date.now() < swallowContextMenuUntilRef.current) {
                    event.preventDefault()
                }
            }}
        >
            <div className="nb-gallery-head" data-testid="gallery-head">
                <div className="nb-gallery-identity">
                    {centerStageLeading}
                    {onOpenFoldersOverlay && (
                        <button
                            type="button"
                            className="nb-act nb-mobile-folder-btn"
                            aria-expanded={foldersOverlayOpen}
                            aria-label={`폴더 열기: ${folderName}`}
                            data-testid="mobile-folder-trigger"
                            onClick={onOpenFoldersOverlay}
                        >
                            <Folder className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                            <span className="truncate">{folderName}</span>
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                        </button>
                    )}
                    <div className="nb-zone-head nb-gallery-title nb-gallery-desktop-only">
                        {folderBreadcrumb && (
                            <span className="nb-gallery-breadcrumb truncate text-xs text-muted-foreground" title={folderBreadcrumb}>
                                {folderBreadcrumb} ›
                            </span>
                        )}
                        <b title={folderHint}>{folderName}</b>
                        <ZoneKeyBadge zoneId="gallery" slot="main" />
                    </div>
                    <span className="nb-gallery-meta nb-gallery-desktop-only">
                        {galleryMode === 'images'
                            ? `${imagesTotalCount.toLocaleString('ko-KR')}장`
                            : `${scenes.length.toLocaleString('ko-KR')}개 씬`}
                    </span>
                </div>

                <OverflowRow label="갤러리" className="nb-gallery-actions" handleRef={headActionsRef}>
                    <OverflowItem key="mode" keep={9}>
                        {onOpenWiki ? (
                            <SwitchControl<'wiki' | 'scenes' | 'images'>
                                ariaLabel="갤러리 보기 대상"
                                value={galleryMode}
                                onChange={next => {
                                    if (next === 'wiki') onOpenWiki()
                                    else onGalleryModeChange(next)
                                }}
                                actionId="gallery.toggleMode"
                                zoneOnly="gallery"
                                options={[
                                    { value: 'wiki', label: '위키' },
                                    { value: 'scenes', label: '씬' },
                                    { value: 'images', label: '이미지' },
                                ]}
                            />
                        ) : (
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
                        )}
                    </OverflowItem>

                    {galleryMode === 'images' ? (
                        <>
                            <OverflowItem key="search" keep={8} className="nb-gallery-desktop-only">
                                <div className="nb-gallery-search">
                                    <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                    <input
                                        type="text"
                                        spellCheck={false}
                                        aria-label="이미지 검색"
                                        placeholder="태그·파일명 검색"
                                        value={imageSearch}
                                        onChange={e => onImageSearchChange?.(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Escape') {
                                                e.preventDefault()
                                                if (imageSearch) onImageSearchChange?.('')
                                                scrollRef.current?.focus()
                                            }
                                        }}
                                    />
                                    {imageSearch ? (
                                        <button
                                            type="button"
                                            aria-label="검색 지우기"
                                            className="text-muted-foreground hover:text-foreground"
                                            onClick={(e) => {
                                                e.currentTarget.parentElement?.querySelector('input')?.focus()
                                                onImageSearchChange?.('')
                                            }}
                                        >
                                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                                        </button>
                                    ) : (
                                        <ShortcutBadge actionId="gallery.search" zoneOnly="gallery" />
                                    )}
                                </div>
                            </OverflowItem>

                            <OverflowItem key="sort" keep={3} className="nb-gallery-desktop-only">
                                <label className="nb-gallery-sort">
                                    <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                    <select
                                        aria-label="이미지 정렬"
                                        value={imageSort}
                                        onChange={e => onImageSortChange?.(e.target.value as ImageSortKey)}
                                    >
                                        {IMAGE_SORT_OPTIONS.map(opt => (
                                            <option key={opt.key} value={opt.key}>{opt.label}</option>
                                        ))}
                                    </select>
                                    <ShortcutBadge actionId="gallery.sortImage" zoneOnly="gallery" />
                                </label>
                            </OverflowItem>

                            {onExportFolderImages && (
                                <OverflowItem key="export" keep={1} className="nb-gallery-desktop-only">
                                    <button
                                        type="button"
                                        className="nb-act text-xs"
                                        disabled={imagesTotalCount === 0}
                                        onClick={onExportFolderImages}
                                        aria-label="사진 보관함으로 내보내기"
                                        title="현재 폴더 이미지를 휴대폰 사진 보관함으로 내보내기"
                                    >
                                        <ImageDown className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>사진 보관함</span>
                                    </button>
                                </OverflowItem>
                            )}

                            {onImportFilesPicked && (
                                <OverflowItem key="import" keep={2} className="nb-gallery-desktop-only">
                                    <button
                                        type="button"
                                        className="nb-act text-xs"
                                        aria-label="이미지 가져오기"
                                        title="이미지 파일 가져오기"
                                        onClick={triggerImportFilePicker}
                                    >
                                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>가져오기</span>
                                    </button>
                                </OverflowItem>
                            )}
                        </>
                    ) : (
                        <>
                            <OverflowItem key="select" keep={2} className="nb-gallery-desktop-only">
                                <button
                                    type="button"
                                    className="nb-act text-xs"
                                    aria-pressed={sceneSelectMode}
                                    data-current={sceneSelectMode ? 'true' : undefined}
                                    onClick={() => setSceneSelectMode(prev => !prev)}
                                >
                                    <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>씬 선택</span>
                                    <ShortcutBadge actionId="gallery.selectMode" zoneOnly="gallery" />
                                </button>
                            </OverflowItem>
                            <OverflowItem key="new" keep={6}>
                                <button
                                    type="button"
                                    className="nb-act nb-gallery-new-btn text-xs"
                                    onClick={onNewScene}
                                >
                                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>새 씬</span>
                                    <ShortcutBadge actionId="gallery.newScene" zoneOnly="gallery" />
                                </button>
                            </OverflowItem>
                        </>
                    )}

                    {viewMode === 'grid' && !isNarrowGallery && (
                        <OverflowItem key="cols" keep={0} menuLabel="열 수" className="nb-gallery-desktop-only">
                            <div className="nb-cols-toggle" role="radiogroup" aria-label="카드 열 수">
                                {([
                                    { col: 2 as const, label: '2' },
                                    { col: 4 as const, label: '4' },
                                ]).map(opt => (
                                    <button
                                        key={opt.col}
                                        type="button"
                                        role="radio"
                                        aria-checked={effectiveCols === opt.col}
                                        data-current={effectiveCols === opt.col ? 'true' : undefined}
                                        onClick={() => onGalleryColsChange(opt.col)}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </OverflowItem>
                    )}

                    <OverflowItem key="view" keep={1} menuLabel="배치" className="nb-gallery-desktop-only">
                        <div className="nb-switch" role="radiogroup" aria-label="배치 방식">
                            <button
                                type="button"
                                role="radio"
                                aria-checked={viewMode === 'grid'}
                                aria-label="카드 보기"
                                data-current={viewMode === 'grid' ? 'true' : undefined}
                                data-icon-only="true"
                                className="nb-switch-opt"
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
                                data-icon-only="true"
                                className="nb-switch-opt"
                                onClick={() => onViewModeChange('list')}
                            >
                                <List className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <ShortcutBadge actionId="gallery.toggleView" zoneOnly="gallery" />
                        </div>
                    </OverflowItem>

                    {onToggleMobileRemote && (
                        <OverflowItem key="remote" keep={10} className="nb-gallery-mobile-only">
                            <button
                                ref={mobileMoreTriggerRef}
                                type="button"
                                className="nb-act nb-mobile-more-btn"
                                aria-expanded={mobileRemoteOpen}
                                aria-label="보기 설정 및 리모컨 열기"
                                data-testid="mobile-gallery-more-trigger"
                                onClick={onToggleMobileRemote}
                            >
                                <Menu className="h-4 w-4" aria-hidden="true" />
                            </button>
                        </OverflowItem>
                    )}
                </OverflowRow>
                {onToggleFoldersCollapsed && (
                    <button
                        type="button"
                        className="nb-act nb-desktop-folder-toggle"
                        data-icon-only="true"
                        aria-expanded={!foldersCollapsed}
                        aria-label={foldersCollapsed ? '폴더 패널 펼치기' : '폴더 패널 접기'}
                        title={foldersToggleHint}
                        data-testid="folders-rail-toggle"
                        onClick={onToggleFoldersCollapsed}
                    >
                        {foldersCollapsed
                            ? <PanelRightOpen className="h-5 w-5" aria-hidden="true" />
                            : <PanelRightClose className="h-5 w-5" aria-hidden="true" />}
                    </button>
                )}
            </div>

            {galleryMode === 'images' && (
                <FolderWatchNotice status={activeFolderWatchStatus} onRescan={onRescanFolder} />
            )}

            {galleryMode === 'scenes' && sceneSelectMode && (
                <div className="nb-batch-bar" role="toolbar" aria-label="씬 선택 일괄 장수 조절">
                    <OverflowRow label="씬 선택">
                        <OverflowItem key="count" keep={-1} className="nb-overflow-lead">
                            <span className="nb-batch-count">
                                <CheckSquare className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                                {queuedSceneIdsInFolder.length > 0
                                    ? `${queuedSceneIdsInFolder.length}개 씬 고름`
                                    : '카드를 클릭해 대량 생산에 넣을 씬을 고르세요'}
                            </span>
                        </OverflowItem>
                        <button
                            type="button"
                            className="nb-act min-h-7 text-xs"
                            onClick={() => onToggleScenesQueued?.(scenes.map(s => s.id))}
                        >
                            모두 선택
                        </button>
                        <OverflowItem key="count-1" keepOpen>
                            <button
                                type="button"
                                className="nb-act min-h-7 tabular-nums text-xs"
                                disabled={queuedSceneIdsInFolder.length === 0}
                                onClick={() => onAdjustScenesQueueCount?.(queuedSceneIdsInFolder, -1)}
                            >
                                −1
                            </button>
                        </OverflowItem>
                        <OverflowItem key="count1" keepOpen>
                            <button
                                type="button"
                                className="nb-act min-h-7 tabular-nums text-xs"
                                disabled={queuedSceneIdsInFolder.length === 0}
                                onClick={() => onAdjustScenesQueueCount?.(queuedSceneIdsInFolder, 1)}
                            >
                                +1
                            </button>
                        </OverflowItem>
                        <OverflowItem key="count5" keepOpen>
                            <button
                                type="button"
                                className="nb-act min-h-7 tabular-nums text-xs"
                                disabled={queuedSceneIdsInFolder.length === 0}
                                onClick={() => onAdjustScenesQueueCount?.(queuedSceneIdsInFolder, 5)}
                            >
                                +5
                            </button>
                        </OverflowItem>
                        <OverflowItem key="done" keep={9}>
                            <button
                                type="button"
                                className="nb-primary h-7 px-2.5 text-xs"
                                onClick={() => setSceneSelectMode(false)}
                            >
                                완료
                            </button>
                        </OverflowItem>
                    </OverflowRow>
                </div>
            )}

            {galleryMode === 'images' && activeSelectedList.length > 0 && (
                <div className="nb-batch-bar">
                    <OverflowRow label="고른 이미지">
                        <OverflowItem key="count" keep={-1} className="nb-overflow-lead">
                            <span className="nb-batch-count">
                                <CheckSquare className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                                현재 페이지 {activeSelectedList.length}장 선택됨
                            </span>
                        </OverflowItem>
                        <button
                            type="button"
                            className="nb-act min-h-7 text-xs"
                            onClick={() => onBatchRenameImages?.(activeSelectedList)}
                        >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            <span>이름 변경</span>
                        </button>
                        <button
                            type="button"
                            className="nb-act min-h-7 text-xs"
                            onClick={() => onBatchMoveImages?.(activeSelectedList)}
                        >
                            <FolderInput className="h-3 w-3" aria-hidden="true" />
                            <span>이동</span>
                        </button>
                        {onBatchExportImages && (
                            <button
                                type="button"
                                className="nb-act min-h-7 text-xs"
                                onClick={() => onBatchExportImages(activeSelectedList)}
                            >
                                <ImageDown className="h-3 w-3" aria-hidden="true" />
                                <span>사진 보관함으로 내보내기</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="nb-act min-h-7 text-xs text-destructive"
                            onClick={() => onBatchTrashImages?.(activeSelectedList)}
                        >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>휴지통</span>
                        </button>
                        <button
                            type="button"
                            className="nb-act min-h-7 text-xs"
                            onClick={() => onSelectedImageIdsChange?.(new Set())}
                        >
                            <X className="h-3 w-3" aria-hidden="true" />
                            <span>해제</span>
                        </button>
                    </OverflowRow>
                </div>
            )}

            <div ref={stageRef} className="nb-gallery-stage" data-more={hasMoreBelow ? 'true' : undefined}>
                <div
                    ref={scrollRef}
                    tabIndex={0}
                    className="nb-gallery-grid"
                    data-mode={galleryMode}
                    data-view={viewMode}
                    data-mondrian={viewMode === 'grid' ? 'true' : undefined}
                    data-cols={effectiveCols}
                    data-select-mode={sceneSelectMode ? 'true' : undefined}
                    style={{ ['--cols' as string]: effectiveCols }}
                    onScroll={updateScrollCue}
                    onKeyDown={handleGridKeyDown}
                >
                    {galleryMode === 'images' ? (
                        imagesLoading && images.length === 0 ? (
                            <div className="col-span-full py-10 text-center text-sm text-muted-foreground">
                                이미지를 불러오고 있어요…
                            </div>
                        ) : images.length === 0 ? (
                            <div className="nb-gallery-empty col-span-full">
                                <p className="text-base font-medium text-foreground">
                                    {imageSearch ? '검색 조건에 맞는 이미지가 없어요.' : '이 폴더에 색인된 이미지가 아직 없어요.'}
                                </p>
                                <p className="text-sm text-muted-foreground">
                                    이미지를 창에 끌어다 놓거나 가져오기 버튼으로 폴더에 추가할 수 있어요.
                                </p>
                                {onImportFilesPicked && (
                                    <button type="button" className="nb-primary h-10 px-4 text-sm" onClick={triggerImportFilePicker}>
                                        <Upload className="h-4 w-4" aria-hidden="true" />
                                        <span>이미지 가져오기</span>
                                    </button>
                                )}
                            </div>
                        ) : viewMode === 'list' ? (
                            <div className="nb-stack-list">
                                {contiguousRuns(images, img => img.model || '모델 정보 없음').flatMap(run => [
                                    <div key={`run:${run.items[0].id}`} className="nb-stratum-head">
                                        <b className="nb-stratum-title truncate" title={run.label}>{run.label}</b>
                                        <span className="nb-stratum-meta shrink-0">{run.items.length}장</span>
                                    </div>,
                                    ...run.items.map((img, offset) => {
                                        const idx = run.start + offset
                                        const selected = selectedImageIds.has(img.id)
                                        const focused = img.id === focusedImageId
                                        const displayImg = img.thumbUrl ?? img.fullUrl
                                        return (
                                            <div
                                                key={img.id}
                                                role="button"
                                                tabIndex={-1}
                                                data-image-id={img.id}
                                                data-current={focused ? 'true' : undefined}
                                                data-selected={selected ? 'true' : undefined}
                                                className="nb-stack-row nb-image-row"
                                                onClick={e => handleImageClick(img, idx, e)}
                                                onDoubleClick={() => onOpenImageInfo?.(img.id)}
                                                onTouchStart={e => startImageLongPress(img, e)}
                                                onTouchMove={moveImageLongPress}
                                                onTouchEnd={cancelLongPress}
                                                onTouchCancel={cancelLongPress}
                                                onContextMenu={(e) => {
                                                    e.preventDefault()
                                                    if (Date.now() < swallowContextMenuUntilRef.current) return
                                                    openContextMenuForImage(img, { x: e.clientX, y: e.clientY })
                                                }}
                                            >
                                                <div className="nb-scene-shot w-10">
                                                    <SafeThumbImage
                                                        src={displayImg}
                                                        alt={img.fileName}
                                                        fallbackSize="compact"
                                                        loading="lazy"
                                                    />
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    <p className="truncate font-semibold text-foreground">{img.fileName}</p>
                                                    <p className="truncate tabular-nums text-xs text-muted-foreground">
                                                        {img.width}×{img.height} · {formatCompactSize(img.fileSize)}
                                                    </p>
                                                </div>
                                                <span className="nb-image-row-seed shrink-0 tabular-nums text-xs text-muted-foreground">
                                                    {img.seed !== null ? `seed ${img.seed}` : '-'}
                                                </span>
                                                {onOpenImageContextMenu && (
                                                    <button
                                                        type="button"
                                                        tabIndex={-1}
                                                        className="nb-image-more-btn nb-image-more-row"
                                                        aria-label={`${img.fileName} 메뉴 열기`}
                                                        onTouchStart={e => e.stopPropagation()}
                                                        onClick={(e) => {
                                                            e.stopPropagation()
                                                            const rect = e.currentTarget.getBoundingClientRect()
                                                            openContextMenuForImage(img, { x: rect.left, y: rect.bottom + 4 })
                                                        }}
                                                    >
                                                        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                                                    </button>
                                                )}
                                            </div>
                                        )
                                    }),
                                ])}
                            </div>
                        ) : (
                            <div
                                className="nb-mondrian-grid"
                                data-uniform={imageMondrianLayout.isUniform ? 'true' : 'false'}
                                data-cols={imageMondrianLayout.cols}
                                style={{ ['--mondrian-gap' as string]: `${mondrianGap}px` }}
                            >
                                {imageMondrianLayout.bands.map(band => (
                                    <div
                                        key={band.bandIndex}
                                        className="nb-mondrian-band"
                                        style={{ ['--band-modules' as string]: imageMondrianLayout.cols === 4 ? 2 : 1 }}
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
                                                        {renderImageCard(cell.item.image, cell.visualIndex)}
                                                    </div>
                                                ))}
                                            </div>
                                        ))}
                                    </div>
                                ))}
                            </div>
                        )
                    ) : sceneSlice.items.length === 0 ? (
                        <div className="nb-gallery-empty col-span-full">
                            <p className="text-base font-medium text-foreground">이 폴더에 씬이 아직 없어요.</p>
                            <button type="button" className="nb-primary h-10 px-4 text-sm" onClick={onNewScene}>
                                <Plus className="h-4 w-4" aria-hidden="true" />
                                <span>첫 씬 만들기</span>
                                <ShortcutBadge actionId="gallery.newScene" zoneOnly="gallery" />
                            </button>
                        </div>
                    ) : viewMode === 'list' ? (
                        <div className="nb-stack-list">
                            {contiguousRuns(sceneSlice.items, scene => scene.folderName).flatMap(run => [
                                // A list that only shows the open folder has nothing to add by naming it.
                                sceneSlice.items.every(scene => scene.folderName === folderName) ? null : (
                                    <div key={`run:${run.items[0].id}`} className="nb-stratum-head">
                                        <b className="nb-stratum-title truncate" title={run.label}>{run.label}</b>
                                        <span className="nb-stratum-meta shrink-0">{run.items.length}개</span>
                                    </div>
                                ),
                                ...run.items.map((scene, offset) => {
                                    const links = formatLinkSummary(scene.linkLabels)
                                    const displayImg = scene.livePreviewUrl ?? scene.coverUrl
                                    const isQueued = (scene.queuedCount ?? 0) > 0
                                    const idx = run.start + offset
                                    const handleRowClick = (event: React.MouseEvent) => {
                                        if (event.shiftKey && lastScenePickAnchorRef.current && onToggleScenesQueued) {
                                            const anchorIdx = orderedScenes.findIndex(s => s.id === lastScenePickAnchorRef.current)
                                            if (anchorIdx >= 0) {
                                                const start = Math.min(anchorIdx, idx)
                                                const end = Math.max(anchorIdx, idx)
                                                onToggleScenesQueued(orderedScenes.slice(start, end + 1).map(s => s.id))
                                                onSelectScene(scene.id, false)
                                                return
                                            }
                                        }
                                        if (sceneSelectMode || event.ctrlKey || event.metaKey) {
                                            onToggleSceneQueued?.(scene.id)
                                            lastScenePickAnchorRef.current = scene.id
                                            onSelectScene(scene.id, false)
                                            return
                                        }
                                        onSelectScene(scene.id, true)
                                    }
                                    return (
                                        <div
                                            key={scene.id}
                                            role="button"
                                            tabIndex={-1}
                                            data-scene-card={scene.id}
                                            data-current={scene.id === activeSceneId ? 'true' : undefined}
                                            data-queued={isQueued ? 'true' : undefined}
                                            className="nb-stack-row nb-scene-row"
                                            onClick={handleRowClick}
                                        >
                                            <div className="nb-scene-shot w-10">
                                                <SafeThumbImage
                                                    src={displayImg}
                                                    alt={scene.name}
                                                    fallbackSize="compact"
                                                    loading="lazy"
                                                />
                                            </div>
                                            <div className="min-w-0 flex-[1.5]">
                                                <p className="truncate font-semibold text-foreground">{scene.name}</p>
                                                </div>
                                            <span className="min-w-0 flex-[1.4] truncate text-sm text-muted-foreground" title={links.full}>
                                                {links.line || '연결 없음'}
                                            </span>
                                            <span className="nb-scene-row-params min-w-0 flex-[1.2] truncate tabular-nums text-xs text-muted-foreground">
                                                {scene.paramsSummary}
                                            </span>
                                            <button
                                                type="button"
                                                className="nb-act min-h-7 min-w-[72px] shrink-0 justify-center px-2 tabular-nums text-xs"
                                                onClick={(event) => {
                                                    event.stopPropagation()
                                                    onOpenHistory(scene.id)
                                                }}
                                            >
                                                {scene.shotCount}장
                                            </button>
                                        </div>
                                    )
                                }),
                            ])}
                        </div>
                    ) : (
                        <div
                            className="nb-mondrian-grid"
                            data-uniform={sceneMondrianLayout.isUniform ? 'true' : 'false'}
                            data-cols={sceneMondrianLayout.cols}
                            style={{ ['--mondrian-gap' as string]: `${mondrianGap}px` }}
                        >
                            {sceneMondrianLayout.bands.map(band => (
                                <div
                                    key={band.bandIndex}
                                    className="nb-mondrian-band"
                                    style={{ ['--band-modules' as string]: sceneMondrianLayout.cols === 4 ? 2 : 1 }}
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
                                                    {renderSceneCard(cell.item.scene, cell.visualIndex)}
                                                </div>
                                            ))}
                                        </div>
                                    ))}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {galleryMode === 'scenes' && sceneSlice.pages > 1 && (
                <div className="nb-gallery-foot">
                    <Pager page={sceneSlice.page} pages={sceneSlice.pages} onPageChange={setScenePage} zoneId="gallery" />
                </div>
            )}

            {galleryMode === 'images' && imagesTotalPages > 1 && onImagesPageChange && (
                <div className="nb-gallery-foot">
                    <Pager page={imagesPage} pages={imagesTotalPages} onPageChange={onImagesPageChange} zoneId="gallery" />
                </div>
            )}
        </main>
    )
}
