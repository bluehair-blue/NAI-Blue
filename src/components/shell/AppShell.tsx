import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import {
    Activity,
    ArrowLeftRight,
    Ban,
    ChevronRight,
    ChevronUp,
    CircleCheck,
    Clock,
    Play,
    RotateCcw,
    Settings,
    ShieldAlert,
    Square,
    TriangleAlert,
    X,
} from 'lucide-react'
import '@/styles/workspace.css'
import '@/styles/workbench.css'
import '@/styles/production-popup.css'
import { DiagnosticDrawer } from '@/components/diagnostics/DiagnosticDrawer'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { MobileReturnResumeBanner } from '@/components/mobile/MobileForegroundBanner'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import { useProductionRuntime } from '@/hooks/useProductionRuntime'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { ACTION_BY_ID, PAGE_LABELS } from '@/domain/shortcuts/keymap'
import { resolveGuidanceForProductionError } from '@/domain/diagnostics/error-guidance'
import { buildDataSectionUrl, buildSettingsSectionUrl } from '@/domain/workbench/section-routes'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import type { WorkbenchPageId } from '@/domain/shortcuts/types'
import { isEditableTarget } from '@/lib/keyboard/shortcut-scope'
import { notifyAppShellMounted } from '@/lib/startup-splash'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { formatNavWalletSummary } from '@/lib/workbench/wallet-format'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import {
    exitNativeApplication,
    registerNativeBackButton,
    type NativeBackButtonListener,
} from '@/platform/native-app'
import { sendSystemNotification } from '@/platform/notifications'
import { isAndroidRuntime, isMobileRuntime, runtimeCapabilities, supportsKeyboardShortcuts } from '@/platform/runtime'
import { mobileForegroundCoordinator } from '@/services/mobile/mobile-foreground-coordinator'
import { smartToolsRuntime } from '@/services/smart-tools-runtime'
import { styleLabWorkbenchRuntime } from '@/services/style-lab/style-lab-workbench-runtime'
import { nextAgentTelemetrySeq, useAgentTelemetryStore } from '@/stores/agent-telemetry-store'
import { useAuthStore } from '@/stores/auth-store'
import { useQueueStore } from '@/stores/queue-store'
import { useSettingsStore } from '@/stores/settings-store'
import { SHORTCUT_HINT_MODES, useShortcutStore } from '@/stores/shortcut-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { CustomTitleBar } from './CustomTitleBar'
import {
    getAdjacentNavigationRoute,
    isNavigationPathActive,
    NAVIGATION_ITEMS,
    resolvePageIdFromPathname,
} from './navigation-items'

const isMac = navigator.platform.toUpperCase().includes('MAC') || navigator.userAgent.toUpperCase().includes('MAC')
const WORKBENCH_NATIVE_ROUTES = ['/', '/presets', '/characters', '/tools', '/style-lab', '/data', '/settings']
const PRIMARY_NAVIGATION_ITEMS = NAVIGATION_ITEMS.filter(item => !item.iconOnly)
const UTIL_NAVIGATION_ITEMS = NAVIGATION_ITEMS.filter(item => item.iconOnly)

const GATE_KIND_LABELS: Readonly<Record<string, string>> = {
    'generate': '이미지 생성',
    'generate-stream': '스트리밍 생성',
    'generate-image': '이미지 생성',
    'generate-image-stream': '스트리밍 생성',
    'augment-image': '스마트 툴',
    'upscale': '업스케일',
    'encode-vibe': 'Vibe 인코딩',
}

function subscribeRegistry(listener: () => void) {
    return workbenchFocusRegistry.subscribe(listener)
}

function getRegistryVersion() {
    return workbenchFocusRegistry.getVersion()
}

function formatTrayDuration(ms: number): string {
    const totalSec = Math.max(0, Math.round(ms / 1000))
    if (totalSec < 60) return `약 ${totalSec}초`
    const min = Math.floor(totalSec / 60)
    const sec = totalSec % 60
    if (min < 60) return sec > 0 ? `약 ${min}분 ${sec}초` : `약 ${min}분`
    const hr = Math.floor(min / 60)
    const remMin = min % 60
    return remMin > 0 ? `약 ${hr}시간 ${remMin}분` : `약 ${hr}시간`
}

// The MCP inbox runs only inside the Windows app, so the tray strip follows the same capability.
function isAgentTelemetrySupported(search = ''): boolean {
    // Dev/test-only override for rendering the tray states; Vite drops this branch from production builds.
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
        if ((globalThis as { __NAI_BLUE_FORCE_AGENT_TELEMETRY__?: boolean }).__NAI_BLUE_FORCE_AGENT_TELEMETRY__ === true) return true
        if (readAgentTelemetryDemo(search) !== null) return true
    }
    return runtimeCapabilities.platform === 'windows' && runtimeCapabilities.nativePluginRuntime.supported
}

type AgentTelemetryDemo = 'progress' | 'approval' | 'popover' | 'parallel'

/** `?agentTelemetryDemo=` seeds realistic tray states for visual capture in `vite dev` only. */
function readAgentTelemetryDemo(search: string): AgentTelemetryDemo | null {
    if (!import.meta.env.DEV) return null
    const value = new URLSearchParams(search).get('agentTelemetryDemo')
    return value === 'progress' || value === 'approval' || value === 'popover' || value === 'parallel' ? value : null
}

function seedAgentTelemetryDemo(demo: AgentTelemetryDemo): void {
    const now = Date.now()
    const seq = nextAgentTelemetrySeq()
    const run = (patch: Partial<TrackedAgentRun> & Pick<TrackedAgentRun, 'batchId' | 'state'>): TrackedAgentRun => ({
        requestId: `demo-${patch.batchId}`, clientId: 'demo-client', clientLabel: 'Claude Code', workflow: 'main',
        sceneId: null, folderId: null, progress: null, previewUrl: null, latestArtifactId: null, latestImageId: null,
        totalJobs: 28, completedJobs: 14, failedJobs: 0, errorMessage: null, seq, updatedAtMs: now, ...patch,
    })
    const running = run({ batchId: 'demo-running', state: 'running', progress: { stage: 'sampling', current: 18, total: 28 } })
    const runs = demo === 'approval' ? [] : demo === 'popover'
        ? [running,
            run({ batchId: 'demo-done', state: 'persisted', completedJobs: 12, totalJobs: 12, updatedAtMs: now - 60_000 }),
            run({ batchId: 'demo-failed', state: 'failed', completedJobs: 3, totalJobs: 8, failedJobs: 5,
                errorMessage: 'NovelAI 요청 한도를 넘었어요. 잠시 후 다시 시도해 주세요.', updatedAtMs: now - 120_000 })]
        : [running]
    const pendingApprovals = demo === 'progress' ? [] : [{
        requestId: 'demo-approval', command: 'generation.enqueue', clientId: 'demo-client', clientLabel: 'Claude Code',
        imageCount: 24, estimatedAnlas: 480, expiresAt: new Date(now + 10 * 60_000).toISOString(),
    }]
    const store = useAgentTelemetryStore.getState()
    store.hydrateSnapshot({ snapshotSeq: seq, runs })
    store.syncAgentRuntime({ runtimeStatus: 'ready', pendingApprovals, seq })
}

