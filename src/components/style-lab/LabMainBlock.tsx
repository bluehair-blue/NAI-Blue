import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import {
    BookmarkPlus,
    ChevronLeft,
    ChevronRight,
    HelpCircle,
    ImageOff,
    ImageUp,
    Loader2,
    Play,
    RotateCcw,
    Sparkles,
    Square,
    Trash2,
} from 'lucide-react'
import {
    STYLE_LAB_PAGE_SIZE,
    STYLE_LAB_PICK_FILTERS,
    STYLE_LAB_SETTLED_BATTLES,
    STYLE_LAB_STEPS,
    describeDuelUndoResult,
    filterPickCombinations,
    formatComboShortLabel,
    hasComboSample,
    isFreshCombo,
    paginateList,
    rankStyleLabCombinations,
    totalComboBattles,
    type DuelUndoEntry,
    type DuelVoteValue,
    type StyleLabPickFilter,
    type StyleLabStepId,
} from '@/domain/style-lab/workbench-workflow'
import type { EvolutionLogItem, StyleCombination, StyleLabSettings } from '@/stores/style-lab-store'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { OverflowItem, overflowNote, OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { resolveComboPreviewUrl } from './LabDetailBlock'

const GUIDE_ITEMS: readonly { readonly title: string; readonly body: string }[] = [
    {
        title: '작가 모으기',
        body: '1 작가 모으기에서 작가 태그를 붙여 넣거나 이미지에서 뽑기(Ctrl+O)로 그림의 메타데이터에서 가져와요.',
    },
    {
        title: '조합 만들기',
        body: '2 조합 만들기에서 작가 수와 가중치 범위를 정하고 랜덤으로 만들기(N)를 눌러요.',
    },
    {
        title: '견본 뽑기',
        body: '3 견본 뽑기에서 견본 프롬프트({조합})를 정하고 Enter로 조합마다 한 장씩 뽑아요. 멈추면 보낸 1장만 받아 저장해요.',
    },
    {
        title: '겨루기',
        body: '4 겨루기에서 두 장을 보고 ← →로 나은 쪽을 골라요. 비슷하면 ↑, 건너뛰기는 ↓, 되돌리기는 Ctrl+Z예요.',
    },
    {
        title: '키우기',
        body: '5 키우기에서 순위가 높은 조합끼리 섞어 다음 세대를 만들고, 다시 견본을 뽑아 겨뤄요.',
    },
    {
        title: '고르기',
        body: '6 고르기에서 순위대로 둘러보고 Space로 즐겨찾기에 담아요. 마음에 드는 조합은 프리셋으로 저장(Ctrl+S)해 그림체 폴더에 넣어요.',
    },
]

type ComboStratumId = 'rated' | 'duelWait' | 'sampleWait'

const COMBO_STRATA: readonly { readonly id: ComboStratumId; readonly label: string }[] = [
    { id: 'rated', label: '평가 완료' },
    { id: 'duelWait', label: '겨루기 대기 · 새 후보' },
    { id: 'sampleWait', label: '견본 대기 · 새 후보' },
]

function comboStratum(combo: StyleCombination): ComboStratumId {
    if (!isFreshCombo(combo)) return 'rated'
    return hasComboSample(combo) ? 'duelWait' : 'sampleWait'
}

function isEditableElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    const tag = target.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value))
}

interface NumberStepperProps {
    readonly label: string
    readonly value: number
    readonly min: number
    readonly max: number
    readonly step: number
    readonly unit?: string
    readonly ariaLabel?: string
    readonly onChange: (next: number) => void
}

function NumberStepper({
    label,
    value,
    min,
    max,
    step,
    unit,
    ariaLabel,
    onChange,
}: NumberStepperProps) {
    const precision = step < 1 ? 2 : 0
    const displayValue = precision > 0 ? Number(value.toFixed(precision)) : Math.round(value)

    const commit = (raw: number) => {
        if (!Number.isFinite(raw)) return
        const clamped = clamp(raw, min, max)
        const rounded = precision > 0 ? Math.round(clamped * 100) / 100 : Math.round(clamped)
        onChange(rounded)
    }

    return (
        <div className="nb-lab-field">
            <span className="nb-lab-field-label">
                <span>{label}</span>
                {unit && <em>{unit}</em>}
            </span>
            <div className="nb-lab-stepper">
                <button
                    type="button"
                    disabled={displayValue <= min}
                    aria-label={`${ariaLabel ?? label} 줄이기`}
                    onClick={() => commit(displayValue - step)}
                >
                    −
                </button>
                <input
                    type="number"
                    className="nb-lab-num-input"
                    aria-label={ariaLabel ?? label}
                    min={min}
                    max={max}
                    step={step}
                    value={displayValue}
                    onChange={e => commit(Number(e.target.value))}
                />
                <button
                    type="button"
                    disabled={displayValue >= max}
                    aria-label={`${ariaLabel ?? label} 늘리기`}
                    onClick={() => commit(displayValue + step)}
                >
                    ＋
                </button>
            </div>
        </div>
    )
}

export interface LabMainBlockProps {
    readonly step: StyleLabStepId
    readonly artists: readonly string[]
    readonly combinations: readonly StyleCombination[]
    readonly evolutionLogs: readonly EvolutionLogItem[]
    readonly settings: StyleLabSettings
    readonly selectedComboId: string | null
    readonly displayNumbers: ReadonlyMap<string, number>
    readonly filter: StyleLabPickFilter
    readonly helpOpen: boolean
    readonly duelPair: readonly [string, string] | null
    readonly nextDuelPair: readonly [string, string] | null
    readonly lastDuelEntry: DuelUndoEntry | null
    readonly canUndoDuel: boolean
    readonly sampling: boolean
    readonly stopping: boolean
    readonly samplingTotal: number
    readonly samplingDone: number
    readonly activeSampleComboId: string | null
    readonly perImageAnlas: number
    readonly totalEstimateAnlas: number
    readonly isMockMode: boolean
    readonly onSelectCombo: (comboId: string | null) => void
    readonly onOpenComboDetail?: (comboId: string) => void
    readonly onSetFilter: (filter: StyleLabPickFilter) => void
    readonly onCycleFilter: () => void
    readonly onToggleHelp: () => void
    readonly onCloseHelp: () => boolean
    readonly onUpdateSettings: (patch: Partial<StyleLabSettings>) => void
    readonly onAddArtists: (rawText: string) => number
    readonly onRemoveArtist: (artist: string, index: number) => void
    readonly onExtractImages: (files: readonly File[]) => Promise<void>
    readonly onGenerateRandom: () => void
    readonly onToggleSampling: () => void
    readonly onVoteDuel: (value: DuelVoteValue) => void
    readonly onUndoDuel: () => void
    readonly onEvolve: () => void
    readonly onToggleFavorite: (comboId: string) => void
    readonly onToggleLock: (comboId: string) => void
    readonly onSavePreset: (combo: StyleCombination) => void
    readonly onCopyTags: (combo: StyleCombination) => void
    readonly onDeleteCombo: (combo: StyleCombination) => void
    readonly onRunCleanup: (minBattles: number, eloBelow: number) => void
}

