import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

export interface SelectFieldOption<T extends string> {
    readonly value: T
    readonly label: string
}

export interface SelectFieldGroup<T extends string> {
    readonly label: string
    readonly options: readonly SelectFieldOption<T>[]
}

export interface SelectFieldProps<T extends string> {
    readonly ariaLabel: string
    readonly value: T
    readonly onChange: (value: T) => void
    readonly options?: readonly SelectFieldOption<T>[]
    readonly groups?: readonly SelectFieldGroup<T>[]
    /** `compact` sits beside checkboxes and small buttons inside a card. */
    readonly size?: 'default' | 'compact'
    readonly className?: string
    readonly testId?: string
}

/** Drop-down with the look of a text field. Unlike a native select, arrow keys never change a closed value. */
export function SelectField<T extends string>({
    ariaLabel,
    value,
    onChange,
    options = [],
    groups = [],
    size = 'default',
    className,
    testId,
}: SelectFieldProps<T>) {
    const renderOption = (option: SelectFieldOption<T>) => (
        <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
    )
    return (
        <Select value={value} onValueChange={next => onChange(next as T)}>
            <SelectTrigger
                aria-label={ariaLabel}
                data-testid={testId}
                data-size={size === 'compact' ? 'compact' : undefined}
                className={cn('nb-field-input nb-select', className)}
            >
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {options.map(renderOption)}
                {groups.map(group => (
                    <SelectGroup key={group.label}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.options.map(renderOption)}
                    </SelectGroup>
                ))}
            </SelectContent>
        </Select>
    )
}
