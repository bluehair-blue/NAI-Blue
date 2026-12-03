import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import {
    PageFrame,
    PageLeft,
    PageMain,
    PageSide,
    ZoneHead,
    useFocusZone,
    useWorkbenchAction,
} from '@/components/workbench/PageFrame'
import { Pager } from '@/components/workbench/Pager'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SplitHandle } from '@/components/workbench/SplitHandle'
import { GuideHelpButton, GuideOverlay } from '@/components/workbench/WorkbenchModals'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

/**
 * Phase 2 image-screen shell slot:
 * Mounts the real folder/gallery/history/production/sheet layout geometry, split handles,
 * block focus zones (Alt+A/G/X/C/S/V), pager (Ctrl+←/→), and F1 guide overlay.
 * Screen-specific data and editors are wired in Phases 3-8.
 */
export function ImagesShellSlot() {
    const { t } = useTranslation()
    const foldersRef = useRef<HTMLElement | null>(null)
    const galleryRef = useRef<HTMLElement | null>(null)
    const historyRef = useRef<HTMLElement | null>(null)
    const productionRef = useRef<HTMLElement | null>(null)
    const boardRef = useRef<HTMLElement | null>(null)
    const editorRef = useRef<HTMLDivElement | null>(null)

    const sheetOpen = useWorkbenchShellStore(state => state.sheetOpen)
    const openSheet = useWorkbenchShellStore(state => state.openSheet)
    const closeSheet = useWorkbenchShellStore(state => state.closeSheet)
    const productionOpen = useWorkbenchShellStore(state => state.productionOpen)
    const openProduction = useWorkbenchShellStore(state => state.openProduction)
    const closeProduction = useWorkbenchShellStore(state => state.closeProduction)
    const historyOpen = useWorkbenchShellStore(state => state.historyOpen)
    const openHistory = useWorkbenchShellStore(state => state.openHistory)
    const closeHistory = useWorkbenchShellStore(state => state.closeHistory)
    const setSplitSize = useWorkbenchShellStore(state => state.setSplitSize)

    const [guideOpen, setGuideOpen] = useState(false)
    const [demoPage, setDemoPage] = useState(1)

    useEffect(() => {
        workbenchFocusRegistry.notify()
    }, [guideOpen, sheetOpen, historyOpen, productionOpen])

    const handleCloseSheet = useCallback(() => {
        closeSheet()
        workbenchFocusRegistry.goToZone('gallery', false)
    }, [closeSheet])

    const handleCloseHistory = useCallback(() => {
        closeHistory()
        workbenchFocusRegistry.goToZone('gallery', false)
    }, [closeHistory])

    const handleCloseProduction = useCallback(() => {
        closeProduction()
        workbenchFocusRegistry.goToZone('gallery', false)
    }, [closeProduction])

    const focusGallery = useCallback(() => galleryRef.current?.focus(), [])
    const focusSheetEditor = useCallback(() => {
        openSheet('scene')
        requestAnimationFrame(() => editorRef.current?.focus())
    }, [openSheet])
    const focusBoard = useCallback(() => {
        openSheet('scene')
        requestAnimationFrame(() => boardRef.current?.focus())
    }, [openSheet])
    const focusHistory = useCallback(() => {
        openHistory()
        requestAnimationFrame(() => historyRef.current?.focus())
    }, [openHistory])
    const focusProduction = useCallback(() => {
        openProduction()
        requestAnimationFrame(() => productionRef.current?.focus())
    }, [openProduction])

    useFocusZone({
        id: 'folders',
        title: t('workbench.blocks.folders', '폴더'),
        slot: 'left',
        page: 'images',
        ref: foldersRef,
    })

    useFocusZone({
        id: 'gallery',
        title: t('workbench.blocks.gallery', '이미지'),
        slot: 'main',
        page: 'images',
        home: true,
        ref: galleryRef,
        onFocus: focusGallery,
        canLeave: () => guideOpen,
        onLeave: () => {
            if (!guideOpen) return false
            setGuideOpen(false)
            return true
        },
    })

    useFocusZone({
        id: 'board',
        title: t('workbench.blocks.board', '조합'),
        slot: 'board',
        page: 'images',
        ref: boardRef,
        onFocus: focusBoard,
        onLeave: () => {
            editorRef.current?.focus()
            return true
        },
    })

    useFocusZone({
        id: 'editor',
        title: t('workbench.blocks.editor', '편집'),
        slot: 'edit',
        page: 'images',
        ref: editorRef,
        onFocus: focusSheetEditor,
        onLeave: () => {
            if (!sheetOpen) return false
            handleCloseSheet()
            return true
        },
    })

    useFocusZone({
        id: 'history',
        title: t('workbench.blocks.history', '기록'),
        slot: 'side',
        page: 'images',
        ref: historyRef,
        onFocus: focusHistory,
        onLeave: () => {
            if (!historyOpen) return false
            closeHistory()
            workbenchFocusRegistry.goToZone('gallery', false)
            return true
        },
    })

    useFocusZone({
        id: 'production',
        title: t('workbench.blocks.production', '생산 팝업'),
        slot: 'bottom',
        page: 'images',
        ref: productionRef,
        onFocus: focusProduction,
        onLeave: () => {
            if (!productionOpen) return false
            closeProduction()
            workbenchFocusRegistry.goToZone('gallery', false)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'global.help',
        blockId: '*',
        page: 'images',
        run: () => {
            setGuideOpen(prev => !prev)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'zone.board',
        blockId: 'gallery',
        page: 'images',
        label: t('workbench.legend.openBoard', '조합 열기'),
        when: () => !sheetOpen,
        run: () => {
            focusBoard()
            return true
        },
    })

    return (
        <div className="nb-images-grid" data-testid="images-shell-slot">
            <aside
                ref={foldersRef}
                tabIndex={-1}
                data-block="folders"
                className="nb-pg-left"
                aria-label={t('workbench.blocks.folders', '폴더')}
            >
                <div className="px-2">
                    <ZoneHead title={t('workbench.blocks.folders', '폴더')} zoneId="folders" slot="left" />
                </div>
                <p className="px-2 text-sm text-muted-foreground">
                    {t('workbench.placeholders.folders', '실제 폴더 트리는 3~5단계에서 연결돼요.')}
                </p>
            </aside>

            <SplitHandle
                axis="vertical"
                edge="left"
                targetSelector='[data-block="folders"]'
                cssVar="--tree-set"
                onCommit={size => setSplitSize('treeWidth', size)}
                ariaLabel={t('workbench.split.tree', '폴더 트리 너비 조절')}
                className="[grid-column:1] [grid-row:1] [justify-self:end] mr-[-5px]"
            />

            <main
                ref={galleryRef}
                tabIndex={-1}
                data-block="gallery"
                className="nb-pg-main relative"
                aria-label={t('workbench.blocks.gallery', '이미지')}
            >
                <div className="nb-pg-head">
                    <ZoneHead
                        title={t('workbench.blocks.gallery', '이미지')}
                        zoneId="gallery"
                        slot="main"
                    />
                    <div className="ml-auto flex flex-wrap items-center gap-2.5">
                        <GuideHelpButton
                            open={guideOpen}
                            onToggle={() => setGuideOpen(prev => !prev)}
                            zoneOnly="gallery"
                        />
                        <button
                            type="button"
                            className="nb-act"
                            data-current={sheetOpen ? 'true' : undefined}
                            onClick={() => (sheetOpen ? handleCloseSheet() : openSheet('scene'))}
                        >
                            <span>{t('workbench.placeholders.toggleSheet', '편집 시트 자리')}</span>
                            <ShortcutBadge actionId="zone.edit" />
                        </button>
                        <button
                            type="button"
                            className="nb-act"
                            data-current={historyOpen ? 'true' : undefined}
                            onClick={() => (historyOpen ? handleCloseHistory() : openHistory())}
                        >
                            <span>{t('workbench.placeholders.toggleHistory', '기록 자리')}</span>
                            <ShortcutBadge actionId="zone.side" />
                        </button>
                        <Link to="/library" className="nb-act">
                            {t('workbench.placeholders.openLibrary', '라이브러리(임시)')}
                        </Link>
                    </div>
                </div>

                <div className="nb-pg-body flex flex-col justify-between gap-6">
                    <GuideOverlay
                        title={t('workbench.guide.imagesTitle', '새 이미지 화면 바탕이 준비됐어요')}
                        steps={[
                            {
                                title: t('workbench.guide.step1Title', '블록 이동 단축키'),
                                description: t('workbench.guide.step1Desc', '폴더(Alt + A), 이미지(Alt + G), 조합(Alt + X), 편집(Alt + C), 기록(Alt + S), 생산 팝업(Alt + V)으로 바로 이동할 수 있어요.'),
                            },
                            {
                                title: t('workbench.guide.step2Title', '편집 시트와 생산 팝업 자리'),
                                description: t('workbench.guide.step2Desc', '오른쪽 편집 시트는 앱 최하단까지 늘어나고, 대기열 바와 단축키 안내 줄은 시트 왼쪽 경계에서 멈춰요.'),
                            },
                            {
                                title: t('workbench.guide.step3Title', '단계별 기능 연결'),
                                description: t('workbench.guide.step3Desc', '3단계 데이터 모델과 4단계 이미지 색인을 거쳐 5~8단계에서 씬·갤러리·편집·생성이 채워져요.'),
                            },
                        ]}
                    />

                    <div className="flex justify-center pt-2">
                        <Pager page={demoPage} pages={3} onPageChange={setDemoPage} zoneId="gallery" />
                    </div>
                </div>

                <GuideOverlay
                    overlay
                    open={guideOpen}
                    title={t('workbench.guide.imagesOverlayTitle', '진행 순서 안내')}
                    steps={[
                        {
                            title: t('workbench.guide.step1Title', '블록 이동 단축키'),
                            description: t('workbench.guide.step1Desc', 'Alt + A/G/X/C/S/V로 블록 사이를 이동하고 Esc로 돌아와요.'),
                        },
                        {
                            title: t('workbench.guide.step2Title', '페이지 넘김'),
                            description: t('workbench.guide.pagerDesc', '가운데 목록에서 Ctrl + ← · Ctrl + →로 페이지를 넘겨요.'),
                        },
                    ]}
                />
            </main>

            <section
                ref={historyRef}
                tabIndex={-1}
                data-block="history"
                data-open={historyOpen ? 'true' : undefined}
                className="flex-col bg-surface-view p-4"
                aria-label={t('workbench.blocks.history', '기록')}
            >
                <ZoneHead
                    title={t('workbench.blocks.history', '기록')}
                    zoneId="history"
                    slot="side"
                    actions={(
                        <button
                            type="button"
                            className="nb-act"
                            onClick={handleCloseHistory}
                            aria-label={t('common.close', '닫기')}
                        >
                            <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                    )}
                />
                <p className="mt-4 text-sm text-muted-foreground">
                    {t('workbench.placeholders.history', '생성 기록 뷰어 자리는 5~6단계에서 채워져요.')}
                </p>
            </section>

            <section
                ref={productionRef}
                tabIndex={-1}
                data-block="production"
                data-open={productionOpen ? 'true' : undefined}
                className="nb-production-popup p-5"
                aria-label={t('workbench.blocks.production', '생산 팝업')}
            >
                <ZoneHead
                    title={t('workbench.blocks.production', '생산 팝업')}
                    zoneId="production"
                    slot="bottom"
                    actions={(
                        <button
                            type="button"
                            className="nb-act"
                            onClick={handleCloseProduction}
                            aria-label={t('common.close', '닫기')}
                        >
                            <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                    )}
                />
                <p className="mt-4 text-sm text-muted-foreground">
                    {t('workbench.placeholders.production', '대량 생산 세팅과 진행 보기는 8단계에서 채워져요. 편집 시트를 열면 시트 폭만큼 비켜서고, 1200px 이하에서는 편집 시트가 팝업 위에 떠요.')}
                </p>
            </section>

            <aside
                data-block="sheet"
                data-open={sheetOpen ? 'true' : undefined}
                className="nb-sheet"
                aria-label={t('workbench.blocks.sheet', '편집 시트')}
            >
                <SplitHandle
                    axis="vertical"
                    edge="right"
                    targetSelector='[data-block="sheet"]'
                    cssVar="--sheet-set"
                    onCommit={size => setSplitSize('sheetWidth', size)}
                    ariaLabel={t('workbench.split.sheet', '편집 시트 너비 조절')}
                />
                <div className="flex items-center gap-3 border-b border-border/60 px-6 py-3.5">
                    <ZoneHead
                        title={t('workbench.blocks.sheet', '편집 시트')}
                        zoneId="editor"
                        slot="edit"
                        className="flex-1"
                        actions={(
                            <button
                                type="button"
                                className="nb-act"
                                onClick={handleCloseSheet}
                                aria-label={t('common.close', '닫기')}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        )}
                    />
                </div>
                <section
                    ref={boardRef}
                    tabIndex={-1}
                    data-block="board"
                    className="border-b border-border/60 px-6 py-3"
                    aria-label={t('workbench.blocks.board', '조합')}
                >
                    <ZoneHead title={t('workbench.blocks.board', '조합')} zoneId="board" slot="board" />
                </section>
                <div
                    ref={editorRef}
                    tabIndex={-1}
                    data-block="editor"
                    className="flex-1 overflow-y-auto px-6 py-5"
                    aria-label={t('workbench.blocks.editor', '편집')}
                >
                    <p className="text-sm text-muted-foreground">
                        {t('workbench.placeholders.editor', '5단계 씬 편집(1 프롬프트 ~ 5 생성)과 7단계 캐릭터 편집이 이 자리에 들어와요.')}
                    </p>
                </div>
            </aside>
        </div>
    )
}

export function PresetsShellSlot() {
    const { t } = useTranslation()
    const leftRef = useRef<HTMLElement | null>(null)
    const mainRef = useRef<HTMLElement | null>(null)
    const sideRef = useRef<HTMLElement | null>(null)

    useFocusZone({ id: 'lib-folders', title: t('workbench.blocks.folders', '폴더'), slot: 'left', page: 'presets', ref: leftRef })
    useFocusZone({ id: 'lib-list', title: t('nav.presets', '프리셋'), slot: 'main', page: 'presets', home: true, ref: mainRef })
    useFocusZone({ id: 'lib-edit', title: t('workbench.blocks.editor', '편집'), slot: 'edit', page: 'presets', ref: sideRef })

    return (
        <PageFrame columns={3}>
            <PageLeft blockId="lib-folders" elementRef={leftRef}>
                <div className="px-2">
                    <ZoneHead title={t('workbench.blocks.folders', '폴더')} zoneId="lib-folders" slot="left" />
                </div>
            </PageLeft>
            <PageMain blockId="lib-list" elementRef={mainRef}>
                <div className="nb-pg-head">
                    <ZoneHead title={t('nav.presets', '프리셋')} zoneId="lib-list" slot="main" />
                </div>
                <div className="nb-pg-body">
                    <p className="text-sm text-muted-foreground">
                        {t('workbench.placeholders.presets', '프리셋 화면은 7단계에서 채워져요.')}
                    </p>
                </div>
            </PageMain>
            <PageSide blockId="lib-edit" elementRef={sideRef}>
                <ZoneHead title={t('workbench.blocks.editor', '편집')} zoneId="lib-edit" slot="edit" />
            </PageSide>
        </PageFrame>
    )
}

export function CharactersShellSlot() {
    const { t } = useTranslation()
    const leftRef = useRef<HTMLElement | null>(null)
    const mainRef = useRef<HTMLElement | null>(null)
    const sideRef = useRef<HTMLElement | null>(null)

    useFocusZone({ id: 'lib-folders', title: t('workbench.blocks.folders', '폴더'), slot: 'left', page: 'characters', ref: leftRef })
    useFocusZone({ id: 'lib-list', title: t('nav.characters', '캐릭터'), slot: 'main', page: 'characters', home: true, ref: mainRef })
    useFocusZone({ id: 'lib-edit', title: t('workbench.blocks.editor', '편집'), slot: 'edit', page: 'characters', ref: sideRef })

    return (
        <PageFrame columns={3}>
            <PageLeft blockId="lib-folders" elementRef={leftRef}>
                <div className="px-2">
                    <ZoneHead title={t('workbench.blocks.folders', '폴더')} zoneId="lib-folders" slot="left" />
                </div>
            </PageLeft>
            <PageMain blockId="lib-list" elementRef={mainRef}>
                <div className="nb-pg-head">
                    <ZoneHead title={t('nav.characters', '캐릭터')} zoneId="lib-list" slot="main" />
                </div>
                <div className="nb-pg-body">
                    <p className="text-sm text-muted-foreground">
                        {t('workbench.placeholders.characters', '캐릭터 화면은 7단계에서 채워져요.')}
                    </p>
                </div>
            </PageMain>
            <PageSide blockId="lib-edit" elementRef={sideRef}>
                <ZoneHead title={t('workbench.blocks.editor', '편집')} zoneId="lib-edit" slot="edit" />
            </PageSide>
        </PageFrame>
    )
}
