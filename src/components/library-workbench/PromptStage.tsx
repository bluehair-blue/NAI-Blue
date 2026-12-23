import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type CompositionEvent,
    type FocusEvent,
    type KeyboardEvent,
    type MouseEvent,
    type ReactNode,
} from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'
import { OverflowItem } from '@/components/workbench/OverflowRow'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { trapTabKey } from '@/lib/workbench/focus-trap'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { isPromptEditIntentKey, PROMPT_SCROLLER_SELECTOR } from '@/lib/workbench/prompt-stage'
import { getCaretCoordinates } from '@/utils/caret-coords'

/** Below this visible height (soft keyboard, phone on its side) the stage also covers the navigation. */
const TIGHT_VIEWPORT_PX = 480

const INTERACTIVE_SELECTOR = 'button, a, input, select, .nb-fp-chip, [data-fp-node]:not(textarea)'

export interface PromptStageProps {
    readonly label: string
    /** Changes with the item being edited; a different item always starts collapsed. */
    readonly resetKey: string
    /** Inside the edit sheet the prompt fills the sheet and scrolls there instead of expanding. */
    readonly embedded?: boolean
    readonly children: (toggle: ReactNode) => ReactNode
}

/**
 * Keeps a prompt box inside the space its panel has left and opens it as a large stage while editing.
 * Expanding only changes how the same DOM node is positioned: a remount would drop the caret, the undo
 * history and a running IME composition.
 */
