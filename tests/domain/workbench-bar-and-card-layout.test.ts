import { describe, expect, it } from 'vitest'
import { CARD_VIEWPORT_MARGIN, placeAnchoredCard } from '@/domain/workbench/anchored-placement'
import { fitOverflowRow, type OverflowFitItem } from '@/domain/workbench/overflow-fit'

const bar = (items: readonly OverflowFitItem[], room: number) =>
    fitOverflowRow({ items, room, gap: 8, moreWidth: 36 })

describe('one-row bar', () => {
    const items: OverflowFitItem[] = [
        { key: 'mode', keep: 9, full: 120, compact: 100 },
        { key: 'search', keep: 5, full: 200, compact: 180 },
        { key: 'sort', keep: 0, full: 90, compact: 60 },
        { key: 'view', keep: 0, full: 90, compact: 60 },
    ]

    it('keeps everything when it fits exactly', () => {
        expect(bar(items, 524)).toEqual({ compact: false, hidden: [] })
    })

    it('drops shortcut badges before any control', () => {
        expect(bar(items, 523)).toEqual({ compact: true, hidden: [] })
        expect(bar(items, 424)).toEqual({ compact: true, hidden: [] })
    })

    it('moves the least important controls first, from the end of the row', () => {
        expect(bar(items, 423).hidden).toEqual(['view'])
        expect(bar(items, 340).hidden.toSorted()).toEqual(['sort', 'view'])
    })

    it('gives room freed by a wide control back to a narrower one', () => {
        expect(bar(items, 220).hidden.toSorted()).toEqual(['search', 'view'])
    })

    it('keeps a control being typed into while others leave', () => {
        const typing = items.map(item => item.key === 'sort' ? { ...item, keep: Number.POSITIVE_INFINITY } : item)
        expect(bar(typing, 110).hidden).not.toContain('sort')
    })

    it('never brings back controls that live in the menu and ignores controls hidden by CSS', () => {
        const withMenu: OverflowFitItem[] = [
            { key: 'a', keep: 0, full: 50, compact: 50 },
            { key: 'mobile', keep: 0, full: 0, compact: 0 },
            { key: 'rare', keep: 0, menuOnly: true },
        ]
        expect(bar(withMenu, 1000).hidden).toEqual(['rare'])
        expect(bar(withMenu, 60).hidden.toSorted()).toEqual(['a', 'rare'])
    })
})

describe('anchored card', () => {
    const anchorAt = (top: number, left: number) => ({ top, bottom: top + 30, left, right: left + 100 })
    const viewports = [[1600, 1000], [1366, 768], [1024, 768], [390, 844], [390, 420]] as const

    it.each(viewports)('stays inside %ix%i wherever its trigger is', (width, height) => {
        const card = { width: Math.min(460, width - 24), height: 900 }
        for (const align of ['start', 'end'] as const) {
            for (const top of [-50, 0, height / 2, height - 10, height + 80]) {
                for (const left of [-80, 0, width / 2, width - 40]) {
                    const placed = placeAnchoredCard({
                        anchor: anchorAt(top, left), card, align,
                        viewport: { top: 0, left: 0, width, height },
                    })
                    expect(placed.top).toBeGreaterThanOrEqual(CARD_VIEWPORT_MARGIN)
                    expect(placed.left).toBeGreaterThanOrEqual(CARD_VIEWPORT_MARGIN)
                    expect(placed.left + card.width).toBeLessThanOrEqual(width - CARD_VIEWPORT_MARGIN)
                    expect(placed.top + Math.min(card.height, placed.maxHeight))
                        .toBeLessThanOrEqual(height - CARD_VIEWPORT_MARGIN)
                }
            }
        }
    })

    it('opens on the roomier side and stays there while the card grows', () => {
        const viewport = { top: 0, left: 0, width: 1366, height: 768 }
        const anchor = anchorAt(560, 800)
        const opened = placeAnchoredCard({ anchor, viewport, card: { width: 460, height: 300 } })
        expect(opened.side).toBe('above')
        const grown = placeAnchoredCard({ anchor: anchorAt(200, 800), viewport, card: { width: 460, height: 700 }, side: 'above' })
        expect(grown.side).toBe('above')
        expect(grown.top).toBe(CARD_VIEWPORT_MARGIN)
    })

    it('follows a viewport shifted by an on-screen keyboard', () => {
        const placed = placeAnchoredCard({
            anchor: anchorAt(500, 20), card: { width: 360, height: 600 },
            viewport: { top: 120, left: 0, width: 390, height: 400 },
        })
        expect(placed.top).toBeGreaterThanOrEqual(132)
        expect(placed.top + placed.maxHeight).toBeLessThanOrEqual(508)
    })
})
