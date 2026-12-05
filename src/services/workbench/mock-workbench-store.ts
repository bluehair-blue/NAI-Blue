/**
 * Shared in-memory singleton store for `?backend=mock` browser dev & `ui-capture` QA.
 *
 * Dependencies: services/workbench/mock-workbench-seed.ts, services/image-index/runtime.ts.
 * Why: keeps `/`, `/presets`, and `/characters` synchronized in mock mode so edits,
 * trash/undo, and `쓰는 곳` cross-screen jumps reflect immediately without ever
 * touching real IndexedDB or real disk.
 */

import type {
    TrashedCharacterPayload,
    TrashedPresetPayload,
} from '@/application/workbench/workbench-commands'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import {
    createMockWorkbenchDataset,
    type MockWorkbenchDataset,
} from './mock-workbench-seed'

export interface MockWorkbenchState extends MockWorkbenchDataset {
    readonly trashedPresets: readonly TrashedPresetPayload[]
    readonly trashedCharacters: readonly TrashedCharacterPayload[]
}

let currentState: MockWorkbenchState | null = null
let loadingPromise: Promise<MockWorkbenchState> | null = null
const listeners = new Set<() => void>()

function emit(): void {
    for (const listener of listeners) listener()
}

export function subscribeMockWorkbench(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function getMockWorkbenchSnapshot(): MockWorkbenchState | null {
    return currentState
}

export async function ensureMockWorkbenchLoaded(): Promise<MockWorkbenchState> {
    if (currentState) return currentState
    if (!loadingPromise) {
        loadingPromise = createMockWorkbenchDataset(getRuntimeImageIndex()).then(seed => {
            currentState = {
                ...seed,
                trashedPresets: [],
                trashedCharacters: [],
            }
            emit()
            return currentState
        }).finally(() => {
            loadingPromise = null
        })
    }
    return loadingPromise
}

export function updateMockWorkbench(updater: (prev: MockWorkbenchState) => MockWorkbenchState): void {
    if (!currentState) return
    const next = updater(currentState)
    if (next !== currentState) {
        currentState = next
        emit()
    }
}

export function resetMockWorkbenchForTest(): void {
    currentState = null
    loadingPromise = null
    emit()
}
