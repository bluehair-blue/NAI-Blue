import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import {
    DEFAULT_GENERATION_FOLDER_ID,
    type GenerationFolderDocument,
    type GenerationFolderV2,
} from '@/domain/generation-folders'
import type { ImageDetailRecord, ImageIndexItem } from '@/domain/image-index/types'
import {
    buildWorkbenchFolderTree,
    filterWorkbenchFolderRows,
    normalizeDiskPath,
} from '@/domain/workbench/folder-tree'
import {
    buildHistorySettingsPatch,
    doesHistoryMatchEditor,
    type HistoryImageMetadataInput,
    type HistoryUndoSnapshot,
} from '@/domain/workbench/history-settings'
import {
    assembleScenePrompts,
    dropFlowItemInOwner,
    linkPresetInOwner,
    moveFlowItemInOwner,
    resolveEffectiveSceneParts,
    setFlowSlotInOwner,
    swapPresetInOwner,
    syncFlowFromRawText,
    toggleFlowBreakInOwner,
    ucPresetIndexToId,
    unlinkPresetInOwner,
    unpackGlobalInScene,
    unpackPresetInOwner,
    unpackUcPresetInScene,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import { normalizeWorkbenchSettingsForModel } from '@/domain/workbench/model-normalization'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    DEFAULT_LIBRARY_FOLDER_NAME,
    type CharacterPositionValue,
    type FlowChannel,
    type GalleryContentMode,
    type GalleryGridCols,
    type GalleryViewMode,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchPartKey,
    type WorkbenchRefImageItem,
    type WorkbenchRefKind,
    type WorkbenchRefsPart,
    type WorkbenchSettingsPart,
    type WorkbenchSizePart,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    buildPresetLookup,
    queryUsedIn,
    registerExternalSceneFolderCommand,
    resolveGenerationFolderDiskPath,
} from '@/application/workbench/workbench-commands'
import { toast } from '@/lib/toast'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useSceneStore } from '@/stores/scene-store'
import {
    applyGenerationFolderDocumentProjection,
    initializeGenerationFolderAuthority,
    useSettingsStore,
} from '@/stores/settings-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { queueLivePreview } from '@/services/queue/queue-live-preview'
import { subscribeImageIndexChanges } from '@/services/workbench/image-index-events'
import {
    createMockWorkbenchDataset,
    type MockSceneMeta,
    type MockWorkbenchDataset,
} from '@/services/workbench/mock-workbench-seed'
import {
    encodeWorkbenchVibeItem,
    ingestReferenceFile,
    ingestReferenceFromDataUrl,
    readOriginalImageAsDataUrl,
} from '@/services/workbench/reference-image-service'
import { getVibeEncoding } from '@/services/workbench/reference-asset-store'
import { createTauriWorkbenchDiskPort } from '@/services/workbench/tauri-workbench-disk'
import {
    buildWorkbenchGenerationPlan,
    enqueueRealWorkbenchGeneration,
    estimateWorkbenchSceneCost,
    runMockWorkbenchGeneration,
    type WorkbenchGenerationPlan,
} from '@/services/workbench/workbench-scene-generation'
import type { FolderRowView } from '@/components/images/FoldersBlock'
import type { GallerySceneCardItem } from '@/components/images/GalleryBlock'
import type { BoardSceneEntry } from '@/components/images/BoardBlock'
import type { SheetHistoryThumb } from '@/components/images/EditSheet'
import type { HistoryShotViewItem } from '@/components/images/HistoryBlock'

export interface PendingConsentRequest {
    readonly title: string
    readonly description: string
    readonly totalAnlas: number
    readonly lines: readonly { readonly label: string; readonly value: string }[]
    readonly confirmLabel: string
    readonly onConfirm: () => Promise<void>
}

function createDefaultSceneWorkbenchRecord(
    sceneId: string,
    presetId: string,
    nowIso = new Date().toISOString(),
): SceneWorkbenchRecord {
    return {
        sceneId,
        presetId,
        flow: [{ kind: 'base' }],
        ucFlow: [{ kind: 'globalUc' }],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt: '',
        uc: '',
        characterIds: [],
        positions: {},
        own: createDefaultWorkbenchParts(),
        syncedDocumentRevision: 0,
        updatedAt: nowIso,
    }
}

