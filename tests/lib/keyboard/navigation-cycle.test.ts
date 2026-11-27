import { describe, expect, it } from 'vitest'

import {
    getAdjacentNavigationRoute,
    NAVIGATION_ITEMS,
    NAVIGATION_SHORTCUT_ROUTES,
} from '@/components/shell/navigation-items'

describe('Ctrl+PageDown/PageUp navigation cycle', () => {
    const order = NAVIGATION_ITEMS.map(item => item.path)

    it('steps through the menu in order and wraps at both ends', () => {
        expect(getAdjacentNavigationRoute(order[0], 'next')).toBe(order[1])
        expect(getAdjacentNavigationRoute(order[1], 'prev')).toBe(order[0])
        expect(getAdjacentNavigationRoute(order.at(-1)!, 'next')).toBe(order[0])
        expect(getAdjacentNavigationRoute(order[0], 'prev')).toBe(order.at(-1))
    })

    it('resolves a nested path to its menu entry', () => {
        expect(getAdjacentNavigationRoute('/library/abc', 'next')).toBe(order[order.indexOf('/library') + 1])
    })

    it('starts from the menu ends on routes outside the menu', () => {
        expect(getAdjacentNavigationRoute('/', 'next')).toBe(order[0])
        expect(getAdjacentNavigationRoute('/', 'prev')).toBe(order.at(-1))
    })

    it('derives direct navigation shortcuts from the same menu definition', () => {
        expect(NAVIGATION_SHORTCUT_ROUTES).toEqual({
            'navigate:tools': '/tools',
            'navigate:library': '/library',
            'navigate:web': '/web',
            'navigate:settings': '/settings',
        })
    })
})
