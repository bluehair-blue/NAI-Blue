/**
 * Scope-aware shortcut conflict engine, resolution, and upgrade-collision logic.
 *
 * Dependencies: types.ts, normalize.ts, keymap.ts (pure domain).
 * Interacts with: shortcut-store.ts, useShortcuts.ts, Settings.tsx.
 * Why: guarantees no two simultaneously active commands share a chord, supports
 * explicit replace/swap conflict resolution, and preserves user overrides when
 * app upgrades introduce a colliding default binding.
 */

import {
    ACTION_BY_ID,
    CENTER_PAGER_BLOCKS,
    DEFAULT_ACTIONS,
    isReservedChordForAction,
} from './keymap'
import {
    hasRequiredModifierForGlobal,
    isBlockedChord,
    isWarningChord,
    normalizeChordString,
} from './normalize'
import type {
    ActionDefinition,
    ActionId,
    ConflictResolution,
    KeyChord,
    ResolvedKeymapResult,
    ShortcutConflict,
    ShortcutOverrides,
    UpgradeConflict,
} from './types'

function blockScopesOverlap(a: ActionDefinition, b: ActionDefinition): boolean {
    if (a.blockId === b.blockId) {
        if (a.exclusiveGroup && b.exclusiveGroup && a.exclusiveGroup !== b.exclusiveGroup) {
            return false
        }
        return true
    }
    if (a.blockId === 'center-pager' && CENTER_PAGER_BLOCKS.has(b.blockId)) return true
    if (b.blockId === 'center-pager' && CENTER_PAGER_BLOCKS.has(a.blockId)) return true
    return false
}

/**
 * Returns true if two actions can be active at the same time and therefore
 * cannot share a key chord without ambiguity.
 */
export function actionsCanOverlap(a: ActionDefinition, b: ActionDefinition): boolean {
    if (a.id === b.id) return false

    // Fallback global commands (like Ctrl+Z toast undo) yield to block-local commands (like lab duel undo).
    if (a.precedence === 'fallback' && b.scope === 'block') return false
    if (b.precedence === 'fallback' && a.scope === 'block') return false

    if (a.scope === 'global' || b.scope === 'global') return true
    if (a.scope === 'zone-jump' || b.scope === 'zone-jump') return true
    return blockScopesOverlap(a, b)
}

/**
 * Resolves the effective keymap from DEFAULT_ACTIONS + user overrides.
 * Upgrade collision rule (Decision 26): user overrides always win; any non-overridden
 * default whose chord collides with a user override resolves to null and is reported.
 */
export function resolveKeymap(overrides: ShortcutOverrides): ResolvedKeymapResult {
    const bindings = {} as Record<ActionId, KeyChord | null>
    const upgradeConflicts: UpgradeConflict[] = []

    const userOverriddenIds = new Set<ActionId>()
    const acceptedOverrides: Array<{ action: ActionDefinition; chord: KeyChord }> = []
    for (const action of DEFAULT_ACTIONS) {
        if (!Object.prototype.hasOwnProperty.call(overrides, action.id)) continue
        const raw = overrides[action.id]
        if (raw === null) {
            bindings[action.id] = null
            userOverriddenIds.add(action.id)
            continue
        }
        const normalized = normalizeChordString(raw ?? '')
        if (!normalized) continue
        // Reject invalid/blocked/reserved or colliding overrides from tampered/restored backups.
        const hardInvalid = !action.customizable
            || isBlockedChord(normalized)
            || isReservedChordForAction(action, normalized)
            || ((action.scope === 'global' || action.scope === 'zone-jump') && !hasRequiredModifierForGlobal(normalized))
        const collidesWithAccepted = acceptedOverrides.some(
            prev => prev.chord === normalized && actionsCanOverlap(action, prev.action),
        )
        if (hardInvalid || collidesWithAccepted) continue
        bindings[action.id] = normalized
        userOverriddenIds.add(action.id)
        acceptedOverrides.push({ action, chord: normalized })
    }

    for (const action of DEFAULT_ACTIONS) {
        if (userOverriddenIds.has(action.id)) continue
        const candidate = action.defaultKey
        if (!candidate) {
            bindings[action.id] = null
            continue
        }

        const blocker = DEFAULT_ACTIONS.find(other => {
            if (!userOverriddenIds.has(other.id)) return false
            if (bindings[other.id] !== candidate) return false
            return actionsCanOverlap(action, other)
        })

        if (blocker) {
            bindings[action.id] = null
            upgradeConflicts.push({
                actionId: action.id,
                defaultKey: candidate,
                blockedByActionId: blocker.id,
                userKey: candidate,
            })
        } else {
            bindings[action.id] = candidate
        }
    }

    return {
        bindings: Object.freeze(bindings),
        upgradeConflicts: Object.freeze(upgradeConflicts),
    }
}

