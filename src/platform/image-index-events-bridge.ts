import type { FolderWatchStatus, NativeImageIndexChangedEvent } from '@/domain/image-index/types'
import { runtimeCapabilities, type RuntimeCapabilities } from '@/platform/capabilities'

export const IMAGE_INDEX_CHANGED_EVENT = 'image-index:changed'
export const IMAGE_INDEX_WATCH_STATUS_EVENT = 'image-index:watch-status'

export interface NativeImageIndexEventHandlers {
    readonly onChanged: (event: NativeImageIndexChangedEvent) => void
    readonly onWatchStatus: (status: FolderWatchStatus) => void
}

/**
 * Subscribes to the native folder watcher. Resolves null without a native runtime or when
 * neither listener could attach; the gallery then relies on manual and per-session scans.
 */
export async function subscribeNativeImageIndexEvents(
    handlers: NativeImageIndexEventHandlers,
    capabilities: RuntimeCapabilities = runtimeCapabilities,
): Promise<(() => void) | null> {
    if (!capabilities.nativePluginRuntime.supported) return null
    let listen: typeof import('@tauri-apps/api/event').listen
    try {
        ({ listen } = await import('@tauri-apps/api/event'))
    } catch {
        return null
    }
    const [changed, watchStatus] = await Promise.allSettled([
        listen<NativeImageIndexChangedEvent>(IMAGE_INDEX_CHANGED_EVENT, event => { handlers.onChanged(event.payload) }),
        listen<FolderWatchStatus>(IMAGE_INDEX_WATCH_STATUS_EVENT, event => { handlers.onWatchStatus(event.payload) }),
    ])
    const unlisteners = [changed, watchStatus].flatMap(result => (result.status === 'fulfilled' ? [result.value] : []))
    if (unlisteners.length === 0) return null
    return () => { for (const unlisten of unlisteners) unlisten() }
}
