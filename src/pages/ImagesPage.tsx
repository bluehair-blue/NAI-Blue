import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import {
    CheckSquare,
    Folder,
    History,
    Image as ImageIcon,
    ImageDown,
    Layers,
    LayoutGrid,
    List,
    SlidersHorizontal,
    Upload,
} from 'lucide-react'
import '@/styles/images-workbench.css'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { SplitHandle } from '@/components/workbench/SplitHandle'
import { EditModal } from '@/components/workbench/WorkbenchModals'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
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
import { useWorkbenchImagesRuntime } from '@/hooks/useWorkbenchImagesRuntime'
import { GalleryExportDialog } from '@/components/mobile/GalleryExportDialog'
import { MobileFloatingRemote, type MobileRemoteAction } from '@/components/mobile/MobileFloatingRemote'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { BoardBlock } from '@/components/images/BoardBlock'
import { EditorBlock } from '@/components/images/EditorBlock'
import { EditSheet } from '@/components/images/EditSheet'
import { EmbeddedCharacterSheetHost } from '@/components/library-workbench/EmbeddedCharacterSheetHost'
import { FoldersBlock } from '@/components/images/FoldersBlock'
import { GalleryBlock } from '@/components/images/GalleryBlock'
import { HistoryBlock } from '@/components/images/HistoryBlock'
import {
    ImageContextMenu,
    type ImageContextActionId,
    type ImageContextMenuTarget,
} from '@/components/images/ImageContextMenu'
import { ImageDropImportDialog } from '@/components/images/ImageDropImportDialog'
import { ImageInfoDialog } from '@/components/images/ImageInfoDialog'
import { ImageMoveDialog } from '@/components/images/ImageMoveDialog'
import { ImageRenameDialog } from '@/components/images/ImageRenameDialog'
import { ProductionPopup } from '@/components/production/ProductionPopup'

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
    const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false)
    const [mobileRemoteOpen, setMobileRemoteOpen] = useState(false)
    const [mobileCols, setMobileCols] = useState<1 | 2 | 4>(2)
    const mobileMoreTriggerRef = useRef<HTMLButtonElement | null>(null)
    const [sceneSelectMode, setSceneSelectMode] = useState(false)
    const foldersCollapsed = useWorkbenchShellStore(state => state.foldersCollapsed)
    const setFoldersCollapsed = useWorkbenchShellStore(state => state.setFoldersCollapsed)
    const toggleFoldersCollapsed = useWorkbenchShellStore(state => state.toggleFoldersCollapsed)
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

    const isCharacterSheet = rt.sheetOpen && rt.sheetKind === 'character' && Boolean(rt.activeCharacterId)
    const isSingleSheet = rt.sheetOpen && rt.sheetKind === 'single'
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

    // Keep shortcut legend synchronized with open sheets/overlays.
    useEffect(() => {
        workbenchFocusRegistry.notify()
    }, [rt.sheetOpen, rt.historyOpen, rt.boardOpen, rt.productionOpen])

    // Consume cross-page History open requests from BottomQueueBar (e.g. recent shot click or '새 결과 보기').
    useEffect(() => {
        if (!rt.pendingHistoryRequest) return
        const req = rt.consumePendingHistoryRequest()
        if (!req) return
        rt.setHistoryScope(req.scope)
        if (req.shotId) rt.setActiveHistoryShotId(req.shotId)
        rt.closeProduction()
        rt.openHistory()
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
    }, [rt])

    // Alt+A on Images Screen: expand + focus folders when collapsed, focus folders when open, or collapse when already in folders.
    useWorkbenchAction({
        actionId: 'zone.left',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setMobileFoldersOpen(prev => {
                    const next = !prev
                    if (!next) workbenchFocusRegistry.goToZone('gallery', false)
                    return next
                })
                return true
            }
            if (foldersCollapsed) {
                setFoldersCollapsed(false)
                requestAnimationFrame(() => workbenchFocusRegistry.goToZone('folders', false))
                return true
            }
            if (workbenchFocusRegistry.getActiveZone()?.id === 'folders') {
                setFoldersCollapsed(true)
                workbenchFocusRegistry.goToZone('gallery', false)
                return true
            }
            workbenchFocusRegistry.goToZone('folders', false)
            return true
        },
    })

    // Alt+V toggles Production Popup cleanly on Images Screen.
    useWorkbenchAction({
        actionId: 'zone.bottom',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (rt.productionOpen) {
                rt.closeProduction()
                workbenchFocusRegistry.goToZone('gallery', false)
            } else {
                rt.openProduction()
                requestAnimationFrame(() => workbenchFocusRegistry.goToZone('production', false))
            }
            return true
        },
    })

    // Global Ctrl+Enter on Images Screen:
    // - Production Popup open/focused (outside EditSheet) -> start/resume production queue.
    // - EditSheet (editor/board) focused -> single-scene generation.
    // - Gallery focused with queued production jobs -> start/resume production queue.
    // - Otherwise with active scene -> single-scene generation.
    useWorkbenchAction({
        actionId: 'global.generate',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay()
            && !rt.pendingConsent
            && !rt.productionSnap.pendingConsent,
        run: () => {
            const zoneId = workbenchFocusRegistry.getActiveZone()?.id ?? 'gallery'
            const inEditor = zoneId === 'editor' || zoneId === 'board'
            if (rt.productionOpen && !inEditor && !isCharacterSheet) {
                void rt.productionScheduler.start()
                return true
            }
            if (inEditor) {
                if (isCharacterSheet || !rt.activeSceneRecord) return false
                void rt.requestGenerate()
                return true
            }
            const hasProductionWork = rt.productionSnap.stats.runnableLeft > 0
                || (rt.productionSnap.running && rt.productionSnap.stopping)
            if (zoneId === 'gallery' && hasProductionWork) {
                void rt.productionScheduler.start()
                return true
            }
            if (rt.activeSceneRecord && !isCharacterSheet) {
                void rt.requestGenerate()
                return true
            }
            return false
        },
    })

    const handleCloseSheet = useCallback(() => {
        const returnToProduction = rt.sheetFromProduction && rt.productionOpen
        rt.setBoardOpen(false)
        rt.closeSheet()
        workbenchFocusRegistry.goToZone(returnToProduction ? 'production' : 'gallery', false)
    }, [rt])

    const toggleSingleSheet = useCallback(() => {
        if (isSingleSheet) {
            handleCloseSheet()
            return
        }
        rt.setBoardOpen(false)
        rt.setActiveStep(1)
        rt.openSheet('single')
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
    }, [rt, isSingleSheet, handleCloseSheet])

    // Alt+I: one image without a Scene. Plain I only switches the gallery list, Alt+V runs many Scenes.
    useWorkbenchAction({
        actionId: 'images.single',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            toggleSingleSheet()
            return true
        },
    })

    // Alt+C: open the active Scene's sheet, focus it when it is open elsewhere, close it from inside.
    useWorkbenchAction({
        actionId: 'zone.edit',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (rt.sheetOpen) {
                if (workbenchFocusRegistry.getActiveZone()?.slot === 'edit') handleCloseSheet()
                else workbenchFocusRegistry.goToSlot('edit', false)
                return true
            }
            if (!rt.activeSceneId) {
                toast({ title: '편집할 씬이 없어요', description: '새 씬은 Alt+N, 씬 없이 한 장만 만들려면 Alt+I를 눌러 주세요.' })
                return true
            }
            rt.openSheet('scene')
            requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
            return true
        },
    })

    const handleCloseProduction = useCallback(() => {
        rt.closeProduction()
        workbenchFocusRegistry.goToZone('gallery', false)
    }, [rt])

    const handleEditSceneFromProduction = useCallback((sceneId: string) => {
        rt.selectScene(sceneId, false)
        rt.openSheet('scene', true)
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
    }, [rt])

    const handleEditCharacterFromProduction = useCallback((characterId: string) => {
        rt.openCharacterSheet(characterId, true)
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
    }, [rt])

    const handleOpenShotInQueueHistory = useCallback((imageId: string) => {
        rt.closeProduction()
        rt.setHistoryScope('queue')
        if (imageId) rt.setActiveHistoryShotId(imageId)
        rt.openHistory()
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
    }, [rt])

    const handleCloseHistory = useCallback(() => {
        rt.closeHistory()
        workbenchFocusRegistry.goToZone(rt.sheetOpen ? 'editor' : 'gallery', false)
    }, [rt])

    const handleToggleHistory = useCallback(() => {
        if (rt.historyOpen) {
            handleCloseHistory()
        } else {
            rt.openHistory()
            requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
        }
    }, [rt, handleCloseHistory])

    const handleOpenHistoryForScene = useCallback((sceneId: string) => {
        rt.selectScene(sceneId, false)
        rt.setHistoryScope('scene')
        rt.openHistory()
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
    }, [rt])

    const folderNameById = useMemo(() => {
        const map = new Map<string, string>()
        for (const opt of rt.moveFolderOptions) {
            map.set(opt.folderId, opt.name)
        }
        return map
    }, [rt.moveFolderOptions])

    const mobileFoldersOpenRef = useRef(mobileFoldersOpen)
    mobileFoldersOpenRef.current = mobileFoldersOpen

    const closeMobileFolders = useCallback(() => {
        setMobileFoldersOpen(false)
        workbenchFocusRegistry.goToZone('gallery', false)
    }, [])

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
        const mql = window.matchMedia('(max-width: 900px)')
        const onChange = (event: MediaQueryListEvent) => {
            if (!event.matches) {
                if (mobileFoldersOpenRef.current) closeMobileFolders()
                setMobileRemoteOpen(false)
            }
        }
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
    }, [closeMobileFolders])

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
    const handleCloseSheetRef = useRef(handleCloseSheet)
    handleCloseSheetRef.current = handleCloseSheet
    const handleCloseHistoryRef = useRef(handleCloseHistory)
    handleCloseHistoryRef.current = handleCloseHistory
    const setBoardOpenRef = useRef(rt.setBoardOpen)
    setBoardOpenRef.current = rt.setBoardOpen

    useEffect(() => {
        if (!mobileFoldersOpen) return
        return mobileBackStack.push({
            id: 'images-folders-overlay',
            kind: 'overlay',
            onClose: () => closeMobileFolders(),
        })
    }, [mobileFoldersOpen, closeMobileFolders])

    useEffect(() => {
        if (!rt.sheetOpen) return
        return mobileBackStack.push({
            id: 'images-edit-sheet',
            kind: 'sheet',
            onClose: () => handleCloseSheetRef.current(),
        })
    }, [rt.sheetOpen])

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

    const mobileRemoteBlocks = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'folders',
            label: '폴더',
            icon: <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobileFoldersOpen,
            onTrigger: () => {
                if (mobileFoldersOpen) closeMobileFolders()
                else setMobileFoldersOpen(true)
            },
        },
        {
            id: 'gallery',
            label: '갤러리',
            icon: <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: !mobileFoldersOpen && !rt.sheetOpen && !rt.historyOpen && !rt.productionOpen,
            onTrigger: () => {
                setMobileFoldersOpen(false)
                if (rt.productionOpen) rt.closeProduction()
                if (rt.historyOpen) rt.closeHistory()
                if (rt.sheetOpen) {
                    rt.setBoardOpen(false)
                    rt.closeSheet()
                }
                requestAnimationFrame(() => workbenchFocusRegistry.goToZone('gallery', false))
            },
        },
        {
            id: 'editor',
            label: '편집',
            icon: <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.sheetOpen && !isSingleSheet,
            disabled: !rt.activeSceneRecord && !isCharacterSheet,
            onTrigger: () => {
                setMobileFoldersOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                if (rt.sheetOpen) {
                    handleCloseSheet()
                } else {
                    rt.openSheet('scene', false)
                    requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
                }
            },
        },
        {
            id: 'single',
            label: '단일 이미지',
            icon: <ImageIcon className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: isSingleSheet,
            onTrigger: () => {
                setMobileFoldersOpen(false)
                if (rt.historyOpen) rt.closeHistory()
                toggleSingleSheet()
            },
        },
        {
            id: 'history',
            label: '기록',
            icon: <History className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.historyOpen,
            onTrigger: () => {
                setMobileFoldersOpen(false)
                handleToggleHistory()
            },
        },
    ], [mobileFoldersOpen, rt, isCharacterSheet, isSingleSheet, handleCloseSheet, handleToggleHistory, toggleSingleSheet])

    const mobileRemoteActions = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'production',
            label: '생산',
            icon: <Layers className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.productionOpen,
            onTrigger: () => {
                setMobileFoldersOpen(false)
                if (rt.productionOpen) {
                    handleCloseProduction()
                } else {
                    rt.openProduction()
                    requestAnimationFrame(() => workbenchFocusRegistry.goToZone('production', false))
                }
            },
        },
        {
            id: 'scene-select',
            label: '씬 선택',
            icon: <CheckSquare className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: rt.state.galleryMode === 'scenes' && sceneSelectMode,
            onTrigger: () => {
                setMobileFoldersOpen(false)
                if (rt.sheetOpen) handleCloseSheet()
                if (rt.historyOpen) handleCloseHistory()
                if (rt.productionOpen) handleCloseProduction()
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
                closeMobileFolders()
                if (rt.state.galleryMode === 'images' && rt.selectedImageIds.size > 0) {
                    void openGalleryExportForImageIds([...rt.selectedImageIds])
                } else {
                    void openGalleryExportForFolder(rt.activeFolderId, rt.activeFolderName)
                }
            },
        },
    ], [
        rt,
        sceneSelectMode,
        handleCloseProduction,
        handleCloseSheet,
        handleCloseHistory,
        openGalleryExportForImageIds,
        openGalleryExportForFolder,
    ])

    return (
        <div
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
                    if (moveFocus || mobileFoldersOpen) {
                        setMobileFoldersOpen(false)
                        workbenchFocusRegistry.goToZone('gallery', false)
                    }
                }}
                onToggleCollapsed={rt.toggleFolderCollapsed}
                onAddFolder={() => void rt.addFolderViaPicker()}
                onRenameFolder={fid => setRenameFolderId(fid)}
                onMoveFolder={fid => setMoveFolderId(fid)}
                onExportFolderToGallery={isMobileRuntime ? ((fid, name) => void openGalleryExportForFolder(fid, name)) : undefined}
                mobileOpen={mobileFoldersOpen}
                onCloseMobile={closeMobileFolders}
            />

            <SplitHandle
                axis="vertical"
                edge="left"
                targetSelector='[data-block="folders"]'
                cssVar="--tree-set"
                onCommit={size => rt.setSplitSize('treeWidth', size)}
                ariaLabel="폴더 패널 너비 조절"
            />

            <GalleryBlock
                folderName={rt.activeFolderName}
                folderBreadcrumb={rt.activeFolderBreadcrumb}
                scenes={rt.galleryScenes}
                activeSceneId={rt.activeSceneId}
                viewMode={rt.state.view}
                galleryMode={rt.state.galleryMode}
                galleryCols={rt.state.galleryCols}
                activeFolderWatchStatus={rt.activeFolderWatchStatus}
                onRescanFolder={rt.rescanActiveFolder}
                sheetOpen={rt.sheetOpen}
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
                singleSheetOpen={isSingleSheet}
                onToggleSingleImage={toggleSingleSheet}
                onRenameScene={sceneId => setRenameSceneId(sceneId)}
                onStepFolder={rt.stepFolder}
                onCloseSheet={handleCloseSheet}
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
                foldersOverlayOpen={mobileFoldersOpen}
                onOpenFoldersOverlay={() => {
                    if (mobileFoldersOpen) closeMobileFolders()
                    else setMobileFoldersOpen(true)
                }}
                foldersCollapsed={foldersCollapsed}
                onToggleFoldersCollapsed={toggleFoldersCollapsed}
                mobileCols={mobileCols}
                mobileRemoteOpen={mobileRemoteOpen}
                onToggleMobileRemote={() => setMobileRemoteOpen(prev => !prev)}
                mobileMoreTriggerRef={mobileMoreTriggerRef}
            />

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

            <ProductionPopup
                open={rt.productionOpen}
                scenes={rt.productionScenes}
                sceneRecords={rt.scenes}
                activeSceneId={rt.activeSceneId}
                characters={rt.characters}
                presets={rt.presets}
                onEditSceneFromProduction={handleEditSceneFromProduction}
                onEditCharacterFromProduction={handleEditCharacterFromProduction}
                onOpenShotInQueueHistory={handleOpenShotInQueueHistory}
                onClose={handleCloseProduction}
            />

            <EditSheet
                open={rt.sheetOpen}
                kind={isCharacterSheet ? 'character' : isSingleSheet ? 'single' : 'scene'}
                destinationFolder={isSingleSheet
                    ? {
                        name: rt.activeDestination.folderLabel,
                        path: rt.activeDestination.directory,
                        onPick: () => setPickingSingleFolder(true),
                    }
                    : undefined}
                boardOpen={!isCharacterSheet && rt.boardOpen}
                historyOpen={rt.historyOpen}
                title={
                    isCharacterSheet
                        ? (rt.characters.find(c => c.id === rt.activeCharacterId)?.name ?? '캐릭터 편집')
                        : (rt.activeSceneMeta?.name ?? '씬 편집')
                }
                fromProduction={rt.sheetFromProduction}
                recentThumbs={rt.recentSheetThumbs}
                activeHistoryImageId={rt.activeHistoryShotId}
                totalShotCount={rt.activeSceneShotTotal}
                onWidthCommit={size => rt.setSplitSize('sheetWidth', size)}
                onRename={() => {
                    if (isCharacterSheet) {
                        setEmbeddedRenameSignal(v => v + 1)
                    } else if (rt.activeSceneId) {
                        setRenameSceneId(rt.activeSceneId)
                    }
                }}
                onSelectThumb={(imageId) => {
                    rt.setHistoryScope('scene')
                    rt.setActiveHistoryShotId(imageId)
                    rt.openHistory()
                    requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
                }}
                onDoubleClickThumb={imageId => void rt.loadHistorySettingsToEditor(imageId)}
                onToggleHistory={handleToggleHistory}
                onClose={handleCloseSheet}
            >
                {isCharacterSheet && rt.activeCharacterId ? (
                    <EmbeddedCharacterSheetHost
                        characterId={rt.activeCharacterId}
                        renameSignal={embeddedRenameSignal}
                        onOpenScene={sceneId => {
                            rt.openSceneById(sceneId)
                        }}
                        onCloseSheet={handleCloseSheet}
                    />
                ) : rt.activeSceneRecord && (
                    <>
                        <BoardBlock
                            open={rt.boardOpen}
                            activeSceneId={rt.activeSceneId}
                            activeSceneRecord={rt.activeSceneRecord}
                            presets={rt.presets}
                            scenes={rt.boardScenes}
                            characters={rt.characters}
                            onOpenChange={rt.setBoardOpen}
                            onSelectScene={sceneId => rt.selectScene(sceneId, false)}
                            onTogglePresetLink={rt.togglePresetLink}
                            onToggleCharacterLink={rt.toggleSceneCharacter}
                            onJumpToEditor={() => workbenchFocusRegistry.goToZone('editor', false)}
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
                            onCloseSheet={handleCloseSheet}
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
                            onPickDestinationFolder={isSingleSheet ? () => setPickingSingleFolder(true) : undefined}
                            onGenerate={() => void rt.requestGenerate()}
                        />
                    </>
                )}
            </EditSheet>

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
