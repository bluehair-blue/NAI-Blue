import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Eye, History, Image as ImageIcon, Play, Sliders, Wrench } from 'lucide-react'
import '@/styles/smart-tools.css'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import { THUMB_TIER_SM } from '@/domain/image-index/types'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { getSmartToolDef } from '@/domain/smart-tools/catalog'
import type { SmartToolId, SmartToolOptionsById } from '@/domain/smart-tools/types'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { MobileFloatingRemote, type MobileRemoteAction } from '@/components/mobile/MobileFloatingRemote'
import { ToolListBlock } from '@/components/tools/ToolListBlock'
import { ToolOptionsBlock } from '@/components/tools/ToolOptionsBlock'
import { ToolStageBlock, type RecentToolImageItem } from '@/components/tools/ToolStageBlock'
import { ToolTrailBlock } from '@/components/tools/ToolTrailBlock'
import { useSmartToolsRuntime } from '@/hooks/useSmartToolsRuntime'
import { toast } from '@/lib/toast'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { REMOTE_IMAGE_PROCESSING_POLICY_VERSION } from '@/services/privacy/remote-image-processing'
import { subscribeImageIndexChanges } from '@/services/workbench/image-index-events'
import { ensureMockWorkbenchLoaded } from '@/services/workbench/mock-workbench-store'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useToolsStore } from '@/stores/tools-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

type MobileToolsTab = 'list' | 'stage' | 'options' | 'trail'

const MOBILE_TOOLS_TABS: readonly { readonly id: MobileToolsTab; readonly label: string }[] = [
    { id: 'list', label: '도구' },
    { id: 'stage', label: '작업대' },
    { id: 'options', label: '옵션' },
    { id: 'trail', label: '거쳐 온 길' },
]

function isNarrowViewport(): boolean {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(max-width: 900px)').matches
    }
    return window.innerWidth <= 900
}

