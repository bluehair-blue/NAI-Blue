#!/usr/bin/env node
/**
 * Phase 0 baseline performance measurements:
 * 1. Built-in tags.json load, index build, and autocomplete query latency
 * 2. Danbooru autocomplete API latency and response headers
 * 3. WebView (Chromium) single thumbnail generation latency (createImageBitmap + OffscreenCanvas/Canvas)
 * 4. Current Library page 1,000-image seed + load + sort time in Chromium
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const defaultSource = 'E:\\AI_Project_Library\\assets\\nais-output'

async function measureTagAutocomplete() {
    const t0 = performance.now()
    const raw = await readFile(path.join(repo, 'src/assets/tags.json'), 'utf8')
    const tRead = performance.now()
    const tags = JSON.parse(raw)
    const tParse = performance.now()

    const byFirstChar = {}
    const all = tags.map(tag => ({
        ...tag,
        _lower: tag.label.toLowerCase(),
        _searchTerms: [tag.label.toLowerCase()],
    }))
    for (const tag of all) {
        const ch = tag._lower[0] || '_'
        if (!byFirstChar[ch]) byFirstChar[ch] = []
        byFirstChar[ch].push(tag)
    }
    const tIndex = performance.now()

    const queries = ['1girl', 'blue h', 'long h', 'school uni', 'smile', 'masterp', 'twint', 'cyber', 'cat e', 'solo']
    const latencies = []
    for (const q of queries) {
        const s0 = performance.now()
        const bucket = byFirstChar[q[0]] ?? all
        const matches = []
        for (let i = 0; i < bucket.length; i++) {
            if (bucket[i]._lower.includes(q)) matches.push(bucket[i])
        }
        matches.sort((a, b) => {
            const aStarts = a._lower.startsWith(q) ? 0 : 1
            const bStarts = b._lower.startsWith(q) ? 0 : 1
            if (aStarts !== bStarts) return aStarts - bStarts
            return b.count - a.count
        })
        const top = matches.slice(0, 20)
        latencies.push({ query: q, ms: Number((performance.now() - s0).toFixed(3)), totalHits: matches.length, returned: top.length })
    }

    const sortedMs = latencies.map(l => l.ms).sort((a, b) => a - b)
    return {
        tagCount: tags.length,
        fileSizeBytes: Buffer.byteLength(raw, 'utf8'),
        readMs: Number((tRead - t0).toFixed(2)),
        parseMs: Number((tParse - tRead).toFixed(2)),
        indexBuildMs: Number((tIndex - tParse).toFixed(2)),
        queryMedianMs: sortedMs[Math.floor(sortedMs.length / 2)],
        queryMaxMs: sortedMs[sortedMs.length - 1],
        queries: latencies,
    }
}

async function measureDanbooruAutocomplete() {
    const queries = ['blue_h', 'long_hair', 'school_uniform']
    const samples = []
    for (const q of queries) {
        const url = `https://danbooru.donmai.us/autocomplete.json?search[query]=${encodeURIComponent(q)}&search[type]=tag_query&limit=10`
        const s0 = performance.now()
        try {
            const res = await fetch(url, {
                headers: { 'User-Agent': 'NAI-Blue-Phase0-Baseline/1.5.1' },
                signal: AbortSignal.timeout(10_000),
            })
            const body = await res.json()
            const ms = Number((performance.now() - s0).toFixed(2))
            const rateHeaders = {}
            for (const [k, v] of res.headers.entries()) {
                if (/rate|limit|retry|cf-ray|cache/i.test(k)) rateHeaders[k] = v
            }
            samples.push({
                query: q,
                status: res.status,
                ms,
                resultCount: Array.isArray(body) ? body.length : null,
                rateHeaders,
            })
        } catch (err) {
            samples.push({ query: q, error: String(err), ms: Number((performance.now() - s0).toFixed(2)) })
        }
        await new Promise(r => setTimeout(r, 350))
    }
    return {
        endpoint: 'https://danbooru.donmai.us/autocomplete.json',
        documentedRateLimit: 'Danbooru anonymous API: 10 req/sec burst, sustained ~2 req/sec (HTTP 429 on excess)',
        samples,
    }
}

async function measureWebViewThumbnailAndLibrary() {
    const entries = await readdir(defaultSource, { withFileTypes: true })
    const pngs = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.png')).slice(0, 10)
    const webps = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.webp')).slice(0, 10)
    const sampleFiles = [...pngs, ...webps]
    const encodedSamples = []
    for (const entry of sampleFiles) {
        const buf = await readFile(path.join(defaultSource, entry.name))
        const ext = path.extname(entry.name).toLowerCase()
        encodedSamples.push({
            name: entry.name,
            ext,
            bytes: buf.length,
            mime: ext === '.png' ? 'image/png' : 'image/webp',
            b64: buf.toString('base64'),
        })
    }

    const { chromium } = await import('playwright')
    const vite = await createServer({
        root: repo,
        server: { host: '127.0.0.1', port: 0 },
        logLevel: 'silent',
    })
    await vite.listen()
    const port = vite.httpServer.address().port
    const browser = await chromium.launch({ channel: 'msedge', headless: true })
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })

        // 1. Thumbnail generation timing in WebView/Chromium (target width 320px WebP q=0.82)
        const thumbResults = await page.evaluate(async (samples) => {
            const results = []
            for (const s of samples) {
                const bin = atob(s.b64)
                const bytes = new Uint8Array(bin.length)
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
                const blob = new Blob([bytes], { type: s.mime })
                const t0 = performance.now()
                const bitmap = await createImageBitmap(blob)
                const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height))
                const w = Math.max(1, Math.round(bitmap.width * scale))
                const h = Math.max(1, Math.round(bitmap.height * scale))
                const canvas = new OffscreenCanvas(w, h)
                const ctx = canvas.getContext('2d')
                ctx.drawImage(bitmap, 0, 0, w, h)
                const outBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 })
                bitmap.close()
                const ms = Number((performance.now() - t0).toFixed(2))
                results.push({ ext: s.ext, srcBytes: s.bytes, outBytes: outBlob.size, ms })
            }
            return results
        }, encodedSamples)

        const avgMs = list => list.length ? Number((list.reduce((a, b) => a + b.ms, 0) / list.length).toFixed(2)) : null
        const pngThumbs = thumbResults.filter(r => r.ext === '.png')
        const webpThumbs = thumbResults.filter(r => r.ext === '.webp')

        // 2. Current Library page with 1,000 IndexedDB items: mount/startup and sort timing
        const tinyDataUrl = 'data:image/webp;base64,' + (await page.evaluate(async (first) => {
            const bin = atob(first.b64)
            const bytes = new Uint8Array(bin.length)
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
            const bitmap = await createImageBitmap(new Blob([bytes], { type: first.mime }))
            const canvas = new OffscreenCanvas(160, 224)
            canvas.getContext('2d').drawImage(bitmap, 0, 0, 160, 224)
            const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.7 })
            bitmap.close()
            const buf = new Uint8Array(await out.arrayBuffer())
            let str = ''
            for (let i = 0; i < buf.length; i++) str += String.fromCharCode(buf[i])
            return btoa(str)
        }, encodedSamples[0]))

        const libraryMetrics = await page.evaluate(async (sampleUrl) => {
            const { useLibraryStore } = await import('/src/stores/library-store.ts')
            const items = Array.from({ length: 1000 }, (_, i) => ({
                id: `qa-lib-${i}`,
                name: `NAIS_sample_${String(i).padStart(4, '0')}`,
                path: sampleUrl,
                width: 832,
                height: 1216,
                createdAt: 1700000000000 + i * 1000,
                tags: ['1girl', i % 2 === 0 ? 'blue_hair' : 'red_hair'],
            }))
            const tSeed0 = performance.now()
            useLibraryStore.getState().setItems(items)
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const seedRenderMs = Number((performance.now() - tSeed0).toFixed(2))

            // Sort reverse by createdAt
            const tSort0 = performance.now()
            const reversed = [...useLibraryStore.getState().items].sort((a, b) => b.createdAt - a.createdAt)
            useLibraryStore.getState().setItems(reversed)
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const sortReverseMs = Number((performance.now() - tSort0).toFixed(2))

            // Sort by name
            const tSortName0 = performance.now()
            const byName = [...useLibraryStore.getState().items].sort((a, b) => a.name.localeCompare(b.name))
            useLibraryStore.getState().setItems(byName)
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const sortNameMs = Number((performance.now() - tSortName0).toFixed(2))

            return { itemCount: items.length, seedRenderMs, sortReverseMs, sortNameMs }
        }, tinyDataUrl)

        // Seed 1,000 items directly into IndexedDB (nai-blue-db / keyval / nai-blue-library)
        // and reload /library to measure genuine cold-start hydration + DOM render time.
        await page.evaluate(async (sampleUrl) => {
            const items = Array.from({ length: 1000 }, (_, i) => ({
                id: `qa-lib-${i}`,
                name: `NAIS_sample_${String(i).padStart(4, '0')}`,
                path: sampleUrl,
                width: 832,
                height: 1216,
                createdAt: 1700000000000 + i * 1000,
            }))
            await new Promise((resolve, reject) => {
                const req = indexedDB.open('nai-blue-db', 1)
                req.onupgradeneeded = () => {
                    if (!req.result.objectStoreNames.contains('keyval')) req.result.createObjectStore('keyval')
                }
                req.onerror = () => reject(req.error)
                req.onsuccess = () => {
                    const tx = req.result.transaction('keyval', 'readwrite')
                    tx.objectStore('keyval').put(
                        JSON.stringify({ state: { items, gridColumns: 4 }, version: 0 }),
                        'nai-blue-library',
                    )
                    tx.oncomplete = () => { req.result.close(); resolve() }
                    tx.onerror = () => reject(tx.error)
                }
            })
        }, tinyDataUrl)

        const tCold0 = performance.now()
        await page.goto(`http://127.0.0.1:${port}/library`, { waitUntil: 'domcontentloaded' })
        await page.waitForFunction(() => document.querySelectorAll('img').length >= 1000, { timeout: 30_000 })
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        const coldStartup1000Ms = Number((performance.now() - tCold0).toFixed(2))
        const renderedImages = await page.locator('img').count()

        // Measure DOM toggle grid columns (4->5) impact with 1,000 rendered items
        const tGrid0 = performance.now()
        const gridBtn = page.locator('button[aria-label*="그리드 열"], button[aria-label*="grid" i]').first()
        let gridToggleMs = null
        if (await gridBtn.count() > 0 && await gridBtn.isVisible()) {
            await gridBtn.click()
            await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
            gridToggleMs = Number((performance.now() - tGrid0).toFixed(2))
        }

        return {
            webviewThumbnail: {
                sampleCount: thumbResults.length,
                pngAvgMs: avgMs(pngThumbs),
                webpAvgMs: avgMs(webpThumbs),
                overallAvgMs: avgMs(thumbResults),
                samples: thumbResults,
            },
            library1000: {
                ...libraryMetrics,
                coldStartup1000Ms,
                renderedImages,
                gridToggleMs,
            },
        }
    } finally {
        await browser.close()
        await vite.close()
    }
}

const report = {
    measuredAtUtc: new Date().toISOString(),
    tagAutocomplete: await measureTagAutocomplete(),
    danbooruAutocomplete: await measureDanbooruAutocomplete(),
    webview: await measureWebViewThumbnailAndLibrary(),
}
console.log(JSON.stringify(report, null, 2))
