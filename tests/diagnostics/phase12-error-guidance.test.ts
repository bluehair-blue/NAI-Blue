import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
    CATEGORY_DEFAULT_GUIDANCE_KEY,
    ERROR_GUIDANCE_CATALOG,
    isNovelAiCorrelationEvent,
    PRODUCTION_ERROR_GUIDANCE_KEY,
    resolveErrorGuidance,
    resolveGuidanceForProductionError,
} from '@/domain/diagnostics/error-guidance'
import {
    diagnoseError,
    getSafeErrorGuidance,
    reportDiagnostic,
} from '@/services/diagnostics/error-registry'
import {
    createDiagnosticsExportJson,
    createNativeDiagnosticLogEvent,
    formatDiagnosticSummary,
} from '@/services/diagnostics/exporter'
import { QA_FAULT_SCENARIOS } from '@/services/diagnostics/qa-fault-injector'
import {
    fetchSuggestedTags,
    isSuggestTagsDegraded,
    resetSuggestTagsBackoff,
} from '@/services/nai/client'
import { NaiRequestGate } from '@/services/nai/request-gate'
import { createRustNaiTransport, type NaiNativeTransportEvent } from '@/services/nai/transport'
import { NovelAIHttpError, sanitizeCorrelationId } from '@/services/novelai-types'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'

async function collectTsFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true })
    const out: string[] = []
    for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
            out.push(...(await collectTsFiles(full)))
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
            out.push(full)
        }
    }
    return out
}

