import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type FocusEvent,
    type KeyboardEvent,
    type TouchEvent,
} from 'react'
import {
    Check,
    ChevronDown,
    ChevronRight,
    List as ListIcon,
    ListChecks,
    MoreHorizontal,
    PanelRightClose,
    PanelRightOpen,
    Pencil,
    RotateCcw,
    Settings2,
    X,
} from 'lucide-react'
import { ErrorGuidanceCard } from '@/components/diagnostics/ErrorGuidanceCard'
import { OverflowItem, OverflowRow } from '@/components/workbench/OverflowRow'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { isNovelAiCorrelationEvent, resolveGuidanceForProductionError } from '@/domain/diagnostics/error-guidance'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { folderPairStateFromSet, makePairKey, pairStateFromSet } from '@/domain/production/operations'
import type { ProductionJobRecord, ProductionPairChipState, ProductionSceneEntry } from '@/domain/production/types'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import { DEFAULT_LIBRARY_FOLDER_NAME, type PromptPresetRecord, type WorkbenchCharacterRecord } from '@/domain/workbench/types'
import { useProductionRuntime } from '@/hooks/useProductionRuntime'
import { useProductionSelection } from '@/hooks/useProductionSelection'
import { toast } from '@/lib/toast'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { useShortcutStore } from '@/stores/shortcut-store'
import { PairOverrideDialog } from './PairOverrideDialog'
import { ProductionFormula } from './ProductionFormula'

const SAME_CHIP_KEY = 'same'
const FOLDER_PREFIX = 'folder:'
const FACE_HOVER_DELAY_MS = 200
const CHIP_LONG_PRESS_MS = 500
const CHIP_LONG_PRESS_MOVE_LIMIT_PX = 10
const RECENT_SHOTS_LIMIT = 8

export type CenterStageView = 'matrix' | 'wiki' | 'scenes' | 'images'

export interface ProductionMatrixStageProps {
    readonly scenes: readonly ProductionSceneEntry[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly presets: readonly PromptPresetRecord[]
    readonly foldersOpen: boolean
    readonly onViewChange: (view: CenterStageView) => void
    readonly onToggleFolders: () => void
    /** Narrow screens only: brings the Scene list back to the front. */
    readonly onOpenSceneList: () => void
    readonly onOpenRules: () => void
    readonly onEditScene: (sceneId: string) => void
    readonly onEditCharacter: (characterId: string) => void
    readonly onOpenShot: (imageId: string) => void
}

/** Center of the Images screen in 'multi' mode: which characters go into the picked Scenes, and how the run is going. */
export function ProductionMatrixStage(props: ProductionMatrixStageProps) {
    const { scenes, foldersOpen } = props
    const stageRef = useRef<HTMLElement | null>(null)
    const { scheduler, snapshot } = useProductionRuntime()
    const { plan, stats, view } = snapshot
    const { pickedSceneIds } = useProductionSelection(scenes)
    const foldersKey = useShortcutStore(state => (state.enabled ? formatKeyChordDisplay(state.bindings['zone.left']) : ''))
    const foldersLabel = foldersOpen ? '폴더 패널 접기' : '폴더 패널 펼치기'
    const percent = stats.total > 0 ? Math.min(100, (stats.done / stats.total) * 100) : 0

    // A finished run that was cleared leaves nothing to follow.
    useEffect(() => {
        if (plan.jobs.length === 0 && scheduler.getSnapshot().view === 'run') scheduler.setView('plan')
    }, [])

    useWorkbenchAction({
        actionId: 'zone.main',
        blockId: '*',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => focusMatrixStage(stageRef.current),
    })

    useWorkbenchAction({
        actionId: 'production.toggleView',
        blockId: 'production',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            // The control in use leaves with its view, so focus moves to the one that takes its place.
            const inside = stageRef.current?.contains(document.activeElement)
            scheduler.setView(view === 'plan' ? 'run' : 'plan')
            if (inside) requestAnimationFrame(() => focusMatrixStage(stageRef.current))
            return true
        },
    })

