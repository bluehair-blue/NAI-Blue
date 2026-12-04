#!/usr/bin/env node
/**
 * Phase 4 real QA app (`NAI-Blue-QA.exe`) benchmark & verification script (ADR-022).
 * Measures directly inside the live WebView2 + Rust SQLite + assetProtocol runtime:
 *  1. 3,000-image folder scan + Pass 1 metadata extraction
 *  2. 3,000-image page query, sort switches (created/name/seed), trigram FTS5 search (< 100ms)
 *  3. 480px & 960px thumbnail generation + warm `convertFileSrc` page render (< 200ms)
 *  4. Concurrent page query latency during 1,000-image background P2 thumbnail generation (< 100ms)
 *  5. External disk add/modify/delete -> re-scan matches disk
 *  6. 100-image vs 3,000-image app restart time (5 runs each, median diff < 100ms)
 *
 * Output written strictly under output/qa/phase4-qa-benchmark.json.
 */
import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir, readdir, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'

const execFileAsync = promisify(execFile)
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const qaExe = await realpath(path.join(repo, 'src-tauri/target/release/NAI-Blue-QA.exe'))
const port = 9335

const sample3000Dir = path.join(os.tmpdir(), 'nai-blue-qa-samples-3000')
const sample100Dir = path.join(os.tmpdir(), 'nai-blue-qa-samples-100-phase4')
const benchWebViewDir = path.join(os.tmpdir(), 'nai-blue-qa-bench-webview')
const qaAppData = path.join(process.env.APPDATA || '', 'blue.bluehair.naiblue.qa')
const qaIndexDb = path.join(qaAppData, 'index', 'image-index.sqlite3')

function median(vals) {
    const s = [...vals].sort((a, b) => a - b)
    return Number(s[Math.floor(s.length / 2)].toFixed(2))
}
function p95(vals) {
    const s = [...vals].sort((a, b) => a - b)
    return Number(s[Math.min(s.length - 1, Math.round((s.length - 1) * 0.95))].toFixed(2))
}

async function inspectInstalledSha() {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const { stdout } = await execFileAsync(powershell, [
        '-NoProfile', '-NonInteractive', '-File',
        path.join(repo, 'scripts/inspect-agent-runtime.ps1'),
    ], { windowsHide: true, encoding: 'utf8' })
    const parsed = JSON.parse(stdout.replace(/^\uFEFF/, ''))
    return parsed.registeredInstallations?.[0]?.executable?.sha256 ?? null
}

async function killQaProcesses() {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    await execFileAsync(powershell, [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-Process -Name "NAI-Blue-QA" -ErrorAction SilentlyContinue | Stop-Process -Force',
    ], { windowsHide: true }).catch(() => {})
    await new Promise(r => setTimeout(r, 400))
}

async function launchAndConnect() {
    await killQaProcesses()
    const tLaunch = performance.now()
    const child = spawn(qaExe, [], {
        cwd: path.dirname(qaExe),
        env: {
            ...process.env,
            WEBVIEW2_USER_DATA_FOLDER: benchWebViewDir,
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
        },
        stdio: 'ignore',
        detached: false,
    })

    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })
            if (res.ok) break
        } catch {}
        await new Promise(r => setTimeout(r, 50))
    }

    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    const page = browser.contexts()[0]?.pages()[0]
    if (!page) throw new Error('No WebView2 page')
    await page.waitForSelector('header nav a', { timeout: 20_000 })
    const startupMs = Number((performance.now() - tLaunch).toFixed(2))
    return { child, browser, page, startupMs }
}

async function invokeTauri(page, cmd, args = {}) {
    return page.evaluate(async ({ c, a }) => {
        const core = window.__TAURI_INTERNALS__
        if (!core || typeof core.invoke !== 'function') {
            throw new Error('__TAURI_INTERNALS__.invoke unavailable')
        }
        return core.invoke(c, a)
    }, { c: cmd, a: args })
}

// Prepare 100-image folder from the 3,000-image temp copy
await stat(sample3000Dir)
await rm(sample100Dir, { recursive: true, force: true })
await mkdir(sample100Dir, { recursive: true })
const all3000 = (await readdir(sample3000Dir)).slice(0, 100)
for (const name of all3000) {
    await copyFile(path.join(sample3000Dir, name), path.join(sample100Dir, name))
}

