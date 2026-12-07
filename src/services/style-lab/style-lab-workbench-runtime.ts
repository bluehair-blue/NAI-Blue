/**
 * Module-owned Phase 10 Style Lab workbench runtime.
 *
 * Lives outside React trees so navigating away NEVER aborts an in-flight sample render
 * (Decision 10), owns the 50-round Duel Undo stack with serialized compensating preference
 * events, runs sequential 1-by-1 durable queue sampling with one shared batch seed/context
 * and strict re-verified Anlas consent, and isolates `?backend=mock` from real IndexedDB.
 */

import { hashCanonicalValue } from '@/domain/composition/canonical-serialize'
import {
    ANLAS_COST_ESTIMATOR_VERSION,
    type AnlasCostConsentSnapshot,
    type AnlasPricingBasis,
} from '@/domain/queue/anlas-cost-consent'
import {
    createStylePreferenceEvent,
    type StyleEvaluationContext,
} from '@/domain/style-lab'
import {
    buildComboDisplayNumbers,
    hasComboSample,
    makeDuelPairKey,
    selectDuelPair,
    selectUpcomingDuelPair,
    STYLE_LAB_MAX_DUEL_UNDO,
    type DuelCombatantSnapshot,
    type DuelUndoEntry,
    type DuelVoteValue,
    type StyleLabPickFilter,
    type StyleLabStepId,
} from '@/domain/style-lab/workbench-workflow'
import {
    calculateGenerationParamsAnlasCost,
    resolveAnlasPricingBasis,
} from '@/lib/anlas-calculator'
import { buildStyleLabPrompt, formatWeightedPromptTags } from '@/lib/style-lab'
import {
    createSampleSettingsSnapshotFromWorkbench,
    type StyleLabSampleSettingsSnapshot,
} from '@/lib/style-lab/sample-settings-snapshot'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import {
    recordArenaSkip,
    recordArenaTie,
    recordArenaWin,
} from '@/application/style-lab/record-preference'
import { getRuntimeQueueRepository } from '@/services/queue/indexeddb-queue-repository'
import { getRuntimeDurableQueueCoordinator } from '@/services/queue/runtime'
import { mobileForegroundCoordinator } from '@/services/mobile/mobile-foreground-coordinator'
import { captureCurrentStyleEvaluationContext } from '@/services/style-lab/capture-evaluation-context'
import { getStyleLabRepository } from '@/services/style-lab/indexeddb-style-lab-repository'
import {
    enqueueStyleLabPreviewJobs,
    reconcileStyleLabRenderReservations,
} from '@/services/style-lab/style-lab-queue-adapter'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useStyleLabStore, type StyleCombination } from '@/stores/style-lab-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

export interface StyleLabNotice {
    readonly title: string
    readonly description?: string
    readonly variant?: 'default' | 'destructive' | 'success'
    readonly undoLabel?: string
    readonly onUndo?: () => void
}

export interface PendingStyleLabSampleConsent {
    readonly count: number
    readonly perImageAnlas: number
    readonly totalAnlas: number
    readonly pricingBasis: AnlasPricingBasis
    readonly model: string
    readonly width: number
    readonly height: number
    readonly steps: number
    readonly settingsHash: string
    readonly comboIds: readonly string[]
    readonly maxCount?: number
}

export interface StyleLabWorkbenchSnapshot {
    readonly step: StyleLabStepId
    readonly selectedComboId: string | null
    readonly filter: StyleLabPickFilter
    readonly helpOpen: boolean
    readonly duelPair: readonly [string, string] | null
    readonly nextDuelPair: readonly [string, string] | null
    readonly lastDuelEntry: DuelUndoEntry | null
    readonly canUndoDuel: boolean
    readonly sampling: boolean
    readonly stopping: boolean
    readonly samplingTotal: number
    readonly samplingDone: number
    readonly samplingFailed: number
    readonly activeSampleComboId: string | null
    readonly pendingConsent: PendingStyleLabSampleConsent | null
    readonly version: number
}

interface InternalDuelUndoEntry {
    readonly pair: readonly [string, string]
    readonly result: DuelVoteValue
    readonly before: readonly [DuelCombatantSnapshot, DuelCombatantSnapshot]
    readonly previousComboId: string | null
    readonly previousLastPair: readonly string[]
    readonly isMockMode: boolean
    preferenceEventId: string | null
    contextId: string | null
    persistPromise: Promise<void>
}

const TERMINAL_JOB_STATES = new Set(['succeeded', 'failed', 'cancelled', 'skipped'])
const JOB_WAIT_TIMEOUT_MS = 5 * 60_000

function nativeAssetsSupported(): boolean {
    return isDesktopRuntime || isMobileRuntime
}

