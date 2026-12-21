/**
 * Toggleable one-hand floating thumb remote for mobile screens (Phase 13, Decision 31).
 *
 * Keeps the primary viewport clean and split by surface, shows a compact pill above
 * the bottom queue bar, and expands on tap into thumb-reachable block switches and
 * quick actions. Closes on re-tap, LIFO Escape, or Android Back (mobileBackStack),
 * moves focus into the panel on open, restores focus on explicit close without stealing
 * focus from overlays opened by quick actions, and pins a sticky scroll cue when overflowed.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowLeftRight, ChevronDown, SlidersHorizontal, X } from 'lucide-react'
import '@/styles/mobile-workbench.css'
import { mobileBackStack } from '@/domain/mobile/back-stack'

export interface MobileRemoteAction {
    readonly id: string
    readonly label: string
    readonly icon?: ReactNode
    readonly active?: boolean
    readonly disabled?: boolean
    readonly onTrigger: () => void
}

export interface MobileFloatingRemoteProps {
    readonly title: string
    readonly blocks: readonly MobileRemoteAction[]
    readonly actions?: readonly MobileRemoteAction[]
    readonly extraSections?: ReactNode
    readonly variant?: 'fab' | 'sheet'
    readonly open?: boolean
    readonly onOpenChange?: (next: boolean) => void
    readonly triggerRef?: RefObject<HTMLButtonElement | null>
    readonly defaultSide?: 'left' | 'right'
    readonly testId?: string
}

const SIDE_STORAGE_KEY = 'nai-blue-mobile-remote-side-v1'

function loadSavedSide(fallback: 'left' | 'right'): 'left' | 'right' {
    if (typeof window === 'undefined') return fallback
    try {
        const saved = window.localStorage.getItem(SIDE_STORAGE_KEY)
        return saved === 'left' || saved === 'right' ? saved : fallback
    } catch {
        return fallback
    }
}

export function MobileFloatingRemote({
    title,
    blocks,
    actions = [],
    extraSections,
    variant = 'fab',
    open: controlledOpen,
    onOpenChange,
    triggerRef: externalTriggerRef,
    defaultSide = 'right',
    testId = 'mobile-floating-remote',
}: MobileFloatingRemoteProps) {
    const reactId = useId()
    const layerId = `mobile-floating-remote-${reactId}`
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
    const isControlled = controlledOpen !== undefined
    const open = isControlled ? controlledOpen : uncontrolledOpen
    const onOpenChangeRef = useRef(onOpenChange)
    onOpenChangeRef.current = onOpenChange

    const setOpen = useCallback((next: boolean) => {
        if (!isControlled) {
            setUncontrolledOpen(next)
        }
        onOpenChangeRef.current?.(next)
    }, [isControlled])

    const [side, setSide] = useState<'left' | 'right'>(() => loadSavedSide(defaultSide))
    const [hasMoreBelow, setHasMoreBelow] = useState(false)
    const internalTriggerRef = useRef<HTMLButtonElement | null>(null)
    const activeTriggerRef = externalTriggerRef ?? internalTriggerRef
    const panelRef = useRef<HTMLDivElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)

    const closeAndRestoreFocus = useCallback(() => {
        setOpen(false)
        requestAnimationFrame(() => activeTriggerRef.current?.focus())
    }, [setOpen, activeTriggerRef])

    useEffect(() => {
        if (!open) return
        requestAnimationFrame(() => panelRef.current?.focus())
        const unregisterBack = mobileBackStack.push({
            id: layerId,
            kind: 'remote',
            onClose: () => {
                setOpen(false)
                requestAnimationFrame(() => activeTriggerRef.current?.focus())
            },
        })
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing) return
            // Respect LIFO order: only close via Escape if this remote is the top layer.
            if (event.key === 'Escape' && mobileBackStack.peekTopId() === layerId) {
                event.preventDefault()
                setOpen(false)
                requestAnimationFrame(() => activeTriggerRef.current?.focus())
                return
            }
            // Trap Tab/Shift+Tab inside modal bottom sheet so focus never leaks behind the backdrop.
            if (variant === 'sheet' && event.key === 'Tab' && panelRef.current) {
                const focusables = Array.from(panelRef.current.querySelectorAll<HTMLElement>(
                    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
                )).filter(el => el.offsetParent !== null)
                if (focusables.length === 0) {
                    event.preventDefault()
                    panelRef.current.focus()
                    return
                }
                const first = focusables[0]
                const last = focusables[focusables.length - 1]
                const active = document.activeElement
                if (event.shiftKey) {
                    if (active === first || active === panelRef.current || !panelRef.current.contains(active)) {
                        event.preventDefault()
                        last.focus()
                    }
                } else if (active === last || !panelRef.current.contains(active)) {
                    event.preventDefault()
                    first.focus()
                }
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => {
            unregisterBack()
            window.removeEventListener('keydown', handleKeyDown)
        }
    }, [open, layerId, variant, setOpen, activeTriggerRef])

    useEffect(() => {
        if (!open) {
            setHasMoreBelow(false)
            return
        }
        const el = bodyRef.current
        if (!el) return
        const updateCue = () => {
            setHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 8)
        }
        updateCue()
        el.addEventListener('scroll', updateCue, { passive: true })
        return () => el.removeEventListener('scroll', updateCue)
    }, [open, blocks.length, actions.length, extraSections])

    const toggleSide = () => {
        setSide(curr => {
            const next = curr === 'right' ? 'left' : 'right'
            try {
                window.localStorage.setItem(SIDE_STORAGE_KEY, next)
            } catch {
                // Ignore storage write failure.
            }
            return next
        })
    }

    if (blocks.length === 0 && actions.length === 0 && !extraSections) return null

    const renderBody = () => (
        <>
            <div ref={bodyRef} className="nb-m-remote-body">
                {extraSections}

                {blocks.length > 0 && (
                    <div className="nb-m-remote-section">
                        <span className="nb-m-remote-label">화면 영역 전환</span>
                        <div className="nb-m-remote-grid">
                            {blocks.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className="nb-m-remote-btn"
                                    data-active={item.active ? 'true' : undefined}
                                    disabled={item.disabled}
                                    onClick={() => {
                                        // Close without stealing focus if the triggered block/overlay focuses itself.
                                        setOpen(false)
                                        item.onTrigger()
                                    }}
                                >
                                    {item.icon}
                                    <span className="truncate">{item.label}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {actions.length > 0 && (
                    <div className="nb-m-remote-section">
                        <span className="nb-m-remote-label">빠른 동작</span>
                        <div className="nb-m-remote-grid">
                            {actions.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className="nb-m-remote-btn"
                                    data-active={item.active ? 'true' : undefined}
                                    disabled={item.disabled}
                                    onClick={() => {
                                        setOpen(false)
                                        item.onTrigger()
                                    }}
                                >
                                    {item.icon}
                                    <span className="truncate">{item.label}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {hasMoreBelow && (
                <div className="nb-m-scroll-cue" aria-hidden="true">
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span>아래에 더 있어요</span>
                </div>
            )}
        </>
    )

    if (variant === 'sheet') {
        if (!open) return null
        return (
            <div className="nb-m-sheet-layer" data-testid={testId}>
                <div
                    className="nb-m-sheet-backdrop"
                    aria-hidden="true"
                    onClick={closeAndRestoreFocus}
                />
                <div
                    ref={panelRef}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label={`${title} 보기 및 리모컨`}
                    className="nb-m-sheet-panel"
                    data-testid={`${testId}-panel`}
                >
                    <div className="nb-m-sheet-handle" aria-hidden="true" />
                    <div className="nb-m-remote-head">
                        <span className="nb-m-remote-title">{title} · 보기 · 리모컨</span>
                        <button
                            type="button"
                            className="nb-m-remote-close-btn"
                            onClick={closeAndRestoreFocus}
                            aria-label="보기 및 리모컨 닫기"
                        >
                            <X className="h-4 w-4 shrink-0" aria-hidden="true" />
                        </button>
                    </div>
                    {renderBody()}
                </div>
            </div>
        )
    }

    return (
        <div className="nb-m-remote-wrap" data-side={side} data-testid={testId}>
            {open && (
                <div
                    ref={panelRef}
                    tabIndex={-1}
                    role="region"
                    aria-label={`${title} 한 손 리모컨`}
                    className="nb-m-remote-panel"
                    data-testid={`${testId}-panel`}
                >
                    <div className="nb-m-remote-head">
                        <span className="nb-m-remote-title">{title}</span>
                        <button
                            type="button"
                            className="nb-m-remote-side-btn"
                            onClick={toggleSide}
                            aria-label={side === 'right' ? '리모컨 왼쪽으로 옮기기' : '리모컨 오른쪽으로 옮기기'}
                        >
                            <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{side === 'right' ? '왼손' : '오른손'}</span>
                        </button>
                    </div>
                    {renderBody()}
                </div>
            )}

            <button
                ref={internalTriggerRef}
                type="button"
                className="nb-m-remote-fab"
                aria-expanded={open}
                aria-label={open ? '한 손 리모컨 닫기' : '한 손 리모컨 열기'}
                data-testid={`${testId}-trigger`}
                onClick={() => {
                    if (open) {
                        closeAndRestoreFocus()
                    } else {
                        setOpen(true)
                    }
                }}
            >
                {open ? (
                    <>
                        <X className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>닫기</span>
                    </>
                ) : (
                    <>
                        <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>리모컨</span>
                    </>
                )}
            </button>
        </div>
    )
}
