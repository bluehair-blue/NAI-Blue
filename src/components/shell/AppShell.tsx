import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ArrowLeftRight, Settings } from 'lucide-react'
import '@/styles/workspace.css'
import '@/styles/workbench.css'
import { DiagnosticDrawer } from '@/components/diagnostics/DiagnosticDrawer'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import { ACTION_BY_ID, PAGE_LABELS } from '@/domain/shortcuts/keymap'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import type { WorkbenchPageId } from '@/domain/shortcuts/types'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { formatNavWalletSummary } from '@/lib/workbench/wallet-format'
import { cn } from '@/lib/utils'
import { isAndroidRuntime, isMobileRuntime, supportsKeyboardShortcuts } from '@/platform/runtime'
import { useAuthStore } from '@/stores/auth-store'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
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
const FULL_BLEED_LEGACY_ROUTES = ['/library', '/settings', '/data', '/trash']
const WORKBENCH_NATIVE_ROUTES = ['/', '/presets', '/characters']
const DATA_SUB_ROUTES = ['/data', '/trash', '/r2']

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

function BottomQueueBar() {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const backend = useWorkbenchBackend()
    const productionOpen = useWorkbenchShellStore(state => state.productionOpen)
    const toggleProduction = useWorkbenchShellStore(state => state.toggleProduction)
    const openProduction = useWorkbenchShellStore(state => state.openProduction)
    const shortcutsEnabled = useShortcutStore(state => state.enabled)

    const gateSnapshot = useSyncExternalStore(
        backend.gateStatus.subscribe,
        backend.gateStatus.getSnapshot,
        backend.gateStatus.getSnapshot,
    )

    // Tick once per second only while a request-gate cooldown countdown is active.
    const [nowMs, setNowMs] = useState(() => Date.now())
    useEffect(() => {
        if (gateSnapshot.cooldownUntilMs === null) return
        setNowMs(Date.now())
        const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [gateSnapshot.cooldownUntilMs])

    const cooldownSeconds = gateSnapshot.cooldownUntilMs !== null
        ? Math.max(0, Math.ceil((gateSnapshot.cooldownUntilMs - nowMs) / 1000))
        : 0

    const handleOpenProduction = () => {
        if (pathname === '/') {
            toggleProduction()
        } else {
            openProduction()
            navigate('/')
        }
    }

    const activeKindLabel = gateSnapshot.activeRequest
        ? (GATE_KIND_LABELS[gateSnapshot.activeRequest.kind] ?? gateSnapshot.activeRequest.kind)
        : null
    const waiterSuffix = gateSnapshot.gateWaiterCount > 0
        ? ` · ${t('workbench.queueBar.waiters', '관문 대기 {{count}}건', { count: gateSnapshot.gateWaiterCount })}`
        : ''

    return (
        <div data-block="tray" aria-label={t('workbench.queueBar.label', '대기열 상태')}>
            <div className="nb-tray-left">
                <span className="nb-tray-title">{t('workbench.queueBar.title', '대기열')}</span>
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
                        t('workbench.queueBar.empty', '비어 있음')
                    )}
                </button>
            </div>
            <div className="nb-tray-center" />
            <div className="nb-tray-acts">
                <button
                    type="button"
                    tabIndex={shortcutsEnabled ? -1 : 0}
                    className="nb-act"
                    data-current={pathname === '/' && productionOpen ? 'true' : undefined}
                    onClick={handleOpenProduction}
                >
                    <span>{t('workbench.queueBar.production', '생산 팝업')}</span>
                    <ShortcutBadge actionId="zone.bottom" />
                </button>
            </div>
        </div>
    )
}

