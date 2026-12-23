import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, CornerDownLeft, Pencil, Plus, X } from 'lucide-react'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import type {
    FlowChannel,
    FlowEntry,
    PromptPresetRecord,
} from '@/domain/workbench/types'
import { displayItemName } from '@/domain/workbench/item-name'
import {
    getFlowSlots,
    isVisibleFlowEntry,
    shouldSyncSlotDraftFromExternal,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { OverflowItem, OverflowRow } from '@/components/workbench/OverflowRow'
import { trapTabKey } from '@/lib/workbench/focus-trap'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import { useActionKey } from '@/hooks/useActionKey'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useAnchoredCard } from '@/lib/workbench/use-anchored-card'
import { isMobileRuntime } from '@/platform/runtime'
import type { TagAutocompletePort } from '@/application/autocomplete/tag-autocomplete-port'
import { PromptSyntaxTextarea } from './PromptSyntaxTextarea'

export type FlowMode = 'write' | 'order'

export interface UcPresetChipInfo {
    readonly name: string
    readonly text: string
}

/** Something that was taken out of this owner and can come back from the link picker. */
export interface FlowRestoreOption {
    readonly key: string
    readonly name: string
    readonly hint: string
    readonly onRestore: () => void
}

export interface PromptFlowEditorProps {
    readonly id: string
    readonly title: string
    readonly channel: FlowChannel
    readonly ownerWord?: string
    readonly globalText: string
    readonly entries: readonly FlowEntry[]
    readonly presets: readonly PromptPresetRecord[]
    readonly usedInPreset: (presetId: string) => { readonly sceneCount: number; readonly charCount: number }
    readonly ucPresetChip?: UcPresetChipInfo | null
    readonly placeholder?: string
    readonly modelId?: string
    readonly autocompletePort?: TagAutocompletePort | null
    readonly headActions?: ReactNode
    readonly footerContent?: ReactNode
    readonly onSetSlot: (slotIndex: number, text: string) => void
    readonly onMoveItem: (fromIndex: number, toIndex: number) => void
    readonly onDropItem: (index: number) => void
    readonly onToggleBreak: (atIndex: number) => void
    readonly onLinkPreset: (presetId: string, afterIndex?: number) => void
    readonly onUnlinkPreset: (presetId: string) => void
    readonly onForkPreset: (presetId: string, next: { readonly folder: string; readonly name: string; readonly prompt: string; readonly uc: string }) => void
    readonly onOverwritePreset: (presetId: string, next: { readonly prompt: string; readonly uc: string }) => void
    readonly onUnpackPreset: (presetId: string, text: string) => void
    readonly onSaveGlobal: (text: string) => void
    readonly onUnpackGlobal: (text: string) => void
    readonly onUnpackUcPreset?: (text: string) => void
    readonly onRemoveUcPreset?: () => void
    /** Offered first in the link picker, next to presets that are not linked yet. */
    readonly restoreOptions?: readonly FlowRestoreOption[]
    /** Optional ref callback to focus the primary writing textarea (used by Alt+N new scene). */
    readonly primaryTextareaRef?: React.MutableRefObject<HTMLTextAreaElement | null>
    /** Rows an empty writing field reserves. */
    readonly slotRows?: number
    /** Tracks IME composition state so parent Ctrl+Enter can flush cleanly. */
    readonly onCompositionChange?: (composing: boolean, el: HTMLTextAreaElement | null) => void
}

type ActiveEditCard =
    | { readonly kind: 'preset'; readonly presetId: string; readonly rect: DOMRect }
    | { readonly kind: 'global'; readonly rect: DOMRect }
    | { readonly kind: 'uc-preset'; readonly rect: DOMRect }

function cutText(value: string, max = 34): string {
    const clean = value.replace(/\s+/g, ' ').trim()
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function autoSizeTextarea(el: HTMLTextAreaElement): void {
    // Collapsing the field to measure it makes a scrolled box jump, so its position is put back.
    const box = el.closest<HTMLElement>('.nb-fp-box')
    const scrollTop = box?.scrollTop ?? 0
    el.style.height = 'auto'
    // One spare pixel covers fractional line heights; a field that only fills its box must not outgrow it.
    const spare = el.scrollHeight > el.clientHeight ? 1 : 0
    el.style.height = `${Math.max(48, el.scrollHeight + spare)}px`
    if (box) box.scrollTop = scrollTop
}

interface FlowChipProps {
    readonly tone: 'base' | 'preset'
    readonly name: string
    readonly snippet?: string
    readonly removeLabel?: string
    readonly onRemove?: () => void
    /** Write mode: the chip is a button that opens its editor in place. */
    readonly edit?: {
        readonly node: string
        readonly presetId?: string
        readonly onOpen: (anchor: HTMLElement) => void
        readonly onStep: (from: HTMLElement, direction: -1 | 1) => boolean
    }
    readonly chipProps?: React.HTMLAttributes<HTMLSpanElement>
}

/** One look and one set of controls for every linked block: base, global UC, UC preset and preset. */
function FlowChip({ tone, name, snippet, removeLabel, onRemove, edit, chipProps }: FlowChipProps) {
    const label = (
        <>
            <span className="nb-fp-chip-name">{name}</span>
            {snippet && <small className="nb-fp-chip-snippet">{snippet}</small>}
        </>
    )
    return (
        <span className={`nb-fp-chip nb-fp-${tone}`} {...chipProps}>
            {edit ? (
                <button
                    type="button"
                    data-fp-node={edit.node}
                    data-preset-id={edit.presetId}
                    className="nb-fp-chip-edit"
                    onClick={event => edit.onOpen(event.currentTarget)}
                    onKeyDown={(event) => {
                        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                            if (edit.onStep(event.currentTarget, 1)) event.preventDefault()
                        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                            if (edit.onStep(event.currentTarget, -1)) event.preventDefault()
                        } else if ((event.key === 'Delete' || event.key === 'Backspace') && onRemove) {
                            event.preventDefault()
                            onRemove()
                        }
                    }}
                >
                    {label}
                    <Pencil className="h-3 w-3 shrink-0 opacity-65" aria-hidden="true" />
                </button>
            ) : label}
            {onRemove && (
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={removeLabel}
                    title={removeLabel}
                    className="nb-fp-chip-x"
                    onClick={(event) => {
                        event.stopPropagation()
                        onRemove()
                    }}
                >
                    <X className="h-3 w-3" aria-hidden="true" />
                </button>
            )}
        </span>
    )
}

