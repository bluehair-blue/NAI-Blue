import type { WorkbenchPageId } from '@/domain/shortcuts/types'

export interface NavigationItem {
    readonly id: WorkbenchPageId
    readonly path: string
    readonly labelKey: string
    readonly fallbackLabel: string
    readonly tabNumber: number
    readonly iconOnly?: boolean
    /** Legacy routes temporarily hosted under this top-level tab during incremental migration. */
    readonly aliases?: readonly string[]
}

/**
 * Seven top-level navigation tabs matching the new workbench shell (Decision 16).
 * Order drives both the top bar and fixed Ctrl+1~7 / Ctrl+PgUp/PgDn switching.
 */
export const NAVIGATION_ITEMS: readonly NavigationItem[] = Object.freeze([
    {
        id: 'images',
        path: '/',
        labelKey: 'nav.images',
        fallbackLabel: '이미지',
        tabNumber: 1,
        aliases: ['/library'],
    },
    {
        id: 'presets',
        path: '/presets',
        labelKey: 'nav.presets',
        fallbackLabel: '프리셋',
        tabNumber: 2,
    },
    {
        id: 'characters',
        path: '/characters',
        labelKey: 'nav.characters',
        fallbackLabel: '캐릭터',
        tabNumber: 3,
    },
    {
        id: 'tools',
        path: '/tools',
        labelKey: 'nav.workbenchTools',
        fallbackLabel: '스마트 툴',
        tabNumber: 4,
    },
    {
        id: 'stylelab',
        path: '/style-lab',
        labelKey: 'nav.workbenchStyleLab',
        fallbackLabel: '그림체 연구소',
        tabNumber: 5,
    },
    {
        id: 'data',
        path: '/data',
        labelKey: 'nav.data',
        fallbackLabel: '데이터',
        tabNumber: 6,
        aliases: ['/trash', '/r2'],
    },
    {
        id: 'settings',
        path: '/settings',
        labelKey: 'nav.settings',
        fallbackLabel: '설정',
        tabNumber: 7,
        iconOnly: true,
    },
])

export function isNavigationPathActive(pathname: string, item: NavigationItem | string): boolean {
    if (typeof item === 'string') {
        if (item === '/') return pathname === '/'
        return pathname === item || pathname.startsWith(`${item}/`)
    }
    const candidates = [item.path, ...(item.aliases ?? [])]
    return candidates.some(candidate => {
        if (candidate === '/') return pathname === '/'
        return pathname === candidate || pathname.startsWith(`${candidate}/`)
    })
}

export function resolvePageIdFromPathname(pathname: string): WorkbenchPageId {
    const matched = NAVIGATION_ITEMS.find(item => isNavigationPathActive(pathname, item))
    return matched?.id ?? 'images'
}

export function getNavigationRouteByNumber(tabNumber: number): string | null {
    return NAVIGATION_ITEMS.find(item => item.tabNumber === tabNumber)?.path ?? null
}

/** Cycles through the seven top-level tabs in order, wrapping at both ends. */
export function getAdjacentNavigationRoute(pathname: string, direction: 'next' | 'prev'): string {
    const currentIndex = NAVIGATION_ITEMS.findIndex(item => isNavigationPathActive(pathname, item))
    if (currentIndex === -1) {
        return direction === 'next' ? NAVIGATION_ITEMS[0].path : NAVIGATION_ITEMS[NAVIGATION_ITEMS.length - 1].path
    }
    const offset = direction === 'next' ? 1 : -1
    return NAVIGATION_ITEMS[(currentIndex + offset + NAVIGATION_ITEMS.length) % NAVIGATION_ITEMS.length].path
}
