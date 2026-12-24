import '@/styles/launch-wiki.css'

import {
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
} from 'react'
import { ChevronDown, Folder, Menu, PanelRightClose, PanelRightOpen, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useFocusZone } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl, type SwitchOption } from '@/components/workbench/SwitchControl'
import { ACTION_BY_ID } from '@/domain/shortcuts/keymap'
import { formatKeyChordDisplay } from '@/domain/shortcuts/normalize'
import type { ActionId } from '@/domain/shortcuts/types'
import {
    LAUNCH_WIKI_GLOSSARY,
    LAUNCH_WIKI_PLAYBOOKS,
    searchLaunchWiki,
    type WikiBridgeAction,
    type WikiGlossaryItem,
    type WikiPlaybook,
    type WikiStep,
} from '@/domain/workbench/launch-wiki'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { isEditableTarget } from '@/lib/keyboard/shortcut-scope'
import { useShortcutStore } from '@/stores/shortcut-store'

type WikiCenterView = 'matrix' | 'wiki' | 'scenes' | 'images'

export interface LaunchCenterWikiProps {
    readonly multiMode: boolean
    readonly foldersOpen: boolean
    readonly activeFolderName: string
    readonly focusNonce: number
    readonly onSelectCenterView: (view: 'matrix' | 'wiki' | 'scenes' | 'images') => void
    readonly onToggleFolders: () => void
    readonly onOpenFoldersOverlay: () => void
    readonly onToggleMobileRemote: () => void
    readonly onBridgeAction: (action: WikiBridgeAction) => void
    readonly canEscapeLayer: () => boolean
    readonly onEscapeLayer: () => boolean
}

const GLOSSARY_ID = 'glossary'
const GLOSSARY_CATEGORIES = [...new Set(LAUNCH_WIKI_GLOSSARY.map(item => item.category))]

// The wiki unmounts whenever a shortcut button leaves it. Coming back must reopen the same page, and must not
// replay a focus request that was already served.
const session = { activeId: LAUNCH_WIKI_PLAYBOOKS[0].id, servedFocusNonce: 0 }

