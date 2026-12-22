import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Folder, FolderInput, X } from 'lucide-react'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface MoveFolderOption {
    readonly folderId: string
    readonly name: string
    readonly diskPath: string
    readonly count?: number
}

export interface ImageMoveDialogProps {
    readonly open: boolean
    readonly title?: string
    readonly itemCount: number
    /** Replaces the move button when the dialog only picks a folder. */
    readonly confirmLabel?: string
    readonly currentFolderId?: string | null
    readonly folders: readonly MoveFolderOption[]
    readonly onConfirm: (targetFolderId: string, targetFolderPath: string) => Promise<void> | void
    readonly onClose: () => void
}

export function ImageMoveDialog({
    open,
    title,
    itemCount,
    confirmLabel,
    currentFolderId = null,
    folders,
    onConfirm,
    onClose,
}: ImageMoveDialogProps) {
    const overlayId = useId()
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    const [selectedId, setSelectedId] = useState<string>('')
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        if (!open) return
        setBusy(false)
        const firstOther = folders.find(f => f.folderId !== currentFolderId)
        setSelectedId(firstOther?.folderId ?? folders[0]?.folderId ?? '')
    }, [open, folders, currentFolderId])

    useEffect(() => {
        if (!open) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        return release
    }, [open, overlayId])

    if (!open || typeof document === 'undefined') return null

    const selectedFolder = folders.find(f => f.folderId === selectedId) ?? null
    const canSubmit = Boolean(selectedFolder) && selectedFolder?.folderId !== currentFolderId && !busy

    const handleMove = async () => {
        if (!selectedFolder || !canSubmit) return
        setBusy(true)
        try {
            await onConfirm(selectedFolder.folderId, selectedFolder.diskPath)
            onClose()
        } finally {
            setBusy(false)
        }
    }

    return createPortal(
        <div
            className="nb-modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !busy) onClose()
            }}
        >
            <div role="dialog" aria-modal="true" aria-label={title ?? '폴더 이동'} className="nb-modal-card max-w-md">
                <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                    <h3 className="text-base font-semibold text-foreground">
                        {title ?? `이미지 ${itemCount}장 이동`}
                    </h3>
                    <button
                        type="button"
                        disabled={busy}
                        className="nb-act min-h-8 px-2.5 text-xs"
                        onClick={onClose}
                    >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>닫기</span>
                    </button>
                </div>

                <div className="max-h-64 space-y-1.5 overflow-y-auto" role="radiogroup" aria-label="대상 폴더 선택">
                    {folders.map(folder => {
                        const isCurrent = folder.folderId === currentFolderId
                        const isPicked = folder.folderId === selectedId
                        return (
                            <button
                                key={folder.folderId}
                                type="button"
                                role="radio"
                                aria-checked={isPicked}
                                disabled={isCurrent}
                                data-current={isPicked ? 'true' : undefined}
                                className="nb-move-folder-row"
                                onClick={() => setSelectedId(folder.folderId)}
                            >
                                <Folder className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                                <div className="min-w-0 flex-1 text-left">
                                    <p className="truncate text-sm font-medium text-foreground">
                                        {folder.name}
                                        {isCurrent && <span className="ml-1.5 text-xs text-muted-foreground">(현재 폴더)</span>}
                                    </p>
                                    <p className="truncate tabular-nums text-[11px] text-muted-foreground">
                                        {folder.diskPath}
                                    </p>
                                </div>
                                {typeof folder.count === 'number' && (
                                    <span className="tabular-nums text-xs text-muted-foreground">{folder.count}</span>
                                )}
                            </button>
                        )
                    })}
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                        type="button"
                        disabled={busy}
                        className="nb-act min-h-9 px-3.5 text-sm"
                        onClick={onClose}
                    >
                        취소
                    </button>
                    <button
                        type="button"
                        disabled={!canSubmit}
                        className="nb-primary h-9 px-4 text-sm"
                        onClick={() => void handleMove()}
                    >
                        <FolderInput className="h-4 w-4" aria-hidden="true" />
                        <span>{confirmLabel ?? (busy ? '이동 중…' : '여기로 이동')}</span>
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    )
}
