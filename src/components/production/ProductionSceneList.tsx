import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { Check, ChevronDown, ChevronRight, Folder, List as ListIcon, Pencil, Play, Search, Square, X } from 'lucide-react'
import { MobileStartForegroundNotice } from '@/components/mobile/MobileForegroundBanner'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import { Pager, paginateList } from '@/components/workbench/Pager'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { getJobRemainingCount } from '@/domain/production/operations'
import type { ProductionSceneEntry } from '@/domain/production/types'
import { useProductionRuntime } from '@/hooks/useProductionRuntime'
import { useProductionSelection } from '@/hooks/useProductionSelection'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { isMobileRuntime } from '@/platform/runtime'
import { formatDurationKorean, ProductionFormula } from './ProductionFormula'
import { formatRuleSummary, ProductionRulesForm } from './ProductionRulesForm'

const SCENES_PAGE_SIZE = 48

export interface ProductionSceneListProps {
    readonly scenes: readonly ProductionSceneEntry[]
    readonly activeSceneId: string | null
    readonly onEditScene: (sceneId: string) => void
    readonly onOpenResults: (imageId: string) => void
}

const checkOf = (root: HTMLElement | null, sceneId: string) => (
    root?.querySelector<HTMLElement>(`[data-scene="${CSS.escape(sceneId)}"] [role="checkbox"]`) ?? null
)

