import { create } from 'zustand'
import type { DataSectionId, SettingsSectionId } from '@/domain/workbench/section-routes'

const SPLIT_STORAGE_KEY = 'nai-blue-workbench-splits-v1'
const FOLDERS_COLLAPSED_STORAGE_KEY = 'nai-blue-folders-collapsed-v1'
const DOCK_MODE_STORAGE_KEY = 'nai-blue-dock-mode-v1'

export type GenerationDockMode = 'single' | 'multi'
export type ImagesCenterStageTab = 'wiki' | 'gallery' | 'matrix'
export type DockDrilldownTarget =
    | { readonly kind: 'scene'; readonly sceneId: string }
    | { readonly kind: 'character'; readonly characterId: string }

function readFoldersCollapsed(): boolean {
    if (typeof window === 'undefined') return false
    try {
        return window.localStorage.getItem(FOLDERS_COLLAPSED_STORAGE_KEY) === '1'
    } catch {
        return false
    }
}

function writeFoldersCollapsed(collapsed: boolean): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(FOLDERS_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
        // Ignore storage restrictions.
    }
}

function readDockMode(): GenerationDockMode {
    if (typeof window === 'undefined') return 'single'
    try {
        return window.localStorage.getItem(DOCK_MODE_STORAGE_KEY) === 'multi' ? 'multi' : 'single'
    } catch {
        return 'single'
    }
}

function writeDockMode(mode: GenerationDockMode): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(DOCK_MODE_STORAGE_KEY, mode)
    } catch {
        // Ignore storage restrictions.
    }
}

export interface SavedSplits {
    sideWidth: number | null
    dockWidth: number | null
    foldersRailWidth: number | null
}

export function readSavedSplits(): SavedSplits {
    const empty: SavedSplits = {
        sideWidth: null,
        dockWidth: null,
        foldersRailWidth: null,
    }
    if (typeof window === 'undefined') return empty
    try {
        const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY)
        if (!raw) return empty
        const parsed = JSON.parse(raw) as Partial<SavedSplits> & { treeWidth?: unknown }
        const valid = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v : null)
        // One-time read migration: old treeWidth belonged to the Images folder rail, not other tabs' PageLeft.
        const foldersRailWidth = valid(parsed.foldersRailWidth) ?? valid(parsed.treeWidth)
        return {
            sideWidth: valid(parsed.sideWidth),
            dockWidth: valid(parsed.dockWidth),
            foldersRailWidth,
        }
    } catch {
        return empty
    }
}

function writeSavedSplits(splits: SavedSplits): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(SPLIT_STORAGE_KEY, JSON.stringify(splits))
    } catch {
        // Ignore storage restrictions.
    }
}

export function applySplitsToRoot(splits: SavedSplits): void {
    if (typeof document === 'undefined') return
    const style = document.documentElement.style
    const apply = (cssVar: string, val: number | null) => {
        if (val) style.setProperty(cssVar, `${val}px`)
        else style.removeProperty(cssVar)
    }
    style.removeProperty('--tree-set')
    style.removeProperty('--board-set')
    apply('--side-set', splits.sideWidth)
    apply('--dock-set', splits.dockWidth)
    apply('--folders-rail-set', splits.foldersRailWidth)
}

export interface ProductionUiDraftState {
    pickedSceneIds: readonly string[]
    cursorSceneId: string | null
    sceneQuery: string
    sceneFilterMode: 'all' | 'picked'
    rulesOpen: boolean
    collapsedSceneFolders: readonly string[]
    collapsedCharFolders: readonly string[]
}

export interface WorkbenchShellState extends SavedSplits {
    /** What the left generation dock makes: one image or Scene at a time, or many Scenes at once. */
    dockMode: GenerationDockMode
    /** Scene or character being edited inside the dock while in 'multi' mode; null shows the Scene list. */
    dockDrilldown: DockDrilldownTarget | null
    /** Active center stage view on `/` ('wiki' | 'gallery' | 'matrix'). Never persisted; every launch opens 'wiki'. */
    centerStageTab: ImagesCenterStageTab
    /** Incremented to request focusing the Launch Center Wiki search input (e.g. via F1). */
    wikiFocusNonce: number
    /** On narrow mobile viewports (<= 900px), controls whether the dock view covers the screen. */
    mobileDockOpen: boolean
    /** Hoisted multi-generation selection & filter state so switching single <-> multi never loses progress. */
    productionUi: ProductionUiDraftState

    /** What 'single' mode edits: the active Scene, or one image without a Scene. */
    sheetKind: 'scene' | 'single'
    historyOpen: boolean
    /** Pending cross-page request to open History in a specific scope/shot (consumed by ImagesPage). */
    pendingHistoryRequest: { readonly scope: 'scene' | 'queue'; readonly shotId: string | null } | null
    /** Ref-counted mounted PageSide / PageLeft slots so AppShell aligns bottom chrome across all tabs. */
    sidePaneCount: number
    leftPaneCount: number
    /** User-toggled collapse state of the desktop right folder rail on `/`. */
    foldersCollapsed: boolean
    setFoldersCollapsed: (collapsed: boolean) => void
    /** Last visited sections on Settings & Data tabs when navigated without explicit `?section=`. */
    lastSettingsSection: SettingsSectionId
    lastDataSection: DataSectionId
    setLastSettingsSection: (section: SettingsSectionId) => void
    setLastDataSection: (section: DataSectionId) => void

