import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/utils'

export interface SplitHandleProps {
    readonly axis: 'vertical' | 'horizontal'
    readonly edge: 'left' | 'right' | 'top'
    readonly targetSelector: string
    readonly cssVar: string
    readonly onCommit: (sizePx: number | null) => void
    readonly ariaLabel?: string
    readonly className?: string
}

/**
 * Drag resize boundary handle ported from draft 경계선.js.
 * Updates `--{name}-set` live during pointer capture drag and commits the clamped
 * rendered size on pointerup; double-click resets to default (null).
 */
export function SplitHandle({
    axis,
    edge,
    targetSelector,
    cssVar,
    onCommit,
    ariaLabel = '영역 크기 조절',
    className,
}: SplitHandleProps) {
    const [dragging, setDragging] = useState(false)
    const movedRef = useRef(false)

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !event.isPrimary) return
        const target = document.querySelector<HTMLElement>(targetSelector)
        if (!target) return

        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
        movedRef.current = false

        const onMove = (moveEvent: PointerEvent) => {
            const box = target.getBoundingClientRect()
            const rawSize = edge === 'left'
                ? moveEvent.clientX - box.left
                : edge === 'right'
                    ? box.right - moveEvent.clientX
                    : moveEvent.clientY - box.top
            document.documentElement.style.setProperty(cssVar, `${Math.max(0, Math.round(rawSize))}px`)
            movedRef.current = true
        }

        const onEnd = (endEvent: PointerEvent) => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onEnd)
            window.removeEventListener('pointercancel', onEnd)
            setDragging(false)

            const renderedSize = edge === 'top' ? target.offsetHeight : target.offsetWidth
            if (movedRef.current && renderedSize > 0 && endEvent.type === 'pointerup') {
                onCommit(renderedSize)
            }
        }

        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onEnd)
        window.addEventListener('pointercancel', onEnd)
    }

    return (
        <div
            role="separator"
            aria-orientation={axis}
            aria-label={ariaLabel}
            data-axis={axis}
            data-dragging={dragging ? 'true' : undefined}
            className={cn('nb-split', className)}
            onPointerDown={handlePointerDown}
            onDoubleClick={() => {
                document.documentElement.style.removeProperty(cssVar)
                onCommit(null)
            }}
        />
    )
}