interface FlowSlotTextareaProps {
    readonly externalText: string
    readonly slotIndex: number
    readonly isMulti: boolean
    readonly rows: number
    readonly placeholder: string
    readonly modelId: string
    readonly autocompletePort: TagAutocompletePort | null
    readonly textareaRef?: React.MutableRefObject<HTMLTextAreaElement | null>
    readonly onFocusSlot: (slotIndex: number) => void
    readonly onBlurSlot: (slotIndex: number, dirty: boolean, latestText: string) => void
    readonly onCommitText: (slotIndex: number, nextVal: string) => void
    readonly onCompositionStateChange?: (composing: boolean, el: HTMLTextAreaElement | null) => void
}

function FlowSlotTextarea({
    externalText,
    slotIndex,
    isMulti,
    rows,
    placeholder,
    modelId,
    autocompletePort,
    textareaRef,
    onFocusSlot,
    onBlurSlot,
    onCommitText,
    onCompositionStateChange,
}: FlowSlotTextareaProps) {
    const [draft, setDraft] = useState(externalText)
    const draftRef = useRef(externalText)
    const composingRef = useRef(false)
    const dirtyRef = useRef(false)

    // Only overwrite the live draft when the store diverges semantically (undo, preset unpack,
    // external edit) so trailing commas, spaces, and Android IME buffers are never stripped mid-typing.
    useEffect(() => {
        if (composingRef.current) return
        if (shouldSyncSlotDraftFromExternal(draftRef.current, externalText)) {
            draftRef.current = externalText
            dirtyRef.current = false
            setDraft(externalText)
        }
    }, [externalText])

    return (
        <PromptSyntaxTextarea
            textareaRef={textareaRef}
            data-fp-node="seg"
            data-flow-seg={slotIndex}
            data-multi={isMulti ? 'true' : undefined}
            autoResize={isMulti}
            wrapperClassName={isMulti ? undefined : 'nb-fp-slot-fill'}
            rows={rows}
            placeholder={placeholder}
            value={draft}
            modelId={modelId}
            autocompletePort={autocompletePort}
            className="nb-fp-seg"
            onFocus={() => onFocusSlot(slotIndex)}
            onBlur={() => {
                composingRef.current = false
                const wasDirty = dirtyRef.current
                dirtyRef.current = false
                onBlurSlot(slotIndex, wasDirty, draftRef.current)
            }}
            onCompositionStateChange={(composing, el) => {
                composingRef.current = composing
                onCompositionStateChange?.(composing, el)
                if (!composing && el) {
                    const finalVal = el.value
                    draftRef.current = finalVal
                    dirtyRef.current = false
                    setDraft(finalVal)
                    onCommitText(slotIndex, finalVal)
                }
            }}
            onValueChange={(nextVal) => {
                draftRef.current = nextVal
                dirtyRef.current = true
                setDraft(nextVal)
                onCommitText(slotIndex, nextVal)
            }}
        />
    )
}

