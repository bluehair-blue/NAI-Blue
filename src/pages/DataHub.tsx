import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import {
    Check,
    ChevronRight,
    CircleAlert,
    ClipboardCopy,
    Download,
    FolderOpen,
    Info,
    Loader2,
    RotateCcw,
    ScanSearch,
    Trash2,
    TriangleAlert,
} from 'lucide-react'
import '@/styles/data-settings.css'
import { getWorkflowDraftRepository } from '@/adapters/workflow/indexeddb-workflow-draft-repository'
import type { TrashedWorkflowDraft } from '@/application/workflow/workflow-draft-repository'
import { DataBackupSection, type DataBackupSectionHandle } from '@/components/data/DataBackupSection'
import { DataDetailBlock, type DataInfoRow } from '@/components/data/DataDetailBlock'
import { DataMenuBlock } from '@/components/data/DataMenuBlock'
import { DeviceConnectionPanel } from '@/components/data/DeviceConnectionPanel'
import { MobileFloatingRemote, type MobileRemoteAction } from '@/components/mobile/MobileFloatingRemote'
import { NativeR2SetupPanel } from '@/components/r2/NativeR2SetupPanel'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/use-toast'
import { MobileUnsupportedNotice } from '@/components/workbench/MobileUnsupportedNotice'
import { PageFrame, PageMain, ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { OverflowItem, overflowNote, OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { DATA_SECTIONS, parseDataSection, type DataSectionId } from '@/domain/workbench/section-routes'
import {
    computeFolderDepth,
    daysRemainingUntilExpiry,
    filterTrashRows,
    nextTrashFilter,
    sortTrashRowsForRestore,
    TRASH_FILTER_OPTIONS,
    type TrashFilterKind,
    type UnifiedTrashRow,
} from '@/domain/workbench/trash-ordering'
import { cn } from '@/lib/utils'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { runtimeCapabilities } from '@/platform/capabilities'
import { exportTextFile } from '@/platform/export-text-file'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import { AgentCommandPanel } from '@/presentation/agent/AgentCommandPanel'
import { announceGuidedDraftChange } from '@/presentation/workflow/guided-draft-events'
import { summarizeWorkflowDraftPrompt } from '@/presentation/workflow/workflow-draft-summary'
import {
    getAgentWorkspaceBridgeStatus,
    subscribeAgentWorkspaceBridge,
} from '@/services/agent/agent-workspace-runtime'
import { copyDiagnosticEvent, downloadDiagnosticsExport } from '@/services/diagnostics/exporter'
import { getSafeErrorGuidance } from '@/services/diagnostics/error-registry'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import {
    MAX_METADATA_BATCH_FILES,
    readMetadataBatch,
    serializeMetadataBatchJson,
} from '@/services/metadata/batch-metadata-reader'
import { getLanSessionRuntime } from '@/services/sync/lan-session-runtime'
import {
    permanentlyRemoveTrashItem,
    pruneExpiredTrashItems,
    restoreTrashItem,
} from '@/services/trash/asset-trash-service'
import { useAssetModuleStore } from '@/stores/asset-module-store'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { useSceneStore } from '@/stores/scene-store'
import { useTrashStore, type TrashItem } from '@/stores/trash-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import type { AssetProfile } from '@/types/asset-profile'

const PAGE_SIZE = 50

/** Order of the kinds in the trash; each kind is named once in the head of its stratum. */
const TRASH_KIND_ORDER: readonly string[] = ['이미지', '라이브러리', '씬', '작업 초안', '폴더', '프리셋', '캐릭터']

const LOG_SEVERITIES = {
    error: { label: '오류', icon: CircleAlert, tone: 'text-destructive' },
    warning: { label: '주의', icon: TriangleAlert, tone: 'text-warning' },
    info: { label: '안내', icon: Info, tone: 'text-info' },
} as const

const logSeverityOf = (event: { readonly severity: string }): keyof typeof LOG_SEVERITIES => (
    event.severity === 'warning' || event.severity === 'info' ? event.severity : 'error'
)

function describeLogDay(occurredAt: string): string {
    const date = new Date(occurredAt)
    const daysAgo = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000)
    if (daysAgo === 0) return '오늘'
    if (daysAgo === 1) return '어제'
    return date.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })
}

/** Neighbours with the same label become one stratum; the order of the rows stays as given. */
function toStrata<T>(rows: readonly T[], labelOf: (row: T) => string): { label: string; rows: T[] }[] {
    const strata: { label: string; rows: T[] }[] = []
    for (const row of rows) {
        const label = labelOf(row)
        const last = strata[strata.length - 1]
        if (last?.label === label) last.rows.push(row)
        else strata.push({ label, rows: [row] })
    }
    return strata
}

function isNarrowViewport(): boolean {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(max-width: 900px)').matches
    }
    return window.innerWidth <= 900
}

function formatTrashItemPreview(item: TrashItem): string | null {
    const raw = item.kind === 'image'
        ? item.image.url
        : item.kind === 'scene'
            ? item.scene.scene.images[0]?.url
            : item.kind === 'folder'
                ? item.folder.presets.flatMap(p => p.scenes).flatMap(s => s.images)[0]?.url
                : undefined
    if (!raw) return null
    return raw.startsWith('data:') || raw.startsWith('blob:') ? raw : toNativeAssetUrl(raw)
}

function computePresetParentDepth(
    presetId: string,
    parentById: ReadonlyMap<string, string | null>,
): number {
    let depth = 0
    const visited = new Set<string>([presetId])
    let curr = parentById.get(presetId) ?? null
    while (curr && !visited.has(curr)) {
        visited.add(curr)
        depth += 1
        curr = parentById.get(curr) ?? null
    }
    return depth
}

function storeItemToUnifiedRow(
    item: TrashItem,
    parentById: ReadonlyMap<string, string | null>,
): UnifiedTrashRow {
    const kind: UnifiedTrashRow['kind'] = item.kind === 'library' ? 'image' : item.kind
    const kindLabel = item.kind === 'image'
        ? '이미지'
        : item.kind === 'scene'
            ? '씬'
            : item.kind === 'folder'
                ? '폴더'
                : item.kind === 'preset'
                    ? '프리셋'
                    : item.kind === 'character'
                        ? '캐릭터'
                        : '라이브러리'

    let location = ''
    let folderDepth = 0
    let promptSummary: string | null = null
    let negativePromptSummary: string | null = null
    let imageCount: number | undefined
    let linkedSceneCount: number | undefined

    if (item.kind === 'image') {
        location = item.image.originalUrl
        imageCount = 1
    } else if (item.kind === 'scene') {
        location = item.scene.preset.name
        promptSummary = item.scene.scene.scenePrompt || null
        imageCount = item.scene.scene.images.length
    } else if (item.kind === 'folder') {
        const rootPreset = item.folder.presets.find(p => p.id === item.folder.rootPresetId) ?? item.folder.presets[0]
        location = rootPreset?.name ?? item.title
        const chainDepth = rootPreset ? computePresetParentDepth(rootPreset.id, parentById) : 0
        folderDepth = chainDepth > 0 ? chainDepth : computeFolderDepth(rootPreset?.name ?? item.title)
        imageCount = item.folder.presets.reduce(
            (total, p) => total + p.scenes.reduce((st, sc) => st + sc.images.length, 0),
            0,
        )
    } else if (item.kind === 'preset') {
        location = item.preset.folder
        promptSummary = item.preset.item.prompt || null
        negativePromptSummary = item.preset.item.uc || null
        linkedSceneCount = item.preset.links.length
    } else if (item.kind === 'character') {
        location = item.character.folder
        promptSummary = item.character.item.prompt || null
        negativePromptSummary = item.character.item.uc || null
        linkedSceneCount = item.character.sceneLinks.length
    } else if (item.kind === 'library') {
        location = '라이브러리'
    }

    return {
        id: `store:${item.id}`,
        source: 'store',
        sourceId: item.id,
        kind,
        kindLabel,
        title: item.title,
        location,
        deletedAt: item.deletedAt,
        expiresAt: item.expiresAt,
        folderDepth,
        previewUrl: formatTrashItemPreview(item),
        promptSummary,
        negativePromptSummary,
        imageCount,
        linkedSceneCount,
    }
}

