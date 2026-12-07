import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { HelpCircle } from 'lucide-react'
import { formatKeyChordDisplay, normalizeKeyboardEvent } from '@/domain/shortcuts/normalize'
import type { ActionId } from '@/domain/shortcuts/types'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { cn } from '@/lib/utils'
import { useShortcutStore } from '@/stores/shortcut-store'
import { ShortcutBadge } from './ShortcutBadge'

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function trapTabKey(container: HTMLElement | null, event: React.KeyboardEvent): void {
    if (event.key !== 'Tab' || !container) return
    const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter(el => el.offsetParent !== null)
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
    }
}

export interface EditModalField {
    readonly key: string
    readonly label: string
    readonly value: string
    readonly placeholder?: string
    readonly rows?: number
}

export interface EditModalProps {
    readonly open: boolean
    readonly title: string
    readonly note?: string
    readonly fields: readonly EditModalField[]
    readonly openerActionId?: ActionId | null
    readonly saveLabel?: string
    readonly cancelLabel?: string
    readonly onSave: (values: Record<string, string>) => boolean | void
    readonly onClose: () => void
}

/**
 * Shared edit modal ported from draft 고치기 창.js:
 * - Enter advances to the next field and submits on the last field.
 * - Ctrl+Enter and Ctrl+S submit from any field.
 * - Esc, backdrop click, or pressing the opener ActionId again closes without saving.
 * - Traps Tab focus and preserves typed values across parent re-renders.
 */
export function EditModal({
    open,
    title,
    note,
    fields,
    openerActionId = null,
    saveLabel = '저장',
    cancelLabel = '취소',
    onSave,
    onClose,
}: EditModalProps) {
    const overlayId = useId()
    const [values, setValues] = useState<Record<string, string>>({})
    const panelRef = useRef<HTMLDivElement | null>(null)
    const previousFocusRef = useRef<HTMLElement | null>(null)
    const fieldsRef = useRef(fields)
    const onCloseRef = useRef(onClose)
    fieldsRef.current = fields
    onCloseRef.current = onClose

    useEffect(() => {
        if (!open) return
        previousFocusRef.current = document.activeElement as HTMLElement | null
        const initial: Record<string, string> = {}
        for (const field of fieldsRef.current) initial[field.key] = field.value
        setValues(initial)
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId,
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `edit-modal-${overlayId}`,
            kind: 'modal',
            onClose: () => onCloseRef.current(),
        })
        requestAnimationFrame(() => {
            const first = panelRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-edit-field]')
            first?.focus()
            if (first && 'setSelectionRange' in first) {
                first.setSelectionRange(first.value.length, first.value.length)
            }
        })
        return () => {
            releaseBack()
            release()
            previousFocusRef.current?.focus()
        }
    }, [open, openerActionId, overlayId])

    if (!open || typeof document === 'undefined') return null

    const submit = () => {
        if (onSave(values) === false) return
        onClose()
    }

    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            data-state="open"
            className="nb-overlay"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
            onKeyDown={(event) => {
                event.stopPropagation()
                trapTabKey(panelRef.current, event)
                const isComposingEvent = event.nativeEvent.isComposing || event.keyCode === 229
                const chord = normalizeKeyboardEvent(event)

                if (chord === 'Ctrl+S' || chord === 'Ctrl+Enter') {
                    event.preventDefault()
                    if (!event.repeat) submit()
                    return
                }
                if (isComposingEvent) return
                if (event.key === 'Escape') {
                    event.preventDefault()
                    onClose()
                    return
                }
                if (openerActionId && chord && useShortcutStore.getState().bindings[openerActionId] === chord) {
                    event.preventDefault()
                    if (!event.repeat) onClose()
                    return
                }
                if (event.key === 'Enter' && !event.shiftKey && !event.repeat) {
                    const inputs = Array.from(
                        panelRef.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-edit-field]') ?? [],
                    )
                    const currentIdx = inputs.indexOf(document.activeElement as HTMLInputElement | HTMLTextAreaElement)
                    if (currentIdx >= 0 && currentIdx < inputs.length - 1) {
                        event.preventDefault()
                        inputs[currentIdx + 1].focus()
                    } else if (currentIdx === inputs.length - 1) {
                        event.preventDefault()
                        submit()
                    }
                }
            }}
        >
            <div ref={panelRef} className="nb-panel" tabIndex={-1}>
                <p className="text-lg font-semibold text-foreground">{title}</p>
                {note && <p className="text-sm text-muted-foreground">{note}</p>}
                {fields.map(field => (
                    <label key={field.key} className="nb-field">
                        <span className="nb-field-label">{field.label}</span>
                        {field.rows ? (
                            <textarea
                                data-edit-field={field.key}
                                rows={field.rows}
                                spellCheck={false}
                                placeholder={field.placeholder}
                                value={values[field.key] ?? ''}
                                onChange={event => setValues(prev => ({ ...prev, [field.key]: event.target.value }))}
                                className="nb-field-textarea"
                            />
                        ) : (
                            <input
                                data-edit-field={field.key}
                                spellCheck={false}
                                placeholder={field.placeholder}
                                value={values[field.key] ?? ''}
                                onChange={event => setValues(prev => ({ ...prev, [field.key]: event.target.value }))}
                                className="nb-field-input"
                            />
                        )}
                    </label>
                ))}
                <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                    {fields.length > 1 ? (
                        <span className="mr-auto inline-flex items-center gap-2">
                            다음 칸 이동 · 마지막 칸에서 저장
                            <kbd className="nb-kbd">Enter</kbd>
                        </span>
                    ) : (
                        <span className="mr-auto" />
                    )}
                    <button type="button" className="nb-act min-h-9 px-3.5" onClick={onClose}>
                        <span>{cancelLabel}</span>
                        <kbd className="nb-kbd">Esc</kbd>
                    </button>
                    <button type="button" className="nb-primary h-9 px-4 text-sm" onClick={submit}>
                        <span>{saveLabel}</span>
                        <kbd className="nb-kbd">{fields.length === 1 ? 'Enter' : formatKeyChordDisplay('Ctrl+Enter')}</kbd>
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    )
}

