/**
 * Pure TypeScript T5 SentencePiece Unigram Viterbi tokenizer (NovelAI V4 / V4.5).
 *
 * Dependencies: domain/tokenizer/types.ts only (zero npm deps).
 * Behavior verified 20/20 exact against `tests/fixtures/tokenizer/official-web-token-samples.json`:
 * - Expands `||a|b||` randomizer to first branch
 * - Strips NovelAI weight syntax (`-?\d+(?:\.\d+)?::`, `::`, `{`, `}`, `[`, `]`)
 * - Keeps `# comment` lines raw (matching NovelAI's official tokenizer counter)
 * - Normalizes whitespace, applies SentencePiece Metaspace (`\u2581`), runs Viterbi
 * - Appends EOS `</s>` (+1 token, so empty string = 1 token)
 */

import {
    expandRandomizerFirstBranch,
    hasCommentSyntax,
    hasRandomizerSyntax,
    type PureTokenizerEngine,
    type TokenizeResult,
} from './types'

export type T5VocabEntry = readonly [piece: string, score: number]

const UNK_FALLBACK_SCORE = -100
const METASPACE = '\u2581'

export function stripT5EmphasisSyntax(text: string): string {
    return text
        .replace(/-?\d+(?:\.\d+)?::/g, '')
        .replace(/::/g, '')
        .replace(/[{}[\]]/g, '')
}

export function createT5UnigramTokenizer(vocabEntries: readonly T5VocabEntry[]): PureTokenizerEngine {
    const vocab = new Map<string, number>()
    let maxPieceLen = 0
    for (let i = 0; i < vocabEntries.length; i += 1) {
        const [piece, score] = vocabEntries[i]
        vocab.set(piece, score)
        if (piece.length > maxPieceLen) maxPieceLen = piece.length
    }

    function encode(rawText: string): TokenizeResult {
        const hasRandomizer = hasRandomizerSyntax(rawText)
        const hasComment = hasCommentSyntax(rawText)
        let text = expandRandomizerFirstBranch(rawText)
        text = stripT5EmphasisSyntax(text)
        text = text.replace(/\s+/g, ' ').trim()

        if (text.length === 0) {
            return {
                count: 1,
                pieces: ['</s>'],
                hasRandomizer,
                hasComment,
                classification: hasRandomizer ? 'estimated' : 'exact',
            }
        }

        const normalized = METASPACE + text.replace(/ /g, METASPACE)
        const n = normalized.length
        const bestScore = new Float64Array(n + 1)
        const prevIdx = new Int32Array(n + 1)
        bestScore.fill(-Infinity)
        prevIdx.fill(-1)
        bestScore[0] = 0

        for (let i = 0; i < n; i += 1) {
            const base = bestScore[i]
            if (base === -Infinity) continue
            const maxEnd = Math.min(n, i + maxPieceLen)
            for (let end = i + 1; end <= maxEnd; end += 1) {
                const sub = normalized.slice(i, end)
                const score = vocab.get(sub)
                if (score !== undefined) {
                    const candidate = base + score
                    if (candidate > bestScore[end]) {
                        bestScore[end] = candidate
                        prevIdx[end] = i
                    }
                }
            }
            if (bestScore[i + 1] === -Infinity) {
                bestScore[i + 1] = base + UNK_FALLBACK_SCORE
                prevIdx[i + 1] = i
            }
        }

        const pieces: string[] = []
        let pos = n
        while (pos > 0) {
            const start = prevIdx[pos]
            if (start < 0) break
            const sub = normalized.slice(start, pos)
            pieces.push(vocab.has(sub) ? sub : `<unk:${sub}>`)
            pos = start
        }
        pieces.reverse()
        pieces.push('</s>')

        return {
            count: pieces.length,
            pieces,
            hasRandomizer,
            hasComment,
            classification: hasRandomizer ? 'estimated' : 'exact',
        }
    }

    return {
        family: 't5',
        encode,
    }
}
