/**
 * Single-source prompt & UC flow manipulation and assembly (ADR-021 #11, Decision 21).
 *
 * Dependencies: domain/generation/{model-capability-table,nai-preset-text}.ts,
 * domain/workbench/types.ts.
 * Interacts with: unified prompt editor (Phase 5/7), snapshot/history, payload
 * builders, MCP projection adapters, and 1.5.1 migration.
 * Why: guarantees editor preview, saved snapshots, and generation requests share
 * one exact assembly order and flow mutation contract.
 */

import { joinStructuredPromptParts } from '@/domain/composition/prompt-normalizer'
import {
    getNaiModelCapabilityEntry,
    isNovelAiV5ModelId,
    type NaiQualityPresetId,
    type NaiUcPresetId,
} from '@/domain/generation/model-capability-table'
import {
    resolveQualityTagsText,
    resolveUcPresetText,
    ucPresetIdToIndex,
    ucPresetIndexToId,
    type UcPresetIndex,
} from '@/domain/generation/nai-preset-text'
import type {
    CharacterPositionValue,
    FlowChannel,
    FlowEntry,
    PromptFlowEntry,
    PromptPresetRecord,
    SceneWorkbenchRecord,
    TrashFlowRestoreLink,
    UcFlowEntry,
    WorkbenchCharacterRecord,
    WorkbenchGridCell,
    WorkbenchPartKey,
    WorkbenchParts,
    WorkbenchStateDocument,
} from './types'

export interface FlowOwnerLike {
    readonly flow: readonly PromptFlowEntry[]
    readonly ucFlow: readonly UcFlowEntry[]
    readonly prompt: string
    readonly uc: string
    readonly ucUnpacked: readonly string[]
    readonly baseUnpacked?: boolean
    readonly globalUcUnpacked?: boolean
    readonly rawLegacyBlock?: boolean
}

export interface FlowContext {
    readonly base: string
    readonly uc: string
    readonly presetById: Readonly<Record<string, PromptPresetRecord | undefined>>
}

export type VisibleFlowItem =
    | { readonly kind: 'base'; readonly flowIndex: number; readonly text: string }
    | { readonly kind: 'globalUc'; readonly flowIndex: number; readonly text: string }
    | {
        readonly kind: 'preset'
        readonly flowIndex: number
        readonly presetId: string
        readonly name: string
        readonly folder: string
        readonly prompt: string
        readonly uc: string
    }
    | { readonly kind: 'tag'; readonly flowIndex: number; readonly text: string }
    | { readonly kind: 'break'; readonly flowIndex: number }

export type FlowBlock =
    | { readonly kind: 'slot'; readonly slot: number; readonly text: string }
    | (Exclude<VisibleFlowItem, { readonly kind: 'tag' } | { readonly kind: 'break' }> & { readonly slotIndex: number })

const GRID_COLS = ['A', 'B', 'C', 'D', 'E'] as const
const GRID_CENTERS = [0.1, 0.3, 0.5, 0.7, 0.9] as const
const GRID_CELL_REGEX = /^([A-E])([1-5])$/

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value))
}

function trimTrailingComma(text: string): string {
    return text.trim().replace(/,\s*$/, '')
}

export function isOwnFlowEntry(entry: FlowEntry): entry is { readonly kind: 'tag'; readonly text: string } | { readonly kind: 'break' } {
    return entry.kind === 'tag' || entry.kind === 'break'
}

/** Splits free text into comma-separated tag entries and explicit line breaks ('\n'). */
export function parsePromptToFlow(text: string): Array<{ readonly kind: 'tag'; readonly text: string } | { readonly kind: 'break' }> {
    const out: Array<{ readonly kind: 'tag'; readonly text: string } | { readonly kind: 'break' }> = []
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
    lines.forEach((line, lineIndex) => {
        if (lineIndex > 0) out.push({ kind: 'break' })
        for (const raw of line.split(',')) {
            const value = raw.trim()
            if (value) out.push({ kind: 'tag', text: value })
        }
    })
    return out
}

/** Joins own tag/break entries back into text with preserved explicit line breaks. */
export function serializeOwnFlow(entries: readonly FlowEntry[]): string {
    const lines: string[][] = [[]]
    for (const entry of entries) {
        if (entry.kind === 'break') {
            lines.push([])
        } else if (entry.kind === 'tag' && entry.text.trim()) {
            lines[lines.length - 1].push(entry.text.trim())
        }
    }
    return lines.map(parts => parts.join(', ')).join('\n')
}

/**
 * Determines whether an external serialized slot string should overwrite the
 * textarea's live editing draft. Keeps trailing commas/spaces/IME buffers intact
 * while still syncing undo, preset unpack, suggestion commit, or owner changes.
 */
export function shouldSyncSlotDraftFromExternal(
    draftText: string,
    externalSerialized: string,
): boolean {
    return serializeOwnFlow(parsePromptToFlow(draftText)) !== externalSerialized
}

export function isVisibleFlowEntry(
    entry: FlowEntry,
    channel: FlowChannel,
    ctx: FlowContext,
): boolean {
    if (entry.kind === 'base') return Boolean(ctx.base.trim())
    if (entry.kind === 'globalUc') return Boolean(ctx.uc.trim())
    if (entry.kind === 'preset') {
        const preset = ctx.presetById[entry.presetId]
        return Boolean(preset) && (channel !== 'uc' || Boolean(preset?.uc.trim()))
    }
    return true
}

