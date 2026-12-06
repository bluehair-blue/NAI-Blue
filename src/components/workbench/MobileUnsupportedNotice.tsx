import { Smartphone } from 'lucide-react'

export interface MobileUnsupportedNoticeProps {
    readonly title: string
    readonly reason: string
    readonly alternative?: string
}

/**
 * Shared Phase 11/13 slot rendered inside Data & Settings sections that are
 * unavailable on Android mobile due to OS sandbox or platform constraints (Decision 13 & 26).
 */
export function MobileUnsupportedNotice({
    title,
    reason,
    alternative,
}: MobileUnsupportedNoticeProps) {
    return (
        <div
            role="note"
            data-mobile-unsupported="true"
            className="nb-mobile-notice"
        >
            <div className="nb-mobile-notice-head">
                <Smartphone className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span>{title}</span>
            </div>
            <p className="nb-mobile-notice-reason">{reason}</p>
            {alternative && (
                <p className="nb-mobile-notice-alt">{alternative}</p>
            )}
        </div>
    )
}
