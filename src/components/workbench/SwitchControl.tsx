import { ArrowLeftRight } from 'lucide-react'
import type { ActionId } from '@/domain/shortcuts/types'
import { cn } from '@/lib/utils'
import { ShortcutBadge } from './ShortcutBadge'

export interface SwitchOption<T extends string> {
    readonly value: T
    readonly label: string
}

export interface SwitchControlProps<T extends string> {
    readonly options: readonly SwitchOption<T>[]
    readonly value: T
    readonly onChange: (value: T) => void
    readonly ariaLabel: string
    readonly actionId?: ActionId
    readonly zoneOnly?: string
    readonly showSwapIcon?: boolean
    readonly className?: string
}

/**
 * Segmented mode switch matching draft `.switch` with optional ↔ icon and ActionId ShortcutBadge.
 * Supports ←/→ and Enter/Space cycling when focused as a single tab stop.
 */
export function SwitchControl<T extends string>({
    options,
    value,
    onChange,
    ariaLabel,
    actionId,
    zoneOnly,
    showSwapIcon = false,
    className,
}: SwitchControlProps<T>) {
    const cycle = (delta: number) => {
        if (options.length === 0) return
        const idx = options.findIndex(opt => opt.value === value)
        const nextIdx = ((idx < 0 ? 0 : idx) + delta + options.length) % options.length
        onChange(options[nextIdx].value)
    }

    return (
        <div
            role="radiogroup"
            aria-label={ariaLabel}
            tabIndex={0}
            className={cn('nb-switch', className)}
            onKeyDown={(event) => {
                if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    cycle(1)
                } else if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    cycle(-1)
                } else if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    cycle(1)
                }
            }}
        >
            {options.map(option => (
                <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={option.value === value}
                    tabIndex={-1}
                    data-current={option.value === value ? 'true' : undefined}
                    className="nb-switch-opt"
                    onClick={() => onChange(option.value)}
                >
                    {option.label}
                </button>
            ))}
            {showSwapIcon && (
                <ArrowLeftRight className="mx-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            {actionId && <ShortcutBadge actionId={actionId} zoneOnly={zoneOnly} />}
        </div>
    )
}
