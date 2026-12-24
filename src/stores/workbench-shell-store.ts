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

interface SavedSplits {
    treeWidth: number | null
    sheetWidth: number | null
    sideWidth: number | null
    boardHeight: number | null
    dockWidth: number | null
    foldersRailWidth: number | null
}

function readSavedSplits(): SavedSplits {
    const empty: SavedSplits = {
        treeWidth: null,
        sheetWidth: null,
        sideWidth: null,
        boardHeight: null,
        dockWidth: null,
        foldersRailWidth: null,
    }
    if (typeof window === 'undefined') return empty
    try {
        const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY)
        if (!raw) return empty
        const parsed = JSON.parse(raw) as Partial<SavedSplits>
        const valid = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v : null)
        return {
            treeWidth: valid(parsed.treeWidth),
            sheetWidth: valid(parsed.sheetWidth),
            sideWidth: valid(parsed.sideWidth),
            boardHeight: valid(parsed.boardHeight),
            dockWidth: valid(parsed.dockWidth),
            foldersRailWidth: valid(parsed.foldersRailWidth),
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

function applySplitsToRoot(splits: SavedSplits): void {
    if (typeof document === 'undefined') return
    const style = document.documentElement.style
    const apply = (cssVar: string, val: number | null) => {
        if (val) style.setProperty(cssVar, `${val}px`)
        else style.removeProperty(cssVar)
    }
    apply('--tree-set', splits.treeWidth)
    apply('--sheet-set', splits.sheetWidth)
    apply('--side-set', splits.sideWidth)
    apply('--board-set', splits.boardHeight)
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
    /** Phase 2 Persistent Left Dock primary mode ('single' | 'multi'). */
    dockMode: GenerationDockMode
    /** Inline drilldown target inside the left dock while in 'multi' mode (replaces old .nb-sheet-from overlay). */
    dockDrilldown: DockDrilldownTarget | null
    /** Active center stage view on `/` ('gallery' | 'matrix' | 'wiki'). */
    centerStageTab: ImagesCenterStageTab
    /** On narrow mobile viewports (<= 900px), controls whether the dock view covers the screen. */
    mobileDockOpen: boolean
    /** Hoisted multi-generation selection & filter state so switching single <-> multi never loses progress. */
    productionUi: ProductionUiDraftState

    /** Legacy-compatible flags kept in sync with dockMode/dockDrilldown for existing hooks and callers. */
    sheetOpen: boolean
    sheetKind: 'scene' | 'character' | 'single'
    activeCharacterId: string | null
    sheetFromProduction: boolean
    productionOpen: boolean
    historyOpen: boolean
    /** Pending cross-page request to open History in a specific scope/shot (consumed by ImagesPage). */
    pendingHistoryRequest: { readonly scope: 'scene' | 'queue'; readonly shotId: string | null } | null
    /** Ref-counted mounted PageSide / PageLeft slots so AppShell aligns bottom chrome across all tabs. */
    sidePaneCount: number
    leftPaneCount: number
    /** User-toggled collapse state of the desktop right folder rail on `/`. */
    foldersCollapsed: boolean
    setFoldersCollapsed: (collapsed: boolean) => void
    toggleFoldersCollapsed: () => void
    /** Last visited sections on Settings & Data tabs when navigated without explicit `?section=`. */
    lastSettingsSection: SettingsSectionId
    lastDataSection: DataSectionId
    setLastSettingsSection: (section: SettingsSectionId) => void
    setLastDataSection: (section: DataSectionId) => void

    setDockMode: (mode: GenerationDockMode, options?: { readonly openMobile?: boolean }) => void
    openDock: (mode: GenerationDockMode, options?: { readonly openMobile?: boolean }) => void
    setCenterStageTab: (tab: ImagesCenterStageTab) => void
    setMobileDockOpen: (open: boolean) => void
    openDockDrilldown: (target: DockDrilldownTarget) => void
    exitDockDrilldown: () => void
    patchProductionUi: (
        patch: Partial<ProductionUiDraftState> | ((prev: ProductionUiDraftState) => Partial<ProductionUiDraftState>),
    ) => void

    openSheet: (kind?: 'scene' | 'character' | 'single', fromProduction?: boolean) => void
    openCharacterSheet: (characterId: string, fromProduction?: boolean) => void
    closeSheet: () => void
    toggleSheet: () => void
    openProduction: () => void
    closeProduction: () => void
    toggleProduction: () => void
    openHistory: () => void
    closeHistory: () => void
    toggleHistory: () => void
    requestOpenHistory: (scope: 'scene' | 'queue', shotId?: string | null) => void
    consumePendingHistoryRequest: () => { readonly scope: 'scene' | 'queue'; readonly shotId: string | null } | null
    mountSidePane: () => () => void
    mountLeftPane: () => () => void
    setSplitSize: (
        name: 'treeWidth' | 'sheetWidth' | 'sideWidth' | 'boardHeight' | 'dockWidth' | 'foldersRailWidth',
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
    centerStageTab: initialDockMode === 'multi' ? 'matrix' : 'gallery',
    mobileDockOpen: false,
    productionUi: INITIAL_PRODUCTION_UI,

    sheetOpen: true,
    sheetKind: 'single',
    activeCharacterId: null,
    sheetFromProduction: false,
    productionOpen: initialDockMode === 'multi',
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
    toggleFoldersCollapsed: () => {
        const next = !get().foldersCollapsed
        set({ foldersCollapsed: next })
        writeFoldersCollapsed(next)
    },
    setLastSettingsSection: (section) => set({ lastSettingsSection: section }),
    setLastDataSection: (section) => set({ lastDataSection: section }),

    setDockMode: (mode, options) => {
        writeDockMode(mode)
        set(state => ({
            dockMode: mode,
            dockDrilldown: null,
            productionOpen: mode === 'multi',
            centerStageTab: mode === 'multi' ? 'matrix' : 'gallery',
            sheetOpen: true,
            sheetFromProduction: false,
            ...(mode === 'single' && state.sheetKind === 'character' ? { sheetKind: 'single' as const } : {}),
            ...(options?.openMobile !== undefined ? { mobileDockOpen: options.openMobile } : {}),
        }))
    },
    openDock: (mode, options) => {
        get().setDockMode(mode, { openMobile: options?.openMobile ?? true })
    },
    setCenterStageTab: (tab) => set({ centerStageTab: tab }),
    setMobileDockOpen: (open) => set({ mobileDockOpen: open }),
    openDockDrilldown: (target) => set({
        dockMode: 'multi',
        productionOpen: true,
        dockDrilldown: target,
        sheetOpen: true,
        sheetKind: target.kind,
        activeCharacterId: target.kind === 'character' ? target.characterId : get().activeCharacterId,
        sheetFromProduction: true,
        mobileDockOpen: true,
    }),
    exitDockDrilldown: () => set({
        dockDrilldown: null,
        sheetFromProduction: false,
        sheetKind: 'scene',
    }),
    patchProductionUi: (patch) => set(state => {
        const resolved = typeof patch === 'function' ? patch(state.productionUi) : patch
        return { productionUi: { ...state.productionUi, ...resolved } }
    }),

    openSheet: (kind = 'scene', fromProduction = false) => {
        if (fromProduction && kind === 'scene') {
            set({
                dockMode: 'multi',
                productionOpen: true,
                sheetOpen: true,
                sheetKind: 'scene',
                sheetFromProduction: true,
                mobileDockOpen: true,
            })
            return
        }
        writeDockMode('single')
        set({
            dockMode: 'single',
            dockDrilldown: null,
            productionOpen: false,
            centerStageTab: 'gallery',
            sheetOpen: true,
            sheetKind: kind,
            sheetFromProduction: false,
            mobileDockOpen: true,
        })
    },
    openCharacterSheet: (characterId, fromProduction = false) => set(state => ({
        dockMode: fromProduction ? 'multi' : state.dockMode,
        productionOpen: fromProduction ? true : state.productionOpen,
        dockDrilldown: fromProduction ? { kind: 'character', characterId } : state.dockDrilldown,
        sheetOpen: true,
        sheetKind: 'character',
        activeCharacterId: characterId,
        sheetFromProduction: fromProduction,
        mobileDockOpen: true,
    })),
    closeSheet: () => set(state => (
        state.dockDrilldown
            ? { dockDrilldown: null, sheetFromProduction: false, sheetKind: 'scene' }
            : { mobileDockOpen: false, sheetFromProduction: false }
    )),
    toggleSheet: () => set(state => ({
        mobileDockOpen: !state.mobileDockOpen,
        sheetOpen: true,
    })),

    openProduction: () => get().openDock('multi'),
    closeProduction: () => get().setDockMode('single', { openMobile: false }),
    toggleProduction: () => {
        const next: GenerationDockMode = get().dockMode === 'multi' ? 'single' : 'multi'
        get().openDock(next)
    },

    openHistory: () => set({ historyOpen: true }),
    closeHistory: () => set({ historyOpen: false }),
    toggleHistory: () => set(state => ({ historyOpen: !state.historyOpen })),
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
            treeWidth: name === 'treeWidth' ? value : get().treeWidth,
            sheetWidth: name === 'sheetWidth' ? value : get().sheetWidth,
            sideWidth: name === 'sideWidth' ? value : get().sideWidth,
            boardHeight: name === 'boardHeight' ? value : get().boardHeight,
            dockWidth: name === 'dockWidth' ? value : get().dockWidth,
            foldersRailWidth: name === 'foldersRailWidth' ? value : get().foldersRailWidth,
        }
        set(next)
        writeSavedSplits(next)
        applySplitsToRoot(next)
    },
}))
