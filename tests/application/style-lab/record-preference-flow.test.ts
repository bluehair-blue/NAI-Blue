import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IndexedDbIntentAssessmentRepository } from '@/adapters/assessment/indexeddb-intent-assessment-repository'
import {
    recordArenaSkip,
    recordArenaTie,
    recordArenaWin,
} from '@/application/style-lab/record-preference'
import type { StyleLabRepository } from '@/application/style-lab/style-lab-repository'
import {
    createAssessmentRequirement,
    projectRunAcceptance,
    type IntentAssessmentRunBinding,
} from '@/domain/assessment/intent-assessment'
import {
    createStyleEvaluationContext,
    type PreferenceProjection,
    type StyleEvaluationContext,
    type StylePreferenceEvent,
} from '@/domain/style-lab'
import { flushAllPendingWrites, resetIndexedDBConnectionForRetry } from '@/lib/indexed-db'
import { IndexedDbStyleLabRepository } from '@/services/style-lab/indexeddb-style-lab-repository'

class MemoryStyleLabRepository implements Pick<
    StyleLabRepository,
    'appendPreferenceEvents' | 'listPreferenceEvents' | 'replacePreferenceProjections' | 'listPreferenceProjections'
> {
    readonly events: StylePreferenceEvent[] = []
    readonly contexts = new Map<string, StyleEvaluationContext>()
    projections: PreferenceProjection[] = []
    private readonly failProjectionWrite: boolean

    constructor(failProjectionWrite = false) {
        this.failProjectionWrite = failProjectionWrite
    }

    async appendPreferenceEvents(
        context: StyleEvaluationContext | null,
        events: readonly StylePreferenceEvent[],
    ): Promise<void> {
        if (context) this.contexts.set(context.id, context)
        this.events.push(...events)
    }

    async listPreferenceEvents(): Promise<StylePreferenceEvent[]> {
        return [...this.events]
    }

    async replacePreferenceProjections(projections: readonly PreferenceProjection[]): Promise<void> {
        if (this.failProjectionWrite) {
            throw new Error('projection cache unavailable')
        }
        this.projections = [...projections]
    }

    async listPreferenceProjections(): Promise<PreferenceProjection[]> {
        return [...this.projections]
    }
}

function evaluationContext(): StyleEvaluationContext {
    return createStyleEvaluationContext({
        prompt: { base: 'portrait, studio lighting' },
        plan: { model: 'nai-diffusion-4-5-full' },
        model: 'nai-diffusion-4-5-full',
        sampler: 'k_euler_ancestral',
        seedPack: [7],
        createdAt: 1,
    })
}

describe('Style Lab live preference recording & assessment isolation', () => {
    it('persists tie and skip while skip leaves the derived preference unchanged', async () => {
        const repository = new MemoryStyleLabRepository()
        const context = evaluationContext()
        const candidates = [{ id: 'left' }, { id: 'right' }]
        const tie = await recordArenaTie({
            candidates,
            leftId: 'left',
            rightId: 'right',
            context,
            repository: repository as unknown as StyleLabRepository,
            now: 10,
        })
        const skip = await recordArenaSkip({
            candidates,
            leftId: 'left',
            rightId: 'right',
            context,
            repository: repository as unknown as StyleLabRepository,
            now: 11,
        })

        expect(tie.event.action).toBe('pair-tie')
        expect(tie.projections.every(projection => projection.evidence === 0.75)).toBe(true)
        expect(skip.event.action).toBe('skip')
        expect(skip.projections).toEqual(tie.projections)
        expect(repository.events.map(event => event.action)).toEqual(['pair-tie', 'skip'])
    })

    it('returns committed evidence when only the derived projection cache write fails', async () => {
        const repository = new MemoryStyleLabRepository(true)
        const context = evaluationContext()
        const candidates = [{ id: 'left' }, { id: 'right' }]
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        try {
            const result = await recordArenaWin({
                candidates,
                winnerId: 'left',
                loserId: 'right',
                context,
                repository: repository as unknown as StyleLabRepository,
                now: 20,
            })

            expect(result.event.action).toBe('pair-win')
            expect(result.projections.find(item => item.comboId === 'left')?.mu).toBeGreaterThan(0)
            expect(repository.events).toEqual([result.event])
            expect(repository.projections).toEqual([])
            expect(warning).toHaveBeenCalledOnce()
        } finally {
            warning.mockRestore()
        }
    })

    describe('human intent assessment isolation', () => {
        beforeEach(() => {
            resetIndexedDBConnectionForRetry()
            vi.stubGlobal('indexedDB', new IDBFactory())
        })
        afterEach(async () => {
            await flushAllPendingWrites()
            resetIndexedDBConnectionForRetry()
            vi.unstubAllGlobals()
        })

        it('keeps human intent evidence and acceptance unchanged after Style Lab preference writes', async () => {
            const intent = new IndexedDbIntentAssessmentRepository()
            const style = new IndexedDbStyleLabRepository()
            const binding: IntentAssessmentRunBinding = {
                runId: 'isolation:run',
                planHash: `sha256:${'a'.repeat(64)}`,
                requirement: createAssessmentRequirement({
                    rubricId: 'isolation:rubric',
                    version: 1,
                    hardConstraints: [{ criterionId: 'subject', label: 'Subject present' }],
                    softCriteria: [],
                    acceptanceThreshold: 80,
                }, 1),
            }
            await intent.append(binding, {
                schemaVersion: 1,
                type: 'artifact-assessment',
                assessmentId: 'isolation:assessment',
                runId: binding.runId,
                planHash: binding.planHash,
                artifactId: 'left',
                rubricId: binding.requirement.rubric.rubricId,
                rubricVersion: 1,
                rubricHash: binding.requirement.rubricHash,
                evaluator: { kind: 'human', actorId: 'user:1' },
                hardConstraintResults: [{ criterionId: 'subject', result: 'pass' }],
                softScore: null,
                decision: 'accepted',
                supersedesAssessmentId: null,
                createdAt: '2026-09-05T00:00:00.000Z',
            })
            const before = await intent.read(binding.runId)
            if (before === null) throw new Error('Intent fixture did not persist')
            const projection = projectRunAcceptance(binding, ['left'], before.events)
            expect(projection.state).toBe('accepted')

            const candidates = [{ id: 'left' }, { id: 'right' }]
            const context = evaluationContext()
            const win = await recordArenaWin({
                candidates,
                winnerId: 'right',
                loserId: 'left',
                context,
                repository: style,
                now: 2,
            })
            expect(win.projections.find(item => item.comboId === 'right')!.mu)
                .toBeGreaterThan(win.projections.find(item => item.comboId === 'left')!.mu)

            await flushAllPendingWrites()
            const after = await intent.read(binding.runId)
            expect(after).toEqual(before)
            expect(projectRunAcceptance(binding, ['left'], after!.events)).toEqual(projection)

            resetIndexedDBConnectionForRetry()
            expect(await new IndexedDbIntentAssessmentRepository().read(binding.runId)).toEqual(before)
        })
    })
})