/** Keeps `ucFlow` preset chips aligned with presets linked in `flow` that have non-empty UC and are not in `ucUnpacked`. */
export function syncUcPresetsFlow(
    flow: readonly PromptFlowEntry[],
    ucFlow: readonly UcFlowEntry[],
    ucUnpacked: readonly string[],
    presetById: Readonly<Record<string, PromptPresetRecord | undefined>>,
): UcFlowEntry[] {
    const unpackedSet = new Set(ucUnpacked)
    const wantedIds = flow
        .filter((entry): entry is { readonly kind: 'preset'; readonly presetId: string } =>
            entry.kind === 'preset'
            && !unpackedSet.has(entry.presetId)
            && Boolean(presetById[entry.presetId]?.uc.trim()),
        )
        .map(entry => entry.presetId)

    const wantedSet = new Set(wantedIds)
    const next: UcFlowEntry[] = ucFlow.filter(
        entry => entry.kind !== 'preset' || wantedSet.has(entry.presetId),
    )

    for (const presetId of wantedIds) {
        if (next.some(entry => entry.kind === 'preset' && entry.presetId === presetId)) continue
        let lastChipIndex = -1
        for (let i = 0; i < next.length; i++) {
            if (next[i].kind === 'preset' || next[i].kind === 'globalUc') lastChipIndex = i
        }
        next.splice(lastChipIndex >= 0 ? lastChipIndex + 1 : 0, 0, { kind: 'preset', presetId })
    }
    return next
}

/** Returns enriched visible flow items for rendering on `prompt` or `uc` channel. */
export function getVisibleFlowItems(
    owner: FlowOwnerLike,
    channel: FlowChannel,
    ctx: FlowContext,
): VisibleFlowItem[] {
    const arr: readonly FlowEntry[] = channel === 'uc' ? owner.ucFlow : owner.flow
    const out: VisibleFlowItem[] = []
    for (let i = 0; i < arr.length; i++) {
        const entry = arr[i]
        if (!isVisibleFlowEntry(entry, channel, ctx)) continue
        if (entry.kind === 'base') {
            out.push({ kind: 'base', flowIndex: i, text: ctx.base.trim() })
        } else if (entry.kind === 'globalUc') {
            out.push({ kind: 'globalUc', flowIndex: i, text: ctx.uc.trim() })
        } else if (entry.kind === 'preset') {
            const preset = ctx.presetById[entry.presetId]
            if (preset) {
                out.push({
                    kind: 'preset',
                    flowIndex: i,
                    presetId: preset.id,
                    name: preset.name,
                    folder: preset.folder,
                    prompt: preset.prompt,
                    uc: preset.uc,
                })
            }
        } else if (entry.kind === 'tag') {
            out.push({ kind: 'tag', flowIndex: i, text: entry.text })
        } else {
            out.push({ kind: 'break', flowIndex: i })
        }
    }
    return out
}

/** Groups visible flow into chip entries (`base`/`globalUc`/`preset`) and editable text slots between them. */
export function getFlowSlots(
    owner: FlowOwnerLike,
    channel: FlowChannel,
    ctx: FlowContext,
    openSlot = -1,
): FlowBlock[] {
    const list = getVisibleFlowItems(owner, channel, ctx)
    const chips: Array<Exclude<VisibleFlowItem, { readonly kind: 'tag' } | { readonly kind: 'break' }>> = []
    const slots: Array<Array<{ readonly kind: 'tag'; readonly text: string } | { readonly kind: 'break' }>> = [[]]

    for (const entry of list) {
        if (entry.kind === 'tag') {
            slots[slots.length - 1].push({ kind: 'tag', text: entry.text })
        } else if (entry.kind === 'break') {
            slots[slots.length - 1].push({ kind: 'break' })
        } else {
            chips.push(entry)
            slots.push([])
        }
    }

    const blocks: FlowBlock[] = []
    const hasAnyText = slots.some(run => run.length > 0)
    for (let s = 0; s < slots.length; s++) {
        const text = serializeOwnFlow(slots[s])
        if (text || s === openSlot || (!hasAnyText && openSlot < 0 && s === slots.length - 1)) {
            blocks.push({ kind: 'slot', slot: s, text })
        }
        if (s < chips.length) {
            blocks.push({ ...chips[s], slotIndex: s })
        }
    }
    return blocks
}

function defaultPresetInsertIndex(flow: readonly PromptFlowEntry[]): number {
    let last = -1
    for (let i = 0; i < flow.length; i++) {
        if (flow[i].kind === 'preset' || flow[i].kind === 'base') last = i
    }
    return last >= 0 ? last + 1 : 0
}

