/**
 * Module-owned Smart Tools execution runtime & session trail coordinator.
 *
 * Lives outside React component trees so switching tabs mid-request NEVER aborts
 * an in-flight NovelAI call (Decision 10), always saves & indexes paid results
 * immediately on arrival, isolates trail appends by `(trailId, parentStepId)`,
 * and enforces fail-closed Anlas consent before dispatching any paid request.
 */

import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import type { DiagnosticEvent } from '@/domain/diagnostics/types'
import { resolveErrorGuidance } from '@/domain/diagnostics/error-guidance'
import {
    ANLAS_COST_ESTIMATOR_VERSION,
    type AnlasCostConsentSnapshot,
} from '@/domain/queue/anlas-cost-consent'
import { getSmartToolDef } from '@/domain/smart-tools/catalog'
import {
    cloneMaskGrid,
    computeCanvasExpansionLayout,
    countMaskedCells,
    createEmptyMaskGrid,
    fitDimensionsToNaiLimit,
    paintMaskLine,
    type LogicalMaskGrid,
} from '@/domain/smart-tools/inpaint-geometry'
import type {
    SmartToolCostQuote,
    SmartToolId,
    SmartToolImageVariant,
    SmartToolOptionsById,
    SmartToolStageView,
    SmartToolStyleTag,
    SmartToolTrailStep,
} from '@/domain/smart-tools/types'
import { embedNaiBlueParams, type NaiBlueParams } from '@/lib/nai-blue-metadata'
import {
    createNativeDirectory,
    nativePathExists,
    writeNativeBinaryFile,
} from '@/platform/native-file-system'
import { joinNativePath } from '@/platform/native-path'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import {
    getMediaStorageRoot,
    MEDIA_STORAGE_BASE_DIRECTORY,
    shouldUseAbsoluteMediaPath,
} from '@/platform/storage'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { mobileForegroundCoordinator } from '@/services/mobile/mobile-foreground-coordinator'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { NovelAIHttpError } from '@/services/novelai-types'
import {
    SmartToolCostCancelledError,
    SmartToolHttpError,
    smartTools,
    type SmartToolBillingOptions,
} from '@/services/smart-tools'
import {
    applyMosaicWithMask,
    applyPixelSnapToImage,
    compositeFocusedInpaintResult,
    normalizeImageToPng,
    prepareInpaintSubmission,
    readImageDimensions,
    runMockSmartToolTransform,
} from '@/services/smart-tools-canvas'
import { estimateSmartToolQuote } from '@/services/smart-tools-quote'
import { notifyImageIndexChanged } from '@/services/workbench/image-index-events'
import { publishGeneratedArtifact } from '@/stores/artifact-lifecycle-store'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useToolsStore } from '@/stores/tools-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import { timestampFileStem } from '@/domain/image-output/output-naming'
import { REMOTE_IMAGE_PROCESSING_POLICY_VERSION } from '@/services/privacy/remote-image-processing'

export interface PendingSmartToolConsent {
    readonly toolId: SmartToolId
    readonly toolName: string
    readonly quote: SmartToolCostQuote
    readonly trailId: string
    readonly stepId: string
    readonly activeVariantId: string | null
    readonly onApprove: () => Promise<void>
}

interface FrozenExecutionTarget {
    readonly trailId: string
    readonly fromIndex: number
    readonly step: SmartToolTrailStep
    readonly options: SmartToolOptionsById
    readonly maskSnapshot: LogicalMaskGrid | null
}

export interface SmartToolsNotice {
    readonly title: string
    readonly description?: string
    readonly variant?: 'default' | 'destructive' | 'success'
}

export interface SmartToolsRuntimeSnapshot {
    readonly trailId: string
    readonly trail: readonly SmartToolTrailStep[]
    readonly activeStepIndex: number
    readonly activeStep: SmartToolTrailStep | null
    readonly stageView: SmartToolStageView
    readonly helpOpen: boolean
    readonly busyToolId: SmartToolId | null
    readonly busyLabel: string | null
    readonly styleTags: readonly SmartToolStyleTag[] | null
    readonly maskGrid: LogicalMaskGrid | null
    readonly maskPaintedCount: number
    readonly canUndoMask: boolean
    readonly pendingConsent: PendingSmartToolConsent | null
    readonly lastDiagnostic: DiagnosticEvent | null
    readonly version: number
}

const MAX_MASK_UNDO_DEPTH = 25

function makeId(prefix: string): string {
    const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    return `${prefix}-${Date.now().toString(36)}-${rand}`
}

function stripDataUrlPrefix(dataUrl: string): string {
    return dataUrl.replace(/^data:[^,]+,/, '')
}

function decodeBase64ToBytes(base64: string): Uint8Array {
    const binary = globalThis.atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
}

function reportSmartToolError(
    error: unknown,
    operation: string,
    stage: string,
): { readonly event: DiagnosticEvent; readonly description: string } {
    const httpStatus = error instanceof NovelAIHttpError
        ? error.status
        : error instanceof SmartToolHttpError
            ? error.httpStatus
            : undefined
    const correlationId = error instanceof NovelAIHttpError ? (error.correlationId ?? undefined) : undefined
    const event = reportDiagnostic(error, {
        operation,
        stage,
        httpStatus,
        correlationId,
        severity: 'error',
    })
    const guidance = resolveErrorGuidance(event)
    return {
        event,
        description: guidance.cause,
    }
}

function isNativeFsAvailable(): boolean {
    return isDesktopRuntime || isMobileRuntime
}

function classifySmartToolMobileOutcome(error: unknown): 'failed' | 'outcome_unknown' {
    if (error instanceof NovelAIHttpError || error instanceof SmartToolHttpError) {
        return 'failed'
    }
    const msg = error instanceof Error ? error.message : String(error)
    if (/outcome.?unknown|timeout|timed out|abort|failed to fetch|network|econnreset/i.test(msg)) {
        return 'outcome_unknown'
    }
    return 'failed'
}

async function savePngToToolsFolder(
    fileName: string,
    pngBase64: string,
    metadataParams: NaiBlueParams | null,
    isMock: boolean,
): Promise<{ readonly savedPath: string | null; readonly fileSize: number; readonly taggedBase64: string }> {
    const taggedBase64 = metadataParams ? embedNaiBlueParams(pngBase64, metadataParams) : pngBase64
    const bytes = decodeBase64ToBytes(taggedBase64)

    if (isMock) {
        return {
            savedPath: `mock://nai-blue-tools/${fileName}`,
            fileSize: bytes.byteLength,
            taggedBase64,
        }
    }

    if (!isNativeFsAvailable()) {
        throw new Error('네이티브 파일 저장을 사용할 수 없는 환경이에요.')
    }

    const { toolsSavePath, useAbsoluteToolsPath } = useSettingsStore.getState()
    const outputDir = toolsSavePath?.trim() || 'nai-blue-tools'

    if (shouldUseAbsoluteMediaPath(useAbsoluteToolsPath)) {
        const exists = await nativePathExists(outputDir)
        if (!exists) await createNativeDirectory(outputDir, { recursive: true })
        const fullPath = await joinNativePath(outputDir, fileName)
        await writeNativeBinaryFile(fullPath, bytes)
        return { savedPath: fullPath, fileSize: bytes.byteLength, taggedBase64 }
    }

    const exists = await nativePathExists(outputDir, { baseDir: MEDIA_STORAGE_BASE_DIRECTORY })
    if (!exists) await createNativeDirectory(outputDir, { baseDir: MEDIA_STORAGE_BASE_DIRECTORY })
    await writeNativeBinaryFile(`${outputDir}/${fileName}`, bytes, { baseDir: MEDIA_STORAGE_BASE_DIRECTORY })
    const fullPath = await joinNativePath(await getMediaStorageRoot(), outputDir, fileName)
    return { savedPath: fullPath, fileSize: bytes.byteLength, taggedBase64 }
}

