import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { placeAnchoredCard, type CardPlacement, type PlacementRect } from '@/domain/workbench/anchored-placement'

/** Keeps a floating card inside the visible viewport while its content, the window or the soft keyboard changes. */
export function useAnchoredCard(
    cardRef: RefObject<HTMLElement | null>,
    anchor: PlacementRect,
    align: 'start' | 'end' = 'start',
): CSSProperties {
    const [placement, setPlacement] = useState<CardPlacement | null>(null)
    const sideRef = useRef<CardPlacement['side'] | undefined>(undefined)
    const { top, bottom, left, right } = anchor

    useLayoutEffect(() => {
        const card = cardRef.current
        if (!card) return
        const place = () => {
            const visual = window.visualViewport
            const next = placeAnchoredCard({
                anchor: { top, bottom, left, right },
                card: { width: card.offsetWidth, height: card.offsetHeight },
                viewport: {
                    top: visual?.offsetTop ?? 0,
                    left: visual?.offsetLeft ?? 0,
                    width: visual?.width ?? window.innerWidth,
                    height: visual?.height ?? window.innerHeight,
                },
                align,
                side: sideRef.current,
            })
            sideRef.current = next.side
            setPlacement(prev => (
                prev && prev.top === next.top && prev.left === next.left && prev.maxHeight === next.maxHeight ? prev : next
            ))
        }
        place()
        const observer = new ResizeObserver(place)
        observer.observe(card)
        window.addEventListener('resize', place)
        window.visualViewport?.addEventListener('resize', place)
        window.visualViewport?.addEventListener('scroll', place)
        return () => {
            observer.disconnect()
            window.removeEventListener('resize', place)
            window.visualViewport?.removeEventListener('resize', place)
            window.visualViewport?.removeEventListener('scroll', place)
        }
    }, [cardRef, top, bottom, left, right, align])

    return placement === null
        ? { top: 0, left: 0, visibility: 'hidden' }
        : { top: placement.top, left: placement.left, maxHeight: placement.maxHeight }
}
