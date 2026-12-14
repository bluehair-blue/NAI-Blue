"use client"

import {
    Toast,
    ToastClose,
    ToastDescription,
    ToastProvider,
    ToastTitle,
    ToastViewport,
} from "@/components/ui/toast"
import { useToast } from "@/components/ui/use-toast"
import { formatKeyChordDisplay, useShortcutStore } from "@/stores/shortcut-store"

export function Toaster() {
    const { toasts, dismiss } = useToast()
    const undoChord = useShortcutStore(state => state.bindings['global.undoToast'])

    return (
        <ToastProvider>
            {toasts.map(function ({ id, title, description, action, onUndo, undoLabel, onAction, actionLabel, ...props }) {
                return (
                    <Toast key={id} {...props}>
                        {/* Decision 24: always-visible left close button while keeping auto-dismiss. */}
                        <ToastClose />
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-0.5">
                            {title && <ToastTitle>{title}</ToastTitle>}
                            {description && (
                                <ToastDescription>{description}</ToastDescription>
                            )}
                        </div>
                        {onAction && actionLabel && (
                            <button
                                type="button"
                                className="nb-act shrink-0"
                                onClick={() => {
                                    dismiss(id)
                                    onAction()
                                }}
                            >
                                <span>{actionLabel}</span>
                            </button>
                        )}
                        {onUndo && (
                            <button
                                type="button"
                                className="nb-act shrink-0"
                                onClick={() => {
                                    dismiss(id)
                                    onUndo()
                                }}
                            >
                                <span>{undoLabel ?? '되돌리기'}</span>
                                {undoChord && <kbd className="nb-kbd">{formatKeyChordDisplay(undoChord)}</kbd>}
                            </button>
                        )}
                        {action}
                    </Toast>
                )
            })}
            <ToastViewport />
        </ToastProvider>
    )
}
