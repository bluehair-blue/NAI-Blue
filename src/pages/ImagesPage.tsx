import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useLocation, useNavigate } from 'react-router'
import {
    ArrowLeft,
    BookOpen,
    CheckSquare,
    Folder,
    History,
    Image as ImageIcon,
    ImageDown,
    Images,
    LayoutGrid,
    List,
    SlidersHorizontal,
    Upload,
} from 'lucide-react'
import '@/styles/images-workbench.css'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { SplitHandle } from '@/components/workbench/SplitHandle'
import { EditModal } from '@/components/workbench/WorkbenchModals'
import { useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import {
    inferGalleryMimeType,
    sanitizeAlbumSubdir,
    type GalleryExportItemSpec,
} from '@/domain/mobile/gallery-export'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { toast } from '@/lib/toast'
import { isMobileRuntime } from '@/platform/runtime'
import { getMediaStorageRoot } from '@/platform/storage'
import { defaultTagAutocompleteService } from '@/services/autocomplete/tag-autocomplete-service'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useWorkbenchImagesRuntime } from '@/hooks/useWorkbenchImagesRuntime'
import { GalleryExportDialog } from '@/components/mobile/GalleryExportDialog'
import { MobileFloatingRemote, type MobileRemoteAction } from '@/components/mobile/MobileFloatingRemote'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { BoardBlock } from '@/components/images/BoardBlock'
import { EditorBlock } from '@/components/images/EditorBlock'
import { EmbeddedCharacterSheetHost } from '@/components/library-workbench/EmbeddedCharacterSheetHost'
import { FoldersBlock } from '@/components/images/FoldersBlock'
import { GalleryBlock } from '@/components/images/GalleryBlock'
import { HistoryBlock } from '@/components/images/HistoryBlock'
import { LaunchCenterWiki } from '@/components/images/LaunchCenterWiki'
import { LeftGenerationDock } from '@/components/images/LeftGenerationDock'
import type { WikiBridgeAction } from '@/domain/workbench/launch-wiki'
import { buildDataSectionUrl, buildSettingsSectionUrl, type DataSectionId, type SettingsSectionId } from '@/domain/workbench/section-routes'
import {
    ImageContextMenu,
    type ImageContextActionId,
    type ImageContextMenuTarget,
} from '@/components/images/ImageContextMenu'
import { ImageDropImportDialog } from '@/components/images/ImageDropImportDialog'
import { ImageInfoDialog } from '@/components/images/ImageInfoDialog'
import { ImageMoveDialog } from '@/components/images/ImageMoveDialog'
import { ImageRenameDialog } from '@/components/images/ImageRenameDialog'
import { focusMatrixStage, ProductionMatrixStage } from '@/components/production/ProductionMatrixStage'

function isImageFile(file: File): boolean {
    if (file.type === 'image/png' || file.type === 'image/webp' || file.type === 'image/jpeg') return true
    return /\.(?:png|webp|jpe?g)$/i.test(file.name)
}

