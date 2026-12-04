#!/usr/bin/env node
/**
 * Phase 0 QA MCP smoke client.
 * Spawns scripts/run-agent-mcp-stdio.mjs with --target qa --qa-exe without touching host MCP settings,
 * verifies nai-blue://runtime readiness against the running NAI-Blue-QA.exe, and executes one read call.
 * With --launch, starts NAI-Blue-QA.exe on localhost CDP, registers a QA client via UI if none exists,
 * runs the MCP read smoke check, verifies installed NAI-Blue.exe is untouched, and closes the QA app.
 */
import { execFile, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

const execFileAsync = promisify(execFile)
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)

function getArg(name, fallback) {
    const idx = args.indexOf(name)
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const qaExe = path.resolve(getArg('--qa-exe', path.join(repo, 'src-tauri/target/release/NAI-Blue-QA.exe')))
const launch = args.includes('--launch')
const cdpPort = Number(getArg('--port', '9333'))
const defaultConnPath = path.join(repo, 'output/qa/qa-mcp-connection.json')
let connectionPath = getArg('--connection', launch ? defaultConnPath : null)
const python = getArg('--python', 'python')
const inboxDir = getArg(
    '--inbox-dir',
    path.join(process.env.APPDATA || '', 'blue.bluehair.naiblue.qa', 'agent-commands', 'inbox'),
)

if (!connectionPath) {
    console.error('Usage: node scripts/qa/mcp-qa-smoke.mjs --connection <qa-connection.json> [--qa-exe ...] [--inbox-dir ...] [--python python] [--launch]')
    process.exit(1)
}

async function resolveRealPython(cmd) {
    const { stdout } = await execFileAsync(cmd, ['-c', 'import sys; print(sys.executable)'], { windowsHide: true, encoding: 'utf8' })
    return stdout.trim()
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

async function waitForCdp(port, timeoutMs = 25_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })
            if (res.ok) return await res.json()
        } catch {
            // poll until WebView2 starts
        }
        await new Promise(r => setTimeout(r, 300))
    }
    throw new Error(`Timed out waiting for WebView2 CDP on 127.0.0.1:${port}`)
}

const installedBefore = await inspectInstalledSnapshot()
let qaChild = null
let cdpBrowser = null

try {
    if (launch) {
        const { chromium } = await import('playwright')
        qaChild = spawn(qaExe, [], {
            cwd: path.dirname(qaExe),
            env: {
                ...process.env,
                WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-debugging-address=127.0.0.1`,
            },
            stdio: 'ignore',
        })
        await waitForCdp(cdpPort)
        cdpBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`)
        const page = cdpBrowser.contexts()[0]?.pages()[0]
        if (!page) throw new Error('No active WebView2 page in QA app')
        await page.waitForSelector('header nav a', { timeout: 30_000 })

        const clientsPath = path.join(process.env.APPDATA || '', 'blue.bluehair.naiblue.qa', 'agent-commands', 'control', 'clients.json')
        let reg = JSON.parse(await readFile(clientsPath, 'utf8'))
        let active = (reg.clients ?? []).find(c => !c.revokedAt)
        if (!active) {
            await page.locator('header nav a[href="/data"]').first().click()
            await page.waitForTimeout(700)
            const agentTab = page.locator('[role="tab"]').filter({ hasText: /AI|에이전트|Agent/i }).first()
            if (await agentTab.count() > 0) {
                await agentTab.click()
                await page.waitForTimeout(500)
            }
            const labelInput = page.locator('input[type="text"], input:not([type])').first()
            if (await labelInput.count() > 0) {
                await labelInput.fill('Phase0 QA Smoke')
            }
            const regBtn = page.locator('button').filter({ hasText: /등록|Register/i }).first()
            await regBtn.click()
            await page.waitForTimeout(1200)
            reg = JSON.parse(await readFile(clientsPath, 'utf8'))
            active = (reg.clients ?? []).find(c => !c.revokedAt)
        }
        if (!active) throw new Error('Could not find or register active QA MCP client')
        const conn = {
            workspaceId: reg.workspaceId,
            clientId: active.clientId,
            keyId: active.keyId,
            actorKind: active.actorKind,
        }
        await mkdir(path.dirname(connectionPath), { recursive: true })
        await writeFile(connectionPath, JSON.stringify(conn, null, 2) + '\n', 'utf8')
    }

    const realPython = await resolveRealPython(python)
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [
            path.join(repo, 'scripts/run-agent-mcp-stdio.mjs'),
            '--target', 'qa',
            '--qa-exe', qaExe,
            '--connection', path.resolve(connectionPath),
            '--inbox-dir', path.resolve(inboxDir),
            '--python', realPython,
            '--wait-ms', '30000',
            '--no-usage-log',
        ],
        cwd: repo,
    })

    const client = new Client({ name: 'nai-blue-qa-smoke', version: '1.0.0' })
    try {
        await client.connect(transport)
        const runtimeResource = await client.readResource({ uri: 'nai-blue://runtime' })
        const runtimeText = runtimeResource.contents?.[0]?.text ?? '{}'
        const runtime = JSON.parse(runtimeText)
        const snapshot = await client.callTool({ name: 'workspace.get_snapshot', arguments: {} })
        const installedAfter = await inspectInstalledSnapshot()
        const installedUnchanged = JSON.stringify(installedBefore) === JSON.stringify(installedAfter)
        console.log(JSON.stringify({
            ok: runtime.status === 'ready' && !snapshot.isError && installedUnchanged,
            runtime,
            snapshotIsError: Boolean(snapshot.isError),
            snapshotPreview: (snapshot.content?.[0]?.text ?? '').slice(0, 400),
            installedUnchanged,
        }, null, 2))
        if (runtime.status !== 'ready' || snapshot.isError || !installedUnchanged) process.exitCode = 1
    } finally {
        await client.close().catch(() => {})
    }
} finally {
    if (cdpBrowser) await cdpBrowser.close().catch(() => {})
    if (qaChild?.pid) {
        await execFileAsync('taskkill', ['/PID', String(qaChild.pid), '/T', '/F']).catch(() => {})
    }
}
