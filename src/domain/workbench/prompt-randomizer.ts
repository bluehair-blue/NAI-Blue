/**
 * Deterministic 3-pass Prompt Randomizer (`||a|b||`) + Fragment (`<name>`) resolver (ADR-021 #5).
 *
 * Dependencies: domain/composition/{random,fragment-resolver,types}.ts only.
 * Interacts with: prompt assembly, generation plan/preview, token counter.
 * Why: integrates NovelAI Prompt Randomizer into `createDeterministicRandom` with
 * 3-pass evaluation (outer `||...||` → fragments → expanded `||...||`) so:
 * 1) unselected branches of `||<*x>|<*y>||` never consume sequential fragment counters,
 * 2) `||1girl/solo|x||` is not sliced prematurely by legacy slash syntax,
 * 3) `<fragment>` files containing `||a|b||` still evaluate after expansion,
 * 4) NovelAI `weight::...::` syntax and `promptTextMode: 'verbatim'` remain intact.
 */

import {
    DEFAULT_FRAGMENT_MAX_RECURSION,
    resolveFragments,
    type FragmentLookup,
    type FragmentResolutionIssue,
    type FragmentResolutionMode,
    type FragmentSelectionSource,
    type FragmentSequenceCommitProposal,
    type FragmentSequenceSnapshot,
    type FragmentStrictnessPolicy,
} from '@/domain/composition/fragment-resolver'
import {
    createDeterministicRandom,
    type DeterministicRandomStream,
    type RandomSelectionOption,
} from '@/domain/composition/random'
import type { EntityId, ProvenanceRef, RandomTraceEntry } from '@/domain/composition/types'

export interface PromptRandomizerOption {
    readonly weight: number
    readonly text: string
}

export interface ResolveRandomizerResult {
    readonly resolvedText: string
    readonly randomTrace: readonly RandomTraceEntry[]
}

export interface ResolveWorkbenchPromptInput {
    readonly text: string
    readonly seed: number
    readonly scope: string
    readonly lookup: FragmentLookup
    readonly sequenceSnapshot: FragmentSequenceSnapshot
    readonly mode: FragmentResolutionMode
    readonly strictness?: FragmentStrictnessPolicy
    readonly maxRecursion?: number
    readonly promptTextMode?: 'standard' | 'verbatim'
    readonly sourceRef?: ProvenanceRef
    readonly selectionSource?: FragmentSelectionSource
}

export interface ResolveWorkbenchPromptResult {
    readonly success: boolean
    readonly resolvedText: string
    readonly randomTrace: readonly RandomTraceEntry[]
    readonly warnings: readonly FragmentResolutionIssue[]
    readonly errors: readonly FragmentResolutionIssue[]
    readonly sequenceCommitProposal: FragmentSequenceCommitProposal | null
    readonly usedFragmentIds: readonly EntityId[]
}

const DEFAULT_RANDOMIZER_PROVENANCE: ProvenanceRef = Object.freeze({
    kind: 'external',
    source: 'prompt-randomizer',
})

