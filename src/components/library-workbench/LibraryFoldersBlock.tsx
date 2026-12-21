import { useRef } from 'react'
import { AlertTriangle, Folder, FolderPlus, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
import {
    PageLeft,
    useFocusZone,
    useWorkbenchAction,
    ZoneHead,
} from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import type { LibraryFolderStatus } from '@/hooks/useLibraryWorkbenchRuntime'
import type { WorkbenchPageId } from '@/domain/shortcuts/types'

export interface LibraryFoldersBlockProps {
    readonly pageId: WorkbenchPageId
    readonly totalCount: number
    readonly folders: readonly LibraryFolderStatus[]
    readonly activeFolder: string
    readonly onSelectFolder: (folder: string) => void
    readonly onAddFolder: () => void
    readonly onRenameFolder: (folderName: string) => void
    readonly onDeleteFolder: (folderName: string) => void
    readonly onRecreateMissingFolder: (folderName: string) => void
    readonly onCloseMobileFolders?: () => void
}

export function LibraryFoldersBlock({
    pageId,
    totalCount,
    folders,
    activeFolder,
    onSelectFolder,
    onAddFolder,
    onRenameFolder,
    onDeleteFolder,
    onRecreateMissingFolder,
    onCloseMobileFolders,
}: LibraryFoldersBlockProps) {
    const containerRef = useRef<HTMLElement | null>(null)
    const options = ['ALL', ...folders.map(f => f.name)]

    useFocusZone({
        id: 'lib-folders',
        title: '폴더',
        slot: 'left',
        page: pageId,
        ref: containerRef,
        onFocus: () => {
            const current = containerRef.current?.querySelector<HTMLElement>('[data-current="true"]')
            if (current) current.focus()
            else containerRef.current?.focus()
        },
        onLeave: () => {
            onCloseMobileFolders?.()
            workbenchFocusRegistry.goToZone('lib-list', false)
            return true
        },
        canLeave: () => true,
    })

    useWorkbenchAction({
        actionId: 'lib.newFolder',
        blockId: 'lib-folders',
        page: pageId,
        run: () => {
            onAddFolder()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lib.renameFolder',
        blockId: 'lib-folders',
        page: pageId,
        when: () => {
            if (activeFolder === 'ALL') return false
            const entry = folders.find(f => f.name === activeFolder)
            return Boolean(entry && !entry.isDefault)
        },
        run: () => {
            if (activeFolder !== 'ALL') {
                onRenameFolder(activeFolder)
                return true
            }
            return false
        },
    })

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const idx = options.indexOf(activeFolder)
            const delta = event.key === 'ArrowDown' ? 1 : -1
            const nextIdx = Math.max(0, Math.min(options.length - 1, (idx < 0 ? 0 : idx) + delta))
            onSelectFolder(options[nextIdx])
            requestAnimationFrame(() => {
                containerRef.current?.querySelector<HTMLElement>(`[data-folder-key="${CSS.escape(options[nextIdx])}"]`)?.focus()
            })
        } else if (event.key === 'Enter') {
            event.preventDefault()
            workbenchFocusRegistry.goToZone('lib-list', false)
        }
    }

    return (
        <PageLeft blockId="lib-folders" elementRef={containerRef}>
            <ZoneHead
                title="폴더"
                zoneId="lib-folders"
                slot="left"
                actions={
                    <>
                        <button
                            type="button"
                            className="nb-act min-h-8 px-2 text-xs"
                            title="새 폴더 만들기"
                            onClick={onAddFolder}
                        >
                            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>추가</span>
                            <ShortcutBadge actionId="lib.newFolder" zoneOnly="lib-folders" />
                        </button>
                        {onCloseMobileFolders && (
                            <button
                                type="button"
                                className="nb-act nb-lib-mobile-only text-xs"
                                aria-label="폴더 목록 닫기"
                                onClick={onCloseMobileFolders}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                                <span>닫기</span>
                            </button>
                        )}
                    </>
                }
            />

            <div
                className="nb-lib-folders-list flex-1 overflow-y-auto nb-scroll-hint"
                role="listbox"
                aria-label="자료 폴더 목록"
                onKeyDown={handleKeyDown}
            >
                <div
                    role="option"
                    tabIndex={activeFolder === 'ALL' ? 0 : -1}
                    aria-selected={activeFolder === 'ALL'}
                    data-current={activeFolder === 'ALL' ? 'true' : undefined}
                    data-folder-key="ALL"
                    className="nb-lib-folder-row"
                    onClick={() => onSelectFolder('ALL')}
                >
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">전체</span>
                    <span className="nb-lib-folder-count">{totalCount}</span>
                </div>

                {folders.map(folder => {
                    const depth = folder.name.split('/').length - 1
                    const displayLabel = folder.name.split('/').pop() ?? folder.name
                    const isCurrent = activeFolder === folder.name
                    return (
                        <div
                            key={folder.name}
                            role="option"
                            tabIndex={isCurrent ? 0 : -1}
                            aria-selected={isCurrent}
                            data-current={isCurrent ? 'true' : undefined}
                            data-missing={folder.missingOnDisk ? 'true' : undefined}
                            data-folder-key={folder.name}
                            style={depth > 0 ? { paddingLeft: `${10 + depth * 14}px` } : undefined}
                            title={folder.missingOnDisk ? `${folder.name} (디스크 폴더를 찾을 수 없음)` : folder.name}
                            className="nb-lib-folder-row"
                            onClick={() => onSelectFolder(folder.name)}
                        >
                            {folder.missingOnDisk ? (
                                <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                            ) : (
                                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            )}
                            <span className="min-w-0 truncate">{displayLabel}</span>

                            <div className="nb-lib-folder-actions" onClick={e => e.stopPropagation()}>
                                {folder.missingOnDisk && (
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        aria-label={`${folder.name} 디스크 폴더 복구`}
                                        title="디스크 폴더 다시 만들기"
                                        className="inline-grid h-6 w-6 place-items-center rounded text-destructive hover:bg-muted"
                                        onClick={() => onRecreateMissingFolder(folder.name)}
                                    >
                                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                )}
                                {!folder.isDefault && (
                                    <>
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            aria-label={`${folder.name} 이름 변경`}
                                            title="이름 변경 (F2)"
                                            className="inline-grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                                            onClick={() => onRenameFolder(folder.name)}
                                        >
                                            <Pencil className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            aria-label={`${folder.name} 삭제`}
                                            title="폴더 삭제"
                                            className="inline-grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-destructive"
                                            onClick={() => onDeleteFolder(folder.name)}
                                        >
                                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                    </>
                                )}
                            </div>

                            <span className="nb-lib-folder-count">{folder.count}</span>
                        </div>
                    )
                })}
            </div>
        </PageLeft>
    )
}
