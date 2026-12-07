import { useEffect, useRef, useState } from 'react'
import { clampProductionCount } from '@/domain/production/operations'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface PairOverrideDialogProps {
    readonly open: boolean
    readonly title: string
    readonly hasExistingJob: boolean
    readonly initialCount: number
    readonly initialExtraPrompt: string
    readonly initialFolderOverride: string
    readonly onSave: (value: {
        readonly count: number
        readonly extraPrompt: string
        readonly folderOverride: string | null
    }) => void
    readonly onClose: () => void
}

export function PairOverrideDialog({
    open,
    title,
    hasExistingJob,
    initialCount,
    initialExtraPrompt,
    initialFolderOverride,
    onSave,
    onClose,
}: PairOverrideDialogProps) {
    const dialogRef = useRef<HTMLDivElement | null>(null)
    const countRef = useRef<HTMLInputElement | null>(null)
    const onCloseRef = useRef(onClose)
    const wasOpenRef = useRef(false)
    onCloseRef.current = onClose

    const [countText, setCountText] = useState(String(initialCount))
    const [extraPrompt, setExtraPrompt] = useState(initialExtraPrompt)
    const [folderOverride, setFolderOverride] = useState(initialFolderOverride)

    // Initialize inputs only when transitioning closed -> open so background production updates don't wipe user typing.
    useEffect(() => {
        if (open && !wasOpenRef.current) {
            setCountText(String(initialCount))
            setExtraPrompt(initialExtraPrompt)
            setFolderOverride(initialFolderOverride)
            requestAnimationFrame(() => {
                countRef.current?.focus()
                countRef.current?.select()
            })
        }
        wasOpenRef.current = open
    }, [open, initialCount, initialExtraPrompt, initialFolderOverride])

    // Push overlay once per open lifecycle using a stable close ref.
    useEffect(() => {
        if (!open) return
        return workbenchFocusRegistry.pushOverlay({
            id: 'production-pair-override',
            openerActionId: 'production.editPair',
            close: () => onCloseRef.current(),
        })
    }, [open])

    if (!open) return null

    const commit = () => {
        const parsed = Number.parseInt(countText.trim(), 10)
        const count = clampProductionCount(Number.isFinite(parsed) ? parsed : initialCount)
        const cleanFolder = folderOverride.trim()
        onSave({
            count,
            extraPrompt: extraPrompt.trim(),
            folderOverride: cleanFolder ? cleanFolder : null,
        })
        onClose()
    }

    const handleKeyDown = (event: React.KeyboardEvent) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Tab') {
            const container = dialogRef.current
            if (container) {
                const focusables = Array.from(
                    container.querySelectorAll<HTMLElement>(
                        'input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
                    ),
                )
                if (focusables.length > 0) {
                    const first = focusables[0]
                    const last = focusables[focusables.length - 1]
                    const active = document.activeElement as HTMLElement | null
                    if (event.shiftKey) {
                        if (!active || active === first || !container.contains(active)) {
                            event.preventDefault()
                            last.focus()
                        }
                    } else if (!active || active === last || !container.contains(active)) {
                        event.preventDefault()
                        first.focus()
                    }
                }
            }
            return
        }
        if (event.key === 'Escape' || event.key === 'F2') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            event.stopPropagation()
            commit()
        }
    }

    return (
        <div
            className="nb-prod-mini-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
            onKeyDown={handleKeyDown}
        >
            <div
                ref={dialogRef}
                className="nb-prod-mini"
                role="dialog"
                aria-modal="true"
                aria-label="이 조합에만 쓰는 값"
            >
                <div className="flex min-w-0 items-baseline gap-2.5 whitespace-nowrap">
                    <b className="min-w-0 truncate text-sm font-semibold" title={title}>{title}</b>
                    <span className="shrink-0 text-xs text-muted-foreground">이 조합에만</span>
                </div>

                <label className="nb-prod-mini-field">
                    <span>장수</span>
                    <input
                        ref={countRef}
                        type="text"
                        inputMode="numeric"
                        spellCheck={false}
                        value={countText}
                        onChange={e => setCountText(e.target.value)}
                    />
                </label>

                <label className="nb-prod-mini-field">
                    <span>추가 프롬프트</span>
                    <input
                        type="text"
                        spellCheck={false}
                        placeholder="이 조합에만 덧붙일 태그"
                        value={extraPrompt}
                        onChange={e => setExtraPrompt(e.target.value)}
                    />
                </label>

                <label className="nb-prod-mini-field">
                    <span>저장 폴더</span>
                    <input
                        type="text"
                        spellCheck={false}
                        placeholder="씬 폴더 그대로"
                        value={folderOverride}
                        onChange={e => setFolderOverride(e.target.value)}
                    />
                </label>

                <p className="text-xs text-muted-foreground">
                    씬과 캐릭터의 원본은 바뀌지 않아요
                    {hasExistingJob ? '' : ' · 저장하면 이 조합이 연결돼요'}
                </p>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button type="button" className="nb-act min-h-8 px-3 text-xs" onClick={onClose}>
                        취소 <kbd className="nb-kbd">Esc</kbd>
                    </button>
                    <button type="button" className="nb-primary min-h-8 px-3.5 text-xs" onClick={commit}>
                        저장 <kbd className="nb-kbd">Ctrl+Enter</kbd>
                    </button>
                </div>
            </div>
        </div>
    )
}
