import { describe, expect, it } from 'vitest'
import { createFragmentLookup, type FragmentSequenceSnapshot } from '@/domain/composition/fragment-resolver'
import {
    parseRandomizerBranch,
    resolvePromptRandomizer,
    resolveWorkbenchPrompt,
} from '@/domain/workbench/prompt-randomizer'

const EMPTY_SNAPSHOT: FragmentSequenceSnapshot = { revision: 1, counters: {} }

describe('domain/workbench/prompt-randomizer (3-pass deterministic pipeline)', () => {
    it('deterministically chooses one branch from ||a|b|c|| per seed and varies across seeds', () => {
        const seen = new Set<string>()
        for (let seed = 1; seed <= 30; seed++) {
            const first = resolvePromptRandomizer({
                text: '1girl, ||red dress|blue dress|white dress||, smile',
                seed,
                scope: 'test:basic',
            })
            const second = resolvePromptRandomizer({
                text: '1girl, ||red dress|blue dress|white dress||, smile',
                seed,
                scope: 'test:basic',
            })
            expect(first.resolvedText).toBe(second.resolvedText)
            expect(first.randomTrace.length).toBe(1)
            seen.add(first.resolvedText)
        }
        expect(seen.size).toBe(3)
        expect(seen.has('1girl, red dress, smile')).toBe(true)
        expect(seen.has('1girl, blue dress, smile')).toBe(true)
        expect(seen.has('1girl, white dress, smile')).toBe(true)
    })

    it('preserves NovelAI emphasis weight syntax (2::tag::, -0.8::feet::, cross-block ::) and <...> inside ||...||', () => {
        expect(parseRandomizerBranch('2::red dress')).toEqual({ weight: 1, text: '2::red dress' })
        expect(parseRandomizerBranch('2::smile::')).toEqual({ weight: 1, text: '2::smile::' })
        expect(parseRandomizerBranch('1.5::a, b::')).toEqual({ weight: 1, text: '1.5::a, b::' })
        expect(parseRandomizerBranch('-0.8::feet::')).toEqual({ weight: 1, text: '-0.8::feet::' })

        // Emphasis closing outside ||...|| is preserved intact
        const crossBlock = resolvePromptRandomizer({
            text: '||1.2::red hair|1.2::blue hair||, smile::',
            seed: 42,
            scope: 'test:cross-block',
        })
        expect(['1.2::red hair, smile::', '1.2::blue hair, smile::']).toContain(crossBlock.resolvedText)

        // <a|b> inside ||<a|b>|c|| is NOT split on the inner |
        const nestedAngle = resolvePromptRandomizer({
            text: '||<a|b>|c||',
            seed: 42,
            scope: 'test:nested-angle',
        })
        expect(['<a|b>', 'c']).toContain(nestedAngle.resolvedText)

        // Standalone 2::a|b:: without || is untouched
        const emphasisOnly = resolvePromptRandomizer({
            text: '2::a|b::, -0.8::feet::',
            seed: 42,
            scope: 'test:emphasis',
        })
        expect(emphasisOnly.resolvedText).toBe('2::a|b::, -0.8::feet::')

        // Emphasis inside ||...|| stays intact
        const inside = resolvePromptRandomizer({
            text: '||2::smile::|1.5::blush, shy::||',
            seed: 7,
            scope: 'test:emphasis-inside',
        })
        expect(['2::smile::', '1.5::blush, shy::']).toContain(inside.resolvedText)
    })

    it('leaves unclosed || verbatim and handles empty branches safely', () => {
        const unclosed = resolvePromptRandomizer({
            text: '1girl, ||red|blue',
            seed: 1,
            scope: 'test:unclosed',
        })
        expect(unclosed.resolvedText).toBe('1girl, ||red|blue')

        const trailingPipe = resolvePromptRandomizer({
            text: '||a|||',
            seed: 1,
            scope: 'test:trailing',
        })
        expect(trailingPipe.resolvedText).toBe('a|')
    })

    it('does not consume unselected sequential fragment counters in ||<*seqA>|<*seqB>||', () => {
        const lookup = createFragmentLookup([
            { id: 'frag-a', path: 'seqa', lines: ['alpha1', 'alpha2'] },
            { id: 'frag-b', path: 'seqb', lines: ['beta1', 'beta2'] },
        ])
        const result = resolveWorkbenchPrompt({
            text: '||<*seqA>|<*seqB>||',
            seed: 123,
            scope: 'test:seq-isolation',
            lookup,
            sequenceSnapshot: EMPTY_SNAPSHOT,
            mode: 'generate',
        })
        expect(result.success).toBe(true)
        expect(['alpha1', 'beta1']).toContain(result.resolvedText)
        // Crucial ADR-021 #5 invariant: ONLY ONE sequential counter advances!
        expect(result.sequenceCommitProposal?.changes.length).toBe(1)
        expect(result.usedFragmentIds.length).toBe(1)
    })

    it('protects slash choices inside ||1girl/solo|x|| until Pass 1 picks a branch, and expands ||...|| inside fragments in Pass 3', () => {
        const lookup = createFragmentLookup([
            { id: 'frag-outfit', path: 'outfit', lines: ['||red|blue|| dress'] },
        ])

        // Pass 3: fragment expanding to ||red|blue|| dress gets evaluated cleanly
        const fromFrag = resolveWorkbenchPrompt({
            text: '1girl, <outfit>',
            seed: 15,
            scope: 'test:pass3',
            lookup,
            sequenceSnapshot: EMPTY_SNAPSHOT,
            mode: 'generate',
        })
        expect(fromFrag.success).toBe(true)
        expect(['1girl, red dress', '1girl, blue dress']).toContain(fromFrag.resolvedText)

        // Pass 1 before Pass 2: ||1girl/solo|other|| picks one branch first, then slash applies only if chosen
        const outputs = new Set<string>()
        for (let seed = 1; seed <= 40; seed++) {
            const res = resolveWorkbenchPrompt({
                text: '||1girl/solo|other||',
                seed,
                scope: 'test:slash-guard',
                lookup,
                sequenceSnapshot: EMPTY_SNAPSHOT,
                mode: 'generate',
            })
            outputs.add(res.resolvedText)
        }
        expect(outputs.has('other')).toBe(true)
        expect(outputs.has('1girl') || outputs.has('solo')).toBe(true)
    })

    it('bypasses all randomizer and fragment expansion in verbatim mode and matches preview to generate for same seed', () => {
        const lookup = createFragmentLookup([
            { id: 'frag-hair', path: 'hair', lines: ['silver hair', 'black hair'] },
        ])

        const verbatim = resolveWorkbenchPrompt({
            text: '<hair>, ||red|blue||, # keep comment',
            seed: 9,
            scope: 'test:verbatim',
            lookup,
            sequenceSnapshot: EMPTY_SNAPSHOT,
            mode: 'generate',
            promptTextMode: 'verbatim',
        })
        expect(verbatim.resolvedText).toBe('<hair>, ||red|blue||, # keep comment')
        expect(verbatim.randomTrace).toEqual([])
        expect(verbatim.sequenceCommitProposal).toBeNull()

        const preview = resolveWorkbenchPrompt({
            text: '<*hair>, ||red|blue||',
            seed: 99,
            scope: 'test:preview-parity',
            lookup,
            sequenceSnapshot: EMPTY_SNAPSHOT,
            mode: 'preview',
        })
        const generated = resolveWorkbenchPrompt({
            text: '<*hair>, ||red|blue||',
            seed: 99,
            scope: 'test:preview-parity',
            lookup,
            sequenceSnapshot: EMPTY_SNAPSHOT,
            mode: 'generate',
        })
        expect(preview.resolvedText).toBe(generated.resolvedText)
        expect(preview.sequenceCommitProposal).toBeNull()
        expect(generated.sequenceCommitProposal?.changes.length).toBe(1)
    })
})
