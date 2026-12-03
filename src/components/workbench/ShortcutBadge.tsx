import { useSyncExternalStore } from 'react'
import { ZONE_SLOT_ACTION_ID } from '@/domain/shortcuts/keymap'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import type { ActionId, ZoneSlot } from '@/domain/shortcuts/types'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { cn } from '@/lib/utils'
import { useShortcutStore } from '@/stores/shortcut-store'

export interface ShortcutBadgeProps {
    readonly actionId: ActionId
    /** When set, dims the badge (no chip background) while another zone is active without shifting layout. */
    readonly zoneOnly?: string
    readonly className?: string
}

function subscribeFocusRegistry(listener: () => void) {
    return workbenchFocusRegistry.subscribe(listener)
}

function getActiveZoneSnapshot() {
    return workbenchFocusRegistry.getActiveZone()?.id ?? ''
}

/**
 * Renders a vertically & horizontally centered key badge backed by the single resolved keymap.
 * Keeps data-action so the bottom shortcut legend automatically excludes shortcuts already visible here.
 */
export function ShortcutBadge({ actionId, zoneOnly, className }: ShortcutBadgeProps) {
    const chord = useShortcutStore(state => state.bindings[actionId])
    const activeZoneId = useSyncExternalStore(
        subscribeFocusRegistry,
        getActiveZoneSnapshot,
        () => '',
    )

    const formatted = formatKeyChordDisplay(chord)
    const dimmed = Boolean(zoneOnly && activeZoneId !== zoneOnly)

    return (
        <kbd
            className={cn('nb-kbd', className)}
            data-action={actionId}
            data-unbound={formatted ? undefined : 'true'}
            data-zone-dim={dimmed ? 'true' : undefined}
            aria-hidden="true"
        >
            {formatted || '\u00A0'}
        </kbd>
    )
}

export interface ZoneKeyBadgeProps {
    readonly zoneId: string
    readonly slot: ZoneSlot
    readonly interactive?: boolean
    readonly className?: string
}

/** Block-title jump badge (Alt+A/G/X/C/S/V) highlighted with primary fill while its zone holds focus. */
export function ZoneKeyBadge({ zoneId, slot, interactive = true, className }: ZoneKeyBadgeProps) {
    const actionId = ZONE_SLOT_ACTION_ID[slot]
    const chord = useShortcutStore(state => state.bindings[actionId])
    const activeZoneId = useSyncExternalStore(
        subscribeFocusRegistry,
        getActiveZoneSnapshot,
        () => '',
    )
    const formatted = formatKeyChordDisplay(chord)
    const current = activeZoneId === zoneId

    if (!interactive) {
        return (
            <kbd
                className={cn('nb-kbd nb-zone-key', className)}
                data-action={actionId}
                data-zone-key={zoneId}
                data-current={current ? 'true' : undefined}
                data-unbound={formatted ? undefined : 'true'}
                aria-hidden="true"
            >
                {formatted || '\u00A0'}
            </kbd>
        )
    }

    return (
        <button
            type="button"
            tabIndex={-1}
            className={cn('nb-kbd nb-zone-key', className)}
            data-action={actionId}
            data-zone-key={zoneId}
            data-current={current ? 'true' : undefined}
            data-unbound={formatted ? undefined : 'true'}
            onClick={() => workbenchFocusRegistry.goToZone(zoneId, true)}
            title={formatted ? `${formatted} 블록으로 이동` : undefined}
        >
            {formatted || '\u00A0'}
        </button>
    )
}
