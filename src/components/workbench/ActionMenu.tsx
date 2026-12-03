import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import type { ActionId } from '@/domain/shortcuts/types'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { cn } from '@/lib/utils'
import { ShortcutBadge } from './ShortcutBadge'

const VIEWPORT_EDGE = 8

function clampCoordinate(value: number, max: number): number {
    return Math.max(VIEWPORT_EDGE, Math.min(max - VIEWPORT_EDGE, value))
}

export type ActionMenuItem =
    | '-'
    | {
        readonly id: string
        readonly label: string
        readonly hint?: string
        readonly actionId?: ActionId
        readonly keys?: string
        readonly disabled?: boolean
    }

export interface ActionMenuProps {
    readonly open: boolean
    readonly items: readonly ActionMenuItem[]
    readonly anchor: { readonly x: number; readonly y: number } | DOMRect | null
    readonly search?: boolean
    readonly placeholder?: string
    readonly emptyText?: string
    readonly modal?: boolean
    readonly onPick: (item: Exclude<ActionMenuItem, '-'>, index: number) => void
    readonly onClose: () => void
}

/**
 * Shared context menu and searchable picker ported from draft 부품.js `NB.menu`.
 * Supports ↑/↓/Home/End/Enter/Esc keyboard selection and automatic viewport clamping.
 */
export function ActionMenu({
    open,
    items,
    anchor,
    search = false,
    placeholder = '찾기',
    emptyText = '찾는 것이 없어요',
    modal = true,
    onPick,
    onClose,
}: ActionMenuProps) {
    const overlayId = useId()
    const boxRef = useRef<HTMLDivElement | null>(null)
    const inputRef = useRef<HTMLInputElement | null>(null)
    const [query, setQuery] = useState('')
    const [cursor, setCursor] = useState(0)
    const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 })

    const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return items
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => {
                if (!needle) return true
                if (item === '-') return false
                return `${item.label} ${item.hint ?? ''}`.toLowerCase().includes(needle)
            })
    }, [items, query])

    const choosable = useMemo(
        () => filtered.filter((entry): entry is { item: Exclude<ActionMenuItem, '-'>; index: number } =>
            entry.item !== '-' && !entry.item.disabled,
        ),
        [filtered],
    )

    useEffect(() => {
        if (!open) return
        setQuery('')
        setCursor(0)
        if (!modal) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: onClose,
        })
        requestAnimationFrame(() => {
            if (search) inputRef.current?.focus()
            else boxRef.current?.focus()
        })
        return release
    }, [open, modal, search, onClose, overlayId])

    useEffect(() => {
        if (!open || modal) return
        const onMouseDown = (event: MouseEvent) => {
            if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
                onClose()
            }
        }
        document.addEventListener('mousedown', onMouseDown, true)
        return () => document.removeEventListener('mousedown', onMouseDown, true)
    }, [open, modal, onClose])

    useLayoutEffect(() => {
        if (!open || !anchor || !boxRef.current) return
        const box = boxRef.current
        const width = box.offsetWidth
        const height = box.offsetHeight
        let left: number
        let top: number
        if ('width' in anchor && (anchor.width > 0 || anchor.height > 0)) {
            left = anchor.left
            top = anchor.bottom + height + 4 > window.innerHeight - VIEWPORT_EDGE
                && anchor.top - height - 4 >= VIEWPORT_EDGE
                ? anchor.top - height - 4
                : anchor.bottom + 4
        } else {
            const point = anchor as { x: number; y: number }
            left = point.x + width > window.innerWidth - VIEWPORT_EDGE ? point.x - width : point.x
            top = point.y + height > window.innerHeight - VIEWPORT_EDGE ? point.y - height : point.y
        }
        setPos({
            left: clampCoordinate(left, window.innerWidth - width),
            top: clampCoordinate(top, window.innerHeight - height),
        })
    }, [open, anchor, filtered.length])

    if (!open || !anchor || typeof document === 'undefined') return null

    const safeCursor = Math.max(0, Math.min(cursor, Math.max(0, choosable.length - 1)))
    const activeEntry = choosable[safeCursor]

    const menuElement = (
        <div
            ref={boxRef}
            role="menu"
            data-state="open"
            tabIndex={-1}
            className="nb-pop"
            style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
            onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                const count = choosable.length
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    if (count > 0) {
                        setCursor((safeCursor + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
                    }
                } else if ((event.key === 'Home' || event.key === 'End') && modal && !search) {
                    event.preventDefault()
                    setCursor(event.key === 'Home' ? 0 : Math.max(0, count - 1))
                } else if (event.key === 'Enter' && activeEntry) {
                    event.preventDefault()
                    onClose()
                    onPick(activeEntry.item, activeEntry.index)
                } else if (event.key === 'Escape') {
                    event.preventDefault()
                    onClose()
                }
            }}
        >
            {search && (
                <input
                    ref={inputRef}
                    type="text"
                    spellCheck={false}
                    placeholder={placeholder}
                    value={query}
                    onChange={(event) => {
                        setQuery(event.target.value)
                        setCursor(0)
                    }}
                    className="nb-field-input h-10 text-sm"
                />
            )}
            <div className="flex min-h-0 flex-col overflow-y-auto">
                {filtered.length === 0 ? (
                    <p className="px-2.5 py-2 text-sm text-muted-foreground">{emptyText}</p>
                ) : (
                    filtered.map((entry, idx) => {
                        if (entry.item === '-') {
                            return <hr key={`sep-${idx}`} className="my-1 border-t border-input" />
                        }
                        const item = entry.item
                        const isCurrent = activeEntry?.index === entry.index
                        return (
                            <button
                                key={item.id}
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                data-current={isCurrent ? 'true' : undefined}
                                aria-disabled={item.disabled ? 'true' : undefined}
                                className="nb-pop-item"
                                onMouseDown={event => event.preventDefault()}
                                onMouseMove={() => {
                                    if (item.disabled) return
                                    const posIdx = choosable.findIndex(c => c.index === entry.index)
                                    if (posIdx >= 0 && posIdx !== safeCursor) setCursor(posIdx)
                                }}
                                onClick={() => {
                                    if (item.disabled) return
                                    onClose()
                                    onPick(item, entry.index)
                                }}
                            >
                                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                                {item.hint && (
                                    <small className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                                        {item.hint}
                                    </small>
                                )}
                                {item.actionId ? (
                                    <ShortcutBadge actionId={item.actionId} />
                                ) : item.keys ? (
                                    <kbd className="nb-kbd">{formatKeyChordDisplay(item.keys)}</kbd>
                                ) : null}
                            </button>
                        )
                    })
                )}
            </div>
        </div>
    )

    if (!modal) return createPortal(menuElement, document.body)

    return createPortal(
        <div
            className="fixed inset-0 z-40"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
            onContextMenu={(event) => {
                event.preventDefault()
                if (event.target === event.currentTarget) onClose()
            }}
        >
            {menuElement}
        </div>,
        document.body,
    )
}