/** Replaces own tags/breaks in visible slot `slot` while keeping hidden global chips intact. */
export function setFlowSlotInOwner<T extends FlowOwnerLike>(
    owner: T,
    channel: FlowChannel,
    slot: number,
    text: string,
    ctx: FlowContext,
): T {
    const arr: FlowEntry[] = [...(channel === 'uc' ? owner.ucFlow : owner.flow)]
    const chipPos: number[] = []
    for (let i = 0; i < arr.length; i++) {
        if (!isOwnFlowEntry(arr[i]) && isVisibleFlowEntry(arr[i], channel, ctx)) {
            chipPos.push(i)
        }
    }
    const clampedSlot = clamp(slot, 0, chipPos.length)
    const start = clampedSlot === 0 ? 0 : chipPos[clampedSlot - 1] + 1
    const end = clampedSlot < chipPos.length ? chipPos[clampedSlot] : arr.length
    const hiddenChips = arr.slice(start, end).filter(entry => !isOwnFlowEntry(entry))
    arr.splice(start, end - start, ...hiddenChips, ...parsePromptToFlow(text))

    const serialized = serializeOwnFlow(arr.filter(isOwnFlowEntry))
    if (channel === 'uc') {
        return { ...owner, ucFlow: arr as UcFlowEntry[], uc: serialized, rawLegacyBlock: false }
    }
    return { ...owner, flow: arr as PromptFlowEntry[], prompt: serialized, rawLegacyBlock: false }
}

/** Updates prompt text while keeping existing base/preset chips in their relative slots. */
export function syncFlowFromRawText<T extends FlowOwnerLike>(
    owner: T,
    channel: FlowChannel,
    text: string,
): T {
    const oldFlow: readonly FlowEntry[] = channel === 'uc' ? owner.ucFlow : owner.flow
    const oldOwnCount = oldFlow.filter(isOwnFlowEntry).length
    const chipSlots: Array<{ readonly item: FlowEntry; readonly before: number; readonly atEnd: boolean }> = []
    let seenOwn = 0
    for (const item of oldFlow) {
        if (!isOwnFlowEntry(item)) {
            chipSlots.push({ item, before: seenOwn, atEnd: oldOwnCount > 0 && seenOwn === oldOwnCount })
        } else {
            seenOwn++
        }
    }

    const newOwn = parsePromptToFlow(text)
    const buckets: FlowEntry[][] = Array.from({ length: newOwn.length + 1 }, () => [])
    for (const slot of chipSlots) {
        const index = slot.atEnd ? newOwn.length : clamp(slot.before, 0, newOwn.length)
        buckets[index].push(slot.item)
    }

    const next: FlowEntry[] = []
    for (let i = 0; i < newOwn.length; i++) {
        next.push(...buckets[i], newOwn[i])
    }
    next.push(...buckets[newOwn.length])

    if (channel === 'uc') {
        return { ...owner, ucFlow: next as UcFlowEntry[], uc: text, rawLegacyBlock: false }
    }
    return { ...owner, flow: next as PromptFlowEntry[], prompt: text, rawLegacyBlock: false }
}

/** Moves a visible flow item from `from` to `to` on `channel`. */
export function moveFlowItemInOwner<T extends FlowOwnerLike>(
    owner: T,
    channel: FlowChannel,
    from: number,
    to: number,
    ctx: FlowContext,
): { readonly owner: T; readonly index: number } {
    const vis = getVisibleFlowItems(owner, channel, ctx)
    if (from < 0 || from >= vis.length) return { owner, index: -1 }
    const dest = clamp(to, 0, vis.length - 1)
    if (dest === from) return { owner, index: from }

    const arr: FlowEntry[] = [...(channel === 'uc' ? owner.ucFlow : owner.flow)]
    const rawFrom = vis[from].flowIndex
    const rawDest = vis[dest].flowIndex
    const [moved] = arr.splice(rawFrom, 1)
    arr.splice(rawDest, 0, moved)

    const serialized = serializeOwnFlow(arr.filter(isOwnFlowEntry))
    const updated = channel === 'uc'
        ? { ...owner, ucFlow: arr as UcFlowEntry[], uc: serialized, rawLegacyBlock: false }
        : { ...owner, flow: arr as PromptFlowEntry[], prompt: serialized, rawLegacyBlock: false }
    return { owner: updated, index: dest }
}

/** Inserts a line break after visible index `at`, or removes it when `at` is already a break. */
export function toggleFlowBreakInOwner<T extends FlowOwnerLike>(
    owner: T,
    channel: FlowChannel,
    at: number,
    ctx: FlowContext,
): { readonly owner: T; readonly index: number } {
    const vis = getVisibleFlowItems(owner, channel, ctx)
    const arr: FlowEntry[] = [...(channel === 'uc' ? owner.ucFlow : owner.flow)]

    if (vis[at]?.kind === 'break') {
        arr.splice(vis[at].flowIndex, 1)
        const serialized = serializeOwnFlow(arr.filter(isOwnFlowEntry))
        const updated = channel === 'uc'
            ? { ...owner, ucFlow: arr as UcFlowEntry[], uc: serialized, rawLegacyBlock: false }
            : { ...owner, flow: arr as PromptFlowEntry[], prompt: serialized, rawLegacyBlock: false }
        return { owner: updated, index: Math.min(at, Math.max(0, vis.length - 2)) }
    }

    const rawPos = at >= 0 && at < vis.length ? vis[at].flowIndex + 1 : arr.length
    arr.splice(clamp(rawPos, 0, arr.length), 0, { kind: 'break' })
    const serialized = serializeOwnFlow(arr.filter(isOwnFlowEntry))
    const updated = channel === 'uc'
        ? { ...owner, ucFlow: arr as UcFlowEntry[], uc: serialized, rawLegacyBlock: false }
        : { ...owner, flow: arr as PromptFlowEntry[], prompt: serialized, rawLegacyBlock: false }
    const nextVisLen = getVisibleFlowItems(updated, channel, ctx).length
    return { owner: updated, index: clamp(at + 1, 0, Math.max(0, nextVisLen - 1)) }
}

