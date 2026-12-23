import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type KeyboardEvent,
    type MutableRefObject,
    type TextareaHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TagAutocompletePort, TagSuggestion } from '@/application/autocomplete/tag-autocomplete-port'
import {
    applyTagSuggestionAtCaret,
    extractTagFragmentAtCaret,
    mergeLocalAndRemoteSuggestions,
    type CaretTokenContext,
} from '@/domain/autocomplete/tag-index'
import { tokenizePromptSyntax } from '@/domain/workbench/prompt-syntax-highlight'
import { PROMPT_SCROLLER_SELECTOR } from '@/lib/workbench/prompt-stage'
import { isMobileRuntime } from '@/platform/runtime'
import { isSuggestTagsDegraded, subscribeSuggestTagsStatus } from '@/services/nai/client'
import { getCaretCoordinates } from '@/utils/caret-coords'

export interface PromptSyntaxTextareaProps
    extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> {
    readonly value: string
    readonly onValueChange: (nextValue: string) => void
    readonly modelId?: string
    readonly autocompletePort?: TagAutocompletePort | null
    readonly autoResize?: boolean
    readonly minHeightPx?: number
    readonly textareaRef?: MutableRefObject<HTMLTextAreaElement | null>
    readonly wrapperClassName?: string
    readonly onCompositionStateChange?: (composing: boolean, el: HTMLTextAreaElement | null) => void
}

const MAX_LOCAL_SUGGESTIONS = 12
const REMOTE_DEBOUNCE_MS = 180

