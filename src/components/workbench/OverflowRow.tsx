import {
    Children,
    Fragment,
    isValidElement,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type ReactNode,
    type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import type { PlacementRect } from '@/domain/workbench/anchored-placement'
import { fitOverflowRow, type OverflowFit } from '@/domain/workbench/overflow-fit'
import { trapTabKey } from '@/lib/workbench/focus-trap'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useAnchoredCard } from '@/lib/workbench/use-anchored-card'
import { cn } from '@/lib/utils'

export interface OverflowItemProps {
    /** Higher values stay in the row longer (default 0); `menu` always lives in the menu. */
    readonly keep?: number | 'menu'
    /** Names a control in the menu that relies on its place in the row to be understood. */
    readonly menuLabel?: string
    /** For a button pressed several times in a row: the menu stays open. */
    readonly keepOpen?: boolean
    readonly className?: string
    readonly children: ReactNode
}

/** Marks a child of OverflowRow that needs a priority or a menu label. */
export function OverflowItem({ children }: OverflowItemProps) {
    return <>{children}</>
}

/** Text that explains the bar: shown next to the title while there is room, otherwise first in the menu. */
export function overflowNote(text: ReactNode) {
    return <OverflowItem key="note" keep={-1} className="nb-overflow-lead"><span>{text}</span></OverflowItem>
}

export interface OverflowRowHandle {
    /** Focuses the first field of an item, opening the menu when the item lives there. */
    focusItem(key: string): void
}

interface RowItem extends OverflowItemProps {
    readonly key: string
}

function collectItems(children: ReactNode, prefix = ''): RowItem[] {
    const items: RowItem[] = []
    Children.forEach(children, (child, index) => {
        if (!isValidElement<{ readonly children?: ReactNode }>(child)) return
        // A given key stays as written, so focusItem finds an item that sits inside a fragment.
        const key = child.key ?? `${prefix}#${index}`
        if (child.type === Fragment) {
            items.push(...collectItems(child.props.children, `${key}/`))
        } else if (child.type === OverflowItem) {
            items.push({ ...(child.props as OverflowItemProps), key })
        } else {
            items.push({ key, children: child })
        }
    })
    return items
}

/** The words an item shows. When they change, the width measured earlier no longer holds. */
function textOf(node: ReactNode): string {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    let text = ''
    Children.forEach(node, child => {
        if (typeof child === 'string' || typeof child === 'number') text += child
        else if (isValidElement<{ readonly children?: ReactNode }>(child)) text += textOf(child.props.children)
    })
    return text
}

export interface OverflowRowProps {
    readonly label: string
    readonly align?: 'start' | 'end'
    readonly className?: string
    readonly handleRef?: RefObject<OverflowRowHandle | null>
    readonly children: ReactNode
}

/**
 * One-row action bar. When space runs out, shortcut badges go first, then the least important
 * controls move into a menu, so a bar never wraps to a second row and never hides an action for good.
 */
