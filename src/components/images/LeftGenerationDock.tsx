import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowLeft, ChevronDown, Folder, History, Image as ImageIcon, Images, Pencil, Plus, X } from 'lucide-react'
import type { ProductionSceneEntry } from '@/domain/production/types'
import { ProductionSceneList } from '@/components/production/ProductionSceneList'
import { OverflowItem, OverflowRow } from '@/components/workbench/OverflowRow'
import { SafeThumbImage } from '@/components/workbench/SafeThumbImage'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { isEditableTarget } from '@/lib/keyboard/shortcut-scope'
import type { DockDrilldownTarget, GenerationDockMode } from '@/stores/workbench-shell-store'

export interface SheetHistoryThumb {
    readonly id: string
    readonly url: string | null
    readonly seed: number | null
}

export interface LeftGenerationDockProps {
    readonly dockMode: GenerationDockMode
    readonly drilldown: DockDrilldownTarget | null
    /** What 'single' mode edits. */
    readonly sheetKind: 'scene' | 'single'
    readonly desktop: boolean
    readonly mobileOpen: boolean
    readonly mobileCloseLabel: string
    /** Name of the Scene or character being edited. */
    readonly title: string
    /** Where images without a Scene are saved. */
    readonly destinationFolder: { readonly name: string; readonly path: string; readonly onPick: () => void }
    /** The Scene that '단일 바로 생성' can go back to. */
    readonly workSceneName: string | null
    readonly boardOpen: boolean
    readonly historyOpen: boolean
    readonly recentThumbs: readonly SheetHistoryThumb[]
    readonly activeHistoryImageId: string | null
    readonly totalShotCount: number
    /** Editor of the active Scene, single image or character; null when there is nothing to edit. */
    readonly editor: ReactNode
    readonly scenes: readonly ProductionSceneEntry[]
    readonly activeSceneId: string | null
    readonly onModeChange: (mode: GenerationDockMode) => void
    readonly onEditSingle: () => void
    readonly onEditWorkScene: () => void
    readonly onNewScene: () => void
    readonly onExitDrilldown: () => void
    readonly onEditProductionScene: (sceneId: string) => void
    readonly onOpenProductionResults: (imageId: string) => void
    readonly onRename: () => void
    readonly onSelectThumb: (imageId: string) => void
    readonly onDoubleClickThumb: (imageId: string) => void
    readonly onToggleHistory: () => void
    readonly onCloseMobile: () => void
}

/** Escape in a text field steps out to the block around it; the next Escape closes a layer. */
function leaveFieldOnEscape(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
    const field = event.target as HTMLElement
    if (!event.currentTarget.contains(field) || !isEditableTarget(field)) return
    const block = field.closest<HTMLElement>('.nb-editor-block, .nb-dock-character, .nb-dock-rules-section')
    if (!block) return
    event.preventDefault()
    block.focus({ preventScroll: true })
}

/**
 * Always-present generation settings on the left of the Images screen: one Scene or image in 'single' mode,
 * the Scene list and its editors in 'multi' mode. On narrow screens it covers the page only while open.
 */
