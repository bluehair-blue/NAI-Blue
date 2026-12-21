/**
 * Pure theme sync-mirror schema shared between early boot (`bootstrap.ts`)
 * and runtime persistence (`theme-store.ts`) to prevent key/format drift.
 */

import { clampBrightness, DEFAULT_THEME_BRIGHTNESS, type ResolvedThemeMode } from './brightness'

export type ThemeMode = 'light' | 'dark' | 'system'

export const THEME_SYNC_MIRROR_KEY = 'nai-blue-theme-sync-v1'

export interface SyncThemeMirror {
    readonly theme: ThemeMode
    readonly lightBrightness: number
    readonly darkBrightness: number
}

export const DEFAULT_SYNC_THEME_MIRROR: SyncThemeMirror = Object.freeze({
    theme: 'dark',
    lightBrightness: DEFAULT_THEME_BRIGHTNESS,
    darkBrightness: DEFAULT_THEME_BRIGHTNESS,
})

export function isThemeMode(value: unknown): value is ThemeMode {
    return value === 'light' || value === 'dark' || value === 'system'
}

export function resolveThemeModePreference(theme: ThemeMode, prefersDark: boolean): ResolvedThemeMode {
    if (theme === 'system') return prefersDark ? 'dark' : 'light'
    return theme
}

export function parseSyncThemeMirror(raw: string | null): SyncThemeMirror | null {
    if (!raw) return null
    try {
        const parsed = JSON.parse(raw) as Partial<SyncThemeMirror> | null
        if (!parsed || typeof parsed !== 'object') return null
        return {
            theme: isThemeMode(parsed.theme) ? parsed.theme : DEFAULT_SYNC_THEME_MIRROR.theme,
            lightBrightness: clampBrightness(parsed.lightBrightness ?? DEFAULT_THEME_BRIGHTNESS),
            darkBrightness: clampBrightness(parsed.darkBrightness ?? DEFAULT_THEME_BRIGHTNESS),
        }
    } catch {
        return null
    }
}

export function serializeSyncThemeMirror(mirror: SyncThemeMirror): string {
    return JSON.stringify({
        theme: isThemeMode(mirror.theme) ? mirror.theme : DEFAULT_SYNC_THEME_MIRROR.theme,
        lightBrightness: clampBrightness(mirror.lightBrightness),
        darkBrightness: clampBrightness(mirror.darkBrightness),
    })
}
