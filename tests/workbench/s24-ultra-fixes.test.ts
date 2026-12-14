import { describe, expect, it } from 'vitest'
import { FastTagIndex, type RawTagEntry } from '@/domain/autocomplete/tag-index'
import { shouldSyncSlotDraftFromExternal } from '@/domain/workbench/prompt-flow'
import { resolveToastDurationMs } from '@/lib/toast'

describe('s24-ultra real-device fixes', () => {
    it('ranks high-popularity count/word girl tags ahead of girls\' frontline for "girl"', () => {
        const entries: RawTagEntry[] = [
            { label: '1girl', value: '1girl', count: 4_420_118, type: 'general' },
            { label: 'multiple girls', value: 'multiple girls', count: 987_082, type: 'general' },
            { label: '2girls', value: '2girls', count: 676_379, type: 'general' },
            { label: '3girls', value: '3girls', count: 152_402, type: 'general' },
            { label: 'horse girl', value: 'horse girl', count: 105_478, type: 'general' },
            { label: 'cat girl', value: 'cat girl', count: 80_365, type: 'general' },
            { label: "girls' frontline", value: "girls' frontline", count: 61_218, type: 'copyright' },
            { label: 'girls und panzer', value: 'girls und panzer', count: 59_806, type: 'copyright' },
            { label: 'girl on top', value: 'girl on top', count: 49_437, type: 'general' },
            { label: 'long hair', value: 'long hair', count: 3_600_000, type: 'general' },
            { label: 'hair ornament', value: 'hair ornament', count: 600_000, type: 'general' },
            { label: 'hat', value: 'hat', count: 400_000, type: 'general' },
            { label: 'solo', value: 'solo', count: 3_500_000, type: 'general' },
            { label: 'solo focus', value: 'solo focus', count: 200_000, type: 'general' },
            { label: 'blue eyes', value: 'blue eyes', count: 1_500_000, type: 'general' },
            { label: 'blue hair', value: 'blue hair', count: 1_000_000, type: 'general' },
            { label: 'light blue hair', value: 'light blue hair', count: 200_000, type: 'general' },
        ]
        const index = new FastTagIndex(entries)

        const girlResults = index.search('girl', 10).map(m => m.label)
        expect(girlResults[0]).toBe('1girl')
        expect(girlResults.indexOf('2girls')).toBeLessThan(girlResults.indexOf("girls' frontline"))
        expect(girlResults.indexOf('multiple girls')).toBeLessThan(girlResults.indexOf("girls' frontline"))

        // 2-char queries keep prefix matches ahead of word/substring matches
        const haResults = index.search('ha', 5).map(m => m.label)
        expect(haResults[0]).toBe('hair ornament')
        expect(haResults.indexOf('hat')).toBeLessThan(haResults.indexOf('long hair'))

        // Exact matches stay #1
        expect(index.search('solo', 5)[0]?.label).toBe('solo')

        // Normal prefix queries keep high-popularity prefix matches on top
        const blueResults = index.search('blue', 5).map(m => m.label)
        expect(blueResults[0]).toBe('blue eyes')
        expect(blueResults[1]).toBe('blue hair')

        // High-popularity word-boundary tags (`long hair` 3.6M) intentionally outrank niche prefix tags (`hair ornament` 600K)
        const hairResults = index.search('hair', 5).map(m => m.label)
        expect(hairResults[0]).toBe('long hair')
        expect(hairResults).toContain('hair ornament')
    })

    it('preserves trailing commas, spaces, and blank lines in live prompt slot drafts', () => {
        expect(shouldSyncSlotDraftFromExternal('1girl,', '1girl')).toBe(false)
        expect(shouldSyncSlotDraftFromExternal('1girl, ', '1girl')).toBe(false)
        expect(shouldSyncSlotDraftFromExternal('1girl ', '1girl')).toBe(false)
        expect(shouldSyncSlotDraftFromExternal('1girl, blue hair, ', '1girl, blue hair')).toBe(false)
        expect(shouldSyncSlotDraftFromExternal('1girl\n', '1girl\n')).toBe(false)

        // External mutations (undo, scene switch, preset unpack) still sync cleanly
        expect(shouldSyncSlotDraftFromExternal('1girl, ', '1boy')).toBe(true)
        expect(shouldSyncSlotDraftFromExternal('1girl, ', '')).toBe(true)
        expect(shouldSyncSlotDraftFromExternal('', '1girl')).toBe(true)
    })

    it('keeps default and destructive error toasts visible for at least 5 seconds', () => {
        expect(resolveToastDurationMs({})).toBe(5000)
        expect(resolveToastDurationMs({ variant: 'destructive' })).toBe(6500)
        expect(resolveToastDurationMs({ variant: 'destructive', onAction: () => undefined })).toBe(8000)
        expect(resolveToastDurationMs({ onUndo: () => undefined })).toBe(7000)
        expect(resolveToastDurationMs({ duration: 9000 })).toBe(9000)
    })
})
