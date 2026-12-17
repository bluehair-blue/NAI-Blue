import type {
    EntityId,
    PositivePromptSlot,
    PromptContribution,
} from './types'

export const CANONICAL_MAIN_PROMPT_SLOT_ORDER = [
    'base',
    'inpainting',
    'additional',
    'workflow',
    'detail',
] as const

export type CanonicalMainPromptSlot = typeof CANONICAL_MAIN_PROMPT_SLOT_ORDER[number]
export type PromptDedupePolicy = 'exact-token' | 'none' | 'verbatim'

export interface MainPromptText {
    base: string
    inpainting: string
    additional: string
    workflow: string
    detail: string
}

export interface CharacterPromptText {
    characterId: EntityId
    positive: string
    negative: string
}

/**
 * Intermediate prompt text after contribution ordering and merge operations.
 * A caller may resolve wildcard syntax in this serializable value before calling
 * `finalizePromptComposition`; wildcard resolution intentionally does not live in
 * this module.
 */
export interface PromptCompositionDraft {
    main: MainPromptText
    negative: string
    characters: CharacterPromptText[]
}

/** Optional target-local text that exists before ordered contribution operations. */
export interface InitialPromptComposition {
    main?: Partial<MainPromptText>
    negative?: string
    characters?: readonly CharacterPromptText[]
}

export interface FinalizedPromptComposition extends PromptCompositionDraft {
    positive: string
    dedupePolicy: PromptDedupePolicy
}

export type PromptDraftTarget =
    | { kind: 'positive'; slot: CanonicalMainPromptSlot }
    | { kind: 'negative' }
    | { kind: 'character'; characterId: EntityId; polarity: 'positive' | 'negative' }

export interface FinalizePromptOptions {
    dedupe?: PromptDedupePolicy
    /** Preserve Markdown headings, blank lines, and bullet/indent structure (used for V5 standard prompts). */
    preserveLineStructure?: boolean
}

export interface ComposePromptOptions {
    /** Preserve text when the caller already ran the pipeline's comment stage. */
    comments?: 'remove-full-line' | 'preserve'
    whitespace?: 'trim' | 'preserve'
    /** When true (V5 standard mode), join Markdown headings/bullets/multiline blocks with `\n` instead of `, `. */
    preserveLineStructure?: boolean
}

const SEPARATORS = {
    'comma-space': ', ',
    space: ' ',
    newline: '\n',
    none: '',
} as const

interface CharacterContributionGroup {
    characterId: EntityId
    positive: PromptContribution[]
    negative: PromptContribution[]
}

function emptyMainPromptText(): MainPromptText {
    return {
        base: '',
        inpainting: '',
        additional: '',
        workflow: '',
        detail: '',
    }
}

function emptyMainContributionGroups(): Record<CanonicalMainPromptSlot, PromptContribution[]> {
    return {
        base: [],
        inpainting: [],
        additional: [],
        workflow: [],
        detail: [],
    }
}

function compareStableText(left: string, right: string): number {
    if (left < right) return -1
    if (left > right) return 1
    return 0
}

function compareContributions(left: PromptContribution, right: PromptContribution): number {
    return compareStableText(left.orderKey, right.orderKey) || compareStableText(left.id, right.id)
}

function toCanonicalMainSlot(slot: PositivePromptSlot): CanonicalMainPromptSlot {
    switch (slot) {
        case 'base':
        case 'inpainting':
        case 'additional':
        case 'workflow':
        case 'detail':
            return slot
        // These v2 compatibility targets are workflow-owned positive prompt text.
        case 'scene':
        case 'style':
        case 'quality':
            return 'workflow'
    }
}

function separatorFor(contribution: PromptContribution): string {
    return SEPARATORS[contribution.separator ?? 'comma-space']
}

