import { describe, expect, it } from 'vitest'
import {
    applyExcludeToggle,
    computeProductionStats,
    evaluateProductionReconsent,
    folderPairState,
    makePairKey,
    pairState,
    recordSlotCompletion,
    selectNextRunnableJob,
    setPairs,
    toggleFolderPairs,
    togglePairs,
} from '@/domain/production/operations'
import {
    createDefaultProductionRules,
    createEmptyProductionPlan,
    type ProductionInFlightBinding,
} from '@/domain/production/types'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { resolveKeymap } from '@/domain/shortcuts/conflicts'
import { MemoryProductionPlanStorage } from '@/services/production/production-plan-repository'
import {
    ProductionScheduler,
    type ProductionBaselineCounterPort,
    type ProductionLiveContext,
    type ProductionLiveContextPort,
    type ProductionQueueJobInspection,
    type ProductionSlotDispatchOutcome,
    type ProductionSlotDispatchRequest,
    type ProductionSlotExecutorPort,
} from '@/services/production/production-scheduler'
import {
    buildWorkbenchGenerationPlan,
    estimateWorkbenchSceneCost,
} from '@/services/workbench/workbench-scene-generation'
import { putReferenceAsset } from '@/services/workbench/reference-asset-store'

const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function makeScene(id: string, prompt = '1girl, outdoors', steps = 28): SceneWorkbenchRecord {
    const own = createDefaultWorkbenchParts()
    return {
        sceneId: id,
        presetId: 'preset-default',
        flow: [{ kind: 'base' }, { kind: 'tag', text: prompt }],
        ucFlow: [{ kind: 'globalUc' }],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt,
        uc: '',
        characterIds: [],
        positions: {},
        own: {
            ...own,
            settings: {
                ...own.settings,
                model: 'nai-diffusion-4-5-full',
                steps,
            },
            size: { width: 832, height: 1216 },
        },
        syncedDocumentRevision: 1,
        updatedAt: '2026-12-05T10:00:00.000Z',
    }
}

function makeCharacter(
    id: string,
    name: string,
    folder = '주인공',
    precise = false,
    assetId?: string,
): WorkbenchCharacterRecord {
    return {
        id,
        folder,
        name,
        prompt: `${name.toLowerCase()}, silver hair`,
        uc: 'bad hands',
        flow: [{ kind: 'tag', text: `${name.toLowerCase()}, silver hair` }],
        ucFlow: [{ kind: 'tag', text: 'bad hands' }],
        ucUnpacked: [],
        cover: '',
        precise,
        preciseStrength: 0.8,
        refImages: assetId
            ? [{
                id: `ref-${id}`,
                name: `${name}.png`,
                thumbnail: SAMPLE_PNG_DATA_URL,
                assetId,
                strength: 0.85,
                fidelity: 0.75,
                preciseType: 'character&style',
            }]
            : [],
        createdAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
    }
}

function makeContext(opts: {
    scenes: Record<string, SceneWorkbenchRecord>
    characters: WorkbenchCharacterRecord[]
    state?: WorkbenchStateDocument
    opus?: boolean
    v5Allowance?: boolean
}): ProductionLiveContext {
    const state = opts.state ?? createDefaultWorkbenchState('2026-12-05T10:00:00.000Z')
    return {
        state,
        scenes: opts.scenes,
        sceneMeta: Object.keys(opts.scenes).map(id => ({
            id,
            name: id,
            folderId: 'folder-main',
            presetId: 'preset-default',
        })),
        presets: [],
        characters: opts.characters,
        folders: [{
            id: 'folder-main',
            displayName: '기본 출력',
            pathSegment: '',
            parentId: null,
            rootDirectory: 'E:/MockOut',
            useAbsolutePath: true,
            commonPrompt: '',
            autoUpload: false,
            r2ProfilePolicy: { mode: 'inherit' },
            r2BucketPolicy: { mode: 'inherit' },
            r2PrefixPolicy: { mode: 'inherit' },
        }],
        defaultOutputRoot: 'E:/MockOut',
        activeCredentialsAreOpus: opts.opus ?? true,
        v5OpusAllowanceAvailable: opts.v5Allowance ?? true,
    }
}