/** Compact deterministic FNV-1a 32-bit hex fingerprint so stream keys never embed unbounded raw prompt text. */
function fingerprintRandomizerBody(body: string): string {
    let hash = 0x811c9dc5
    for (let i = 0; i < body.length; i++) {
        hash ^= body.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Returns a literal randomizer option with equal weight (1).
 * ADR-021 #5 defines equal-weight `||a|b||` so NovelAI `weight::...::` emphasis
 * (even when `::` closes outside the randomizer block) is never stripped or corrupted.
 */
export function parseRandomizerBranch(raw: string): PromptRandomizerOption {
    return { weight: 1, text: raw }
}

/**
 * Splits a randomizer body by top-level `|` separators while ignoring `|` inside
 * balanced `<...>` spans so `||<a|b>|c||` splits into `['<a|b>', 'c']`.
 */
function splitRandomizerOptions(body: string): string[] {
    const parts: string[] = []
    let current = ''
    let angleDepth = 0
    for (let i = 0; i < body.length; i++) {
        const ch = body[i]
        if (ch === '<') {
            angleDepth += 1
            current += ch
        } else if (ch === '>' && angleDepth > 0) {
            angleDepth -= 1
            current += ch
        } else if (ch === '|' && angleDepth === 0) {
            parts.push(current)
            current = ''
        } else {
            current += ch
        }
    }
    parts.push(current)
    return parts
}

function selectWeightedOption(
    options: readonly PromptRandomizerOption[],
    stream: DeterministicRandomStream,
    ruleId: string,
    sourceRef: ProvenanceRef,
    selectionSource?: FragmentSelectionSource,
): { readonly text: string; readonly trace: RandomTraceEntry } {
    if (options.length === 1) {
        const only = options[0]
        const selectionOptions: readonly RandomSelectionOption<string>[] = [{ value: only.text }]
        const draw = stream.select(selectionOptions, { ruleId, provenance: sourceRef })
        return { text: only.text, trace: draw.trace }
    }

    const totalWeight = options.reduce((sum, opt) => sum + opt.weight, 0)
    const hasCustomWeights = options.some(opt => opt.weight !== 1)

    if (!hasCustomWeights && !selectionSource) {
        const selectionOptions: readonly RandomSelectionOption<string>[] = options.map((opt, idx) => ({
            id: `opt-${idx}`,
            value: opt.text,
        }))
        const draw = stream.select(selectionOptions, { ruleId, provenance: sourceRef })
        return { text: draw.value, trace: draw.trace }
    }

    // Deterministic weighted draw via xorshift32 (or injected compatibility selectionSource).
    const ratio = selectionSource
        ? Math.min(0.999999999999, Math.max(0, selectionSource.nextFloat({
            ruleId,
            streamKey: ruleId,
            optionCount: options.length,
        })))
        : (() => {
            const draw = stream.nextInt(1_000_000, { ruleId, provenance: sourceRef })
            return draw.value / 1_000_000
        })()

    let threshold = ratio * totalWeight
    let pickedIndex = options.length - 1
    for (let i = 0; i < options.length; i++) {
        threshold -= options[i].weight
        if (threshold < 0) {
            pickedIndex = i
            break
        }
    }
    const picked = options[pickedIndex]
    const traceDraw = stream.select(
        [{ id: `opt-${pickedIndex}`, value: picked.text }],
        { ruleId, provenance: sourceRef },
    )
    return { text: picked.text, trace: traceDraw.trace }
}

/**
 * Finds the matching closing `||` for an opener starting at `openIndex`,
 * skipping `<...>` spans so `||<a||b>|c||` does not close prematurely.
 * Returns `-1` if unclosed (so unclosed `||` is safely preserved verbatim).
 */
function findClosingDoublePipe(text: string, openIndex: number): number {
    let cursor = openIndex + 2
    let angleDepth = 0
    while (cursor < text.length - 1) {
        const ch = text[cursor]
        if (ch === '<') {
            angleDepth += 1
            cursor += 1
            continue
        }
        if (ch === '>' && angleDepth > 0) {
            angleDepth -= 1
            cursor += 1
            continue
        }
        if (angleDepth === 0 && ch === '|' && text[cursor + 1] === '|') {
            return cursor
        }
        cursor += 1
    }
    return -1
}

/**
 * Evaluates `||opt1|opt2||` blocks in `text`.
 * When `skipAngleBrackets` is true, skips `<...>` spans so inline fragment syntax
 * like `<a|b>` or `<a||b>` is left for `resolveFragments`.
 */
export function resolvePromptRandomizer(input: {
    readonly text: string
    readonly seed: number
    readonly scope: string
    readonly passTag?: string
    readonly skipAngleBrackets?: boolean
    readonly sourceRef?: ProvenanceRef
    readonly selectionSource?: FragmentSelectionSource
}): ResolveRandomizerResult {
    const { text, seed, scope } = input
    if (!text.includes('||')) {
        return { resolvedText: text, randomTrace: [] }
    }

    const skipAngle = input.skipAngleBrackets ?? false
    const passTag = input.passTag ?? 'randomizer'
    const sourceRef = input.sourceRef ?? DEFAULT_RANDOMIZER_PROVENANCE
    const traces: RandomTraceEntry[] = []

    let out = ''
    let cursor = 0
    let occurrence = 0
    let insideAngleDepth = 0

    while (cursor < text.length) {
        const ch = text[cursor]

        if (skipAngle) {
            if (ch === '<') {
                insideAngleDepth += 1
                out += ch
                cursor += 1
                continue
            }
            if (ch === '>' && insideAngleDepth > 0) {
                insideAngleDepth -= 1
                out += ch
                cursor += 1
                continue
            }
        }

        if (insideAngleDepth === 0 && ch === '|' && text[cursor + 1] === '|') {
            const closeIdx = findClosingDoublePipe(text, cursor)
            if (closeIdx === -1) {
                // Unclosed `||`: preserve verbatim.
                out += text.slice(cursor)
                break
            }

            const body = text.slice(cursor + 2, closeIdx)
            const rawBranches = splitRandomizerOptions(body)
            const parsedOptions = rawBranches.map(parseRandomizerBranch)

            const streamScope = `${scope}:prompt-randomizer:${passTag}:${occurrence}:${fingerprintRandomizerBody(body)}`
            const stream = createDeterministicRandom(seed, streamScope)
            const { text: pickedText, trace } = selectWeightedOption(
                parsedOptions,
                stream,
                `prompt-randomizer:${passTag}:${occurrence}`,
                sourceRef,
                input.selectionSource,
            )

            traces.push(trace)
            out += pickedText
            occurrence += 1
            cursor = closeIdx + 2
            continue
        }

        out += ch
        cursor += 1
    }

    return {
        resolvedText: out,
        randomTrace: traces,
    }
}

/**
 * Full 3-pass deterministic resolution pipeline (ADR-021 #5):
 *   Pass 1: Evaluate outer `||...||` outside `<...>` (protects sequential fragment counters & slash options)
 *   Pass 2: Evaluate fragments (`<name>`, `<*name>`, `<a|b>`, `(a/b)`, `a/b`) via `resolveFragments`
 *   Pass 3: Evaluate any `||...||` newly introduced by expanded fragment files
 *
 * In `verbatim` mode, all three passes are bypassed and the input text is returned untouched.
 */
export function resolveWorkbenchPrompt(input: ResolveWorkbenchPromptInput): ResolveWorkbenchPromptResult {
    if (input.promptTextMode === 'verbatim') {
        return {
            success: true,
            resolvedText: input.text,
            randomTrace: [],
            warnings: [],
            errors: [],
            sequenceCommitProposal: null,
            usedFragmentIds: [],
        }
    }

    // Pass 1: Outer Prompt Randomizer outside `<...>`
    const pass1 = resolvePromptRandomizer({
        text: input.text,
        seed: input.seed,
        scope: input.scope,
        passTag: 'pass1',
        skipAngleBrackets: true,
        sourceRef: input.sourceRef,
        selectionSource: input.selectionSource,
    })

    // Pass 2: Existing fragment resolver (`<name>`, `<*name>`, `<a|b>`, `(a/b)`, `a/b`)
    const pass2 = resolveFragments({
        text: pass1.resolvedText,
        seed: input.seed,
        scope: input.scope,
        lookup: input.lookup,
        sequenceSnapshot: input.sequenceSnapshot,
        mode: input.mode,
        maxRecursion: input.maxRecursion ?? DEFAULT_FRAGMENT_MAX_RECURSION,
        strictness: input.strictness ?? 'compatible',
        sourceRef: input.sourceRef,
        selectionSource: input.selectionSource,
    })

    // Pass 3: Prompt Randomizer newly revealed by expanded `<fragment>` content
    const pass3 = pass2.resolvedText.includes('||')
        ? resolvePromptRandomizer({
            text: pass2.resolvedText,
            seed: input.seed,
            scope: input.scope,
            passTag: 'pass3',
            skipAngleBrackets: false,
            sourceRef: input.sourceRef,
            selectionSource: input.selectionSource,
        })
        : { resolvedText: pass2.resolvedText, randomTrace: [] }

    return {
        success: pass2.success,
        resolvedText: pass3.resolvedText,
        randomTrace: [...pass1.randomTrace, ...pass2.randomTrace, ...pass3.randomTrace],
        warnings: pass2.warnings,
        errors: pass2.errors,
        sequenceCommitProposal: pass2.sequenceCommitProposal,
        usedFragmentIds: pass2.usedFragmentIds,
    }
}
