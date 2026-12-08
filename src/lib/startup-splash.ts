declare global {
    interface Window {
        /** Read by src/bootstrap.ts, which must stay import-free so it can report a failed main module. */
        __naiBlueAppMounted?: boolean
    }
}

let mounted = false
let pendingCallback: (() => void) | null = null
let pendingTimer: ReturnType<typeof setTimeout> | null = null

function flushPending(): void {
    const callback = pendingCallback
    pendingCallback = null
    if (pendingTimer !== null) clearTimeout(pendingTimer)
    pendingTimer = null
    callback?.()
}

/** Called once real UI (the shell, the rescue screen or the error boundary) is on screen. */
export function notifyAppShellMounted(): void {
    mounted = true
    if (typeof window !== 'undefined') window.__naiBlueAppMounted = true
    // bootstrap.ts may have covered a slow mount with its overlay; real UI replaces it.
    if (typeof document !== 'undefined') document.getElementById('boot-error-overlay')?.remove()
    flushPending()
}

/**
 * Runs `callback` exactly once: when the shell reports its mount, or after
 * `fallbackMs` so a route that never mounts cannot keep the splash up forever.
 */
export function waitForAppShellMount(callback: () => void, fallbackMs = 5_000): void {
    if (mounted) {
        callback()
        return
    }
    pendingCallback = callback
    if (pendingTimer !== null) clearTimeout(pendingTimer)
    pendingTimer = setTimeout(flushPending, fallbackMs)
}

export function resetAppShellMountStateForTest(): void {
    mounted = false
    pendingCallback = null
    if (pendingTimer !== null) clearTimeout(pendingTimer)
    pendingTimer = null
    if (typeof window !== 'undefined') window.__naiBlueAppMounted = false
}
