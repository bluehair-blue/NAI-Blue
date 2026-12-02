import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import {
    clampBrightness,
    computeThemeTokens,
    DEFAULT_THEME_BRIGHTNESS,
    type ResolvedThemeMode,
} from '@/domain/theme/brightness'

export type ThemeMode = 'light' | 'dark' | 'system'

const SYNC_MIRROR_KEY = 'nai-blue-theme-sync-v1'

interface SyncThemeMirror {
    theme: ThemeMode
    lightBrightness: number
    darkBrightness: number
}

interface ThemeState {
    theme: ThemeMode
    resolvedTheme: ResolvedThemeMode
    lightBrightness: number
    darkBrightness: number
    setTheme: (theme: ThemeMode) => void
    setLightBrightness: (brightness: number) => void
    setDarkBrightness: (brightness: number) => void
    setActiveBrightness: (brightness: number) => void
    resetBrightness: (mode?: ResolvedThemeMode) => void
}

function readSyncMirror(): SyncThemeMirror | null {
    if (typeof window === 'undefined') return null
    try {
        const raw = window.localStorage.getItem(SYNC_MIRROR_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<SyncThemeMirror>
        const theme: ThemeMode = parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
            ? parsed.theme
            : 'dark'
        return {
            theme,
            lightBrightness: clampBrightness(parsed.lightBrightness ?? DEFAULT_THEME_BRIGHTNESS),
            darkBrightness: clampBrightness(parsed.darkBrightness ?? DEFAULT_THEME_BRIGHTNESS),
        }
    } catch {
        return null
    }
}

function writeSyncMirror(mirror: SyncThemeMirror): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(SYNC_MIRROR_KEY, JSON.stringify(mirror))
    } catch {
        // Ignore storage quota or sandbox restrictions.
    }
}

export function resolveThemeMode(theme: ThemeMode): ResolvedThemeMode {
    if (theme === 'system') {
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
        }
        return 'dark'
    }
    return theme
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

const initialMirror = readSyncMirror()
const initialTheme: ThemeMode = initialMirror?.theme ?? 'dark'
const initialLightBrightness = initialMirror?.lightBrightness ?? DEFAULT_THEME_BRIGHTNESS
const initialDarkBrightness = initialMirror?.darkBrightness ?? DEFAULT_THEME_BRIGHTNESS

// Apply synchronously before first paint so customized brightness never flashes defaults.
applyThemeToDocument(initialTheme, initialLightBrightness, initialDarkBrightness)

export const useThemeStore = create<ThemeState>()(
    persist(
        (set, get) => ({
            theme: initialTheme,
            resolvedTheme: resolveThemeMode(initialTheme),
            lightBrightness: initialLightBrightness,
            darkBrightness: initialDarkBrightness,
            setTheme: (theme) => {
                const { lightBrightness, darkBrightness } = get()
                const resolvedTheme = resolveThemeMode(theme)
                set({ theme, resolvedTheme })
                writeSyncMirror({ theme, lightBrightness, darkBrightness })
                applyThemeToDocument(theme, lightBrightness, darkBrightness)
            },
            setLightBrightness: (brightness) => {
                const next = clampBrightness(brightness)
                const { theme, darkBrightness } = get()
                set({ lightBrightness: next })
                writeSyncMirror({ theme, lightBrightness: next, darkBrightness })
                applyThemeToDocument(theme, next, darkBrightness)
            },
            setDarkBrightness: (brightness) => {
                const next = clampBrightness(brightness)
                const { theme, lightBrightness } = get()
                set({ darkBrightness: next })
                writeSyncMirror({ theme, lightBrightness, darkBrightness: next })
                applyThemeToDocument(theme, lightBrightness, next)
            },
            setActiveBrightness: (brightness) => {
                const resolved = resolveThemeMode(get().theme)
                if (resolved === 'dark') get().setDarkBrightness(brightness)
                else get().setLightBrightness(brightness)
            },
            resetBrightness: (mode) => {
                const target = mode ?? resolveThemeMode(get().theme)
                if (target === 'dark') get().setDarkBrightness(DEFAULT_THEME_BRIGHTNESS)
                else get().setLightBrightness(DEFAULT_THEME_BRIGHTNESS)
            },
        }),
        {
            name: 'nai-blue-theme',
            storage: createJSONStorage(() => indexedDBStorage),
            partialize: ({ theme, lightBrightness, darkBrightness }) => ({
                theme,
                lightBrightness,
                darkBrightness,
            }),
            merge: (persistedState, currentState) => {
                const raw = (persistedState && typeof persistedState === 'object'
                    ? persistedState
                    : {}) as Partial<ThemeState>
                const theme: ThemeMode = raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
                    ? raw.theme
                    : currentState.theme
                const lightBrightness = clampBrightness(raw.lightBrightness ?? currentState.lightBrightness)
                const darkBrightness = clampBrightness(raw.darkBrightness ?? currentState.darkBrightness)
                return {
                    ...currentState,
                    theme,
                    resolvedTheme: resolveThemeMode(theme),
                    lightBrightness,
                    darkBrightness,
                }
            },
            onRehydrateStorage: () => (state) => {
                if (state) {
                    writeSyncMirror({
                        theme: state.theme,
                        lightBrightness: state.lightBrightness,
                        darkBrightness: state.darkBrightness,
                    })
                    applyThemeToDocument(state.theme, state.lightBrightness, state.darkBrightness)
                }
            },
        },
    ),
)

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        const { theme, lightBrightness, darkBrightness } = useThemeStore.getState()
        if (theme === 'system') {
            useThemeStore.setState({ resolvedTheme: resolveThemeMode(theme) })
            applyThemeToDocument(theme, lightBrightness, darkBrightness)
        }
    })
}