export function LeftGenerationDock(props: LeftGenerationDockProps) {
    const { dockMode, drilldown, sheetKind, desktop, mobileOpen, editor, recentThumbs } = props
    const listing = dockMode === 'multi' && drilldown === null
    const character = drilldown?.kind === 'character'

    return (
        <aside
            data-block="dock"
            data-mode={dockMode}
            data-open={desktop || mobileOpen ? 'true' : 'false'}
            data-mobile-open={mobileOpen ? 'true' : undefined}
            data-board-open={!listing && !character && props.boardOpen ? 'true' : undefined}
            className="nb-dock nb-sheet"
            aria-label="생성 세팅 도크"
            onKeyDown={leaveFieldOnEscape}
        >
            <div className="nb-dock-top">
                <DockModeBar mode={dockMode} onChange={props.onModeChange} />
                <button type="button" className="nb-act nb-dock-mobile-close" onClick={props.onCloseMobile}>
                    <X className="h-4 w-4" aria-hidden="true" />
                    <span>{props.mobileCloseLabel}</span>
                </button>
            </div>

            {listing ? (
                <ProductionSceneList
                    scenes={props.scenes}
                    activeSceneId={props.activeSceneId}
                    onEditScene={props.onEditProductionScene}
                    onOpenResults={props.onOpenProductionResults}
                />
            ) : (
                <>
                    <DockHead {...props} />
                    {!character && recentThumbs.length > 0 && (
                        <div className="nb-sheet-strip" role="group" aria-label="최근 생성 결과">
                            {recentThumbs.slice(0, 12).map(thumb => (
                                <button
                                    key={thumb.id}
                                    type="button"
                                    data-current={thumb.id === props.activeHistoryImageId ? 'true' : undefined}
                                    className="nb-sheet-thumb"
                                    aria-label={thumb.seed !== null ? `시드 ${thumb.seed} 결과 보기` : '결과 보기'}
                                    title={thumb.seed !== null ? `시드 ${thumb.seed} · 클릭해 기록 보기 / 더블클릭해 설정 불러오기` : '클릭해 기록 보기'}
                                    onClick={() => props.onSelectThumb(thumb.id)}
                                    onDoubleClick={() => props.onDoubleClickThumb(thumb.id)}
                                >
                                    <SafeThumbImage src={thumb.url} alt="" fallbackSize="compact" loading="lazy" />
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="nb-sheet-body">
                        {editor ?? (
                            <div className="nb-dock-empty">
                                <p>{sheetKind === 'scene' ? '이 폴더에는 편집할 씬이 없어요.' : '편집할 내용을 불러오지 못했어요.'}</p>
                                <button type="button" className="nb-act" onClick={props.onNewScene}>
                                    <Plus className="h-4 w-4" aria-hidden="true" />
                                    <span>새 씬 만들기</span>
                                </button>
                                <button type="button" className="nb-act" onClick={props.onEditSingle}>
                                    <ImageIcon className="h-4 w-4" aria-hidden="true" />
                                    <span>씬 없이 한 장 만들기</span>
                                </button>
                            </div>
                        )}
                    </div>
                </>
            )}
        </aside>
    )
}

const DOCK_MODES = [
    { mode: 'single', label: '단일', icon: ImageIcon, actionId: 'images.single' },
    { mode: 'multi', label: '다수', icon: Images, actionId: 'zone.bottom' },
] as const

function DockModeBar({ mode, onChange }: {
    readonly mode: GenerationDockMode
    readonly onChange: (mode: GenerationDockMode) => void
}) {
    const barRef = useRef<HTMLDivElement | null>(null)

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!event.key.startsWith('Arrow') || event.ctrlKey || event.altKey || event.metaKey) return
        event.preventDefault()
        const next = mode === 'single' ? 'multi' : 'single'
        onChange(next)
        barRef.current?.querySelector<HTMLElement>(`[data-dock-mode-option="${next}"]`)?.focus()
    }

    return (
        <div ref={barRef} role="radiogroup" aria-label="생성 모드" className="nb-dock-mode-bar" onKeyDown={handleKeyDown}>
            {DOCK_MODES.map(({ mode: option, label, icon: Icon, actionId }) => (
                <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={mode === option}
                    tabIndex={mode === option ? 0 : -1}
                    data-dock-mode-option={option}
                    className="nb-dock-mode"
                    onClick={() => { if (mode !== option) onChange(option) }}
                >
                    <Icon className="h-5 w-5" aria-hidden="true" />
                    <span>{label}</span>
                    <ShortcutBadge actionId={actionId} />
                </button>
            ))}
        </div>
    )
}

function DockHead({
    drilldown,
    sheetKind,
    title,
    destinationFolder,
    workSceneName,
    historyOpen,
    totalShotCount,
    onEditSingle,
    onEditWorkScene,
    onExitDrilldown,
    onRename,
    onToggleHistory,
}: LeftGenerationDockProps) {
    const single = drilldown === null && sheetKind === 'single'
    const shownTitle = single ? '단일 바로 생성' : title

    return (
        <header className="nb-dock-head">
            {drilldown && (
                <button type="button" className="nb-act nb-dock-back" onClick={onExitDrilldown}>
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    <span>다수 목록</span>
                    <kbd className="nb-kbd">Esc</kbd>
                </button>
            )}
            <div className="nb-dock-identity">
                <b className="nb-dock-title" title={shownTitle}>{shownTitle}</b>
                {!single && (
                    <button
                        type="button"
                        aria-label="이름 바꾸기"
                        title="이름 바꾸기"
                        data-testid="sheet-rename-btn"
                        className="nb-sheet-rename-btn"
                        onClick={onRename}
                    >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                )}
            </div>
            {drilldown?.kind !== 'character' && (
                <OverflowRow label="편집">
                    {single && (
                        <OverflowItem key="folder" keep={9}>
                            <button
                                type="button"
                                className="nb-act nb-sheet-folder-btn"
                                aria-label={`저장 폴더 바꾸기, 지금은 ${destinationFolder.name}`}
                                title={destinationFolder.path}
                                onClick={destinationFolder.onPick}
                            >
                                <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>{destinationFolder.name}</span>
                                <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            </button>
                        </OverflowItem>
                    )}
                    {single && workSceneName !== null && (
                        <OverflowItem key="scene" keep={5}>
                            <button
                                type="button"
                                className="nb-act"
                                title={`'${workSceneName}' 편집으로 돌아가기`}
                                onClick={onEditWorkScene}
                            >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>씬 편집</span>
                            </button>
                        </OverflowItem>
                    )}
                    {!single && drilldown === null && (
                        <OverflowItem key="single" keep={9}>
                            <button
                                type="button"
                                className="nb-act"
                                aria-label="단일 바로 생성으로 전환"
                                title="단일 바로 생성으로 전환"
                                onClick={onEditSingle}
                            >
                                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>바로 생성</span>
                            </button>
                        </OverflowItem>
                    )}
                    <OverflowItem key="history" keep={8}>
                        <button
                            type="button"
                            className="nb-act tabular-nums"
                            data-current={historyOpen ? 'true' : undefined}
                            aria-expanded={historyOpen}
                            onClick={onToggleHistory}
                        >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>기록 {totalShotCount.toLocaleString('ko-KR')}</span>
                            <ShortcutBadge actionId="zone.side" />
                        </button>
                    </OverflowItem>
                </OverflowRow>
            )}
        </header>
    )
}