describe('Phase 8: Production Plan, Scheduler, Fault Injection & 5,200-image Scale', () => {
    it('completes 5,200 images (13 scenes x 20 chars x 20) with pause, injected transient errors, and zero concurrency overlap', async () => {
        const scenes: Record<string, SceneWorkbenchRecord> = {}
        for (let s = 1; s <= 13; s += 1) scenes[`s${s}`] = makeScene(`s${s}`)
        const chars: WorkbenchCharacterRecord[] = []
        for (let c = 1; c <= 20; c += 1) chars.push(makeCharacter(`c${c}`, `캐릭터${c}`, c <= 10 ? '주인공' : '조연'))

        const storage = new MemoryProductionPlanStorage()
        const ctx = makeContext({ scenes, characters: chars })
        const contextProvider: ProductionLiveContextPort = { getLiveContext: () => ctx }

        let activeCount = 0
        let maxConcurrent = 0
        let dispatchedTotal = 0
        let transientErrorsInjected = 0
        const seenSlotKeys = new Set<string>()
        const seenQueueJobIds = new Set<string>()
        let pausedOnce = false

        const executor: ProductionSlotExecutorPort = {
            async dispatchSlot(req: ProductionSlotDispatchRequest): Promise<ProductionSlotDispatchOutcome> {
                activeCount += 1
                maxConcurrent = Math.max(maxConcurrent, activeCount)
                try {
                    expect(seenQueueJobIds.has(req.inFlight.queueJobId)).toBe(false)
                    seenQueueJobIds.add(req.inFlight.queueJobId)
                    dispatchedTotal += 1

                    // Inject 5 transient rate-limit/timeout errors across the 5,200 run.
                    if (dispatchedTotal % 900 === 0 && transientErrorsInjected < 5) {
                        transientErrorsInjected += 1
                        return {
                            kind: 'failed',
                            errorKind: transientErrorsInjected % 2 === 0 ? 'rate-limited' : 'timeout',
                            message: 'Injected transient error',
                            billingConfirmed: false,
                        }
                    }

                    // Trigger mid-flight pause once: in-flight image must finish & count in `done`.
                    if (dispatchedTotal === 1234 && !pausedOnce) {
                        pausedOnce = true
                        scheduler.pause()
                    }

                    seenSlotKeys.add(req.inFlight.slotKey)
                    return {
                        kind: 'succeeded',
                        imageId: `img-${req.inFlight.slotKey}`,
                        thumbUrl: null,
                        createdAt: Date.now(),
                        spentAnlas: 0,
                    }
                } finally {
                    activeCount -= 1
                }
            },
            async inspectQueueJob(): Promise<ProductionQueueJobInspection> {
                return { state: 'missing' }
            },
            async awaitActiveQueueJob(): Promise<ProductionSlotDispatchOutcome> {
                throw new Error('not expected')
            },
            async resumeSpooledBatch(): Promise<ProductionSlotDispatchOutcome> {
                throw new Error('not expected')
            },
        }

        const scheduler = new ProductionScheduler({
            storage,
            contextProvider,
            executor,
            sleep: async () => undefined,
        })
        await scheduler.hydrateAndReconcile()
        scheduler.updateRules({ defaultCount: 20, retryPerJob: 2, pauseOnErrorStreak: 3 })

        const sceneIds = Object.keys(scenes)
        const t0 = performance.now()
        scheduler.toggleFolderPairs(sceneIds, chars.slice(0, 10).map(c => c.id))
        scheduler.toggleFolderPairs(sceneIds, chars.slice(10).map(c => c.id))
        const snapBefore = scheduler.getSnapshot()
        const setupMs = performance.now() - t0

        expect(snapBefore.plan.jobs.length).toBe(260)
        expect(snapBefore.stats.left).toBe(5_200)
        // Performance target: 5,200-image chip/folder toggle + snapshot well under 50ms
        expect(setupMs).toBeLessThan(50)

        // Start -> pauses cleanly right after image #1234 finishes
        await scheduler.start()
        await scheduler.waitUntilIdle()
        const midSnap = scheduler.getSnapshot()
        expect(midSnap.running).toBe(false)
        expect(midSnap.stats.done).toBe(seenSlotKeys.size)
        expect(midSnap.stats.done).toBeGreaterThan(1_200)
        expect(midSnap.stats.left).toBe(5_200 - midSnap.stats.done)

        // Resume and finish all 5,200 images
        await scheduler.start()
        await scheduler.waitUntilIdle()

        const finalSnap = scheduler.getSnapshot()
        expect(finalSnap.running).toBe(false)
        expect(finalSnap.stats.done).toBe(5_200)
        expect(finalSnap.stats.left).toBe(0)
        expect(finalSnap.stats.errors).toBe(0)
        expect(seenSlotKeys.size).toBe(5_200)
        expect(maxConcurrent).toBe(1)
        expect(transientErrorsInjected).toBe(5)
    }, 15_000)

    it('reconciles crashes before enqueue, after enqueue/success on slot 0, and while active without duplicates or lost counts', async () => {
        const scenes = { s1: makeScene('s1') }
        const chars = [makeCharacter('c1', '소라')]
        const ctx = makeContext({ scenes, characters: chars })
        const contextProvider: ProductionLiveContextPort = { getLiveContext: () => ctx }

        // Case A: Crash right after persisting inFlight (BEFORE durable queue enqueue)
        const storageA = new MemoryProductionPlanStorage()
        let crashA = true
        const execA: ProductionSlotExecutorPort = {
            async dispatchSlot() {
                throw new Error('should not be reached on crash A')
            },
            async inspectQueueJob() {
                return { state: 'missing' }
            },
            async awaitActiveQueueJob() {
                throw new Error('not expected')
            },
            async resumeSpooledBatch() {
                throw new Error('not expected')
            },
        }
        const schedA1 = new ProductionScheduler({
            storage: storageA,
            contextProvider,
            executor: execA,
            onAfterPersistInFlight: () => {
                if (crashA) {
                    crashA = false
                    throw new Error('SIMULATED_CRASH_BEFORE_ENQUEUE')
                }
            },
        })
        await schedA1.hydrateAndReconcile()
        schedA1.togglePairs(['s1'], 'c1')
        await schedA1.start()
        await schedA1.waitUntilIdle().catch(() => undefined)

        // Verify inFlight was persisted BEFORE the crash and restart reconciles cleanly.
        const savedA = storageA.peek()!
        expect(savedA.inFlight).not.toBeNull()
        const forcedInFlight: ProductionInFlightBinding = savedA.inFlight!

        const schedA2 = new ProductionScheduler({ storage: storageA, contextProvider, executor: execA })
        await schedA2.hydrateAndReconcile()
        expect(schedA2.getSnapshot().plan.inFlight).toBeNull()
        expect(schedA2.getSnapshot().plan.jobs[0].state).toBe('wait')
        expect(schedA2.getSnapshot().plan.jobs[0].done).toBe(0)

        // Case B: Crash right AFTER slot 0 succeeded in durable queue, BEFORE plan recorded completion
        const storageB = new MemoryProductionPlanStorage({
            ...savedA,
            jobs: savedA.jobs.map(j => ({ ...j, count: 1, done: 0, state: 'run', error: null, errorKind: null })),
            pairSequences: {},
            inFlight: forcedInFlight,
        })
        const execB: ProductionSlotExecutorPort = {
            ...execA,
            async inspectQueueJob() {
                return { state: 'succeeded', imageId: 'img-slot-0', thumbUrl: null, createdAt: Date.now() }
            },
        }
        const schedB = new ProductionScheduler({ storage: storageB, contextProvider, executor: execB })
        await schedB.hydrateAndReconcile()
        expect(schedB.getSnapshot().plan.inFlight).toBeNull()
        expect(schedB.getSnapshot().plan.jobs[0].done).toBe(1)
        expect(schedB.getSnapshot().plan.jobs[0].state).toBe('done')
        expect(schedB.getSnapshot().plan.pairSequences[forcedInFlight.pairKey].lastRecordedSlotSeq).toBe(0)

        // Reconciling a second time is strictly idempotent (never increments done to 2!)
        const schedB2 = new ProductionScheduler({ storage: storageB, contextProvider, executor: execB })
        await schedB2.hydrateAndReconcile()
        expect(schedB2.getSnapshot().plan.jobs[0].done).toBe(1)
    })

    it('pauses before sending when mid-run scene edit makes generation paid, requiring re-consent', async () => {
        const scenes: Record<string, SceneWorkbenchRecord> = {
            s1: makeScene('s1', 'initial prompt', 28),
        }
        const chars = [makeCharacter('c1', '소라')]
        const storage = new MemoryProductionPlanStorage()
        let liveCtx = makeContext({ scenes, characters: chars })
        const contextProvider: ProductionLiveContextPort = { getLiveContext: () => liveCtx }

        const observedPrompts: string[] = []
        let dispatched = 0

        const executor: ProductionSlotExecutorPort = {
            async dispatchSlot(req): Promise<ProductionSlotDispatchOutcome> {
                dispatched += 1
                observedPrompts.push(req.liveContext.scenes[req.job.sceneId].prompt)
                // After image 1, user switches scene to per-scene settings with 50 steps (paid!) and edits prompt.
                if (dispatched === 1) {
                    const updatedScene: SceneWorkbenchRecord = {
                        ...liveCtx.scenes.s1,
                        prompt: 'edited mid-run prompt',
                        own: {
                            ...liveCtx.scenes.s1.own,
                            settings: { ...liveCtx.scenes.s1.own.settings, steps: 50 },
                        },
                        updatedAt: '2026-12-05T10:01:00.000Z',
                    }
                    const unpinnedState: WorkbenchStateDocument = {
                        ...liveCtx.state,
                        pins: [],
                        updatedAt: '2026-12-05T10:01:00.000Z',
                    }
                    liveCtx = makeContext({ state: unpinnedState, scenes: { s1: updatedScene }, characters: chars })
                }
                return {
                    kind: 'succeeded',
                    imageId: `img-${dispatched}`,
                    thumbUrl: null,
                    createdAt: Date.now(),
                    spentAnlas: req.inFlight.estimatedAnlas,
                }
            },
            async inspectQueueJob() { return { state: 'missing' } },
            async awaitActiveQueueJob() { throw new Error('not expected') },
            async resumeSpooledBatch() { throw new Error('not expected') },
        }

        const scheduler = new ProductionScheduler({ storage, contextProvider, executor, sleep: async () => undefined })
        await scheduler.hydrateAndReconcile()
        scheduler.updateRules({ defaultCount: 2 })
        scheduler.togglePairs(['s1'], null)

        await scheduler.start()
        await scheduler.waitUntilIdle()

        // Must have stopped after image 1 WITHOUT sending unconsented paid image 2!
        const pausedSnap = scheduler.getSnapshot()
        expect(dispatched).toBe(1)
        expect(pausedSnap.running).toBe(false)
        expect(pausedSnap.pendingConsent).not.toBeNull()
        expect(pausedSnap.pendingConsent?.isReconsent).toBe(true)
        expect(pausedSnap.pendingConsent?.nextSlotAnlas).toBeGreaterThan(0)

        // Approving re-consent finishes image 2 with the updated live prompt
        await scheduler.approveConsentAndStart()
        await scheduler.waitUntilIdle()
        expect(dispatched).toBe(2)
        expect(observedPrompts).toEqual(['initial prompt', 'edited mid-run prompt'])
        expect(scheduler.getSnapshot().stats.done).toBe(2)
    })

    it('supports characterRefMode=off without mutating character originals and reflects 0 ref Anlas in cost & payload', async () => {
        const assetId = 'asset-phase8-ref'
        await putReferenceAsset({
            id: assetId,
            dataUrl: SAMPLE_PNG_DATA_URL,
            width: 1,
            height: 1,
            mimeType: 'image/png',
        }, { persistent: false })

        const state = createDefaultWorkbenchState()
        const scene = makeScene('s1')
        const charWithRef = makeCharacter('c1', '소라', '주인공', true, assetId)

        const costOn = estimateWorkbenchSceneCost({
            state,
            scene,
            characters: [charWithRef],
            count: 1,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            swapCharacter: charWithRef,
            characterRefMode: 'character',
        })
        const costOff = estimateWorkbenchSceneCost({
            state,
            scene,
            characters: [charWithRef],
            count: 1,
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            swapCharacter: charWithRef,
            characterRefMode: 'off',
        })
        expect(costOn.preciseRefCount).toBe(1)
        expect(costOn.totalAnlas).toBe(5)
        expect(costOff.preciseRefCount).toBe(0)
        expect(costOff.totalAnlas).toBe(0)
        expect(charWithRef.precise).toBe(true)

        const planOff = await buildWorkbenchGenerationPlan({
            state,
            scene,
            sceneName: 'Scene 1',
            folderId: 'folder-main',
            outputDirectory: 'E:/MockOut',
            useAbsolutePath: true,
            presets: [],
            characters: [charWithRef],
            count: 1,
            seedText: '',
            activeCredentialsAreOpus: true,
            v5OpusAllowanceAvailable: true,
            persistentAssets: false,
            productionOverride: {
                swapCharacter: charWithRef,
                extraPrompt: 'golden hour',
                characterRefMode: 'off',
                productionRunId: 'run-1',
                productionJobKey: makePairKey('s1', 'c1'),
                productionSlotKey: 'run-1:s1::c1:slot-0',
            },
        })
        expect(planOff.paramsTemplate.charImages).toBeUndefined()
        expect(planOff.assembledPrompt.endsWith('golden hour')).toBe(true)
        expect(planOff.paramsTemplate.characterPrompts?.[0]?.prompt).toContain('silver hair')
    })

    it('subtracts baseline existing images in fillMode=fill without double-subtraction, and handles exclude/regenerate cleanly', async () => {
        const scenes = { s1: makeScene('s1') }
        const chars = [makeCharacter('c1', '소라')]
        const ctx = makeContext({ scenes, characters: chars })
        const storage = new MemoryProductionPlanStorage()
        const pairKey = makePairKey('s1', 'c1')

        const baselineCounter: ProductionBaselineCounterPort = {
            async countExistingForPairs() {
                // 3 existing active non-excluded images from previous runs
                return { [pairKey]: 3 }
            },
        }
        const seenSeeds: number[] = []
        let genSeq = 0
        const executor: ProductionSlotExecutorPort = {
            async dispatchSlot(req): Promise<ProductionSlotDispatchOutcome> {
                genSeq += 1
                seenSeeds.push(req.seedOffset)
                return {
                    kind: 'succeeded',
                    imageId: `img-${genSeq}`,
                    thumbUrl: null,
                    createdAt: Date.now(),
                    spentAnlas: 0,
                }
            },
            async inspectQueueJob() { return { state: 'missing' } },
            async awaitActiveQueueJob() { throw new Error('not expected') },
            async resumeSpooledBatch() { throw new Error('not expected') },
        }

        const scheduler = new ProductionScheduler({
            storage,
            contextProvider: { getLiveContext: () => ctx },
            executor,
            baselineCounter,
            sleep: async () => undefined,
        })
        await scheduler.hydrateAndReconcile()
        scheduler.updateRules({ defaultCount: 5, fillMode: 'fill' })
        scheduler.togglePairs(['s1'], 'c1')
        await scheduler.refreshBaselineCounts()

        expect(scheduler.getSnapshot().stats.left).toBe(2)
        await scheduler.start()
        await scheduler.waitUntilIdle()

        // Generated exactly 2 images (5 target - 3 existing), starting seedOffset at 3, 4 (never repeating 0..2)!
        expect(genSeq).toBe(2)
        expect(seenSeeds).toEqual([3, 4])
        expect(scheduler.getSnapshot().stats.done).toBe(2)
        expect(scheduler.getSnapshot().stats.left).toBe(0)

        // Exclude 1 image from current run -> 1 replacement enters waiting queue
        const runId = scheduler.getSnapshot().plan.runId
        scheduler.toggleShotExcluded({
            imageId: 'img-1',
            shotRunId: runId,
            pairKey,
            excluded: true,
        })
        expect(scheduler.getSnapshot().stats.left).toBe(1)
        expect(scheduler.getSnapshot().stats.redoCount).toBe(1)

        // Regenerate missing 1 image
        await scheduler.start()
        await scheduler.waitUntilIdle()
        expect(genSeq).toBe(3)
        expect(scheduler.getSnapshot().stats.done).toBe(2)
        expect(scheduler.getSnapshot().stats.left).toBe(0)

        // Un-excluding img-1 raises count so newly generated replacement is preserved (done=3, count=6 >= baseline+done)
        const updated = applyExcludeToggle(scheduler.getSnapshot().plan, {
            imageId: 'img-1',
            shotRunId: runId,
            pairKey,
            excluded: false,
        })
        expect(updated.jobs[0].done).toBe(3)
        expect(updated.jobs[0].count).toBeGreaterThanOrEqual(3)

        // Excluding a shot from an OLDER run must NOT decrement current run's done
        const untouched = applyExcludeToggle(updated, {
            imageId: 'old-img-99',
            shotRunId: 'some-older-run',
            pairKey,
            excluded: true,
        })
        expect(untouched.jobs[0].done).toBe(3)
    })

    it('resumes spooled-paused durable jobs via resumeSpooledBatch without re-dispatching, and stops immediately on 402/401', async () => {
        const scenes = { s1: makeScene('s1') }
        const chars = [makeCharacter('c1', '소라')]
        const ctx = makeContext({ scenes, characters: chars })
        const storage = new MemoryProductionPlanStorage()

        let dispatchCount = 0
        let resumeCount = 0
        const executor: ProductionSlotExecutorPort = {
            async dispatchSlot(): Promise<ProductionSlotDispatchOutcome> {
                dispatchCount += 1
                return { kind: 'spooled-paused', message: 'Disk full while writing spooled image' }
            },
            async inspectQueueJob() { return { state: 'missing' } },
            async awaitActiveQueueJob() { throw new Error('not expected') },
            async resumeSpooledBatch(): Promise<ProductionSlotDispatchOutcome> {
                resumeCount += 1
                return { kind: 'succeeded', imageId: 'img-spooled-ok', thumbUrl: null, createdAt: Date.now(), spentAnlas: 0 }
            },
        }

        const scheduler = new ProductionScheduler({
            storage,
            contextProvider: { getLiveContext: () => ctx },
            executor,
            sleep: async () => undefined,
        })
        await scheduler.hydrateAndReconcile()
        scheduler.togglePairs(['s1'], 'c1')
        await scheduler.start()
        await scheduler.waitUntilIdle()

        expect(dispatchCount).toBe(1)
        expect(scheduler.getSnapshot().plan.inFlight?.spooledPaused).toBe(true)
        expect(scheduler.getSnapshot().plan.jobs[0].state).toBe('error')

        // Retry + start resumes spooled batch without calling dispatchSlot a second time!
        scheduler.retryAllErrors()
        await scheduler.start()
        await scheduler.waitUntilIdle()
        expect(dispatchCount).toBe(1)
        expect(resumeCount).toBe(1)
        expect(scheduler.getSnapshot().stats.done).toBe(1)

        // Fatal 402 stops immediately with 0 retries even when retryPerJob=3
        let calls402 = 0
        const sched402 = new ProductionScheduler({
            storage: new MemoryProductionPlanStorage(),
            contextProvider: { getLiveContext: () => ctx },
            executor: {
                ...executor,
                async dispatchSlot() {
                    calls402 += 1
                    return { kind: 'failed', errorKind: 'insufficient-anlas', message: 'Anlas 부족', billingConfirmed: false }
                },
            },
            sleep: async () => undefined,
        })
        await sched402.hydrateAndReconcile()
        sched402.updateRules({ retryPerJob: 3 })
        sched402.togglePairs(['s1'], 'c1')
        await sched402.start()
        await sched402.waitUntilIdle()
        expect(calls402).toBe(1)
        expect(sched402.getSnapshot().plan.jobs[0].errorKind).toBe('insufficient-anlas')
    })

    it('preserves sequence high-water when an in-flight job is removed and re-added, and checks keymap defaults', () => {
        const plan = createEmptyProductionPlan('run-seq')
        const { jobs } = togglePairs(plan.jobs, ['s1'], 'c1', 2)
        // Simulate slot 0 completion after job was removed while in-flight
        const removed = { ...plan, jobs: [] }
        const recorded = recordSlotCompletion(removed, {
            pairKey: makePairKey('s1', 'c1'),
            slotSeq: 0,
            spentAnlas: 0,
            shot: null,
            markFresh: false,
            nowIso: '2026-12-05T10:00:00.000Z',
        })
        expect(recorded.pairSequences[makePairKey('s1', 'c1')].nextSlotSeq).toBe(1)
        expect(recorded.pairSequences[makePairKey('s1', 'c1')].lastRecordedSlotSeq).toBe(0)

        // Pair/folder helpers & ordering
        expect(pairState(jobs, ['s1'], 'c1')).toBe('all')
        expect(folderPairState(jobs, ['s1'], ['c1', 'c2'])).toBe('some')
        const updated = setPairs(jobs, ['s1'], 'c1', { count: 5, extraPrompt: 'rain', folderOverride: 'E:/Custom' }, 1)
        expect(updated.updatedCount).toBe(1)
        expect(updated.jobs[0].extraPrompt).toBe('rain')
        expect(updated.jobs[0].folderOverride).toBe('E:/Custom')

        const rules = createDefaultProductionRules()
        const multi = toggleFolderPairs([], ['s1', 's2'], ['c1', 'c2'], 1).jobs
        const firstByChar = selectNextRunnableJob(multi, { ...rules, order: 'character' }, ['s1', 's2'], ['c1', 'c2'], {})
        const firstByScene = selectNextRunnableJob(multi, { ...rules, order: 'scene' }, ['s1', 's2'], ['c1', 'c2'], {})
        expect(firstByChar?.pairKey).toBe(makePairKey('s1', 'c1'))
        expect(firstByScene?.pairKey).toBe(makePairKey('s1', 'c1'))

        // Reconsent guard catches newly added paid pair (missing entry treated as 0!)
        const reconsent = evaluateProductionReconsent({
            consent: {
                runId: 'run-1',
                approvedTotalAnlas: 100,
                spentAnlas: 0,
                approvedPerPairAnlas: {},
                pricingBasis: 'all-active-opus',
                approvedAt: '2026-12-05T10:00:00.000Z',
            },
            pairJobId: 'pair:s1:c_new',
            nextSlotAnlas: 5,
            remainingTotalAnlas: 5,
            currentPricingBasis: 'all-active-opus',
        })
        expect(reconsent.required).toBe(true)
        expect(reconsent.reason).toBe('per-image-increased')

        // Compute stats sanity
        const stats = computeProductionStats({
            jobs: updated.jobs,
            rules,
            baselineExistingByPair: {},
            perPairCostAnlas: { [makePairKey('s1', 'c1')]: 5 },
            recentShots: [],
        })
        expect(stats.left).toBe(5)
        expect(stats.totalCostAnlas).toBe(25)

        // Keymap integrity for Phase 8 bindings
        const resolved = resolveKeymap({})
        expect(resolved.upgradeConflicts).toHaveLength(0)
        expect(resolved.bindings['production.toggleRules']).toBe('F4')
        expect(resolved.bindings['production.editPair']).toBe('F2')
        expect(resolved.bindings['production.toggleView']).toBe('V')
        expect(resolved.bindings['production.retryAllErrors']).toBe('Shift+R')
        expect(resolved.bindings['gallery.selectMode']).toBe('S')
        expect(resolved.bindings['history.excludeResult']).toBe('X')
        expect(resolved.bindings['global.generate']).toBe('Ctrl+Enter')
        expect(resolved.bindings['global.queuePause']).toBe('Ctrl+.')
    })

    it('enforces concurrent start() mutex, fresh queueJobId/idempotencyKey on manual retry, 401 fatal stop, startup active/spooled recovery, distinct ordering, and double-exclude idempotency', async () => {
        const scenes = { s1: makeScene('s1'), s2: makeScene('s2') }
        const chars = [makeCharacter('c1', '소라'), makeCharacter('c2', '하루')]
        const ctx = makeContext({ scenes, characters: chars })
        const contextProvider: ProductionLiveContextPort = { getLiveContext: () => ctx }

        // 1. Concurrent start() mutex: two simultaneous start() calls must never overlap dispatchSlot
        let activeNow = 0
        let maxActive = 0
        let totalDispatches = 0
        const mutexExec: ProductionSlotExecutorPort = {
            async dispatchSlot(req): Promise<ProductionSlotDispatchOutcome> {
                activeNow += 1
                maxActive = Math.max(maxActive, activeNow)
                totalDispatches += 1
                await new Promise(resolve => setTimeout(resolve, 10))
                activeNow -= 1
                return {
                    kind: 'succeeded',
                    imageId: `mutex-img-${totalDispatches}`,
                    thumbUrl: null,
                    createdAt: Date.now(),
                    spentAnlas: req.inFlight.estimatedAnlas,
                }
            },
            async inspectQueueJob() { return { state: 'missing' } },
            async awaitActiveQueueJob() { throw new Error('not expected') },
            async resumeSpooledBatch() { throw new Error('not expected') },
        }
        const mutexSched = new ProductionScheduler({
            storage: new MemoryProductionPlanStorage(),
            contextProvider,
            executor: mutexExec,
            sleep: async () => undefined,
        })
        await mutexSched.hydrateAndReconcile()
        mutexSched.togglePairs(['s1'], 'c1')
        await Promise.all([mutexSched.start(), mutexSched.start()])
        await mutexSched.waitUntilIdle()
        expect(maxActive).toBe(1)
        expect(totalDispatches).toBe(1)

        // 2. Manual retryJob / retryAllErrors generates brand-new queueJobId & idempotencyKey
        const retrySeenJobIds: string[] = []
        const retrySeenIdempKeys: string[] = []
        let failFirst = true
        const retrySched = new ProductionScheduler({
            storage: new MemoryProductionPlanStorage(),
            contextProvider,
            executor: {
                async dispatchSlot(req): Promise<ProductionSlotDispatchOutcome> {
                    retrySeenJobIds.push(req.inFlight.queueJobId)
                    retrySeenIdempKeys.push(req.inFlight.idempotencyKey)
                    if (failFirst) {
                        failFirst = false
                        return { kind: 'failed', errorKind: 'network', message: 'Network drop', billingConfirmed: false }
                    }
                    return { kind: 'succeeded', imageId: 'img-retried', thumbUrl: null, createdAt: Date.now(), spentAnlas: 0 }
                },
                async inspectQueueJob() { return { state: 'missing' } },
                async awaitActiveQueueJob() { throw new Error('not expected') },
                async resumeSpooledBatch() { throw new Error('not expected') },
            },
            sleep: async () => undefined,
        })
        await retrySched.hydrateAndReconcile()
        retrySched.updateRules({ retryPerJob: 0, pauseOnErrorStreak: 1 })
        retrySched.togglePairs(['s1'], 'c1')
        await retrySched.start()
        await retrySched.waitUntilIdle()
        expect(retrySched.getSnapshot().stats.errors).toBe(1)
        expect(retrySched.getSnapshot().stats.runnableLeft).toBe(0)

        expect(retrySched.retryAllErrors()).toBe(1)
        await retrySched.start()
        await retrySched.waitUntilIdle()
        expect(retrySeenJobIds).toHaveLength(2)
        expect(retrySeenJobIds[0]).not.toBe(retrySeenJobIds[1])
        expect(retrySeenIdempKeys[0]).not.toBe(retrySeenIdempKeys[1])
        expect(retrySched.getSnapshot().stats.done).toBe(1)

        // 3. Fatal 401 authentication error stops immediately with 0 retries even when retryPerJob=3
        let calls401 = 0
        const sched401 = new ProductionScheduler({
            storage: new MemoryProductionPlanStorage(),
            contextProvider,
            executor: {
                async dispatchSlot() {
                    calls401 += 1
                    return { kind: 'failed', errorKind: 'authentication', message: 'HTTP 401 Invalid token', billingConfirmed: false }
                },
                async inspectQueueJob() { return { state: 'missing' } },
                async awaitActiveQueueJob() { throw new Error('not expected') },
                async resumeSpooledBatch() { throw new Error('not expected') },
            },
            sleep: async () => undefined,
        })
        await sched401.hydrateAndReconcile()
        sched401.updateRules({ retryPerJob: 3 })
        sched401.togglePairs(['s1'], 'c1')
        await sched401.start()
        await sched401.waitUntilIdle()
        expect(calls401).toBe(1)
        expect(sched401.getSnapshot().plan.jobs[0].errorKind).toBe('authentication')

        // 4. Startup recovery for ACTIVE in-flight durable job (drains via awaitActiveQueueJob, never duplicates)
        const basePlan = createEmptyProductionPlan('run-active-rec')
        const activeJob = togglePairs([], ['s1'], 'c1', 2).jobs[0]
        const activeBinding: ProductionInFlightBinding = {
            jobId: activeJob.id,
            pairKey: activeJob.pairKey,
            slotSeq: 0,
            attemptSeq: 0,
            slotKey: 'run-active-rec:s1::c1:slot-0',
            queueBatchId: 'prod-batch-active-0',
            queueJobId: 'prod-job-active-0',
            idempotencyKey: 'prod-job-active-0',
            estimatedAnlas: 0,
            spooledPaused: false,
            startedAt: '2026-12-05T10:00:00.000Z',
        }
        let awaitedActiveCount = 0
        const activeStorage = new MemoryProductionPlanStorage({
            ...basePlan,
            jobs: [{ ...activeJob, state: 'run' }],
            inFlight: activeBinding,
        })
        const activeSched = new ProductionScheduler({
            storage: activeStorage,
            contextProvider,
            executor: {
                async dispatchSlot() { throw new Error('must not dispatch while draining startup active job') },
                async inspectQueueJob() { return { state: 'active', spooledPaused: false } },
                async awaitActiveQueueJob() {
                    awaitedActiveCount += 1
                    return { kind: 'succeeded', imageId: 'img-drained-0', thumbUrl: null, createdAt: Date.now(), spentAnlas: 0 }
                },
                async resumeSpooledBatch() { throw new Error('not expected') },
            },
            sleep: async () => undefined,
        })
        await activeSched.hydrateAndReconcile()
        await activeSched.waitUntilIdle()
        expect(awaitedActiveCount).toBe(1)
        expect(activeSched.getSnapshot().plan.inFlight).toBeNull()
        expect(activeSched.getSnapshot().plan.jobs[0].done).toBe(1)
        expect(activeSched.getSnapshot().plan.jobs[0].state).toBe('wait')

        // 5. Startup recovery for SPOOLED-PAUSED durable job (preserves spooledPaused for resume without re-dispatch)
        let resumedSpooledOnRestart = 0
        const spooledStorage = new MemoryProductionPlanStorage({
            ...basePlan,
            jobs: [{ ...activeJob, count: 1, state: 'run' }],
            inFlight: activeBinding,
        })
        const spooledSched = new ProductionScheduler({
            storage: spooledStorage,
            contextProvider,
            executor: {
                async dispatchSlot() { throw new Error('must not re-dispatch spooled-paused job') },
                async inspectQueueJob() { return { state: 'active', spooledPaused: true } },
                async awaitActiveQueueJob() { throw new Error('not expected') },
                async resumeSpooledBatch() {
                    resumedSpooledOnRestart += 1
                    return { kind: 'succeeded', imageId: 'img-spooled-rec', thumbUrl: null, createdAt: Date.now(), spentAnlas: 0 }
                },
            },
            sleep: async () => undefined,
        })
        await spooledSched.hydrateAndReconcile()
        expect(spooledSched.getSnapshot().plan.inFlight?.spooledPaused).toBe(true)
        expect(spooledSched.getSnapshot().plan.jobs[0].state).toBe('error')
        spooledSched.retryAllErrors()
        await spooledSched.start()
        await spooledSched.waitUntilIdle()
        expect(resumedSpooledOnRestart).toBe(1)
        expect(spooledSched.getSnapshot().stats.done).toBe(1)

        // 6. Distinct 'character' vs 'scene' scheduling order: 2nd job differs!
        const rules = createDefaultProductionRules()
        const gridJobs = toggleFolderPairs([], ['s1', 's2'], ['c1', 'c2'], 1).jobs
        const afterFirstDone = gridJobs.map(j => (
            j.pairKey === makePairKey('s1', 'c1') ? { ...j, done: 1, state: 'done' as const } : j
        ))
        const secondByChar = selectNextRunnableJob(afterFirstDone, { ...rules, order: 'character' }, ['s1', 's2'], ['c1', 'c2'], {})
        const secondByScene = selectNextRunnableJob(afterFirstDone, { ...rules, order: 'scene' }, ['s1', 's2'], ['c1', 'c2'], {})
        expect(secondByChar?.pairKey).toBe(makePairKey('s2', 'c1'))
        expect(secondByScene?.pairKey).toBe(makePairKey('s1', 'c2'))

        // 7. Double-exclude idempotency: excluding the same imageId twice must only decrement done ONCE
        const exclPlan = {
            ...createEmptyProductionPlan('run-excl'),
            jobs: [{ ...activeJob, count: 2, done: 2, state: 'done' as const }],
        }
        const once = applyExcludeToggle(exclPlan, {
            imageId: 'img-dup',
            shotRunId: 'run-excl',
            pairKey: activeJob.pairKey,
            excluded: true,
        })
        expect(once.jobs[0].done).toBe(1)
        expect(once.excludedShotIds).toContain('img-dup')
        const twice = applyExcludeToggle(once, {
            imageId: 'img-dup',
            shotRunId: 'run-excl',
            pairKey: activeJob.pairKey,
            excluded: true,
        })
        expect(twice.jobs[0].done).toBe(1)
        expect(twice.excludedShotIds).toHaveLength(1)
    })
})