const isComposing = (event: ReactKeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229

function buildHighlighter(terms: readonly string[]): (text: string) => ReactNode {
    if (terms.length === 0) return text => text
    const alternatives = [...terms]
        .sort((a, b) => b.length - a.length)
        .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const pattern = new RegExp(`(${alternatives.join('|')})`, 'gi')
    return text => text.split(pattern).map((part, index) => (
        index % 2 === 1 ? <mark key={index} className="nb-wiki-mark">{part}</mark> : part
    ))
}

export function LaunchCenterWiki({
    multiMode,
    foldersOpen,
    activeFolderName,
    focusNonce,
    onSelectCenterView,
    onToggleFolders,
    onOpenFoldersOverlay,
    onToggleMobileRemote,
    onBridgeAction,
    canEscapeLayer,
    onEscapeLayer,
}: LaunchCenterWikiProps) {
    const rootRef = useRef<HTMLElement | null>(null)
    const searchRef = useRef<HTMLInputElement | null>(null)
    const tocRef = useRef<HTMLElement | null>(null)
    const readerRef = useRef<HTMLElement | null>(null)
    const titleId = useId()

    const [query, setQuery] = useState('')
    const [selectedId, setSelectedId] = useState(session.activeId)
    const tightBar = useMediaQuery('(max-width: 520px)')
    const foldersKey = useShortcutStore(state => (state.enabled ? formatKeyChordDisplay(state.bindings['zone.left']) : ''))

    const result = useMemo(() => searchLaunchWiki(query), [query])
    const highlight = useMemo(() => buildHighlighter(result.highlightTerms), [result.highlightTerms])
    const searching = result.tokens.length > 0

    const tocIds = [
        ...result.playbooks.map(playbook => playbook.id),
        ...(result.glossary.length > 0 ? [GLOSSARY_ID] : []),
    ]
    // Results that do not include the open page show the first match; clearing the search returns to the page.
    const activeId = tocIds.includes(selectedId) ? selectedId : tocIds[0]
    const activeIndex = result.playbooks.findIndex(playbook => playbook.id === activeId)
    const activePlaybook = activeIndex >= 0 ? result.playbooks[activeIndex] : undefined

    useFocusZone({
        id: 'wiki',
        title: '사용 설명서',
        slot: 'main',
        page: 'images',
        home: true,
        ref: rootRef,
        onFocus: () => rootRef.current?.focus(),
        canLeave: canEscapeLayer,
        onLeave: onEscapeLayer,
    })

    useEffect(() => {
        if (focusNonce <= 0 || focusNonce === session.servedFocusNonce) return
        session.servedFocusNonce = focusNonce
        searchRef.current?.focus()
        searchRef.current?.select()
    }, [focusNonce])

    useLayoutEffect(() => {
        if (readerRef.current) readerRef.current.scrollTop = 0
        tocRef.current
            ?.querySelector(`[data-toc-id="${activeId}"]`)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, [activeId])

    const select = (id: string) => {
        session.activeId = id
        setSelectedId(id)
    }

    const clearSearch = () => {
        setQuery('')
        searchRef.current?.focus()
    }

    const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.defaultPrevented || isComposing(event)) return
        if (event.ctrlKey || event.altKey || event.metaKey) return
        if (event.key === '/' && !isEditableTarget(event.target)) {
            event.preventDefault()
            searchRef.current?.focus()
            searchRef.current?.select()
            return
        }
        // The zone rests on the root, which does not scroll itself, so the reading keys go to the page.
        const reader = readerRef.current
        if (event.target !== rootRef.current || !reader) return
        const page = reader.clientHeight * 0.85
        const delta: Partial<Record<string, number>> = {
            ArrowDown: 80,
            ArrowUp: -80,
            PageDown: page,
            PageUp: -page,
            Home: -reader.scrollHeight,
            End: reader.scrollHeight,
        }
        const top = delta[event.key]
        if (top === undefined) return
        event.preventDefault()
        reader.scrollBy({ top })
    }

    const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (event.key !== 'Escape' || isComposing(event)) return
        event.preventDefault()
        event.stopPropagation()
        if (query) {
            setQuery('')
            return
        }
        event.currentTarget.blur()
        rootRef.current?.focus()
    }

    const handleTocKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
        const index = tocIds.indexOf(activeId)
        const next = {
            ArrowDown: index + 1,
            ArrowUp: index - 1,
            Home: 0,
            End: tocIds.length - 1,
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        const id = tocIds[Math.max(0, Math.min(tocIds.length - 1, next))]
        select(id)
        tocRef.current?.querySelector<HTMLElement>(`[data-toc-id="${id}"]`)?.focus()
    }

    const turnPage = (playbook: WikiPlaybook) => {
        select(playbook.id)
        // The pressed button is replaced along with the page, so focus moves to what it opened.
        readerRef.current?.focus({ preventScroll: true })
    }

    const centerOptions: readonly SwitchOption<WikiCenterView>[] = [
        ...(multiMode ? [{ value: 'matrix' as const, label: tightBar ? '매트릭스' : '캐릭터 매트릭스' }] : []),
        { value: 'wiki', label: '위키' },
        { value: 'scenes', label: '씬' },
        { value: 'images', label: '이미지' },
    ]
    const foldersLabel = foldersOpen ? '폴더 패널 접기' : '폴더 패널 펼치기'

    const renderTocRow = (id: string, label: string, meta: string, number?: number) => (
        <button
            key={id}
            type="button"
            data-toc-id={id}
            className="nb-stack-row nb-wiki-toc-row"
            data-selected={id === activeId ? 'true' : undefined}
            aria-current={id === activeId ? 'page' : undefined}
            tabIndex={id === activeId ? 0 : -1}
            onClick={() => select(id)}
        >
            {number !== undefined && <span className="nb-wiki-toc-number" aria-hidden="true">{number}</span>}
            <span className="nb-wiki-toc-label">{highlight(label)}</span>
            {meta && <span className="nb-stratum-meta nb-wiki-toc-meta">{meta}</span>}
        </button>
    )

    const matchedSteps = (playbook: WikiPlaybook) => playbook.steps.filter(step => result.matchedStepIds.has(step.id))

    return (
        <section
            ref={rootRef}
            tabIndex={-1}
            data-block="wiki"
            data-testid="launch-center-wiki"
            className="nb-wiki"
            aria-label="사용 설명서"
            onKeyDown={handleRootKeyDown}
        >
            <header className="nb-wiki-head" data-multi={multiMode ? 'true' : undefined}>
                <button
                    type="button"
                    className="nb-act nb-mobile-folder-btn"
                    data-testid="mobile-folder-trigger"
                    aria-label={`폴더 열기: ${activeFolderName}`}
                    onClick={onOpenFoldersOverlay}
                >
                    <Folder className="h-4 w-4" aria-hidden="true" />
                    <span className="truncate">{activeFolderName}</span>
                    <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </button>
                <SwitchControl<WikiCenterView>
                    ariaLabel="가운데 보기"
                    className="nb-wiki-view-switch"
                    value="wiki"
                    onChange={onSelectCenterView}
                    options={centerOptions}
                />
                <button
                    type="button"
                    className="nb-act nb-mobile-more-btn"
                    data-testid="mobile-gallery-more-trigger"
                    aria-label="보기 설정 및 리모컨 열기"
                    onClick={onToggleMobileRemote}
                >
                    <Menu className="h-5 w-5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    className="nb-act nb-desktop-folder-toggle"
                    data-icon-only="true"
                    data-testid="folders-rail-toggle"
                    aria-expanded={foldersOpen}
                    aria-label={foldersLabel}
                    title={foldersKey ? `${foldersLabel} (${foldersKey})` : foldersLabel}
                    onClick={onToggleFolders}
                >
                    {foldersOpen
                        ? <PanelRightClose className="h-5 w-5" aria-hidden="true" />
                        : <PanelRightOpen className="h-5 w-5" aria-hidden="true" />}
                </button>
            </header>

            <div className="nb-wiki-body">
                <div className="nb-wiki-side">
                    <div className="nb-wiki-search" role="search">
                        <Search className="h-4 w-4" aria-hidden="true" />
                        <input
                            ref={searchRef}
                            type="text"
                            enterKeyHint="search"
                            autoComplete="off"
                            spellCheck={false}
                            data-testid="wiki-search-input"
                            aria-label="사용 설명서 검색"
                            aria-keyshortcuts="/"
                            placeholder="설명서 검색"
                            value={query}
                            onChange={event => setQuery(event.target.value)}
                            onKeyDown={handleSearchKeyDown}
                        />
                        {query ? (
                            <button type="button" className="nb-wiki-search-clear" aria-label="검색어 지우기" onClick={clearSearch}>
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        ) : (
                            <kbd className="nb-kbd" aria-hidden="true">/</kbd>
                        )}
                    </div>
                    <p className="nb-stratum-meta nb-wiki-status" role="status">
                        {searching && tocIds.length > 0
                            && `목적 ${result.playbooks.length}개 · 단계 ${result.matchedStepIds.size}개 · 용어 ${result.glossary.length}개`}
                    </p>
                    {tocIds.length > 0 && (
                        <nav ref={tocRef} className="nb-wiki-toc" aria-label="사용 설명서 목차" onKeyDown={handleTocKeyDown}>
                            {result.playbooks.length > 0 && (
                                <div className="nb-wiki-toc-group">
                                    <div className="nb-stratum-head">
                                        <h2 className="nb-stratum-title">목적별 순서</h2>
                                        <span className="nb-stratum-meta">{result.playbooks.length}개</span>
                                    </div>
                                    <div className="nb-stack-list">
                                        {result.playbooks.map(playbook => renderTocRow(
                                            playbook.id,
                                            playbook.shortTitle,
                                            searching ? `${matchedSteps(playbook).length}/${playbook.steps.length}` : '',
                                            playbook.goalIndex,
                                        ))}
                                    </div>
                                </div>
                            )}
                            {result.glossary.length > 0 && (
                                <div className="nb-wiki-toc-group">
                                    <div className="nb-stratum-head">
                                        <h2 className="nb-stratum-title">핵심 용어 · 과금 규칙</h2>
                                        <span className="nb-stratum-meta">{result.glossary.length}개</span>
                                    </div>
                                    <div className="nb-stack-list">
                                        {renderTocRow(GLOSSARY_ID, '용어 사전', '')}
                                    </div>
                                </div>
                            )}
                        </nav>
                    )}
                </div>

                <article
                    ref={readerRef}
                    tabIndex={0}
                    className="nb-wiki-reader nb-scroll-hint"
                    aria-labelledby={titleId}
                    data-testid="wiki-reader"
                >
                    <div className="nb-wiki-page">
                        {activePlaybook ? (
                            <PlaybookPage
                                titleId={titleId}
                                playbook={activePlaybook}
                                steps={matchedSteps(activePlaybook)}
                                previous={result.playbooks[activeIndex - 1]}
                                next={result.playbooks[activeIndex + 1]}
                                highlight={highlight}
                                onShowAllSteps={() => {
                                    select(activePlaybook.id)
                                    setQuery('')
                                    readerRef.current?.focus({ preventScroll: true })
                                }}
                                onTurnPage={turnPage}
                                onBridgeAction={onBridgeAction}
                            />
                        ) : activeId === GLOSSARY_ID ? (
                            <GlossaryPage titleId={titleId} items={result.glossary} highlight={highlight} />
                        ) : (
                            <div className="nb-wiki-empty" data-testid="wiki-empty">
                                <h2 id={titleId} className="nb-wiki-title">맞는 설명을 찾지 못했어요</h2>
                                <p>
                                    낱말을 줄이거나 다른 말로 찾아 보세요. 예를 들면 시드, 무료, 인페인트, 백업처럼
                                    기능 이름 하나만 넣어도 돼요.
                                </p>
                                <button type="button" className="nb-act" onClick={clearSearch}>검색 지우기</button>
                            </div>
                        )}
                    </div>
                </article>
            </div>
        </section>
    )
}