export function PromptStage({ label, resetKey, embedded = false, children }: PromptStageProps) {
    const overlayId = useId()
    const stageRef = useRef<HTMLDivElement | null>(null)
    const lastFieldRef = useRef<HTMLTextAreaElement | null>(null)
    const revealCaretRef = useRef(false)
    const wasExpandedRef = useRef(false)
    const [expanded, setExpanded] = useState(false)
    const [shownKey, setShownKey] = useState(resetKey)

    if (shownKey !== resetKey) {
        setShownKey(resetKey)
        setExpanded(false)
    }

    const getScroller = useCallback(
        () => stageRef.current?.querySelector<HTMLElement>(PROMPT_SCROLLER_SELECTOR) ?? null,
        [],
    )

    const focusPrompt = useCallback(() => {
        const scroller = getScroller()
        if (!scroller) return
        const last = lastFieldRef.current
        const field = last && scroller.contains(last) ? last : scroller.querySelector('textarea')
        ;(field ?? scroller).focus({ preventScroll: true })
    }, [getScroller])

    const syncOverflow = useCallback(() => {
        const scroller = getScroller()
        if (!scroller) return
        const hidden = scroller.scrollHeight - scroller.clientHeight
        if (hidden > 1) scroller.dataset.overflow = 'true'
        else delete scroller.dataset.overflow
        scroller.dataset.atEnd = hidden - scroller.scrollTop <= 1 ? 'true' : 'false'
        // Written only when it moved: the content observer below also hears this style.
        const shift = `${scroller.scrollTop}px`
        if (scroller.style.getPropertyValue('--fade-shift') !== shift) scroller.style.setProperty('--fade-shift', shift)
    }, [getScroller])

    useEffect(() => {
        const scroller = getScroller()
        if (!scroller) return
        let frame: number | null = null
        // The textareas also refit a frame after a resize; this runs right behind them.
        const schedule = () => {
            if (frame !== null) cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
                frame = null
                if (revealCaretRef.current) {
                    revealCaretRef.current = false
                    scrollCaretIntoView(scroller)
                }
                syncOverflow()
            })
        }
        const resizeObserver = new ResizeObserver(schedule)
        resizeObserver.observe(scroller)
        const contentObserver = new MutationObserver(schedule)
        contentObserver.observe(scroller, { subtree: true, childList: true, attributeFilter: ['style'] })
        scroller.addEventListener('scroll', syncOverflow, { passive: true })
        return () => {
            if (frame !== null) cancelAnimationFrame(frame)
            resizeObserver.disconnect()
            contentObserver.disconnect()
            scroller.removeEventListener('scroll', syncOverflow)
        }
    }, [getScroller, syncOverflow])

    useLayoutEffect(() => {
        if (!expanded) return
        const stage = stageRef.current
        if (!stage) return
        const visual = window.visualViewport
        const place = () => {
            const top = visual?.offsetTop ?? 0
            const height = visual?.height ?? window.innerHeight
            stage.style.setProperty('--prompt-vv-top', `${top}px`)
            stage.style.setProperty('--prompt-vv-bottom', `${Math.max(0, window.innerHeight - top - height)}px`)
            stage.dataset.tight = height < TIGHT_VIEWPORT_PX ? 'true' : 'false'
        }
        const follow = () => {
            place()
            revealCaretRef.current = true
        }
        place()
        window.addEventListener('resize', follow)
        visual?.addEventListener('resize', follow)
        visual?.addEventListener('scroll', place)
        return () => {
            window.removeEventListener('resize', follow)
            visual?.removeEventListener('resize', follow)
            visual?.removeEventListener('scroll', place)
        }
    }, [expanded])

    useEffect(() => {
        if (!expanded) return
        const close = () => setExpanded(false)
        const releaseOverlay = workbenchFocusRegistry.pushOverlay({ id: overlayId, openerActionId: null, close })
        const releaseBack = mobileBackStack.push({ id: `prompt-stage-${overlayId}`, kind: 'overlay', onClose: close })
        return () => {
            releaseBack()
            releaseOverlay()
        }
    }, [expanded, overlayId])

    useLayoutEffect(() => {
        if (expanded === wasExpandedRef.current) return
        wasExpandedRef.current = expanded
        const scroller = getScroller()
        if (!scroller) return
        if (expanded) {
            if (!(document.activeElement instanceof HTMLTextAreaElement && scroller.contains(document.activeElement))) focusPrompt()
            revealCaretRef.current = true
            return
        }
        revealCaretRef.current = false
        if (!stageRef.current?.contains(document.activeElement)) focusPrompt()
        scroller.scrollTop = 0
    }, [expanded, getScroller, focusPrompt])

    const isPromptField = (target: EventTarget): target is HTMLTextAreaElement => (
        target instanceof HTMLTextAreaElement && Boolean(getScroller()?.contains(target))
    )

    const handleClick = (event: MouseEvent<HTMLDivElement>) => {
        if (embedded || expanded) return
        const scroller = getScroller()
        const target = event.target
        // Cards and menus opened from the box are portals: their clicks arrive here but are not inside it.
        if (!scroller || !(target instanceof Element) || !scroller.contains(target)) return
        if (scroller.dataset.mode === 'order' || target.closest(INTERACTIVE_SELECTOR)) return
        setExpanded(true)
    }

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (embedded || !event.currentTarget.contains(event.target as Node)) return
        if (!expanded) {
            if (!event.defaultPrevented && isPromptField(event.target) && isPromptEditIntentKey(event)) setExpanded(true)
            return
        }
        if (event.key === 'Tab' && event.shiftKey && event.target === event.currentTarget) {
            event.preventDefault()
            focusPrompt()
            return
        }
        trapTabKey(stageRef.current, event)
        if (event.key === 'Escape' && !event.defaultPrevented) {
            event.preventDefault()
            event.stopPropagation()
            // A held key that just closed a layer above must not close this one too.
            if (!event.repeat) setExpanded(false)
        }
    }

    const handleCompositionStart = (event: CompositionEvent<HTMLDivElement>) => {
        if (!embedded && !expanded && isPromptField(event.target)) setExpanded(true)
    }

    const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
        if (!isPromptField(event.target)) return
        lastFieldRef.current = event.target
        const scroller = getScroller()
        if (embedded || expanded || scroller?.contains(event.relatedTarget)) return
        // Focus makes the browser scroll towards the caret; a collapsed box shows its beginning.
        requestAnimationFrame(() => {
            if (scroller && !wasExpandedRef.current) scroller.scrollTop = 0
        })
    }

    const toggle = embedded ? null : (
        <OverflowItem key="expand" keep={4}>
            <button
                type="button"
                className="nb-act nb-prompt-toggle min-h-7 px-2.5 text-xs"
                title={expanded ? '접기' : '크게 편집'}
                aria-expanded={expanded}
                data-current={expanded ? 'true' : undefined}
                onClick={() => setExpanded(prev => !prev)}
            >
                {expanded
                    ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>{expanded ? '접기' : '크게 편집'}</span>
                {expanded && <kbd className="nb-kbd">Esc</kbd>}
            </button>
        </OverflowItem>
    )

    return (
        <div className="nb-prompt-slot">
            {expanded && (
                <div
                    className="nb-prompt-scrim"
                    aria-hidden="true"
                    // Focus stays in the prompt, and closing on the click itself leaves nothing for the controls underneath.
                    onMouseDown={event => event.preventDefault()}
                    onClick={(event) => {
                        event.stopPropagation()
                        // Leaving the field closes its suggestions; collapsing then puts focus back.
                        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
                        setExpanded(false)
                    }}
                />
            )}
            <div
                ref={stageRef}
                className="nb-prompt-stage"
                data-embedded={embedded ? 'true' : undefined}
                data-expanded={expanded ? 'true' : undefined}
                {...(expanded ? { role: 'dialog', 'aria-modal': true, 'aria-label': `${label} 크게 편집`, tabIndex: -1 } : {})}
                onClick={handleClick}
                onKeyDown={handleKeyDown}
                onCompositionStart={handleCompositionStart}
                onFocus={handleFocus}
            >
                {children(toggle)}
            </div>
        </div>
    )
}

function scrollCaretIntoView(scroller: HTMLElement): void {
    const field = document.activeElement
    if (!(field instanceof HTMLTextAreaElement) || !scroller.contains(field)) return
    const caret = getCaretCoordinates(field, field.selectionEnd)
    const top = field.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + caret.top
    const bottom = top + caret.height
    const margin = caret.height
    if (top - margin < scroller.scrollTop) scroller.scrollTop = top - margin
    else if (bottom + margin > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom + margin - scroller.clientHeight
}