/** Links a preset into `owner.flow` (and syncs `ucFlow` if the preset has UC). */
export function linkPresetInOwner<T extends FlowOwnerLike>(
    owner: T,
    presetId: string,
    ctx: FlowContext,
    afterVisibleIndex?: number,
): { readonly owner: T; readonly visibleIndex: number } {
    if (!ctx.presetById[presetId]) return { owner, visibleIndex: -1 }
    if (owner.flow.some(entry => entry.kind === 'preset' && entry.presetId === presetId)) {
        return { owner, visibleIndex: -1 }
    }

    const nextFlow: PromptFlowEntry[] = [...owner.flow]
    const vis = getVisibleFlowItems(owner, 'prompt', ctx)
    const rawAt = afterVisibleIndex === undefined
        ? defaultPresetInsertIndex(nextFlow)
        : afterVisibleIndex < 0
            ? 0
            : afterVisibleIndex >= vis.length
                ? nextFlow.length
                : vis[afterVisibleIndex].flowIndex + 1

    nextFlow.splice(clamp(rawAt, 0, nextFlow.length), 0, { kind: 'preset', presetId })
    const nextUcUnpacked = owner.ucUnpacked.filter(id => id !== presetId)
    const nextUcFlow = syncUcPresetsFlow(nextFlow, owner.ucFlow, nextUcUnpacked, ctx.presetById)

    const updated: T = {
        ...owner,
        flow: nextFlow,
        ucFlow: nextUcFlow,
        ucUnpacked: nextUcUnpacked,
        rawLegacyBlock: false,
    }
    const visibleIndex = getVisibleFlowItems(updated, 'prompt', ctx)
        .findIndex(item => item.kind === 'preset' && item.presetId === presetId)
    return { owner: updated, visibleIndex }
}

/** Unlinks a preset from `owner.flow` (and removes it from `ucFlow` & `ucUnpacked`). */
export function unlinkPresetInOwner<T extends FlowOwnerLike>(
    owner: T,
    presetId: string,
    ctx: FlowContext,
): { readonly owner: T; readonly removed: boolean } {
    if (!owner.flow.some(entry => entry.kind === 'preset' && entry.presetId === presetId)) {
        return { owner, removed: false }
    }
    const nextFlow = owner.flow.filter(entry => !(entry.kind === 'preset' && entry.presetId === presetId))
    const nextUcUnpacked = owner.ucUnpacked.filter(id => id !== presetId)
    const nextUcFlow = syncUcPresetsFlow(nextFlow, owner.ucFlow, nextUcUnpacked, ctx.presetById)
    return {
        owner: {
            ...owner,
            flow: nextFlow,
            ucFlow: nextUcFlow,
            ucUnpacked: nextUcUnpacked,
            rawLegacyBlock: false,
        },
        removed: true,
    }
}

/** Removes a chip or line break at visible `index`; on `'uc'`, excludes a preset from UC only (`ucUnpacked`). */
export function dropFlowItemInOwner<T extends FlowOwnerLike>(
    owner: T,
    channel: FlowChannel,
    visibleIndex: number,
    ctx: FlowContext,
): { readonly owner: T; readonly dropped: boolean } {
    const item = getVisibleFlowItems(owner, channel, ctx)[visibleIndex]
    if (!item) return { owner, dropped: false }

    if (item.kind === 'preset') {
        if (channel === 'uc') {
            const nextUcFlow = owner.ucFlow.filter(
                entry => !(entry.kind === 'preset' && entry.presetId === item.presetId),
            )
            const nextUcUnpacked = [...new Set([...owner.ucUnpacked, item.presetId])]
            return {
                owner: { ...owner, ucFlow: nextUcFlow, ucUnpacked: nextUcUnpacked, rawLegacyBlock: false },
                dropped: true,
            }
        }
        const { owner: next, removed } = unlinkPresetInOwner(owner, item.presetId, ctx)
        return { owner: next, dropped: removed }
    }

    if (item.kind === 'break') {
        const { owner: next } = toggleFlowBreakInOwner(owner, channel, visibleIndex, ctx)
        return { owner: next, dropped: true }
    }

    if (item.kind === 'base' || item.kind === 'globalUc') return removeGlobalFromOwner(owner, channel)

    return { owner, dropped: false }
}

/** Takes the shared base (or global UC) out of this owner only; the shared text itself stays as it is. */
export function removeGlobalFromOwner<T extends FlowOwnerLike>(
    owner: T,
    channel: FlowChannel,
): { readonly owner: T; readonly dropped: boolean; readonly flowIndex: number } {
    const flow = channel === 'uc' ? owner.ucFlow : owner.flow
    const flowIndex = flow.findIndex(entry => entry.kind === (channel === 'uc' ? 'globalUc' : 'base'))
    if (flowIndex < 0) return { owner, dropped: false, flowIndex }
    const next = flow.filter((_, index) => index !== flowIndex)
    return {
        owner: {
            ...owner,
            ...(channel === 'uc'
                ? { ucFlow: next as UcFlowEntry[], globalUcUnpacked: true }
                : { flow: next as PromptFlowEntry[], baseUnpacked: true }),
            rawLegacyBlock: false,
        },
        dropped: true,
        flowIndex,
    }
}

