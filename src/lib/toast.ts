import * as React from "react"

// The global Toaster consumes this bounded queue. Three entries preserve rapid
// success/error feedback without letting transient notifications cover the app.
const TOAST_LIMIT = 3
const TOAST_REMOVE_DELAY = 5000
const DEFAULT_TOAST_DURATION_MS = 5000
const DESTRUCTIVE_TOAST_DURATION_MS = 6500
const ACTION_TOAST_DURATION_MS = 8000
const UNDO_TOAST_DURATION_MS = 7000

type ToastProps = {
    open?: boolean
    onOpenChange?: (open: boolean) => void
    variant?: 'default' | 'destructive' | 'success'
    duration?: number
}

type ToastActionElement = React.ReactElement

type ToasterToast = ToastProps & {
    id: string
    title?: React.ReactNode
    description?: React.ReactNode
    action?: ToastActionElement
    /** Optional undo callback invoked via the toast button or global Ctrl+Z. */
    onUndo?: () => void
    undoLabel?: string
    /** Optional action callback button (e.g. open diagnostic drawer from error toast). */
    onAction?: () => void
    actionLabel?: string
}

const actionTypes = {
    ADD_TOAST: "ADD_TOAST",
    UPDATE_TOAST: "UPDATE_TOAST",
    DISMISS_TOAST: "DISMISS_TOAST",
    REMOVE_TOAST: "REMOVE_TOAST",
} as const

let count = 0

function genId() {
    count = (count + 1) % Number.MAX_SAFE_INTEGER
    return count.toString()
}

type ActionType = typeof actionTypes

type Action =
    | {
        type: ActionType["ADD_TOAST"]
        toast: ToasterToast
    }
    | {
        type: ActionType["UPDATE_TOAST"]
        toast: Partial<ToasterToast>
    }
    | {
        type: ActionType["DISMISS_TOAST"]
        toastId?: ToasterToast["id"]
    }
    | {
        type: ActionType["REMOVE_TOAST"]
        toastId?: ToasterToast["id"]
    }

interface State {
    toasts: ToasterToast[]
}

const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>()
const autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>()

const clearAutoDismiss = (toastId: string) => {
    const timer = autoDismissTimers.get(toastId)
    if (timer) {
        clearTimeout(timer)
        autoDismissTimers.delete(toastId)
    }
}

const addToRemoveQueue = (toastId: string) => {
    clearAutoDismiss(toastId)
    if (toastTimeouts.has(toastId)) {
        return
    }

    const timeout = setTimeout(() => {
        toastTimeouts.delete(toastId)
        dispatch({
            type: "REMOVE_TOAST",
            toastId: toastId,
        })
    }, TOAST_REMOVE_DELAY)

    toastTimeouts.set(toastId, timeout)
}

export const reducer = (state: State, action: Action): State => {
    switch (action.type) {
        case "ADD_TOAST":
            return {
                ...state,
                toasts: [action.toast, ...state.toasts].slice(0, TOAST_LIMIT),
            }

        case "UPDATE_TOAST":
            return {
                ...state,
                toasts: state.toasts.map((t) =>
                    t.id === action.toast.id ? { ...t, ...action.toast } : t
                ),
            }

        case "DISMISS_TOAST": {
            const { toastId } = action

            if (toastId) {
                addToRemoveQueue(toastId)
            } else {
                state.toasts.forEach((toast) => {
                    addToRemoveQueue(toast.id)
                })
            }

            return {
                ...state,
                toasts: state.toasts.map((t) =>
                    t.id === toastId || toastId === undefined
                        ? {
                            ...t,
                            open: false,
                        }
                        : t
                ),
            }
        }
        case "REMOVE_TOAST":
            if (action.toastId === undefined) {
                return {
                    ...state,
                    toasts: [],
                }
            }
            return {
                ...state,
                toasts: state.toasts.filter((t) => t.id !== action.toastId),
            }
    }
}

const listeners: Array<(state: State) => void> = []

let memoryState: State = { toasts: [] }

function dispatch(action: Action) {
    memoryState = reducer(memoryState, action)
    listeners.forEach((listener) => {
        listener(memoryState)
    })
}

type Toast = Omit<ToasterToast, "id">

function resolveToastDurationMs(props: Pick<ToastProps, 'duration' | 'variant'> & { readonly onUndo?: () => void; readonly onAction?: () => void }): number {
    return props.duration ?? (
        props.onAction
            ? ACTION_TOAST_DURATION_MS
            : props.onUndo
                ? UNDO_TOAST_DURATION_MS
                : props.variant === 'destructive'
                    ? DESTRUCTIVE_TOAST_DURATION_MS
                    : DEFAULT_TOAST_DURATION_MS
    )
}

function toast({ ...props }: Toast) {
    const id = genId()
    const duration = resolveToastDurationMs(props)

    const update = (nextProps: ToasterToast) =>
        dispatch({
            type: "UPDATE_TOAST",
            toast: { ...nextProps, id },
        })
    const dismiss = () => dispatch({ type: "DISMISS_TOAST", toastId: id })

    dispatch({
        type: "ADD_TOAST",
        toast: {
            ...props,
            id,
            duration,
            open: true,
            onOpenChange: (open) => {
                if (!open) dismiss()
            },
        },
    })

    if (duration > 0) {
        const timer = setTimeout(() => {
            autoDismissTimers.delete(id)
            dismiss()
        }, duration)
        autoDismissTimers.set(id, timer)
    }

    return {
        id: id,
        dismiss,
        update,
    }
}

/** Triggers the newest open undo-capable toast (bound to Ctrl+Z fallback). */
function triggerActiveToastUndo(): boolean {
    const target = memoryState.toasts.find(item => item.open !== false && typeof item.onUndo === 'function')
    if (!target || !target.onUndo) return false
    const run = target.onUndo
    dispatch({ type: "DISMISS_TOAST", toastId: target.id })
    run()
    return true
}

/** Dismisses any active undo-capable toast when subsequent edits invalidate the undo snapshot. */
function dropActiveToastUndo(): void {
    for (const item of memoryState.toasts) {
        if (item.open !== false && typeof item.onUndo === 'function') {
            dispatch({ type: "DISMISS_TOAST", toastId: item.id })
        }
    }
}

function useToast() {
    const [state, setState] = React.useState<State>(memoryState)

    React.useEffect(() => {
        listeners.push(setState)
        return () => {
            const index = listeners.indexOf(setState)
            if (index > -1) {
                listeners.splice(index, 1)
            }
        }
    }, [])

    return {
        ...state,
        toast,
        dismiss: (toastId?: string) => dispatch({ type: "DISMISS_TOAST", toastId }),
    }
}

export { useToast, toast, resolveToastDurationMs, triggerActiveToastUndo, dropActiveToastUndo }
