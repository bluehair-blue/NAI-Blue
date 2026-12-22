/**
 * Domain types for the unified ActionId-based shortcut keymap and block focus model.
 *
 * Dependencies: none (pure domain).
 * Interacts with: normalize.ts, keymap.ts, conflicts.ts, shortcut-store.ts, useShortcuts.ts.
 * Why: keeps all shortcut action identifiers, scopes, conflict types, and hint modes
 * portable and free of React/Zustand/Tauri dependencies.
 */

export type WorkbenchPageId =
    | 'images'
    | 'presets'
    | 'characters'
    | 'tools'
    | 'stylelab'
    | 'data'
    | 'settings'

export type ZoneSlot = 'left' | 'main' | 'board' | 'edit' | 'side' | 'bottom'

export type ShortcutScope = 'global' | 'zone-jump' | 'block'

export type ShortcutHintMode = 'always' | 'alt' | 'keyboard'

/** Canonical normalized key chord string, e.g. "Ctrl+Enter", "Alt+G", "Ctrl+ArrowLeft", "S", "F1". */
export type KeyChord = string

export type ActionId =
    | 'global.toggleHintMode'
    | 'global.generate'
    | 'global.queuePause'
    | 'global.undoToast'
    | 'global.help'
    | 'zone.left'
    | 'zone.main'
    | 'zone.board'
    | 'zone.edit'
    | 'zone.side'
    | 'zone.bottom'
    | 'pager.prev'
    | 'pager.next'
    | 'folders.add'
    | 'folders.search'
    | 'images.single'
    | 'gallery.newScene'
    | 'gallery.toggleView'
    | 'gallery.toggleMode'
    | 'gallery.selectMode'
    | 'gallery.sortImage'
    | 'gallery.selectAll'
    | 'gallery.search'
    | 'gallery.contextMenu'
    | 'gallery.prevFolder'
    | 'gallery.nextFolder'
    | 'editor.savePreset'
    | 'editor.toggleFlowMode'
    | 'editor.tokenDetails'
    | 'editor.enterSettings'
    | 'editor.toggleScope'
    | 'editor.charPosition'
    | 'editor.step1'
    | 'editor.step2'
    | 'editor.step3'
    | 'editor.step4'
    | 'editor.step5'
    | 'history.toggleView'
    | 'history.toggleScope'
    | 'history.toggleZoom'
    | 'history.applySeed'
    | 'history.excludeResult'
    | 'history.contextMenu'
    | 'production.toggleRules'
    | 'production.editPair'
    | 'production.toggleView'
    | 'production.retryAllErrors'
    | 'lib.newItem'
    | 'lib.newFolder'
    | 'lib.renameFolder'
    | 'lib.search'
    | 'lib.toggleView'
    | 'lib.moveFolder'
    | 'lib.duplicate'
    | 'lib.delete'
    | 'lib.import'
    | 'lib.export'
    | 'tools.openImage'
    | 'tools.saveImage'
    | 'tools.compareView'
    | 'tools.brushSmaller'
    | 'tools.brushLarger'
    | 'tools.clearMask'
    | 'tools.deleteStep'
    | 'lab.addOrGenerate'
    | 'lab.openImage'
    | 'lab.undoDuel'
    | 'lab.toggleFavorite'
    | 'lab.toggleLock'
    | 'lab.cycleFilter'
    | 'lab.savePreset'
    | 'lab.copyTags'
    | 'data.openFile'
    | 'data.export'
    | 'data.copySummary'
    | 'data.restoreTrash'
    | 'data.filterTrash'
    | 'data.newConnection'
    | 'settings.searchKeys'

export interface ActionDefinition {
    readonly id: ActionId
    readonly scope: ShortcutScope
    readonly page: WorkbenchPageId | '*'
    /** Block id for block-scoped commands, 'center-pager' for shared center pagination, or '*'. */
    readonly blockId: string
    readonly zoneSlot?: ZoneSlot
    /** Actions sharing the same blockId with DIFFERENT non-empty exclusiveGroups may share a key. */
    readonly exclusiveGroup?: string
    readonly defaultKey: KeyChord | null
    readonly customizable: boolean
    readonly allowRepeat?: boolean
    readonly allowInInput?: boolean
    /** Fallback globals (like Ctrl+Z toast undo) yield to native text undo and block-local undo. */
    readonly precedence?: 'normal' | 'fallback'
    readonly labelKey: string
    readonly defaultLabel: string
    readonly blockTitleKey: string
    readonly defaultBlockTitle: string
}

export interface FixedShortcutDefinition {
    readonly id: string
    readonly page: WorkbenchPageId | '*'
    readonly blockId: string
    readonly displayKeys: readonly string[]
    readonly labelKey: string
    readonly defaultLabel: string
    readonly blockTitleKey: string
    readonly defaultBlockTitle: string
}

export type ShortcutOverrides = Partial<Record<ActionId, KeyChord | null>>

export type ConflictResolution = 'replace' | 'swap'

export interface ShortcutConflict {
    readonly kind: 'action' | 'reserved' | 'blocked' | 'modifier-required' | 'warning'
    readonly targetActionId?: ActionId
    readonly targetPage?: WorkbenchPageId | '*'
    readonly targetBlockId?: string
    readonly targetLabel?: string
    readonly reason: string
}

export interface UpgradeConflict {
    readonly actionId: ActionId
    readonly defaultKey: KeyChord
    readonly blockedByActionId: ActionId
    readonly userKey: KeyChord
}

export interface ResolvedKeymapResult {
    readonly bindings: Readonly<Record<ActionId, KeyChord | null>>
    readonly upgradeConflicts: readonly UpgradeConflict[]
}

export interface KeyboardEventLike {
    readonly key: string
    readonly code?: string
    readonly ctrlKey?: boolean
    readonly altKey?: boolean
    readonly shiftKey?: boolean
    readonly metaKey?: boolean
    readonly repeat?: boolean
    readonly isComposing?: boolean
    readonly keyCode?: number
}
