import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react'
import {
    Check,
    ChevronDown,
    ChevronRight,
    Folder,
    List as ListIcon,
    MoreHorizontal,
    Pencil,
    Play,
    RotateCcw,
    Search,
    Settings2,
    Square,
    X,
} from 'lucide-react'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { MobileStartForegroundNotice } from '@/components/mobile/MobileForegroundBanner'
import { isMobileRuntime } from '@/platform/runtime'
import {
    folderPairStateFromSet,
    getJobRemainingCount,
    makePairKey,
    pairStateFromSet,
} from '@/domain/production/operations'
import type {
    ProductionCharacterRefMode,
    ProductionDelayMode,
    ProductionFillMode,
    ProductionJobRecord,
    ProductionOrderMode,
    ProductionPairChipState,
    ProductionRules,
    ProductionSceneEntry,
    ProductionSubfolderMode,
} from '@/domain/production/types'
import {
    DEFAULT_LIBRARY_FOLDER_NAME,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
} from '@/domain/workbench/types'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { ErrorGuidanceCard } from '@/components/diagnostics/ErrorGuidanceCard'
import { Pager, paginateList } from '@/components/workbench/Pager'
import { OverflowItem, OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import {
    isNovelAiCorrelationEvent,
    resolveGuidanceForProductionError,
} from '@/domain/diagnostics/error-guidance'
import { useProductionRuntime } from '@/hooks/useProductionRuntime'
import { toast } from '@/lib/toast'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { PairOverrideDialog } from './PairOverrideDialog'

const SAME_CHIP_KEY = 'same'
const FACE_HOVER_DELAY_MS = 200
const CHIP_LONG_PRESS_MS = 500
const CHIP_LONG_PRESS_MOVE_LIMIT_PX = 10
const SCENES_PAGE_SIZE = 48
const RECENT_SHOTS_LIMIT = 8

export type ProductionPopupSceneEntry = ProductionSceneEntry

export interface ProductionPopupProps {
    readonly open: boolean
    readonly scenes: readonly ProductionPopupSceneEntry[]
    readonly sceneRecords: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly activeSceneId: string | null
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly presets: readonly PromptPresetRecord[]
    readonly onEditSceneFromProduction: (sceneId: string) => void
    readonly onEditCharacterFromProduction: (characterId: string) => void
    readonly onOpenShotInQueueHistory: (imageId: string) => void
    readonly onClose: () => void
}

function formatDurationKorean(ms: number): string {
    const totalSec = Math.max(0, Math.round(ms / 1000))
    if (totalSec < 60) return `약 ${totalSec}초`
    const min = Math.floor(totalSec / 60)
    const sec = totalSec % 60
    if (min < 60) return sec > 0 ? `약 ${min}분 ${sec}초` : `약 ${min}분`
    const hr = Math.floor(min / 60)
    const remMin = min % 60
    return remMin > 0 ? `약 ${hr}시간 ${remMin}분` : `약 ${hr}시간`
}

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
}

function NumericRuleInput({
    value,
    min,
    max,
    ariaLabel,
    onCommit,
}: {
    readonly value: number
    readonly min: number
    readonly max: number
    readonly ariaLabel: string
    readonly onCommit: (next: number) => void
}) {
    const [draft, setDraft] = useState(String(value))
    const focusedRef = useRef(false)

    useEffect(() => {
        if (!focusedRef.current) setDraft(String(value))
    }, [value])

    const commit = (raw: string) => {
        const parsed = Number.parseInt(raw.trim(), 10)
        const clamped = Number.isFinite(parsed)
            ? Math.max(min, Math.min(max, parsed))
            : value
        setDraft(String(clamped))
        if (clamped !== value) onCommit(clamped)
    }

    return (
        <input
            type="text"
            inputMode="numeric"
            spellCheck={false}
            className="nb-prod-num"
            aria-label={ariaLabel}
            value={draft}
            onFocus={() => { focusedRef.current = true }}
            onChange={(e) => {
                const raw = e.target.value
                setDraft(raw)
                const parsed = Number.parseInt(raw.trim(), 10)
                if (Number.isFinite(parsed) && parsed >= min && parsed <= max && parsed !== value) {
                    onCommit(parsed)
                }
            }}
            onBlur={() => {
                focusedRef.current = false
                commit(draft)
            }}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    e.preventDefault()
                    commit(draft)
                }
            }}
        />
    )
}

function formatRuleSummary(rules: ProductionRules): string {
    const order = rules.order === 'character' ? '캐릭터별' : '씬별'
    const delay = rules.delayMode === 'fixed'
        ? `${rules.delayFixedSec}초씩 대기`
        : rules.delayMode === 'random'
            ? `${rules.delayRandomMinSec}~${rules.delayRandomMaxSec}초 대기`
            : '대기 없음'
    const sub = rules.subfolderMode === 'character' ? '씬 › 캐릭터' : '씬'
    const fill = rules.fillMode === 'fill' ? '빼고 채우기' : '그대로 더하기'
    const charRef = rules.characterRefMode === 'off' ? '레퍼런스 끄기' : '캐릭터 설정 그대로'
    return `기본 ${rules.defaultCount.toLocaleString('ko-KR')}장 · ${order} · ${delay} · 재시도 ${rules.retryPerJob}회 · 연속 ${rules.pauseOnErrorStreak}회 멈춤 · 저장 폴더 ${sub} · ${fill} · ${charRef}`
}

interface SceneRowProps {
    readonly entry: ProductionPopupSceneEntry
    readonly picked: boolean
    readonly cursor: boolean
    readonly summaryText: string
    readonly onClickRow: (sceneId: string, event: React.MouseEvent) => void
    readonly onTogglePick: (sceneId: string) => void
    readonly onEditScene: (sceneId: string) => void
}

const MemoSceneRow = memo(function MemoSceneRow({
    entry,
    picked,
    cursor,
    summaryText,
    onClickRow,
    onTogglePick,
    onEditScene,
}: SceneRowProps) {
    return (
        <div
            className="nb-prod-row"
            data-scene={entry.id}
            data-picked={picked ? 'true' : undefined}
            data-cursor={cursor ? 'true' : undefined}
            onClick={e => onClickRow(entry.id, e)}
            onDoubleClick={() => onEditScene(entry.id)}
        >
            <button
                type="button"
                tabIndex={-1}
                className="nb-prod-check"
                aria-label={`${entry.name} 선택`}
                aria-pressed={picked}
                onClick={(e) => {
                    e.stopPropagation()
                    onTogglePick(entry.id)
                }}
            >
                <Check className="h-3 w-3" aria-hidden="true" />
            </button>
            <b title={entry.name}>{entry.name}</b>
            {entry.hasPresets && (
                <span className="nb-prod-preset" title="프리셋이 붙은 씬">
                    <ListIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
            )}
            <span className="nb-prod-sum">{summaryText}</span>
            <button
                type="button"
                tabIndex={-1}
                className="nb-prod-tool"
                aria-label={`${entry.name} 고치기`}
                title="이 씬 고치기 (Enter)"
                onClick={(e) => {
                    e.stopPropagation()
                    onEditScene(entry.id)
                }}
            >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
        </div>
    )
})

interface CharacterChipProps {
    readonly chipKey: string
    readonly name: string
    readonly cover: string
    readonly isSame: boolean
    readonly hasPresets: boolean
    readonly state: ProductionPairChipState
    readonly hasOwnValues: boolean
    readonly cursor: boolean
    readonly onToggle: (chipKey: string) => void
    readonly onEdit: (chipKey: string) => void
    readonly onOpenPairOverride: (chipKey: string) => void
    readonly onOpenTouchMenu: (chipKey: string) => void
    readonly onHoverStart: (chipKey: string, el: HTMLElement) => void
    readonly onHoverEnd: () => void
}

const MemoCharacterChip = memo(function MemoCharacterChip({
    chipKey,
    name,
    cover,
    isSame,
    hasPresets,
    state,
    hasOwnValues,
    cursor,
    onToggle,
    onEdit,
    onOpenPairOverride,
    onOpenTouchMenu,
    onHoverStart,
    onHoverEnd,
}: CharacterChipProps) {
    const longPressRef = useRef<{ timer: number | null; startX: number; startY: number }>({
        timer: null,
        startX: 0,
        startY: 0,
    })
    const suppressClickUntilRef = useRef(0)

    const cancelLongPress = useCallback(() => {
        if (longPressRef.current.timer !== null) {
            window.clearTimeout(longPressRef.current.timer)
            longPressRef.current.timer = null
        }
    }, [])

    useEffect(() => () => cancelLongPress(), [cancelLongPress])

    return (
        <div
            role="button"
            tabIndex={-1}
            className={isSame ? 'nb-prod-chip nb-prod-same' : 'nb-prod-chip'}
            data-chip={chipKey}
            data-state={state || undefined}
            data-own={hasOwnValues ? 'true' : undefined}
            data-cursor={cursor ? 'true' : undefined}
            aria-pressed={state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false'}
            title={name}
            onClick={() => {
                if (Date.now() < suppressClickUntilRef.current) return
                onToggle(chipKey)
            }}
            onDoubleClick={() => onEdit(chipKey)}
            onTouchStart={(event) => {
                if (event.touches.length !== 1) return
                const touch = event.touches[0]
                cancelLongPress()
                longPressRef.current = {
                    startX: touch.clientX,
                    startY: touch.clientY,
                    timer: window.setTimeout(() => {
                        longPressRef.current.timer = null
                        suppressClickUntilRef.current = Date.now() + 450
                        onOpenTouchMenu(chipKey)
                    }, CHIP_LONG_PRESS_MS),
                }
            }}
            onTouchMove={(event) => {
                if (longPressRef.current.timer === null || event.touches.length !== 1) return
                const touch = event.touches[0]
                if (Math.hypot(touch.clientX - longPressRef.current.startX, touch.clientY - longPressRef.current.startY) > CHIP_LONG_PRESS_MOVE_LIMIT_PX) {
                    cancelLongPress()
                }
            }}
            onTouchEnd={cancelLongPress}
            onTouchCancel={cancelLongPress}
            onContextMenu={(event) => {
                event.preventDefault()
                if (Date.now() < suppressClickUntilRef.current) return
                onOpenTouchMenu(chipKey)
            }}
            onMouseEnter={e => { if (!isSame) onHoverStart(chipKey, e.currentTarget) }}
            onMouseLeave={() => { if (!isSame) onHoverEnd() }}
        >
            {!isSame && (
                cover ? (
                    <img className="nb-prod-face" src={cover} alt="" loading="lazy" />
                ) : (
                    <i className="nb-prod-face nb-prod-face-none" aria-hidden="true">
                        {Array.from(name)[0] ?? '?'}
                    </i>
                )
            )}
            <b>{name}</b>
            {hasPresets && (
                <span className="nb-prod-preset" title="프리셋이 붙은 캐릭터">
                    <ListIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
            )}
            <i className="nb-prod-own" aria-label="이 조합에만 다른 값" />
            <button
                type="button"
                tabIndex={-1}
                className="nb-prod-touch-more"
                aria-label={`${name} 미리보기 및 조합 옵션`}
                onTouchStart={e => e.stopPropagation()}
                onClick={(e) => {
                    e.stopPropagation()
                    onOpenTouchMenu(chipKey)
                }}
            >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="nb-prod-tools">
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${name} 고치기`}
                    title="고치기 (Enter)"
                    onClick={(e) => {
                        e.stopPropagation()
                        onEdit(chipKey)
                    }}
                >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${name} 이 조합에만 쓰는 값`}
                    title="이 조합에만 쓰는 값 (F2)"
                    onClick={(e) => {
                        e.stopPropagation()
                        onOpenPairOverride(chipKey)
                    }}
                >
                    <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
            </span>
        </div>
    )
})

