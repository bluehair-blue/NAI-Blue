import { useTranslation } from 'react-i18next'
import { OverflowRow } from '@/components/workbench/OverflowRow'
import { ClipboardCopy, Download, ListTree } from 'lucide-react'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
    copyDiagnosticEvent,
    downloadDiagnosticsExport,
} from '@/services/diagnostics/exporter'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { CompositionAuthorityPanel } from './CompositionAuthorityPanel'
import { ErrorGuidanceCard } from './ErrorGuidanceCard'
import { getDiagnosticDrawerTriggerProps } from './drawer-contract'

export function DiagnosticDrawer() {
    const { t } = useTranslation()
    const events = useDiagnosticsStore(state => state.events)
    const selectedEventId = useDiagnosticsStore(state => state.selectedEventId)
    const drawerOpen = useDiagnosticsStore(state => state.drawerOpen)
    const openDrawer = useDiagnosticsStore(state => state.openDrawer)
    const closeDrawer = useDiagnosticsStore(state => state.closeDrawer)
    const selectEvent = useDiagnosticsStore(state => state.selectEvent)
    const selectedEvent = events.find(event => event.eventId === selectedEventId) ?? events[0]
    const open = () => openDrawer(selectedEvent?.eventId)

    return (
        <>
            <button
                {...getDiagnosticDrawerTriggerProps(open)}
                aria-haspopup="dialog"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center gap-1.5 rounded-control border border-border text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:w-auto sm:px-3"
                aria-label={t('diagnosticDrawer.open')}
            >
                <ListTree className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">{t('diagnosticDrawer.shortLabel')}</span>
            </button>
            <Dialog open={drawerOpen} onOpenChange={openValue => (openValue ? open() : closeDrawer())}>
                <DialogContent className="max-h-[85dvh] max-w-4xl overflow-y-auto p-0">
                    <DialogHeader className="border-b border-border p-4 pr-14">
                        <DialogTitle>{t('diagnosticDrawer.title')}</DialogTitle>
                        <DialogDescription>{t('diagnosticDrawer.description')}</DialogDescription>
                    </DialogHeader>
                    <div className="border-b border-border p-4">
                        <CompositionAuthorityPanel />
                    </div>
                    <div className="grid min-h-[320px] md:grid-cols-[240px_minmax(0,1fr)]">
                        <div className="overflow-y-auto border-b border-border p-2 md:border-b-0 md:border-r">
                            {events.length === 0 ? (
                                <p className="p-2 text-sm text-muted-foreground">{t('diagnosticDrawer.empty')}</p>
                            ) : events.map(event => (
                                <button
                                    key={event.eventId}
                                    type="button"
                                    className={`min-h-11 w-full rounded-control p-2 text-left text-xs focus:outline-none focus:ring-2 focus:ring-ring ${event.eventId === selectedEvent?.eventId ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'}`}
                                    onClick={() => {
                                        selectEvent(event.eventId)
                                    }}
                                >
                                    <div className="line-clamp-2 font-medium">{event.userSummary}</div>
                                    <div className="mt-1 text-[11px] text-muted-foreground">
                                        {new Date(event.occurredAt).toLocaleTimeString('ko-KR')}
                                    </div>
                                </button>
                            ))}
                        </div>
                        {selectedEvent && (
                            <div className="min-w-0 space-y-4 overflow-y-auto p-4">
                                <ErrorGuidanceCard
                                    event={selectedEvent}
                                    onAction={() => {
                                        closeDrawer()
                                        return false
                                    }}
                                />
                                <OverflowRow label="진단 기록" align="start">
                                    <Button variant="outline" size="sm" onClick={() => { void copyDiagnosticEvent(selectedEvent, 'summary') }}>
                                        <ClipboardCopy className="h-4 w-4" />{t('diagnosticDrawer.copySummary')}
                                    </Button>
                                    <Button variant="outline" size="sm" onClick={() => { void copyDiagnosticEvent(selectedEvent, 'full') }}>
                                        <ClipboardCopy className="h-4 w-4" />{t('diagnosticDrawer.copyRedactedLog')}
                                    </Button>
                                    <Button variant="outline" size="sm" onClick={() => downloadDiagnosticsExport(events)}>
                                        <Download className="h-4 w-4" />{t('diagnosticDrawer.exportJson')}
                                    </Button>
                                </OverflowRow>
                            </div>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    )
}
