import { describe, expect, it } from 'vitest'
import {
    DEFAULT_SYNC_THEME_MIRROR,
    parseSyncThemeMirror,
    resolveThemeModePreference,
    serializeSyncThemeMirror,
    THEME_SYNC_MIRROR_KEY,
} from '@/domain/theme/sync-mirror'

describe('theme sync mirror schema', () => {
    it('round-trips valid theme mirror payloads and clamps brightness', () => {
        const serialized = serializeSyncThemeMirror({
            theme: 'light',
            lightBrightness: 140,
            darkBrightness: -10,
        })
        expect(THEME_SYNC_MIRROR_KEY).toBe('nai-blue-theme-sync-v1')
        expect(parseSyncThemeMirror(serialized)).toEqual({
            theme: 'light',
            lightBrightness: 100,
            darkBrightness: 0,
        })
    })

    it('falls back safely on malformed or partial payloads', () => {
        expect(parseSyncThemeMirror(null)).toBeNull()
        expect(parseSyncThemeMirror('{broken')).toBeNull()
        expect(parseSyncThemeMirror(JSON.stringify({ theme: 'unknown' }))).toEqual(DEFAULT_SYNC_THEME_MIRROR)
    })

    it('resolves system theme against prefersDark', () => {
        expect(resolveThemeModePreference('system', true)).toBe('dark')
        expect(resolveThemeModePreference('system', false)).toBe('light')
        expect(resolveThemeModePreference('light', true)).toBe('light')
        expect(resolveThemeModePreference('dark', false)).toBe('dark')
    })
})