function BottomShortcutLegend({ pageId }: { readonly pageId: string }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const legendRef = useRef<HTMLElement | null>(null)
    const hintMode = useShortcutStore(state => state.hintMode)
    const bindings = useShortcutStore(state => state.bindings)
    const cycleHintMode = useShortcutStore(state => state.cycleHintMode)
    const sheetOpen = useWorkbenchShellStore(state => state.sheetOpen)
    const historyOpen = useWorkbenchShellStore(state => state.historyOpen)
    const productionOpen = useWorkbenchShellStore(state => state.productionOpen)
    const registryVersion = useSyncExternalStore(subscribeRegistry, getRegistryVersion, () => 0)
    const [reservedMinHeight, setReservedMinHeight] = useState<number>(0)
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
    }, [activeZone, bindings, registryVersion, sheetOpen, historyOpen, productionOpen])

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
    }, [activeZone, bindings, historyOpen, navigate, pathname, productionOpen, registryVersion, sheetOpen, visibleUiActionIds, t])

    // Reset reserved height on page change or viewport resize so a transient wrap doesn't stick forever.
    useEffect(() => {
        setReservedMinHeight(0)
    }, [pageId])

    useEffect(() => {
        if (!supportsKeyboardShortcuts) {
            document.documentElement.style.setProperty('--legend', '0px')
            return
        }
        const el = legendRef.current
        if (!el || typeof ResizeObserver === 'undefined') return
        let lastWidth = el.offsetWidth
        const sync = () => {
            const width = el.offsetWidth
            if (width !== lastWidth) {
                lastWidth = width
                setReservedMinHeight(0)
            }
            const h = el.offsetHeight
            document.documentElement.style.setProperty('--legend', `${h}px`)
            setReservedMinHeight(prev => Math.max(prev, h))
        }
        sync()
        const observer = new ResizeObserver(sync)
        observer.observe(el)
        return () => observer.disconnect()
    }, [pageId])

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
            style={reservedMinHeight > 0 ? { minHeight: `${reservedMinHeight}px` } : undefined}
        >
            <b>{leftTitle}</b>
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
    const { pathname } = useLocation()
    const navigate = useNavigate()
    const pageId = resolvePageIdFromPathname(pathname)
    const sheetOpen = useWorkbenchShellStore(state => state.sheetOpen)
    const sidePaneCount = useWorkbenchShellStore(state => state.sidePaneCount)
    const leftPaneCount = useWorkbenchShellStore(state => state.leftPaneCount)
    const openProduction = useWorkbenchShellStore(state => state.openProduction)
    const isVerified = useAuthStore(state => state.isVerified)
    const anlas = useAuthStore(state => state.anlas)
    const tier = useAuthStore(state => state.tier)
    const opusUsage = useAuthStore(state => state.opusUsage)

    const wallet = useMemo(
        () => formatNavWalletSummary({ isVerified, anlas, tier, opusUsage }),
        [isVerified, anlas, tier, opusUsage],
    )

    // Allow Alt+V from non-image screens to jump straight into the image production popup.
    useWorkbenchAction({
        actionId: 'zone.bottom',
        blockId: '*',
        when: () => pageId !== 'images' && pageId !== 'tools',
        run: () => {
            openProduction()
            navigate('/')
            return true
        },
    })

    const isWorkbenchNative = WORKBENCH_NATIVE_ROUTES.includes(pathname)
    const isFullBleedLegacy = FULL_BLEED_LEGACY_ROUTES.includes(pathname)
    const isDataSubRoute = DATA_SUB_ROUTES.includes(pathname)
    const isLibraryRoute = pathname === '/library'
    const isImagesSheetOpen = pageId === 'images' && sheetOpen

    const navRef = useRef<HTMLElement | null>(null)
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

    return (
        <div
            className={cn(
                'nb-app workspace-shell',
                isAndroidRuntime && 'android-landscape-safe-inline',
            )}
            data-page={pageId}
            data-sheet-open={isImagesSheetOpen ? 'true' : undefined}
            data-side-open={!isImagesSheetOpen && sidePaneCount > 0 ? 'true' : undefined}
            data-has-left={leftPaneCount > 0 ? 'true' : undefined}
            style={isMobileRuntime ? {
                // Some Android WebViews report zero CSS safe-area insets despite edge-to-edge system bars.
                paddingTop: isAndroidRuntime ? 'max(1.5rem, env(safe-area-inset-top))' : 'env(safe-area-inset-top)',
                paddingBottom: isAndroidRuntime ? 'max(3.5rem, env(safe-area-inset-bottom))' : 'env(safe-area-inset-bottom)',
            } : undefined}
        >
            <div className="nb-titlebar-slot">
                {!isMac && !isMobileRuntime && <CustomTitleBar />}
            </div>

            <header ref={navRef} data-block="nav">
                <Link to="/" className="nb-nav-brand">
                    NAI <span>Blue</span>
                </Link>
                <nav className="nb-nav-pages" aria-label={t('nav.primary', '주 메뉴')}>
                    {NAVIGATION_ITEMS.map(item => {
                        const active = isNavigationPathActive(pathname, item)
                        const label = t(item.labelKey, item.fallbackLabel)
                        return (
                            <Link
                                key={item.id}
                                to={item.path}
                                aria-current={active ? 'page' : undefined}
                                aria-label={item.iconOnly ? label : undefined}
                                title={label}
                                data-current={active ? 'true' : undefined}
                                className={cn('nb-nav-tab', item.iconOnly && 'nb-nav-util')}
                            >
                                {item.iconOnly ? (
                                    <Settings className="h-5 w-5" aria-hidden="true" />
                                ) : (
                                    <span>{label}</span>
                                )}
                                {supportsKeyboardShortcuts && (
                                    <kbd className="nb-kbd" aria-hidden="true">
                                        {formatKeyChordDisplay(`Ctrl+${item.tabNumber}`)}
                                    </kbd>
                                )}
                            </Link>
                        )
                    })}
                </nav>
                <Link
                    to="/settings?section=api"
                    className="nb-nav-wallet"
                    data-testid="nav-wallet"
                    title={t('workbench.wallet.tooltip', 'NovelAI 계정 설정으로 이동')}
                >
                    <span className={cn(!wallet.connected && 'nb-nav-wallet-muted')}>
                        {wallet.fullText}
                    </span>
                </Link>
            </header>

            {/* The drawer renders its own trigger; data sub-bar opens it on demand. */}
            <div className="[&>button]:hidden">
                <DiagnosticDrawer />
            </div>

            <div className="nb-stage">
                {isDataSubRoute && (
                    <div className="nb-sub-bar" aria-label={t('workbench.dataSubNav', '데이터 하위 화면')}>
                        <Link
                            to="/data"
                            className="nb-act"
                            data-current={pathname === '/data' ? 'true' : undefined}
                        >
                            {t('nav.dataHub', '데이터 허브')}
                        </Link>
                        <Link
                            to="/trash"
                            className="nb-act"
                            data-current={pathname === '/trash' ? 'true' : undefined}
                        >
                            {t('nav.trash', '휴지통')}
                        </Link>
                        <Link
                            to="/r2"
                            className="nb-act"
                            data-current={pathname === '/r2' ? 'true' : undefined}
                        >
                            {t('nav.r2Upload', 'R2 업로드')}
                        </Link>
                        <button
                            type="button"
                            className="nb-act ml-auto"
                            onClick={() => useDiagnosticsStore.getState().openDrawer()}
                        >
                            {t('diagnosticDrawer.open', '진단 기록')}
                        </button>
                    </div>
                )}

                {isLibraryRoute && (
                    <div className="nb-sub-bar">
                        <Link to="/" className="nb-act">
                            {t('workbench.backToImages', '이미지 화면으로 돌아가기')}
                        </Link>
                        <span className="text-muted-foreground">
                            {t('workbench.libraryTempNotice', '라이브러리 화면은 6단계 갤러리 이미지 보기 통합 전까지 임시 연결되어 있어요.')}
                        </span>
                    </div>
                )}

                {isWorkbenchNative ? (
                    children
                ) : (
                    <main
                        className="nb-stage-legacy"
                        data-full-bleed={isFullBleedLegacy ? 'true' : undefined}
                    >
                        {children}
                    </main>
                )}
            </div>

            <BottomQueueBar />
            <BottomShortcutLegend pageId={pageId} />
        </div>
    )
}
