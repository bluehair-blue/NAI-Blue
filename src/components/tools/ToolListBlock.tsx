import { useCallback, useEffect, useRef, useState } from 'react'
import {
    Brush,
    Eraser,
    Grid2x2,
    ImagePlus,
    Maximize2,
    Palette,
    PenLine,
    Pencil,
    ScanSearch,
    Scissors,
    Smile,
    Sparkles,
    Wand2,
    type LucideIcon,
} from 'lucide-react'
import { SMART_TOOLS_CATALOG } from '@/domain/smart-tools/catalog'
import type { SmartToolDefinition, SmartToolId } from '@/domain/smart-tools/types'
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

const TOOL_ICONS: Readonly<Record<SmartToolId, LucideIcon>> = {
    inpaint: Brush,
    i2i: ImagePlus,
    mosaic: Grid2x2,
    upscale: Maximize2,
    enhance: Sparkles,
    lineart: PenLine,
    sketch: Pencil,
    colorize: Palette,
    emotion: Smile,
    declutter: Eraser,
    'pixel-snap': Wand2,
    'bg-removal': Scissors,
    style: ScanSearch,
}

type ToolTier = 'opus' | 'anlas' | 'local' | 'external'

const TOOL_TIERS: readonly {
    readonly id: ToolTier
    readonly title: string
    readonly meta: (count: number) => string
}[] = [
    { id: 'opus', title: 'Opus 무료', meta: count => `기본 해상도·스텝 · ${count}개` },
    { id: 'anlas', title: 'Anlas 과금', meta: count => `${count}개` },
    { id: 'local', title: '로컬 처리', meta: count => `무료 · ${count}개` },
    { id: 'external', title: '외부 전송', meta: count => `외부 서버 · ${count}개` },
]

function tierOf(tool: SmartToolDefinition, isOpus: boolean): ToolTier {
    if (tool.remoteExternal) return 'external'
    if (!tool.usesNovelAi) return 'local'
    return isOpus && OPUS_FREE_SMART_TOOLS.has(tool.id) ? 'opus' : 'anlas'
}

export function ToolListBlock({
    selectedToolId,
    isOpus = false,
    onSelectTool,
}: ToolListBlockProps) {
    const strata = TOOL_TIERS
        .map(tier => ({ ...tier, tools: SMART_TOOLS_CATALOG.filter(tool => tierOf(tool, isOpus) === tier.id) }))
        .filter(stratum => stratum.tools.length > 0)
    // Arrow keys and Tab follow what is on screen, not the catalog order.
    const orderedTools = strata.flatMap(stratum => stratum.tools)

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

        const currentIdx = Math.max(0, orderedTools.findIndex(t => t.id === selectedToolId))
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const nextIdx = (currentIdx + (event.key === 'ArrowDown' ? 1 : -1) + orderedTools.length) % orderedTools.length
            const nextTool = orderedTools[nextIdx]
            onSelectTool(nextTool.id)
            if (document.activeElement && document.activeElement !== bodyRef.current) {
                bodyRef.current?.focus({ preventScroll: true })
            }
            bodyRef.current?.querySelector<HTMLElement>(`[data-tool-id="${nextTool.id}"]`)?.scrollIntoView({ block: 'nearest' })
            return
        }
        if (event.key === 'Tab') {
            event.preventDefault()
            const sIdx = Math.max(0, strata.findIndex(s => s.tools.some(t => t.id === selectedToolId)))
            const firstInNext = strata[(sIdx + (event.shiftKey ? -1 : 1) + strata.length) % strata.length].tools[0]
            onSelectTool(firstInNext.id)
            bodyRef.current?.querySelector<HTMLElement>(`[data-tool-id="${firstInNext.id}"]`)?.scrollIntoView({ block: 'nearest' })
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
                {strata.map(stratum => (
                    <section key={stratum.id} className="nb-tool-group" aria-label={stratum.title}>
                        <div className="nb-stratum-head">
                            <span className="nb-stratum-title">{stratum.title}</span>
                            <span className="nb-stratum-meta">{stratum.meta(stratum.tools.length)}</span>
                        </div>
                        <div className="nb-stack-list">
                            {stratum.tools.map(tool => {
                                const current = tool.id === selectedToolId
                                const Icon = TOOL_ICONS[tool.id]
                                return (
                                    <button
                                        key={tool.id}
                                        type="button"
                                        tabIndex={-1}
                                        data-tool-id={tool.id}
                                        data-current={current ? 'true' : undefined}
                                        data-selected={current ? 'true' : undefined}
                                        aria-current={current ? 'true' : undefined}
                                        className="nb-stack-row w-full cursor-pointer text-left text-sm font-medium text-foreground"
                                        title={stratum.id === 'opus' ? 'Opus 기본 해상도·스텝 구간 무료 (초과 시 Anlas)' : undefined}
                                        onClick={() => onSelectTool(tool.id)}
                                        onDoubleClick={() => workbenchFocusRegistry.goToZone('tool-options', false)}
                                    >
                                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                        <span className="min-w-0 break-keep">{tool.name}</span>
                                    </button>
                                )
                            })}
                        </div>
                    </section>
                ))}
            </div>
        </aside>
    )
}
