import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ArrowRight, X } from 'lucide-react'
import {
    buildRenamePlan,
    splitFileName,
    type RenameCandidateItem,
} from '@/domain/image-index/rename-template'
import type { FileRenameSpec } from '@/domain/image-index/types'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface ImageRenameDialogProps {
    readonly open: boolean
    readonly items: readonly RenameCandidateItem[]
    readonly existingSiblingNames?: readonly string[]
    readonly onSubmit: (specs: readonly FileRenameSpec[]) => Promise<void> | void
    readonly onClose: () => void
}

const TEMPLATE_PRESETS = [
    { label: '원본 + 순번', value: '{name}_{index:000}' },
    { label: '날짜 + 순번', value: '{datetime:YYYYMMDD}_{index:000}' },
    { label: '날짜 + 시드', value: '{datetime:YYYYMMDD}_{seed}' },
    { label: '원본 + 시드', value: '{name}_{seed}' },
] as const

export function ImageRenameDialog({
    open,
    items,
    existingSiblingNames = [],
    onSubmit,
    onClose,
}: ImageRenameDialogProps) {
    const overlayId = useId()
    const inputRef = useRef<HTMLInputElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    const isBatch = items.length > 1
    const [singleBase, setSingleBase] = useState('')
    const [template, setTemplate] = useState('{name}_{index:000}')
    const [startNumber, setStartNumber] = useState(1)
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        if (!open) return
        setBusy(false)
        if (items.length === 1) {
            setSingleBase(splitFileName(items[0].fileName).stem)
        } else {
            setTemplate('{name}_{index:000}')
            setStartNumber(1)
        }
    }, [open, items])

    useEffect(() => {
        if (!open) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `image-rename-${overlayId}`,
            kind: 'modal',
            onClose: () => onCloseRef.current(),
        })
        const handleWindowKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.keyCode === 229) return
            if (event.key !== 'Escape') return
            if (workbenchFocusRegistry.getTopOverlay()?.id !== overlayId) return
            event.preventDefault()
            event.stopPropagation()
            onCloseRef.current()
        }
        window.addEventListener('keydown', handleWindowKeyDown, true)
        requestAnimationFrame(() => {
            inputRef.current?.focus()
            inputRef.current?.select()
        })
        return () => {
            window.removeEventListener('keydown', handleWindowKeyDown, true)
            releaseBack()
            release()
        }
    }, [open, overlayId])

    const plan = useMemo(() => buildRenamePlan({
        items,
        mode: isBatch ? 'template' : 'single',
        singleBaseName: singleBase,
        template,
        startNumber,
        existingSiblingNames,
    }), [items, isBatch, singleBase, template, startNumber, existingSiblingNames])

    if (!open || items.length === 0 || typeof document === 'undefined') return null

    const handleConfirm = async () => {
        if (!plan.valid || plan.specs.length === 0 || busy) return
        setBusy(true)
        try {
            await onSubmit(plan.specs)
            onClose()
        } finally {
            setBusy(false)
        }
    }

    const singleExt = items.length === 1 ? splitFileName(items[0].fileName).ext : ''

    return createPortal(
        <div
            className="nb-modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !busy) onClose()
            }}
        >
            <div role="dialog" aria-modal="true" aria-label="이미지 이름 변경" className="nb-modal-card max-w-xl">
                <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                    <h3 className="text-base font-semibold text-foreground">
                        {isBatch ? `이미지 ${items.length}장 일괄 이름 변경` : '이미지 이름 변경'}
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

                {!isBatch ? (
                    <div className="space-y-2">
                        <label className="nb-field">
                            <span className="nb-field-label">새 파일 이름 (확장자 {singleExt || '자동'} 유지)</span>
                            <div className="flex items-center gap-2">
                                <input
                                    ref={inputRef}
                                    type="text"
                                    spellCheck={false}
                                    value={singleBase}
                                    onChange={e => setSingleBase(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                        if (e.key === 'Enter' && plan.valid && plan.specs.length > 0) {
                                            e.preventDefault()
                                            void handleConfirm()
                                        }
                                    }}
                                    className="nb-field-input flex-1"
                                />
                                {singleExt && (
                                    <span className="tabular-nums text-xs text-muted-foreground">{singleExt}</span>
                                )}
                            </div>
                        </label>
                    </div>
                ) : (
                    <div className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px]">
                            <label className="nb-field">
                                <span className="nb-field-label">이름 템플릿</span>
                                <input
                                    ref={inputRef}
                                    type="text"
                                    spellCheck={false}
                                    value={template}
                                    onChange={e => setTemplate(e.target.value)}
                                    className="nb-field-input tabular-nums text-sm"
                                />
                            </label>
                            <label className="nb-field">
                                <span className="nb-field-label">시작 번호</span>
                                <input
                                    type="number"
                                    min={0}
                                    max={99999}
                                    value={startNumber}
                                    onChange={e => setStartNumber(Math.max(0, Number(e.target.value) || 0))}
                                    className="nb-field-input tabular-nums text-sm"
                                />
                            </label>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                            {TEMPLATE_PRESETS.map(preset => (
                                <button
                                    key={preset.value}
                                    type="button"
                                    className="nb-act min-h-7 px-2.5 text-xs"
                                    onClick={() => setTemplate(preset.value)}
                                >
                                    {preset.label}
                                </button>
                            ))}
                        </div>

                        <p className="text-xs text-muted-foreground">
                            사용 가능한 변수: <code>{'{name}'}</code>, <code>{'{index:000}'}</code>, <code>{'{datetime:YYYYMMDD}'}</code>, <code>{'{seed}'}</code>
                        </p>
                    </div>
                )}

                <div className="max-h-56 overflow-y-auto rounded-md border border-border bg-card divide-y divide-border">
                    {plan.rows.map(row => (
                        <div key={row.imageId} className="px-3 py-2 text-xs space-y-1">
                            <div className="flex items-center gap-2 tabular-nums">
                                <span className="truncate text-muted-foreground">{row.oldFileName}</span>
                                <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <span className={`truncate ${row.error ? 'text-destructive font-semibold' : 'text-foreground'}`}>
                                    {row.newFileName || '(비어 있음)'}
                                </span>
                            </div>
                            {row.error && (
                                <p className="flex items-center gap-1 text-destructive">
                                    <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span>{row.error}</span>
                                </p>
                            )}
                        </div>
                    ))}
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
                        disabled={!plan.valid || plan.specs.length === 0 || busy}
                        className="nb-primary h-9 px-4 text-sm disabled:opacity-45 disabled:cursor-not-allowed"
                        onClick={() => void handleConfirm()}
                    >
                        {busy
                            ? '변경 중…'
                            : plan.specs.length === 0
                                ? '변경할 이름 없음'
                                : `${plan.specs.length}개 이름 변경`}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    )
}