/** Puts the shared base (or global UC) back, first in line unless an undo names its old place. */
export function restoreGlobalToOwner<T extends FlowOwnerLike>(owner: T, channel: FlowChannel, flowIndex = 0): T {
    const kind = channel === 'uc' ? 'globalUc' : 'base'
    const flow: FlowEntry[] = [...(channel === 'uc' ? owner.ucFlow : owner.flow)]
    if (flow.some(entry => entry.kind === kind)) return owner
    flow.splice(clamp(flowIndex, 0, flow.length), 0, { kind })
    return {
        ...owner,
        ...(channel === 'uc'
            ? { ucFlow: flow as UcFlowEntry[], globalUcUnpacked: false }
            : { flow: flow as PromptFlowEntry[], baseUnpacked: false }),
        rawLegacyBlock: false,
    }
}

/** Brings back the UC of a preset that is still linked in the prompt but was taken out of UC. */
export function restorePresetUcInOwner<T extends FlowOwnerLike>(owner: T, presetId: string, ctx: FlowContext): T {
    if (!owner.flow.some(entry => entry.kind === 'preset' && entry.presetId === presetId)) return owner
    const ucUnpacked = owner.ucUnpacked.filter(id => id !== presetId)
    return {
        ...owner,
        ucUnpacked,
        ucFlow: syncUcPresetsFlow(owner.flow, owner.ucFlow, ucUnpacked, ctx.presetById),
        rawLegacyBlock: false,
    }
}

/** Swaps `oldPresetId` with `newPresetId` in place across `flow` and `ucFlow` (used by `forkPreset`). */
export function swapPresetInOwner<T extends FlowOwnerLike>(
    owner: T,
    oldPresetId: string,
    newPresetId: string,
    ctx: FlowContext,
): T {
    const nextFlow: PromptFlowEntry[] = [...owner.flow]
    const at = nextFlow.findIndex(entry => entry.kind === 'preset' && entry.presetId === oldPresetId)
    if (at < 0) return owner
    nextFlow[at] = { kind: 'preset', presetId: newPresetId }

    const wasUcUnpacked = owner.ucUnpacked.includes(oldPresetId)
    const nextUcUnpacked = wasUcUnpacked
        ? [...new Set([...owner.ucUnpacked.filter(id => id !== oldPresetId), newPresetId])]
        : owner.ucUnpacked.filter(id => id !== oldPresetId && id !== newPresetId)

    const nextUcFlow: UcFlowEntry[] = [...owner.ucFlow]
    const ucAt = nextUcFlow.findIndex(entry => entry.kind === 'preset' && entry.presetId === oldPresetId)
    const created = ctx.presetById[newPresetId]
    if (ucAt >= 0) {
        if (!wasUcUnpacked && created?.uc.trim()) nextUcFlow[ucAt] = { kind: 'preset', presetId: newPresetId }
        else nextUcFlow.splice(ucAt, 1)
    }

    const syncedUcFlow = syncUcPresetsFlow(nextFlow, nextUcFlow, nextUcUnpacked, ctx.presetById)

    return {
        ...owner,
        flow: nextFlow,
        ucFlow: syncedUcFlow,
        ucUnpacked: nextUcUnpacked,
        rawLegacyBlock: false,
    }
}

/** Expands a preset's tags into `channel` at its exact slot. On `'uc'`, preserves positive prompt link and records `ucUnpacked`. */
export function unpackPresetInOwner<T extends FlowOwnerLike>(
    owner: T,
    presetId: string,
    channel: FlowChannel,
    ctx: FlowContext,
    customText?: string,
): { readonly owner: T; readonly unpacked: boolean } {
    const preset = ctx.presetById[presetId]
    if (!preset) return { owner, unpacked: false }

    const arr: FlowEntry[] = [...(channel === 'uc' ? owner.ucFlow : owner.flow)]
    const at = arr.findIndex(entry => entry.kind === 'preset' && entry.presetId === presetId)
    if (at < 0) return { owner, unpacked: false }

    const text = customText ?? (channel === 'uc' ? preset.uc : preset.prompt)
    arr.splice(at, 1, ...parsePromptToFlow(text))
    const serialized = serializeOwnFlow(arr.filter(isOwnFlowEntry))

    if (channel === 'uc') {
        const nextUcUnpacked = [...new Set([...owner.ucUnpacked, presetId])]
        return {
            owner: {
                ...owner,
                ucFlow: arr as UcFlowEntry[],
                uc: serialized,
                ucUnpacked: nextUcUnpacked,
                rawLegacyBlock: false,
            },
            unpacked: true,
        }
    }

    const nextFlow = arr as PromptFlowEntry[]
    const nextUcFlow = syncUcPresetsFlow(nextFlow, owner.ucFlow, owner.ucUnpacked, ctx.presetById)
    return {
        owner: {
            ...owner,
            flow: nextFlow,
            ucFlow: nextUcFlow,
            prompt: serialized,
            rawLegacyBlock: false,
        },
        unpacked: true,
    }
}

