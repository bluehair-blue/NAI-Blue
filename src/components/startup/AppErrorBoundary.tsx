import { Component, type ReactNode } from 'react'
import { AlertTriangle, Copy, RefreshCw } from 'lucide-react'

import type { DiagnosticEvent } from '@/domain/diagnostics/types'
import { notifyAppShellMounted } from '@/lib/startup-splash'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'

interface AppErrorBoundaryProps {
    children: ReactNode
}

interface AppErrorBoundaryState {
    failed: boolean
    /** Redacted record of the failure; the raw exception is never rendered or copied. */
    diagnostic: DiagnosticEvent | null
    copied: boolean
}

function describeDiagnostic(diagnostic: DiagnosticEvent): string {
    return [
        `${diagnostic.code} (${diagnostic.operation} / ${diagnostic.stage})`,
        diagnostic.redactedDeveloperMessage,
        `${diagnostic.eventId} · ${diagnostic.occurredAt} · v${diagnostic.appVersion}`,
    ].join('\n')
}

/**
 * Last boundary around the whole app. Without it React unmounts the root on a
 * render or lazy-chunk exception, leaving only the page background with no
 * message and no diagnostic. It depends on no router, i18n or store context so
 * it still renders when one of those is what failed.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
    state: AppErrorBoundaryState = { failed: false, diagnostic: null, copied: false }

    static getDerivedStateFromError(): Partial<AppErrorBoundaryState> {
        return { failed: true }
    }

    componentDidCatch(error: unknown): void {
        // The shell never mounts in this state; release the splash so this screen is visible.
        notifyAppShellMounted()
        const diagnostic = reportDiagnostic(error, {
            operation: 'ui.render',
            stage: 'error-boundary',
            category: 'unknown',
            fatal: true,
        })
        this.setState({ diagnostic })
    }

    private readonly handleReload = (): void => {
        window.location.reload()
    }

    private readonly handleCopy = (): void => {
        const { diagnostic } = this.state
        if (diagnostic === null) return
        void navigator.clipboard.writeText(describeDiagnostic(diagnostic)).then(
            () => this.setState({ copied: true }),
            () => this.setState({ copied: false }),
        )
    }

    render(): ReactNode {
        const { failed, diagnostic, copied } = this.state
        if (!failed) return this.props.children

        return (
            <main className="h-dvh overflow-auto bg-background px-3 py-8 text-foreground sm:px-6" data-startup-mode="render-error">
                <section
                    className="mx-auto flex w-full max-w-2xl flex-col gap-5 rounded-panel border bg-card p-4 sm:p-6"
                    role="alert"
                    aria-labelledby="app-error-title"
                >
                    <div className="flex items-start gap-3">
                        <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-destructive" aria-hidden="true" />
                        <div className="min-w-0">
                            <h1 id="app-error-title" className="text-xl font-semibold">화면을 표시하지 못했어요</h1>
                            <p className="mt-2 text-sm leading-6 text-muted-foreground">
                                화면을 그리는 중 오류가 발생했어요. 저장된 데이터는 그대로예요.<br />
                                새로고침으로 다시 시도하고, 계속되면 아래 오류를 복사해 알려 주세요.
                            </p>
                        </div>
                    </div>

                    {diagnostic !== null && (
                        <pre
                            className="max-h-64 select-text overflow-auto whitespace-pre-wrap break-words rounded-control border bg-muted/40 p-3 font-mono text-xs leading-5 text-muted-foreground"
                            data-testid="app-error-message"
                        >
                            {describeDiagnostic(diagnostic)}
                        </pre>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                        <button
                            type="button"
                            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={this.handleReload}
                        >
                            <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
                            새로고침
                        </button>
                        <button
                            type="button"
                            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-input bg-background px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45"
                            onClick={this.handleCopy}
                            disabled={diagnostic === null}
                        >
                            <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                            {copied ? '복사했어요' : '오류 복사'}
                        </button>
                    </div>
                </section>
            </main>
        )
    }
}
