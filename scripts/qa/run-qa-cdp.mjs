#!/usr/bin/env node
/**
 * Phase 0 QA remote-debugging launcher & CDP smoke runner.
 * - Launches ONLY NAI-Blue-QA.exe with localhost-only WebView2 remote debugging.
 * - Refuses to run network scenarios if installed NAI-Blue.exe is running.
 * - Writes screenshots/reports ONLY under output/qa/ (never inside src/ or scripts/).
 */
import { execFile, spawn } from 'node:child_process'
import { mkdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'

const execFileAsync = promisify(execFile)
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)

function getArg(name, fallback) {
    const idx = args.indexOf(name)
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const rawQaExe = path.resolve(getArg('--qa-exe', path.join(repo, 'src-tauri/target/release/NAI-Blue-QA.exe')))
const port = Number(getArg('--port', '9333'))
const screenshotPath = path.resolve(getArg('--screenshot', path.join(repo, 'output/qa/phase0-cdp-smoke.png')))
const allowNetwork = args.includes('--allow-network')
const keepOpen = args.includes('--keep-open')
const navigateTo = getArg('--route', '/settings')

const qaExe = await realpath(rawQaExe)
const targetRoot = await realpath(path.join(repo, 'src-tauri', 'target'))
const relExe = path.relative(targetRoot, qaExe)
if (!relExe || relExe.startsWith('..') || path.isAbsolute(relExe)
    || path.win32.basename(qaExe).toLowerCase() !== 'nai-blue-qa.exe') {
    throw new Error(`Refusing to launch non-QA or out-of-target binary: ${qaExe}`)
}

async function inspectInstalledSnapshot() {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const { stdout } = await execFileAsync(powershell, [
        '-NoProfile', '-NonInteractive', '-File',
        path.join(repo, 'scripts/inspect-agent-runtime.ps1'),
    ], { windowsHide: true, encoding: 'utf8' })
    const parsed = JSON.parse(stdout.replace(/^\uFEFF/, ''))
    return {
        installations: (parsed.registeredInstallations ?? []).map(i => ({
            path: i.executable?.path ?? null,
            sha256: i.executable?.sha256 ?? null,
            version: i.registeredVersion ?? null,
        })),
        runningProcesses: parsed.runningProcesses ?? [],
    }
}

async function listProcessesByName(name) {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const { stdout } = await execFileAsync(powershell, [
        '-NoProfile', '-NonInteractive', '-Command',
        `@(Get-CimInstance Win32_Process -Filter "Name = '${name}'" | Select-Object ProcessId, ExecutablePath) | ConvertTo-Json -Compress`,
    ], { windowsHide: true, encoding: 'utf8' })
    const trimmed = stdout.trim()
    if (!trimmed) return []
    const parsed = JSON.parse(trimmed)
    return Array.isArray(parsed) ? parsed : [parsed]
}

async function waitForCdp(cdpPort, timeoutMs = 25_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, { signal: AbortSignal.timeout(1000) })
            if (res.ok) return await res.json()
        } catch {
            // keep polling until WebView2 finishes booting
        }
        await new Promise(r => setTimeout(r, 300))
    }
    throw new Error(`Timed out waiting for WebView2 CDP on 127.0.0.1:${cdpPort}`)
}

await stat(qaExe)
const installedBefore = await inspectInstalledSnapshot()
const prodProcesses = installedBefore.runningProcesses
if (allowNetwork && prodProcesses.length > 0) {
    throw new Error(`Installed NAI-Blue.exe is running (PID ${prodProcesses[0].ProcessId}); refusing network QA scenario.`)
}

const existingQa = await listProcessesByName('NAI-Blue-QA.exe')
let child = null
if (existingQa.length === 0) {
    child = spawn(qaExe, [], {
        cwd: path.dirname(qaExe),
        env: {
            ...process.env,
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
        },
        stdio: 'ignore',
        detached: false,
    })
}

let browser
try {
    const versionInfo = await waitForCdp(port)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    const context = browser.contexts()[0]
    const page = context?.pages()[0]
    if (!page) throw new Error('Connected WebView2 has no active page')

    await page.waitForLoadState('domcontentloaded')
    // Cold-boot isolated QA profiles run the composition migration worker first; allow 30s before timing out.
    await page.waitForSelector('header nav a', { timeout: 30_000 })
    const initialUrl = page.url()
    const initialTitle = await page.title()

    const tNav0 = Date.now()
    const navLink = page.locator(`header nav a[href="${navigateTo}"]`).first()
    if (await navLink.count() > 0) {
        await navLink.click()
        await page.waitForTimeout(400)
    }
    const navMs = Date.now() - tNav0
    const afterUrl = page.url()

    await mkdir(path.dirname(screenshotPath), { recursive: true })
    await page.screenshot({ path: screenshotPath, fullPage: false })

    const qaProcessesWhileRunning = await listProcessesByName('NAI-Blue-QA.exe')
    const installedDuringQa = await inspectInstalledSnapshot()
    const installedUnchanged = JSON.stringify(installedBefore) === JSON.stringify(installedDuringQa)

    console.log(JSON.stringify({
        ok: installedUnchanged,
        qaExe,
        cdpPort: port,
        cdpBrowser: versionInfo.Browser ?? null,
        initialTitle,
        initialUrl,
        afterUrl,
        navMs,
        screenshotPath,
        qaProcessesWhileRunning,
        installedBefore,
        installedDuringQa,
        installedUnchanged,
    }, null, 2))
    if (!installedUnchanged) process.exitCode = 1
} finally {
    if (browser) await browser.close().catch(() => {})
    if (child && !keepOpen && child.pid) {
        await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F']).catch(() => {
            if (!child.killed) child.kill()
        })
    }
}
