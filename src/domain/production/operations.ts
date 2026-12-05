/**
 * Pure domain operations for Phase 8 Production Plan, batch pair manipulation,
 * scheduling order, fillMode baseline calculation, exclude/regenerate accounting,
 * Anlas re-consent guards, and crash-safe slot reconciliation.
 *
 * Dependencies: domain/production/types.ts only.
 */

import type {
    ProductionConsentRecord,
    ProductionErrorKind,
    ProductionJobRecord,
    ProductionPairChipState,
    ProductionPairSequenceState,
    ProductionPlanDocument,
    ProductionReconsentDecision,
    ProductionRecentShot,
    ProductionRules,
    ProductionStats,
} from './types'

export const SAME_CHARACTER_KEY = '__same__'
export const MIN_PRODUCTION_COUNT = 1
export const MAX_PRODUCTION_COUNT = 10_000
export const DEFAULT_AVG_MS_PER_IMAGE = 8_000

export function makePairKey(sceneId: string, characterId: string | null): string {
    return `${sceneId}::${characterId ?? SAME_CHARACTER_KEY}`
}

export function makePairJobId(sceneId: string, characterId: string | null): string {
    return `pair:${sceneId}:${characterId ?? 'same'}`
}

export function parsePairKey(pairKey: string): { readonly sceneId: string; readonly characterId: string | null } | null {
    const sep = pairKey.indexOf('::')
    if (sep <= 0) return null
    const sceneId = pairKey.slice(0, sep)
    const rawChar = pairKey.slice(sep + 2)
    return {
        sceneId,
        characterId: rawChar === SAME_CHARACTER_KEY || rawChar === '' ? null : rawChar,
    }
}

export function makeSlotKey(runId: string, pairKey: string, slotSeq: number): string {
    return `${runId}:${pairKey}:slot-${slotSeq}`
}

function fnv1aHex(input: string): string {
    let h1 = 0x811c9dc5
    let h2 = 0x01000193
    for (let i = 0; i < input.length; i += 1) {
        const ch = input.charCodeAt(i)
        h1 ^= ch
        h1 = Math.imul(h1, 0x01000193)
        h2 ^= (ch ^ (i & 0xff))
        h2 = Math.imul(h2, 0x01000193)
    }
    return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export function makeQueueJobIdentity(
    runId: string,
    pairKey: string,
    slotSeq: number,
    attemptSeq: number,
): {
    readonly slotKey: string
    readonly queueJobId: string
    readonly queueBatchId: string
    readonly idempotencyKey: string
} {
    const slotKey = makeSlotKey(runId, pairKey, slotSeq)
    // Deterministic 64-bit hash prevents collisions for long or non-ASCII pairKeys.
    const pairHash = fnv1aHex(pairKey)
    const safePrefix = pairKey.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 24)
    const suffix = `${safePrefix}_${pairHash}_s${slotSeq}_a${attemptSeq}`
    const queueJobId = `prod-${runId}-${suffix}`
    const queueBatchId = `prod-batch-${runId}-${suffix}`
    const idempotencyKey = `prod-slot:${slotKey}:a${attemptSeq}`
    return { slotKey, queueJobId, queueBatchId, idempotencyKey }
}

export function clampProductionCount(value: number): number {
    if (!Number.isFinite(value)) return MIN_PRODUCTION_COUNT
    return Math.max(MIN_PRODUCTION_COUNT, Math.min(MAX_PRODUCTION_COUNT, Math.round(value)))
}

export function sanitizeSubfolderSegment(raw: string, fallback = 'output'): string {
    const cleaned = raw
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
        .replace(/[. ]+$/g, '')
        .trim()
    if (!cleaned || cleaned === '.' || cleaned === '..') return fallback
    return cleaned.slice(0, 80)
}

