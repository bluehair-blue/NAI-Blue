#!/usr/bin/env node
/**
 * Phase 0 read-only classifier and parser pass-rate evaluator for assets/nais-output.
 * Never modifies the source directory; verifies file count and total byte size before and after.
 */
import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { createServer } from 'vite'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const defaultSource = 'E:\\AI_Project_Library\\assets\\nais-output'

const args = process.argv.slice(2)
function getArg(name, fallback) {
    const idx = args.indexOf(name)
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const sourceDir = getArg('--source', defaultSource)
const reportOut = getArg('--out', null)
const checkStealth = !args.includes('--no-stealth')

async function walkFiles(dir) {
    const out = []
    async function walk(current) {
        const entries = await readdir(current, { withFileTypes: true })
        for (const entry of entries) {
            const full = path.join(current, entry.name)
            if (entry.isDirectory()) await walk(full)
            else if (entry.isFile()) {
                const info = await stat(full)
                out.push({ path: full, rel: path.relative(dir, full), name: entry.name, size: info.size })
            }
        }
    }
    await walk(dir)
    out.sort((a, b) => a.rel.localeCompare(b.rel))
    return out
}

function inspectPngChunks(buf) {
    if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null
    const textKeys = {}
    const ztxtKeys = {}
    const itxtKeys = {}
    let off = 8
    while (off + 12 <= buf.length) {
        const len = buf.readUInt32BE(off)
        const type = buf.subarray(off + 4, off + 8).toString('ascii')
        const dataStart = off + 8
        const dataEnd = dataStart + len
        if (dataEnd > buf.length) break
        const data = buf.subarray(dataStart, dataEnd)
        if (type === 'tEXt') {
            const nul = data.indexOf(0)
            if (nul > 0) {
                const key = data.subarray(0, nul).toString('latin1')
                const val = data.subarray(nul + 1).toString('utf8')
                textKeys[key] = val
            }
        } else if (type === 'zTXt') {
            const nul = data.indexOf(0)
            if (nul > 0 && nul + 2 <= data.length) {
                const key = data.subarray(0, nul).toString('latin1')
                try {
                    ztxtKeys[key] = inflateSync(data.subarray(nul + 2)).toString('utf8')
                } catch {
                    ztxtKeys[key] = '<inflate-error>'
                }
            }
        } else if (type === 'iTXt') {
            const nul = data.indexOf(0)
            if (nul > 0) {
                const key = data.subarray(0, nul).toString('utf8')
                itxtKeys[key] = data.subarray(nul + 1).toString('utf8').slice(0, 512)
            }
        } else if (type === 'IEND') {
            break
        }
        off = dataEnd + 4
    }
    return { textKeys, ztxtKeys, itxtKeys }
}

function inspectWebpChunks(buf) {
    if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null
    const chunks = []
    let exifText = ''
    let xmpText = ''
    let off = 12
    while (off + 8 <= buf.length) {
        const fourcc = buf.subarray(off, off + 4).toString('ascii')
        const size = buf.readUInt32LE(off + 4)
        const dataStart = off + 8
        const dataEnd = dataStart + size
        if (dataEnd > buf.length) break
        chunks.push(fourcc)
        if (fourcc === 'EXIF') exifText = buf.subarray(dataStart, dataEnd).toString('utf8')
        else if (fourcc === 'XMP ') xmpText = buf.subarray(dataStart, dataEnd).toString('utf8')
        off = dataEnd + (size & 1)
    }
    return { chunks, exifText, xmpText }
}

function inspectJpegMarkers(buf) {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
    let hasExif = false
    let hasXmp = false
    let comment = ''
    let off = 2
    while (off + 4 <= buf.length) {
        if (buf[off] !== 0xff) break
        const marker = buf[off + 1]
        if (marker === 0xda || marker === 0xd9) break
        const len = buf.readUInt16BE(off + 2)
        if (len < 2 || off + 2 + len > buf.length) break
        const payload = buf.subarray(off + 4, off + 2 + len)
        if (marker === 0xe1) {
            const head = payload.subarray(0, 32).toString('ascii')
            if (head.startsWith('Exif')) hasExif = true
            if (head.includes('http://ns.adobe.com/xap')) hasXmp = true
        } else if (marker === 0xfe) {
            comment += payload.toString('utf8')
        }
        off += 2 + len
    }
    return { hasExif, hasXmp, comment }
}

function classifyFile(file, buf) {
    const ext = path.extname(file.name).toLowerCase()
    const isNaisPrefix = file.name.startsWith('NAIS_')
    if (ext !== '.png' && ext !== '.webp' && ext !== '.jpg' && ext !== '.jpeg') {
        return { format: `non-image:${ext || 'none'}`, origin: 'non-image', chunkSummary: [] }
    }

    if (ext === '.png') {
        const png = inspectPngChunks(buf)
        if (!png) return { format: 'png-invalid-header', origin: 'corrupt', chunkSummary: [] }
        const tKeys = Object.keys(png.textKeys)
        const zKeys = Object.keys(png.ztxtKeys)
        const iKeys = Object.keys(png.itxtKeys)
        const allKeys = [...tKeys.map(k => `tEXt:${k}`), ...zKeys.map(k => `zTXt:${k}`), ...iKeys.map(k => `iTXt:${k}`)]
        const allText = { ...png.textKeys, ...png.ztxtKeys, ...png.itxtKeys }
        const keysLower = Object.keys(allText).map(k => k.toLowerCase())

        if (keysLower.includes('nai-blue') || keysLower.includes('naiblue') || Object.values(allText).some(v => typeof v === 'string' && v.includes('"naiBlue"'))) {
            return { format: 'png', origin: 'nai-blue-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
        }
        if (keysLower.some(k => k.includes('nais3')) || Object.values(allText).some(v => typeof v === 'string' && v.includes('"nais3"'))) {
            return { format: 'png', origin: 'nais3-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
        }
        if (keysLower.some(k => k.includes('nais')) || keysLower.includes('scene') || isNaisPrefix && keysLower.includes('comment')) {
            // Distinguish NAIS2/NAIS3/NAIA markers inside chunks
            const joined = JSON.stringify(allText)
            if (joined.includes('NAIA') || keysLower.some(k => k.includes('naia'))) {
                return { format: 'png', origin: 'naia-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
            }
            if (keysLower.some(k => k.includes('nais')) || joined.includes('NAIS')) {
                return { format: 'png', origin: 'nais-chunk-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
            }
            if (allText.Software === 'NovelAI' || allText.Comment) {
                return { format: 'png', origin: isNaisPrefix ? 'nais-prefix-novelai-png' : 'novelai-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
            }
        }
        if (allText.Software === 'NovelAI' || (allText.Comment && allText.Comment.trim().startsWith('{'))) {
            if (zKeys.length > 0 && !tKeys.includes('Comment')) {
                return { format: 'png', origin: 'novelai-png-ztxt', chunkSummary: allKeys, hasZtxt: true }
            }
            return { format: 'png', origin: 'novelai-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
        }
        if (allText.parameters && (allText.parameters.includes('Steps:') || allText.parameters.includes('Sampler:'))) {
            return { format: 'png', origin: 'a1111-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
        }
        if (allText.workflow || allText.prompt) {
            return { format: 'png', origin: 'comfyui-png', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
        }
        if (allKeys.length === 0) {
            return { format: 'png', origin: 'png-no-text-chunk', chunkSummary: [], hasZtxt: false }
        }
        return { format: 'png', origin: 'png-other-text', chunkSummary: allKeys, hasZtxt: zKeys.length > 0 }
    }

    if (ext === '.webp') {
        const webp = inspectWebpChunks(buf)
        if (!webp) return { format: 'webp-invalid-header', origin: 'corrupt', chunkSummary: [] }
        const exif = webp.exifText
        if (exif.includes('NAI Blue') || exif.includes('naiBlue')) {
            return { format: 'webp', origin: 'nai-blue-webp', chunkSummary: webp.chunks }
        }
        if (exif.includes('NAIS3') || exif.includes('nais3')) {
            return { format: 'webp', origin: 'nais3-webp', chunkSummary: webp.chunks }
        }
        if (exif.includes('NAIA')) {
            return { format: 'webp', origin: 'naia-webp', chunkSummary: webp.chunks }
        }
        if (exif.includes('{"Comment"') || exif.includes('NovelAI')) {
            return { format: 'webp', origin: isNaisPrefix ? 'nais-prefix-novelai-webp' : 'novelai-webp', chunkSummary: webp.chunks }
        }
        if (exif.length > 0 || webp.xmpText.length > 0) {
            return { format: 'webp', origin: 'webp-other-exif', chunkSummary: webp.chunks }
        }
        return { format: 'webp', origin: 'webp-no-exif', chunkSummary: webp.chunks }
    }

    if (ext === '.jpg' || ext === '.jpeg') {
        const jpg = inspectJpegMarkers(buf)
        if (!jpg) return { format: 'jpeg-invalid-header', origin: 'corrupt', chunkSummary: [] }
        return {
            format: 'jpeg',
            origin: jpg.hasExif || jpg.hasXmp || jpg.comment ? 'jpeg-with-metadata' : 'jpeg-no-metadata',
            chunkSummary: [jpg.hasExif ? 'EXIF' : null, jpg.hasXmp ? 'XMP' : null, jpg.comment ? 'COM' : null].filter(Boolean),
        }
    }

    return { format: ext, origin: 'unknown', chunkSummary: [] }
}

async function main() {
    const beforeFiles = await walkFiles(sourceDir)
    const beforeCount = beforeFiles.length
    const beforeBytes = beforeFiles.reduce((acc, f) => acc + f.size, 0)

    const vite = await createServer({
        root: repo,
        configFile: false,
        logLevel: 'silent',
        resolve: { alias: { '@': path.join(repo, 'src') } },
        server: { middlewareMode: true, watch: null, hmr: false },
        appType: 'custom',
    })

    try {
        const parser = await vite.ssrLoadModule('/src/lib/metadata-parser.ts')
        const byOrigin = new Map()
        const byExt = new Map()
        const distinctChunkSets = new Map()
        const unparsedCandidates = []
        let totalImages = 0
        let parsedInNode = 0
        let naisPrefixCount = 0
        let naisKeySamples = []

        for (const file of beforeFiles) {
            const ext = path.extname(file.name).toLowerCase()
            byExt.set(ext, (byExt.get(ext) ?? 0) + 1)
            if (file.name.startsWith('NAIS_')) naisPrefixCount++

            const buf = await readFile(file.path)
            const cls = classifyFile(file, buf)
            const key = cls.origin
            if (!byOrigin.has(key)) {
                byOrigin.set(key, {
                    origin: key,
                    format: cls.format,
                    total: 0,
                    parsedNode: 0,
                    parsedBrowserStealth: 0,
                    failed: 0,
                    sampleFiles: [],
                    chunkKeysSeen: new Set(),
                })
            }
            const bucket = byOrigin.get(key)
            bucket.total++
            if (bucket.sampleFiles.length < 3) bucket.sampleFiles.push(file.rel)
            for (const k of cls.chunkSummary) bucket.chunkKeysSeen.add(k)

            const sig = `${cls.format}|${cls.chunkSummary.slice().sort().join(',')}`
            distinctChunkSets.set(sig, (distinctChunkSets.get(sig) ?? 0) + 1)

            if (cls.origin === 'non-image') continue
            totalImages++

            const parsed = await parser.parseNAIMetadata(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
            if (parsed && (parsed.prompt || parsed.model || parsed.seed !== undefined || parsed.naiBlue)) {
                parsedInNode++
                bucket.parsedNode++
            } else {
                unparsedCandidates.push({ file, origin: key, format: cls.format })
            }
        }

        // Check unparsed PNG/WebP candidates for stealth metadata in headless browser (real Canvas getImageData)
        let stealthChecked = 0
        let stealthParsed = 0
        if (checkStealth && unparsedCandidates.length > 0) {
            const browserCandidates = unparsedCandidates.filter(c => c.format === 'png' || c.format === 'webp')
            if (browserCandidates.length > 0) {
                const { chromium } = await import('playwright')
                // Start a tiny Vite server to execute parseNAIMetadata in browser context
                const browserVite = await createServer({
                    root: repo,
                    resolve: { alias: { '@': path.join(repo, 'src') } },
                    server: { host: '127.0.0.1', port: 0 },
                    logLevel: 'silent',
                })
                await browserVite.listen()
                const port = browserVite.httpServer.address().port
                const browser = await chromium.launch({ channel: 'msedge', headless: true })
                try {
                    const page = await browser.newPage()
                    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
                    await page.evaluate(async () => {
                        window.__parser = await import('/src/lib/metadata-parser.ts')
                    })
                    for (const item of browserCandidates) {
                        stealthChecked++
                        const buf = await readFile(item.file.path)
                        const b64 = buf.toString('base64')
                        const ok = await page.evaluate(async (encoded) => {
                            const bin = atob(encoded)
                            const bytes = new Uint8Array(bin.length)
                            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
                            const res = await window.__parser.parseNAIMetadata(bytes)
                            return Boolean(res && (res.prompt || res.model || res.seed !== undefined || res.naiBlue))
                        }, b64)
                        const bucket = byOrigin.get(item.origin)
                        if (ok) {
                            stealthParsed++
                            bucket.parsedBrowserStealth++
                        } else {
                            bucket.failed++
                        }
                    }
                    // Remaining non-png/webp unparsed (e.g. JPEG) are counted as failed
                    for (const item of unparsedCandidates) {
                        if (item.format !== 'png' && item.format !== 'webp') {
                            byOrigin.get(item.origin).failed++
                        }
                    }
                } finally {
                    await browser.close()
                    await browserVite.close()
                }
            } else {
                for (const item of unparsedCandidates) byOrigin.get(item.origin).failed++
            }
        } else {
            for (const item of unparsedCandidates) byOrigin.get(item.origin).failed++
        }

        const afterFiles = await walkFiles(sourceDir)
        const afterCount = afterFiles.length
        const afterBytes = afterFiles.reduce((acc, f) => acc + f.size, 0)

        const totalParsed = parsedInNode + stealthParsed
        const originRows = [...byOrigin.values()].map(b => ({
            origin: b.origin,
            format: b.format,
            total: b.total,
            parsedNode: b.parsedNode,
            parsedBrowserStealth: b.parsedBrowserStealth,
            parsedTotal: b.parsedNode + b.parsedBrowserStealth,
            failed: b.failed,
            passRatePct: b.origin === 'non-image' ? null : Number((((b.parsedNode + b.parsedBrowserStealth) / b.total) * 100).toFixed(2)),
            chunkKeysSeen: [...b.chunkKeysSeen].sort(),
            sampleFiles: b.sampleFiles,
        })).sort((a, b) => b.total - a.total)

        const report = {
            measuredAtUtc: new Date().toISOString(),
            sourceIntegrity: {
                beforeCount,
                afterCount,
                beforeBytes,
                afterBytes,
                unchanged: beforeCount === afterCount && beforeBytes === afterBytes,
            },
            summary: {
                totalFiles: beforeCount,
                totalImages,
                naisPrefixFiles: naisPrefixCount,
                parsedInNode,
                stealthChecked,
                stealthParsed,
                totalParsed,
                overallPassRatePct: totalImages > 0 ? Number(((totalParsed / totalImages) * 100).toFixed(2)) : 0,
            },
            byExtension: Object.fromEntries([...byExt.entries()].sort((a, b) => b[1] - a[1])),
            byOrigin: originRows,
            distinctChunkSignatures: Object.fromEntries([...distinctChunkSets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)),
            missingFormatCheck: {
                hasNaia: originRows.some(r => r.origin.includes('naia') && r.total > 0),
                hasNais3: originRows.some(r => r.origin.includes('nais3') && r.total > 0),
                hasJpeg: originRows.some(r => r.format === 'jpeg' && r.total > 0),
                hasA1111: originRows.some(r => r.origin === 'a1111-png' && r.total > 0),
                hasComfyUi: originRows.some(r => r.origin === 'comfyui-png' && r.total > 0),
                hasZtxt: originRows.some(r => r.origin.includes('ztxt') && r.total > 0),
            },
        }

        const json = JSON.stringify(report, null, 2)
        if (reportOut) {
            await mkdir(path.dirname(reportOut), { recursive: true })
            await writeFile(reportOut, json + '\n', 'utf8')
        }
        console.log(json)
    } finally {
        await vite.close()
    }
}

await main()