export default function ToolsMode() {
    const backend = useWorkbenchBackend()
    const isMock = backend.mode === 'mock'
    const { runtime, snapshot } = useSmartToolsRuntime()

    const selectedToolId = useToolsStore(s => s.selectedToolId)
    const toolOptions = useToolsStore(s => s.toolOptions)
    const patchToolOptions = useToolsStore(s => s.patchToolOptions)
    const activeImageSeq = useToolsStore(s => s.activeImageSeq)

    const remoteConsentVersion = useSettingsStore(s => s.remoteImageProcessingConsentVersion)
    const setRemoteConsentVersion = useSettingsStore(s => s.setRemoteImageProcessingConsentVersion)
    const remoteConsentAccepted = remoteConsentVersion >= REMOTE_IMAGE_PROCESSING_POLICY_VERSION

    const activeToken = useAuthStore(s => s.getActiveTokens()[0]?.token ?? '')
    const isOpus = useAuthStore(selectActiveCredentialsAreOpus)
    const v5Allowance = useAuthStore(selectV5OpusAllowanceAvailable)

    const [recentImages, setRecentImages] = useState<readonly RecentToolImageItem[]>([])
    const [indexRevision, setIndexRevision] = useState(0)
    const [mobileTab, setMobileTab] = useState<MobileToolsTab>('stage')
    const prevTrailLengthRef = useRef(snapshot.trail.length)

    // Register 3-column workbench chrome offset cleanly while Smart Tools is mounted.
    useEffect(() => {
        const shell = useWorkbenchShellStore.getState()
        const unmountLeft = shell.mountLeftPane()
        const unmountSide = shell.mountSidePane()
        return () => {
            unmountLeft()
            unmountSide()
        }
    }, [])

    // Subscribe to runtime notices (toast notifications).
    useEffect(() => {
        return runtime.subscribeNotices(notice => {
            toast({
                title: notice.title,
                description: notice.description,
                variant: notice.variant,
            })
        })
    }, [runtime])

    // Consume incoming image handoff sent from Images right-click menu or History.
    useEffect(() => {
        void runtime.consumeIncomingHandoffIfNeeded()
    }, [runtime, activeImageSeq])

    // Subscribe to image index changes to keep the empty-stage recent images strip fresh.
    useEffect(() => {
        return subscribeImageIndexChanges(() => setIndexRevision(v => v + 1))
    }, [])

    // Load top 8 recent generated images for quick open on the empty stage.
    useEffect(() => {
        let cancelled = false
        void (async () => {
            if (isMock) {
                await ensureMockWorkbenchLoaded()
            }
            const index = getRuntimeImageIndex()
            const page = await index.queryPage({
                sortBy: 'created_desc',
                page: 1,
                pageSize: 8,
                excludeHidden: true,
                thumbTier: THUMB_TIER_SM,
            })
            if (cancelled) return

            const hasNativeAsset = isDesktopRuntime || isMobileRuntime
            let rows = page.items
            const missingThumbIds = rows
                .filter(row => !row.thumbUrl && !row.thumbPath)
                .map(row => row.id)
            if (missingThumbIds.length > 0) {
                const ensured = await index.ensureThumbnails(missingThumbIds, THUMB_TIER_SM, 0).catch(() => null)
                if (cancelled) return
                if (ensured && ensured.items.length > 0) {
                    const byId = new Map(ensured.items.map(t => [t.imageId, t]))
                    rows = rows.map(row => {
                        const ready = byId.get(row.id)
                        if (!ready) return row
                        return {
                            ...row,
                            thumbPath: ready.thumbPath ?? row.thumbPath,
                            thumbUrl: ready.thumbUrl ?? row.thumbUrl,
                        }
                    })
                }
            }

            const items: RecentToolImageItem[] = []
            for (const row of rows) {
                const thumb = row.thumbUrl
                    ?? (hasNativeAsset && row.thumbPath ? toNativeAssetUrl(row.thumbPath) : null)
                    ?? (hasNativeAsset && row.filePath && !row.filePath.startsWith('mock://')
                        ? toNativeAssetUrl(row.filePath)
                        : null)
                const full = isMock
                    ? (row.thumbUrl ?? '')
                    : hasNativeAsset && row.filePath && !row.filePath.startsWith('mock://')
                        ? toNativeAssetUrl(row.filePath)
                        : (row.thumbUrl ?? '')
                if (!thumb || !full) continue
                items.push({
                    id: row.id,
                    name: row.fileName,
                    thumbUrl: thumb,
                    fullSrc: full,
                })
            }
            setRecentImages(items)
        })().catch((error) => {
            console.warn('[smart-tools] failed to load recent images:', error)
        })
        return () => { cancelled = true }
    }, [isMock, indexRevision])

    // Keep shortcut legend in sync when tool, active step, or help state changes.
    useEffect(() => {
        workbenchFocusRegistry.notify()
    }, [selectedToolId, snapshot.activeStep?.id, snapshot.helpOpen, snapshot.stageView])

    // Register Smart Tools help guide overlay with Android Back LIFO stack.
    useEffect(() => {
        if (!snapshot.helpOpen) return
        return mobileBackStack.push({
            id: 'tools-guide-overlay',
            kind: 'overlay',
            onClose: () => {
                runtime.closeHelp()
            },
        })
    }, [snapshot.helpOpen, runtime])

    // Reveal the stage automatically on mobile when a new tool output step is produced.
    useEffect(() => {
        if (snapshot.trail.length > prevTrailLengthRef.current && isNarrowViewport()) {
            setMobileTab('stage')
        }
        prevTrailLengthRef.current = snapshot.trail.length
    }, [snapshot.trail.length])

    const activeTool = useMemo(() => getSmartToolDef(selectedToolId), [selectedToolId])

    const quote = useMemo(() => {
        // Explicit dependencies so quote updates immediately on any option, mask, auth, or consent change.
        void selectedToolId
        void toolOptions
        void snapshot.version
        void remoteConsentAccepted
        void activeToken
        void isOpus
        void v5Allowance
        return runtime.computeCurrentQuote(isMock)
    }, [
        runtime,
        isMock,
        selectedToolId,
        toolOptions,
        snapshot.version,
        remoteConsentAccepted,
        activeToken,
        isOpus,
        v5Allowance,
    ])

    const handlePatchOptions = useCallback(<K extends SmartToolId>(
        toolId: K,
        patch: Partial<SmartToolOptionsById[K]>,
    ) => {
        patchToolOptions(toolId, patch)
    }, [patchToolOptions])

    const handleAdjustBrush = useCallback((deltaPx: number) => {
        if (selectedToolId === 'inpaint') {
            const next = Math.max(8, Math.min(200, toolOptions.inpaint.brush + deltaPx))
            patchToolOptions('inpaint', { brush: next })
            toast({ title: `붓 크기 ${next}px` })
        } else if (selectedToolId === 'mosaic') {
            const next = Math.max(8, Math.min(200, toolOptions.mosaic.brush + deltaPx))
            patchToolOptions('mosaic', { brush: next })
            toast({ title: `붓 크기 ${next}px` })
        }
    }, [selectedToolId, toolOptions.inpaint.brush, toolOptions.mosaic.brush, patchToolOptions])

    const handleSelectTool = useCallback((toolId: SmartToolId) => {
        runtime.selectTool(toolId)
        if (isNarrowViewport()) {
            const def = getSmartToolDef(toolId)
            setMobileTab(!snapshot.activeStep || def.paintable ? 'stage' : 'options')
        }
    }, [runtime, snapshot.activeStep])

    const handleOpenRecent = useCallback((item: RecentToolImageItem) => {
        void runtime.openImageSource(item.fullSrc, item.name).then(ok => {
            if (ok) {
                if (isNarrowViewport()) setMobileTab('stage')
                workbenchFocusRegistry.goToZone('tool-stage', false)
            }
        })
    }, [runtime])

    const handleOpenFile = useCallback((file: File) => {
        void runtime.openImageFile(file).then(ok => {
            if (ok) {
                if (isNarrowViewport()) setMobileTab('stage')
                workbenchFocusRegistry.goToZone('tool-stage', false)
            }
        })
    }, [runtime])

    const handleSelectTrailStep = useCallback((idx: number) => {
        runtime.goToStep(idx)
        if (isNarrowViewport()) setMobileTab('stage')
    }, [runtime])

    const remoteBlocks = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'list',
            label: '도구',
            icon: <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobileTab === 'list',
            onTrigger: () => setMobileTab('list'),
        },
        {
            id: 'stage',
            label: '작업대',
            icon: <ImageIcon className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobileTab === 'stage',
            onTrigger: () => setMobileTab('stage'),
        },
        {
            id: 'options',
            label: '옵션',
            icon: <Sliders className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobileTab === 'options',
            onTrigger: () => setMobileTab('options'),
        },
        {
            id: 'trail',
            label: '거쳐 온 길',
            icon: <History className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobileTab === 'trail',
            onTrigger: () => setMobileTab('trail'),
        },
    ], [mobileTab])

    const remoteActions = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'run',
            label: '도구 실행',
            icon: <Play className="h-4 w-4 shrink-0" aria-hidden="true" />,
            disabled: !snapshot.activeStep || Boolean(snapshot.busyLabel),
            onTrigger: () => { void runtime.requestRun(isMock) },
        },
        {
            id: 'compare',
            label: '보기 전환',
            icon: <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />,
            disabled: !snapshot.activeStep,
            onTrigger: () => {
                runtime.cycleStageView()
                setMobileTab('stage')
            },
        },
        {
            id: 'save',
            label: '저장',
            icon: <Download className="h-4 w-4 shrink-0" aria-hidden="true" />,
            disabled: !snapshot.activeStep,
            onTrigger: () => { void runtime.saveActiveStepNow(isMock) },
        },
    ], [snapshot.activeStep, snapshot.busyLabel, runtime, isMock])

    const activeBrushSize = selectedToolId === 'mosaic'
        ? toolOptions.mosaic.brush
        : toolOptions.inpaint.brush

    return (
        <div className="nb-tools-grid" data-local-file-drop="" data-mobile-tab={mobileTab}>
            <nav className="nb-tools-mobile-tabs" role="tablist" aria-label="스마트 툴 영역 전환">
                {MOBILE_TOOLS_TABS.map(tab => {
                    const active = tab.id === mobileTab
                    const countSuffix = tab.id === 'trail' && snapshot.trail.length > 0
                        ? ` ${snapshot.trail.length}`
                        : ''
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            data-current={active ? 'true' : undefined}
                            data-testid={`tools-mobile-tab-${tab.id}`}
                            className="nb-tools-mobile-tab"
                            onClick={() => setMobileTab(tab.id)}
                        >
                            <span>{tab.label}</span>
                            {countSuffix && <span className="nb-tools-mobile-tab-meta">{countSuffix}</span>}
                        </button>
                    )
                })}
            </nav>

            <ToolListBlock
                selectedToolId={selectedToolId}
                isOpus={isOpus}
                onSelectTool={handleSelectTool}
            />

            <ToolStageBlock
                tool={activeTool}
                trail={snapshot.trail}
                activeStepIndex={snapshot.activeStepIndex}
                activeStep={snapshot.activeStep}
                stageView={snapshot.stageView}
                helpOpen={snapshot.helpOpen}
                busyLabel={snapshot.busyLabel}
                recentImages={recentImages}
                maskGrid={snapshot.maskGrid}
                maskPaintedCount={snapshot.maskPaintedCount}
                canUndoMask={snapshot.canUndoMask}
                brushSize={activeBrushSize}
                eraserMode={toolOptions.inpaint.eraser}
                inpaintExpand={toolOptions.inpaint.expand}
                onViewChange={view => runtime.setStageView(view)}
                onCycleView={() => runtime.cycleStageView()}
                onToggleHelp={() => runtime.toggleHelp()}
                onCloseHelp={() => runtime.closeHelp()}
                onOpenFile={handleOpenFile}
                onOpenRecent={handleOpenRecent}
                onSaveActive={() => void runtime.saveActiveStepNow(isMock)}
                onStepTrail={delta => runtime.goToStep(snapshot.activeStepIndex + delta)}
                onSelectVariant={variantId => runtime.selectStepVariant(variantId)}
                onRunTool={() => void runtime.requestRun(isMock)}
                onAdjustBrush={handleAdjustBrush}
                onToggleEraser={eraser => patchToolOptions('inpaint', { eraser })}
                onBeginMaskStroke={() => runtime.beginMaskStroke()}
                onPaintMaskSegment={(sGx, sGy, eGx, eGy, bPx, er) => runtime.paintMaskSegment(sGx, sGy, eGx, eGy, bPx, er)}
                onUndoMask={() => runtime.undoMask()}
                onClearMask={() => runtime.clearMask()}
            />

            <ToolOptionsBlock
                tool={activeTool}
                options={toolOptions}
                quote={quote}
                imageWidth={snapshot.activeStep?.width ?? null}
                imageHeight={snapshot.activeStep?.height ?? null}
                busyLabel={snapshot.busyLabel}
                styleTags={snapshot.styleTags}
                lastDiagnostic={snapshot.lastDiagnostic}
                remoteConsentAccepted={remoteConsentAccepted}
                onRemoteConsentChange={accepted => setRemoteConsentVersion(
                    accepted ? REMOTE_IMAGE_PROCESSING_POLICY_VERSION : 0,
                )}
                onPatchOptions={handlePatchOptions}
                onRun={() => void runtime.requestRun(isMock)}
                onClearDiagnostic={() => runtime.clearLastDiagnostic()}
            />

            <ToolTrailBlock
                trail={snapshot.trail}
                activeStepIndex={snapshot.activeStepIndex}
                onSelectStep={handleSelectTrailStep}
                onDeleteActiveStep={() => runtime.deleteActiveStep()}
            />

            <MobileFloatingRemote
                title="스마트 툴"
                blocks={remoteBlocks}
                actions={remoteActions}
                testId="mobile-remote-tools"
            />

            {snapshot.pendingConsent && (
                <AnlasConsentDialog
                    open
                    title={`${snapshot.pendingConsent.toolName} 예상 Anlas를 확인해 주세요`}
                    description={
                        snapshot.pendingConsent.quote.isUpperBound
                            ? '실행 전 최대 예상 Anlas를 확인해요. 실제 차감은 이보다 적을 수 있어요.'
                            : '실행 전 예상 Anlas를 확인해요. 실행 중에는 취소할 수 없으며 결과는 자동 저장돼요.'
                    }
                    totalAnlas={snapshot.pendingConsent.quote.estimatedAnlas}
                    confirmLabel={`동의하고 ${snapshot.pendingConsent.toolName} 실행`}
                    lines={[
                        {
                            label: '도구',
                            value: snapshot.pendingConsent.toolName,
                        },
                        {
                            label: '송신 해상도',
                            value: `${snapshot.pendingConsent.quote.sendWidth}×${snapshot.pendingConsent.quote.sendHeight}`,
                        },
                        {
                            label: snapshot.pendingConsent.quote.isUpperBound ? '최대 예상 비용' : '예상 비용',
                            value: `${snapshot.pendingConsent.quote.estimatedAnlas.toLocaleString('ko-KR')} Anlas`,
                        },
                    ]}
                    onConfirm={() => void runtime.confirmPendingConsent()}
                    onCancel={() => runtime.dismissPendingConsent()}
                />
            )}
        </div>
    )
}
