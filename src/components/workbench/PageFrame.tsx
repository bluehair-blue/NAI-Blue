import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { ActionId, WorkbenchPageId, ZoneSlot } from '@/domain/shortcuts/types'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { cn } from '@/lib/utils'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { SplitHandle } from './SplitHandle'
import { ZoneKeyBadge } from './ShortcutBadge'

export interface UseFocusZoneOptions {
    readonly id: string
    readonly title: string
    readonly slot: ZoneSlot
    readonly page: WorkbenchPageId | '*'
    readonly ref: RefObject<HTMLElement | null>
    readonly home?: boolean
    readonly onFocus?: () => void
    readonly onLeave?: () => boolean | void
    readonly canLeave?: () => boolean
}

/** Registers a block container with the workbench focus-zone registry without tearing down on inline callbacks. */
export function useFocusZone({
    id,
    title,
    slot,
    page,
    ref,
    home,
    onFocus,
    onLeave,
    canLeave,
}: UseFocusZoneOptions): void {
    const onFocusRef = useRef(onFocus)
    const onLeaveRef = useRef(onLeave)
    const canLeaveRef = useRef(canLeave)
    onFocusRef.current = onFocus
    onLeaveRef.current = onLeave
    canLeaveRef.current = canLeave

    useEffect(() => {
        return workbenchFocusRegistry.registerZone({
            id,
            title,
            slot,
            page,
            home,
            getElement: () => ref.current,
            focus: () => {
                if (onFocusRef.current) onFocusRef.current()
                else ref.current?.focus()
            },
            rest: () => ref.current?.focus(),
            leave: () => (onLeaveRef.current ? onLeaveRef.current() : false),
            canLeave: canLeave ? () => Boolean(canLeaveRef.current?.()) : undefined,
        })
    }, [id, title, slot, page, ref, home, Boolean(canLeave)])
}

export interface UseWorkbenchActionOptions {
    readonly actionId: ActionId
    readonly blockId: string
    readonly page?: WorkbenchPageId | '*'
    readonly label?: string
    readonly when?: () => boolean
    readonly run: (event: KeyboardEvent | null) => boolean | void
}

/** Registers an ActionId command handler for keyboard dispatch and bottom legend discovery. */
export function useWorkbenchAction({
    actionId,
    blockId,
    page,
    label,
    when,
    run,
}: UseWorkbenchActionOptions): void {
    const whenRef = useRef(when)
    const runRef = useRef(run)
    whenRef.current = when
    runRef.current = run

    useEffect(() => {
        return workbenchFocusRegistry.registerAction({
            actionId,
            blockId,
            page,
            label,
            when: () => (whenRef.current ? whenRef.current() : true),
            run: (event) => runRef.current(event),
        })
    }, [actionId, blockId, page, label])
}

export interface ZoneHeadProps {
    readonly title: string
    readonly zoneId?: string
    readonly slot?: ZoneSlot
    readonly actions?: ReactNode
    readonly className?: string
}

/** Uniform `--head-row` (36px) block heading row with title + optional ZoneKeyBadge. */
export function ZoneHead({ title, zoneId, slot, actions, className }: ZoneHeadProps) {
    return (
        <div className={cn('nb-zone-head', className)}>
            <b>{title}</b>
            {zoneId && slot && <ZoneKeyBadge zoneId={zoneId} slot={slot} />}
            {actions && <div className="ml-auto flex items-center gap-2.5">{actions}</div>}
        </div>
    )
}

export interface PageFrameProps {
    readonly columns?: 2 | 3
    readonly children: ReactNode
    readonly className?: string
}

/** Standard 2- or 3-column workbench screen container (`left | main | [side]` + optional `band`). */
export function PageFrame({ columns = 3, children, className }: PageFrameProps) {
    return (
        <div className={cn('nb-pg', columns === 2 && 'nb-pg-two', className)}>
            {children}
        </div>
    )
}

export function PageLeft({
    children,
    className,
    blockId,
    elementRef,
}: {
    readonly children: ReactNode
    readonly className?: string
    readonly blockId?: string
    readonly elementRef?: RefObject<HTMLElement | null>
}) {
    const mountLeftPane = useWorkbenchShellStore(state => state.mountLeftPane)
    useLayoutEffect(() => mountLeftPane(), [mountLeftPane])

    return (
        <aside
            ref={elementRef as RefObject<HTMLElement>}
            tabIndex={-1}
            data-block={blockId}
            className={cn('nb-pg-left', className)}
        >
            {children}
        </aside>
    )
}

export function PageMain({
    children,
    className,
    light = false,
    blockId,
    elementRef,
}: {
    readonly children: ReactNode
    readonly className?: string
    readonly light?: boolean
    readonly blockId?: string
    readonly elementRef?: RefObject<HTMLElement | null>
}) {
    return (
        <main
            ref={elementRef as RefObject<HTMLElement>}
            tabIndex={-1}
            data-block={blockId}
            className={cn('nb-pg-main', light && 'nb-light', className)}
        >
            {children}
        </main>
    )
}

export function PageSide({
    children,
    className,
    blockId,
    elementRef,
    resizable = true,
}: {
    readonly children: ReactNode
    readonly className?: string
    readonly blockId?: string
    readonly elementRef?: RefObject<HTMLElement | null>
    readonly resizable?: boolean
}) {
    const mountSidePane = useWorkbenchShellStore(state => state.mountSidePane)
    const setSplitSize = useWorkbenchShellStore(state => state.setSplitSize)
    useLayoutEffect(() => mountSidePane(), [mountSidePane])

    return (
        <aside
            ref={elementRef as RefObject<HTMLElement>}
            tabIndex={-1}
            data-block={blockId}
            className={cn('nb-pg-side', className)}
        >
            {resizable && (
                <SplitHandle
                    axis="vertical"
                    edge="right"
                    targetSelector=".nb-pg-side"
                    cssVar="--side-set"
                    onCommit={size => setSplitSize('sideWidth', size)}
                    ariaLabel="편집 패널 너비 조절"
                />
            )}
            <div className="nb-pg-side-scroll nb-scroll-hint">
                {children}
            </div>
        </aside>
    )
}

export function PageBand({
    children,
    className,
    blockId,
    elementRef,
}: {
    readonly children: ReactNode
    readonly className?: string
    readonly blockId?: string
    readonly elementRef?: RefObject<HTMLElement | null>
}) {
    return (
        <section
            ref={elementRef as RefObject<HTMLElement>}
            tabIndex={-1}
            data-block={blockId}
            className={cn('nb-pg-band', className)}
        >
            {children}
        </section>
    )
}
