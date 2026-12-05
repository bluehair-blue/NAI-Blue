import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Folder, FolderInput, FolderOpen, FolderPlus, Pencil, Search, X } from 'lucide-react'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import type { GalleryContentMode } from '@/domain/workbench/types'
import type { WorkbenchFolderTreeRow } from '@/domain/workbench/folder-tree'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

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
}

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
}: FoldersBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const treeRef = useRef<HTMLDivElement | null>(null)
    const searchRef = useRef<HTMLInputElement | null>(null)
    const [cursorIndex, setCursorIndex] = useState(0)
    const [folderMenu, setFolderMenu] = useState<{
        readonly folderId: string
        readonly name: string
        readonly x: number
        readonly y: number
    } | null>(null)

    useEffect(() => {
        if (!folderMenu) return
        const close = () => setFolderMenu(null)
        window.addEventListener('mousedown', close)
        window.addEventListener('resize', close)
        return () => {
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

    return (
        <aside
            ref={blockRef}
            data-block="folders"
            className="nb-folders"
            aria-label="폴더"
            tabIndex={-1}
        >
            <div className="nb-folders-head">
                <ZoneHead title="폴더" zoneId="folders" slot="left" />
                <button
                    type="button"
                    className="nb-act ml-auto min-h-7 px-2 text-xs"
                    onClick={onAddFolder}
                    title="시스템 폴더 선택기로 폴더 추가"
                >
                    <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>추가</span>
                    <ShortcutBadge actionId="folders.add" zoneOnly="folders" />
                </button>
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
                        } else if (event.key === 'ArrowDown' && rows.length > 0) {
                            event.preventDefault()
                            setCursorIndex(0)
                            treeRef.current?.focus()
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
                                    setCursorIndex(index)
                                    onSelectFolder(row, false)
                                }}
                                onDoubleClick={() => onSelectFolder(row, true)}
                                onContextMenu={(event) => {
                                    if (!row.folderId || (!onRenameFolder && !onMoveFolder)) return
                                    event.preventDefault()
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
                <div
                    role="menu"
                    aria-label={`${folderMenu.name} 폴더 메뉴`}
                    className="nb-ctx-menu"
                    style={{
                        top: Math.min(folderMenu.y, Math.max(8, window.innerHeight - 110)),
                        left: Math.min(folderMenu.x, Math.max(8, window.innerWidth - 200)),
                    }}
                    onMouseDown={e => e.stopPropagation()}
                >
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
                </div>,
                document.body,
            )}
        </aside>
    )
}