const installedBefore = await inspectInstalledSha()

// Clean isolated WebView2 profile + QA index DB for fair 100-vs-3,000 startup comparison
await killQaProcesses()
await rm(benchWebViewDir, { recursive: true, force: true })
await mkdir(benchWebViewDir, { recursive: true })
await rm(qaIndexDb, { force: true })
await rm(`${qaIndexDb}-wal`, { force: true })
await rm(`${qaIndexDb}-shm`, { force: true })

// Seed 100 images into QA index (also warms up fresh WebView2 profile once)
{
    const sess = await launchAndConnect()
    try {
        await invokeTauri(sess.page, 'authorize_native_directory', { path: sample100Dir })
        await invokeTauri(sess.page, 'image_index_scan_folder', { folderId: 'qa-100', folderPath: sample100Dir })
        await invokeTauri(sess.page, 'image_index_process_pending_metadata', { folderId: 'qa-100', batchLimit: 200 })
    } finally {
        await sess.browser.close()
        await killQaProcesses()
    }
}

// Measure 5 cold restarts with 100 indexed images
console.error('[phase4-qa] measuring 5 cold restarts (100 images)...')
const startup100Runs = []
for (let i = 0; i < 5; i++) {
    const sess = await launchAndConnect()
    startup100Runs.push(sess.startupMs)
    await sess.browser.close()
    await killQaProcesses()
}
console.error('[phase4-qa] startup100Runs:', startup100Runs)

// Clean QA index DB and seed 3,000 real images
await rm(qaIndexDb, { force: true })
await rm(`${qaIndexDb}-wal`, { force: true })
await rm(`${qaIndexDb}-shm`, { force: true })

