/**
 * Pure foreground-only mobile generation coordinator state machine (Phase 13, Decision 31).
 *
 * Covers ALL 4 generation paths (production queue, single scene, smart tools, style lab):
 * - Persists pause reason (`background` | `error`) and in-flight 1-image intent via best-effort
 *   synchronous storage so returning from background or restarting after an OS process kill
 *   avoids overlapping requests and blocks automatic retries of uncertain paid calls.
 * - Ignores transient hidden states while an app-initiated system dialog (file picker /
 *   external opener) is open, with visibility re-checked once the dialog closes.
 * - Distinguishes `outcome_unknown` from normal background pause so uncertain paid calls
 *   are not auto-retried and always surface a visible confirmation banner.
 */

export type MobileGenerationPath = 'production' | 'single' | 'smart-tools' | 'style-lab'
export type MobilePauseReason = 'none' | 'manual' | 'background' | 'error'

const VALID_PATHS: ReadonlySet<string> = new Set<MobileGenerationPath>([
    'production',
    'single',
    'smart-tools',
    'style-lab',
])

export interface PendingMobileRequestIntent {
    readonly requestId: string
    readonly path: MobileGenerationPath
    readonly label: string
    readonly startedAtMs: number
}

export interface BackgroundPauseSummary {
    readonly pausedAtMs: number
    readonly paths: readonly MobileGenerationPath[]
    readonly doneCount: number
    readonly totalCount: number
    readonly drainingInFlight: boolean
}

export interface MobileForegroundState {
    readonly isForeground: boolean
    readonly systemDialogDepth: number
    readonly pauseReason: MobilePauseReason
    readonly pendingIntent: PendingMobileRequestIntent | null
    readonly outcomeUnknownIntent: PendingMobileRequestIntent | null
    readonly backgroundPause: BackgroundPauseSummary | null
    readonly returnBannerVisible: boolean
    readonly notificationPermissionRequired: boolean
}

export interface MobilePauseNotificationSpec {
    readonly kind: 'background_paused' | 'error_paused' | 'completed'
    readonly title: string
    readonly body: string
    readonly doneCount: number
    readonly totalCount: number
}

export const MOBILE_FOREGROUND_STORAGE_KEY = 'nai-blue-mobile-foreground-guard-v1'

export const MOBILE_FOREGROUND_COPY = Object.freeze({
    startBannerTitle: '앱이 화면에 열려 있는 동안에만 생성해요',
    startBannerBody:
        '화면을 끄거나 다른 앱으로 전환하면 지금 생성 중인 1장까지 저장한 뒤 안전하게 멈춥니다.',
    returnBannerTitle: '앱이 백그라운드로 이동해 생성이 멈췄어요',
    returnBannerUnknownTitle: '응답이 끊겨 생성 결과 확인이 필요해요',
    returnBannerUnknownBody:
        '중복 과금을 막기 위해 자동으로 다시 보내지 않았어요. Anlas 잔액과 저장 폴더를 먼저 확인해 주세요.',
    notificationPermissionHint:
        'Android 알림 권한이 꺼져 있어 백그라운드 멈춤 알림을 띄우지 못했어요. 기기 설정에서 NAI Blue 알림을 허용해 주세요.',
    resumeButton: '이어서 생성',
})

export function createInitialMobileForegroundState(): MobileForegroundState {
    return {
        isForeground: true,
        systemDialogDepth: 0,
        pauseReason: 'none',
        pendingIntent: null,
        outcomeUnknownIntent: null,
        backgroundPause: null,
        returnBannerVisible: false,
        notificationPermissionRequired: false,
    }
}

/**
 * True only when the app is visible, no 1-image request is still in flight,
 * no unverified `outcome_unknown` awaits user confirmation, and no background-pause
 * banner is still blocking automatic dispatch.
 */
export function canDispatchMobileRequest(state: MobileForegroundState): boolean {
    return (
        state.isForeground
        && state.pendingIntent === null
        && state.outcomeUnknownIntent === null
        && state.pauseReason !== 'background'
    )
}

/** True when the user can explicitly tap `[이어서 생성]` on the return banner. */
export function canResumeMobileFromBanner(state: MobileForegroundState): boolean {
    return (
        state.isForeground
        && state.pendingIntent === null
        && state.outcomeUnknownIntent === null
    )
}

/**
 * Screen stays awake ONLY while user setting is ON, app is foreground, and either an
 * active generation run or the final draining 1-image request is still in progress.
 */
export function shouldKeepMobileScreenOn(
    state: MobileForegroundState,
    keepScreenOnSetting: boolean,
    hasActiveBatch: boolean,
): boolean {
    if (!keepScreenOnSetting || !state.isForeground) return false
    return hasActiveBatch || state.pendingIntent !== null
}

export function beginSystemDialog(state: MobileForegroundState): MobileForegroundState {
    return { ...state, systemDialogDepth: state.systemDialogDepth + 1 }
}

export function endSystemDialog(state: MobileForegroundState): MobileForegroundState {
    return { ...state, systemDialogDepth: Math.max(0, state.systemDialogDepth - 1) }
}

