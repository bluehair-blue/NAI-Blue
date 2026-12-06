/**
 * Saves a Style Lab combination as a real Prompt Preset inside folder `그림체`
 * (ADR-021 real disk folder + workbench-data-store atomic persistence, or mock store in mock mode).
 */

import { joinDiskPath } from '@/domain/workbench/folder-tree'
import type { PromptPresetRecord } from '@/domain/workbench/types'
import { formatWeightedPromptTags } from '@/lib/style-lab'
import { createTauriWorkbenchDiskPort } from '@/services/workbench/tauri-workbench-disk'
import {
    ensureMockWorkbenchLoaded,
    updateMockWorkbench,
} from '@/services/workbench/mock-workbench-store'
import type { StyleCombination } from '@/stores/style-lab-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

export const STYLE_PRESET_FOLDER_NAME = '그림체'

function makePresetId(): string {
    const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    return `preset-lab-${Date.now().toString(36)}-${rand}`
}

function makeUniquePresetName(
    existing: readonly PromptPresetRecord[],
    folder: string,
    baseName: string,
): string {
    const namesInFolder = new Set(
        existing
            .filter(p => p.folder === folder)
            .map(p => p.name.trim().toLowerCase()),
    )
    if (!namesInFolder.has(baseName.toLowerCase())) return baseName
    let suffix = 2
    while (namesInFolder.has(`${baseName} (${suffix})`.toLowerCase())) {
        suffix += 1
    }
    return `${baseName} (${suffix})`
}

export async function saveStyleCombinationAsPreset(input: {
    readonly combo: StyleCombination
    readonly displayNumber: number
    readonly isMockMode: boolean
}): Promise<PromptPresetRecord> {
    const prompt = formatWeightedPromptTags(input.combo.tags)
    const nowIso = new Date().toISOString()
    const baseName = `조합 ${input.displayNumber}`

    if (input.isMockMode) {
        await ensureMockWorkbenchLoaded()
        let createdRecord: PromptPresetRecord | null = null
        updateMockWorkbench(prev => {
            const name = makeUniquePresetName(prev.presets, STYLE_PRESET_FOLDER_NAME, baseName)
            const record: PromptPresetRecord = {
                id: makePresetId(),
                folder: STYLE_PRESET_FOLDER_NAME,
                name,
                prompt,
                uc: '',
                createdAt: nowIso,
                updatedAt: nowIso,
            }
            createdRecord = record
            return {
                ...prev,
                presets: [...prev.presets, record],
            }
        })
        if (!createdRecord) {
            throw new Error('모의 프리셋 저장에 실패했어요.')
        }
        return createdRecord
    }

    const disk = createTauriWorkbenchDiskPort()
    const roots = await disk.getStorageRoots()
    const folderPath = joinDiskPath(roots.presetsRoot, STYLE_PRESET_FOLDER_NAME)
    await disk.mkdir(folderPath)

    const created = await useWorkbenchDataStore.getState().updateAtomic(cur => {
        const name = makeUniquePresetName(cur.presets, STYLE_PRESET_FOLDER_NAME, baseName)
        const record: PromptPresetRecord = {
            id: makePresetId(),
            folder: STYLE_PRESET_FOLDER_NAME,
            name,
            prompt,
            uc: '',
            createdAt: nowIso,
            updatedAt: nowIso,
        }
        return {
            presets: [...cur.presets, record],
            result: record,
        }
    })
    if (!created) {
        throw new Error('프리셋 저장에 실패했어요.')
    }
    return created
}
