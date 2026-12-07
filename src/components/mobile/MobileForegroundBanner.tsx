/**
 * Mobile foreground-only generation banners (Phase 13, Decision 31):
 * - MobileStartForegroundNotice: clarifies foreground-only policy before starting production.
 * - MobileReturnResumeBanner: shown after returning from background or an interrupted shot,
 *   offering explicit 1-tap resume (or safe inspection notice for outcome_unknown).
 */

import { useSyncExternalStore } from 'react'
import { AlertTriangle, Info, Play, X } from 'lucide-react'
import '@/styles/mobile-workbench.css'
import { Button } from '@/components/ui/button'
import { MOBILE_FOREGROUND_COPY } from '@/domain/mobile/foreground-guard'
import { mobileForegroundCoordinator } from '@/services/mobile/mobile-foreground-coordinator'

export function MobileStartForegroundNotice({
    className = '',
}: {
    readonly className?: string
}) {
    return (
        <div
            role="note"
            className={`nb-m-fg-banner ${className}`.trim()}
            data-testid="mobile-start-foreground-notice"
        >
            <div className="nb-m-fg-head">
                <Info className="mt-0.5 h-4 w-4 shrink-0 nb-m-icon-info" aria-hidden="true" />
                <div className="nb-m-fg-copy">
                    <span className="nb-m-fg-title">{MOBILE_FOREGROUND_COPY.startBannerTitle}</span>
                    <span className="nb-m-fg-body">{MOBILE_FOREGROUND_COPY.startBannerBody}</span>
                </div>
            </div>
        </div>
    )
}

export function MobileReturnResumeBanner({
    onResume,
    className = '',
}: {
    readonly onResume?: () => void
    readonly className?: string
}) {
    const state = useSyncExternalStore(
        mobileForegroundCoordinator.subscribe,
        mobileForegroundCoordinator.getSnapshot,
        mobileForegroundCoordinator.getSnapshot,
    )

    if (!state.returnBannerVisible) return null

    const hasUnknown = state.outcomeUnknownIntent !== null
    const canResume = Boolean(onResume) || mobileForegroundCoordinator.hasResumablePausedRunner()
    const summary = state.backgroundPause
    const progressText = summary && summary.totalCount > 0
        ? `(${summary.doneCount} / ${summary.totalCount}장 완료)`
        : summary
            ? `(${summary.doneCount}장 완료)`
            : ''

    const handleResume = () => {
        if (onResume) {
            mobileForegroundCoordinator.dismissBanner()
            onResume()
            return
        }
        mobileForegroundCoordinator.resumePausedRunners()
    }

    return (
        <section
            role="status"
            aria-live="polite"
            data-tone="warning"
            className={`nb-m-fg-banner ${className}`.trim()}
            data-testid="mobile-return-resume-banner"
        >
            <div className="nb-m-fg-head">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 nb-m-icon-warning" aria-hidden="true" />
                <div className="nb-m-fg-copy">
                    <span className="nb-m-fg-title">
                        {hasUnknown
                            ? MOBILE_FOREGROUND_COPY.returnBannerUnknownTitle
                            : `${MOBILE_FOREGROUND_COPY.returnBannerTitle} ${progressText}`.trim()}
                    </span>
                    <span className="nb-m-fg-body">
                        {hasUnknown
                            ? MOBILE_FOREGROUND_COPY.returnBannerUnknownBody
                            : state.pendingIntent
                                ? '직전 1장의 응답을 확인하는 중이에요. 완료되면 이어서 생성할 수 있어요.'
                                : '이어서 생성할까요? 버튼을 누르면 남은 장수부터 다시 시작해요.'}
                    </span>
                    {state.notificationPermissionRequired && (
                        <span className="nb-m-fg-perm-hint">
                            {MOBILE_FOREGROUND_COPY.notificationPermissionHint}
                        </span>
                    )}
                </div>
            </div>

            <div className="nb-m-fg-actions">
                {!hasUnknown && canResume && (
                    <Button
                        type="button"
                        className="nb-m-touch-btn"
                        disabled={state.pendingIntent !== null}
                        onClick={handleResume}
                    >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        {MOBILE_FOREGROUND_COPY.resumeButton}
                    </Button>
                )}
                <Button
                    type="button"
                    variant="ghost"
                    className="nb-m-touch-btn"
                    onClick={() => mobileForegroundCoordinator.dismissBanner()}
                >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    닫기
                </Button>
            </div>
        </section>
    )
}