let perfReport = null
{
    const sess = await launchAndConnect()
    try {
        await invokeTauri(sess.page, 'authorize_native_directory', { path: sample3000Dir })

        const tScan0 = performance.now()
        const scan3000 = await invokeTauri(sess.page, 'image_index_scan_folder', {
            folderId: 'qa-3000',
            folderPath: sample3000Dir,
        })
        const scan3000Ms = Number((performance.now() - tScan0).toFixed(2))
        console.error('[phase4-qa] scan3000:', scan3000, 'ms:', scan3000Ms)

        const tMeta0 = performance.now()
        let remaining = scan3000.pendingMetaCount
        while (remaining > 0) {
            const [doneBatch, rem] = await invokeTauri(sess.page, 'image_index_process_pending_metadata', {
                folderId: 'qa-3000',
                batchLimit: 1000,
            })
            remaining = rem
            if (doneBatch === 0) break
        }
        const pass1Meta3000Ms = Number((performance.now() - tMeta0).toFixed(2))
        console.error('[phase4-qa] pass1Meta3000Ms:', pass1Meta3000Ms)

        // Measure 3,000-image in-app Tauri IPC latency (without CDP round-trip overhead)
        const measureIpcInApp = async (cmd, args, runs = 20) => {
            return sess.page.evaluate(async ({ c, a, n }) => {
                const times = []
                let sample = null
                for (let i = 0; i < n; i++) {
                    const t0 = performance.now()
                    sample = await window.__TAURI_INTERNALS__.invoke(c, a)
                    times.push(performance.now() - t0)
                }
                times.sort((x, y) => x - y)
                const med = Number(times[Math.floor(times.length / 2)].toFixed(2))
                const p95v = Number(times[Math.min(times.length - 1, Math.round((times.length - 1) * 0.95))].toFixed(2))
                const maxv = Number(times[times.length - 1].toFixed(2))
                return { p50Ms: med, p95Ms: p95v, maxMs: maxv, sample }
            }, { c: cmd, a: args, n: runs })
        }

        const qCreated = await measureIpcInApp('image_index_query_page', {
            query: { folderId: 'qa-3000', sortBy: 'created_desc', page: 1, pageSize: 24, thumbTier: 480 },
        })
        const qName = await measureIpcInApp('image_index_query_page', {
            query: { folderId: 'qa-3000', sortBy: 'name_asc', page: 1, pageSize: 24, thumbTier: 480 },
        })
        const qSeed = await measureIpcInApp('image_index_query_page', {
            query: { folderId: 'qa-3000', sortBy: 'seed_asc', page: 1, pageSize: 24, thumbTier: 480 },
        })
        const qSearch = await measureIpcInApp('image_index_query_page', {
            query: { folderId: 'qa-3000', sortBy: 'created_desc', searchQuery: '1girl', page: 1, pageSize: 24, thumbTier: 480 },
        })

        // Generate page 1 (24 items) thumbnails at 480px (cold) & measure warm convertFileSrc render
        const page1Ids = qCreated.sample.items.map(i => i.id)
        const tCold24 = performance.now()
        const thumbRes24 = await invokeTauri(sess.page, 'image_index_ensure_thumbnails', {
            imageIds: page1Ids,
            tier: 480,
            priority: 0,
        })
        const cold24Thumb480Ms = Number((performance.now() - tCold24).toFixed(2))

        // Measure warm assetProtocol (convertFileSrc) 24-card <img> decode + 2 rAF inside real WebView2!
        const warmRenderRuns = await sess.page.evaluate(async (paths) => {
            const convert = window.__TAURI_INTERNALS__.convertFileSrc
            const host = document.createElement('div')
            host.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#111;display:grid;grid-template-columns:repeat(4,1fr);gap:8px;overflow:auto;'
            document.body.appendChild(host)
            const runs = []
            try {
                for (let r = 0; r < 5; r++) {
                    const t0 = performance.now()
                    host.innerHTML = ''
                    const imgs = []
                    for (const p of paths) {
                        const img = document.createElement('img')
                        img.decoding = 'async'
                        img.style.cssText = 'width:100%;aspect-ratio:2/3;object-fit:cover;'
                        img.src = `${convert(p)}?v=bench${r}`
                        host.appendChild(img)
                        imgs.push(img)
                    }
                    await Promise.all(imgs.map(i => i.decode().catch(() => {})))
                    await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)))
                    runs.push(performance.now() - t0)
                }
            } finally {
                host.remove()
            }
            return runs
        }, thumbRes24.items.map(i => i.thumbPath))

        // Measure 1,000-image P2 background thumbnail generation + concurrent page query latency!
        const page1000 = await invokeTauri(sess.page, 'image_index_query_page', {
            query: { folderId: 'qa-3000', sortBy: 'created_desc', page: 1, pageSize: 200, thumbTier: 480 },
        })
        const batchIds = []
        for (let p = 1; p <= 5; p++) {
            const pg = await invokeTauri(sess.page, 'image_index_query_page', {
                query: { folderId: 'qa-3000', sortBy: 'created_desc', page: p, pageSize: 200, thumbTier: 480 },
            })
            batchIds.push(...pg.items.map(x => x.id))
        }

        const bgMeasure = await sess.page.evaluate(async (ids) => {
            const core = window.__TAURI_INTERNALS__
            const queryTimes = []
            let done = false
            const t0 = performance.now()
            const bgPromise = core.invoke('image_index_ensure_thumbnails', {
                imageIds: ids,
                tier: 480,
                priority: 2,
            }).finally(() => { done = true })

            while (!done) {
                const tq = performance.now()
                await core.invoke('image_index_query_page', {
                    query: { folderId: 'qa-3000', sortBy: 'created_desc', page: 2, pageSize: 24, thumbTier: 480 },
                })
                queryTimes.push(performance.now() - tq)
                await new Promise(r => setTimeout(r, 25))
            }
            const res = await bgPromise
            return {
                res,
                wallMs: Number((performance.now() - t0).toFixed(2)),
                queryTimes,
            }
        }, batchIds.slice(0, 1000))
        const bg1000Res = bgMeasure.res
        const bg1000WallMs = bgMeasure.wallMs
        const concurrentQueryTimes = bgMeasure.queryTimes

        // External disk add / delete -> re-scan matches disk
        const extraFile = path.join(sample100Dir, 'qa_external_added.png')
        await copyFile(path.join(sample100Dir, all3000[0]), extraFile)
        await invokeTauri(sess.page, 'authorize_native_directory', { path: sample100Dir })
        await invokeTauri(sess.page, 'image_index_scan_folder', { folderId: 'qa-ext', folderPath: sample100Dir })
        const afterAdd = await invokeTauri(sess.page, 'image_index_query_page', {
            query: { folderId: 'qa-ext', sortBy: 'name_asc', page: 1, pageSize: 10 },
        })
        await unlink(extraFile)
        const afterDelScan = await invokeTauri(sess.page, 'image_index_scan_folder', { folderId: 'qa-ext', folderPath: sample100Dir })
        const afterDel = await invokeTauri(sess.page, 'image_index_query_page', {
            query: { folderId: 'qa-ext', sortBy: 'name_asc', page: 1, pageSize: 10 },
        })

        perfReport = {
            scan3000: { ...scan3000, ms: scan3000Ms },
            pass1Meta3000Ms,
            queryCreatedDesc: { p50Ms: qCreated.p50Ms, p95Ms: qCreated.p95Ms, maxMs: qCreated.maxMs, totalCount: qCreated.sample.totalCount },
            queryNameAsc: { p50Ms: qName.p50Ms, p95Ms: qName.p95Ms, maxMs: qName.maxMs },
            querySeedAsc: { p50Ms: qSeed.p50Ms, p95Ms: qSeed.p95Ms, maxMs: qSeed.maxMs },
            queryTrigramSearch: { p50Ms: qSearch.p50Ms, p95Ms: qSearch.p95Ms, maxMs: qSearch.maxMs, matched: qSearch.sample.totalCount },
            cold24Thumb480Ms,
            warmAssetProtocol24RenderMs: { p50Ms: median(warmRenderRuns), p95Ms: p95(warmRenderRuns), runs: warmRenderRuns.map(v => Number(v.toFixed(2))) },
            bg1000ThumbsP2: {
                wallMs: bg1000WallMs,
                generated: bg1000Res.generated,
                cached: bg1000Res.cached,
                failed: bg1000Res.failed,
                pausedByCap: bg1000Res.pausedByCap,
                concurrentPageQuery: {
                    samples: concurrentQueryTimes.length,
                    p50Ms: median(concurrentQueryTimes),
                    p95Ms: p95(concurrentQueryTimes),
                    maxMs: Number(Math.max(...concurrentQueryTimes).toFixed(2)),
                },
            },
            externalDiskSync: {
                totalAfterAdd: afterAdd.totalCount,
                markedMissingOnDelete: afterDelScan.markedMissing,
                totalAfterDelete: afterDel.totalCount,
                exactMatch: afterAdd.totalCount === 101 && afterDel.totalCount === 100,
            },
            page1000Total: page1000.totalCount,
        }
    } finally {
        await sess.browser.close()
        await killQaProcesses()
    }
}