interface PlaybookPageProps {
    readonly titleId: string
    readonly playbook: WikiPlaybook
    /** Steps that match the search; empty when only the heading matched. */
    readonly steps: readonly WikiStep[]
    readonly previous: WikiPlaybook | undefined
    readonly next: WikiPlaybook | undefined
    readonly highlight: (text: string) => ReactNode
    readonly onShowAllSteps: () => void
    readonly onTurnPage: (playbook: WikiPlaybook) => void
    readonly onBridgeAction: (action: WikiBridgeAction) => void
}

function PlaybookPage({
    titleId,
    playbook,
    steps,
    previous,
    next,
    highlight,
    onShowAllSteps,
    onTurnPage,
    onBridgeAction,
}: PlaybookPageProps) {
    const shownSteps = steps.length > 0 ? steps : playbook.steps
    return (
        <>
            <header className="nb-wiki-page-head">
                <p className="nb-stratum-meta">{highlight(playbook.subtitle)}</p>
                <h2 id={titleId} className="nb-wiki-title">{highlight(playbook.title)}</h2>
                <p className="nb-wiki-audience">{highlight(playbook.audience)}</p>
                {shownSteps.length < playbook.steps.length && (
                    <p className="nb-wiki-filter-note">
                        <span className="nb-stratum-meta">
                            {playbook.steps.length}단계 가운데 검색에 맞는 {shownSteps.length}단계만 보여요
                        </span>
                        <button type="button" className="nb-act" onClick={onShowAllSteps}>전체 단계 보기</button>
                    </p>
                )}
            </header>
            <ol className="nb-wiki-steps">
                {shownSteps.map(step => (
                    <li key={step.id} className="nb-wiki-step" data-step-id={step.id} value={step.number}>
                        <span className="nb-wiki-step-number" aria-hidden="true">{step.number}</span>
                        <div className="nb-wiki-step-body">
                            <h3 className="nb-wiki-step-title">{highlight(step.title)}</h3>
                            <p>{highlight(step.summary)}</p>
                            <ul className="nb-wiki-details">
                                {step.details.map(detail => <li key={detail}>{highlight(detail)}</li>)}
                            </ul>
                            {step.tip && <p className="nb-wiki-tip"><b>팁</b> {highlight(step.tip)}</p>}
                            <ActionKeys
                                ids={step.shortcutActionIds}
                                shownOnButtons={step.actions?.map(button => button.shortcutActionId)}
                            />
                            {step.actions && (
                                <div className="nb-wiki-actions">
                                    {step.actions.map(button => (
                                        <button
                                            key={button.label}
                                            type="button"
                                            className="nb-act"
                                            onClick={() => onBridgeAction(button.action)}
                                        >
                                            <span>{button.label}</span>
                                            {button.shortcutActionId && <ShortcutBadge actionId={button.shortcutActionId} />}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </li>
                ))}
            </ol>
            {(previous || next) && (
                <nav className="nb-wiki-foot" aria-label="목적 순서 이동">
                    {previous && (
                        <button type="button" className="nb-wiki-turn" onClick={() => onTurnPage(previous)}>
                            <span className="nb-stratum-meta">이전 목적</span>
                            <span>{previous.shortTitle}</span>
                        </button>
                    )}
                    {next && (
                        <button type="button" className="nb-wiki-turn" data-side="next" onClick={() => onTurnPage(next)}>
                            <span className="nb-stratum-meta">다음 목적</span>
                            <span>{next.shortTitle}</span>
                        </button>
                    )}
                </nav>
            )}
        </>
    )
}

/** Names and keys of the related actions, without unassigned ones and those a button already shows. */
function ActionKeys({ ids = [], shownOnButtons = [] }: {
    readonly ids?: readonly ActionId[]
    readonly shownOnButtons?: readonly (ActionId | undefined)[]
}) {
    const { t } = useTranslation()
    const enabled = useShortcutStore(state => state.enabled)
    const bindings = useShortcutStore(state => state.bindings)
    const shown = ids.filter(id => enabled && bindings[id] && !shownOnButtons.includes(id))
    if (shown.length === 0) return null
    return (
        <ul className="nb-wiki-keys" aria-label="단축키">
            {shown.map(id => (
                <li key={id}>
                    <span>{t(ACTION_BY_ID[id].labelKey, ACTION_BY_ID[id].defaultLabel)}</span>
                    <ShortcutBadge actionId={id} />
                    <span className="sr-only">{formatKeyChordDisplay(bindings[id])}</span>
                </li>
            ))}
        </ul>
    )
}

function GlossaryPage({ titleId, items, highlight }: {
    readonly titleId: string
    readonly items: readonly WikiGlossaryItem[]
    readonly highlight: (text: string) => ReactNode
}) {
    return (
        <>
            <header className="nb-wiki-page-head">
                <h2 id={titleId} className="nb-wiki-title">핵심 용어 · 과금 규칙</h2>
                <p className="nb-wiki-audience">화면에서 자주 만나는 말과 Anlas가 드는 기준을 모았어요.</p>
            </header>
            <div className="nb-wiki-terms">
                {GLOSSARY_CATEGORIES.map(category => {
                    const inCategory = items.filter(item => item.category === category)
                    if (inCategory.length === 0) return null
                    return (
                        <section key={category} aria-label={category}>
                            <div className="nb-stratum-head">
                                <h3 className="nb-stratum-title">{highlight(category)}</h3>
                                <span className="nb-stratum-meta">{inCategory.length}개</span>
                            </div>
                            <ul className="nb-stack-list">
                                {inCategory.map(item => (
                                    <li key={item.id} className="nb-stack-row nb-wiki-term" data-term-id={item.id}>
                                        <h4 className="nb-wiki-term-title">{highlight(item.term)}</h4>
                                        <p>{highlight(item.summary)}</p>
                                        <p className="nb-wiki-term-detail">{highlight(item.detail)}</p>
                                        <ActionKeys ids={item.shortcutActionId && [item.shortcutActionId]} />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )
                })}
            </div>
        </>
    )
}
