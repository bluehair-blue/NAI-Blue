/**
 * Unified runtime hook for Presets (`/presets`), Characters (`/characters`),
 * and embedded Character editing inside `ImagesPage` `EditSheet` (Phase 7).
 *
 * Dependencies: domain/workbench/*, application/workbench/*, services/{workbench,trash,image-index}/*, stores/*.
 * Why: keeps real-mode (Zustand + real disk folders + transactional trash) and mock-mode
 * (`mock-workbench-store.ts`, zero real IDB/disk writes) behind one consistent API.
 */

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
    THUMB_TIER_SM,
    type ImageIndexItem,
} from '@/domain/image-index/types'
import {
    characterPresetToWorkbench,
    workbenchToCharacterPreset,
} from '@/domain/workbench/character-adapter'
import {
    expandLibraryFolderAncestors,
    isLibraryFolderOrDescendant,
    normalizeLibraryFolderPath,
    rewriteLibraryFolderPrefix,
} from '@/domain/workbench/folder-tree'
import { displayItemName } from '@/domain/workbench/item-name'
import {
    parseImportedCharactersJson,
    parseImportedPresetsJson,
    serializeCharactersToJson,
    serializePresetsToJson,
    type LibraryItemKind,
} from '@/domain/workbench/library-json-codec'
import {
    dropFlowItemInOwner,
    linkPresetInOwner,
    moveFlowItemInOwner,
    setFlowSlotInOwner,
    toggleFlowBreakInOwner,
    unlinkPresetInOwner,
    unpackPresetInOwner,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import {
    createDefaultWorkbenchState,
    DEFAULT_LIBRARY_FOLDER_NAME,
    type FlowChannel,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchRefImageItem,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    buildPresetLookup,
    createRealLibraryFolderCommand,
    deleteCharactersToTrashCommand,
    deletePresetsToTrashCommand,
    deleteRealLibraryFolderCommand,
    forkPresetCommand,
    inspectRealLibraryFoldersCommand,
    queryUsedIn,
    renameRealLibraryFolderCommand,
    restoreCharactersFromTrashCommand,
    restorePresetsFromTrashCommand,
    updatePresetCommand,
    type WorkbenchDataset,
} from '@/application/workbench/workbench-commands'
import type { WorkbenchDiskPort } from '@/application/workbench/workbench-repository'
import { toast } from '@/lib/toast'
import { toNativeAssetUrl } from '@/platform/asset-url'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useSceneStore } from '@/stores/scene-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import {
    archiveWorkbenchCharactersToTrash,
    archiveWorkbenchPresetsToTrash,
    restoreWorkbenchTrashBatch,
} from '@/services/trash/workbench-library-trash-service'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import {
    buildCharacterTestPlan,
    estimateCharacterTestCost,
    getCharacterTestSnapshot,
    loadCharacterTestImages,
    runCharacterTestGeneration,
    subscribeCharacterTestState,
} from '@/services/workbench/character-test-generation'
import { subscribeImageIndexChanges } from '@/services/workbench/image-index-events'
import {
    ensureMockWorkbenchLoaded,
    getMockWorkbenchSnapshot,
    subscribeMockWorkbench,
    updateMockWorkbench,
} from '@/services/workbench/mock-workbench-store'
import { ingestReferenceFile } from '@/services/workbench/reference-image-service'
import { createTauriWorkbenchDiskPort } from '@/services/workbench/tauri-workbench-disk'
import type { PendingConsentRequest } from '@/hooks/useWorkbenchImagesRuntime'

export type LibraryViewMode = 'list' | 'card'

function getLibraryViewStorageKey(kind: LibraryItemKind): string {
    return kind === 'character' ? 'nai-blue-lib-view-character-v1' : 'nai-blue-lib-view-preset-v1'
}

function loadSavedLibraryViewMode(kind: LibraryItemKind): LibraryViewMode {
    const fallback: LibraryViewMode = kind === 'character' ? 'card' : 'list'
    if (typeof window === 'undefined') return fallback
    try {
        const saved = window.localStorage.getItem(getLibraryViewStorageKey(kind))
        return saved === 'list' || saved === 'card' ? saved : fallback
    } catch {
        return fallback
    }
}

function saveLibraryViewMode(kind: LibraryItemKind, mode: LibraryViewMode): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(getLibraryViewStorageKey(kind), mode)
    } catch {
        // Ignore storage write failure.
    }
}

export interface LibraryFolderStatus {
    readonly name: string
    readonly count: number
    readonly missingOnDisk: boolean
    readonly isDefault: boolean
}

export interface LibraryUsedInResult {
    readonly scenes: readonly { readonly id: string; readonly name: string }[]
    readonly characters: readonly { readonly id: string; readonly name: string }[]
}

const MAX_CHARACTER_PRECISE_REFS = 10

