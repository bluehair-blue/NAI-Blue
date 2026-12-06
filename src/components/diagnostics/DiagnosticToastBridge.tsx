import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@/components/ui/use-toast'
import { resolveErrorGuidance } from '@/domain/diagnostics/error-guidance'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'

const shownEventIds = new Set<string>()

export function DiagnosticToastBridge() {
    const { t } = useTranslation()
    const latestEvent = useDiagnosticsStore(state => state.events[0])

    useEffect(() => {
        if (!latestEvent
            || latestEvent.severity === 'info'
            || latestEvent.operation === 'startup'
            || latestEvent.operation.startsWith('startup.')
            || latestEvent.operation.startsWith('smart-tools.')
            || latestEvent.operation.startsWith('nai.smart-tools.')
            || shownEventIds.has(latestEvent.eventId)) return
        shownEventIds.add(latestEvent.eventId)
        const guidance = resolveErrorGuidance(latestEvent)
        const causeText = t(guidance.causeKey, guidance.cause)
        const actionText = latestEvent.recommendedAction?.trim() ?? ''
        const hasDistinctAction = Boolean(actionText && actionText !== causeText.trim())
        toast({
            title: t(guidance.titleKey, guidance.title),
            description: hasDistinctAction ? (
                <span className="flex flex-col gap-1.5">
                    <span>{causeText}</span>
                    <span>{actionText}</span>
                </span>
            ) : causeText,
            variant: latestEvent.severity === 'warning' ? 'default' : 'destructive',
        })
    }, [latestEvent, t])

    return null
}