export function PromptFlowEditor({
    id,
    title,
    channel,
    ownerWord = '이 씬',
    globalText,
    entries: allEntries,
    presets,
    usedInPreset,
    ucPresetChip = null,
    placeholder = '프롬프트 태그를 적어 주세요…',
    modelId = 'nai-diffusion-5-full',
    autocompletePort = null,
    headActions,
    footerContent,
    onSetSlot,
    onMoveItem,
    onDropItem,
    onToggleBreak,
    onLinkPreset,
    onUnlinkPreset,
    onForkPreset,
    onOverwritePreset,
    onUnpackPreset,
    onSaveGlobal,
    onUnpackGlobal,
    onUnpackUcPreset,
    onRemoveUcPreset,
    restoreOptions = [],
    primaryTextareaRef,
    slotRows = 2,
    onCompositionChange,
}: PromptFlowEditorProps) {
    const isUc = channel === 'uc'
    const globalWord = isUc ? '글로벌 UC' : '베이스'
    const boxRef = useRef<HTMLDivElement | null>(null)
    const [mode, setMode] = useState<FlowMode>('write')
    const [focusedSlot, setFocusedSlot] = useState<number>(-1)
    const [orderCursor, setOrderCursor] = useState(0)
    const [orderChipSelected, setOrderChipSelected] = useState(false)
    const [dragFrom, setDragFrom] = useState<number | null>(null)
    const [dropHint, setDropHint] = useState<{ readonly index: number; readonly side: 'before' | 'after' } | null>(null)
    const [editCard, setEditCard] = useState<ActiveEditCard | null>(null)
    const [presetPickerOpen, setPresetPickerOpen] = useState(false)
    const [presetSearch, setPresetSearch] = useState('')

    const presetById = useMemo(() => {
        const map = new Map<string, PromptPresetRecord>()
        for (const p of presets) map.set(p.id, p)
        return map
    }, [presets])

    const flowCtx = useMemo<FlowContext>(() => {
        const lookup: Record<string, PromptPresetRecord | undefined> = {}
        for (const p of presets) lookup[p.id] = p
        return {
            base: isUc ? '' : globalText,
            uc: isUc ? globalText : '',
            presetById: lookup,
        }
    }, [presets, isUc, globalText])

    // Order mode addresses chips by position among visible ones, exactly as the flow commands count them.
    const entries = useMemo(
        () => allEntries.filter(entry => isVisibleFlowEntry(entry, channel, flowCtx)),
        [allEntries, channel, flowCtx],
    )

    const linkedPresetIds = useMemo(
        () => new Set(entries.filter((e): e is { readonly kind: 'preset'; readonly presetId: string } => e.kind === 'preset').map(e => e.presetId)),
        [entries],
    )

    useEffect(() => {
        if (!presetPickerOpen) return
        return mobileBackStack.push({
            id: `prompt-preset-picker-${id}`,
            kind: 'menu',
            onClose: () => setPresetPickerOpen(false),
        })
    }, [presetPickerOpen, id])

    useEffect(() => {
        if (mode !== 'order' || entries.length === 0) {
            setOrderChipSelected(false)
        }
    }, [mode, entries.length])

    const blocks = useMemo(
        () => getFlowSlots(
            {
                flow: isUc ? [] : (entries as readonly import('@/domain/workbench/types').PromptFlowEntry[]),
                ucFlow: isUc ? (entries as readonly import('@/domain/workbench/types').UcFlowEntry[]) : [],
                ucUnpacked: [],
                prompt: '',
                uc: '',
            },
            channel,
            flowCtx,
            focusedSlot,
        ),
        [entries, channel, isUc, flowCtx, focusedSlot],
    )
    const slotCount = useMemo(() => blocks.filter(b => b.kind === 'slot').length, [blocks])

    useEffect(() => {
        setOrderCursor(prev => Math.max(0, Math.min(Math.max(0, entries.length - 1), prev)))
    }, [entries.length])

    // Auto-size textareas whenever content changes.
    useLayoutEffect(() => {
        if (mode !== 'write' || !boxRef.current) return
        const tas = boxRef.current.querySelectorAll<HTMLTextAreaElement>('textarea[data-flow-seg]')
        tas.forEach(autoSizeTextarea)
    }, [mode, blocks])

    // The same text needs another height once the box has another width.
    useEffect(() => {
        const box = boxRef.current
        if (!box) return
        let width = box.clientWidth
        let height = box.clientHeight
        let frame: number | null = null
        const observer = new ResizeObserver(() => {
            // In a prompt stage the panel sets the height, and a field sized for a taller box would read as overflow.
            const refit = box.clientWidth !== width
                || (box.clientHeight !== height && box.closest('.nb-prompt-stage') !== null)
            width = box.clientWidth
            height = box.clientHeight
            if (!refit) return
            if (frame !== null) cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
                box.querySelectorAll<HTMLTextAreaElement>('textarea[data-flow-seg]').forEach(autoSizeTextarea)
            })
        })
        observer.observe(box)
        return () => {
            if (frame !== null) cancelAnimationFrame(frame)
            observer.disconnect()
        }
    }, [])

    const focusWriteNode = useCallback((el: HTMLElement | null, caret: 'start' | 'end' = 'start') => {
        if (!el) return
        el.focus()
        if (el instanceof HTMLTextAreaElement) {
            const pos = caret === 'end' ? el.value.length : 0
            el.setSelectionRange(pos, pos)
        }
    }, [])

    const stepWriteNode = useCallback((current: HTMLElement, direction: -1 | 1): boolean => {
        const box = boxRef.current
        if (!box) return false
        const nodes = Array.from(box.querySelectorAll<HTMLElement>('[data-fp-node]'))
        const idx = nodes.indexOf(current)
        if (idx < 0) return false
        const target = nodes[idx + direction]
        if (!target) return false
        focusWriteNode(target, direction < 0 ? 'end' : 'start')
        return true
    }, [focusWriteNode])

    const toggleMode = useCallback(() => {
        setMode(prev => {
            const next = prev === 'write' ? 'order' : 'write'
            requestAnimationFrame(() => {
                if (next === 'order') {
                    boxRef.current?.focus()
                } else {
                    const lastSeg = boxRef.current?.querySelector<HTMLTextAreaElement>('textarea[data-flow-seg]:last-of-type')
                    focusWriteNode(lastSeg ?? null, 'end')
                }
            })
            return next
        })
    }, [focusWriteNode])

    const canLink = !isUc || restoreOptions.length > 0
    const shownRestoreOptions = restoreOptions.filter(option => (
        `${option.name} ${option.hint}`.toLowerCase().includes(presetSearch.trim().toLowerCase())
    ))
    // A control that disappears takes focus with it; the box keeps the editor shortcuts working.
    const keepFocusInBox = () => requestAnimationFrame(() => {
        if (document.activeElement === document.body) boxRef.current?.focus()
    })
    const closePicker = () => {
        setPresetPickerOpen(false)
        setPresetSearch('')
        keepFocusInBox()
    }

    // An undo or another control can take away the last thing to pick or the preset being edited.
    useEffect(() => {
        if (canLink) return
        setPresetPickerOpen(false)
        setPresetSearch('')
    }, [canLink])
    const editedPresetGone = editCard?.kind === 'preset' && !presetById.has(editCard.presetId)
    useEffect(() => {
        if (editedPresetGone) setEditCard(null)
    }, [editedPresetGone])

    const availablePresets = useMemo(() => {
        const q = presetSearch.trim().toLowerCase()
        // A preset links through the prompt; from UC only what was taken out of UC can come back.
        return isUc ? [] : presets.filter(p => !linkedPresetIds.has(p.id) && (
            !q || p.name.toLowerCase().includes(q) || p.folder.toLowerCase().includes(q) || p.prompt.toLowerCase().includes(q)
        ))
    }, [isUc, presets, linkedPresetIds, presetSearch])

    const openEditCardForElement = (kind: ActiveEditCard['kind'], anchor: HTMLElement | null, presetId?: string) => {
        const rect = anchor?.getBoundingClientRect() ?? boxRef.current?.getBoundingClientRect()
        if (!rect) return
        if (kind === 'preset' && presetId) setEditCard({ kind: 'preset', presetId, rect })
        else if (kind === 'global') setEditCard({ kind: 'global', rect })
        else if (kind === 'uc-preset' && ucPresetChip) setEditCard({ kind: 'uc-preset', rect })
    }

    // The box answers the key itself because the same editor also sits in dialogs and in the character panel.
    const findAction = useActionKey()
    useWorkbenchAction({
        actionId: 'editor.toggleFlowMode',
        blockId: 'editor',
        page: 'images',
        run: () => {
            toggleMode()
            return true
        },
    })

    const handleBoxKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (findAction(event, ['editor.toggleFlowMode'])) {
            event.preventDefault()
            event.stopPropagation()
            toggleMode()
            return
        }

        if (mode === 'order') {
            if (entries.length === 0) return
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault()
                if (event.shiftKey) {
                    const to = Math.min(entries.length - 1, orderCursor + 1)
                    if (to !== orderCursor) {
                        onMoveItem(orderCursor, to)
                        setOrderCursor(to)
                    }
                } else {
                    setOrderCursor(prev => Math.min(entries.length - 1, prev + 1))
                }
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault()
                if (event.shiftKey) {
                    const to = Math.max(0, orderCursor - 1)
                    if (to !== orderCursor) {
                        onMoveItem(orderCursor, to)
                        setOrderCursor(to)
                    }
                } else {
                    setOrderCursor(prev => Math.max(0, prev - 1))
                }
            } else if (event.key === 'Enter' && event.shiftKey) {
                event.preventDefault()
                onToggleBreak(orderCursor)
            } else if (event.key === 'Delete' || event.key === 'Backspace') {
                event.preventDefault()
                const item = entries[orderCursor]
                if (item && item.kind !== 'tag') {
                    onDropItem(orderCursor)
                }
            } else if (event.key === 'F2') {
                event.preventDefault()
                const item = entries[orderCursor]
                const chip = boxRef.current?.querySelector<HTMLElement>(`[data-order-idx="${orderCursor}"]`) ?? null
                if (item?.kind === 'preset') openEditCardForElement('preset', chip, item.presetId)
                else if (item?.kind === 'base' || item?.kind === 'globalUc') openEditCardForElement('global', chip)
                else if (item?.kind === 'tag') setMode('write')
            } else if (event.key === '/' && canLink) {
                event.preventDefault()
                setPresetPickerOpen(true)
            }
        }
    }

    // Group contiguous chips into horizontal chip rows in write mode.
    const writeRows = useMemo(() => {
        const rows: Array<
            | { readonly kind: 'chips'; readonly items: readonly { readonly entry: FlowEntry; readonly idx: number }[] }
            | { readonly kind: 'slot'; readonly slotIndex: number; readonly text: string }
        > = []
        let chipRun: Array<{ readonly entry: FlowEntry; readonly idx: number }> = []
        let entryCursor = 0

        const flushChips = () => {
            if (chipRun.length > 0) {
                rows.push({ kind: 'chips', items: chipRun })
                chipRun = []
            }
        }

        for (const block of blocks) {
            if (block.kind === 'slot') {
                flushChips()
                rows.push({ kind: 'slot', slotIndex: block.slot, text: block.text })
            } else if (block.kind === 'base') {
                chipRun.push({ entry: { kind: 'base' }, idx: entryCursor++ })
            } else if (block.kind === 'globalUc') {
                chipRun.push({ entry: { kind: 'globalUc' }, idx: entryCursor++ })
            } else if (block.kind === 'preset') {
                chipRun.push({ entry: { kind: 'preset', presetId: block.presetId }, idx: entryCursor++ })
            }
        }
        flushChips()
        return rows
    }, [blocks])

    const removeChip = (remove: () => void) => () => {
        remove()
        keepFocusInBox()
    }

    const removeGlobal = () => {
        const index = entries.findIndex(entry => entry.kind === 'base' || entry.kind === 'globalUc')
        if (index >= 0) onDropItem(index)
    }

    let assignedPrimaryRef = false

    return (
        <div className="nb-fp-field" data-flow-root={id}>
            <div className="nb-fp-head">
                <div className="nb-fp-head-left">
                    <span title={title}>{title}</span>
                    <SwitchControl
                        ariaLabel={`${title} 편집 방식`}
                        value={mode}
                        onChange={setMode}
                        actionId="editor.toggleFlowMode"
                        zoneOnly="editor"
                        options={[
                            { value: 'write', label: '글쓰기' },
                            { value: 'order', label: '순서' },
                        ]}
                    />
                </div>
                <OverflowRow label={title}>
                    {canLink && (
                        <OverflowItem key="link" keep={3}>
                            <button
                                type="button"
                                className="nb-act min-h-7 px-2.5 text-xs"
                                aria-expanded={presetPickerOpen}
                                data-current={presetPickerOpen ? 'true' : undefined}
                                onClick={() => setPresetPickerOpen(prev => !prev)}
                            >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>프리셋 연결</span>
                            </button>
                        </OverflowItem>
                    )}
                    {mode === 'order' && (
                        <OverflowItem key="break" keep={2}>
                            <button
                                type="button"
                                className="nb-act min-h-7 px-2.5 text-xs"
                                onClick={() => onToggleBreak(orderCursor)}
                            >
                                <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>줄바꿈</span>
                                <kbd className="nb-kbd">Shift+Enter</kbd>
                            </button>
                        </OverflowItem>
                    )}
                    {headActions}
                </OverflowRow>
            </div>

            {presetPickerOpen && canLink && (
                <div className="nb-fp-preset-picker rounded-md bg-card p-2.5 space-y-2 border border-input/70">
                    <div className="flex items-center gap-2">
                        <input
                            type="text"
                            autoFocus
                            spellCheck={false}
                            placeholder="연결할 프리셋 찾기…"
                            value={presetSearch}
                            onChange={e => setPresetSearch(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                if (e.key === 'Escape') {
                                    e.preventDefault()
                                    closePicker()
                                } else if (e.key === 'Enter' && shownRestoreOptions.length + availablePresets.length > 0) {
                                    e.preventDefault()
                                    if (shownRestoreOptions.length > 0) shownRestoreOptions[0].onRestore()
                                    else onLinkPreset(availablePresets[0].id, mode === 'order' ? orderCursor : undefined)
                                    closePicker()
                                }
                            }}
                            className="nb-field-input h-8 flex-1 text-sm"
                        />
                        <button
                            type="button"
                            className="nb-act min-h-8 px-2"
                            aria-label="프리셋 연결 닫기"
                            onClick={closePicker}
                        >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                    </div>
                    <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                        {shownRestoreOptions.map(option => (
                            <button
                                key={option.key}
                                type="button"
                                className="nb-act min-h-7 px-2.5 text-xs"
                                onClick={() => {
                                    option.onRestore()
                                    closePicker()
                                }}
                            >
                                <span className="font-semibold">{option.name}</span>
                                <span className="text-muted-foreground">{option.hint}</span>
                            </button>
                        ))}
                        {availablePresets.length === 0 ? (
                            shownRestoreOptions.length === 0 && (
                                <span className="text-xs text-muted-foreground">연결할 프리셋이 없어요.</span>
                            )
                        ) : (
                            availablePresets.map(preset => (
                                <button
                                    key={preset.id}
                                    type="button"
                                    className="nb-act min-h-7 px-2.5 text-xs"
                                    onClick={() => {
                                        onLinkPreset(preset.id, mode === 'order' ? orderCursor : undefined)
                                        closePicker()
                                    }}
                                >
                                    <span className="font-semibold text-primary">{displayItemName(preset.name)}</span>
                                    <span className="text-muted-foreground">{preset.folder}</span>
                                </button>
                            ))
                        )}
                    </div>
                </div>
            )}

            <div
                ref={boxRef}
                data-flow={id}
                data-mode={mode}
                tabIndex={mode === 'order' ? 0 : -1}
                role={mode === 'order' ? 'listbox' : undefined}
                aria-label={title}
                className="nb-fp-box"
                onKeyDown={handleBoxKeyDown}
                onClick={(event) => {
                    if (mode === 'write' && event.target === boxRef.current) {
                        const lastSeg = boxRef.current?.querySelector<HTMLTextAreaElement>('textarea[data-flow-seg]:last-of-type')
                        focusWriteNode(lastSeg ?? null, 'end')
                    }
                }}
            >
                {mode === 'write' ? (
                    <>
                        {isUc && ucPresetChip && (
                            <div className="nb-fp-row-chips">
                                <FlowChip
                                    tone="base"
                                    name={`UC 프리셋 · ${ucPresetChip.name}`}
                                    snippet={cutText(ucPresetChip.text, 30)}
                                    removeLabel="UC 프리셋 빼기"
                                    onRemove={onRemoveUcPreset && removeChip(onRemoveUcPreset)}
                                    edit={{
                                        node: 'uc-preset',
                                        onOpen: anchor => openEditCardForElement('uc-preset', anchor),
                                        onStep: stepWriteNode,
                                    }}
                                />
                            </div>
                        )}

                        {writeRows.map((row, rIdx) => {
                            if (row.kind === 'slot') {
                                const isFirstSlot = !assignedPrimaryRef
                                assignedPrimaryRef = true
                                return (
                                    <FlowSlotTextarea
                                        key={`${id}:slot-${row.slotIndex}`}
                                        textareaRef={isFirstSlot ? primaryTextareaRef : undefined}
                                        slotIndex={row.slotIndex}
                                        isMulti={slotCount > 1}
                                        rows={slotRows}
                                        placeholder={placeholder}
                                        externalText={row.text}
                                        modelId={modelId}
                                        autocompletePort={autocompletePort}
                                        onFocusSlot={setFocusedSlot}
                                        onBlurSlot={(slotIdx, dirty, latestText) => {
                                            setFocusedSlot(prev => (prev === slotIdx ? -1 : prev))
                                            if (dirty) onSetSlot(slotIdx, latestText)
                                        }}
                                        onCompositionStateChange={onCompositionChange}
                                        onCommitText={onSetSlot}
                                    />
                                )
                            }

                            return (
                                <div key={`chips-${rIdx}`} className="nb-fp-row-chips">
                                    {row.items.map(({ entry, idx }) => {
                                        if (entry.kind === 'base' || entry.kind === 'globalUc') {
                                            return (
                                                <FlowChip
                                                    key={`global-${idx}`}
                                                    tone="base"
                                                    name={globalWord}
                                                    snippet={cutText(globalText, 28)}
                                                    removeLabel={`${globalWord} ${ownerWord}에서 빼기`}
                                                    onRemove={removeChip(removeGlobal)}
                                                    edit={{
                                                        node: 'global',
                                                        onOpen: anchor => openEditCardForElement('global', anchor),
                                                        onStep: stepWriteNode,
                                                    }}
                                                />
                                            )
                                        }
                                        if (entry.kind === 'preset') {
                                            const preset = presetById.get(entry.presetId)
                                            if (!preset) return null
                                            return (
                                                <FlowChip
                                                    key={`preset-${preset.id}-${idx}`}
                                                    tone="preset"
                                                    name={displayItemName(preset.name)}
                                                    snippet={cutText(isUc ? preset.uc : preset.prompt, 28)}
                                                    removeLabel={`${displayItemName(preset.name)} 연결 끊기`}
                                                    onRemove={removeChip(() => onUnlinkPreset(preset.id))}
                                                    edit={{
                                                        node: 'preset',
                                                        presetId: preset.id,
                                                        onOpen: anchor => openEditCardForElement('preset', anchor, preset.id),
                                                        onStep: stepWriteNode,
                                                    }}
                                                />
                                            )
                                        }
                                        if (entry.kind === 'break') {
                                            return <span key={`br-${idx}`} className="nb-fp-newline" aria-hidden="true" />
                                        }
                                        return null
                                    })}
                                </div>
                            )
                        })}
                    </>
                ) : entries.length === 0 ? (
                    <span className="text-xs text-muted-foreground">아직 항목이 없어요. 글쓰기 모드에서 태그를 입력하거나 프리셋을 연결하세요.</span>
                ) : (
                    entries.map((entry, idx) => {
                        const isCurrent = idx === orderCursor
                        const dropSide = dropHint?.index === idx ? dropHint.side : undefined
                        const commonDragProps = {
                            draggable: true,
                            'data-order-idx': idx,
                            'data-current': isCurrent ? 'true' : undefined,
                            'data-drop': dropSide,
                            onClick: () => {
                                setOrderCursor(idx)
                                setOrderChipSelected(true)
                                boxRef.current?.focus()
                            },
                            onDoubleClick: (event: React.MouseEvent<HTMLElement>) => {
                                if (entry.kind === 'preset') openEditCardForElement('preset', event.currentTarget, entry.presetId)
                                else if (entry.kind === 'base' || entry.kind === 'globalUc') openEditCardForElement('global', event.currentTarget)
                                else if (entry.kind === 'tag') setMode('write')
                            },
                            onDragStart: (event: React.DragEvent) => {
                                setDragFrom(idx)
                                setOrderCursor(idx)
                                event.dataTransfer.effectAllowed = 'move'
                                event.dataTransfer.setData('text/plain', String(idx))
                            },
                            onDragOver: (event: React.DragEvent<HTMLElement>) => {
                                if (dragFrom === null || dragFrom === idx) return
                                event.preventDefault()
                                const rect = event.currentTarget.getBoundingClientRect()
                                setDropHint({ index: idx, side: event.clientX < rect.left + rect.width / 2 ? 'before' : 'after' })
                            },
                            onDrop: (event: React.DragEvent<HTMLElement>) => {
                                if (dragFrom === null) return
                                event.preventDefault()
                                const from = dragFrom
                                const rect = event.currentTarget.getBoundingClientRect()
                                const after = event.clientX >= rect.left + rect.width / 2
                                let to = after ? idx + 1 : idx
                                if (from < to) to -= 1
                                setDragFrom(null)
                                setDropHint(null)
                                if (from !== to) {
                                    onMoveItem(from, to)
                                    setOrderCursor(to)
                                }
                            },
                            onDragEnd: () => {
                                setDragFrom(null)
                                setDropHint(null)
                            },
                        }

                        if (entry.kind === 'base' || entry.kind === 'globalUc') {
                            return (
                                <FlowChip
                                    key={`o-global-${idx}`}
                                    tone="base"
                                    name={globalWord}
                                    snippet={cutText(globalText, 20)}
                                    removeLabel={`${globalWord} ${ownerWord}에서 빼기`}
                                    onRemove={removeChip(() => onDropItem(idx))}
                                    chipProps={commonDragProps}
                                />
                            )
                        }
                        if (entry.kind === 'preset') {
                            const preset = presetById.get(entry.presetId)
                            if (!preset) return null
                            return (
                                <FlowChip
                                    key={`o-preset-${preset.id}-${idx}`}
                                    tone="preset"
                                    name={displayItemName(preset.name)}
                                    removeLabel={`${displayItemName(preset.name)} 연결 끊기`}
                                    onRemove={removeChip(() => onDropItem(idx))}
                                    chipProps={commonDragProps}
                                />
                            )
                        }
                        if (entry.kind === 'break') {
                            return (
                                <span key={`o-br-${idx}`} className="contents">
                                    <span className="nb-fp-chip nb-fp-br" {...commonDragProps}>
                                        ↵
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            aria-label="줄바꿈 제거"
                                            className="inline-grid h-4 w-4 place-items-center rounded text-muted-foreground hover:text-foreground"
                                            onClick={(e) => {
                                                e.stopPropagation()
                                                removeChip(() => onDropItem(idx))()
                                            }}
                                        >
                                            <X className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                    </span>
                                    <span className="nb-fp-newline" aria-hidden="true" />
                                </span>
                            )
                        }
                        return (
                            <span key={`o-tag-${idx}`} className="nb-fp-chip nb-fp-tag" {...commonDragProps}>
                                <span className="text-xs">{entry.text}</span>
                            </span>
                        )
                    })
                )}
            </div>

            {mode === 'order' && orderChipSelected && entries[orderCursor] && (() => {
                const selectedEntry = entries[orderCursor]
                const selectedLabel = selectedEntry.kind === 'base' || selectedEntry.kind === 'globalUc'
                    ? globalWord
                    : selectedEntry.kind === 'preset'
                        ? displayItemName(presetById.get(selectedEntry.presetId)?.name ?? '프리셋')
                        : selectedEntry.kind === 'break'
                            ? '줄바꿈'
                            : cutText(selectedEntry.text, 20)
                const canEditSelected = selectedEntry.kind !== 'break'
                const canDropSelected = selectedEntry.kind !== 'tag'
                return (
                    <div
                        role="toolbar"
                        aria-label="선택한 칩 이동 및 편집"
                        className="nb-fp-order-bar"
                        data-mobile-runtime={isMobileRuntime ? 'true' : undefined}
                        data-testid={`flow-order-bar-${id}`}
                    >
                        <span className="nb-fp-order-bar-label" title={selectedLabel}>
                            {selectedLabel}
                        </span>
                        <div className="nb-fp-order-bar-acts">
                            <button
                                type="button"
                                className="nb-fp-order-btn"
                                aria-label="선택한 칩 왼쪽으로 이동"
                                disabled={orderCursor <= 0}
                                onClick={() => {
                                    const to = Math.max(0, orderCursor - 1)
                                    if (to !== orderCursor) {
                                        onMoveItem(orderCursor, to)
                                        setOrderCursor(to)
                                    }
                                }}
                            >
                                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className="nb-fp-order-btn"
                                aria-label="선택한 칩 오른쪽으로 이동"
                                disabled={orderCursor >= entries.length - 1}
                                onClick={() => {
                                    const to = Math.min(entries.length - 1, orderCursor + 1)
                                    if (to !== orderCursor) {
                                        onMoveItem(orderCursor, to)
                                        setOrderCursor(to)
                                    }
                                }}
                            >
                                <ArrowRight className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className="nb-fp-order-btn"
                                aria-label="선택한 칩 제자리 편집"
                                disabled={!canEditSelected}
                                onClick={() => {
                                    const chip = boxRef.current?.querySelector<HTMLElement>(`[data-order-idx="${orderCursor}"]`) ?? null
                                    if (selectedEntry.kind === 'preset') {
                                        openEditCardForElement('preset', chip, selectedEntry.presetId)
                                    } else if (selectedEntry.kind === 'base' || selectedEntry.kind === 'globalUc') {
                                        openEditCardForElement('global', chip)
                                    } else if (selectedEntry.kind === 'tag') {
                                        setMode('write')
                                    }
                                }}
                            >
                                <Pencil className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className="nb-fp-order-btn"
                                aria-label="선택한 칩 뒤에 줄바꿈 넣기"
                                onClick={() => onToggleBreak(orderCursor)}
                            >
                                <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className="nb-fp-order-btn"
                                data-destructive="true"
                                aria-label="선택한 칩 제거"
                                disabled={!canDropSelected}
                                onClick={() => {
                                    if (!canDropSelected) return
                                    onDropItem(orderCursor)
                                }}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                )
            })()}

            {footerContent}

            {editCard && (
                <InPlaceEditCard
                    card={editCard}
                    isUc={isUc}
                    ownerWord={ownerWord}
                    globalWord={globalWord}
                    globalText={globalText}
                    preset={editCard.kind === 'preset' ? (presetById.get(editCard.presetId) ?? null) : null}
                    usedIn={editCard.kind === 'preset' ? usedInPreset(editCard.presetId) : { sceneCount: 0, charCount: 0 }}
                    ucPresetChip={ucPresetChip}
                    onClose={() => {
                        const selector = editCard.kind === 'preset'
                            ? `[data-fp-node="preset"][data-preset-id="${editCard.presetId}"]`
                            : editCard.kind === 'global' ? '[data-fp-node="global"]' : '[data-fp-node="uc-preset"]'
                        setEditCard(null)
                        // The chip itself is gone after "풀기"; the box then keeps the keyboard in this editor.
                        requestAnimationFrame(() => {
                            const chip = boxRef.current?.querySelector<HTMLElement>(selector)
                            if (chip) chip.focus()
                            else if (mode === 'order') boxRef.current?.focus()
                            else boxRef.current?.querySelector<HTMLElement>('textarea[data-flow-seg]')?.focus()
                        })
                    }}
                    onForkPreset={onForkPreset}
                    onOverwritePreset={onOverwritePreset}
                    onUnpackPreset={onUnpackPreset}
                    onSaveGlobal={onSaveGlobal}
                    onUnpackGlobal={onUnpackGlobal}
                    onUnpackUcPreset={onUnpackUcPreset}
                />
            )}
        </div>
    )
}

