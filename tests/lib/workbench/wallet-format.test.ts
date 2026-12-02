import { describe, expect, it } from 'vitest'
import {
    formatNavWalletSummary,
    normalizeOpusV5PurchasedUsagePercent,
    normalizeOpusV5UsagePercent,
} from '@/lib/workbench/wallet-format'

describe('workbench nav wallet formatter', () => {
    it('shows disconnected label when token is not verified', () => {
        expect(formatNavWalletSummary({
            isVerified: false,
            anlas: null,
            tier: null,
            opusUsage: null,
        })).toEqual({
            connected: false,
            anlasText: 'Anlas 미연결',
            opusText: null,
            fullText: 'Anlas 미연결',
        })
    })

    it('shows live Anlas and Opus V5 usage percentage including extra purchased usage', () => {
        const result = formatNavWalletSummary({
            isVerified: true,
            anlas: { fixed: 10000, purchased: 250, total: 10250 },
            tier: 'opus',
            opusUsage: {
                percent: 87.6,
                purchasedPercent: 120.2,
                isNegative: false,
                timeUntilNextPercent: 120,
            },
        })
        expect(result.fullText).toBe('Anlas 10,250 · Opus 88% (+120%)')
    })

    it('shows Opus 미확인 instead of a fake percentage when opusUsage is null', () => {
        const result = formatNavWalletSummary({
            isVerified: true,
            anlas: { fixed: 10000, purchased: 0, total: 10000 },
            tier: 'opus',
            opusUsage: null,
        })
        expect(result.fullText).toBe('Anlas 10,000 · Opus 미확인')
    })

    it('clamps negative usage to 0 and purchased usage to 400', () => {
        expect(normalizeOpusV5UsagePercent({ percent: 40, isNegative: true, timeUntilNextPercent: 0 })).toBe(0)
        expect(normalizeOpusV5PurchasedUsagePercent({ percent: 50, purchasedPercent: 999, isNegative: false, timeUntilNextPercent: 0 })).toBe(400)
    })
})