export function isFatalStopQueueError(kind: ProductionErrorKind): boolean {
    return kind === 'insufficient-anlas'
        || kind === 'authentication'
        || kind === 'consent-mismatch'
        || kind === 'missing-scene'
        || kind === 'missing-character'
        || kind === 'missing-reference'
        || kind === 'spooled-paused'
        || kind === 'provider-result-lost'
        || kind === 'provider-outcome-unknown'
        || kind === 'local-io'
        || kind === 'compatibility'
        || kind === 'fatal'
}

export function isRetryableTransientError(kind: ProductionErrorKind): boolean {
    return kind === 'rate-limited'
        || kind === 'concurrent-generation'
        || kind === 'timeout'
        || kind === 'network'
        || kind === 'decode'
        || kind === 'transient'
}

/**
 * Effective remaining count for a single pair job.
 * In `fill` mode, subtracts `baselineExistingByPair[pairKey]` (which strictly excludes
 * images from the current `runId`) PLUS `job.done` (images completed in this run),
 * guaranteeing zero double-subtraction and clean exclude/regenerate arithmetic.
 */
export function getJobRemainingCount(
    job: ProductionJobRecord,
    rules: ProductionRules,
    baselineExistingByPair: Readonly<Record<string, number>>,
): number {
    if (job.state === 'done') return 0
    const baseline = rules.fillMode === 'fill' ? Math.max(0, baselineExistingByPair[job.pairKey] ?? 0) : 0
    return Math.max(0, job.count - baseline - job.done)
}

export function getJobEffectiveTarget(
    job: ProductionJobRecord,
    rules: ProductionRules,
    baselineExistingByPair: Readonly<Record<string, number>>,
): number {
    const baseline = rules.fillMode === 'fill' ? Math.max(0, baselineExistingByPair[job.pairKey] ?? 0) : 0
    return Math.max(job.done, Math.max(0, job.count - baseline))
}

export function isJobUnfinished(job: ProductionJobRecord): boolean {
    return job.state !== 'done'
}

export function findJobByPair(
    jobs: readonly ProductionJobRecord[],
    sceneId: string,
    characterId: string | null,
): ProductionJobRecord | undefined {
    const key = makePairKey(sceneId, characterId)
    return jobs.find(job => job.pairKey === key)
}

export function pairStateFromSet(
    unfinishedKeys: ReadonlySet<string>,
    sceneIds: readonly string[],
    characterId: string | null,
): ProductionPairChipState {
    if (sceneIds.length === 0) return ''
    let matched = 0
    for (const sceneId of sceneIds) {
        if (unfinishedKeys.has(makePairKey(sceneId, characterId))) matched += 1
    }
    if (matched === 0) return ''
    return matched === sceneIds.length ? 'all' : 'some'
}

export function pairState(
    jobs: readonly ProductionJobRecord[],
    sceneIds: readonly string[],
    characterId: string | null,
): ProductionPairChipState {
    if (sceneIds.length === 0) return ''
    const unfinishedKeys = new Set<string>()
    for (const job of jobs) {
        if (job.state !== 'done') unfinishedKeys.add(job.pairKey)
    }
    return pairStateFromSet(unfinishedKeys, sceneIds, characterId)
}

export function folderPairStateFromSet(
    unfinishedKeys: ReadonlySet<string>,
    sceneIds: readonly string[],
    folderCharacterIds: readonly string[],
): ProductionPairChipState {
    if (sceneIds.length === 0 || folderCharacterIds.length === 0) return ''
    let allCount = 0
    let anyCount = 0
    for (const characterId of folderCharacterIds) {
        const st = pairStateFromSet(unfinishedKeys, sceneIds, characterId)
        if (st === 'all') allCount += 1
        if (st !== '') anyCount += 1
    }
    if (anyCount === 0) return ''
    return allCount === folderCharacterIds.length ? 'all' : 'some'
}