interface InPlaceEditCardProps {
    readonly card: ActiveEditCard
    readonly isUc: boolean
    readonly ownerWord: string
    readonly globalWord: string
    readonly globalText: string
    readonly preset: PromptPresetRecord | null
    readonly usedIn: { readonly sceneCount: number; readonly charCount: number }
    readonly ucPresetChip: UcPresetChipInfo | null
    readonly onClose: () => void
    readonly onForkPreset: PromptFlowEditorProps['onForkPreset']
    readonly onOverwritePreset: PromptFlowEditorProps['onOverwritePreset']
    readonly onUnpackPreset: PromptFlowEditorProps['onUnpackPreset']
    readonly onSaveGlobal: PromptFlowEditorProps['onSaveGlobal']
    readonly onUnpackGlobal: PromptFlowEditorProps['onUnpackGlobal']
    readonly onUnpackUcPreset?: PromptFlowEditorProps['onUnpackUcPreset']
}

function InPlaceEditCard({
    card,
    isUc,
    ownerWord,
    globalWord,
    globalText,
    preset,
    usedIn,
    ucPresetChip,
    onClose,
    onForkPreset,
    onOverwritePreset,
    onUnpackPreset,
    onSaveGlobal,
    onUnpackGlobal,
    onUnpackUcPreset,
}: InPlaceEditCardProps) {
    const overlayId = useId()
    const [promptVal, setPromptVal] = useState(() =>
        card.kind === 'preset'
            ? (preset?.prompt ?? '')
            : card.kind === 'global'
                ? globalText
                : (ucPresetChip?.text ?? ''),
    )
    const [ucVal, setUcVal] = useState(() => preset?.uc ?? '')
    const [forkMode, setForkMode] = useState(false)
    const [forkName, setForkName] = useState(() => preset ? `${preset.folder}/${displayItemName(preset.name)} 사본` : '')

    const cardRef = useRef<HTMLDivElement | null>(null)
    const promptRef = useRef<HTMLTextAreaElement | null>(null)
    const ucRef = useRef<HTMLTextAreaElement | null>(null)
    const footRef = useRef<HTMLDivElement | null>(null)
    const forkInputRef = useRef<HTMLInputElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => {
        const releaseFocus = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `prompt-edit-card-${overlayId}`,
            kind: 'modal',
            onClose: () => onCloseRef.current(),
        })
        return () => {
            releaseBack()
            releaseFocus()
        }
    }, [overlayId])

    const cardStyle = useAnchoredCard(cardRef, card.rect)
    const placed = cardStyle.visibility !== 'hidden'
    const startsInUc = card.kind === 'preset' && isUc

    useEffect(() => {
        const first = startsInUc ? ucRef.current : promptRef.current
        if (!placed || !first) return
        first.focus()
        first.setSelectionRange(first.value.length, first.value.length)
    }, [placed, startsInUc])

    if (typeof document === 'undefined') return null

    const usageParts = [
        usedIn.sceneCount > 0 ? `씬 ${usedIn.sceneCount}` : '',
        usedIn.charCount > 0 ? `캐릭터 ${usedIn.charCount}` : '',
    ].filter(Boolean)
    const usageText = usageParts.length > 0 ? `${usageParts.join(' · ')}에서 사용 중` : '연결된 곳 없음'

    const commitFork = () => {
        if (!preset) return
        const raw = forkName.trim()
        const slash = raw.lastIndexOf('/')
        const folder = slash >= 0 ? raw.slice(0, slash).trim() || preset.folder : preset.folder
        const name = (slash >= 0 ? raw.slice(slash + 1) : raw).trim()
        if (!name) return
        onForkPreset(preset.id, { folder, name, prompt: promptVal, uc: ucVal })
        onClose()
    }

    // The field that had focus disappears with the mode, and Escape must keep reaching this card.
    const leaveFork = () => {
        setForkMode(false)
        promptRef.current?.focus()
    }

    const finish = (run: () => void) => () => {
        run()
        onClose()
    }
    const actions: readonly { readonly label: string; readonly primary?: boolean; readonly run: () => void }[] = forkMode
        ? [
            { label: '저장 후 교체', primary: true, run: commitFork },
            { label: '취소', run: leaveFork },
        ]
        : card.kind === 'preset' && preset
            ? [
                {
                    label: '새 프리셋으로 저장(자동 교체)',
                    primary: true,
                    run: () => {
                        setForkMode(true)
                        requestAnimationFrame(() => forkInputRef.current?.focus())
                    },
                },
                { label: '원본 덮어쓰기', run: finish(() => onOverwritePreset(preset.id, { prompt: promptVal, uc: ucVal })) },
                {
                    label: `${ownerWord}${isUc ? ' UC' : ''}에 풀기`,
                    run: finish(() => onUnpackPreset(preset.id, isUc ? ucVal : promptVal)),
                },
            ]
            : card.kind === 'global'
                ? [
                    { label: '모든 씬에 반영', primary: true, run: finish(() => onSaveGlobal(promptVal)) },
                    { label: `${ownerWord}에 풀기`, run: finish(() => onUnpackGlobal(promptVal)) },
                ]
                : [
                    { label: `${ownerWord} UC로 풀기`, primary: true, run: finish(() => onUnpackUcPreset?.(promptVal)) },
                    { label: '닫기', run: onClose },
                ]

    const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        event.stopPropagation()
        trapTabKey(cardRef.current, event)
        if (event.nativeEvent.isComposing || event.keyCode === 229) return

        if (event.key === 'Escape') {
            event.preventDefault()
            if (forkMode) leaveFork()
            else onClose()
            return
        }

        // Text fields keep every arrow key for the caret; only the footer buttons are walked with ← →.
        const buttons = Array.from(footRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        if (index >= 0 && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
            event.preventDefault()
            buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus()
        }
    }

    return createPortal(
        <div
            className="fixed inset-0 z-50"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
        >
            <div
                ref={cardRef}
                role="dialog"
                aria-modal="true"
                aria-label={card.kind === 'preset' ? `프리셋 편집 · ${displayItemName(preset?.name ?? '')}` : globalWord}
                className="nb-pe-card"
                style={cardStyle}
                onKeyDown={handleCardKeyDown}
            >
                <div className="nb-pe-head">
                    <b className="nb-pe-title">
                        {card.kind === 'preset'
                            ? displayItemName(preset?.name ?? '')
                            : card.kind === 'global'
                                ? `${globalWord} 편집`
                                : `UC 프리셋 · ${ucPresetChip?.name ?? ''}`}
                    </b>
                    {card.kind === 'preset' && preset && <span className="nb-pe-folder">{preset.folder}</span>}
                    <button type="button" aria-label="닫기" className="nb-pe-close" onClick={onClose}>
                        <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                </div>

                <div className="nb-pe-body">
                    {card.kind !== 'uc-preset' && (
                        <p className="nb-pe-usage">{card.kind === 'preset' ? usageText : '모든 씬에 공통 적용'}</p>
                    )}
                    <label className="nb-field">
                        <span className="nb-field-label">
                            {card.kind === 'preset'
                                ? '프롬프트'
                                : card.kind === 'global'
                                    ? `${globalWord} 내용`
                                    : '포함된 제외 태그 (일부만 빼려면 아래 버튼으로 풀어 주세요)'}
                        </span>
                        <textarea
                            ref={promptRef}
                            spellCheck={false}
                            value={promptVal}
                            onChange={e => setPromptVal(e.target.value)}
                            className="nb-field-textarea text-sm"
                            style={{ '--rows': 3 } as React.CSSProperties}
                        />
                    </label>
                    {card.kind === 'preset' && (
                        <label className="nb-field">
                            <span className="nb-field-label">UC</span>
                            <textarea
                                ref={ucRef}
                                spellCheck={false}
                                placeholder="없음"
                                value={ucVal}
                                onChange={e => setUcVal(e.target.value)}
                                className="nb-field-textarea text-sm"
                            />
                        </label>
                    )}
                    {forkMode && (
                        <label className="nb-field">
                            <span className="nb-field-label">새 프리셋 폴더/이름</span>
                            <input
                                ref={forkInputRef}
                                type="text"
                                spellCheck={false}
                                value={forkName}
                                onChange={e => setForkName(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                    if (e.key === 'Enter') {
                                        e.preventDefault()
                                        commitFork()
                                    }
                                }}
                                className="nb-field-input text-sm"
                            />
                        </label>
                    )}
                </div>

                <div ref={footRef} className="nb-pe-foot">
                    <OverflowRow label="프리셋 편집" align="start">
                        {actions.map(action => (
                            <OverflowItem key={action.label} keep={action.primary ? 1 : 0}>
                                <button
                                    type="button"
                                    className={action.primary ? 'nb-primary h-8 px-3 text-xs' : 'nb-act min-h-8 px-3 text-xs'}
                                    onClick={action.run}
                                >
                                    {action.label}
                                </button>
                            </OverflowItem>
                        ))}
                    </OverflowRow>
                </div>
            </div>
        </div>,
        document.body,
    )
}
