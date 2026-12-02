import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import {
    applyKeymapOverride,
    findKeymapConflicts,
    hasHardConflict,
    resolveKeymap,
} from '@/domain/shortcuts/conflicts'
import {
    ACTION_BY_ID,
    DEFAULT_ACTIONS,
    DEFAULT_KEYMAP,
    FIXED_SHORTCUTS,
    isValidActionId,
} from '@/domain/shortcuts/keymap'
import {
    formatKeyChordDisplay,
    normalizeChordString,
} from '@/domain/shortcuts/normalize'
import type {
    ActionId,
    ConflictResolution,
    KeyChord,
    ShortcutConflict,
    ShortcutHintMode,
    ShortcutOverrides,
    UpgradeConflict,
} from '@/domain/shortcuts/types'

export const SHORTCUT_STORE_VERSION = 2

export const SHORTCUT_HINT_MODES: readonly { readonly id: ShortcutHintMode; readonly labelKey: string; readonly fallback: string }[] = Object.freeze([
    { id: 'always', labelKey: 'shortcuts.v2.hintModes.always', fallback: '늘 보임' },
    { id: 'alt', labelKey: 'shortcuts.v2.hintModes.alt', fallback: 'Alt 누르는 동안' },
    { id: 'keyboard', labelKey: 'shortcuts.v2.hintModes.keyboard', fallback: '키보드 쓸 때' },
])

export interface PersistedShortcutStateV2 {
    enabled: boolean
    hintMode: ShortcutHintMode
    overrides: ShortcutOverrides
}

export interface ShortcutStoreState extends PersistedShortcutStateV2 {
    bindings: Readonly<Record<ActionId, KeyChord | null>>
    upgradeConflicts: readonly UpgradeConflict[]
    setEnabled: (enabled: boolean) => void
    setHintMode: (mode: ShortcutHintMode) => void
    cycleHintMode: () => void
    setOverride: (
        actionId: ActionId,
        chord: KeyChord | null,
        resolution?: ConflictResolution,
    ) => { readonly ok: boolean; readonly conflicts: readonly ShortcutConflict[] }
    clearOverride: (actionId: ActionId) => void
    resetAction: (
        actionId: ActionId,
        resolution?: ConflictResolution,
    ) => { readonly ok: boolean; readonly conflicts: readonly ShortcutConflict[] }
    resetAll: () => void
}

function isValidHintMode(value: unknown): value is ShortcutHintMode {
    return value === 'always' || value === 'alt' || value === 'keyboard'
}

/**
 * Sanitizes persisted or backup-restored overrides so legacy v0/v1 keys or
 * removed ActionIds never leak into the v2 keymap state.
 */
export function sanitizeShortcutOverrides(raw: unknown): ShortcutOverrides {
    if (!raw || typeof raw !== 'object') return {}
    const clean: ShortcutOverrides = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!isValidActionId(key)) continue
        if (value === null) {
            clean[key] = null
        } else if (typeof value === 'string') {
            const normalized = normalizeChordString(value)
            if (!normalized || normalized === ACTION_BY_ID[key].defaultKey) continue
            const conflicts = findKeymapConflicts(key, normalized, clean)
            if (hasHardConflict(conflicts)) continue
            if (conflicts.some(c => c.kind === 'action' && Object.prototype.hasOwnProperty.call(clean, c.targetActionId ?? ''))) {
                continue
            }
            clean[key] = normalized
        }
    }
    return clean
}

/**
 * Migrates persisted shortcut state to v2 (Decision 26):
 * Legacy v0/v1 19-key global bindings are intentionally NOT ported; only the
 * `enabled` boolean is carried forward, starting cleanly from DEFAULT_KEYMAP.
 */
export function migrateShortcutState(persistedState: unknown, version: number): PersistedShortcutStateV2 {
    const raw = (persistedState && typeof persistedState === 'object'
        ? persistedState
        : {}) as Record<string, unknown>
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true

    if (version < SHORTCUT_STORE_VERSION) {
        return {
            enabled,
            hintMode: 'always',
            overrides: {},
        }
    }

    return {
        enabled,
        hintMode: isValidHintMode(raw.hintMode) ? raw.hintMode : 'always',
        overrides: sanitizeShortcutOverrides(raw.overrides),
    }
}