function makeMockSampleSvgDataUrl(label: string, tagsText: string, seed: number): string {
    const hash = Math.abs(seed * 137) % 360
    const hue2 = (hash + 48) % 360
    const safeTitle = label.replace(/[<>&"]/g, '')
    const safeTags = tagsText.slice(0, 48).replace(/[<>&"]/g, '')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="640" viewBox="0 0 512 640"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="oklch(0.34 0.12 ${hash})"/><stop offset="100%" stop-color="oklch(0.22 0.09 ${hue2})"/></linearGradient></defs><rect width="512" height="640" fill="url(#g)"/><circle cx="256" cy="240" r="126" fill="oklch(0.72 0.15 ${hash})" fill-opacity="0.30"/><circle cx="220" cy="210" r="66" fill="oklch(0.82 0.14 ${hue2})" fill-opacity="0.36"/><rect x="24" y="486" width="464" height="126" rx="14" fill="oklch(0.14 0.02 250 / 0.80)"/><text x="44" y="532" fill="oklch(0.96 0.01 250)" font-family="sans-serif" font-size="24" font-weight="700">${safeTitle}</text><text x="44" y="566" fill="oklch(0.82 0.05 245)" font-family="sans-serif" font-size="14">${safeTags}</text><text x="44" y="594" fill="oklch(0.70 0.09 245)" font-family="monospace" font-size="13">seed ${seed}</text></svg>`
    const bytes = new TextEncoder().encode(svg)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i])
    return `data:image/svg+xml;base64,${btoa(bin)}`
}

function captureCombatant(combo: StyleCombination): DuelCombatantSnapshot {
    return {
        id: combo.id,
        elo: combo.elo,
        legacyElo: combo.legacyElo,
        wins: combo.wins,
        losses: combo.losses,
        ties: combo.ties,
        battles: combo.battles,
        legacyBattles: combo.legacyBattles,
        updatedAt: combo.updatedAt,
    }
}

class StyleLabWorkbenchRuntime {
    private step: StyleLabStepId = 'duel'
    private selectedComboId: string | null = null
    private filter: StyleLabPickFilter = 'all'
    private helpOpen = false

    private duelPair: readonly [string, string] | null = null
    private nextDuelPair: readonly [string, string] | null = null
    private lastDuelPair: readonly string[] = []
    private duelUndoStack: InternalDuelUndoEntry[] = []
    private readonly pairHistory = new Map<string, number>()
    private prefWriteChain: Promise<void> = Promise.resolve()

    private sampling = false
    private stopping = false
    private samplingTotal = 0
    private samplingDone = 0
    private samplingFailed = 0
    private activeSampleComboId: string | null = null
    private activeJobId: string | null = null
    private activeRunToken = 0
    private delayWakeResolve: (() => void) | null = null
    private pendingConsent: PendingStyleLabSampleConsent | null = null
    private pausedSamplingResume: {
        readonly isMockMode: boolean
        readonly comboIds: readonly string[]
        readonly settings: StyleLabSampleSettingsSnapshot
        readonly pricingBasis: AnlasPricingBasis
        readonly perImageAnlas: number
        readonly approvedTotalAnlas: number
    } | null = null

    private version = 0
    private cachedSnapshot: StyleLabWorkbenchSnapshot | null = null
    private readonly listeners = new Set<() => void>()
    private readonly noticeListeners = new Set<(notice: StyleLabNotice) => void>()

    constructor() {
        // Invalidate pending Anlas consent and refresh duel pairs whenever combinations,
        // template, shared workbench settings, base/UC prompts, or auth tiers change.
        useStyleLabStore.subscribe((state, prev) => {
            let needsEmit = false
            if (
                this.pendingConsent
                && (state.settings.promptTemplate !== prev.settings.promptTemplate
                    || state.combinations !== prev.combinations)
            ) {
                this.pendingConsent = null
                needsEmit = true
            }
            if (state.combinations !== prev.combinations) {
                this.cachedSnapshot = null
                if (this.reconcileDuelPairs(state.combinations)) {
                    needsEmit = true
                }
            }
            if (needsEmit) this.emit()
        })
        useWorkbenchDataStore.subscribe((state, prev) => {
            if (
                this.pendingConsent
                && (state.state.shared !== prev.state.shared
                    || state.state.uc !== prev.state.uc
                    || state.state.base !== prev.state.base)
            ) {
                this.pendingConsent = null
                this.emit()
            }
        })
        useAuthStore.subscribe((state, prev) => {
            if (
                this.pendingConsent
                && (state.tier !== prev.tier
                    || state.tier2 !== prev.tier2
                    || state.slot1Enabled !== prev.slot1Enabled
                    || state.slot2Enabled !== prev.slot2Enabled
                    || state.opusUsage !== prev.opusUsage
                    || state.opusUsage2 !== prev.opusUsage2
                    || state.token !== prev.token
                    || state.token2 !== prev.token2)
            ) {
                this.pendingConsent = null
                this.emit()
            }
        })

        if (isMobileRuntime) {
            mobileForegroundCoordinator.registerRunner({
                path: 'style-lab',
                isRunning: () => this.sampling && !this.stopping,
                getProgress: () => ({
                    done: this.samplingDone,
                    total: this.samplingTotal,
                }),
                pause: () => {
                    void this.stopSampling({ reason: 'background' })
                },
                resume: () => {
                    void this.resumeBackgroundPausedSampling()
                },
            })
        }
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    subscribeNotices = (listener: (notice: StyleLabNotice) => void): (() => void) => {
        this.noticeListeners.add(listener)
        return () => { this.noticeListeners.delete(listener) }
    }

    private emit(): void {
        this.version += 1
        this.cachedSnapshot = null
        for (const listener of this.listeners) {
            try { listener() } catch { /* isolate UI listeners */ }
        }
    }

    notify(notice: StyleLabNotice): void {
        for (const listener of this.noticeListeners) {
            try { listener(notice) } catch { /* non-fatal */ }
        }
    }

    getSnapshot = (): StyleLabWorkbenchSnapshot => {
        if (this.cachedSnapshot) return this.cachedSnapshot
        const combos = useStyleLabStore.getState().combinations
        this.ensureDuelPairs(combos)
        const topUndo = this.duelUndoStack.length > 0
            ? this.duelUndoStack[this.duelUndoStack.length - 1]
            : null
        this.cachedSnapshot = {
            step: this.step,
            selectedComboId: this.selectedComboId,
            filter: this.filter,
            helpOpen: this.helpOpen,
            duelPair: this.duelPair,
            nextDuelPair: this.nextDuelPair,
            lastDuelEntry: topUndo
                ? {
                    pair: topUndo.pair,
                    result: topUndo.result,
                    before: topUndo.before,
                    previousComboId: topUndo.previousComboId,
                    previousLastPair: topUndo.previousLastPair,
                    preferenceEventId: topUndo.preferenceEventId,
                    contextId: topUndo.contextId,
                }
                : null,
            canUndoDuel: this.duelUndoStack.length > 0,
            sampling: this.sampling,
            stopping: this.stopping,
            samplingTotal: this.samplingTotal,
            samplingDone: this.samplingDone,
            samplingFailed: this.samplingFailed,
            activeSampleComboId: this.activeSampleComboId,
            pendingConsent: this.pendingConsent,
            version: this.version,
        }
        return this.cachedSnapshot
    }

    private isUsablePair(
        pair: readonly [string, string] | null,
        byId: ReadonlyMap<string, StyleCombination>,
    ): boolean {
        if (!pair) return false
        const left = byId.get(pair[0])
        const right = byId.get(pair[1])
        const nativeOk = nativeAssetsSupported()
        return Boolean(
            left
            && right
            && left.id !== right.id
            && hasComboSample(left, nativeOk)
            && hasComboSample(right, nativeOk),
        )
    }

    private ensureDuelPairs(combos: readonly StyleCombination[]): void {
        const byId = new Map(combos.map(c => [c.id, c]))
        const opts = { nativeAssetSupported: nativeAssetsSupported(), pairHistory: this.pairHistory }
        if (!this.isUsablePair(this.duelPair, byId)) {
            this.duelPair = this.isUsablePair(this.nextDuelPair, byId)
                ? this.nextDuelPair
                : selectDuelPair(combos, [], this.lastDuelPair, opts)
            this.nextDuelPair = null
        }
        if (this.duelPair) {
            const overlapsCurrent = this.nextDuelPair?.some(id => this.duelPair!.includes(id)) ?? false
            if (!this.isUsablePair(this.nextDuelPair, byId) || overlapsCurrent) {
                this.nextDuelPair = selectUpcomingDuelPair(combos, this.duelPair, this.lastDuelPair, opts)
            }
        } else {
            this.nextDuelPair = null
        }
    }

    private reconcileDuelPairs(combos: readonly StyleCombination[]): boolean {
        const byId = new Map(combos.map(c => [c.id, c]))
        let changed = false
        if (this.duelPair && !this.isUsablePair(this.duelPair, byId)) {
            this.duelPair = null
            changed = true
        }
        if (this.nextDuelPair && !this.isUsablePair(this.nextDuelPair, byId)) {
            this.nextDuelPair = null
            changed = true
        }
        if (this.selectedComboId && !byId.has(this.selectedComboId)) {
            this.selectedComboId = combos[0]?.id ?? null
            changed = true
        }
        return changed
    }

    // ---- Navigation & selection ----

    setStep(step: StyleLabStepId): void {
        if (this.step === step && !this.helpOpen) return
        this.step = step
        this.helpOpen = false
        this.emit()
    }

    selectCombo(comboId: string | null): void {
        if (this.selectedComboId === comboId) return
        this.selectedComboId = comboId
        this.emit()
    }

    setFilter(filter: StyleLabPickFilter): void {
        if (this.filter === filter) return
        this.filter = filter
        this.emit()
    }

    cycleFilter(): void {
        const order: readonly StyleLabPickFilter[] = ['all', 'favorite', 'fresh']
        const idx = order.indexOf(this.filter)
        this.filter = order[(idx + 1) % order.length]
        this.emit()
    }

    toggleHelp(): void {
        this.helpOpen = !this.helpOpen
        this.emit()
    }

    closeHelp(): boolean {
        if (!this.helpOpen) return false
        this.helpOpen = false
        this.emit()
        return true
    }

    clearDuelHistory(): void {
        this.duelUndoStack = []
        this.duelPair = null
        this.nextDuelPair = null
        this.lastDuelPair = []
        this.pairHistory.clear()
        this.emit()
    }

    // ---- Duel voting & 50-round Undo ----

    voteDuel(result: DuelVoteValue, isMockMode = false): boolean {
        const store = useStyleLabStore.getState()
        this.ensureDuelPairs(store.combinations)
        if (!this.duelPair) return false

        const [leftId, rightId] = this.duelPair
        const left = store.combinations.find(c => c.id === leftId)
        const right = store.combinations.find(c => c.id === rightId)
        if (!left || !right) return false

        const before: readonly [DuelCombatantSnapshot, DuelCombatantSnapshot] = [
            captureCombatant(left),
            captureCombatant(right),
        ]
        // Capture pre-battle candidate list so preference-model persistence never double-counts live Elo.
        const preBattleCandidates = store.combinations.map(c => ({
            id: c.id,
            elo: c.elo,
            legacyElo: c.legacyElo,
            battles: c.battles,
            legacyBattles: c.legacyBattles,
            wins: c.wins,
            losses: c.losses,
            ties: c.ties,
            favorite: c.favorite,
            legacyFavorite: c.legacyFavorite,
        }))
        const previousComboId = this.selectedComboId
        const previousLastPair = [...this.lastDuelPair]

        // Apply rating update immediately in Zustand store
        if (result === 1) {
            store.recordBattle(left.id, right.id)
            this.selectedComboId = left.id
        } else if (result === 0) {
            store.recordBattle(right.id, left.id)
            this.selectedComboId = right.id
        } else if (result === 0.5) {
            store.recordBattleTie(left.id, right.id)
            this.selectedComboId = left.id
        }

        const pairKey = makeDuelPairKey(left.id, right.id)
        this.pairHistory.set(pairKey, (this.pairHistory.get(pairKey) ?? 0) + 1)

        const undoEntry: InternalDuelUndoEntry = {
            pair: [left.id, right.id],
            result,
            before,
            previousComboId,
            previousLastPair,
            isMockMode,
            preferenceEventId: null,
            contextId: null,
            persistPromise: Promise.resolve(),
        }
        this.duelUndoStack.push(undoEntry)
        if (this.duelUndoStack.length > STYLE_LAB_MAX_DUEL_UNDO) {
            this.duelUndoStack.shift()
        }

        // Advance duel pair cleanly:
        // Promote nextDuelPair unless it has already been played while unmet pairs exist
        // (prevents 4-combination labs from oscillating A-B <-> C-D forever).
        const updatedCombos = useStyleLabStore.getState().combinations
        this.lastDuelPair = [left.id, right.id]
        const byId = new Map(updatedCombos.map(c => [c.id, c]))
        const opts = { nativeAssetSupported: nativeAssetsSupported(), pairHistory: this.pairHistory }
        const freshPick = selectDuelPair(updatedCombos, [], this.lastDuelPair, opts)
        const nextMeetings = this.nextDuelPair
            ? (this.pairHistory.get(makeDuelPairKey(this.nextDuelPair[0], this.nextDuelPair[1])) ?? 0)
            : Number.POSITIVE_INFINITY
        const freshMeetings = freshPick
            ? (this.pairHistory.get(makeDuelPairKey(freshPick[0], freshPick[1])) ?? 0)
            : Number.POSITIVE_INFINITY

        this.duelPair = this.isUsablePair(this.nextDuelPair, byId) && nextMeetings <= freshMeetings
            ? this.nextDuelPair
            : freshPick
        this.nextDuelPair = selectUpcomingDuelPair(updatedCombos, this.duelPair, this.lastDuelPair, opts)
        this.emit()

        // Persist preference event sequentially (skipped in mock mode to keep real IndexedDB clean).
        if (!isMockMode) {
            const p = this.prefWriteChain.then(() =>
                this.persistDuelPreferenceEvent(left, right, result, preBattleCandidates, undoEntry),
            )
            undoEntry.persistPromise = p
            this.prefWriteChain = p.catch(() => undefined)
        }
        return true
    }

    private async persistDuelPreferenceEvent(
        left: StyleCombination,
        right: StyleCombination,
        result: DuelVoteValue,
        candidates: readonly {
            readonly id: string
            readonly elo: number
            readonly legacyElo: number
            readonly battles: number
            readonly legacyBattles: number
            readonly wins: number
            readonly losses: number
            readonly ties: number
            readonly favorite: boolean
            readonly legacyFavorite: boolean
        }[],
        undoEntry: InternalDuelUndoEntry,
    ): Promise<void> {
        try {
            const repository = getStyleLabRepository()
            const sharedContextId = left.previewContextId && left.previewContextId === right.previewContextId
                ? left.previewContextId
                : null
            let context: StyleEvaluationContext | undefined
            if (sharedContextId) {
                const existing = await repository.listEvaluationContexts()
                context = existing.find(c => c.id === sharedContextId)
            }
            if (!context) {
                const sampleSettings = createSampleSettingsSnapshotFromWorkbench(
                    useWorkbenchDataStore.getState().state,
                    useStyleLabStore.getState().settings.promptTemplate,
                )
                context = captureCurrentStyleEvaluationContext(
                    [left.previewSeed ?? right.previewSeed ?? 1],
                    Date.now(),
                    sampleSettings,
                )
            }
            const res = result === 1
                ? await recordArenaWin({ candidates: [...candidates], context, repository, winnerId: left.id, loserId: right.id })
                : result === 0
                    ? await recordArenaWin({ candidates: [...candidates], context, repository, winnerId: right.id, loserId: left.id })
                    : result === 0.5
                        ? await recordArenaTie({ candidates: [...candidates], context, repository, leftId: left.id, rightId: right.id })
                        : await recordArenaSkip({ candidates: [...candidates], context, repository, leftId: left.id, rightId: right.id })
            undoEntry.preferenceEventId = res.event.id
            undoEntry.contextId = context.id
        } catch {
            // Non-fatal in test environments without IndexedDB
        }
    }

    undoLastDuel(): boolean {
        const entry = this.duelUndoStack.pop()
        if (!entry) return false

        const store = useStyleLabStore.getState()
        const leftExists = store.combinations.some(c => c.id === entry.pair[0])
        const rightExists = store.combinations.some(c => c.id === entry.pair[1])
        if (!leftExists || !rightExists) {
            this.duelUndoStack = []
            this.emit()
            return false
        }

        // Restore exact Elo, legacyElo, wins, losses, ties, battles, legacyBattles, updatedAt
        store.restoreBattleSnapshot(entry.before)
        this.selectedComboId = entry.previousComboId

        // Decrement pair history count for the undone round
        const pairKey = makeDuelPairKey(entry.pair[0], entry.pair[1])
        const prevCount = this.pairHistory.get(pairKey) ?? 0
        if (prevCount <= 1) this.pairHistory.delete(pairKey)
        else this.pairHistory.set(pairKey, prevCount - 1)

        // Move displaced current pair to nextDuelPair if non-overlapping, and restore undone pair directly
        const displaced = this.duelPair
        this.duelPair = entry.pair
        this.lastDuelPair = [...entry.previousLastPair]
        const updatedCombos = useStyleLabStore.getState().combinations
        const byId = new Map(updatedCombos.map(c => [c.id, c]))
        const opts = { nativeAssetSupported: nativeAssetsSupported(), pairHistory: this.pairHistory }
        this.nextDuelPair = displaced
            && !displaced.some(id => entry.pair.includes(id))
            && this.isUsablePair(displaced, byId)
            ? displaced
            : selectUpcomingDuelPair(updatedCombos, this.duelPair, this.lastDuelPair, opts)

        // Await original vote write (even on instant Ctrl+Z) before appending compensating 'undo' event
        if (!entry.isMockMode) {
            const compensating = this.prefWriteChain.then(async () => {
                await entry.persistPromise.catch(() => undefined)
                if (entry.preferenceEventId && entry.contextId) {
                    await this.appendUndoPreferenceEvent(
                        entry.pair[0],
                        entry.pair[1],
                        entry.preferenceEventId,
                        entry.contextId,
                    )
                }
            })
            this.prefWriteChain = compensating.catch(() => undefined)
        }

        this.emit()
        return true
    }

    private async appendUndoPreferenceEvent(
        comboId: string,
        opponentId: string,
        supersedesId: string,
        contextId: string,
    ): Promise<void> {
        try {
            const repository = getStyleLabRepository()
            const contexts = await repository.listEvaluationContexts()
            const ctx = contexts.find(c => c.id === contextId)
            if (!ctx) return
            const undoEvent = createStylePreferenceEvent({
                action: 'undo',
                comboId,
                opponentId,
                contextId,
                supersedesId,
                createdAt: Date.now(),
            })
            await repository.appendPreferenceEvents(ctx, [undoEvent])
        } catch {
            // Non-fatal
        }
    }

    // ---- Sequential 1-by-1 Sampling (Decision 10 + strictly bound Anlas consent) ----

    dismissPendingConsent(): void {
        if (!this.pendingConsent) return
        this.pendingConsent = null
        this.emit()
    }

    async confirmPendingConsent(): Promise<void> {
        const pending = this.pendingConsent
        if (!pending) return
        this.pendingConsent = null
        this.emit()

        // Strictly re-verify estimate against live settings, combinations, and auth tier before spending Anlas.
        const current = this.estimateSampleRun(false, pending.maxCount)
        const idsMatch = current.unsampledIds.length === pending.comboIds.length
            && current.unsampledIds.every((id, idx) => id === pending.comboIds[idx])
        if (
            current.settingsHash !== pending.settingsHash
            || current.pricingBasis !== pending.pricingBasis
            || current.totalAnlas > pending.totalAnlas
            || !idsMatch
        ) {
            this.notify({
                title: '설정 또는 비용이 바뀌어 승인을 다시 확인해 주세요',
                description: `현재 예상 비용은 ${current.totalAnlas} Anlas (${current.unsampledIds.length}장)예요.`,
                variant: 'destructive',
            })
            return
        }

        await this.runSequentialSampling({
            isMockMode: false,
            comboIds: current.unsampledIds,
            settings: current.settings,
            pricingBasis: current.pricingBasis,
            perImageAnlas: current.perImageAnlas,
            approvedTotalAnlas: pending.totalAnlas,
        })
    }

    estimateSampleRun(isMockMode: boolean, maxCount?: number): {
        readonly unsampledIds: readonly string[]
        readonly settings: StyleLabSampleSettingsSnapshot
        readonly settingsHash: string
        readonly perImageAnlas: number
        readonly totalAnlas: number
        readonly pricingBasis: AnlasPricingBasis
    } {
        const lab = useStyleLabStore.getState()
        const wb = useWorkbenchDataStore.getState().state
        const auth = useAuthStore.getState()
        const settings = createSampleSettingsSnapshotFromWorkbench(wb, lab.settings.promptTemplate)
        const settingsHash = hashCanonicalValue(settings)
        const nativeOk = nativeAssetsSupported()
        const unsampled = lab.combinations
            .filter(c => c.lifecycle !== 'archived' && !hasComboSample(c, nativeOk))
            .map(c => c.id)
        const targetIds = maxCount !== undefined ? unsampled.slice(0, Math.max(0, maxCount)) : unsampled

        const pricingBasis = resolveAnlasPricingBasis({
            model: settings.model,
            activeCredentialsAreOpus: isMockMode ? true : selectActiveCredentialsAreOpus(auth),
            v5OpusAllowanceAvailable: isMockMode ? true : selectV5OpusAllowanceAvailable(auth),
        })
        const perImageAnlas = calculateGenerationParamsAnlasCost(
            {
                model: settings.model,
                width: settings.width,
                height: settings.height,
                steps: settings.steps,
            },
            pricingBasis,
            isMockMode ? true : selectV5OpusAllowanceAvailable(auth),
        )
        return {
            unsampledIds: targetIds,
            settings,
            settingsHash,
            perImageAnlas,
            totalAnlas: perImageAnlas * targetIds.length,
            pricingBasis,
        }
    }

    async requestToggleSampling(isMockMode: boolean, options?: { readonly maxCount?: number }): Promise<void> {
        if (this.sampling) {
            await this.stopSampling()
            return
        }

        const est = this.estimateSampleRun(isMockMode, options?.maxCount)
        if (est.unsampledIds.length === 0) {
            this.notify({ title: '견본이 없는 조합이 없어요' })
            return
        }

        if (!isMockMode) {
            const token = useAuthStore.getState().getActiveTokens()[0]?.token ?? ''
            if (!token) {
                useAuthStore.getState().requestTokenEntry()
                this.notify({
                    title: 'NovelAI API 토큰이 필요해요',
                    description: '설정에서 토큰을 입력한 뒤 견본을 뽑아 주세요.',
                    variant: 'destructive',
                })
                return
            }
        }

        if (est.totalAnlas > 0) {
            this.pendingConsent = {
                count: est.unsampledIds.length,
                perImageAnlas: est.perImageAnlas,
                totalAnlas: est.totalAnlas,
                pricingBasis: est.pricingBasis,
                model: est.settings.model,
                width: est.settings.width,
                height: est.settings.height,
                steps: est.settings.steps,
                settingsHash: est.settingsHash,
                comboIds: est.unsampledIds,
                maxCount: options?.maxCount,
            }
            this.emit()
            return
        }

        await this.runSequentialSampling({
            isMockMode,
            comboIds: est.unsampledIds,
            settings: est.settings,
            pricingBasis: est.pricingBasis,
            perImageAnlas: est.perImageAnlas,
            approvedTotalAnlas: 0,
        })
    }

    async stopSampling(options?: { readonly reason?: 'manual' | 'background' }): Promise<void> {
        if (!this.sampling) return
        this.stopping = true
        if (options?.reason !== 'background') {
            this.pausedSamplingResume = null
            if (isMobileRuntime) {
                mobileForegroundCoordinator.notifyManualPause()
            }
        } else if (isMobileRuntime) {
            mobileForegroundCoordinator.refreshKeepScreenOn()
        }
        if (this.delayWakeResolve) {
            const wake = this.delayWakeResolve
            this.delayWakeResolve = null
            wake()
        }
        // Decision 10: coordinator.cancelJob atomically cancels queued work immediately
        // while letting an already-running in-flight image finish and commit cleanly.
        const jobId = this.activeJobId
        if (jobId) {
            try {
                await getRuntimeDurableQueueCoordinator().cancelJob(jobId, 'user')
            } catch {
                // Non-fatal
            }
        }
        this.emit()
        if (options?.reason !== 'background') {
            this.notify({
                title: '견본 뽑기를 멈춥니다',
                description: '이미 보낸 1장은 끝까지 받아 저장하고 다음 견본부터 보내지 않아요.',
            })
        }
    }

    private async resumeBackgroundPausedSampling(): Promise<void> {
        if (this.sampling && this.stopping) {
            const fg = mobileForegroundCoordinator.getSnapshot()
            if (fg.outcomeUnknownIntent !== null || !fg.isForeground) return
            this.stopping = false
            this.emit()
            mobileForegroundCoordinator.refreshKeepScreenOn()
            return
        }
        const saved = this.pausedSamplingResume
        if (!saved || saved.comboIds.length === 0 || this.sampling) return
        const fg = mobileForegroundCoordinator.getSnapshot()
        if (fg.outcomeUnknownIntent !== null || !fg.isForeground) return
        this.pausedSamplingResume = null
        await this.runSequentialSampling(saved)
    }

    private sleepCancelable(ms: number): Promise<void> {
        if (ms <= 0 || this.stopping) return Promise.resolve()
        return new Promise<void>(resolve => {
            const timer = setTimeout(() => {
                if (this.delayWakeResolve === done) this.delayWakeResolve = null
                resolve()
            }, ms)
            const done = () => {
                clearTimeout(timer)
                resolve()
            }
            this.delayWakeResolve = done
        })
    }

    private async waitForQueueJobTerminal(
        jobId: string,
        shouldAbort?: () => boolean,
    ): Promise<'succeeded' | 'failed' | 'cancelled' | 'skipped' | 'timeout'> {
        const repo = getRuntimeQueueRepository()
        const deadline = Date.now() + JOB_WAIT_TIMEOUT_MS
        while (Date.now() < deadline) {
            const job = await repo.getJob(jobId)
            if (!job) return 'failed'
            if (TERMINAL_JOB_STATES.has(job.state)) {
                return job.state as 'succeeded' | 'failed' | 'cancelled' | 'skipped'
            }
            if (shouldAbort?.() && job.state === 'queued') {
                return 'failed'
            }
            if (this.stopping && (job.state === 'queued' || job.state === 'blocked')) {
                await getRuntimeDurableQueueCoordinator().cancelJob(jobId, 'user').catch(() => undefined)
            } else if (job.state === 'blocked') {
                return 'cancelled'
            }
            await new Promise(resolve => setTimeout(resolve, 250))
        }
        return 'timeout'
    }

    private async runSequentialSampling(input: {
        readonly isMockMode: boolean
        readonly comboIds: readonly string[]
        readonly settings: StyleLabSampleSettingsSnapshot
        readonly pricingBasis: AnlasPricingBasis
        readonly perImageAnlas: number
        readonly approvedTotalAnlas: number
    }): Promise<void> {
        if (this.sampling) return
        if (isMobileRuntime) {
            const fg = mobileForegroundCoordinator.getSnapshot()
            if (fg.outcomeUnknownIntent !== null) {
                this.notify({
                    title: '직전 생성 결과 확인이 필요해요',
                    description: '상단 안내 배너에서 확인한 뒤 다시 시작해 주세요.',
                    variant: 'destructive',
                })
                return
            }
            if (!fg.isForeground) return
            if (fg.pauseReason === 'background') {
                mobileForegroundCoordinator.dismissBanner()
            }
            mobileForegroundCoordinator.notifyManualResume()
        }
        const runToken = ++this.activeRunToken
        this.pausedSamplingResume = null
        this.sampling = true
        this.stopping = false
        this.samplingTotal = input.comboIds.length
        this.samplingDone = 0
        this.samplingFailed = 0
        this.activeSampleComboId = null
        this.activeJobId = null
        this.emit()
        if (isMobileRuntime) {
            mobileForegroundCoordinator.refreshKeepScreenOn()
        }

        let spentAnlas = 0
        const nativeOk = nativeAssetsSupported()
        const displayNumbers = buildComboDisplayNumbers(useStyleLabStore.getState().combinations)

        // Reserve ONE shared seed & evaluation context for this batch so all sampled combinations
        // share identical subject/seed/context for fair A/B comparison (same-context Pass 1).
        const batchSeed = useStyleLabStore.getState().reserveRandomSeed(
            input.isMockMode ? 'mock-sample-batch' : 'style-lab-sample-batch',
        )
        const batchContext: StyleEvaluationContext = captureCurrentStyleEvaluationContext(
            [batchSeed],
            Date.now(),
            input.settings,
        )

        try {
            for (let i = 0; i < input.comboIds.length; i += 1) {
                if (this.stopping || this.activeRunToken !== runToken) {
                    if (
                        this.stopping
                        && this.activeRunToken === runToken
                        && isMobileRuntime
                        && mobileForegroundCoordinator.getSnapshot().pauseReason === 'background'
                        && !this.pausedSamplingResume
                    ) {
                        this.pausedSamplingResume = {
                            isMockMode: input.isMockMode,
                            comboIds: input.comboIds.slice(i),
                            settings: input.settings,
                            pricingBasis: input.pricingBasis,
                            perImageAnlas: input.perImageAnlas,
                            approvedTotalAnlas: Math.max(0, input.approvedTotalAnlas - spentAnlas),
                        }
                    }
                    break
                }
                const comboId = input.comboIds[i]
                const combo = useStyleLabStore.getState().combinations.find(c => c.id === comboId)
                if (!combo || combo.lifecycle === 'archived' || hasComboSample(combo, nativeOk)) continue

                // Re-check live pricing before each item so mid-batch Opus exhaustion never spends unapproved Anlas.
                const liveAuth = useAuthStore.getState()
                const liveBasis = resolveAnlasPricingBasis({
                    model: input.settings.model,
                    activeCredentialsAreOpus: input.isMockMode ? true : selectActiveCredentialsAreOpus(liveAuth),
                    v5OpusAllowanceAvailable: input.isMockMode ? true : selectV5OpusAllowanceAvailable(liveAuth),
                })
                const livePerImage = calculateGenerationParamsAnlasCost(
                    {
                        model: input.settings.model,
                        width: input.settings.width,
                        height: input.settings.height,
                        steps: input.settings.steps,
                    },
                    liveBasis,
                    input.isMockMode ? true : selectV5OpusAllowanceAvailable(liveAuth),
                )

                if (spentAnlas + livePerImage > input.approvedTotalAnlas) {
                    this.notify({
                        title: '승인된 Anlas 한도에 도달해 견본 뽑기를 멈췄어요',
                        variant: 'destructive',
                    })
                    break
                }

                this.activeSampleComboId = comboId
                this.emit()

                const mobileRequestId = isMobileRuntime ? `style-lab-${runToken}-${comboId}-${i}` : null
                if (mobileRequestId) {
                    const accepted = mobileForegroundCoordinator.tryBeginDispatchIntent({
                        requestId: mobileRequestId,
                        path: 'style-lab',
                        label: `조합 ${displayNumbers.get(combo.id) ?? i + 1}`,
                        startedAtMs: Date.now(),
                    })
                    if (!accepted) {
                        this.pausedSamplingResume = {
                            isMockMode: input.isMockMode,
                            comboIds: input.comboIds.slice(i),
                            settings: input.settings,
                            pricingBasis: input.pricingBasis,
                            perImageAnlas: input.perImageAnlas,
                            approvedTotalAnlas: Math.max(0, input.approvedTotalAnlas - spentAnlas),
                        }
                        this.stopping = true
                        break
                    }
                }

                let mobileOutcome: 'saved' | 'failed' | 'outcome_unknown' | 'cancelled' = 'failed'
                let cancelledBeforeFinish = false
                let stopDueToUnknown = false
                try {
                    if (input.isMockMode) {
                        useStyleLabStore.getState().updateCombinationPreview(comboId, {
                            isPreviewing: true,
                            previewProgress: 30,
                            previewError: undefined,
                        })
                        await new Promise(resolve => setTimeout(resolve, 240))
                        // Re-read combo after async wait so deleted/edited entries aren't overwritten with stale tags.
                        const freshCombo = useStyleLabStore.getState().combinations.find(c => c.id === comboId)
                        if (!freshCombo) continue
                        const tagsText = formatWeightedPromptTags(freshCombo.tags)
                        const label = `조합 ${displayNumbers.get(freshCombo.id) ?? i + 1}`
                        const svgUrl = makeMockSampleSvgDataUrl(label, tagsText, batchSeed + i)
                        const renderedPrompt = buildStyleLabPrompt(input.settings.promptTemplate, tagsText, {
                            basePrompt: input.settings.basePrompt,
                            additionalPrompt: '',
                            detailPrompt: '',
                            inpaintingPrompt: '',
                        })
                        useStyleLabStore.getState().updateCombinationPreview(comboId, {
                            previewThumbnail: svgUrl,
                            previewSeed: batchSeed,
                            previewPrompt: renderedPrompt,
                            previewContextId: batchContext.id,
                            previewProgress: 100,
                            isPreviewing: false,
                            previewError: undefined,
                        })
                        spentAnlas += livePerImage
                        this.samplingDone += 1
                        mobileOutcome = 'saved'
                        this.emit()
                    } else {
                        try {
                            if (this.stopping || this.activeRunToken !== runToken) {
                                mobileOutcome = 'cancelled'
                                cancelledBeforeFinish = true
                                break
                            }

                            const nowIso = new Date().toISOString()
                            const perItemConsent: AnlasCostConsentSnapshot = {
                                schemaVersion: 1,
                                unit: 'anlas',
                                estimatorVersion: ANLAS_COST_ESTIMATOR_VERSION,
                                pricingBasis: liveBasis,
                                estimatedAnlas: livePerImage,
                                maxAnlas: livePerImage,
                                estimatedAt: nowIso,
                                approvedAt: nowIso,
                            }

                            const queued = await enqueueStyleLabPreviewJobs({
                                combinations: [combo],
                                context: batchContext,
                                sampleSettings: input.settings,
                                submissionPolicy: { kind: 'guided', costConsent: perItemConsent },
                            })

                            if (queued.rejected.length > 0 || queued.jobs.length === 0) {
                                this.samplingFailed += 1
                                useStyleLabStore.getState().updateCombinationPreview(comboId, {
                                    isPreviewing: false,
                                    previewError: '견본 예약 한도 또는 큐 등록이 거절됐어요.',
                                })
                                continue
                            }

                            const job = queued.jobs[0]
                            this.activeJobId = job.id
                            useStyleLabStore.getState().updateCombinationPreview(comboId, {
                                isPreviewing: true,
                                previewProgress: 0,
                                previewError: undefined,
                            })

                            if (this.stopping) {
                                await getRuntimeDurableQueueCoordinator().cancelJob(job.id, 'user')
                                this.activeJobId = null
                                mobileOutcome = 'cancelled'
                                cancelledBeforeFinish = true
                                useStyleLabStore.getState().updateCombinationPreview(comboId, { isPreviewing: false })
                                break
                            }

                            const coordinator = getRuntimeDurableQueueCoordinator()
                            coordinator.start()
                            let drainError: string | null = null
                            void coordinator.drain().catch(err => {
                                drainError = err instanceof Error ? err.message : String(err)
                            })

                            const terminal = await this.waitForQueueJobTerminal(job.id, () => drainError !== null)
                            this.activeJobId = null
                            const finalJob = await getRuntimeQueueRepository().getJob(job.id).catch(() => null)
                            await reconcileStyleLabRenderReservations({
                                queueRepository: getRuntimeQueueRepository(),
                            }).catch(() => undefined)

                            if (terminal === 'succeeded') {
                                spentAnlas += livePerImage
                                this.samplingDone += 1
                                mobileOutcome = 'saved'
                            } else if (drainError !== null) {
                                this.samplingFailed += 1
                                useStyleLabStore.getState().updateCombinationPreview(comboId, {
                                    isPreviewing: false,
                                    previewError: `대기열 실행 오류: ${drainError}`,
                                })
                            } else if (terminal === 'timeout' || finalJob?.blockReason === 'provider-outcome-unknown') {
                                this.samplingFailed += 1
                                mobileOutcome = 'outcome_unknown'
                                stopDueToUnknown = true
                                useStyleLabStore.getState().updateCombinationPreview(comboId, {
                                    isPreviewing: false,
                                    previewError: '서버 응답 결과를 확인할 수 없어 중단되었어요.',
                                })
                            } else if (terminal === 'failed' || terminal === 'skipped') {
                                this.samplingFailed += 1
                                useStyleLabStore.getState().updateCombinationPreview(comboId, {
                                    isPreviewing: false,
                                    previewError: terminal === 'skipped'
                                        ? '견본 생성을 건너뛰었어요.'
                                        : '견본 생성에 실패했어요.',
                                })
                            } else {
                                if (terminal === 'cancelled') {
                                    mobileOutcome = 'cancelled'
                                    cancelledBeforeFinish = true
                                }
                                useStyleLabStore.getState().updateCombinationPreview(comboId, { isPreviewing: false })
                            }
                            this.emit()
                        } catch (error) {
                            this.activeJobId = null
                            this.samplingFailed += 1
                            useStyleLabStore.getState().updateCombinationPreview(comboId, {
                                isPreviewing: false,
                                previewError: error instanceof Error ? error.message : String(error),
                            })
                            this.emit()
                        }
                    }
                } finally {
                    if (mobileRequestId) {
                        mobileForegroundCoordinator.settleDispatchIntent(mobileRequestId, mobileOutcome)
                    }
                    if (
                        cancelledBeforeFinish
                        && this.stopping
                        && isMobileRuntime
                        && mobileForegroundCoordinator.getSnapshot().pauseReason === 'background'
                    ) {
                        this.pausedSamplingResume = {
                            isMockMode: input.isMockMode,
                            comboIds: input.comboIds.slice(i),
                            settings: input.settings,
                            pricingBasis: input.pricingBasis,
                            perImageAnlas: input.perImageAnlas,
                            approvedTotalAnlas: Math.max(0, input.approvedTotalAnlas - spentAnlas),
                        }
                    }
                }

                if (stopDueToUnknown) {
                    break
                }

                if (
                    this.stopping
                    && isMobileRuntime
                    && mobileForegroundCoordinator.getSnapshot().pauseReason === 'background'
                    && i + 1 < input.comboIds.length
                ) {
                    this.pausedSamplingResume = {
                        isMockMode: input.isMockMode,
                        comboIds: input.comboIds.slice(i + 1),
                        settings: input.settings,
                        pricingBasis: input.pricingBasis,
                        perImageAnlas: input.perImageAnlas,
                        approvedTotalAnlas: Math.max(0, input.approvedTotalAnlas - spentAnlas),
                    }
                    break
                }

                if (!this.stopping && i < input.comboIds.length - 1) {
                    const delayMs = input.isMockMode
                        ? Math.min(350, useStyleLabStore.getState().settings.previewDelayMs)
                        : useStyleLabStore.getState().settings.previewDelayMs
                    await this.sleepCancelable(delayMs)
                }
            }

            if (this.samplingDone >= this.samplingTotal && this.samplingTotal > 0 && this.samplingFailed === 0) {
                if (isMobileRuntime) {
                    if (this.stopping) mobileForegroundCoordinator.dismissBanner()
                    mobileForegroundCoordinator.notifyGenerationCompleted(this.samplingDone, this.samplingTotal)
                }
                this.notify({
                    title: `견본 ${this.samplingDone}장을 모두 뽑았어요 · 겨루기로 이어가요`,
                    variant: 'success',
                })
            } else if (this.stopping) {
                this.notify({
                    title: `견본 뽑기를 멈췄어요 (${this.samplingDone}장 완료)`,
                })
            } else if (this.samplingFailed > 0) {
                if (isMobileRuntime) {
                    mobileForegroundCoordinator.notifyErrorPaused(this.samplingDone, this.samplingTotal)
                }
                this.notify({
                    title: `견본 뽑기 완료 (${this.samplingDone}장 성공 · ${this.samplingFailed}장 실패)`,
                    variant: 'destructive',
                })
            } else if (this.samplingDone > 0) {
                if (isMobileRuntime) {
                    mobileForegroundCoordinator.notifyGenerationCompleted(this.samplingDone, this.samplingTotal)
                }
                this.notify({
                    title: `견본 ${this.samplingDone}장을 모두 뽑았어요 · 겨루기로 이어가요`,
                    variant: 'success',
                })
            }
        } finally {
            if (!input.isMockMode) {
                await reconcileStyleLabRenderReservations({
                    queueRepository: getRuntimeQueueRepository(),
                }).catch(() => undefined)
            }
            this.sampling = false
            this.stopping = false
            this.activeSampleComboId = null
            this.activeJobId = null
            this.delayWakeResolve = null
            this.emit()
            if (isMobileRuntime) {
                mobileForegroundCoordinator.refreshKeepScreenOn()
            }
        }
    }

    /** Test-only reset helper. */
    resetForTests(): void {
        this.activeRunToken += 1
        this.step = 'duel'
        this.selectedComboId = null
        this.filter = 'all'
        this.helpOpen = false
        this.duelPair = null
        this.nextDuelPair = null
        this.lastDuelPair = []
        this.duelUndoStack = []
        this.pairHistory.clear()
        this.prefWriteChain = Promise.resolve()
        this.sampling = false
        this.stopping = false
        this.samplingTotal = 0
        this.samplingDone = 0
        this.samplingFailed = 0
        this.activeSampleComboId = null
        this.activeJobId = null
        this.delayWakeResolve = null
        this.pendingConsent = null
        this.pausedSamplingResume = null
        this.emit()
    }
}

export const styleLabWorkbenchRuntime = new StyleLabWorkbenchRuntime()