    return (
        <section
            ref={stageRef}
            tabIndex={-1}
            data-block="matrix"
            data-view={view}
            className="nb-matrix-stage"
            aria-label="캐릭터 매트릭스"
        >
            <header className="nb-matrix-head">
                <OverflowRow label="캐릭터 매트릭스" align="start">
                    <OverflowItem key="scenes" keep={10} className="nb-matrix-mobile-only">
                        <button type="button" className="nb-act" onClick={props.onOpenSceneList}>
                            <ListChecks className="h-4 w-4" aria-hidden="true" />
                            <span>씬 {pickedSceneIds.size > 0 ? pickedSceneIds.size.toLocaleString('ko-KR') : '고르기'}</span>
                        </button>
                    </OverflowItem>
                    <OverflowItem key="center" keep={8} menuLabel="가운데 보기">
                        <SwitchControl<CenterStageView>
                            ariaLabel="가운데 보기"
                            value="matrix"
                            onChange={props.onViewChange}
                            options={[
                                { value: 'matrix', label: '캐릭터 매트릭스' },
                                { value: 'wiki', label: '위키' },
                                { value: 'scenes', label: '씬' },
                                { value: 'images', label: '이미지' },
                            ]}
                        />
                    </OverflowItem>
                    <OverflowItem key="view" keep={9} menuLabel="매트릭스 보기">
                        <SwitchControl<'plan' | 'run'>
                            ariaLabel="매트릭스 보기"
                            value={view}
                            onChange={next => scheduler.setView(next)}
                            actionId="production.toggleView"
                            zoneOnly="production"
                            options={[
                                { value: 'plan', label: '캐릭터 연결' },
                                { value: 'run', label: stats.errors > 0 ? `진행 상황 · 오류 ${stats.errors}` : '진행 상황' },
                            ]}
                        />
                    </OverflowItem>
                </OverflowRow>
                <p className="nb-prod-formula"><ProductionFormula snapshot={snapshot} view={view} /></p>
                <button
                    type="button"
                    className="nb-act nb-desktop-folder-toggle"
                    data-icon-only="true"
                    data-testid="folders-rail-toggle"
                    aria-expanded={foldersOpen}
                    aria-label={foldersLabel}
                    title={foldersKey ? `${foldersLabel} (${foldersKey})` : foldersLabel}
                    onClick={props.onToggleFolders}
                >
                    {foldersOpen
                        ? <PanelRightClose className="h-5 w-5" aria-hidden="true" />
                        : <PanelRightOpen className="h-5 w-5" aria-hidden="true" />}
                </button>
            </header>
            {/* The plan and its cost stay readable where the bar has no room for them. */}
            <p className="nb-prod-formula nb-prod-formula-line"><ProductionFormula snapshot={snapshot} view={view} /></p>
            {(snapshot.running || view === 'run') && stats.total > 0 && (
                <div
                    className="nb-prod-bar"
                    role="progressbar"
                    aria-label="생산 진행률"
                    aria-valuemin={0}
                    aria-valuemax={stats.total}
                    aria-valuenow={stats.done}
                >
                    <i style={{ width: `${percent.toFixed(1)}%` }} />
                </div>
            )}

            {view === 'plan' ? <CharacterMatrix {...props} /> : <RunBoard {...props} />}
        </section>
    )
}

/** Puts focus on the control the arrow keys start from. */
export function focusMatrixStage(root: ParentNode | null): boolean {
    const target = root?.querySelector<HTMLElement>('[data-chip-main][tabindex="0"], .nb-prod-heat')
        ?? root?.querySelector<HTMLElement>('.nb-matrix-body')
    target?.focus()
    return Boolean(target)
}

// ---- Characters that go into the picked Scenes ----

