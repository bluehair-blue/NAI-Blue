import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/indexed-db', () => {
    const store = new Map<string, string>()
    return {
        indexedDBStorage: {
            getItem: async (key: string) => store.get(key) ?? null,
            setItem: async (key: string, value: string) => { store.set(key, value) },
            removeItem: async (key: string) => { store.delete(key) },
        },
        getIndexedDBItemStrict: async (key: string) => store.get(key) ?? null,
        setIndexedDBItemStrict: async (key: string, value: string) => { store.set(key, value) },
        removeIndexedDBItemStrict: async (key: string) => { store.delete(key) },
    }
})

import {
    STYLE_LAB_MAX_DUEL_UNDO,
    STYLE_LAB_PAGE_SIZE,
    buildComboDisplayNumbers,
    describeDuelUndoResult,
    filterPickCombinations,
    hasComboSample,
    paginateList,
    rankStyleLabCombinations,
    selectDuelPair,
    selectUpcomingDuelPair,
    type StyleLabComboLike,
} from '@/domain/style-lab/workbench-workflow'
import { buildStyleLabPrompt, formatWeightedPromptTags, STYLE_LAB_DEFAULT_TEMPLATE, type WeightedPromptTag } from '@/lib/style-lab'
import { createSampleSettingsSnapshotFromWorkbench, PHASE10_DEFAULT_SAMPLE_TEMPLATE } from '@/lib/style-lab/sample-settings-snapshot'
import { buildStyleLabGenerationParams } from '@/lib/style-lab/build-style-lab-params'
import { captureCurrentStyleEvaluationContext } from '@/services/style-lab/capture-evaluation-context'
import { saveStyleCombinationAsPreset, STYLE_PRESET_FOLDER_NAME } from '@/services/style-lab/save-style-preset'
import { styleLabWorkbenchRuntime } from '@/services/style-lab/style-lab-workbench-runtime'
import { getMockWorkbenchSnapshot, resetMockWorkbenchForTest } from '@/services/workbench/mock-workbench-store'
import { useAuthStore } from '@/stores/auth-store'
import { useGenerationStore } from '@/stores/generation-store'
import { useStyleLabStore } from '@/stores/style-lab-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

function makeComboLike(overrides: Partial<StyleLabComboLike> & { id: string }): StyleLabComboLike {
    return {
        tags: [{ tag: 'artist_a', weight: 1.0, kind: 'artist' }],
        elo: 1200,
        wins: 0,
        losses: 0,
        ties: 0,
        battles: 0,
        favorite: false,
        locked: false,
        generation: 0,
        createdAt: 1000,
        previewThumbnail: 'data:image/svg+xml;base64,AA==',
        previewContextId: 'ctx-1',
        ...overrides,
    }
}

