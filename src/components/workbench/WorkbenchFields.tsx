import { useState, type ReactNode } from 'react'
import { FolderOpen, Minus, Plus, ChevronLeft, ChevronRight } from 'lucide-react'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import { cn } from '@/lib/utils'
import { SwitchControl, type SwitchOption } from './SwitchControl'

function decimalCount(step: number): number {
    const str = String(step)
    const idx = str.indexOf('.')
    return idx >= 0 ? str.length - idx - 1 : 0
}

function clampNumeric(value: number, min: number, max: number, step: number): number {
    const decimals = decimalCount(step)
    const clamped = Math.max(min, Math.min(max, Number.isFinite(value) ? value : min))
    return Number(clamped.toFixed(decimals))
}

export interface TextFieldProps {
    readonly label: string
    readonly value: string
    readonly onChange: (value: string) => void
    readonly placeholder?: string
    readonly secret?: boolean
    readonly className?: string
}

export function TextField({ label, value, onChange, placeholder, secret, className }: TextFieldProps) {
    return (
        <label className={cn('nb-field', className)}>
            <span className="nb-field-label">{label}</span>
            <input
                type={secret ? 'password' : 'text'}
                autoComplete={secret ? 'off' : undefined}
                spellCheck={false}
                value={value}
                placeholder={placeholder}
                onChange={event => onChange(event.target.value)}
                className="nb-field-input"
            />
        </label>
    )
}

export interface NumberFieldProps {
    readonly label: string
    readonly value: number
    readonly onChange: (value: number) => void
    readonly min: number
    readonly max: number
    readonly step?: number
    readonly unit?: string
    readonly className?: string
}

/** Numeric field supporting ↑/↓ nudging, −/+ buttons, and live range clamping. */
export function NumberField({
    label,
    value,
    onChange,
    min,
    max,
    step = 1,
    unit,
    className,
}: NumberFieldProps) {
    const decimals = decimalCount(step)
    const [draftText, setDraftText] = useState<string | null>(null)
    const displayValue = draftText ?? value.toFixed(decimals)

    const nudge = (direction: -1 | 1) => {
        const next = clampNumeric(value + direction * step, min, max, step)
        setDraftText(null)
        onChange(next)
    }

    return (
        <div className={cn('nb-field', className)}>
            <span className="nb-field-label">{label}</span>
            <div className="flex items-center gap-2">
                <input
                    type="text"
                    inputMode="decimal"
                    spellCheck={false}
                    aria-label={label}
                    value={displayValue}
                    onChange={(event) => {
                        const raw = event.target.value
                        setDraftText(raw)
                        const parsed = Number(raw)
                        if (raw.trim() !== '' && Number.isFinite(parsed)) {
                            onChange(clampNumeric(parsed, min, max, step))
                        }
                    }}
                    onBlur={() => {
                        if (draftText !== null) {
                            const parsed = Number(draftText)
                            onChange(clampNumeric(Number.isFinite(parsed) ? parsed : value, min, max, step))
                            setDraftText(null)
                        }
                    }}
                    onKeyDown={(event) => {
                        if (event.key === 'ArrowUp') {
                            event.preventDefault()
                            nudge(1)
                        } else if (event.key === 'ArrowDown') {
                            event.preventDefault()
                            nudge(-1)
                        }
                    }}
                    className="nb-field-input w-24 text-right"
                />
                {unit && <span className="text-sm text-muted-foreground">{unit}</span>}
                <div className="inline-flex gap-1">
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`${label} 줄이기`}
                        className="nb-act h-10 w-9 justify-center px-0"
                        onClick={() => nudge(-1)}
                    >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`${label} 늘리기`}
                        className="nb-act h-10 w-9 justify-center px-0"
                        onClick={() => nudge(1)}
                    >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                </div>
            </div>
        </div>
    )
}

export interface ChoiceFieldProps<T extends string> {
    readonly label: string
    readonly value: T
    readonly options: readonly SwitchOption<T>[]
    readonly onChange: (value: T) => void
    readonly className?: string
}

export function ChoiceField<T extends string>({
    label,
    value,
    options,
    onChange,
    className,
}: ChoiceFieldProps<T>) {
    return (
        <div className={cn('nb-field', className)}>
            <span className="nb-field-label">{label}</span>
            <div>
                <SwitchControl
                    ariaLabel={label}
                    options={options}
                    value={value}
                    onChange={onChange}
                />
            </div>
        </div>
    )
}

