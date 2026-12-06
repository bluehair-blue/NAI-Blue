import { useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
    Activity,
    Bot,
    CloudUpload,
    Database,
    Link2,
    ScanSearch,
    Trash2,
} from 'lucide-react'
import { PageLeft, ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { DATA_SECTIONS, type DataSectionId } from '@/domain/workbench/section-routes'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

const DATA_ICONS: Readonly<Record<DataSectionId, typeof Trash2>> = {
    info: ScanSearch,
    trash: Trash2,
    r2: CloudUpload,
    backup: Database,
    sync: Link2,
    agents: Bot,
    logs: Activity,
}

const GROUP_ORDER = ['이미지', '보관', '연결', '점검'] as const

export interface DataMenuBlockProps {
    readonly section: DataSectionId
    readonly meta: Readonly<Partial<Record<DataSectionId, string>>>
    readonly onSelectSection: (section: DataSectionId) => void
}

export function DataMenuBlock({
    section,
    meta,
    onSelectSection,
}: DataMenuBlockProps) {
    const { t } = useTranslation()
    const blockRef = useRef<HTMLElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)

    const focusMenu = useCallback(() => {
        bodyRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'data-menu',
        title: t('dataHub.menuTitle', '항목'),
        slot: 'left',
        page: 'data',
        ref: blockRef,
        onFocus: focusMenu,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('data-main', false)
            return true
        },
    })

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        const idx = Math.max(0, DATA_SECTIONS.findIndex(item => item.id === section))
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const delta = event.key === 'ArrowDown' ? 1 : -1
            const next = DATA_SECTIONS[(idx + delta + DATA_SECTIONS.length) % DATA_SECTIONS.length]
            onSelectSection(next.id)
            return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            workbenchFocusRegistry.goToZone('data-main', false)
        }
    }

    return (
        <PageLeft blockId="data-menu" elementRef={blockRef}>
            <div className="nb-ds-menu" aria-label={t('dataHub.menuAria', '데이터 항목')}>
                <header className="nb-ds-menu-head">
                    <ZoneHead title={t('dataHub.menuTitle', '항목')} zoneId="data-menu" slot="left" />
                </header>
                <div
                    ref={bodyRef}
                    tabIndex={0}
                    className="nb-ds-menu-body"
                    onKeyDown={handleKeyDown}
                >
                    {GROUP_ORDER.map(groupName => {
                        const groupItems = DATA_SECTIONS.filter(item => item.group === groupName)
                        return (
                            <section key={groupName} className="nb-ds-menu-group" aria-label={groupName}>
                                <div className="nb-ds-menu-group-title">{groupName}</div>
                                {groupItems.map(item => {
                                    const Icon = DATA_ICONS[item.id]
                                    const current = item.id === section
                                    const badge = meta[item.id]
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            tabIndex={-1}
                                            data-data-section={item.id}
                                            data-current={current ? 'true' : undefined}
                                            aria-current={current ? 'true' : undefined}
                                            className="nb-ds-menu-row"
                                            onClick={() => onSelectSection(item.id)}
                                            onDoubleClick={() => workbenchFocusRegistry.goToZone('data-main', false)}
                                        >
                                            <Icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
                                            <span className="nb-ds-menu-label">{item.label}</span>
                                            {badge && <span className="nb-ds-menu-meta">{badge}</span>}
                                        </button>
                                    )
                                })}
                            </section>
                        )
                    })}
                </div>
            </div>
        </PageLeft>
    )
}