export function LabMainBlock({
    step,
    artists,
    combinations,
    evolutionLogs,
    settings,
    selectedComboId,
    displayNumbers,
    filter,
    helpOpen,
    duelPair,
    nextDuelPair,
    lastDuelEntry,
    canUndoDuel,
    sampling,
    stopping,
    samplingTotal,
    samplingDone,
    activeSampleComboId,
    perImageAnlas,
    totalEstimateAnlas,
    isMockMode,
    onSelectCombo,
    onOpenComboDetail,
    onSetFilter,
    onCycleFilter,
    onToggleHelp,
    onCloseHelp,
    onUpdateSettings,
    onAddArtists,
    onRemoveArtist,
    onExtractImages,
    onGenerateRandom,
    onToggleSampling,
    onVoteDuel,
    onUndoDuel,
    onEvolve,
    onToggleFavorite,
    onToggleLock,
    onSavePreset,
    onCopyTags,
    onDeleteCombo,
    onRunCleanup,
}: LabMainBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const addInputRef = useRef<HTMLInputElement | null>(null)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const tilesRef = useRef<HTMLDivElement | null>(null)

    const [artistDraft, setArtistDraft] = useState('')
    const [artistCursor, setArtistCursor] = useState(0)
    const [page, setPage] = useState(1)
    const [cleanMinBattles, setCleanMinBattles] = useState(STYLE_LAB_SETTLED_BATTLES)
    const [cleanEloBelow, setCleanEloBelow] = useState(1170)
    const [extracting, setExtracting] = useState(false)
    const [dragActive, setDragActive] = useState(false)

    const stepDef = useMemo(
        () => STYLE_LAB_STEPS.find(s => s.id === step) ?? STYLE_LAB_STEPS[0],
        [step],
    )

    const rankedCombos = useMemo(() => rankStyleLabCombinations(combinations), [combinations])
    const pickCombos = useMemo(() => filterPickCombinations(combinations, filter), [combinations, filter])
    const unsampledCombos = useMemo(() => combinations.filter(c => !hasComboSample(c)), [combinations])
    const sampledCombos = useMemo(() => combinations.filter(c => hasComboSample(c)), [combinations])
    const comboById = useMemo(() => new Map(combinations.map(c => [c.id, c])), [combinations])

    const parentCombos = useMemo(
        () => rankedCombos
            .filter(c => hasComboSample(c) && totalComboBattles(c) > 0)
            .slice(0, Math.max(2, settings.evolutionParentCount)),
        [rankedCombos, settings.evolutionParentCount],
    )

    const currentVisibleList = useMemo<readonly StyleCombination[]>(() => {
        if (step === 'pick') return pickCombos
        if (step === 'evolve') return parentCombos
        if (step === 'sample') return combinations
        // Ordered by stratum so headers appear once and arrow keys follow what is on screen.
        if (step === 'combos') return COMBO_STRATA.flatMap(s => rankedCombos.filter(c => comboStratum(c) === s.id))
        return rankedCombos
    }, [step, pickCombos, parentCombos, combinations, rankedCombos])

    const isPaginatedStep = step === 'combos' || step === 'sample' || step === 'pick'
    const paged = useMemo(
        () => paginateList(currentVisibleList, page, STYLE_LAB_PAGE_SIZE),
        [currentVisibleList, page],
    )

    const guiding = helpOpen || (combinations.length === 0 && step !== 'artists' && step !== 'combos')
    const guideOverlay = guiding && helpOpen && (combinations.length > 0 || step === 'artists' || step === 'combos')

    const selectedCombo = selectedComboId ? comboById.get(selectedComboId) ?? null : null

    const totalVotes = useMemo(
        () => Math.round(combinations.reduce((sum, c) => sum + totalComboBattles(c), 0) / 2),
        [combinations],
    )
    const unsettledSampledCount = useMemo(
        () => sampledCombos.filter(c => totalComboBattles(c) < STYLE_LAB_SETTLED_BATTLES).length,
        [sampledCombos],
    )
    const currentGeneration = useMemo(
        () => combinations.reduce((max, c) => Math.max(max, c.generation), 0) + 1,
        [combinations],
    )

    const artistUsageMap = useMemo(() => {
        const counts = new Map<string, number>()
        for (const combo of combinations) {
            const seenInCombo = new Set<string>()
            for (const tag of combo.tags) {
                const key = tag.tag.toLowerCase()
                if (seenInCombo.has(key)) continue
                seenInCombo.add(key)
                counts.set(key, (counts.get(key) ?? 0) + 1)
            }
        }
        return counts
    }, [combinations])

    // Reset page when step or filter changes; clamp when list shrinks.
    useEffect(() => {
        setPage(1)
        if (bodyRef.current) bodyRef.current.scrollTop = 0
    }, [step, filter])

    useEffect(() => {
        if (page !== paged.page) setPage(paged.page)
    }, [page, paged.page])

    useEffect(() => {
        setArtistCursor(prev => clamp(prev, 0, Math.max(0, artists.length - 1)))
    }, [artists.length])

    // Single-owner selection sync: when switching to a non-empty step/filter, ensure a visible combo is selected.
    // When the visible list is empty, leave selection untouched to avoid bouncing with fallback state.
    useEffect(() => {
        if (step === 'artists' || step === 'duel' || step === 'stats') return
        if (currentVisibleList.length === 0) return
        if (selectedComboId && currentVisibleList.some(c => c.id === selectedComboId)) return
        onSelectCombo(currentVisibleList[0].id)
    }, [step, currentVisibleList, selectedComboId, onSelectCombo])

    // Ensure selected combo stays visible in current page when navigated via keyboard.
    const selectComboAndRevealPage = useCallback((comboId: string) => {
        onSelectCombo(comboId)
        if (!isPaginatedStep) return
        const idx = currentVisibleList.findIndex(c => c.id === comboId)
        if (idx >= 0) {
            const targetPage = Math.floor(idx / STYLE_LAB_PAGE_SIZE) + 1
            setPage(targetPage)
        }
    }, [currentVisibleList, isPaginatedStep, onSelectCombo])

    const focusMain = useCallback(() => {
        bodyRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'lab-main',
        title: stepDef.label,
        slot: 'main',
        page: 'stylelab',
        home: true,
        ref: blockRef,
        onFocus: focusMain,
        canLeave: () => true,
        onLeave: () => {
            if (isEditableElement(document.activeElement) && blockRef.current?.contains(document.activeElement)) {
                bodyRef.current?.focus()
                return true
            }
            if (helpOpen) {
                onCloseHelp()
                return true
            }
            workbenchFocusRegistry.goToZone('lab-menu', false)
            return true
        },
    })

    const activeActionGuard = useCallback(
        () => !guiding && !workbenchFocusRegistry.hasOpenOverlay(),
        [guiding],
    )

    // Register global F1 guide toggle across the entire Style Lab page
    useWorkbenchAction({
        actionId: 'global.help',
        blockId: '*',
        page: 'stylelab',
        label: '진행 순서 안내',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            if (isEditableElement(document.activeElement)) bodyRef.current?.focus()
            onToggleHelp()
            return true
        },
    })

    // Register lab.* block actions
    useWorkbenchAction({
        actionId: 'lab.addOrGenerate',
        blockId: 'lab-main',
        page: 'stylelab',
        label: step === 'artists' ? '작가 추가' : '랜덤 조합 만들기',
        when: () => activeActionGuard() && (step === 'artists' || step === 'combos'),
        run: () => {
            if (step === 'artists') {
                addInputRef.current?.focus()
                return true
            }
            if (step === 'combos') {
                onGenerateRandom()
                return true
            }
            return false
        },
    })

    useWorkbenchAction({
        actionId: 'lab.openImage',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '이미지에서 뽑기',
        when: () => activeActionGuard() && step === 'artists',
        run: () => {
            fileInputRef.current?.click()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lab.undoDuel',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '겨루기 되돌리기',
        when: () => activeActionGuard() && step === 'duel' && canUndoDuel,
        run: () => {
            onUndoDuel()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lab.toggleFavorite',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '즐겨찾기',
        when: () => activeActionGuard() && Boolean(selectedCombo) && (step === 'combos' || step === 'pick' || step === 'sample'),
        run: () => {
            if (!selectedCombo) return false
            onToggleFavorite(selectedCombo.id)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lab.toggleLock',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '잠금',
        when: () => activeActionGuard() && Boolean(selectedCombo) && (step === 'combos' || step === 'pick'),
        run: () => {
            if (!selectedCombo) return false
            onToggleLock(selectedCombo.id)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lab.cycleFilter',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '걸러 보기 전환',
        when: () => activeActionGuard() && step === 'pick',
        run: () => {
            onCycleFilter()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lab.savePreset',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '프리셋으로 저장',
        when: () => activeActionGuard() && Boolean(selectedCombo) && step !== 'artists' && step !== 'stats',
        run: () => {
            if (!selectedCombo) return false
            onSavePreset(selectedCombo)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'lab.copyTags',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '태그 복사',
        when: () => activeActionGuard()
            && Boolean(selectedCombo)
            && (step === 'combos' || step === 'pick')
            && !window.getSelection()?.toString(),
        run: () => {
            if (!selectedCombo) return false
            onCopyTags(selectedCombo)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'pager.prev',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '이전 페이지',
        when: () => activeActionGuard() && isPaginatedStep && paged.totalPages > 1 && paged.page > 1,
        run: () => {
            setPage(p => Math.max(1, p - 1))
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'pager.next',
        blockId: 'lab-main',
        page: 'stylelab',
        label: '다음 페이지',
        when: () => activeActionGuard() && isPaginatedStep && paged.totalPages > 1 && paged.page < paged.totalPages,
        run: () => {
            setPage(p => Math.min(paged.totalPages, p + 1))
            return true
        },
    })

    const getTileColumnCount = useCallback((): number => {
        const el = tilesRef.current
        if (!el) return 1
        const tpl = window.getComputedStyle(el).gridTemplateColumns
        const count = tpl ? tpl.trim().split(/\s+/).filter(Boolean).length : 1
        return Math.max(1, count)
    }, [])

    const moveSelection = useCallback((delta: number) => {
        if (currentVisibleList.length === 0) return
        const currentIdx = selectedComboId
            ? currentVisibleList.findIndex(c => c.id === selectedComboId)
            : -1
        const nextIdx = currentIdx < 0
            ? 0
            : clamp(currentIdx + delta, 0, currentVisibleList.length - 1)
        const target = currentVisibleList[nextIdx]
        if (target) selectComboAndRevealPage(target.id)
    }, [currentVisibleList, selectedComboId, selectComboAndRevealPage])

    const handleBodyKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if (isEditableElement(event.target)) return
        if (event.ctrlKey || event.metaKey || event.altKey) return
        if (guiding) return

        // Only allow step-level Enter when focus is on the body container or a combo row/tile;
        // never hijack Enter on stepper buttons, pagers, <summary>, or links.
        const targetEl = event.target instanceof HTMLElement ? event.target : null
        const allowStepEnter = event.target === bodyRef.current
            || Boolean(targetEl?.closest('.nb-lab-row, .nb-lab-tile'))

        if (step === 'duel') {
            if (event.repeat) return
            if (event.key === 'ArrowLeft') {
                event.preventDefault()
                onVoteDuel(1)
            } else if (event.key === 'ArrowRight') {
                event.preventDefault()
                onVoteDuel(0)
            } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                onVoteDuel(0.5)
            } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                onVoteDuel(null)
            }
            return
        }

        if (step === 'artists') {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                setArtistCursor(prev => clamp(prev + (event.key === 'ArrowDown' ? 1 : -1), 0, Math.max(0, artists.length - 1)))
            } else if (event.key === 'Delete' && !event.repeat) {
                event.preventDefault()
                const artist = artists[artistCursor]
                if (artist) onRemoveArtist(artist, artistCursor)
            }
            return
        }

        if (step === 'combos' || step === 'evolve') {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                moveSelection(event.key === 'ArrowDown' ? 1 : -1)
            } else if (event.key === 'Delete' && !event.repeat && step === 'combos' && selectedCombo) {
                event.preventDefault()
                onDeleteCombo(selectedCombo)
            } else if (event.key === 'Enter' && !event.repeat && allowStepEnter) {
                event.preventDefault()
                if (step === 'evolve') {
                    if (parentCombos.length >= 2) onEvolve()
                } else if (selectedCombo) {
                    workbenchFocusRegistry.goToZone('lab-detail', false)
                }
            }
            return
        }

        if (step === 'sample' || step === 'pick') {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault()
                moveSelection(event.key === 'ArrowRight' ? 1 : -1)
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                moveSelection((event.key === 'ArrowDown' ? 1 : -1) * getTileColumnCount())
            } else if (event.key === 'Delete' && !event.repeat && step === 'pick' && selectedCombo) {
                event.preventDefault()
                onDeleteCombo(selectedCombo)
            } else if (event.key === 'Enter' && !event.repeat && allowStepEnter) {
                event.preventDefault()
                if (step === 'sample') {
                    onToggleSampling()
                } else if (selectedCombo) {
                    workbenchFocusRegistry.goToZone('lab-detail', false)
                }
            }
            return
        }

        if (step === 'stats' && event.key === 'Enter' && !event.repeat && allowStepEnter) {
            event.preventDefault()
            onRunCleanup(cleanMinBattles, cleanEloBelow)
        }
    }

    const handleSubmitArtists = () => {
        const text = artistDraft.trim()
        if (!text) return
        const added = onAddArtists(text)
        if (added > 0) setArtistDraft('')
        addInputRef.current?.focus()
    }

    const handleFileDrop = async (event: DragEvent<HTMLElement>) => {
        if (step !== 'artists') return
        event.preventDefault()
        setDragActive(false)
        const files = Array.from(event.dataTransfer.files).filter(f => f.type.startsWith('image/') || /\.(png|webp|jpe?g)$/i.test(f.name))
        if (files.length === 0) return
        setExtracting(true)
        try {
            await onExtractImages(files)
        } finally {
            setExtracting(false)
        }
    }

    const handlePickFiles = async (files: FileList | null) => {
        if (!files || files.length === 0) return
        setExtracting(true)
        try {
            await onExtractImages(Array.from(files))
        } finally {
            setExtracting(false)
            if (fileInputRef.current) fileInputRef.current.value = ''
        }
    }

    const renderComboRow = (combo: StyleCombination, rankNumber: number) => {
        const current = combo.id === selectedComboId
        const num = displayNumbers.get(combo.id) ?? rankNumber
        const fresh = isFreshCombo(combo)
        const tags = formatComboShortLabel(combo.tags)
        const meta = [
            `조합 ${num}`,
            combo.favorite ? '★' : '',
            combo.locked ? '잠금' : '',
            fresh || hasComboSample(combo) ? '' : '견본 없음',
            fresh ? '' : `${Math.round(combo.elo)} · ${combo.wins}승 ${combo.losses}패`,
        ].filter(Boolean).join(' · ')
        return (
            <button
                key={combo.id}
                type="button"
                tabIndex={-1}
                data-combo-id={combo.id}
                data-current={current ? 'true' : undefined}
                className="nb-stack-row nb-lab-row"
                title={`조합 ${num} · ${tags}`}
                onClick={() => (onOpenComboDetail ? onOpenComboDetail(combo.id) : onSelectCombo(combo.id))}
                onDoubleClick={() => {
                    onSelectCombo(combo.id)
                    workbenchFocusRegistry.goToZone('lab-detail', false)
                }}
            >
                <i className="nb-lab-rank">{rankNumber}</i>
                <span className="nb-lab-row-title">{tags}</span>
                {meta && <span className="nb-lab-row-meta">{meta}</span>}
            </button>
        )
    }

    const renderComboTile = (combo: StyleCombination) => {
        const current = combo.id === selectedComboId
        const num = displayNumbers.get(combo.id) ?? 0
        const previewUrl = resolveComboPreviewUrl(combo)
        const fresh = isFreshCombo(combo)
        const isActiveSample = sampling && activeSampleComboId === combo.id
        return (
            <button
                key={combo.id}
                type="button"
                tabIndex={-1}
                data-combo-id={combo.id}
                data-current={current ? 'true' : undefined}
                className="nb-lab-tile"
                onClick={() => (onOpenComboDetail ? onOpenComboDetail(combo.id) : onSelectCombo(combo.id))}
                onDoubleClick={() => {
                    onSelectCombo(combo.id)
                    workbenchFocusRegistry.goToZone('lab-detail', false)
                }}
            >
                <div className="nb-lab-tile-shot">
                    {previewUrl ? (
                        <img src={previewUrl} alt={`조합 ${num}`} loading="lazy" />
                    ) : isActiveSample || combo.isPreviewing ? (
                        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" />
                    ) : (
                        <ImageOff className="h-6 w-6 opacity-50" aria-hidden="true" />
                    )}
                </div>
                <span className="nb-lab-tile-title">
                    조합 {num}{combo.favorite ? ' ★' : ''}{combo.locked ? ' · 잠금' : ''}
                </span>
                <span className="nb-lab-tile-meta">
                    {combo.previewError
                        ? '생성 실패'
                        : isActiveSample || combo.isPreviewing
                            ? '뽑는 중…'
                            : fresh
                                ? '새 후보'
                                : `${Math.round(combo.elo)} · ${combo.wins}승 ${combo.losses}패`}
                </span>
            </button>
        )
    }

    const renderPager = () => {
        if (!isPaginatedStep || paged.totalPages <= 1) return null
        return (
            <div className="nb-lab-pager" role="navigation" aria-label="목록 페이지">
                <button
                    type="button"
                    className="nb-act"
                    disabled={paged.page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>이전</span>
                    <ShortcutBadge actionId="pager.prev" />
                </button>
                <span>
                    {paged.page} / {paged.totalPages} 페이지 (총 {currentVisibleList.length}개)
                </span>
                <button
                    type="button"
                    className="nb-act"
                    disabled={paged.page >= paged.totalPages}
                    onClick={() => setPage(p => Math.min(paged.totalPages, p + 1))}
                >
                    <span>다음</span>
                    <ShortcutBadge actionId="pager.next" />
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
            </div>
        )
    }

    const renderGuideContent = (subtitle?: string) => (
        <div className="nb-lab-guide">
            <h3>그림체 찾는 순서</h3>
            {subtitle && <p className="nb-lab-note">{subtitle}</p>}
            <ol>
                {GUIDE_ITEMS.map((item, idx) => (
                    <li key={item.title}>
                        <span className="nb-lab-guide-num">{idx + 1}</span>
                        <div>
                            <strong className="text-foreground">{item.title}</strong>
                            <div>{item.body}</div>
                        </div>
                    </li>
                ))}
            </ol>
        </div>
    )

    // Header meta & right actions per step
    const headerMeta = (() => {
        switch (step) {
            case 'artists':
                return `${artists.length}명`
            case 'combos':
                return `${combinations.length}개`
            case 'sample':
                if (sampling) return stopping ? `이 장까지 받고 멈춤 (${samplingDone}/${samplingTotal})` : `뽑는 중 · ${samplingDone}/${samplingTotal}`
                return unsampledCombos.length > 0
                    ? `견본 없는 조합 ${unsampledCombos.length}개`
                    : '모든 조합에 견본이 있어요'
            case 'duel':
                return `${totalVotes}판 · 더 겨뤄 봐야 할 조합 ${unsettledSampledCount}개`
            case 'evolve':
                return `${currentGeneration}세대`
            case 'pick':
                return `${pickCombos.length}개`
            case 'stats':
                return ''
        }
    })()

    const headerActions = guiding ? null : (() => {
        switch (step) {
            case 'artists':
                return (
                    <button
                        type="button"
                        className="nb-act"
                        disabled={extracting}
                        onClick={() => fileInputRef.current?.click()}
                    >
                        {extracting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                            <ImageUp className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{extracting ? '읽는 중…' : '이미지에서 뽑기'}</span>
                        <ShortcutBadge actionId="lab.openImage" />
                    </button>
                )
            case 'combos':
                return (
                    <button
                        type="button"
                        className="nb-lab-primary-btn"
                        onClick={onGenerateRandom}
                    >
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        <span>랜덤으로 {settings.randomBatchCount}개 만들기</span>
                        <ShortcutBadge actionId="lab.addOrGenerate" />
                    </button>
                )
            case 'sample':
                return (
                    <button
                        type="button"
                        className="nb-lab-primary-btn"
                        disabled={!sampling && unsampledCombos.length === 0}
                        onClick={onToggleSampling}
                    >
                        {sampling ? (
                            <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>
                            {sampling
                                ? (stopping ? '멈추는 중…' : '멈춤')
                                : `견본 ${unsampledCombos.length}장 뽑기`}
                        </span>
                        <kbd className="nb-kbd">Enter</kbd>
                    </button>
                )
            case 'duel':
                return (
                    <>
                        <OverflowItem key="undo-note" keep={-1}>
                            <span className="nb-lab-main-head-meta">
                                {describeDuelUndoResult(lastDuelEntry, displayNumbers)}
                            </span>
                        </OverflowItem>
                        <button
                            type="button"
                            className="nb-act"
                            disabled={!canUndoDuel}
                            onClick={() => {
                                onUndoDuel()
                                bodyRef.current?.focus()
                            }}
                        >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>되돌리기</span>
                            <ShortcutBadge actionId="lab.undoDuel" />
                        </button>
                    </>
                )
            case 'evolve':
                return (
                    <button
                        type="button"
                        className="nb-lab-primary-btn"
                        disabled={parentCombos.length < 2}
                        onClick={onEvolve}
                    >
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        <span>다음 세대 키우기</span>
                        <kbd className="nb-kbd">Enter</kbd>
                    </button>
                )
            case 'pick':
                return (
                    <>
                        <SwitchControl<StyleLabPickFilter>
                            ariaLabel="조합 걸러 보기"
                            value={filter}
                            onChange={onSetFilter}
                            options={STYLE_LAB_PICK_FILTERS.map(f => ({ value: f.id, label: f.label }))}
                            actionId="lab.cycleFilter"
                            zoneOnly="lab-main"
                            showSwapIcon
                        />
                        <button
                            type="button"
                            className="nb-lab-primary-btn"
                            disabled={!selectedCombo}
                            onClick={() => { if (selectedCombo) onSavePreset(selectedCombo) }}
                        >
                            <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                            <span>프리셋으로 저장</span>
                            <ShortcutBadge actionId="lab.savePreset" />
                        </button>
                    </>
                )
            case 'stats':
                return (
                    <button
                        type="button"
                        className="nb-act"
                        onClick={() => onRunCleanup(cleanMinBattles, cleanEloBelow)}
                    >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>정리 실행</span>
                        <kbd className="nb-kbd">Enter</kbd>
                    </button>
                )
        }
    })()

    const renderStepBody = () => {
        if (guiding && !guideOverlay) {
            return renderGuideContent(
                combinations.length === 0
                    ? '아직 조합이 없어요. 조합이 생기면 이 안내는 닫히고 제목 옆 물음표로 다시 볼 수 있어요.'
                    : undefined,
            )
        }

        if (step === 'artists') {
            return (
                <>
                    <div
                        className={`nb-lab-add-strip ${dragActive ? 'border-primary' : ''}`}
                    >
                        <input
                            ref={addInputRef}
                            type="text"
                            value={artistDraft}
                            spellCheck={false}
                            aria-label="작가 추가"
                            placeholder="작가 태그를 적거나 붙여 넣기 (쉼표나 줄바꿈으로 여러 명)"
                            onChange={e => setArtistDraft(e.target.value)}
                            onKeyDown={e => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                if (e.key === 'Enter') {
                                    e.preventDefault()
                                    e.stopPropagation()
                                    handleSubmitArtists()
                                }
                            }}
                        />
                        <button
                            type="button"
                            className="nb-act"
                            onClick={handleSubmitArtists}
                        >
                            <span>추가</span>
                            <kbd className="nb-kbd">Enter</kbd>
                        </button>
                    </div>
                    <p className="nb-stratum-note">이미지(PNG · WebP · JPEG)를 끌어다 놓으면 작가 태그만 뽑아요.</p>
                    {artists.length === 0 ? (
                        <p className="nb-lab-empty">
                            아직 작가가 없어요. 위 칸에 작가 태그를 적어 추가해요.
                        </p>
                    ) : (
                        <div className="nb-stack-list" role="listbox" aria-label="작가 목록">
                            <div className="nb-stratum-head" aria-hidden="true">
                                <span className="nb-stratum-title">작가 {artists.length}명</span>
                                <span className="nb-stratum-meta">쓰인 조합 수</span>
                            </div>
                            {artists.map((name, idx) => {
                                const current = idx === artistCursor
                                const used = artistUsageMap.get(name.toLowerCase()) ?? 0
                                return (
                                    <button
                                        key={name}
                                        type="button"
                                        tabIndex={-1}
                                        data-current={current ? 'true' : undefined}
                                        className="nb-stack-row nb-lab-row"
                                        onClick={() => setArtistCursor(idx)}
                                    >
                                        <i className="nb-lab-rank">{idx + 1}</i>
                                        <span className="nb-lab-row-title">{name}</span>
                                        {used > 0 && <span className="nb-lab-row-meta">{used}</span>}
                                    </button>
                                )
                            })}
                        </div>
                    )}
                </>
            )
        }

        if (step === 'combos') {
            return (
                <>
                    <div className="nb-lab-edit-strip">
                        <NumberStepper
                            label="한 번에 만들 수"
                            value={settings.randomBatchCount}
                            min={1}
                            max={100}
                            step={1}
                            unit="개"
                            onChange={randomBatchCount => onUpdateSettings({ randomBatchCount })}
                        />
                        <div className="nb-lab-range-pair">
                            <NumberStepper
                                label="작가 수 최소"
                                value={settings.minTags}
                                min={1}
                                max={20}
                                step={1}
                                onChange={minTags => onUpdateSettings({ minTags, maxTags: Math.max(minTags, settings.maxTags) })}
                            />
                            <NumberStepper
                                label="작가 수 최대"
                                value={settings.maxTags}
                                min={1}
                                max={30}
                                step={1}
                                onChange={maxTags => onUpdateSettings({ maxTags, minTags: Math.min(settings.minTags, maxTags) })}
                            />
                        </div>
                        <div className="nb-lab-range-pair">
                            <NumberStepper
                                label="가중치 최소"
                                value={settings.minWeight}
                                min={0.2}
                                max={2.0}
                                step={0.05}
                                onChange={minWeight => onUpdateSettings({ minWeight, maxWeight: Math.max(minWeight, settings.maxWeight) })}
                            />
                            <NumberStepper
                                label="가중치 최대"
                                value={settings.maxWeight}
                                min={0.2}
                                max={2.0}
                                step={0.05}
                                onChange={maxWeight => onUpdateSettings({ maxWeight, minWeight: Math.min(settings.minWeight, maxWeight) })}
                            />
                        </div>
                    </div>

                    {paged.items.length === 0 ? (
                        <p className="nb-lab-empty">
                            아직 조합이 없어요. <strong>랜덤으로 만들기</strong>를 눌러 시작해요.
                        </p>
                    ) : (
                        <>
                            <div className="nb-stack-list" role="listbox" aria-label="조합 목록">
                                {COMBO_STRATA.map(stratum => {
                                    const rows = paged.items.flatMap((combo, idx) => (
                                        comboStratum(combo) === stratum.id
                                            ? [renderComboRow(combo, paged.startIndex + idx + 1)]
                                            : []
                                    ))
                                    if (rows.length === 0) return null
                                    return (
                                        <div key={stratum.id} role="group" aria-label={stratum.label} className="nb-stack-list nb-lab-run">
                                            <div className="nb-stratum-head" aria-hidden="true">
                                                <span className="nb-stratum-title">{stratum.label}</span>
                                                <span className="nb-stratum-meta">
                                                    {combinations.filter(c => comboStratum(c) === stratum.id).length}개
                                                </span>
                                            </div>
                                            {rows}
                                        </div>
                                    )
                                })}
                            </div>
                            {renderPager()}
                        </>
                    )}
                </>
            )
        }

        if (step === 'sample') {
            const delaySec = Math.round(settings.previewDelayMs / 1000)
            return (
                <>
                    <div className="nb-lab-edit-strip">
                        <label className="nb-lab-field wide">
                            <span className="nb-lab-field-label">
                                <span>견본 프롬프트</span>
                                <em>{'{조합} 자리에 작가 태그가 들어가요'}</em>
                            </span>
                            <textarea
                                className="nb-lab-textarea"
                                rows={2}
                                value={settings.promptTemplate}
                                onChange={e => onUpdateSettings({ promptTemplate: e.target.value })}
                            />
                        </label>
                        <NumberStepper
                            label="견본 사이 쉬기"
                            value={delaySec}
                            min={0}
                            max={30}
                            step={1}
                            unit="초"
                            onChange={sec => onUpdateSettings({ previewDelayMs: sec * 1000 })}
                        />
                    </div>
                    <p className="nb-stratum-note">
                        같은 프롬프트·시드로 한 장씩 ·{' '}
                        {isMockMode
                            ? '모의 모드 테스트 견본'
                            : perImageAnlas === 0
                                ? 'Opus 무료 범위(추가 Anlas 없음)'
                                : `장당 약 ${perImageAnlas} Anlas · 남은 ${unsampledCombos.length}장 총 ${totalEstimateAnlas} Anlas`}
                    </p>
                    {paged.items.length === 0 ? (
                        <p className="nb-lab-empty">
                            아직 조합이 없어요. <strong>2 조합 만들기</strong>에서 조합을 먼저 만들어 주세요.
                        </p>
                    ) : (
                        <>
                            <div ref={tilesRef} className="nb-lab-tiles">
                                {paged.items.map(renderComboTile)}
                            </div>
                            {renderPager()}
                        </>
                    )}
                </>
            )
        }

        if (step === 'duel') {
            const leftCombo = duelPair ? comboById.get(duelPair[0]) ?? null : null
            const rightCombo = duelPair ? comboById.get(duelPair[1]) ?? null : null
            const nextLeft = nextDuelPair ? comboById.get(nextDuelPair[0]) ?? null : null
            const nextRight = nextDuelPair ? comboById.get(nextDuelPair[1]) ?? null : null

            if (!leftCombo || !rightCombo) {
                return (
                    <p className="nb-lab-empty">
                        견본이 있는 조합이 둘 이상이어야 겨룰 수 있어요.{' '}
                        <strong>2 조합 만들기</strong>와 <strong>3 견본 뽑기</strong>를 먼저 해요.
                    </p>
                )
            }

            const leftNum = displayNumbers.get(leftCombo.id) ?? 1
            const rightNum = displayNumbers.get(rightCombo.id) ?? 2
            const leftUrl = resolveComboPreviewUrl(leftCombo)
            const rightUrl = resolveComboPreviewUrl(rightCombo)

            return (
                <>
                    <div className="nb-lab-duel" data-testid="lab-duel-current">
                        <figure
                            role="button"
                            tabIndex={-1}
                            data-duel-side="left"
                            onClick={() => onVoteDuel(1)}
                        >
                            <div className="nb-lab-duel-cell">
                                {leftUrl ? (
                                    <img src={leftUrl} alt={`조합 ${leftNum}`} />
                                ) : (
                                    <ImageOff className="h-8 w-8 opacity-40" aria-hidden="true" />
                                )}
                            </div>
                            <figcaption>
                                <b>조합 {leftNum}</b>
                                <span>{formatComboShortLabel(leftCombo.tags)}</span>
                            </figcaption>
                        </figure>

                        <figure
                            role="button"
                            tabIndex={-1}
                            data-duel-side="right"
                            onClick={() => onVoteDuel(0)}
                        >
                            <div className="nb-lab-duel-cell">
                                {rightUrl ? (
                                    <img src={rightUrl} alt={`조합 ${rightNum}`} />
                                ) : (
                                    <ImageOff className="h-8 w-8 opacity-40" aria-hidden="true" />
                                )}
                            </div>
                            <figcaption>
                                <b>조합 {rightNum}</b>
                                <span>{formatComboShortLabel(rightCombo.tags)}</span>
                            </figcaption>
                        </figure>
                    </div>

                    <div className="nb-lab-duel-votes">
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act"
                            style={{ gridArea: 'left' }}
                            onClick={() => onVoteDuel(1)}
                        >
                            <span>왼쪽이 낫다</span>
                            <kbd className="nb-kbd">←</kbd>
                        </button>
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act"
                            style={{ gridArea: 'tie' }}
                            onClick={() => onVoteDuel(0.5)}
                        >
                            <span>비슷함</span>
                            <kbd className="nb-kbd">↑</kbd>
                        </button>
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act"
                            style={{ gridArea: 'skip' }}
                            onClick={() => onVoteDuel(null)}
                        >
                            <span>건너뛰기</span>
                            <kbd className="nb-kbd">↓</kbd>
                        </button>
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act"
                            style={{ gridArea: 'right' }}
                            onClick={() => onVoteDuel(0)}
                        >
                            <span>오른쪽이 낫다</span>
                            <kbd className="nb-kbd">→</kbd>
                        </button>
                    </div>

                    {nextLeft && nextRight && (
                        <div className="nb-lab-duel-next" aria-hidden="true">
                            <div className="nb-lab-duel-next-in">
                                <div className="nb-lab-duel-next-label">다음 판</div>
                                <div className="nb-lab-duel">
                                    {[nextLeft, nextRight].map(entry => {
                                        const url = resolveComboPreviewUrl(entry)
                                        const num = displayNumbers.get(entry.id) ?? 0
                                        return (
                                            <figure key={entry.id}>
                                                <div className="nb-lab-duel-cell">
                                                    {url ? <img src={url} alt="" /> : null}
                                                </div>
                                                <figcaption>
                                                    <b>조합 {num}</b>
                                                </figcaption>
                                            </figure>
                                        )
                                    })}
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )
        }

        if (step === 'evolve') {
            const mutationPercent = Math.round(settings.mutationRate * 100)
            return (
                <>
                    <div className="nb-lab-edit-strip">
                        <NumberStepper
                            label="부모 후보 수"
                            value={settings.evolutionParentCount}
                            min={2}
                            max={50}
                            step={1}
                            unit="개"
                            onChange={evolutionParentCount => onUpdateSettings({ evolutionParentCount })}
                        />
                        <NumberStepper
                            label="만들 자식 수"
                            value={settings.evolutionChildrenCount}
                            min={1}
                            max={100}
                            step={1}
                            unit="개"
                            onChange={evolutionChildrenCount => onUpdateSettings({ evolutionChildrenCount })}
                        />
                        <NumberStepper
                            label="변이율"
                            value={mutationPercent}
                            min={0}
                            max={100}
                            step={5}
                            unit="%"
                            onChange={pct => onUpdateSettings({ mutationRate: clamp(pct / 100, 0, 1) })}
                        />
                    </div>
                    <div className="nb-lab-sect">
                        <h4 className="nb-lab-sect-title">부모가 될 조합</h4>
                        {parentCombos.length === 0 ? (
                            <p className="nb-lab-empty">겨뤄 본 조합이 아직 없어요.</p>
                        ) : (
                            <div className="nb-stack-list">
                                {parentCombos.map((combo, idx) => renderComboRow(combo, idx + 1))}
                            </div>
                        )}
                    </div>

                    <div className="nb-lab-sect">
                        <h4 className="nb-lab-sect-title">지난 세대</h4>
                        {evolutionLogs.length === 0 ? (
                            <p className="nb-lab-note">아직 키운 적이 없어요.</p>
                        ) : (
                            <dl className="nb-lab-kv">
                                {evolutionLogs.slice(0, 12).map(log => {
                                    const parentNums = log.parentIds
                                        .map(id => displayNumbers.get(id))
                                        .filter((n): n is number => n !== undefined)
                                    return (
                                        <div key={log.id} className="contents">
                                            <dt>{log.generation + 1}세대</dt>
                                            <dd>
                                                {parentNums.length > 0
                                                    ? `부모 조합 ${parentNums.join(' · ')} → 자식 ${log.childIds.length}개`
                                                    : `부모 ${log.parentCount ?? log.parentIds.length}개 → 자식 ${log.childCount ?? log.childIds.length}개`}
                                            </dd>
                                        </div>
                                    )
                                })}
                            </dl>
                        )}
                    </div>

                    <p className="nb-lab-foot-note">
                        상위 {settings.evolutionParentCount}개를 둘씩 섞고 변이율만큼 가중치·작가를 바꿔요. 잠근 조합은 남아요.
                    </p>
                </>
            )
        }

        if (step === 'pick') {
            return paged.items.length === 0 ? (
                <p className="nb-lab-empty">여기에 해당하는 조합이 없어요.</p>
            ) : (
                <>
                    <div ref={tilesRef} className="nb-lab-tiles">
                        {paged.items.map(renderComboTile)}
                    </div>
                    {renderPager()}
                </>
            )
        }

        // step === 'stats'
        const best = rankedCombos[0]
        const genCounts = new Map<number, number>()
        for (const c of combinations) {
            genCounts.set(c.generation, (genCounts.get(c.generation) ?? 0) + 1)
        }
        const genSummary = [...genCounts.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([gen, count]) => `${gen + 1}세대 ${count}`)
            .join(' · ')

        const topArtists = artists
            .map(name => ({ name, count: artistUsageMap.get(name.toLowerCase()) ?? 0 }))
            .filter(item => item.count > 0)
            .sort((a, b) => b.count - a.count)

        const top5Text = topArtists.slice(0, 5).map(item => `${item.name} ${item.count}`).join(' · ')
        const unsettledTotal = combinations.filter(c => totalComboBattles(c) < STYLE_LAB_SETTLED_BATTLES).length
        const lockedCount = combinations.filter(c => c.locked).length
        const favoriteCount = combinations.filter(c => c.favorite).length

        return (
            <>
                <div className="nb-lab-sect">
                    <h4 className="nb-lab-sect-title">지금까지</h4>
                    <dl className="nb-lab-kv">
                        <dt>전체 조합</dt>
                        <dd>{combinations.length}개 (견본 있음 {sampledCombos.length} · 즐겨찾기 {favoriteCount} · 잠금 {lockedCount})</dd>
                        <dt>가장 높은 순위</dt>
                        <dd>{best ? `조합 ${displayNumbers.get(best.id) ?? 1} · ${Math.round(best.elo)}` : '—'}</dd>
                        <dt>더 겨뤄 봐야 할 조합</dt>
                        <dd>{unsettledTotal}개</dd>
                        <dt>세대</dt>
                        <dd>{genSummary || '—'}</dd>
                        <dt>많이 쓰인 작가</dt>
                        <dd>{top5Text || '—'}</dd>
                    </dl>
                </div>

                <div className="nb-lab-sect">
                    <h4 className="nb-lab-sect-title">자동 정리</h4>
                    <p className="nb-stratum-note">많이 겨루고도 순위가 낮은 조합을 지워요. 잠금·즐겨찾기·견본 생성 중인 조합은 남겨요.</p>
                    <div className="nb-lab-edit-strip">
                        <NumberStepper
                            label="겨룬 횟수가 이 이상"
                            value={cleanMinBattles}
                            min={1}
                            max={30}
                            step={1}
                            unit="판"
                            onChange={setCleanMinBattles}
                        />
                        <NumberStepper
                            label="순위 점수가 이 아래"
                            value={cleanEloBelow}
                            min={800}
                            max={2000}
                            step={10}
                            onChange={setCleanEloBelow}
                        />
                    </div>
                </div>

                <div className="nb-lab-sect">
                    <details className="rounded-md border border-border bg-card/50 p-3">
                        <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">
                            작가 사용 분포 · 세대 기록 자세히 보기 ({topArtists.length}명 · 기록 {evolutionLogs.length}건)
                        </summary>
                        <div className="mt-3 space-y-3 text-xs text-muted-foreground">
                            {topArtists.length > 0 ? (
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                    {topArtists.slice(0, 18).map(item => (
                                        <div key={item.name} className="flex items-center justify-between rounded border border-border/60 bg-background px-2.5 py-1.5">
                                            <span className="truncate text-foreground">{item.name}</span>
                                            <span className="tabular-nums">{item.count}</span>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <p>아직 조합에 쓰인 작가가 없어요.</p>
                            )}
                            {evolutionLogs.length > 0 && (
                                <div className="space-y-1">
                                    {evolutionLogs.slice(0, 6).map(log => (
                                        <div key={log.id} className="tabular-nums">
                                            {log.generation + 1}세대 · 부모 {log.parentIds.length}개 → 자식 {log.childIds.length}개
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </details>
                </div>
            </>
        )
    }

    return (
        <main
            ref={blockRef}
            tabIndex={-1}
            data-block="lab-main"
            className="nb-lab-main"
            aria-label={stepDef.label}
            onDragOver={e => {
                if (step !== 'artists') return
                e.preventDefault()
                setDragActive(true)
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={e => void handleFileDrop(e)}
        >
            <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/webp,image/jpeg,.png,.webp,.jpg,.jpeg"
                    multiple
                    className="hidden"
                    onChange={e => void handlePickFiles(e.target.files)}
                />
            <header className="nb-lab-head">
                <ZoneHead title={stepDef.label} zoneId="lab-main" slot="main" />
                <button
                    type="button"
                    className="nb-act"
                    data-current={guiding ? 'true' : undefined}
                    aria-label="진행 순서 안내"
                    aria-pressed={guiding}
                    onClick={() => {
                        if (isEditableElement(document.activeElement)) bodyRef.current?.focus()
                        onToggleHelp()
                    }}
                >
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <ShortcutBadge actionId="global.help" />
                </button>
                <OverflowRow label={stepDef.label}>
                    {headerMeta && overflowNote(headerMeta)}
                    {headerActions}
                </OverflowRow>
            </header>

            <div
                ref={bodyRef}
                tabIndex={0}
                data-step={step}
                className="nb-lab-main-body"
                onKeyDown={handleBodyKeyDown}
            >
                {renderStepBody()}
            </div>

            {guideOverlay && (
                <div className="nb-lab-guide-overlay" role="region" aria-label="그림체 찾는 순서">
                    {renderGuideContent()}
                </div>
            )}
        </main>
    )
}