type TrackedAgentRun = ReturnType<typeof useAgentTelemetryStore.getState>['recentRuns'][number]
type TrackedAgentRunState = TrackedAgentRun['state']

function agentClientName(run: TrackedAgentRun): string | null {
    return run.clientLabel ?? run.clientId
}

const AGENT_RUN_STATE_FALLBACKS: Readonly<Record<TrackedAgentRunState, string>> = {
    queued: 'AI 생성 대기',
    running: 'AI 생성 중',
    persisted: 'AI 생성 완료',
    failed: 'AI 생성 실패',
    blocked: 'AI 생성 확인 필요',
    cancelled: 'AI 생성 취소됨',
}

function AgentRunStateIcon({ state }: { readonly state: TrackedAgentRunState }) {
    const Icon = state === 'running'
        ? Activity
        : state === 'queued'
            ? Clock
            : state === 'persisted'
                ? CircleCheck
                : state === 'cancelled'
                    ? Ban
                    : TriangleAlert
    return <Icon className="nb-agent-tray-icon" data-state={state} aria-hidden="true" />
}

function AgentRunFacts({ run }: { readonly run: TrackedAgentRun }) {
    const { t } = useTranslation()
    return (
        <>
            {run.totalJobs > 0 && (
                <span>{t('agentInbox.trayJobs', '{{done}}/{{total}}장', { done: run.completedJobs, total: run.totalJobs })}</span>
            )}
            {run.progress && run.progress.total > 0 && (
                <span>{t('agentInbox.trayStep', '단계 {{current}}/{{total}}', { current: run.progress.current, total: run.progress.total })}</span>
            )}
            {run.failedJobs > 0 && (
                <span className="nb-tray-err">
                    <TriangleAlert className="nb-agent-tray-icon" aria-hidden="true" />
                    {t('agentInbox.trayFailedJobs', '실패 {{count}}장', { count: run.failedJobs })}
                </span>
            )}
        </>
    )
}

/**
 * Escape closes the tray popover and returns focus to its trigger. IME composition, key repeat and
 * text fields outside the popover keep the key.
 */
export function handleAgentTrayKeyDown(
    event: Pick<KeyboardEvent, 'key' | 'isComposing' | 'repeat' | 'target' | 'preventDefault' | 'stopPropagation'>,
    context: { readonly popover: Pick<Node, 'contains'> | null; readonly close: (restoreFocus: boolean) => void },
): boolean {
    if (event.key !== 'Escape' || event.isComposing || event.repeat) return false
    const target = event.target as Node | null
    const insidePopover = Boolean(target && context.popover?.contains(target))
    if (!insidePopover && isEditableTarget(event.target)) return false
    event.preventDefault()
    event.stopPropagation()
    context.close(true)
    return true
}

/**
 * Inline MCP generation telemetry for the queue tray while production is idle: the newest run's phase and
 * counts, a pending-approval link to the full review card, and an anchored list of active and recent runs.
 */
function AgentTelemetryStrip({ shortcutsEnabled, defaultOpen = false }: { readonly shortcutsEnabled: boolean; readonly defaultOpen?: boolean }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { pathname, search } = useLocation()
    const setMobileDockOpen = useWorkbenchShellStore(state => state.setMobileDockOpen)
    const setCenterStageTab = useWorkbenchShellStore(state => state.setCenterStageTab)
    const pendingCount = useAgentTelemetryStore(state => state.pendingApprovals.length)
    const activeRunMap = useAgentTelemetryStore(state => state.activeRuns)
    const recentRuns = useAgentTelemetryStore(state => state.recentRuns)
    const dismissRecentRun = useAgentTelemetryStore(state => state.dismissRecentRun)
    const activeRuns = useMemo(
        () => Object.values(activeRunMap).sort((a, b) => b.updatedAtMs - a.updatedAtMs),
        [activeRunMap],
    )
    const primaryRun = activeRuns[0] ?? recentRuns[0] ?? null
    const extraActive = Math.max(0, activeRuns.length - 1)
    const detailsUrl = buildDataSectionUrl('agents', search)
    const imagesUrl = search ? `/${search}` : '/'

    const popoverId = useId()
    const triggerRef = useRef<HTMLButtonElement | null>(null)
    const popoverRef = useRef<HTMLDivElement | null>(null)
    const [open, setOpen] = useState(defaultOpen)
    const [anchor, setAnchor] = useState<{ readonly left: number; readonly bottom: number } | null>(null)

    const closePopover = useCallback((restoreFocus: boolean) => {
        setOpen(false)
        if (restoreFocus) triggerRef.current?.focus()
    }, [])

    // Close when the route changes or nothing is left to list.
    const firstPathRef = useRef(pathname)
    useEffect(() => {
        if (firstPathRef.current === pathname) return
        firstPathRef.current = pathname
        setOpen(false)
    }, [pathname])
    useEffect(() => {
        if (!primaryRun) setOpen(false)
    }, [primaryRun])

    useLayoutEffect(() => {
        if (!open) return
        const place = () => {
            const rect = triggerRef.current?.getBoundingClientRect()
            if (!rect) return
            setAnchor({ left: Math.max(8, rect.left), bottom: Math.max(8, window.innerHeight - rect.top + 8) })
        }
        place()
        window.addEventListener('resize', place)
        return () => window.removeEventListener('resize', place)
    }, [open])

    useEffect(() => {
        if (!open) return
        const onKeyDown = (event: KeyboardEvent) => handleAgentTrayKeyDown(event, {
            popover: popoverRef.current,
            close: closePopover,
        })
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target as Node | null
            if (!target) return
            if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
            closePopover(false)
        }
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
            document.removeEventListener('keydown', onKeyDown, true)
            document.removeEventListener('pointerdown', onPointerDown, true)
        }
    }, [open, closePopover])

    const viewResults = (batchId: string) => {
        setOpen(false)
        // Re-selecting the same batch must still notify the Images page, so clear first.
        useQueueStore.getState().setSelectedBatchId(null)
        useQueueStore.getState().setSelectedBatchId(batchId)
        setCenterStageTab('gallery')
        setMobileDockOpen(false)
        navigate(imagesUrl)
    }

    const renderRunRow = (run: TrackedAgentRun, isRecent: boolean) => (
        <li key={run.batchId} className="nb-agent-tray-row" data-state={run.state}>
            {run.previewUrl
                ? <img className="nb-agent-tray-thumb" src={run.previewUrl} alt="" />
                : <span className="nb-agent-tray-thumb" aria-hidden="true" />}
            <div className="nb-agent-tray-row-main">
                <p className="nb-agent-tray-row-head">
                    <AgentRunStateIcon state={run.state} />
                    <b>{t(`agentInbox.trayRunState_${run.state}`, AGENT_RUN_STATE_FALLBACKS[run.state])}</b>
                    {agentClientName(run) && <span>{agentClientName(run)}</span>}
                </p>
                <p className="nb-agent-tray-row-meta">
                    <AgentRunFacts run={run} />
                </p>
                {run.errorMessage && (run.state === 'failed' || run.state === 'blocked') && (
                    <p className="nb-agent-tray-row-error">{run.errorMessage}</p>
                )}
            </div>
            <div className="nb-agent-tray-row-acts">
                <button type="button" className="nb-act" onClick={() => viewResults(run.batchId)}>
                    <span>{t('agentInbox.trayViewResults', '결과 보기')}</span>
                </button>
                <Link className="nb-act" to={detailsUrl} onClick={() => setOpen(false)}>
                    <span>{t('agentInbox.trayViewDetails', '상세 보기')}</span>
                </Link>
                {isRecent && (
                    <button
                        type="button"
                        className="nb-act nb-agent-tray-dismiss"
                        data-icon-only="true"
                        aria-label={t('agentInbox.trayDismiss', '목록에서 지우기')}
                        title={t('agentInbox.trayDismiss', '목록에서 지우기')}
                        onClick={() => dismissRecentRun(run.batchId)}
                    >
                        <X className="nb-agent-tray-icon" aria-hidden="true" />
                    </button>
                )}
            </div>
        </li>
    )

    return (
        <>
            {primaryRun && (
                <button
                    ref={triggerRef}
                    type="button"
                    tabIndex={shortcutsEnabled ? -1 : 0}
                    className="nb-tray-sum nb-agent-tray-sum"
                    data-testid="queue-bar-agent-strip"
                    aria-expanded={open}
                    aria-controls={open ? popoverId : undefined}
                    aria-haspopup="dialog"
                    onClick={() => (open ? closePopover(true) : setOpen(true))}
                >
                    {primaryRun.previewUrl && <img className="nb-agent-tray-mini" src={primaryRun.previewUrl} alt="" />}
                    <AgentRunStateIcon state={primaryRun.state} />
                    <b>{t(`agentInbox.trayRunState_${primaryRun.state}`, AGENT_RUN_STATE_FALLBACKS[primaryRun.state])}</b>
                    {agentClientName(primaryRun) && <span>{agentClientName(primaryRun)}</span>}
                    <AgentRunFacts run={primaryRun} />
                    {extraActive > 0 && <span>{t('agentInbox.trayMore', '외 {{count}}건', { count: extraActive })}</span>}
                    <ChevronUp className="nb-agent-tray-icon nb-agent-tray-chevron" aria-hidden="true" />
                </button>
            )}
            {pendingCount > 0 && (
                <Link
                    to={detailsUrl}
                    tabIndex={shortcutsEnabled ? -1 : 0}
                    className="nb-agent-tray-badge"
                    data-testid="queue-bar-agent-approvals"
                >
                    <ShieldAlert className="nb-agent-tray-icon" aria-hidden="true" />
                    <span>{t('agentInbox.trayPendingApprovals', 'AI 승인 대기 {{count}}건', { count: pendingCount })}</span>
                </Link>
            )}
            {open && primaryRun && anchor && createPortal(
                <div
                    ref={popoverRef}
                    id={popoverId}
                    role="dialog"
                    aria-modal="false"
                    aria-label={t('agentInbox.trayPopoverTitle', 'AI 생성 작업')}
                    className="nb-agent-tray-pop"
                    style={{ left: anchor.left, bottom: anchor.bottom }}
                >
                    {activeRuns.length > 0 && (
                        <section>
                            <h3 className="nb-agent-tray-pop-title">{t('agentInbox.trayActive', '진행 중')}</h3>
                            <ul>{activeRuns.map(run => renderRunRow(run, false))}</ul>
                        </section>
                    )}
                    {recentRuns.length > 0 && (
                        <section>
                            <h3 className="nb-agent-tray-pop-title">{t('agentInbox.trayRecent', '최근 작업')}</h3>
                            <ul>{recentRuns.map(run => renderRunRow(run, true))}</ul>
                        </section>
                    )}
                </div>,
                document.body,
            )}
        </>
    )
}