interface HeatCellProps {
    readonly cellKey: string
    readonly title: string
    readonly state: 'none' | 'wait' | 'run' | 'done' | 'error'
    readonly progress: number
    readonly cursor: boolean
    readonly onSelect: (cellKey: string) => void
    readonly onHover: (cellKey: string) => void
}

const MemoHeatCell = memo(function MemoHeatCell({
    cellKey,
    title,
    state,
    progress,
    cursor,
    onSelect,
    onHover,
}: HeatCellProps) {
    return (
        <i
            className="nb-prod-cell"
            data-cell={cellKey}
            data-st={state}
            data-cursor={cursor ? 'true' : undefined}
            style={{ ['--p' as string]: progress.toFixed(3) }}
            title={title}
            onClick={() => onSelect(cellKey)}
            onMouseEnter={() => onHover(cellKey)}
        />
    )
})

export function ProductionPopup(props: ProductionPopupProps) {
    // Keep closed popup completely lightweight (no runtime subscription or 260-cell derivation when hidden).
    if (!props.open) {
        return (
            <section
                data-block="production"
                data-open="false"
                className="nb-production-popup"
                aria-hidden="true"
            />
        )
    }
    return <ProductionPopupContent {...props} />
}

function ProductionPopupContent({
    open,
    scenes,
    activeSceneId,
    characters,
    presets,
    onEditSceneFromProduction,
    onEditCharacterFromProduction,
    onOpenShotInQueueHistory,
    onClose,
}: ProductionPopupProps) {
    const popupRef = useRef<HTMLElement | null>(null)
    const colsRef = useRef<HTMLDivElement | null>(null)
    const sceneListRef = useRef<HTMLDivElement | null>(null)
    const charListRef = useRef<HTMLDivElement | null>(null)
    const linesSvgRef = useRef<SVGSVGElement | null>(null)
    const faceTimerRef = useRef<number | null>(null)

    const { scheduler, snapshot } = useProductionRuntime()
    const { plan, running, stopping, stats, view, jobsByPairKey, unfinishedBySceneId } = snapshot
    const diagnosticEvents = useDiagnosticsStore(state => state.events)

    const [pickedSceneIds, setPickedSceneIds] = useState<ReadonlySet<string>>(() => new Set())
    const [sceneAnchorId, setSceneAnchorId] = useState<string>('')
    const [side, setSide] = useState<'scene' | 'char'>('scene')
    const [cursorSceneId, setCursorSceneId] = useState<string>('')
    const [cursorChipKey, setCursorChipKey] = useState<string>(SAME_CHIP_KEY)
    const [rulesOpen, setRulesOpen] = useState(false)
    const [scenePage, setScenePage] = useState(1)
    const [sceneQuery, setSceneQuery] = useState('')
    const [sceneFilterMode, setSceneFilterMode] = useState<'all' | 'picked'>('all')
    const [collapsedSceneFolders, setCollapsedSceneFolders] = useState<ReadonlySet<string>>(() => new Set())
    const [collapsedCharFolders, setCollapsedCharFolders] = useState<ReadonlySet<string>>(() => new Set())
    const [pairOverrideChipKey, setPairOverrideChipKey] = useState<string | null>(null)
    const [mobilePlanPane, setMobilePlanPane] = useState<'scenes' | 'chars'>('scenes')
    const [touchChipKey, setTouchChipKey] = useState<string | null>(null)

    // Run view cursor state
    const [runArea, setRunArea] = useState<'cells' | 'errors' | 'shots'>('cells')
    const [cursorCellKey, setCursorCellKey] = useState<string>('')
    const [hoveredCellKey, setHoveredCellKey] = useState<string>('')
    const [cursorErrorJobId, setCursorErrorJobId] = useState<string>('')
    const [cursorShotIdx, setCursorShotIdx] = useState<number>(0)

    // Floating character preview card
    const [facePreview, setFacePreview] = useState<{
        readonly characterId: string
        readonly left: number
        readonly top: number
    } | null>(null)

    const presetIdSet = useMemo(() => new Set(presets.map(p => p.id)), [presets])
    const characterById = useMemo(() => new Map(characters.map(c => [c.id, c])), [characters])
    const sceneById = useMemo(() => new Map(scenes.map(s => [s.id, s])), [scenes])

    const charFolders = useMemo(() => {
        const groups = new Map<string, WorkbenchCharacterRecord[]>()
        for (const ch of characters) {
            const folder = ch.folder?.trim() || DEFAULT_LIBRARY_FOLDER_NAME
            const list = groups.get(folder)
            if (list) list.push(ch)
            else groups.set(folder, [ch])
        }
        return [...groups.entries()]
    }, [characters])

    const charPresetCountById = useMemo(() => {
        const map = new Map<string, number>()
        for (const ch of characters) {
            let count = 0
            for (const entry of ch.flow) {
                if (entry.kind === 'preset' && presetIdSet.has(entry.presetId)) count += 1
            }
            map.set(ch.id, count)
        }
        return map
    }, [characters, presetIdSet])

    // Initialize picked scenes when popup opens (pre-pick all scenes that have unfinished jobs).
    const wasOpenRef = useRef(false)
    useEffect(() => {
        if (open && !wasOpenRef.current) {
            const queued = scenes.filter(s => (unfinishedBySceneId.get(s.id)?.length ?? 0) > 0).map(s => s.id)
            setPickedSceneIds(new Set(queued))
            const initialCursor = (activeSceneId && queued.includes(activeSceneId))
                ? activeSceneId
                : (queued[0] ?? activeSceneId ?? scenes[0]?.id ?? '')
            setCursorSceneId(initialCursor)
            setSceneAnchorId(initialCursor)
            setSceneQuery('')
            setSceneFilterMode('all')
            const initialIdx = scenes.findIndex(s => s.id === initialCursor)
            setScenePage(initialIdx >= 0 ? Math.floor(initialIdx / SCENES_PAGE_SIZE) + 1 : 1)
            setSide('scene')
            setRulesOpen(false)
            setFacePreview(null)
            if (plan.jobs.length === 0 && view === 'run') {
                scheduler.setView('plan')
            }
            requestAnimationFrame(() => {
                popupRef.current?.focus()
                if (initialCursor) {
                    sceneListRef.current
                        ?.querySelector<HTMLElement>(`[data-scene="${CSS.escape(initialCursor)}"]`)
                        ?.scrollIntoView({ block: 'center' })
                }
            })
        }
        if (!open && wasOpenRef.current) {
            setFacePreview(null)
            setRulesOpen(false)
        }
        wasOpenRef.current = open
    }, [open, scenes, unfinishedBySceneId, activeSceneId, plan.jobs.length, view, scheduler])

    const filteredScenes = useMemo(() => {
        const needle = sceneQuery.trim().toLowerCase()
        return scenes.filter(entry => {
            if (sceneFilterMode === 'picked' && !pickedSceneIds.has(entry.id)) return false
            if (!needle) return true
            return entry.name.toLowerCase().includes(needle)
                || entry.folderName.toLowerCase().includes(needle)
                || entry.folderPath.toLowerCase().includes(needle)
        })
    }, [scenes, sceneQuery, sceneFilterMode, pickedSceneIds])

    const sceneSlice = useMemo(
        () => paginateList(filteredScenes, scenePage, SCENES_PAGE_SIZE),
        [filteredScenes, scenePage],
    )

    const hiddenPickedCount = useMemo(() => {
        if (pickedSceneIds.size === 0) return 0
        const visibleFilteredIds = new Set(filteredScenes.map(s => s.id))
        let hidden = 0
        for (const id of pickedSceneIds) {
            if (!visibleFilteredIds.has(id)) hidden += 1
        }
        return hidden
    }, [pickedSceneIds, filteredScenes])

    // Keep cursor within the currently visible filtered page so keyboard actions never hit hidden scenes.
    useEffect(() => {
        if (!open) return
        if (sceneSlice.items.length === 0) {
            if (cursorSceneId !== '') setCursorSceneId('')
            return
        }
        if (!sceneSlice.items.some(s => s.id === cursorSceneId)) {
            setCursorSceneId(sceneSlice.items[0].id)
        }
    }, [open, sceneSlice.items, cursorSceneId])

    const targetSceneIds = useMemo(() => {
        const picked = scenes.filter(s => pickedSceneIds.has(s.id)).map(s => s.id)
        if (picked.length > 0) return picked
        if (cursorSceneId && sceneById.has(cursorSceneId)) return [cursorSceneId]
        return []
    }, [scenes, pickedSceneIds, cursorSceneId, sceneById])

    const hideFace = useCallback(() => {
        if (faceTimerRef.current !== null) {
            window.clearTimeout(faceTimerRef.current)
            faceTimerRef.current = null
        }
        setFacePreview(null)
    }, [])

    const showFaceAtElement = useCallback((characterId: string, anchor: HTMLElement | null) => {
        if (!anchor) {
            setFacePreview(null)
            return
        }
        const ch = characterById.get(characterId)
        if (!ch?.cover) {
            setFacePreview(null)
            return
        }
        const rect = anchor.getBoundingClientRect()
        const cardW = 176
        const cardH = 266
        const margin = 10
        const left = rect.left - cardW - margin >= 8
            ? rect.left - cardW - margin
            : Math.min(window.innerWidth - cardW - 8, rect.right + margin)
        const top = Math.max(8, Math.min(window.innerHeight - cardH - 8, rect.top - 12))
        setFacePreview({ characterId, left, top })
    }, [characterById])

    const scheduleFaceHover = useCallback((chipKey: string, anchor: HTMLElement) => {
        if (faceTimerRef.current !== null) window.clearTimeout(faceTimerRef.current)
        faceTimerRef.current = window.setTimeout(() => {
            faceTimerRef.current = null
            showFaceAtElement(chipKey, anchor)
        }, FACE_HOVER_DELAY_MS)
    }, [showFaceAtElement])

    useEffect(() => () => {
        if (faceTimerRef.current !== null) window.clearTimeout(faceTimerRef.current)
    }, [])

    // Draw SVG Bezier curves from picked scenes spine to active character folders / '씬 그대로'.
    const drawLines = useCallback(() => {
        const svg = linesSvgRef.current
        const cols = colsRef.current
        const sList = sceneListRef.current
        const cList = charListRef.current
        if (!svg || !cols || !sList || !cList || !open || view !== 'plan') return

        const box = cols.getBoundingClientRect()
        const sceneRect = sList.getBoundingClientRect()
        const charRect = cList.getBoundingClientRect()
        svg.setAttribute('viewBox', `0 0 ${Math.max(1, box.width)} ${Math.max(1, box.height)}`)

        const clampY = (y: number, container: DOMRect) =>
            Math.max(container.top - box.top, Math.min(container.bottom - box.top, y))

        const rowRects = targetSceneIds
            .map(id => sList.querySelector<HTMLElement>(`[data-scene="${CSS.escape(id)}"]`)?.getBoundingClientRect())
            .filter((r): r is DOMRect => Boolean(r && r.bottom > sceneRect.top && r.top < sceneRect.bottom))

        if (rowRects.length === 0) {
            svg.innerHTML = ''
            return
        }

        const edge = sceneRect.right - box.left + 10
        const ys = rowRects.map(r => clampY(r.top - box.top + r.height / 2, sceneRect))
        const top = Math.min(...ys)
        const bottom = Math.max(...ys)
        const middle = (top + bottom) / 2

        let paths = `<path class="nb-prod-spine" d="M${edge} ${clampY(top - 8, sceneRect)} L${edge} ${clampY(bottom + 8, sceneRect)}"/>`
        for (let i = 0; i < rowRects.length; i += 1) {
            paths += `<path d="M${rowRects[i].right - box.left + 2} ${ys[i]} L${edge} ${ys[i]}"/>`
        }

        const targets = cList.querySelectorAll<HTMLElement>('[data-chip^="folder:"], [data-chip="same"]')
        for (const node of targets) {
            const st = node.dataset.state
            if (!st) continue
            const rect = node.getBoundingClientRect()
            const x = rect.left - box.left - 4
            const y = clampY(rect.top - box.top + rect.height / 2, charRect)
            const bend = (x - edge) / 2
            paths += `<path ${st === 'some' ? 'class="nb-prod-some"' : ''} d="M${edge} ${middle} C${edge + bend} ${middle} ${x - bend} ${y} ${x} ${y}"/>`
        }
        svg.innerHTML = paths
    }, [open, view, targetSceneIds])

    useEffect(() => {
        if (!open || view !== 'plan') return
        let frame = 0
        const schedule = () => {
            if (frame) return
            frame = window.requestAnimationFrame(() => {
                frame = 0
                drawLines()
            })
        }
        schedule()
        const popup = popupRef.current
        const observer = typeof ResizeObserver !== 'undefined' && popup ? new ResizeObserver(schedule) : null
        if (observer && popup) observer.observe(popup)
        popup?.addEventListener('scroll', schedule, true)
        return () => {
            if (frame) window.cancelAnimationFrame(frame)
            observer?.disconnect()
            popup?.removeEventListener('scroll', schedule, true)
        }
    }, [open, view, drawLines, plan.jobs, collapsedSceneFolders, collapsedCharFolders, scenePage])

    const focusPopup = useCallback(() => {
        popupRef.current?.focus()
    }, [])

    const handleClose = useCallback(() => {
        hideFace()
        setRulesOpen(false)
        setTouchChipKey(null)
        onClose()
        return true
    }, [hideFace, onClose])

    const handleCloseRef = useRef(handleClose)
    handleCloseRef.current = handleClose

    // Register ProductionPopup itself in Android LIFO back stack while mounted/open.
    useEffect(() => {
        return mobileBackStack.push({
            id: 'production-popup',
            kind: 'popup',
            onClose: () => {
                handleCloseRef.current()
            },
        })
    }, [])

    // Clear plan-only sub-overlays whenever switching away from the 'plan' view.
    useEffect(() => {
        if (view !== 'plan') {
            setRulesOpen(false)
            setTouchChipKey(null)
        }
    }, [view])

    useEffect(() => {
        if (!rulesOpen || view !== 'plan') return
        return mobileBackStack.push({
            id: 'production-rules-overlay',
            kind: 'overlay',
            onClose: () => setRulesOpen(false),
        })
    }, [rulesOpen, view])

    const isTouchChipSheetOpen = touchChipKey !== null && view === 'plan'
    useEffect(() => {
        if (!isTouchChipSheetOpen) return
        return mobileBackStack.push({
            id: 'production-chip-touch-sheet',
            kind: 'menu',
            onClose: () => setTouchChipKey(null),
        })
    }, [isTouchChipSheetOpen])

    useFocusZone({
        id: 'production',
        title: '생산',
        slot: 'bottom',
        page: 'images',
        ref: popupRef,
        onFocus: focusPopup,
        canLeave: () => open,
        onLeave: () => {
            if (!open) return false
            if (rulesOpen) {
                setRulesOpen(false)
                popupRef.current?.focus()
                return true
            }
            return handleClose()
        },
    })

    useWorkbenchAction({
        actionId: 'production.toggleRules',
        blockId: 'production',
        page: 'images',
        when: () => open && view === 'plan' && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            setRulesOpen(prev => !prev)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'production.toggleView',
        blockId: 'production',
        page: 'images',
        when: () => open && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            scheduler.setView(view === 'plan' ? 'run' : 'plan')
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'production.editPair',
        blockId: 'production',
        page: 'images',
        when: () => open && view === 'plan' && !rulesOpen && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (cursorChipKey.startsWith('folder:')) {
                toast({ title: '폴더 줄에는 따로 적을 수 없어요 · 캐릭터 칩에서 F2를 눌러 주세요' })
                return true
            }
            if (targetSceneIds.length === 0) {
                toast({ title: '먼저 왼쪽에서 씬을 골라 주세요' })
                return true
            }
            hideFace()
            setPairOverrideChipKey(cursorChipKey)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'production.retryAllErrors',
        blockId: 'production',
        page: 'images',
        when: () => open && view === 'run' && stats.errors > 0 && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (scheduler.retryAllErrors() > 0) {
                void scheduler.start()
            }
            return true
        },
    })

    // ---- Pair actions ----

    const handleToggleChip = useCallback((chipKey: string) => {
        setSide('char')
        setCursorChipKey(chipKey)
        if (targetSceneIds.length === 0) {
            toast({ title: '먼저 왼쪽에서 씬을 골라 주세요' })
            return
        }
        if (chipKey.startsWith('folder:')) {
            const folderName = chipKey.slice(7)
            const list = charFolders.find(([name]) => name === folderName)?.[1] ?? []
            scheduler.toggleFolderPairs(targetSceneIds, list.map(c => c.id))
        } else {
            const charId = chipKey === SAME_CHIP_KEY ? null : chipKey
            scheduler.togglePairs(targetSceneIds, charId)
        }
    }, [targetSceneIds, charFolders, scheduler])

    const handleEditChip = useCallback((chipKey: string) => {
        if (chipKey.startsWith('folder:')) return
        hideFace()
        if (chipKey === SAME_CHIP_KEY) {
            const target = cursorSceneId || targetSceneIds[0]
            if (target) onEditSceneFromProduction(target)
            return
        }
        onEditCharacterFromProduction(chipKey)
    }, [hideFace, cursorSceneId, targetSceneIds, onEditSceneFromProduction, onEditCharacterFromProduction])

    const handleOpenPairOverride = useCallback((chipKey: string) => {
        if (chipKey.startsWith('folder:')) {
            toast({ title: '폴더 줄에는 따로 적을 수 없어요 · 캐릭터 칩에서 F2를 눌러 주세요' })
            return
        }
        if (targetSceneIds.length === 0) {
            toast({ title: '먼저 왼쪽에서 씬을 골라 주세요' })
            return
        }
        hideFace()
        setCursorChipKey(chipKey)
        setPairOverrideChipKey(chipKey)
    }, [targetSceneIds, hideFace])

    const handleClickSceneRow = useCallback((sceneId: string, event: React.MouseEvent) => {
        setSide('scene')
        setCursorSceneId(sceneId)
        if (event.shiftKey && sceneAnchorId) {
            const ids = scenes.map(s => s.id)
            const from = ids.indexOf(sceneAnchorId)
            const to = ids.indexOf(sceneId)
            if (from >= 0 && to >= 0) {
                const start = Math.min(from, to)
                const end = Math.max(from, to)
                setPickedSceneIds(prev => {
                    const next = new Set(prev)
                    for (let i = start; i <= end; i += 1) next.add(ids[i])
                    return next
                })
                return
            }
        }
        if (event.ctrlKey || event.metaKey) {
            setPickedSceneIds(prev => {
                const next = new Set(prev)
                if (next.has(sceneId)) next.delete(sceneId)
                else next.add(sceneId)
                return next
            })
            setSceneAnchorId(sceneId)
            return
        }
        setSceneAnchorId(sceneId)
    }, [sceneAnchorId, scenes])

    const handleToggleScenePick = useCallback((sceneId: string) => {
        setSide('scene')
        setCursorSceneId(sceneId)
        setSceneAnchorId(sceneId)
        setPickedSceneIds(prev => {
            const next = new Set(prev)
            if (next.has(sceneId)) next.delete(sceneId)
            else next.add(sceneId)
            return next
        })
    }, [])

    // ---- Run view matrix axes ----

    const runAxes = useMemo(() => {
        const sceneIdSet = new Set(plan.jobs.map(j => j.sceneId))
        const charIdSet = new Set(plan.jobs.map(j => j.characterId))
        const knownScenes = scenes.filter(s => sceneIdSet.has(s.id)).map(s => s.id)
        const extraScenes = [...sceneIdSet].filter(id => !knownScenes.includes(id))
        const knownChars = characters.filter(c => charIdSet.has(c.id)).map(c => c.id)
        const extraChars = [...charIdSet].filter((id): id is string => id !== null && !knownChars.includes(id))
        return {
            rows: [...knownScenes, ...extraScenes],
            columns: [...(charIdSet.has(null) ? [null] : []), ...knownChars, ...extraChars],
        }
    }, [plan.jobs, scenes, characters])

    const failedJobs = useMemo(
        () => plan.jobs.filter(j => j.state === 'error'),
        [plan.jobs],
    )

    const recentShots = useMemo(
        () => plan.recentShots.slice(0, RECENT_SHOTS_LIMIT),
        [plan.recentShots],
    )

    const pairLabel = useCallback((sceneId: string, characterId: string | null) => {
        const sName = sceneById.get(sceneId)?.name ?? '삭제된 씬'
        const cName = characterId ? (characterById.get(characterId)?.name ?? '삭제된 캐릭터') : '씬 그대로'
        return `${sName} × ${cName}`
    }, [sceneById, characterById])

    // ---- Keyboard navigation inside ProductionPopup ----

    const chipKeysOrdered = useMemo(() => {
        const keys: string[] = [SAME_CHIP_KEY]
        for (const [folderName, list] of charFolders) {
            keys.push(`folder:${folderName}`)
            if (!collapsedCharFolders.has(folderName)) {
                for (const ch of list) keys.push(ch.id)
            }
        }
        return keys
    }, [charFolders, collapsedCharFolders])

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (!open) return
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if (isEditableTarget(event.target)) {
            if (event.key === 'Escape' && rulesOpen) {
                event.preventDefault()
                setRulesOpen(false)
                popupRef.current?.focus()
            }
            return
        }

        // Ctrl+A in plan view toggles picking all scenes
        if (view === 'plan' && !rulesOpen && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault()
            const allIds = scenes.map(s => s.id)
            const allPicked = allIds.length > 0 && allIds.every(id => pickedSceneIds.has(id))
            setPickedSceneIds(new Set(allPicked ? [] : allIds))
            return
        }

        if (view === 'plan' && !rulesOpen) {
            if (event.key === 'Tab') {
                event.preventDefault()
                const nextSide = side === 'scene' ? 'char' : 'scene'
                setSide(nextSide)
                if (nextSide === 'char') {
                    const chipEl = charListRef.current?.querySelector<HTMLElement>(`[data-chip="${CSS.escape(cursorChipKey)}"]`) ?? null
                    chipEl?.scrollIntoView({ block: 'nearest' })
                    if (cursorChipKey !== SAME_CHIP_KEY && !cursorChipKey.startsWith('folder:')) {
                        showFaceAtElement(cursorChipKey, chipEl)
                    }
                } else {
                    hideFace()
                }
                return
            }

            if (side === 'scene') {
                const visibleIds = sceneSlice.items.map(s => s.id)
                const idx = visibleIds.indexOf(cursorSceneId)
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    if (visibleIds.length === 0) return
                    const dir = event.key === 'ArrowDown' ? 1 : -1
                    const nextIdx = idx < 0
                        ? (dir > 0 ? 0 : visibleIds.length - 1)
                        : Math.max(0, Math.min(visibleIds.length - 1, idx + dir))
                    const nextId = visibleIds[nextIdx]
                    if (nextId) {
                        if (event.shiftKey) {
                            setPickedSceneIds(prev => {
                                const next = new Set(prev)
                                if (idx >= 0 && cursorSceneId) next.add(cursorSceneId)
                                next.add(nextId)
                                return next
                            })
                        } else {
                            setSceneAnchorId(nextId)
                        }
                        setCursorSceneId(nextId)
                        sceneListRef.current?.querySelector<HTMLElement>(`[data-scene="${CSS.escape(nextId)}"]`)?.scrollIntoView({ block: 'nearest' })
                    }
                    return
                }
                if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    setSide('char')
                    return
                }
                if (event.key === ' ') {
                    event.preventDefault()
                    if (cursorSceneId) handleToggleScenePick(cursorSceneId)
                    return
                }
                if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    event.preventDefault()
                    if (cursorSceneId) onEditSceneFromProduction(cursorSceneId)
                    return
                }
            } else {
                // Character chip column navigation
                const idx = Math.max(0, chipKeysOrdered.indexOf(cursorChipKey))
                if (event.key === 'ArrowDown' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                    event.preventDefault()
                    if (event.key === 'ArrowLeft' && idx === 0) {
                        setSide('scene')
                        hideFace()
                        return
                    }
                    const step = (event.key === 'ArrowDown' || event.key === 'ArrowRight') ? 1 : -1
                    const nextKey = chipKeysOrdered[Math.max(0, Math.min(chipKeysOrdered.length - 1, idx + step))]
                    if (nextKey) {
                        setCursorChipKey(nextKey)
                        const node = charListRef.current?.querySelector<HTMLElement>(`[data-chip="${CSS.escape(nextKey)}"]`) ?? null
                        node?.scrollIntoView({ block: 'nearest' })
                        if (nextKey !== SAME_CHIP_KEY && !nextKey.startsWith('folder:')) {
                            showFaceAtElement(nextKey, node)
                        } else {
                            hideFace()
                        }
                    }
                    return
                }
                if (event.key === ' ') {
                    event.preventDefault()
                    handleToggleChip(cursorChipKey)
                    return
                }
                if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    event.preventDefault()
                    handleEditChip(cursorChipKey)
                    return
                }
            }
            return
        }

        // Run view keyboard navigation
        if (view === 'run') {
            if (event.key === 'Tab') {
                event.preventDefault()
                const order: Array<'cells' | 'errors' | 'shots'> = ['cells']
                if (failedJobs.length > 0) order.push('errors')
                if (recentShots.length > 0) order.push('shots')
                const cur = order.indexOf(runArea)
                const next = order[(cur + (event.shiftKey ? order.length - 1 : 1)) % order.length]
                setRunArea(next)
                return
            }
            if (runArea === 'cells' && runAxes.rows.length > 0 && runAxes.columns.length > 0) {
                const [curSceneId, curRawChar] = cursorCellKey ? cursorCellKey.split('|') : ['', '']
                let rowIdx = runAxes.rows.indexOf(curSceneId)
                let colIdx = runAxes.columns.indexOf(curRawChar ? curRawChar : null)
                if (rowIdx < 0) rowIdx = 0
                if (colIdx < 0) colIdx = 0

                if (
                    event.key === 'ArrowRight'
                    || event.key === 'ArrowLeft'
                    || event.key === 'ArrowDown'
                    || event.key === 'ArrowUp'
                ) {
                    event.preventDefault()
                    if (event.key === 'ArrowRight') colIdx = Math.min(runAxes.columns.length - 1, colIdx + 1)
                    else if (event.key === 'ArrowLeft') colIdx = Math.max(0, colIdx - 1)
                    else if (event.key === 'ArrowDown') rowIdx = Math.min(runAxes.rows.length - 1, rowIdx + 1)
                    else if (event.key === 'ArrowUp') rowIdx = Math.max(0, rowIdx - 1)
                    const nextKey = `${runAxes.rows[rowIdx]}|${runAxes.columns[colIdx] ?? ''}`
                    setCursorCellKey(nextKey)
                    setHoveredCellKey('')
                    popupRef.current?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(nextKey)}"]`)?.scrollIntoView({ block: 'nearest' })
                    return
                }
                if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    event.preventDefault()
                    const targetScene = runAxes.rows[rowIdx]
                    if (targetScene) onEditSceneFromProduction(targetScene)
                    return
                }
            }
            if (runArea === 'errors' && failedJobs.length > 0) {
                const idx = Math.max(0, failedJobs.findIndex(j => j.id === cursorErrorJobId))
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    const next = failedJobs[Math.max(0, Math.min(failedJobs.length - 1, idx + (event.key === 'ArrowDown' ? 1 : -1)))]
                    if (next) setCursorErrorJobId(next.id)
                } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    event.preventDefault()
                    const target = failedJobs[idx]
                    if (target) onEditSceneFromProduction(target.sceneId)
                } else if (event.key.toLowerCase() === 'r' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    event.preventDefault()
                    const target = failedJobs[idx]
                    if (target && scheduler.retryJob(target.id)) {
                        void scheduler.start()
                    }
                }
                return
            }
            if (runArea === 'shots' && recentShots.length > 0) {
                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                    event.preventDefault()
                    setCursorShotIdx(prev => Math.max(0, Math.min(recentShots.length - 1, prev + (event.key === 'ArrowRight' ? 1 : -1))))
                } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    event.preventDefault()
                    const target = recentShots[cursorShotIdx]
                    if (target) onOpenShotInQueueHistory(target.imageId)
                }
            }
        }
    }

    // ---- Formula rendering ----

    const formulaNode = useMemo(() => {
        if (view === 'run') {
            if (plan.jobs.length === 0) {
                return <span className="text-muted-foreground">진행할 작업이 없어요</span>
            }
            return (
                <>
                    <b className="nb-prod-total">{stats.done.toLocaleString('ko-KR')}</b>
                    {' / '}
                    {stats.total.toLocaleString('ko-KR')}장
                    <span className="nb-prod-meta">남은 {formatDurationKorean(stats.leftMs)}</span>
                    {stats.errors > 0 && (
                        <>
                            {' · '}
                            <em>오류 {stats.errors.toLocaleString('ko-KR')}건</em>
                        </>
                    )}
                </>
            )
        }

        const unfinished = plan.jobs.filter(j => getJobRemainingCount(j, plan.rules, plan.baselineExistingByPair) > 0 && j.state !== 'error')
        if (unfinished.length === 0) {
            return (
                <>
                    <span className="text-muted-foreground">고른 조합이 없어요 · 씬을 고르고 캐릭터 칩을 켜세요</span>
                    {stats.errors > 0 && (
                        <>
                            {' · '}
                            <em>오류 {stats.errors.toLocaleString('ko-KR')}건</em>
                        </>
                    )}
                </>
            )
        }
        const uScenes = new Set(unfinished.map(j => j.sceneId))
        const uChars = new Set(unfinished.map(j => j.characterId))
        const firstRem = getJobRemainingCount(unfinished[0], plan.rules, plan.baselineExistingByPair)
        const uniformGrid = unfinished.length === uScenes.size * uChars.size
            && unfinished.every(j => j.done === 0 && getJobRemainingCount(j, plan.rules, plan.baselineExistingByPair) === firstRem)
        const tail = (
            <span className="nb-prod-meta">
                예상 {stats.totalCostAnlas.toLocaleString('ko-KR')} Anlas · {formatDurationKorean(stats.leftMs)}
            </span>
        )
        if (uniformGrid) {
            const who = uChars.has(null)
                ? (uChars.size > 1 ? <>（씬 그대로 + 캐릭터 <b>{uChars.size - 1}</b>）</> : <>씬 그대로</>)
                : <>캐릭터 <b>{uChars.size}</b></>
            return (
                <>
                    씬 <b>{uScenes.size}</b> × {who} × <b>{firstRem.toLocaleString('ko-KR')}</b>장 ={' '}
                    <b className="nb-prod-total">{stats.left.toLocaleString('ko-KR')}장</b>
                    {tail}
                    {stats.errors > 0 && <> · <em>오류 {stats.errors.toLocaleString('ko-KR')}건</em></>}
                </>
            )
        }
        return (
            <>
                씬 <b>{uScenes.size}</b> · 조합 <b>{unfinished.length.toLocaleString('ko-KR')}</b>건 · 합계{' '}
                <b className="nb-prod-total">{stats.left.toLocaleString('ko-KR')}장</b>
                {tail}
                {stats.errors > 0 && <> · <em>오류 {stats.errors.toLocaleString('ko-KR')}건</em></>}
            </>
        )
    }, [view, plan.jobs, plan.rules, plan.baselineExistingByPair, stats])

    // Active status line in Run View
    const activeCellKey = hoveredCellKey || (runArea === 'cells' ? cursorCellKey : '')
    const activeCellStatus = useMemo(() => {
        if (!activeCellKey) return null
        const [sceneId, rawChar] = activeCellKey.split('|')
        const characterId = rawChar || null
        const job = jobsByPairKey.get(makePairKey(sceneId, characterId))
        const name = pairLabel(sceneId, characterId)
        const stateText = !job
            ? '작업 없음'
            : job.state === 'run'
                ? `${(job.done + 1).toLocaleString('ko-KR')}장째 만드는 중`
                : job.state === 'error'
                    ? `오류 · ${job.error || '오류'}`
                    : job.state === 'done'
                        ? '완료'
                        : job.done > 0
                            ? '이어서 만들 차례'
                            : '대기'
        return { name, job, stateText }
    }, [activeCellKey, jobsByPairKey, pairLabel])

    // Precompute unfinished pair keys once per render so chip & folder states are O(1) lookups.
    const unfinishedPairKeys = useMemo(() => {
        const set = new Set<string>()
        for (const job of plan.jobs) {
            if (job.state !== 'done') set.add(job.pairKey)
        }
        return set
    }, [plan.jobs])

    const sameState = useMemo(
        () => pairStateFromSet(unfinishedPairKeys, targetSceneIds, null),
        [unfinishedPairKeys, targetSceneIds],
    )

    const hasOwnValuesForChar = useCallback((characterId: string | null) => {
        return targetSceneIds.some(sceneId => {
            const job = jobsByPairKey.get(makePairKey(sceneId, characterId))
            return Boolean(
                job
                && job.state !== 'done'
                && (job.extraPrompt.trim() || job.folderOverride !== null || job.count !== plan.rules.defaultCount),
            )
        })
    }, [targetSceneIds, jobsByPairKey, plan.rules.defaultCount])

    const linkedCharCount = useMemo(() => {
        let count = 0
        for (const ch of characters) {
            if (pairStateFromSet(unfinishedPairKeys, targetSceneIds, ch.id)) count += 1
        }
        return count
    }, [characters, unfinishedPairKeys, targetSceneIds])

    const handleSelectCell = useCallback((cellKey: string) => {
        setRunArea('cells')
        setCursorCellKey(cellKey)
    }, [])

    const handleOpenTouchMenu = useCallback((chipKey: string) => {
        if (chipKey.startsWith('folder:')) return
        hideFace()
        setSide('char')
        setCursorChipKey(chipKey)
        setTouchChipKey(chipKey)
    }, [hideFace])

    const handleClosePairOverride = useCallback(() => {
        setPairOverrideChipKey(null)
        requestAnimationFrame(() => popupRef.current?.focus())
    }, [])

    const handleClosePairOverrideRef = useRef(handleClosePairOverride)
    handleClosePairOverrideRef.current = handleClosePairOverride

    const isPairOverrideOpen = pairOverrideChipKey !== null
    useEffect(() => {
        if (!isPairOverrideOpen) return
        return mobileBackStack.push({
            id: 'production-pair-override',
            kind: 'modal',
            onClose: () => handleClosePairOverrideRef.current(),
        })
    }, [isPairOverrideOpen])

    // Pair override dialog initial values
    const pairOverrideMeta = useMemo(() => {
        if (!pairOverrideChipKey) return null
        const characterId = pairOverrideChipKey === SAME_CHIP_KEY ? null : pairOverrideChipKey
        const charName = characterId ? (characterById.get(characterId)?.name ?? '') : '씬 그대로'
        const title = targetSceneIds.length > 1
            ? `고른 씬 ${targetSceneIds.length}개 × ${charName}`
            : `${sceneById.get(targetSceneIds[0] ?? '')?.name ?? ''} × ${charName}`
        const existingJob = targetSceneIds
            .map(id => jobsByPairKey.get(makePairKey(id, characterId)))
            .find((j): j is ProductionJobRecord => Boolean(j && j.state !== 'done')) ?? null
        return {
            characterId,
            title,
            hasExistingJob: Boolean(existingJob),
            initialCount: existingJob?.count ?? plan.rules.defaultCount,
            initialExtraPrompt: existingJob?.extraPrompt ?? '',
            initialFolderOverride: existingJob?.folderOverride ?? '',
        }
    }, [pairOverrideChipKey, characterById, targetSceneIds, sceneById, jobsByPairKey, plan.rules.defaultCount])

    const previewCharacter = facePreview ? (characterById.get(facePreview.characterId) ?? null) : null
    const touchMenuCharacter = touchChipKey && touchChipKey !== SAME_CHIP_KEY
        ? (characterById.get(touchChipKey) ?? null)
        : null
    const touchMenuChipState = touchChipKey
        ? (touchChipKey === SAME_CHIP_KEY ? sameState : pairStateFromSet(unfinishedPairKeys, targetSceneIds, touchChipKey))
        : ''
    const activeMobileTab: 'scenes' | 'chars' | 'run' = view === 'run' ? 'run' : mobilePlanPane
    const progressPercent = stats.total > 0 ? Math.min(100, (stats.done / stats.total) * 100) : 0

    return (
        <>
            <section
                ref={popupRef}
                tabIndex={-1}
                data-block="production"
                data-open={open ? 'true' : 'false'}
                data-view={view}
                data-side={rulesOpen ? 'rules' : (view === 'run' ? runArea : side)}
                className="nb-production-popup"
                aria-label="대량 생산 팝업"
                onKeyDown={handleKeyDown}
            >
                <div
                    className="nb-prod-fg-slot"
                    data-mobile-runtime={isMobileRuntime ? 'true' : undefined}
                >
                    <MobileStartForegroundNotice />
                </div>

                <header className="nb-prod-head">
                    <ZoneHead title="생산" zoneId="production" slot="bottom" />
                    <p className="nb-prod-formula">{formulaNode}</p>
                    {view === 'run' && (
                        <span className="nb-prod-bar" aria-hidden="true">
                            <i style={{ width: `${progressPercent.toFixed(1)}%` }} />
                        </span>
                    )}
                    <OverflowRow label="생산" className="nb-prod-head-acts">
                        <OverflowItem key="view" keep={3} className="nb-prod-desktop-view-switch">
                            <SwitchControl<'plan' | 'run'>
                                ariaLabel="생산 보기"
                                value={view}
                                onChange={next => scheduler.setView(next)}
                                actionId="production.toggleView"
                                zoneOnly="production"
                                options={[
                                    { value: 'plan', label: '세팅' },
                                    { value: 'run', label: '진행' },
                                ]}
                            />
                        </OverflowItem>
                        <OverflowItem key="go" keep={9}>
                            {running && !stopping ? (
                                <button
                                    type="button"
                                    className="nb-act nb-prod-go-btn"
                                    onClick={() => scheduler.pause()}
                                >
                                    <Square className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>일시정지</span>
                                    <ShortcutBadge actionId="global.queuePause" />
                                </button>
                            ) : running && stopping ? (
                                <button
                                    type="button"
                                    className="nb-act nb-prod-go-btn"
                                    onClick={() => void scheduler.start()}
                                >
                                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>멈추는 중 · 이어서</span>
                                    <ShortcutBadge actionId="global.generate" />
                                </button>
                            ) : stats.runnableLeft === 0 && stats.done > 0 ? (
                                <button
                                    type="button"
                                    className="nb-act nb-prod-go-btn"
                                    onClick={() => onOpenShotInQueueHistory(plan.recentShots[0]?.imageId ?? '')}
                                >
                                    <span>결과 보기 ({stats.done.toLocaleString('ko-KR')}장)</span>
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="nb-act nb-prod-go-btn"
                                    onClick={() => void scheduler.start()}
                                >
                                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>{stats.hasPartialProgress && stats.runnableLeft > 0 ? '이어서 시작' : '시작'}</span>
                                    <ShortcutBadge actionId="global.generate" />
                                </button>
                            )}
                        </OverflowItem>
                        <OverflowItem key="close" keep={8}>
                            <button
                                type="button"
                                className="nb-act"
                                onClick={handleClose}
                            >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>닫기</span>
                                <kbd className="nb-kbd">Esc</kbd>
                            </button>
                        </OverflowItem>
                    </OverflowRow>
                </header>
                {/* The plan and its cost stay readable where the title row has no room for them. */}
                <p className="nb-prod-formula nb-prod-formula-line">{formulaNode}</p>

                <div
                    role="tablist"
                    aria-label="생산 단계 전환"
                    className="nb-prod-mobile-tabs"
                    data-testid="production-mobile-tabs"
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeMobileTab === 'scenes'}
                        data-active={activeMobileTab === 'scenes' ? 'true' : undefined}
                        className="nb-prod-mobile-tab"
                        onClick={() => {
                            setMobilePlanPane('scenes')
                            if (view !== 'plan') scheduler.setView('plan')
                        }}
                    >
                        <span>씬 고르기</span>
                        {pickedSceneIds.size > 0 && (
                            <em className="nb-prod-mobile-tab-badge">{pickedSceneIds.size}</em>
                        )}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeMobileTab === 'chars'}
                        data-active={activeMobileTab === 'chars' ? 'true' : undefined}
                        className="nb-prod-mobile-tab"
                        onClick={() => {
                            setMobilePlanPane('chars')
                            if (view !== 'plan') scheduler.setView('plan')
                        }}
                    >
                        <span>캐릭터 연결</span>
                        {linkedCharCount > 0 && (
                            <em className="nb-prod-mobile-tab-badge">{linkedCharCount}</em>
                        )}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeMobileTab === 'run'}
                        data-active={activeMobileTab === 'run' ? 'true' : undefined}
                        className="nb-prod-mobile-tab"
                        onClick={() => {
                            if (view !== 'run') scheduler.setView('run')
                        }}
                    >
                        <span>진행</span>
                        {stats.errors > 0 && (
                            <em className="nb-prod-mobile-tab-badge" data-tone="error">{stats.errors}</em>
                        )}
                    </button>
                </div>

                {view === 'plan' ? (
                    <>
                        <div className="nb-prod-rule">
                            <span className="nb-prod-rule-label">실행 규칙</span>
                            <span className="nb-prod-rule-sum" title={formatRuleSummary(plan.rules)}>
                                {formatRuleSummary(plan.rules)}
                            </span>
                            <button
                                type="button"
                                className="nb-act"
                                data-current={rulesOpen ? 'true' : undefined}
                                onClick={() => setRulesOpen(prev => !prev)}
                            >
                                <span>바꾸기</span>
                                <ShortcutBadge actionId="production.toggleRules" zoneOnly="production" />
                            </button>
                        </div>

                        <div className="nb-prod-body">
                            <div
                                ref={colsRef}
                                className="nb-prod-cols"
                                data-mobile-pane={mobilePlanPane}
                            >
                                <section className="nb-prod-col nb-prod-col-scenes">
                                    <h4 className="nb-prod-col-head">
                                        <span>씬</span>
                                        <em>
                                            {pickedSceneIds.size > 0
                                                ? `${pickedSceneIds.size.toLocaleString('ko-KR')}개 고름${hiddenPickedCount > 0 ? ` (검색 밖 ${hiddenPickedCount})` : ''}`
                                                : '고른 씬 없음 · 커서의 씬에 적용'}
                                        </em>
                                    </h4>
                                    <div className="nb-prod-scene-filter">
                                        <label className="nb-prod-scene-search">
                                            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                            <input
                                                type="text"
                                                value={sceneQuery}
                                                placeholder="씬·폴더 찾기"
                                                aria-label="생산 씬 검색"
                                                spellCheck={false}
                                                onChange={(e) => {
                                                    setSceneQuery(e.target.value)
                                                    setScenePage(1)
                                                }}
                                            />
                                            {sceneQuery && (
                                                <button
                                                    type="button"
                                                    aria-label="검색 지우기"
                                                    className="text-muted-foreground hover:text-foreground"
                                                    onClick={() => {
                                                        setSceneQuery('')
                                                        setScenePage(1)
                                                    }}
                                                >
                                                    <X className="h-3 w-3" aria-hidden="true" />
                                                </button>
                                            )}
                                        </label>
                                        <button
                                            type="button"
                                            className="nb-act min-h-7 shrink-0 px-2 text-xs"
                                            data-current={sceneFilterMode === 'picked' ? 'true' : undefined}
                                            disabled={pickedSceneIds.size === 0 && sceneFilterMode === 'all'}
                                            onClick={() => {
                                                setSceneFilterMode(prev => (prev === 'picked' ? 'all' : 'picked'))
                                                setScenePage(1)
                                            }}
                                        >
                                            고른 씬만
                                        </button>
                                    </div>
                                    <div ref={sceneListRef} className="nb-prod-list">
                                        {sceneSlice.items.length === 0 ? (
                                            <p className="py-6 text-center text-xs text-muted-foreground">
                                                조건에 맞는 씬이 없어요.
                                            </p>
                                        ) : (() => {
                                            let lastFolder = ''
                                            return sceneSlice.items.map(entry => {
                                                const showGroup = entry.folderPath !== lastFolder
                                                lastFolder = entry.folderPath
                                                const collapsed = collapsedSceneFolders.has(entry.folderPath)
                                                const jobsForScene = unfinishedBySceneId.get(entry.id) ?? []
                                                const swapCount = jobsForScene.filter(j => j.characterId !== null).length
                                                const leftSum = jobsForScene.reduce(
                                                    (sum, j) => sum + getJobRemainingCount(j, plan.rules, plan.baselineExistingByPair),
                                                    0,
                                                )
                                                const summaryText = leftSum > 0
                                                    ? `${swapCount > 0 ? `${swapCount}명 · ` : ''}${leftSum.toLocaleString('ko-KR')}장`
                                                    : ''
                                                return (
                                                    <div key={entry.id}>
                                                        {showGroup && (
                                                            <button
                                                                type="button"
                                                                tabIndex={-1}
                                                                className="nb-prod-group w-full text-left"
                                                                title={entry.folderPath}
                                                                onClick={() => {
                                                                    setCollapsedSceneFolders(prev => {
                                                                        const next = new Set(prev)
                                                                        if (next.has(entry.folderPath)) next.delete(entry.folderPath)
                                                                        else next.add(entry.folderPath)
                                                                        return next
                                                                    })
                                                                }}
                                                            >
                                                                {collapsed
                                                                    ? <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                                                    : <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                                                                <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                                                <span className="truncate">{entry.folderName}</span>
                                                            </button>
                                                        )}
                                                        {!collapsed && (
                                                            <MemoSceneRow
                                                                entry={entry}
                                                                picked={pickedSceneIds.has(entry.id)}
                                                                cursor={cursorSceneId === entry.id}
                                                                summaryText={summaryText}
                                                                onClickRow={handleClickSceneRow}
                                                                onTogglePick={handleToggleScenePick}
                                                                onEditScene={onEditSceneFromProduction}
                                                            />
                                                        )}
                                                    </div>
                                                )
                                            })
                                        })()}
                                    </div>
                                    {sceneSlice.pages > 1 && (
                                        <div className="pt-2 flex justify-center">
                                            <Pager
                                                page={sceneSlice.page}
                                                pages={sceneSlice.pages}
                                                onPageChange={setScenePage}
                                                zoneId="production"
                                            />
                                        </div>
                                    )}
                                </section>

                                <section className="nb-prod-col nb-prod-col-chars">
                                    <h4 className="nb-prod-col-head">
                                        <span>바꿔 넣을 캐릭터</span>
                                        <em>{linkedCharCount.toLocaleString('ko-KR')}명 · 캐릭터마다 따로 생성</em>
                                    </h4>
                                    <div ref={charListRef} className="nb-prod-list">
                                        <div className="nb-prod-chips nb-prod-same-row">
                                            <MemoCharacterChip
                                                chipKey={SAME_CHIP_KEY}
                                                name="씬 그대로"
                                                cover=""
                                                isSame
                                                hasPresets={false}
                                                state={sameState}
                                                hasOwnValues={hasOwnValuesForChar(null)}
                                                cursor={cursorChipKey === SAME_CHIP_KEY}
                                                onToggle={handleToggleChip}
                                                onEdit={handleEditChip}
                                                onOpenPairOverride={handleOpenPairOverride}
                                                onOpenTouchMenu={handleOpenTouchMenu}
                                                onHoverStart={scheduleFaceHover}
                                                onHoverEnd={hideFace}
                                            />
                                        </div>

                                        {charFolders.map(([folderName, list]) => {
                                            const folderKey = `folder:${folderName}`
                                            const fState = folderPairStateFromSet(unfinishedPairKeys, targetSceneIds, list.map(c => c.id))
                                            const collapsed = collapsedCharFolders.has(folderName)
                                            let activeInFolder = 0
                                            for (const ch of list) {
                                                if (pairStateFromSet(unfinishedPairKeys, targetSceneIds, ch.id)) activeInFolder += 1
                                            }
                                            return (
                                                <div key={folderName}>
                                                    <div
                                                        role="button"
                                                        tabIndex={-1}
                                                        className="nb-prod-folder"
                                                        data-chip={folderKey}
                                                        data-state={fState || undefined}
                                                        data-cursor={cursorChipKey === folderKey ? 'true' : undefined}
                                                        aria-pressed={fState === 'all' ? 'true' : fState === 'some' ? 'mixed' : 'false'}
                                                        onClick={() => handleToggleChip(folderKey)}
                                                    >
                                                        <button
                                                            type="button"
                                                            tabIndex={-1}
                                                            aria-label={collapsed ? `${folderName} 펼치기` : `${folderName} 접기`}
                                                            className="inline-grid h-5 w-5 place-items-center rounded hover:bg-muted"
                                                            onClick={(e) => {
                                                                e.stopPropagation()
                                                                setCollapsedCharFolders(prev => {
                                                                    const next = new Set(prev)
                                                                    if (next.has(folderName)) next.delete(folderName)
                                                                    else next.add(folderName)
                                                                    return next
                                                                })
                                                            }}
                                                        >
                                                            {collapsed
                                                                ? <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                                                                : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
                                                        </button>
                                                        <i className="nb-prod-dot" aria-hidden="true" />
                                                        <b className="truncate">{folderName}</b>
                                                        <span className="nb-prod-count">
                                                            {activeInFolder} / {list.length}명
                                                        </span>
                                                    </div>

                                                    {!collapsed && (
                                                        <div className="nb-prod-chips">
                                                            {list.map(ch => {
                                                                const st = pairStateFromSet(unfinishedPairKeys, targetSceneIds, ch.id)
                                                                return (
                                                                    <MemoCharacterChip
                                                                        key={ch.id}
                                                                        chipKey={ch.id}
                                                                        name={ch.name}
                                                                        cover={ch.cover}
                                                                        isSame={false}
                                                                        hasPresets={(charPresetCountById.get(ch.id) ?? 0) > 0}
                                                                        state={st}
                                                                        hasOwnValues={hasOwnValuesForChar(ch.id)}
                                                                        cursor={cursorChipKey === ch.id}
                                                                        onToggle={handleToggleChip}
                                                                        onEdit={handleEditChip}
                                                                        onOpenPairOverride={handleOpenPairOverride}
                                                                        onOpenTouchMenu={handleOpenTouchMenu}
                                                                        onHoverStart={scheduleFaceHover}
                                                                        onHoverEnd={hideFace}
                                                                    />
                                                                )
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            )
                                        })}
                                    </div>
                                </section>

                                <svg ref={linesSvgRef} className="nb-prod-lines" aria-hidden="true" />
                            </div>

                            {rulesOpen && (
                                <div className="nb-prod-rules" role="region" aria-label="생산 실행 규칙">
                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">기본 장수</span>
                                        <NumericRuleInput
                                            min={1}
                                            max={10000}
                                            ariaLabel="기본 장수"
                                            value={plan.rules.defaultCount}
                                            onCommit={defaultCount => scheduler.updateRules({ defaultCount })}
                                        />
                                        <span>장 · 칩을 켤 때 넣는 장수</span>
                                    </div>

                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">실행 순서</span>
                                        <SwitchControl<ProductionOrderMode>
                                            ariaLabel="실행 순서"
                                            value={plan.rules.order}
                                            onChange={order => scheduler.updateRules({ order })}
                                            options={[
                                                { value: 'character', label: '캐릭터별' },
                                                { value: 'scene', label: '씬별' },
                                            ]}
                                        />
                                    </div>

                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">이미지 간 대기</span>
                                        <SwitchControl<ProductionDelayMode>
                                            ariaLabel="이미지 간 대기"
                                            value={plan.rules.delayMode}
                                            onChange={delayMode => scheduler.updateRules({ delayMode })}
                                            options={[
                                                { value: 'none', label: '없음' },
                                                { value: 'fixed', label: '고정' },
                                                { value: 'random', label: '랜덤' },
                                            ]}
                                        />
                                        {plan.rules.delayMode === 'fixed' && (
                                            <span className="inline-flex items-center gap-1.5">
                                                <NumericRuleInput
                                                    min={0}
                                                    max={300}
                                                    ariaLabel="고정 대기 초"
                                                    value={plan.rules.delayFixedSec}
                                                    onCommit={delayFixedSec => scheduler.updateRules({ delayFixedSec })}
                                                />
                                                <span>초</span>
                                            </span>
                                        )}
                                        {plan.rules.delayMode === 'random' && (
                                            <span className="inline-flex items-center gap-1.5">
                                                <NumericRuleInput
                                                    min={0}
                                                    max={300}
                                                    ariaLabel="최소 대기 초"
                                                    value={plan.rules.delayRandomMinSec}
                                                    onCommit={delayRandomMinSec => scheduler.updateRules({ delayRandomMinSec })}
                                                />
                                                <span>~</span>
                                                <NumericRuleInput
                                                    min={0}
                                                    max={300}
                                                    ariaLabel="최대 대기 초"
                                                    value={plan.rules.delayRandomMaxSec}
                                                    onCommit={delayRandomMaxSec => scheduler.updateRules({ delayRandomMaxSec })}
                                                />
                                                <span>초</span>
                                            </span>
                                        )}
                                    </div>

                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">오류 처리</span>
                                        <span>작업당 재시도</span>
                                        <NumericRuleInput
                                            min={0}
                                            max={10}
                                            ariaLabel="작업당 재시도 횟수"
                                            value={plan.rules.retryPerJob}
                                            onCommit={retryPerJob => scheduler.updateRules({ retryPerJob })}
                                        />
                                        <span>회 · 연속</span>
                                        <NumericRuleInput
                                            min={1}
                                            max={50}
                                            ariaLabel="연속 오류 일시정지 횟수"
                                            value={plan.rules.pauseOnErrorStreak}
                                            onCommit={pauseOnErrorStreak => scheduler.updateRules({ pauseOnErrorStreak })}
                                        />
                                        <span>회면 일시정지</span>
                                    </div>

                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">씬 폴더 안에서</span>
                                        <SwitchControl<ProductionSubfolderMode>
                                            ariaLabel="씬 폴더 안 나누기"
                                            // Every Scene has its own folder now, so the older per-Scene choice means no extra level.
                                            value={plan.rules.subfolderMode === 'character' ? 'character' : 'none'}
                                            onChange={subfolderMode => scheduler.updateRules({ subfolderMode })}
                                            options={[
                                                { value: 'none', label: '한곳에 저장' },
                                                { value: 'character', label: '캐릭터별 폴더' },
                                            ]}
                                        />
                                    </div>

                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">이미 있는 장수</span>
                                        <SwitchControl<ProductionFillMode>
                                            ariaLabel="이미 있는 장수 처리"
                                            value={plan.rules.fillMode}
                                            onChange={fillMode => scheduler.updateRules({ fillMode })}
                                            options={[
                                                { value: 'add', label: '그대로 더하기' },
                                                { value: 'fill', label: '빼고 채우기' },
                                            ]}
                                        />
                                        <span className="text-xs text-muted-foreground">
                                            {plan.rules.fillMode === 'fill'
                                                ? '대상 폴더의 정상·미제외 기존 장수를 빼고 부족분만 생성해요'
                                                : '기존 파일과 무관하게 목표 장수만큼 생성해요'}
                                        </span>
                                    </div>

                                    <div className="nb-prod-rule-row">
                                        <span className="nb-prod-rule-key">캐릭터 레퍼런스</span>
                                        <SwitchControl<ProductionCharacterRefMode>
                                            ariaLabel="생산 전체 캐릭터 레퍼런스"
                                            value={plan.rules.characterRefMode}
                                            onChange={characterRefMode => scheduler.updateRules({ characterRefMode })}
                                            options={[
                                                { value: 'character', label: '캐릭터 설정 그대로' },
                                                { value: 'off', label: '모두 끄기' },
                                            ]}
                                        />
                                        <span className="text-xs text-muted-foreground">
                                            {plan.rules.characterRefMode === 'off'
                                                ? '캐릭터 원본은 그대로 두고 이번 생산에서만 Precise Reference를 꺼요'
                                                : '각 캐릭터에 켜 둔 Precise Reference 설정을 그대로 써요'}
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>

                        <footer className="nb-prod-foot">
                            <span className="nb-prod-key"><i className="nb-prod-chip-mini" data-state="all" />고른 씬 전부에</span>
                            <span className="nb-prod-key"><i className="nb-prod-chip-mini" data-state="some" />일부에만</span>
                            <span className="nb-prod-key"><i className="nb-prod-chip-mini" />없음</span>
                            <span className="nb-prod-key">
                                <span className="nb-prod-preset"><ListIcon className="h-3.5 w-3.5" aria-hidden="true" /></span>
                                프리셋이 붙은 씬·캐릭터
                            </span>
                            <span className="nb-prod-key">
                                <i className="nb-prod-own" />이 조합에만 다른 값
                            </span>
                        </footer>
                    </>
                ) : (
                    <>
                        <div className="nb-prod-body nb-prod-run">
                            <section className="nb-prod-col nb-prod-progress">
                                <h4 className="nb-prod-col-head">
                                    <span>진행</span>
                                    <em>칸 하나가 씬 × 캐릭터 한 쌍</em>
                                </h4>
                                {runAxes.rows.length > 0 ? (
                                    <div
                                        className="nb-prod-heat"
                                        style={{
                                            gridTemplateColumns: `minmax(72px, 160px) repeat(${runAxes.columns.length}, minmax(8px, 36px))`,
                                        }}
                                        onMouseLeave={() => setHoveredCellKey('')}
                                    >
                                        {runAxes.rows.map(sceneId => (
                                            <div key={sceneId} className="contents">
                                                <span
                                                    className="nb-prod-heat-name"
                                                    title={sceneById.get(sceneId)?.name ?? '삭제된 씬'}
                                                >
                                                    {sceneById.get(sceneId)?.name ?? '삭제된 씬'}
                                                </span>
                                                {runAxes.columns.map(charId => {
                                                    const cellKey = `${sceneId}|${charId ?? ''}`
                                                    const job = jobsByPairKey.get(makePairKey(sceneId, charId))
                                                    const progress = job && job.count > 0 ? Math.min(1, job.done / job.count) : 0
                                                    return (
                                                        <MemoHeatCell
                                                            key={cellKey}
                                                            cellKey={cellKey}
                                                            title={pairLabel(sceneId, charId)}
                                                            state={job ? job.state : 'none'}
                                                            progress={progress}
                                                            cursor={cursorCellKey === cellKey}
                                                            onSelect={handleSelectCell}
                                                            onHover={setHoveredCellKey}
                                                        />
                                                    )
                                                })}
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="py-4 text-sm text-muted-foreground">
                                        대기열에 작업이 없어요 · 세팅 보기에서 씬과 캐릭터를 골라 주세요
                                    </p>
                                )}

                                <p className="nb-prod-status">
                                    {activeCellStatus ? (
                                        <>
                                            <b>{activeCellStatus.name}</b>
                                            {' · '}
                                            {activeCellStatus.job
                                                ? `${activeCellStatus.job.done.toLocaleString('ko-KR')} / ${activeCellStatus.job.count.toLocaleString('ko-KR')}장 · `
                                                : ''}
                                            {activeCellStatus.stateText}
                                        </>
                                    ) : (
                                        <span className="text-muted-foreground">
                                            칸에 올리거나 클릭하면 어느 조합이고 몇 장째인지 보여요
                                        </span>
                                    )}
                                </p>

                                <p className="nb-prod-legend-keys">
                                    <span className="nb-prod-key"><i className="nb-prod-cell" data-st="done" />완료</span>
                                    <span className="nb-prod-key"><i className="nb-prod-cell" data-st="run" style={{ ['--p' as string]: '0.5' }} />생성 중</span>
                                    <span className="nb-prod-key"><i className="nb-prod-cell" data-st="wait" />대기</span>
                                    <span className="nb-prod-key"><i className="nb-prod-cell" data-st="error" />오류</span>
                                    <span className="text-muted-foreground">칸의 채움이 만든 장수예요</span>
                                </p>

                                <h4 className="nb-prod-col-head nb-prod-shots-head">방금 만든 이미지</h4>
                                <div className="nb-prod-shots">
                                    {recentShots.length > 0 ? recentShots.map((shot, idx) => (
                                        <button
                                            key={shot.imageId}
                                            type="button"
                                            tabIndex={-1}
                                            data-cursor={runArea === 'shots' && cursorShotIdx === idx ? 'true' : undefined}
                                            title={`${shot.label} · 대기열 결과에서 보기`}
                                            onClick={() => onOpenShotInQueueHistory(shot.imageId)}
                                        >
                                            {shot.thumbUrl ? (
                                                <img src={shot.thumbUrl} alt={shot.label} loading="lazy" />
                                            ) : (
                                                <span className="grid h-full w-full place-items-center text-[10px] text-muted-foreground">
                                                    결과
                                                </span>
                                            )}
                                        </button>
                                    )) : (
                                        <p className="text-xs text-muted-foreground">
                                            이번 실행에서 만든 이미지가 여기에 보여요
                                        </p>
                                    )}
                                </div>
                            </section>

                            <section className="nb-prod-col nb-prod-errors">
                                <h4 className="nb-prod-col-head">
                                    <span>오류</span>
                                    <em className={failedJobs.length > 0 ? 'nb-prod-bad' : undefined}>
                                        {failedJobs.length > 0 ? `${failedJobs.length}건 · 고쳐서 다시` : '없음'}
                                    </em>
                                    {failedJobs.length > 0 && (
                                        <button
                                            type="button"
                                            className="nb-act ml-auto min-h-7 px-2 text-xs"
                                            onClick={() => {
                                                if (scheduler.retryAllErrors() > 0) void scheduler.start()
                                            }}
                                        >
                                            <span>전부 다시 시도</span>
                                            <ShortcutBadge actionId="production.retryAllErrors" zoneOnly="production" />
                                        </button>
                                    )}
                                </h4>
                                <div className="nb-prod-list">
                                    {failedJobs.length > 0 ? failedJobs.map(job => {
                                        const guidance = resolveGuidanceForProductionError(job.errorKind, job.diagnosticCode)
                                        const matchedEvent = job.diagnosticEventId
                                            ? diagnosticEvents.find(ev => ev.eventId === job.diagnosticEventId) ?? null
                                            : null
                                        const corrId = job.correlationId ?? matchedEvent?.correlationId ?? null
                                        const showNaiCorr = Boolean(
                                            corrId
                                            && (
                                                (matchedEvent && isNovelAiCorrelationEvent(matchedEvent))
                                                || guidance.supportCorrelationHint === true
                                            ),
                                        )
                                        return (
                                            <div
                                                key={job.id}
                                                className="nb-prod-err flex-col items-stretch gap-2"
                                                data-cursor={runArea === 'errors' && cursorErrorJobId === job.id ? 'true' : undefined}
                                                onClick={() => {
                                                    setRunArea('errors')
                                                    setCursorErrorJobId(job.id)
                                                }}
                                            >
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <span className="nb-prod-err-text">
                                                        <b title={pairLabel(job.sceneId, job.characterId)}>
                                                            {pairLabel(job.sceneId, job.characterId)}
                                                        </b>
                                                        <span className="nb-prod-err-why">
                                                            {job.done}/{job.count}장
                                                        </span>
                                                    </span>
                                                    <button
                                                        type="button"
                                                        tabIndex={-1}
                                                        className="nb-act min-h-7 shrink-0 px-1.5"
                                                        aria-label="이 씬 고치기"
                                                        title="이 씬 고치기 (Enter)"
                                                        onClick={(e) => {
                                                            e.stopPropagation()
                                                            onEditSceneFromProduction(job.sceneId)
                                                        }}
                                                    >
                                                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        tabIndex={-1}
                                                        className="nb-act min-h-7 shrink-0 px-1.5"
                                                        aria-label="다시 시도"
                                                        title="다시 시도 (R)"
                                                        onClick={(e) => {
                                                            e.stopPropagation()
                                                            if (scheduler.retryJob(job.id)) void scheduler.start()
                                                        }}
                                                    >
                                                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                                    </button>
                                                </div>
                                                <div onClick={e => e.stopPropagation()}>
                                                    <ErrorGuidanceCard
                                                        variant="compact"
                                                        event={matchedEvent}
                                                        guidance={guidance}
                                                        technicalDetails={{
                                                            code: job.diagnosticCode ?? matchedEvent?.code,
                                                            httpStatus: job.httpStatus ?? matchedEvent?.httpStatus,
                                                            correlationId: corrId,
                                                            isNovelAiCorrelation: showNaiCorr,
                                                            occurredAt: matchedEvent?.occurredAt ?? job.updatedAt,
                                                        }}
                                                        onRetry={() => {
                                                            if (scheduler.retryJob(job.id)) void scheduler.start()
                                                        }}
                                                        onAction={(target) => {
                                                            if (target !== 'retry' && target !== 'resume-queue' && target !== 'production-popup') {
                                                                onClose()
                                                            }
                                                            return false
                                                        }}
                                                        testId={`production-error-card-${job.id}`}
                                                    />
                                                </div>
                                            </div>
                                        )
                                    }) : (
                                        <p className="text-xs text-muted-foreground">오류가 없어요</p>
                                    )}
                                </div>
                            </section>
                        </div>

                        <footer className="nb-prod-foot">
                            <span className="text-muted-foreground">
                                팝업을 닫아도 생산은 계속되고, 아래 대기열 바에 진행이 보여요
                            </span>
                        </footer>
                    </>
                )}
            </section>

            {open && view === 'plan' && previewCharacter && facePreview && previewCharacter.cover && (
                <div
                    className="nb-prod-face-card"
                    style={{ left: `${facePreview.left}px`, top: `${facePreview.top}px` }}
                    aria-hidden="true"
                >
                    <img src={previewCharacter.cover} alt="" />
                    <b className="truncate">{previewCharacter.name}</b>
                    <span>
                        {previewCharacter.folder || DEFAULT_LIBRARY_FOLDER_NAME}
                        {(charPresetCountById.get(previewCharacter.id) ?? 0) > 0
                            ? ` · 프리셋 ${charPresetCountById.get(previewCharacter.id)}`
                            : ''}
                    </span>
                </div>
            )}

            {open && view === 'plan' && touchChipKey && (
                <div
                    className="nb-prod-chip-sheet-backdrop"
                    data-testid="production-chip-touch-sheet"
                    onClick={(event) => {
                        if (event.target === event.currentTarget) setTouchChipKey(null)
                    }}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label={touchChipKey === SAME_CHIP_KEY ? '씬 그대로 옵션' : `${touchMenuCharacter?.name ?? '캐릭터'} 옵션`}
                        className="nb-prod-chip-sheet"
                    >
                        <div className="nb-prod-chip-sheet-head">
                            {touchChipKey !== SAME_CHIP_KEY && (
                                touchMenuCharacter?.cover ? (
                                    <img
                                        src={touchMenuCharacter.cover}
                                        alt={touchMenuCharacter.name}
                                        className="nb-prod-chip-sheet-cover"
                                    />
                                ) : (
                                    <div className="nb-prod-chip-sheet-cover nb-prod-chip-sheet-cover-empty" aria-hidden="true">
                                        {Array.from(touchMenuCharacter?.name ?? '?')[0] ?? '?'}
                                    </div>
                                )
                            )}
                            <div className="min-w-0 flex-1 space-y-1">
                                <b className="block truncate text-sm font-bold text-foreground">
                                    {touchChipKey === SAME_CHIP_KEY ? '씬 그대로' : (touchMenuCharacter?.name ?? '캐릭터')}
                                </b>
                                <p className="text-xs text-muted-foreground">
                                    {touchChipKey === SAME_CHIP_KEY
                                        ? '고른 씬의 기본 구성을 그대로 생성해요.'
                                        : `${touchMenuCharacter?.folder || DEFAULT_LIBRARY_FOLDER_NAME}${(charPresetCountById.get(touchChipKey) ?? 0) > 0 ? ` · 프리셋 ${charPresetCountById.get(touchChipKey)}개` : ''}`}
                                </p>
                            </div>
                            <button
                                type="button"
                                className="nb-prod-chip-sheet-close"
                                aria-label="옵션 닫기"
                                onClick={() => setTouchChipKey(null)}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        </div>

                        <div className="nb-prod-chip-sheet-actions">
                            <button
                                type="button"
                                className="nb-act nb-prod-chip-sheet-btn"
                                onClick={() => {
                                    const key = touchChipKey
                                    setTouchChipKey(null)
                                    handleOpenPairOverride(key)
                                }}
                            >
                                <Settings2 className="h-4 w-4" aria-hidden="true" />
                                <span>이 조합에만 쓰는 값</span>
                            </button>
                            <button
                                type="button"
                                className="nb-act nb-prod-chip-sheet-btn"
                                onClick={() => {
                                    const key = touchChipKey
                                    setTouchChipKey(null)
                                    handleEditChip(key)
                                }}
                            >
                                <Pencil className="h-4 w-4" aria-hidden="true" />
                                <span>{touchChipKey === SAME_CHIP_KEY ? '씬 편집' : '캐릭터 편집'}</span>
                            </button>
                            <button
                                type="button"
                                className="nb-act nb-prod-chip-sheet-btn"
                                data-current={touchMenuChipState === 'all' ? 'true' : undefined}
                                onClick={() => {
                                    const key = touchChipKey
                                    setTouchChipKey(null)
                                    handleToggleChip(key)
                                }}
                            >
                                <Check className="h-4 w-4" aria-hidden="true" />
                                <span>{touchMenuChipState === 'all' ? '선택한 씬에서 빼기' : '선택한 씬에 연결하기'}</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {pairOverrideMeta && (
                <PairOverrideDialog
                    open={Boolean(pairOverrideChipKey)}
                    title={pairOverrideMeta.title}
                    hasExistingJob={pairOverrideMeta.hasExistingJob}
                    initialCount={pairOverrideMeta.initialCount}
                    initialExtraPrompt={pairOverrideMeta.initialExtraPrompt}
                    initialFolderOverride={pairOverrideMeta.initialFolderOverride}
                    onSave={(val) => {
                        scheduler.setPairs(targetSceneIds, pairOverrideMeta.characterId, val)
                    }}
                    onClose={handleClosePairOverride}
                />
            )}
        </>
    )
}
