import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
    ChevronRight,
    Folder,
    FolderInput,
    FolderOpen,
    FolderPlus,
    ImageDown,
    MoreHorizontal,
    PanelRightClose,
    Pencil,
    Search,
    X,
} from 'lucide-react'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import type { GalleryContentMode } from '@/domain/workbench/types'
import type { WorkbenchFolderTreeRow } from '@/domain/workbench/folder-tree'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { isMobileRuntime } from '@/platform/runtime'

export interface FolderRowView extends WorkbenchFolderTreeRow {
    readonly folderId: string | null
    readonly sceneCount: number
    readonly imageCount?: number
}

export interface FoldersBlockProps {
    readonly rows: readonly FolderRowView[]
    readonly activeFolderPath: string
    readonly rootMode: 'parent' | 'drive'
    readonly galleryMode?: GalleryContentMode
    readonly searchQuery: string
    readonly onSearchChange: (next: string) => void
    readonly onRootModeChange: (next: 'parent' | 'drive') => void
    readonly onSelectFolder: (row: FolderRowView, moveFocusToGallery?: boolean) => void
    readonly onToggleCollapsed: (row: FolderRowView) => void
    readonly onAddFolder: () => void
    readonly onRenameFolder?: (folderId: string) => void
    readonly onMoveFolder?: (folderId: string) => void
    readonly onExportFolderToGallery?: (folderId: string, folderName: string) => void
    readonly mobileOpen?: boolean
    readonly onCloseMobile?: () => void
    readonly onCollapseDesktop?: () => void
}

const FOLDER_LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_LIMIT_PX = 10

