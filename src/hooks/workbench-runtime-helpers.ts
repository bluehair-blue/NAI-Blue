/**
 * Backend dispatch and shared utilities for the two Workbench runtime hooks, so a mock/real
 * difference is written once here instead of at every action.
 */

import { useMemo, useSyncExternalStore } from 'react'
import { createRealLibraryFolderCommand } from '@/application/workbench/workbench-commands'
import type { WorkbenchDiskPort } from '@/application/workbench/workbench-repository'
import { characterPresetToWorkbench, workbenchToCharacterPreset } from '@/domain/workbench/character-adapter'
import { expandLibraryFolderAncestors } from '@/domain/workbench/folder-tree'
import type { LibraryItemKind } from '@/domain/workbench/library-json-codec'
import {
    createDefaultWorkbenchState,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { toast } from '@/lib/toast'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import {
    getMockWorkbenchSnapshot,
    subscribeMockWorkbench,
    updateMockWorkbench,
} from '@/services/workbench/mock-workbench-store'
import { createTauriWorkbenchDiskPort } from '@/services/workbench/tauri-workbench-disk'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

export const ABSOLUTE_DISK_PATH_PATTERN = /^[A-Za-z]:[/\\]|^\\\\|^\//

export function createId(prefix: string): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 10)}`
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function parseParamsJson(json: string | null | undefined): Record<string, unknown> {
    if (!json) return {}
    try {
        const candidate: unknown = JSON.parse(json)
        return candidate && typeof candidate === 'object' ? candidate as Record<string, unknown> : {}
    } catch {
        return {}
    }
}

export function toastError(title: string, error: unknown): void {
    toast({
        title,
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
    })
}

/** Records the failure in diagnostics and offers to open that entry from the toast. */
export function toastDiagnosticFailure(
    title: string,
    error: unknown,
    context: Parameters<typeof reportDiagnostic>[1],
): void {
    const event = reportDiagnostic(error, context)
    const rawMessage = error instanceof Error ? error.message.trim() : ''
    toast({
        title,
        description: event.code === 'UNKNOWN_FAILURE' && rawMessage
            ? `${rawMessage} (${event.code})`
            : `${event.userSummary} (${event.code})`,
        variant: 'destructive',
        actionLabel: '진단 보기',
        onAction: () => useDiagnosticsStore.getState().openDrawer(event.eventId),
    })
}

export function createOutputDiskPort(customOutputPath: string): WorkbenchDiskPort {
    return createTauriWorkbenchDiskPort({
        customOutputPath,
        useAbsoluteOutputPath: ABSOLUTE_DISK_PATH_PATTERN.test(customOutputPath),
    })
}

/** The mock dataset never consults account state, so it always prices as an Opus account. */
export function opusCostAccess(isMock: boolean, isOpus: boolean, v5OpusAvailable: boolean) {
    return {
        activeCredentialsAreOpus: isMock || isOpus,
        v5OpusAllowanceAvailable: isMock || v5OpusAvailable,
    }
}

// ---- Dataset read / write ----

export function useWorkbenchView(isMock: boolean) {
    const mockData = useSyncExternalStore(subscribeMockWorkbench, getMockWorkbenchSnapshot, getMockWorkbenchSnapshot)
    const realState = useWorkbenchDataStore(s => s.state)
    const realScenes = useWorkbenchDataStore(s => s.scenes)
    const realPresets = useWorkbenchDataStore(s => s.presets)

    const state: WorkbenchStateDocument = useMemo(
        () => (isMock ? (mockData?.state ?? createDefaultWorkbenchState()) : realState),
        [isMock, mockData?.state, realState],
    )
    const scenes: Readonly<Record<string, SceneWorkbenchRecord>> = useMemo(
        () => (isMock ? (mockData?.scenes ?? {}) : realScenes),
        [isMock, mockData?.scenes, realScenes],
    )
    const presets: readonly PromptPresetRecord[] = useMemo(
        () => (isMock ? (mockData?.presets ?? []) : realPresets),
        [isMock, mockData?.presets, realPresets],
    )
    return { mockData, state, scenes, presets }
}

/** Synchronous snapshot for actions that must not read a stale render closure; null until the mock seed loads. */
export function getLatestWorkbench(isMock: boolean) {
    return isMock ? getMockWorkbenchSnapshot() : useWorkbenchDataStore.getState()
}

interface WorkbenchSlices {
    readonly state: WorkbenchStateDocument
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly presets: readonly PromptPresetRecord[]
}

export type WorkbenchUpdater = (current: WorkbenchSlices) => Partial<WorkbenchSlices> | null

/** Writes state, scenes and presets. Memory changes before this returns in both modes. */
export function commitWorkbench(
    isMock: boolean,
    updateAtomic: (updater: WorkbenchUpdater) => Promise<unknown>,
    updater: WorkbenchUpdater,
): Promise<unknown> | undefined {
    if (!isMock) return updateAtomic(updater)
    updateMockWorkbench(prev => {
        const patch = updater(prev)
        return patch ? { ...prev, ...patch } : prev
    })
    return undefined
}

// ---- Characters (real mode keeps them in the character prompt store, not the workbench store) ----

export function mapCharacters(
    isMock: boolean,
    matches: (id: string) => boolean,
    change: (record: WorkbenchCharacterRecord) => WorkbenchCharacterRecord,
): void {
    if (isMock) {
        updateMockWorkbench(prev => ({
            ...prev,
            characters: prev.characters.map(c => (matches(c.id) ? change(c) : c)),
        }))
        return
    }
    useCharacterPromptStore.setState(prev => ({
        presets: prev.presets.map(orig => (
            matches(orig.id) ? workbenchToCharacterPreset(change(characterPresetToWorkbench(orig)), orig) : orig
        )),
    }))
}

export function prependCharacters(isMock: boolean, records: readonly WorkbenchCharacterRecord[]): void {
    if (isMock) {
        updateMockWorkbench(prev => ({ ...prev, characters: [...records, ...prev.characters] }))
        return
    }
    useCharacterPromptStore.setState(prev => ({
        presets: [...records.map(record => workbenchToCharacterPreset(record)), ...prev.presets],
    }))
}

export function appendMockCharacters(records: readonly WorkbenchCharacterRecord[]): void {
    updateMockWorkbench(prev => ({ ...prev, characters: [...prev.characters, ...records] }))
}

/** Moves characters between folders; stored presets keep their other fields and timestamps untouched. */
export function setCharacterFolders(
    isMock: boolean,
    folderOf: (id: string) => string | undefined,
    nowIso: string,
): void {
    if (isMock) {
        updateMockWorkbench(prev => ({
            ...prev,
            characters: prev.characters.map(c => {
                const folder = folderOf(c.id)
                return folder ? { ...c, folder, updatedAt: nowIso } : c
            }),
        }))
        return
    }
    useCharacterPromptStore.setState(prev => ({
        presets: prev.presets.map(c => {
            const folder = folderOf(c.id)
            return folder ? { ...c, folder } : c
        }),
    }))
}

export function replaceStoredCharacters(records: readonly WorkbenchCharacterRecord[]): void {
    const existingById = new Map(useCharacterPromptStore.getState().presets.map(c => [c.id, c]))
    useCharacterPromptStore.setState({
        presets: records.map(record => workbenchToCharacterPreset(record, existingById.get(record.id))),
    })
}

// ---- Library folders ----

export function mergeFolderNames(current: readonly string[], additions: readonly string[]): string[] {
    const next = [...current]
    for (const name of additions) {
        if (!next.some(existing => existing.toLowerCase() === name.toLowerCase())) next.push(name)
    }
    return next
}

/** Creates any missing folders (with ancestors) and returns the names that now exist. */
export async function ensureLibraryFolders(input: {
    readonly disk: WorkbenchDiskPort
    readonly state: WorkbenchStateDocument
    readonly kind: LibraryItemKind
    readonly folders: readonly string[]
}): Promise<string[]> {
    let ensured: string[] = []
    for (const folderName of input.folders) {
        const res = await createRealLibraryFolderCommand({
            disk: input.disk,
            state: input.state,
            kind: input.kind,
            folderName,
            allowExisting: true,
        })
        if (res.ok) ensured = mergeFolderNames(ensured, expandLibraryFolderAncestors(res.folderName))
    }
    return ensured
}