export interface FolderFieldProps {
    readonly label: string
    readonly value: string
    readonly onChange: (path: string) => void
    readonly dialogTitle?: string
    readonly placeholder?: string
    readonly className?: string
}

/** Folder selector using the injected system folder picker port (never raw text input). */
export function FolderField({
    label,
    value,
    onChange,
    dialogTitle = '폴더 선택',
    placeholder = '폴더 고르기',
    className,
}: FolderFieldProps) {
    const backend = useWorkbenchBackend()
    const normalized = value.replace(/\//g, '\\')

    return (
        <div className={cn('nb-field', className)}>
            <span className="nb-field-label">{label}</span>
            <button
                type="button"
                title={normalized || placeholder}
                className="nb-field-input flex items-center gap-2 text-left"
                onClick={async () => {
                    const picked = await backend.system.pickFolder({
                        title: dialogTitle,
                        defaultPath: value || undefined,
                    })
                    if (picked) onChange(picked)
                }}
            >
                <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className={cn('min-w-0 truncate', !value && 'text-muted-foreground')}>
                    {normalized || placeholder}
                </span>
            </button>
        </div>
    )
}

export interface CycleFieldProps<T extends string> {
    readonly label: string
    readonly value: T
    readonly options: readonly { readonly value: T; readonly label: string }[]
    readonly onChange: (value: T) => void
    readonly className?: string
}

/** Edit-sheet cycle field (←/→ or buttons cycle through options). */
export function CycleField<T extends string>({
    label,
    value,
    options,
    onChange,
    className,
}: CycleFieldProps<T>) {
    const current = options.find(opt => opt.value === value)
    const step = (delta: -1 | 1) => {
        if (options.length === 0) return
        const idx = options.findIndex(opt => opt.value === value)
        const nextIdx = ((idx < 0 ? 0 : idx) + delta + options.length) % options.length
        onChange(options[nextIdx].value)
    }

    return (
        <div className={cn('nb-field', className)}>
            <span className="nb-field-label">{label}</span>
            <div
                tabIndex={0}
                role="spinbutton"
                aria-label={label}
                aria-valuetext={current?.label ?? value}
                className="nb-field-input flex items-center justify-between gap-2"
                onKeyDown={(event) => {
                    if (event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === ' ') {
                        event.preventDefault()
                        step(1)
                    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                        event.preventDefault()
                        step(-1)
                    }
                }}
            >
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${label} 이전`}
                    className="nb-act h-7 w-7 justify-center border-0 px-0"
                    onClick={() => step(-1)}
                >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="min-w-0 flex-1 truncate text-center font-sans text-sm">
                    {current?.label ?? value}
                </span>
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${label} 다음`}
                    className="nb-act h-7 w-7 justify-center border-0 px-0"
                    onClick={() => step(1)}
                >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
            </div>
        </div>
    )
}

export interface StepperFieldProps {
    readonly label: string
    readonly value: number
    readonly onChange: (value: number) => void
    readonly min?: number
    readonly max?: number
    readonly step?: number
    readonly suffix?: ReactNode
    readonly className?: string
}

/** Edit-sheet left/right −/+ stepper (Decision 22). */
export function StepperField({
    label,
    value,
    onChange,
    min = 1,
    max = 999,
    step = 1,
    suffix,
    className,
}: StepperFieldProps) {
    const update = (next: number) => onChange(clampNumeric(next, min, max, step))

    return (
        <div className={cn('nb-field', className)}>
            <span className="nb-field-label">{label}</span>
            <div className="flex items-center gap-3">
                <div className="nb-stepper">
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`${label} 줄이기`}
                        className="nb-stepper-btn border-r border-input/60"
                        onClick={() => update(value - step)}
                    >
                        <Minus className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <input
                        type="text"
                        inputMode="numeric"
                        aria-label={label}
                        value={String(value)}
                        onChange={(event) => {
                            const parsed = Number(event.target.value)
                            if (Number.isFinite(parsed)) update(parsed)
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
                                event.preventDefault()
                                update(value + step)
                            } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
                                event.preventDefault()
                                update(value - step)
                            }
                        }}
                    />
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`${label} 늘리기`}
                        className="nb-stepper-btn border-l border-input/60"
                        onClick={() => update(value + step)}
                    >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                    </button>
                </div>
                {suffix}
            </div>
        </div>
    )
}