export function folderPairState(
    jobs: readonly ProductionJobRecord[],
    sceneIds: readonly string[],
    folderCharacterIds: readonly string[],
): ProductionPairChipState {
    if (sceneIds.length === 0 || folderCharacterIds.length === 0) return ''
    const unfinishedKeys = new Set<string>()
    for (const job of jobs) {
        if (job.state !== 'done') unfinishedKeys.add(job.pairKey)
    }
    return folderPairStateFromSet(unfinishedKeys, sceneIds, folderCharacterIds)
}

/**
 * Prototype `togglePairs`:
 * - If all target scenes have unfinished jobs for `characterId`, removes/caps them
 *   (if `done > 0`, shrinks `count = done, state = 'done'` to preserve completed shots;
 *   if `done === 0`, removes job from plan — in-flight slot still finishes & saves).
 * - Otherwise adds missing jobs with `defaultCount`, or re-opens finished jobs by
 *   adding `defaultCount` more images (`count = done + defaultCount, state = 'wait'`).
 */
export function togglePairs(
    jobs: readonly ProductionJobRecord[],
    sceneIds: readonly string[],
    characterId: string | null,
    defaultCount: number,
    nowIso = new Date().toISOString(),
): { readonly jobs: readonly ProductionJobRecord[]; readonly nextState: ProductionPairChipState } {
    if (sceneIds.length === 0) return { jobs, nextState: '' }
    const countToAdd = clampProductionCount(defaultCount)
    const current = pairState(jobs, sceneIds, characterId)
    const byKey = new Map(jobs.map(job => [job.pairKey, job]))

    if (current === 'all') {
        for (const sceneId of sceneIds) {
            const key = makePairKey(sceneId, characterId)
            const existing = byKey.get(key)
            if (!existing) continue
            if (existing.done > 0) {
                byKey.set(key, {
                    ...existing,
                    count: existing.done,
                    state: 'done',
                    error: null,
                    errorKind: null,
                    updatedAt: nowIso,
                })
            } else {
                byKey.delete(key)
            }
        }
        return { jobs: [...byKey.values()], nextState: '' }
    }

    for (const sceneId of sceneIds) {
        const key = makePairKey(sceneId, characterId)
        const existing = byKey.get(key)
        if (!existing) {
            byKey.set(key, {
                id: makePairJobId(sceneId, characterId),
                pairKey: key,
                sceneId,
                characterId,
                count: countToAdd,
                done: 0,
                extraPrompt: '',
                folderOverride: null,
                state: 'wait',
                error: null,
                errorKind: null,
                attemptsOnCurrentSlot: 0,
                createdAt: nowIso,
                updatedAt: nowIso,
            })
        } else if (existing.state === 'done') {
            byKey.set(key, {
                ...existing,
                count: clampProductionCount(existing.done + countToAdd),
                state: 'wait',
                error: null,
                errorKind: null,
                attemptsOnCurrentSlot: 0,
                updatedAt: nowIso,
            })
        }
    }
    return { jobs: [...byKey.values()], nextState: 'all' }
}