// Measure 5 cold restarts with 3,000 indexed images
const startup3000Runs = []
for (let i = 0; i < 5; i++) {
    const sess = await launchAndConnect()
    startup3000Runs.push(sess.startupMs)
    await sess.browser.close()
    await killQaProcesses()
}

const installedAfter = await inspectInstalledSha()
await rm(sample100Dir, { recursive: true, force: true })
await rm(benchWebViewDir, { recursive: true, force: true })

const med100 = median(startup100Runs)
const med3000 = median(startup3000Runs)
const finalReport = {
    measuredAtUtc: new Date().toISOString(),
    qaExe,
    installedShaBefore: installedBefore,
    installedShaAfter: installedAfter,
    installedUnchanged: installedBefore === installedAfter,
    startupComparison: {
        runs100Ms: startup100Runs,
        median100Ms: med100,
        runs3000Ms: startup3000Runs,
        median3000Ms: med3000,
        medianDiffMs: Number((med3000 - med100).toFixed(2)),
        within100MsCriterion: Math.abs(med3000 - med100) <= 100,
    },
    ...perfReport,
}

await mkdir(path.join(repo, 'output/qa'), { recursive: true })
await writeFile(path.join(repo, 'output/qa/phase4-qa-benchmark.json'), JSON.stringify(finalReport, null, 2))
console.log(JSON.stringify(finalReport, null, 2))
