/**
 * Singleton foreground-only generation coordinator for Android/mobile runtimes (Phase 13, Decision 31).
 *
 * Bridges:
 * - Native Android `onStop` / `onResume` events (`subscribeAndroidLifecycle`) + WebView `visibilitychange`
 * - All 4 generation runners (production, single, smart-tools, style-lab) via clean callbacks
 * - `FLAG_KEEP_SCREEN_ON` sync (`setAndroidKeepScreenOn`) with forced resync on start/resume/dialog-exit
 * - Local pause/error/completion system notifications (`notifyAndroidGenerationPaused` + Web fallback)
 * - Best-effort synchronous `localStorage` snapshot so pause reason & unsettled 1-image intent survive kills.
 */

import {
    beginSystemDialog,
    buildPauseNotificationSpec,
    canDispatchMobileRequest,
    canResumeMobileFromBanner,
    clearManualPause,
    dismissReturnBanner,
    endSystemDialog,
    handleEnterBackground,
    handleReturnForeground,
    MOBILE_FOREGROUND_STORAGE_KEY,
    recordManualPause,
    rehydrateMobileForegroundState,
    serializeMobileForegroundState,
    setNotificationPermissionRequired,
    settlePendingMobileIntent,
    shouldKeepMobileScreenOn,
    tryBeginMobileDispatchIntent,
    type MobileForegroundState,
    type MobileGenerationPath,
    type MobilePauseNotificationSpec,
    type PendingMobileRequestIntent,
} from '@/domain/mobile/foreground-guard'
import {
    cancelAndroidGenerationAlert,
    notifyAndroidGenerationPaused,
    setAndroidKeepScreenOn,
    subscribeAndroidLifecycle,
    type AndroidLifecycleEvent,
} from '@/platform/android-mobile-bridge'
import { sendSystemNotification } from '@/platform/notifications'
import { isAndroidRuntime, isMobileRuntime } from '@/platform/runtime'

export interface RegisteredMobileRunner {
    readonly path: MobileGenerationPath
    readonly isRunning: () => boolean
    readonly getProgress: () => { readonly done: number; readonly total: number }
    readonly pause: () => void
    readonly resume?: () => void
}

export interface MobileForegroundCoordinatorDeps {
    readonly isMobile?: boolean
    readonly isAndroid?: boolean
    readonly readStorage?: () => string | null
    readonly writeStorage?: (serialized: string) => void
    readonly getDocumentHidden?: () => boolean
    readonly subscribeLifecycle?: (
        handler: (event: AndroidLifecycleEvent) => void,
    ) => Promise<() => Promise<void>>
    readonly setKeepScreenOn?: (enabled: boolean) => Promise<boolean>
    readonly notifyPaused?: (
        spec: MobilePauseNotificationSpec,
    ) => Promise<{ delivered: boolean; permissionRequired: boolean }>
    readonly cancelAlert?: () => Promise<void>
    readonly sendFallbackNotification?: (title: string, body: string) => Promise<unknown>
}

function defaultReadStorage(): string | null {
    if (typeof window === 'undefined') return null
    try {
        return window.localStorage.getItem(MOBILE_FOREGROUND_STORAGE_KEY)
    } catch {
        return null
    }
}

function defaultWriteStorage(serialized: string): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(MOBILE_FOREGROUND_STORAGE_KEY, serialized)
    } catch {
        // Storage quota or private mode; in-memory state still governs active run.
    }
}

export class MobileForegroundCoordinator {
    private readonly isMobile: boolean
    private readonly isAndroid: boolean
    private readonly writeStorage: (serialized: string) => void
    private readonly getDocumentHidden: () => boolean
    private readonly subscribeLifecycle: (
        handler: (event: AndroidLifecycleEvent) => void,
    ) => Promise<() => Promise<void>>
    private readonly setKeepScreenOnImpl: (enabled: boolean) => Promise<boolean>
    private readonly notifyPausedImpl: (
        spec: MobilePauseNotificationSpec,
    ) => Promise<{ delivered: boolean; permissionRequired: boolean }>
    private readonly cancelAlertImpl: () => Promise<void>
    private readonly sendFallbackNotification: (title: string, body: string) => Promise<unknown>

