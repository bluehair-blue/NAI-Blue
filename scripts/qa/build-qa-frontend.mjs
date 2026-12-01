#!/usr/bin/env node
/**
 * Builds the frontend bundle with VITE_NAI_BLUE_QA=1 for the isolated QA Tauri binary.
 * Regular `npm run build` leaves VITE_NAI_BLUE_QA unset so production behavior is unchanged.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const env = { ...process.env, VITE_NAI_BLUE_QA: '1' }
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'

const res = spawnSync(npmCmd, ['run', 'build'], {
    cwd: repo,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
})
process.exit(res.status ?? 1)