export function toggleFolderPairs(
    jobs: readonly ProductionJobRecord[],
    sceneIds: readonly string[],
    folderCharacterIds: readonly string[],
    defaultCount: number,
    nowIso = new Date().toISOString(),
): { readonly jobs: readonly ProductionJobRecord[]; readonly nextState: ProductionPairChipState } {
    if (sceneIds.length === 0 || folderCharacterIds.length === 0) return { jobs, nextState: '' }
    const current = folderPairState(jobs, sceneIds, folderCharacterIds)
    const countToAdd = clampProductionCount(defaultCount)
    const byKey = new Map(jobs.map(job => [job.pairKey, job]))

    if (current === 'all') {
        for (const characterId of folderCharacterIds) {
            for (const sceneId of sceneIds) {
                const key = makePairKey(sceneId, characterId)
                const existing = byKey.get(key)
                if (!existing) continue
                if (existing.done > 0) {
                    byKey.set(key, {
                        ...existing,
                        count: existing.done,
                        state: 'done',
                        error: null,
                        errorKind: null,
                        updatedAt: nowIso,
                    })
                } else {
                    byKey.delete(key)
                }
            }
        }
        return { jobs: [...byKey.values()], nextState: '' }
    }

    for (const characterId of folderCharacterIds) {
        for (const sceneId of sceneIds) {
            const key = makePairKey(sceneId, characterId)
            const existing = byKey.get(key)
            if (!existing) {
                byKey.set(key, {
                    id: makePairJobId(sceneId, characterId),
                    pairKey: key,
                    sceneId,
                    characterId,
                    count: countToAdd,
                    done: 0,
                    extraPrompt: '',
                    folderOverride: null,
                    state: 'wait',
                    error: null,
                    errorKind: null,
                    attemptsOnCurrentSlot: 0,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                })
            } else if (existing.state === 'done') {
                byKey.set(key, {
                    ...existing,
                    count: clampProductionCount(existing.done + countToAdd),
                    state: 'wait',
                    error: null,
                    errorKind: null,
                    attemptsOnCurrentSlot: 0,
                    updatedAt: nowIso,
                })
            }
        }
    }
    return { jobs: [...byKey.values()], nextState: 'all' }
}

/**
 * Sets per-pair overrides (count, extraPrompt, folderOverride) from F2 mini modal.
 * If `createIfMissing` is true, creates missing pairs (matching prototype F2 dialog note).
 */
export function setPairs(
    jobs: readonly ProductionJobRecord[],
    sceneIds: readonly string[],
    characterId: string | null,
    patch: {
        readonly count?: number
        readonly extraPrompt?: string
        readonly folderOverride?: string | null
    },
    defaultCount: number,
    options: { readonly createIfMissing?: boolean; readonly nowIso?: string } = {},
): { readonly jobs: readonly ProductionJobRecord[]; readonly updatedCount: number } {
    if (sceneIds.length === 0) return { jobs, updatedCount: 0 }
    const nowIso = options.nowIso ?? new Date().toISOString()
    const createIfMissing = options.createIfMissing ?? true
    const byKey = new Map(jobs.map(job => [job.pairKey, job]))
    let updatedCount = 0

    for (const sceneId of sceneIds) {
        const key = makePairKey(sceneId, characterId)
        const existing = byKey.get(key)
        if (!existing) {
            if (!createIfMissing) continue
            const nextCount = clampProductionCount(patch.count ?? defaultCount)
            byKey.set(key, {
                id: makePairJobId(sceneId, characterId),
                pairKey: key,
                sceneId,
                characterId,
                count: nextCount,
                done: 0,
                extraPrompt: patch.extraPrompt ?? '',
                folderOverride: patch.folderOverride ?? null,
                state: 'wait',
                error: null,
                errorKind: null,
                attemptsOnCurrentSlot: 0,
                createdAt: nowIso,
                updatedAt: nowIso,
            })
            updatedCount += 1
            continue
        }

        const nextCount = patch.count !== undefined
            ? clampProductionCount(Math.max(existing.done, patch.count))
            : existing.count
        const nextExtra = patch.extraPrompt !== undefined ? patch.extraPrompt : existing.extraPrompt
        const nextFolder = patch.folderOverride !== undefined ? patch.folderOverride : existing.folderOverride
        const nextState = nextCount > existing.done
            ? (existing.state === 'done' ? 'wait' : existing.state)
            : (existing.done > 0 ? 'done' : existing.state)
        byKey.set(key, {
            ...existing,
            count: nextCount,
            extraPrompt: nextExtra,
            folderOverride: nextFolder,
            state: nextState,
            updatedAt: nowIso,
        })
        updatedCount += 1
    }

    return { jobs: [...byKey.values()], updatedCount }
}

