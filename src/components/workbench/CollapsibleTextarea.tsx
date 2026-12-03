import { useCallback, useEffect, useRef, useState, type TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

const IDLE_LINES = 4

export interface CollapsibleTextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange'> {
    readonly label?: string
    readonly value: string
    readonly onChange: (value: string) => void
    /** Set false to always show full height without collapsing (e.g. character prompt rows). */
    readonly collapsible?: boolean
    readonly fieldClassName?: string
}

/**
 * Auto-resizing textarea ported from draft 부품.js `fitText`:
 * - Unfocused: shrinks to content or max 4 lines with a `+N줄` badge.
 * - Focused: expands in place up to 70% of its scroll container without overlaying sibling fields.
 * - Blur: collapses back to 4 lines and compensates scrollTop if focus moved below it.
 */
export function CollapsibleTextarea({
    label,
    value,
    onChange,
    collapsible = true,
    fieldClassName,
    className,
    onFocus,
    onBlur,
    ...rest
}: CollapsibleTextareaProps) {
    const textareaRef = useRef<HTMLTextAreaElement | null>(null)
    const pointerRef = useRef(false)
    const [hiddenLines, setHiddenLines] = useState(0)
    const [focused, setFocused] = useState(false)

    const fitHeight = useCallback((isEditing: boolean) => {
        const el = textareaRef.current
        if (!el || el.offsetParent === null) return
        const style = window.getComputedStyle(el)
        const lineHeight = parseFloat(style.lineHeight) || 24
        const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
        const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
        const frame = border + padding

        const container = el.closest('[data-block], .nb-panel') as HTMLElement | null
        const room = Math.max(lineHeight * 6 + frame, ((container?.clientHeight ?? window.innerHeight) * 0.7))

        el.style.height = 'auto'
        const full = el.scrollHeight + border
        const collapsedCap = collapsible ? lineHeight * IDLE_LINES + frame : full
        const targetHeight = Math.min(full, isEditing ? room : collapsedCap)

        el.style.height = `${targetHeight}px`
        el.style.overflowY = isEditing && full > room ? 'auto' : 'hidden'
        if (!isEditing) el.scrollTop = 0

        const overflow = collapsible && !isEditing ? Math.round((full - targetHeight) / lineHeight) : 0
        setHiddenLines(overflow > 0 ? overflow : 0)
    }, [collapsible])

    useEffect(() => {
        fitHeight(focused)
    }, [value, focused, fitHeight])

    useEffect(() => {
        const el = textareaRef.current
        if (!el || typeof ResizeObserver === 'undefined') return
        let prevWidth = el.offsetWidth
        const observer = new ResizeObserver(() => {
            if (el.offsetWidth !== prevWidth) {
                prevWidth = el.offsetWidth
                fitHeight(document.activeElement === el)
            }
        })
        observer.observe(el)
        return () => observer.disconnect()
    }, [fitHeight])

    return (
        <div
            className={cn('nb-field', fieldClassName)}
            data-more={hiddenLines > 0 ? String(hiddenLines) : undefined}
        >
            {label && <span className="nb-field-label">{label}</span>}
            <textarea
                {...rest}
                ref={textareaRef}
                value={value}
                spellCheck={rest.spellCheck ?? false}
                className={cn('nb-field-textarea', className)}
                onMouseDown={() => {
                    pointerRef.current = true
                    setTimeout(() => { pointerRef.current = false }, 0)
                }}
                onChange={(event) => onChange(event.target.value)}
                onFocus={(event) => {
                    setFocused(true)
                    fitHeight(true)
                    if (!pointerRef.current) {
                        event.currentTarget.scrollIntoView({ block: 'nearest' })
                    }
                    onFocus?.(event)
                }}
                onBlur={(event) => {
                    const el = event.currentTarget
                    const beforeHeight = el.offsetHeight
                    setFocused(false)
                    fitHeight(false)
                    const nextTarget = event.relatedTarget as Node | null
                    const scroller = el.closest('[data-block="editor"], .nb-pg-side-scroll, .nb-pg-side, .nb-panel') as HTMLElement | null
                    if (
                        scroller
                        && nextTarget
                        && (el.compareDocumentPosition(nextTarget) & Node.DOCUMENT_POSITION_FOLLOWING)
                    ) {
                        scroller.scrollTop -= beforeHeight - el.offsetHeight
                    }
                    onBlur?.(event)
                }}
            />
        </div>
    )
}