/** 'multi' mode of the dock: pick Scenes, set the run rules below them, and start from the floating button. */
export function ProductionSceneList({ scenes, activeSceneId, onEditScene, onOpenResults }: ProductionSceneListProps) {
    const { scheduler, snapshot } = useProductionRuntime()
    const { plan, hydrated, unfinishedBySceneId } = snapshot
    const { ui, patch, pickedSceneIds, toggleScene, toggleAllScenes } = useProductionSelection(scenes)
    const { cursorSceneId, sceneQuery, sceneFilterMode, rulesOpen } = ui
    const listRef = useRef<HTMLDivElement | null>(null)
    const rulesRef = useRef<HTMLElement | null>(null)
    const anchorSceneIdRef = useRef(cursorSceneId)

    const filteredScenes = useMemo(() => {
        const needle = sceneQuery.trim().toLowerCase()
        return scenes.filter(entry => (
            (sceneFilterMode === 'all' || pickedSceneIds.has(entry.id))
            && (!needle || [entry.name, entry.folderName, entry.folderPath].some(text => text.toLowerCase().includes(needle)))
        ))
    }, [scenes, sceneQuery, sceneFilterMode, pickedSceneIds])

    const [page, setPage] = useState(() => {
        const index = filteredScenes.findIndex(scene => scene.id === cursorSceneId)
        return Math.floor(Math.max(0, index) / SCENES_PAGE_SIZE) + 1
    })
    const slice = useMemo(() => paginateList(filteredScenes, page, SCENES_PAGE_SIZE), [filteredScenes, page])

    // The first visit picks every Scene that still has images to make; later visits keep the user's own picks.
    useEffect(() => {
        if (cursorSceneId !== null || !hydrated || scenes.length === 0) return
        const queued = scenes.filter(scene => (unfinishedBySceneId.get(scene.id)?.length ?? 0) > 0).map(scene => scene.id)
        const start = activeSceneId && (queued.length === 0 || queued.includes(activeSceneId)) && scenes.some(scene => scene.id === activeSceneId)
            ? activeSceneId
            : queued[0] ?? scenes[0].id
        patch({ pickedSceneIds: queued, cursorSceneId: start })
        setPage(Math.floor(scenes.findIndex(scene => scene.id === start) / SCENES_PAGE_SIZE) + 1)
    }, [cursorSceneId, hydrated, scenes, unfinishedBySceneId, activeSceneId, patch])

    // Characters go to the cursor's Scene while nothing is picked, so the cursor never rests on a hidden Scene.
    useEffect(() => {
        if (cursorSceneId === null || slice.items.length === 0 || slice.items.some(scene => scene.id === cursorSceneId)) return
        patch({ cursorSceneId: slice.items[0].id })
    }, [slice.items, cursorSceneId, patch])

    const groups = useMemo(() => {
        const totals = new Map<string, { total: number; picked: number }>()
        for (const scene of filteredScenes) {
            const count = totals.get(scene.folderPath) ?? { total: 0, picked: 0 }
            count.total += 1
            if (pickedSceneIds.has(scene.id)) count.picked += 1
            totals.set(scene.folderPath, count)
        }
        const byPath = new Map<string, ProductionSceneEntry[]>()
        for (const scene of slice.items) {
            const list = byPath.get(scene.folderPath)
            if (list) list.push(scene)
            else byPath.set(scene.folderPath, [scene])
        }
        return [...byPath].map(([path, items]) => ({ path, items, ...(totals.get(path) ?? { total: 0, picked: 0 }) }))
    }, [filteredScenes, slice.items, pickedSceneIds])

    const collapsed = ui.collapsedSceneFolders
    const shownIds = useMemo(
        () => slice.items.filter(scene => !collapsed.includes(scene.folderPath)).map(scene => scene.id),
        [slice.items, collapsed],
    )
    const tabStopId = cursorSceneId && shownIds.includes(cursorSceneId) ? cursorSceneId : shownIds[0]
    const hiddenPicked = pickedSceneIds.size - filteredScenes.filter(scene => pickedSceneIds.has(scene.id)).length

    const toggleRules = () => {
        patch({ rulesOpen: !rulesOpen })
        if (!rulesOpen) requestAnimationFrame(() => rulesRef.current?.scrollIntoView({ block: 'start' }))
    }

    useWorkbenchAction({
        actionId: 'production.toggleRules',
        blockId: 'production',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            toggleRules()
            return true
        },
    })

    const moveCursor = useCallback((sceneId: string) => patch({ cursorSceneId: sceneId }), [patch])

    const handleToggle = useCallback((sceneId: string) => {
        anchorSceneIdRef.current = sceneId
        toggleScene(sceneId)
    }, [toggleScene])

    const handleRowClick = useCallback((sceneId: string, event: MouseEvent<HTMLDivElement>) => {
        event.currentTarget.querySelector<HTMLElement>('[role="checkbox"]')?.focus()
        const ids = scenes.map(scene => scene.id)
        const from = ids.indexOf(anchorSceneIdRef.current ?? '')
        if (event.shiftKey && from >= 0) {
            const to = ids.indexOf(sceneId)
            const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1)
            patch(prev => ({ cursorSceneId: sceneId, pickedSceneIds: [...new Set([...prev.pickedSceneIds, ...range])] }))
        } else if (event.ctrlKey || event.metaKey) {
            handleToggle(sceneId)
        } else {
            anchorSceneIdRef.current = sceneId
            patch({ cursorSceneId: sceneId })
        }
    }, [scenes, patch, handleToggle])

    const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing) return
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault()
            toggleAllScenes()
            return
        }
        if (event.ctrlKey || event.metaKey || event.altKey || !(event.target as Element).matches('[role="checkbox"]')) return
        if (event.key === 'Enter' && tabStopId) {
            event.preventDefault()
            onEditScene(tabStopId)
            return
        }
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
        if (step === undefined || !tabStopId) return
        event.preventDefault()
        const next = shownIds[Math.max(0, Math.min(shownIds.length - 1, shownIds.indexOf(tabStopId) + step))]
        if (event.shiftKey) {
            patch(prev => ({ pickedSceneIds: [...new Set([...prev.pickedSceneIds, tabStopId, next])] }))
        } else {
            anchorSceneIdRef.current = next
        }
        const check = checkOf(listRef.current, next)
        check?.focus()
        check?.closest('.nb-prod-row')?.scrollIntoView({ block: 'nearest' })
    }

    const toggleFolder = (path: string) => patch({
        collapsedSceneFolders: collapsed.includes(path) ? collapsed.filter(item => item !== path) : [...collapsed, path],
    })

    return (
        <div className="nb-dock-multi-body">
            <div className="nb-prod-fg-slot" data-mobile-runtime={isMobileRuntime ? 'true' : undefined}>
                <MobileStartForegroundNotice />
            </div>
            <div className="nb-prod-scene-filter">
                <label className="nb-prod-scene-search">
                    <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <input
                        type="text"
                        value={sceneQuery}
                        placeholder="씬·폴더 찾기"
                        aria-label="생산 씬 검색"
                        spellCheck={false}
                        onChange={(event) => {
                            patch({ sceneQuery: event.target.value })
                            setPage(1)
                        }}
                        onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'ArrowDown')) return
                            event.preventDefault()
                            if (event.key === 'Escape' && sceneQuery) patch({ sceneQuery: '' })
                            else if (tabStopId) checkOf(listRef.current, tabStopId)?.focus()
                        }}
                    />
                    {sceneQuery && (
                        <button type="button" aria-label="검색 지우기" onClick={() => patch({ sceneQuery: '' })}>
                            <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                    )}
                </label>
                <button
                    type="button"
                    className="nb-act"
                    aria-pressed={sceneFilterMode === 'picked'}
                    data-current={sceneFilterMode === 'picked' ? 'true' : undefined}
                    disabled={pickedSceneIds.size === 0 && sceneFilterMode === 'all'}
                    onClick={() => {
                        patch({ sceneFilterMode: sceneFilterMode === 'picked' ? 'all' : 'picked' })
                        setPage(1)
                    }}
                >
                    고른 씬만
                </button>
            </div>

            <div className="nb-dock-multi-scroll">
                <p className="nb-dock-pick-status" role="status">
                    {pickedSceneIds.size > 0
                        ? <><b>{pickedSceneIds.size.toLocaleString('ko-KR')}개</b> 고름{hiddenPicked > 0 && ` · 검색 밖 ${hiddenPicked}개`}</>
                        : '고른 씬이 없으면 커서가 있는 씬에 적용돼요'}
                </p>

                <div
                    ref={listRef}
                    role="group"
                    aria-label="생산할 씬"
                    className="nb-dock-scene-groups"
                    onKeyDown={handleListKeyDown}
                >
                    {groups.length === 0 && (
                        <p className="nb-dock-pick-status">
                            {scenes.length === 0 ? '아직 씬이 없어요. 갤러리에서 새 씬(Alt+N)을 먼저 만들어 주세요.' : '조건에 맞는 씬이 없어요.'}
                        </p>
                    )}
                    {groups.map(({ path, items, total, picked }) => {
                        const closed = collapsed.includes(path)
                        const Chevron = closed ? ChevronRight : ChevronDown
                        return (
                            <section key={path}>
                                <div className="nb-stratum-head">
                                    <button
                                        type="button"
                                        className="nb-prod-group"
                                        title={path}
                                        aria-expanded={!closed}
                                        onClick={() => toggleFolder(path)}
                                    >
                                        <Chevron className="h-4 w-4 shrink-0" aria-hidden="true" />
                                        <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />
                                        <span className="truncate">{items[0].folderName}</span>
                                    </button>
                                    <span className="nb-stratum-meta shrink-0">
                                        {picked > 0 ? `${picked} / ${total}개` : `${total}개`}
                                    </span>
                                </div>
                                {!closed && (
                                    <div className="nb-dock-scene-list">
                                        {items.map((entry) => {
                                            const jobs = unfinishedBySceneId.get(entry.id) ?? []
                                            const people = jobs.filter(job => job.characterId !== null).length
                                            const left = jobs.reduce((sum, job) => (
                                                sum + getJobRemainingCount(job, plan.rules, plan.baselineExistingByPair)
                                            ), 0)
                                            return (
                                                <MemoSceneRow
                                                    key={entry.id}
                                                    entry={entry}
                                                    picked={pickedSceneIds.has(entry.id)}
                                                    cursor={entry.id === tabStopId}
                                                    summary={left > 0 ? `${people > 0 ? `${people}명 · ` : ''}${left.toLocaleString('ko-KR')}장` : ''}
                                                    onClickRow={handleRowClick}
                                                    onFocusRow={moveCursor}
                                                    onToggle={handleToggle}
                                                    onEdit={onEditScene}
                                                />
                                            )
                                        })}
                                    </div>
                                )}
                            </section>
                        )
                    })}
                </div>

                <Pager page={slice.page} pages={slice.pages} onPageChange={setPage} zoneId="production" className="justify-center" />

                <section ref={rulesRef} tabIndex={-1} className="nb-dock-rules-section" aria-label="실행 규칙">
                    <div className="nb-stratum-head">
                        <b className="nb-stratum-title shrink-0">실행 규칙</b>
                        <button
                            type="button"
                            className="nb-act nb-dock-rules-toggle"
                            aria-expanded={rulesOpen}
                            data-current={rulesOpen ? 'true' : undefined}
                            onClick={toggleRules}
                        >
                            <span>{rulesOpen ? '접기' : '바꾸기'}</span>
                            <ShortcutBadge actionId="production.toggleRules" zoneOnly="production" />
                        </button>
                    </div>
                    {rulesOpen
                        ? <ProductionRulesForm rules={plan.rules} onChange={rules => scheduler.updateRules(rules)} />
                        : <p className="nb-prod-rule-sum" title={formatRuleSummary(plan.rules)}>{formatRuleSummary(plan.rules)}</p>}
                    <p className="nb-dock-formula nb-prod-formula"><ProductionFormula snapshot={snapshot} view="plan" /></p>
                </section>
            </div>

            <FloatingRun onOpenResults={onOpenResults} />
        </div>
    )
}

