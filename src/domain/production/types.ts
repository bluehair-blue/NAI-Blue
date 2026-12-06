/**
 * Pure domain types for Phase 8 Production Plan, Scheduler, and Queue Bar.
 *
 * Dependencies: none (portable across real runtime, mock backend, and fault-injection tests).
 * Interacts with: domain/production/operations.ts, services/production/*, components/production/*.
 */

export type ProductionOrderMode = 'character' | 'scene'

export interface ProductionSceneEntry {
    readonly id: string
    readonly name: string
    readonly folderName: string
    readonly folderPath: string
    readonly hasPresets: boolean
}
export type ProductionDelayMode = 'none' | 'fixed' | 'random'
export type ProductionSubfolderMode = 'none' | 'character' | 'scene'
export type ProductionFillMode = 'add' | 'fill'
export type ProductionCharacterRefMode = 'character' | 'off'

export type ProductionJobState = 'wait' | 'run' | 'done' | 'error'
export type ProductionPairChipState = '' | 'some' | 'all'

export type ProductionErrorKind =
    | 'insufficient-anlas'
    | 'authentication'
    | 'consent-mismatch'
    | 'missing-scene'
    | 'missing-character'
    | 'missing-reference'
    | 'spooled-paused'
    | 'provider-result-lost'
    | 'provider-outcome-unknown'
    | 'local-io'
    | 'compatibility'
    | 'rate-limited'
    | 'concurrent-generation'
    | 'timeout'
    | 'network'
    | 'decode'
    | 'transient'
    | 'fatal'

export interface ProductionRules {
    readonly defaultCount: number
    readonly order: ProductionOrderMode
    readonly delayMode: ProductionDelayMode
    readonly delayFixedSec: number
    readonly delayRandomMinSec: number
    readonly delayRandomMaxSec: number
    readonly retryPerJob: number
    readonly pauseOnErrorStreak: number
    readonly subfolderMode: ProductionSubfolderMode
    readonly fillMode: ProductionFillMode
    readonly characterRefMode: ProductionCharacterRefMode
}

export interface ProductionJobRecord {
    readonly id: string
    readonly pairKey: string
    readonly sceneId: string
    readonly characterId: string | null
    readonly count: number
    readonly done: number
    readonly extraPrompt: string
    readonly folderOverride: string | null
    readonly state: ProductionJobState
    readonly error: string | null
    readonly errorKind: ProductionErrorKind | null
    readonly diagnosticEventId?: string | null
    readonly diagnosticCode?: string | null
    readonly httpStatus?: number | null
    readonly correlationId?: string | null
    readonly attemptsOnCurrentSlot: number
    readonly createdAt: string
    readonly updatedAt: string
}

/**
 * Per-pair sequence high-water mark retained for the lifetime of a runId even if the job is
 * removed while in-flight and later re-added, guaranteeing unique slotKeys & exact idempotency.
 */
export interface ProductionPairSequenceState {
    readonly nextSlotSeq: number
    readonly lastRecordedSlotSeq: number
    /** Strictly monotonic attempt counter per pair so manual/auto retries NEVER reuse queueJobId/idempotencyKey. */
    readonly nextAttemptSeq: number
    readonly seedOffset: number
}

/**
 * Persisted BEFORE enqueue so a crash before enqueue, right after enqueue, or right before
 * recording completion can be reconciled deterministically on startup without duplicates or drift.
 */
export interface ProductionInFlightBinding {
    readonly runId: string
    readonly pairJobId: string
    readonly pairKey: string
    readonly sceneId: string
    readonly characterId: string | null
    readonly slotSeq: number
    readonly attemptSeq: number
    readonly slotKey: string
    readonly queueJobId: string
    readonly queueBatchId: string
    readonly idempotencyKey: string
    readonly estimatedAnlas: number
    readonly dispatchedAt: string
    /** True when the durable queue paused a verified spooled result (must resume same job, never re-bill). */
    readonly spooledPaused: boolean
}

