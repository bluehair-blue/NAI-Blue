import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/indexed-db', () => {
    const memory = new Map<string, string>()
    return {
        indexedDBStorage: {
            getItem: async (name: string) => memory.get(name) ?? null,
            setItem: async (name: string, value: string) => { memory.set(name, value) },
            removeItem: async (name: string) => { memory.delete(name) },
        },
    }
})

import {
    DEFAULT_KEYMAP,
    findKeymapConflicts,
    useShortcutStore,
} from '@/stores/shortcut-store'

describe('shortcut store v2 overrides & conflict resolution', () => {
    beforeEach(() => {
        useShortcutStore.getState().resetAll()
    })

    it('detects overlapping action conflicts and supports replace resolution', () => {
        const conflicts = findKeymapConflicts('gallery.toggleView', 'I', {})
        expect(conflicts.some(c => c.kind === 'action' && c.targetActionId === 'gallery.toggleMode')).toBe(true)

        const result = useShortcutStore.getState().setOverride('gallery.toggleView', 'I', 'replace')
        expect(result.ok).toBe(true)

        const { bindings } = useShortcutStore.getState()
        expect(bindings['gallery.toggleView']).toBe('I')
        expect(bindings['gallery.toggleMode']).toBeNull()
    })

    it('supports swap (맞바꾸기) conflict resolution between two customizable actions', () => {
        const result = useShortcutStore.getState().setOverride('gallery.toggleView', 'I', 'swap')
        expect(result.ok).toBe(true)

        const { bindings } = useShortcutStore.getState()
        expect(bindings['gallery.toggleView']).toBe('I')
        expect(bindings['gallery.toggleMode']).toBe('V')
    })

    it('rejects blocked or reserved keys without mutating overrides', () => {
        const blocked = useShortcutStore.getState().setOverride('zone.main', 'Tab')
        expect(blocked.ok).toBe(false)
        expect(useShortcutStore.getState().bindings['zone.main']).toBe('Alt+G')

        const reserved = useShortcutStore.getState().setOverride('gallery.toggleView', '3')
        expect(reserved.ok).toBe(false)
        expect(useShortcutStore.getState().bindings['gallery.toggleView']).toBe('V')
    })

    it('clears a single action to null without disturbing other actions', () => {
        useShortcutStore.getState().clearOverride('gallery.toggleView')
        const { bindings, overrides } = useShortcutStore.getState()
        expect(bindings['gallery.toggleView']).toBeNull()
        expect(overrides['gallery.toggleView']).toBeNull()
        expect(bindings['gallery.toggleMode']).toBe('I')
    })

    it('resets a single action or all actions cleanly back to DEFAULT_KEYMAP', () => {
        useShortcutStore.getState().setOverride('gallery.toggleView', 'U')
        useShortcutStore.getState().resetAction('gallery.toggleView')
        expect(useShortcutStore.getState().bindings['gallery.toggleView']).toBe('V')
        expect(useShortcutStore.getState().overrides).toEqual({})

        useShortcutStore.getState().setOverride('pager.prev', 'Alt+ArrowLeft')
        useShortcutStore.getState().resetAll()
        expect(useShortcutStore.getState().bindings).toEqual(DEFAULT_KEYMAP)
    })
})