describe('Phase 10 Style Lab domain workflow', () => {
    it('prefers same previewContextId and avoids immediate repeats, with 2-combo fallback', () => {
        const c1 = makeComboLike({ id: 'c1', elo: 1200, battles: 0, createdAt: 1, previewContextId: 'ctx-a' })
        const c2 = makeComboLike({ id: 'c2', elo: 1205, battles: 0, createdAt: 2, previewContextId: 'ctx-b' })
        const c3 = makeComboLike({ id: 'c3', elo: 1240, battles: 0, createdAt: 3, previewContextId: 'ctx-a' })

        // Same context preferred over closer Elo in different context
        expect(selectDuelPair([c1, c2, c3])).toEqual(['c1', 'c3'])

        // Avoids immediate repeat (including after skip)
        expect(selectDuelPair([c1, c2, c3], [], ['c1', 'c3'])).toEqual(['c1', 'c2'])

        // Exact 2-combo fallback
        expect(selectDuelPair([c1, c3], [], ['c1', 'c3'])).toEqual(['c1', 'c3'])
    })

    it('excludes memory:// previewPath, non-native local paths, and archived combos from hasComboSample', () => {
        expect(hasComboSample({ previewPath: 'memory://tmp.png' }, true)).toBe(false)
        expect(hasComboSample({ previewPath: 'C:/img.png' }, false)).toBe(false)
        expect(hasComboSample({ previewPath: 'C:/img.png' }, true)).toBe(true)
        expect(hasComboSample({ previewThumbnail: 'data:image/png;base64,AA==', lifecycle: 'archived' }, true)).toBe(false)
    })

    it('falls back to a complete subject template when legacy default template has empty workbench base', () => {
        const wb = { ...useWorkbenchDataStore.getState().state, base: '' }
        const snap = createSampleSettingsSnapshotFromWorkbench(wb, STYLE_LAB_DEFAULT_TEMPLATE)
        expect(snap.promptTemplate).toBe(PHASE10_DEFAULT_SAMPLE_TEMPLATE)
    })

    it('returns non-overlapping upcoming duel pair only when >= 4 sampled combinations exist', () => {
        const combos = ['c1', 'c2', 'c3'].map((id, i) => makeComboLike({ id, createdAt: i + 1 }))
        expect(selectUpcomingDuelPair(combos, ['c1', 'c2'])).toBeNull()

        const four = [...combos, makeComboLike({ id: 'c4', createdAt: 4 })]
        const next = selectUpcomingDuelPair(four, ['c1', 'c2'])
        expect(next).toEqual(['c3', 'c4'])
    })

    it('ranks, filters, assigns display numbers, and paginates 50 per page with clamping', () => {
        const items = Array.from({ length: 105 }, (_, i) => makeComboLike({
            id: `c-${String(i + 1).padStart(3, '0')}`,
            elo: 1000 + i,
            battles: i % 2,
            favorite: i === 104,
            createdAt: 1000 + i,
        }))

        const ranked = rankStyleLabCombinations(items)
        expect(ranked[0].id).toBe('c-105')
        expect(filterPickCombinations(items, 'favorite').map(c => c.id)).toEqual(['c-105'])
        expect(filterPickCombinations(items, 'fresh').length).toBe(53)

        const nums = buildComboDisplayNumbers(items)
        expect(nums.get('c-001')).toBe(1)
        expect(nums.get('c-105')).toBe(105)

        const page3 = paginateList(ranked, 99, STYLE_LAB_PAGE_SIZE)
        expect(page3.page).toBe(3)
        expect(page3.totalPages).toBe(3)
        expect(page3.items.length).toBe(5)
        expect(page3.startIndex).toBe(100)
    })

    it('replaces both {조합} and legacy {{artist_tags}} placeholders cleanly', () => {
        const renderedKo = buildStyleLabPrompt(
            '{조합}, 1girl, upper body',
            '1.2::artist:foo ::, 0.9::artist:bar ::',
            { basePrompt: '', additionalPrompt: '', detailPrompt: '', inpaintingPrompt: '' },
        )
        expect(renderedKo).toBe('1.2::artist:foo ::, 0.9::artist:bar ::, 1girl, upper body')
        expect(renderedKo).not.toContain('{조합}')

        const renderedLegacy = buildStyleLabPrompt(
            '{{artist_tags}}, 1girl',
            '1.0::artist:foo ::',
            { basePrompt: '', additionalPrompt: '', detailPrompt: '', inpaintingPrompt: '' },
        )
        expect(renderedLegacy).toBe('1.0::artist:foo ::, 1girl')
    })
})

