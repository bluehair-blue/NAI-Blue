/**
 * Simplified Opus V5 usage percentage & top-nav wallet summary formatter
 * ported from NovelAiV5UsageLimit (Plan section 5: simplify).
 *
 * Dependencies: novelai-api type definitions only.
 * Interacts with: AppShell top navigation wallet badge.
 * Why: displays live Anlas balance and V5 Opus free allowance percentage
 * concisely in the top-right slot without carrying over the legacy panel.
 */

import type { AnlasInfo, OpusGenerationUsage } from '@/services/novelai-api'

export function normalizeOpusV5UsagePercent(usage: OpusGenerationUsage | null): number | null {
    if (usage === null) return null
    if (usage.isNegative) return 0
    return Math.min(100, Math.max(0, usage.percent))
}

export function normalizeOpusV5PurchasedUsagePercent(usage: OpusGenerationUsage | null): number | null {
    const percent = usage?.purchasedPercent
    return percent === undefined || !Number.isFinite(percent)
        ? null
        : Math.min(400, Math.max(0, percent))
}

export interface WalletSummaryInput {
    readonly isVerified: boolean
    readonly anlas: AnlasInfo | null
    readonly tier: string | null
    readonly opusUsage: OpusGenerationUsage | null
}

export interface WalletSummary {
    readonly connected: boolean
    readonly anlasText: string
    readonly opusText: string | null
    readonly fullText: string
}

export function formatNavWalletSummary(input: WalletSummaryInput): WalletSummary {
    if (!input.isVerified) {
        return {
            connected: false,
            anlasText: 'Anlas 미연결',
            opusText: null,
            fullText: 'Anlas 미연결',
        }
    }

    const anlasText = input.anlas !== null
        ? `Anlas ${input.anlas.total.toLocaleString('ko-KR')}`
        : 'Anlas 확인 중'

    if (input.tier !== 'opus') {
        return {
            connected: true,
            anlasText,
            opusText: null,
            fullText: anlasText,
        }
    }

    const pct = normalizeOpusV5UsagePercent(input.opusUsage)
    const extraPct = normalizeOpusV5PurchasedUsagePercent(input.opusUsage)
    if (pct === null) {
        const opusText = 'Opus 미확인'
        return {
            connected: true,
            anlasText,
            opusText,
            fullText: `${anlasText} · ${opusText}`,
        }
    }

    const rounded = Math.round(pct)
    const extraSuffix = extraPct !== null && extraPct > 0 ? ` (+${Math.round(extraPct)}%)` : ''
    const opusText = `Opus ${rounded}%${extraSuffix}`
    return {
        connected: true,
        anlasText,
        opusText,
        fullText: `${anlasText} · ${opusText}`,
    }
}
