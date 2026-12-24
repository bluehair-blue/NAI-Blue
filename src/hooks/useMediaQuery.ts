import { useCallback, useSyncExternalStore } from 'react'

/** Follows a CSS media query, for behaviour that has to change at the same width as the stylesheet. */
export function useMediaQuery(query: string): boolean {
    const subscribe = useCallback((notify: () => void) => {
        const list = window.matchMedia(query)
        list.addEventListener('change', notify)
        return () => list.removeEventListener('change', notify)
    }, [query])
    return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false)
}
