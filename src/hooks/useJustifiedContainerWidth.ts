import { useEffect, useState, type RefObject } from 'react'

function measureInnerWidth(el: HTMLElement): number {
    const style = window.getComputedStyle(el)
    const padLeft = Number.parseFloat(style.paddingLeft) || 0
    const padRight = Number.parseFloat(style.paddingRight) || 0
    return Math.max(0, Math.floor(el.clientWidth - padLeft - padRight))
}

/**
 * Measures the inner content width of a justified-row container using ResizeObserver
 * throttled to requestAnimationFrame so folder-rail / sheet toggles never jitter.
 */
export function useJustifiedContainerWidth(
    ref: RefObject<HTMLElement | null>,
    enabled: boolean,
): number {
    const [width, setWidth] = useState(0)

    useEffect(() => {
        if (!enabled) return
        const el = ref.current
        if (!el) return

        let rafId: number | null = null
        const commit = () => {
            rafId = null
            const next = measureInnerWidth(el)
            setWidth(prev => (Math.abs(prev - next) >= 2 ? next : prev))
        }

        const schedule = () => {
            if (rafId !== null) return
            rafId = window.requestAnimationFrame(commit)
        }

        commit()

        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', schedule)
            return () => {
                if (rafId !== null) window.cancelAnimationFrame(rafId)
                window.removeEventListener('resize', schedule)
            }
        }

        const observer = new ResizeObserver(schedule)
        observer.observe(el)
        return () => {
            if (rafId !== null) window.cancelAnimationFrame(rafId)
            observer.disconnect()
        }
    }, [ref, enabled])

    return width
}