function createId(prefix: string): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 10)}`
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function toDataset(source: {
    readonly state: WorkbenchStateDocument
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
}): WorkbenchDataset {
    return {
        state: source.state,
        scenes: source.scenes,
        presets: source.presets,
        characters: source.characters,
        folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
        sceneDocuments: [],
    }
}

function readStoredCharacters(): readonly WorkbenchCharacterRecord[] {
    return useCharacterPromptStore.getState().presets.map(characterPresetToWorkbench)
}

function storeCharacters(records: readonly WorkbenchCharacterRecord[]): void {
    const byId = new Map(records.map(c => [c.id, c]))
    useCharacterPromptStore.setState(prev => ({
        presets: prev.presets.map(orig => {
            const updated = byId.get(orig.id)
            return updated ? workbenchToCharacterPreset(updated, orig) : orig
        }),
    }))
}

function reportSaveFailure(error: unknown): void {
    toast({
        title: '변경 사항을 저장하지 못했어요',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
    })
}

function createInMemoryMockDiskPort(initialFolders: readonly string[], kind: LibraryItemKind): WorkbenchDiskPort {
    const roots = {
        outputRoot: 'E:/NAI_Blue_Mock',
        presetsRoot: 'E:/NAI_Blue_Mock_Library/Presets',
        charactersRoot: 'E:/NAI_Blue_Mock_Library/Characters',
        isMobile: false,
        isQaBuild: true,
    }
    const baseRoot = kind === 'preset' ? roots.presetsRoot : roots.charactersRoot
    const dirs = new Set<string>([
        roots.outputRoot,
        roots.presetsRoot,
        roots.charactersRoot,
        ...initialFolders.map(name => `${baseRoot}/${name}`),
    ])
    return {
        getStorageRoots: async () => roots,
        exists: async path => dirs.has(path),
        mkdir: async path => { dirs.add(path) },
        renameDir: async (fromPath, toPath) => {
            dirs.delete(fromPath)
            dirs.add(toPath)
        },
        isEmptyDir: async () => true,
        removeEmptyDir: async path => { dirs.delete(path) },
        authorizeDirectory: async () => undefined,
    }
}

export function resolveCharacterCoverUrl(cover: string | undefined | null): string {
    const raw = (cover ?? '').trim()
    if (!raw) return ''
    if (raw.startsWith('data:') || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('blob:')) {
        return raw
    }
    if (raw.startsWith('memory:') || raw.startsWith('asset:')) return ''
    return toNativeAssetUrl(raw)
}

export function useLibraryWorkbenchRuntime(
    kind: LibraryItemKind,
    pinnedItemId?: string | null,
) {
    const backend = useWorkbenchBackend()
    const isMock = backend.mode === 'mock'

    // Real stores
    const realHydrated = useWorkbenchDataStore(s => s.hydrated)
    const realState = useWorkbenchDataStore(s => s.state)
    const realScenes = useWorkbenchDataStore(s => s.scenes)
    const realPresets = useWorkbenchDataStore(s => s.presets)
    const hydrateWorkbench = useWorkbenchDataStore(s => s.hydrate)
    const updateAtomic = useWorkbenchDataStore(s => s.updateAtomic)
    const replaceAll = useWorkbenchDataStore(s => s.replaceAll)

    const realScenePresets = useSceneStore(s => s.presets)
    const realCharPresets = useCharacterPromptStore(s => s.presets)
    const settingsSavePath = useSettingsStore(s => s.savePath)
    const settingsSceneSavePath = useSettingsStore(s => s.sceneSavePath)
    const settingsStreaming = useSettingsStore(s => s.useStreaming)
    const settingsImageFormat = useSettingsStore(s => s.imageFormat)

    const activeToken = useAuthStore(s => s.getActiveTokens()[0]?.token ?? null)
    const isOpus = useAuthStore(selectActiveCredentialsAreOpus)
    const v5OpusAvailable = useAuthStore(selectV5OpusAllowanceAvailable)
    const refreshAllAnlas = useAuthStore(s => s.refreshAllAnlas)

    // Mock store (shared across /, /presets, /characters)
    const mockData = useSyncExternalStore(
        subscribeMockWorkbench,
        getMockWorkbenchSnapshot,
        getMockWorkbenchSnapshot,
    )

    // Module-level Character Test Generation state
    const testLive = useSyncExternalStore(
        subscribeCharacterTestState,
        getCharacterTestSnapshot,
        getCharacterTestSnapshot,
    )

    // Local view state
    const [activeFolder, setActiveFolder] = useState<string>('ALL')
    const [activeItemId, setActiveItemId] = useState<string | null>(null)
    const [viewMode, setViewModeState] = useState<LibraryViewMode>(() => loadSavedLibraryViewMode(kind))
    const setViewMode = useCallback((next: LibraryViewMode) => {
        setViewModeState(next)
        saveLibraryViewMode(kind, next)
    }, [kind])

    useEffect(() => {
        setViewModeState(loadSavedLibraryViewMode(kind))
    }, [kind])
    const [searchQuery, setSearchQuery] = useState('')
    const [page, setPage] = useState(1)
    const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
    const [missingFolders, setMissingFolders] = useState<ReadonlySet<string>>(() => new Set())
    const [testImages, setTestImages] = useState<readonly ImageIndexItem[]>([])
    const [testThumbMap, setTestThumbMap] = useState<Readonly<Record<string, string>>>({})
    const [testRevision, setTestRevision] = useState(0)
    const [pendingConsent, setPendingConsent] = useState<PendingConsentRequest | null>(null)
    const consentConfirmingRef = useRef(false)
    const testLoadSeqRef = useRef(0)
    const activeCharIdRef = useRef<string | null>(null)

    // Hydrate mock or real stores
    useEffect(() => {
        if (isMock) {
            void ensureMockWorkbenchLoaded()
            return
        }
        if (!realHydrated) {
            void hydrateWorkbench().catch(() => undefined)
        }
    }, [isMock, realHydrated, hydrateWorkbench])

    // Subscribe to image index updates so newly generated character test images appear immediately
    useEffect(() => {
        return subscribeImageIndexChanges(() => {
            setTestRevision(v => v + 1)
        })
    }, [])

    const state = useMemo(
        () => (isMock ? (mockData?.state ?? createDefaultWorkbenchState()) : realState),
        [isMock, mockData?.state, realState],
    )
    const scenes = useMemo(
        () => (isMock ? (mockData?.scenes ?? {}) : realScenes),
        [isMock, mockData?.scenes, realScenes],
    )
    const presets = useMemo(
        () => (isMock ? (mockData?.presets ?? []) : realPresets),
        [isMock, mockData?.presets, realPresets],
    )
    const characters = useMemo<readonly WorkbenchCharacterRecord[]>(() => {
        if (isMock) return mockData?.characters ?? []
        return realCharPresets.map(characterPresetToWorkbench)
    }, [isMock, mockData?.characters, realCharPresets])

    const sceneNameMap = useMemo(() => {
        const map = new Map<string, string>()
        if (isMock && mockData?.sceneMeta) {
            for (const meta of Object.values(mockData.sceneMeta)) {
                map.set(meta.id, meta.name)
            }
        } else {
            for (const preset of realScenePresets) {
                for (const sc of preset.scenes) {
                    map.set(sc.id, sc.name)
                }
            }
        }
        return map
    }, [isMock, mockData?.sceneMeta, realScenePresets])

    const buildDiskPort = useCallback((): WorkbenchDiskPort => {
        if (isMock) {
            return createInMemoryMockDiskPort(state.libFolders[kind], kind)
        }
        const customOutputPath = (settingsSceneSavePath || settingsSavePath)?.trim()
        return createTauriWorkbenchDiskPort({
            customOutputPath,
            useAbsoluteOutputPath: Boolean(customOutputPath && /^[A-Za-z]:[/\\]|^\//.test(customOutputPath)),
        })
    }, [isMock, state.libFolders, kind, settingsSceneSavePath, settingsSavePath])

    // Inspect disk existence of library folders in real mode (never deletes DB definitions!)
    const folderListKey = state.libFolders[kind].join('\n')
    useEffect(() => {
        if (isMock || !realHydrated) return
        let cancelled = false
        const disk = buildDiskPort()
        void inspectRealLibraryFoldersCommand({
            disk,
            kind,
            folderNames: state.libFolders[kind],
        }).then(report => {
            if (cancelled) return
            const missing = new Set<string>()
            for (const [name, info] of Object.entries(report)) {
                if (!info.exists) missing.add(name)
            }
            setMissingFolders(missing)
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [isMock, realHydrated, kind, folderListKey, buildDiskPort, state.libFolders])

    // Build folder list with counts (always guarantees DEFAULT_LIBRARY_FOLDER_NAME present)
    const folderNames = useMemo(() => {
        const raw = state.libFolders[kind]
        const list = [...raw]
        if (!list.some(f => f === DEFAULT_LIBRARY_FOLDER_NAME)) {
            list.unshift(DEFAULT_LIBRARY_FOLDER_NAME)
        }
        const items = kind === 'preset' ? presets : characters
        for (const item of items) {
            const f = item.folder || DEFAULT_LIBRARY_FOLDER_NAME
            if (!list.some(existing => existing.toLowerCase() === f.toLowerCase())) {
                list.push(f)
            }
        }
        return list
    }, [state.libFolders, kind, presets, characters])

    const folderStatuses = useMemo<readonly LibraryFolderStatus[]>(() => {
        const items = kind === 'preset' ? presets : characters
        return folderNames.map(name => ({
            name,
            count: items.filter(item => isLibraryFolderOrDescendant(item.folder || DEFAULT_LIBRARY_FOLDER_NAME, name)).length,
            missingOnDisk: !isMock && missingFolders.has(name),
            isDefault: name === DEFAULT_LIBRARY_FOLDER_NAME,
        }))
    }, [folderNames, kind, presets, characters, isMock, missingFolders])

    // Filtered items for the center list
    const filteredPresets = useMemo(() => {
        const q = searchQuery.trim().toLowerCase()
        return presets.filter(item => {
            if (activeFolder !== 'ALL' && !isLibraryFolderOrDescendant(item.folder || DEFAULT_LIBRARY_FOLDER_NAME, activeFolder)) {
                return false
            }
            if (!q) return true
            return item.name.toLowerCase().includes(q)
                || item.prompt.toLowerCase().includes(q)
                || item.uc.toLowerCase().includes(q)
                || item.folder.toLowerCase().includes(q)
        })
    }, [presets, activeFolder, searchQuery])

    const filteredCharacters = useMemo(() => {
        const q = searchQuery.trim().toLowerCase()
        return characters.filter(item => {
            if (activeFolder !== 'ALL' && !isLibraryFolderOrDescendant(item.folder || DEFAULT_LIBRARY_FOLDER_NAME, activeFolder)) {
                return false
            }
            if (!q) return true
            return item.name.toLowerCase().includes(q)
                || item.prompt.toLowerCase().includes(q)
                || item.uc.toLowerCase().includes(q)
                || item.folder.toLowerCase().includes(q)
        })
    }, [characters, activeFolder, searchQuery])

    const effectiveActiveId = pinnedItemId ?? activeItemId

    // Keep activeItemId valid whenever filtered list changes (skipped when host pins an item id)
    useEffect(() => {
        if (pinnedItemId !== undefined) return
        const list = kind === 'preset' ? filteredPresets : filteredCharacters
        if (list.length === 0) {
            setActiveItemId(null)
            return
        }
        if (!activeItemId || !list.some(item => item.id === activeItemId)) {
            setActiveItemId(list[0].id)
        }
    }, [pinnedItemId, kind, filteredPresets, filteredCharacters, activeItemId])

    // Reset page when folder or search changes
    useEffect(() => {
        setPage(1)
        setSelectedIds(new Set())
    }, [activeFolder, searchQuery])

    const activePreset = useMemo(
        () => (kind === 'preset' ? (presets.find(p => p.id === effectiveActiveId) ?? null) : null),
        [kind, presets, effectiveActiveId],
    )

    const activeCharacter = useMemo(
        () => (kind === 'character' ? (characters.find(c => c.id === effectiveActiveId) ?? null) : null),
        [kind, characters, effectiveActiveId],
    )
    activeCharIdRef.current = activeCharacter?.id ?? null

    // Load persisted test images with monotonic sequence guard so switching characters never leaks stale results.
    const loadTestImagesFor = useCallback(async (charId: string | null) => {
        const seq = ++testLoadSeqRef.current
        if (!charId) {
            setTestImages([])
            setTestThumbMap({})
            return
        }
        try {
            const items = await loadCharacterTestImages(charId)
            if (seq !== testLoadSeqRef.current) return
            setTestImages(items)
            const nextThumbs: Record<string, string> = {}
            const missingIds: string[] = []
            for (const item of items) {
                if (item.thumbUrl) {
                    nextThumbs[item.id] = item.thumbUrl
                } else if (item.thumbPath) {
                    nextThumbs[item.id] = toNativeAssetUrl(item.thumbPath)
                } else if (item.filePath && !item.filePath.startsWith('memory:') && !item.filePath.startsWith('asset:')) {
                    nextThumbs[item.id] = toNativeAssetUrl(item.filePath)
                    missingIds.push(item.id)
                } else {
                    missingIds.push(item.id)
                }
            }
            if (missingIds.length > 0) {
                const index = getRuntimeImageIndex()
                const batch = await index.ensureThumbnails(missingIds, THUMB_TIER_SM, 1).catch(() => null)
                if (seq !== testLoadSeqRef.current) return
                if (batch) {
                    for (const entry of batch.items) {
                        if (entry.thumbUrl) nextThumbs[entry.imageId] = entry.thumbUrl
                        else if (entry.thumbPath) nextThumbs[entry.imageId] = toNativeAssetUrl(entry.thumbPath)
                    }
                }
            }
            if (seq === testLoadSeqRef.current) {
                setTestThumbMap(nextThumbs)
            }
        } catch {
            if (seq === testLoadSeqRef.current) {
                setTestImages([])
            }
        }
    }, [])

    useEffect(() => {
        if (kind !== 'character') return
        void loadTestImagesFor(activeCharacter?.id ?? null)
    }, [kind, activeCharacter?.id, testRevision, loadTestImagesFor])

    const makeDatasetSnapshot = useCallback(
        (): WorkbenchDataset => toDataset({ state, scenes, presets, characters }),
        [state, scenes, presets, characters],
    )

    // ---- Usage lookup (`쓰는 곳` / `쓰는 씬`) ----
    const getUsedIn = useCallback((targetKind: LibraryItemKind, id: string): LibraryUsedInResult => {
        const raw = queryUsedIn(makeDatasetSnapshot(), targetKind, id)
        const charById = new Map(characters.map(c => [c.id, c.name]))
        return {
            scenes: raw.sceneIds.map(sid => ({ id: sid, name: sceneNameMap.get(sid) ?? sid })),
            characters: raw.characterIds.map(cid => ({ id: cid, name: charById.get(cid) ?? cid })),
        }
    }, [makeDatasetSnapshot, characters, sceneNameMap])

    const usedInPresetCounts = useCallback((presetId: string) => {
        const res = queryUsedIn(makeDatasetSnapshot(), 'preset', presetId)
        return { sceneCount: res.sceneIds.length, charCount: res.characterIds.length }
    }, [makeDatasetSnapshot])

    // ---- Folder operations (real disk + DB) ----
    const createFolder = useCallback(async (
        rawName: string,
        options?: { readonly selectAfterCreate?: boolean },
    ): Promise<boolean> => {
        const disk = buildDiskPort()
        const latestState = isMock ? (getMockWorkbenchSnapshot()?.state ?? state) : useWorkbenchDataStore.getState().state
        const res = await createRealLibraryFolderCommand({
            disk,
            state: latestState,
            kind,
            folderName: rawName,
        })
        if (!res.ok) {
            toast({ title: '폴더를 만들지 못했어요', description: res.reason, variant: 'destructive' })
            return false
        }
        const addedAncestors = expandLibraryFolderAncestors(res.folderName)
        const mergeLibFolders = (curFolders: readonly string[]) => {
            const next = [...curFolders]
            for (const anc of addedAncestors) {
                if (!next.some(f => f.toLowerCase() === anc.toLowerCase())) next.push(anc)
            }
            return next
        }
        if (isMock) {
            updateMockWorkbench(prev => ({
                ...prev,
                state: {
                    ...prev.state,
                    libFolders: { ...prev.state.libFolders, [kind]: mergeLibFolders(prev.state.libFolders[kind]) },
                    updatedAt: new Date().toISOString(),
                },
            }))
        } else {
            await updateAtomic(cur => ({
                state: {
                    ...cur.state,
                    libFolders: { ...cur.state.libFolders, [kind]: mergeLibFolders(cur.state.libFolders[kind]) },
                    updatedAt: new Date().toISOString(),
                },
            }))
        }
        if (options?.selectAfterCreate !== false) {
            setActiveFolder(res.folderName)
        }
        toast({ title: `'${res.folderName}' 폴더를 만들었어요` })
        return true
    }, [buildDiskPort, state, kind, isMock, updateAtomic])

    const recreateMissingFolder = useCallback(async (folderName: string): Promise<void> => {
        const disk = buildDiskPort()
        const res = await createRealLibraryFolderCommand({
            disk,
            state,
            kind,
            folderName,
            allowExisting: true,
        })
        if (!res.ok) {
            toast({ title: '폴더를 다시 만들지 못했어요', description: res.reason, variant: 'destructive' })
            return
        }
        setMissingFolders(prev => {
            const next = new Set(prev)
            next.delete(folderName)
            return next
        })
        toast({ title: `'${folderName}' 디스크 폴더를 복구했어요` })
    }, [buildDiskPort, state, kind])

    const renameFolder = useCallback(async (oldFolderName: string, newFolderName: string): Promise<boolean> => {
        const disk = buildDiskPort()
        const res = await renameRealLibraryFolderCommand({
            disk,
            state,
            kind,
            oldFolderName,
            newFolderName,
            presets,
            characters,
        })
        if (!res.ok) {
            toast({ title: '폴더 이름을 바꾸지 못했어요', description: res.reason, variant: 'destructive' })
            return false
        }
        try {
            if (isMock) {
                updateMockWorkbench(prev => ({
                    ...prev,
                    state: res.nextState,
                    presets: res.nextPresets,
                    characters: res.nextCharacters,
                }))
            } else {
                const prevPresets = useWorkbenchDataStore.getState().presets
                const prevState = useWorkbenchDataStore.getState().state
                await replaceAll({
                    state: res.nextState,
                    ...(kind === 'preset' ? { presets: res.nextPresets } : {}),
                })
                if (kind === 'character') {
                    try {
                        const existingById = new Map(useCharacterPromptStore.getState().presets.map(c => [c.id, c]))
                        useCharacterPromptStore.setState({
                            presets: res.nextCharacters.map(rec => workbenchToCharacterPreset(rec, existingById.get(rec.id))),
                        })
                    } catch (charErr) {
                        await replaceAll({ state: prevState, presets: prevPresets }).catch(() => undefined)
                        throw charErr
                    }
                }
            }
        } catch (commitErr) {
            await res.rollbackDisk()
            toast({
                title: '폴더 변경 저장에 실패했어요',
                description: commitErr instanceof Error ? commitErr.message : String(commitErr),
                variant: 'destructive',
            })
            return false
        }

        if (activeFolder !== 'ALL' && isLibraryFolderOrDescendant(activeFolder, oldFolderName)) {
            setActiveFolder(rewriteLibraryFolderPrefix(activeFolder, res.oldFolderName, res.newFolderName))
        }
        toast({ title: `'${res.newFolderName}'(으)로 이름을 바꿨어요` })
        return true
    }, [buildDiskPort, state, kind, presets, characters, isMock, replaceAll, activeFolder])

    const deleteFolder = useCallback(async (folderName: string): Promise<boolean> => {
        const disk = buildDiskPort()
        const res = await deleteRealLibraryFolderCommand({
            disk,
            state,
            kind,
            folderName,
            presets,
            characters,
        })
        if (!res.ok) {
            toast({ title: '폴더를 삭제하지 못했어요', description: res.reason, variant: 'destructive' })
            return false
        }

        if (isMock) {
            updateMockWorkbench(prev => ({
                ...prev,
                state: res.nextState,
                presets: res.nextPresets,
                characters: res.nextCharacters,
            }))
        } else {
            await replaceAll({
                state: res.nextState,
                ...(kind === 'preset' ? { presets: res.nextPresets } : {}),
            })
            if (kind === 'character') {
                const existingById = new Map(useCharacterPromptStore.getState().presets.map(c => [c.id, c]))
                useCharacterPromptStore.setState({
                    presets: res.nextCharacters.map(rec => workbenchToCharacterPreset(rec, existingById.get(rec.id))),
                })
            }
        }

        if (activeFolder === folderName || isLibraryFolderOrDescendant(activeFolder, folderName)) {
            setActiveFolder('ALL')
        }

        const movedCount = Object.keys(res.previousItemFolders).length
        const movedNote = movedCount > 0 ? `항목 ${movedCount}개는 '${DEFAULT_LIBRARY_FOLDER_NAME}'로 옮겼어요.` : ''
        const retainedNote = res.retainedNonEmptyDiskPaths.length > 0
            ? '디스크 폴더에 다른 파일이 남아 있어 파일은 지우지 않았어요.'
            : ''
        const descriptionText = [movedNote, retainedNote].filter(Boolean).join('\n')
        toast({
            title: `'${folderName}' 폴더를 삭제했어요`,
            description: descriptionText || undefined,
            onUndo: () => {
                // Surgical Undo: restore ONLY removed libFolders & previousItemFolders on CURRENT store state
                // so any concurrent edits or new items created after deletion are never overwritten!
                void (async () => {
                    const undoDisk = buildDiskPort()
                    const latestState = isMock
                        ? (getMockWorkbenchSnapshot()?.state ?? state)
                        : useWorkbenchDataStore.getState().state
                    for (const restoredFolder of res.removedFolders) {
                        await createRealLibraryFolderCommand({
                            disk: undoDisk,
                            state: latestState,
                            kind,
                            folderName: restoredFolder,
                            allowExisting: true,
                        }).catch(() => undefined)
                    }
                    const mergeRestoredFolders = (curFolders: readonly string[]) => {
                        const next = [...curFolders]
                        for (const folder of res.removedFolders) {
                            if (!next.some(f => f.toLowerCase() === folder.toLowerCase())) next.push(folder)
                        }
                        return next
                    }
                    const nowIso = new Date().toISOString()
                    if (isMock) {
                        updateMockWorkbench(prev => ({
                            ...prev,
                            state: {
                                ...prev.state,
                                libFolders: { ...prev.state.libFolders, [kind]: mergeRestoredFolders(prev.state.libFolders[kind]) },
                                updatedAt: nowIso,
                            },
                            presets: kind === 'preset'
                                ? prev.presets.map(p => (
                                    res.previousItemFolders[p.id] ? { ...p, folder: res.previousItemFolders[p.id], updatedAt: nowIso } : p
                                ))
                                : prev.presets,
                            characters: kind === 'character'
                                ? prev.characters.map(c => (
                                    res.previousItemFolders[c.id] ? { ...c, folder: res.previousItemFolders[c.id], updatedAt: nowIso } : c
                                ))
                                : prev.characters,
                        }))
                    } else {
                        await updateAtomic(cur => ({
                            state: {
                                ...cur.state,
                                libFolders: { ...cur.state.libFolders, [kind]: mergeRestoredFolders(cur.state.libFolders[kind]) },
                                updatedAt: nowIso,
                            },
                            ...(kind === 'preset'
                                ? {
                                    presets: cur.presets.map(p => (
                                        res.previousItemFolders[p.id] ? { ...p, folder: res.previousItemFolders[p.id], updatedAt: nowIso } : p
                                    )),
                                }
                                : {}),
                        }))
                        if (kind === 'character') {
                            useCharacterPromptStore.setState(prev => ({
                                presets: prev.presets.map(c => (
                                    res.previousItemFolders[c.id] ? { ...c, folder: res.previousItemFolders[c.id] } : c
                                )),
                            }))
                        }
                    }
                    toast({ title: `'${folderName}' 폴더를 되돌렸어요` })
                })().catch(err => {
                    toast({
                        title: '폴더 되돌리기에 실패했어요',
                        description: err instanceof Error ? err.message : String(err),
                        variant: 'destructive',
                    })
                })
            },
        })
        return true
    }, [buildDiskPort, state, kind, presets, characters, isMock, replaceAll, updateAtomic, activeFolder])

    // ---- Preset & Character CRUD ----
    const createNewItem = useCallback(async (): Promise<string> => {
        const nowIso = new Date().toISOString()
        const targetFolder = activeFolder !== 'ALL' ? activeFolder : DEFAULT_LIBRARY_FOLDER_NAME
        // Clear active search query so the newly created item is immediately visible and never snaps to another row.
        setSearchQuery('')

        if (kind === 'preset') {
            const id = createId('preset')
            const created: PromptPresetRecord = {
                id,
                folder: targetFolder,
                name: '새 프리셋',
                prompt: '',
                uc: '',
                createdAt: nowIso,
                updatedAt: nowIso,
            }
            if (isMock) {
                updateMockWorkbench(prev => ({ ...prev, presets: [created, ...prev.presets] }))
            } else {
                await updateAtomic(cur => ({ presets: [created, ...cur.presets] }))
            }
            setActiveItemId(id)
            return id
        }

        const id = createId('char')
        const created: WorkbenchCharacterRecord = {
            id,
            folder: targetFolder,
            name: '새 캐릭터',
            prompt: '',
            uc: '',
            flow: [],
            ucFlow: [],
            ucUnpacked: [],
            cover: '',
            precise: false,
            preciseStrength: 1,
            refImages: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        }
        if (isMock) {
            updateMockWorkbench(prev => ({ ...prev, characters: [created, ...prev.characters] }))
        } else {
            useCharacterPromptStore.setState(prev => ({
                presets: [workbenchToCharacterPreset(created), ...prev.presets],
            }))
        }
        setActiveItemId(id)
        return id
    }, [activeFolder, kind, isMock, updateAtomic])

    const patchPreset = useCallback((
        presetId: string,
        patch: Partial<Pick<PromptPresetRecord, 'folder' | 'name' | 'prompt' | 'uc'>>,
    ) => {
        if (isMock) {
            updateMockWorkbench(prev => {
                const result = updatePresetCommand({ dataset: toDataset(prev), presetId, patch })
                return result ? { ...prev, ...result } : prev
            })
            return
        }
        // updateAtomic changes memory before it returns, so the field being typed into never sees its old value again.
        let syncedCharacters: readonly WorkbenchCharacterRecord[] = []
        const saved = updateAtomic(cur => {
            const result = updatePresetCommand({
                dataset: toDataset({ ...cur, characters: readStoredCharacters() }),
                presetId,
                patch,
            })
            if (!result) return null
            if (patch.uc === undefined) return { presets: result.presets }
            syncedCharacters = result.characters
            return { presets: result.presets, scenes: result.scenes }
        })
        saved.then(() => {
            if (syncedCharacters.length > 0) storeCharacters(syncedCharacters)
        }).catch(reportSaveFailure)
    }, [isMock, updateAtomic])

    const commitCharacterRecord = useCallback((updated: WorkbenchCharacterRecord) => {
        const stamped: WorkbenchCharacterRecord = {
            ...updated,
            updatedAt: new Date().toISOString(),
        }
        if (isMock) {
            updateMockWorkbench(prev => ({
                ...prev,
                characters: prev.characters.map(c => (c.id === stamped.id ? stamped : c)),
            }))
            return
        }
        useCharacterPromptStore.setState(prev => ({
            presets: prev.presets.map(orig => (
                orig.id === stamped.id ? workbenchToCharacterPreset(stamped, orig) : orig
            )),
        }))
    }, [isMock])

    const patchCharacter = useCallback((
        characterId: string,
        patch: Partial<Pick<WorkbenchCharacterRecord, 'name' | 'folder' | 'cover' | 'precise' | 'preciseStrength' | 'refImages'>>,
    ) => {
        const applyPatch = (current: WorkbenchCharacterRecord): WorkbenchCharacterRecord => ({
            ...current,
            ...patch,
            folder: patch.folder !== undefined
                ? (normalizeLibraryFolderPath(patch.folder) ?? DEFAULT_LIBRARY_FOLDER_NAME)
                : current.folder,
            updatedAt: new Date().toISOString(),
        })
        if (isMock) {
            updateMockWorkbench(prev => ({
                ...prev,
                characters: prev.characters.map(c => (c.id === characterId ? applyPatch(c) : c)),
            }))
            return
        }
        useCharacterPromptStore.setState(prev => ({
            presets: prev.presets.map(orig => (
                orig.id === characterId
                    ? workbenchToCharacterPreset(applyPatch(characterPresetToWorkbench(orig)), orig)
                    : orig
            )),
        }))
    }, [isMock])

    // ---- Character PromptFlowEditor operations (Decision 21) ----
    const buildFlowCtx = useCallback((): FlowContext => ({
        base: '',
        uc: '',
        presetById: buildPresetLookup(presets),
    }), [presets])

    const setCharFlowSlot = useCallback((characterId: string, channel: FlowChannel, slot: number, text: string) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(setFlowSlotInOwner(char, channel, slot, text, buildFlowCtx()))
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const moveCharFlowItem = useCallback((characterId: string, channel: FlowChannel, from: number, to: number) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(moveFlowItemInOwner(char, channel, from, to, buildFlowCtx()).owner)
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const dropCharFlowItem = useCallback((characterId: string, channel: FlowChannel, index: number) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(dropFlowItemInOwner(char, channel, index, buildFlowCtx()).owner)
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const toggleCharFlowBreak = useCallback((characterId: string, channel: FlowChannel, atIndex: number) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(toggleFlowBreakInOwner(char, channel, atIndex, buildFlowCtx()).owner)
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const linkCharPreset = useCallback((characterId: string, presetId: string, afterIndex?: number) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(linkPresetInOwner(char, presetId, buildFlowCtx(), afterIndex).owner)
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const unlinkCharPreset = useCallback((characterId: string, presetId: string) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(unlinkPresetInOwner(char, presetId, buildFlowCtx()).owner)
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const unpackCharPreset = useCallback((characterId: string, channel: FlowChannel, presetId: string, text: string) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord(unpackPresetInOwner(char, presetId, channel, buildFlowCtx(), text).owner)
    }, [characters, buildFlowCtx, commitCharacterRecord])

    const forkCharPreset = useCallback((
        characterId: string,
        oldPresetId: string,
        next: { readonly folder: string; readonly name: string; readonly prompt: string; readonly uc: string },
    ) => {
        const fork = (dataset: WorkbenchDataset) => forkPresetCommand({
            dataset,
            ownerKind: 'character',
            ownerId: characterId,
            oldPresetId,
            newPreset: { id: createId('preset'), ...next },
        })
        const reportForked = (name: string) => {
            toast({ title: `'${name}' 프리셋으로 저장하고 이 캐릭터에 교체했어요` })
        }
        if (isMock) {
            let createdName: string | undefined
            updateMockWorkbench(prev => {
                const res = fork(toDataset(prev))
                if (!res) return prev
                createdName = res.created.name
                return { ...prev, presets: res.presets, characters: res.characters }
            })
            if (createdName !== undefined) reportForked(createdName)
            return
        }
        let swappedCharacters: readonly WorkbenchCharacterRecord[] = []
        const saved = updateAtomic<string>(cur => {
            const res = fork(toDataset({ ...cur, characters: readStoredCharacters() }))
            if (!res) return null
            swappedCharacters = res.characters
            return { presets: res.presets, result: res.created.name }
        })
        saved.then(name => {
            if (swappedCharacters.length > 0) storeCharacters(swappedCharacters)
            if (name !== undefined) reportForked(name)
        }).catch(reportSaveFailure)
    }, [isMock, updateAtomic])

    const overwriteCharPreset = useCallback((
        presetId: string,
        next: { readonly prompt: string; readonly uc: string },
    ) => {
        patchPreset(presetId, { prompt: next.prompt, uc: next.uc })
        toast({ title: '프리셋 원본을 덮어썼어요' })
    }, [patchPreset])

    // ---- Batch Move, Duplicate, Trash + Undo ----
    const moveItemsToFolder = useCallback(async (ids: readonly string[], rawTargetFolder: string): Promise<boolean> => {
        if (ids.length === 0) return false
        const targetFolder = normalizeLibraryFolderPath(rawTargetFolder)
        if (!targetFolder) {
            toast({
                title: '올바른 폴더 이름이 아니에요',
                description: '역슬래시, .., 예약된 이름은 쓸 수 없어요.',
                variant: 'destructive',
            })
            return false
        }
        // Ensure target folder exists in libFolders & disk without hijacking current activeFolder
        if (!folderNames.some(f => f.toLowerCase() === targetFolder.toLowerCase())) {
            const createdOk = await createFolder(targetFolder, { selectAfterCreate: false })
            if (!createdOk) return false
        }
        const idSet = new Set(ids)
        const nowIso = new Date().toISOString()

        if (kind === 'preset') {
            if (isMock) {
                updateMockWorkbench(prev => ({
                    ...prev,
                    presets: prev.presets.map(p => (idSet.has(p.id) ? { ...p, folder: targetFolder, updatedAt: nowIso } : p)),
                }))
            } else {
                await updateAtomic(cur => ({
                    presets: cur.presets.map(p => (idSet.has(p.id) ? { ...p, folder: targetFolder, updatedAt: nowIso } : p)),
                }))
            }
        } else {
            if (isMock) {
                updateMockWorkbench(prev => ({
                    ...prev,
                    characters: prev.characters.map(c => (idSet.has(c.id) ? { ...c, folder: targetFolder, updatedAt: nowIso } : c)),
                }))
            } else {
                useCharacterPromptStore.setState(prev => ({
                    presets: prev.presets.map(c => (idSet.has(c.id) ? { ...c, folder: targetFolder } : c)),
                }))
            }
        }
        setSelectedIds(new Set())
        toast({ title: `${ids.length}개 항목을 '${targetFolder}' 폴더로 옮겼어요` })
        return true
    }, [folderNames, createFolder, kind, isMock, updateAtomic])

    const duplicateItems = useCallback(async (ids: readonly string[]): Promise<void> => {
        if (ids.length === 0) return
        const idSet = new Set(ids)
        const nowIso = new Date().toISOString()

        if (kind === 'preset') {
            const clones = presets
                .filter(p => idSet.has(p.id))
                .map(p => ({
                    ...p,
                    id: createId('preset'),
                    name: `${displayItemName(p.name)} 복사본`,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }))
            if (clones.length === 0) return
            if (isMock) {
                updateMockWorkbench(prev => ({ ...prev, presets: [...clones, ...prev.presets] }))
            } else {
                await updateAtomic(cur => ({ presets: [...clones, ...cur.presets] }))
            }
            setActiveItemId(clones[0].id)
            setSelectedIds(new Set())
            toast({ title: `프리셋 ${clones.length}개를 복제했어요` })
            return
        }

        const clones = characters
            .filter(c => idSet.has(c.id))
            .map(c => ({
                ...c,
                id: createId('char'),
                name: `${displayItemName(c.name)} 복사본`,
                createdAt: nowIso,
                updatedAt: nowIso,
            }))
        if (clones.length === 0) return
        if (isMock) {
            updateMockWorkbench(prev => ({ ...prev, characters: [...clones, ...prev.characters] }))
        } else {
            useCharacterPromptStore.setState(prev => ({
                presets: [...clones.map(rec => workbenchToCharacterPreset(rec)), ...prev.presets],
            }))
        }
        setActiveItemId(clones[0].id)
        setSelectedIds(new Set())
        toast({ title: `캐릭터 ${clones.length}명을 복제했어요` })
    }, [kind, presets, characters, isMock, updateAtomic])

    const trashItems = useCallback(async (ids: readonly string[]): Promise<void> => {
        if (ids.length === 0) return

        if (isMock) {
            if (kind === 'preset') {
                const res = deletePresetsToTrashCommand({
                    dataset: makeDatasetSnapshot(),
                    presetIds: ids,
                })
                if (res.trashed.length === 0) return
                updateMockWorkbench(prev => ({
                    ...prev,
                    presets: res.presets,
                    scenes: res.scenes,
                    characters: res.characters,
                    trashedPresets: [...res.trashed, ...prev.trashedPresets],
                }))
                setSelectedIds(new Set())
                toast({
                    title: `프리셋 ${res.trashed.length}개를 휴지통으로 보냈어요`,
                    description: '연결된 씬·캐릭터 흐름에서 해제됐어요.',
                    onUndo: () => {
                        updateMockWorkbench(prev => {
                            const restored = restorePresetsFromTrashCommand({
                                dataset: {
                                    state: prev.state,
                                    scenes: prev.scenes,
                                    presets: prev.presets,
                                    characters: prev.characters,
                                    folders: prev.folders,
                                    sceneDocuments: [],
                                },
                                payloads: res.trashed,
                            })
                            const restoredIdSet = new Set(res.trashed.map(t => t.item.id))
                            return {
                                ...prev,
                                presets: restored.presets,
                                scenes: restored.scenes,
                                characters: restored.characters,
                                trashedPresets: prev.trashedPresets.filter(t => !restoredIdSet.has(t.item.id)),
                            }
                        })
                        toast({ title: `프리셋 ${res.trashed.length}개와 연결 자리를 되돌렸어요` })
                    },
                })
                return
            }

            const res = deleteCharactersToTrashCommand({
                dataset: makeDatasetSnapshot(),
                characterIds: ids,
            })
            if (res.trashed.length === 0) return
            updateMockWorkbench(prev => ({
                ...prev,
                characters: res.characters,
                scenes: res.scenes,
                trashedCharacters: [...res.trashed, ...prev.trashedCharacters],
            }))
            setSelectedIds(new Set())
            toast({
                title: `캐릭터 ${res.trashed.length}명을 휴지통으로 보냈어요`,
                description: '연결된 씬에서 해제됐어요.',
                onUndo: () => {
                    updateMockWorkbench(prev => {
                        const restored = restoreCharactersFromTrashCommand({
                            dataset: {
                                state: prev.state,
                                scenes: prev.scenes,
                                presets: prev.presets,
                                characters: prev.characters,
                                folders: prev.folders,
                                sceneDocuments: [],
                            },
                            payloads: res.trashed,
                        })
                        const restoredIdSet = new Set(res.trashed.map(t => t.item.id))
                        return {
                            ...prev,
                            characters: restored.characters,
                            scenes: restored.scenes,
                            trashedCharacters: prev.trashedCharacters.filter(t => !restoredIdSet.has(t.item.id)),
                        }
                    })
                    toast({ title: `캐릭터 ${res.trashed.length}명과 씬 연결을 되돌렸어요` })
                },
            })
            return
        }

        // Real mode: trash-first transactional commit + batch Undo restoring exact slot order!
        try {
            if (kind === 'preset') {
                const archived = await archiveWorkbenchPresetsToTrash(ids)
                if (archived.length === 0) return
                setSelectedIds(new Set())
                toast({
                    title: `프리셋 ${archived.length}개를 휴지통으로 보냈어요`,
                    description: '연결된 씬·캐릭터 흐름에서 해제됐어요.',
                    onUndo: () => {
                        void restoreWorkbenchTrashBatch(archived)
                            .then(() => {
                                toast({ title: `프리셋 ${archived.length}개와 연결 자리를 되돌렸어요` })
                            })
                            .catch(err => {
                                toast({
                                    title: '되돌리기에 실패했어요',
                                    description: err instanceof Error ? err.message : String(err),
                                    variant: 'destructive',
                                })
                            })
                    },
                })
            } else {
                const archived = await archiveWorkbenchCharactersToTrash(ids)
                if (archived.length === 0) return
                setSelectedIds(new Set())
                toast({
                    title: `캐릭터 ${archived.length}명을 휴지통으로 보냈어요`,
                    description: '연결된 씬에서 해제됐어요.',
                    onUndo: () => {
                        void restoreWorkbenchTrashBatch(archived)
                            .then(() => {
                                toast({ title: `캐릭터 ${archived.length}명과 씬 연결을 되돌렸어요` })
                            })
                            .catch(err => {
                                toast({
                                    title: '되돌리기에 실패했어요',
                                    description: err instanceof Error ? err.message : String(err),
                                    variant: 'destructive',
                                })
                            })
                    },
                })
            }
        } catch (error) {
            toast({
                title: '휴지통으로 보내지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [isMock, kind, makeDatasetSnapshot])

    // ---- JSON Export (Ctrl+E) & Import (Ctrl+I) ----
    const exportItemsToJson = useCallback((ids?: readonly string[]) => {
        const targetIds = ids && ids.length > 0 ? new Set(ids) : null
        const jsonText = kind === 'preset'
            ? serializePresetsToJson(targetIds ? presets.filter(p => targetIds.has(p.id)) : filteredPresets)
            : serializeCharactersToJson(targetIds ? characters.filter(c => targetIds.has(c.id)) : filteredCharacters)
        const count = targetIds
            ? targetIds.size
            : (kind === 'preset' ? filteredPresets.length : filteredCharacters.length)
        if (count === 0) {
            toast({ title: '내보낼 항목이 없어요' })
            return
        }
        const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `nai-blue-${kind === 'preset' ? 'presets' : 'characters'}-${new Date().toISOString().slice(0, 10)}.json`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        toast({ title: `${count}개 항목을 JSON 파일로 내보냈어요` })
    }, [kind, presets, characters, filteredPresets, filteredCharacters])

    const importItemsFromJsonText = useCallback(async (rawJson: string): Promise<boolean> => {
        const disk = buildDiskPort()
        if (kind === 'preset') {
            const parsed = parseImportedPresetsJson({
                rawJson,
                createId: () => createId('preset'),
            })
            if (!parsed.ok) {
                toast({ title: '가져오지 못했어요', description: parsed.reason, variant: 'destructive' })
                return false
            }
            const createdFolders = new Set<string>([DEFAULT_LIBRARY_FOLDER_NAME.toLowerCase()])
            const latestState = isMock ? (getMockWorkbenchSnapshot()?.state ?? state) : useWorkbenchDataStore.getState().state
            const addedFolders: string[] = []
            for (const folder of parsed.folders) {
                const folderRes = await createRealLibraryFolderCommand({
                    disk,
                    state: latestState,
                    kind: 'preset',
                    folderName: folder,
                    allowExisting: true,
                })
                if (folderRes.ok) {
                    for (const anc of expandLibraryFolderAncestors(folderRes.folderName)) {
                        createdFolders.add(anc.toLowerCase())
                        if (!addedFolders.some(f => f.toLowerCase() === anc.toLowerCase())) addedFolders.push(anc)
                    }
                }
            }
            const safeItems = parsed.items.map(item => (
                createdFolders.has(item.folder.toLowerCase()) ? item : { ...item, folder: DEFAULT_LIBRARY_FOLDER_NAME }
            ))
            const mergeFolders = (cur: readonly string[]) => {
                const next = [...cur]
                for (const f of addedFolders) {
                    if (!next.some(existing => existing.toLowerCase() === f.toLowerCase())) next.push(f)
                }
                return next
            }
            if (isMock) {
                updateMockWorkbench(prev => ({
                    ...prev,
                    state: {
                        ...prev.state,
                        libFolders: { ...prev.state.libFolders, preset: mergeFolders(prev.state.libFolders.preset) },
                    },
                    presets: [...safeItems, ...prev.presets],
                }))
            } else {
                await updateAtomic(cur => ({
                    state: {
                        ...cur.state,
                        libFolders: { ...cur.state.libFolders, preset: mergeFolders(cur.state.libFolders.preset) },
                    },
                    presets: [...safeItems, ...cur.presets],
                }))
            }
            setSearchQuery('')
            setActiveItemId(safeItems[0].id)
            toast({
                title: `프리셋 ${safeItems.length}개를 가져왔어요`,
                ...(parsed.skippedCount > 0 ? { description: `형식이 맞지 않는 ${parsed.skippedCount}개는 건너뛰었어요.` } : {}),
            })
            return true
        }

        const parsed = parseImportedCharactersJson({
            rawJson,
            createId: () => createId('char'),
        })
        if (!parsed.ok) {
            toast({ title: '가져오지 못했어요', description: parsed.reason, variant: 'destructive' })
            return false
        }
        const createdCharFolders = new Set<string>([DEFAULT_LIBRARY_FOLDER_NAME.toLowerCase()])
        const latestCharState = isMock ? (getMockWorkbenchSnapshot()?.state ?? state) : useWorkbenchDataStore.getState().state
        const addedCharFolders: string[] = []
        for (const folder of parsed.folders) {
            const folderRes = await createRealLibraryFolderCommand({
                disk,
                state: latestCharState,
                kind: 'character',
                folderName: folder,
                allowExisting: true,
            })
            if (folderRes.ok) {
                for (const anc of expandLibraryFolderAncestors(folderRes.folderName)) {
                    createdCharFolders.add(anc.toLowerCase())
                    if (!addedCharFolders.some(f => f.toLowerCase() === anc.toLowerCase())) addedCharFolders.push(anc)
                }
            }
        }
        const safeCharItems = parsed.items.map(item => (
            createdCharFolders.has(item.folder.toLowerCase()) ? item : { ...item, folder: DEFAULT_LIBRARY_FOLDER_NAME }
        ))
        const mergeCharFolders = (cur: readonly string[]) => {
            const next = [...cur]
            for (const f of addedCharFolders) {
                if (!next.some(existing => existing.toLowerCase() === f.toLowerCase())) next.push(f)
            }
            return next
        }
        if (isMock) {
            updateMockWorkbench(prev => ({
                ...prev,
                state: {
                    ...prev.state,
                    libFolders: { ...prev.state.libFolders, character: mergeCharFolders(prev.state.libFolders.character) },
                },
                characters: [...safeCharItems, ...prev.characters],
            }))
        } else {
            await updateAtomic(cur => ({
                state: {
                    ...cur.state,
                    libFolders: { ...cur.state.libFolders, character: mergeCharFolders(cur.state.libFolders.character) },
                },
            }))
            useCharacterPromptStore.setState(prev => ({
                presets: [...safeCharItems.map(rec => workbenchToCharacterPreset(rec)), ...prev.presets],
            }))
        }
        setSearchQuery('')
        setActiveItemId(safeCharItems[0].id)
        toast({
            title: `캐릭터 ${safeCharItems.length}명을 가져왔어요`,
            ...(parsed.skippedCount > 0 ? { description: `형식이 맞지 않는 ${parsed.skippedCount}명은 건너뛰었어요.` } : {}),
        })
        return true
    }, [buildDiskPort, kind, state, isMock, updateAtomic])

    // ---- Character Precise Reference operations (up to 10 images) ----
    const attachCharacterRefFiles = useCallback(async (characterId: string, files: readonly File[]) => {
        const initialChar = characters.find(c => c.id === characterId)
        if (!initialChar || files.length === 0) return

        const initialRemaining = MAX_CHARACTER_PRECISE_REFS - initialChar.refImages.length
        if (initialRemaining <= 0) {
            toast({
                title: `레퍼런스 이미지는 최대 ${MAX_CHARACTER_PRECISE_REFS}장까지 붙일 수 있어요`,
                variant: 'destructive',
            })
            return
        }

        const toAdd = files.slice(0, initialRemaining)
        const ingested: WorkbenchRefImageItem[] = []
        for (const file of toAdd) {
            try {
                const item = await ingestReferenceFile(file, {
                    kind: 'precise',
                    persistent: !isMock,
                    modelId: state.shared.settings.model,
                    defaultStrength: initialChar.preciseStrength,
                })
                ingested.push(item)
            } catch (error) {
                toast({
                    title: `'${file.name}' 이미지를 불러오지 못했어요`,
                    description: error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                })
            }
        }
        if (ingested.length === 0) return

        // Re-read LATEST character record from store after await so concurrent name/prompt/ref edits are NEVER clobbered!
        const nowIso = new Date().toISOString()
        if (isMock) {
            updateMockWorkbench(prev => ({
                ...prev,
                characters: prev.characters.map(c => {
                    if (c.id !== characterId) return c
                    const merged = [...c.refImages, ...ingested].slice(0, MAX_CHARACTER_PRECISE_REFS)
                    return { ...c, precise: true, refImages: merged, updatedAt: nowIso }
                }),
            }))
        } else {
            useCharacterPromptStore.setState(prev => ({
                presets: prev.presets.map(orig => {
                    if (orig.id !== characterId) return orig
                    const latest = characterPresetToWorkbench(orig)
                    const merged = [...latest.refImages, ...ingested].slice(0, MAX_CHARACTER_PRECISE_REFS)
                    return workbenchToCharacterPreset({ ...latest, precise: true, refImages: merged, updatedAt: nowIso }, orig)
                }),
            }))
        }
        if (files.length > initialRemaining) {
            toast({ title: `최대 ${MAX_CHARACTER_PRECISE_REFS}장까지라 ${ingested.length}장만 추가했어요` })
        }
    }, [characters, isMock, state.shared.settings.model])

    const updateCharacterRefItem = useCallback((
        characterId: string,
        itemId: string,
        patch: Partial<WorkbenchRefImageItem>,
    ) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord({
            ...char,
            refImages: char.refImages.map(item => (item.id === itemId ? { ...item, ...patch } : item)),
        })
    }, [characters, commitCharacterRecord])

    const removeCharacterRefItem = useCallback((characterId: string, itemId: string) => {
        const char = characters.find(c => c.id === characterId)
        if (!char) return
        commitCharacterRecord({
            ...char,
            refImages: char.refImages.filter(item => item.id !== itemId),
        })
    }, [characters, commitCharacterRecord])

    // ---- Character Test Generation (`4 시험 생성`) ----
    const estimateTestCostFor = useCallback((char: WorkbenchCharacterRecord) => (
        estimateCharacterTestCost({
            state,
            character: char,
            activeCredentialsAreOpus: isMock ? true : isOpus,
            v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
        })
    ), [state, isMock, isOpus, v5OpusAvailable])

    const requestCharacterTestGenerate = useCallback(async (char: WorkbenchCharacterRecord) => {
        if (testLive.runningCharacterId) {
            toast({ title: '이미 시험 생성이 진행 중이에요' })
            return
        }
        try {
            const plan = await buildCharacterTestPlan({
                state,
                character: char,
                presets,
                activeCredentialsAreOpus: isMock ? true : isOpus,
                v5OpusAllowanceAvailable: isMock ? true : v5OpusAvailable,
                persistentAssets: !isMock,
                imageFormat: settingsImageFormat === 'webp' ? 'webp' : 'png',
            })

            const runNow = async (approvedAnlas: number) => {
                try {
                    const saved = await runCharacterTestGeneration({
                        mode: isMock ? 'mock' : 'real',
                        token: activeToken,
                        plan,
                        approvedTotalAnlas: approvedAnlas,
                        streaming: settingsStreaming,
                        disk: buildDiskPort(),
                    })
                    toast({ title: `'${char.name}' 시험 생성을 마쳤어요` })
                    if (!isMock) {
                        void refreshAllAnlas().catch(() => undefined)
                    }
                    if (activeCharIdRef.current === char.id) {
                        void loadTestImagesFor(char.id)
                    }
                    return saved
                } catch (err) {
                    toast({
                        title: '시험 생성에 실패했어요',
                        description: err instanceof Error ? err.message : String(err),
                        variant: 'destructive',
                    })
                    return null
                }
            }

            if (!isMock && plan.cost.totalAnlas > 0) {
                const lines: Array<{ readonly label: string; readonly value: string }> = [
                    { label: '모델', value: plan.normalizedSettings.entry.name },
                    { label: '해상도 · 스텝', value: `${plan.cost.effectiveWidth}×${plan.cost.effectiveHeight} · ${plan.normalizedSettings.steps} steps` },
                ]
                if (plan.cost.preciseRefCount > 0) {
                    lines.push({
                        label: `Precise Reference (${plan.cost.preciseRefCount}장)`,
                        value: `${plan.cost.preciseRefAnlas} Anlas`,
                    })
                }
                if (plan.cost.baseAnlas > 0) {
                    lines.push({ label: '기본 생성', value: `${plan.cost.baseAnlas} Anlas` })
                }
                setPendingConsent({
                    title: `'${char.name}' 시험 생성 (${plan.cost.totalAnlas} Anlas)`,
                    description: '글로벌 베이스와 이 캐릭터 설정만으로 1장을 시험 생성해요. 진행해도 될까요?',
                    totalAnlas: plan.cost.totalAnlas,
                    lines,
                    confirmLabel: `${plan.cost.totalAnlas} Anlas로 시험 생성`,
                    onConfirm: async () => {
                        await runNow(plan.cost.totalAnlas)
                    },
                })
                return
            }

            await runNow(plan.cost.totalAnlas)
        } catch (error) {
            toast({
                title: '시험 생성을 준비하지 못했어요',
                description: error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            })
        }
    }, [
        testLive.runningCharacterId,
        state,
        presets,
        isMock,
        isOpus,
        v5OpusAvailable,
        settingsImageFormat,
        activeToken,
        settingsStreaming,
        buildDiskPort,
        refreshAllAnlas,
        loadTestImagesFor,
    ])

    const confirmPendingConsent = useCallback(async () => {
        if (!pendingConsent || consentConfirmingRef.current) return
        consentConfirmingRef.current = true
        const current = pendingConsent
        setPendingConsent(null)
        try {
            await current.onConfirm()
        } finally {
            consentConfirmingRef.current = false
        }
    }, [pendingConsent])

    const cancelPendingConsent = useCallback(() => {
        setPendingConsent(null)
    }, [])

    const toggleCharacterCoverFromTest = useCallback((char: WorkbenchCharacterRecord, imageUrl: string) => {
        const nextCover = char.cover === imageUrl ? '' : imageUrl
        patchCharacter(char.id, { cover: nextCover })
    }, [patchCharacter])

    return {
        kind,
        isMock,
        state,
        presets,
        characters,
        filteredPresets,
        filteredCharacters,
        folderNames,
        folderStatuses,
        activeFolder,
        setActiveFolder,
        activeItemId,
        setActiveItemId,
        activePreset,
        activeCharacter,
        viewMode,
        setViewMode,
        searchQuery,
        setSearchQuery,
        page,
        setPage,
        selectedIds,
        setSelectedIds,
        testLive,
        testImages,
        testThumbMap,
        loadTestImagesFor,
        pendingConsent,
        confirmPendingConsent,
        cancelPendingConsent,
        getUsedIn,
        usedInPresetCounts,
        createFolder,
        recreateMissingFolder,
        renameFolder,
        deleteFolder,
        createNewItem,
        patchPreset,
        patchCharacter,
        setCharFlowSlot,
        moveCharFlowItem,
        dropCharFlowItem,
        toggleCharFlowBreak,
        linkCharPreset,
        unlinkCharPreset,
        unpackCharPreset,
        forkCharPreset,
        overwriteCharPreset,
        moveItemsToFolder,
        duplicateItems,
        trashItems,
        exportItemsToJson,
        importItemsFromJsonText,
        attachCharacterRefFiles,
        updateCharacterRefItem,
        removeCharacterRefItem,
        estimateTestCostFor,
        requestCharacterTestGenerate,
        toggleCharacterCoverFromTest,
    }
}
