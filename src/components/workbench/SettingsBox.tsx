import { useEffect, useId, useImperativeHandle, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { isImeProtectedKey } from '@/domain/shortcuts/normalize'
import { nextFocusIndex, type FocusDirection } from '@/domain/workbench/spatial-focus'
import { cn } from '@/lib/utils'

export interface SettingsBoxHandle {
    /** Moves focus into the box and turns on arrow navigation; pressed again inside, it leaves. */
    toggle(): void
    readonly entered: boolean
}

export interface SettingsBoxProps {
    readonly label: string
    readonly handleRef?: Ref<SettingsBoxHandle>
    /** Called on Escape with the element that had focus before entering. */
    readonly onLeave: (from: HTMLElement | null) => void
    readonly className?: string
    readonly children: ReactNode
}

const ARROWS: Readonly<Record<string, FocusDirection>> = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
}

const STOP_SELECTOR = 'button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled])'

/** Fields where arrow keys already mean something: caret, step or slider. */
function isField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
    return element.matches('textarea, input:not([type="checkbox"]):not([type="radio"])')
}

/**
 * A group of settings that one shortcut enters as a whole. While it is entered, arrows only move focus,
 * Enter or Space applies, and a field takes the arrows back after Enter or typing until Enter or Escape.
 * Tab and mouse use of the same controls stay as they are.
 */
export function SettingsBox({ label, handleRef, onLeave, className, children }: SettingsBoxProps) {
    const hintId = useId()
    const boxRef = useRef<HTMLDivElement | null>(null)
    const cameFromRef = useRef<HTMLElement | null>(null)
    const lastIndexRef = useRef(0)
    const lastStopRef = useRef<HTMLElement | null>(null)
    const [mode, setModeState] = useState<'off' | 'move' | 'edit'>('off')
    const modeRef = useRef(mode)
    const setMode = (next: typeof mode) => {
        modeRef.current = next
        setModeState(next)
    }

    const getStops = () => Array.from(boxRef.current?.querySelectorAll<HTMLElement>(STOP_SELECTOR) ?? [])
        .filter(element => element.getClientRects().length > 0)

    const focusStop = (stops: readonly HTMLElement[], index: number) => {
        const stop = stops[Math.max(0, Math.min(stops.length - 1, index))]
        if (!stop) return
        lastIndexRef.current = stops.indexOf(stop)
        lastStopRef.current = stop
        stop.focus({ preventScroll: true })
        stop.scrollIntoView({ block: 'nearest' })
        if (isField(stop) && stop.type !== 'range') stop.select()
    }

    const leave = () => {
        setMode('off')
        onLeave(cameFromRef.current)
        cameFromRef.current = null
    }

    const isEntered = () => modeRef.current !== 'off' && Boolean(boxRef.current?.contains(document.activeElement))

    useImperativeHandle(handleRef, () => ({
        get entered() {
            return isEntered()
        },
        toggle: () => {
            const active = document.activeElement
            if (isEntered()) {
                leave()
                return
            }
            cameFromRef.current = active instanceof HTMLElement && active !== document.body ? active : null
            const stops = getStops()
            setMode('move')
            focusStop(stops, Math.max(0, stops.findIndex(stop => stop === active)))
        },
    }))

    // An applied change can take the focused control away; the box then keeps the keyboard at the same place.
    useEffect(() => {
        if (mode === 'off' || document.activeElement !== document.body || lastStopRef.current?.isConnected) return
        focusStop(getStops(), lastIndexRef.current)
    })

    const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
        const left = event.target
        // Options of a select list blur here too, through React, just before focus returns to the box.
        if (modeRef.current === 'off' || !boxRef.current?.contains(left)) return
        requestAnimationFrame(() => {
            const box = boxRef.current
            const active = document.activeElement
            const listOpen = box?.querySelector('[role="combobox"][aria-expanded="true"]')
            const removed = active === document.body && !left.isConnected
            if (box && !listOpen && !removed && !box.contains(active)) setMode('off')
        })
    }

    // Tab and applied changes move focus without the arrows.
    const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
        const index = getStops().indexOf(event.target)
        if (modeRef.current === 'off' || index < 0) return
        if (modeRef.current === 'edit' && index !== lastIndexRef.current) setMode('move')
        lastIndexRef.current = index
        lastStopRef.current = event.target
    }

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement
        // An open select list lives in a portal; its keys bubble here through React but are not ours.
        if (modeRef.current === 'off' || !boxRef.current?.contains(target)) return
        if (isImeProtectedKey(event.nativeEvent)) {
            if (isField(target)) setMode('edit')
            return
        }
        if (event.nativeEvent.isComposing) return
        if (event.ctrlKey || event.altKey || event.metaKey || event.key === 'Tab') return
        const own = () => {
            event.preventDefault()
            event.stopPropagation()
        }

        if (modeRef.current === 'edit') {
            if (event.key !== 'Escape' && (event.key !== 'Enter' || target.tagName === 'TEXTAREA')) return
            own()
            setMode('move')
            // Blurring first lets a field that saves on blur take the new value.
            target.blur()
            focusStop(getStops(), lastIndexRef.current)
            return
        }

        const stops = getStops()
        const current = stops.indexOf(target)
        const direction = ARROWS[event.key]
        if (direction) {
            own()
            focusStop(stops, nextFocusIndex(stops.map(stop => stop.getBoundingClientRect()), current, direction))
        } else if (event.key === 'Home' || event.key === 'End') {
            own()
            focusStop(stops, event.key === 'Home' ? 0 : stops.length - 1)
        } else if (event.key === 'Escape') {
            own()
            leave()
        } else if (event.key === 'Enter' || event.key === ' ') {
            if (target.getAttribute('role') === 'combobox') return
            own()
            if (isField(target)) setMode('edit')
            else target.click()
        } else if (event.key === 'PageUp' || event.key === 'PageDown') {
            own()
        } else if (isField(target) && target.type !== 'range') {
            if (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete') setMode('edit')
        } else if (event.key.length === 1) {
            // Radix would otherwise pick an option by its first letter without opening the list.
            own()
        }
    }

    return (
        <div
            ref={boxRef}
            role="group"
            aria-label={label}
            aria-describedby={mode === 'off' ? undefined : hintId}
            data-settings-box={mode}
            className={cn('nb-settings-box', className)}
            onKeyDownCapture={handleKeyDown}
            onFocusCapture={handleFocus}
            onBlurCapture={handleBlur}
            onPointerDownCapture={() => { if (modeRef.current !== 'off') setMode('off') }}
        >
            {children}
            <span id={hintId} className="sr-only">방향키로 옮기고 Enter로 적용, Esc로 돌아가요</span>
        </div>
    )
}
