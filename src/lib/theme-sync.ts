/**
 * Browser-side theme sync-mirror reader/writer and DOM token applier.
 * Shared by `src/bootstrap.ts` (before first paint) and `src/stores/theme-store.ts`.
 */

import {
    clampBrightness,
    computeThemeTokens,
    type ResolvedThemeMode,
} from '@/domain/theme/brightness'
import {
    DEFAULT_SYNC_THEME_MIRROR,
    parseSyncThemeMirror,
    resolveThemeModePreference,
    serializeSyncThemeMirror,
    THEME_SYNC_MIRROR_KEY,
    type SyncThemeMirror,
    type ThemeMode,
} from '@/domain/theme/sync-mirror'

export function resolveThemeMode(theme: ThemeMode): ResolvedThemeMode {
    const prefersDark = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : true
    return resolveThemeModePreference(theme, prefersDark)
}

export function readSyncThemeMirror(): SyncThemeMirror | null {
    if (typeof window === 'undefined') return null
    try {
        return parseSyncThemeMirror(window.localStorage.getItem(THEME_SYNC_MIRROR_KEY))
    } catch {
        return null
    }
}

export function writeSyncThemeMirror(mirror: SyncThemeMirror): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(THEME_SYNC_MIRROR_KEY, serializeSyncThemeMirror(mirror))
    } catch {
        // Ignore storage quota or sandbox restrictions.
    }
}

export function applyThemeToDocument(
    theme: ThemeMode,
    lightBrightness: number,
    darkBrightness: number,
): void {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    const resolved = resolveThemeMode(theme)
    root.classList.toggle('dark', resolved === 'dark')

    const brightness = resolved === 'dark'
        ? clampBrightness(darkBrightness)
        : clampBrightness(lightBrightness)
    const tokens = computeThemeTokens(resolved, brightness)

    for (const [name, value] of Object.entries(tokens)) {
        root.style.setProperty(`--${name}`, value)
    }
}

export function applyBootThemeFromMirror(): SyncThemeMirror {
    const mirror = readSyncThemeMirror() ?? DEFAULT_SYNC_THEME_MIRROR
    applyThemeToDocument(mirror.theme, mirror.lightBrightness, mirror.darkBrightness)
    return mirror
}