export function OverflowRow({ label, align = 'end', className, handleRef, children }: OverflowRowProps) {
    const items = collectItems(children)
    const rowRef = useRef<HTMLDivElement | null>(null)
    const moreRef = useRef<HTMLButtonElement | null>(null)
    const moreWidthRef = useRef(44)
    const widthsRef = useRef(new Map<string, { full?: number; compact?: number }>())
    const textsRef = useRef(new Map<string, string>())
    const windowWidthRef = useRef(0)
    const refocusMoreRef = useRef(false)
    const [fit, setFit] = useState<OverflowFit>({ compact: false, hidden: [] })
    const [menuAnchor, setMenuAnchor] = useState<PlacementRect | null>(null)
    const [focusKey, setFocusKey] = useState<string | null>(null)
    const [, remeasure] = useState(0)

    const hidden = new Set([...fit.hidden, ...items.filter(item => item.keep === 'menu').map(item => item.key)])
    const menuItems = items.filter(item => hidden.has(item.key))

    // Runs after every render because any control may have changed its label or width.
    useLayoutEffect(() => {
        const row = rowRef.current
        // Moving a control between row and menu remounts it and drops its focus. An open menu therefore keeps
        // its controls until it closes, and a field in use stays in the row.
        if (!row || row.clientWidth === 0 || menuAnchor) return
        const field = document.activeElement?.closest('input, select') ?? null
        const pinnedKey = row.contains(field) ? field?.closest<HTMLElement>('[data-overflow-key]')?.dataset.overflowKey : undefined
        if (moreRef.current) moreWidthRef.current = moreRef.current.offsetWidth
        // Controls in the menu cannot be measured, so drop widths that a breakpoint or new words made stale.
        if (windowWidthRef.current !== window.innerWidth) {
            windowWidthRef.current = window.innerWidth
            widthsRef.current.clear()
        }
        for (const item of items) {
            const text = textOf(item.children)
            if (textsRef.current.get(item.key) !== text) widthsRef.current.delete(item.key)
            textsRef.current.set(item.key, text)
        }
        for (const element of row.querySelectorAll<HTMLElement>(':scope > [data-overflow-key]')) {
            const key = element.dataset.overflowKey as string
            const width = Math.ceil(element.getBoundingClientRect().width)
            const known = widthsRef.current.get(key) ?? {}
            widthsRef.current.set(key, fit.compact ? { ...known, compact: width } : { ...known, full: width })
        }
        const next = fitOverflowRow({
            items: items.map(item => ({
                key: item.key,
                keep: item.key === pinnedKey ? Number.POSITIVE_INFINITY : typeof item.keep === 'number' ? item.keep : 0,
                menuOnly: item.keep === 'menu',
                ...widthsRef.current.get(item.key),
            })),
            room: row.clientWidth,
            gap: Number.parseFloat(getComputedStyle(row).columnGap) || 0,
            moreWidth: moreWidthRef.current,
        })
        // Measuring again takes the menu button away for a moment; it gets its focus back once the row settles.
        if (document.activeElement === moreRef.current) refocusMoreRef.current = moreRef.current !== null
        if (next.compact !== fit.compact || next.hidden.join('\n') !== fit.hidden.join('\n')) {
            setFit(next)
        } else if (refocusMoreRef.current) {
            refocusMoreRef.current = false
            if (document.activeElement === document.body) moreRef.current?.focus()
        }
    })

    useEffect(() => {
        const row = rowRef.current
        if (!row) return
        const observer = new ResizeObserver(() => remeasure(value => value + 1))
        observer.observe(row)
        void document.fonts?.ready.then(() => remeasure(value => value + 1))
        return () => observer.disconnect()
    }, [])

    const openMenu = (key: string | null = null) => {
        const anchor = moreRef.current?.getBoundingClientRect()
        if (!anchor) return
        setMenuAnchor(anchor)
        setFocusKey(key)
    }
    const closeMenu = () => {
        setMenuAnchor(null)
        setFocusKey(null)
    }

    const menuOpen = menuAnchor !== null
    useEffect(() => {
        if (!menuOpen) return
        const follow = () => setMenuAnchor(prev => moreRef.current?.getBoundingClientRect() ?? prev)
        window.addEventListener('resize', follow)
        return () => window.removeEventListener('resize', follow)
    }, [menuOpen])

    useEffect(() => {
        if (menuAnchor !== null && menuItems.length === 0) closeMenu()
    }, [menuAnchor, menuItems.length])

    useEffect(() => {
        if (!handleRef) return
        handleRef.current = {
            focusItem: key => {
                const field = rowRef.current?.querySelector<HTMLInputElement>(`:scope > [data-overflow-key="${key}"] input`)
                if (field) {
                    field.focus()
                    field.select()
                } else {
                    openMenu(key)
                }
            },
        }
        return () => { handleRef.current = null }
    }, [handleRef])

    return (
        <div
            ref={rowRef}
            className={cn('nb-overflow-row', className)}
            data-align={align}
            data-compact={fit.compact ? 'true' : undefined}
        >
            {items.filter(item => !hidden.has(item.key)).map(item => (
                <div key={item.key} data-overflow-key={item.key} className={cn('nb-overflow-item', item.className)}>
                    {item.children}
                </div>
            ))}
            {menuItems.length > 0 && (
                <button
                    ref={moreRef}
                    type="button"
                    className="nb-act nb-overflow-more"
                    data-icon-only="true"
                    data-current={menuAnchor ? 'true' : undefined}
                    aria-haspopup="dialog"
                    aria-expanded={menuAnchor !== null}
                    aria-label={`${label} 더보기`}
                    title="더보기"
                    onClick={() => (menuAnchor ? closeMenu() : openMenu())}
                >
                    <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </button>
            )}
            {menuAnchor && (
                <OverflowMenu
                    label={`${label} 더보기`}
                    anchor={menuAnchor}
                    items={menuItems}
                    focusKey={focusKey}
                    triggerRef={moreRef}
                    onClose={closeMenu}
                />
            )}
        </div>
    )
}