interface SceneRowProps {
    readonly entry: ProductionSceneEntry
    readonly picked: boolean
    readonly cursor: boolean
    readonly summary: string
    readonly onClickRow: (sceneId: string, event: MouseEvent<HTMLDivElement>) => void
    readonly onFocusRow: (sceneId: string) => void
    readonly onToggle: (sceneId: string) => void
    readonly onEdit: (sceneId: string) => void
}

const MemoSceneRow = memo(function MemoSceneRow({
    entry,
    picked,
    cursor,
    summary,
    onClickRow,
    onFocusRow,
    onToggle,
    onEdit,
}: SceneRowProps) {
    // Only the cursor's row takes part in the Tab order; the arrow keys reach the other rows.
    const tabIndex = cursor ? 0 : -1
    return (
        <div
            className="nb-prod-row nb-stack-row"
            data-scene={entry.id}
            data-selected={picked ? 'true' : undefined}
            data-cursor={cursor ? 'true' : undefined}
            onClick={event => onClickRow(entry.id, event)}
            onDoubleClick={() => onEdit(entry.id)}
        >
            <button
                type="button"
                role="checkbox"
                aria-checked={picked}
                aria-label={entry.name}
                tabIndex={tabIndex}
                className="nb-prod-check"
                onFocus={() => onFocusRow(entry.id)}
                onClick={(event) => {
                    event.stopPropagation()
                    onToggle(entry.id)
                }}
                onDoubleClick={event => event.stopPropagation()}
            >
                <i aria-hidden="true"><Check className="h-3.5 w-3.5" /></i>
            </button>
            <b title={entry.name}>{entry.name}</b>
            {entry.hasPresets && (
                <span className="nb-prod-preset" title="프리셋이 붙은 씬">
                    <ListIcon className="h-4 w-4" aria-hidden="true" />
                </span>
            )}
            <span className="nb-prod-sum">{summary}</span>
            <button
                type="button"
                tabIndex={tabIndex}
                className="nb-prod-tool"
                aria-label={`${entry.name} 편집`}
                title="이 씬 편집 (Enter)"
                onClick={(event) => {
                    event.stopPropagation()
                    onEdit(entry.id)
                }}
            >
                <Pencil className="h-4 w-4" aria-hidden="true" />
            </button>
        </div>
    )
})