/** Pure visibility rule for the tray run CTA: hidden only when the left dock's floating button is actually on screen. */
export function shouldHideTrayRunCta(params: {
    readonly onImages: boolean
    readonly dockMode: 'single' | 'multi'
    readonly dockDrilldown: unknown
    readonly compact: boolean
    readonly mobileDockOpen: boolean
}): boolean {
    return params.onImages
        && params.dockMode === 'multi'
        && params.dockDrilldown === null
        && (!params.compact || params.mobileDockOpen)
}

/** Exported for render tests of the tray states; the app mounts it only through AppShell. */
export function BottomQueueBar() {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { pathname, search } = useLocation()
    const backend = useWorkbenchBackend()
    const { scheduler, snapshot: prod } = useProductionRuntime()
    const compact = useMediaQuery('(max-width: 900px)')
    const openDock = useWorkbenchShellStore(state => state.openDock)
    const dockMode = useWorkbenchShellStore(state => state.dockMode)
    const dockDrilldown = useWorkbenchShellStore(state => state.dockDrilldown)
    const mobileDockOpen = useWorkbenchShellStore(state => state.mobileDockOpen)
    const requestOpenHistory = useWorkbenchShellStore(state => state.requestOpenHistory)
    const shortcutsEnabled = useShortcutStore(state => state.enabled)
    const agentPendingCount = useAgentTelemetryStore(state => state.pendingApprovals.length)
    const agentActiveCount = useAgentTelemetryStore(state => Object.keys(state.activeRuns).length)
    const agentRecentCount = useAgentTelemetryStore(state => state.recentRuns.length)

    const gateSnapshot = useSyncExternalStore(
        backend.gateStatus.subscribe,
        backend.gateStatus.getSnapshot,
        backend.gateStatus.getSnapshot,
    )

    // Tick every 500ms only while a request-gate cooldown or inter-image delay countdown is active.
    const needsCountdown = gateSnapshot.cooldownUntilMs !== null || prod.nextSlotAtMs !== null
    const [nowMs, setNowMs] = useState(() => Date.now())
    useEffect(() => {
        if (!needsCountdown) return
        setNowMs(Date.now())
        const timer = window.setInterval(() => setNowMs(Date.now()), 500)
        return () => window.clearInterval(timer)
    }, [needsCountdown])

    const cooldownSeconds = gateSnapshot.cooldownUntilMs !== null
        ? Math.max(0, Math.ceil((gateSnapshot.cooldownUntilMs - nowMs) / 1000))
        : 0
    const nextSlotSeconds = prod.nextSlotAtMs !== null
        ? Math.max(0, Math.ceil((prod.nextSlotAtMs - nowMs) / 1000))
        : 0

    const onImages = pathname === '/'
    const imagesUrl = search ? `/${search}` : '/'
    // On Images multi listing, the left dock's floating action layer is the sole primary run CTA while visible.
    const dockOwnsRunCta = shouldHideTrayRunCta({ onImages, dockMode, dockDrilldown, compact, mobileDockOpen })

    // Dev-only tray demo seeding; the whole effect body is a dead branch in production builds.
    useEffect(() => {
        if (import.meta.env.DEV) {
            const demo = readAgentTelemetryDemo(search)
            if (demo !== null) seedAgentTelemetryDemo(demo)
        }
    }, [search])

    // Compile-time-only DEV/QA fault injection trigger (?qaFault=...).
    // Wrapped in a positive compile-time branch so Vite strips the entire body & strings from dist/.
    const lastQaFaultRef = useRef<string>('')
    useEffect(() => {
        if (import.meta.env.DEV || import.meta.env.VITE_NAI_BLUE_QA === '1') {
            const params = new URLSearchParams(search)
            const fault = params.get('qaFault')?.trim() ?? ''
            const surface = params.get('qaSurface')?.trim() ?? ''
            const key = `${fault}|${surface}`
            if (!fault || lastQaFaultRef.current === key) return
            lastQaFaultRef.current = key
            const isMock = params.get('backend') === 'mock'
            void import('@/services/diagnostics/qa-fault-injector').then(mod => {
                if (fault === 'all') {
                    mod.injectAllQaFaultScenarios()
                    return
                }
                const known = mod.QA_FAULT_SCENARIOS.find(s => s.id === fault)
                if (!known) return
                mod.injectQaFaultScenario(known.id, {
                    backendMode: isMock ? 'mock' : 'real',
                    // Never inject into the real production scheduler; mock mode only.
                    projectToQueue: isMock && (surface === 'queue' || surface === 'production' || pathname === '/'),
                    projectToTools: surface === 'tools' || pathname === '/tools',
                })
                if (isMock && surface === 'production') {
                    openDock('multi')
                }
            }).catch(() => undefined)
        }
    }, [openDock, pathname, search])

    const handleOpenProduction = () => {
        openDock('multi')
        if (!onImages) navigate(imagesUrl)
    }

    const handleOpenRecentShot = (imageId?: string) => {
        const targetId = imageId ?? prod.plan.recentShots[0]?.imageId ?? null
        requestOpenHistory('queue', targetId)
        if (!onImages) navigate(imagesUrl)
    }

    const handleClearDone = () => {
        const cleared = scheduler.clearDoneJobs()
        if (cleared.length > 0) {
            toast({
                title: t('workbench.queueBar.cleared', '완료된 작업 {{count}}건을 비웠어요 · 만든 이미지는 그대로예요', {
                    count: cleared.length,
                }),
                undoLabel: t('common.undo', '되돌리기'),
                onUndo: () => scheduler.restoreJobs(cleared),
            })
        }
    }

    const activeKindLabel = gateSnapshot.activeRequest
        ? (GATE_KIND_LABELS[gateSnapshot.activeRequest.kind] ?? gateSnapshot.activeRequest.kind)
        : null
    const waiterSuffix = gateSnapshot.gateWaiterCount > 0
        ? ` · ${t('workbench.queueBar.waiters', '관문 대기 {{count}}건', { count: gateSnapshot.gateWaiterCount })}`
        : ''

    const { stats, running, stopping, plan } = prod
    const runningJob = plan.jobs.find(j => j.state === 'run') ?? null
    const latestFailedJob = useMemo(() => {
        let latest: (typeof plan.jobs)[number] | null = null
        for (const job of plan.jobs) {
            if (job.state !== 'error') continue
            if (!latest || job.updatedAt >= latest.updatedAt) latest = job
        }
        return latest
    }, [plan.jobs])
    const failedGuidance = latestFailedJob
        ? resolveGuidanceForProductionError(latestFailedJob.errorKind, latestFailedJob.diagnosticCode)
        : null
    const recentThumbs = plan.recentShots.slice(0, 4)
    const progressPct = stats.total > 0 ? Math.min(100, (stats.done / stats.total) * 100) : 0
    const redoOnly = stats.redoCount > 0 && stats.redoCount === stats.left

    // Production keeps the tray while it has work or errors; finished production yields only to live agent work.
    const productionIdle = !running && stats.runnableLeft === 0 && stats.errors === 0
    const agentHasLive = agentPendingCount > 0 || agentActiveCount > 0
    const agentTelemetrySupported = isAgentTelemetrySupported(search)
    const agentDemo = readAgentTelemetryDemo(search)
    // The parallel demo stands in for production holding the tray, so the side badge can be captured.
    const showAgentStrip = agentTelemetrySupported
        && agentDemo !== 'parallel'
        && productionIdle
        && (stats.finished > 0 ? agentHasLive : agentHasLive || agentRecentCount > 0)

    // Production keeps the tray, but an agent request waiting for a human must never be hidden behind it.
    const parallelApprovalBadge = agentTelemetrySupported && agentPendingCount > 0 && !showAgentStrip ? (
        <Link
            to={buildDataSectionUrl('agents', search)}
            tabIndex={shortcutsEnabled ? -1 : 0}
            className="nb-agent-tray-badge nb-agent-tray-badge-parallel"
            data-testid="tray-agent-approval-badge"
        >
            <ShieldAlert className="nb-agent-tray-icon" aria-hidden="true" />
            <span>{t('agentInbox.trayPendingApprovals', 'AI 승인 대기 {{count}}건', { count: agentPendingCount })}</span>
        </Link>
    ) : null
    const clearDoneButton = (
        <button
            type="button"
            tabIndex={shortcutsEnabled ? -1 : 0}
            className="nb-act"
            onClick={handleClearDone}
        >
            <span>{t('workbench.queueBar.clear', '비우기')}</span>
        </button>
    )

    let leftNode: ReactNode
    let centerNode: ReactNode = null
    let rightNode: ReactNode = null

    if (running) {
        const activeText = stopping
            ? <b>{t('workbench.queueBar.stopping', '이 장까지 받고 멈춥니다')}</b>
            : prod.nextSlotAtMs !== null
                ? <>다음 장까지 <b>{nextSlotSeconds}초</b></>
                : runningJob
                    ? (
                        <>
                            {prod.runningJobLabel
                                ? <>{prod.runningJobLabel} · </>
                                : `${t('workbench.queueBar.running', '생성 중')} · `}
                            <b>{runningJob.done + 1}/{runningJob.count}장째</b>
                        </>
                    )
                    : <b>{t('workbench.queueBar.running', '생성 중')}</b>
        leftNode = (
            <>
                <button
                    type="button"
                    tabIndex={shortcutsEnabled ? -1 : 0}
                    className="nb-tray-sum"
                    onClick={handleOpenProduction}
                >
                    <span className="nb-tray-sum-main">{activeText}</span>
                    <span className="nb-tray-sum-slot">
                        {stats.done.toLocaleString('ko-KR')}/{stats.total.toLocaleString('ko-KR')}
                    </span>
                    <span className="nb-tray-sum-slot">{formatTrayDuration(stats.leftMs)}</span>
                    {stats.errors > 0 && (
                        <em className="nb-tray-err">오류 {stats.errors.toLocaleString('ko-KR')}</em>
                    )}
                </button>
                <span className="nb-tray-bar" aria-hidden="true">
                    <i style={{ width: `${progressPct.toFixed(1)}%` }} />
                </span>
            </>
        )
        centerNode = dockOwnsRunCta ? null : stopping ? (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-act nb-tray-go"
                onClick={() => void scheduler.start()}
            >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('workbench.queueBar.resumeStopping', '멈추는 중 · 이어서')}</span>
                <ShortcutBadge actionId="global.generate" />
            </button>
        ) : (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-act nb-tray-go"
                onClick={() => scheduler.pause()}
            >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('workbench.queueBar.pause', '일시정지')}</span>
                <ShortcutBadge actionId="global.queuePause" />
            </button>
        )
    } else if (stats.runnableLeft > 0) {
        leftNode = (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-tray-sum"
                onClick={handleOpenProduction}
            >
                <span className="nb-tray-sum-main">
                    {activeKindLabel && (
                        <>
                            <b className="text-primary">{activeKindLabel} 진행 중</b>
                            {waiterSuffix}
                            {' · '}
                        </>
                    )}
                    {redoOnly ? (
                        <>
                            완료 {stats.done.toLocaleString('ko-KR')}장 ·{' '}
                            <b>제외 {stats.redoCount.toLocaleString('ko-KR')}장 대기</b>
                        </>
                    ) : stats.hasPartialProgress ? (
                        <>
                            <b>일시정지</b> · {stats.done.toLocaleString('ko-KR')}/{stats.total.toLocaleString('ko-KR')} · 남은{' '}
                            {stats.runnableLeft.toLocaleString('ko-KR')}장
                        </>
                    ) : (
                        <>
                            씬 <b>{stats.scenes.toLocaleString('ko-KR')}</b>개 ·{' '}
                            {stats.characters > 0 && <>캐릭터 <b>{stats.characters.toLocaleString('ko-KR')}</b>명 · </>}
                            <b>{stats.runnableLeft.toLocaleString('ko-KR')}장</b> ·{' '}
                            <b>{stats.totalCostAnlas.toLocaleString('ko-KR')} Anlas</b>
                        </>
                    )}
                    {!activeKindLabel && cooldownSeconds > 0 && ` · 관문 대기 ${cooldownSeconds}초`}
                </span>
                {stats.errors > 0 && (
                    <em className="nb-tray-err">오류 {stats.errors.toLocaleString('ko-KR')}</em>
                )}
            </button>
        )
        centerNode = dockOwnsRunCta ? null : (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-act nb-tray-go"
                onClick={() => void scheduler.start()}
            >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{stats.hasPartialProgress && !redoOnly ? t('workbench.queueBar.resume', '이어서 시작') : t('workbench.queueBar.start', '시작')}</span>
                <ShortcutBadge actionId="global.generate" />
            </button>
        )
    } else if (stats.errors > 0) {
        const jumpTarget = failedGuidance?.action.target
        const jumpUrl = jumpTarget === 'settings-account'
            ? buildSettingsSectionUrl('account', search)
            : jumpTarget === 'settings-storage'
                ? buildSettingsSectionUrl('storage', search)
                : jumpTarget === 'data-backup'
                    ? buildDataSectionUrl('backup', search)
                    : null
        const jumpShortLabel = jumpTarget === 'settings-account'
            ? t('workbench.queueBar.openAccount', '계정 설정')
            : jumpTarget === 'settings-storage'
                ? t('workbench.queueBar.openStorage', '저장 위치')
                : jumpTarget === 'data-backup'
                    ? t('workbench.queueBar.openBackup', '백업 · 복원')
                    : null
        leftNode = (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-tray-sum"
                data-testid="queue-bar-error-summary"
                onClick={handleOpenProduction}
            >
                <em className="nb-tray-err">오류 {stats.errors.toLocaleString('ko-KR')}</em>
                {' · '}
                {failedGuidance
                    ? failedGuidance.queueBarSummary
                    : '멈춤 · 남은 장은 다시 시도하면 이어서 만들어요'}
            </button>
        )
        centerNode = (
            <div className="flex items-center gap-1.5">
                {jumpUrl && jumpShortLabel && (
                    <button
                        type="button"
                        tabIndex={shortcutsEnabled ? -1 : 0}
                        className="nb-act"
                        data-testid="queue-bar-error-jump"
                        onClick={() => navigate(jumpUrl)}
                    >
                        <span>{jumpShortLabel}</span>
                    </button>
                )}
                <button
                    type="button"
                    tabIndex={shortcutsEnabled ? -1 : 0}
                    className="nb-act nb-tray-go"
                    onClick={() => {
                        if (scheduler.retryAllErrors() > 0) void scheduler.start()
                    }}
                >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('workbench.queueBar.retry', '다시 시도')}</span>
                </button>
            </div>
        )
    } else if (showAgentStrip) {
        leftNode = <AgentTelemetryStrip shortcutsEnabled={shortcutsEnabled} defaultOpen={agentDemo === 'popover'} />
        if (stats.finished > 0) rightNode = clearDoneButton
    } else if (stats.finished > 0) {
        leftNode = (
            <>
                <button
                    type="button"
                    tabIndex={shortcutsEnabled ? -1 : 0}
                    className="nb-tray-sum"
                    onClick={handleOpenProduction}
                >
                    <b>완료 {stats.done.toLocaleString('ko-KR')}장</b>
                </button>
                {recentThumbs.length > 0 && (
                    <span className="nb-tray-shots">
                        {recentThumbs.map(shot => (
                            <button
                                key={shot.imageId}
                                type="button"
                                tabIndex={-1}
                                title={`${shot.label} · 대기열 결과에서 보기`}
                                onClick={() => handleOpenRecentShot(shot.imageId)}
                            >
                                {shot.thumbUrl ? <img src={shot.thumbUrl} alt="" /> : null}
                            </button>
                        ))}
                    </span>
                )}
            </>
        )
        centerNode = recentThumbs.length > 0 ? (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-act"
                onClick={() => handleOpenRecentShot()}
            >
                <span>{t('workbench.queueBar.viewFresh', '새 결과 보기')}</span>
            </button>
        ) : null
        rightNode = clearDoneButton
    } else {
        leftNode = (
            <button
                type="button"
                tabIndex={shortcutsEnabled ? -1 : 0}
                className="nb-tray-sum"
                onClick={handleOpenProduction}
            >
                {activeKindLabel ? (
                    <>
                        <b>{t('workbench.queueBar.active', '요청 중')}</b>
                        {' · '}
                        {activeKindLabel}
                        {waiterSuffix}
                    </>
                ) : cooldownSeconds > 0 ? (
                    <>
                        <b>{t('workbench.queueBar.cooldown', '요청 간 대기')}</b>
                        {' · '}
                        {t('workbench.queueBar.secondsLeft', '{{seconds}}초 남음', { seconds: cooldownSeconds })}
                        {waiterSuffix}
                    </>
                ) : gateSnapshot.gateWaiterCount > 0 ? (
                    <>
                        <b>{t('workbench.queueBar.waiting', '요청 대기')}</b>
                        {waiterSuffix}
                    </>
                ) : (
                    onImages
                        ? t('workbench.queueBar.emptyImages', '비어 있음 · 씬 선택 모드나 Space로 고르면 여기에 모여요')
                        : t('workbench.queueBar.emptyOther', '비어 있음 · 이미지 화면에서 씬을 고르면 여기에 모여요')
                )}
            </button>
        )
    }

    return (
        <div data-block="tray" aria-label={t('workbench.queueBar.label', '대기열 상태')}>
            <div className="nb-tray-left">
                <span className="nb-tray-title">{t('workbench.queueBar.title', '대기열')}</span>
                {leftNode}
            </div>
            <div className="nb-tray-center">{centerNode}</div>
            <div className="nb-tray-acts">{parallelApprovalBadge}{rightNode}</div>
        </div>
    )
}

