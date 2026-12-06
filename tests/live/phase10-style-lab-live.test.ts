/**
 * Opt-in live verification for Phase 10 Style Lab (0 Anlas Opus-free).
 *
 * Strictly skipped unless `NAI_PHASE10_LIVE=1` is explicitly set.
 * Runs the real production pipeline end-to-end with fake-indexeddb:
 *   styleLabWorkbenchRuntime -> enqueueStyleLabPreviewJobs -> DurableQueueCoordinator
 *   -> executeStyleLabQueueJob -> executeNovelAIImageTransport -> NaiRequestGate -> NovelAI API
 *
 * Verifies every Phase 10 completion criterion in 2 Opus-free calls (0 Anlas):
 *   1. Creates 3 combinations (512x512, V4.5 Full, 23 steps = 0 Anlas on Opus).
 *   2. Starts sequential sampling, calls `stopSampling()` while Sample #2 is in-flight:
 *      - Sample #1 succeeds and saves real PNG.
 *      - Sample #2 finishes in-flight and saves real PNG (Decision 10).
 *      - Sample #3 is NEVER sent (total live generate calls === 2).
 *   3. Both samples share one batch seed & previewContextId; Anlas delta === 0;
 *      0 overlapping NaiRequestGate calls; 0 non-NovelAI hosts; gateStatus shows active request.
 *   4. Performs 1 Duel vote + Undo (Ctrl+Z) and verifies exact Elo/record rollback.
 *   5. Saves winner combination as a Prompt Preset in folder `그림체` with exact weighted tags.
 */

import 'fake-indexeddb/auto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const LIVE_ENABLED = process.env.NAI_PHASE10_LIVE === '1'
const EVIDENCE_DIR = process.env.NAI_PHASE10_EVIDENCE_DIR
    || 'C:/Users/User/.gemini/antigravity-cli/brain/8aa80794-d492-4909-80d4-824355d9e48a/scratch/phase10-live-qa'

const savedFiles: string[] = []

// Node Vitest has no HTMLCanvasElement; pass PNG data URL straight through as thumbnail.
vi.mock('@/lib/image-utils', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@/lib/image-utils')>()
    return {
        ...orig,
        createThumbnail: async (dataUrl: string) => dataUrl,
    }
})

// Use built-in MemoryStyleLabVault in Node (TauriStyleLabVault requires Tauri AppData fs).
vi.mock('@/services/style-lab/style-lab-vault', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@/services/style-lab/style-lab-vault')>()
    const vault = new orig.MemoryStyleLabVault()
    return {
        ...orig,
        getStyleLabVault: () => vault,
    }
})

// Inherit all real OutputWriter recovery methods, overriding only `write` to save PNGs into EVIDENCE_DIR.
vi.mock('@/services/output/output-writer', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@/services/output/output-writer')>()
    return {
        ...orig,
        getRuntimeOutputWriter: () => {
            const realWriter = orig.getRuntimeOutputWriter()
            return Object.assign(Object.create(realWriter), {
                inspectPendingQueueTransactions: async () => [],
                recoverPending: async () => [],
                write: async (req: {
                    destination: { fileName: string; extension: string }
                    imageBytes: Uint8Array
                    imageDataUrl: string
                    commitWorkflow: (res: { path: string; thumbnailDataUrl: string; bytesWritten: number }) => Promise<void>
                }) => {
                    mkdirSync(EVIDENCE_DIR, { recursive: true })
                    const filePath = join(EVIDENCE_DIR, `${req.destination.fileName}-${savedFiles.length + 1}.${req.destination.extension}`)
                    writeFileSync(filePath, req.imageBytes)
                    savedFiles.push(filePath)
                    const outputResult = {
                        path: filePath,
                        thumbnailDataUrl: req.imageDataUrl,
                        bytesWritten: req.imageBytes.byteLength,
                    }
                    await req.commitWorkflow(outputResult)
                    return outputResult
                },
            })
        },
    }
})