    private state: MobileForegroundState
    private readonly runners = new Map<MobileGenerationPath, RegisteredMobileRunner>()
    private readonly listeners = new Set<() => void>()
    private keepScreenOnSetting = true
    private lastKeepScreenOnApplied: boolean | null = null
    private keepScreenOnSeq = 0
    private started = false
    private sessionToken = 0
    private unsubscribeNative: (() => Promise<void>) | null = null
    private visibilityHandler: (() => void) | null = null
    private lastErrorNotifiedAtMs = 0

    constructor(deps: MobileForegroundCoordinatorDeps = {}) {
        this.isMobile = deps.isMobile ?? isMobileRuntime
        this.isAndroid = deps.isAndroid ?? isAndroidRuntime
        const readStorage = deps.readStorage ?? defaultReadStorage
        this.writeStorage = deps.writeStorage ?? defaultWriteStorage
        this.getDocumentHidden = deps.getDocumentHidden
            ?? (() => (typeof document !== 'undefined' ? document.hidden : false))
        this.subscribeLifecycle = deps.subscribeLifecycle ?? subscribeAndroidLifecycle
        this.setKeepScreenOnImpl = deps.setKeepScreenOn ?? setAndroidKeepScreenOn
        this.notifyPausedImpl = deps.notifyPaused ?? notifyAndroidGenerationPaused
        this.cancelAlertImpl = deps.cancelAlert ?? cancelAndroidGenerationAlert
        this.sendFallbackNotification = deps.sendFallbackNotification ?? sendSystemNotification
        this.state = rehydrateMobileForegroundState(readStorage())
    }