function BottomShortcutLegend({ pageId }: { readonly pageId: string }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const legendRef = useRef<HTMLElement | null>(null)
    const itemsWrapRef = useRef<HTMLDivElement | null>(null)
    const hintMode = useShortcutStore(state => state.hintMode)
    const bindings = useShortcutStore(state => state.bindings)
    const cycleHintMode = useShortcutStore(state => state.cycleHintMode)
    const dockMode = useWorkbenchShellStore(state => state.dockMode)
    const dockDrilldown = useWorkbenchShellStore(state => state.dockDrilldown)
    const historyOpen = useWorkbenchShellStore(state => state.historyOpen)
    const registryVersion = useSyncExternalStore(subscribeRegistry, getRegistryVersion, () => 0)
    const [visibleUiActionIds, setVisibleUiActionIds] = useState<ReadonlySet<string>>(() => new Set())

    const activeZone = useMemo(() => {
        void registryVersion
        return workbenchFocusRegistry.getActiveZone()
    }, [registryVersion])

    // Scan visible <ShortcutBadge> elements synchronously before paint (and on resize) to avoid 1-frame legend flicker.
    useLayoutEffect(() => {
        if (!supportsKeyboardShortcuts || !activeZone) {
            setVisibleUiActionIds(new Set())
            return
        }
        const scanNow = () => {
            setVisibleUiActionIds(workbenchFocusRegistry.getVisibleBadgeActionIds(activeZone.id))
        }
        scanNow()
        let frame = 0
        const scheduleScan = () => {
            if (frame) window.cancelAnimationFrame(frame)
            frame = window.requestAnimationFrame(() => {
                frame = 0
                scanNow()
            })
        }
        window.addEventListener('resize', scheduleScan)
        return () => {
            if (frame) window.cancelAnimationFrame(frame)
            window.removeEventListener('resize', scheduleScan)
        }
    }, [activeZone, bindings, registryVersion, dockMode, dockDrilldown, historyOpen])

    const visibleItems = useMemo(() => {
        void registryVersion
        const items: Array<{ readonly id: string; readonly label: string; readonly cap: string; readonly onRun: () => void }> = []

        if (activeZone) {
            for (const handler of workbenchFocusRegistry.getLegendActionsForZone(activeZone.id)) {
                if (visibleUiActionIds.has(handler.actionId)) continue
                const chord = bindings[handler.actionId]
                if (!chord) continue
                const def = ACTION_BY_ID[handler.actionId]
                items.push({
                    id: handler.actionId,
                    label: handler.label ?? (def ? t(def.labelKey, def.defaultLabel) : handler.actionId),
                    cap: formatKeyChordDisplay(chord),
                    onRun: () => {
                        workbenchFocusRegistry.executeAction(handler.actionId, null)
                    },
                })
            }

            if (workbenchFocusRegistry.canEscapeActiveZone()) {
                items.push({
                    id: 'fixed.escape',
                    label: t('workbench.legend.escape', '돌아가기'),
                    cap: 'Esc',
                    onRun: () => {
                        workbenchFocusRegistry.executeEscape()
                    },
                })
            }
        }

        // Keep working screen-navigation hints visible whenever the active zone has few hidden local shortcuts.
        if (items.length < 2) {
            items.push(
                {
                    id: 'fixed.prevPage',
                    label: t('workbench.legend.prevPage', '이전 화면'),
                    cap: formatKeyChordDisplay('Ctrl+PageUp'),
                    onRun: () => navigate(getAdjacentNavigationRoute(pathname, 'prev')),
                },
                {
                    id: 'fixed.nextPage',
                    label: t('workbench.legend.nextPage', '다음 화면'),
                    cap: formatKeyChordDisplay('Ctrl+PageDown'),
                    onRun: () => navigate(getAdjacentNavigationRoute(pathname, 'next')),
                },
            )
        }

        return items
    }, [activeZone, bindings, navigate, pathname, registryVersion, visibleUiActionIds, t])

    // Priority+ 1-row lock: keep right-pinned hint mode visible and hide trailing overflow items cleanly.
    useLayoutEffect(() => {
        if (!supportsKeyboardShortcuts) {
            document.documentElement.style.setProperty('--legend', '0px')
            return
        }
        const legend = legendRef.current
        const wrap = itemsWrapRef.current
        if (!legend || !wrap) return

        let rafId: number | null = null
        let lastHeight = -1
        let disposed = false
        const syncPriority = () => {
            rafId = null
            if (disposed) return
            const children = Array.from(wrap.children) as HTMLElement[]
            for (const child of children) {
                child.removeAttribute('data-overflow-hidden')
            }
            const available = wrap.clientWidth
            for (const child of children) {
                const rightEdge = child.offsetLeft + child.offsetWidth
                if (rightEdge > available + 1) {
                    child.setAttribute('data-overflow-hidden', 'true')
                }
            }
            const nextHeight = legend.offsetHeight
            if (nextHeight !== lastHeight) {
                lastHeight = nextHeight
                document.documentElement.style.setProperty('--legend', `${nextHeight}px`)
            }
        }

        const schedule = () => {
            if (rafId !== null || disposed) return
            rafId = window.requestAnimationFrame(syncPriority)
        }

        syncPriority()
        if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
            void document.fonts.ready.then(() => schedule())
        }
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', schedule)
            return () => {
                disposed = true
                if (rafId !== null) window.cancelAnimationFrame(rafId)
                window.removeEventListener('resize', schedule)
            }
        }
        const observer = new ResizeObserver(schedule)
        observer.observe(legend)
        observer.observe(wrap)
        return () => {
            disposed = true
            if (rafId !== null) window.cancelAnimationFrame(rafId)
            observer.disconnect()
        }
    }, [pageId, visibleItems, hintMode])

    if (!supportsKeyboardShortcuts) return null

    const currentHintMeta = SHORTCUT_HINT_MODES.find(item => item.id === hintMode) ?? SHORTCUT_HINT_MODES[0]
    const pageMeta = PAGE_LABELS[pageId as WorkbenchPageId]
    const leftTitle = activeZone?.title
        ?? (pageMeta ? t(pageMeta.key, pageMeta.fallback) : t('workbench.legend.fallbackZone', '화면'))

    return (
        <footer
            ref={legendRef}
            className="nb-legend"
            data-legend=""
        >
            <b className="nb-legend-zone">{leftTitle}</b>
            <div ref={itemsWrapRef} className="nb-legend-items">
                {visibleItems.map(item => (
                    <button
                        key={item.id}
                        type="button"
                        tabIndex={-1}
                        className="nb-legend-item"
                        onMouseDown={event => event.preventDefault()}
                        onClick={item.onRun}
                    >
                        <span>{item.label}</span>
                        <kbd className="nb-kbd">{item.cap}</kbd>
                    </button>
                ))}
            </div>
            <span className="nb-key-mode">
                <span>{t('workbench.legend.hintLabel', '키 표기')}</span>
                <button
                    type="button"
                    tabIndex={-1}
                    className="nb-key-mode-btn"
                    onMouseDown={event => event.preventDefault()}
                    onClick={cycleHintMode}
                >
                    <span>{t(currentHintMeta.labelKey, currentHintMeta.fallback)}</span>
                    <ArrowLeftRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    <ShortcutBadge actionId="global.toggleHintMode" />
                </button>
            </span>
        </footer>
    )
}