export interface ProductionConsentRecord {
    readonly runId: string
    readonly approvedTotalAnlas: number
    readonly spentAnlas: number
    readonly approvedPerPairAnlas: Readonly<Record<string, number>>
    readonly pricingBasis: string
    readonly approvedAt: string
}

export interface ProductionRecentShot {
    readonly imageId: string
    readonly sceneId: string
    readonly characterId: string | null
    readonly pairKey: string
    readonly label: string
    readonly thumbUrl: string | null
    readonly createdAt: number
    readonly excluded: boolean
}

export interface ProductionPlanDocument {
    readonly schemaVersion: 1
    readonly runId: string
    readonly jobs: readonly ProductionJobRecord[]
    readonly rules: ProductionRules
    readonly pairSequences: Readonly<Record<string, ProductionPairSequenceState>>
    readonly inFlight: ProductionInFlightBinding | null
    readonly consent: ProductionConsentRecord | null
    readonly errorStreak: number
    /** Baseline counts (active, non-excluded, productionRunId !== runId) per pairKey for fillMode='fill'. */
    readonly baselineExistingByPair: Readonly<Record<string, number>>
    readonly recentShots: readonly ProductionRecentShot[]
    /** Image IDs from this run currently marked excluded (makes exclude/un-exclude strictly idempotent). */
    readonly excludedShotIds: readonly string[]
    /** Pair keys whose finished jobs were cleared mid-run (included in fillMode baseline so re-adding doesn't duplicate). */
    readonly clearedPairKeys: readonly string[]
    /** Unseen newly produced image count per sceneId (persisted & synchronized with imageIndex seen flag). */
    readonly freshBySceneId: Readonly<Record<string, number>>
    readonly updatedAt: string
}

export interface ProductionStats {
    readonly total: number
    readonly done: number
    /** Total unfinished images across waiting/running AND errored jobs. */
    readonly left: number
    /** Runnable unfinished images (waiting/running jobs ONLY; excludes errored jobs). */
    readonly runnableLeft: number
    readonly errors: number
    readonly finished: number
    readonly scenes: number
    readonly characters: number
    readonly totalCostAnlas: number
    readonly leftMs: number
    readonly redoCount: number
    readonly hasUnfinished: boolean
    readonly hasPartialProgress: boolean
}

export interface ProductionReconsentDecision {
    readonly required: boolean
    readonly reason:
        | 'none'
        | 'no-consent'
        | 'pricing-basis-changed'
        | 'per-image-increased'
        | 'total-budget-exceeded'
    readonly nextSlotAnlas: number
    readonly approvedSlotAnlas: number
    readonly remainingTotalAnlas: number
    readonly projectedTotalAnlas: number
    readonly approvedTotalAnlas: number
    readonly pricingBasis: string
}

export interface ProductionConsentPrompt {
    readonly reason: ProductionReconsentDecision['reason']
    readonly isReconsent: boolean
    readonly totalRemainingImages: number
    readonly remainingTotalAnlas: number
    readonly projectedTotalAnlas: number
    readonly approvedTotalAnlas: number
    readonly nextSlotAnlas: number
    readonly pricingBasis: string
    readonly pairCostsSnapshot: Readonly<Record<string, number>>
}

export function createDefaultProductionRules(): ProductionRules {
    return {
        defaultCount: 1,
        order: 'character',
        delayMode: 'none',
        delayFixedSec: 3,
        delayRandomMinSec: 2,
        delayRandomMaxSec: 6,
        retryPerJob: 1,
        pauseOnErrorStreak: 3,
        subfolderMode: 'none',
        fillMode: 'add',
        characterRefMode: 'character',
    }
}

export function createEmptyProductionPlan(runId: string, nowIso = new Date().toISOString()): ProductionPlanDocument {
    return {
        schemaVersion: 1,
        runId,
        jobs: [],
        rules: createDefaultProductionRules(),
        pairSequences: {},
        inFlight: null,
        consent: null,
        errorStreak: 0,
        baselineExistingByPair: {},
        recentShots: [],
        excludedShotIds: [],
        clearedPairKeys: [],
        freshBySceneId: {},
        updatedAt: nowIso,
    }
}
