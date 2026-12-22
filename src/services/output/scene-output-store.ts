/**
 * Persists what generation decided about a Scene's folder and numbers (ADR-023).
 *
 * Dependencies: domain/image-output, stores/workbench-data-store.ts.
 * Interacts with: workbench and agent Scene enqueue paths, the Scene rename command.
 */

import {
    normalizeSceneOutputSettings,
    sequenceCounterKey,
    nextSequenceNumber,
    type OutputNameRequest,
    type SceneFolderAssignment,
    type SceneOutputSettings,
} from '@/domain/image-output/output-naming'
import type { SceneOutputCollection } from '@/domain/image-output/scene-output-target'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

/** Live settings, or undefined before the workbench document can be read. */
export async function readSceneOutputs(): Promise<SceneOutputCollection | undefined> {
    if (!useWorkbenchDataStore.getState().hydrated) {
        await useWorkbenchDataStore.getState().hydrate().catch(() => undefined)
    }
    const store = useWorkbenchDataStore.getState()
    return store.hydrated ? store.state.sceneOutputs ?? {} : undefined
}

export async function updateSceneOutputSettings(
    sceneId: string,
    update: (current: SceneOutputSettings) => SceneOutputSettings,
): Promise<void> {
    if (!useWorkbenchDataStore.getState().hydrated) return
    await useWorkbenchDataStore.getState().updateAtomic(current => ({
        state: {
            ...current.state,
            sceneOutputs: {
                ...current.state.sceneOutputs,
                [sceneId]: update(normalizeSceneOutputSettings(current.state.sceneOutputs?.[sceneId])),
            },
            updatedAt: new Date().toISOString(),
        },
    }))
}

/**
 * Records the folder and highest number once the Queue owns the file names. The paid batch is already
 * committed by then, so a failed write is reported instead of making the caller believe nothing was queued;
 * the in-memory document keeps the values for this session.
 */
export async function recordSceneOutputAllocation(input: {
    readonly sceneId: string
    readonly folder: SceneFolderAssignment | null
    readonly name: OutputNameRequest
    readonly fileNames: readonly string[]
}): Promise<void> {
    await updateSceneOutputSettings(input.sceneId, current => {
        const next = input.folder === null ? current : { ...current, folder: input.folder }
        if (input.name.kind !== 'sequence') return next
        const key = sequenceCounterKey(input.name.rule)
        const highest = nextSequenceNumber(input.name.rule, input.fileNames, current.issuedNumbers?.[key]) - 1
        return { ...next, issuedNumbers: { ...current.issuedNumbers, [key]: highest } }
    }).catch((error: unknown) => {
        reportDiagnostic(error, { operation: 'output.record-allocation', stage: 'persist', sceneId: input.sceneId })
    })
}