function createId(prefix: string): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 10)}`
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function parseDetailMetadata(item: ImageIndexItem, detail: ImageDetailRecord | null): HistoryImageMetadataInput {
    let parsed: Record<string, unknown> = {}
    if (detail?.parsedParamsJson) {
        try {
            const candidate = JSON.parse(detail.parsedParamsJson)
            if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>
        } catch {
            // Ignore non-JSON params
        }
    }
    return {
        model: (typeof parsed.model === 'string' ? parsed.model : null) ?? (item.model || null),
        prompt: detail?.prompt ?? null,
        negativePrompt: detail?.negativePrompt ?? null,
        width: item.width,
        height: item.height,
        steps: typeof parsed.steps === 'number' ? parsed.steps : null,
        cfgScale: typeof parsed.cfgScale === 'number' ? parsed.cfgScale : null,
        cfgRescale: typeof parsed.cfgRescale === 'number' ? parsed.cfgRescale : null,
        sampler: typeof parsed.sampler === 'string' ? parsed.sampler : null,
        noiseSchedule: typeof parsed.noiseSchedule === 'string' ? parsed.noiseSchedule : null,
        variety: typeof parsed.variety === 'boolean' ? parsed.variety : null,
        qualityPreset: typeof parsed.qualityPreset === 'string' ? (parsed.qualityPreset as HistoryImageMetadataInput['qualityPreset']) : null,
        promptMode: typeof parsed.promptMode === 'string' ? (parsed.promptMode as HistoryImageMetadataInput['promptMode']) : null,
        transparentBackground: typeof parsed.transparentBackground === 'boolean' ? parsed.transparentBackground : null,
        ucPreset: typeof parsed.ucPreset === 'string'
            ? (parsed.ucPreset as HistoryImageMetadataInput['ucPreset'])
            : typeof parsed.ucPreset === 'number'
                ? ucPresetIndexToId(parsed.ucPreset)
                : null,
        seed: item.seed,
    }
}

export function useWorkbenchImagesRuntime() {
    const backend = useWorkbenchBackend()
    const isMock = backend.mode === 'mock'

    // Real stores
    const realHydrated = useWorkbenchDataStore(s => s.hydrated)
    const realState = useWorkbenchDataStore(s => s.state)
    const realScenes = useWorkbenchDataStore(s => s.scenes)
    const realPresets = useWorkbenchDataStore(s => s.presets)
    const hydrateWorkbench = useWorkbenchDataStore(s => s.hydrate)
    const updateAtomic = useWorkbenchDataStore(s => s.updateAtomic)

    const realScenePresets = useSceneStore(s => s.presets)
    const realActivePresetId = useSceneStore(s => s.activePresetId)
    const renameLegacyScene = useSceneStore(s => s.renameScene)

    const realCharPresets = useCharacterPromptStore(s => s.presets)
    const addCharPreset = useCharacterPromptStore(s => s.addPreset)
    const updateCharPreset = useCharacterPromptStore(s => s.updatePreset)

    const settingsSavePath = useSettingsStore(s => s.savePath)
    const settingsSceneSavePath = useSettingsStore(s => s.sceneSavePath)
    const settingsGenerationFolders = useSettingsStore(s => s.generationFolders)

    const activeToken = useAuthStore(s => s.getActiveTokens()[0]?.token ?? null)
    const isOpus = useAuthStore(selectActiveCredentialsAreOpus)
    const v5OpusAvailable = useAuthStore(selectV5OpusAllowanceAvailable)
    const opusUsagePercent = useAuthStore(s => {
        const usage = (s.slot1Enabled && s.opusUsage) ? s.opusUsage : (s.slot2Enabled ? s.opusUsage2 : null)
        return typeof usage?.percent === 'number' ? Math.round(usage.percent) : null
    })
    const refreshAllAnlas = useAuthStore(s => s.refreshAllAnlas)

    // Shell state
    const sheetOpen = useWorkbenchShellStore(s => s.sheetOpen)
    const sheetKind = useWorkbenchShellStore(s => s.sheetKind)
    const openSheet = useWorkbenchShellStore(s => s.openSheet)
    const closeSheet = useWorkbenchShellStore(s => s.closeSheet)
    const historyOpen = useWorkbenchShellStore(s => s.historyOpen)
    const openHistory = useWorkbenchShellStore(s => s.openHistory)
    const closeHistory = useWorkbenchShellStore(s => s.closeHistory)
    const setSplitSize = useWorkbenchShellStore(s => s.setSplitSize)

    // Mock ephemeral state (never writes to IndexedDB)
    const [mockData, setMockData] = useState<MockWorkbenchDataset | null>(null)
    const mockDataRef = useRef<MockWorkbenchDataset | null>(null)
    mockDataRef.current = mockData
    const [realFolderDoc, setRealFolderDoc] = useState<GenerationFolderDocument | null>(null)

    // UI transient state
    const [folderSearch, setFolderSearch] = useState('')
    const [rootMode, setRootMode] = useState<'parent' | 'drive'>('parent')
    const [boardOpen, setBoardOpen] = useState(false)
    const [activeStep, setActiveStep] = useState<1 | 2 | 3 | 4 | 5>(1)
    const [activeHistoryShotId, setActiveHistoryShotId] = useState<string | null>(null)
    const [pendingConsent, setPendingConsent] = useState<PendingConsentRequest | null>(null)
    const [indexRevision, setIndexRevision] = useState(0)
    const [sceneShotsMap, setSceneShotsMap] = useState<Readonly<Record<string, readonly ImageIndexItem[]>>>({})
    const [sceneShotTotals, setSceneShotTotals] = useState<Readonly<Record<string, number>>>({})
    const [shotDetailsMap, setShotDetailsMap] = useState<Readonly<Record<string, ImageDetailRecord | null>>>({})
    const [generatingSceneIds, setGeneratingSceneIds] = useState<ReadonlySet<string>>(() => new Set())
    const [encodingRefIds, setEncodingRefIds] = useState<ReadonlySet<string>>(() => new Set())

    const primaryPromptRef = useRef<HTMLTextAreaElement | null>(null)
    const imeComposingRef = useRef<{ composing: boolean; el: HTMLTextAreaElement | null }>({ composing: false, el: null })
    const consentConfirmingRef = useRef(false)
    const anlasRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const anlasRefreshInFlightRef = useRef(false)

    // Live streaming previews from durable queue / mock generator
    const livePreviews = useSyncExternalStore(
        queueLivePreview.subscribe,
        queueLivePreview.getSnapshot,
        queueLivePreview.getServerSnapshot,
    )

    // Hydrate either ephemeral mock dataset or real workbench + folder authority
    useEffect(() => {
        let cancelled = false
        if (isMock) {
            void createMockWorkbenchDataset(getRuntimeImageIndex()).then(seeded => {
                if (!cancelled) {
                    setMockData(seeded)
                    setIndexRevision(v => v + 1)
                }
            })
            return () => { cancelled = true }
        }

        if (!realHydrated) {
            void hydrateWorkbench().catch((error: unknown) => {
                toast({
                    title: '워크벤치 데이터를 불러오지 못했어요',
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
            })
        }
        void import('@/services/folder/apply-runtime-folder-changes').then(async mod => {
            const { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } = await import('@/lib/generation-folder-authority-runtime')
            const doc = await mod.getRuntimeGenerationFolderDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
            if (!cancelled && doc) setRealFolderDoc(doc)
        }).catch(() => undefined)

        return () => { cancelled = true }
    }, [isMock, realHydrated, hydrateWorkbench])

    // Subscribe to Phase 4 image index ingest events for instant UI refresh & throttled live Anlas sync
    useEffect(() => {
        return subscribeImageIndexChanges(() => {
            setIndexRevision(v => v + 1)
            if (isMock) return
            if (anlasRefreshTimerRef.current !== null) clearTimeout(anlasRefreshTimerRef.current)
            anlasRefreshTimerRef.current = setTimeout(() => {
                anlasRefreshTimerRef.current = null
                if (anlasRefreshInFlightRef.current) return
                anlasRefreshInFlightRef.current = true
                void Promise.resolve(refreshAllAnlas())
                    .catch(() => undefined)
                    .finally(() => { anlasRefreshInFlightRef.current = false })
            }, 600)
        })
    }, [isMock, refreshAllAnlas])

    useEffect(() => () => {
        if (anlasRefreshTimerRef.current !== null) clearTimeout(anlasRefreshTimerRef.current)
    }, [])

    // Unified read view across mock vs real mode
    const defaultOutputRoot = isMock
        ? (mockData?.defaultOutputRoot ?? 'E:/NAI_Blue_Mock')
        : (settingsSceneSavePath?.trim() || settingsSavePath?.trim() || 'NAI_Blue_Output')

    const state: WorkbenchStateDocument = isMock
        ? (mockData?.state ?? createDefaultWorkbenchState())
        : realState

    const scenes: Readonly<Record<string, SceneWorkbenchRecord>> = isMock
        ? (mockData?.scenes ?? {})
        : realScenes

    const presets: readonly PromptPresetRecord[] = isMock
        ? (mockData?.presets ?? [])
        : realPresets

    const characters: readonly WorkbenchCharacterRecord[] = useMemo(() => {
        if (isMock) return mockData?.characters ?? []
        return realCharPresets.map(p => ({
            id: p.id,
            folder: p.folder ?? DEFAULT_LIBRARY_FOLDER_NAME,
            name: p.name,
            prompt: p.prompt,
            uc: p.negative,
            flow: p.flow ?? (p.prompt ? [{ kind: 'tag', text: p.prompt }] : []),
            ucFlow: p.ucFlow ?? (p.negative ? [{ kind: 'tag', text: p.negative }] : []),
            ucUnpacked: p.ucUnpacked ?? [],
            cover: p.image ?? '',
            precise: p.precise ?? false,
            preciseStrength: p.preciseStrength ?? 1,
            refImages: p.refImages ?? [],
            createdAt: '',
            updatedAt: '',
        }))
    }, [isMock, mockData?.characters, realCharPresets])

    const folderList: readonly GenerationFolderV2[] = useMemo(() => {
        if (isMock) return mockData?.folders.folders ?? []
        if (realFolderDoc?.folders.length) return realFolderDoc.folders
        if (settingsGenerationFolders.length > 0) {
            return settingsGenerationFolders.map(f => ({
                id: f.id,
                displayName: f.name,
                pathSegment: f.pathSegment ?? f.name,
                parentId: f.parentId ?? null,
                rootDirectory: f.rootDirectory ?? null,
                useAbsolutePath: Boolean(f.useAbsolutePath),
                commonPrompt: f.commonPrompt ?? '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' as const },
                r2BucketPolicy: { mode: 'inherit' as const },
                r2PrefixPolicy: { mode: 'inherit' as const },
            }))
        }
        return [{
            id: DEFAULT_GENERATION_FOLDER_ID,
            displayName: '기본 출력',
            pathSegment: '',
            parentId: null,
            rootDirectory: defaultOutputRoot,
            useAbsolutePath: /^[A-Za-z]:[/\\]|^\//.test(defaultOutputRoot),
            commonPrompt: '',
            autoUpload: false,
            r2ProfilePolicy: { mode: 'inherit' },
            r2BucketPolicy: { mode: 'inherit' },
            r2PrefixPolicy: { mode: 'inherit' },
        }]
    }, [isMock, mockData?.folders.folders, realFolderDoc, settingsGenerationFolders, defaultOutputRoot])

    // Scene metadata catalog (id, name, folderId, presetId)
    const sceneMetaList: readonly MockSceneMeta[] = useMemo(() => {
        if (isMock) return Object.values(mockData?.sceneMeta ?? {})
        const list: MockSceneMeta[] = []
        for (const preset of realScenePresets) {
            for (const sc of preset.scenes) {
                list.push({
                    id: sc.id,
                    name: sc.name,
                    folderId: sc.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
                    presetId: preset.id,
                    createdAt: new Date(sc.createdAt || Date.now()).toISOString(),
                })
            }
        }
        return list
    }, [isMock, mockData?.sceneMeta, realScenePresets])

    const sceneMetaById = useMemo(() => {
        const map = new Map<string, MockSceneMeta>()
        for (const m of sceneMetaList) map.set(m.id, m)
        return map
    }, [sceneMetaList])

    // Resolve disk paths for folders
    const folderPathById = useMemo(() => {
        const map = new Map<string, string>()
        for (const f of folderList) {
            map.set(f.id, resolveGenerationFolderDiskPath(f.id, folderList, defaultOutputRoot))
        }
        return map
    }, [folderList, defaultOutputRoot])

    const folderIdByPath = useMemo(() => {
        const map = new Map<string, string>()
        for (const [id, path] of folderPathById.entries()) {
            map.set(normalizeDiskPath(path).toLowerCase(), id)
        }
        return map
    }, [folderPathById])

    const activeFolderId = state.activeFolderId && folderPathById.has(state.activeFolderId)
        ? state.activeFolderId
        : (folderList[0]?.id ?? DEFAULT_GENERATION_FOLDER_ID)
    const activeFolderPath = folderPathById.get(activeFolderId) ?? normalizeDiskPath(defaultOutputRoot)
    const activeFolder = folderList.find(f => f.id === activeFolderId) ?? folderList[0] ?? null

    // Build folder tree rows with recursive scene counts
    const folderRows: readonly FolderRowView[] = useMemo(() => {
        const registeredPaths = [
            ...folderList.map(f => folderPathById.get(f.id) ?? defaultOutputRoot),
            ...state.registeredFolderIds
                .map(id => folderPathById.get(id))
                .filter((p): p is string => Boolean(p)),
        ]
        const scenePaths = sceneMetaList.map(m => folderPathById.get(m.folderId) ?? defaultOutputRoot)
        const roots = buildWorkbenchFolderTree({
            registeredPaths,
            scenePaths,
            rootMode,
        })
        const collapsedPaths = new Set(
            state.collapsedFolderIds
                .map(id => folderPathById.get(id) ?? id)
                .map(p => normalizeDiskPath(p)),
        )
        const rows = filterWorkbenchFolderRows({
            roots,
            collapsedPaths,
            query: folderSearch,
        })
        return rows.map(row => {
            const normPath = normalizeDiskPath(row.path).toLowerCase()
            const fid = folderIdByPath.get(normPath) ?? null
            const count = sceneMetaList.filter(m => {
                const sp = normalizeDiskPath(folderPathById.get(m.folderId) ?? '').toLowerCase()
                return sp === normPath || sp.startsWith(`${normPath}/`)
            }).length
            return { ...row, folderId: fid, sceneCount: count }
        })
    }, [folderList, folderPathById, folderIdByPath, state.registeredFolderIds, state.collapsedFolderIds, sceneMetaList, rootMode, folderSearch, defaultOutputRoot])

    // Filter scenes under active folder (including descendants), matching tree fallback to defaultOutputRoot.
    const visibleSceneMetas = useMemo(() => {
        const normActive = normalizeDiskPath(activeFolderPath).toLowerCase()
        return sceneMetaList.filter(m => {
            const sp = normalizeDiskPath(folderPathById.get(m.folderId) ?? defaultOutputRoot).toLowerCase()
            return sp === normActive || sp.startsWith(`${normActive}/`)
        })
    }, [sceneMetaList, activeFolderPath, folderPathById, defaultOutputRoot])

    const activeSceneId = state.activeSceneId && visibleSceneMetas.some(m => m.id === state.activeSceneId)
        ? state.activeSceneId
        : (visibleSceneMetas[0]?.id ?? null)

    const activeSceneMeta = activeSceneId ? (sceneMetaById.get(activeSceneId) ?? null) : null
    const activeSceneRecord: SceneWorkbenchRecord | null = useMemo(() => {
        if (!activeSceneId) return null
        return scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(
            activeSceneId,
            activeSceneMeta?.presetId ?? realActivePresetId ?? 'default',
        )
    }, [activeSceneId, scenes, activeSceneMeta?.presetId, realActivePresetId])

    // Query Phase 4 image index for visible scenes (covers + shot counts) and active scene history
    useEffect(() => {
        let cancelled = false
        const index = getRuntimeImageIndex()
        const targetIds = new Set<string>(visibleSceneMetas.map(m => m.id))
        if (activeSceneId) targetIds.add(activeSceneId)

        void Promise.all(
            [...targetIds].map(async sceneId => {
                const res = await index.queryPage({
                    sceneId,
                    sortBy: 'created_desc',
                    page: 1,
                    pageSize: 64,
                }).catch(() => null)
                return [sceneId, res?.items ?? [], res?.totalCount ?? 0] as const
            }),
        ).then(entries => {
            if (cancelled) return
            const next: Record<string, readonly ImageIndexItem[]> = {}
            const nextTotals: Record<string, number> = {}
            for (const [sid, items, total] of entries) {
                next[sid] = items
                nextTotals[sid] = total
            }
            setSceneShotsMap(next)
            setSceneShotTotals(nextTotals)
        })

        return () => { cancelled = true }
    }, [visibleSceneMetas, activeSceneId, indexRevision])

    const activeSceneShots = useMemo(
        () => (activeSceneId ? (sceneShotsMap[activeSceneId] ?? []) : []),
        [activeSceneId, sceneShotsMap],
    )

    // Keep activeHistoryShotId synchronized to latest shot of active scene
    useEffect(() => {
        if (activeSceneShots.length === 0) {
            setActiveHistoryShotId(null)
        } else if (!activeHistoryShotId || !activeSceneShots.some(s => s.id === activeHistoryShotId)) {
            setActiveHistoryShotId(activeSceneShots[0].id)
        }
    }, [activeSceneShots, activeHistoryShotId])

    // Load ImageDetailRecord for shots of active scene (for History metadata & match badge)
    useEffect(() => {
        let cancelled = false
        if (activeSceneShots.length === 0) return
        const index = getRuntimeImageIndex()
        const missing = activeSceneShots.filter(s => !(s.id in shotDetailsMap)).slice(0, 24)
        if (missing.length === 0) return

        void Promise.all(
            missing.map(async shot => [shot.id, await index.getDetail(shot.id).catch(() => null)] as const),
        ).then(pairs => {
            if (cancelled) return
            setShotDetailsMap(prev => {
                const next = { ...prev }
                for (const [id, detail] of pairs) next[id] = detail
                return next
            })
        })
        return () => { cancelled = true }
    }, [activeSceneShots, shotDetailsMap])

    // Atomic state/scene/preset mutation helper (works identically in mock and real modes)
    const mutateWorkbench = useCallback(async (
        updater: (cur: {
            readonly state: WorkbenchStateDocument
            readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
            readonly presets: readonly PromptPresetRecord[]
        }) => {
            readonly state?: WorkbenchStateDocument
            readonly scenes?: Readonly<Record<string, SceneWorkbenchRecord>>
            readonly presets?: readonly PromptPresetRecord[]
        } | null,
    ) => {
        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                const patch = updater({ state: prev.state, scenes: prev.scenes, presets: prev.presets })
                if (!patch) return prev
                return {
                    ...prev,
                    state: patch.state ?? prev.state,
                    scenes: patch.scenes ?? prev.scenes,
                    presets: patch.presets ?? prev.presets,
                }
            })
            return
        }
        try {
            await updateAtomic(cur => updater(cur))
        } catch (error) {
            toast({
                title: '변경 사항을 저장하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [isMock, updateAtomic])

    const updateActiveScene = useCallback((fn: (rec: SceneWorkbenchRecord, curState: WorkbenchStateDocument) => SceneWorkbenchRecord) => {
        if (!activeSceneId) return
        void mutateWorkbench(cur => {
            const existing = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(
                activeSceneId,
                activeSceneMeta?.presetId ?? realActivePresetId ?? 'default',
            )
            const next = fn(existing, cur.state)
            return { scenes: { ...cur.scenes, [activeSceneId]: { ...next, updatedAt: new Date().toISOString() } } }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, realActivePresetId, mutateWorkbench])

    // ---- Folder actions ----
    const selectFolder = useCallback((row: FolderRowView) => {
        const targetId = row.folderId ?? folderList[0]?.id ?? DEFAULT_GENERATION_FOLDER_ID
        void mutateWorkbench(cur => ({
            state: { ...cur.state, activeFolderId: targetId, updatedAt: new Date().toISOString() },
        }))
    }, [folderList, mutateWorkbench])

    const toggleFolderCollapsed = useCallback((row: FolderRowView) => {
        const key = row.folderId ?? normalizeDiskPath(row.path)
        void mutateWorkbench(cur => {
            const has = cur.state.collapsedFolderIds.includes(key)
            const nextCollapsed = has
                ? cur.state.collapsedFolderIds.filter(id => id !== key)
                : [...cur.state.collapsedFolderIds, key]
            return {
                state: { ...cur.state, collapsedFolderIds: nextCollapsed, updatedAt: new Date().toISOString() },
            }
        })
    }, [mutateWorkbench])

    const addFolderViaPicker = useCallback(async () => {
        const picked = await backend.system.pickFolder({ title: '이미지 폴더 추가', defaultPath: activeFolderPath })
        if (!picked) return
        if (isMock) {
            const leaf = normalizeDiskPath(picked).split('/').filter(Boolean).pop() ?? '새 폴더'
            const newId = createId('folder')
            setMockData(prev => {
                if (!prev) return prev
                const nextFolder: GenerationFolderV2 = {
                    id: newId,
                    displayName: leaf,
                    pathSegment: leaf,
                    parentId: null,
                    rootDirectory: normalizeDiskPath(picked),
                    useAbsolutePath: true,
                    commonPrompt: '',
                    autoUpload: false,
                    r2ProfilePolicy: { mode: 'inherit' },
                    r2BucketPolicy: { mode: 'inherit' },
                    r2PrefixPolicy: { mode: 'inherit' },
                }
                return {
                    ...prev,
                    folders: { ...prev.folders, revision: prev.folders.revision + 1, folders: [...prev.folders.folders, nextFolder] },
                    state: {
                        ...prev.state,
                        registeredFolderIds: [...new Set([...prev.state.registeredFolderIds, newId])],
                        activeFolderId: newId,
                    },
                }
            })
            toast({ title: `폴더를 추가했어요 · ${leaf}` })
            return
        }

        const disk = createTauriWorkbenchDiskPort({
            customOutputPath: settingsSceneSavePath?.trim() || settingsSavePath?.trim(),
        })
        const { IndexedDbGenerationFolderRepository } = await import('@/adapters/folder/indexeddb-generation-folder-repository')
        const { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } = await import('@/lib/generation-folder-authority-runtime')
        const folderRepo = new IndexedDbGenerationFolderRepository()
        let latestDoc: GenerationFolderDocument | null
        try {
            latestDoc = await folderRepo.getDocument(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID)
            if (!latestDoc) {
                latestDoc = await initializeGenerationFolderAuthority()
            }
        } catch (error) {
            toast({
                title: '폴더 권한 저장소를 읽지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
            return
        }
        if (!latestDoc) {
            toast({ title: '폴더 권한 문서가 아직 준비되지 않았어요. 잠시 후 다시 시도해 주세요.', variant: 'destructive' })
            return
        }
        const latestStore = useWorkbenchDataStore.getState()
        const res = await registerExternalSceneFolderCommand({
            disk,
            dataset: {
                state: latestStore.state,
                scenes: latestStore.scenes,
                presets: latestStore.presets,
                characters,
                folders: latestDoc,
                sceneDocuments: [],
            },
            selectedPath: picked,
            newFolderId: createId('folder'),
        })
        if (!res.ok) {
            toast({ title: '폴더를 추가하지 못했어요', description: res.reason, variant: 'destructive' })
            return
        }
        if (!res.alreadyRegistered) {
            const committed = await folderRepo.commit(res.nextFolders, latestDoc.revision)
            if (committed.status !== 'COMMITTED') {
                toast({ title: '폴더 목록 저장 충돌이 발생했어요. 다시 시도해 주세요.', variant: 'destructive' })
                return
            }
            setRealFolderDoc(committed.document)
            applyGenerationFolderDocumentProjection(committed.document)
        } else {
            setRealFolderDoc(res.nextFolders)
            applyGenerationFolderDocumentProjection(res.nextFolders)
        }
        await mutateWorkbench(cur => ({
            state: {
                ...cur.state,
                registeredFolderIds: [...new Set([...cur.state.registeredFolderIds, res.folder.id])],
                activeFolderId: res.folder.id,
                updatedAt: new Date().toISOString(),
            },
        }))
        void getRuntimeImageIndex().scanFolder(res.folder.id, res.diskPath).then(() => {
            setIndexRevision(v => v + 1)
        }).catch(() => undefined)
        toast({ title: res.alreadyRegistered ? `이미 등록된 폴더예요 · ${res.folder.displayName}` : `폴더를 등록했어요 · ${res.folder.displayName}` })
    }, [backend.system, activeFolderPath, isMock, settingsSceneSavePath, settingsSavePath, realFolderDoc, folderList, state, scenes, presets, characters, mutateWorkbench])

    const stepFolder = useCallback((delta: -1 | 1) => {
        if (folderRows.length === 0) return
        const idx = folderRows.findIndex(r => r.path.toLowerCase() === activeFolderPath.toLowerCase())
        const nextIdx = (Math.max(0, idx) + delta + folderRows.length) % folderRows.length
        const next = folderRows[nextIdx]
        if (next) selectFolder(next)
    }, [folderRows, activeFolderPath, selectFolder])

    // ---- Scene actions ----
    const selectScene = useCallback((sceneId: string, shouldOpenSheet = false) => {
        void mutateWorkbench(cur => ({
            state: { ...cur.state, activeSceneId: sceneId, updatedAt: new Date().toISOString() },
        }))
        if (shouldOpenSheet) openSheet('scene')
    }, [mutateWorkbench, openSheet])

    const createNewScene = useCallback(() => {
        const nowIso = new Date().toISOString()
        const nextNum = sceneMetaList.length + 1
        const name = `새 씬 ${nextNum}`

        if (isMock) {
            const id = createId('scene')
            const rec = createDefaultSceneWorkbenchRecord(id, 'mock-preset', nowIso)
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    scenes: { ...prev.scenes, [id]: rec },
                    sceneMeta: {
                        ...prev.sceneMeta,
                        [id]: { id, name, folderId: activeFolderId, presetId: 'mock-preset', createdAt: nowIso },
                    },
                    state: { ...prev.state, activeSceneId: id, updatedAt: nowIso },
                }
            })
            setActiveStep(1)
            openSheet('scene')
            requestAnimationFrame(() => primaryPromptRef.current?.focus())
            return
        }

        const liveSceneStore = useSceneStore.getState()
        const targetPresetId = (liveSceneStore.activePresetId && liveSceneStore.presets.some(p => p.id === liveSceneStore.activePresetId))
            ? liveSceneStore.activePresetId
            : (liveSceneStore.presets[0]?.id ?? liveSceneStore.addPreset('기본 프리셋'))
        const createdId = liveSceneStore.addScene(targetPresetId, name)
        if (activeFolderId) {
            liveSceneStore.updateSceneSettings(targetPresetId, createdId, { generationFolderId: activeFolderId })
        }
        const rec = createDefaultSceneWorkbenchRecord(createdId, targetPresetId, nowIso)
        void mutateWorkbench(cur => ({
            scenes: { ...cur.scenes, [createdId]: rec },
            state: { ...cur.state, activeSceneId: createdId, updatedAt: nowIso },
        }))
        setActiveStep(1)
        openSheet('scene')
        requestAnimationFrame(() => primaryPromptRef.current?.focus())
    }, [sceneMetaList.length, isMock, activeFolderId, openSheet, mutateWorkbench])

    const renameScene = useCallback((sceneId: string, nextName: string) => {
        const trimmed = nextName.trim()
        if (!trimmed) return
        if (isMock) {
            setMockData(prev => {
                if (!prev || !prev.sceneMeta[sceneId]) return prev
                return {
                    ...prev,
                    sceneMeta: {
                        ...prev.sceneMeta,
                        [sceneId]: { ...prev.sceneMeta[sceneId], name: trimmed },
                    },
                }
            })
            return
        }
        const meta = sceneMetaById.get(sceneId)
        if (meta) {
            void renameLegacyScene(meta.presetId, sceneId, trimmed, {
                sceneSavePath: settingsSceneSavePath?.trim() || settingsSavePath?.trim() || '',
                useAbsoluteScenePath: /^[A-Za-z]:[/\\]|^\//.test(settingsSceneSavePath?.trim() || settingsSavePath?.trim() || ''),
            })
        }
    }, [isMock, sceneMetaById, renameLegacyScene, settingsSceneSavePath, settingsSavePath])

    // ---- Settings / Size / Refs / Count / Seed ----
    const togglePinPart = useCallback((part: WorkbenchPartKey) => {
        void mutateWorkbench(cur => {
            const has = cur.state.pins.includes(part)
            const nextPins = has
                ? cur.state.pins.filter(p => p !== part)
                : [...cur.state.pins, part]
            return {
                state: { ...cur.state, pins: nextPins, updatedAt: new Date().toISOString() },
            }
        })
    }, [mutateWorkbench])

    const patchSettings = useCallback((patch: Partial<WorkbenchSettingsPart>) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('settings')) {
                return {
                    state: {
                        ...cur.state,
                        shared: {
                            ...cur.state.shared,
                            settings: { ...cur.state.shared.settings, ...patch },
                        },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, settings: { ...rec.own.settings, ...patch } },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    const patchSize = useCallback((size: WorkbenchSizePart) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('size')) {
                return {
                    state: {
                        ...cur.state,
                        shared: { ...cur.state.shared, size },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, size },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    const patchRefs = useCallback((patch: Partial<WorkbenchRefsPart>) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('refs')) {
                return {
                    state: {
                        ...cur.state,
                        shared: { ...cur.state.shared, refs: { ...cur.state.shared.refs, ...patch } },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, refs: { ...rec.own.refs, ...patch } },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    // ---- Prompt & UC Flow actions ----
    const makeFlowCtx = useCallback((curState: WorkbenchStateDocument, curPresets: readonly PromptPresetRecord[]): FlowContext => ({
        base: curState.base,
        uc: curState.uc,
        presetById: buildPresetLookup(curPresets),
    }), [])

    const setFlowSlot = useCallback((channel: FlowChannel, slotIndex: number, text: string) => {
        updateActiveScene((rec, curState) => setFlowSlotInOwner(rec, channel, slotIndex, text, makeFlowCtx(curState, presets)))
    }, [updateActiveScene, makeFlowCtx, presets])

    const moveFlowItem = useCallback((channel: FlowChannel, from: number, to: number) => {
        updateActiveScene((rec, curState) => moveFlowItemInOwner(rec, channel, from, to, makeFlowCtx(curState, presets)).owner)
    }, [updateActiveScene, makeFlowCtx, presets])

    const dropFlowItem = useCallback((channel: FlowChannel, index: number) => {
        updateActiveScene((rec, curState) => dropFlowItemInOwner(rec, channel, index, makeFlowCtx(curState, presets)).owner)
    }, [updateActiveScene, makeFlowCtx, presets])

    const toggleFlowBreak = useCallback((channel: FlowChannel, atIndex: number) => {
        updateActiveScene((rec, curState) => toggleFlowBreakInOwner(rec, channel, atIndex, makeFlowCtx(curState, presets)).owner)
    }, [updateActiveScene, makeFlowCtx, presets])

    const linkPreset = useCallback((presetId: string, afterIndex?: number) => {
        updateActiveScene((rec, curState) => linkPresetInOwner(rec, presetId, makeFlowCtx(curState, presets), afterIndex).owner)
    }, [presets, updateActiveScene, makeFlowCtx])

    const unlinkPreset = useCallback((channel: FlowChannel, presetId: string) => {
        updateActiveScene((rec, curState) => {
            const ctx = makeFlowCtx(curState, presets)
            if (channel === 'uc') {
                const idx = rec.ucFlow.findIndex(e => e.kind === 'preset' && e.presetId === presetId)
                return idx >= 0 ? dropFlowItemInOwner(rec, 'uc', idx, ctx).owner : rec
            }
            return unlinkPresetInOwner(rec, presetId, ctx).owner
        })
    }, [updateActiveScene, makeFlowCtx, presets])

    const togglePresetLink = useCallback((presetId: string) => {
        if (!activeSceneRecord) return
        const linked = activeSceneRecord.flow.some(e => e.kind === 'preset' && e.presetId === presetId)
        if (linked) unlinkPreset('prompt', presetId)
        else linkPreset(presetId)
    }, [activeSceneRecord, unlinkPreset, linkPreset])

    const forkPreset = useCallback((
        oldPresetId: string,
        next: { readonly folder: string; readonly name: string; readonly prompt: string; readonly uc: string },
    ) => {
        const nowIso = new Date().toISOString()
        const newPreset: PromptPresetRecord = {
            id: createId('preset'),
            folder: next.folder || DEFAULT_LIBRARY_FOLDER_NAME,
            name: next.name,
            prompt: next.prompt,
            uc: next.uc,
            createdAt: nowIso,
            updatedAt: nowIso,
        }
        void mutateWorkbench(cur => {
            const nextPresets = [...cur.presets, newPreset]
            if (!activeSceneId) return { presets: nextPresets }
            const rec = cur.scenes[activeSceneId]
            if (!rec) return { presets: nextPresets }
            const swapped = swapPresetInOwner(rec, oldPresetId, newPreset.id, makeFlowCtx(cur.state, nextPresets))
            return {
                presets: nextPresets,
                scenes: { ...cur.scenes, [activeSceneId]: { ...swapped, updatedAt: nowIso } },
            }
        })
        toast({ title: `새 프리셋으로 저장 후 교체했어요 · ${newPreset.name}` })
    }, [activeSceneId, mutateWorkbench, makeFlowCtx])

    const overwritePreset = useCallback((
        presetId: string,
        next: { readonly prompt: string; readonly uc: string },
    ) => {
        const nowIso = new Date().toISOString()
        void mutateWorkbench(cur => ({
            presets: cur.presets.map(p => (p.id === presetId ? { ...p, prompt: next.prompt, uc: next.uc, updatedAt: nowIso } : p)),
        }))
        toast({ title: '프리셋 원본을 덮어썼어요' })
    }, [mutateWorkbench])

    const unpackPreset = useCallback((channel: FlowChannel, presetId: string, text: string) => {
        updateActiveScene((rec, curState) => unpackPresetInOwner(rec, presetId, channel, makeFlowCtx(curState, presets), text).owner)
        toast({ title: '프리셋 내용을 이 씬에 풀어 넣었어요' })
    }, [updateActiveScene, makeFlowCtx, presets])

    const saveGlobal = useCallback((channel: FlowChannel, text: string) => {
        void mutateWorkbench(cur => ({
            state: {
                ...cur.state,
                ...(channel === 'prompt' ? { base: text } : { uc: text }),
                updatedAt: new Date().toISOString(),
            },
        }))
        toast({ title: channel === 'prompt' ? '베이스를 모든 씬에 반영했어요' : '글로벌 UC를 모든 씬에 반영했어요' })
    }, [mutateWorkbench])

    const unpackGlobal = useCallback((channel: FlowChannel, text: string) => {
        updateActiveScene((rec, curState) => unpackGlobalInScene(rec, channel, makeFlowCtx(curState, presets), text).scene)
        toast({ title: '공통 내용을 이 씬에 풀어 넣었어요' })
    }, [updateActiveScene, makeFlowCtx, presets])

    const unpackUcPreset = useCallback((text: string) => {
        const sharedSettings = state.pins.includes('settings')
        updateActiveScene((rec, curState) => {
            const eff = resolveEffectiveSceneParts(curState, rec)
            return unpackUcPresetInScene(rec, eff.settings.model, eff.settings.ucPreset, text).scene
        })
        patchSettings({ ucPreset: 'none' })
        toast({
            title: sharedSettings
                ? 'UC 프리셋을 이 씬 UC로 풀고 공통 설정의 UC 프리셋을 None으로 바꿨어요'
                : 'UC 프리셋을 이 씬 UC로 풀고 프리셋을 None으로 바꿨어요',
        })
    }, [state.pins, updateActiveScene, patchSettings])

    const saveSceneAsPreset = useCallback((folder: string, name: string) => {
        if (!activeSceneRecord) return
        const assembled = assembleScenePrompts({
            state,
            scene: activeSceneRecord,
            presetById: buildPresetLookup(presets),
            includeModelPresets: false,
        })
        const nowIso = new Date().toISOString()
        const created: PromptPresetRecord = {
            id: createId('preset'),
            folder: folder.trim() || DEFAULT_LIBRARY_FOLDER_NAME,
            name: name.trim(),
            prompt: assembled.prompt,
            uc: assembled.uc,
            createdAt: nowIso,
            updatedAt: nowIso,
        }
        void mutateWorkbench(cur => ({ presets: [...cur.presets, created] }))
        toast({ title: `프리셋을 저장했어요 · ${created.folder}/${created.name}` })
    }, [activeSceneRecord, state, presets, mutateWorkbench])

    // ---- Character actions ----
    const toggleSceneCharacter = useCallback((charId: string) => {
        updateActiveScene(rec => {
            const has = rec.characterIds.includes(charId)
            const nextIds = has ? rec.characterIds.filter(id => id !== charId) : [...rec.characterIds, charId]
            const nextPos = { ...rec.positions }
            if (has) delete nextPos[charId]
            return { ...rec, characterIds: nextIds, positions: nextPos }
        })
    }, [updateActiveScene])

    const updateCharacterPromptUc = useCallback((charId: string, patch: { readonly prompt?: string; readonly uc?: string }) => {
        if (isMock) {
            setMockData(prev => {
                if (!prev) return prev
                return {
                    ...prev,
                    characters: prev.characters.map(c => {
                        if (c.id !== charId) return c
                        let updated = c
                        if (patch.prompt !== undefined) updated = syncFlowFromRawText(updated, 'prompt', patch.prompt)
                        if (patch.uc !== undefined) updated = syncFlowFromRawText(updated, 'uc', patch.uc)
                        return updated
                    }),
                }
            })
            return
        }
        const existing = realCharPresets.find(c => c.id === charId)
        if (!existing) return
        let flowOwner = {
            flow: existing.flow ?? (existing.prompt ? [{ kind: 'tag' as const, text: existing.prompt }] : []),
            ucFlow: existing.ucFlow ?? (existing.negative ? [{ kind: 'tag' as const, text: existing.negative }] : []),
            ucUnpacked: existing.ucUnpacked ?? [],
            prompt: existing.prompt,
            uc: existing.negative,
        }
        if (patch.prompt !== undefined) flowOwner = syncFlowFromRawText(flowOwner, 'prompt', patch.prompt)
        if (patch.uc !== undefined) flowOwner = syncFlowFromRawText(flowOwner, 'uc', patch.uc)
        updateCharPreset(charId, {
            prompt: flowOwner.prompt,
            negative: flowOwner.uc,
            flow: flowOwner.flow,
            ucFlow: flowOwner.ucFlow,
        })
    }, [isMock, realCharPresets, updateCharPreset])

    const createInlineCharacter = useCallback((initialPrompt: string) => {
        const nowIso = new Date().toISOString()
        const id = createId('char')
        const name = `캐릭터 ${characters.length + 1}`
        if (isMock) {
            const created: WorkbenchCharacterRecord = {
                id,
                folder: DEFAULT_LIBRARY_FOLDER_NAME,
                name,
                prompt: initialPrompt,
                uc: '',
                flow: [{ kind: 'tag', text: initialPrompt }],
                ucFlow: [],
                ucUnpacked: [],
                cover: '',
                precise: false,
                preciseStrength: 1,
                refImages: [],
                createdAt: nowIso,
                updatedAt: nowIso,
            }
            setMockData(prev => (prev ? { ...prev, characters: [...prev.characters, created] } : prev))
        } else {
            addCharPreset({
                id,
                name,
                prompt: initialPrompt,
                negative: '',
                folder: DEFAULT_LIBRARY_FOLDER_NAME,
                flow: [{ kind: 'tag', text: initialPrompt }],
                ucFlow: [],
            })
        }
        updateActiveScene(rec => ({
            ...rec,
            characterIds: [...rec.characterIds, id],
        }))
    }, [characters.length, isMock, addCharPreset, updateActiveScene])

    const setCharacterPosition = useCallback((charId: string, position: CharacterPositionValue) => {
        updateActiveScene(rec => ({
            ...rec,
            positions: { ...rec.positions, [charId]: position },
        }))
    }, [updateActiveScene])

    // ---- Reference image actions ----
    const refArrayKey = (kind: WorkbenchRefKind): 'preciseImages' | 'vibeImages' | 'i2iImages' =>
        kind === 'precise' ? 'preciseImages' : kind === 'vibe' ? 'vibeImages' : 'i2iImages'

    const refEnabledKey = (kind: WorkbenchRefKind): 'precise' | 'vibe' | 'i2i' => kind

    // Atomic reference list mutator reading fresh state inside mutateWorkbench (never stale closure).
    const updateRefsAtomic = useCallback((fn: (currentRefs: WorkbenchRefsPart) => WorkbenchRefsPart) => {
        void mutateWorkbench(cur => {
            if (cur.state.pins.includes('refs')) {
                return {
                    state: {
                        ...cur.state,
                        shared: { ...cur.state.shared, refs: fn(cur.state.shared.refs) },
                        updatedAt: new Date().toISOString(),
                    },
                }
            }
            if (!activeSceneId) return null
            const rec = cur.scenes[activeSceneId] ?? createDefaultSceneWorkbenchRecord(activeSceneId, activeSceneMeta?.presetId ?? 'default')
            return {
                scenes: {
                    ...cur.scenes,
                    [activeSceneId]: {
                        ...rec,
                        own: { ...rec.own, refs: fn(rec.own.refs) },
                        updatedAt: new Date().toISOString(),
                    },
                },
            }
        })
    }, [activeSceneId, activeSceneMeta?.presetId, mutateWorkbench])

    const attachRefFiles = useCallback(async (kind: WorkbenchRefKind, files: readonly File[]) => {
        try {
            const latestState = isMock ? (mockDataRef.current?.state ?? state) : useWorkbenchDataStore.getState().state
            const latestRec = activeSceneId
                ? (isMock ? mockDataRef.current?.scenes[activeSceneId] : useWorkbenchDataStore.getState().scenes[activeSceneId])
                : undefined
            const effectiveModel = normalizeWorkbenchSettingsForModel(
                latestRec ? resolveEffectiveSceneParts(latestState, latestRec).settings : latestState.shared.settings,
            ).model

            const ingested: WorkbenchRefImageItem[] = []
            for (const file of files) {
                const item = await ingestReferenceFile(file, {
                    kind,
                    persistent: !isMock,
                    modelId: effectiveModel,
                })
                ingested.push(item)
            }
            if (ingested.length === 0) return
            const key = refArrayKey(kind)
            updateRefsAtomic(currentRefs => ({
                ...currentRefs,
                [refEnabledKey(kind)]: true,
                [key]: kind === 'i2i' ? [ingested[ingested.length - 1]] : [...currentRefs[key], ...ingested],
            }))
            toast({ title: `레퍼런스 ${ingested.length}장을 추가했어요` })
        } catch (error) {
            toast({
                title: '레퍼런스를 추가하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [isMock, state, activeSceneId, updateRefsAtomic])

    const attachRefFromHistory = useCallback(async (kind: WorkbenchRefKind, imageId: string) => {
        const shot = Object.values(sceneShotsMap).flat().find(s => s.id === imageId)
        if (!shot) {
            toast({ title: '기록 이미지를 찾지 못했어요', variant: 'destructive' })
            return
        }
        try {
            // Copy original full-resolution bytes on desktop/mobile (fallback to mock thumbUrl in mock mode).
            const originalDataUrl = await readOriginalImageAsDataUrl(shot.filePath, shot.thumbUrl)
            const item = await ingestReferenceFromDataUrl(shot.fileName, originalDataUrl, {
                kind,
                persistent: !isMock,
            })
            const key = refArrayKey(kind)
            updateRefsAtomic(currentRefs => ({
                ...currentRefs,
                [refEnabledKey(kind)]: true,
                [key]: kind === 'i2i' ? [item] : [...currentRefs[key], item],
            }))
            toast({ title: `기록 원본 이미지를 ${kind === 'precise' ? 'Precise Reference' : kind === 'vibe' ? 'Vibe Transfer' : 'Image2Image'}로 보냈어요` })
        } catch (error) {
            toast({
                title: '기록 이미지를 첨부하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [sceneShotsMap, isMock, updateRefsAtomic])

    const updateRefItem = useCallback((kind: WorkbenchRefKind, itemId: string, patch: Partial<WorkbenchRefImageItem>) => {
        const key = refArrayKey(kind)
        updateRefsAtomic(currentRefs => ({
            ...currentRefs,
            [key]: currentRefs[key].map(item => (item.id === itemId ? { ...item, ...patch } : item)),
        }))
    }, [updateRefsAtomic])

    const removeRefItem = useCallback((kind: WorkbenchRefKind, itemId: string) => {
        const key = refArrayKey(kind)
        updateRefsAtomic(currentRefs => {
            const nextList = currentRefs[key].filter(item => item.id !== itemId)
            return {
                ...currentRefs,
                [key]: nextList,
                ...(nextList.length === 0 ? { [refEnabledKey(kind)]: false } : {}),
            }
        })
    }, [updateRefsAtomic])

    const encodeVibeRef = useCallback(async (itemId: string) => {
        if (!activeSceneRecord || pendingConsent || encodingRefIds.has(itemId)) return
        const latestState = isMock ? (mockDataRef.current?.state ?? state) : useWorkbenchDataStore.getState().state
        const latestRec = activeSceneId
            ? ((isMock ? mockDataRef.current?.scenes[activeSceneId] : useWorkbenchDataStore.getState().scenes[activeSceneId]) ?? activeSceneRecord)
            : activeSceneRecord
        const effective = resolveEffectiveSceneParts(latestState, latestRec)
        const item = effective.refs.vibeImages.find(i => i.id === itemId)
        if (!item || !item.assetId) return
        if (item.preEncodedOnly) {
            toast({ title: '원본 이미지가 없는 .naiv4vibe 파일은 다시 인코딩할 수 없어요', variant: 'destructive' })
            return
        }
        const normalizedModel = normalizeWorkbenchSettingsForModel(effective.settings).model
        const ie = item.informationExtracted ?? 0.7

        // Check existing cache first to avoid duplicate 2-Anlas charges across scenes.
        const cached = await getVibeEncoding(
            { assetId: item.assetId, modelId: normalizedModel, informationExtracted: ie },
            { persistent: !isMock },
        )
        if (cached) {
            const key = `${normalizedModel}@${ie.toFixed(2)}`
            updateRefItem('vibe', itemId, { encodedKeys: [...new Set([...(item.encodedKeys ?? []), key])] })
            toast({ title: '이미 캐시된 Vibe 인코딩을 불러왔어요 (0 Anlas)' })
            return
        }

        setPendingConsent({
            title: 'Vibe Transfer 인코딩 확인',
            description: `'${item.name}'을(를) ${normalizedModel} 기준으로 사전 인코딩합니다. 한 번 인코딩하면 같은 모델·IE에서 다시 과금되지 않아요.`,
            totalAnlas: 2,
            lines: [
                { label: 'Vibe 인코딩 (1장)', value: '2 Anlas' },
                { label: 'Information Extracted', value: ie.toFixed(2) },
            ],
            confirmLabel: '인코딩 실행',
            onConfirm: async () => {
                if (!isMock && !activeToken) {
                    toast({ title: 'NovelAI API 토큰을 먼저 연결해 주세요', variant: 'destructive' })
                    return
                }
                setEncodingRefIds(prev => new Set(prev).add(itemId))
                try {
                    const result = await encodeWorkbenchVibeItem({
                        item,
                        modelId: normalizedModel,
                        token: activeToken ?? '',
                        persistent: !isMock,
                        mockMode: isMock,
                        billing: {
                            onBalanceRefresh: () => {
                                if (!isMock) void refreshAllAnlas()
                            },
                        },
                    })
                    updateRefItem('vibe', itemId, { encodedKeys: result.nextItem.encodedKeys })
                    toast({ title: result.fromCache ? '캐시된 Vibe 인코딩을 불러왔어요 (0 Anlas)' : 'Vibe 인코딩을 마쳤어요 (이후 0 Anlas)' })
                } finally {
                    setEncodingRefIds(prev => {
                        const next = new Set(prev)
                        next.delete(itemId)
                        return next
                    })
                }
            },
        })
    }, [activeSceneRecord, activeSceneId, pendingConsent, encodingRefIds, state, isMock, activeToken, refreshAllAnlas, updateRefItem])

    // ---- Cost estimation & single-scene generation ----
    const activeCost = useMemo(() => {
        if (!activeSceneRecord) {
            return estimateWorkbenchSceneCost({
                state,
                scene: createDefaultSceneWorkbenchRecord('empty', 'default'),
                count: state.count,
                activeCredentialsAreOpus: isMock ? true : isOpus,
                v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
            })
        }
        return estimateWorkbenchSceneCost({
            state,
            scene: activeSceneRecord,
            count: state.count,
            activeCredentialsAreOpus: isMock ? true : isOpus,
            v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
        })
    }, [activeSceneRecord, state, isMock, isOpus, v5OpusAvailable])

    const executePlan = useCallback(async (plan: WorkbenchGenerationPlan, approvedTotalAnlas: number, approvedAt?: string) => {
        setGeneratingSceneIds(prev => new Set(prev).add(plan.sceneId))
        try {
            if (isMock) {
                await runMockWorkbenchGeneration(plan)
                toast({ title: `${plan.sceneName} ${plan.count}장 생성을 마쳤어요` })
            } else {
                await enqueueRealWorkbenchGeneration({ plan, approvedTotalAnlas, approvedAt })
                toast({ title: `${plan.sceneName} ${plan.count}장을 대기열에 넣었어요` })
            }
        } catch (error) {
            toast({
                title: '생성을 시작하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        } finally {
            setGeneratingSceneIds(prev => {
                const next = new Set(prev)
                next.delete(plan.sceneId)
                return next
            })
        }
    }, [isMock])

    const requestGenerate = useCallback(async () => {
        if (!activeSceneId || !activeSceneMeta) return
        // Block duplicate enqueue while consent dialog is already open
        if (pendingConsent) return

        // Always read the latest synchronous store snapshot (never a stale render closure).
        const latestState = isMock ? (mockDataRef.current?.state ?? state) : useWorkbenchDataStore.getState().state
        const latestPresets = isMock ? (mockDataRef.current?.presets ?? presets) : useWorkbenchDataStore.getState().presets
        const latestScene = (isMock
            ? mockDataRef.current?.scenes[activeSceneId]
            : useWorkbenchDataStore.getState().scenes[activeSceneId]) ?? activeSceneRecord
        if (!latestScene) return

        // Korean IME safety: if user pressed Ctrl+Enter mid-composition, flush the latest DOM textarea value first.
        let sceneForPlan = latestScene
        if (imeComposingRef.current.composing && imeComposingRef.current.el) {
            const el = imeComposingRef.current.el
            const slotIdx = Number(el.dataset.flowSeg)
            if (Number.isInteger(slotIdx) && slotIdx >= 0) {
                sceneForPlan = setFlowSlotInOwner(sceneForPlan, 'prompt', slotIdx, el.value, makeFlowCtx(latestState, latestPresets))
                setFlowSlot('prompt', slotIdx, el.value)
            }
        }

        if (!isMock && !activeToken) {
            toast({ title: 'NovelAI API 토큰을 먼저 설정해 주세요', variant: 'destructive' })
            return
        }

        try {
            const outputDir = folderPathById.get(activeSceneMeta.folderId) ?? activeFolderPath
            const plan = await buildWorkbenchGenerationPlan({
                state: latestState,
                scene: sceneForPlan,
                sceneName: activeSceneMeta.name,
                folderId: activeSceneMeta.folderId,
                outputDirectory: outputDir,
                defaultOutputRoot,
                useAbsolutePath: /^[A-Za-z]:[/\\]|^\//.test(outputDir),
                presets: latestPresets,
                characters,
                count: latestState.count,
                seedText: latestState.seed,
                activeCredentialsAreOpus: isMock ? true : isOpus,
                v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
                persistentAssets: !isMock,
            })

            if (plan.cost.totalAnlas > 0) {
                const lines: Array<{ readonly label: string; readonly value: string }> = [
                    { label: `기본 생성 (${plan.count}장 · ${plan.cost.effectiveWidth}×${plan.cost.effectiveHeight})`, value: `${plan.cost.baseAnlas} Anlas` },
                ]
                if (plan.cost.vibeEncodeAnlas > 0) {
                    lines.push({ label: `Vibe 인코딩 (${plan.cost.unencodedVibeCount}장)`, value: `${plan.cost.vibeEncodeAnlas} Anlas` })
                }
                if (plan.cost.vibeExtraAnlas > 0) {
                    lines.push({ label: `Vibe 추가 요금 (5장째~)`, value: `${plan.cost.vibeExtraAnlas} Anlas` })
                }
                if (plan.cost.preciseRefAnlas > 0) {
                    lines.push({ label: `Precise Reference (${plan.cost.preciseRefCount}장 × ${plan.count})`, value: `${plan.cost.preciseRefAnlas} Anlas` })
                }

                setPendingConsent({
                    title: '유료 Anlas 생성 확인',
                    description: `'${plan.sceneName}' ${plan.count}장을 생성하기 전에 예상 Anlas 소비를 확인해 주세요.`,
                    totalAnlas: plan.cost.totalAnlas,
                    lines,
                    confirmLabel: '동의하고 생성',
                    onConfirm: async () => {
                        await executePlan(plan, plan.cost.totalAnlas, new Date().toISOString())
                    },
                })
                return
            }

            await executePlan(plan, 0, new Date().toISOString())
        } catch (error) {
            toast({
                title: '생성 준비에 실패했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [
        activeSceneRecord,
        activeSceneMeta,
        pendingConsent,
        setFlowSlot,
        isMock,
        activeToken,
        folderPathById,
        activeFolderPath,
        state,
        presets,
        characters,
        isOpus,
        v5OpusAvailable,
        executePlan,
    ])

    // ---- History actions ----
    const activeSceneAssembled = useMemo(() => {
        if (!activeSceneRecord) return { prompt: '', uc: '' }
        return assembleScenePrompts({
            state,
            scene: activeSceneRecord,
            presetById: buildPresetLookup(presets),
            includeModelPresets: false,
        })
    }, [activeSceneRecord, state, presets])

    const activeEffectiveParts = useMemo(
        () => (activeSceneRecord ? resolveEffectiveSceneParts(state, activeSceneRecord) : state.shared),
        [activeSceneRecord, state],
    )

    const historyShotViews: readonly HistoryShotViewItem[] = useMemo(() => {
        return activeSceneShots.map(shot => {
            const detail = shotDetailsMap[shot.id] ?? null
            const meta = parseDetailMetadata(shot, detail)
            const matchesEditor = activeSceneRecord !== null && doesHistoryMatchEditor({
                metadata: meta,
                effectiveParts: activeEffectiveParts,
                assembledPrompt: activeSceneAssembled.prompt,
                assembledUc: activeSceneAssembled.uc,
            })
            const fullUrl = (isDesktopRuntime || isMobileRuntime) && shot.filePath && !shot.filePath.startsWith('memory:')
                ? toNativeAssetUrl(shot.filePath)
                : (shot.thumbUrl ?? null)
            return {
                id: shot.id,
                fileName: shot.fileName,
                thumbUrl: shot.thumbUrl ?? null,
                fullUrl,
                width: shot.width,
                height: shot.height,
                seed: shot.seed,
                model: shot.model,
                createdAt: shot.createdAt,
                prompt: detail?.prompt ?? '',
                negativePrompt: detail?.negativePrompt ?? '',
                matchesEditor,
            }
        })
    }, [activeSceneShots, shotDetailsMap, activeSceneRecord, activeEffectiveParts, activeSceneAssembled])

    const loadHistorySettingsToEditor = useCallback(async (shotId: string) => {
        if (!activeSceneRecord || !activeSceneId) return
        const shot = activeSceneShots.find(s => s.id === shotId)
        if (!shot) return
        const detail = shotDetailsMap[shotId] ?? await getRuntimeImageIndex().getDetail(shotId).catch(() => null)
        const meta = parseDetailMetadata(shot, detail)

        const undoSnapshot: HistoryUndoSnapshot = {
            state: structuredClone(state),
            scene: structuredClone(activeSceneRecord),
        }

        const patch = buildHistorySettingsPatch({
            metadata: meta,
            currentSettings: activeEffectiveParts.settings,
            currentSize: activeEffectiveParts.size,
            pins: state.pins,
        })

        const nowIso = new Date().toISOString()
        await mutateWorkbench(cur => {
            let nextState = cur.state
            let nextRec = cur.scenes[activeSceneId] ?? activeSceneRecord

            if (patch.applySettingsToShared) {
                nextState = { ...nextState, shared: { ...nextState.shared, settings: patch.nextSettings }, updatedAt: nowIso }
            } else {
                nextRec = { ...nextRec, own: { ...nextRec.own, settings: patch.nextSettings }, updatedAt: nowIso }
            }
            if (patch.applySizeToShared) {
                nextState = { ...nextState, shared: { ...nextState.shared, size: patch.nextSize }, updatedAt: nowIso }
            } else {
                nextRec = { ...nextRec, own: { ...nextRec.own, size: patch.nextSize }, updatedAt: nowIso }
            }
            if (patch.nextPromptText !== null) {
                nextRec = {
                    ...nextRec,
                    flow: patch.nextPromptText ? [{ kind: 'tag', text: patch.nextPromptText }] : [],
                    baseUnpacked: true,
                    prompt: patch.nextPromptText,
                    updatedAt: nowIso,
                }
            }
            if (patch.nextUcText !== null) {
                nextRec = {
                    ...nextRec,
                    ucFlow: patch.nextUcText ? [{ kind: 'tag', text: patch.nextUcText }] : [],
                    globalUcUnpacked: true,
                    uc: patch.nextUcText,
                    updatedAt: nowIso,
                }
            }
            return {
                state: nextState,
                scenes: { ...cur.scenes, [activeSceneId]: nextRec },
            }
        })

        toast({
            title: '기록 설정을 편집기에 불러왔어요 (시드 제외)',
            undoLabel: '되돌리기',
            onUndo: () => {
                // Scoped undo: restore only the settings/size/scene modified by load without clobbering seed/count/pins.
                void mutateWorkbench(cur => ({
                    state: {
                        ...cur.state,
                        shared: {
                            ...cur.state.shared,
                            ...(patch.applySettingsToShared ? { settings: undoSnapshot.state.shared.settings } : {}),
                            ...(patch.applySizeToShared ? { size: undoSnapshot.state.shared.size } : {}),
                        },
                        updatedAt: new Date().toISOString(),
                    },
                    scenes: { ...cur.scenes, [activeSceneId]: undoSnapshot.scene },
                }))
            },
        })
    }, [activeSceneRecord, activeSceneId, activeSceneShots, shotDetailsMap, state, activeEffectiveParts, mutateWorkbench])

    const applyHistorySeed = useCallback((seed: number) => {
        void mutateWorkbench(cur => ({
            state: { ...cur.state, seed: String(seed), updatedAt: new Date().toISOString() },
        }))
        toast({ title: `시드 ${seed}를 적용했어요` })
    }, [mutateWorkbench])

    const stepHistoryScene = useCallback((delta: -1 | 1) => {
        if (visibleSceneMetas.length === 0) return
        const idx = visibleSceneMetas.findIndex(m => m.id === activeSceneId)
        const nextIdx = (Math.max(0, idx) + delta + visibleSceneMetas.length) % visibleSceneMetas.length
        const next = visibleSceneMetas[nextIdx]
        if (next) selectScene(next.id, false)
    }, [visibleSceneMetas, activeSceneId, selectScene])

    // ---- View projections for Gallery / Board / EditSheet ----
    const presetById = useMemo(() => buildPresetLookup(presets), [presets])
    const charById = useMemo(() => new Map(characters.map(c => [c.id, c])), [characters])
    const folderNameById = useMemo(() => new Map(folderList.map(f => [f.id, f.displayName])), [folderList])

    const galleryScenes: readonly GallerySceneCardItem[] = useMemo(() => {
        return visibleSceneMetas.map(meta => {
            const rec = scenes[meta.id]
            const shots = sceneShotsMap[meta.id] ?? []
            const live = livePreviews.find(p => p.sceneId === meta.id) ?? null
            const presetNames = (rec?.flow ?? [])
                .filter((e): e is { readonly kind: 'preset'; readonly presetId: string } => e.kind === 'preset')
                .map(e => presetById[e.presetId]?.name)
                .filter((n): n is string => Boolean(n))
            const charNames = (rec?.characterIds ?? [])
                .map(id => charById.get(id)?.name)
                .filter((n): n is string => Boolean(n))
            const effective = rec ? resolveEffectiveSceneParts(state, rec) : createDefaultWorkbenchParts()
            return {
                id: meta.id,
                name: meta.name,
                folderName: folderNameById.get(meta.folderId) ?? '기본 출력',
                coverUrl: shots[0]?.thumbUrl ?? null,
                livePreviewUrl: live?.preview ?? null,
                isGenerating: Boolean(live) || generatingSceneIds.has(meta.id),
                shotCount: sceneShotTotals[meta.id] ?? shots.length,
                linkLabels: [...presetNames, ...charNames],
                paramsSummary: `${effective.size.width}×${effective.size.height} · ${effective.settings.steps}스텝`,
            }
        })
    }, [visibleSceneMetas, scenes, sceneShotsMap, livePreviews, presetById, charById, state, folderNameById, generatingSceneIds])

    const boardScenes: readonly BoardSceneEntry[] = useMemo(() => {
        return visibleSceneMetas.map(meta => {
            const rec = scenes[meta.id]
            return {
                id: meta.id,
                name: meta.name,
                linkedPresetIds: (rec?.flow ?? [])
                    .filter((e): e is { readonly kind: 'preset'; readonly presetId: string } => e.kind === 'preset')
                    .map(e => e.presetId),
                linkedCharacterIds: rec?.characterIds ?? [],
            }
        })
    }, [visibleSceneMetas, scenes])

    const recentSheetThumbs: readonly SheetHistoryThumb[] = useMemo(
        () => activeSceneShots.slice(0, 16).map(s => ({ id: s.id, url: s.thumbUrl ?? null, seed: s.seed })),
        [activeSceneShots],
    )

    const activeLivePreview = useMemo(
        () => (activeSceneId ? (livePreviews.find(p => p.sceneId === activeSceneId) ?? null) : null),
        [activeSceneId, livePreviews],
    )

    const usedInPreset = useCallback((presetId: string) => {
        const res = queryUsedIn({ scenes, characters }, 'preset', presetId)
        return { sceneCount: res.sceneIds.length, charCount: res.characterIds.length }
    }, [scenes, characters])

    return {
        isMock,
        state,
        presets,
        characters,
        folderRows,
        activeFolderPath,
        activeFolderName: activeFolder?.displayName ?? '기본 출력',
        activeFolderBreadcrumb: activeFolder?.parentId ? (folderNameById.get(activeFolder.parentId) ?? '') : '',
        folderSearch,
        setFolderSearch,
        rootMode,
        setRootMode,
        galleryScenes,
        boardScenes,
        activeSceneId,
        activeSceneMeta,
        activeSceneRecord,
        activeCost,
        opusUsagePercent: isMock ? 100 : opusUsagePercent,
        activeLivePreview,
        isActiveSceneGenerating: Boolean(activeSceneId && (activeLivePreview || generatingSceneIds.has(activeSceneId))),
        recentSheetThumbs,
        historyShotViews,
        activeHistoryShotId,
        setActiveHistoryShotId,
        sheetOpen,
        sheetKind,
        openSheet,
        closeSheet,
        historyOpen,
        openHistory,
        closeHistory,
        setSplitSize,
        boardOpen,
        setBoardOpen,
        activeStep,
        setActiveStep,
        primaryPromptRef,
        onCompositionChange: (composing: boolean, el: HTMLTextAreaElement | null) => {
            imeComposingRef.current = { composing, el }
        },
        pendingConsent,
        encodingRefIds,
        confirmPendingConsent: async () => {
            if (consentConfirmingRef.current) return
            const current = pendingConsent
            if (!current) return
            consentConfirmingRef.current = true
            setPendingConsent(null)
            try {
                await current.onConfirm()
            } catch (error) {
                toast({
                    title: '요청을 완료하지 못했어요',
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
            } finally {
                consentConfirmingRef.current = false
            }
        },
        cancelPendingConsent: () => setPendingConsent(null),
        // Actions
        selectFolder,
        toggleFolderCollapsed,
        addFolderViaPicker,
        stepFolder,
        selectScene,
        createNewScene,
        renameScene,
        setGalleryView: (view: GalleryViewMode) => void mutateWorkbench(cur => ({ state: { ...cur.state, view } })),
        setGalleryMode: (galleryMode: GalleryContentMode) => void mutateWorkbench(cur => ({ state: { ...cur.state, galleryMode } })),
        setGalleryCols: (galleryCols: GalleryGridCols) => void mutateWorkbench(cur => ({ state: { ...cur.state, galleryCols } })),
        setCount: (count: number) => void mutateWorkbench(cur => ({ state: { ...cur.state, count } })),
        setSeed: (seed: string) => void mutateWorkbench(cur => ({ state: { ...cur.state, seed } })),
        togglePinPart,
        patchSettings,
        patchSize,
        patchRefs,
        setFlowSlot,
        moveFlowItem,
        dropFlowItem,
        toggleFlowBreak,
        linkPreset,
        unlinkPreset,
        togglePresetLink,
        forkPreset,
        overwritePreset,
        unpackPreset,
        saveGlobal,
        unpackGlobal,
        unpackUcPreset,
        saveSceneAsPreset,
        toggleSceneCharacter,
        updateCharacterPromptUc,
        createInlineCharacter,
        setCharacterPosition,
        attachRefFiles,
        attachRefFromHistory,
        updateRefItem,
        removeRefItem,
        encodeVibeRef,
        requestGenerate,
        loadHistorySettingsToEditor,
        applyHistorySeed,
        stepHistoryScene,
        usedInPreset,
    }
}