function readToken(): string {
    const fromProcess = process.env.NAI_TOKEN?.trim()
    if (fromProcess) return fromProcess
    if (!existsSync('.env')) return ''
    const match = readFileSync('.env', 'utf8').match(/^\s*NAI_TOKEN\s*=\s*(.+?)\s*$/m)
    return match?.[1]?.replace(/^["']|["']$/g, '').trim() ?? ''
}

function readPngDimensions(buf: Buffer): { width: number; height: number } {
    if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
        throw new Error('Invalid PNG header')
    }
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
    }
}

async function fetchSubscriptionBalance(token: string, rawFetch: typeof fetch): Promise<{
    readonly tier: number
    readonly total: number
}> {
    const res = await rawFetch('https://image.novelai.net/user/subscription', {
        headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) throw new Error(`subscription lookup failed: HTTP ${res.status}`)
    const data = await res.json() as {
        tier?: number
        trainingStepsLeft?: { fixedTrainingStepsLeft?: number; purchasedTrainingSteps?: number }
    }
    const fixed = data.trainingStepsLeft?.fixedTrainingStepsLeft ?? 0
    const purchased = data.trainingStepsLeft?.purchasedTrainingSteps ?? 0
    return { tier: data.tier ?? 0, total: fixed + purchased }
}

describe.skipIf(!LIVE_ENABLED)('Phase 10 Style Lab Live Verification (0 Anlas Opus-free)', () => {
    const token = readToken()
    const seenHosts = new Set<string>()
    const generateCalls: Array<{ startedAt: number; endedAt: number }> = []
    let activeGenerateCount = 0
    let maxConcurrentGenerate = 0
    let observedActiveGateKind: string | null = null
    let originalFetch: typeof globalThis.fetch

    beforeAll(() => {
        if (!token) {
            throw new Error('NAI_TOKEN not found in environment or .env')
        }
        mkdirSync(EVIDENCE_DIR, { recursive: true })
        originalFetch = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string'
                ? input
                : input instanceof URL
                    ? input.toString()
                    : input.url
            const parsed = new URL(urlStr)
            seenHosts.add(parsed.hostname)
            const isGenerate = parsed.pathname.includes('/ai/generate-image')
            const startedAt = Date.now()
            if (isGenerate) {
                activeGenerateCount += 1
                maxConcurrentGenerate = Math.max(maxConcurrentGenerate, activeGenerateCount)
            }
            try {
                return await originalFetch(input, init)
            } finally {
                if (isGenerate) {
                    activeGenerateCount -= 1
                    generateCalls.push({ startedAt, endedAt: Date.now() })
                }
            }
        }) as typeof globalThis.fetch
    })

    afterAll(() => {
        if (originalFetch) globalThis.fetch = originalFetch
    })

    it('runs 2 Opus-free samples with Decision 10 mid-run stop, 1 duel + undo, and saves preset to 그림체', async () => {
        const { getNaiRequestGate } = await import('@/services/nai/request-gate')
        const { configureRuntimeQueueDependencies, resetRuntimeDurableQueueCoordinatorForTests } = await import('@/services/queue/runtime')
        const { createZustandStyleLabQueuePresentation } = await import('@/presentation/queue/zustand-style-lab-queue-presentation')
        const { styleLabWorkbenchRuntime } = await import('@/services/style-lab/style-lab-workbench-runtime')
        const { saveStyleCombinationAsPreset, STYLE_PRESET_FOLDER_NAME } = await import('@/services/style-lab/save-style-preset')
        const { getMockWorkbenchSnapshot, resetMockWorkbenchForTest } = await import('@/services/workbench/mock-workbench-store')
        const { formatWeightedPromptTags } = await import('@/lib/style-lab')
        const { hasComboSample } = await import('@/domain/style-lab/workbench-workflow')
        const { useAuthStore } = await import('@/stores/auth-store')
        const { useStyleLabStore } = await import('@/stores/style-lab-store')
        const { useWorkbenchDataStore } = await import('@/stores/workbench-data-store')

        // 1. Check live Opus tier & starting Anlas balance
        const infoBefore = await fetchSubscriptionBalance(token, originalFetch)
        expect(infoBefore.tier).toBeGreaterThanOrEqual(3) // Opus required for 0-Anlas run
        const anlasBefore = infoBefore.total

        // 2. Wire real DurableQueueCoordinator with real Style Lab presentation
        resetRuntimeDurableQueueCoordinatorForTests()
        configureRuntimeQueueDependencies({
            tokenProvider: {
                getActiveTokenSlots: () => [{ slotId: 'slot-1', token, slot: 1 }],
            },
            mainQueue: {
                presentation: {
                    setQueueActive: () => {},
                    commitResult: () => {},
                    rollbackResult: () => {},
                    reportError: () => {},
                    reportPreview: () => {},
                },
                providerResultSpool: {
                    put: async () => ({ spoolId: 'noop', sha256: '0' }),
                    get: async () => null,
                    delete: async () => {},
                    listIds: async () => [],
                    reconcile: async () => ({ receipts: [], corruptSpoolIds: [], unresolvedCorruptSpoolIds: [] }),
                },
            },
            sceneQueue: {
                presentation: {
                    beginJob: () => {},
                    commitResult: () => {},
                    rollbackResult: () => {},
                    clearJob: () => {},
                },
            },
            styleLabQueue: {
                presentation: createZustandStyleLabQueuePresentation(),
            },
        })

        // 3. Configure Opus-free 512x512 V4.5 Full 23-step settings in workbench-data-store
        useAuthStore.setState({
            token,
            isVerified: true,
            slot1Enabled: true,
            tier: 'opus',
            token2: '',
            isVerified2: false,
            slot2Enabled: false,
            tier2: 'unknown',
        })
        useWorkbenchDataStore.setState(prev => ({
            state: {
                ...prev.state,
                shared: {
                    ...prev.state.shared,
                    settings: {
                        ...prev.state.shared.settings,
                        model: 'nai-diffusion-4-5-full',
                        steps: 23,
                        guidance: 5,
                        sampler: 'k_euler_ancestral',
                        noise: 'karras',
                        quality: 'standard',
                        ucPreset: 'heavy',
                        variety: false,
                        rescale: 0,
                    },
                    size: { width: 512, height: 512 },
                },
            },
        }))

        // 4. Create 3 Style Lab combinations & subscribe to NaiRequestGate to stop mid-flight during #2
        useStyleLabStore.getState().resetLabData()
        styleLabWorkbenchRuntime.resetForTests()
        resetMockWorkbenchForTest()
        savedFiles.length = 0
        useStyleLabStore.getState().updateSettings({
            promptTemplate: '{조합}, 1girl, upper body, looking at viewer, simple background',
            previewDelayMs: 500,
        })

        useStyleLabStore.getState().addCombinationFromTags([
            { tag: 'wlop', artist: 'wlop', kind: 'artist', weight: 1.0 },
        ])
        useStyleLabStore.getState().addCombinationFromTags([
            { tag: 'ciloranko', artist: 'ciloranko', kind: 'artist', weight: 1.0 },
        ])
        useStyleLabStore.getState().addCombinationFromTags([
            { tag: 'ask (askzy)', artist: 'ask (askzy)', kind: 'artist', weight: 1.0 },
        ])

        const gate = getNaiRequestGate()
        let activeStarts = 0
        let stopTriggered = false
        let lastActiveTicketId: string | null = null
        const unsubGate = gate.subscribe(() => {
            const snap = gate.getSnapshot()
            if (snap.activeRequest && snap.activeRequest.ticketId !== lastActiveTicketId) {
                lastActiveTicketId = snap.activeRequest.ticketId
                observedActiveGateKind = snap.activeRequest.kind
                if (snap.activeRequest.kind === 'generate') {
                    activeStarts += 1
                    if (activeStarts === 2 && !stopTriggered) {
                        stopTriggered = true
                        // Decision 10: trigger stop while Sample #2 is actively in-flight
                        void styleLabWorkbenchRuntime.stopSampling()
                    }
                }
            }
        })

        try {
            const est = styleLabWorkbenchRuntime.estimateSampleRun(false)
            expect(est.perImageAnlas).toBe(0)
            expect(est.totalAnlas).toBe(0)
            expect(est.unsampledIds).toHaveLength(3)

            await styleLabWorkbenchRuntime.requestToggleSampling(false)
        } finally {
            unsubGate()
            resetRuntimeDurableQueueCoordinatorForTests()
        }

        // 5. Verify Decision 10 + 2 real PNGs + 0 Anlas + 0 overlap + NovelAI-only hosts
        const debugCombos = useStyleLabStore.getState().combinations
        if (!stopTriggered) {
            throw new Error(`Sampling did not reach sample #2. previewErrors=${JSON.stringify(debugCombos.map(c => ({ id: c.id, err: c.previewError, hasSample: hasComboSample(c) })))} generateCalls=${generateCalls.length}`)
        }
        expect(stopTriggered).toBe(true)
        expect(generateCalls).toHaveLength(2)
        expect(maxConcurrentGenerate).toBe(1)
        expect(observedActiveGateKind).toBe('generate')
        expect([...seenHosts].every(h => h.endsWith('novelai.net'))).toBe(true)

        const combos = useStyleLabStore.getState().combinations
        const sampledCombos = combos.filter(c => hasComboSample(c))
        const unsampledCombos = combos.filter(c => !hasComboSample(c))
        expect(sampledCombos).toHaveLength(2)
        expect(unsampledCombos).toHaveLength(1)
        expect(sampledCombos[0].previewSeed).toBe(sampledCombos[1].previewSeed)
        expect(sampledCombos[0].previewContextId).toBe(sampledCombos[1].previewContextId)

        expect(savedFiles).toHaveLength(2)
        for (const file of savedFiles) {
            const dims = readPngDimensions(readFileSync(file))
            expect(dims).toEqual({ width: 512, height: 512 })
        }

        const infoAfter = await fetchSubscriptionBalance(token, originalFetch)
        expect(infoAfter.total).toBe(anlasBefore)

        // 6. Duel vote + Undo rollback on the 2 real sampled combinations
        const snapBeforeDuel = styleLabWorkbenchRuntime.getSnapshot()
        expect(snapBeforeDuel.duelPair).not.toBeNull()
        const [duelLeftId] = snapBeforeDuel.duelPair!
        const leftBefore = useStyleLabStore.getState().combinations.find(c => c.id === duelLeftId)!
        const leftEloBefore = leftBefore.elo

        expect(styleLabWorkbenchRuntime.voteDuel(1, false)).toBe(true)
        const leftAfterVote = useStyleLabStore.getState().combinations.find(c => c.id === duelLeftId)!
        expect(leftAfterVote.wins).toBe(1)
        expect(leftAfterVote.elo).toBeGreaterThan(leftEloBefore)

        expect(styleLabWorkbenchRuntime.undoLastDuel()).toBe(true)
        const leftAfterUndo = useStyleLabStore.getState().combinations.find(c => c.id === duelLeftId)!
        expect(leftAfterUndo.wins).toBe(0)
        expect(leftAfterUndo.elo).toBe(leftEloBefore)

        // 7. Save preset to folder `그림체` with exact weighted tags
        const preset = await saveStyleCombinationAsPreset({
            combo: leftAfterUndo,
            displayNumber: 1,
            isMockMode: true,
        })
        expect(preset.folder).toBe(STYLE_PRESET_FOLDER_NAME)
        expect(preset.prompt).toBe(formatWeightedPromptTags(leftAfterUndo.tags))
        expect(getMockWorkbenchSnapshot()?.presets.some(p => p.id === preset.id && p.folder === '그림체')).toBe(true)

        writeFileSync(
            join(EVIDENCE_DIR, 'phase10-live-report.json'),
            JSON.stringify({
                anlasBefore,
                anlasAfter: infoAfter.total,
                anlasSpent: anlasBefore - infoAfter.total,
                generateCallsCount: generateCalls.length,
                maxConcurrentGenerate,
                seenHosts: [...seenHosts],
                observedActiveGateKind,
                stopTriggered,
                sampledCount: sampledCombos.length,
                unsampledCount: unsampledCombos.length,
                sharedSeed: sampledCombos[0].previewSeed,
                sharedContextId: sampledCombos[0].previewContextId,
                savedFiles,
                presetSaved: { id: preset.id, folder: preset.folder, name: preset.name, prompt: preset.prompt },
            }, null, 2),
        )
    }, 180_000)
})