export interface FloatCardProps {
    readonly open: boolean
    readonly anchor: DOMRect | null
    readonly children: ReactNode
    readonly className?: string
}

/** Floating anchored card (character cover thumbnail, 5x5 position grid) placed left or right of anchor. */
export function FloatCard({ open, anchor, children, className }: FloatCardProps) {
    const cardRef = useRef<HTMLDivElement | null>(null)
    const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 })

    useLayoutEffect(() => {
        if (!open || !anchor || !cardRef.current) return
        const width = cardRef.current.offsetWidth
        const height = cardRef.current.offsetHeight
        const preferredLeft = anchor.left - width - VIEWPORT_EDGE >= VIEWPORT_EDGE
            ? anchor.left - width - VIEWPORT_EDGE
            : anchor.right + VIEWPORT_EDGE
        const preferredTop = anchor.top + anchor.height / 2 - height / 2
        setPos({
            left: clampCoordinate(preferredLeft, window.innerWidth - width),
            top: clampCoordinate(preferredTop, window.innerHeight - height),
        })
    }, [open, anchor])

    if (!open || !anchor || typeof document === 'undefined') return null

    return createPortal(
        <div
            ref={cardRef}
            className={cn('nb-float-card', className)}
            style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
        >
            {children}
        </div>,
        document.body,
    )
}