/** Expands movable global `base` or `globalUc` chip into this scene's own flow, marking it unpacked. */
export function unpackGlobalInScene(
    scene: SceneWorkbenchRecord,
    channel: FlowChannel,
    ctx: FlowContext,
    customText?: string,
): { readonly scene: SceneWorkbenchRecord; readonly unpacked: boolean } {
    const targetKind = channel === 'uc' ? 'globalUc' : 'base'
    const arr: FlowEntry[] = [...(channel === 'uc' ? scene.ucFlow : scene.flow)]
    const at = arr.findIndex(entry => entry.kind === targetKind)
    if (at < 0) return { scene, unpacked: false }

    const fallback = channel === 'uc' ? ctx.uc : ctx.base
    arr.splice(at, 1, ...parsePromptToFlow(customText ?? fallback))
    const serialized = serializeOwnFlow(arr.filter(isOwnFlowEntry))

    if (channel === 'uc') {
        return {
            scene: {
                ...scene,
                ucFlow: arr as UcFlowEntry[],
                uc: serialized,
                globalUcUnpacked: true,
                rawLegacyBlock: false,
            },
            unpacked: true,
        }
    }

    return {
        scene: {
            ...scene,
            flow: arr as PromptFlowEntry[],
            prompt: serialized,
            baseUnpacked: true,
            rawLegacyBlock: false,
        },
        unpacked: true,
    }
}

/** Expands the active built-in model UC preset into the front of `scene.ucFlow` and clears `own.settings.ucPreset` to `'none'`. */
export function unpackUcPresetInScene(
    scene: SceneWorkbenchRecord,
    model: string,
    ucPreset: NaiUcPresetId | UcPresetIndex,
    customText?: string,
): { readonly scene: SceneWorkbenchRecord; readonly unpacked: boolean } {
    const text = customText ?? resolveUcPresetText(model, ucPreset)
    if (!text.trim()) return { scene, unpacked: false }
    const nextUcFlow: UcFlowEntry[] = [...parsePromptToFlow(text), ...scene.ucFlow]
    return {
        scene: {
            ...scene,
            ucFlow: nextUcFlow,
            uc: serializeOwnFlow(nextUcFlow.filter(isOwnFlowEntry)),
            own: {
                ...scene.own,
                settings: {
                    ...scene.own.settings,
                    ucPreset: 'none',
                },
            },
            rawLegacyBlock: false,
        },
        unpacked: true,
    }
}

/** Captures exact flow/ucFlow indices before deleting a preset so trash restore returns it to the exact spot. */
export function capturePresetLinkFromOwner(
    ownerKind: 'scene' | 'character',
    ownerId: string,
    owner: FlowOwnerLike,
    presetId: string,
): TrashFlowRestoreLink | null {
    const flowIndex = owner.flow.findIndex(entry => entry.kind === 'preset' && entry.presetId === presetId)
    if (flowIndex < 0) return null
    const ucFlowIndex = owner.ucFlow.findIndex(entry => entry.kind === 'preset' && entry.presetId === presetId)
    return {
        ownerKind,
        ownerId,
        flowIndex,
        ...(ucFlowIndex >= 0 ? { ucFlowIndex } : {}),
        ...(owner.ucUnpacked.includes(presetId) ? { wasUcUnpacked: true } : {}),
    }
}

/** Restores a trashed preset back into `owner.flow` (and `ucFlow`) at its recorded index. */
export function restorePresetLinkToOwner<T extends FlowOwnerLike>(
    owner: T,
    presetId: string,
    link: TrashFlowRestoreLink,
    ctx: FlowContext,
): T {
    if (owner.flow.some(entry => entry.kind === 'preset' && entry.presetId === presetId)) {
        return owner
    }
    const nextFlow: PromptFlowEntry[] = [...owner.flow]
    const at = clamp(link.flowIndex, 0, nextFlow.length)
    nextFlow.splice(at, 0, { kind: 'preset', presetId })

    const nextUcUnpacked = link.wasUcUnpacked
        ? [...new Set([...owner.ucUnpacked, presetId])]
        : owner.ucUnpacked.filter(id => id !== presetId)

    let nextUcFlow: UcFlowEntry[] = [...owner.ucFlow]
    if (!link.wasUcUnpacked && link.ucFlowIndex !== undefined && ctx.presetById[presetId]?.uc.trim()) {
        const ucAt = clamp(link.ucFlowIndex, 0, nextUcFlow.length)
        nextUcFlow.splice(ucAt, 0, { kind: 'preset', presetId })
    } else {
        nextUcFlow = syncUcPresetsFlow(nextFlow, nextUcFlow, nextUcUnpacked, ctx.presetById)
    }

    return {
        ...owner,
        flow: nextFlow,
        ucFlow: nextUcFlow,
        ucUnpacked: nextUcUnpacked,
    }
}

/**
 * Core flow assembler matching `바탕/상태.js:assembleFlow` while preserving exact
 * raw text blocks for migrated 1.5.1 scenes (including verbatim & `# comments`).
 */