/**
 * Common application shell replacing InterimShell (Phase 2).
 * Houses the 7-tab top navigation + live Anlas/Opus wallet, route stage,
 * read-only request-gate bottom queue bar, and dynamic shortcut legend while
 * keeping Desktop titlebar, DiagnosticDrawer, and Android safe-area contracts.
 */
export function AppShell({ children }: { readonly children: ReactNode }) {
    const { t } = useTranslation()
    const { pathname, search } = useLocation()
    const navigate = useNavigate()
    const backend = useWorkbenchBackend()
    const pageId = resolvePageIdFromPathname(pathname)
    const { scheduler, snapshot: productionSnap } = useProductionRuntime()
    const dockMode = useWorkbenchShellStore(state => state.dockMode)
    const foldersCollapsed = useWorkbenchShellStore(state => state.foldersCollapsed)
    const sidePaneCount = useWorkbenchShellStore(state => state.sidePaneCount)
    const leftPaneCount = useWorkbenchShellStore(state => state.leftPaneCount)
    const openDock = useWorkbenchShellStore(state => state.openDock)
    const openWiki = useWorkbenchShellStore(state => state.openWiki)
    const mobileKeepScreenOn = useSettingsStore(state => state.mobileKeepScreenOn)
    const isVerified = useAuthStore(state => state.isVerified)
    const anlas = useAuthStore(state => state.anlas)
    const tier = useAuthStore(state => state.tier)
    const opusUsage = useAuthStore(state => state.opusUsage)

    const wallet = useMemo(
        () => formatNavWalletSummary({ isVerified, anlas, tier, opusUsage }),
        [isVerified, anlas, tier, opusUsage],
    )

    useEffect(() => {
        notifyAppShellMounted()
    }, [])

    // Phase 13 (Decision 31): start foreground-only generation coordinator and sync keep-screen-on preference.
    useEffect(() => {
        if (!isMobileRuntime) return
        return mobileForegroundCoordinator.start()
    }, [])

    useEffect(() => {
        mobileForegroundCoordinator.setKeepScreenOnPreference(mobileKeepScreenOn)
    }, [mobileKeepScreenOn])

    // Android hardware/gesture Back handler wired to LIFO back stack (Decision 31).
    const pathnameRef = useRef(pathname)
    pathnameRef.current = pathname
    const searchRef = useRef(search)
    searchRef.current = search

    useEffect(() => {
        if (!isAndroidRuntime) return
        let disposed = false
        let activeListener: NativeBackButtonListener | null = null

        void registerNativeBackButton(() => {
            const isHomeRoute = pathnameRef.current === '/'
            const hasActiveGeneration =
                mobileForegroundCoordinator.getSnapshot().pendingIntent !== null
                || scheduler.getSnapshot().running
                || smartToolsRuntime.getSnapshot().busyToolId !== null
                || styleLabWorkbenchRuntime.getSnapshot().sampling
                || backend.gateStatus.getSnapshot().activeRequest !== null

            const outcome = mobileBackStack.handleBackPress({
                isHomeRoute,
                hasActiveGeneration,
            })

            switch (outcome.action) {
                case 'closed-layer':
                    return
                case 'navigate-home':
                    navigate(searchRef.current ? `/${searchRef.current}` : '/')
                    return
                case 'warn-active-generation':
                    toast({
                        title: t('mobile.back.activeGeneration', '진행 중인 1장을 저장하는 중이에요. 완료 후 종료해 주세요.'),
                    })
                    return
                case 'toast-confirm-exit':
                    toast({
                        title: t('mobile.back.confirmExit', '한 번 더 누르면 앱을 종료해요.'),
                    })
                    return
                case 'exit-app':
                    void exitNativeApplication()
                    return
            }
        }).then(listener => {
            if (disposed) {
                void listener.unregister()
            } else {
                activeListener = listener
            }
        }).catch(() => undefined)

        return () => {
            disposed = true
            if (activeListener) {
                const toUnregister = activeListener
                activeListener = null
                void toUnregister.unregister().catch(() => undefined)
            }
        }
    }, [backend, navigate, scheduler, t])

    // Subscribe once globally to production completion / pause events (toast + OS notification).
    useEffect(() => {
        return scheduler.subscribeEvents(event => {
            toast({
                title: event.title,
                description: event.description,
                variant: event.variant,
            })
            if (event.type === 'completed' && !isMobileRuntime) {
                void sendSystemNotification(event.title, event.description ?? '')
            }
        })
    }, [scheduler])

    // Global Ctrl+. pauses running production from any of the 7 screens (even with an overlay open).
    useWorkbenchAction({
        actionId: 'global.queuePause',
        blockId: '*',
        when: () => true,
        run: () => {
            if (!scheduler.pause()) {
                toast({ title: t('workbench.queueBar.noRunning', '실행 중인 대기열이 없어요') })
            }
            return true
        },
    })

    // F1 on Data/Settings navigates to the Launch Center Wiki (Library, Tools, and Style Lab keep their own page F1 guides).
    useWorkbenchAction({
        actionId: 'global.help',
        blockId: '*',
        when: () => (pageId === 'data' || pageId === 'settings') && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            openWiki()
            navigate(search ? `/${search}` : '/')
            return true
        },
    })

    // Global Ctrl+Enter on non-image screens resumes/starts production (requiring confirmation if paid).
    useWorkbenchAction({
        actionId: 'global.generate',
        blockId: '*',
        when: () => {
            if (pageId === 'images' || workbenchFocusRegistry.hasOpenOverlay()) return false
            const active = document.activeElement
            if (active instanceof Element && active.closest('input, textarea, select, [contenteditable="true"]')) {
                return false
            }
            return productionSnap.stats.runnableLeft > 0 || (productionSnap.running && productionSnap.stopping)
        },
        run: () => {
            void scheduler.start({ requireExplicitConfirmIfPaid: !productionSnap.running })
            return true
        },
    })

    // Allow Alt+V from non-image screens to jump straight into multi generation on the Images dock.
    useWorkbenchAction({
        actionId: 'zone.bottom',
        blockId: '*',
        when: () => pageId !== 'images' && pageId !== 'tools',
        run: () => {
            openDock('multi')
            navigate(search ? `/${search}` : '/')
            return true
        },
    })

    const isWorkbenchNative = WORKBENCH_NATIVE_ROUTES.includes(pathname)

    const navRef = useRef<HTMLElement | null>(null)
    const navPagesRef = useRef<HTMLElement | null>(null)
    const [canScrollNavRight, setCanScrollNavRight] = useState(false)

    useEffect(() => {
        const nav = navRef.current
        if (!nav || typeof ResizeObserver === 'undefined') return
        const syncChromeTop = () => {
            const bottom = Math.round(nav.getBoundingClientRect().bottom)
            if (bottom > 0) {
                document.documentElement.style.setProperty('--chrome-top', `${bottom}px`)
            }
        }
        syncChromeTop()
        const observer = new ResizeObserver(syncChromeTop)
        observer.observe(nav)
        window.addEventListener('resize', syncChromeTop)
        return () => {
            observer.disconnect()
            window.removeEventListener('resize', syncChromeTop)
        }
    }, [])

    useEffect(() => {
        const scroller = navPagesRef.current
        if (!scroller) return
        const syncFade = () => {
            const remaining = scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft
            setCanScrollNavRight(remaining > 4)
        }
        syncFade()
        scroller.addEventListener('scroll', syncFade, { passive: true })
        window.addEventListener('resize', syncFade)
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncFade) : null
        observer?.observe(scroller)
        return () => {
            scroller.removeEventListener('scroll', syncFade)
            window.removeEventListener('resize', syncFade)
            observer?.disconnect()
        }
    }, [])

    return (
        <div
            className={cn(
                'nb-app workspace-shell',
                isAndroidRuntime && 'android-landscape-safe-inline',
            )}
            data-page={pageId}
            data-dock-mode={pageId === 'images' ? dockMode : undefined}
            data-folders-collapsed={pageId === 'images' && foldersCollapsed ? 'true' : undefined}
            data-side-open={sidePaneCount > 0 ? 'true' : undefined}
            data-has-left={leftPaneCount > 0 ? 'true' : undefined}
            style={isMobileRuntime ? {
                // Some Android WebViews report zero CSS safe-area insets despite edge-to-edge system bars.
                paddingTop: isAndroidRuntime ? 'max(1.5rem, env(safe-area-inset-top))' : 'env(safe-area-inset-top)',
                paddingBottom: isAndroidRuntime ? 'max(3.5rem, env(safe-area-inset-bottom))' : 'env(safe-area-inset-bottom)',
                paddingLeft: 'env(safe-area-inset-left)',
                paddingRight: 'env(safe-area-inset-right)',
                ['--nb-safe-top' as string]: isAndroidRuntime ? 'max(1.5rem, env(safe-area-inset-top))' : 'env(safe-area-inset-top, 0px)',
                ['--nb-safe-bottom' as string]: isAndroidRuntime ? 'max(3.5rem, env(safe-area-inset-bottom))' : 'env(safe-area-inset-bottom, 0px)',
            } : undefined}
        >
            <div className="nb-titlebar-slot">
                {!isMac && !isMobileRuntime && <CustomTitleBar />}
            </div>

            <header ref={navRef} data-block="nav">
                <Link to="/" className="nb-nav-brand">
                    NAI <span>Blue</span>
                </Link>
                <div
                    className="nb-nav-pages-wrap"
                    data-scroll-right={canScrollNavRight ? 'true' : undefined}
                >
                    <nav ref={navPagesRef} className="nb-nav-pages" aria-label={t('nav.primary', '주 메뉴')}>
                        {PRIMARY_NAVIGATION_ITEMS.map(item => {
                            const active = isNavigationPathActive(pathname, item)
                            const label = t(item.labelKey, item.fallbackLabel)
                            return (
                                <Link
                                    key={item.id}
                                    to={item.path}
                                    aria-current={active ? 'page' : undefined}
                                    title={label}
                                    data-current={active ? 'true' : undefined}
                                    className="nb-nav-tab"
                                >
                                    <span>{label}</span>
                                    {supportsKeyboardShortcuts && (
                                        <kbd className="nb-kbd" aria-hidden="true">
                                            {formatKeyChordDisplay(`Ctrl+${item.tabNumber}`)}
                                        </kbd>
                                    )}
                                </Link>
                            )
                        })}
                    </nav>
                    {canScrollNavRight && (
                        <button
                            type="button"
                            className="nb-nav-scroll-next"
                            aria-label={t('nav.scrollMoreTabs', '오른쪽 탭 더 보기')}
                            onClick={() => navPagesRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
                        >
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </button>
                    )}
                </div>
                <div className="nb-nav-pinned">
                    {UTIL_NAVIGATION_ITEMS.map(item => {
                        const active = isNavigationPathActive(pathname, item)
                        const label = t(item.labelKey, item.fallbackLabel)
                        return (
                            <Link
                                key={item.id}
                                to={item.path}
                                aria-current={active ? 'page' : undefined}
                                aria-label={label}
                                title={label}
                                data-current={active ? 'true' : undefined}
                                className="nb-nav-tab nb-nav-util"
                            >
                                <Settings className="h-5 w-5" aria-hidden="true" />
                                {supportsKeyboardShortcuts && (
                                    <kbd className="nb-kbd" aria-hidden="true">
                                        {formatKeyChordDisplay(`Ctrl+${item.tabNumber}`)}
                                    </kbd>
                                )}
                            </Link>
                        )
                    })}
                    <Link
                        to={buildSettingsSectionUrl('account', search)}
                        className="nb-nav-wallet"
                        data-testid="nav-wallet"
                        title={t('workbench.wallet.tooltip', 'NovelAI 계정 설정으로 이동')}
                    >
                        <span className={cn(!wallet.connected && 'nb-nav-wallet-muted')}>
                            {wallet.fullText}
                        </span>
                    </Link>
                </div>
            </header>

            {/* The drawer renders its own trigger; data sub-bar opens it on demand. */}
            <div className="[&>button]:hidden">
                <DiagnosticDrawer />
            </div>

            <div className="nb-stage">
                {isMobileRuntime && <MobileReturnResumeBanner className="nb-stage-fg-banner" />}
                {isWorkbenchNative ? (
                    children
                ) : (
                    <main className="nb-stage-legacy">
                        {children}
                    </main>
                )}
            </div>

            <BottomQueueBar />
            <BottomShortcutLegend pageId={pageId} />

            {productionSnap.pendingConsent && (
                <AnlasConsentDialog
                    open
                    title={
                        productionSnap.pendingConsent.isReconsent
                            ? t('workbench.production.reconsentTitle', '생산 예상 Anlas가 바뀌어 다시 동의가 필요해요')
                            : t('workbench.production.consentTitle', '대량 생산 예상 Anlas를 확인해 주세요')
                    }
                    description={
                        productionSnap.pendingConsent.reason === 'pricing-basis-changed'
                            ? t('workbench.production.reconsentPricing', 'Opus 무료 한도 또는 요금 기준이 바뀌었어요. 바뀐 비용으로 이어서 생성할까요?')
                            : productionSnap.pendingConsent.isReconsent
                                ? t('workbench.production.reconsentChanged', '실행 중 씬·캐릭터 설정이나 조합이 바뀌어 직전 동의 금액을 넘겼어요.')
                                : t('workbench.production.consentDesc', '생산 시작 전 계획 전체의 예상 Anlas를 한 번 동의받아요.')
                    }
                    totalAnlas={productionSnap.pendingConsent.remainingTotalAnlas}
                    confirmLabel={
                        productionSnap.pendingConsent.isReconsent
                            ? t('workbench.production.reconsentConfirm', '동의하고 이어서 생성')
                            : t('workbench.production.consentConfirm', '동의하고 생산 시작')
                    }
                    lines={[
                        {
                            label: t('workbench.production.consentRemaining', '남은 생성 장수'),
                            value: `${productionSnap.pendingConsent.totalRemainingImages.toLocaleString('ko-KR')}장`,
                        },
                        {
                            label: t('workbench.production.consentRemainingCost', '남은 계획 예상 비용'),
                            value: `${productionSnap.pendingConsent.remainingTotalAnlas.toLocaleString('ko-KR')} Anlas`,
                        },
                        ...(productionSnap.pendingConsent.isReconsent
                            ? [{
                                label: t('workbench.production.consentApprovedPrev', '직전 동의 총액'),
                                value: `${productionSnap.pendingConsent.approvedTotalAnlas.toLocaleString('ko-KR')} Anlas`,
                            }]
                            : []),
                    ]}
                    onConfirm={() => void scheduler.approveConsentAndStart()}
                    onCancel={() => scheduler.dismissPendingConsent()}
                />
            )}
        </div>
    )
}