export function clearManualPause(state: MobileForegroundState): MobileForegroundState {
    if (state.pauseReason !== 'manual') return state
    return { ...state, pauseReason: 'none' }
}

/**
 * Atomically enforces the 1-image intent lock: rejects overlapping dispatches,
 * background dispatches, or dispatches while `outcome_unknown` is unacknowledged.
 * Starting a valid new dispatch clears any prior `'manual'` or `'error'` pause reason.
 */
export function tryBeginMobileDispatchIntent(
    state: MobileForegroundState,
    intent: PendingMobileRequestIntent,
): { readonly accepted: boolean; readonly nextState: MobileForegroundState } {
    if (!canDispatchMobileRequest(state)) {
        return { accepted: false, nextState: state }
    }
    return {
        accepted: true,
        nextState: {
            ...state,
            pendingIntent: intent,
            pauseReason: 'none',
            backgroundPause: null,
            returnBannerVisible: false,
        },
    }
}

export function recordPendingMobileIntent(
    state: MobileForegroundState,
    intent: PendingMobileRequestIntent,
): MobileForegroundState {
    return tryBeginMobileDispatchIntent(state, intent).nextState
}

export function settlePendingMobileIntent(
    state: MobileForegroundState,
    requestId: string,
    outcome: 'saved' | 'failed' | 'outcome_unknown' | 'cancelled',
): MobileForegroundState {
    if (!state.pendingIntent || state.pendingIntent.requestId !== requestId) {
        return state
    }
    const settled = state.pendingIntent
    const nextBackgroundPause = state.backgroundPause
        ? {
            ...state.backgroundPause,
            drainingInFlight: false,
            doneCount: outcome === 'saved'
                ? state.backgroundPause.doneCount + 1
                : state.backgroundPause.doneCount,
        }
        : null
    const isUnknown = outcome === 'outcome_unknown'
    return {
        ...state,
        pendingIntent: null,
        outcomeUnknownIntent: isUnknown ? settled : state.outcomeUnknownIntent,
        pauseReason: outcome === 'failed' || isUnknown
            ? 'error'
            : state.pauseReason,
        backgroundPause: nextBackgroundPause,
        returnBannerVisible: isUnknown ? true : state.returnBannerVisible,
    }
}

export function recordManualPause(state: MobileForegroundState): MobileForegroundState {
    return {
        ...state,
        pauseReason: 'manual',
        backgroundPause: null,
        returnBannerVisible: false,
    }
}

export function setNotificationPermissionRequired(
    state: MobileForegroundState,
    required: boolean,
): MobileForegroundState {
    if (state.notificationPermissionRequired === required) return state
    return { ...state, notificationPermissionRequired: required }
}

export function handleEnterBackground(
    state: MobileForegroundState,
    params: {
        readonly activePaths: readonly MobileGenerationPath[]
        readonly doneCount: number
        readonly totalCount: number
        readonly nowMs?: number
    },
): {
    readonly nextState: MobileForegroundState
    readonly shouldPauseRunners: boolean
    readonly notification: MobilePauseNotificationSpec | null
} {
    // Ignore transient hidden events caused by an app-owned file picker or external opener.
    if (state.systemDialogDepth > 0) {
        return { nextState: state, shouldPauseRunners: false, notification: null }
    }
    // Idempotent: duplicate signals (visibilitychange + native onStop) must not overwrite summary.
    if (!state.isForeground) {
        return { nextState: state, shouldPauseRunners: false, notification: null }
    }

    const activeSet = new Set<MobileGenerationPath>(params.activePaths)
    if (state.pendingIntent) {
        activeSet.add(state.pendingIntent.path)
    }
    const activeList = Array.from(activeSet)
    const hasWork = activeList.length > 0

    if (!hasWork || state.pauseReason === 'manual') {
        return {
            nextState: { ...state, isForeground: false },
            shouldPauseRunners: false,
            notification: null,
        }
    }

    const drainingInFlight = state.pendingIntent !== null
    const summary: BackgroundPauseSummary = {
        pausedAtMs: params.nowMs ?? Date.now(),
        paths: activeList,
        doneCount: Math.max(0, Math.floor(params.doneCount)),
        totalCount: Math.max(0, Math.floor(params.totalCount)),
        drainingInFlight,
    }

    const nextState: MobileForegroundState = {
        ...state,
        isForeground: false,
        pauseReason: 'background',
        backgroundPause: summary,
        returnBannerVisible: true,
    }

    return {
        nextState,
        shouldPauseRunners: true,
        notification: buildPauseNotificationSpec('background_paused', summary.doneCount, summary.totalCount, drainingInFlight),
    }
}

export function handleReturnForeground(state: MobileForegroundState): MobileForegroundState {
    return {
        ...state,
        isForeground: true,
        returnBannerVisible:
            state.pauseReason === 'background'
            || state.outcomeUnknownIntent !== null
            || state.returnBannerVisible,
    }
}