    getSnapshot = (): MobileForegroundState => this.state

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener)
        return () => {
            this.listeners.delete(listener)
        }
    }

    registerRunner(runner: RegisteredMobileRunner): () => void {
        this.runners.set(runner.path, runner)
        this.syncKeepScreenOn(false)
        return () => {
            if (this.runners.get(runner.path) === runner) {
                this.runners.delete(runner.path)
                this.syncKeepScreenOn(false)
            }
        }
    }

    setKeepScreenOnPreference(enabled: boolean): void {
        this.keepScreenOnSetting = enabled
        this.syncKeepScreenOn(false)
    }

    start(): () => void {
        if (this.started || !this.isMobile) return () => {}
        this.started = true
        const token = ++this.sessionToken

        if (typeof document !== 'undefined') {
            this.visibilityHandler = () => {
                if (this.getDocumentHidden()) {
                    this.onBackgroundSignal()
                } else {
                    this.onForegroundSignal()
                }
            }
            document.addEventListener('visibilitychange', this.visibilityHandler)
        }

        if (this.isAndroid) {
            void this.subscribeLifecycle(event => {
                if (!this.started || this.sessionToken !== token) return
                if (event.state === 'paused') {
                    this.onBackgroundSignal()
                } else if (event.state === 'resumed') {
                    this.onForegroundSignal()
                }
            }).then(unsub => {
                if (!this.started || this.sessionToken !== token) {
                    void unsub()
                } else {
                    this.unsubscribeNative = unsub
                }
            })
        }

        // Force-sync native keep-screen-on on start so WebView reloads cannot leave a stale flag.
        this.syncKeepScreenOn(true)
        return () => this.stop()
    }

    stop(): void {
        if (!this.started) return
        this.started = false
        this.sessionToken += 1
        if (this.visibilityHandler && typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', this.visibilityHandler)
            this.visibilityHandler = null
        }
        if (this.unsubscribeNative) {
            const unsub = this.unsubscribeNative
            this.unsubscribeNative = null
            void unsub()
        }
        if (this.isAndroid) {
            this.applyKeepScreenOn(false, true)
        }
    }

    canDispatchNewRequest(): boolean {
        return !this.isMobile || canDispatchMobileRequest(this.state)
    }

    /** Wraps native file pickers / external openers so transient hidden states do not pause generation. */
    async withSystemDialog<T>(work: () => Promise<T>): Promise<T> {
        this.setState(beginSystemDialog(this.state), false)
        try {
            return await work()
        } finally {
            const next = endSystemDialog(this.state)
            this.setState(next, false)
            if (next.systemDialogDepth === 0) {
                if (this.getDocumentHidden()) {
                    this.onBackgroundSignal()
                } else {
                    // Native onActivityPaused cleared FLAG_KEEP_SCREEN_ON while the picker was open.
                    this.syncKeepScreenOn(true)
                }
            }
        }
    }

    /**
     * Atomically checks and acquires the 1-image in-flight intent lock.
     * Returns `false` if the app is backgrounded, another intent is pending,
     * `outcome_unknown` is unacknowledged, or a background pause has not been dismissed.
     */
    tryBeginDispatchIntent(intent: PendingMobileRequestIntent): boolean {
        if (!this.isMobile) return true
        const { accepted, nextState } = tryBeginMobileDispatchIntent(this.state, intent)
        if (!accepted) return false
        this.setState(nextState, true)
        this.syncKeepScreenOn(false)
        return true
    }

    /** Convenience wrapper for callers that already checked `canDispatchNewRequest()`. */
    recordDispatchIntent(intent: PendingMobileRequestIntent): boolean {
        return this.tryBeginDispatchIntent(intent)
    }

    settleDispatchIntent(
        requestId: string,
        outcome: 'saved' | 'failed' | 'outcome_unknown' | 'cancelled',
    ): void {
        const next = settlePendingMobileIntent(this.state, requestId, outcome)
        this.setState(next, true)
        this.syncKeepScreenOn(false)
        if (!next.isForeground && (outcome === 'failed' || outcome === 'outcome_unknown')) {
            this.lastErrorNotifiedAtMs = Date.now()
            const progress = this.aggregateProgress()
            const spec = buildPauseNotificationSpec('error_paused', progress.done, progress.total, false)
            void this.deliverNotification(spec)
        }
    }

    notifyManualPause(): void {
        this.setState(recordManualPause(this.state), true)
        this.syncKeepScreenOn(false)
    }

    /** Clears `'manual'` pause when the user explicitly resumes or starts a new batch. */
    notifyManualResume(): void {
        this.setState(clearManualPause(this.state), true)
        this.syncKeepScreenOn(false)
    }

    notifyErrorPaused(doneCount: number, totalCount: number): void {
        this.syncKeepScreenOn(false)
        if (!this.isMobile || this.state.isForeground) return
        // Avoid duplicating an alert just emitted by `settleDispatchIntent('failed')`.
        if (Date.now() - this.lastErrorNotifiedAtMs < 1_500) return
        this.lastErrorNotifiedAtMs = Date.now()
        const spec = buildPauseNotificationSpec('error_paused', doneCount, totalCount, false)
        void this.deliverNotification(spec)
    }

    notifyGenerationCompleted(doneCount: number, totalCount: number): void {
        this.syncKeepScreenOn(false)
        if (!this.isMobile || this.state.isForeground) return
        const spec = buildPauseNotificationSpec('completed', doneCount, totalCount, false)
        void this.deliverNotification(spec)
    }

    dismissBanner(): void {
        this.setState(dismissReturnBanner(this.state), true)
    }

    hasResumablePausedRunner(): boolean {
        const paths = this.state.backgroundPause?.paths ?? []
        return paths.some(path => Boolean(this.runners.get(path)?.resume))
    }

    resumePausedRunners(): boolean {
        if (this.isMobile && !canResumeMobileFromBanner(this.state)) return false
        const paths = this.state.backgroundPause?.paths ?? []
        const resumable = paths
            .map(path => this.runners.get(path))
            .filter((runner): runner is RegisteredMobileRunner => Boolean(runner?.resume))

        // Dismiss banner & clear pause reason BEFORE calling runner.resume() so the
        // runner's immediate `canDispatchNewRequest()` check succeeds. Also dismiss
        // when no resumable runner exists (e.g., 1-shot Smart Tool) so pauseReason never locks.
        this.setState(dismissReturnBanner(this.state), true)
        for (const runner of resumable) {
            runner.resume?.()
        }
        this.syncKeepScreenOn(true)
        return resumable.length > 0
    }

    refreshKeepScreenOn(force = false): void {
        this.syncKeepScreenOn(force)
    }

    private onBackgroundSignal(): void {
        const activePaths: MobileGenerationPath[] = []
        let doneCount = 0
        let totalCount = 0
        for (const runner of this.runners.values()) {
            if (runner.isRunning()) {
                activePaths.push(runner.path)
                const progress = runner.getProgress()
                doneCount += progress.done
                totalCount += progress.total
            }
        }

        const { nextState, shouldPauseRunners, notification } = handleEnterBackground(this.state, {
            activePaths,
            doneCount,
            totalCount,
        })
        this.setState(nextState, true)
        this.syncKeepScreenOn(false)

        if (shouldPauseRunners) {
            for (const path of activePaths) {
                this.runners.get(path)?.pause()
            }
        }
        if (notification) {
            void this.deliverNotification(notification)
        }
    }

    private onForegroundSignal(): void {
        const next = handleReturnForeground(this.state)
        this.setState(next, true)
        // Native onActivityPaused unconditionally clears FLAG_KEEP_SCREEN_ON, so force resync on resume.
        this.syncKeepScreenOn(true)
        if (this.isAndroid) {
            void this.cancelAlertImpl()
        }
    }

    private aggregateProgress(): { readonly done: number; readonly total: number } {
        let done = 0
        let total = 0
        for (const runner of this.runners.values()) {
            const p = runner.getProgress()
            done += p.done
            total += p.total
        }
        return { done, total }
    }

    private syncKeepScreenOn(force: boolean): void {
        if (!this.isAndroid) return
        let hasActiveBatch = false
        for (const runner of this.runners.values()) {
            if (runner.isRunning()) {
                hasActiveBatch = true
                break
            }
        }
        const desired = shouldKeepMobileScreenOn(this.state, this.keepScreenOnSetting, hasActiveBatch)
        this.applyKeepScreenOn(desired, force)
    }

    private applyKeepScreenOn(desired: boolean, force: boolean): void {
        if (!force && desired === this.lastKeepScreenOnApplied) return
        const seq = ++this.keepScreenOnSeq
        void this.setKeepScreenOnImpl(desired)
            .then(applied => {
                if (seq === this.keepScreenOnSeq && applied) {
                    this.lastKeepScreenOnApplied = desired
                }
            })
            .catch(() => {
                // Leave lastKeepScreenOnApplied unchanged so the next sync retries.
            })
    }

    private async deliverNotification(spec: MobilePauseNotificationSpec): Promise<void> {
        if (this.isAndroid) {
            try {
                const res = await this.notifyPausedImpl(spec)
                if (res.delivered) {
                    this.setState(setNotificationPermissionRequired(this.state, false), false)
                    return
                }
                if (res.permissionRequired) {
                    this.setState(setNotificationPermissionRequired(this.state, true), false)
                    return
                }
            } catch {
                // Fall through to Web Notification fallback below.
            }
        }
        await this.sendFallbackNotification(spec.title, spec.body)
    }

    private setState(next: MobileForegroundState, persist: boolean): void {
        if (next === this.state) return
        this.state = next
        if (persist) this.writeStorage(serializeMobileForegroundState(next))
        for (const listener of this.listeners) {
            listener()
        }
    }
}

export const mobileForegroundCoordinator = new MobileForegroundCoordinator()