function formatTagCount(count: number): string {
    if (!Number.isFinite(count) || count <= 0) return ''
    if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
    if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`
    return String(count)
}

/**
 * Native `<textarea>` with a lossless JSX text-node backdrop mirror for NovelAI
 * weight/comment/randomizer syntax highlighting plus off-thread local + optional
 * remote `suggest-tags` autocomplete.
 *
 * Preserves native Korean/Japanese IME composition, Undo/Redo, selection, and
 * ref access. Highlight spans strictly alter color/background only (never font
 * weight or horizontal padding) so caret alignment remains pixel-accurate.
 */
export function PromptSyntaxTextarea({
    value,
    onValueChange,
    modelId = 'nai-diffusion-5-full',
    autocompletePort = null,
    autoResize = true,
    minHeightPx = 48,
    textareaRef,
    wrapperClassName = '',
    className = '',
    onCompositionStateChange,
    onKeyDown,
    onFocus,
    onBlur,
    onScroll,
    ...rest
}: PromptSyntaxTextareaProps) {
    const { t } = useTranslation()
    const innerRef = useRef<HTMLTextAreaElement | null>(null)
    const mirrorRef = useRef<HTMLDivElement | null>(null)
    const popupRef = useRef<HTMLDivElement | null>(null)

    const [suggestions, setSuggestions] = useState<readonly TagSuggestion[]>([])
    const [selectedIndex, setSelectedIndex] = useState(0)
    const [popupOpen, setPopupOpen] = useState(false)
    const [popupPos, setPopupPos] = useState<{
        readonly top?: number
        readonly bottom?: number
        readonly left: number
        readonly maxHeight?: number
    }>({ top: 0, left: 0 })
    const [remoteEnabledUi, setRemoteEnabledUi] = useState<boolean>(() => autocompletePort?.isRemoteEnabled?.() ?? true)
    const remoteDegraded = useSyncExternalStore(
        subscribeSuggestTagsStatus,
        isSuggestTagsDegraded,
        isSuggestTagsDegraded,
    )

    const activeCtxRef = useRef<CaretTokenContext | null>(null)
    const requestSeqRef = useRef(0)
    const dismissedRef = useRef(false)
    const composingRef = useRef(false)
    const remoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const remoteAbortRef = useRef<AbortController | null>(null)
    const localResultRef = useRef<readonly TagSuggestion[]>([])

    const assignRef = useCallback((el: HTMLTextAreaElement | null) => {
        innerRef.current = el
        if (textareaRef) textareaRef.current = el
    }, [textareaRef])

    const spans = useMemo(
        () => tokenizePromptSyntax(value, { preserveMarkdownHeadings: modelId.startsWith('nai-diffusion-5-') }),
        [value, modelId],
    )

    const syncHeightAndScroll = useCallback(() => {
        const ta = innerRef.current
        if (!ta) return
        if (autoResize) {
            const box = ta.closest<HTMLElement>(PROMPT_SCROLLER_SELECTOR)
            const scrollTop = box?.scrollTop ?? 0
            ta.style.height = 'auto'
            // scrollHeight is rounded, so fractional line heights can need one more pixel.
            ta.style.height = `${Math.max(minHeightPx, ta.scrollHeight + 1)}px`
            if (box) box.scrollTop = scrollTop
        }
        if (mirrorRef.current) {
            mirrorRef.current.scrollTop = ta.scrollTop
            mirrorRef.current.scrollLeft = ta.scrollLeft
        }
    }, [autoResize, minHeightPx])

    useLayoutEffect(() => {
        syncHeightAndScroll()
    }, [value, syncHeightAndScroll])

    // A new width wraps the text differently, so the height measured before no longer holds.
    useEffect(() => {
        const ta = innerRef.current
        if (!ta) return
        let width = ta.getBoundingClientRect().width
        let frame: number | null = null
        const observer = new ResizeObserver(() => {
            const next = ta.getBoundingClientRect().width
            if (next === width) return
            width = next
            // Resizing the observed field right here would raise a ResizeObserver loop error.
            if (frame !== null) cancelAnimationFrame(frame)
            frame = requestAnimationFrame(syncHeightAndScroll)
        })
        observer.observe(ta)
        return () => {
            if (frame !== null) cancelAnimationFrame(frame)
            observer.disconnect()
        }
    }, [syncHeightAndScroll])

    const cancelPendingRemote = useCallback(() => {
        if (remoteTimerRef.current !== null) {
            clearTimeout(remoteTimerRef.current)
            remoteTimerRef.current = null
        }
        if (remoteAbortRef.current) {
            remoteAbortRef.current.abort()
            remoteAbortRef.current = null
        }
    }, [])

    const closePopup = useCallback((markDismissed = false) => {
        // Invalidate any in-flight local/remote search so stale responses can never reopen the popup.
        requestSeqRef.current += 1
        cancelPendingRemote()
        if (markDismissed) dismissedRef.current = true
        setPopupOpen(false)
        setSuggestions([])
        activeCtxRef.current = null
    }, [cancelPendingRemote])

    useEffect(() => {
        return () => cancelPendingRemote()
    }, [cancelPendingRemote])

    // Scroll highlighted item into view inside autocomplete popup.
    useEffect(() => {
        if (!popupOpen || !popupRef.current) return
        const active = popupRef.current.querySelector<HTMLElement>(`[data-ac-idx="${selectedIndex}"]`)
        active?.scrollIntoView({ block: 'nearest' })
    }, [popupOpen, selectedIndex])

    const positionPopupAtCaret = useCallback((el: HTMLTextAreaElement, caretPos: number) => {
        const rect = el.getBoundingClientRect()
        const caret = getCaretCoordinates(el, caretPos)
        const vv = window.visualViewport
        const vpTop = vv ? vv.offsetTop : 0
        const vpLeft = vv ? vv.offsetLeft : 0
        const vpWidth = vv ? vv.width : window.innerWidth
        const vpHeight = vv ? vv.height : window.innerHeight
        const caretLineTop = rect.top + caret.top - el.scrollTop
        const caretLineBottom = caretLineTop + Math.max(22, caret.height + 4)
        const rawLeft = rect.left + caret.left - el.scrollLeft
        const popupW = Math.min(290, Math.max(200, vpWidth - 24))
        // Keep popup inside the live visual viewport (above soft keyboard on mobile, above queue bar on desktop).
        const topSafeEdge = vpTop + 12
        const bottomSafeEdge = vpTop + vpHeight - (isMobileRuntime ? 12 : 68)
        const spaceBelow = bottomSafeEdge - caretLineBottom
        const spaceAbove = caretLineTop - topSafeEdge
        const minLeft = vpLeft + 12
        const maxLeft = Math.max(minLeft, vpLeft + vpWidth - popupW - 12)
        const clampedLeft = Math.min(Math.max(minLeft, rawLeft), maxLeft)

        if (spaceBelow >= 136 || spaceBelow >= spaceAbove) {
            const top = Math.min(Math.max(topSafeEdge, caretLineBottom), Math.max(topSafeEdge, bottomSafeEdge - 96))
            setPopupPos({
                top,
                left: clampedLeft,
                maxHeight: Math.max(96, Math.min(240, bottomSafeEdge - top)),
            })
        } else {
            const desiredBottom = Math.max(12, window.innerHeight - caretLineTop + 6)
            setPopupPos({
                bottom: desiredBottom,
                left: clampedLeft,
                maxHeight: Math.max(96, Math.min(220, spaceAbove - 6)),
            })
        }
    }, [])

    // Reposition or dismiss popup when an external container or visualViewport scrolls/resizes.
    useEffect(() => {
        if (!popupOpen) return
        let rafId: number | null = null
        const repositionOrDismiss = () => {
            const el = innerRef.current
            if (!el) {
                closePopup(false)
                return
            }
            const rect = el.getBoundingClientRect()
            const vv = window.visualViewport
            const vpTop = vv ? vv.offsetTop : 0
            const vpBottom = vpTop + (vv ? vv.height : window.innerHeight)
            if (rect.bottom < vpTop + 8 || rect.top > vpBottom - 8) {
                closePopup(false)
                return
            }
            const caretPos = el.selectionEnd ?? el.value.length
            const box = el.closest<HTMLElement>(PROMPT_SCROLLER_SELECTOR)?.getBoundingClientRect()
            if (box) {
                const caret = getCaretCoordinates(el, caretPos)
                const caretTop = rect.top + caret.top
                if (caretTop + caret.height < box.top || caretTop > box.bottom) {
                    closePopup(false)
                    return
                }
            }
            positionPopupAtCaret(el, caretPos)
        }
        const handleExternalScroll = (event: Event) => {
            const target = event.target as Node | null
            if (
                target
                && (
                    popupRef.current?.contains(target)
                    || innerRef.current === target
                    || mirrorRef.current === target
                )
            ) {
                return
            }
            // Typing scrolls the prompt's own box, and that must not take the suggestions away.
            const ownScroller = innerRef.current?.closest(PROMPT_SCROLLER_SELECTOR) ?? null
            if (isMobileRuntime && (ownScroller === null || ownScroller !== target)) {
                closePopup(false)
                return
            }
            if (rafId !== null) cancelAnimationFrame(rafId)
            rafId = requestAnimationFrame(repositionOrDismiss)
        }
        const handleViewportChange = () => {
            if (rafId !== null) cancelAnimationFrame(rafId)
            rafId = requestAnimationFrame(repositionOrDismiss)
        }
        const observer = new ResizeObserver(handleViewportChange)
        if (innerRef.current) observer.observe(innerRef.current)
        window.addEventListener('scroll', handleExternalScroll, true)
        window.addEventListener('resize', handleViewportChange)
        window.visualViewport?.addEventListener('resize', handleViewportChange)
        window.visualViewport?.addEventListener('scroll', handleViewportChange)
        return () => {
            if (rafId !== null) cancelAnimationFrame(rafId)
            observer.disconnect()
            window.removeEventListener('scroll', handleExternalScroll, true)
            window.removeEventListener('resize', handleViewportChange)
            window.visualViewport?.removeEventListener('resize', handleViewportChange)
            window.visualViewport?.removeEventListener('scroll', handleViewportChange)
        }
    }, [popupOpen, closePopup, positionPopupAtCaret])

    const triggerAutocomplete = useCallback((nextText: string, el: HTMLTextAreaElement) => {
        if (!autocompletePort || composingRef.current) {
            closePopup(false)
            return
        }
        const caretPos = el.selectionEnd ?? nextText.length
        const ctx = extractTagFragmentAtCaret(nextText, caretPos)
        if (!ctx || ctx.isWildcard || ctx.query.length < 2) {
            closePopup(false)
            return
        }

        dismissedRef.current = false
        activeCtxRef.current = ctx
        cancelPendingRemote()
        const seq = ++requestSeqRef.current
        const query = ctx.query

        void autocompletePort.searchLocal(query, MAX_LOCAL_SUGGESTIONS).then((localItems) => {
            if (seq !== requestSeqRef.current || dismissedRef.current || innerRef.current !== el) return
            localResultRef.current = localItems
            if (localItems.length > 0) {
                setSuggestions(localItems)
                setSelectedIndex(0)
                positionPopupAtCaret(el, caretPos)
                setPopupOpen(true)
            } else {
                setSuggestions([])
                setPopupOpen(false)
            }

            // Schedule remote suggest-tags AFTER local results, strictly appended below.
            if (!autocompletePort.searchRemote || !autocompletePort.isRemoteEnabled?.()) {
                return
            }
            remoteTimerRef.current = setTimeout(() => {
                if (seq !== requestSeqRef.current || dismissedRef.current || innerRef.current !== el) return
                const controller = new AbortController()
                remoteAbortRef.current = controller
                void autocompletePort.searchRemote?.(query, {
                    model: modelId,
                    signal: controller.signal,
                }).then((remoteItems) => {
                    if (
                        controller.signal.aborted
                        || seq !== requestSeqRef.current
                        || dismissedRef.current
                        || innerRef.current !== el
                    ) {
                        return
                    }
                    if (remoteItems.length === 0) return
                    // Append strictly below local items; keep selectedIndex untouched!
                    const merged = mergeLocalAndRemoteSuggestions(localResultRef.current, remoteItems)
                    if (merged.length > 0) {
                        setSuggestions(merged)
                        if (localResultRef.current.length === 0) {
                            setSelectedIndex(0)
                            positionPopupAtCaret(el, caretPos)
                        }
                        setPopupOpen(true)
                    }
                }).catch(() => undefined)
            }, REMOTE_DEBOUNCE_MS)
        }).catch(() => undefined)
    }, [autocompletePort, cancelPendingRemote, closePopup, modelId, positionPopupAtCaret])

    const commitSuggestion = useCallback((item: TagSuggestion) => {
        const el = innerRef.current
        const ctx = activeCtxRef.current
        if (!el || !ctx) return
        const { nextText, nextCaret } = applyTagSuggestionAtCaret(value, ctx, item.value, true)
        closePopup(true)
        onValueChange(nextText)
        requestAnimationFrame(() => {
            el.focus()
            el.setSelectionRange(nextCaret, nextCaret)
            syncHeightAndScroll()
        })
    }, [closePopup, onValueChange, syncHeightAndScroll, value])

    const handleKeyDownInternal = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
            onKeyDown?.(event)
            return
        }

        // Flush/close popup before Ctrl+Enter reaches global generation.
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Enter') {
            if (popupOpen) closePopup(true)
            onKeyDown?.(event)
            return
        }

        if (popupOpen && suggestions.length > 0) {
            // Only the plain keys move through the list; with a modifier they still extend or move the caret.
            const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
            if (plain && event.key === 'ArrowDown') {
                event.preventDefault()
                event.stopPropagation()
                setSelectedIndex(prev => (prev + 1) % suggestions.length)
                return
            }
            if (plain && event.key === 'ArrowUp') {
                event.preventDefault()
                event.stopPropagation()
                setSelectedIndex(prev => (prev - 1 + suggestions.length) % suggestions.length)
                return
            }
            if (
                (event.key === 'Enter' || event.key === 'Tab')
                && !event.ctrlKey
                && !event.metaKey
                && !event.altKey
                && !event.shiftKey
            ) {
                event.preventDefault()
                event.stopPropagation()
                const picked = suggestions[selectedIndex] ?? suggestions[0]
                if (picked) commitSuggestion(picked)
                return
            }
            if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closePopup(true)
                return
            }
        }

        onKeyDown?.(event)
    }

    const toggleRemoteInline = () => {
        if (!autocompletePort?.setRemoteEnabled) return
        const next = !remoteEnabledUi
        autocompletePort.setRemoteEnabled(next)
        setRemoteEnabledUi(next)
        if (!next) {
            cancelPendingRemote()
            setSuggestions(prev => prev.filter(item => item.source !== 'remote'))
        }
    }

    return (
        <div className={`nb-syntax-wrap ${wrapperClassName}`}>
            <div
                ref={mirrorRef}
                aria-hidden="true"
                className={`nb-syntax-mirror ${className}`}
            >
                {spans.map((span, idx) => (
                    span.kind === 'plain' ? (
                        <span key={idx}>{span.text}</span>
                    ) : (
                        <span key={idx} className={`nb-syn-${span.kind}`}>{span.text}</span>
                    )
                ))}
                {value.endsWith('\n') ? '\u200B' : ''}
            </div>

            <textarea
                {...rest}
                ref={assignRef}
                value={value}
                spellCheck={false}
                className={`nb-syntax-input ${className}`}
                onFocus={(event) => {
                    autocompletePort?.preload?.()
                    setRemoteEnabledUi(autocompletePort?.isRemoteEnabled?.() ?? true)
                    onFocus?.(event)
                }}
                onBlur={(event) => {
                    const related = event.relatedTarget as Node | null
                    if (!related || !popupRef.current?.contains(related)) {
                        closePopup(true)
                    }
                    onBlur?.(event)
                }}
                onCompositionStart={(event) => {
                    composingRef.current = true
                    closePopup(false)
                    onCompositionStateChange?.(true, event.currentTarget)
                }}
                onCompositionEnd={(event) => {
                    composingRef.current = false
                    onCompositionStateChange?.(false, event.currentTarget)
                    onValueChange(event.currentTarget.value)
                    triggerAutocomplete(event.currentTarget.value, event.currentTarget)
                }}
                onChange={(event) => {
                    const nextVal = event.target.value
                    onValueChange(nextVal)
                    syncHeightAndScroll()
                    triggerAutocomplete(nextVal, event.currentTarget)
                }}
                onScroll={(event) => {
                    if (mirrorRef.current) {
                        mirrorRef.current.scrollTop = event.currentTarget.scrollTop
                        mirrorRef.current.scrollLeft = event.currentTarget.scrollLeft
                    }
                    onScroll?.(event)
                }}
                onKeyDown={handleKeyDownInternal}
            />

            {popupOpen && suggestions.length > 0 && typeof document !== 'undefined' && createPortal(
                <div
                    ref={popupRef}
                    role="listbox"
                    aria-label="태그 자동완성 후보"
                    className="nb-ac-popup"
                    style={{
                        ...(popupPos.top !== undefined ? { top: popupPos.top } : {}),
                        ...(popupPos.bottom !== undefined ? { bottom: popupPos.bottom } : {}),
                        left: popupPos.left,
                        ...(popupPos.maxHeight !== undefined ? { maxHeight: popupPos.maxHeight } : {}),
                    }}
                    onMouseDown={e => e.preventDefault()}
                >
                    <div className="nb-ac-list">
                        {suggestions.map((item, idx) => (
                            <button
                                key={`${item.source}:${item.value}:${idx}`}
                                type="button"
                                role="option"
                                aria-selected={idx === selectedIndex}
                                data-ac-idx={idx}
                                data-source={item.source}
                                data-current={idx === selectedIndex ? 'true' : undefined}
                                className="nb-ac-item"
                                onMouseEnter={() => setSelectedIndex(idx)}
                                onClick={() => commitSuggestion(item)}
                            >
                                <span className="truncate font-medium">{item.label}</span>
                                <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                                    {item.source === 'remote' && (
                                        <span className="nb-ac-remote-badge">NAI</span>
                                    )}
                                    {item.count > 0 && (
                                        <span className="tabular-nums">{formatTagCount(item.count)}</span>
                                    )}
                                </span>
                            </button>
                        ))}
                    </div>
                    {remoteEnabledUi && remoteDegraded && (
                        <div className="nb-ac-degraded" data-testid="suggest-tags-degraded-notice">
                            {t('errorGuidance.suggestTagsInlineNotice', '원격 태그 자동완성에 연결할 수 없어 내장 목록으로 보여드려요.')}
                        </div>
                    )}
                    {autocompletePort?.setRemoteEnabled && (
                        <div className="nb-ac-foot">
                            <span className="truncate text-[11px] text-muted-foreground">
                                ↑↓ · Enter/Tab · Esc
                            </span>
                            <button
                                type="button"
                                className="nb-ac-remote-toggle"
                                aria-pressed={remoteEnabledUi}
                                onClick={toggleRemoteInline}
                            >
                                {remoteEnabledUi ? '원격 추천 켜짐' : '원격 추천 꺼짐'}
                            </button>
                        </div>
                    )}
                </div>,
                document.body,
            )}
        </div>
    )
}
