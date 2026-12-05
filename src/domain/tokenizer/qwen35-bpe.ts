/**
 * Pure TypeScript Qwen 3.5 ByteLevel BPE tokenizer (NovelAI V5).
 *
 * Dependencies: domain/tokenizer/types.ts only (zero npm deps).
 * Behavior verified 20/20 exact against `tests/fixtures/tokenizer/official-web-token-samples.json`:
 * - Expands `||a|b||` randomizer to first branch
 * - Applies NFC normalization
 * - Preserves NovelAI weight syntax (`2::...::`, `{}`, `[]`) and `# comment` lines raw
 * - Pre-tokenizes with Qwen 3.5 regex (JS-safe case-insensitive contraction branch)
 * - Encodes UTF-8 bytes with GPT-2/Qwen ByteLevel alphabet and runs BPE merges
 * - No EOS token appended (empty string = 0 tokens)
 */

import {
    expandRandomizerFirstBranch,
    hasCommentSyntax,
    hasRandomizerSyntax,
    type PureTokenizerEngine,
    type TokenizeResult,
} from './types'

const QWEN35_SPLIT_RE =
    /'(?:[sStTdDmM]|[rR][eE]|[vV][eE]|[lL][lL])|[^\r\n\p{L}\p{N}]?[\p{L}\p{M}]+|\p{N}| ?[^\s\p{L}\p{M}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu

function buildByteEncoder(): readonly string[] {
    const bs: number[] = []
    for (let i = 33; i <= 126; i += 1) bs.push(i)
    for (let i = 161; i <= 172; i += 1) bs.push(i)
    for (let i = 174; i <= 255; i += 1) bs.push(i)
    const cs = bs.slice()
    let n = 0
    for (let b = 0; b < 256; b += 1) {
        if (!bs.includes(b)) {
            bs.push(b)
            cs.push(256 + n)
            n += 1
        }
    }
    const table: string[] = new Array(256)
    for (let i = 0; i < bs.length; i += 1) {
        table[bs[i]] = String.fromCharCode(cs[i])
    }
    return table
}

const BYTE_TO_CHAR = buildByteEncoder()
const CHAR_TO_BYTE = (() => {
    const map = new Map<string, number>()
    for (let i = 0; i < 256; i += 1) map.set(BYTE_TO_CHAR[i], i)
    return map
})()

const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false })

function decodeByteLevelPiece(piece: string): string {
    const bytes = new Uint8Array(piece.length)
    for (let i = 0; i < piece.length; i += 1) {
        bytes[i] = CHAR_TO_BYTE.get(piece[i]) ?? 63
    }
    return UTF8_DECODER.decode(bytes)
}

export function createQwen35BpeTokenizer(mergesText: string): PureTokenizerEngine {
    const mergeRanks = new Map<string, number>()
    const lines = mergesText.split('\n')
    let rank = 0
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        if (!line) continue
        mergeRanks.set(line, rank)
        rank += 1
    }

    const bpeCache = new Map<string, readonly string[]>()
    const MAX_CACHE = 4096

    function runBpe(token: string): readonly string[] {
        const cached = bpeCache.get(token)
        if (cached) return cached

        let word = Array.from(token)
        if (word.length <= 1) {
            return word
        }

        while (word.length > 1) {
            let bestRank = Infinity
            let bestLeft = ''
            let bestRight = ''
            for (let i = 0; i < word.length - 1; i += 1) {
                const pairRank = mergeRanks.get(`${word[i]} ${word[i + 1]}`)
                if (pairRank !== undefined && pairRank < bestRank) {
                    bestRank = pairRank
                    bestLeft = word[i]
                    bestRight = word[i + 1]
                }
            }
            if (bestRank === Infinity) break

            const next: string[] = []
            let i = 0
            while (i < word.length) {
                if (i < word.length - 1 && word[i] === bestLeft && word[i + 1] === bestRight) {
                    next.push(bestLeft + bestRight)
                    i += 2
                } else {
                    next.push(word[i])
                    i += 1
                }
            }
            word = next
        }

        if (bpeCache.size >= MAX_CACHE) {
            bpeCache.clear()
        }
        bpeCache.set(token, word)
        return word
    }

    function encode(rawText: string): TokenizeResult {
        const hasRandomizer = hasRandomizerSyntax(rawText)
        const hasComment = hasCommentSyntax(rawText)
        const text = expandRandomizerFirstBranch(rawText).normalize('NFC')
        if (text.length === 0) {
            return {
                count: 0,
                pieces: [],
                hasRandomizer,
                hasComment,
                classification: hasRandomizer ? 'estimated' : 'exact',
            }
        }

        const pieces: string[] = []
        QWEN35_SPLIT_RE.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = QWEN35_SPLIT_RE.exec(text)) !== null) {
            const bytes = UTF8_ENCODER.encode(match[0])
            let encoded = ''
            for (let i = 0; i < bytes.length; i += 1) {
                encoded += BYTE_TO_CHAR[bytes[i]]
            }
            const merged = runBpe(encoded)
            for (let i = 0; i < merged.length; i += 1) {
                pieces.push(decodeByteLevelPiece(merged[i]))
            }
        }

        return {
            count: pieces.length,
            pieces,
            hasRandomizer,
            hasComment,
            classification: hasRandomizer ? 'estimated' : 'exact',
        }
    }

    return {
        family: 'qwen35',
        encode,
    }
}