function isOneShotAction(target: EventTarget): boolean {
    const button = (target as Element).closest('button')
    return button !== null
        && !button.disabled
        && !button.matches('[role], [aria-pressed]')
        && !button.closest('[data-keep-open]')
        && !button.closest('[data-overflow-key]')?.querySelector('input')
}

function OverflowMenu({ label, anchor, items, focusKey, triggerRef, onClose }: {
    readonly label: string
    readonly anchor: PlacementRect
    readonly items: readonly RowItem[]
    readonly focusKey: string | null
    readonly triggerRef: RefObject<HTMLButtonElement | null>
    readonly onClose: () => void
}) {
    const overlayId = useId()
    const cardRef = useRef<HTMLDivElement | null>(null)
    const style = useAnchoredCard(cardRef, anchor, 'end')

    const dismiss = () => {
        triggerRef.current?.focus()
        onClose()
    }
    const dismissRef = useRef(dismiss)
    dismissRef.current = dismiss

    useEffect(() => {
        const close = () => dismissRef.current()
        const releaseOverlay = workbenchFocusRegistry.pushOverlay({ id: overlayId, openerActionId: null, close })
        const releaseBack = mobileBackStack.push({ id: `overflow-menu-${overlayId}`, kind: 'menu', onClose: close })
        return () => {
            releaseBack()
            releaseOverlay()
        }
    }, [overlayId])

    // Bars leave their buttons out of the tab order because shortcuts reach them; in the menu only Tab does.
    useLayoutEffect(() => {
        for (const button of cardRef.current?.querySelectorAll<HTMLButtonElement>('button[tabindex="-1"]:not([role])') ?? []) {
            button.tabIndex = 0
        }
    })

    // Focus after placement: a card that is still hidden for measuring cannot take it.
    const placed = style.visibility !== 'hidden'
    useEffect(() => {
        if (!placed) return
        const scope = focusKey === null
            ? cardRef.current
            : cardRef.current?.querySelector(`[data-overflow-key="${focusKey}"]`)
        const target = scope?.querySelector<HTMLElement>('input, select, button:not([disabled]):not([tabindex="-1"]), [tabindex="0"]')
        // A menu of text only still needs focus, or Escape would not reach it.
        ;(target ?? cardRef.current)?.focus()
        if (focusKey !== null && target instanceof HTMLInputElement) target.select()
    }, [placed, focusKey])

    return createPortal(
        <div
            className="nb-overflow-backdrop"
            onClick={event => { if (event.target === event.currentTarget) dismiss() }}
        >
            <div
                ref={cardRef}
                role="dialog"
                aria-modal="true"
                aria-label={label}
                tabIndex={-1}
                className="nb-overflow-menu"
                style={style}
                onKeyDown={event => {
                    event.stopPropagation()
                    trapTabKey(cardRef.current, event)
                    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        dismiss()
                    }
                }}
                // A one-shot action closes the menu; the trigger takes focus first so a dialog the action
                // opens can hand it back. Toggles, choices and fields keep the menu open.
                onClickCapture={event => { if (isOneShotAction(event.target)) triggerRef.current?.focus() }}
                onClick={event => { if (isOneShotAction(event.target)) onClose() }}
            >
                {items.map(item => (
                    <div
                        key={item.key}
                        data-overflow-key={item.key}
                        data-keep-open={item.keepOpen ? 'true' : undefined}
                        className={cn('nb-overflow-menu-item', item.className)}
                    >
                        {item.menuLabel && <span className="nb-overflow-menu-label">{item.menuLabel}</span>}
                        {item.children}
                    </div>
                ))}
            </div>
        </div>,
        document.body,
    )
}
