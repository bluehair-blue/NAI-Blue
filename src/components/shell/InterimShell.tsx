import { type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Moon, Sun } from 'lucide-react'
import '@/styles/workspace.css'
import { cn } from '@/lib/utils'
import { DiagnosticDrawer } from '@/components/diagnostics/DiagnosticDrawer'
import { isAndroidRuntime, isMobileRuntime } from '@/platform/runtime'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { useThemeStore } from '@/stores/theme-store'
import { CustomTitleBar } from './CustomTitleBar'
import { isNavigationPathActive, NAVIGATION_ITEMS } from './navigation-items'

const isMac = navigator.platform.toUpperCase().includes('MAC') || navigator.userAgent.toUpperCase().includes('MAC')
const FULL_BLEED_ROUTES = ['/library', '/settings', '/data', '/trash']
const NAV_LINK = 'inline-flex min-h-11 shrink-0 items-center rounded-control px-3 text-base font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:text-foreground'

/**
 * Holds the screens that outlived the generation-screen teardown until the new
 * generation screen brings its own frame. Window controls, the diagnostic
 * drawer and mobile safe areas stay because the surviving screens need them.
 */
export function InterimShell({ children }: { children: ReactNode }) {
    const { t } = useTranslation()
    const { pathname } = useLocation()
    const theme = useThemeStore(state => state.theme)
    const setTheme = useThemeStore(state => state.setTheme)
    const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    const ThemeIcon = isDark ? Sun : Moon

    return (
        <div
            className={cn(
                'workspace-shell flex h-screen flex-col overflow-hidden bg-background',
                isAndroidRuntime && 'android-landscape-safe-inline',
            )}
            style={isMobileRuntime ? {
                // Some Android WebViews report zero CSS safe-area insets despite edge-to-edge system bars.
                paddingTop: isAndroidRuntime ? 'max(1.5rem, env(safe-area-inset-top))' : 'env(safe-area-inset-top)',
                paddingBottom: isAndroidRuntime ? 'max(3.5rem, env(safe-area-inset-bottom))' : 'env(safe-area-inset-bottom)',
            } : undefined}
        >
            {!isMac && !isMobileRuntime && <CustomTitleBar />}
            <header className="flex shrink-0 flex-wrap items-center gap-1 bg-card px-3 py-2">
                <Link to="/" className={cn(NAV_LINK, 'font-semibold text-foreground')} aria-current={pathname === '/' ? 'page' : undefined}>
                    NAI Blue
                </Link>
                <nav className="flex min-w-0 flex-wrap items-center gap-1">
                    {NAVIGATION_ITEMS.map(item => (
                        <Link
                            key={item.path}
                            to={item.path}
                            className={NAV_LINK}
                            aria-current={isNavigationPathActive(pathname, item.path) ? 'page' : undefined}
                        >
                            {t(item.labelKey, item.fallbackLabel)}
                        </Link>
                    ))}
                </nav>
                <button type="button" className={cn(NAV_LINK, 'ml-auto')} onClick={() => useDiagnosticsStore.getState().openDrawer()}>
                    {t('diagnosticDrawer.open')}
                </button>
                <button
                    type="button"
                    className={cn(NAV_LINK, 'min-w-11 justify-center')}
                    onClick={() => setTheme(isDark ? 'light' : 'dark')}
                    aria-label={isDark ? t('folderWorkbench.design.toLight', '밝은 화면으로 바꾸기') : t('folderWorkbench.design.toDark', '어두운 화면으로 바꾸기')}
                >
                    <ThemeIcon className="h-[18px] w-[18px]" aria-hidden="true" />
                </button>
            </header>
            {/* The drawer renders its own trigger; the header button above replaces it. */}
            <div className="[&>button]:hidden">
                <DiagnosticDrawer />
            </div>
            <main className={cn(
                'workspace-content relative min-h-0 min-w-0 flex-1',
                FULL_BLEED_ROUTES.includes(pathname) ? 'overflow-hidden p-0' : 'workspace-content-inset overflow-y-auto',
            )}>
                {children}
            </main>
        </div>
    )
}