describe('Phase 12 error guidance & x-correlation-id contract', () => {
    beforeEach(() => {
        useDiagnosticsStore.getState().clear()
        resetSuggestTagsBackoff()
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    it('covers all 15 Answer Key scenarios with plain Korean guidance and jump targets', () => {
        expect(QA_FAULT_SCENARIOS).toHaveLength(15)

        const expectedTargets: Record<string, string> = {
            'auth-401': 'settings-account',
            'anlas-402': 'settings-account',
            'concurrent-409': 'resume-queue',
            'rate-limit-429': 'production-popup',
            'server-500': 'data-logs',
            'bad-request-400': 'data-logs',
            'network-offline': 'retry',
            'timeout': 'retry',
            'folder-permission': 'settings-storage',
            'folder-missing': 'settings-storage',
            'disk-full': 'data-backup',
            'metadata-parse': 'data-info',
            'r2-upload': 'data-r2',
            'suggest-tags-offline': 'settings-general',
            'migration-failed': 'data-backup',
        }

        for (const scenario of QA_FAULT_SCENARIOS) {
            const event = scenario.inject()
            const guidance = resolveErrorGuidance(event)
            expect(guidance.title.length, scenario.id).toBeGreaterThan(5)
            expect(guidance.cause.length, scenario.id).toBeGreaterThan(5)
            expect(guidance.steps.length, scenario.id).toBeGreaterThanOrEqual(1)
            expect(guidance.action.target, scenario.id).toBe(expectedTargets[scenario.id])
            expect(event.userSummary, scenario.id).toBe(guidance.title)
            expect(event.recommendedAction, scenario.id).toBe(guidance.steps[0].text)
        }
    })

    it('classifies Windows OS errors and POSIX codes with strict priority (disk full > permission > missing) and respects HTTP status precedence', () => {
        // True conflict: matches BOTH FOLDER_MISSING_RE (os error 3) AND DISK_FULL_RE (os error 112)
        const diskFullWin = diagnoseError(
            new Error('The system cannot find the path specified (os error 3); There is not enough space on the disk. (os error 112)'),
            { operation: 'output.write', stage: 'write' },
        )
        expect(diskFullWin.category).toBe('local_io')
        expect(diskFullWin.code).toBe('LOCAL_IO_DISK_FULL')
        expect(resolveErrorGuidance(diskFullWin).key).toBe('local_io_disk_full')

        // True conflict: matches BOTH FOLDER_MISSING_RE (os error 2) AND PERMISSION_DENIED_RE (os error 5)
        const permWin = diagnoseError(
            new Error('Access is denied (os error 5) while opening os error 2'),
            { operation: 'output.write', stage: 'write' },
        )
        expect(permWin.category).toBe('local_io')
        expect(permWin.code).toBe('LOCAL_IO_PERMISSION_DENIED')
        expect(resolveErrorGuidance(permWin).key).toBe('local_io_permission')

        const missingWin = diagnoseError(
            new Error('The system cannot find the path specified. (os error 3)'),
            { operation: 'output.write', stage: 'write' },
        )
        expect(missingWin.category).toBe('local_io')
        expect(missingWin.code).toBe('LOCAL_IO_FOLDER_MISSING')
        expect(resolveErrorGuidance(missingWin).key).toBe('local_io_missing_folder')

        // Word-boundary negative test: os error 53 must NOT match os error 5
        const osError53 = diagnoseError(
            new Error('The network path was not found (os error 53)'),
            { operation: 'output.write', stage: 'write' },
        )
        expect(osError53.code).not.toBe('LOCAL_IO_PERMISSION_DENIED')

        // Explicit HTTP 403 containing "access is denied" must classify as auth, not local_io
        const http403 = diagnoseError(
            new NovelAIHttpError(403, 'Access is denied'),
            { operation: 'nai.generate', stage: 'request', httpStatus: 403 },
        )
        expect(http403.category).toBe('auth')

        const missingToken = diagnoseError(
            new Error('API token not configured'),
            { operation: 'nai.generate', stage: 'auth' },
        )
        expect(missingToken.category).toBe('auth')
        expect(resolveErrorGuidance(missingToken).key).toBe('auth')
    })

    it('sanitizes and preserves x-correlation-id end-to-end without false binary redaction', () => {
        const validUuid = '550e8400-e29b-41d4-a716-446655440000'
        expect(sanitizeCorrelationId(`  ${validUuid}  `)).toBe(validUuid)
        expect(sanitizeCorrelationId('')).toBeNull()
        expect(sanitizeCorrelationId('has space')).toBeNull()
        expect(sanitizeCorrelationId('line1\nline2')).toBeNull()
        expect(sanitizeCorrelationId('a'.repeat(121))).toBeNull()
        expect(sanitizeCorrelationId('a'.repeat(120))).toBe('a'.repeat(120))

        const err = new NovelAIHttpError(
            500,
            'Internal Server Error Bearer pst-secret-canary-token-9999999999',
            undefined,
            validUuid,
        )
        expect(err.correlationId).toBe(validUuid)

        const event = reportDiagnostic(err, {
            operation: 'nai.generate',
            stage: 'request',
            httpStatus: 500,
        })
        expect(event.category).toBe('novelai_api')
        expect(event.httpStatus).toBe(500)
        expect(event.correlationId).toBe(validUuid)
        expect(isNovelAiCorrelationEvent(event)).toBe(true)

        const summary = formatDiagnosticSummary(event)
        expect(summary).toContain(`correlationId=${validUuid}`)
        expect(summary).toContain('httpStatus=500')
        expect(summary).not.toContain('pst-secret-canary-token')

        const serialized = createDiagnosticsExportJson([event])
        expect(serialized).toContain(validUuid)
        expect(serialized).not.toContain('pst-secret-canary-token')

        const nativeLog = createNativeDiagnosticLogEvent(event)
        expect(nativeLog.correlationId).toBe(validUuid)
        expect(nativeLog.httpStatus).toBe(500)

        // Non-NovelAI events or non-HTTP nai.* events with an internal correlationId must NOT show x-correlation-id
        const localEvent = diagnoseError(new Error('R2 upload error'), {
            operation: 'r2.upload',
            stage: 'put',
            category: 'r2_upload',
            correlationId: 'req-local-123',
        })
        expect(isNovelAiCorrelationEvent(localEvent)).toBe(false)

        const naiNetworkEvent = diagnoseError(new TypeError('Failed to fetch'), {
            operation: 'nai.generate',
            stage: 'network',
            category: 'network',
            correlationId: 'internal-req-456',
        })
        expect(isNovelAiCorrelationEvent(naiNetworkEvent)).toBe(false)
    })

    it('forwards x-correlation-id from createRustNaiTransport response-headers onto synthetic Response', async () => {
        const gate = new NaiRequestGate({ minIntervalMs: 0, storage: null })
        const ticket = await gate.acquire({ kind: 'generate', model: 'nai-diffusion-5-full' })
        try {
            const transport = createRustNaiTransport({
                createChannel: (onmessage) => ({ onmessage }) as never,
                invoke: (async (_cmd, args) => {
                    const channel = (args as { onEvent?: { onmessage?: (ev: NaiNativeTransportEvent) => void } })?.onEvent
                    channel?.onmessage?.({
                        type: 'response-headers',
                        status: 500,
                        contentType: 'application/json',
                        retryAfter: null,
                        correlationId: 'corr-rust-bridge-500',
                    })
                    channel?.onmessage?.({
                        type: 'body-chunk',
                        bytesBase64: Buffer.from('{"error":"boom"}').toString('base64'),
                    })
                    channel?.onmessage?.({ type: 'end' })
                }) as never,
            })
            const res = await transport.request({
                endpoint: 'standard',
                token: 'synthetic-token',
                payload: '{}',
                timeoutMs: 5_000,
                ticket,
            })
            expect(res.status).toBe(500)
            expect(res.headers.get('x-correlation-id')).toBe('corr-rust-bridge-500')
        } finally {
            ticket.release({ status: 'ok' })
            gate.dispose()
        }
    })

    it('deduplicates repeated reportDiagnostic calls on the same Error instance and keeps getSafeErrorGuidance read-only', () => {
        const err = new NovelAIHttpError(402, 'Insufficient Anlas')
        const first = reportDiagnostic(err, { operation: 'nai.generate', stage: 'request', httpStatus: 402 })
        const second = reportDiagnostic(err, { operation: 'nai.generate', stage: 'catch', httpStatus: 402 })

        expect(second.eventId).toBe(first.eventId)
        expect(useDiagnosticsStore.getState().events).toHaveLength(1)

        const safe = getSafeErrorGuidance(new Error('Access is denied. (os error 5)'), {
            operation: 'backup.export',
            category: 'local_io',
        })
        expect(safe.guidance.key).toBe('local_io_permission')
        // Must NOT append a new diagnostic event to the store
        expect(useDiagnosticsStore.getState().events).toHaveLength(1)
    })

    it('maps every DiagnosticCategory and ProductionErrorKind to a valid catalog entry', () => {
        for (const key of Object.values(CATEGORY_DEFAULT_GUIDANCE_KEY)) {
            expect(ERROR_GUIDANCE_CATALOG[key]).toBeDefined()
        }
        for (const [kind, key] of Object.entries(PRODUCTION_ERROR_GUIDANCE_KEY)) {
            expect(ERROR_GUIDANCE_CATALOG[key]).toBeDefined()
            const resolved = resolveGuidanceForProductionError(kind as keyof typeof PRODUCTION_ERROR_GUIDANCE_KEY)
            expect(resolved.key).toBe(key)
        }
    })

    it('contains zero raw error.message / String(error) leaks across src/components and src/pages', async () => {
        const root = process.cwd()
        const files = [
            ...(await collectTsFiles(resolve(root, 'src/components'))),
            ...(await collectTsFiles(resolve(root, 'src/pages'))),
        ]
        const forbidden = /instanceof Error \? .+\.message|\b(?:error|err|e)\.message\b|String\((?:error|err|e)\)/
        const violations: string[] = []
        for (const file of files) {
            const content = await readFile(file, 'utf8')
            const lines = content.split(/\r?\n/)
            lines.forEach((line, idx) => {
                if (forbidden.test(line)) {
                    violations.push(`${file}:${idx + 1}: ${line.trim()}`)
                }
            })
        }
        expect(violations).toEqual([])
    })

    it('gates qa-fault-injector strictly behind compile-time DEV or VITE_NAI_BLUE_QA flag', async () => {
        const appShell = await readFile(resolve(process.cwd(), 'src/components/shell/AppShell.tsx'), 'utf8')
        expect(appShell).toContain("import.meta.env.DEV || import.meta.env.VITE_NAI_BLUE_QA === '1'")
        expect(appShell).toContain("import('@/services/diagnostics/qa-fault-injector')")
        expect(appShell).not.toMatch(/^import\s+.*qa-fault-injector/m)
    })

    it('handles suggest-tags abort ignore, 401 auth routing, and single warning until recovery', async () => {
        vi.useFakeTimers()
        try {
            const fetchMock = vi.fn<typeof fetch>()

            // 1. External AbortError must NOT emit diagnostic or mark degraded
            const abortCtrl = new AbortController()
            abortCtrl.abort()
            fetchMock.mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            await expect(fetchSuggestedTags({
                model: 'nai-diffusion-5-full',
                prompt: 'blue_eyes',
                token: 'tok',
                signal: abortCtrl.signal,
                fetchImpl: fetchMock,
            })).resolves.toEqual([])
            expect(isSuggestTagsDegraded()).toBe(false)
            expect(useDiagnosticsStore.getState().events).toHaveLength(0)

            // 2. Network failure emits SUGGEST_TAGS_UNAVAILABLE ONCE until recovery
            fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
            await expect(fetchSuggestedTags({
                model: 'nai-diffusion-5-full',
                prompt: 'blue_eyes',
                token: 'tok',
                fetchImpl: fetchMock,
            })).resolves.toEqual([])
            expect(isSuggestTagsDegraded()).toBe(true)
            expect(useDiagnosticsStore.getState().events).toHaveLength(1)
            expect(useDiagnosticsStore.getState().events[0].code).toBe('SUGGEST_TAGS_UNAVAILABLE')

            // 2b. Subsequent 401 while network-degraded MUST STILL emit auth diagnostic (separate flags!)
            vi.advanceTimersByTime(120_000)
            fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
            await expect(fetchSuggestedTags({
                model: 'nai-diffusion-5-full',
                prompt: 'blue_eyes',
                token: 'tok',
                fetchImpl: fetchMock,
            })).resolves.toEqual([])
            expect(useDiagnosticsStore.getState().events).toHaveLength(2)
            expect(useDiagnosticsStore.getState().events[0].category).toBe('auth')
            expect(useDiagnosticsStore.getState().events[0].code).toBe('AUTH_UNAUTHORIZED')

            // 3. Recovery after backoff expires clears degraded flag and both report flags
            vi.advanceTimersByTime(120_000)
            fetchMock.mockResolvedValueOnce(
                new Response(JSON.stringify({ tags: [{ tag: 'blue_eyes', confidence: 0.9, count: 1000 }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            const recovered = await fetchSuggestedTags({
                model: 'nai-diffusion-5-full',
                prompt: 'blue_eyes',
                token: 'tok',
                fetchImpl: fetchMock,
            })
            expect(recovered).toHaveLength(1)
            expect(isSuggestTagsDegraded()).toBe(false)

            // 4. 401 alone does NOT mark suggestTagsDegraded ("연결 불가"), and routes cleanly to auth
            fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
            await expect(fetchSuggestedTags({
                model: 'nai-diffusion-5-full',
                prompt: 'blue_eyes',
                token: 'tok',
                fetchImpl: fetchMock,
            })).resolves.toEqual([])
            expect(isSuggestTagsDegraded()).toBe(false)
            expect(useDiagnosticsStore.getState().events[0].category).toBe('auth')
        } finally {
            vi.useRealTimers()
        }
    })
})
