import { create } from 'zustand'
import type { DataSectionId, SettingsSectionId } from '@/domain/workbench/section-routes'

const SPLIT_STORAGE_KEY = 'nai-blue-workbench-splits-v1'
const FOLDERS_COLLAPSED_STORAGE_KEY = 'nai-blue-folders-collapsed-v1'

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

interface SavedSplits {
    treeWidth: number | null
    sheetWidth: number | null
    sideWidth: number | null
    boardHeight: number | null
}

function readSavedSplits(): SavedSplits {
    if (typeof window === 'undefined') {
        return { treeWidth: null, sheetWidth: null, sideWidth: null, boardHeight: null }
    }
    try {
        const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY)
        if (!raw) return { treeWidth: null, sheetWidth: null, sideWidth: null, boardHeight: null }
        const parsed = JSON.parse(raw) as Partial<SavedSplits>
        return {
            treeWidth: typeof parsed.treeWidth === 'number' && parsed.treeWidth > 0 ? parsed.treeWidth : null,
            sheetWidth: typeof parsed.sheetWidth === 'number' && parsed.sheetWidth > 0 ? parsed.sheetWidth : null,
            sideWidth: typeof parsed.sideWidth === 'number' && parsed.sideWidth > 0 ? parsed.sideWidth : null,
            boardHeight: typeof parsed.boardHeight === 'number' && parsed.boardHeight > 0 ? parsed.boardHeight : null,
        }
    } catch {
        return { treeWidth: null, sheetWidth: null, sideWidth: null, boardHeight: null }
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
    if (splits.treeWidth) style.setProperty('--tree-set', `${splits.treeWidth}px`)
    else style.removeProperty('--tree-set')
    if (splits.sheetWidth) style.setProperty('--sheet-set', `${splits.sheetWidth}px`)
    else style.removeProperty('--sheet-set')
    if (splits.sideWidth) style.setProperty('--side-set', `${splits.sideWidth}px`)
    else style.removeProperty('--side-set')
    if (splits.boardHeight) style.setProperty('--board-set', `${splits.boardHeight}px`)
    else style.removeProperty('--board-set')
}

export interface WorkbenchShellState extends SavedSplits {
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
    /** User-toggled collapse state of the desktop folder rail on `/` (1-A + 1-B unified). */
    foldersCollapsed: boolean
    setFoldersCollapsed: (collapsed: boolean) => void
    toggleFoldersCollapsed: () => void
    /** Last visited sections on Settings & Data tabs when navigated without explicit `?section=`. */
    lastSettingsSection: SettingsSectionId
    lastDataSection: DataSectionId
    setLastSettingsSection: (section: SettingsSectionId) => void
    setLastDataSection: (section: DataSectionId) => void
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
    setSplitSize: (name: 'treeWidth' | 'sheetWidth' | 'sideWidth' | 'boardHeight', value: number | null) => void
}

const initialSplits = readSavedSplits()
applySplitsToRoot(initialSplits)

export const useWorkbenchShellStore = create<WorkbenchShellState>()((set, get) => ({
    ...initialSplits,
    sheetOpen: false,
    sheetKind: 'scene',
    activeCharacterId: null,
    sheetFromProduction: false,
    productionOpen: false,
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

    openSheet: (kind = 'scene', fromProduction = false) => set({
        sheetOpen: true,
        sheetKind: kind,
        sheetFromProduction: fromProduction,
        // One image and a run over many Scenes both answer Ctrl+Enter, so only one of them is open.
        ...(kind === 'single' ? { productionOpen: false } : {}),
    }),
    openCharacterSheet: (characterId, fromProduction = false) => set({
        sheetOpen: true,
        sheetKind: 'character',
        activeCharacterId: characterId,
        sheetFromProduction: fromProduction,
    }),
    closeSheet: () => set({ sheetOpen: false, sheetFromProduction: false }),
    toggleSheet: () => set(state => ({
        sheetOpen: !state.sheetOpen,
        sheetFromProduction: state.sheetOpen ? false : state.sheetFromProduction,
    })),

    openProduction: () => set(state => ({
        productionOpen: true,
        ...(state.sheetKind === 'single' ? { sheetOpen: false } : {}),
    })),
    closeProduction: () => set({ productionOpen: false }),
    toggleProduction: () => (get().productionOpen ? get().closeProduction() : get().openProduction()),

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
        }
        set(next)
        writeSavedSplits(next)
        applySplitsToRoot(next)
    },
}))