function normalizeSlashes(value: string): string {
    return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function toAppDataRelativePath(
    filePath: string,
    fileName: string,
    appDataRoot: string | null,
    albumSubdir: string | null,
): string {
    const cleanPath = filePath.replace(/\\/g, '/')
    if (appDataRoot) {
        const cleanRoot = normalizeSlashes(appDataRoot)
        if (cleanPath.startsWith(`${cleanRoot}/`)) {
            return cleanPath.slice(cleanRoot.length + 1)
        }
        const userPrefix = '/data/user/0/'
        const legacyPrefix = '/data/data/'
        if (cleanRoot.startsWith(userPrefix) && cleanPath.startsWith(legacyPrefix)) {
            const altRoot = `${legacyPrefix}${cleanRoot.slice(userPrefix.length)}`
            if (cleanPath.startsWith(`${altRoot}/`)) {
                return cleanPath.slice(altRoot.length + 1)
            }
        } else if (cleanRoot.startsWith(legacyPrefix) && cleanPath.startsWith(userPrefix)) {
            const altRoot = `${userPrefix}${cleanRoot.slice(legacyPrefix.length)}`
            if (cleanPath.startsWith(`${altRoot}/`)) {
                return cleanPath.slice(altRoot.length + 1)
            }
        }
    }
    if (
        cleanPath
        && !cleanPath.startsWith('/')
        && !cleanPath.includes('://')
        && !cleanPath.startsWith('memory:')
        && !/^[A-Za-z]:\//.test(cleanPath)
    ) {
        return cleanPath
    }
    const outputMarkerIdx = cleanPath.indexOf('NAI_Blue_Output/')
    if (outputMarkerIdx >= 0) {
        return cleanPath.slice(outputMarkerIdx)
    }
    const cleanSub = albumSubdir ? `${albumSubdir}/` : ''
    return `NAI_Blue_Output/${cleanSub}${fileName}`
}

function formatDefaultAlbumSubdir(folderName: string | null | undefined): string {
    const trimmed = folderName?.trim() ?? ''
    if (!trimmed || trimmed === '기본 출력') return ''
    return sanitizeAlbumSubdir(trimmed) ?? ''
}

/** Focuses the Scene the list cursor is on; false while the list is not on screen. */
function focusSceneList(root: ParentNode | null): boolean {
    const target = root?.querySelector<HTMLElement>('.nb-dock-scene-groups [role="checkbox"][tabindex="0"]')
        ?? root?.querySelector<HTMLElement>('.nb-dock-multi-body input')
    if (!target || target.getClientRects().length === 0) return false
    target.focus()
    return true
}

/** The Scene list in the dock and the matrix in the center answer to the same shortcuts, so they form one zone. */
function ProductionFocusZone({ gridRef, home, canEscape, onEscape }: {
    readonly gridRef: RefObject<HTMLDivElement | null>
    readonly home: boolean
    readonly canEscape: () => boolean
    readonly onEscape: () => boolean
}) {
    useFocusZone({
        id: 'production',
        title: '다수 생성',
        slot: 'bottom',
        page: 'images',
        ref: gridRef,
        home,
        onFocus: () => { if (!focusSceneList(gridRef.current)) focusMatrixStage(gridRef.current) },
        canLeave: canEscape,
        onLeave: onEscape,
    })
    return null
}

export function ImagesPage() {
    const navigate = useNavigate()
    const location = useLocation()
    const rt = useWorkbenchImagesRuntime()
    const [embeddedRenameSignal, setEmbeddedRenameSignal] = useState(0)
    const [renameSceneId, setRenameSceneId] = useState<string | null>(null)
    const [savePresetOpen, setSavePresetOpen] = useState(false)
    // Phase 6 overlay states
    const [contextMenuTarget, setContextMenuTarget] = useState<ImageContextMenuTarget | null>(null)
    const [infoImageId, setInfoImageId] = useState<string | null>(null)
    const [renameImageIds, setRenameImageIds] = useState<readonly string[] | null>(null)
    const [moveImageIds, setMoveImageIds] = useState<readonly string[] | null>(null)
    const [renameFolderId, setRenameFolderId] = useState<string | null>(null)
    const [moveFolderId, setMoveFolderId] = useState<string | null>(null)
    const [dropImportFiles, setDropImportFiles] = useState<readonly File[] | null>(null)
    const [globalDragOver, setGlobalDragOver] = useState(false)
    // Phase 13 mobile overlays & gallery export states
    const [foldersOverlayOpen, setFoldersOverlayOpen] = useState(false)
    const [mobileRemoteOpen, setMobileRemoteOpen] = useState(false)
    const [mobileCols, setMobileCols] = useState<1 | 2 | 4>(2)
    const mobileMoreTriggerRef = useRef<HTMLButtonElement | null>(null)
    const [sceneSelectMode, setSceneSelectMode] = useState(false)
    const foldersCollapsed = useWorkbenchShellStore(state => state.foldersCollapsed)
    const setFoldersCollapsed = useWorkbenchShellStore(state => state.setFoldersCollapsed)
    const [galleryExportState, setGalleryExportState] = useState<{
        readonly items: readonly GalleryExportItemSpec[]
        readonly defaultAlbumSubdir: string
    } | null>(null)
    const appDataRootRef = useRef<string | null>(null)

    useEffect(() => {
        let active = true
        void getMediaStorageRoot()
            .then(root => {
                if (active && root) appDataRootRef.current = root
            })
            .catch(() => undefined)
        return () => { active = false }
    }, [])

    const gridRef = useRef<HTMLDivElement | null>(null)
    // Same widths as the grid in workbench.css: folders float below 1280px, the dock covers the page up to 900px.
    const compact = useMediaQuery('(max-width: 900px)')
    const narrow = useMediaQuery('(max-width: 1279px)')
    const multi = rt.dockMode === 'multi'
    const wikiShown = rt.centerStageTab === 'wiki'
    const matrixShown = multi && rt.centerStageTab === 'matrix'
    const drilldown = rt.dockDrilldown
    const editsSingle = !multi && rt.sheetKind === 'single'
    const dockShown = !compact || rt.mobileDockOpen
    const foldersOpen = narrow ? foldersOverlayOpen : !foldersCollapsed
    const [pickingSingleFolder, setPickingSingleFolder] = useState(false)
    const openSceneById = rt.openSceneById

    // Consume `?openScene=<sceneId>` deep-links from Presets / Characters `쓰는 곳` (preserving `?backend=mock`).
    useEffect(() => {
        const params = new URLSearchParams(location.search)
        const targetSceneId = params.get('openScene')
        if (!targetSceneId) return
        if (openSceneById(targetSceneId)) {
            params.delete('openScene')
            const cleanSearch = params.toString()
            navigate(`${location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}`, { replace: true })
            requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
        }
    }, [location.pathname, location.search, navigate, openSceneById])

    const focusCenterStage = useCallback(() => {
        if (workbenchFocusRegistry.goToZone('wiki', false)) return
        if (!workbenchFocusRegistry.goToZone('gallery', false)) {
            focusMatrixStage(gridRef.current?.querySelector('.nb-matrix-stage') ?? null)
        }
    }, [])

    // F1 always brings up the Launch Center Wiki and focuses its search input.
    useWorkbenchAction({
        actionId: 'global.help',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            rt.openWiki()
            return true
        },
    })

    // Non-destructive wiki bridge: switches tabs, dock mode, or editor step/focus only — never overwrites prompts or starts generation.
    const handleWikiBridgeAction = useCallback((action: WikiBridgeAction) => {
        switch (action.kind) {
            case 'dock-single-step':
                rt.setDockMode('single', { openMobile: true, keepCenterTab: true })
                rt.setActiveStep(action.step)
                requestAnimationFrame(() => {
                    workbenchFocusRegistry.goToZone('editor', false)
                    if (action.openSettings) {
                        requestAnimationFrame(() => {
                            gridRef.current?.querySelector<HTMLElement>('[data-settings-box] button, [data-settings-box] input')?.focus()
                        })
                    }
                })
                break
            case 'dock-multi':
                rt.openDock('multi')
                requestAnimationFrame(() => workbenchFocusRegistry.goToZone('production', false))
                break
            case 'center-gallery':
                rt.setGalleryMode(action.mode)
                rt.setCenterStageTab('gallery')
                requestAnimationFrame(focusCenterStage)
                break
            case 'open-history':
                rt.openHistory()
                requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
                break
            case 'navigate': {
                if (action.path === '/data' && action.section) {
                    navigate(buildDataSectionUrl(action.section as DataSectionId, location.search))
                } else if (action.path === '/settings' && action.section) {
                    navigate(buildSettingsSectionUrl(action.section as SettingsSectionId, location.search))
                } else {
                    navigate(`${action.path}${location.search}`)
                }
                break
            }
        }
    }, [rt, focusCenterStage, navigate, location.search])
    const focusZoneSoon = (zoneId: string) => requestAnimationFrame(() => workbenchFocusRegistry.goToZone(zoneId, false))

    // Where focus was before a drilldown or the history covered it. A control that is gone hands over to `fallback`.
    const drilldownOpenerRef = useRef<Element | null>(null)
    const historyOpenerRef = useRef<Element | null>(null)
    const returnFocus = useCallback((opener: RefObject<Element | null>, fallback: () => void) => {
        const element = opener.current
        opener.current = null
        requestAnimationFrame(() => {
            if (element instanceof HTMLElement && element !== document.body && element.getClientRects().length > 0) element.focus()
            else fallback()
        })
    }, [])

    // Keep shortcut legend synchronized with the dock and its layers.
    useEffect(() => {
        workbenchFocusRegistry.notify()
    }, [
        rt.dockMode, drilldown, rt.centerStageTab, rt.mobileDockOpen, rt.historyOpen, rt.boardOpen,
        rt.productionUi.rulesOpen, rt.selectedImageIds.size, sceneSelectMode,
    ])

    // ---- Folder rail: a column on wide screens, a drawer below 1280px ----

    const setFoldersOpen = useCallback((open: boolean) => {
        if (narrow) setFoldersOverlayOpen(open)
        else setFoldersCollapsed(!open)
        if (!open) requestAnimationFrame(focusCenterStage)
    }, [narrow, setFoldersCollapsed, focusCenterStage])

    useEffect(() => {
        setFoldersOverlayOpen(false)
        if (!compact) setMobileRemoteOpen(false)
    }, [compact, narrow])

    useWorkbenchAction({
        actionId: 'zone.left',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (foldersOpen && workbenchFocusRegistry.getActiveZone()?.id === 'folders') {
                setFoldersOpen(false)
                return true
            }
            if (!foldersOpen) setFoldersOpen(true)
            focusZoneSoon('folders')
            return true
        },
    })

    // ---- History covers the center only; on narrow screens the dock steps aside for it ----

    const dockBeforeHistoryRef = useRef(false)
    const handleOpenHistory = useCallback(() => {
        historyOpenerRef.current = document.activeElement
        dockBeforeHistoryRef.current = compact && rt.mobileDockOpen
        rt.setMobileDockOpen(false)
        rt.openHistory()
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
    }, [rt, compact])

    const handleCloseHistory = useCallback(() => {
        rt.closeHistory()
        if (dockBeforeHistoryRef.current) rt.setMobileDockOpen(true)
        dockBeforeHistoryRef.current = false
        returnFocus(historyOpenerRef, focusCenterStage)
    }, [rt, returnFocus, focusCenterStage])

    const handleToggleHistory = useCallback(() => {
        if (rt.historyOpen) handleCloseHistory()
        else handleOpenHistory()
    }, [rt.historyOpen, handleCloseHistory, handleOpenHistory])

    const handleOpenHistoryForScene = useCallback((sceneId: string) => {
        rt.selectScene(sceneId, false)
        rt.setHistoryScope('scene')
        handleOpenHistory()
    }, [rt, handleOpenHistory])

    const handleOpenShotInQueueHistory = useCallback((imageId: string) => {
        rt.setHistoryScope('queue')
        if (imageId) rt.setActiveHistoryShotId(imageId)
        handleOpenHistory()
    }, [rt, handleOpenHistory])

    // Consume cross-page History open requests from BottomQueueBar (e.g. recent shot click or '새 결과 보기').
    useEffect(() => {
        if (!rt.pendingHistoryRequest) return
        const req = rt.consumePendingHistoryRequest()
        if (!req) return
        rt.setHistoryScope(req.scope)
        if (req.shotId) rt.setActiveHistoryShotId(req.shotId)
        handleOpenHistory()
    }, [rt, handleOpenHistory])

    // Alt+S: open the history, focus it when it is open elsewhere, close it from inside.
    useWorkbenchAction({
        actionId: 'zone.side',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (rt.historyOpen && workbenchFocusRegistry.getActiveZone()?.id !== 'history') {
                return workbenchFocusRegistry.goToZone('history', false)
            }
            handleToggleHistory()
            return true
        },
    })

    // ---- Generation dock ----

    const handleModeChange = useCallback((mode: 'single' | 'multi') => {
        rt.setBoardOpen(false)
        rt.setDockMode(mode)
    }, [rt])

    const handleEditSingle = useCallback(() => {
        rt.setBoardOpen(false)
        rt.openSheet('single')
        focusZoneSoon('editor')
    }, [rt])

    const handleEditWorkScene = useCallback(() => {
        rt.openSheet('scene')
        focusZoneSoon('editor')
    }, [rt])

    const handleCloseMobileDock = useCallback(() => {
        rt.setBoardOpen(false)
        rt.setMobileDockOpen(false)
        requestAnimationFrame(focusCenterStage)
    }, [rt, focusCenterStage])

    const handleOpenSceneList = useCallback(() => {
        rt.openDock('multi')
        focusZoneSoon('production')
    }, [rt])

    const handleReturnToMatrix = () => {
        rt.setCenterStageTab('matrix')
        requestAnimationFrame(focusCenterStage)
    }

    const handleOpenRules = useCallback(() => {
        rt.exitDockDrilldown()
        rt.patchProductionUi({ rulesOpen: true })
        rt.setMobileDockOpen(true)
        requestAnimationFrame(() => {
            const toggle = gridRef.current?.querySelector<HTMLElement>('.nb-dock-rules-toggle')
            toggle?.focus()
            toggle?.closest('section')?.scrollIntoView({ block: 'start' })
        })
    }, [rt])

    const handleEditProductionScene = useCallback((sceneId: string) => {
        if (!drilldown) drilldownOpenerRef.current = document.activeElement
        rt.selectScene(sceneId, false)
        rt.openDockDrilldown({ kind: 'scene', sceneId })
        focusZoneSoon('editor')
    }, [rt, drilldown])

    const handleEditProductionCharacter = useCallback((characterId: string) => {
        if (!drilldown) drilldownOpenerRef.current = document.activeElement
        rt.setBoardOpen(false)
        rt.openDockDrilldown({ kind: 'character', characterId })
        focusZoneSoon('editor')
    }, [rt, drilldown])

    const handleExitDrilldown = useCallback(() => {
        rt.setBoardOpen(false)
        rt.exitDockDrilldown()
        returnFocus(drilldownOpenerRef, () => workbenchFocusRegistry.goToZone('production', false))
    }, [rt, returnFocus])

    useWorkbenchAction({
        actionId: 'images.single',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            rt.setActiveStep(1)
            handleEditSingle()
            return true
        },
    })

    // Alt+V: the Scene list; pressed again inside the list it moves on to the matrix.
    useWorkbenchAction({
        actionId: 'zone.bottom',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            const inList = matrixShown && !drilldown && document.activeElement?.closest('[data-block="dock"]')
            if (inList && !compact) {
                focusCenterStage()
                return true
            }
            rt.setBoardOpen(false)
            handleOpenSceneList()
            return true
        },
    })

    // Alt+C: whatever the dock is editing; the dock itself never closes.
    useWorkbenchAction({
        actionId: 'zone.edit',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            rt.setMobileDockOpen(true)
            focusZoneSoon(multi && !drilldown ? 'production' : 'editor')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'global.generate',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay()
            && !rt.pendingConsent
            && !rt.productionSnap.pendingConsent,
        run: () => {
            if (multi && !drilldown) {
                void rt.productionScheduler.start({ requireExplicitConfirmIfPaid: !rt.productionSnap.running })
                return true
            }
            if (drilldown?.kind === 'character' || !rt.activeSceneRecord) return false
            void rt.requestGenerate()
            return true
        },
    })

    // ---- Escape: one layer at a time, from the innermost; the dock stays on wide screens ----

    const rulesOpen = dockShown && multi && !drilldown && rt.productionUi.rulesOpen
    const canEscapeLayer = () => foldersOverlayOpen || rulesOpen || (dockShown && Boolean(drilldown)) || rt.historyOpen
    const escapeLayer = (): boolean => {
        if (foldersOverlayOpen) {
            setFoldersOpen(false)
            return true
        }
        if (rulesOpen) {
            const inside = document.activeElement?.closest('.nb-dock-rules-section')
            rt.patchProductionUi({ rulesOpen: false })
            if (inside) gridRef.current?.querySelector<HTMLElement>('.nb-dock-rules-toggle')?.focus()
            return true
        }
        if (dockShown && drilldown) {
            handleExitDrilldown()
            return true
        }
        if (rt.historyOpen) {
            handleCloseHistory()
            return true
        }
        return false
    }
    const gallerySelection = !matrixShown && (sceneSelectMode || rt.selectedImageIds.size > 0)
    const canEscapeDock = () => canEscapeLayer() || gallerySelection || (compact && rt.mobileDockOpen)
    const escapeDock = (): boolean => {
        if (escapeLayer()) return true
        if (gallerySelection) {
            setSceneSelectMode(false)
            rt.setSelectedImageIds(new Set())
        } else if (compact && rt.mobileDockOpen) {
            handleCloseMobileDock()
        }
        // Handled either way: with nothing left to close, Escape must not move focus out of the dock.
        return true
    }

    const folderNameById = useMemo(() => {
        const map = new Map<string, string>()
        for (const opt of rt.moveFolderOptions) {
            map.set(opt.folderId, opt.name)
        }
        return map
    }, [rt.moveFolderOptions])

    const ensureAppDataRoot = useCallback(async (): Promise<string | null> => {
        if (appDataRootRef.current) return appDataRootRef.current
        try {
            const root = await getMediaStorageRoot()
            appDataRootRef.current = root
            return root
        } catch {
            return null
        }
    }, [])

    const buildGalleryExportItem = useCallback((
        entry: { readonly filePath: string; readonly fileName: string; readonly folderId?: string },
        explicitAlbumSubdir: string | null,
        resolvedAppDataRoot: string | null,
    ): GalleryExportItemSpec => {
        const resolvedFolderName = entry.folderId ? folderNameById.get(entry.folderId) : undefined
        const subdir = explicitAlbumSubdir ?? (resolvedFolderName ? formatDefaultAlbumSubdir(resolvedFolderName) || null : null)
        return {
            relativePath: toAppDataRelativePath(entry.filePath, entry.fileName, resolvedAppDataRoot, subdir),
            albumSubdir: subdir,
            displayName: entry.fileName,
            mimeType: inferGalleryMimeType(entry.fileName),
        }
    }, [folderNameById])

    const openGalleryExportForImageIds = useCallback(async (imageIds: readonly string[]) => {
        const resolvedRoot = await ensureAppDataRoot()
        const defaultSubdir = formatDefaultAlbumSubdir(rt.activeFolderName)
        const specs: GalleryExportItemSpec[] = []
        for (const id of imageIds) {
            const item = rt.findImageItemById(id)
            if (item) {
                specs.push(buildGalleryExportItem(item, defaultSubdir || null, resolvedRoot))
            }
        }
        if (specs.length === 0) {
            toast({
                title: '내보낼 이미지를 찾지 못했어요',
                description: '현재 폴더나 기록에서 이미지를 다시 골라 주세요.',
                variant: 'destructive',
            })
            return
        }
        setGalleryExportState({
            items: specs,
            defaultAlbumSubdir: defaultSubdir,
        })
    }, [rt, buildGalleryExportItem, ensureAppDataRoot])

    const openGalleryExportForFolder = useCallback(async (folderId: string | null, folderName: string) => {
        const resolvedRoot = await ensureAppDataRoot()
        const defaultSubdir = formatDefaultAlbumSubdir(folderName)
        const collected: GalleryExportItemSpec[] = []
        const folderScope = rt.resolveFolderImageScope(folderId)
        try {
            const index = getRuntimeImageIndex()
            let page = 1
            let totalPages = 1
            const maxPages = 50
            while (page <= totalPages && page <= maxPages) {
                const res = await index.queryPage({
                    ...folderScope,
                    page,
                    pageSize: 200,
                    sortBy: 'created_desc',
                    excludeHidden: true,
                })
                for (const item of res.items) {
                    collected.push(buildGalleryExportItem(item, defaultSubdir || null, resolvedRoot))
                }
                totalPages = Math.max(1, res.totalPages)
                if (res.items.length === 0) break
                page += 1
            }
        } catch {
            // Fall back to loaded gallery images if index query fails.
        }
        if (collected.length === 0 && (!folderId || folderId === rt.activeFolderId)) {
            for (const img of rt.galleryImages) {
                collected.push(buildGalleryExportItem(img, defaultSubdir || null, resolvedRoot))
            }
        }
        if (collected.length === 0) {
            toast({
                title: '이 폴더에 내보낼 이미지가 없어요',
                description: '이미지가 저장된 폴더를 골라 다시 시도해 주세요.',
            })
            return
        }
        setGalleryExportState({
            items: collected,
            defaultAlbumSubdir: defaultSubdir,
        })
    }, [rt.activeFolderId, rt.galleryImages, buildGalleryExportItem, ensureAppDataRoot])

    // ---- Android LIFO back stack registrations (boolean open flags preserve true opening order) ----
    const closeFoldersRef = useRef(setFoldersOpen)
    closeFoldersRef.current = setFoldersOpen
    const closeMobileDockRef = useRef(handleCloseMobileDock)
    closeMobileDockRef.current = handleCloseMobileDock
    const exitDrilldownRef = useRef(handleExitDrilldown)
    exitDrilldownRef.current = handleExitDrilldown
    const closeRulesRef = useRef(rt.patchProductionUi)
    closeRulesRef.current = rt.patchProductionUi
    const handleCloseHistoryRef = useRef(handleCloseHistory)
    handleCloseHistoryRef.current = handleCloseHistory
    const setBoardOpenRef = useRef(rt.setBoardOpen)
    setBoardOpenRef.current = rt.setBoardOpen

    const foldersOnBackStack = foldersOverlayOpen && (compact || isMobileRuntime)
    useEffect(() => {
        if (!foldersOnBackStack) return
        return mobileBackStack.push({
            id: 'images-folders-overlay',
            kind: 'overlay',
            onClose: () => closeFoldersRef.current(false),
        })
    }, [foldersOnBackStack])

    // The dock is a layer to go back from only where it covers the page.
    const dockCovers = compact && rt.mobileDockOpen
    useEffect(() => {
        if (!dockCovers) return
        return mobileBackStack.push({
            id: 'images-dock',
            kind: 'sheet',
            onClose: () => closeMobileDockRef.current(),
        })
    }, [dockCovers])

    const drilldownCovers = dockCovers && drilldown !== null
    useEffect(() => {
        if (!drilldownCovers) return
        return mobileBackStack.push({
            id: 'images-dock-drilldown',
            kind: 'sheet',
            onClose: () => exitDrilldownRef.current(),
        })
    }, [drilldownCovers])

    const rulesCover = dockCovers && rulesOpen
    useEffect(() => {
        if (!rulesCover) return
        return mobileBackStack.push({
            id: 'production-rules-overlay',
            kind: 'overlay',
            onClose: () => closeRulesRef.current({ rulesOpen: false }),
        })
    }, [rulesCover])

    useEffect(() => {
        if (!rt.boardOpen) return
        return mobileBackStack.push({
            id: 'images-board-overlay',
            kind: 'overlay',
            onClose: () => setBoardOpenRef.current(false),
        })
    }, [rt.boardOpen])

    useEffect(() => {
        if (!rt.historyOpen) return
        return mobileBackStack.push({
            id: 'images-history-overlay',
            kind: 'overlay',
            onClose: () => handleCloseHistoryRef.current(),
        })
    }, [rt.historyOpen])

    const isInfoOpen = infoImageId !== null
    useEffect(() => {
        if (!isInfoOpen) return
        return mobileBackStack.push({
            id: 'images-info-dialog',
            kind: 'modal',
            onClose: () => setInfoImageId(null),
        })
    }, [isInfoOpen])

    const isRenameImagesOpen = renameImageIds !== null
    useEffect(() => {
        if (!isRenameImagesOpen) return
        return mobileBackStack.push({
            id: 'images-rename-dialog',
            kind: 'modal',
            onClose: () => setRenameImageIds(null),
        })
    }, [isRenameImagesOpen])

    const isMoveImagesOpen = moveImageIds !== null
    useEffect(() => {
        if (!isMoveImagesOpen) return
        return mobileBackStack.push({
            id: 'images-move-dialog',
            kind: 'modal',
            onClose: () => setMoveImageIds(null),
        })
    }, [isMoveImagesOpen])

    const isMoveFolderOpen = moveFolderId !== null
    useEffect(() => {
        if (!isMoveFolderOpen) return
        return mobileBackStack.push({
            id: 'images-move-folder-dialog',
            kind: 'modal',
            onClose: () => setMoveFolderId(null),
        })
    }, [isMoveFolderOpen])

    const isDropImportOpen = dropImportFiles !== null
    useEffect(() => {
        if (!isDropImportOpen) return
        return mobileBackStack.push({
            id: 'images-drop-import-dialog',
            kind: 'modal',
            onClose: () => setDropImportFiles(null),
        })
    }, [isDropImportOpen])

    const handleImageContextAction = useCallback((action: ImageContextActionId, target: ImageContextMenuTarget) => {
        const anchorId = target.anchorImageId
        const batchIds = target.selectedImageIds.length > 0 ? target.selectedImageIds : [anchorId]
        switch (action) {
            case 'sendToTools':
                void rt.sendImageToTools(anchorId, () => navigate('/tools'))
                break
            case 'saveAsScene':
                void rt.saveImageAsScene(anchorId)
                break
            case 'saveAsPreset':
                void rt.saveImageAsPreset(anchorId)
                break
            case 'saveAsCharacter':
                void rt.saveImageAsCharacter(anchorId)
                break
            case 'loadSettings':
                void rt.loadHistorySettingsToEditor(anchorId)
                break
            case 'applySeed': {
                const item = rt.findImageItemById(anchorId)
                if (item && item.seed !== null) rt.applyHistorySeed(item.seed)
                break
            }
            case 'rename':
                setRenameImageIds(batchIds)
                break
            case 'move':
                setMoveImageIds(batchIds)
                break
            case 'exportToGallery':
                void openGalleryExportForImageIds(batchIds)
                break
            case 'openFolder':
                void rt.openImageFolder(anchorId)
                break
            case 'showInfo':
                rt.ensureImageDetailLoaded(anchorId)
                setInfoImageId(anchorId)
                break
            case 'trash':
                void rt.trashImages(batchIds)
                break
        }
    }, [rt, navigate, openGalleryExportForImageIds])

    const handleRootDragOver = (event: React.DragEvent<HTMLDivElement>) => {
        // Ignore internal app drags (chips, reorder) and drops targeting Step 4 Reference zones.
        if (!event.dataTransfer.types.includes('Files')) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if ((event.target as Element | null)?.closest('[data-ref-drop-zone]')) {
            if (globalDragOver) setGlobalDragOver(false)
            return
        }
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        if (!globalDragOver) setGlobalDragOver(true)
    }

    const handleRootDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setGlobalDragOver(false)
    }

    const handleRootDrop = (event: React.DragEvent<HTMLDivElement>) => {
        setGlobalDragOver(false)
        if (!event.dataTransfer.types.includes('Files')) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if ((event.target as Element | null)?.closest('[data-ref-drop-zone]')) return
        event.preventDefault()
        const allFiles = Array.from(event.dataTransfer.files)
        if (allFiles.length === 0) return
        const validImages = allFiles.filter(isImageFile)
        if (validImages.length === 0) {
            toast({
                title: '지원하지 않는 파일이에요',
                description: 'PNG, WebP, JPEG 이미지만 가져올 수 있어요.',
                variant: 'destructive',
            })
            return
        }
        if (validImages.length < allFiles.length) {
            toast({
                title: `이미지 ${validImages.length}장만 골라냈어요`,
                description: `이미지 외 ${allFiles.length - validImages.length}개 파일은 건너뛰었어요.`,
            })
        }
        setDropImportFiles(validImages)
    }

    const renameTargetName = renameSceneId
        ? (rt.galleryScenes.find(s => s.id === renameSceneId)?.name ?? rt.activeSceneMeta?.name ?? '')
        : ''

    const renameFolderTargetName = renameFolderId
        ? (rt.moveFolderOptions.find(f => f.folderId === renameFolderId)?.name ?? '')
        : ''

    const infoItem = infoImageId ? rt.findImageItemById(infoImageId) : null
    const infoDetail = infoImageId ? (rt.shotDetailsMap[infoImageId] ?? null) : null
    const infoPreviewUrl = infoItem ? rt.resolveImageDisplayUrl(infoItem) : null

    const findImageItemById = rt.findImageItemById
    const renameCandidateItems = useMemo(() => {
        if (!renameImageIds) return []
        return renameImageIds
            .map(id => findImageItemById(id))
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .map(item => ({
                id: item.id,
                fileName: item.fileName,
                createdAt: item.createdAt,
                mtimeMs: item.mtimeMs,
                seed: item.seed,
            }))
    }, [renameImageIds, findImageItemById])

    const siblingFileNames = useMemo(
        () => rt.galleryImages.map(i => i.fileName),
        [rt.galleryImages],
    )

    const mobileRemoteBlocks: readonly MobileRemoteAction[] = [
        {
            id: 'folders',
            label: '폴더',
            icon: <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: foldersOverlayOpen,
            onTrigger: () => setFoldersOpen(!foldersOverlayOpen),
        },
        {
            id: 'wiki',
            label: '위키',
            icon: <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: !foldersOverlayOpen && !rt.mobileDockOpen && !rt.historyOpen && wikiShown,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                rt.openWiki()
            },
        },
        {
            id: 'gallery',
            label: '갤러리',
            icon: <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: !foldersOverlayOpen && !rt.mobileDockOpen && !rt.historyOpen && !matrixShown && !wikiShown,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                rt.setCenterStageTab('gallery')
                handleCloseMobileDock()
            },
        },
        {
            id: 'editor',
            label: '씬 편집',
            icon: <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.mobileDockOpen && !multi && !editsSingle,
            disabled: !rt.workScene,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                handleEditWorkScene()
            },
        },
        {
            id: 'single',
            label: '단일 이미지',
            icon: <ImageIcon className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.mobileDockOpen && editsSingle,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                handleEditSingle()
            },
        },
        {
            id: 'history',
            label: '기록',
            icon: <History className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.historyOpen,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                handleToggleHistory()
            },
        },
    ]

    const mobileRemoteActions: readonly MobileRemoteAction[] = [
        {
            id: 'production',
            label: '다수 생성',
            icon: <Images className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: multi,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                handleOpenSceneList()
            },
        },
        {
            id: 'scene-select',
            label: '씬 선택',
            icon: <CheckSquare className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.state.galleryMode === 'scenes' && sceneSelectMode,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                rt.setCenterStageTab('gallery')
                rt.setMobileDockOpen(false)
                if (rt.state.galleryMode !== 'scenes') {
                    rt.setGalleryMode('scenes')
                    setSceneSelectMode(true)
                } else {
                    setSceneSelectMode(prev => !prev)
                }
            },
        },
        {
            id: 'gallery-export',
            label: '보관함 내보내기',
            icon: <ImageDown className="h-4 w-4 shrink-0" aria-hidden="true" />,
            onTrigger: () => {
                setFoldersOverlayOpen(false)
                if (rt.state.galleryMode === 'images' && rt.selectedImageIds.size > 0) {
                    void openGalleryExportForImageIds([...rt.selectedImageIds])
                } else {
                    void openGalleryExportForFolder(rt.activeFolderId, rt.activeFolderName)
                }
            },
        },
    ]

    const editedCharacterId = drilldown?.kind === 'character' ? drilldown.characterId : null
    let dockEditor = null
    if (editedCharacterId) {
        dockEditor = (
            <EmbeddedCharacterSheetHost
                characterId={editedCharacterId}
                renameSignal={embeddedRenameSignal}
                onOpenScene={handleEditProductionScene}
                canEscape={canEscapeDock}
                onEscape={escapeDock}
            />
        )
    } else if (rt.activeSceneRecord) {
        dockEditor = (
            <>
                <BoardBlock
                    open={rt.boardOpen}
                    activeSceneId={rt.activeSceneId}
                    activeSceneRecord={rt.activeSceneRecord}
                    presets={rt.presets}
                    scenes={rt.boardScenes}
                    characters={rt.characters}
                    onOpenChange={open => {
                        if (open && compact) rt.setMobileDockOpen(true)
                        rt.setBoardOpen(open)
                    }}
                    onSelectScene={sceneId => rt.selectScene(sceneId, false)}
                    onTogglePresetLink={rt.togglePresetLink}
                    onToggleCharacterLink={rt.toggleSceneCharacter}
                    onJumpToEditor={() => workbenchFocusRegistry.goToZone('editor', false)}
                    canEscape={canEscapeDock}
                    onEscape={escapeDock}
                />
                <EditorBlock
                    state={rt.state}
                    scene={rt.activeSceneRecord}
                    presets={rt.presets}
                    characters={rt.characters}
                    recentHistoryThumbs={rt.recentSheetThumbs}
                    cost={rt.activeCost}
                    opusUsagePercent={rt.opusUsagePercent}
                    livePreview={rt.activeLivePreview}
                    isGenerating={rt.isActiveSceneGenerating}
                    activeStep={rt.activeStep}
                    onStepChange={rt.setActiveStep}
                    usedInPreset={rt.usedInPreset}
                    primaryPromptRef={rt.primaryPromptRef}
                    onCompositionChange={rt.onCompositionChange}
                    canEscape={canEscapeDock}
                    onEscape={escapeDock}
                    onTogglePinPart={rt.togglePinPart}
                    onPatchSettings={rt.patchSettings}
                    onPatchSize={rt.patchSize}
                    onPatchRefs={rt.patchRefs}
                    onSetCount={rt.setCount}
                    onSetSeed={rt.setSeed}
                    onSetFlowSlot={rt.setFlowSlot}
                    onMoveFlowItem={rt.moveFlowItem}
                    onDropFlowItem={rt.dropFlowItem}
                    onRestoreGlobal={rt.restoreGlobal}
                    onRestorePresetUc={rt.restorePresetUc}
                    onSetUcPreset={rt.setUcPreset}
                    onToggleFlowBreak={rt.toggleFlowBreak}
                    onLinkPreset={rt.linkPreset}
                    onUnlinkPreset={rt.unlinkPreset}
                    onForkPreset={rt.forkPreset}
                    onOverwritePreset={rt.overwritePreset}
                    onUnpackPreset={rt.unpackPreset}
                    onSaveGlobal={rt.saveGlobal}
                    onUnpackGlobal={rt.unpackGlobal}
                    onUnpackUcPreset={rt.unpackUcPreset}
                    onOpenSavePresetModal={() => setSavePresetOpen(true)}
                    onUpdateCharacterPromptUc={rt.updateCharacterPromptUc}
                    onCreateInlineCharacter={rt.createInlineCharacter}
                    onRemoveSceneCharacter={rt.toggleSceneCharacter}
                    onSetCharacterPosition={rt.setCharacterPosition}
                    encodingRefIds={rt.encodingRefIds}
                    onAttachRefFiles={(kind, files) => void rt.attachRefFiles(kind, files)}
                    onAttachRefFromHistory={(kind, imageId) => void rt.attachRefFromHistory(kind, imageId)}
                    onUpdateRefItem={rt.updateRefItem}
                    onRemoveRefItem={rt.removeRefItem}
                    onEncodeVibeRef={itemId => void rt.encodeVibeRef(itemId)}
                    autocompletePort={defaultTagAutocompleteService}
                    destination={rt.activeDestination}
                    onChangeDestination={rt.patchActiveOutput}
                    onPickDestinationFolder={editsSingle ? () => setPickingSingleFolder(true) : undefined}
                    onGenerate={() => void rt.requestGenerate()}
                />
            </>
        )
    }

    return (
        <div
            ref={gridRef}
            className="nb-images-grid relative"
            onDragOver={handleRootDragOver}
            onDragLeave={handleRootDragLeave}
            onDrop={handleRootDrop}
        >
            {globalDragOver && (
                <div className="nb-drop-overlay" aria-hidden="true">
                    <div className="nb-drop-overlay-box">
                        <p className="text-base font-semibold text-foreground">여기에 이미지를 놓아 가져오기</p>
                        <p className="text-xs text-muted-foreground">
                            씬·프리셋·캐릭터로 저장하거나 폴더로 사본을 가져올 수 있어요.
                        </p>
                    </div>
                </div>
            )}

            <LeftGenerationDock
                dockMode={rt.dockMode}
                drilldown={drilldown}
                sheetKind={rt.sheetKind}
                desktop={!compact}
                mobileOpen={rt.mobileDockOpen}
                mobileCloseLabel={matrixShown ? '매트릭스로' : '갤러리로'}
                title={
                    editedCharacterId
                        ? (rt.characters.find(c => c.id === editedCharacterId)?.name ?? '캐릭터 편집')
                        : (rt.activeSceneMeta?.name ?? '씬 편집')
                }
                destinationFolder={{
                    name: rt.activeDestination.folderLabel,
                    path: rt.activeDestination.directory,
                    onPick: () => setPickingSingleFolder(true),
                }}
                workSceneName={rt.workScene?.name ?? null}
                boardOpen={rt.boardOpen}
                historyOpen={rt.historyOpen}
                recentThumbs={rt.recentSheetThumbs}
                activeHistoryImageId={rt.activeHistoryShotId}
                totalShotCount={rt.activeSceneShotTotal}
                editor={dockEditor}
                scenes={rt.productionScenes}
                activeSceneId={rt.activeSceneId}
                onModeChange={handleModeChange}
                onEditSingle={handleEditSingle}
                onEditWorkScene={handleEditWorkScene}
                onNewScene={rt.createNewScene}
                onExitDrilldown={handleExitDrilldown}
                onEditProductionScene={handleEditProductionScene}
                onOpenProductionResults={handleOpenShotInQueueHistory}
                onRename={() => {
                    if (editedCharacterId) setEmbeddedRenameSignal(v => v + 1)
                    else if (rt.activeSceneId) setRenameSceneId(rt.activeSceneId)
                }}
                onSelectThumb={(imageId) => {
                    rt.setHistoryScope('scene')
                    rt.setActiveHistoryShotId(imageId)
                    handleOpenHistory()
                }}
                onDoubleClickThumb={imageId => void rt.loadHistorySettingsToEditor(imageId)}
                onToggleHistory={handleToggleHistory}
                onCloseMobile={handleCloseMobileDock}
            />

            {multi && (
                <ProductionFocusZone
                    gridRef={gridRef}
                    home={matrixShown}
                    canEscape={canEscapeDock}
                    onEscape={escapeDock}
                />
            )}

            <SplitHandle
                axis="vertical"
                edge="left"
                targetSelector='[data-block="dock"]'
                cssVar="--dock-set"
                onCommit={size => rt.setSplitSize('dockWidth', size)}
                ariaLabel="생성 도크 너비 조절"
                className="nb-dock-split"
            />

            <div className="nb-center-stage">
                {wikiShown ? (
                    <LaunchCenterWiki
                        multiMode={multi}
                        foldersOpen={foldersOpen}
                        activeFolderName={rt.activeFolderName}
                        focusNonce={rt.wikiFocusNonce}
                        onSelectCenterView={(view) => {
                            if (view === 'wiki') return
                            if (view === 'matrix') {
                                if (!multi) rt.setDockMode('multi')
                                else rt.setCenterStageTab('matrix')
                                requestAnimationFrame(focusCenterStage)
                                return
                            }
                            rt.setGalleryMode(view)
                            rt.setCenterStageTab('gallery')
                            requestAnimationFrame(focusCenterStage)
                        }}
                        onToggleFolders={() => setFoldersOpen(!foldersOpen)}
                        onOpenFoldersOverlay={() => setFoldersOpen(!foldersOverlayOpen)}
                        onToggleMobileRemote={() => setMobileRemoteOpen(prev => !prev)}
                        onBridgeAction={handleWikiBridgeAction}
                        canEscapeLayer={canEscapeLayer}
                        onEscapeLayer={escapeLayer}
                    />
                ) : matrixShown ? (
                    <ProductionMatrixStage
                        scenes={rt.productionScenes}
                        characters={rt.characters}
                        presets={rt.presets}
                        foldersOpen={foldersOpen}
                        onViewChange={(view) => {
                            if (view === 'matrix') return
                            if (view === 'wiki') {
                                rt.openWiki()
                                return
                            }
                            rt.setGalleryMode(view)
                            rt.setCenterStageTab('gallery')
                            requestAnimationFrame(focusCenterStage)
                        }}
                        onToggleFolders={() => setFoldersOpen(!foldersOpen)}
                        onOpenSceneList={handleOpenSceneList}
                        onOpenRules={handleOpenRules}
                        onEditScene={handleEditProductionScene}
                        onEditCharacter={handleEditProductionCharacter}
                        onOpenShot={handleOpenShotInQueueHistory}
                    />
                ) : (
                    <GalleryBlock
                        onOpenWiki={rt.openWiki}
                        folderName={rt.activeFolderName}
                        folderBreadcrumb={rt.activeFolderBreadcrumb}
                        scenes={rt.galleryScenes}
                        activeSceneId={rt.activeSceneId}
                        viewMode={rt.state.view}
                        galleryMode={rt.state.galleryMode}
                        galleryCols={rt.state.galleryCols}
                        activeFolderWatchStatus={rt.activeFolderWatchStatus}
                        onRescanFolder={rt.rescanActiveFolder}
                        onViewModeChange={rt.setGalleryView}
                        onGalleryModeChange={rt.setGalleryMode}
                        onGalleryColsChange={rt.setGalleryCols}
                        onSelectScene={(sceneId, shouldOpen) => {
                            rt.selectScene(sceneId, shouldOpen)
                            if (shouldOpen) {
                                requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
                            }
                        }}
                        onOpenHistory={handleOpenHistoryForScene}
                        onNewScene={rt.createNewScene}
                        onRenameScene={sceneId => setRenameSceneId(sceneId)}
                        onStepFolder={rt.stepFolder}
                        canEscapeLayer={canEscapeLayer}
                        onEscapeLayer={escapeLayer}
                        images={rt.galleryImages}
                        imagesTotalCount={rt.imagesTotalCount}
                        imagesPage={rt.imagesPage}
                        imagesTotalPages={rt.imagesTotalPages}
                        imagesLoading={rt.imagesLoading}
                        imageSort={rt.imageSort}
                        imageSearch={rt.imageSearch}
                        selectedImageIds={rt.selectedImageIds}
                        focusedImageId={rt.focusedImageId}
                        canOpenFolder={rt.canOpenFolder}
                        onImagesPageChange={rt.setImagesPageNum}
                        onImageSortChange={rt.setImageSort}
                        onImageSearchChange={rt.setImageSearch}
                        onSelectedImageIdsChange={rt.setSelectedImageIds}
                        onFocusedImageIdChange={rt.setFocusedImageId}
                        onOpenImageContextMenu={setContextMenuTarget}
                        onOpenImageInHistory={rt.openImageInHistoryFromGallery}
                        onOpenImageInfo={(id) => {
                            rt.ensureImageDetailLoaded(id)
                            setInfoImageId(id)
                        }}
                        onImportFilesPicked={files => setDropImportFiles(files)}
                        onBatchRenameImages={ids => setRenameImageIds(ids)}
                        onBatchMoveImages={ids => setMoveImageIds(ids)}
                        onBatchTrashImages={ids => void rt.trashImages(ids)}
                        onBatchExportImages={isMobileRuntime ? (ids => void openGalleryExportForImageIds(ids)) : undefined}
                        onExportFolderImages={isMobileRuntime ? (() => void openGalleryExportForFolder(rt.activeFolderId, rt.activeFolderName)) : undefined}
                        sceneSelectMode={sceneSelectMode}
                        onSceneSelectModeChange={setSceneSelectMode}
                        onToggleSceneQueued={sceneId => rt.productionScheduler.togglePairs([sceneId], null)}
                        onToggleScenesQueued={sceneIds => rt.productionScheduler.togglePairs(sceneIds, null)}
                        onSetSceneQueueCount={(sceneId, count) => rt.productionScheduler.setSceneSameCount(sceneId, count)}
                        onAdjustScenesQueueCount={(sceneIds, delta) => rt.productionScheduler.adjustScenesSameCount(sceneIds, delta)}
                        onOpenFreshHistory={(sceneId) => {
                            void rt.markSceneFreshSeen(sceneId)
                            handleOpenHistoryForScene(sceneId)
                        }}
                        foldersOverlayOpen={foldersOverlayOpen}
                        onOpenFoldersOverlay={() => setFoldersOpen(!foldersOverlayOpen)}
                        foldersCollapsed={!foldersOpen}
                        onToggleFoldersCollapsed={() => setFoldersOpen(!foldersOpen)}
                        centerStageLeading={multi ? (
                            <button type="button" className="nb-act nb-matrix-return" aria-label="캐릭터 매트릭스로 돌아가기" title="캐릭터 매트릭스로 돌아가기" onClick={handleReturnToMatrix}>
                                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                                <span>캐릭터 매트릭스</span>
                            </button>
                        ) : undefined}
                        mobileCols={mobileCols}
                        mobileRemoteOpen={mobileRemoteOpen}
                        onToggleMobileRemote={() => setMobileRemoteOpen(prev => !prev)}
                        mobileMoreTriggerRef={mobileMoreTriggerRef}
                    />
                )}

                <HistoryBlock
                    open={rt.historyOpen}
                    sceneName={
                        rt.historyScope === 'queue'
                            ? (rt.queueHistoryIsProductionRun ? '이번 생산 · 대기열 결과' : '폴더 최근 이미지')
                            : (rt.activeSceneMeta?.name ?? '씬')
                    }
                    historyScope={rt.historyScope}
                    onHistoryScopeChange={rt.setHistoryScope}
                    shots={rt.historyShotViews}
                    activeShotId={rt.activeHistoryShotId}
                    canOpenFolder={rt.canOpenFolder}
                    onSelectShot={rt.setActiveHistoryShotId}
                    onLoadSettings={shotId => void rt.loadHistorySettingsToEditor(shotId)}
                    onApplySeed={rt.applyHistorySeed}
                    onSendToReference={(shotId, kind) => void rt.attachRefFromHistory(kind, shotId)}
                    supportsPreciseRef={rt.activeModelCaps.preciseReference}
                    supportsVibeRef={rt.activeModelCaps.vibeTransfer}
                    activeModelName={rt.activeModelName}
                    onToggleExcludeShot={
                        rt.historyScope === 'queue' && rt.queueHistoryIsProductionRun
                            ? (shotId => void rt.toggleHistoryShotExcluded(shotId))
                            : undefined
                    }
                    onOpenImageContextMenu={setContextMenuTarget}
                    onStepScene={rt.stepHistoryScene}
                    onClose={handleCloseHistory}
                />
            </div>

            <SplitHandle
                axis="vertical"
                edge="right"
                targetSelector='[data-block="folders"]'
                cssVar="--folders-rail-set"
                onCommit={size => rt.setSplitSize('foldersRailWidth', size)}
                ariaLabel="폴더 패널 너비 조절"
                className="nb-folders-split"
            />

            <FoldersBlock
                rows={rt.folderRows}
                activeFolderPath={rt.activeFolderPath}
                rootMode={rt.rootMode}
                galleryMode={rt.state.galleryMode}
                searchQuery={rt.folderSearch}
                onSearchChange={rt.setFolderSearch}
                onRootModeChange={rt.setRootMode}
                onSelectFolder={(row, moveFocus) => {
                    rt.selectFolder(row)
                    // The matrix and wiki do not depend on the folder, so picking one brings the gallery forward.
                    if (matrixShown || wikiShown) rt.setCenterStageTab('gallery')
                    if (foldersOverlayOpen) setFoldersOpen(false)
                    else if (moveFocus) focusCenterStage()
                }}
                onToggleCollapsed={rt.toggleFolderCollapsed}
                onAddFolder={() => void rt.addFolderViaPicker()}
                onRenameFolder={fid => setRenameFolderId(fid)}
                onMoveFolder={fid => setMoveFolderId(fid)}
                onExportFolderToGallery={isMobileRuntime ? ((fid, name) => void openGalleryExportForFolder(fid, name)) : undefined}
                overlayOpen={foldersOverlayOpen}
                onClose={() => setFoldersOpen(false)}
                onLeave={() => { if (foldersOverlayOpen) setFoldersOpen(false); else focusCenterStage() }}
            />

            {/* Unified 11-item image context menu (shared by Gallery Images & History) */}
            <ImageContextMenu
                target={contextMenuTarget}
                onAction={handleImageContextAction}
                onClose={() => setContextMenuTarget(null)}
            />

            <ImageInfoDialog
                open={infoImageId !== null}
                item={infoItem}
                detail={infoDetail}
                previewUrl={infoPreviewUrl}
                onLoadSettings={id => void rt.loadHistorySettingsToEditor(id)}
                onSaveAsScene={id => void rt.saveImageAsScene(id)}
                onSendToTools={id => void rt.sendImageToTools(id, () => navigate('/tools'))}
                onClose={() => setInfoImageId(null)}
            />

            <ImageRenameDialog
                open={renameImageIds !== null && renameCandidateItems.length > 0}
                items={renameCandidateItems}
                existingSiblingNames={siblingFileNames}
                onSubmit={specs => rt.renameImages(specs)}
                onClose={() => setRenameImageIds(null)}
            />

            <ImageMoveDialog
                open={moveImageIds !== null && moveImageIds.length > 0}
                itemCount={moveImageIds?.length ?? 0}
                currentFolderId={rt.activeFolderId}
                folders={rt.moveFolderOptions}
                onConfirm={(targetFolderId, targetFolderPath) => (
                    moveImageIds ? rt.moveImages(moveImageIds, targetFolderId, targetFolderPath) : undefined
                )}
                onClose={() => setMoveImageIds(null)}
            />

            <ImageMoveDialog
                open={pickingSingleFolder}
                title="단일 이미지를 저장할 폴더"
                itemCount={1}
                confirmLabel="이 폴더에 저장"
                currentFolderId={rt.singleImageFolderId}
                folders={rt.moveFolderOptions}
                onConfirm={folderId => rt.setSingleImageFolder(folderId)}
                onClose={() => setPickingSingleFolder(false)}
            />

            <ImageMoveDialog
                open={moveFolderId !== null}
                title="폴더 이동 (상위 폴더 선택)"
                itemCount={1}
                currentFolderId={moveFolderId}
                folders={rt.moveFolderOptions}
                onConfirm={(targetParentId) => (
                    moveFolderId ? rt.moveRegisteredFolder(moveFolderId, targetParentId) : undefined
                )}
                onClose={() => setMoveFolderId(null)}
            />

            <ImageDropImportDialog
                open={dropImportFiles !== null && dropImportFiles.length > 0}
                files={dropImportFiles ?? []}
                folders={rt.moveFolderOptions}
                activeFolderId={rt.activeFolderId}
                onSaveAsScene={(meta, name) => void rt.saveMetadataAsScene(meta, name)}
                onSaveAsPreset={(meta, name) => void rt.saveMetadataAsPreset(meta, name)}
                onSaveAsCharacter={(meta, name) => void rt.saveMetadataAsCharacter(meta, name)}
                onImportToFolder={opts => rt.importFilesToFolder(opts)}
                onClose={() => setDropImportFiles(null)}
            />

            <EditModal
                open={renameSceneId !== null}
                title="씬 이름 변경"
                fields={[
                    {
                        key: 'name',
                        label: '새 씬 이름',
                        value: renameTargetName,
                        placeholder: '씬 이름을 적어 주세요',
                    },
                ]}
                onSave={(values) => {
                    const next = values.name?.trim() ?? ''
                    if (!next || !renameSceneId) return false
                    rt.renameScene(renameSceneId, next)
                    return true
                }}
                onClose={() => setRenameSceneId(null)}
            />

            <EditModal
                open={renameFolderId !== null}
                title="폴더 이름 변경"
                fields={[
                    {
                        key: 'name',
                        label: '새 폴더 이름',
                        value: renameFolderTargetName,
                        placeholder: '폴더 이름을 적어 주세요',
                    },
                ]}
                onSave={(values) => {
                    const next = values.name?.trim() ?? ''
                    if (!next || !renameFolderId) return false
                    void rt.renameRegisteredFolder(renameFolderId, next)
                    return true
                }}
                onClose={() => setRenameFolderId(null)}
            />

            <EditModal
                open={savePresetOpen}
                title="현재 씬을 프리셋으로 저장"
                openerActionId="editor.savePreset"
                fields={[
                    {
                        key: 'folder',
                        label: '프리셋 폴더',
                        value: '그림체',
                        placeholder: '예: 그림체, 구도, 조명',
                    },
                    {
                        key: 'name',
                        label: '프리셋 이름',
                        value: rt.activeSceneMeta?.name ?? '새 프리셋',
                        placeholder: '프리셋 이름을 적어 주세요',
                    },
                ]}
                onSave={(values) => {
                    const name = values.name?.trim() ?? ''
                    if (!name) return false
                    rt.saveSceneAsPreset(values.folder ?? '', name)
                    return true
                }}
                onClose={() => setSavePresetOpen(false)}
            />

            {rt.pendingConsent && (
                <AnlasConsentDialog
                    open
                    title={rt.pendingConsent.title}
                    description={rt.pendingConsent.description}
                    totalAnlas={rt.pendingConsent.totalAnlas}
                    lines={rt.pendingConsent.lines}
                    confirmLabel={rt.pendingConsent.confirmLabel}
                    onConfirm={() => void rt.confirmPendingConsent()}
                    onCancel={rt.cancelPendingConsent}
                />
            )}

            <GalleryExportDialog
                open={galleryExportState !== null}
                onOpenChange={(next) => {
                    if (!next) setGalleryExportState(null)
                }}
                items={galleryExportState?.items ?? []}
                defaultAlbumSubdir={galleryExportState?.defaultAlbumSubdir ?? ''}
            />

            <div className="nb-images-mobile-remote">
                <MobileFloatingRemote
                    variant="sheet"
                    open={mobileRemoteOpen}
                    onOpenChange={setMobileRemoteOpen}
                    triggerRef={mobileMoreTriggerRef}
                    title="이미지"
                    blocks={mobileRemoteBlocks}
                    actions={[
                        ...mobileRemoteActions,
                        ...(rt.state.galleryMode === 'images' ? [{
                            id: 'import-images',
                            label: '이미지 가져오기',
                            icon: <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />,
                            onTrigger: () => {
                                const input = document.createElement('input')
                                input.type = 'file'
                                input.multiple = true
                                input.accept = 'image/png,image/webp,image/jpeg'
                                input.onchange = () => {
                                    const picked = Array.from(input.files ?? [])
                                    if (picked.length > 0) setDropImportFiles(picked)
                                }
                                input.click()
                            },
                        }] : []),
                    ]}
                    extraSections={(
                        <div className="nb-m-remote-section">
                            <span className="nb-m-remote-label">보기 · 밀도</span>
                            <div className="nb-m-remote-grid">
                                <button
                                    type="button"
                                    className="nb-m-remote-btn"
                                    data-active={rt.state.view === 'grid' ? 'true' : undefined}
                                    onClick={() => rt.setGalleryView('grid')}
                                >
                                    <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden="true" />
                                    <span>카드 보기</span>
                                </button>
                                <button
                                    type="button"
                                    className="nb-m-remote-btn"
                                    data-active={rt.state.view === 'list' ? 'true' : undefined}
                                    onClick={() => rt.setGalleryView('list')}
                                >
                                    <List className="h-4 w-4 shrink-0" aria-hidden="true" />
                                    <span>목록 보기</span>
                                </button>
                            </div>
                            {rt.state.view === 'grid' && (
                                <div className="nb-m-density-row" role="radiogroup" aria-label="카드 밀도">
                                    {([
                                        { value: 1 as const, label: '넓게 (1)' },
                                        { value: 2 as const, label: '표준 (2)' },
                                        { value: 4 as const, label: '촘촘 (4)' },
                                    ]).map(opt => (
                                        <button
                                            key={opt.value}
                                            type="button"
                                            role="radio"
                                            aria-checked={mobileCols === opt.value}
                                            className="nb-m-remote-btn"
                                            data-active={mobileCols === opt.value ? 'true' : undefined}
                                            onClick={() => setMobileCols(opt.value)}
                                        >
                                            <span>{opt.label}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                    testId="images-mobile-remote"
                />
            </div>
        </div>
    )
}

export default ImagesPage