export function assembleFlow(
    flow: readonly FlowEntry[],
    channel: FlowChannel,
    ctx: FlowContext,
    options: {
        readonly prefix?: readonly string[]
        readonly suffix?: readonly string[]
        readonly rawLegacyBlock?: boolean
        readonly preserveVerbatim?: boolean
        readonly preserveMarkdown?: boolean
    } = {},
): string {
    const prefix = options.prefix ?? []
    const suffix = options.suffix ?? []

    if (options.preserveVerbatim) {
        const lines: string[][] = [[]]
        for (const piece of prefix) {
            if (piece.trim()) lines[0].push(piece.trim())
        }
        for (const item of flow) {
            if (item.kind === 'break') {
                lines.push([])
            } else if (item.kind === 'tag' && item.text.length > 0) {
                lines[lines.length - 1].push(item.text)
            } else if (item.kind === 'base' && ctx.base.length > 0) {
                lines[lines.length - 1].push(ctx.base)
            } else if (item.kind === 'globalUc' && ctx.uc.length > 0) {
                lines[lines.length - 1].push(ctx.uc)
            } else if (item.kind === 'preset') {
                const preset = ctx.presetById[item.presetId]
                const text = channel === 'uc' ? preset?.uc : preset?.prompt
                if (text && text.length > 0) lines[lines.length - 1].push(text)
            }
        }
        for (const piece of suffix) {
            if (piece.length > 0) lines[lines.length - 1].push(piece)
        }
        return lines
            .map(line => line.join(', '))
            .filter(line => line.length > 0)
            .join('\n')
    }

    if (options.rawLegacyBlock) {
        const lines: string[][] = [[]]
        for (const piece of prefix) {
            if (piece.trim()) lines[0].push(piece.trim())
        }
        for (const item of flow) {
            if (item.kind === 'break') {
                lines.push([])
            } else if (item.kind === 'tag' && item.text.trim()) {
                lines[lines.length - 1].push(item.text.trim())
            } else if (item.kind === 'base' && ctx.base.trim()) {
                lines[lines.length - 1].push(ctx.base.trim())
            } else if (item.kind === 'globalUc' && ctx.uc.trim()) {
                lines[lines.length - 1].push(ctx.uc.trim())
            } else if (item.kind === 'preset') {
                const preset = ctx.presetById[item.presetId]
                const text = channel === 'uc' ? preset?.uc : preset?.prompt
                if (text?.trim()) lines[lines.length - 1].push(text.trim())
            }
        }
        for (const piece of suffix) {
            if (piece.trim()) lines[lines.length - 1].push(piece.trim())
        }
        return lines
            .map(line => joinStructuredPromptParts(line, options.preserveMarkdown === true))
            .filter(line => line.length > 0)
            .join('\n')
    }

    const lines: string[][] = [[]]
    for (const piece of prefix) {
        const cleaned = trimTrailingComma(piece)
        if (cleaned) lines[0].push(cleaned)
    }
    for (const item of flow) {
        if (item.kind === 'break') {
            lines.push([])
        } else if (item.kind === 'tag') {
            const cleaned = trimTrailingComma(item.text)
            if (cleaned) lines[lines.length - 1].push(cleaned)
        } else if (item.kind === 'base') {
            const cleaned = trimTrailingComma(ctx.base)
            if (cleaned) lines[lines.length - 1].push(cleaned)
        } else if (item.kind === 'globalUc') {
            const cleaned = trimTrailingComma(ctx.uc)
            if (cleaned) lines[lines.length - 1].push(cleaned)
        } else if (item.kind === 'preset') {
            const preset = ctx.presetById[item.presetId]
            const text = channel === 'uc' ? preset?.uc : preset?.prompt
            const cleaned = text ? trimTrailingComma(text) : ''
            if (cleaned) lines[lines.length - 1].push(cleaned)
        }
    }
    for (const piece of suffix) {
        const cleaned = trimTrailingComma(piece)
        if (cleaned) lines[lines.length - 1].push(cleaned)
    }
    return lines
        .map(parts => joinStructuredPromptParts(parts.filter(Boolean), options.preserveMarkdown === true))
        .join('\n')
}

/** Resolves effective settings/refs/size parts for a scene respecting shared `pins`. */
export function resolveEffectiveSceneParts(
    state: Pick<WorkbenchStateDocument, 'shared' | 'pins'>,
    scene: Pick<SceneWorkbenchRecord, 'own'>,
): WorkbenchParts {
    const pinned = new Set<WorkbenchPartKey>(state.pins)
    return {
        settings: pinned.has('settings') ? state.shared.settings : scene.own.settings,
        refs: pinned.has('refs') ? state.shared.refs : scene.own.refs,
        size: pinned.has('size') ? state.shared.size : scene.own.size,
    }
}

export interface AssembledScenePrompts {
    readonly prompt: string
    readonly uc: string
    readonly qualityTags: string
    readonly ucPresetText: string
    readonly effectiveParts: WorkbenchParts
}

/**
 * Single assembly entry point for a scene's final prompt and UC before per-image
 * fragment/randomizer resolution (ADR-021 #11).
 */
