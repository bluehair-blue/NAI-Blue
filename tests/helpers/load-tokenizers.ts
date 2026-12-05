import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createQwen35BpeTokenizer } from '@/domain/tokenizer/qwen35-bpe'
import { createT5UnigramTokenizer, type T5VocabEntry } from '@/domain/tokenizer/t5-unigram'
import type { PureTokenizerEngine } from '@/domain/tokenizer/types'

let cachedT5: PureTokenizerEngine | null = null
let cachedQwen: PureTokenizerEngine | null = null

export function loadTestTokenizers(): {
    readonly t5: PureTokenizerEngine
    readonly qwen35: PureTokenizerEngine
} {
    if (!cachedT5) {
        const t5Gz = fs.readFileSync(path.resolve(process.cwd(), 'public/tokenizers/t5-unigram.json.gz'))
        const t5Json = JSON.parse(zlib.gunzipSync(t5Gz).toString('utf8')) as readonly T5VocabEntry[]
        cachedT5 = createT5UnigramTokenizer(t5Json)
    }
    if (!cachedQwen) {
        const qwenGz = fs.readFileSync(path.resolve(process.cwd(), 'public/tokenizers/qwen35-merges.txt.gz'))
        const mergesText = zlib.gunzipSync(qwenGz).toString('utf8')
        cachedQwen = createQwen35BpeTokenizer(mergesText)
    }
    return { t5: cachedT5, qwen35: cachedQwen }
}
