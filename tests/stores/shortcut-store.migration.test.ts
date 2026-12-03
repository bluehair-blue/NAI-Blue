import { describe, expect, it } from 'vitest'
import {
    formatKeyChordDisplay,
    migrateShortcutState,
    sanitizeShortcutOverrides,
    SHORTCUT_STORE_VERSION,
} from '@/stores/shortcut-store'

describe('shortcut store v2 migration & sanitization', () => {
    it('does not port legacy v0/v1 19-key global bindings while preserving the enabled flag', () => {
        const legacyV1 = {
            enabled: false,
            bindings: {
                'navigate:main': { key: '1', ctrl: true, label: 'Ctrl+1', description: 'legacy' },
                'open:commandPalette': { key: 'k', ctrl: true, label: 'Ctrl+K', description: 'legacy' },
            },
        }

        const migrated = migrateShortcutState(legacyV1, 1)
        expect(migrated).toEqual({
            enabled: false,
            hintMode: 'always',
            overrides: {},
        })
    })

    it('preserves valid v2 overrides and hintMode while dropping unknown/legacy action IDs', () => {
        const persistedV2 = {
            enabled: true,
            hintMode: 'alt',
            overrides: {
                'zone.main': 'alt+m',
                'pager.prev': null,
                'navigate:main': 'Ctrl+1',
                'unknown.action': 'Ctrl+K',
            },
        }

        const migrated = migrateShortcutState(persistedV2, SHORTCUT_STORE_VERSION)
        expect(migrated.enabled).toBe(true)
        expect(migrated.hintMode).toBe('alt')
        expect(migrated.overrides).toEqual({
            'zone.main': 'Alt+M',
            'pager.prev': null,
        })
    })

    it('drops redundant overrides matching defaults and formats null chords safely', () => {
        expect(sanitizeShortcutOverrides({ 'zone.main': 'Alt+G', 'pager.next': 'Ctrl+ArrowRight' })).toEqual({})
        expect(formatKeyChordDisplay(null)).toBe('')
        expect(formatKeyChordDisplay('Ctrl+ArrowLeft')).toBe('Ctrl + ←')
    })
})
