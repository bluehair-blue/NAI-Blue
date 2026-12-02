import { describe, expect, it, vi } from 'vitest'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

describe('workbench focus registry', () => {
    it('routes zone jumps by slot, supports toggle-leave on repeat, and executes ActionId handlers', () => {
        const focusGallery = vi.fn()
        const focusProduction = vi.fn()
        const leaveProduction = vi.fn(() => true)
        const pagePrevRun = vi.fn(() => true)

        const unregGallery = workbenchFocusRegistry.registerZone({
            id: 'gallery',
            title: '이미지',
            slot: 'main',
            page: 'images',
            home: true,
            getElement: () => null,
            focus: focusGallery,
        })
        const unregProd = workbenchFocusRegistry.registerZone({
            id: 'production',
            title: '생산 팝업',
            slot: 'bottom',
            page: 'images',
            getElement: () => null,
            focus: focusProduction,
            leave: leaveProduction,
        })
        const unregPager = workbenchFocusRegistry.registerAction({
            actionId: 'pager.prev',
            blockId: 'center-pager',
            run: pagePrevRun,
        })

        try {
            workbenchFocusRegistry.setActivePage('images')
            expect(workbenchFocusRegistry.goToSlot('main', true)).toBe(true)
            expect(focusGallery).toHaveBeenCalledTimes(1)
            expect(workbenchFocusRegistry.getActiveZoneId()).toBe('gallery')

            // Center pager action runs when active zone is a center block (gallery)
            expect(workbenchFocusRegistry.executeAction('pager.prev', null)).toBe(true)
            expect(pagePrevRun).toHaveBeenCalledTimes(1)

            // Jump to production popup, then press again to toggle-close via leave()
            expect(workbenchFocusRegistry.goToSlot('bottom', true)).toBe(true)
            expect(focusProduction).toHaveBeenCalledTimes(1)
            expect(workbenchFocusRegistry.goToSlot('bottom', true)).toBe(true)
            expect(leaveProduction).toHaveBeenCalledTimes(1)
        } finally {
            unregPager()
            unregProd()
            unregGallery()
        }
    })
})