interface PersistToolOutputInput {
    readonly toolId: SmartToolId | 'source'
    readonly variantSuffix?: string
    readonly dataUrl: string
    readonly width: number
    readonly height: number
    readonly model?: string
    readonly prompt?: string
    readonly negativePrompt?: string
    readonly seed?: number | null
    readonly steps?: number
    readonly cfgScale?: number
    readonly cfgRescale?: number
    readonly sampler?: string
    readonly scheduler?: string
    readonly variety?: boolean
    readonly strength?: number
    readonly noise?: number
    readonly extraParams?: Readonly<Record<string, unknown>>
    readonly preserveOriginalMetadata?: boolean
    readonly isMock: boolean
}

function resolveToolSourceMode(toolId: SmartToolId | 'source'): 'inpaint' | 'image-to-image' | 'text-to-image' {
    if (toolId === 'inpaint') return 'inpaint'
    if (toolId === 'i2i' || toolId === 'enhance') return 'image-to-image'
    return 'text-to-image'
}

async function persistAndIndexToolOutput(
    input: PersistToolOutputInput,
): Promise<{ readonly savedPath: string | null; readonly imageId: string | null; readonly dataUrl: string }> {
    const rawBase64 = stripDataUrlPrefix(input.dataUrl)
    const stamp = Date.now()
    const tag = input.toolId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
    const suffix = input.variantSuffix ? `_${input.variantSuffix}` : ''
    const fileName = `NAI_Blue_${tag}${suffix}_${timestampFileStem(new Date(stamp))}_${String(stamp % 1000).padStart(3, '0')}.png`

    const metadataParams: NaiBlueParams | null = input.preserveOriginalMetadata
        ? null
        : {
            metadataName: 'nai-blue',
            promptParts: {
                base: input.prompt ?? '',
                additional: '',
                detail: '',
                negative: input.negativePrompt ?? '',
            },
            resolvedParams: {
                model: input.model ?? `smart-tool:${input.toolId}`,
                width: input.width,
                height: input.height,
                steps: input.steps ?? 0,
                cfgScale: input.cfgScale ?? 0,
                cfgRescale: input.cfgRescale ?? 0,
                sampler: input.sampler ?? `smart-tool:${input.toolId}`,
                scheduler: input.scheduler ?? 'none',
                smea: false,
                smeaDyn: false,
                variety: input.variety ?? false,
                seed: input.seed ?? 0,
                sourceMode: resolveToolSourceMode(input.toolId),
            },
        }

    const { savedPath, fileSize, taggedBase64 } = await savePngToToolsFolder(
        fileName,
        rawBase64,
        metadataParams,
        input.isMock,
    )
    const taggedDataUrl = `data:image/png;base64,${taggedBase64}`

    if (savedPath && !input.isMock) {
        publishGeneratedArtifact({ path: savedPath, data: taggedDataUrl })
    }

    let imageId: string | null = null
    if (savedPath) {
        try {
            const index = getRuntimeImageIndex()
            const id = makeId('tool-img')
            const now = Date.now()
            const ingested = await index.ingestGeneratedImage(
                {
                    id,
                    folderId: DEFAULT_GENERATION_FOLDER_ID,
                    sceneIds: [],
                    fileName,
                    filePath: savedPath,
                    fileSize,
                    mtimeMs: now,
                    createdAt: now,
                    width: input.width,
                    height: input.height,
                    format: 'png',
                    contentSha256: null,
                    seed: input.seed ?? null,
                    model: input.model ?? `smart-tool:${input.toolId}`,
                    prompt: input.prompt ?? '',
                    negativePrompt: input.negativePrompt ?? '',
                    parsedParamsJson: JSON.stringify({
                        toolId: input.toolId,
                        variant: input.variantSuffix ?? null,
                        ...(input.strength !== undefined ? { strength: input.strength } : {}),
                        ...(input.noise !== undefined ? { noise: input.noise } : {}),
                        ...(input.extraParams ?? {}),
                    }),
                    rawFormat: input.preserveOriginalMetadata ? 'raw' : 'nai-blue',
                    source: 'smart-tools',
                    productionRunId: null,
                    productionJobKey: null,
                    excluded: false,
                    seen: true,
                    favorite: false,
                    sidecarPath: null,
                    artifactId: null,
                    sourceJobId: null,
                },
                taggedBase64,
            )
            imageId = ingested.id
            notifyImageIndexChanged({
                sceneId: null,
                folderId: DEFAULT_GENERATION_FOLDER_ID,
                imageId: ingested.id,
            })
        } catch (error) {
            console.warn('[smart-tools] image index ingest failed after disk save:', error)
        }
    }

    return { savedPath, imageId, dataUrl: taggedDataUrl }
}

class SmartToolsRuntime {
    private trailId = makeId('trail')
    private trail: SmartToolTrailStep[] = []
    private activeStepIndex = -1
    private stageView: SmartToolStageView = 'side'
    private helpOpen = false
    private busyToolId: SmartToolId | null = null
    private busyLabel: string | null = null
    private styleTags: readonly SmartToolStyleTag[] | null = null
    private maskGrid: LogicalMaskGrid | null = null
    private maskUndoStack: LogicalMaskGrid[] = []
    private pendingStrokeBase: LogicalMaskGrid | null = null
    private pendingConsent: PendingSmartToolConsent | null = null
    private lastDiagnostic: DiagnosticEvent | null = null
    private version = 0
    private cachedSnapshot: SmartToolsRuntimeSnapshot | null = null
    private lastConsumedHandoffSeq = 0

    private readonly listeners = new Set<() => void>()
    private readonly noticeListeners = new Set<(notice: SmartToolsNotice) => void>()

