import { useCallback } from 'react'
import { normalizeKeyboardEvent } from '@/domain/shortcuts/normalize'
import type { ActionId } from '@/domain/shortcuts/types'
import { useShortcutStore } from '@/stores/shortcut-store'

/**
 * Tells which of the given actions a keydown inside a panel stands for, following the user's own keys.
 * For panels that also live in a dialog, where the global dispatcher stands down.
 */
export function useActionKey(): (event: React.KeyboardEvent, actionIds: readonly ActionId[]) => ActionId | null {
    const bindings = useShortcutStore(state => state.bindings)
    const enabled = useShortcutStore(state => state.enabled)
    return useCallback((event, actionIds) => {
        // Keys pressed in an open select list or dialog bubble here through React although they belong there.
        if (!enabled || event.repeat || !event.currentTarget.contains(event.target as Node)) return null
        const chord = normalizeKeyboardEvent(event.nativeEvent)
        return chord === null ? null : actionIds.find(id => bindings[id] === chord) ?? null
    }, [bindings, enabled])
}

export const EDITOR_STEP_ACTIONS = ['editor.step1', 'editor.step2', 'editor.step3', 'editor.step4', 'editor.step5'] as const
