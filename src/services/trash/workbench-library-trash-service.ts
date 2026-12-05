/**
 * Transactional trash & batch-restore helpers for workbench Presets and Characters (Phase 7).
 *
 * Dependencies: domain/workbench/character-adapter.ts, application/workbench/workbench-commands.ts,
 * stores/{workbench-data,character-prompt,trash}-store.ts.
 * Why:
 * - Enforces trash-first commit order (`useTrashStore.add` BEFORE mutating source stores)
 *   with rollback if the second store commit throws, preventing silent data loss.
 * - Preserves each character's original `CharacterPreset` snapshot for lossless restore.
 * - Batch Undo runs one `restorePresetsFromTrashCommand` / `restoreCharactersFromTrashCommand`
 *   call so per-owner ascending index restoration reproduces exact original flow/characterIds slots.
 */

import {
    characterPresetToWorkbench,
    workbenchToCharacterPreset,
} from '@/domain/workbench/character-adapter'
import { DEFAULT_LIBRARY_FOLDER_NAME } from '@/domain/workbench/types'
import {
    deleteCharactersToTrashCommand,
    deletePresetsToTrashCommand,
    restoreCharactersFromTrashCommand,
    restorePresetsFromTrashCommand,
} from '@/application/workbench/workbench-commands'
import { useCharacterPromptStore, type CharacterPreset } from '@/stores/character-prompt-store'
import {
    makeTrashItemId,
    trashExpiryAt,
    useTrashStore,
    type TrashItem,
} from '@/stores/trash-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

function makeBaseTrashMeta(title: string) {
    const deletedAt = Date.now()
    return {
        id: makeTrashItemId(),
        title,
        deletedAt,
        expiresAt: trashExpiryAt(deletedAt),
    }
}

export async function archiveWorkbenchPresetsToTrash(
    presetIds: readonly string[],
): Promise<readonly Extract<TrashItem, { kind: 'preset' }>[]> {
    const wb = useWorkbenchDataStore.getState()
    const prevPresets = wb.presets
    const prevScenes = wb.scenes
    const existingChars = useCharacterPromptStore.getState().presets

    const result = deletePresetsToTrashCommand({
        dataset: {
            state: wb.state,
            scenes: prevScenes,
            presets: prevPresets,
            characters: existingChars.map(characterPresetToWorkbench),
            folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
            sceneDocuments: [],
        },
        presetIds,
    })
    if (result.trashed.length === 0) return []

    const trashItems: Array<Extract<TrashItem, { kind: 'preset' }>> = result.trashed.map(entry => ({
        ...makeBaseTrashMeta(entry.item.name),
        kind: 'preset',
        preset: entry,
    }))

    // Step 1: persist trash journal FIRST so a later failure cannot lose definitions or links.
    const trashStore = useTrashStore.getState()
    for (const item of trashItems) {
        trashStore.add(item)
    }
    const trashIds = trashItems.map(item => item.id)

    try {
        // Step 2: commit workbench presets + scenes.
        await wb.replaceAll({ presets: result.presets, scenes: result.scenes })
        try {
            // Step 3: update affected characters on fresh store snapshot so concurrent edits aren't lost.
            const updatedCharById = new Map(result.characters.map(c => [c.id, c]))
            const freshChars = useCharacterPromptStore.getState().presets
            useCharacterPromptStore.setState({
                presets: freshChars.map(orig => {
                    const nextRec = updatedCharById.get(orig.id)
                    return nextRec ? workbenchToCharacterPreset(nextRec, orig) : orig
                }),
            })
        } catch (charError) {
            await wb.replaceAll({ presets: prevPresets, scenes: prevScenes }).catch(() => undefined)
            throw charError
        }
    } catch (error) {
        useTrashStore.getState().removeMany(trashIds)
        throw error
    }

    return trashItems
}

export async function archiveWorkbenchCharactersToTrash(
    characterIds: readonly string[],
): Promise<readonly Extract<TrashItem, { kind: 'character' }>[]> {
    const wb = useWorkbenchDataStore.getState()
    const prevScenes = wb.scenes
    const existingChars = useCharacterPromptStore.getState().presets
    const origCharById = new Map(existingChars.map(c => [c.id, c]))

    const result = deleteCharactersToTrashCommand({
        dataset: {
            state: wb.state,
            scenes: prevScenes,
            presets: wb.presets,
            characters: existingChars.map(characterPresetToWorkbench),
            folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
            sceneDocuments: [],
        },
        characterIds,
    })
    if (result.trashed.length === 0) return []

    const trashItems: Array<Extract<TrashItem, { kind: 'character' }>> = result.trashed.map(entry => {
        const originalPreset = origCharById.get(entry.item.id)
        return {
            ...makeBaseTrashMeta(entry.item.name),
            kind: 'character',
            character: {
                ...entry,
                ...(originalPreset ? { originalPreset } : {}),
            },
        }
    })

    // Step 1: persist trash journal FIRST.
    const trashStore = useTrashStore.getState()
    for (const item of trashItems) {
        trashStore.add(item)
    }
    const trashIds = trashItems.map(item => item.id)

    try {
        // Step 2: commit updated scene characterIds.
        await wb.replaceAll({ scenes: result.scenes })
        try {
            // Step 3: remove characters from fresh character-prompt-store state.
            const removedIds = new Set(result.trashed.map(t => t.item.id))
            const freshChars = useCharacterPromptStore.getState().presets
            useCharacterPromptStore.setState({
                presets: freshChars.filter(c => !removedIds.has(c.id)),
            })
        } catch (charError) {
            await wb.replaceAll({ scenes: prevScenes }).catch(() => undefined)
            throw charError
        }
    } catch (error) {
        useTrashStore.getState().removeMany(trashIds)
        throw error
    }

    return trashItems
}

