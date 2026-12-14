/**
 * Pure domain tag autocomplete index & caret token extraction.
 *
 * Dependencies: none (portable across Web Worker, browser, and Node benchmarks).
 * Designed for 300k-600k+ tag lists:
 * - Applies NovelAI renamed-tag canonicalization (`NAI_RENAMED_TAGS`)
 * - Pre-sorts once by descending popularity (`count`)
 * - Builds O(1) exact map + 1-char & 2-char prefix buckets
 * - Prefix search exits early once `limit` reached; word/substring fallback only
 *   runs if prefix matches < limit, with bounded top-popularity scan cap so 600k
 *   tags still respond in < 5ms.
 */

export interface RawTagEntry {
    readonly label: string
    readonly value: string
    readonly count: number
    readonly type: string
    readonly searchAliases?: readonly string[]
}

export interface TagSearchMatch {
    readonly label: string
    readonly value: string
    readonly count: number
    readonly type: string
    readonly source: 'local' | 'remote'
}

export interface CaretTokenContext {
    /** Start offset in full textarea value where the tag text itself begins (after any `{`, `[`, `1.2::`). */
    readonly replaceStart: number
    /** End offset in full textarea value (up to caret or closing delimiter). */
    readonly replaceEnd: number
    /** Cleaned query string for autocomplete search. */
    readonly query: string
    /** True when the user is typing a wildcard (`__name`) instead of a tag. */
    readonly isWildcard: boolean
}

// Source: https://docs.novelai.net/en/image/tags/#renamed-tags
export const NAI_RENAMED_TAGS: Readonly<Record<string, string>> = Object.freeze({
    v: 'peace sign',
    double_v: 'double peace',
    '|_|': 'bar eyes',
    '\\||/': 'open \\m/',
    ':|': 'neutral face',
    ';|': 'neutral face',
    '<|>_<|>': 'neco-arc eyes',
    eyepatch_bikini: 'square bikini',
    'tachi-e': 'character image',
})

function renamedTagKey(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, '_').replace(/_+/g, '_')
}

/** Canonicalizes NovelAI-incompatible Danbooru names without mutating input array. */
export function applyNovelAiTagRenamesPure(tags: readonly RawTagEntry[]): RawTagEntry[] {
    const merged = new Map<string, RawTagEntry>()

    for (let i = 0; i < tags.length; i += 1) {
        const tag = tags[i]
        const replacement = NAI_RENAMED_TAGS[renamedTagKey(tag.label)]
            ?? NAI_RENAMED_TAGS[renamedTagKey(tag.value)]
        const candidate: RawTagEntry = replacement === undefined
            ? tag
            : {
                ...tag,
                label: replacement,
                value: replacement,
                searchAliases: Array.from(new Set([...(tag.searchAliases ?? []), tag.label, tag.value])),
            }
        const key = `${candidate.value}\0${candidate.type}`
        const existing = merged.get(key)
        if (!existing) {
            merged.set(key, candidate)
            continue
        }
        const preferred = candidate.count > existing.count ? candidate : existing
        const aliases = Array.from(new Set([
            ...(existing.searchAliases ?? []),
            ...(candidate.searchAliases ?? []),
        ])).filter(alias => alias !== preferred.label && alias !== preferred.value)
        merged.set(key, aliases.length === 0 ? preferred : { ...preferred, searchAliases: aliases })
    }

    return Array.from(merged.values())
}

function normalizeTagCompareKey(value: string): string {
    return value.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ')
}

/**
 * Merges remote NovelAI `suggest-tags` items strictly BELOW already-displayed
 * local candidates without reordering or shifting local items.
 */
export function mergeLocalAndRemoteSuggestions(
    local: readonly TagSearchMatch[],
    remote: readonly TagSearchMatch[],
    maxRemote = 8,
): TagSearchMatch[] {
    if (remote.length === 0) return [...local]
    const seen = new Set<string>()
    for (const item of local) {
        seen.add(normalizeTagCompareKey(item.value))
        seen.add(normalizeTagCompareKey(item.label))
    }
    const appended: TagSearchMatch[] = []
    for (const item of remote) {
        if (appended.length >= maxRemote) break
        const valKey = normalizeTagCompareKey(item.value)
        const lblKey = normalizeTagCompareKey(item.label)
        if (!valKey || seen.has(valKey) || seen.has(lblKey)) continue
        seen.add(valKey)
        seen.add(lblKey)
        appended.push({ ...item, source: 'remote' })
    }
    return [...local, ...appended]
}

