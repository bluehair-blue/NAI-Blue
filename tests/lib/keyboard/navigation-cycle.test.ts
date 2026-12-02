import { describe, expect, it } from 'vitest'

import {
    getAdjacentNavigationRoute,
    getNavigationRouteByNumber,
    isNavigationPathActive,
    NAVIGATION_ITEMS,
    resolvePageIdFromPathname,
} from '@/components/shell/navigation-items'

describe('7-tab workbench navigation and Ctrl+PageDown/PageUp cycle', () => {
    const order = NAVIGATION_ITEMS.map(item => item.path)

    it('exposes the 7 workbench tabs in draft order without a separate production tab', () => {
        expect(NAVIGATION_ITEMS.map(item => item.id)).toEqual([
            'images',
            'presets',
            'characters',
            'tools',
            'stylelab',
            'data',
            'settings',
        ])
        expect(getNavigationRouteByNumber(1)).toBe('/')
        expect(getNavigationRouteByNumber(7)).toBe('/settings')
        expect(getNavigationRouteByNumber(8)).toBeNull()
    })

    it('steps through the 7 tabs in order and wraps at both ends', () => {
        expect(getAdjacentNavigationRoute(order[0], 'next')).toBe(order[1])
        expect(getAdjacentNavigationRoute(order[1], 'prev')).toBe(order[0])
        expect(getAdjacentNavigationRoute(order.at(-1)!, 'next')).toBe(order[0])
        expect(getAdjacentNavigationRoute(order[0], 'prev')).toBe(order.at(-1))
    })

    it('maps temporarily hosted legacy routes (/library, /trash, /r2) to their parent tab', () => {
        expect(resolvePageIdFromPathname('/library')).toBe('images')
        expect(resolvePageIdFromPathname('/trash')).toBe('data')
        expect(resolvePageIdFromPathname('/r2')).toBe('data')
        expect(isNavigationPathActive('/trash', NAVIGATION_ITEMS[5])).toBe(true)
        expect(getAdjacentNavigationRoute('/trash', 'next')).toBe('/settings')
    })
})