function CharacterMatrix({ scenes, characters, presets, onEditScene, onEditCharacter }: ProductionMatrixStageProps) {
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const faceTimerRef = useRef<number | null>(null)
    const { scheduler, snapshot } = useProductionRuntime()
    const { plan, jobsByPairKey } = snapshot
    const { ui, patch, pickedSceneIds, targetSceneIds, toggleAllScenes } = useProductionSelection(scenes)
    const collapsed = ui.collapsedCharFolders
    const [cursorKey, setCursorKey] = useState(SAME_CHIP_KEY)
    const [overrideKey, setOverrideKey] = useState<string | null>(null)
    const [touchKey, setTouchKey] = useState<string | null>(null)
    const [face, setFace] = useState<{ readonly characterId: string; readonly left: number; readonly top: number } | null>(null)

    const characterById = useMemo(() => new Map(characters.map(character => [character.id, character])), [characters])
    const sceneNameById = useMemo(() => new Map(scenes.map(scene => [scene.id, scene.name])), [scenes])
    const nameOf = (chipKey: string) => (chipKey === SAME_CHIP_KEY ? '씬 그대로' : characterById.get(chipKey)?.name ?? '캐릭터')

    const folders = useMemo(() => {
        const groups = new Map<string, WorkbenchCharacterRecord[]>()
        for (const character of characters) {
            const folder = character.folder?.trim() || DEFAULT_LIBRARY_FOLDER_NAME
            const list = groups.get(folder)
            if (list) list.push(character)
            else groups.set(folder, [character])
        }
        return [...groups]
    }, [characters])

    const presetCountById = useMemo(() => {
        const presetIds = new Set(presets.map(preset => preset.id))
        return new Map(characters.map(character => [
            character.id,
            character.flow.filter(entry => entry.kind === 'preset' && presetIds.has(entry.presetId)).length,
        ]))
    }, [characters, presets])

    const unfinishedPairKeys = useMemo(
        () => new Set(plan.jobs.filter(job => job.state !== 'done').map(job => job.pairKey)),
        [plan.jobs],
    )
    const stateOf = (characterId: string | null) => pairStateFromSet(unfinishedPairKeys, targetSceneIds, characterId)
    const linkedCount = characters.filter(character => stateOf(character.id)).length

    const hasOwnValues = (characterId: string | null) => targetSceneIds.some((sceneId) => {
        const job = jobsByPairKey.get(makePairKey(sceneId, characterId))
        return Boolean(job && job.state !== 'done'
            && (job.extraPrompt.trim() || job.folderOverride !== null || job.count !== plan.rules.defaultCount))
    })

    // A collapsed folder takes its chips away; the Tab stop then falls back to the first control.
    const cursorShown = cursorKey === SAME_CHIP_KEY || folders.some(([folder, list]) => (
        cursorKey === FOLDER_PREFIX + folder || (!collapsed.includes(folder) && list.some(character => character.id === cursorKey))
    ))
    const tabStopKey = cursorShown ? cursorKey : SAME_CHIP_KEY

    // ---- Large cover shown next to the chip under the pointer or the keyboard cursor ----

    const hideFace = useCallback(() => {
        if (faceTimerRef.current !== null) window.clearTimeout(faceTimerRef.current)
        faceTimerRef.current = null
        setFace(null)
    }, [])
    useEffect(() => hideFace, [hideFace])

    const showFace = useCallback((characterId: string, anchor: HTMLElement, delayMs: number) => {
        hideFace()
        if (!characterById.get(characterId)?.cover) return
        faceTimerRef.current = window.setTimeout(() => {
            const rect = anchor.getBoundingClientRect()
            const cardW = 176
            const cardH = 266
            const margin = 10
            setFace({
                characterId,
                left: rect.left - cardW - margin >= 8
                    ? rect.left - cardW - margin
                    : Math.min(window.innerWidth - cardW - 8, rect.right + margin),
                top: Math.max(8, Math.min(window.innerHeight - cardH - 8, rect.top - 12)),
            })
        }, delayMs)
    }, [characterById, hideFace])

    // ---- Chip actions ----

    const needScene = useCallback(() => {
        if (targetSceneIds.length > 0) return false
        toast({ title: '먼저 왼쪽에서 씬을 골라 주세요' })
        return true
    }, [targetSceneIds])

    const toggleChip = useCallback((chipKey: string) => {
        setCursorKey(chipKey)
        if (needScene()) return
        if (chipKey.startsWith(FOLDER_PREFIX)) {
            const list = folders.find(([folder]) => FOLDER_PREFIX + folder === chipKey)?.[1] ?? []
            scheduler.toggleFolderPairs(targetSceneIds, list.map(character => character.id))
        } else {
            scheduler.togglePairs(targetSceneIds, chipKey === SAME_CHIP_KEY ? null : chipKey)
        }
    }, [needScene, folders, scheduler, targetSceneIds])

    const editChip = useCallback((chipKey: string) => {
        if (chipKey.startsWith(FOLDER_PREFIX)) return
        hideFace()
        if (chipKey !== SAME_CHIP_KEY) onEditCharacter(chipKey)
        else if (!needScene()) onEditScene(targetSceneIds[0])
    }, [hideFace, needScene, targetSceneIds, onEditScene, onEditCharacter])

    const openOverride = useCallback((chipKey: string) => {
        if (chipKey.startsWith(FOLDER_PREFIX)) {
            toast({ title: '폴더 줄에는 따로 적을 수 없어요 · 캐릭터를 고른 뒤 F2를 눌러 주세요' })
            return
        }
        if (needScene()) return
        hideFace()
        setCursorKey(chipKey)
        setOverrideKey(chipKey)
    }, [needScene, hideFace])

    const openTouchMenu = useCallback((chipKey: string) => {
        hideFace()
        setCursorKey(chipKey)
        setTouchKey(chipKey)
    }, [hideFace])

    useWorkbenchAction({
        actionId: 'production.editPair',
        blockId: 'production',
        page: 'images',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            openOverride(tabStopKey)
            return true
        },
    })

    const closeOverride = useCallback(() => {
        setOverrideKey(null)
        requestAnimationFrame(() => focusMatrixStage(bodyRef.current))
    }, [])

    useEffect(() => {
        if (overrideKey === null) return
        return mobileBackStack.push({ id: 'production-pair-override', kind: 'modal', onClose: closeOverride })
    }, [overrideKey, closeOverride])

    useEffect(() => {
        if (touchKey === null) return
        return mobileBackStack.push({ id: 'production-chip-touch-sheet', kind: 'menu', onClose: () => setTouchKey(null) })
    }, [touchKey])

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || workbenchFocusRegistry.hasOpenOverlay()) return
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault()
            toggleAllScenes()
            return
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return
        const current = (event.target as Element).closest<HTMLElement>('[data-chip-main]')
        if (!current) return
        if (event.key === 'Enter' && !tabStopKey.startsWith(FOLDER_PREFIX)) {
            event.preventDefault()
            editChip(tabStopKey)
            return
        }
        const next = findNextChip(event.currentTarget, current, event.key)
        if (next === undefined) return
        event.preventDefault()
        next?.focus()
        next?.closest('[data-chip]')?.scrollIntoView({ block: 'nearest' })
    }

    const handleChipFocus = useCallback((chipKey: string, event: FocusEvent<HTMLElement>) => {
        setCursorKey(chipKey)
        if (event.currentTarget.matches(':focus-visible')) showFace(chipKey, event.currentTarget, 0)
    }, [showFace])

    const renderChip = (chipKey: string, name: string, cover: string) => {
        const characterId = chipKey === SAME_CHIP_KEY ? null : chipKey
        return (
            <MemoCharacterChip
                key={chipKey}
                chipKey={chipKey}
                name={name}
                cover={cover}
                hasPresets={(presetCountById.get(chipKey) ?? 0) > 0}
                state={stateOf(characterId)}
                hasOwnValues={hasOwnValues(characterId)}
                cursor={tabStopKey === chipKey}
                onToggle={toggleChip}
                onEdit={editChip}
                onOpenOverride={openOverride}
                onOpenTouchMenu={openTouchMenu}
                onFocusChip={handleChipFocus}
                onHover={showFace}
                onLeave={hideFace}
            />
        )
    }

    const faceCharacter = face ? characterById.get(face.characterId) : undefined
    const describe = (character: WorkbenchCharacterRecord | undefined, id: string) => {
        const count = presetCountById.get(id) ?? 0
        return `${character?.folder || DEFAULT_LIBRARY_FOLDER_NAME}${count > 0 ? ` · 프리셋 ${count}개` : ''}`
    }

    return (
        <>
            <div
                ref={bodyRef}
                tabIndex={-1}
                className="nb-matrix-body"
                onKeyDown={handleKeyDown}
                onScroll={hideFace}
            >
                <p className="nb-matrix-target" role="status">
                    {pickedSceneIds.size > 0
                        ? <>고른 씬 <b>{pickedSceneIds.size.toLocaleString('ko-KR')}개</b>에 넣을 캐릭터</>
                        : targetSceneIds.length > 0
                            ? <><b>{sceneNameById.get(targetSceneIds[0])}</b>에 넣을 캐릭터</>
                            : '씬을 먼저 골라 주세요'}
                    {linkedCount > 0 && ` · ${linkedCount.toLocaleString('ko-KR')}명 연결`}
                </p>

                <div className="nb-matrix-same">{renderChip(SAME_CHIP_KEY, '씬 그대로', '')}</div>

                {folders.map(([folder, list]) => {
                    const folderKey = FOLDER_PREFIX + folder
                    const state = folderPairStateFromSet(unfinishedPairKeys, targetSceneIds, list.map(character => character.id))
                    const closed = collapsed.includes(folder)
                    const Chevron = closed ? ChevronRight : ChevronDown
                    return (
                        <section key={folder}>
                            <div className="nb-stratum-head nb-matrix-folder" data-chip={folderKey} data-state={state || undefined}>
                                <button
                                    type="button"
                                    className="nb-matrix-twist"
                                    aria-expanded={!closed}
                                    aria-label={closed ? `${folder} 펼치기` : `${folder} 접기`}
                                    onClick={() => patch({
                                        collapsedCharFolders: closed ? collapsed.filter(item => item !== folder) : [...collapsed, folder],
                                    })}
                                >
                                    <Chevron className="h-4 w-4" aria-hidden="true" />
                                </button>
                                <button
                                    type="button"
                                    data-chip-main=""
                                    className="nb-matrix-folder-main"
                                    tabIndex={tabStopKey === folderKey ? 0 : -1}
                                    aria-pressed={state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false'}
                                    title={`${folder} 전체 켜기 · 끄기`}
                                    onFocus={() => setCursorKey(folderKey)}
                                    onClick={() => toggleChip(folderKey)}
                                >
                                    <i className="nb-prod-dot" aria-hidden="true" />
                                    <b className="truncate">{folder}</b>
                                </button>
                                <span className="nb-stratum-meta shrink-0">
                                    선택 {list.filter(character => stateOf(character.id)).length} / 전체 {list.length}명
                                </span>
                            </div>
                            {!closed && (
                                <div className="nb-matrix-chips">
                                    {list.map(character => renderChip(character.id, character.name, character.cover))}
                                </div>
                            )}
                        </section>
                    )
                })}

                {characters.length === 0 && (
                    <p className="nb-matrix-target">아직 캐릭터가 없어요. 캐릭터 화면에서 추가하면 여기서 고를 수 있어요.</p>
                )}
            </div>

            <footer className="nb-prod-foot">
                <span className="nb-prod-key"><i className="nb-prod-chip-mini" data-state="all" />고른 씬 전부에</span>
                <span className="nb-prod-key"><i className="nb-prod-chip-mini" data-state="some" />일부에만</span>
                <span className="nb-prod-key"><ListIcon className="nb-prod-preset h-4 w-4" aria-hidden="true" />프리셋이 붙음</span>
                <span className="nb-prod-key"><i className="nb-prod-own" />이 조합에만 다른 값</span>
            </footer>

            {face && faceCharacter && (
                <div className="nb-prod-face-card" style={{ left: `${face.left}px`, top: `${face.top}px` }} aria-hidden="true">
                    <img src={faceCharacter.cover} alt="" />
                    <b className="truncate">{faceCharacter.name}</b>
                    <span>{describe(faceCharacter, face.characterId)}</span>
                </div>
            )}

            {touchKey !== null && (
                <ChipTouchSheet
                    name={nameOf(touchKey)}
                    cover={characterById.get(touchKey)?.cover}
                    description={touchKey === SAME_CHIP_KEY ? '고른 씬의 기본 구성을 그대로 생성해요.' : describe(characterById.get(touchKey), touchKey)}
                    isSame={touchKey === SAME_CHIP_KEY}
                    linked={stateOf(touchKey === SAME_CHIP_KEY ? null : touchKey) === 'all'}
                    onOverride={() => openOverride(touchKey)}
                    onEdit={() => editChip(touchKey)}
                    onToggle={() => toggleChip(touchKey)}
                    onClose={() => setTouchKey(null)}
                />
            )}

            {overrideKey !== null && (
                <ChipOverride
                    characterId={overrideKey === SAME_CHIP_KEY ? null : overrideKey}
                    title={`${targetSceneIds.length > 1 ? `고른 씬 ${targetSceneIds.length}개` : sceneNameById.get(targetSceneIds[0]) ?? ''} × ${nameOf(overrideKey)}`}
                    targetSceneIds={targetSceneIds}
                    onClose={closeOverride}
                />
            )}
        </>
    )
}