/**
 * Extracts the active tag fragment at `caretPos`, skipping leading whitespace,
 * weight syntax (`1.2::`, `-0.5::`, `{`, `[`), and randomizer delimiters (`||`, `|`).
 */
export function extractTagFragmentAtCaret(text: string, caretPos: number): CaretTokenContext | null {
    const safeCaret = Math.max(0, Math.min(text.length, caretPos))
    const before = text.slice(0, safeCaret)

    // Find start of current line to reject `# comment` lines
    const lineStart = before.lastIndexOf('\n') + 1
    const lineBeforeCaret = before.slice(lineStart)
    if (lineBeforeCaret.trimStart().startsWith('#')) return null

    // Find segment boundary: last comma, newline, or pipe
    let segStart = lineStart
    for (let i = safeCaret - 1; i >= lineStart; i -= 1) {
        const ch = text[i]
        if (ch === ',' || ch === '|' || ch === '\n') {
            segStart = i + 1
            break
        }
    }

    // Advance past leading spaces, `{`, `[`, and numeric weight prefixes like `1.2::` or `-0.8::`
    let tokenStart = segStart
    while (tokenStart < safeCaret) {
        const rest = text.slice(tokenStart, safeCaret)
        const ws = rest.match(/^\s+/)
        if (ws) {
            tokenStart += ws[0].length
            continue
        }
        const weight = rest.match(/^-?\d+(?:\.\d+)?::/)
        if (weight) {
            tokenStart += weight[0].length
            continue
        }
        if (rest[0] === '{' || rest[0] === '[') {
            tokenStart += 1
            continue
        }
        if (rest.startsWith('::')) {
            tokenStart += 2
            continue
        }
        break
    }

    const rawToken = text.slice(tokenStart, safeCaret)
    if (!rawToken) return null

    if (rawToken.startsWith('__')) {
        return {
            replaceStart: tokenStart,
            replaceEnd: safeCaret,
            query: rawToken.slice(2),
            isWildcard: true,
        }
    }

    // Reject if token already ended with closing syntax
    if (/[}\]]$/.test(rawToken) || rawToken.endsWith('::')) return null

    const query = rawToken.trimStart()
    if (!query) return null

    return {
        replaceStart: tokenStart,
        replaceEnd: safeCaret,
        query,
        isWildcard: false,
    }
}

/** Applies a chosen tag suggestion cleanly at the caret, preserving surrounding weights & comma spacing. */
export function applyTagSuggestionAtCaret(
    text: string,
    ctx: CaretTokenContext,
    suggestionValue: string,
    appendComma = true,
): { readonly nextText: string; readonly nextCaret: number } {
    const before = text.slice(0, ctx.replaceStart)
    const after = text.slice(ctx.replaceEnd)

    if (ctx.isWildcard) {
        const inserted = `__${suggestionValue}__`
        const nextText = `${before}${inserted}${after}`
        return { nextText, nextCaret: before.length + inserted.length }
    }

    const alreadyHasTerminator = /^\s*(?:,|::|\}|\||\]|\n)/.test(after)
    const suffix = appendComma && !alreadyHasTerminator ? ', ' : ''
    const inserted = `${suggestionValue}${suffix}`
    const nextText = `${before}${inserted}${after}`
    return {
        nextText,
        nextCaret: before.length + inserted.length,
    }
}

const MAX_SUBSTRING_SCAN = 45_000

export class FastTagIndex {
    private readonly entries: readonly RawTagEntry[]
    private readonly lowers: readonly string[]
    private readonly exactMap: Map<string, number>
    private readonly bucket1: Map<string, number[]>
    private readonly bucket2: Map<string, number[]>