/** Start, resume, pause or see the results, always in reach above the scrolling list. */
function FloatingRun({ onOpenResults }: { readonly onOpenResults: (imageId: string) => void }) {
    const { scheduler, snapshot } = useProductionRuntime()
    const { plan, stats, running, stopping } = snapshot
    const active = running && !stopping
    const finished = !running && stats.runnableLeft === 0 && stats.done > 0
    const percent = stats.total > 0 ? Math.min(100, (stats.done / stats.total) * 100) : 0
    const cost = `${stats.totalCostAnlas.toLocaleString('ko-KR')} Anlas`

    const label = active
        ? '일시정지'
        : stopping
            ? '멈추는 중 · 이어서'
            : finished
                ? `결과 보기 (${stats.done.toLocaleString('ko-KR')}장)`
                : stats.hasPartialProgress && stats.runnableLeft > 0 ? '이어서 시작' : '시작'
    const detail = running
        ? `${stats.done.toLocaleString('ko-KR')} / ${stats.total.toLocaleString('ko-KR')}장 · 남은 ${cost}`
        : !finished && stats.left > 0
            ? `${stats.left.toLocaleString('ko-KR')}장 · ${cost} · ${formatDurationKorean(stats.leftMs)}`
            : null
    const Icon = active ? Square : Play

    return (
        <button
            type="button"
            className="nb-primary nb-dock-floating-run"
            data-testid="dock-run"
            onClick={() => {
                if (active) scheduler.pause()
                else if (finished) onOpenResults(plan.recentShots[0]?.imageId ?? '')
                else void scheduler.start()
            }}
        >
            {!finished && <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />}
            <span className="nb-dock-run-text">
                <b>{label}</b>
                {detail && <small>{detail}</small>}
            </span>
            {!finished && <ShortcutBadge actionId={active ? 'global.queuePause' : 'global.generate'} />}
            {running && <i className="nb-dock-run-bar" aria-hidden="true" style={{ width: `${percent.toFixed(1)}%` }} />}
        </button>
    )
}