/** The chip an arrow key leads to; null keeps the cursor in place, undefined means the key is not an arrow. */
function findNextChip(root: HTMLElement, current: HTMLElement, key: string): HTMLElement | null | undefined {
    const chips = [...root.querySelectorAll<HTMLElement>('[data-chip-main]')]
    const index = chips.indexOf(current)
    if (key === 'ArrowRight') return chips[index + 1] ?? null
    if (key === 'ArrowLeft') return chips[index - 1] ?? null
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return undefined
    const from = current.getBoundingClientRect()
    const down = key === 'ArrowDown'
    let best: { readonly chip: HTMLElement; readonly rowGap: number; readonly shift: number } | null = null
    for (const chip of down ? chips.slice(index + 1) : chips.slice(0, index).reverse()) {
        const rect = chip.getBoundingClientRect()
        const rowGap = down ? rect.top - from.bottom : from.top - rect.bottom
        if (rowGap < 0) continue
        if (best && rowGap > best.rowGap + 1) break
        const shift = Math.abs(rect.left - from.left)
        if (!best || shift < best.shift) best = { chip, rowGap, shift }
    }
    return best?.chip ?? null
}

interface CharacterChipProps {
    readonly chipKey: string
    readonly name: string
    readonly cover: string
    readonly hasPresets: boolean
    readonly state: ProductionPairChipState
    readonly hasOwnValues: boolean
    readonly cursor: boolean
    readonly onToggle: (chipKey: string) => void
    readonly onEdit: (chipKey: string) => void
    readonly onOpenOverride: (chipKey: string) => void
    readonly onOpenTouchMenu: (chipKey: string) => void
    readonly onFocusChip: (chipKey: string, event: FocusEvent<HTMLElement>) => void
    readonly onHover: (chipKey: string, anchor: HTMLElement, delayMs: number) => void
    readonly onLeave: () => void
}