    constructor(rawEntries: readonly RawTagEntry[]) {
        const canonical = applyNovelAiTagRenamesPure(rawEntries)
        canonical.sort((a, b) => (b.count || 0) - (a.count || 0))

        this.entries = canonical
        const lowers = new Array<string>(canonical.length)
        const exactMap = new Map<string, number>()
        const bucket1 = new Map<string, number[]>()
        const bucket2 = new Map<string, number[]>()

        const addTerm = (term: string, idx: number) => {
            if (!term) return
            if (!exactMap.has(term)) exactMap.set(term, idx)
            const k1 = term[0]
            let list1 = bucket1.get(k1)
            if (!list1) {
                list1 = []
                bucket1.set(k1, list1)
            }
            if (list1[list1.length - 1] !== idx) list1.push(idx)

            if (term.length >= 2) {
                const k2 = term.slice(0, 2)
                let list2 = bucket2.get(k2)
                if (!list2) {
                    list2 = []
                    bucket2.set(k2, list2)
                }
                if (list2[list2.length - 1] !== idx) list2.push(idx)
            }
        }

        for (let i = 0; i < canonical.length; i += 1) {
            const entry = canonical[i]
            const lowerLabel = entry.label.toLowerCase()
            lowers[i] = lowerLabel
            addTerm(lowerLabel, i)
            if (lowerLabel.includes('_')) {
                addTerm(lowerLabel.replace(/_/g, ' '), i)
            } else if (lowerLabel.includes(' ')) {
                addTerm(lowerLabel.replace(/ /g, '_'), i)
            }
            if (entry.searchAliases) {
                for (let j = 0; j < entry.searchAliases.length; j += 1) {
                    addTerm(entry.searchAliases[j].toLowerCase(), i)
                }
            }
        }

        this.lowers = lowers
        this.exactMap = exactMap
        this.bucket1 = bucket1
        this.bucket2 = bucket2
    }

    get size(): number {
        return this.entries.length
    }

