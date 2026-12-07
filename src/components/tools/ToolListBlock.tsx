import { useCallback, useEffect, useRef, useState } from 'react'
import { SMART_TOOL_GROUPS, SMART_TOOLS_CATALOG } from '@/domain/smart-tools/catalog'
import type { SmartToolId } from '@/domain/smart-tools/types'
import { ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface ToolListBlockProps {
    readonly selectedToolId: SmartToolId
    readonly isOpus?: boolean
    readonly onSelectTool: (toolId: SmartToolId) => void
}

const OPUS_FREE_SMART_TOOLS: ReadonlySet<SmartToolId> = new Set([
    'i2i',
    'inpaint',
    'lineart',
    'sketch',
    'colorize',
    'emotion',
    'declutter',
])

export function ToolListBlock({
    selectedToolId,
    isOpus = false,
    onSelectTool,
}: ToolListBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const [hasMoreBelow, setHasMoreBelow] = useState(false)

    const updateScrollCue = useCallback(() => {
        const el = bodyRef.current
        if (!el) return
        setHasMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 2)
    }, [])

    // Keep the active tool scrolled into view on tab return and keep scroll-cue accurate on resize.
    useEffect(() => {
        const el = bodyRef.current
        if (!el) return
        el.querySelector<HTMLElement>(`[data-tool-id="${selectedToolId}"]`)?.scrollIntoView({ block: 'nearest' })
        updateScrollCue()
        if (typeof ResizeObserver === 'undefined') return
        const ro = new ResizeObserver(updateScrollCue)
        ro.observe(el)
        return () => ro.disconnect()
    }, [selectedToolId, updateScrollCue])

    const focusList = useCallback(() => {
        bodyRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'tool-list',
        title: '도구',
        slot: 'left',
        page: 'tools',
        ref: blockRef,
        onFocus: focusList,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('tool-stage', false)
            return true
        },
    })

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return

        const currentIdx = Math.max(0, SMART_TOOLS_CATALOG.findIndex(t => t.id === selectedToolId))
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const nextIdx = (currentIdx + (event.key === 'ArrowDown' ? 1 : -1) + SMART_TOOLS_CATALOG.length) % SMART_TOOLS_CATALOG.length
            const nextTool = SMART_TOOLS_CATALOG[nextIdx]
            onSelectTool(nextTool.id)
            if (document.activeElement && document.activeElement !== bodyRef.current) {
                bodyRef.current?.focus({ preventScroll: true })
            }
            bodyRef.current?.querySelector<HTMLElement>(`[data-tool-id="${nextTool.id}"]`)?.scrollIntoView({ block: 'nearest' })
            return
        }
        if (event.key === 'Tab') {
            event.preventDefault()
            const currentGroup = SMART_TOOLS_CATALOG[currentIdx].group
            const gIdx = SMART_TOOL_GROUPS.findIndex(g => g.id === currentGroup)
            const nextGroup = SMART_TOOL_GROUPS[(gIdx + (event.shiftKey ? -1 : 1) + SMART_TOOL_GROUPS.length) % SMART_TOOL_GROUPS.length]
            const firstInGroup = SMART_TOOLS_CATALOG.find(t => t.group === nextGroup.id)
            if (firstInGroup) {
                onSelectTool(firstInGroup.id)
                bodyRef.current?.querySelector<HTMLElement>(`[data-tool-id="${firstInGroup.id}"]`)?.scrollIntoView({ block: 'nearest' })
            }
            return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            workbenchFocusRegistry.goToZone('tool-options', false)
        }
    }

    return (
        <aside
            ref={blockRef}
            data-block="tool-list"
            data-more={hasMoreBelow ? 'true' : undefined}
            className="nb-tool-list"
            aria-label="스마트 툴 목록"
        >
            <header className="nb-tool-list-head">
                <ZoneHead title="도구" zoneId="tool-list" slot="left" />
            </header>
            <div
                ref={bodyRef}
                tabIndex={0}
                className="nb-tool-list-body"
                onScroll={updateScrollCue}
                onKeyDown={handleKeyDown}
            >
                {SMART_TOOL_GROUPS.map(group => {
                    const items = SMART_TOOLS_CATALOG.filter(t => t.group === group.id)
                    return (
                        <section key={group.id} className="nb-tool-group" aria-label={group.label}>
                            <div className="nb-tool-group-title">{group.label}</div>
                            {items.map(tool => {
                                const current = tool.id === selectedToolId
                                const isOpusFreeEligible = isOpus && OPUS_FREE_SMART_TOOLS.has(tool.id)
                                const badgeLabel = isOpusFreeEligible ? 'Opus 무료' : tool.badge
                                const badgeKind = isOpusFreeEligible ? '무료' : tool.badge
                                return (
                                    <button
                                        key={tool.id}
                                        type="button"
                                        tabIndex={-1}
                                        data-tool-id={tool.id}
                                        data-current={current ? 'true' : undefined}
                                        aria-current={current ? 'true' : undefined}
                                        className="nb-tool-row"
                                        title={isOpusFreeEligible ? 'Opus 기본 해상도·스텝 구간 무료 (초과 시 Anlas)' : undefined}
                                        onClick={() => onSelectTool(tool.id)}
                                        onDoubleClick={() => workbenchFocusRegistry.goToZone('tool-options', false)}
                                    >
                                        <span className="nb-tool-row-name">{tool.name}</span>
                                        {badgeLabel && (
                                            <span className="nb-tool-row-badge" data-kind={badgeKind}>
                                                {badgeLabel}
                                            </span>
                                        )}
                                    </button>
                                )
                            })}
                        </section>
                    )
                })}
            </div>
        </aside>
    )
}