    constructor() {
        // Any option or tool change invalidates an open Anlas consent prompt so an old quote
        // can never be confirmed against modified tool parameters.
        useToolsStore.subscribe((state, prevState) => {
            if (
                this.pendingConsent
                && (state.selectedToolId !== prevState.selectedToolId || state.toolOptions !== prevState.toolOptions)
            ) {
                this.pendingConsent = null
                this.emit()
            }
        })

        if (isMobileRuntime) {
            mobileForegroundCoordinator.registerRunner({
                path: 'smart-tools',
                isRunning: () => this.busyToolId !== null,
                getProgress: () => ({
                    done: 0,
                    total: this.busyToolId !== null ? 1 : 0,
                }),
                pause: () => {
                    // Decision 10: Smart Tools runs 1 call at a time; let the in-flight 1 call
                    // finish and save rather than aborting a possibly-billed request.
                },
            })
        }
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener)
        return () => {
            this.listeners.delete(listener)
        }
    }

    subscribeNotices = (listener: (notice: SmartToolsNotice) => void): (() => void) => {
        this.noticeListeners.add(listener)
        return () => {
            this.noticeListeners.delete(listener)
        }
    }

    private emit(): void {
        this.version += 1
        this.cachedSnapshot = null
        for (const listener of this.listeners) {
            try {
                listener()
            } catch {
                // Keep runtime isolated from UI listener errors.
            }
        }
    }

    private notify(notice: SmartToolsNotice): void {
        for (const listener of this.noticeListeners) {
            try {
                listener(notice)
            } catch {
                // Non-fatal
            }
        }
    }

    getSnapshot = (): SmartToolsRuntimeSnapshot => {
        if (this.cachedSnapshot) return this.cachedSnapshot
        const activeStep = this.trail[this.activeStepIndex] ?? null
        this.cachedSnapshot = {
            trailId: this.trailId,
            trail: this.trail,
            activeStepIndex: this.activeStepIndex,
            activeStep,
            stageView: this.stageView,
            helpOpen: this.helpOpen,
            busyToolId: this.busyToolId,
            busyLabel: this.busyLabel,
            styleTags: this.styleTags,
            maskGrid: this.maskGrid,
            maskPaintedCount: this.maskGrid ? countMaskedCells(this.maskGrid) : 0,
            canUndoMask: this.maskUndoStack.length > 0,
            pendingConsent: this.pendingConsent,
            lastDiagnostic: this.lastDiagnostic,
            version: this.version,
        }
        return this.cachedSnapshot
    }

    /** Consumes an incoming image sent via `useToolsStore.setActiveImage(...)` (e.g. from Images menu). */
    async consumeIncomingHandoffIfNeeded(): Promise<void> {
        const store = useToolsStore.getState()
        if (!store.activeImage || store.activeImageSeq === this.lastConsumedHandoffSeq) return
        this.lastConsumedHandoffSeq = store.activeImageSeq
        // Clear previous image's outpaint padding and prompt drafts so they never bleed into a newly sent image.
        store.patchToolOptions('inpaint', {
            prompt: '',
            negativePrompt: '',
            expand: { top: 0, right: 0, bottom: 0, left: 0 },
        })
        store.patchToolOptions('i2i', { prompt: '', negativePrompt: '' })
        store.patchToolOptions('enhance', { prompt: '', negativePrompt: '' })
        await this.openImageSource(store.activeImage, store.activeImageName ?? '전달된 이미지')
    }

    async openImageSource(src: string, name: string): Promise<boolean> {
        try {
            const dims = await readImageDimensions(src)
            if (dims.width <= 0 || dims.height <= 0) {
                throw new Error('이미지 크기를 읽지 못했어요.')
            }
            // Starting a new trail NEVER cancels an already-dispatched NovelAI call (Decision 10);
            // trailId isolation ensures the older result still saves/indexes without mutating this trail.
            this.trailId = makeId('trail')
            const step: SmartToolTrailStep = {
                id: makeId('step'),
                label: '원본',
                toolId: 'source',
                name: name || '원본 이미지',
                src,
                width: dims.width,
                height: dims.height,
                fromIndex: 0,
                savedPath: null,
                imageId: null,
                createdAt: Date.now(),
            }
            this.trail = [step]
            this.activeStepIndex = 0
            this.styleTags = null
            this.helpOpen = false
            this.pendingConsent = null
            this.lastDiagnostic = null
            this.resetMaskForStep(step)
            this.emit()
            return true
        } catch (error) {
            const { event, description } = reportSmartToolError(error, 'smart-tools.open', 'decode')
            this.lastDiagnostic = event
            this.emit()
            this.notify({
                title: '이미지를 열지 못했어요',
                description,
                variant: 'destructive',
            })
            return false
        }
    }

    async openImageFile(file: File): Promise<boolean> {
        const allowedMime = file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp'
        const allowedExt = file.type === '' && /\.(?:png|webp|jpe?g)$/i.test(file.name)
        if (!allowedMime && !allowedExt) {
            this.notify({
                title: '지원하지 않는 파일이에요',
                description: 'PNG, JPG, WEBP 이미지만 열 수 있어요.',
                variant: 'destructive',
            })
            return false
        }
        try {
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result ?? ''))
                reader.onerror = () => reject(new Error('파일을 읽지 못했어요.'))
                reader.readAsDataURL(file)
            })
            return await this.openImageSource(dataUrl, file.name)
        } catch (error) {
            const { event, description } = reportSmartToolError(error, 'smart-tools.open-file', 'read')
            this.lastDiagnostic = event
            this.emit()
            this.notify({
                title: '파일을 읽지 못했어요',
                description,
                variant: 'destructive',
            })
            return false
        }
    }

    private resetMaskForStep(step: SmartToolTrailStep | null): void {
        this.pendingStrokeBase = null
        if (!step) {
            this.maskGrid = null
            this.maskUndoStack = []
            return
        }
        const fitted = fitDimensionsToNaiLimit(step.width, step.height)
        this.maskGrid = createEmptyMaskGrid(fitted.width, fitted.height)
        this.maskUndoStack = []
    }

    setStageView(view: SmartToolStageView): void {
        if (this.stageView === view) return
        this.stageView = view
        this.emit()
    }

    cycleStageView(): void {
        const order: readonly SmartToolStageView[] = ['side', 'after', 'source']
        const idx = order.indexOf(this.stageView)
        this.stageView = order[(idx + 1) % order.length]
        this.emit()
    }

    toggleHelp(): void {
        if (this.trail.length === 0) {
            this.notify({ title: '이미지가 없을 때는 안내가 항상 표시돼요' })
            return
        }
        this.helpOpen = !this.helpOpen
        this.emit()
    }

    closeHelp(): boolean {
        if (!this.helpOpen) return false
        this.helpOpen = false
        this.emit()
        return true
    }

    selectTool(toolId: SmartToolId): void {
        if (useToolsStore.getState().selectedToolId === toolId) return
        useToolsStore.getState().setSelectedToolId(toolId)
        this.styleTags = null
        this.pendingConsent = null
        // Preserve any painted mask on the active step so browsing tools never wipes strokes.
        this.emit()
    }

    goToStep(index: number): void {
        if (this.trail.length === 0) return
        const clamped = Math.max(0, Math.min(this.trail.length - 1, index))
        if (clamped === this.activeStepIndex) return
        this.activeStepIndex = clamped
        this.styleTags = null
        this.pendingConsent = null
        this.resetMaskForStep(this.trail[clamped] ?? null)
        this.emit()
    }

    selectStepVariant(variantId: string): void {
        const step = this.trail[this.activeStepIndex]
        if (!step?.variants?.length) return
        const target = step.variants.find(v => v.id === variantId)
        if (!target || step.activeVariantId === variantId) return
        const updated: SmartToolTrailStep = {
            ...step,
            activeVariantId: target.id,
            src: target.src,
            width: target.width,
            height: target.height,
            savedPath: target.savedPath,
            imageId: target.imageId,
        }
        this.trail = this.trail.map((item, idx) => (idx === this.activeStepIndex ? updated : item))
        this.pendingConsent = null
        this.resetMaskForStep(updated)
        this.emit()
    }

    deleteActiveStep(): boolean {
        if (this.activeStepIndex <= 0) {
            this.notify({ title: '원본은 지울 수 없어요' })
            return false
        }
        const removeIdx = this.activeStepIndex
        const removedParentIdx = Math.max(0, Math.min(removeIdx - 1, this.trail[removeIdx]?.fromIndex ?? 0))
        const nextTrail = this.trail
            .filter((_, idx) => idx !== removeIdx)
            .map(step => ({
                ...step,
                fromIndex: step.fromIndex === removeIdx
                    ? removedParentIdx
                    : step.fromIndex > removeIdx
                        ? step.fromIndex - 1
                        : step.fromIndex,
            }))
        this.trail = nextTrail
        this.activeStepIndex = Math.max(0, removeIdx - 1)
        this.styleTags = null
        this.pendingConsent = null
        this.resetMaskForStep(this.trail[this.activeStepIndex] ?? null)
        this.emit()
        return true
    }

    // ---- Logical 8px mask grid mutations ----

    beginMaskStroke(): void {
        if (!this.maskGrid) return
        this.pendingStrokeBase = cloneMaskGrid(this.maskGrid)
    }

    paintMaskSegment(
        startGx: number,
        startGy: number,
        endGx: number,
        endGy: number,
        brushPx: number,
        erase: boolean,
    ): boolean {
        if (!this.maskGrid) return false
        const changed = paintMaskLine(this.maskGrid, startGx, startGy, endGx, endGy, brushPx, erase)
        if (changed) {
            if (this.pendingStrokeBase) {
                this.maskUndoStack.push(this.pendingStrokeBase)
                if (this.maskUndoStack.length > MAX_MASK_UNDO_DEPTH) {
                    this.maskUndoStack.shift()
                }
                this.pendingStrokeBase = null
            }
            this.pendingConsent = null
            this.emit()
        }
        return changed
    }

    undoMask(): boolean {
        const prev = this.maskUndoStack.pop()
        if (!prev) return false
        this.pendingStrokeBase = null
        this.maskGrid = prev
        this.pendingConsent = null
        this.emit()
        return true
    }

    clearMask(): boolean {
        const step = this.trail[this.activeStepIndex] ?? null
        if (!step || !this.maskGrid || countMaskedCells(this.maskGrid) === 0) return false
        this.maskUndoStack.push(cloneMaskGrid(this.maskGrid))
        if (this.maskUndoStack.length > MAX_MASK_UNDO_DEPTH) {
            this.maskUndoStack.shift()
        }
        this.pendingStrokeBase = null
        this.maskGrid = createEmptyMaskGrid(this.maskGrid.width, this.maskGrid.height)
        this.pendingConsent = null
        this.emit()
        return true
    }

    // ---- Quoting & Execution ----

    computeCurrentQuote(isMockMode: boolean): SmartToolCostQuote {
        const toolsState = useToolsStore.getState()
        const auth = useAuthStore.getState()
        const settings = useSettingsStore.getState()
        const activeStep = this.trail[this.activeStepIndex] ?? null
        const token = auth.getActiveTokens()[0]?.token ?? ''

        return estimateSmartToolQuote({
            toolId: toolsState.selectedToolId,
            options: toolsState.toolOptions,
            imageWidth: activeStep?.width ?? null,
            imageHeight: activeStep?.height ?? null,
            hasImage: Boolean(activeStep),
            hasPaintedMask: this.maskGrid ? countMaskedCells(this.maskGrid) > 0 : false,
            maskGrid: this.maskGrid,
            activeCredentialsAreOpus: isMockMode ? true : selectActiveCredentialsAreOpus(auth),
            v5OpusAllowanceAvailable: isMockMode ? true : selectV5OpusAllowanceAvailable(auth),
            remoteConsentAccepted: settings.remoteImageProcessingConsentVersion >= REMOTE_IMAGE_PROCESSING_POLICY_VERSION,
            isMockMode,
            hasToken: Boolean(token),
        })
    }

    dismissPendingConsent(): void {
        if (!this.pendingConsent) return
        this.pendingConsent = null
        this.emit()
    }

    async confirmPendingConsent(): Promise<void> {
        const pending = this.pendingConsent
        if (!pending) return
        this.pendingConsent = null
        this.emit()
        await pending.onApprove()
    }

    /**
     * Entry point for the Options `실행 (Enter)` button and Stage `Enter` key.
     * Shows `AnlasConsentDialog` for any paid (>0 Anlas) operation before dispatching,
     * binding the quote to a frozen snapshot of trail/step/options/mask.
     */
    async requestRun(isMockMode: boolean): Promise<void> {
        if (this.busyToolId !== null) {
            this.notify({ title: '이미 스마트 툴을 실행 중이에요' })
            return
        }
        const activeStep = this.trail[this.activeStepIndex]
        const toolsState = useToolsStore.getState()
        const toolId = toolsState.selectedToolId
        const def = getSmartToolDef(toolId)
        const quote = this.computeCurrentQuote(isMockMode)

        if (!quote.eligible || !activeStep) {
            if (!isMockMode && def.usesNovelAi && !useAuthStore.getState().getActiveTokens()[0]?.token) {
                useAuthStore.getState().requestTokenEntry()
            }
            this.notify({
                title: `${def.name}을 실행할 수 없어요`,
                description: quote.blockedReason ?? undefined,
                variant: 'destructive',
            })
            return
        }

        const frozenTarget: FrozenExecutionTarget = {
            trailId: this.trailId,
            fromIndex: this.activeStepIndex,
            step: activeStep,
            options: structuredClone(toolsState.toolOptions),
            maskSnapshot: this.maskGrid ? cloneMaskGrid(this.maskGrid) : null,
        }

        if (quote.estimatedAnlas > 0) {
            this.pendingConsent = {
                toolId,
                toolName: def.name,
                quote,
                trailId: frozenTarget.trailId,
                stepId: frozenTarget.step.id,
                activeVariantId: frozenTarget.step.activeVariantId ?? null,
                onApprove: () => this.executeTool(toolId, quote, isMockMode, true, frozenTarget),
            }
            this.emit()
            return
        }

        await this.executeTool(toolId, quote, isMockMode, false, frozenTarget)
    }

    private async safeFinalizeSingleOutput(input: {
        readonly target: FrozenExecutionTarget
        readonly toolId: SmartToolId
        readonly label: string
        readonly rawDataUrl: string
        readonly fallbackWidth: number
        readonly fallbackHeight: number
        readonly persistMeta: Omit<PersistToolOutputInput, 'toolId' | 'dataUrl' | 'width' | 'height' | 'isMock'>
        readonly isMock: boolean
        readonly successTitle?: (width: number, height: number) => string
        readonly successDescription?: string
        readonly warningPrefix?: string
    }): Promise<void> {
        let width = input.fallbackWidth
        let height = input.fallbackHeight
        try {
            const dims = await readImageDimensions(input.rawDataUrl)
            if (dims.width > 0 && dims.height > 0) {
                width = dims.width
                height = dims.height
            }
        } catch (error) {
            console.warn('[smart-tools] dimension read failed after arrival; using fallback:', error)
        }

        let finalDataUrl = input.rawDataUrl
        let savedPath: string | null = null
        let imageId: string | null = null
        let saveError: string | null = null

        try {
            const persisted = await persistAndIndexToolOutput({
                ...input.persistMeta,
                toolId: input.toolId,
                dataUrl: input.rawDataUrl,
                width,
                height,
                isMock: input.isMock,
            })
            finalDataUrl = persisted.dataUrl
            savedPath = persisted.savedPath
            imageId = persisted.imageId
        } catch (error) {
            const { event, description } = reportSmartToolError(error, `smart-tools.${input.toolId}`, 'save')
            this.lastDiagnostic = event
            saveError = description
        }

        const attached = this.appendSingleStepIfAligned({
            capturedTrailId: input.target.trailId,
            capturedParentId: input.target.step.id,
            capturedFromIndex: input.target.fromIndex,
            capturedParentVariantId: input.target.step.activeVariantId ?? null,
            toolId: input.toolId,
            label: input.label,
            sourceName: input.target.step.name,
            dataUrl: finalDataUrl,
            width,
            height,
            savedPath,
            imageId,
        })

        if (saveError) {
            this.notify({
                title: `${input.label} 완료 (저장 실패 — 작업대에 보관됨)`,
                description: `${saveError} Ctrl+S로 다시 저장해 주세요.`,
                variant: 'destructive',
            })
            return
        }

        if (!attached) {
            this.notify({
                title: `${input.label} 완료 — 결과는 저장했어요`,
                description: '작업 대상이 바뀌어 현재 작업대에는 붙이지 않았어요.',
                variant: 'success',
            })
            return
        }

        if (input.warningPrefix) {
            this.notify({
                title: `${input.label} 완료 (${input.warningPrefix})`,
                description: input.successDescription,
                variant: 'destructive',
            })
            return
        }

        this.notify({
            title: input.successTitle ? input.successTitle(width, height) : `${input.label} 완료`,
            description: input.successDescription,
            variant: 'success',
        })
    }

    private async executeTool(
        toolId: SmartToolId,
        quote: SmartToolCostQuote,
        isMockMode: boolean,
        consentApproved: boolean,
        target: FrozenExecutionTarget,
    ): Promise<void> {
        if (this.busyToolId !== null) return
        const activeStep = target.step
        const capturedTrailId = target.trailId
        const capturedFromIndex = target.fromIndex
        const capturedParentId = activeStep.id
        const capturedParentVariantId = activeStep.activeVariantId ?? null
        const options = target.options
        const maskSnapshot = target.maskSnapshot
        const def = getSmartToolDef(toolId)

        const needsMobileGuard = isMobileRuntime && def.usesNovelAi
        let mobileRequestId: string | null = null
        if (needsMobileGuard) {
            const fg = mobileForegroundCoordinator.getSnapshot()
            if (fg.outcomeUnknownIntent !== null) {
                this.notify({
                    title: '직전 생성 결과 확인이 필요해요',
                    description: '상단 안내 배너에서 확인한 뒤 다시 실행해 주세요.',
                    variant: 'destructive',
                })
                return
            }
            if (!fg.isForeground) return
            if (fg.pauseReason === 'background') {
                mobileForegroundCoordinator.dismissBanner()
            }
            mobileForegroundCoordinator.notifyManualResume()
            mobileRequestId = makeId('smart-tool-req')
            if (!mobileForegroundCoordinator.tryBeginDispatchIntent({
                requestId: mobileRequestId,
                path: 'smart-tools',
                label: def.name,
                startedAtMs: Date.now(),
            })) {
                this.notify({
                    title: '현재 다른 생성이 진행 중이에요',
                    description: '진행 중인 1장이 완료된 뒤 다시 실행해 주세요.',
                    variant: 'destructive',
                })
                return
            }
        }

        let mobileOutcome: 'saved' | 'failed' | 'outcome_unknown' | 'cancelled' = 'failed'
        let mobileErrored = false

        this.busyToolId = toolId
        this.busyLabel = `${def.name} 실행 중…`
        this.lastDiagnostic = null
        this.emit()
        if (isMobileRuntime) {
            mobileForegroundCoordinator.refreshKeepScreenOn()
        }

        try {
            // 1. Style Analysis (Kaloscope HF Space)
            if (toolId === 'style') {
                if (isMockMode) {
                    await new Promise(resolve => setTimeout(resolve, 350))
                    if (
                        this.trailId === capturedTrailId
                        && this.trail[this.activeStepIndex]?.id === capturedParentId
                    ) {
                        this.styleTags = [
                            { label: 'artist:wlop', score: 0.91 },
                            { label: 'artist:ask_(askzy)', score: 0.78 },
                            { label: 'artist:mika_pikazo', score: 0.62 },
                            { label: 'artist:cogecha', score: 0.48 },
                        ]
                    }
                    this.notify({ title: '스타일 분석을 완료했어요 (더미 결과)', variant: 'success' })
                    return
                }
                const consentVersion = useSettingsStore.getState().remoteImageProcessingConsentVersion
                const tags = await smartTools.analyzeStyle(activeStep.src, undefined, consentVersion)
                const visibleTags = tags.filter(t => t.score === null || t.score > 0.05)
                if (
                    this.trailId === capturedTrailId
                    && this.trail[this.activeStepIndex]?.id === capturedParentId
                ) {
                    this.styleTags = visibleTags
                }
                this.notify({
                    title: '스타일 분석을 완료했어요',
                    description: `${visibleTags.length}개 태그를 읽었어요.`,
                    variant: 'success',
                })
                return
            }

            // 2. Local tools (Mosaic & Pixel Snap — 0 Anlas, zero network calls)
            if (toolId === 'mosaic') {
                if (!maskSnapshot || countMaskedCells(maskSnapshot) === 0) {
                    throw new Error('모자이크할 영역을 먼저 칠해 주세요.')
                }
                const res = await applyMosaicWithMask(activeStep.src, maskSnapshot, options.mosaic.pixelSize)
                await this.safeFinalizeSingleOutput({
                    target,
                    toolId,
                    label: def.name,
                    rawDataUrl: res.dataUrl,
                    fallbackWidth: res.width,
                    fallbackHeight: res.height,
                    persistMeta: {
                        extraParams: { pixelSize: options.mosaic.pixelSize },
                    },
                    isMock: isMockMode,
                    successTitle: () => '모자이크를 적용하고 저장했어요',
                })
                return
            }

            if (toolId === 'pixel-snap') {
                const res = await applyPixelSnapToImage(activeStep.src, options['pixel-snap'])
                await this.safeFinalizeSingleOutput({
                    target,
                    toolId,
                    label: def.name,
                    rawDataUrl: res.dataUrl,
                    fallbackWidth: res.width,
                    fallbackHeight: res.height,
                    persistMeta: {
                        extraParams: {
                            gridWidth: res.meta.gridWidth,
                            gridHeight: res.meta.gridHeight,
                            palettize: options['pixel-snap'].palettize,
                            upscale: options['pixel-snap'].upscale,
                        },
                    },
                    isMock: isMockMode,
                    successTitle: () => 'Pixel Snap을 적용했어요',
                    successDescription: `${res.meta.gridWidth}×${res.meta.gridHeight} 격자 → ${res.width}×${res.height} 저장됨`,
                })
                return
            }

            // 3. Mock mode execution for all NovelAI tools (deterministic canvas, 0 network calls)
            if (isMockMode) {
                await new Promise(resolve => setTimeout(resolve, 420))
                const mockOutputs = await runMockSmartToolTransform(
                    toolId,
                    activeStep.src,
                    activeStep.width,
                    activeStep.height,
                    options,
                    maskSnapshot,
                )
                const savedVariants: SmartToolImageVariant[] = []
                for (const item of mockOutputs) {
                    const persisted = await persistAndIndexToolOutput({
                        toolId,
                        variantSuffix: mockOutputs.length > 1 ? item.id : undefined,
                        dataUrl: item.dataUrl,
                        width: item.width,
                        height: item.height,
                        isMock: true,
                    })
                    savedVariants.push({
                        id: item.id,
                        label: item.label,
                        src: persisted.dataUrl,
                        width: item.width,
                        height: item.height,
                        savedPath: persisted.savedPath,
                        imageId: persisted.imageId,
                    })
                }
                const attached = this.appendVariantStepIfAligned({
                    capturedTrailId,
                    capturedParentId,
                    capturedFromIndex,
                    capturedParentVariantId,
                    toolId,
                    label: def.name,
                    sourceName: activeStep.name,
                    variants: savedVariants,
                })
                this.notify({
                    title: attached ? `${def.name} 완료 (더미 모드)` : `${def.name} 완료 (작업 대상 변경됨)`,
                    description: savedVariants.length > 1
                        ? `${savedVariants.length}종 결과(${savedVariants.map(v => v.label).join(' · ')})를 모두 저장했어요.`
                        : undefined,
                    variant: 'success',
                })
                mobileOutcome = 'saved'
                return
            }

            // 4. Real NovelAI execution (strict fail-closed billing + single gate + immediate save)
            const auth = useAuthStore.getState()
            const token = auth.getActiveTokens()[0]?.token ?? ''
            if (!token) {
                auth.requestTokenEntry()
                throw new Error('NovelAI API 토큰이 필요해요.')
            }

            const nowIso = new Date().toISOString()
            // Only emit an approved costConsent snapshot when the user actually approved a paid quote.
            const costConsent: AnlasCostConsentSnapshot | undefined = consentApproved
                ? {
                    schemaVersion: 1,
                    unit: 'anlas',
                    estimatorVersion: ANLAS_COST_ESTIMATOR_VERSION,
                    pricingBasis: quote.pricingBasis,
                    estimatedAnlas: quote.estimatedAnlas,
                    maxAnlas: quote.estimatedAnlas,
                    estimatedAt: nowIso,
                    approvedAt: nowIso,
                }
                : undefined

            const billing: SmartToolBillingOptions = {
                activeCredentialsAreOpus: selectActiveCredentialsAreOpus(auth),
                v5OpusAllowanceAvailable: selectV5OpusAllowanceAvailable(auth),
                costConsent,
                requireExplicitConsent: true,
                onBalanceRefresh: () => {
                    void useAuthStore.getState().refreshAllAnlas()
                },
            }

            const shared = useWorkbenchDataStore.getState().state.shared

            if (toolId === 'bg-removal') {
                const normalized = await normalizeImageToPng(activeStep.src)
                const outputs = await smartTools.removeBackgroundViaNovelAi(normalized.dataUrl, token, billing)
                const settled = await Promise.allSettled(
                    outputs.map(async output => {
                        let w = activeStep.width
                        let h = activeStep.height
                        try {
                            const dims = await readImageDimensions(output.dataUrl)
                            if (dims.width > 0 && dims.height > 0) {
                                w = dims.width
                                h = dims.height
                            }
                        } catch {
                            // Use fallback dimensions so persistence can still proceed.
                        }
                        const persisted = await persistAndIndexToolOutput({
                            toolId: 'bg-removal',
                            variantSuffix: output.id,
                            dataUrl: output.dataUrl,
                            width: w,
                            height: h,
                            isMock: false,
                        })
                        return {
                            id: output.id,
                            label: output.label,
                            src: persisted.dataUrl,
                            width: w,
                            height: h,
                            savedPath: persisted.savedPath,
                            imageId: persisted.imageId,
                            saveError: null,
                        } satisfies SmartToolImageVariant
                    }),
                )
                const variants: SmartToolImageVariant[] = settled.map((res, idx) => {
                    if (res.status === 'fulfilled') return res.value
                    return {
                        id: outputs[idx].id,
                        label: outputs[idx].label,
                        src: outputs[idx].dataUrl,
                        width: activeStep.width,
                        height: activeStep.height,
                        savedPath: null,
                        imageId: null,
                        saveError: res.reason instanceof Error ? res.reason.message : String(res.reason),
                    }
                })
                const failedSaveCount = variants.filter(v => v.saveError).length
                const attached = this.appendVariantStepIfAligned({
                    capturedTrailId,
                    capturedParentId,
                    capturedFromIndex,
                    capturedParentVariantId,
                    toolId,
                    label: def.name,
                    sourceName: activeStep.name,
                    variants,
                })
                this.notify({
                    title: failedSaveCount > 0
                        ? `배경 제거 완료 (저장 일부 실패 ${failedSaveCount}건)`
                        : attached
                            ? `배경 제거 완료 (${variants.length}종 모두 저장)`
                            : `배경 제거 완료 (${variants.length}종 저장 — 작업 대상 변경됨)`,
                    description: variants.map(v => v.label).join(' · '),
                    variant: failedSaveCount > 0 ? 'destructive' : 'success',
                })
                mobileOutcome = 'saved'
                return
            }

            if (toolId === 'upscale') {
                const normalized = await normalizeImageToPng(activeStep.src)
                const resultDataUrl = await smartTools.upscale(normalized.dataUrl, token, billing)
                await this.safeFinalizeSingleOutput({
                    target,
                    toolId: 'upscale',
                    label: def.name,
                    rawDataUrl: resultDataUrl,
                    fallbackWidth: activeStep.width * 2,
                    fallbackHeight: activeStep.height * 2,
                    persistMeta: {},
                    isMock: false,
                    successTitle: (w, h) => `업스케일 완료 (${w}×${h})`,
                })
                mobileOutcome = 'saved'
                return
            }

            if (toolId === 'enhance') {
                const normalized = await normalizeImageToPng(activeStep.src)
                const opt = options.enhance
                const seed = Math.floor(Math.random() * 4_294_967_295)
                const resultDataUrl = await smartTools.enhanceMax(
                    normalized.dataUrl,
                    token,
                    {
                        prompt: opt.prompt,
                        negative_prompt: opt.negativePrompt,
                        model: opt.model,
                        steps: opt.steps,
                        cfg_scale: shared.settings.guidance,
                        cfg_rescale: shared.settings.rescale,
                        sampler: shared.settings.sampler,
                        scheduler: shared.settings.noise,
                        smea: false,
                        smea_dyn: false,
                        variety: shared.settings.variety,
                        strength: opt.strength,
                        noise: opt.noise,
                        qualityToggle: shared.settings.quality !== 'none',
                        ucPreset: 0,
                        seed,
                    },
                    billing,
                )
                await this.safeFinalizeSingleOutput({
                    target,
                    toolId: 'enhance',
                    label: def.name,
                    rawDataUrl: resultDataUrl,
                    fallbackWidth: quote.sendWidth || activeStep.width,
                    fallbackHeight: quote.sendHeight || activeStep.height,
                    persistMeta: {
                        model: opt.model,
                        prompt: opt.prompt,
                        negativePrompt: opt.negativePrompt,
                        seed,
                        steps: opt.steps,
                        cfgScale: shared.settings.guidance,
                        cfgRescale: shared.settings.rescale,
                        sampler: shared.settings.sampler,
                        scheduler: shared.settings.noise,
                        variety: shared.settings.variety,
                        strength: opt.strength,
                        noise: opt.noise,
                    },
                    isMock: false,
                    successTitle: (w, h) => `Enhance MAX 완료 (${w}×${h})`,
                })
                mobileOutcome = 'saved'
                return
            }

            if (toolId === 'i2i') {
                const opt = options.i2i
                const sendDims = fitDimensionsToNaiLimit(activeStep.width, activeStep.height)
                const normalized = await normalizeImageToPng(activeStep.src, sendDims.width, sendDims.height)
                const res = await smartTools.runImageToImage(
                    normalized.dataUrl,
                    token,
                    {
                        prompt: opt.prompt,
                        negative_prompt: opt.negativePrompt,
                        model: opt.model,
                        steps: opt.steps,
                        cfg_scale: opt.cfgScale,
                        cfg_rescale: shared.settings.rescale,
                        sampler: shared.settings.sampler,
                        scheduler: shared.settings.noise,
                        variety: shared.settings.variety,
                        qualityToggle: shared.settings.quality !== 'none',
                        qualityPreset: shared.settings.quality,
                        promptMode: shared.settings.mode,
                        ucPreset: 0,
                        strength: opt.strength,
                        noise: opt.noise,
                    },
                    billing,
                )
                await this.safeFinalizeSingleOutput({
                    target,
                    toolId: 'i2i',
                    label: def.name,
                    rawDataUrl: res.dataUrl,
                    fallbackWidth: res.width,
                    fallbackHeight: res.height,
                    persistMeta: {
                        model: opt.model,
                        prompt: opt.prompt,
                        negativePrompt: opt.negativePrompt,
                        seed: res.seed,
                        steps: opt.steps,
                        cfgScale: opt.cfgScale,
                        cfgRescale: shared.settings.rescale,
                        sampler: shared.settings.sampler,
                        scheduler: shared.settings.noise,
                        variety: shared.settings.variety,
                        strength: opt.strength,
                        noise: opt.noise,
                    },
                    isMock: false,
                    successTitle: () => 'Image to Image 완료',
                })
                mobileOutcome = 'saved'
                return
            }

            if (toolId === 'inpaint') {
                const opt = options.inpaint
                const prepared = await prepareInpaintSubmission(
                    activeStep.src,
                    activeStep.width,
                    activeStep.height,
                    maskSnapshot,
                    opt,
                )
                const res = await smartTools.runInpaint(
                    prepared.sourcePngDataUrl,
                    prepared.maskPngDataUrl,
                    token,
                    {
                        prompt: opt.prompt,
                        negative_prompt: opt.negativePrompt,
                        model: opt.model,
                        steps: opt.steps,
                        cfg_scale: opt.cfgScale,
                        cfg_rescale: shared.settings.rescale,
                        sampler: shared.settings.sampler,
                        scheduler: shared.settings.noise,
                        variety: shared.settings.variety,
                        qualityToggle: shared.settings.quality !== 'none',
                        qualityPreset: shared.settings.quality,
                        promptMode: shared.settings.mode,
                        ucPreset: 0,
                        strength: opt.strength,
                        noise: opt.noise,
                    },
                    billing,
                )

                let finalDataUrl = res.dataUrl
                let fallbackWidth = prepared.baseWidth
                let fallbackHeight = prepared.baseHeight
                let compositeWarning: string | undefined

                if (prepared.focusedCrop) {
                    try {
                        const composited = await compositeFocusedInpaintResult(
                            prepared.basePngDataUrl,
                            res.dataUrl,
                            prepared.focusedCrop,
                            prepared.fullMaskGrid,
                        )
                        finalDataUrl = composited.dataUrl
                        fallbackWidth = composited.width
                        fallbackHeight = composited.height
                    } catch (error) {
                        // Never discard paid provider bytes if client-side compositing fails.
                        console.warn('[smart-tools] focused inpaint compositing failed; preserving raw crop:', error)
                        fallbackWidth = res.width
                        fallbackHeight = res.height
                        compositeWarning = '합성 실패로 크롭 원본을 저장했어요'
                    }
                }

                const stepLabel = prepared.expansionLayout.hasExpansion
                    ? '캔버스 확장'
                    : prepared.focusedCrop
                        ? 'Focused Inpainting'
                        : def.name

                await this.safeFinalizeSingleOutput({
                    target,
                    toolId: 'inpaint',
                    label: stepLabel,
                    rawDataUrl: finalDataUrl,
                    fallbackWidth,
                    fallbackHeight,
                    persistMeta: {
                        model: opt.model,
                        prompt: opt.prompt,
                        negativePrompt: opt.negativePrompt,
                        seed: res.seed,
                        steps: opt.steps,
                        cfgScale: opt.cfgScale,
                        cfgRescale: shared.settings.rescale,
                        sampler: shared.settings.sampler,
                        scheduler: shared.settings.noise,
                        variety: shared.settings.variety,
                        strength: opt.strength,
                        noise: opt.noise,
                        extraParams: {
                            focusedInpaint: Boolean(prepared.focusedCrop),
                            expand: prepared.expansionLayout.appliedExpand,
                        },
                    },
                    isMock: false,
                    warningPrefix: compositeWarning,
                })
                if (prepared.expansionLayout.hasExpansion) {
                    useToolsStore.getState().patchToolOptions('inpaint', {
                        expand: { top: 0, right: 0, bottom: 0, left: 0 },
                    })
                }
                mobileOutcome = 'saved'
                return
            }

            // Remaining Director Tools (lineart, sketch, colorize, emotion, declutter)
            const normalized = await normalizeImageToPng(activeStep.src)
            const directorPrompt = toolId === 'colorize'
                ? options.colorize.prompt
                : toolId === 'emotion'
                    ? options.emotion.prompt
                    : undefined
            const directorDefry = toolId === 'colorize'
                ? options.colorize.defry
                : toolId === 'emotion'
                    ? options.emotion.defry
                    : undefined
            const directorEmotion = toolId === 'emotion' ? options.emotion.emotion : undefined
            const outputs = await smartTools.directorToolAll(normalized.dataUrl, token, toolId, {
                defry: directorDefry,
                prompt: directorPrompt,
                emotion: directorEmotion,
                billing,
                requireExplicitConsent: true,
            })
            const first = outputs[0]
            await this.safeFinalizeSingleOutput({
                target,
                toolId,
                label: def.name,
                rawDataUrl: first.dataUrl,
                fallbackWidth: activeStep.width,
                fallbackHeight: activeStep.height,
                persistMeta: {
                    prompt: directorPrompt,
                    extraParams: {
                        ...(directorDefry !== undefined ? { defry: directorDefry } : {}),
                        ...(directorEmotion !== undefined ? { emotion: directorEmotion } : {}),
                    },
                },
                isMock: false,
            })
            mobileOutcome = 'saved'
        } catch (error) {
            if (error instanceof SmartToolCostCancelledError) {
                mobileOutcome = 'cancelled'
                return
            }
            mobileOutcome = classifySmartToolMobileOutcome(error)
            mobileErrored = true
            const { event, description } = reportSmartToolError(
                error,
                toolId === 'style' ? 'smart-tools.style' : `nai.smart-tools.${toolId}`,
                'execute',
            )
            this.lastDiagnostic = event
            this.notify({
                title: `${def.name} 실패`,
                description,
                variant: 'destructive',
            })
        } finally {
            this.busyToolId = null
            this.busyLabel = null
            if (mobileRequestId) {
                mobileForegroundCoordinator.settleDispatchIntent(mobileRequestId, mobileOutcome)
                if (mobileOutcome === 'saved') {
                    mobileForegroundCoordinator.notifyGenerationCompleted(1, 1)
                } else if (mobileErrored) {
                    mobileForegroundCoordinator.notifyErrorPaused(0, 1)
                }
            }
            this.emit()
            if (isMobileRuntime) {
                mobileForegroundCoordinator.refreshKeepScreenOn()
            }
        }
    }

    private appendSingleStepIfAligned(input: {
        readonly capturedTrailId: string
        readonly capturedParentId: string
        readonly capturedFromIndex: number
        readonly capturedParentVariantId: string | null
        readonly toolId: SmartToolId
        readonly label: string
        readonly sourceName: string
        readonly dataUrl: string
        readonly width: number
        readonly height: number
        readonly savedPath: string | null
        readonly imageId: string | null
    }): boolean {
        if (this.trailId !== input.capturedTrailId) return false
        const parentIdx = this.trail.findIndex(step => step.id === input.capturedParentId)
        if (parentIdx < 0) return false
        const nextStep: SmartToolTrailStep = {
            id: makeId('step'),
            label: input.label,
            toolId: input.toolId,
            name: input.sourceName,
            src: input.dataUrl,
            width: input.width,
            height: input.height,
            fromIndex: parentIdx,
            fromVariantId: input.capturedParentVariantId,
            savedPath: input.savedPath,
            imageId: input.imageId,
            createdAt: Date.now(),
        }
        this.trail = [...this.trail, nextStep]
        this.activeStepIndex = this.trail.length - 1
        this.styleTags = null
        this.pendingConsent = null
        this.resetMaskForStep(nextStep)
        return true
    }

    private appendVariantStepIfAligned(input: {
        readonly capturedTrailId: string
        readonly capturedParentId: string
        readonly capturedFromIndex: number
        readonly capturedParentVariantId: string | null
        readonly toolId: SmartToolId
        readonly label: string
        readonly sourceName: string
        readonly variants: readonly SmartToolImageVariant[]
    }): boolean {
        if (this.trailId !== input.capturedTrailId || input.variants.length === 0) return false
        const parentIdx = this.trail.findIndex(step => step.id === input.capturedParentId)
        if (parentIdx < 0) return false
        const primary = input.variants[0]
        const nextStep: SmartToolTrailStep = {
            id: makeId('step'),
            label: input.label,
            toolId: input.toolId,
            name: input.sourceName,
            src: primary.src,
            width: primary.width,
            height: primary.height,
            fromIndex: parentIdx,
            fromVariantId: input.capturedParentVariantId,
            savedPath: primary.savedPath,
            imageId: primary.imageId,
            variants: input.variants,
            activeVariantId: primary.id,
            createdAt: Date.now(),
        }
        this.trail = [...this.trail, nextStep]
        this.activeStepIndex = this.trail.length - 1
        this.styleTags = null
        this.pendingConsent = null
        this.resetMaskForStep(nextStep)
        return true
    }

    async saveActiveStepNow(isMockMode: boolean): Promise<void> {
        const activeStep = this.trail[this.activeStepIndex]
        if (!activeStep) {
            this.notify({ title: '저장할 이미지가 없어요' })
            return
        }
        // Avoid duplicating an already-persisted tool step on disk and SQLite index.
        if (activeStep.savedPath && !activeStep.savedPath.startsWith('mock://')) {
            this.notify({
                title: '이미 도구 폴더에 저장돼 있어요',
                description: activeStep.savedPath,
            })
            return
        }
        try {
            const normalized = await normalizeImageToPng(activeStep.src)
            const persisted = await persistAndIndexToolOutput({
                toolId: activeStep.toolId,
                variantSuffix: activeStep.activeVariantId ?? (activeStep.toolId === 'source' ? 'copy' : 'edit'),
                dataUrl: normalized.dataUrl,
                width: normalized.width,
                height: normalized.height,
                preserveOriginalMetadata: activeStep.toolId === 'source',
                isMock: isMockMode,
            })
            const stepIdx = this.trail.findIndex(item => item.id === activeStep.id)
            if (stepIdx >= 0) {
                const updated: SmartToolTrailStep = {
                    ...this.trail[stepIdx],
                    savedPath: persisted.savedPath,
                    imageId: persisted.imageId,
                }
                this.trail = this.trail.map((item, idx) => (idx === stepIdx ? updated : item))
                this.emit()
            }
            this.notify({
                title: '도구 폴더에 저장했어요',
                description: persisted.savedPath ?? undefined,
                variant: 'success',
            })
        } catch (error) {
            const { event, description } = reportSmartToolError(error, 'smart-tools.save', 'write')
            this.lastDiagnostic = event
            this.emit()
            this.notify({
                title: '이미지를 저장하지 못했어요',
                description,
                variant: 'destructive',
            })
        }
    }

    clearLastDiagnostic(): void {
        if (!this.lastDiagnostic) return
        this.lastDiagnostic = null
        this.emit()
    }

    setLastDiagnostic(event: DiagnosticEvent | null): void {
        this.lastDiagnostic = event
        this.emit()
    }

    /** Compute live canvas expansion preview layout for the active step. */
    getActiveExpansionLayout() {
        const activeStep = this.trail[this.activeStepIndex]
        const opt = useToolsStore.getState().toolOptions.inpaint
        if (!activeStep) return null
        return computeCanvasExpansionLayout(activeStep.width, activeStep.height, opt.expand)
    }

    /** Test-only reset helper. */
    resetForTests(): void {
        this.trailId = makeId('trail')
        this.trail = []
        this.activeStepIndex = -1
        this.stageView = 'side'
        this.helpOpen = false
        this.busyToolId = null
        this.busyLabel = null
        this.styleTags = null
        this.maskGrid = null
        this.maskUndoStack = []
        this.pendingStrokeBase = null
        this.pendingConsent = null
        this.lastDiagnostic = null
        this.emit()
    }
}

export const smartToolsRuntime = new SmartToolsRuntime()