/**
 * Inspects whether assigning `rawChord` to `actionId` causes any hard block,
 * reserved-key conflict, overlapping action conflict, or OS warning.
 */
export function findKeymapConflicts(
    actionId: ActionId,
    rawChord: KeyChord | null,
    overrides: ShortcutOverrides,
): ShortcutConflict[] {
    if (rawChord === null) return []
    const chord = normalizeChordString(rawChord)
    if (!chord) return []

    const action = ACTION_BY_ID[actionId]
    if (!action || !action.customizable) {
        return [{ kind: 'blocked', reason: '고정 단축키는 변경할 수 없어요.' }]
    }

    const conflicts: ShortcutConflict[] = []

    if (isBlockedChord(chord)) {
        conflicts.push({ kind: 'blocked', reason: '시스템·기본 탐색 키는 단축키로 지정할 수 없어요.' })
    }

    if ((action.scope === 'global' || action.scope === 'zone-jump') && !hasRequiredModifierForGlobal(chord)) {
        conflicts.push({
            kind: 'modifier-required',
            reason: '전역 및 블록 이동 단축키는 Ctrl, Alt 또는 F1~F12 키와 함께 지정해야 해요.',
        })
    }

    if (isReservedChordForAction(action, chord)) {
        conflicts.push({
            kind: 'reserved',
            reason: '이 영역의 고정 예약 키와는 겹치게 지정할 수 없어요.',
        })
    }

    if (isWarningChord(chord)) {
        conflicts.push({
            kind: 'warning',
            reason: '운영체제나 오버레이 단축키와 겹칠 수 있는 키예요.',
        })
    }

    const { bindings } = resolveKeymap(overrides)
    for (const other of DEFAULT_ACTIONS) {
        if (other.id === actionId) continue
        if (bindings[other.id] !== chord) continue
        if (!actionsCanOverlap(action, other)) continue
        conflicts.push({
            kind: 'action',
            targetActionId: other.id,
            targetPage: other.page,
            targetBlockId: other.blockId,
            targetLabel: other.defaultLabel,
            reason: `${other.defaultBlockTitle} > ${other.defaultLabel}와 겹쳐요.`,
        })
    }

    return conflicts
}

export function hasHardConflict(conflicts: readonly ShortcutConflict[]): boolean {
    return conflicts.some(c => c.kind === 'blocked' || c.kind === 'reserved' || c.kind === 'modifier-required')
}

function setNormalizedOverride(
    next: ShortcutOverrides,
    actionId: ActionId,
    chord: KeyChord | null,
): void {
    const defaultKey = ACTION_BY_ID[actionId]?.defaultKey ?? null
    if (chord === defaultKey) {
        delete next[actionId]
    } else {
        next[actionId] = chord
    }
}

export interface SwapEligibilityResult {
    readonly canSwap: boolean
    readonly reason: string | null
    readonly targetActionId: ActionId | null
    readonly displacedChord: KeyChord | null
    readonly targetConflicts: readonly ShortcutConflict[]
}

/**
 * Evaluates whether swapping `actionId` with a single conflicting action is
 * valid without causing a hard conflict, modifier-required violation, or
 * secondary action collision on the target action (order-independent).
 */
