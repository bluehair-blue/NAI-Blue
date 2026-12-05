/**
 * Lightweight pub/sub notification when newly generated images are ingested into the Phase 4 image index.
 *
 * Dependencies: none.
 * Interacts with: services/queue/scene-queue-executor.ts, services/workbench/workbench-scene-generation.ts,
 * hooks/useWorkbenchImagesRuntime.ts.
 * Why: keeps queue executors decoupled from React stores while letting the Images Screen immediately
 * refresh gallery covers, sheet header thumbnails, and History after a generation commits.
 */

export interface ImageIndexChangeEvent {
    readonly sceneId: string | null
    readonly folderId: string | null
    readonly imageId?: string
    readonly productionRunId?: string | null
    readonly productionJobKey?: string | null
    readonly timestamp: number
}

type Listener = (event: ImageIndexChangeEvent) => void

const listeners = new Set<Listener>()

export function subscribeImageIndexChanges(listener: Listener): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function notifyImageIndexChanged(event: Omit<ImageIndexChangeEvent, 'timestamp'>): void {
    const payload: ImageIndexChangeEvent = {
        ...event,
        timestamp: Date.now(),
    }
    for (const listener of listeners) {
        try {
            listener(payload)
        } catch {
            // Listener failures must never disrupt generation post-commit hooks.
        }
    }
}