describe('Phase 10 Style Lab store helpers & settings isolation', () => {
    beforeEach(() => {
        useStyleLabStore.getState().resetLabData()
        styleLabWorkbenchRuntime.resetForTests()
        resetMockWorkbenchForTest()
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    it('updates tag weight cleanly, clears stale preview, and rejects locked or duplicate genomes', () => {
        const store = useStyleLabStore.getState()
        const t1: WeightedPromptTag[] = [
            { tag: 'alpha', artist: 'alpha', kind: 'artist', weight: 1.0 },
            { tag: 'beta', artist: 'beta', kind: 'artist', weight: 1.0 },
        ]
        const t2: WeightedPromptTag[] = [
            { tag: 'alpha', artist: 'alpha', kind: 'artist', weight: 1.2 },
            { tag: 'beta', artist: 'beta', kind: 'artist', weight: 1.0 },
        ]
        const id1 = store.addCombinationFromTags(t1)!
        const id2 = store.addCombinationFromTags(t2)!

        store.updateCombinationPreview(id1, {
            previewThumbnail: 'data:image/svg+xml;base64,AA==',
            previewSeed: 1234,
            previewContextId: 'ctx-1',
        })
        expect(useStyleLabStore.getState().combinations.find(c => c.id === id1)?.lifecycle).toBe('eligible')

        // Duplicate genome collision rejected
        expect(store.updateCombinationTagWeight(id1, 0, 1.2)).toBe('duplicate')

        // Valid weight edit clears stale preview and resets lifecycle to draft
        expect(store.updateCombinationTagWeight(id1, 0, 1.4)).toBe('ok')
        const updated = useStyleLabStore.getState().combinations.find(c => c.id === id1)!
        expect(updated.tags[0].weight).toBe(1.4)
        expect(updated.previewThumbnail).toBeUndefined()
        expect(updated.lifecycle).toBe('draft')

        // Locked combo rejected
        store.toggleLock(id2)
        expect(store.updateCombinationTagWeight(id2, 0, 0.8)).toBe('locked')

        // Previewing combo rejected as 'busy'
        store.updateCombinationPreview(id1, { isPreviewing: true })
        expect(store.updateCombinationTagWeight(id1, 0, 1.5)).toBe('busy')
        store.updateCombinationPreview(id1, { isPreviewing: false })
    })

    it('protects locked, favorite, and isPreviewing combinations in cleanupRemovable and restores with collision guard', () => {
        const store = useStyleLabStore.getState()
        const mk = (name: string) => store.addCombinationFromTags([
            { tag: name, artist: name, kind: 'artist', weight: 1.0 },
        ])!
        const idRemovable = mk('rem')
        const idLocked = mk('lck')
        const idFav = mk('fav')
        const idBusy = mk('busy')

        useStyleLabStore.setState(prev => ({
            combinations: prev.combinations.map(c => ({
                ...c,
                battles: 5,
                elo: 1050,
                locked: c.id === idLocked,
                favorite: c.id === idFav,
                isPreviewing: c.id === idBusy,
            })),
        }))

        const removed = useStyleLabStore.getState().cleanupRemovable(4, 1170)
        expect(removed.map(r => r.combo.id)).toEqual([idRemovable])
        const remainingIds = useStyleLabStore.getState().combinations.map(c => c.id)
        expect(remainingIds).toContain(idLocked)
        expect(remainingIds).toContain(idFav)
        expect(remainingIds).toContain(idBusy)
        expect(remainingIds).not.toContain(idRemovable)

        // Restoring returns original item; restoring a duplicate signature is ignored
        expect(useStyleLabStore.getState().restoreCombinations(removed)).toBe(1)
        expect(useStyleLabStore.getState().restoreCombinations(removed)).toBe(0)
    })

    it('isolates Style Lab evaluation context and params from retired generation-store sourceImage/mask', async () => {
        useGenerationStore.setState({
            sourceImage: 'data:image/png;base64,AAAA',
            mask: 'data:image/png;base64,BBBB',
            model: 'nai-diffusion-3',
            width: 1024,
            height: 1024,
        })

        const wbState = useWorkbenchDataStore.getState().state
        const snapshot = createSampleSettingsSnapshotFromWorkbench(wbState, '{조합}, 1girl, upper body')
        const ctxWithLegacy = captureCurrentStyleEvaluationContext([42], 1000, snapshot)
        useGenerationStore.setState({ sourceImage: null, mask: null })
        const ctxClean = captureCurrentStyleEvaluationContext([42], 1000, snapshot)
        expect(ctxWithLegacy.model).toBe(snapshot.model)
        expect(ctxWithLegacy.sampler).toBe(snapshot.sampler)
        expect(ctxWithLegacy.planHash).toBe(ctxClean.planHash)
        expect(ctxWithLegacy.id).toBe(ctxClean.id)

        useGenerationStore.setState({
            sourceImage: 'data:image/png;base64,AAAA',
            mask: 'data:image/png;base64,BBBB',
        })
        const id = useStyleLabStore.getState().addCombinationFromTags([
            { tag: 'alpha', artist: 'alpha', kind: 'artist', weight: 1.1 },
        ])!
        const combo = useStyleLabStore.getState().combinations.find(c => c.id === id)!
        const built = await buildStyleLabGenerationParams(combo, {
            seed: 42,
            sampleSettings: snapshot,
        })
        expect(built.success).toBe(true)
        if (built.success) {
            expect(built.params.model).toBe(snapshot.model)
            expect(built.params.width).toBe(snapshot.width)
            expect(built.params.height).toBe(snapshot.height)
            expect(built.params.image).toBeUndefined()
            expect(built.params.mask).toBeUndefined()
            expect(built.prompt).toContain('1.1::artist:alpha ::')
            expect(built.prompt).not.toContain('{조합}')
        }

        // Clean up retired store fields
        useGenerationStore.setState({ sourceImage: null, mask: null })
    })
})

describe('Phase 10 Style Lab runtime: duel undo, sampling, consent invalidation, preset saving', () => {
    beforeEach(() => {
        useStyleLabStore.getState().resetLabData()
        styleLabWorkbenchRuntime.resetForTests()
        resetMockWorkbenchForTest()
    })

    it('votes and undoes duel rounds (including skips and 50-round cap) with exact Elo rollback', () => {
        const store = useStyleLabStore.getState()
        const ids = ['a', 'b', 'c', 'd'].map(n => store.addCombinationFromTags([
            { tag: `artist_${n}`, artist: `artist_${n}`, kind: 'artist', weight: 1.0 },
        ])!)
        ids.forEach((id, idx) => {
            store.updateCombinationPreview(id, {
                previewThumbnail: `data:image/svg+xml;base64,AA${idx}==`,
                previewSeed: 100 + idx,
                previewContextId: 'ctx-shared',
            })
        })

        const snap0 = styleLabWorkbenchRuntime.getSnapshot()
        expect(snap0.duelPair).not.toBeNull()
        expect(snap0.nextDuelPair).not.toBeNull()
        const [firstLeft, firstRight] = snap0.duelPair!
        const leftBefore = useStyleLabStore.getState().combinations.find(c => c.id === firstLeft)!

        // Vote left wins -> undo -> exact Elo restored
        expect(styleLabWorkbenchRuntime.voteDuel(1)).toBe(true)
        const leftAfterWin = useStyleLabStore.getState().combinations.find(c => c.id === firstLeft)!
        expect(leftAfterWin.wins).toBe(1)
        expect(leftAfterWin.elo).toBeGreaterThan(leftBefore.elo)

        const nums = buildComboDisplayNumbers(useStyleLabStore.getState().combinations)
        expect(describeDuelUndoResult(styleLabWorkbenchRuntime.getSnapshot().lastDuelEntry, nums)).toContain('승')

        expect(styleLabWorkbenchRuntime.undoLastDuel()).toBe(true)
        const leftRestored = useStyleLabStore.getState().combinations.find(c => c.id === firstLeft)!
        expect(leftRestored.wins).toBe(0)
        expect(leftRestored.elo).toBe(leftBefore.elo)
        expect(styleLabWorkbenchRuntime.getSnapshot().duelPair).toEqual([firstLeft, firstRight])

        // Skip round is also undoable, and stack caps at 50
        const seenPairs = new Set<string>()
        for (let i = 0; i < STYLE_LAB_MAX_DUEL_UNDO + 5; i += 1) {
            const p = styleLabWorkbenchRuntime.getSnapshot().duelPair
            if (p) seenPairs.add([...p].sort().join('|'))
            expect(styleLabWorkbenchRuntime.voteDuel(i % 2 === 0 ? null : 0.5, true)).toBe(true)
        }
        // With 4 sampled combinations, must cross-match (> 2 distinct pairs, never stuck in A-B <-> C-D oscillation)
        expect(seenPairs.size).toBeGreaterThan(2)

        let undoCount = 0
        while (styleLabWorkbenchRuntime.undoLastDuel()) undoCount += 1
        expect(undoCount).toBe(STYLE_LAB_MAX_DUEL_UNDO)
    })

    it('samples sequentially in mock mode with one shared batch seed/context and invalidates consent on template/auth change', async () => {
        const store = useStyleLabStore.getState()
        const id1 = store.addCombinationFromTags([{ tag: 'artist_x', artist: 'artist_x', kind: 'artist', weight: 1.0 }])!
        const id2 = store.addCombinationFromTags([{ tag: 'artist_y', artist: 'artist_y', kind: 'artist', weight: 1.0 }])!
        store.updateSettings({ previewDelayMs: 0 })

        // Mock mode sequential sampling
        await styleLabWorkbenchRuntime.requestToggleSampling(true)
        const afterMock = useStyleLabStore.getState().combinations
        const c1 = afterMock.find(c => c.id === id1)!
        const c2 = afterMock.find(c => c.id === id2)!
        expect(c1.previewThumbnail).toMatch(/^data:image\/svg\+xml;base64,/)
        expect(c2.previewThumbnail).toMatch(/^data:image\/svg\+xml;base64,/)
        expect(c1.previewSeed).toBe(c2.previewSeed)
        expect(c1.previewContextId).toBe(c2.previewContextId)

        // Add unsampled combo and test paid Anlas consent + invalidation on template change
        store.addCombinationFromTags([{ tag: 'artist_z', artist: 'artist_z', kind: 'artist', weight: 1.0 }])
        useAuthStore.setState({
            token: 'test-token-non-opus',
            isVerified: true,
            slot1Enabled: true,
            tier: 'tablet',
            token2: '',
            isVerified2: false,
            slot2Enabled: false,
            tier2: 'unknown',
        })
        await styleLabWorkbenchRuntime.requestToggleSampling(false)
        expect(styleLabWorkbenchRuntime.getSnapshot().pendingConsent).not.toBeNull()

        // Changing prompt template MUST invalidate pending consent
        store.updateSettings({ promptTemplate: '{조합}, 1boy, outdoors' })
        expect(styleLabWorkbenchRuntime.getSnapshot().pendingConsent).toBeNull()

        useAuthStore.setState({ token: '', isVerified: false, tier: 'unknown' })
    })

    it('saves a combination as a Prompt Preset in folder 그림체 with exact weighted tags and deduplicated names', async () => {
        const store = useStyleLabStore.getState()
        const id = store.addCombinationFromTags([
            { tag: 'alpha', artist: 'alpha', kind: 'artist', weight: 1.2 },
            { tag: 'beta', artist: 'beta', kind: 'artist', weight: 0.8 },
        ])!
        const combo = useStyleLabStore.getState().combinations.find(c => c.id === id)!

        const first = await saveStyleCombinationAsPreset({ combo, displayNumber: 1, isMockMode: true })
        expect(first.folder).toBe(STYLE_PRESET_FOLDER_NAME)
        expect(first.name).toBe('조합 1')
        expect(first.prompt).toBe(formatWeightedPromptTags(combo.tags))

        const second = await saveStyleCombinationAsPreset({ combo, displayNumber: 1, isMockMode: true })
        expect(second.name).toBe('조합 1 (2)')
        const snap = getMockWorkbenchSnapshot()
        expect(snap?.presets.filter(p => p.folder === '그림체').length).toBeGreaterThanOrEqual(2)
    })
})