export async function restoreWorkbenchTrashBatch(
    items: readonly Extract<TrashItem, { kind: 'preset' | 'character' }>[],
): Promise<{ readonly ok: boolean; readonly restoredIds: readonly string[] }> {
    if (items.length === 0) return { ok: true, restoredIds: [] }
    const wb = useWorkbenchDataStore.getState()
    if (!wb.hydrated) await wb.hydrate()

    const current = useWorkbenchDataStore.getState()
    const existingChars = useCharacterPromptStore.getState().presets

    const presetItems = items.filter((i): i is Extract<TrashItem, { kind: 'preset' }> => i.kind === 'preset')
    const charItems = items.filter((i): i is Extract<TrashItem, { kind: 'character' }> => i.kind === 'character')

    let nextPresets = current.presets
    let nextScenes = current.scenes
    let nextWorkbenchChars = existingChars.map(characterPresetToWorkbench)
    const restoredOriginals = new Map<string, CharacterPreset>()

    if (presetItems.length > 0) {
        const payloads = presetItems.map(entry => {
            const folder = entry.preset.item.folder || DEFAULT_LIBRARY_FOLDER_NAME
            const existsInLib = current.state.libFolders.preset.some(f => f.toLowerCase() === folder.toLowerCase())
            return {
                ...entry.preset,
                item: existsInLib ? entry.preset.item : { ...entry.preset.item, folder: DEFAULT_LIBRARY_FOLDER_NAME },
            }
        })
        const res = restorePresetsFromTrashCommand({
            dataset: {
                state: current.state,
                scenes: nextScenes,
                presets: nextPresets,
                characters: nextWorkbenchChars,
                folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
                sceneDocuments: [],
            },
            payloads,
        })
        nextPresets = res.presets
        nextScenes = res.scenes
        nextWorkbenchChars = [...res.characters]
    }

    if (charItems.length > 0) {
        const payloads = charItems.map(entry => {
            if (entry.character.originalPreset) {
                restoredOriginals.set(entry.character.item.id, entry.character.originalPreset)
            }
            const folder = entry.character.item.folder || DEFAULT_LIBRARY_FOLDER_NAME
            const existsInLib = current.state.libFolders.character.some(f => f.toLowerCase() === folder.toLowerCase())
            return {
                ...entry.character,
                item: existsInLib ? entry.character.item : { ...entry.character.item, folder: DEFAULT_LIBRARY_FOLDER_NAME },
            }
        })
        const res = restoreCharactersFromTrashCommand({
            dataset: {
                state: current.state,
                scenes: nextScenes,
                presets: nextPresets,
                characters: nextWorkbenchChars,
                folders: { schemaVersion: 2, workspaceId: 'local', revision: 0, folders: [] },
                sceneDocuments: [],
            },
            payloads,
        })
        nextScenes = res.scenes
        nextWorkbenchChars = [...res.characters]
    }

    const prevPresetsSnapshot = current.presets
    const prevScenesSnapshot = current.scenes
    await current.replaceAll({ presets: nextPresets, scenes: nextScenes })
    try {
        const freshChars = useCharacterPromptStore.getState().presets
        const existingById = new Map(freshChars.map(c => [c.id, c]))
        const restoredMap = new Map(nextWorkbenchChars.map(rec => [rec.id, rec]))
        const mergedChars: CharacterPreset[] = freshChars.map(orig => {
            const updated = restoredMap.get(orig.id)
            return updated ? workbenchToCharacterPreset(updated, orig) : orig
        })
        for (const rec of nextWorkbenchChars) {
            if (!existingById.has(rec.id)) {
                mergedChars.push(workbenchToCharacterPreset(rec, restoredOriginals.get(rec.id)))
            }
        }
        useCharacterPromptStore.setState({ presets: mergedChars })
    } catch (charErr) {
        await current.replaceAll({ presets: prevPresetsSnapshot, scenes: prevScenesSnapshot }).catch(() => undefined)
        throw charErr
    }

    const restoredIds = items.map(i => i.id)
    useTrashStore.getState().removeMany(restoredIds)
    return { ok: true, restoredIds }
}