function needsLineBreakBetween(left: string, right: string): boolean {
    if (left.includes('\n') || right.includes('\n')) return true
    if (/^\s*(?:#|-\s)/.test(right)) return true
    const lastLeftLine = left.slice(left.lastIndexOf('\n') + 1)
    return /^\s*#/.test(lastLeftLine)
}

/**
 * Joins non-empty prompt segments. When `preserveLineStructure` is true (V5),
 * switches from `', '` to `'\n'` whenever either side is multiline, the right
 * side begins a Markdown heading (`#`) or bullet (`- `), or the left ends on a heading.
 */
export function joinStructuredPromptParts(
    parts: readonly string[],
    preserveLineStructure = false,
): string {
    const nonEmpty = parts.filter(part => part.length > 0)
    if (nonEmpty.length === 0) return ''
    if (!preserveLineStructure || nonEmpty.length === 1) return nonEmpty.join(', ')
    let joined = nonEmpty[0]
    for (let index = 1; index < nonEmpty.length; index += 1) {
        const next = nonEmpty[index]
        joined = needsLineBreakBetween(joined, next) ? `${joined}\n${next}` : `${joined}, ${next}`
    }
    return joined
}

function joinOperationText(
    left: string,
    right: string,
    separator: string,
    preserveLineStructure = false,
): string {
    if (left.length === 0) return right
    if (right.length === 0) return left
    if (preserveLineStructure && separator === ', ' && needsLineBreakBetween(left, right)) {
        return `${left}\n${right}`
    }
    return `${left}${separator}${right}`
}

function applyContribution(
    current: string,
    contribution: PromptContribution,
    options: ComposePromptOptions,
): string {
    const cleaned = (options.comments === 'preserve'
        ? contribution.text
        : removePromptCommentLines(contribution.text))
    const text = options.whitespace === 'preserve' ? cleaned : cleaned.trim()
    const preserveLines = options.preserveLineStructure === true

    switch (contribution.merge) {
        case 'append':
            return joinOperationText(current, text, separatorFor(contribution), preserveLines)
        case 'prepend':
            return joinOperationText(text, current, separatorFor(contribution), preserveLines)
        case 'replace':
            return text
    }
}

function mergeContributionGroup(
    contributions: readonly PromptContribution[],
    initialText = '',
    options: ComposePromptOptions = {},
): string {
    let result = initialText
    for (const contribution of [...contributions].sort(compareContributions)) {
        result = applyContribution(result, contribution, options)
    }
    return result
}

function finalizeLineStructuredText(text: string, policy: PromptDedupePolicy): string {
    const rawLines = text.split(/\r\n|\n|\r/)
    const outputLines: string[] = []

    for (const line of rawLines) {
        if (line.trim().length === 0) {
            if (outputLines.length > 0 && outputLines[outputLines.length - 1] !== '') {
                outputLines.push('')
            }
            continue
        }
        // Keep Markdown section headings (`# ...`, `## ...`) intact without comma-splitting.
        if (/^\s*#{1,6}(?:\s|$)/.test(line)) {
            outputLines.push(line.trimEnd())
            continue
        }
        const prefixMatch = /^(\s*(?:-\s+)?)/.exec(line)
        const prefix = prefixMatch ? prefixMatch[1] : ''
        const body = line.slice(prefix.length)
        const hadTrailingComma = /,\s*$/.test(body)
        // Dedupe per line only so distinct object/attribute keys (e.g. outer wear vs boots) never erase shared values.
        const lineSeen = new Set<string>()
        const tokens: string[] = []

        for (const rawToken of body.split(',')) {
            const token = rawToken.trim()
            if (token.length === 0) continue
            if (policy === 'exact-token' && lineSeen.has(token)) continue
            if (policy === 'exact-token') lineSeen.add(token)
            tokens.push(token)
        }
        if (tokens.length === 0) continue
        outputLines.push(`${prefix}${tokens.join(', ')}${hadTrailingComma ? ',' : ''}`)
    }

    while (outputLines.length > 0 && outputLines[outputLines.length - 1] === '') {
        outputLines.pop()
    }
    return outputLines.join('\n')
}

function finalizeText(
    text: string,
    policy: PromptDedupePolicy,
    seen?: Set<string>,
    preserveLineStructure = false,
): string {
    if (policy === 'verbatim') return text
    if (preserveLineStructure && (/[\r\n]/.test(text) || /^\s*(?:#|-\s)/.test(text))) {
        return finalizeLineStructuredText(text, policy)
    }
    const knownTokens = seen ?? new Set<string>()
    const result: string[] = []

    for (const rawToken of text.split(',')) {
        const token = rawToken.trim()
        if (token.length === 0) continue
        if (policy === 'exact-token' && knownTokens.has(token)) continue
        if (policy === 'exact-token') knownTokens.add(token)
        result.push(token)
    }

    return result.join(', ')
}

function joinMainPrompt(main: MainPromptText, preserveLineStructure = false): string {
    return joinStructuredPromptParts(
        CANONICAL_MAIN_PROMPT_SLOT_ORDER.map(slot => main[slot]),
        preserveLineStructure,
    )
}

/** Remove only lines whose first non-whitespace character is `#`. */
export function removePromptCommentLines(text: string): string {
    return text
        .split(/\r\n|\n|\r/)
        .filter(line => !/^\s*#/.test(line))
        .join('\n')
}

/**
 * Sort and merge contribution text without resolving wildcards or deduplicating
 * comma tokens. Tombstoned and disabled contributions do not participate.
 */
export function composePromptContributions(
    contributions: readonly PromptContribution[],
    initial: InitialPromptComposition = {},
    options: ComposePromptOptions = {},
): PromptCompositionDraft {
    const mainGroups = emptyMainContributionGroups()
    const negativeGroup: PromptContribution[] = []
    const characterGroups = new Map<EntityId, CharacterContributionGroup>()
    const initialCharacters = new Map(
        (initial.characters ?? []).map(character => [character.characterId, character]),
    )

    for (const contribution of contributions) {
        if (!contribution.enabled || contribution.deletedAt !== undefined) continue

        switch (contribution.target.kind) {
            case 'positive':
                mainGroups[toCanonicalMainSlot(contribution.target.slot)].push(contribution)
                break
            case 'negative':
                negativeGroup.push(contribution)
                break
            case 'character': {
                const characterId = contribution.target.characterId
                const group = characterGroups.get(characterId) ?? {
                    characterId,
                    positive: [],
                    negative: [],
                }
                group[contribution.target.polarity].push(contribution)
                characterGroups.set(characterId, group)
                break
            }
        }
    }

    const main = emptyMainPromptText()
    for (const slot of CANONICAL_MAIN_PROMPT_SLOT_ORDER) {
        main[slot] = mergeContributionGroup(mainGroups[slot], initial.main?.[slot] ?? '', options)
    }

    const characterIds = new Set([...initialCharacters.keys(), ...characterGroups.keys()])
    const characters = [...characterIds]
        .sort(compareStableText)
        .map(characterId => {
            const group = characterGroups.get(characterId)
            const initialCharacter = initialCharacters.get(characterId)
            return {
                characterId,
                positive: mergeContributionGroup(
                    group?.positive ?? [],
                    initialCharacter?.positive ?? '',
                    options,
                ),
                negative: mergeContributionGroup(
                    group?.negative ?? [],
                    initialCharacter?.negative ?? '',
                    options,
                ),
            }
        })

    return {
        main,
        negative: mergeContributionGroup(negativeGroup, initial.negative ?? '', options),
        characters,
    }
}

/**
 * Immutable text mapping boundary intended for a caller-owned wildcard resolver
 * or another text-only expansion step.
 */
export function mapPromptCompositionDraft(
    draft: PromptCompositionDraft,
    transform: (text: string, target: PromptDraftTarget) => string,
): PromptCompositionDraft {
    const main = emptyMainPromptText()
    for (const slot of CANONICAL_MAIN_PROMPT_SLOT_ORDER) {
        main[slot] = transform(draft.main[slot], { kind: 'positive', slot })
    }

    return {
        main,
        negative: transform(draft.negative, { kind: 'negative' }),
        characters: draft.characters.map(character => ({
            characterId: character.characterId,
            positive: transform(character.positive, {
                kind: 'character',
                characterId: character.characterId,
                polarity: 'positive',
            }),
            negative: transform(character.negative, {
                kind: 'character',
                characterId: character.characterId,
                polarity: 'negative',
            }),
        })),
    }
}

/** Async counterpart for caller-owned wildcard processors. */
export async function mapPromptCompositionDraftAsync(
    draft: PromptCompositionDraft,
    transform: (text: string, target: PromptDraftTarget) => string | Promise<string>,
): Promise<PromptCompositionDraft> {
    const main = emptyMainPromptText()
    for (const slot of CANONICAL_MAIN_PROMPT_SLOT_ORDER) {
        main[slot] = await transform(draft.main[slot], { kind: 'positive', slot })
    }

    const negative = await transform(draft.negative, { kind: 'negative' })
    const characters: CharacterPromptText[] = []
    for (const character of draft.characters) {
        characters.push({
            characterId: character.characterId,
            positive: await transform(character.positive, {
                kind: 'character',
                characterId: character.characterId,
                polarity: 'positive',
            }),
            negative: await transform(character.negative, {
                kind: 'character',
                characterId: character.characterId,
                polarity: 'negative',
            }),
        })
    }

    return { main, negative, characters }
}

/** Apply token dedupe after any caller-owned wildcard expansion. */
export function finalizePromptComposition(
    draft: PromptCompositionDraft,
    options: FinalizePromptOptions = {},
): FinalizedPromptComposition {
    const dedupePolicy = options.dedupe ?? 'exact-token'
    const preserveLineStructure = options.preserveLineStructure === true
    const positiveTokens = new Set<string>()
    const main = emptyMainPromptText()

    for (const slot of CANONICAL_MAIN_PROMPT_SLOT_ORDER) {
        main[slot] = finalizeText(draft.main[slot], dedupePolicy, positiveTokens, preserveLineStructure)
    }

    const characters = [...draft.characters]
        .sort((left, right) => compareStableText(left.characterId, right.characterId))
        .map(character => ({
            characterId: character.characterId,
            // Each character and polarity owns an independent dedupe scope.
            positive: finalizeText(character.positive, dedupePolicy, undefined, preserveLineStructure),
            negative: finalizeText(character.negative, dedupePolicy, undefined, preserveLineStructure),
        }))

    return {
        main,
        positive: joinMainPrompt(main, preserveLineStructure),
        negative: finalizeText(draft.negative, dedupePolicy, undefined, preserveLineStructure),
        characters,
        dedupePolicy,
    }
}

export function normalizePromptContributions(
    contributions: readonly PromptContribution[],
    options: FinalizePromptOptions = {},
): FinalizedPromptComposition {
    return finalizePromptComposition(composePromptContributions(contributions), options)
}
