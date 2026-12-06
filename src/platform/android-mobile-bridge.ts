/**
 * Typed platform bridge for Android mobile capabilities exposed through
 * `tauri-plugin-nai-blue-android-transfer` (Phase 13, Decision 31).
 *
 * Safely no-ops on desktop / browser runtimes so mobile UI components stay
 * testable in Vitest and Vite mock previews without native Tauri bindings.
 */

import { addPluginListener, invoke } from '@tauri-apps/api/core'
import type {
    GalleryExportFailedRecord,
    GalleryExportItemSpec,
    GalleryExportedRecord,
    MobilePauseNotificationSpec,
} from '@/domain/mobile'
import { isAndroidRuntime } from '@/platform/runtime'

const PLUGIN_NAME = 'nai-blue-android-transfer'

export interface AndroidLifecycleEvent {
    readonly state: 'paused' | 'resumed'
    readonly timestampMs: number
}

export interface GalleryExportBatchResponse {
    readonly exported: readonly GalleryExportedRecord[]
    readonly failed: readonly GalleryExportFailedRecord[]
}

export interface GalleryRenameResponse {
    readonly mediaUri: string
    readonly savedDisplayName: string
    readonly renamed: boolean
}

export interface GenerationAlertResponse {
    readonly delivered: boolean
    readonly permissionRequired: boolean
}

export async function exportImagesToAndroidGallery(
    items: readonly GalleryExportItemSpec[],
): Promise<GalleryExportBatchResponse> {
    if (!isAndroidRuntime || items.length === 0) {
        return { exported: [], failed: [] }
    }
    return invoke<GalleryExportBatchResponse>(`plugin:${PLUGIN_NAME}|export_to_gallery`, {
        request: { items },
    })
}

export async function renameAndroidGalleryExport(
    mediaUri: string,
    newDisplayName: string,
): Promise<GalleryRenameResponse> {
    if (!isAndroidRuntime) {
        return { mediaUri, savedDisplayName: newDisplayName, renamed: false }
    }
    return invoke<GalleryRenameResponse>(`plugin:${PLUGIN_NAME}|rename_gallery_export`, {
        args: { mediaUri, newDisplayName },
    })
}

export async function setAndroidKeepScreenOn(enabled: boolean): Promise<boolean> {
    if (!isAndroidRuntime) return false
    try {
        const res = await invoke<{ readonly applied: boolean }>(`plugin:${PLUGIN_NAME}|set_keep_screen_on`, {
            args: { enabled },
        })
        return Boolean(res?.applied)
    } catch {
        return false
    }
}

export async function notifyAndroidGenerationPaused(
    spec: MobilePauseNotificationSpec,
): Promise<GenerationAlertResponse> {
    if (!isAndroidRuntime) {
        return { delivered: false, permissionRequired: false }
    }
    try {
        return await invoke<GenerationAlertResponse>(`plugin:${PLUGIN_NAME}|notify_generation_paused`, {
            args: {
                kind: spec.kind,
                title: spec.title,
                body: spec.body,
                doneCount: spec.doneCount,
                totalCount: spec.totalCount,
            },
        })
    } catch {
        return { delivered: false, permissionRequired: false }
    }
}

export async function cancelAndroidGenerationAlert(): Promise<void> {
    if (!isAndroidRuntime) return
    try {
        await invoke(`plugin:${PLUGIN_NAME}|cancel_generation_alert`, {})
    } catch {
        // Best-effort dismissal on foreground resume.
    }
}

export async function subscribeAndroidLifecycle(
    handler: (event: AndroidLifecycleEvent) => void,
): Promise<() => Promise<void>> {
    if (!isAndroidRuntime) {
        return async () => {}
    }
    try {
        const listener = await addPluginListener<AndroidLifecycleEvent>(
            PLUGIN_NAME,
            'app-lifecycle',
            handler,
        )
        return async () => {
            await listener.unregister()
        }
    } catch {
        return async () => {}
    }
}