    setDockMode: (mode: GenerationDockMode, options?: { readonly openMobile?: boolean; readonly keepCenterTab?: boolean }) => void
    openDock: (mode: GenerationDockMode, options?: { readonly openMobile?: boolean; readonly keepCenterTab?: boolean }) => void
    setCenterStageTab: (tab: ImagesCenterStageTab) => void
    openWiki: () => void
    setMobileDockOpen: (open: boolean) => void
    openDockDrilldown: (target: DockDrilldownTarget) => void
    exitDockDrilldown: () => void
    patchProductionUi: (
        patch: Partial<ProductionUiDraftState> | ((prev: ProductionUiDraftState) => Partial<ProductionUiDraftState>),
    ) => void

    /** Switches the dock to 'single' mode editing `kind`; on narrow screens the dock comes to the front. */
    openSheet: (kind: 'scene' | 'single') => void
    /** Keeps the dock on the Scene picked in the gallery without bringing the dock forward. */
    followScene: (sceneId: string) => void
    openHistory: () => void
    closeHistory: () => void
    requestOpenHistory: (scope: 'scene' | 'queue', shotId?: string | null) => void
    consumePendingHistoryRequest: () => { readonly scope: 'scene' | 'queue'; readonly shotId: string | null } | null
    mountSidePane: () => () => void
    mountLeftPane: () => () => void
    setSplitSize: (
        name: 'sideWidth' | 'dockWidth' | 'foldersRailWidth',
        value: number | null,
    ) => void
}

const initialSplits = readSavedSplits()
applySplitsToRoot(initialSplits)
const initialDockMode = readDockMode()

const INITIAL_PRODUCTION_UI: ProductionUiDraftState = {
    pickedSceneIds: [],
    cursorSceneId: null,
    sceneQuery: '',
    sceneFilterMode: 'all',
    rulesOpen: false,
    collapsedSceneFolders: [],
    collapsedCharFolders: [],
}

export const useWorkbenchShellStore = create<WorkbenchShellState>()((set, get) => ({
    ...initialSplits,
    dockMode: initialDockMode,
    dockDrilldown: null,
    // SSOT-3: every fresh app launch opens the Launch Center Wiki in the center stage regardless of stored data or dockMode.
    centerStageTab: 'wiki',
    wikiFocusNonce: 0,
    mobileDockOpen: false,
    productionUi: INITIAL_PRODUCTION_UI,

    sheetKind: 'single',
    historyOpen: false,
    pendingHistoryRequest: null,
    sidePaneCount: 0,
    leftPaneCount: 0,
    foldersCollapsed: readFoldersCollapsed(),
    lastSettingsSection: 'general',
    lastDataSection: 'info',

    setFoldersCollapsed: (collapsed) => {
        set({ foldersCollapsed: collapsed })
        writeFoldersCollapsed(collapsed)
    },
    setLastSettingsSection: (section) => set({ lastSettingsSection: section }),
    setLastDataSection: (section) => set({ lastDataSection: section }),

    setDockMode: (mode, options) => {
        writeDockMode(mode)
        set(state => ({
            dockMode: mode,
            dockDrilldown: null,
            centerStageTab: options?.keepCenterTab ? state.centerStageTab : (mode === 'multi' ? 'matrix' : 'gallery'),
            ...(options?.openMobile !== undefined ? { mobileDockOpen: options.openMobile } : {}),
        }))
    },
    openDock: (mode, options) => {
        get().setDockMode(mode, { openMobile: options?.openMobile ?? true, keepCenterTab: options?.keepCenterTab })
    },
    setCenterStageTab: (tab) => set({ centerStageTab: tab }),
    openWiki: () => set(state => ({
        centerStageTab: 'wiki',
        historyOpen: false,
        mobileDockOpen: false,
        wikiFocusNonce: state.wikiFocusNonce + 1,
    })),
    setMobileDockOpen: (open) => set({ mobileDockOpen: open }),
    openDockDrilldown: (target) => {
        writeDockMode('multi')
        set({ dockMode: 'multi', dockDrilldown: target, mobileDockOpen: true })
    },
    exitDockDrilldown: () => set({ dockDrilldown: null }),
    patchProductionUi: (patch) => set(state => {
        const resolved = typeof patch === 'function' ? patch(state.productionUi) : patch
        return { productionUi: { ...state.productionUi, ...resolved } }
    }),

    openSheet: (kind) => {
        get().setDockMode('single', { openMobile: true })
        set({ sheetKind: kind })
    },
    followScene: (sceneId) => {
        const { dockMode, dockDrilldown } = get()
        if (dockDrilldown?.kind === 'scene') set({ dockDrilldown: { kind: 'scene', sceneId } })
        else if (dockMode === 'single') set({ sheetKind: 'scene' })
    },

    openHistory: () => set({ historyOpen: true }),
    closeHistory: () => set({ historyOpen: false }),
    requestOpenHistory: (scope, shotId = null) => set({
        pendingHistoryRequest: { scope, shotId },
        historyOpen: true,
    }),
    consumePendingHistoryRequest: () => {
        const req = get().pendingHistoryRequest
        if (req) set({ pendingHistoryRequest: null })
        return req
    },

    mountSidePane: () => {
        set(state => ({ sidePaneCount: state.sidePaneCount + 1 }))
        return () => set(state => ({ sidePaneCount: Math.max(0, state.sidePaneCount - 1) }))
    },

    mountLeftPane: () => {
        set(state => ({ leftPaneCount: state.leftPaneCount + 1 }))
        return () => set(state => ({ leftPaneCount: Math.max(0, state.leftPaneCount - 1) }))
    },

    setSplitSize: (name, value) => {
        const next: SavedSplits = {
            sideWidth: name === 'sideWidth' ? value : get().sideWidth,
            dockWidth: name === 'dockWidth' ? value : get().dockWidth,
            foldersRailWidth: name === 'foldersRailWidth' ? value : get().foldersRailWidth,
        }
        set(next)
        writeSavedSplits(next)
        applySplitsToRoot(next)
    },
}))