export function evaluateSwapEligibility(
    overrides: ShortcutOverrides,
    actionId: ActionId,
    rawChord: KeyChord | null,
): SwapEligibilityResult {
    const chord = rawChord === null ? null : normalizeChordString(rawChord)
    if (!chord) {
        return {
            canSwap: false,
            reason: '지정할 키가 없어 맞바꿀 수 없어요.',
            targetActionId: null,
            displacedChord: null,
            targetConflicts: [],
        }
    }

    const conflicts = findKeymapConflicts(actionId, chord, overrides)
    if (hasHardConflict(conflicts)) {
        return {
            canSwap: false,
            reason: conflicts.find(c => c.kind !== 'warning')?.reason ?? '이 키는 지정할 수 없어요.',
            targetActionId: null,
            displacedChord: null,
            targetConflicts: [],
        }
    }

    const actionConflicts = conflicts.filter(
        (c): c is ShortcutConflict & { targetActionId: ActionId } => c.kind === 'action' && Boolean(c.targetActionId),
    )
    if (actionConflicts.length === 0) {
        return {
            canSwap: false,
            reason: null,
            targetActionId: null,
            displacedChord: null,
            targetConflicts: [],
        }
    }
    if (actionConflicts.length > 1) {
        return {
            canSwap: false,
            reason: `${actionConflicts.length}개 동작과 동시에 겹쳐 맞바꿀 수 없어요.`,
            targetActionId: null,
            displacedChord: null,
            targetConflicts: [],
        }
    }

    const { bindings: currentBindings } = resolveKeymap(overrides)
    const previousChord = currentBindings[actionId] ?? null
    const targetId = actionConflicts[0].targetActionId
    const targetAction = ACTION_BY_ID[targetId]

    if (!targetAction?.customizable) {
        return {
            canSwap: false,
            reason: '고정 단축키와는 맞바꿀 수 없어요.',
            targetActionId: targetId,
            displacedChord: previousChord,
            targetConflicts: [],
        }
    }
    if (previousChord === null) {
        return {
            canSwap: false,
            reason: '현재 동작에 기존 키가 없어 맞바꿀 수 없어요.',
            targetActionId: targetId,
            displacedChord: null,
            targetConflicts: [],
        }
    }

    // Build an order-independent intermediate map where targetId is temporarily cleared
    // and actionId holds the new chord so DEFAULT_ACTIONS ordering never masks or invents conflicts.
    const intermediate: ShortcutOverrides = { ...overrides }
    setNormalizedOverride(intermediate, targetId, null)
    setNormalizedOverride(intermediate, actionId, chord)

    const swapBackConflicts = findKeymapConflicts(targetId, previousChord, intermediate)
    const blocker = swapBackConflicts.find(
        c => c.kind === 'blocked' || c.kind === 'reserved' || c.kind === 'modifier-required' || c.kind === 'action',
    )
    if (blocker) {
        return {
            canSwap: false,
            reason: `상대 동작(${targetAction.defaultLabel})에 '${previousChord}'를 넘길 수 없어요: ${blocker.reason}`,
            targetActionId: targetId,
            displacedChord: previousChord,
            targetConflicts: swapBackConflicts,
        }
    }

    return {
        canSwap: true,
        reason: null,
        targetActionId: targetId,
        displacedChord: previousChord,
        targetConflicts: swapBackConflicts,
    }
}

/**
 * Applies a user override with explicit 'replace' (unassign conflicting action)
 * or 'swap' (exchange chords between the two customizable actions) semantics.
 * Hard conflicts (blocked / reserved / modifier-required) are rejected untouched.
 */
export function applyKeymapOverride(
    overrides: ShortcutOverrides,
    actionId: ActionId,
    rawChord: KeyChord | null,
    resolution: ConflictResolution = 'replace',
): { readonly ok: boolean; readonly overrides: ShortcutOverrides; readonly conflicts: readonly ShortcutConflict[] } {
    if (rawChord !== null) {
        const parsed = normalizeChordString(rawChord)
        if (!parsed) {
            return {
                ok: false,
                overrides,
                conflicts: [{ kind: 'blocked', reason: '인식할 수 없는 키 조합이에요.' }],
            }
        }
    }
    const chord = rawChord === null ? null : normalizeChordString(rawChord)
    const conflicts = findKeymapConflicts(actionId, chord, overrides)

    if (hasHardConflict(conflicts)) {
        return { ok: false, overrides, conflicts }
    }

    const next: ShortcutOverrides = { ...overrides }
    const actionConflicts = conflicts.filter(
        (c): c is ShortcutConflict & { targetActionId: ActionId } => c.kind === 'action' && Boolean(c.targetActionId),
    )

    if (resolution === 'swap' && actionConflicts.length === 1) {
        const swap = evaluateSwapEligibility(overrides, actionId, chord)
        const targetId = actionConflicts[0].targetActionId
        setNormalizedOverride(next, targetId, swap.canSwap ? swap.displacedChord : null)
        setNormalizedOverride(next, actionId, chord)
        return { ok: true, overrides: next, conflicts }
    }

    for (const conflict of actionConflicts) {
        setNormalizedOverride(next, conflict.targetActionId, null)
    }
    setNormalizedOverride(next, actionId, chord)
    return { ok: true, overrides: next, conflicts }
}

/**
 * Checks whether the default keymap itself has any duplicate chords across overlapping scopes.
 * Used by unit tests to guarantee the built-in keymap stays conflict-free.
 */
export function findDefaultKeymapDuplicates(): Array<{ first: ActionId; second: ActionId; chord: KeyChord }> {
    const duplicates: Array<{ first: ActionId; second: ActionId; chord: KeyChord }> = []
    for (let i = 0; i < DEFAULT_ACTIONS.length; i++) {
        const a = DEFAULT_ACTIONS[i]
        if (!a.defaultKey) continue
        for (let j = i + 1; j < DEFAULT_ACTIONS.length; j++) {
            const b = DEFAULT_ACTIONS[j]
            if (!b.defaultKey || a.defaultKey !== b.defaultKey) continue
            if (actionsCanOverlap(a, b)) {
                duplicates.push({ first: a.id, second: b.id, chord: a.defaultKey })
            }
        }
    }
    return duplicates
}