/**
 * Sets or adjusts the `씬 그대로` (`characterId: null`) count for scenes in Gallery `씬 선택` mode.
 */
export function setSceneSameCount(
    jobs: readonly ProductionJobRecord[],
    sceneId: string,
    count: number,
    nowIso = new Date().toISOString(),
): readonly ProductionJobRecord[] {
    const key = makePairKey(sceneId, null)
    const clamped = clampProductionCount(count)
    const idx = jobs.findIndex(j => j.pairKey === key)
    if (idx < 0) {
        return [
            ...jobs,
            {
                id: makePairJobId(sceneId, null),
                pairKey: key,
                sceneId,
                characterId: null,
                count: clamped,
                done: 0,
                extraPrompt: '',
                folderOverride: null,
                state: 'wait',
                error: null,
                errorKind: null,
                attemptsOnCurrentSlot: 0,
                createdAt: nowIso,
                updatedAt: nowIso,
            },
        ]
    }
    const existing = jobs[idx]
    const nextCount = Math.max(existing.done, clamped)
    const nextState = nextCount > existing.done
        ? (existing.state === 'done' ? 'wait' : existing.state)
        : (existing.done > 0 ? 'done' : existing.state)
    const copy = [...jobs]
    copy[idx] = {
        ...existing,
        count: nextCount,
        state: nextState,
        updatedAt: nowIso,
    }
    return copy
}

export function adjustScenesSameCount(
    jobs: readonly ProductionJobRecord[],
    sceneIds: readonly string[],
    delta: number,
    nowIso = new Date().toISOString(),
): readonly ProductionJobRecord[] {
    let next = jobs
    for (const sceneId of sceneIds) {
        const existing = findJobByPair(next, sceneId, null)
        if (!existing || existing.state === 'done') continue
        const target = Math.max(Math.max(1, existing.done), existing.count + delta)
        next = setSceneSameCount(next, sceneId, target, nowIso)
    }
    return next
}

/**
 * Selects the next runnable job respecting `rules.order` (`character` vs `scene`) and `rules.fillMode`.
 * Never picks `'done'`, `'error'`, or jobs with 0 effective remaining images.
 */
export function selectNextRunnableJob(
    jobs: readonly ProductionJobRecord[],
    rules: ProductionRules,
    sceneOrder: readonly string[],
    characterOrder: readonly string[],
    baselineExistingByPair: Readonly<Record<string, number>>,
): ProductionJobRecord | null {
    const candidates = jobs.filter(job => {
        if (job.state !== 'wait') return false
        return getJobRemainingCount(job, rules, baselineExistingByPair) > 0
    })
    if (candidates.length === 0) return null

    const sceneRank = new Map<string, number>()
    sceneOrder.forEach((id, i) => sceneRank.set(id, i))
    const charRank = new Map<string, number>()
    characterOrder.forEach((id, i) => charRank.set(id, i + 1))

    const sRank = (sceneId: string) => sceneRank.get(sceneId) ?? Number.MAX_SAFE_INTEGER
    const cRank = (charId: string | null) => (charId === null ? 0 : (charRank.get(charId) ?? Number.MAX_SAFE_INTEGER))

    candidates.sort((a, b) => {
        if (rules.order === 'character') {
            return (cRank(a.characterId) - cRank(b.characterId))
                || (sRank(a.sceneId) - sRank(b.sceneId))
                || a.createdAt.localeCompare(b.createdAt)
                || a.id.localeCompare(b.id)
        }
        return (sRank(a.sceneId) - sRank(b.sceneId))
            || (cRank(a.characterId) - cRank(b.characterId))
            || a.createdAt.localeCompare(b.createdAt)
            || a.id.localeCompare(b.id)
    })

    return candidates[0] ?? null
}

/**
 * Idempotent slot completion recorder (crash-safe for slot 0 as well as slot N).
 * Retains sequence high-water even if the job record was removed while in-flight.
 */