    search(rawQuery: string, limit = 12): TagSearchMatch[] {
        const q = rawQuery.trim().toLowerCase()
        if (!q || limit <= 0 || this.entries.length === 0) return []
        const qSpace = q.replace(/_/g, ' ')
        const qUnder = q.replace(/ /g, '_')

        const picked = new Set<number>()
        const seenValues = new Set<string>()
        const results: TagSearchMatch[] = []

        const pushIdx = (idx: number) => {
            if (picked.has(idx) || results.length >= limit) return
            const entry = this.entries[idx]
            const valKey = normalizeTagCompareKey(entry.value)
            if (seenValues.has(valKey)) {
                picked.add(idx)
                return
            }
            picked.add(idx)
            seenValues.add(valKey)
            results.push({
                label: entry.label,
                value: entry.value,
                count: entry.count,
                type: entry.type,
                source: 'local',
            })
        }

        // 1. Exact match first (O(1))
        const exactA = this.exactMap.get(q)
        if (exactA !== undefined) pushIdx(exactA)
        if (qSpace !== q) {
            const exactB = this.exactMap.get(qSpace)
            if (exactB !== undefined) pushIdx(exactB)
        }
        if (qUnder !== q) {
            const exactC = this.exactMap.get(qUnder)
            if (exactC !== undefined) pushIdx(exactC)
        }
        if (results.length >= limit) return results

        const isWordOrCountPrefix = (lower: string, needle: string): 'count-prefix' | 'word' | 'sub' | null => {
            const pos = lower.indexOf(needle)
            if (pos < 0) return null
            if (pos === 0) return 'count-prefix'
            const prev = lower[pos - 1]
            if (prev >= '0' && prev <= '9') {
                // Match Danbooru count-prefixed tags like `1girl`, `2girls`, `3boys`.
                let allDigits = true
                for (let k = 0; k < pos; k += 1) {
                    const ch = lower[k]
                    if (ch < '0' || ch > '9') {
                        allDigits = false
                        break
                    }
                }
                if (allDigits) return 'count-prefix'
            }
            if (prev === ' ' || prev === '_' || prev === '-' || prev === '(') return 'word'
            return 'sub'
        }

        // For 3+ char queries, blend prefix candidates with top-popularity count-prefixed /
        // word-boundary matches (e.g. `girl` -> `1girl`, `2girls`, `multiple girls` ahead of
        // `girls' frontline`) while preserving prefix-first ordering for 1-2 char queries (`ha` -> `hair`/`hat`).
        if (q.length >= 3) {
            const scored: Array<{ readonly idx: number; readonly score: number }> = []
            const seenIdx = new Set<number>(picked)
            const seenVal = new Set<string>(seenValues)
            const addScored = (idx: number, weight: number) => {
                if (seenIdx.has(idx)) return
                const entry = this.entries[idx]
                const valKey = normalizeTagCompareKey(entry.value)
                if (seenVal.has(valKey)) {
                    seenIdx.add(idx)
                    return
                }
                seenIdx.add(idx)
                seenVal.add(valKey)
                scored.push({ idx, score: Math.max(1, entry.count || 0) * weight })
            }

            const prefixCap = limit * 3
            let prefixFound = 0
            const scanPrefixBucket = (bucket: readonly number[] | undefined) => {
                if (!bucket) return
                for (let i = 0; i < bucket.length && prefixFound < prefixCap; i += 1) {
                    const idx = bucket[i]
                    if (seenIdx.has(idx)) continue
                    const lower = this.lowers[idx]
                    const entry = this.entries[idx]
                    if (
                        lower.startsWith(q)
                        || lower.startsWith(qSpace)
                        || lower.startsWith(qUnder)
                        || (entry.searchAliases?.some(a => a.toLowerCase().startsWith(q)) ?? false)
                    ) {
                        addScored(idx, 3.0)
                        prefixFound += 1
                    }
                }
            }
            const primaryBucket = this.bucket2.get(q.slice(0, 2))
            scanPrefixBucket(primaryBucket)
            if (qSpace !== q) {
                const altBucket = this.bucket2.get(qSpace.slice(0, 2))
                if (altBucket && altBucket !== primaryBucket) scanPrefixBucket(altBucket)
            }

            const scanLimit = Math.min(this.entries.length, MAX_SUBSTRING_SCAN)
            const wordCap = limit * 2
            let wordFound = 0
            for (let idx = 0; idx < scanLimit && wordFound < wordCap; idx += 1) {
                if (seenIdx.has(idx)) continue
                const lower = this.lowers[idx]
                const kind = isWordOrCountPrefix(lower, qSpace)
                    ?? (qUnder !== qSpace ? isWordOrCountPrefix(lower, qUnder) : null)
                if (!kind) continue
                if (kind === 'count-prefix') {
                    addScored(idx, 3.0)
                    wordFound += 1
                } else if (kind === 'word') {
                    addScored(idx, 1.5)
                    wordFound += 1
                } else if (scored.length < limit * 2) {
                    addScored(idx, 0.5)
                }
            }

            scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
            for (let i = 0; i < scored.length && results.length < limit; i += 1) {
                pushIdx(scored[i].idx)
            }
            return results
        }

        // 2. Prefix scan in 2-char (or 1-char) bucket (pre-sorted by popularity -> early exit!)
        const primaryBucket = q.length >= 2
            ? this.bucket2.get(q.slice(0, 2))
            : this.bucket1.get(q[0])
        if (primaryBucket) {
            for (let i = 0; i < primaryBucket.length && results.length < limit; i += 1) {
                const idx = primaryBucket[i]
                if (picked.has(idx)) continue
                const lower = this.lowers[idx]
                const entry = this.entries[idx]
                if (
                    lower.startsWith(q)
                    || lower.startsWith(qSpace)
                    || lower.startsWith(qUnder)
                    || (entry.searchAliases?.some(a => a.toLowerCase().startsWith(q)) ?? false)
                ) {
                    pushIdx(idx)
                }
            }
        }
        if (results.length >= limit) return results

        // 3. Space/underscore normalized 2-char bucket fallback (e.g. typing `blue_h` for `blue hair`)
        if (qSpace !== q && qSpace.length >= 2) {
            const altBucket = this.bucket2.get(qSpace.slice(0, 2))
            if (altBucket && altBucket !== primaryBucket) {
                for (let i = 0; i < altBucket.length && results.length < limit; i += 1) {
                    const idx = altBucket[i]
                    if (picked.has(idx)) continue
                    const lower = this.lowers[idx]
                    if (lower.startsWith(qSpace) || lower.startsWith(qUnder)) {
                        pushIdx(idx)
                    }
                }
            }
        }
        if (results.length >= limit) return results

        // 4. Bounded word-boundary / substring scan on most popular tags only when prefix matches < limit
        if (q.length >= 2) {
            const scanLimit = Math.min(this.entries.length, MAX_SUBSTRING_SCAN)
            for (let idx = 0; idx < scanLimit && results.length < limit; idx += 1) {
                if (picked.has(idx)) continue
                const lower = this.lowers[idx]
                if (lower.includes(qSpace) || lower.includes(qUnder)) {
                    pushIdx(idx)
                }
            }
        }

        return results
    }
}
