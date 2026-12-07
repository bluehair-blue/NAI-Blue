import { useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, KeyRound, Keyboard, Palette, Settings2 } from 'lucide-react'
import { PageLeft, ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { SETTINGS_SECTIONS, type SettingsSectionId } from '@/domain/workbench/section-routes'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { isMobileRuntime } from '@/platform/runtime'

const SECTION_ICONS: Readonly<Record<SettingsSectionId, typeof Settings2>> = {
    general: Settings2,
    display: Palette,
    account: KeyRound,
    storage: FolderOpen,
    shortcuts: Keyboard,
}

export interface SettingsMenuBlockProps {
    readonly section: SettingsSectionId
    readonly accountConnected: boolean
    readonly modifiedShortcutCount: number
    readonly onSelectSection: (section: SettingsSectionId) => void
}

export function SettingsMenuBlock({
    section,
    accountConnected,
    modifiedShortcutCount,
    onSelectSection,
}: SettingsMenuBlockProps) {
    const { t } = useTranslation()
    const visibleSections = isMobileRuntime
        ? SETTINGS_SECTIONS.filter(item => item.id !== 'shortcuts')
        : SETTINGS_SECTIONS
    const blockRef = useRef<HTMLElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)

    const focusMenu = useCallback(() => {
        bodyRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'set-menu',
        title: t('settingsPage.menuTitle', '섹션'),
        slot: 'left',
        page: 'settings',
        ref: blockRef,
        onFocus: focusMenu,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('set-main', false)
            return true
        },
    })

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        const idx = Math.max(0, visibleSections.findIndex(item => item.id === section))
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const delta = event.key === 'ArrowDown' ? 1 : -1
            const next = visibleSections[(idx + delta + visibleSections.length) % visibleSections.length]
            onSelectSection(next.id)
            return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            workbenchFocusRegistry.goToZone('set-main', false)
        }
    }

    const metaFor = (id: SettingsSectionId): string => {
        if (id === 'account') return accountConnected ? t('settingsPage.accountStatus.connected', '연결됨') : t('settingsPage.accountStatus.empty', '미등록')
        if (id === 'shortcuts' && modifiedShortcutCount > 0) return `${modifiedShortcutCount}`
        return ''
    }

    return (
        <PageLeft blockId="set-menu" elementRef={blockRef}>
            <div className="nb-ds-menu" aria-label={t('settingsPage.menuAria', '설정 섹션')}>
                <header className="nb-ds-menu-head">
                    <ZoneHead title={t('settingsPage.menuTitle', '섹션')} zoneId="set-menu" slot="left" />
                </header>
                <div
                    ref={bodyRef}
                    tabIndex={0}
                    className="nb-ds-menu-body"
                    onKeyDown={handleKeyDown}
                >
                    {visibleSections.map(item => {
                        const Icon = SECTION_ICONS[item.id]
                        const current = item.id === section
                        const meta = metaFor(item.id)
                        return (
                            <button
                                key={item.id}
                                type="button"
                                tabIndex={-1}
                                data-settings-section={item.id}
                                data-current={current ? 'true' : undefined}
                                aria-current={current ? 'true' : undefined}
                                className="nb-ds-menu-row"
                                onClick={() => onSelectSection(item.id)}
                                onDoubleClick={() => workbenchFocusRegistry.goToZone('set-main', false)}
                            >
                                <Icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
                                <span className="nb-ds-menu-label">{item.label}</span>
                                {meta && <span className="nb-ds-menu-meta">{meta}</span>}
                            </button>
                        )
                    })}
                </div>
            </div>
        </PageLeft>
    )
}