export function FoldersBlock({
    rows,
    activeFolderPath,
    rootMode,
    galleryMode = 'scenes',
    searchQuery,
    onSearchChange,
    onRootModeChange,
    onSelectFolder,
    onToggleCollapsed,
    onAddFolder,
    onRenameFolder,
    onMoveFolder,
    onExportFolderToGallery,
    mobileOpen = false,
    onCloseMobile,
    onCollapseDesktop,
}: FoldersBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const treeRef = useRef<HTMLDivElement | null>(null)
    const searchRef = useRef<HTMLInputElement | null>(null)
    const longPressRef = useRef<{
        timer: number | null
        startX: number
        startY: number
        fired: boolean
    }>({ timer: null, startX: 0, startY: 0, fired: false })
    const suppressClickUntilRef = useRef(0)
    const [cursorIndex, setCursorIndex] = useState(0)
    const [folderMenu, setFolderMenu] = useState<{
        readonly folderId: string
        readonly name: string
        readonly x: number
        readonly y: number
    } | null>(null)

    const cancelLongPress = useCallback(() => {
        if (longPressRef.current.timer !== null) {
            window.clearTimeout(longPressRef.current.timer)
            longPressRef.current.timer = null
        }
    }, [])

    useEffect(() => () => cancelLongPress(), [cancelLongPress])

    useEffect(() => {
        if (!folderMenu) return
        const close = () => setFolderMenu(null)
        const releaseBack = mobileBackStack.push({
            id: 'folders-context-menu',
            kind: 'menu',
            onClose: close,
        })
        window.addEventListener('mousedown', close)
        window.addEventListener('resize', close)
        return () => {
            releaseBack()
            window.removeEventListener('mousedown', close)
            window.removeEventListener('resize', close)
        }
    }, [folderMenu])

    const activeRowIndex = useMemo(
        () => Math.max(0, rows.findIndex(r => r.path.toLowerCase() === activeFolderPath.toLowerCase())),
        [rows, activeFolderPath],
    )

    useEffect(() => {
        setCursorIndex(prev => Math.max(0, Math.min(Math.max(0, rows.length - 1), prev)))
    }, [rows.length])

    const focusTree = useCallback(() => {
        setCursorIndex(activeRowIndex)
        treeRef.current?.focus()
    }, [activeRowIndex])

    useFocusZone({
        id: 'folders',
        title: '폴더',
        slot: 'left',
        page: 'images',
        ref: blockRef,
        onFocus: focusTree,
        onLeave: () => {
            if (searchQuery) {
                onSearchChange('')
                treeRef.current?.focus()
                return true
            }
            workbenchFocusRegistry.goToZone('gallery', false)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'folders.add',
        blockId: 'folders',
        page: 'images',
        run: () => {
            onAddFolder()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'folders.search',
        blockId: 'folders',
        page: 'images',
        run: () => {
            searchRef.current?.focus()
            searchRef.current?.select()
            return true
        },
    })

    const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (rows.length === 0) return
        if (event.key === 'ArrowDown') {
            event.preventDefault()
            setCursorIndex(prev => Math.min(rows.length - 1, prev + 1))
        } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setCursorIndex(prev => Math.max(0, prev - 1))
        } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            const row = rows[cursorIndex]
            if (row && row.children.length > 0 && !row.open) onToggleCollapsed(row)
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault()
            const row = rows[cursorIndex]
            if (row && row.children.length > 0 && row.open) onToggleCollapsed(row)
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            const row = rows[cursorIndex]
            if (row) onSelectFolder(row, event.key === 'Enter')
        } else if (event.key === 'v' || event.key === 'V') {
            event.preventDefault()
            onRootModeChange(rootMode === 'parent' ? 'drive' : 'parent')
        } else if (event.key === 'F2' && onRenameFolder) {
            const row = rows[cursorIndex]
            if (row?.folderId) {
                event.preventDefault()
                onRenameFolder(row.folderId)
            }
        }
    }

    const hasFolderMenuActions = Boolean(onRenameFolder || onMoveFolder || onExportFolderToGallery)
    const isMenuSheet = isMobileRuntime
        || (typeof window !== 'undefined' && window.innerWidth <= 900)

    return (
        <aside
            ref={blockRef}
            data-block="folders"
            data-mobile-open={mobileOpen ? 'true' : undefined}
            className="nb-folders"
            aria-label="폴더"
            tabIndex={-1}
        >
            <div className="nb-folders-head">
                <ZoneHead title="폴더" zoneId="folders" slot="left" className="overflow-hidden whitespace-nowrap" />
                <button
                    type="button"
                    className="nb-act ml-auto min-h-7 min-w-0 shrink-0 px-2 text-xs"
                    onClick={onAddFolder}
                    title="시스템 폴더 선택기로 폴더 추가"
                >
                    <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>추가</span>
                    <ShortcutBadge actionId="folders.add" zoneOnly="folders" />
                </button>
                {onCloseMobile && (
                    <button
                        type="button"
                        className="nb-act nb-folders-mobile-close text-xs"
                        aria-label="폴더 패널 닫기"
                        onClick={onCloseMobile}
                    >
                        <X className="h-4 w-4" aria-hidden="true" />
                        <span>닫기</span>
                    </button>
                )}
                {onCollapseDesktop && (
                    <button
                        type="button"
                        className="nb-act nb-desktop-folder-toggle"
                        data-icon-only="true"
                        aria-label="폴더 패널 접기"
                        title="폴더 패널 접기"
                        onClick={onCollapseDesktop}
                    >
                        <PanelRightClose className="h-4 w-4" aria-hidden="true" />
                    </button>
                )}
            </div>

            <div className="nb-tree-search">
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <input
                    ref={searchRef}
                    type="text"
                    spellCheck={false}
                    aria-label="폴더 검색"
                    placeholder="폴더 찾기"
                    value={searchQuery}
                    onChange={event => onSearchChange(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            event.preventDefault()
                            if (searchQuery) onSearchChange('')
                            treeRef.current?.focus()
                        } else if (event.key === 'Enter' && rows.length > 0) {
                            event.preventDefault()
                            onSelectFolder(rows[0], true)
                        }
                    }}
                />
                {searchQuery ? (
                    <button
                        type="button"
                        aria-label="검색어 지우기"
                        className="inline-grid h-5 w-5 place-items-center rounded text-muted-foreground hover:text-foreground"
                        onClick={() => onSearchChange('')}
                    >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                ) : (
                    <ShortcutBadge actionId="folders.search" zoneOnly="folders" />
                )}
            </div>

            <div
                ref={treeRef}
                role="tree"
                aria-label="디스크 폴더 목록"
                tabIndex={0}
                className="nb-tree"
                onKeyDown={handleTreeKeyDown}
            >
                {rows.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">표시할 폴더가 없어요.</p>
                ) : (
                    rows.map((row, index) => {
                        const isCurrent = row.path.toLowerCase() === activeFolderPath.toLowerCase()
                        const isCursor = index === cursorIndex
                        const hasChildren = row.children.length > 0
                        const displayName = row.names.join(' / ') || row.path
                        return (
                            <div
                                key={row.path}
                                role="treeitem"
                                aria-selected={isCurrent}
                                aria-expanded={hasChildren ? row.open : undefined}
                                data-root={row.depth === 0 ? 'true' : undefined}
                                data-current={isCurrent ? 'true' : undefined}
                                data-cursor={isCursor ? 'true' : undefined}
                                className="nb-tree-row"
                                style={{ ['--depth' as string]: row.depth }}
                                title={row.path}
                                onClick={() => {
                                    if (Date.now() < suppressClickUntilRef.current) return
                                    setCursorIndex(index)
                                    onSelectFolder(row, false)
                                    if (mobileOpen) onCloseMobile?.()
                                }}
                                onDoubleClick={() => {
                                    onSelectFolder(row, true)
                                    if (mobileOpen) onCloseMobile?.()
                                }}
                                onTouchStart={(event) => {
                                    if (!row.folderId || !hasFolderMenuActions || event.touches.length !== 1) return
                                    const touch = event.touches[0]
                                    const fid = row.folderId
                                    cancelLongPress()
                                    longPressRef.current = {
                                        startX: touch.clientX,
                                        startY: touch.clientY,
                                        fired: false,
                                        timer: window.setTimeout(() => {
                                            longPressRef.current.timer = null
                                            longPressRef.current.fired = true
                                            suppressClickUntilRef.current = Date.now() + 450
                                            setCursorIndex(index)
                                            setFolderMenu({
                                                folderId: fid,
                                                name: displayName,
                                                x: touch.clientX,
                                                y: touch.clientY,
                                            })
                                        }, FOLDER_LONG_PRESS_MS),
                                    }
                                }}
                                onTouchMove={(event) => {
                                    if (longPressRef.current.timer === null || event.touches.length !== 1) return
                                    const touch = event.touches[0]
                                    const dx = touch.clientX - longPressRef.current.startX
                                    const dy = touch.clientY - longPressRef.current.startY
                                    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_LIMIT_PX) cancelLongPress()
                                }}
                                onTouchEnd={() => cancelLongPress()}
                                onTouchCancel={() => cancelLongPress()}
                                onContextMenu={(event) => {
                                    if (!row.folderId || !hasFolderMenuActions) return
                                    event.preventDefault()
                                    if (Date.now() < suppressClickUntilRef.current) return
                                    setCursorIndex(index)
                                    setFolderMenu({
                                        folderId: row.folderId,
                                        name: displayName,
                                        x: event.clientX,
                                        y: event.clientY,
                                    })
                                }}
                            >
                                {hasChildren ? (
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        aria-label={row.open ? '하위 폴더 접기' : '하위 폴더 펼치기'}
                                        data-open={row.open ? 'true' : undefined}
                                        className="nb-tree-twist"
                                        onClick={(event) => {
                                            event.stopPropagation()
                                            onToggleCollapsed(row)
                                        }}
                                    >
                                        <ChevronRight className="h-3.5 w-3.5 transition-transform" aria-hidden="true" />
                                    </button>
                                ) : (
                                    <span className="inline-block w-[16px] flex-none" aria-hidden="true" />
                                )}
                                {isCurrent ? (
                                    <FolderOpen className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                                ) : (
                                    <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />
                                )}
                                <span className="nb-tree-name">{displayName}</span>
                                {row.missing && (
                                    <span className="nb-tree-missing">없음</span>
                                )}
                                {(() => {
                                    const badgeCount = galleryMode === 'images'
                                        ? (row.imageCount ?? 0)
                                        : row.sceneCount
                                    return badgeCount > 0 ? <em className="nb-tree-count">{badgeCount}</em> : null
                                })()}
                                {row.folderId && hasFolderMenuActions && (
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        className="nb-tree-more-btn"
                                        aria-label={`${displayName} 폴더 메뉴 열기`}
                                        onTouchStart={e => e.stopPropagation()}
                                        onClick={(event) => {
                                            event.stopPropagation()
                                            const rect = event.currentTarget.getBoundingClientRect()
                                            setCursorIndex(index)
                                            setFolderMenu({
                                                folderId: row.folderId!,
                                                name: displayName,
                                                x: rect.left,
                                                y: rect.bottom + 4,
                                            })
                                        }}
                                    >
                                        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                )}
                            </div>
                        )
                    })
                )}
            </div>

            <div className="nb-tree-foot">
                <SwitchControl
                    ariaLabel="폴더 루트 기준"
                    value={rootMode}
                    onChange={onRootModeChange}
                    showSwapIcon
                    options={[
                        { value: 'drive', label: '드라이브부터' },
                        { value: 'parent', label: '작업 폴더부터' },
                    ]}
                    className="max-w-full"
                />
            </div>

            {folderMenu && typeof document !== 'undefined' && createPortal(
                isMenuSheet ? (
                    <div
                        className="nb-ctx-sheet-backdrop"
                        onClick={(e) => {
                            if (e.target === e.currentTarget) setFolderMenu(null)
                        }}
                    >
                        <div
                            role="menu"
                            aria-label={`${folderMenu.name} 폴더 메뉴`}
                            className="nb-ctx-menu"
                            data-sheet="true"
                            onMouseDown={e => e.stopPropagation()}
                        >
                            <div className="nb-ctx-sheet-head">
                                <span className="nb-ctx-sheet-grab" aria-hidden="true" />
                                <div className="nb-ctx-sheet-title-row">
                                    <span className="nb-ctx-sheet-title truncate">{folderMenu.name}</span>
                                    <button
                                        type="button"
                                        className="nb-ctx-sheet-close"
                                        aria-label="폴더 메뉴 닫기"
                                        onClick={() => setFolderMenu(null)}
                                    >
                                        <X className="h-4 w-4" aria-hidden="true" />
                                    </button>
                                </div>
                            </div>
                            {onExportFolderToGallery && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="nb-ctx-item"
                                    onClick={() => {
                                        const { folderId, name } = folderMenu
                                        setFolderMenu(null)
                                        onExportFolderToGallery(folderId, name)
                                    }}
                                >
                                    <ImageDown className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                                    <span>사진 보관함으로 내보내기</span>
                                </button>
                            )}
                            {onRenameFolder && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="nb-ctx-item"
                                    onClick={() => {
                                        const fid = folderMenu.folderId
                                        setFolderMenu(null)
                                        onRenameFolder(fid)
                                    }}
                                >
                                    <Pencil className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                                    <span>폴더 이름 변경</span>
                                </button>
                            )}
                            {onMoveFolder && folderMenu.folderId !== DEFAULT_GENERATION_FOLDER_ID && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="nb-ctx-item"
                                    onClick={() => {
                                        const fid = folderMenu.folderId
                                        setFolderMenu(null)
                                        onMoveFolder(fid)
                                    }}
                                >
                                    <FolderInput className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                                    <span>폴더 이동</span>
                                </button>
                            )}
                        </div>
                    </div>
                ) : (
                    <div
                        role="menu"
                        aria-label={`${folderMenu.name} 폴더 메뉴`}
                        className="nb-ctx-menu"
                        style={{
                            top: Math.min(folderMenu.y, Math.max(8, window.innerHeight - 150)),
                            left: Math.min(folderMenu.x, Math.max(8, window.innerWidth - 220)),
                        }}
                        onMouseDown={e => e.stopPropagation()}
                    >
                        {onExportFolderToGallery && (
                            <button
                                type="button"
                                role="menuitem"
                                className="nb-ctx-item"
                                onClick={() => {
                                    const { folderId, name } = folderMenu
                                    setFolderMenu(null)
                                    onExportFolderToGallery(folderId, name)
                                }}
                            >
                                <ImageDown className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                                <span>사진 보관함으로 내보내기</span>
                            </button>
                        )}
                        {onRenameFolder && (
                            <button
                                type="button"
                                role="menuitem"
                                className="nb-ctx-item"
                                onClick={() => {
                                    const fid = folderMenu.folderId
                                    setFolderMenu(null)
                                    onRenameFolder(fid)
                                }}
                            >
                                <Pencil className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                                <span>폴더 이름 변경</span>
                            </button>
                        )}
                        {onMoveFolder && folderMenu.folderId !== DEFAULT_GENERATION_FOLDER_ID && (
                            <button
                                type="button"
                                role="menuitem"
                                className="nb-ctx-item"
                                onClick={() => {
                                    const fid = folderMenu.folderId
                                    setFolderMenu(null)
                                    onMoveFolder(fid)
                                }}
                            >
                                <FolderInput className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                                <span>폴더 이동</span>
                            </button>
                        )}
                    </div>
                ),
                document.body,
            )}
        </aside>
    )
}