const MemoCharacterChip = memo(function MemoCharacterChip({
    chipKey,
    name,
    cover,
    hasPresets,
    state,
    hasOwnValues,
    cursor,
    onToggle,
    onEdit,
    onOpenOverride,
    onOpenTouchMenu,
    onFocusChip,
    onHover,
    onLeave,
}: CharacterChipProps) {
    const pressRef = useRef<{ timer: number | null; x: number; y: number }>({ timer: null, x: 0, y: 0 })
    const suppressClickUntilRef = useRef(0)
    const isSame = chipKey === SAME_CHIP_KEY
    const tabIndex = cursor ? 0 : -1

    const cancelLongPress = useCallback(() => {
        if (pressRef.current.timer !== null) window.clearTimeout(pressRef.current.timer)
        pressRef.current.timer = null
    }, [])
    useEffect(() => cancelLongPress, [cancelLongPress])

    const handleTouchStart = (event: TouchEvent) => {
        cancelLongPress()
        if (event.touches.length !== 1) return
        const { clientX: x, clientY: y } = event.touches[0]
        const timer = window.setTimeout(() => {
            pressRef.current.timer = null
            suppressClickUntilRef.current = Date.now() + 450
            onOpenTouchMenu(chipKey)
        }, CHIP_LONG_PRESS_MS)
        pressRef.current = { timer, x, y }
    }

    return (
        <div
            className="nb-matrix-chip"
            data-chip={chipKey}
            data-state={state || undefined}
            data-cursor={cursor ? 'true' : undefined}
            onDoubleClick={() => onEdit(chipKey)}
            onTouchStart={handleTouchStart}
            onTouchMove={(event) => {
                const touch = event.touches[0]
                if (Math.hypot(touch.clientX - pressRef.current.x, touch.clientY - pressRef.current.y) > CHIP_LONG_PRESS_MOVE_LIMIT_PX) cancelLongPress()
            }}
            onTouchEnd={cancelLongPress}
            onTouchCancel={cancelLongPress}
            onContextMenu={(event) => {
                event.preventDefault()
                if (Date.now() >= suppressClickUntilRef.current) onOpenTouchMenu(chipKey)
            }}
            onMouseEnter={event => onHover(chipKey, event.currentTarget, FACE_HOVER_DELAY_MS)}
            onMouseLeave={onLeave}
        >
            <button
                type="button"
                data-chip-main=""
                className="nb-matrix-chip-main"
                tabIndex={tabIndex}
                aria-pressed={state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false'}
                title={name}
                onFocus={event => onFocusChip(chipKey, event)}
                onBlur={onLeave}
                onClick={() => {
                    if (Date.now() >= suppressClickUntilRef.current) onToggle(chipKey)
                }}
            >
                {!isSame && (cover
                    ? <img className="nb-prod-face" src={cover} alt="" loading="lazy" />
                    : <i className="nb-prod-face nb-prod-face-none" aria-hidden="true">{Array.from(name)[0] ?? '?'}</i>)}
                <b>{name}</b>
                {hasPresets && (
                    <span className="nb-prod-preset" title="프리셋이 붙은 캐릭터">
                        <ListIcon className="h-4 w-4" aria-hidden="true" />
                    </span>
                )}
                {hasOwnValues && <i className="nb-prod-own" role="img" aria-label="이 조합에만 다른 값" />}
            </button>
            <span className="nb-matrix-chip-tools" onDoubleClick={event => event.stopPropagation()}>
                <button
                    type="button"
                    tabIndex={tabIndex}
                    aria-label={`${name} 이 조합에만 쓰는 값`}
                    title="이 조합에만 쓰는 값 (F2)"
                    onClick={() => onOpenOverride(chipKey)}
                >
                    <Settings2 className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    tabIndex={tabIndex}
                    aria-label={`${name} 편집`}
                    title="편집 (Enter)"
                    onClick={() => onEdit(chipKey)}
                >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                </button>
            </span>
            <button
                type="button"
                tabIndex={-1}
                className="nb-prod-touch-more"
                aria-label={`${name} 미리보기 및 조합 옵션`}
                onTouchStart={event => event.stopPropagation()}
                onClick={() => onOpenTouchMenu(chipKey)}
            >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
        </div>
    )
})

function ChipOverride({ characterId, title, targetSceneIds, onClose }: {
    readonly characterId: string | null
    readonly title: string
    readonly targetSceneIds: readonly string[]
    readonly onClose: () => void
}) {
    const { scheduler, snapshot } = useProductionRuntime()
    const job = targetSceneIds
        .map(sceneId => snapshot.jobsByPairKey.get(makePairKey(sceneId, characterId)))
        .find((item): item is ProductionJobRecord => item !== undefined && item.state !== 'done')
    return (
        <PairOverrideDialog
            open
            title={title}
            hasExistingJob={Boolean(job)}
            initialCount={job?.count ?? snapshot.plan.rules.defaultCount}
            initialExtraPrompt={job?.extraPrompt ?? ''}
            initialFolderOverride={job?.folderOverride ?? ''}
            onSave={value => scheduler.setPairs(targetSceneIds, characterId, value)}
            onClose={onClose}
        />
    )
}

function ChipTouchSheet({ name, cover, description, isSame, linked, onOverride, onEdit, onToggle, onClose }: {
    readonly name: string
    readonly cover: string | undefined
    readonly description: string
    readonly isSame: boolean
    readonly linked: boolean
    readonly onOverride: () => void
    readonly onEdit: () => void
    readonly onToggle: () => void
    readonly onClose: () => void
}) {
    const actions = [
        { icon: Settings2, label: '이 조합에만 쓰는 값', run: onOverride },
        { icon: Pencil, label: isSame ? '씬 편집' : '캐릭터 편집', run: onEdit },
        { icon: Check, label: linked ? '선택한 씬에서 빼기' : '선택한 씬에 연결하기', run: onToggle },
    ]
    return (
        <div
            className="nb-prod-chip-sheet-backdrop"
            data-testid="production-chip-touch-sheet"
            onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label={`${name} 옵션`}
                className="nb-prod-chip-sheet"
                onKeyDown={(event) => {
                    if (event.key !== 'Escape') return
                    event.stopPropagation()
                    onClose()
                }}
            >
                <div className="nb-prod-chip-sheet-head">
                    {!isSame && (cover
                        ? <img src={cover} alt="" className="nb-prod-chip-sheet-cover" />
                        : (
                            <div className="nb-prod-chip-sheet-cover nb-prod-chip-sheet-cover-empty" aria-hidden="true">
                                {Array.from(name)[0] ?? '?'}
                            </div>
                        ))}
                    <div className="min-w-0 flex-1 space-y-1">
                        <b className="block truncate text-sm font-bold text-foreground">{name}</b>
                        <p className="text-xs text-muted-foreground">{description}</p>
                    </div>
                    <button type="button" autoFocus className="nb-prod-chip-sheet-close" aria-label="옵션 닫기" onClick={onClose}>
                        <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                </div>
                <div className="nb-prod-chip-sheet-actions">
                    {actions.map(({ icon: Icon, label, run }) => (
                        <button
                            key={label}
                            type="button"
                            className="nb-act nb-prod-chip-sheet-btn"
                            onClick={() => {
                                onClose()
                                run()
                            }}
                        >
                            <Icon className="h-4 w-4" aria-hidden="true" />
                            <span>{label}</span>
                        </button>
                    ))}
                </div>
            </div>
        </div>
    )
}

// ---- How the run is going ----

function RunBoard({ scenes, characters, onOpenRules, onEditScene, onOpenShot }: ProductionMatrixStageProps) {
    const { scheduler, snapshot } = useProductionRuntime()
    const { plan, stats, jobsByPairKey, running } = snapshot
    const diagnosticEvents = useDiagnosticsStore(state => state.events)
    const heatRef = useRef<HTMLDivElement | null>(null)
    const [cursorCell, setCursorCell] = useState('')
    const [hoveredCell, setHoveredCell] = useState('')

    const sceneNameById = useMemo(() => new Map(scenes.map(scene => [scene.id, scene.name])), [scenes])
    const characterNameById = useMemo(() => new Map(characters.map(character => [character.id, character.name])), [characters])
    const sceneName = (sceneId: string) => sceneNameById.get(sceneId) ?? '삭제된 씬'
    const pairLabel = (sceneId: string, characterId: string | null) => (
        `${sceneName(sceneId)} × ${characterId ? characterNameById.get(characterId) ?? '삭제된 캐릭터' : '씬 그대로'}`
    )

    const { rows, columns } = useMemo(() => {
        const sceneIds = new Set(plan.jobs.map(job => job.sceneId))
        const characterIds = new Set(plan.jobs.map(job => job.characterId))
        const inOrder = <T extends string | null>(present: ReadonlySet<T>, order: readonly T[]) => (
            [...new Set([...order.filter(id => present.has(id)), ...present])]
        )
        return {
            rows: inOrder(sceneIds, scenes.map(scene => scene.id)),
            columns: inOrder(characterIds, [null, ...characters.map(character => character.id)]),
        }
    }, [plan.jobs, scenes, characters])

    const failedJobs = plan.jobs.filter(job => job.state === 'error')
    const recentShots = plan.recentShots.slice(0, RECENT_SHOTS_LIMIT)
    const retry = (jobId: string) => {
        if (scheduler.retryJob(jobId)) void scheduler.start({ requireExplicitConfirmIfPaid: !running })
    }
    const retryAll = () => {
        if (scheduler.retryAllErrors() > 0) void scheduler.start({ requireExplicitConfirmIfPaid: !running })
    }

    useWorkbenchAction({
        actionId: 'production.retryAllErrors',
        blockId: 'production',
        page: 'images',
        when: () => stats.errors > 0 && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            retryAll()
            return true
        },
    })

    const handleHeatKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return
        const [sceneId, characterId] = cursorCell.split('|')
        const row = Math.max(0, rows.indexOf(sceneId))
        const column = Math.max(0, columns.indexOf(characterId || null))
        if (event.key === 'Enter') {
            event.preventDefault()
            onEditScene(rows[row])
            return
        }
        const move = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[event.key]
        if (!move) return
        event.preventDefault()
        const nextRow = Math.max(0, Math.min(rows.length - 1, row + move[0]))
        const nextColumn = Math.max(0, Math.min(columns.length - 1, column + move[1]))
        const key = `${rows[nextRow]}|${columns[nextColumn] ?? ''}`
        setCursorCell(key)
        setHoveredCell('')
        heatRef.current?.querySelector(`[data-cell="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }

    const handleErrorsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const item = event.target as HTMLElement
        const jobId = item.dataset.errorJob
        if (!jobId || event.ctrlKey || event.metaKey || event.altKey) return
        const job = failedJobs.find(candidate => candidate.id === jobId)
        const sibling = { ArrowDown: item.nextElementSibling, ArrowUp: item.previousElementSibling }[event.key]
        if (sibling !== undefined) (sibling as HTMLElement | null)?.focus()
        else if (event.key === 'Enter' && job) onEditScene(job.sceneId)
        else if (event.key.toLowerCase() === 'r' && !event.shiftKey) retry(jobId)
        else return
        event.preventDefault()
    }

    const statusKey = hoveredCell || cursorCell
    const statusOf = (key: string) => {
        const [sceneId, characterId] = key.split('|')
        const job = jobsByPairKey.get(makePairKey(sceneId, characterId || null))
        const text = !job
            ? '작업 없음'
            : job.state === 'run'
                ? `${(job.done + 1).toLocaleString('ko-KR')}장째 만드는 중`
                : job.state === 'error'
                    ? `오류 · ${job.error || '오류'}`
                    : job.state === 'done'
                        ? '완료'
                        : job.done > 0 ? '이어서 만들 차례' : '대기'
        return (
            <>
                <b>{pairLabel(sceneId, characterId || null)}</b>
                {job && ` · ${job.done.toLocaleString('ko-KR')} / ${job.count.toLocaleString('ko-KR')}장`} · {text}
            </>
        )
    }

    return (
        <div className="nb-matrix-body nb-prod-run" tabIndex={-1}>
            <section className="nb-prod-progress">
                <div className="nb-stratum-head">
                    <b className="nb-stratum-title">씬 × 캐릭터</b>
                    <span className="nb-stratum-meta">칸 하나가 조합 하나</span>
                </div>
                {rows.length > 0 ? (
                    <>
                        <div
                            ref={heatRef}
                            role="grid"
                            tabIndex={0}
                            aria-label="조합별 진행"
                            aria-activedescendant={cursorCell ? `heat-${cursorCell}` : undefined}
                            className="nb-prod-heat"
                            style={{ gridTemplateColumns: `minmax(120px, 200px) repeat(${columns.length}, minmax(24px, 44px))` }}
                            onKeyDown={handleHeatKeyDown}
                            onFocus={() => { if (!cursorCell) setCursorCell(`${rows[0]}|${columns[0] ?? ''}`) }}
                            onMouseLeave={() => setHoveredCell('')}
                        >
                            {rows.map(sceneId => (
                                <div key={sceneId} role="row" className="contents">
                                    <span role="rowheader" className="nb-prod-heat-name" title={sceneName(sceneId)}>{sceneName(sceneId)}</span>
                                    {columns.map((characterId) => {
                                        const key = `${sceneId}|${characterId ?? ''}`
                                        const job = jobsByPairKey.get(makePairKey(sceneId, characterId))
                                        return (
                                            <MemoHeatCell
                                                key={key}
                                                cellKey={key}
                                                title={pairLabel(sceneId, characterId)}
                                                state={job?.state ?? 'none'}
                                                progress={job && job.count > 0 ? Math.min(1, job.done / job.count) : 0}
                                                cursor={cursorCell === key}
                                                onSelect={setCursorCell}
                                                onHover={setHoveredCell}
                                            />
                                        )
                                    })}
                                </div>
                            ))}
                        </div>
                        <p className="nb-prod-status" role="status">
                            {statusKey ? statusOf(statusKey) : '칸에 올리거나 클릭하면 어느 조합이고 몇 장째인지 보여요'}
                        </p>
                        <p className="nb-prod-legend-keys">
                            <span className="nb-prod-key"><i className="nb-prod-cell" data-st="done" />완료</span>
                            <span className="nb-prod-key"><i className="nb-prod-cell" data-st="run" style={{ ['--p' as string]: '0.5' }} />생성 중</span>
                            <span className="nb-prod-key"><i className="nb-prod-cell" data-st="wait" />대기</span>
                            <span className="nb-prod-key"><i className="nb-prod-cell" data-st="error" />오류</span>
                            <span>칸의 채움이 만든 장수예요</span>
                        </p>
                    </>
                ) : (
                    <p className="nb-matrix-target">대기열에 작업이 없어요 · &lsquo;캐릭터 연결&rsquo;에서 씬에 넣을 캐릭터를 골라 주세요</p>
                )}

                <div className="nb-stratum-head">
                    <b className="nb-stratum-title">방금 만든 이미지</b>
                </div>
                <div className="nb-prod-shots">
                    {recentShots.map(shot => (
                        <button
                            key={shot.imageId}
                            type="button"
                            title={`${shot.label} · 대기열 결과에서 보기`}
                            aria-label={`${shot.label} 결과 보기`}
                            onClick={() => onOpenShot(shot.imageId)}
                        >
                            {shot.thumbUrl ? <img src={shot.thumbUrl} alt="" loading="lazy" /> : <span>결과</span>}
                        </button>
                    ))}
                    {recentShots.length === 0 && <p className="nb-matrix-target">이번 실행에서 만든 이미지가 여기에 보여요</p>}
                </div>
            </section>

            <section className="nb-prod-errors">
                <div className="nb-stratum-head nb-prod-errors-head">
                    <b className="nb-stratum-title">오류{failedJobs.length > 0 && <em className="nb-prod-bad"> {failedJobs.length}건</em>}</b>
                    {failedJobs.length > 0 && (
                        <button type="button" className="nb-act" onClick={retryAll}>
                            <RotateCcw className="h-4 w-4" aria-hidden="true" />
                            <span>모두 다시 시도</span>
                            <ShortcutBadge actionId="production.retryAllErrors" zoneOnly="production" />
                        </button>
                    )}
                </div>
                {failedJobs.length === 0 && <p className="nb-matrix-target">오류가 없어요</p>}
                <div className="nb-prod-err-list" onKeyDown={handleErrorsKeyDown}>
                    {failedJobs.map((job, index) => {
                        const guidance = resolveGuidanceForProductionError(job.errorKind, job.diagnosticCode)
                        const event = diagnosticEvents.find(candidate => candidate.eventId === job.diagnosticEventId) ?? null
                        const correlationId = job.correlationId ?? event?.correlationId ?? null
                        return (
                            <div
                                key={job.id}
                                role="group"
                                aria-label={`${pairLabel(job.sceneId, job.characterId)} 오류`}
                                data-error-job={job.id}
                                tabIndex={index === 0 ? 0 : -1}
                                className="nb-prod-err"
                            >
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="nb-prod-err-text">
                                        <b title={pairLabel(job.sceneId, job.characterId)}>{pairLabel(job.sceneId, job.characterId)}</b>
                                        <span className="nb-prod-err-why">{job.done}/{job.count}장</span>
                                    </span>
                                    <button
                                        type="button"
                                        className="nb-act"
                                        data-icon-only="true"
                                        aria-label="이 씬 편집"
                                        title="이 씬 편집 (Enter)"
                                        onClick={() => onEditScene(job.sceneId)}
                                    >
                                        <Pencil className="h-4 w-4" aria-hidden="true" />
                                    </button>
                                    <button
                                        type="button"
                                        className="nb-act"
                                        data-icon-only="true"
                                        aria-label="다시 시도"
                                        title="다시 시도 (R)"
                                        onClick={() => retry(job.id)}
                                    >
                                        <RotateCcw className="h-4 w-4" aria-hidden="true" />
                                    </button>
                                </div>
                                <ErrorGuidanceCard
                                    variant="compact"
                                    event={event}
                                    guidance={guidance}
                                    technicalDetails={{
                                        code: job.diagnosticCode ?? event?.code,
                                        httpStatus: job.httpStatus ?? event?.httpStatus,
                                        correlationId,
                                        isNovelAiCorrelation: Boolean(correlationId
                                            && ((event && isNovelAiCorrelationEvent(event)) || guidance.supportCorrelationHint === true)),
                                        occurredAt: event?.occurredAt ?? job.updatedAt,
                                    }}
                                    onRetry={() => retry(job.id)}
                                    onAction={(target) => {
                                        if (target !== 'production-popup') return false
                                        onOpenRules()
                                        return true
                                    }}
                                    testId={`production-error-card-${job.id}`}
                                />
                            </div>
                        )
                    })}
                </div>
            </section>
        </div>
    )
}

interface HeatCellProps {
    readonly cellKey: string
    readonly title: string
    readonly state: 'none' | 'wait' | 'run' | 'done' | 'error'
    readonly progress: number
    readonly cursor: boolean
    readonly onSelect: (cellKey: string) => void
    readonly onHover: (cellKey: string) => void
}

const MemoHeatCell = memo(function MemoHeatCell({ cellKey, title, state, progress, cursor, onSelect, onHover }: HeatCellProps) {
    return (
        <i
            id={`heat-${cellKey}`}
            role="gridcell"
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
