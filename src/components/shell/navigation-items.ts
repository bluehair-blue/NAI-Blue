import type { ShortcutAction } from '@/stores/shortcut-store'

export interface NavigationItem {
    readonly path: string
    readonly labelKey: string
    readonly fallbackLabel: string
    readonly shortcutAction?: ShortcutAction
}

/** Screens that survive the generation-screen teardown; the interim menu and page-cycling keys share this order. */
export const NAVIGATION_ITEMS: readonly NavigationItem[] = [
    { path: '/tools', labelKey: 'smartTools.title', fallbackLabel: '스마트 툴', shortcutAction: 'navigate:tools' },
    { path: '/style-lab', labelKey: 'nav.styleLab', fallbackLabel: '그림체 연구소' },
    { path: '/library', labelKey: 'nav.library', fallbackLabel: '라이브러리', shortcutAction: 'navigate:library' },
    { path: '/trash', labelKey: 'nav.trash', fallbackLabel: '휴지통' },
    { path: '/data', labelKey: 'nav.dataHub', fallbackLabel: '데이터 허브' },
    { path: '/r2', labelKey: 'nav.r2Upload', fallbackLabel: 'R2 업로드' },
    { path: '/web', labelKey: 'nav.web', fallbackLabel: '웹', shortcutAction: 'navigate:web' },
    { path: '/settings', labelKey: 'nav.settings', fallbackLabel: '설정', shortcutAction: 'navigate:settings' },
]

export const NAVIGATION_SHORTCUT_ROUTES: Partial<Record<ShortcutAction, string>> = Object.fromEntries(
    NAVIGATION_ITEMS.flatMap((item): Array<[ShortcutAction, string]> => (
        item.shortcutAction ? [[item.shortcutAction, item.path]] : []
    )),
)

export function isNavigationPathActive(pathname: string, itemPath: string): boolean {
    return pathname === itemPath || pathname.startsWith(`${itemPath}/`)
}

/** Routes outside the menu start the cycle from its first (next) or last (previous) entry. */
export function getAdjacentNavigationRoute(pathname: string, direction: 'next' | 'prev'): string {
    const order = NAVIGATION_ITEMS.map(item => item.path)
    const currentIndex = order.findIndex(path => isNavigationPathActive(pathname, path))
    if (currentIndex === -1) return direction === 'next' ? order[0] : order[order.length - 1]
    const offset = direction === 'next' ? 1 : -1
    return order[(currentIndex + offset + order.length) % order.length]
}