export function assembleScenePrompts(input: {
    readonly state: Pick<WorkbenchStateDocument, 'base' | 'uc' | 'shared' | 'pins'>
    readonly scene: SceneWorkbenchRecord
    readonly presetById: Readonly<Record<string, PromptPresetRecord | undefined>>
    readonly folderCommonPrompt?: string
    readonly extraPrompt?: string
    readonly promptTextMode?: 'standard' | 'verbatim'
    /** Set false when caller lets downstream payload builder append quality/UC presets. */
    readonly includeModelPresets?: boolean
}): AssembledScenePrompts {
    const effectiveParts = resolveEffectiveSceneParts(input.state, input.scene)
    const settings = effectiveParts.settings
    const verbatim = input.promptTextMode === 'verbatim'
    const includeModelPresets = input.includeModelPresets ?? true
    const ctx: FlowContext = {
        base: input.state.base,
        uc: input.state.uc,
        presetById: input.presetById,
    }

    const prefixPrompt: string[] = []
    if (input.folderCommonPrompt?.trim()) {
        prefixPrompt.push(input.folderCommonPrompt.trim())
    }
    if (includeModelPresets && !verbatim && settings.mode === 'furry') {
        const cap = getNaiModelCapabilityEntry(settings.model)
        if (cap?.capabilities.animeFurryMode) {
            prefixPrompt.push('fur dataset')
        }
    }

    const suffixPrompt: string[] = []
    if (includeModelPresets && !verbatim && settings.transparent && isNovelAiV5ModelId(settings.model)) {
        suffixPrompt.push('transparent background')
    }
    const qualityTags = includeModelPresets && !verbatim
        ? resolveQualityTagsText(settings.model, settings.quality)
        : ''
    if (qualityTags) {
        suffixPrompt.push(qualityTags)
    }
    if (input.extraPrompt?.trim()) {
        suffixPrompt.push(input.extraPrompt.trim())
    }

    const ucPresetText = includeModelPresets && !verbatim
        ? resolveUcPresetText(settings.model, settings.ucPreset)
        : ''

    const preserveMarkdown = !verbatim && isNovelAiV5ModelId(settings.model)
    const prompt = assembleFlow(input.scene.flow, 'prompt', ctx, {
        prefix: prefixPrompt,
        suffix: suffixPrompt,
        rawLegacyBlock: input.scene.rawLegacyBlock,
        preserveVerbatim: verbatim,
        preserveMarkdown,
    })

    const uc = assembleFlow(input.scene.ucFlow, 'uc', ctx, {
        prefix: ucPresetText ? [ucPresetText] : [],
        rawLegacyBlock: input.scene.rawLegacyBlock,
        preserveVerbatim: verbatim,
        preserveMarkdown,
    })

    return {
        prompt,
        uc,
        qualityTags,
        ucPresetText,
        effectiveParts,
    }
}

export function assembleCharacterPrompts(input: {
    readonly character: Pick<WorkbenchCharacterRecord, 'flow' | 'ucFlow' | 'prompt' | 'uc' | 'ucUnpacked'>
    readonly presetById: Readonly<Record<string, PromptPresetRecord | undefined>>
    readonly extraPrompt?: string
}): { readonly prompt: string; readonly uc: string } {
    const ctx: FlowContext = {
        base: '',
        uc: '',
        presetById: input.presetById,
    }
    return {
        prompt: assembleFlow(input.character.flow, 'prompt', ctx, {
            suffix: input.extraPrompt?.trim() ? [input.extraPrompt.trim()] : [],
        }),
        uc: assembleFlow(input.character.ucFlow, 'uc', ctx),
    }
}

/** Converts a 5×5 NovelAI grid cell ('A1'..'E5') to normalized {x, y} coordinates. */
export function gridCellToCoords(cell: CharacterPositionValue): { readonly x: number; readonly y: number } {
    if (cell === 'auto') return { x: 0.5, y: 0.5 }
    if (typeof cell === 'object') {
        return {
            x: Number.isFinite(cell.x) ? clamp(cell.x, 0, 1) : 0.5,
            y: Number.isFinite(cell.y) ? clamp(cell.y, 0, 1) : 0.5,
        }
    }
    const match = GRID_CELL_REGEX.exec(cell)
    if (!match) return { x: 0.5, y: 0.5 }
    const colIndex = GRID_COLS.indexOf(match[1] as typeof GRID_COLS[number])
    const rowIndex = Number(match[2]) - 1
    return {
        x: GRID_CENTERS[colIndex] ?? 0.5,
        y: GRID_CENTERS[rowIndex] ?? 0.5,
    }
}

/** Snaps normalized {x, y} coordinates to the nearest 5×5 grid cell ('A1'..'E5'). */
export function coordsToGridCell(coords: { readonly x: number; readonly y: number }): WorkbenchGridCell {
    const colIdx = clamp(Math.floor(clamp(coords.x, 0, 0.9999) * 5), 0, 4)
    const rowIdx = clamp(Math.floor(clamp(coords.y, 0, 0.9999) * 5), 0, 4)
    return `${GRID_COLS[colIdx]}${rowIdx + 1}` as WorkbenchGridCell
}

/** Maps legacy boolean qualityToggle to workbench quality preset id. */
export function legacyQualityToggleToPreset(qualityToggle: boolean | undefined): NaiQualityPresetId {
    return qualityToggle === false ? 'none' : 'standard'
}

/** Projects workbench quality preset back to legacy boolean qualityToggle for v1 MCP compatibility. */
export function qualityPresetToLegacyToggle(quality: NaiQualityPresetId): boolean {
    return quality !== 'none'
}

export { ucPresetIdToIndex, ucPresetIndexToId }
export type { NaiQualityPresetId, NaiUcPresetId, UcPresetIndex }
