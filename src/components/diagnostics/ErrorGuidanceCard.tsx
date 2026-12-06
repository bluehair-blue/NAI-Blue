import { useState } from 'react'
import { useInRouterContext, useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { AlertCircle, AlertTriangle, ArrowRight, Check, ClipboardCopy, Info, RotateCcw, X } from 'lucide-react'
import '@/styles/error-guidance.css'
import { Button } from '@/components/ui/button'
import type { DiagnosticEvent } from '@/domain/diagnostics/types'
import {
    isNovelAiCorrelationEvent,
    resolveErrorGuidance,
    type ErrorGuidance,
    type ErrorGuidanceActionTarget,
} from '@/domain/diagnostics/error-guidance'
import { buildDataSectionUrl, buildSettingsSectionUrl } from '@/domain/workbench/section-routes'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

export interface ErrorGuidanceTechnicalDetails {
    readonly code?: string | null
    readonly category?: string | null
    readonly operation?: string | null
    readonly stage?: string | null
    readonly httpStatus?: number | null
    readonly correlationId?: string | null
    readonly isNovelAiCorrelation?: boolean
    readonly occurredAt?: string | null
    readonly redactedDeveloperMessage?: string | null
    readonly redactedCauseChain?: DiagnosticEvent['redactedCauseChain']
    readonly recentBreadcrumbs?: DiagnosticEvent['recentBreadcrumbs']
}

export interface ErrorGuidanceCardProps {
    readonly event?: DiagnosticEvent | null
    readonly guidance?: ErrorGuidance
    readonly technicalDetails?: ErrorGuidanceTechnicalDetails
    readonly severity?: DiagnosticEvent['severity']
    readonly variant?: 'full' | 'compact'
    /** Set true on immediate live error surfaces (e.g. RescueScreen, Smart Tools inline card) to announce via ARIA live region. */
    readonly live?: boolean
    /** Set true when rendered outside React Router (e.g. RescueScreen). */
    readonly standalone?: boolean
    readonly onRetry?: () => void
    readonly onDismiss?: () => void
    /** Optional override for jump targets; return true to consume the action. */
    readonly onAction?: (target: ErrorGuidanceActionTarget) => boolean | void
    readonly className?: string
    readonly testId?: string
}

interface RouterActionButtonProps {
    readonly target: ErrorGuidanceActionTarget
    readonly label: string
    readonly onRetry?: () => void
    readonly onAction?: (target: ErrorGuidanceActionTarget) => boolean | void
}

function RouterGuidanceActionButton({
    target,
    label,
    onRetry,
    onAction,
}: RouterActionButtonProps) {
    const navigate = useNavigate()
    const { pathname, search } = useLocation()
    const openProduction = useWorkbenchShellStore(state => state.openProduction)
    const closeSheet = useWorkbenchShellStore(state => state.closeSheet)

    const handleClick = () => {
        if (onAction?.(target) === true) return
        switch (target) {
            case 'settings-account':
                navigate(buildSettingsSectionUrl('account', search))
                return
            case 'settings-storage':
                navigate(buildSettingsSectionUrl('storage', search))
                return
            case 'settings-general':
                navigate(buildSettingsSectionUrl('general', search))
                return
            case 'data-backup':
                navigate(buildDataSectionUrl('backup', search))
                return
            case 'data-r2':
                navigate(buildDataSectionUrl('r2', search))
                return
            case 'data-info':
                navigate(buildDataSectionUrl('info', search))
                return
            case 'data-logs':
                navigate(buildDataSectionUrl('logs', search))
                return
            case 'production-popup':
                closeSheet()
                openProduction()
                if (pathname !== '/') navigate(search ? `/${search}` : '/')
                return
            case 'resume-queue':
                if (onRetry) {
                    onRetry()
                    return
                }
                closeSheet()
                openProduction()
                if (pathname !== '/') navigate(search ? `/${search}` : '/')
                return
            case 'retry':
                onRetry?.()
                return
        }
    }

    if (target === 'retry' && !onRetry) {
        return null
    }
    if (
        target === 'data-logs'
        && pathname === '/data'
        && new URLSearchParams(search).get('section') === 'logs'
        && !onAction
    ) {
        return null
    }

    const Icon = target === 'retry' || target === 'resume-queue' ? RotateCcw : ArrowRight
    return (
        <Button type="button" size="sm" variant="default" onClick={handleClick}>
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {label}
        </Button>
    )
}

export function ErrorGuidanceCard({
    event = null,
    guidance: explicitGuidance,
    technicalDetails,
    severity,
    variant = 'full',
    live = false,
    standalone = false,
    onRetry,
    onDismiss,
    onAction,
    className = '',
    testId,
}: ErrorGuidanceCardProps) {
    const { t } = useTranslation()
    const inRouter = useInRouterContext()
    const [copiedCorr, setCopiedCorr] = useState(false)

    const guidance = explicitGuidance ?? (event ? resolveErrorGuidance(event) : null)
    if (!guidance) return null

    const effectiveSeverity: DiagnosticEvent['severity'] = severity ?? event?.severity ?? 'error'
    const code = technicalDetails?.code ?? event?.code ?? null
    const category = technicalDetails?.category ?? event?.category ?? null
    const operation = technicalDetails?.operation ?? event?.operation ?? null
    const stage = technicalDetails?.stage ?? event?.stage ?? null
    const httpStatus = technicalDetails?.httpStatus ?? event?.httpStatus ?? null
    const correlationId = technicalDetails?.correlationId ?? event?.correlationId ?? null
    const occurredAt = technicalDetails?.occurredAt ?? event?.occurredAt ?? null
    const redactedDeveloperMessage = technicalDetails?.redactedDeveloperMessage ?? event?.redactedDeveloperMessage ?? null
    const redactedCauseChain = technicalDetails?.redactedCauseChain ?? event?.redactedCauseChain ?? []
    const recentBreadcrumbs = technicalDetails?.recentBreadcrumbs ?? event?.recentBreadcrumbs ?? []

    const showNovelAiCorrelation = Boolean(
        correlationId
        && (
            (event && isNovelAiCorrelationEvent(event))
            || technicalDetails?.isNovelAiCorrelation === true
            || guidance.supportCorrelationHint === true
        ),
    )

    const hasTechnicalDetails = Boolean(
        event?.eventId
        || code
        || httpStatus
        || operation
        || stage
        || correlationId
        || redactedDeveloperMessage
        || redactedCauseChain.length > 0
        || recentBreadcrumbs.length > 0,
    )

    const handleCopyCorrelation = async () => {
        if (!correlationId || typeof navigator === 'undefined' || !navigator.clipboard) return
        try {
            await navigator.clipboard.writeText(correlationId)
            setCopiedCorr(true)
            window.setTimeout(() => setCopiedCorr(false), 1800)
        } catch {
            // Clipboard permission denied — user can still select monospace text directly.
        }
    }

    const SeverityIcon = effectiveSeverity === 'info'
        ? Info
        : effectiveSeverity === 'warning'
            ? AlertTriangle
            : AlertCircle

    const actionLabel = t(guidance.action.labelKey, guidance.action.label)

    return (
        <section
            className={`nb-err-card ${className}`.trim()}
            data-variant={variant}
            data-severity={effectiveSeverity}
            data-guidance-key={guidance.key}
            data-testid={testId}
            role={live ? (effectiveSeverity === 'info' ? 'status' : 'alert') : undefined}
        >
            <div className="nb-err-head">
                <SeverityIcon className="nb-err-icon h-4 w-4" aria-hidden="true" />
                <div className="nb-err-head-text">
                    <h4 className="nb-err-title">{t(guidance.titleKey, guidance.title)}</h4>
                    <p className="nb-err-cause">{t(guidance.causeKey, guidance.cause)}</p>
                </div>
            </div>

            {guidance.steps.length > 0 && (
                <ol className="nb-err-steps">
                    {guidance.steps.map(step => (
                        <li key={step.key}>{t(step.key, step.text)}</li>
                    ))}
                </ol>
            )}

            {showNovelAiCorrelation && correlationId && (
                <div className="nb-err-corr" data-testid="error-guidance-correlation-id">
                    <span className="nb-err-corr-label">
                        {t('errorGuidance.correlationIdLabel', '상관 ID (x-correlation-id)')}
                    </span>
                    <code className="nb-err-corr-value">{correlationId}</code>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="ml-auto h-7 px-2 text-xs"
                        onClick={() => { void handleCopyCorrelation() }}
                    >
                        {copiedCorr ? (
                            <>
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                {t('common.copied', '복사됨')}
                            </>
                        ) : (
                            <>
                                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                                {t('common.copy', '복사')}
                            </>
                        )}
                    </Button>
                </div>
            )}

            {(!standalone || onRetry || onDismiss) && (
                <div className="nb-err-actions">
                    {!standalone && inRouter && (
                        <RouterGuidanceActionButton
                            target={guidance.action.target}
                            label={actionLabel}
                            onRetry={onRetry}
                            onAction={onAction}
                        />
                    )}
                    {standalone && onRetry && (
                        <Button type="button" size="sm" variant="default" onClick={onRetry}>
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('errorGuidance.actions.retry', '다시 시도')}
                        </Button>
                    )}
                    {!standalone && !inRouter && onRetry && (
                        <Button type="button" size="sm" variant="default" onClick={onRetry}>
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            {actionLabel}
                        </Button>
                    )}
                    {onDismiss && (
                        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('common.close', '닫기')}
                        </Button>
                    )}
                </div>
            )}

            {hasTechnicalDetails && (
                <details className="nb-err-details">
                    <summary>{t('errorGuidance.technicalDetails', '기술 정보 보기')}</summary>
                    <div className="nb-err-tech-body">
                        <dl className="nb-err-tech-kv">
                            {event?.eventId && (
                                <>
                                    <dt>{t('errorGuidance.tech.eventId', '이벤트 ID')}</dt>
                                    <dd>{event.eventId}</dd>
                                </>
                            )}
                            {code && (
                                <>
                                    <dt>{t('errorGuidance.tech.code', '코드')}</dt>
                                    <dd>{code}</dd>
                                </>
                            )}
                            {category && (
                                <>
                                    <dt>{t('errorGuidance.tech.category', '분류')}</dt>
                                    <dd>{category}</dd>
                                </>
                            )}
                            {httpStatus !== null && httpStatus !== undefined && (
                                <>
                                    <dt>{t('errorGuidance.tech.httpStatus', 'HTTP 상태')}</dt>
                                    <dd>{httpStatus}</dd>
                                </>
                            )}
                            {(operation || stage) && (
                                <>
                                    <dt>{t('errorGuidance.tech.stage', '단계')}</dt>
                                    <dd>{[operation, stage].filter(Boolean).join(' / ')}</dd>
                                </>
                            )}
                            {correlationId && (
                                <>
                                    <dt>{t('errorGuidance.tech.correlationId', '상관 ID')}</dt>
                                    <dd>{correlationId}</dd>
                                </>
                            )}
                            {occurredAt && (
                                <>
                                    <dt>{t('errorGuidance.tech.occurredAt', '발생 시각')}</dt>
                                    <dd>{new Date(occurredAt).toLocaleString('ko-KR')}</dd>
                                </>
                            )}
                        </dl>

                        {redactedDeveloperMessage && (
                            <pre className="nb-err-tech-pre">{redactedDeveloperMessage}</pre>
                        )}

                        {redactedCauseChain.map((cause, idx) => (
                            <pre key={`${cause.name}-${idx}`} className="nb-err-tech-pre">
                                {cause.name}: {cause.message}{cause.stack ? `\n${cause.stack}` : ''}
                            </pre>
                        ))}

                        {recentBreadcrumbs.length > 0 && (
                            <ol className="nb-ds-steps">
                                {recentBreadcrumbs.slice(-8).map((crumb, idx) => (
                                    <li key={`${crumb.occurredAt}-${idx}`}>
                                        {crumb.operation}/{crumb.stage}
                                        {crumb.message ? ` · ${crumb.message}` : ''}
                                    </li>
                                ))}
                            </ol>
                        )}
                    </div>
                </details>
            )}
        </section>
    )
}