export function dismissReturnBanner(state: MobileForegroundState): MobileForegroundState {
    return {
        ...state,
        returnBannerVisible: false,
        outcomeUnknownIntent: null,
        pauseReason: state.pauseReason === 'background' || state.pauseReason === 'error'
            ? 'none'
            : state.pauseReason,
        backgroundPause: null,
    }
}

function parsePendingIntent(raw: unknown): PendingMobileRequestIntent | null {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as Record<string, unknown>
    if (
        typeof obj.requestId !== 'string' || obj.requestId.length === 0
        || typeof obj.path !== 'string' || !VALID_PATHS.has(obj.path)
        || typeof obj.label !== 'string'
        || typeof obj.startedAtMs !== 'number' || !Number.isFinite(obj.startedAtMs)
    ) {
        return null
    }
    return {
        requestId: obj.requestId,
        path: obj.path as MobileGenerationPath,
        label: obj.label,
        startedAtMs: obj.startedAtMs,
    }
}

function parseBackgroundPause(raw: unknown): BackgroundPauseSummary | null {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as Record<string, unknown>
    if (
        typeof obj.pausedAtMs !== 'number' || !Number.isFinite(obj.pausedAtMs)
        || !Array.isArray(obj.paths)
        || typeof obj.doneCount !== 'number' || !Number.isFinite(obj.doneCount)
        || typeof obj.totalCount !== 'number' || !Number.isFinite(obj.totalCount)
        || typeof obj.drainingInFlight !== 'boolean'
    ) {
        return null
    }
    const paths = obj.paths.filter((p): p is MobileGenerationPath => typeof p === 'string' && VALID_PATHS.has(p))
    return {
        pausedAtMs: obj.pausedAtMs,
        paths,
        doneCount: Math.max(0, Math.floor(obj.doneCount)),
        totalCount: Math.max(0, Math.floor(obj.totalCount)),
        drainingInFlight: obj.drainingInFlight,
    }
}

/**
 * Rehydrates persisted state after an OS process kill: any leftover `pendingIntent`
 * is promoted to `outcomeUnknownIntent` so the app avoids auto-resending a possibly-billed shot.
 * Stale `'manual'` pause flags are cleared on cold start so background guarding stays active.
 */
export function rehydrateMobileForegroundState(rawJson: string | null): MobileForegroundState {
    const initial = createInitialMobileForegroundState()
    if (!rawJson) return initial
    try {
        const parsed = JSON.parse(rawJson) as unknown
        if (!parsed || typeof parsed !== 'object') return initial
        const obj = parsed as Record<string, unknown>
        const leftoverPending = parsePendingIntent(obj.pendingIntent)
        const storedUnknown = parsePendingIntent(obj.outcomeUnknownIntent)
        const outcomeUnknown = leftoverPending ?? storedUnknown
        const backgroundPause = parseBackgroundPause(obj.backgroundPause)
        const pauseReason: MobilePauseReason = outcomeUnknown
            ? 'error'
            : obj.pauseReason === 'background'
                ? 'background'
                : obj.pauseReason === 'error'
                    ? 'error'
                    : 'none'
        return {
            isForeground: true,
            systemDialogDepth: 0,
            pauseReason,
            pendingIntent: null,
            outcomeUnknownIntent: outcomeUnknown,
            backgroundPause,
            returnBannerVisible: pauseReason === 'background' || outcomeUnknown !== null,
            notificationPermissionRequired: false,
        }
    } catch {
        return initial
    }
}

export function serializeMobileForegroundState(state: MobileForegroundState): string {
    return JSON.stringify({
        pauseReason: state.pauseReason,
        pendingIntent: state.pendingIntent,
        outcomeUnknownIntent: state.outcomeUnknownIntent,
        backgroundPause: state.backgroundPause,
    })
}

export function buildPauseNotificationSpec(
    kind: 'background_paused' | 'error_paused' | 'completed',
    doneCount: number,
    totalCount: number,
    drainingInFlight = false,
): MobilePauseNotificationSpec {
    const safeDone = Math.max(0, Math.floor(doneCount))
    const safeTotal = Math.max(0, Math.floor(totalCount))
    const progress = safeTotal > 0 ? `${safeDone} / ${safeTotal}장 완료` : `${safeDone}장 완료`
    if (kind === 'completed') {
        return {
            kind,
            title: '이미지 생성을 마쳤어요',
            body: `${progress}\n앱을 열어 결과를 확인해 주세요.`,
            doneCount: safeDone,
            totalCount: safeTotal,
        }
    }
    if (kind === 'error_paused') {
        return {
            kind,
            title: '오류로 이미지 생성이 멈췄어요',
            body: `${progress}\n앱을 열어 원인과 해결 방법을 확인해 주세요.`,
            doneCount: safeDone,
            totalCount: safeTotal,
        }
    }
    return {
        kind,
        title: '생성이 일시정지됐어요',
        body: drainingInFlight
            ? `${progress} · 진행 중인 1장을 마친 뒤 멈춥니다.\n앱을 열어 이어서 생성할 수 있어요.`
            : `${progress}\n앱을 열어 이어서 생성할 수 있어요.`,
        doneCount: safeDone,
        totalCount: safeTotal,
    }
}