export function recordSlotCompletion(
    plan: ProductionPlanDocument,
    input: {
        readonly pairKey: string
        readonly slotSeq: number
        readonly spentAnlas: number
        readonly shot: ProductionRecentShot | null
        readonly markFresh: boolean
        readonly nowIso: string
    },
): ProductionPlanDocument {
    const prevSeq: ProductionPairSequenceState = plan.pairSequences[input.pairKey] ?? {
        nextSlotSeq: 0,
        lastRecordedSlotSeq: -1,
        nextAttemptSeq: 0,
        seedOffset: 0,
    }
    if (input.slotSeq <= prevSeq.lastRecordedSlotSeq) {
        // Already recorded before a crash — idempotent no-op, only clear matching inFlight if lingering.
        if (plan.inFlight && plan.inFlight.pairKey === input.pairKey && plan.inFlight.slotSeq === input.slotSeq) {
            return { ...plan, inFlight: null, updatedAt: input.nowIso }
        }
        return plan
    }

    const nextPairSequences: Record<string, ProductionPairSequenceState> = {
        ...plan.pairSequences,
        [input.pairKey]: {
            nextSlotSeq: Math.max(prevSeq.nextSlotSeq, input.slotSeq + 1),
            lastRecordedSlotSeq: input.slotSeq,
            nextAttemptSeq: prevSeq.nextAttemptSeq,
            seedOffset: prevSeq.seedOffset + 1,
        },
    }

    const nextJobs = plan.jobs.map(job => {
        if (job.pairKey !== input.pairKey) return job
        const nextDone = job.done + 1
        const effectiveRemaining = getJobRemainingCount(
            { ...job, done: nextDone, state: 'wait' },
            plan.rules,
            plan.baselineExistingByPair,
        )
        return {
            ...job,
            done: nextDone,
            state: effectiveRemaining <= 0 ? ('done' as const) : ('wait' as const),
            error: null,
            errorKind: null,
            attemptsOnCurrentSlot: 0,
            updatedAt: input.nowIso,
        }
    })

    const nextConsent: ProductionConsentRecord | null = plan.consent
        ? { ...plan.consent, spentAnlas: plan.consent.spentAnlas + Math.max(0, input.spentAnlas) }
        : null

    let nextRecent = plan.recentShots
    if (input.shot) {
        const deduped = plan.recentShots.filter(s => s.imageId !== input.shot!.imageId)
        nextRecent = [input.shot, ...deduped].slice(0, 64)
    }

    let nextFresh = plan.freshBySceneId
    if (input.markFresh && input.shot) {
        const sid = input.shot.sceneId
        nextFresh = {
            ...plan.freshBySceneId,
            [sid]: (plan.freshBySceneId[sid] ?? 0) + 1,
        }
    }

    return {
        ...plan,
        jobs: nextJobs,
        pairSequences: nextPairSequences,
        inFlight: null,
        consent: nextConsent,
        errorStreak: 0,
        recentShots: nextRecent,
        freshBySceneId: nextFresh,
        updatedAt: input.nowIso,
    }
}

/**
 * Toggles exclusion of a shot from the current run (`X` in History `대기열 결과`).
 * - Only mutates `job.done` when `shotRunId === plan.runId` (prevents corrupting counts for older runs).
 * - Exclude (`true`): `done = max(0, done - 1)` and transitions `'done'` back to `'wait'` for regeneration.
 * - Un-exclude (`false`): `done = done + 1`, and if `done > count` raises `count = done` to preserve regenerated shots.
 */