function draftToUnifiedRow(draftEntry: TrashedWorkflowDraft): UnifiedTrashRow {
    const title = summarizeWorkflowDraftPrompt(draftEntry.draft)
        ?? (draftEntry.draft.kind === 'batch-image' ? '여러 장 작업 초안' : '한 장 작업 초안')
    return {
        id: `draft:${draftEntry.draft.id}`,
        source: 'draft',
        sourceId: draftEntry.draft.id,
        kind: 'scene',
        kindLabel: '작업 초안',
        title,
        location: '내 작업',
        deletedAt: draftEntry.deletedAt,
        expiresAt: draftEntry.expiresAt,
        folderDepth: 0,
    }
}

export default function DataHub() {
    const { t } = useTranslation()
    const [searchParams, setSearchParams] = useSearchParams()
    const lastDataSection = useWorkbenchShellStore(state => state.lastDataSection)
    const setLastDataSection = useWorkbenchShellStore(state => state.setLastDataSection)

    // Explicit URL `?section=` (or legacy `?tab=`) wins; otherwise open the last visited section (default: first item 'info').
    const rawDataSectionParam = searchParams.get('section') ?? searchParams.get('tab')
    const activeSection: DataSectionId = rawDataSectionParam
        ? parseDataSection(rawDataSectionParam)
        : lastDataSection

    useEffect(() => {
        setLastDataSection(activeSection)
    }, [activeSection, setLastDataSection])

    const selectSection = useCallback((nextSection: DataSectionId) => {
        setMobileDetailOpen(false)
        setLastDataSection(nextSection)
        workbenchFocusRegistry.goToZone('data-main', false)
        const next = new URLSearchParams(searchParams)
        next.delete('tab')
        next.set('section', nextSection)
        setSearchParams(next, { replace: true })
    }, [searchParams, setSearchParams, setLastDataSection])

    // ---- Shared refs & zones ----
    const mainBlockRef = useRef<HTMLElement | null>(null)
    const mainBodyRef = useRef<HTMLDivElement | null>(null)
    const infoFileInputRef = useRef<HTMLInputElement>(null)
    const backupRef = useRef<DataBackupSectionHandle>(null)
    const mobileTabsRef = useRef<HTMLDivElement | null>(null)
    const [mobileDetailOpen, setMobileDetailOpen] = useState(false)
    const [hasMoreTabsRight, setHasMoreTabsRight] = useState(false)

    const mobileDetailOpenRef = useRef(mobileDetailOpen)
    mobileDetailOpenRef.current = mobileDetailOpen

    const closeMobileDetail = useCallback(() => {
        setMobileDetailOpen(false)
        workbenchFocusRegistry.goToZone('data-main', false)
    }, [])

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
        const mql = window.matchMedia('(max-width: 900px)')
        const onChange = (event: MediaQueryListEvent) => {
            if (!event.matches && mobileDetailOpenRef.current) {
                setMobileDetailOpen(false)
                workbenchFocusRegistry.goToZone('data-main', false)
            }
        }
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
    }, [])

    // Register mobile detail slideover/sheet with Android Back LIFO stack.
    useEffect(() => {
        if (!mobileDetailOpen) return
        return mobileBackStack.push({
            id: 'data-hub-detail-sheet',
            kind: 'sheet',
            onClose: () => {
                setMobileDetailOpen(false)
                workbenchFocusRegistry.goToZone('data-main', false)
            },
        })
    }, [mobileDetailOpen])

    useEffect(() => {
        const el = mobileTabsRef.current
        if (!el) return
        const updateCue = () => {
            setHasMoreTabsRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 8)
        }
        updateCue()
        el.addEventListener('scroll', updateCue, { passive: true })
        window.addEventListener('resize', updateCue)
        return () => {
            el.removeEventListener('scroll', updateCue)
            window.removeEventListener('resize', updateCue)
        }
    }, [activeSection])

    const currentSectionMeta = DATA_SECTIONS.find(s => s.id === activeSection) ?? DATA_SECTIONS[1]

    useFocusZone({
        id: 'data-main',
        title: currentSectionMeta.label,
        slot: 'main',
        page: 'data',
        home: true,
        ref: mainBlockRef,
        onFocus: () => mainBodyRef.current?.focus(),
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('data-menu', false)
            return true
        },
    })

    // ---- Image Info (info) state ----
    const [infoItems, setInfoItems] = useState<DataInfoRow[]>([])
    const [infoCursorId, setInfoCursorId] = useState<string | null>(null)
    const [infoPage, setInfoPage] = useState(0)
    const [infoLoading, setInfoLoading] = useState(false)

    // ---- Trash (trash) state ----
    const storeTrashItems = useTrashStore(state => state.items)
    const removeTrashOne = useTrashStore(state => state.remove)
    const removeTrashMany = useTrashStore(state => state.removeMany)
    const draftRepo = useMemo(() => getWorkflowDraftRepository(), [])
    const [draftTrashItems, setDraftTrashItems] = useState<readonly TrashedWorkflowDraft[]>([])
    const [trashFilter, setTrashFilter] = useState<TrashFilterKind>('all')
    const [trashCursorId, setTrashCursorId] = useState<string | null>(null)
    const [trashPickedIds, setTrashPickedIds] = useState<ReadonlySet<string>>(new Set())
    const [trashPage, setTrashPage] = useState(0)
    const [trashBusy, setTrashBusy] = useState(false)
    const [confirmPurgeMode, setConfirmPurgeMode] = useState<'selected' | 'filter' | 'all' | null>(null)

    // ---- R2 state ----
    const r2Profile = useAssetModuleStore(state => state.profile)
    const replaceProfileDraft = useAssetModuleStore(state => state.replaceProfileDraft)
    const saveProfileToDisk = useAssetModuleStore(state => state.saveToDisk)
    const [r2LocalRoot, setR2LocalRoot] = useState(r2Profile.output.directory ?? 'NAI_Blue_Output')

    const persistAssetProfile = useCallback((nextProfile: AssetProfile) => {
        replaceProfileDraft(nextProfile)
        void saveProfileToDisk(nextProfile).catch(error => {
            const { guidance } = getSafeErrorGuidance(error, { operation: 'asset-profile.save', category: 'persistence' })
            toast({
                title: t('toast.saveFailed', '저장 실패'),
                description: guidance.cause,
                variant: 'destructive',
            })
        })
    }, [replaceProfileDraft, saveProfileToDisk, t])

    // ---- Backup detail meta ----
    const [backupMeta, setBackupMeta] = useState<{
        lastBackupTime: string | null
        lastAutoBackupTime: string | null
        blockingReason: string | null
    }>({ lastBackupTime: null, lastAutoBackupTime: null, blockingReason: null })

    // ---- Sync & Agent snapshots ----
    const lanSession = useMemo(() => getLanSessionRuntime(), [])
    const lanSnapshot = useSyncExternalStore(lanSession.subscribe, lanSession.getSnapshot, lanSession.getSnapshot)
    const agentBridgeStatus = useSyncExternalStore(
        subscribeAgentWorkspaceBridge,
        getAgentWorkspaceBridgeStatus,
        getAgentWorkspaceBridgeStatus,
    )

    // ---- Diagnostics (logs) state ----
    const diagnosticEvents = useDiagnosticsStore(state => state.events)
    const clearDiagnostics = useDiagnosticsStore(state => state.clear)
    const [logCursorId, setLogCursorId] = useState<string | null>(null)
    const [logPage, setLogPage] = useState(0)

    // Load trashed drafts & SQLite trashed images when entering Data Hub or trash section.
    const refreshExternalTrash = useCallback(async () => {
        try {
            const expired = await pruneExpiredTrashItems(useTrashStore.getState().items)
            if (expired.length > 0) removeTrashMany(expired)
        } catch {
            // Ignore prune failures.
        }
        try {
            await draftRepo.pruneExpiredTrash(Date.now())
            setDraftTrashItems(await draftRepo.listTrash())
        } catch {
            setDraftTrashItems([])
        }
    }, [draftRepo, removeTrashMany])

    useEffect(() => {
        void refreshExternalTrash()
    }, [refreshExternalTrash])

    const allTrashRows = useMemo<UnifiedTrashRow[]>(() => {
        const parentById = new Map<string, string | null>()
        for (const p of useSceneStore.getState().presets) {
            parentById.set(p.id, p.parentId ?? null)
        }
        for (const item of storeTrashItems) {
            if (item.kind === 'folder') {
                for (const p of item.folder.presets) {
                    parentById.set(p.id, p.parentId ?? null)
                }
            }
        }
        const rows: UnifiedTrashRow[] = [
            ...storeTrashItems.map(item => storeItemToUnifiedRow(item, parentById)),
            ...draftTrashItems.map(draftToUnifiedRow),
        ]
        rows.sort((a, b) => b.deletedAt - a.deletedAt)
        return rows
    }, [storeTrashItems, draftTrashItems])

    const visibleTrashRows = useMemo(
        () => filterTrashRows(allTrashRows, trashFilter).sort((a, b) => (
            TRASH_KIND_ORDER.indexOf(a.kindLabel) - TRASH_KIND_ORDER.indexOf(b.kindLabel)
        )),
        [allTrashRows, trashFilter],
    )

    // Clear selection & reset page whenever trash filter changes so invisible items are never purged.
    const handleSelectTrashFilter = useCallback((nextFilter: TrashFilterKind) => {
        setTrashFilter(nextFilter)
        setTrashPickedIds(new Set())
        setTrashPage(0)
    }, [])

    const trashPageCount = Math.max(1, Math.ceil(visibleTrashRows.length / PAGE_SIZE))
    const safeTrashPage = Math.min(trashPage, trashPageCount - 1)
    const pagedTrashRows = useMemo(
        () => visibleTrashRows.slice(safeTrashPage * PAGE_SIZE, (safeTrashPage + 1) * PAGE_SIZE),
        [visibleTrashRows, safeTrashPage],
    )

    const trashStrata = useMemo(() => toStrata(pagedTrashRows, row => row.kindLabel), [pagedTrashRows])
    const selectedTrashRow = useMemo(
        () => pagedTrashRows.find(row => row.id === trashCursorId) ?? pagedTrashRows[0] ?? null,
        [pagedTrashRows, trashCursorId],
    )

    const infoPageCount = Math.max(1, Math.ceil(infoItems.length / PAGE_SIZE))
    const safeInfoPage = Math.min(infoPage, infoPageCount - 1)
    const pagedInfoItems = useMemo(
        () => infoItems.slice(safeInfoPage * PAGE_SIZE, (safeInfoPage + 1) * PAGE_SIZE),
        [infoItems, safeInfoPage],
    )
    const selectedInfoRow = useMemo(
        () => infoItems.find(item => item.id === infoCursorId) ?? infoItems[0] ?? null,
        [infoItems, infoCursorId],
    )

    const logPageCount = Math.max(1, Math.ceil(diagnosticEvents.length / PAGE_SIZE))
    const safeLogPage = Math.min(logPage, logPageCount - 1)
    const pagedLogs = useMemo(
        () => diagnosticEvents.slice(safeLogPage * PAGE_SIZE, (safeLogPage + 1) * PAGE_SIZE),
        [diagnosticEvents, safeLogPage],
    )
    const logStrata = useMemo(() => {
        const dayOf = (event: { readonly occurredAt: string }) => describeLogDay(event.occurredAt)
        return toStrata(pagedLogs, dayOf).map(stratum => ({
            ...stratum,
            severities: diagnosticEvents.filter(event => dayOf(event) === stratum.label).map(logSeverityOf),
        }))
    }, [pagedLogs, diagnosticEvents])
    const selectedLogEvent = useMemo(
        () => diagnosticEvents.find(ev => ev.eventId === logCursorId) ?? diagnosticEvents[0] ?? null,
        [diagnosticEvents, logCursorId],
    )

    // ---- Info handlers ----
    const handleProcessInfoFiles = useCallback(async (files: File[]) => {
        if (files.length === 0) return
        if (files.length > MAX_METADATA_BATCH_FILES) {
            toast({
                title: t('dataHub.metadata.tooMany', '한 번에 최대 {{count}}장까지 읽을 수 있어요', { count: MAX_METADATA_BATCH_FILES }),
                variant: 'destructive',
            })
            return
        }
        setInfoLoading(true)
        try {
            const batch = await readMetadataBatch(files)
            const rows: DataInfoRow[] = batch.map(item => ({
                id: item.id,
                fileName: item.fileName,
                sizeBytes: item.sizeBytes,
                mimeType: item.mimeType,
                status: item.status,
                error: item.error,
                metadata: item.metadata,
            }))
            setInfoItems(rows)
            setInfoCursorId(rows[0]?.id ?? null)
            setInfoPage(0)
            toast({
                title: t('dataHub.metadata.completed', '이미지 {{count}}장의 정보를 읽었어요', { count: rows.length }),
                variant: 'success',
            })
        } catch (error) {
            const { guidance } = getSafeErrorGuidance(error, { operation: 'metadata.parse', category: 'image_processing', code: 'METADATA_PARSE_FAILED' })
            toast({
                title: t('dataHub.metadata.failed', '이미지 정보를 읽지 못했어요'),
                description: guidance.cause,
                variant: 'destructive',
            })
        } finally {
            setInfoLoading(false)
        }
    }, [t])

    const handleLoadRecentGenerated = useCallback(async () => {
        if (infoLoading) return
        setInfoLoading(true)
        try {
            const index = getRuntimeImageIndex()
            const page = await index.queryPage({
                folderId: null,
                sortBy: 'created_desc',
                page: 0,
                pageSize: 500,
            })
            const rows: DataInfoRow[] = []
            const BATCH_CONCURRENCY = 10
            for (let i = 0; i < page.items.length; i += BATCH_CONCURRENCY) {
                const slice = page.items.slice(i, i + BATCH_CONCURRENCY)
                const batchRows = await Promise.all(slice.map(async item => {
                    const detail = await index.getDetail(item.id).catch(() => null)
                    let parsedParams: Record<string, unknown> = {}
                    if (detail?.parsedParamsJson) {
                        try {
                            const obj = JSON.parse(detail.parsedParamsJson) as unknown
                            if (obj && typeof obj === 'object') parsedParams = obj as Record<string, unknown>
                        } catch {
                            // Ignore malformed JSON
                        }
                    }
                    const hasMeta = Boolean(detail && (detail.prompt || item.seed !== null || parsedParams.sampler))
                    const validSource = detail?.rawFormat === 'exif'
                        || detail?.rawFormat === 'sidecar'
                        || detail?.rawFormat === 'stealth_alpha'
                        || detail?.rawFormat === 'stealth_rgb'
                        || detail?.rawFormat === 'text_chunk'
                        ? detail.rawFormat
                        : undefined
                    return {
                        id: item.id,
                        fileName: item.fileName,
                        sizeBytes: item.fileSize,
                        mimeType: item.fileName.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png',
                        previewUrl: item.thumbUrl
                            ?? (item.filePath && !item.filePath.startsWith('memory:') && (isDesktopRuntime || isMobileRuntime)
                                ? toNativeAssetUrl(item.filePath)
                                : null),
                        status: hasMeta ? 'found' : 'empty',
                        error: null,
                        metadata: hasMeta && detail ? {
                            prompt: detail.prompt ?? '',
                            negativePrompt: detail.negativePrompt ?? '',
                            model: item.model || undefined,
                            seed: item.seed ?? undefined,
                            width: item.width || undefined,
                            height: item.height || undefined,
                            steps: typeof parsedParams.steps === 'number' ? parsedParams.steps : undefined,
                            cfgScale: typeof parsedParams.scale === 'number' ? parsedParams.scale : undefined,
                            cfgRescale: typeof parsedParams.cfg_rescale === 'number' ? parsedParams.cfg_rescale : undefined,
                            sampler: typeof parsedParams.sampler === 'string' ? parsedParams.sampler : undefined,
                            scheduler: typeof parsedParams.noise_schedule === 'string' ? parsedParams.noise_schedule : undefined,
                            source: validSource,
                            characterPrompts: [],
                            negativeCharacterPrompts: [],
                            hasVibeTransfer: false,
                            hasCharacterReference: false,
                            vibeTransferInfo: [],
                            characterReferenceInfo: [],
                        } : null,
                    } satisfies DataInfoRow
                }))
                rows.push(...batchRows)
            }
            setInfoItems(rows)
            setInfoCursorId(rows[0]?.id ?? null)
            setInfoPage(0)
            toast({
                title: rows.length > 0
                    ? t('dataHub.info.loadedRecent', '최근 생성 이미지 {{count}}장의 정보를 읽었어요', { count: rows.length })
                    : t('dataHub.info.noRecent', '읽을 생성 이미지가 아직 없어요'),
            })
        } catch (error) {
            const { guidance } = getSafeErrorGuidance(error, { operation: 'metadata.load-recent', category: 'persistence' })
            toast({
                title: t('dataHub.metadata.failed', '최근 이미지 정보를 읽지 못했어요'),
                description: guidance.cause,
                variant: 'destructive',
            })
        } finally {
            setInfoLoading(false)
        }
    }, [infoLoading, t])

    const handleExportInfo = useCallback(async () => {
        if (infoItems.length === 0) return
        const batchLike = infoItems.map((row, index) => ({
            id: row.id,
            index,
            fileName: row.fileName,
            sizeBytes: row.sizeBytes,
            lastModified: 0,
            mimeType: row.mimeType,
            status: row.status,
            error: row.error ?? null,
            metadata: row.metadata,
        }))
        try {
            await exportTextFile({
                suggestedName: `nai-blue-metadata-${new Date().toISOString().slice(0, 10)}.json`,
                content: serializeMetadataBatchJson(batchLike),
                mimeType: 'application/json',
                dialogTitle: t('dataHub.metadata.exportTitle', '이미지 정보 내보내기'),
            })
            toast({ title: t('dataHub.info.exported', '읽은 정보를 JSON 파일로 내보냈어요'), variant: 'success' })
        } catch (error) {
            const { guidance } = getSafeErrorGuidance(error, { operation: 'metadata.export', category: 'local_io' })
            toast({
                title: t('dataHub.metadata.exportFailed', '내보내지 못했어요'),
                description: guidance.cause,
                variant: 'destructive',
            })
        }
    }, [infoItems, t])

    // ---- Trash restore & purge handlers ----
    const getSelectedTrashTargets = useCallback((): UnifiedTrashRow[] => {
        if (trashPickedIds.size > 0) {
            return visibleTrashRows.filter(row => trashPickedIds.has(row.id))
        }
        return selectedTrashRow ? [selectedTrashRow] : []
    }, [trashPickedIds, visibleTrashRows, selectedTrashRow])

    const handleRestoreTrashRows = useCallback(async () => {
        if (trashBusy) return
        const targets = getSelectedTrashTargets()
        if (targets.length === 0) return
        setTrashBusy(true)

        try {
            // Parent-first restore order: folder (shallowest) -> scene/draft -> preset -> character -> image.
            const ordered = sortTrashRowsForRestore(targets)
            let restoredCount = 0
            let failedCount = 0

            for (const row of ordered) {
                if (row.source === 'store') {
                    const storeItem = useTrashStore.getState().items.find(item => item.id === row.sourceId)
                    if (!storeItem) continue
                    const result = await restoreTrashItem(storeItem)
                    if (result.success) {
                        removeTrashOne(storeItem.id)
                        restoredCount += 1
                    } else {
                        failedCount += 1
                    }
                } else if (row.source === 'draft') {
                    const res = await draftRepo.restoreFromTrash(row.sourceId).catch(() => ({ status: 'missing' as const }))
                    if (res.status === 'restored') {
                        announceGuidedDraftChange()
                        restoredCount += 1
                    } else {
                        failedCount += 1
                    }
                }
            }

            setTrashPickedIds(new Set())
            await refreshExternalTrash()

            if (restoredCount > 0 && failedCount === 0) {
                toast({
                    title: t('trash.restoredMany', '{{count}}개를 원래 자리로 되살렸어요', { count: restoredCount }),
                    variant: 'success',
                })
            } else if (restoredCount > 0 && failedCount > 0) {
                toast({
                    title: t('trash.restoredPartial', '{{ok}}개 되살림 · {{fail}}개는 충돌이나 오류로 남겼어요', {
                        ok: restoredCount,
                        fail: failedCount,
                    }),
                    variant: 'destructive',
                })
            } else {
                toast({
                    title: t('trash.restoreFailed', '되살리지 못했어요 (같은 항목이 이미 있거나 파일에 접근할 수 없어요)'),
                    variant: 'destructive',
                })
            }
        } finally {
            setTrashBusy(false)
        }
    }, [trashBusy, getSelectedTrashTargets, removeTrashOne, draftRepo, refreshExternalTrash, t])

    const executePurgeRows = useCallback(async (targets: readonly UnifiedTrashRow[]) => {
        if (trashBusy || targets.length === 0) return
        setTrashBusy(true)
        try {
            let purgedCount = 0
            let failedCount = 0
            const storeIdsToRemove: string[] = []

            for (const row of targets) {
                if (row.source === 'store') {
                    const storeItem = useTrashStore.getState().items.find(item => item.id === row.sourceId)
                    if (!storeItem) continue
                    const outcome = await permanentlyRemoveTrashItem(storeItem)
                    if (outcome.success) {
                        storeIdsToRemove.push(storeItem.id)
                        purgedCount += 1
                    } else {
                        failedCount += 1
                    }
                } else if (row.source === 'draft') {
                    const ok = await draftRepo.permanentlyDeleteFromTrash(row.sourceId).catch(() => false)
                    if (ok) purgedCount += 1
                    else failedCount += 1
                }
            }

            if (storeIdsToRemove.length > 0) removeTrashMany(storeIdsToRemove)
            setTrashPickedIds(new Set())
            await refreshExternalTrash()

            if (failedCount > 0) {
                toast({
                    title: t('trash.deletePartial', '{{ok}}개 영구 삭제 · {{fail}}개는 삭제하지 못했어요', {
                        ok: purgedCount,
                        fail: failedCount,
                    }),
                    variant: 'destructive',
                })
            } else if (purgedCount > 0) {
                toast({
                    title: t('trash.purgedMany', '{{count}}개를 영구 삭제했어요', { count: purgedCount }),
                })
            }
        } finally {
            setTrashBusy(false)
        }
    }, [trashBusy, draftRepo, removeTrashMany, refreshExternalTrash, t])

    // ---- Registered Data shortcuts (ONE registration per ActionId on data-main) ----
    useWorkbenchAction({
        actionId: 'data.openFile',
        blockId: 'data-main',
        page: 'data',
        label: activeSection === 'backup' ? '백업 복원' : '이미지 고르기',
        when: () => activeSection === 'info' || activeSection === 'backup',
        run: () => {
            if (activeSection === 'info') {
                infoFileInputRef.current?.click()
                return true
            }
            if (activeSection === 'backup') {
                void backupRef.current?.importBackup()
                return true
            }
            return false
        },
    })

    useWorkbenchAction({
        actionId: 'data.export',
        blockId: 'data-main',
        page: 'data',
        label: activeSection === 'backup' ? '백업 내보내기' : '내보내기',
        when: () => activeSection === 'info' || activeSection === 'backup' || activeSection === 'logs',
        run: () => {
            if (activeSection === 'info') {
                void handleExportInfo()
                return true
            }
            if (activeSection === 'backup') {
                void backupRef.current?.exportBackup()
                return true
            }
            if (activeSection === 'logs' && diagnosticEvents.length > 0) {
                downloadDiagnosticsExport(diagnosticEvents)
                toast({ title: '진단 기록을 JSON 파일로 내보냈어요', variant: 'success' })
                return true
            }
            return false
        },
    })

    useWorkbenchAction({
        actionId: 'data.copySummary',
        blockId: 'data-main',
        page: 'data',
        label: '요약 복사',
        when: () => activeSection === 'logs' && selectedLogEvent !== null,
        run: () => {
            if (!selectedLogEvent) return false
            void copyDiagnosticEvent(selectedLogEvent, 'summary')
            toast({ title: '진단 기록 요약을 복사했어요' })
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'data.restoreTrash',
        blockId: 'data-main',
        page: 'data',
        label: '되살리기',
        when: () => activeSection === 'trash' && visibleTrashRows.length > 0,
        run: () => {
            void handleRestoreTrashRows()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'data.filterTrash',
        blockId: 'data-main',
        page: 'data',
        label: '필터 전환',
        when: () => activeSection === 'trash',
        run: () => {
            handleSelectTrashFilter(nextTrashFilter(trashFilter))
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'pager.prev',
        blockId: 'data-main',
        page: 'data',
        label: '이전 페이지',
        when: () => activeSection === 'trash' || activeSection === 'info' || activeSection === 'logs',
        run: () => {
            if (activeSection === 'trash' && safeTrashPage > 0) {
                setTrashPage(p => Math.max(0, p - 1))
                return true
            }
            if (activeSection === 'info' && safeInfoPage > 0) {
                setInfoPage(p => Math.max(0, p - 1))
                return true
            }
            if (activeSection === 'logs' && safeLogPage > 0) {
                setLogPage(p => Math.max(0, p - 1))
                return true
            }
            return false
        },
    })

    useWorkbenchAction({
        actionId: 'pager.next',
        blockId: 'data-main',
        page: 'data',
        label: '다음 페이지',
        when: () => activeSection === 'trash' || activeSection === 'info' || activeSection === 'logs',
        run: () => {
            if (activeSection === 'trash' && safeTrashPage < trashPageCount - 1) {
                setTrashPage(p => Math.min(trashPageCount - 1, p + 1))
                return true
            }
            if (activeSection === 'info' && safeInfoPage < infoPageCount - 1) {
                setInfoPage(p => Math.min(infoPageCount - 1, p + 1))
                return true
            }
            if (activeSection === 'logs' && safeLogPage < logPageCount - 1) {
                setLogPage(p => Math.min(logPageCount - 1, p + 1))
                return true
            }
            return false
        },
    })

    const handleMainKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        const targetEl = event.target as HTMLElement | null
        if (targetEl?.matches('input, textarea, select')) return
        const onInteractiveControl = Boolean(targetEl?.closest('button, a, [role="tab"]'))

        if (activeSection === 'info') {
            if (event.key === 'Enter' && infoItems.length === 0) {
                event.preventDefault()
                void handleLoadRecentGenerated()
                return
            }
            if (event.key === 'Delete' && selectedInfoRow) {
                event.preventDefault()
                setInfoItems(curr => curr.filter(row => row.id !== selectedInfoRow.id))
                return
            }
            if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && pagedInfoItems.length > 0) {
                event.preventDefault()
                const idx = Math.max(0, pagedInfoItems.findIndex(r => r.id === selectedInfoRow?.id))
                const next = pagedInfoItems[(idx + (event.key === 'ArrowDown' ? 1 : -1) + pagedInfoItems.length) % pagedInfoItems.length]
                if (next) setInfoCursorId(next.id)
                return
            }
        }

        if (activeSection === 'trash' && pagedTrashRows.length > 0) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const idx = Math.max(0, pagedTrashRows.findIndex(r => r.id === selectedTrashRow?.id))
                const next = pagedTrashRows[(idx + (event.key === 'ArrowDown' ? 1 : -1) + pagedTrashRows.length) % pagedTrashRows.length]
                if (next) setTrashCursorId(next.id)
                return
            }
            if (event.key === ' ' && !onInteractiveControl && selectedTrashRow) {
                event.preventDefault()
                setTrashPickedIds(curr => {
                    const next = new Set(curr)
                    if (next.has(selectedTrashRow.id)) next.delete(selectedTrashRow.id)
                    else next.add(selectedTrashRow.id)
                    return next
                })
                return
            }
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
                event.preventDefault()
                setTrashPickedIds(new Set(visibleTrashRows.map(r => r.id)))
                return
            }
            if (event.shiftKey && event.key === 'Delete' && getSelectedTrashTargets().length > 0) {
                event.preventDefault()
                setConfirmPurgeMode('selected')
                return
            }
        }

        if (activeSection === 'logs' && pagedLogs.length > 0) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const idx = Math.max(0, pagedLogs.findIndex(ev => ev.eventId === selectedLogEvent?.eventId))
                const next = pagedLogs[(idx + (event.key === 'ArrowDown' ? 1 : -1) + pagedLogs.length) % pagedLogs.length]
                if (next) setLogCursorId(next.eventId)
            }
        }
    }

    const syncPhaseLabel = lanSnapshot.phase === 'connected' || lanSnapshot.phase === 'syncing'
        ? '연결됨'
        : lanSnapshot.phase === 'awaiting-peer'
            ? '코드 대기 중'
            : lanSnapshot.phase === 'error'
                ? '확인 필요'
                : '연결 안 됨'

    const menuMeta = useMemo<Partial<Record<DataSectionId, string>>>(() => ({
        trash: allTrashRows.length > 0 ? String(allTrashRows.length) : '',
        r2: r2Profile.r2.accountId && r2Profile.r2.bucket ? '설정됨' : '',
        sync: lanSnapshot.phase === 'connected' ? '연결됨' : '',
        logs: diagnosticEvents.length > 0 ? String(diagnosticEvents.length) : '',
    }), [allTrashRows.length, r2Profile.r2.accountId, r2Profile.r2.bucket, lanSnapshot.phase, diagnosticEvents.length])

    const currentFilterLabel = TRASH_FILTER_OPTIONS.find(opt => opt.id === trashFilter)?.label ?? '전체'
    const isFormLight = activeSection === 'r2' || activeSection === 'backup' || activeSection === 'sync'

    const purgeDialogTargets = confirmPurgeMode === 'all'
        ? allTrashRows
        : confirmPurgeMode === 'filter'
            ? visibleTrashRows
            : getSelectedTrashTargets()

    const remoteBlocks = useMemo<readonly MobileRemoteAction[]>(() => DATA_SECTIONS.map(item => ({
        id: item.id,
        label: item.label,
        active: !mobileDetailOpen && item.id === activeSection,
        onTrigger: () => selectSection(item.id),
    })), [mobileDetailOpen, activeSection, selectSection])

    const remoteActions = useMemo<readonly MobileRemoteAction[]>(() => {
        const list: MobileRemoteAction[] = [
            {
                id: 'detail',
                label: '상세 보기',
                icon: <Info className="h-4 w-4 shrink-0" aria-hidden="true" />,
                active: mobileDetailOpen,
                onTrigger: () => {
                    if (mobileDetailOpen) closeMobileDetail()
                    else setMobileDetailOpen(true)
                },
            },
        ]
        if (activeSection === 'info') {
            list.push({
                id: 'pick-info',
                label: '이미지 고르기',
                icon: <FolderOpen className="h-4 w-4 shrink-0" aria-hidden="true" />,
                disabled: infoLoading,
                onTrigger: () => infoFileInputRef.current?.click(),
            })
        } else if (activeSection === 'trash') {
            list.push({
                id: 'restore-trash',
                label: '되살리기',
                icon: <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />,
                disabled: visibleTrashRows.length === 0 || trashBusy,
                onTrigger: () => { void handleRestoreTrashRows() },
            })
        } else if (activeSection === 'backup') {
            list.push({
                id: 'export-backup',
                label: '백업 내보내기',
                icon: <Download className="h-4 w-4 shrink-0" aria-hidden="true" />,
                onTrigger: () => { void backupRef.current?.exportBackup() },
            })
        } else if (activeSection === 'logs') {
            list.push({
                id: 'copy-log',
                label: '요약 복사',
                icon: <ClipboardCopy className="h-4 w-4 shrink-0" aria-hidden="true" />,
                disabled: !selectedLogEvent,
                onTrigger: () => {
                    if (!selectedLogEvent) return
                    void copyDiagnosticEvent(selectedLogEvent, 'summary')
                    toast({ title: '요약을 복사했어요' })
                },
            })
        }
        return list
    }, [
        mobileDetailOpen,
        activeSection,
        infoLoading,
        visibleTrashRows.length,
        trashBusy,
        handleRestoreTrashRows,
        selectedLogEvent,
    ])

    return (
        <PageFrame
            columns={3}
            className={cn(
                'nb-ds-frame',
                mobileDetailOpen && 'nb-ds-mobile-detail-open',
            )}
        >
            <DataMenuBlock
                section={activeSection}
                meta={menuMeta}
                onSelectSection={selectSection}
            />

            <PageMain blockId="data-main" elementRef={mainBlockRef} light={isFormLight}>
                <input
                    ref={infoFileInputRef}
                    type="file"
                    accept="image/png,image/webp,image/jpeg,.nai-blue.json,.nais2.json,application/json"
                    multiple
                    className="hidden"
                    onChange={event => {
                        void handleProcessInfoFiles(Array.from(event.target.files ?? []))
                        event.target.value = ''
                    }}
                />

                <div className="nb-ds-mobile-tabs-bar">
                    <div
                        ref={mobileTabsRef}
                        className="nb-ds-mobile-tabs"
                        role="tablist"
                        aria-label={t('dataHub.menuAria', '데이터 항목')}
                    >
                        {DATA_SECTIONS.map(item => (
                            <button
                                key={item.id}
                                type="button"
                                role="tab"
                                aria-selected={item.id === activeSection}
                                data-current={item.id === activeSection ? 'true' : undefined}
                                className="nb-ds-mobile-tab"
                                onClick={() => selectSection(item.id)}
                            >
                                <span>{item.label}</span>
                                {menuMeta[item.id] && (
                                    <span className="nb-ds-mobile-tab-meta">{menuMeta[item.id]}</span>
                                )}
                            </button>
                        ))}
                    </div>
                    {hasMoreTabsRight && (
                        <button
                            type="button"
                            className="nb-ds-mobile-scroll-cue"
                            aria-label="오른쪽 섹션 더 보기"
                            onClick={() => mobileTabsRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
                        >
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </button>
                    )}
                </div>

                <header className="nb-ds-head">
                    <ZoneHead title={currentSectionMeta.label} zoneId="data-main" slot="main" />
                    <OverflowRow label={currentSectionMeta.label}>
                        {activeSection === 'info' && infoItems.length > 0
                            && overflowNote(`${infoItems.length}장 · 메타데이터 ${infoItems.filter(item => item.status === 'found').length}장`)}
                        {activeSection === 'trash' && allTrashRows.length > 0
                            && overflowNote(`${visibleTrashRows.length}개`)}
                        {activeSection === 'sync' && overflowNote(syncPhaseLabel)}
                        {activeSection === 'logs' && diagnosticEvents.length > 0
                            && overflowNote(`최근 ${diagnosticEvents.length}건`)}
                        {activeSection === 'info' && (
                            <>
                                    <Button type="button" size="sm" variant="outline" disabled={infoLoading} onClick={() => infoFileInputRef.current?.click()}>
                                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                                        이미지 고르기
                                        <ShortcutBadge actionId="data.openFile" />
                                    </Button>
                                    <Button type="button" size="sm" variant="secondary" disabled={infoLoading} onClick={() => void handleLoadRecentGenerated()}>
                                        {infoLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />}
                                        최근 생성 이미지 읽기
                                    </Button>
                                    {infoItems.length > 0 && (
                                        <Button type="button" size="sm" variant="outline" onClick={() => void handleExportInfo()}>
                                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                            결과 내보내기
                                            <ShortcutBadge actionId="data.export" />
                                        </Button>
                                    )}
                            </>
                        )}

                        {activeSection === 'trash' && (
                            <>
                                    <div className="nb-ds-choice" role="tablist" aria-label="휴지통 종류 필터">
                                        {TRASH_FILTER_OPTIONS.map(opt => (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                role="tab"
                                                aria-selected={trashFilter === opt.id}
                                                data-current={trashFilter === opt.id ? 'true' : undefined}
                                                className="nb-ds-choice-btn"
                                                onClick={() => handleSelectTrashFilter(opt.id)}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    {trashFilter !== 'all' && visibleTrashRows.length > 0 && (
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            className="text-destructive"
                                            data-testid="trash-clear-filter-btn"
                                            onClick={() => setConfirmPurgeMode('filter')}
                                        >
                                            현재 필터 비우기 ({visibleTrashRows.length})
                                        </Button>
                                    )}
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="text-destructive"
                                        disabled={allTrashRows.length === 0}
                                        onClick={() => setConfirmPurgeMode('all')}
                                    >
                                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                        전체 비우기
                                    </Button>
                            </>
                        )}

                        {activeSection === 'logs' && (
                            <>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!selectedLogEvent}
                                        onClick={() => {
                                            if (selectedLogEvent) {
                                                void copyDiagnosticEvent(selectedLogEvent, 'summary')
                                                toast({ title: '요약을 복사했어요' })
                                            }
                                        }}
                                    >
                                        <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                                        요약 복사
                                        <ShortcutBadge actionId="data.copySummary" />
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={diagnosticEvents.length === 0}
                                        onClick={() => {
                                            downloadDiagnosticsExport(diagnosticEvents)
                                            toast({ title: '진단 기록을 내보냈어요', variant: 'success' })
                                        }}
                                    >
                                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                        JSON 내보내기
                                        <ShortcutBadge actionId="data.export" />
                                    </Button>
                                    {diagnosticEvents.length > 0 && (
                                        <Button type="button" size="sm" variant="ghost" onClick={clearDiagnostics}>
                                            목록 비우기
                                        </Button>
                                    )}
                            </>
                        )}
                        <OverflowItem key="detail" keep={9} className="nb-ds-mobile-only">
                            <button
                                type="button"
                                className="nb-act text-xs"
                                aria-expanded={mobileDetailOpen}
                                data-current={mobileDetailOpen ? 'true' : undefined}
                                data-testid="data-mobile-detail-trigger"
                                onClick={() => {
                                    if (mobileDetailOpen) closeMobileDetail()
                                    else setMobileDetailOpen(true)
                                }}
                            >
                                <Info className="h-4 w-4" aria-hidden="true" />
                                <span>상세</span>
                            </button>
                        </OverflowItem>
                    </OverflowRow>
                </header>

                <div
                    ref={mainBodyRef}
                    tabIndex={-1}
                    className="nb-ds-body"
                    onKeyDown={handleMainKeyDown}
                >
                    {activeSection === 'info' && (
                        infoItems.length > 0 ? (
                            <div data-testid="data-info-list">
                                <div className="nb-stack-list">
                                    {pagedInfoItems.map(item => {
                                        const current = item.id === selectedInfoRow?.id
                                        return (
                                            <div
                                                key={item.id}
                                                role="button"
                                                tabIndex={0}
                                                className="nb-stack-row nb-ds-item"
                                                data-current={current ? 'true' : undefined}
                                                data-active-ring={current ? 'true' : undefined}
                                                onClick={() => {
                                                    setInfoCursorId(item.id)
                                                    if (isNarrowViewport()) setMobileDetailOpen(true)
                                                }}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter') {
                                                        setInfoCursorId(item.id)
                                                        if (isNarrowViewport()) setMobileDetailOpen(true)
                                                    }
                                                }}
                                            >
                                                {item.previewUrl ? (
                                                    <img src={item.previewUrl} alt="" className="nb-ds-item-thumb" loading="lazy" />
                                                ) : (
                                                    <span className="nb-ds-item-thumb inline-grid place-items-center text-muted-foreground">
                                                        <ScanSearch className="h-4 w-4" aria-hidden="true" />
                                                    </span>
                                                )}
                                                <div className="nb-ds-item-main">
                                                    <span className="nb-ds-item-title">{item.fileName}</span>
                                                    <span className="nb-ds-item-sub">
                                                        {item.metadata?.prompt || '메타데이터 없음'}
                                                    </span>
                                                </div>
                                                <span className="nb-ds-item-meta">
                                                    {item.metadata?.seed !== undefined ? `seed ${item.metadata.seed}` : '—'}
                                                </span>
                                            </div>
                                        )
                                    })}
                                </div>
                                {infoPageCount > 1 && (
                                    <div className="nb-ds-pager">
                                        <span>페이지 {safeInfoPage + 1} / {infoPageCount}</span>
                                        <div className="flex gap-2">
                                            <Button type="button" size="sm" variant="outline" disabled={safeInfoPage === 0} onClick={() => setInfoPage(p => Math.max(0, p - 1))}>이전</Button>
                                            <Button type="button" size="sm" variant="outline" disabled={safeInfoPage >= infoPageCount - 1} onClick={() => setInfoPage(p => Math.min(infoPageCount - 1, p + 1))}>다음</Button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="nb-ds-guide" data-testid="data-info-guide">
                                <h3>이미지에 든 생성 정보 읽기</h3>
                                <div className="nb-ds-guide-row">
                                    <b>이미지 고르기</b>
                                    <span>PNG · WebP · JPEG 파일을 한 번에 최대 500장까지 읽거나, 최근 생성 이미지 읽기로 바로 불러와요.</span>
                                </div>
                                <div className="nb-ds-guide-row">
                                    <b>정보 보기</b>
                                    <span>목록에서 항목을 고르면 오른쪽 상세 패널에 프롬프트 · UC · 해상도 · 샘플러 · 스텝 · 시드가 보여요.</span>
                                </div>
                                <div className="nb-ds-guide-row">
                                    <b>내보내기</b>
                                    <span>결과 내보내기로 읽은 메타데이터를 JSON 파일 하나로 저장해요.</span>
                                </div>
                            </div>
                        )
                    )}

                    {activeSection === 'trash' && (
                        visibleTrashRows.length > 0 ? (
                            <div data-testid="data-trash-list">
                                {trashPickedIds.size > 0 && (
                                    <div className="mb-3 flex items-center gap-2.5 whitespace-nowrap rounded-control bg-accent px-3 py-1.5 text-sm">
                                        <span className="flex-none">{trashPickedIds.size}개 선택됨</span>
                                        <OverflowRow label="고른 휴지통 항목">
                                            <Button type="button" size="sm" onClick={() => void handleRestoreTrashRows()}>
                                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                                선택 되살리기
                                            </Button>
                                            <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmPurgeMode('selected')}>
                                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                                선택 영구 삭제
                                            </Button>
                                            <Button type="button" size="sm" variant="ghost" onClick={() => setTrashPickedIds(new Set())}>
                                                선택 해제
                                            </Button>
                                        </OverflowRow>
                                    </div>
                                )}
                                <div className="nb-ds-strata">{trashStrata.map(stratum => (
                                    <section key={stratum.label}>
                                        {/* One kind under its own filter needs no head: the filter already names it. */}
                                        {(trashFilter === 'all' || trashStrata.length > 1) && (
                                            <div className="nb-stratum-head">
                                                <h3 className="nb-stratum-title">{stratum.label}</h3>
                                                <span className="nb-stratum-meta">
                                                    {visibleTrashRows.filter(row => row.kindLabel === stratum.label).length}개
                                                </span>
                                            </div>
                                        )}
                                        <div className="nb-stack-list">
                                            {stratum.rows.map(row => {
                                                const current = row.id === selectedTrashRow?.id
                                                const picked = trashPickedIds.has(row.id)
                                                const location = row.location === row.kindLabel ? '' : row.location
                                                return (
                                                    <div
                                                        key={row.id}
                                                        role="button"
                                                        tabIndex={0}
                                                        className="nb-stack-row nb-ds-item"
                                                        data-current={current ? 'true' : undefined}
                                                        data-active-ring={current ? 'true' : undefined}
                                                        data-selected={picked ? 'true' : undefined}
                                                        onClick={() => {
                                                            setTrashCursorId(row.id)
                                                            if (isNarrowViewport()) setMobileDetailOpen(true)
                                                        }}
                                                        onKeyDown={e => {
                                                            if (e.key === 'Enter') {
                                                                setTrashCursorId(row.id)
                                                                if (isNarrowViewport()) setMobileDetailOpen(true)
                                                            }
                                                        }}
                                                    >
                                                        <button
                                                            type="button"
                                                            className="nb-ds-item-check"
                                                            aria-label={`${row.title} 선택`}
                                                            aria-pressed={picked}
                                                            onClick={event => {
                                                                event.stopPropagation()
                                                                setTrashCursorId(row.id)
                                                                setTrashPickedIds(curr => {
                                                                    const next = new Set(curr)
                                                                    if (next.has(row.id)) next.delete(row.id)
                                                                    else next.add(row.id)
                                                                    return next
                                                                })
                                                            }}
                                                        >
                                                            {picked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                                                        </button>
                                                        <div className="nb-ds-item-main">
                                                            <span className="nb-ds-item-title">{row.title}</span>
                                                            {location && <span className="nb-ds-item-sub">{location}</span>}
                                                        </div>
                                                        <span className="nb-ds-item-meta">
                                                            {daysRemainingUntilExpiry(row.expiresAt)}일 남음
                                                        </span>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </section>
                                ))}</div>
                                {trashPageCount > 1 && (
                                    <div className="nb-ds-pager">
                                        <span>페이지 {safeTrashPage + 1} / {trashPageCount}</span>
                                        <div className="flex gap-2">
                                            <Button type="button" size="sm" variant="outline" disabled={safeTrashPage === 0} onClick={() => setTrashPage(p => Math.max(0, p - 1))}>이전</Button>
                                            <Button type="button" size="sm" variant="outline" disabled={safeTrashPage >= trashPageCount - 1} onClick={() => setTrashPage(p => Math.min(trashPageCount - 1, p + 1))}>다음</Button>
                                        </div>
                                    </div>
                                )}
                                <p className="nb-ds-foot-note">지운 지 30일이 지나면 자동으로 영구 삭제돼요.</p>
                            </div>
                        ) : (
                            <div className="nb-ds-empty" data-testid="data-trash-empty">
                                <Trash2 className="h-8 w-8 opacity-45" aria-hidden="true" />
                                <p>
                                    {allTrashRows.length > 0
                                        ? `${currentFilterLabel} 종류로 지운 항목이 없어요.`
                                        : '휴지통이 비어 있어요. 이미지·씬·폴더·프리셋·캐릭터를 지우면 여기에 모이고 30일 동안 되살릴 수 있어요.'}
                                </p>
                            </div>
                        )
                    )}

                    {activeSection === 'r2' && (
                        runtimeCapabilities.r2ForegroundUpload.supported ? (
                            <div className="nb-ds-form nb-ds-form-wide" data-testid="data-r2-section">
                                <NativeR2SetupPanel
                                    assetProfile={r2Profile}
                                    localRoot={r2LocalRoot}
                                    onLocalRootChange={setR2LocalRoot}
                                    onPersistAssetProfile={persistAssetProfile}
                                />
                            </div>
                        ) : (
                            <MobileUnsupportedNotice
                                title="모바일에서는 Cloudflare R2 대량 업로드를 지원하지 않아요"
                                reason={runtimeCapabilities.r2ForegroundUpload.reason ?? '모바일 환경에서는 대량 폴더 업로드와 백그라운드 전송이 제한돼요.'}
                                alternative={runtimeCapabilities.r2ForegroundUpload.alternative ?? '데스크톱 앱에서 R2 업로드를 실행하거나, 기기 연결·백업으로 데이터를 옮겨 주세요.'}
                            />
                        )
                    )}

                    {activeSection === 'backup' && (
                        <DataBackupSection ref={backupRef} onMetaChange={setBackupMeta} />
                    )}

                    {activeSection === 'sync' && (
                        <div className="nb-ds-form nb-ds-form-wide">
                            <DeviceConnectionPanel onOpenBackup={() => selectSection('backup')} />
                        </div>
                    )}

                    {activeSection === 'agents' && (
                        isMobileRuntime ? (
                            <MobileUnsupportedNotice
                                title="모바일에서는 AI 접속(MCP)을 지원하지 않아요"
                                reason="모바일 OS에서는 로컬 프로세스 연결과 외부 작업 폴더 감시를 허용하지 않아요."
                                alternative="Windows, macOS 또는 Linux 데스크톱 앱에서 AI 접속을 등록하고 관리해 주세요."
                            />
                        ) : (
                            <div className="nb-ds-form nb-ds-form-wide" data-testid="data-agents-section">
                                <AgentCommandPanel />
                            </div>
                        )
                    )}

                    {activeSection === 'logs' && (
                        diagnosticEvents.length > 0 ? (
                            <div data-testid="data-logs-list">
                                <div className="nb-ds-strata">{logStrata.map(stratum => (
                                    <section key={stratum.label}>
                                        <div className="nb-stratum-head">
                                            <h3 className="nb-stratum-title">{stratum.label}</h3>
                                            {/* Names each icon once for the rows below. */}
                                            <span className="nb-stratum-meta inline-flex shrink-0 gap-3">
                                                {Object.entries(LOG_SEVERITIES).map(([severity, { label, icon: Icon, tone }]) => {
                                                    const count = stratum.severities.filter(item => item === severity).length
                                                    return count > 0 && (
                                                        <span key={severity} className="inline-flex items-center gap-1">
                                                            <Icon className={cn('h-4 w-4', tone)} aria-hidden="true" />
                                                            {label} {count}
                                                        </span>
                                                    )
                                                })}
                                            </span>
                                        </div>
                                        <div className="nb-stack-list">
                                            {stratum.rows.map(ev => {
                                                const current = ev.eventId === selectedLogEvent?.eventId
                                                const { label, icon: Icon, tone } = LOG_SEVERITIES[logSeverityOf(ev)]
                                                return (
                                                    <div
                                                        key={ev.eventId}
                                                        role="button"
                                                        tabIndex={0}
                                                        className="nb-stack-row nb-ds-item"
                                                        data-current={current ? 'true' : undefined}
                                                        data-active-ring={current ? 'true' : undefined}
                                                        onClick={() => {
                                                            setLogCursorId(ev.eventId)
                                                            if (isNarrowViewport()) setMobileDetailOpen(true)
                                                        }}
                                                        onKeyDown={e => {
                                                            if (e.key === 'Enter') {
                                                                setLogCursorId(ev.eventId)
                                                                if (isNarrowViewport()) setMobileDetailOpen(true)
                                                            }
                                                        }}
                                                    >
                                                        <span className={cn('flex-none', tone)} title={label}>
                                                            <Icon className="h-5 w-5" aria-hidden="true" />
                                                            <span className="sr-only">{label}</span>
                                                        </span>
                                                        <div className="nb-ds-item-main">
                                                            <span className="nb-ds-item-title">{ev.userSummary}</span>
                                                            <span className="nb-ds-item-sub">{ev.recommendedAction}</span>
                                                        </div>
                                                        <time className="nb-ds-item-meta" dateTime={ev.occurredAt}>
                                                            {new Date(ev.occurredAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}
                                                        </time>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </section>
                                ))}</div>
                                {logPageCount > 1 && (
                                    <div className="nb-ds-pager">
                                        <span>페이지 {safeLogPage + 1} / {logPageCount}</span>
                                        <div className="flex gap-2">
                                            <Button type="button" size="sm" variant="outline" disabled={safeLogPage === 0} onClick={() => setLogPage(p => Math.max(0, p - 1))}>이전</Button>
                                            <Button type="button" size="sm" variant="outline" disabled={safeLogPage >= logPageCount - 1} onClick={() => setLogPage(p => Math.min(logPageCount - 1, p + 1))}>다음</Button>
                                        </div>
                                    </div>
                                )}
                                <p className="nb-ds-foot-note">토큰 같은 민감한 정보는 지운 뒤 기록해요.</p>
                            </div>
                        ) : (
                            <div className="nb-ds-empty" data-testid="data-logs-empty">
                                <p>아직 기록된 진단 이벤트가 없어요. 오류가 생기면 민감한 값을 지우고 여기에 차곡차곡 남아요.</p>
                            </div>
                        )
                    )}
                </div>
            </PageMain>

            <DataDetailBlock
                section={activeSection}
                selectedInfo={selectedInfoRow}
                selectedTrash={selectedTrashRow}
                selectedTrashCount={trashPickedIds.size > 0 ? trashPickedIds.size : (selectedTrashRow ? 1 : 0)}
                onRestoreTrash={() => void handleRestoreTrashRows()}
                onPurgeTrash={() => setConfirmPurgeMode('selected')}
                r2Profile={r2Profile}
                backupMeta={backupMeta}
                syncPhaseLabel={syncPhaseLabel}
                agentBridgeStatus={agentBridgeStatus}
                selectedLog={selectedLogEvent}
                onCloseMobileDetail={closeMobileDetail}
            />

            <MobileFloatingRemote
                title="데이터"
                blocks={remoteBlocks}
                actions={remoteActions}
                testId="mobile-remote-data"
            />

            <ConfirmDialog
                open={confirmPurgeMode !== null}
                onOpenChange={open => { if (!open) setConfirmPurgeMode(null) }}
                title={
                    confirmPurgeMode === 'all'
                        ? '휴지통을 모두 비울까요?'
                        : confirmPurgeMode === 'filter'
                            ? `${currentFilterLabel} ${purgeDialogTargets.length}개를 영구 삭제할까요?`
                            : `고른 ${purgeDialogTargets.length}개를 영구 삭제할까요?`
                }
                description={
                    confirmPurgeMode === 'filter'
                        ? `현재 보고 있는 '${currentFilterLabel}' 필터의 ${purgeDialogTargets.length}개 항목이 영구 삭제되며 되살릴 수 없어요.`
                        : `${purgeDialogTargets.length}개 항목이 영구 삭제되며 되살릴 수 없어요.`
                }
                confirmText="영구 삭제"
                variant="destructive"
                onConfirm={() => {
                    const targets = purgeDialogTargets
                    setConfirmPurgeMode(null)
                    void executePurgeRows(targets)
                }}
            />
        </PageFrame>
    )
}
