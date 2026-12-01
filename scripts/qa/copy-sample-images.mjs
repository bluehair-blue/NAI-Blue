#!/usr/bin/env node
/**
 * Phase 0 sample image copy script.
 * Copies N image files (default 1000 or 3000) from assets/nais-output to a temporary folder.
 * Strictly read-only on the source directory; verifies source file count and total bytes before/after.
 */
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const defaultSource = 'E:\\AI_Project_Library\\assets\\nais-output'
const imageExts = new Set(['.png', '.webp', '.jpg', '.jpeg'])

const args = process.argv.slice(2)
function getArg(name, fallback) {
    const idx = args.indexOf(name)
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const sourceDir = getArg('--source', defaultSource)
const count = Number(getArg('--count', '1000'))
const targetDir = getArg('--dest', path.join(os.tmpdir(), `nai-blue-qa-samples-${count}`))

if (!Number.isSafeInteger(count) || count < 1) {
    console.error('--count must be a positive integer')
    process.exit(1)
}

async function scanAll(dir) {
    const all = []
    async function walk(current) {
        for (const entry of await readdir(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name)
            if (entry.isDirectory()) await walk(full)
            else if (entry.isFile()) {
                const info = await stat(full)
                all.push({ full, name: entry.name, rel: path.relative(dir, full), size: info.size })
            }
        }
    }
    await walk(dir)
    all.sort((a, b) => a.rel.localeCompare(b.rel))
    return all
}

const before = await scanAll(sourceDir)
const beforeBytes = before.reduce((s, f) => s + f.size, 0)
const images = before.filter(f => imageExts.has(path.extname(f.name).toLowerCase()))

const selected = images.slice(0, Math.min(count, images.length))
await mkdir(targetDir, { recursive: true })

let copied = 0
let copiedBytes = 0
for (let i = 0; i < selected.length; i++) {
    const item = selected[i]
    const safeName = item.rel.replace(/[\\/]/g, '__')
    await copyFile(item.full, path.join(targetDir, safeName))
    copied++
    copiedBytes += item.size
}

const after = await scanAll(sourceDir)
const afterBytes = after.reduce((s, f) => s + f.size, 0)

const result = {
    sourceCountBefore: before.length,
    sourceCountAfter: after.length,
    sourceBytesBefore: beforeBytes,
    sourceBytesAfter: afterBytes,
    sourceUnchanged: before.length === after.length && beforeBytes === afterBytes,
    requestedCount: count,
    copiedCount: copied,
    copiedBytes,
    targetDir,
}
console.log(JSON.stringify(result, null, 2))
if (!result.sourceUnchanged) process.exit(2)