export function applyExcludeToggle(
    plan: ProductionPlanDocument,
    input: {
        readonly imageId: string
        readonly shotRunId: string | null
        readonly pairKey: string | null
        readonly excluded: boolean
        readonly nowIso?: string
    },
): ProductionPlanDocument {
    const nowIso = input.nowIso ?? new Date().toISOString()
    const nextRecent = plan.recentShots.map(shot => (
        shot.imageId === input.imageId ? { ...shot, excluded: input.excluded } : shot
    ))

    if (!input.pairKey || input.shotRunId !== plan.runId) {
        return { ...plan, recentShots: nextRecent, updatedAt: nowIso }
    }

    // Strict idempotency guard against rapid X key repeat or double-click.
    const alreadyExcluded = plan.excludedShotIds.includes(input.imageId)
    if (input.excluded === alreadyExcluded) {
        return { ...plan, recentShots: nextRecent, updatedAt: nowIso }
    }
    const nextExcludedShotIds = input.excluded
        ? [...plan.excludedShotIds, input.imageId]
        : plan.excludedShotIds.filter(id => id !== input.imageId)

    const nextJobs = plan.jobs.map(job => {
        if (job.pairKey !== input.pairKey) return job
        if (input.excluded) {
            const nextDone = Math.max(0, job.done - 1)
            const remaining = getJobRemainingCount(
                { ...job, done: nextDone, state: 'wait' },
                plan.rules,
                plan.baselineExistingByPair,
            )
            return {
                ...job,
                done: nextDone,
                state: job.state === 'done' && remaining > 0 ? ('wait' as const) : job.state,
                updatedAt: nowIso,
            }
        }
        const nextDone = job.done + 1
        const nextCount = Math.max(job.count, nextDone)
        const remaining = getJobRemainingCount(
            { ...job, count: nextCount, done: nextDone, state: 'wait' },
            plan.rules,
            plan.baselineExistingByPair,
        )
        return {
            ...job,
            done: nextDone,
            count: nextCount,
            state: remaining <= 0 && job.state !== 'run' ? ('done' as const) : job.state,
            updatedAt: nowIso,
        }
    })

    return {
        ...plan,
        jobs: nextJobs,
        recentShots: nextRecent,
        excludedShotIds: nextExcludedShotIds,
        updatedAt: nowIso,
    }
}

export function computeProductionStats(input: {
    readonly jobs: readonly ProductionJobRecord[]
    readonly rules: ProductionRules
    readonly baselineExistingByPair: Readonly<Record<string, number>>
    readonly perPairCostAnlas: Readonly<Record<string, number>>
    readonly recentShots: readonly ProductionRecentShot[]
    readonly avgMsPerImage?: number
}): ProductionStats {
    const avgMs = input.avgMsPerImage ?? DEFAULT_AVG_MS_PER_IMAGE
    let total = 0
    let done = 0
    let left = 0
    let runnableLeft = 0
    let errors = 0
    let finished = 0
    let totalCostAnlas = 0
    let hasUnfinished = false
    let hasPartialProgress = false
    const unfinishedScenes = new Set<string>()
    const unfinishedChars = new Set<string>()
    const unfinishedJobPairs = new Set<string>()

    for (const job of input.jobs) {
        const jobLeft = getJobRemainingCount(job, input.rules, input.baselineExistingByPair)
        const jobTarget = getJobEffectiveTarget(job, input.rules, input.baselineExistingByPair)
        total += jobTarget
        done += job.done
        if (job.state === 'done' || (job.state !== 'error' && jobLeft === 0)) {
            finished += 1
        }
        if (job.state === 'error') {
            errors += 1
        }
        if (job.state !== 'done' && jobLeft > 0) {
            left += jobLeft
            hasUnfinished = true
            unfinishedScenes.add(job.sceneId)
            unfinishedJobPairs.add(job.pairKey)
            if (job.characterId) unfinishedChars.add(job.characterId)
            if (job.done > 0) hasPartialProgress = true
            if (job.state !== 'error') {
                runnableLeft += jobLeft
                const perImage = Math.max(0, input.perPairCostAnlas[job.pairKey] ?? 0)
                totalCostAnlas += perImage * jobLeft
            }
        }
    }

    let redoCount = 0
    for (const shot of input.recentShots) {
        if (shot.excluded && unfinishedJobPairs.has(shot.pairKey)) {
            redoCount += 1
        }
    }

    const delayBonusMs = input.rules.delayMode === 'fixed'
        ? input.rules.delayFixedSec * 1_000
        : input.rules.delayMode === 'random'
            ? ((input.rules.delayRandomMinSec + input.rules.delayRandomMaxSec) / 2) * 1_000
            : 0
    const leftMs = runnableLeft > 0 ? runnableLeft * avgMs + Math.max(0, runnableLeft - 1) * delayBonusMs : 0

    return {
        total,
        done,
        left,
        runnableLeft,
        errors,
        finished,
        scenes: unfinishedScenes.size,
        characters: unfinishedChars.size,
        totalCostAnlas,
        leftMs,
        redoCount,
        hasUnfinished,
        hasPartialProgress,
    }
}

