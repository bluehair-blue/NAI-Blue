/**
 * Runtime singleton binding `ImageIndexPort` to Tauri SQLite (desktop/Android)
 * or MemoryImageIndexAdapter (browser dev / tests).
 */

import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import type { ImageIndexPort } from '@/application/image-index/image-index-port'
import { MemoryImageIndexAdapter } from '@/adapters/image-index/memory-image-index'
import { TauriImageIndexAdapter } from '@/adapters/image-index/tauri-image-index'

let runtimeImageIndex: ImageIndexPort | null = null

export function isPersistentImageIndexRuntime(): boolean {
    return isDesktopRuntime || isMobileRuntime
}

export function getRuntimeImageIndex(): ImageIndexPort {
    if (runtimeImageIndex === null) {
        runtimeImageIndex = isPersistentImageIndexRuntime()
            ? new TauriImageIndexAdapter()
            : new MemoryImageIndexAdapter()
    }
    return runtimeImageIndex
}

export function setRuntimeImageIndexForTests(port: ImageIndexPort | null): void {
    runtimeImageIndex = port
}
