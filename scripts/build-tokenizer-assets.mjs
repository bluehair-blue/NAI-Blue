/**
 * Builds compact gzipped tokenizer tables in `public/tokenizers/` from upstream
 * Apache-2.0 HuggingFace `tokenizer.json` files (`google-t5/t5-base` and
 * `Qwen/Qwen3.5-0.8B`) and writes `NOTICE.txt` with SHA-256 digests.
 *
 * Usage:
 *   node scripts/build-tokenizer-assets.mjs <t5-tokenizer.json> <qwen35-tokenizer.json>
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const [, , t5SrcPath, qwenSrcPath] = process.argv
if (!t5SrcPath || !qwenSrcPath) {
    console.error('Usage: node scripts/build-tokenizer-assets.mjs <t5-tokenizer.json> <qwen35-tokenizer.json>')
    process.exit(1)
}

const outDir = path.resolve(process.cwd(), 'public/tokenizers')
fs.mkdirSync(outDir, { recursive: true })

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex')
}

// 1. T5 Unigram compact table: JSON array of [piece, roundedScore]
const t5RawBytes = fs.readFileSync(t5SrcPath)
const t5Json = JSON.parse(t5RawBytes.toString('utf8'))
if (!Array.isArray(t5Json?.model?.vocab)) {
    throw new Error('Unexpected T5 tokenizer.json shape')
}
const t5Compact = t5Json.model.vocab.map(([piece, score]) => [piece, Number(score.toFixed(6))])
const t5Gz = zlib.gzipSync(Buffer.from(JSON.stringify(t5Compact), 'utf8'), { level: 9 })
const t5OutPath = path.join(outDir, 't5-unigram.json.gz')
fs.writeFileSync(t5OutPath, t5Gz)

// 2. Qwen 3.5 BPE merges table: newline-delimited "left right" pairs in rank order
const qwenRawBytes = fs.readFileSync(qwenSrcPath)
const qwenJson = JSON.parse(qwenRawBytes.toString('utf8'))
if (!Array.isArray(qwenJson?.model?.merges)) {
    throw new Error('Unexpected Qwen 3.5 tokenizer.json shape')
}
const mergesLines = qwenJson.model.merges.map(pair => (
    Array.isArray(pair) ? `${pair[0]} ${pair[1]}` : String(pair)
))
const qwenGz = zlib.gzipSync(Buffer.from(mergesLines.join('\n'), 'utf8'), { level: 9 })
const qwenOutPath = path.join(outDir, 'qwen35-merges.txt.gz')
fs.writeFileSync(qwenOutPath, qwenGz)

const notice = [
    'NAI Blue Bundled Tokenizer Tables — Third-Party Notices',
    '=======================================================',
    '',
    '1. t5-unigram.json.gz',
    '   - Derived from: google-t5/t5-base (tokenizer.json)',
    '   - License: Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0)',
    `   - Source SHA-256: ${sha256(t5RawBytes)}`,
    `   - Output SHA-256: ${sha256(t5Gz)}`,
    `   - Entries: ${t5Compact.length}`,
    '',
    '2. qwen35-merges.txt.gz',
    '   - Derived from: Qwen/Qwen3.5-0.8B (tokenizer.json)',
    '   - License: Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0)',
    `   - Source SHA-256: ${sha256(qwenRawBytes)}`,
    `   - Output SHA-256: ${sha256(qwenGz)}`,
    `   - Merges: ${mergesLines.length}`,
    '',
    'Both tables are used solely for local client-side prompt token counting and',
    'breakdown parity with NovelAI V4 / V4.5 (T5) and V5 (Qwen 3.5).',
    '',
].join('\n')

fs.writeFileSync(path.join(outDir, 'NOTICE.txt'), notice, 'utf8')

console.log(`Wrote ${t5OutPath} (${(t5Gz.length / 1024).toFixed(1)} KB, ${t5Compact.length} pieces)`)
console.log(`Wrote ${qwenOutPath} (${(qwenGz.length / 1024).toFixed(1)} KB, ${mergesLines.length} merges)`)
