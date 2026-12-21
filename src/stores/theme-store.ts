import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import {
    clampBrightness,
    DEFAULT_THEME_BRIGHTNESS,
    type ResolvedThemeMode,
} from '@/domain/theme/brightness'
import { isThemeMode, type ThemeMode } from '@/domain/theme/sync-mirror'
import {
    applyThemeToDocument,
    readSyncThemeMirror,
    resolveThemeMode,
    writeSyncThemeMirror,
} from '@/lib/theme-sync'

export type { ThemeMode }
export { applyThemeToDocument, resolveThemeMode }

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

const initialMirror = readSyncThemeMirror()
const initialTheme: ThemeMode = initialMirror?.theme ?? 'dark'
const initialLightBrightness = initialMirror?.lightBrightness ?? DEFAULT_THEME_BRIGHTNESS
const initialDarkBrightness = initialMirror?.darkBrightness ?? DEFAULT_THEME_BRIGHTNESS

// Apply synchronously on module load so customized brightness never flashes defaults.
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
                writeSyncThemeMirror({ theme, lightBrightness, darkBrightness })
                applyThemeToDocument(theme, lightBrightness, darkBrightness)
            },
            setLightBrightness: (brightness) => {
                const next = clampBrightness(brightness)
                const { theme, darkBrightness } = get()
                set({ lightBrightness: next })
                writeSyncThemeMirror({ theme, lightBrightness: next, darkBrightness })
                applyThemeToDocument(theme, next, darkBrightness)
            },
            setDarkBrightness: (brightness) => {
                const next = clampBrightness(brightness)
                const { theme, lightBrightness } = get()
                set({ darkBrightness: next })
                writeSyncThemeMirror({ theme, lightBrightness, darkBrightness: next })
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
                const hasPersistedObject = Boolean(persistedState && typeof persistedState === 'object')
                const raw = (hasPersistedObject ? persistedState : {}) as Partial<ThemeState>
                // When rehydrating a persisted record (e.g. legacy backup lacking brightness fields),
                // fall back to clean defaults rather than leaking pre-restore localStorage mirror values.
                const theme: ThemeMode = isThemeMode(raw.theme)
                    ? raw.theme
                    : (hasPersistedObject ? 'dark' : currentState.theme)
                const lightBrightness = clampBrightness(
                    raw.lightBrightness ?? (hasPersistedObject ? DEFAULT_THEME_BRIGHTNESS : currentState.lightBrightness),
                )
                const darkBrightness = clampBrightness(
                    raw.darkBrightness ?? (hasPersistedObject ? DEFAULT_THEME_BRIGHTNESS : currentState.darkBrightness),
                )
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
                    writeSyncThemeMirror({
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
