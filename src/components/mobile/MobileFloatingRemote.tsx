/**
 * Toggleable one-hand floating thumb remote for mobile screens (Phase 13, Decision 31).
 *
 * Keeps the primary viewport clean and split by surface, shows a compact pill above
 * the bottom queue bar, and expands on tap into thumb-reachable block switches and
 * quick actions. Closes on re-tap, LIFO Escape, or Android Back (mobileBackStack),
 * moves focus into the panel on open, restores focus on explicit close without stealing
 * focus from overlays opened by quick actions, and pins a sticky scroll cue when overflowed.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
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
    defaultSide = 'right',
    testId = 'mobile-floating-remote',
}: MobileFloatingRemoteProps) {
    const reactId = useId()
    const layerId = `mobile-floating-remote-${reactId}`
    const [open, setOpen] = useState(false)
    const [side, setSide] = useState<'left' | 'right'>(() => loadSavedSide(defaultSide))
    const [hasMoreBelow, setHasMoreBelow] = useState(false)
    const triggerRef = useRef<HTMLButtonElement | null>(null)
    const panelRef = useRef<HTMLDivElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)

    const closeAndRestoreFocus = () => {
        setOpen(false)
        requestAnimationFrame(() => triggerRef.current?.focus())
    }

    useEffect(() => {
        if (!open) return
        requestAnimationFrame(() => panelRef.current?.focus())
        const unregisterBack = mobileBackStack.push({
            id: layerId,
            kind: 'remote',
            onClose: () => {
                setOpen(false)
                requestAnimationFrame(() => triggerRef.current?.focus())
            },
        })
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing) return
            // Respect LIFO order: only close via Escape if this remote is the top layer.
            if (event.key === 'Escape' && mobileBackStack.peekTopId() === layerId) {
                event.preventDefault()
                setOpen(false)
                requestAnimationFrame(() => triggerRef.current?.focus())
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => {
            unregisterBack()
            window.removeEventListener('keydown', handleKeyDown)
        }
    }, [open, layerId])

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
    }, [open, blocks.length, actions.length])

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

    if (blocks.length === 0 && actions.length === 0) return null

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

                    <div ref={bodyRef} className="nb-m-remote-body">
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
                </div>
            )}

            <button
                ref={triggerRef}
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
