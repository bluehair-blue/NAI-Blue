import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle } from 'lucide-react'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface AnlasConsentDialogProps {
    readonly open: boolean
    readonly title: string
    readonly description: string
    readonly totalAnlas: number
    readonly lines: readonly { readonly label: string; readonly value: string }[]
    readonly confirmLabel?: string
    readonly onConfirm: () => void
    readonly onCancel: () => void
}

/**
 * Explicit paid-Anlas confirmation overlay.
 * Safety guards:
 * - Ignores `event.repeat` and `Ctrl+Enter` so rapid `Ctrl+Enter ×3` bursts can NEVER accidentally confirm paid spend.
 * - Blocks underlying shortcuts via `workbenchFocusRegistry.pushOverlay`.
 */
export function AnlasConsentDialog({
    open,
    title,
    description,
    totalAnlas,
    lines,
    confirmLabel = '동의하고 실행',
    onConfirm,
    onCancel,
}: AnlasConsentDialogProps) {
    const overlayId = useId()
    const cancelBtnRef = useRef<HTMLButtonElement | null>(null)
    const onCancelRef = useRef(onCancel)
    onCancelRef.current = onCancel

    useEffect(() => {
        if (!open) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCancelRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `anlas-consent-${overlayId}`,
            kind: 'modal',
            onClose: () => onCancelRef.current(),
        })
        requestAnimationFrame(() => {
            // Focus Cancel first so accidental Enter cannot immediately authorize paid Anlas.
            cancelBtnRef.current?.focus()
        })
        return () => {
            releaseBack()
            release()
        }
    }, [open, overlayId])

    if (!open || typeof document === 'undefined') return null

    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            data-state="open"
            className="nb-overlay"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onCancel()
            }}
            onKeyDown={(event) => {
                event.stopPropagation()
                if (event.repeat) {
                    event.preventDefault()
                    return
                }
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault()
                    return
                }
                if (event.key === 'Escape') {
                    event.preventDefault()
                    onCancel()
                }
            }}
        >
            <div className="nb-panel w-full max-w-md min-w-0 overflow-x-hidden">
                <div className="flex min-w-0 items-start gap-3">
                    <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                    <div className="min-w-0 flex-1 space-y-1">
                        <p className="break-words [overflow-wrap:anywhere] text-base font-semibold text-foreground">{title}</p>
                        <p className="break-words [overflow-wrap:anywhere] text-sm text-muted-foreground">{description}</p>
                    </div>
                </div>

                <div className="min-w-0 rounded-md bg-muted/50 p-3 text-sm space-y-1.5">
                    {lines.map((line, index) => (
                        <div key={`${line.label}-${index}`} className="flex min-w-0 items-start justify-between gap-4">
                            <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-muted-foreground">{line.label}</span>
                            <span className="shrink-0 whitespace-nowrap tabular-nums font-semibold text-foreground">{line.value}</span>
                        </div>
                    ))}
                    <div className="flex min-w-0 items-center justify-between gap-4 border-t border-input/50 pt-2">
                        <span className="font-semibold text-foreground">예상 Anlas 합계</span>
                        <span className="shrink-0 whitespace-nowrap tabular-nums text-base font-bold text-primary">{totalAnlas} Anlas</span>
                    </div>
                </div>

                <div className="flex items-center justify-end gap-2.5">
                    <button
                        ref={cancelBtnRef}
                        type="button"
                        className="nb-act min-h-9 px-3.5"
                        onClick={onCancel}
                    >
                        <span>취소</span>
                        <kbd className="nb-kbd">Esc</kbd>
                    </button>
                    <button
                        type="button"
                        className="nb-primary min-h-9 h-auto py-1.5 px-4 text-sm whitespace-nowrap"
                        onClick={onConfirm}
                    >
                        <span>{confirmLabel} ({totalAnlas} Anlas)</span>
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    )
}
