import type { ChannelTokenBreakdown } from '@/domain/tokenizer/types'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'

export interface TokenGaugeBarProps {
    readonly breakdown: ChannelTokenBreakdown | null
    readonly loading?: boolean
    readonly onOpenDetails: () => void
    readonly showShortcutBadge?: boolean
}

export function TokenGaugeBar({
    breakdown,
    loading = false,
    onOpenDetails,
    showShortcutBadge = false,
}: TokenGaugeBarProps) {
    const total = breakdown?.totalTokens ?? 0
    const max = breakdown?.maxTokens ?? null
    const status = breakdown?.status ?? 'unknown'
    const fillPct = max && max > 0 ? Math.min(100, Math.round((total / max) * 100)) : 0
    const approxPrefix = breakdown?.classification === 'estimated' ? '~' : ''

    const labelText = loading && !breakdown
        ? '토큰 계산 중…'
        : max !== null
            ? `토큰 ${approxPrefix}${total.toLocaleString('ko-KR')} / ${max.toLocaleString('ko-KR')}`
            : `토큰 ${approxPrefix}${total.toLocaleString('ko-KR')}`

    return (
        <button
            type="button"
            className="nb-token-gauge"
            data-status={status}
            onClick={onOpenDetails}
            title="클릭하거나 Alt+T를 눌러 부품별 토큰 분해를 확인하세요"
        >
            <span className="nb-token-gauge-label">
                <span>{labelText}</span>
                {status === 'over' && (
                    <span className="nb-token-gauge-tag">한도 초과</span>
                )}
                {status === 'warn' && (
                    <span className="nb-token-gauge-tag">한도 근접</span>
                )}
            </span>
            <span className="nb-token-bar-track" aria-hidden="true">
                <span className="nb-token-bar-fill" style={{ width: `${fillPct}%` }} />
            </span>
            {showShortcutBadge && <ShortcutBadge actionId="editor.tokenDetails" zoneOnly="editor" />}
        </button>
    )
}