const initialResolved = resolveKeymap({})

export const useShortcutStore = create<ShortcutStoreState>()(
    persist(
        (set, get) => ({
            enabled: true,
            hintMode: 'always',
            overrides: {},
            bindings: initialResolved.bindings,
            upgradeConflicts: initialResolved.upgradeConflicts,

            setEnabled: (enabled) => set({ enabled }),

            setHintMode: (hintMode) => set({ hintMode }),

            cycleHintMode: () => {
                const current = get().hintMode
                const idx = SHORTCUT_HINT_MODES.findIndex(item => item.id === current)
                const next = SHORTCUT_HINT_MODES[(idx + 1) % SHORTCUT_HINT_MODES.length].id
                set({ hintMode: next })
            },

            setOverride: (actionId, chord, resolution = 'replace') => {
                const result = applyKeymapOverride(get().overrides, actionId, chord, resolution)
                if (!result.ok) {
                    return { ok: false, conflicts: result.conflicts }
                }
                const resolved = resolveKeymap(result.overrides)
                set({
                    overrides: result.overrides,
                    bindings: resolved.bindings,
                    upgradeConflicts: resolved.upgradeConflicts,
                })
                return { ok: true, conflicts: result.conflicts }
            },

            clearOverride: (actionId) => {
                const result = applyKeymapOverride(get().overrides, actionId, null, 'replace')
                const resolved = resolveKeymap(result.overrides)
                set({
                    overrides: result.overrides,
                    bindings: resolved.bindings,
                    upgradeConflicts: resolved.upgradeConflicts,
                })
            },

            resetAction: (actionId, resolution = 'replace') => {
                const defaultChord = ACTION_BY_ID[actionId]?.defaultKey ?? null
                const result = applyKeymapOverride(get().overrides, actionId, defaultChord, resolution)
                if (!result.ok) {
                    return { ok: false, conflicts: result.conflicts }
                }
                const resolved = resolveKeymap(result.overrides)
                set({
                    overrides: result.overrides,
                    bindings: resolved.bindings,
                    upgradeConflicts: resolved.upgradeConflicts,
                })
                return { ok: true, conflicts: result.conflicts }
            },

            resetAll: () => {
                const resolved = resolveKeymap({})
                set({
                    overrides: {},
                    bindings: resolved.bindings,
                    upgradeConflicts: resolved.upgradeConflicts,
                })
            },
        }),
        {
            name: 'nai-blue-shortcuts',
            version: SHORTCUT_STORE_VERSION,
            storage: createJSONStorage(() => indexedDBStorage),
            migrate: (persistedState, version) => migrateShortcutState(persistedState, version),
            partialize: ({ enabled, hintMode, overrides }) => ({
                enabled,
                hintMode,
                overrides,
            }),
            merge: (persistedState, currentState) => {
                const raw = (persistedState && typeof persistedState === 'object'
                    ? persistedState
                    : {}) as Record<string, unknown>
                // Guard against backup restores that bypass persist.migrate and inject v0/v1 shapes.
                const hasLegacyBindingsOnly = 'bindings' in raw && !('overrides' in raw)
                const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : currentState.enabled
                const hintMode = isValidHintMode(raw.hintMode) ? raw.hintMode : currentState.hintMode
                const overrides = hasLegacyBindingsOnly ? {} : sanitizeShortcutOverrides(raw.overrides)
                const resolved = resolveKeymap(overrides)
                return {
                    ...currentState,
                    enabled,
                    hintMode,
                    overrides,
                    bindings: resolved.bindings,
                    upgradeConflicts: resolved.upgradeConflicts,
                }
            },
        },
    ),
)

export {
    ACTION_BY_ID,
    DEFAULT_ACTIONS,
    DEFAULT_KEYMAP,
    FIXED_SHORTCUTS,
    findKeymapConflicts,
    formatKeyChordDisplay,
    resolveKeymap,
    type ActionId,
    type ConflictResolution,
    type KeyChord,
    type ShortcutConflict,
    type ShortcutHintMode,
    type ShortcutOverrides,
}
