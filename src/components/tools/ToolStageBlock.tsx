import { useCallback, useEffect, useRef, useState } from 'react'
import {
    Download,
    Eraser,
    FolderOpen,
    HelpCircle,
    Images,
    Paintbrush,
    Trash2,
    Undo2,
} from 'lucide-react'
import {
    computeCanvasExpansionLayout,
    hasCanvasExpansion,
    NAI_GRID_UNIT,
    type LogicalMaskGrid,
} from '@/domain/smart-tools/inpaint-geometry'
import type {
    SmartToolCanvasExpand,
    SmartToolDefinition,
    SmartToolStageView,
    SmartToolTrailStep,
} from '@/domain/smart-tools/types'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { OverflowItem, OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface RecentToolImageItem {
    readonly id: string
    readonly name: string
    readonly thumbUrl: string
    readonly fullSrc: string
}

export interface ToolStageBlockProps {
    readonly tool: SmartToolDefinition
    readonly trail: readonly SmartToolTrailStep[]
    readonly activeStepIndex: number
    readonly activeStep: SmartToolTrailStep | null
    readonly stageView: SmartToolStageView
    readonly helpOpen: boolean
    readonly busyLabel: string | null
    readonly recentImages: readonly RecentToolImageItem[]
    readonly maskGrid: LogicalMaskGrid | null
    readonly maskPaintedCount: number
    readonly canUndoMask: boolean
    readonly brushSize: number
    readonly eraserMode: boolean
    readonly inpaintExpand: SmartToolCanvasExpand
    readonly onViewChange: (view: SmartToolStageView) => void
    readonly onCycleView: () => void
    readonly onToggleHelp: () => void
    readonly onCloseHelp: () => boolean
    readonly onOpenFile: (file: File) => void
    readonly onOpenRecent: (item: RecentToolImageItem) => void
    readonly onSaveActive: () => void
    readonly onStepTrail: (delta: -1 | 1) => void
    readonly onSelectVariant: (variantId: string) => void
    readonly onRunTool: () => void
    readonly onAdjustBrush: (deltaPx: number) => void
    readonly onToggleEraser: (next: boolean) => void
    readonly onBeginMaskStroke: () => void
    readonly onPaintMaskSegment: (
        startGx: number,
        startGy: number,
        endGx: number,
        endGy: number,
        brushPx: number,
        erase: boolean,
    ) => void
    readonly onUndoMask: () => void
    readonly onClearMask: () => void
}

const GUIDE_STEPS: readonly { readonly title: string; readonly desc: string }[] = [
    { title: '이미지 열기', desc: '열기(Ctrl+O)로 파일을 고르거나 작업대에 끌어다 놓아요. 위의 최근 생성 이미지는 ← →로 고르고 Enter로 열어요.' },
    { title: '도구 고르기', desc: '왼쪽 도구(Alt+A)에서 ↑ ↓로 13개 도구 중 하나를 고르고 Enter로 옵션에 들어가요. Anlas는 비용이 드는 도구, 외부 표시는 외부 서버 전송 도구예요.' },
    { title: '옵션 정하고 실행', desc: '오른쪽 옵션(Alt+S)에서 값을 정하고 실행(Enter)을 눌러요. Inpainting과 모자이크는 먼저 작업대 그림에 붓으로 칠해요.' },
    { title: '전후 비교', desc: '작업대(Alt+G)에서 C로 나란히 · 결과 · 원본을 바꿔 보며 비교해요. 배경 제거는 Blend · Masked · Generated 3종을 바로 넘겨 볼 수 있어요.' },
    { title: '자동 저장과 이어 가기', desc: '결과는 도구 폴더에 메타데이터와 함께 자동 저장·색인돼요. 아래 거쳐 온 길(Alt+V)에서 앞 단계로 돌아가 다른 도구를 이어 쓸 수 있어요.' },
]

function renderLogicalMaskOverlay(canvas: HTMLCanvasElement, grid: LogicalMaskGrid): void {
    if (canvas.width !== grid.width || canvas.height !== grid.height) {
        canvas.width = grid.width
        canvas.height = grid.height
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const computedColor = getComputedStyle(canvas).color
    ctx.fillStyle = computedColor || 'currentColor'
    ctx.globalAlpha = 0.52
    for (let r = 0; r < grid.rows; r += 1) {
        const rowOff = r * grid.cols
        for (let c = 0; c < grid.cols; c += 1) {
            if (grid.cells[rowOff + c] !== 0) {
                ctx.fillRect(c * NAI_GRID_UNIT, r * NAI_GRID_UNIT, NAI_GRID_UNIT, NAI_GRID_UNIT)
            }
        }
    }
    ctx.globalAlpha = 1
}

export function ToolStageBlock({
    tool,
    trail,
    activeStepIndex,
    activeStep,
    stageView,
    helpOpen,
    busyLabel,
    recentImages,
    maskGrid,
    maskPaintedCount,
    canUndoMask,
    brushSize,
    eraserMode,
    inpaintExpand,
    onViewChange,
    onCycleView,
    onToggleHelp,
    onCloseHelp,
    onOpenFile,
    onOpenRecent,
    onSaveActive,
    onStepTrail,
    onSelectVariant,
    onRunTool,
    onAdjustBrush,
    onToggleEraser,
    onBeginMaskStroke,
    onPaintMaskSegment,
    onUndoMask,
    onClearMask,
}: ToolStageBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const maskCanvasRef = useRef<HTMLCanvasElement | null>(null)
    const activePointerIdRef = useRef<number | null>(null)
    const lastGridCellRef = useRef<{ readonly gx: number; readonly gy: number } | null>(null)
    const [recentCursor, setRecentCursor] = useState(0)
    const [dragOver, setDragOver] = useState(false)
    const [recentDrawerOpen, setRecentDrawerOpen] = useState(false)

    const isEmpty = !activeStep

    useEffect(() => {
        if (!activeStep) setRecentDrawerOpen(false)
    }, [activeStep])
    const isPainting = tool.paintable && Boolean(activeStep) && stageView !== 'source'
    const showOutpaintPreview = tool.id === 'inpaint'
        && Boolean(activeStep)
        && stageView !== 'source'
        && hasCanvasExpansion(inpaintExpand)

    const expansionLayout = activeStep && showOutpaintPreview
        ? computeCanvasExpansionLayout(activeStep.width, activeStep.height, inpaintExpand)
        : null

    // Repaint logical 8px mask grid onto display canvas cleanly whenever mask or preview mount state changes.
    useEffect(() => {
        const canvas = maskCanvasRef.current
        if (!canvas || !maskGrid || !isPainting || showOutpaintPreview) return
        renderLogicalMaskOverlay(canvas, maskGrid)
    }, [maskGrid, maskPaintedCount, isPainting, showOutpaintPreview, stageView, activeStep?.id])

    useEffect(() => {
        setRecentCursor(prev => Math.max(0, Math.min(Math.max(0, recentImages.length - 1), prev)))
    }, [recentImages.length])

    const focusStage = useCallback(() => {
        bodyRef.current?.focus()
    }, [])

    const triggerFilePicker = useCallback(() => {
        fileInputRef.current?.click()
    }, [])

    useFocusZone({
        id: 'tool-stage',
        title: '작업대',
        slot: 'main',
        page: 'tools',
        home: true,
        ref: blockRef,
        onFocus: focusStage,
        canLeave: () => true,
        onLeave: () => {
            if (activeStep && helpOpen) {
                return onCloseHelp()
            }
            workbenchFocusRegistry.goToZone('tool-list', false)
            return true
        },
    })

    // Stage-scoped Ctrl+O and Ctrl+S (matching keymap blockId: 'tool-stage').
    useWorkbenchAction({
        actionId: 'tools.openImage',
        blockId: 'tool-stage',
        page: 'tools',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            triggerFilePicker()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'tools.saveImage',
        blockId: 'tool-stage',
        page: 'tools',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onSaveActive()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'global.help',
        blockId: '*',
        page: 'tools',
        when: () => !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onToggleHelp()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'tools.compareView',
        blockId: 'tool-stage',
        page: 'tools',
        when: () => Boolean(activeStep) && !helpOpen && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onCycleView()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'tools.brushSmaller',
        blockId: 'tool-stage',
        page: 'tools',
        when: () => tool.paintable && Boolean(activeStep) && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onAdjustBrush(-8)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'tools.brushLarger',
        blockId: 'tool-stage',
        page: 'tools',
        when: () => tool.paintable && Boolean(activeStep) && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onAdjustBrush(8)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'tools.clearMask',
        blockId: 'tool-stage',
        page: 'tools',
        when: () => tool.paintable && Boolean(activeStep) && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onClearMask()
            return true
        },
    })

    const pointerToGrid = (event: React.PointerEvent<HTMLCanvasElement>): { gx: number; gy: number } | null => {
        const canvas = maskCanvasRef.current
        if (!canvas || !maskGrid) return null
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return null
        const px = ((event.clientX - rect.left) / rect.width) * maskGrid.width
        const py = ((event.clientY - rect.top) / rect.height) * maskGrid.height
        return {
            gx: Math.max(0, Math.min(maskGrid.cols - 1, Math.floor(px / NAI_GRID_UNIT))),
            gy: Math.max(0, Math.min(maskGrid.rows - 1, Math.floor(py / NAI_GRID_UNIT))),
        }
    }

    const handleCanvasPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (busyLabel || !maskGrid) return
        if (activePointerIdRef.current !== null || (event.pointerType === 'mouse' && event.button !== 0)) return
        const cell = pointerToGrid(event)
        if (!cell) return
        event.preventDefault()
        activePointerIdRef.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        onBeginMaskStroke()
        lastGridCellRef.current = cell
        onPaintMaskSegment(cell.gx, cell.gy, cell.gx, cell.gy, brushSize, tool.id === 'inpaint' && eraserMode)
    }

    const handleCanvasPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (busyLabel || activePointerIdRef.current !== event.pointerId || !lastGridCellRef.current) return
        const cell = pointerToGrid(event)
        if (!cell) return
        event.preventDefault()
        if (cell.gx !== lastGridCellRef.current.gx || cell.gy !== lastGridCellRef.current.gy) {
            onPaintMaskSegment(
                lastGridCellRef.current.gx,
                lastGridCellRef.current.gy,
                cell.gx,
                cell.gy,
                brushSize,
                tool.id === 'inpaint' && eraserMode,
            )
            lastGridCellRef.current = cell
        }
    }

    const handleCanvasPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (activePointerIdRef.current !== event.pointerId) return
        activePointerIdRef.current = null
        lastGridCellRef.current = null
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
        }
    }

    const handleBodyKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        const interactiveTarget = event.target instanceof Element
            ? event.target.closest('input, textarea, select, button, a, [role="button"]')
            : null
        if (interactiveTarget) return

        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            const delta = event.key === 'ArrowRight' ? 1 : -1
            if (activeStep) {
                if (!helpOpen) onStepTrail(delta)
            } else if (recentImages.length > 0) {
                setRecentCursor(prev => Math.max(0, Math.min(recentImages.length - 1, prev + delta)))
            }
            return
        }

        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            if (activeStep) {
                if (!helpOpen) onRunTool()
            } else if (recentImages[recentCursor]) {
                onOpenRecent(recentImages[recentCursor])
            } else {
                triggerFilePicker()
            }
        }
    }

    const handleDragOver = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        if (!dragOver) setDragOver(true)
    }

    const handleDragLeave = (event: React.DragEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setDragOver(false)
    }

    const handleDrop = (event: React.DragEvent<HTMLElement>) => {
        setDragOver(false)
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        const file = event.dataTransfer.files[0]
        if (file) onOpenFile(file)
    }

    const renderFigure = (step: SmartToolTrailStep, caption: string, allowPaint: boolean) => {
        const useExpandPreview = allowPaint && showOutpaintPreview && expansionLayout
        const figW = useExpandPreview ? expansionLayout.sendWidth : step.width
        const figH = useExpandPreview ? expansionLayout.sendHeight : step.height
        const ratio = figW / Math.max(1, figH)
        const displayCaption = useExpandPreview && caption === '원본' ? '확장 미리보기' : caption

        return (
            <figure>
                <figcaption>
                    <b>{displayCaption}</b>
                    <span className="tabular-nums text-xs">
                        {figW}×{figH}
                        {useExpandPreview ? ` (원본 ${step.width}×${step.height})` : ''}
                    </span>
                </figcaption>
                <div className="nb-tool-stage-cell">
                    <div
                        className="nb-tool-stage-shot"
                        style={{ ['--ratio' as string]: String(ratio) }}
                    >
                        {useExpandPreview ? (
                            <div
                                className="nb-tool-expand-inner"
                                style={{
                                    left: `${(expansionLayout.offsetX / expansionLayout.sendWidth) * 100}%`,
                                    top: `${(expansionLayout.offsetY / expansionLayout.sendHeight) * 100}%`,
                                    width: `${(expansionLayout.drawWidth / expansionLayout.sendWidth) * 100}%`,
                                    height: `${(expansionLayout.drawHeight / expansionLayout.sendHeight) * 100}%`,
                                }}
                            >
                                <img src={step.src} alt={caption} />
                            </div>
                        ) : (
                            <img
                                src={step.src}
                                alt={caption}
                                data-pixelated={step.toolId === 'pixel-snap' ? 'true' : undefined}
                            />
                        )}
                        {allowPaint && isPainting && !useExpandPreview && (
                            <canvas
                                ref={maskCanvasRef}
                                className="text-primary"
                                aria-label="마스크 칠 캔버스"
                                onPointerDown={handleCanvasPointerDown}
                                onPointerMove={handleCanvasPointerMove}
                                onPointerUp={handleCanvasPointerUp}
                                onPointerCancel={handleCanvasPointerUp}
                                onLostPointerCapture={handleCanvasPointerUp}
                            />
                        )}
                    </div>
                </div>
            </figure>
        )
    }

    const beforeStep = activeStep ? (trail[activeStep.fromIndex] ?? trail[0] ?? activeStep) : null
    const variants = activeStep?.variants ?? []

    return (
        <main
            ref={blockRef}
            data-block="tool-stage"
            data-guide-empty={isEmpty ? 'true' : undefined}
            className="nb-tool-stage"
            aria-label="스마트 툴 작업대"
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) onOpenFile(file)
                    e.currentTarget.value = ''
                }}
            />

            <header className="nb-tool-stage-head">
                <ZoneHead title="작업대" zoneId="tool-stage" slot="main" />
                <button
                    type="button"
                    tabIndex={-1}
                    className="nb-act min-h-7 px-2 text-xs"
                    data-current={helpOpen || isEmpty ? 'true' : undefined}
                    aria-label="스마트 툴 진행 순서 안내"
                    onClick={onToggleHelp}
                >
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <ShortcutBadge actionId="global.help" />
                </button>

                {activeStep && (
                    <>
                        <b className="nb-tool-stage-name" title={activeStep.name}>{activeStep.name}</b>
                        <span className="nb-tool-stage-size">
                            {activeStep.width}×{activeStep.height}
                        </span>
                    </>
                )}

                <OverflowRow label="작업대">
                    {variants.length > 1 && activeStep?.activeVariantId && (
                        <SwitchControl<string>
                            ariaLabel="배경 제거 결과 선택"
                            value={activeStep.activeVariantId}
                            onChange={onSelectVariant}
                            options={variants.map(v => ({ value: v.id, label: v.label }))}
                        />
                    )}

                    {activeStep && (
                        <SwitchControl<SmartToolStageView>
                            ariaLabel="작업대 보기 방식"
                            value={stageView}
                            onChange={onViewChange}
                            actionId="tools.compareView"
                            zoneOnly="tool-stage"
                            options={[
                                { value: 'side', label: '나란히' },
                                { value: 'after', label: '결과' },
                                { value: 'source', label: '원본' },
                            ]}
                        />
                    )}

                    {activeStep && recentImages.length > 0 && (
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act text-xs"
                            data-current={recentDrawerOpen ? 'true' : undefined}
                            aria-expanded={recentDrawerOpen}
                            onClick={() => setRecentDrawerOpen(prev => !prev)}
                        >
                            <Images className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>최근</span>
                        </button>
                    )}

                    <OverflowItem key="open" keep={3}>
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act text-xs"
                            onClick={triggerFilePicker}
                        >
                            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>열기</span>
                            <ShortcutBadge actionId="tools.openImage" />
                        </button>
                    </OverflowItem>

                    <OverflowItem key="save" keep={4}>
                        <button
                            type="button"
                            tabIndex={-1}
                            className="nb-act text-xs"
                            disabled={!activeStep}
                            onClick={onSaveActive}
                        >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>저장</span>
                            <ShortcutBadge actionId="tools.saveImage" />
                        </button>
                    </OverflowItem>
                </OverflowRow>
            </header>

            {activeStep && recentDrawerOpen && recentImages.length > 0 && (
                <div className="nb-tool-recent-bar" aria-label="최근 이미지 빠른 전환">
                    {recentImages.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            className="nb-tool-recent-chip"
                            title={`${item.name} 열기`}
                            onClick={() => {
                                setRecentDrawerOpen(false)
                                onOpenRecent(item)
                            }}
                        >
                            <img src={item.thumbUrl} alt={item.name} loading="lazy" />
                        </button>
                    ))}
                </div>
            )}

            <div
                ref={bodyRef}
                tabIndex={0}
                className="nb-tool-stage-body"
                onKeyDown={handleBodyKeyDown}
            >
                {isEmpty ? (
                    <>
                        {recentImages.length > 0 && (
                            <section className="nb-tool-recent" aria-label="최근 생성 이미지">
                                <h3>최근 생성 이미지</h3>
                                <div className="nb-tool-recent-grid">
                                    {recentImages.map((item, idx) => (
                                        <button
                                            key={item.id}
                                            type="button"
                                            tabIndex={-1}
                                            className="nb-tool-recent-btn"
                                            data-cursor={idx === recentCursor ? 'true' : undefined}
                                            title={`${item.name} 열기`}
                                            onClick={() => {
                                                setRecentCursor(idx)
                                                onOpenRecent(item)
                                            }}
                                        >
                                            <img src={item.thumbUrl} alt={item.name} loading="lazy" />
                                        </button>
                                    ))}
                                </div>
                            </section>
                        )}
                        <section className="nb-tool-guide" aria-label="스마트 툴 쓰는 순서">
                            <h3>스마트 툴 쓰는 순서</h3>
                            <ol>
                                {GUIDE_STEPS.map((g, idx) => (
                                    <li key={g.title}>
                                        <span className="nb-tool-guide-num">{idx + 1}</span>
                                        <div>
                                            <strong className="font-semibold text-foreground">{g.title}</strong>
                                            <span className="ml-2">{g.desc}</span>
                                        </div>
                                    </li>
                                ))}
                            </ol>
                        </section>
                    </>
                ) : (
                    <>
                        <div className="nb-tool-stage-view" data-view={stageView}>
                            {stageView === 'side' && activeStepIndex > 0 && beforeStep ? (
                                <>
                                    {renderFigure(beforeStep, `${beforeStep.label} (이전)`, false)}
                                    {renderFigure(
                                        activeStep,
                                        variants.length > 1
                                            ? `${activeStep.label} · ${variants.find(v => v.id === activeStep.activeVariantId)?.label ?? ''}`
                                            : activeStep.label,
                                        true,
                                    )}
                                </>
                            ) : stageView === 'source' && trail[0] ? (
                                renderFigure(trail[0], '원본', false)
                            ) : (
                                renderFigure(
                                    activeStep,
                                    variants.length > 1
                                        ? `${activeStep.label} · ${variants.find(v => v.id === activeStep.activeVariantId)?.label ?? ''}`
                                        : activeStep.label,
                                    true,
                                )
                            )}
                        </div>

                        <div className="nb-tool-stage-bar">
                            {busyLabel ? (
                                <span className="font-semibold text-primary">{busyLabel}</span>
                            ) : showOutpaintPreview && expansionLayout ? (
                                <span>
                                    캔버스 확장 미리보기 · 바깥 격자 영역이 자동으로 채워져요 ({expansionLayout.sendWidth}×{expansionLayout.sendHeight})
                                </span>
                            ) : isPainting ? (
                                <>
                                    <span>
                                        그림 위에 붓으로 칠해요 · 크기 {brushSize}px
                                        {maskPaintedCount > 0 ? ` · 칠한 칸 ${maskPaintedCount}개` : ''}
                                    </span>
                                    <div className="inline-flex items-center gap-1">
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            className="nb-act min-h-7 px-2 text-xs tabular-nums"
                                            aria-label="붓 크기 줄이기"
                                            onClick={() => onAdjustBrush(-8)}
                                        >
                                            −
                                        </button>
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            className="nb-act min-h-7 px-2 text-xs tabular-nums"
                                            aria-label="붓 크기 늘리기"
                                            onClick={() => onAdjustBrush(8)}
                                        >
                                            ＋
                                        </button>
                                    </div>
                                    <ShortcutBadge actionId="tools.brushSmaller" zoneOnly="tool-stage" />
                                    <ShortcutBadge actionId="tools.brushLarger" zoneOnly="tool-stage" />
                                    {tool.id === 'inpaint' && (
                                        <div className="inline-flex items-center gap-1">
                                            <button
                                                type="button"
                                                tabIndex={-1}
                                                className="nb-act min-h-7 px-2 text-xs"
                                                data-current={!eraserMode ? 'true' : undefined}
                                                onClick={() => onToggleEraser(false)}
                                            >
                                                <Paintbrush className="h-3.5 w-3.5" aria-hidden="true" />
                                                <span>붓</span>
                                            </button>
                                            <button
                                                type="button"
                                                tabIndex={-1}
                                                className="nb-act min-h-7 px-2 text-xs"
                                                data-current={eraserMode ? 'true' : undefined}
                                                onClick={() => onToggleEraser(true)}
                                            >
                                                <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                                                <span>지우개</span>
                                            </button>
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        className="nb-act min-h-7 px-2 text-xs"
                                        disabled={!canUndoMask}
                                        onClick={onUndoMask}
                                    >
                                        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>취소</span>
                                    </button>
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        className="nb-act min-h-7 px-2 text-xs"
                                        disabled={maskPaintedCount === 0}
                                        onClick={onClearMask}
                                    >
                                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>칠 지우기</span>
                                        <ShortcutBadge actionId="tools.clearMask" zoneOnly="tool-stage" />
                                    </button>
                                </>
                            ) : null}
                        </div>
                    </>
                )}

                {activeStep && helpOpen && (
                    <div
                        className="nb-tool-guide-overlay"
                        role="dialog"
                        aria-label="스마트 툴 쓰는 순서"
                        onClick={() => onCloseHelp()}
                    >
                        <div className="nb-tool-guide" onClick={e => e.stopPropagation()}>
                            <div className="flex items-center justify-between gap-4">
                                <h3>스마트 툴 쓰는 순서</h3>
                                <button
                                    type="button"
                                    className="nb-act min-h-8 px-2.5 text-xs"
                                    onClick={() => onCloseHelp()}
                                >
                                    닫기 <kbd className="nb-kbd">Esc</kbd>
                                </button>
                            </div>
                            <ol>
                                {GUIDE_STEPS.map((g, idx) => (
                                    <li key={g.title}>
                                        <span className="nb-tool-guide-num">{idx + 1}</span>
                                        <div>
                                            <strong className="font-semibold text-foreground">{g.title}</strong>
                                            <span className="ml-2">{g.desc}</span>
                                        </div>
                                    </li>
                                ))}
                            </ol>
                        </div>
                    </div>
                )}

                {dragOver && (
                    <div className="nb-tool-drop-cover" aria-hidden="true">
                        <div className="text-center">
                            <p className="text-base font-semibold text-foreground">여기에 이미지를 놓아 열기</p>
                            <p className="mt-1 text-xs text-muted-foreground">PNG, JPG, WEBP 지원</p>
                        </div>
                    </div>
                )}
            </div>
        </main>
    )
}