/**
 * Evaluates whether dispatching the next slot requires pausing for Anlas re-consent.
 * Never skips check for newly added pairs (missing entry defaults to 0 approved Anlas).
 */
export function evaluateProductionReconsent(input: {
    readonly consent: ProductionConsentRecord | null
    readonly pairJobId: string
    readonly nextSlotAnlas: number
    readonly remainingTotalAnlas: number
    readonly currentPricingBasis: string
}): ProductionReconsentDecision {
    const nextSlotAnlas = Math.max(0, Math.round(input.nextSlotAnlas))
    const remainingTotalAnlas = Math.max(0, Math.round(input.remainingTotalAnlas))
    const consent = input.consent

    if (!consent) {
        const needs = nextSlotAnlas > 0 || remainingTotalAnlas > 0
        return {
            required: needs,
            reason: needs ? 'no-consent' : 'none',
            nextSlotAnlas,
            approvedSlotAnlas: 0,
            remainingTotalAnlas,
            projectedTotalAnlas: remainingTotalAnlas,
            approvedTotalAnlas: 0,
            pricingBasis: input.currentPricingBasis,
        }
    }

    const approvedSlotAnlas = consent.approvedPerPairAnlas[input.pairJobId] ?? 0
    const projectedTotalAnlas = consent.spentAnlas + remainingTotalAnlas

    if (consent.pricingBasis !== input.currentPricingBasis && (nextSlotAnlas > 0 || remainingTotalAnlas > 0)) {
        return {
            required: true,
            reason: 'pricing-basis-changed',
            nextSlotAnlas,
            approvedSlotAnlas,
            remainingTotalAnlas,
            projectedTotalAnlas,
            approvedTotalAnlas: consent.approvedTotalAnlas,
            pricingBasis: input.currentPricingBasis,
        }
    }

    if (nextSlotAnlas > approvedSlotAnlas) {
        return {
            required: true,
            reason: 'per-image-increased',
            nextSlotAnlas,
            approvedSlotAnlas,
            remainingTotalAnlas,
            projectedTotalAnlas,
            approvedTotalAnlas: consent.approvedTotalAnlas,
            pricingBasis: input.currentPricingBasis,
        }
    }

    if (projectedTotalAnlas > consent.approvedTotalAnlas && (nextSlotAnlas > 0 || remainingTotalAnlas > 0)) {
        return {
            required: true,
            reason: 'total-budget-exceeded',
            nextSlotAnlas,
            approvedSlotAnlas,
            remainingTotalAnlas,
            projectedTotalAnlas,
            approvedTotalAnlas: consent.approvedTotalAnlas,
            pricingBasis: input.currentPricingBasis,
        }
    }

    return {
        required: false,
        reason: 'none',
        nextSlotAnlas,
        approvedSlotAnlas,
        remainingTotalAnlas,
        projectedTotalAnlas,
        approvedTotalAnlas: consent.approvedTotalAnlas,
        pricingBasis: input.currentPricingBasis,
    }
}