export interface WorkbenchConfirmDialogProps {
    readonly open: boolean
    readonly title: string
    readonly note: string
    readonly confirmLabel: string
    readonly cancelLabel?: string
    readonly onConfirm: () => void
    readonly onClose: () => void
}

/** Confirmation dialog: Enter confirms (unless Cancel is focused), Esc cancels, traps Tab focus. */
export function WorkbenchConfirmDialog({
    open,
    title,
    note,
    confirmLabel,
    cancelLabel = '취소',
    onConfirm,
    onClose,
}: WorkbenchConfirmDialogProps) {
    const overlayId = useId()
    const panelRef = useRef<HTMLDivElement | null>(null)
    const previousFocusRef = useRef<HTMLElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => {
        if (!open) return
        previousFocusRef.current = document.activeElement as HTMLElement | null
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `confirm-dialog-${overlayId}`,
            kind: 'modal',
            onClose: () => onCloseRef.current(),
        })
        requestAnimationFrame(() => panelRef.current?.focus())
        return () => {
            releaseBack()
            release()
            previousFocusRef.current?.focus()
        }
    }, [open, overlayId])

    if (!open || typeof document === 'undefined') return null

    const runConfirm = () => {
        onClose()
        onConfirm()
    }

    return createPortal(
        <div
            role="alertdialog"
            aria-modal="true"
            aria-label={title}
            data-state="open"
            className="nb-overlay"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
            onKeyDown={(event) => {
                event.stopPropagation()
                trapTabKey(panelRef.current, event)
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Escape') {
                    event.preventDefault()
                    onClose()
                } else if (event.key === 'Enter' && !event.repeat) {
                    event.preventDefault()
                    if ((event.target as Element | null)?.closest('[data-confirm-cancel]')) {
                        onClose()
                    } else {
                        runConfirm()
                    }
                }
            }}
        >
            <div ref={panelRef} tabIndex={-1} className="nb-panel">
                <p className="text-lg font-semibold text-foreground">{title}</p>
                <p className="text-sm text-muted-foreground">{note}</p>
                <div className="flex justify-end gap-3">
                    <button
                        type="button"
                        data-confirm-cancel="true"
                        className="nb-act min-h-9 px-3.5"
                        onClick={onClose}
                    >
                        <span>{cancelLabel}</span>
                        <kbd className="nb-kbd">Esc</kbd>
                    </button>
                    <button
                        type="button"
                        className="nb-primary h-9 px-4 text-sm"
                        onClick={runConfirm}
                    >
                        <span>{confirmLabel}</span>
                        <kbd className="nb-kbd">Enter</kbd>
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    )
}

export interface GuideStep {
    readonly title: string
    readonly description: ReactNode
}

export interface GuideOverlayProps {
    readonly title: string
    readonly steps: readonly GuideStep[]
    readonly note?: string
    /** True when opened over existing content via F1/? (uses 17px blurred surface). */
    readonly overlay?: boolean
    readonly open?: boolean
    readonly className?: string
}

export function GuideOverlay({
    title,
    steps,
    note,
    overlay = false,
    open = true,
    className,
}: GuideOverlayProps) {
    const overRef = useRef<HTMLDivElement | null>(null)
    const previousFocusRef = useRef<HTMLElement | null>(null)

    useEffect(() => {
        if (!overlay || !open) return
        previousFocusRef.current = document.activeElement as HTMLElement | null
        overRef.current?.focus()
        return () => {
            previousFocusRef.current?.focus()
        }
    }, [overlay, open])

    if (!open) return null

    const body = (
        <div className={cn('nb-guide', !overlay && className)}>
            <h3>{title}</h3>
            <ol>
                {steps.map(step => (
                    <li key={step.title}>
                        <b>{step.title}</b>
                        <p>{step.description}</p>
                    </li>
                ))}
            </ol>
            {note && <p className="text-sm text-muted-foreground">{note}</p>}
        </div>
    )

    if (!overlay) return body

    return (
        <div ref={overRef} tabIndex={-1} className={cn('nb-guide-over nb-scroll-hint', className)}>
            {body}
        </div>
    )
}

export interface GuideHelpButtonProps {
    readonly open: boolean
    readonly onToggle: () => void
    readonly zoneOnly?: string
}

export function GuideHelpButton({ open, onToggle, zoneOnly }: GuideHelpButtonProps) {
    return (
        <button
            type="button"
            tabIndex={-1}
            className="nb-act px-2"
            data-current={open ? 'true' : undefined}
            aria-pressed={open}
            aria-label="진행 순서 안내 보기"
            onClick={onToggle}
        >
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
            <ShortcutBadge actionId="global.help" zoneOnly={zoneOnly} />
        </button>
    )
}
