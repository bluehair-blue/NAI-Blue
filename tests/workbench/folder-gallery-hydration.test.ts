import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationFolderV2 } from '@/domain/generation-folders'
import { DEFAULT_AGENT_AUTHORING_CONSENT } from '@/application/agent/agent-authoring-consent'
import { DEFAULT_AGENT_EXECUTION_POLICY } from '@/application/agent/agent-execution-policy'
import type { ForegroundAgentCommandRuntime, ForegroundAgentSnapshot } from '@/composition-root/foreground-agent-command-runtime'

const telemetry = vi.hoisted(() => ({
    state: {
        runtimeStatus: 'ready',
        hydrated: true,
        pendingApprovals: [] as unknown[],
        activeRuns: {} as Record<string, unknown>,
        recentRuns: [] as unknown[],
        dismissRecentRun: () => undefined,
    },
}))

const production = vi.hoisted(() => ({
    snapshot: {
        running: false,
        stopping: false,
        nextSlotAtMs: null as number | null,
        runningJobLabel: null as string | null,
        plan: { jobs: [] as unknown[], recentShots: [] as unknown[] },
        stats: {
            total: 0, done: 0, left: 0, leftMs: 0, errors: 0, runnableLeft: 0, finished: 0,
            redoCount: 0, hasPartialProgress: false, scenes: 0, characters: 0, totalCostAnlas: 0,
        },
    },
}))

vi.mock('@/composition-root/runtime-agent-commands', () => ({ runtimeAgentCommands: {} }))
// Keys stay visible for existing assertions; the bracketed fallback shows the interpolated Korean text.
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({
        t: (key: string, fallback?: unknown, options?: Record<string, unknown>) => (typeof fallback === 'string'
            ? `${key}[${fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))}]`
            : key),
    }),
}))
// Server rendering reads a zustand store's initial state, so the live telemetry is served from a fixed snapshot.
vi.mock('@/stores/agent-telemetry-store', () => {
    const useAgentTelemetryStore = (selector: (state: typeof telemetry.state) => unknown) => selector(telemetry.state)
    useAgentTelemetryStore.getState = () => telemetry.state
    return { useAgentTelemetryStore, nextAgentTelemetrySeq: () => 1 }
})
vi.mock('@/composition-root/workbench-backend-provider', () => {
    const gate = { cooldownUntilMs: null, activeRequest: null, gateWaiterCount: 0 }
    const backend = { mode: 'real', gateStatus: { subscribe: () => () => undefined, getSnapshot: () => gate } }
    return { useWorkbenchBackend: () => backend }
})
vi.mock('@/hooks/useProductionRuntime', () => ({
    useProductionRuntime: () => ({ scheduler: {}, snapshot: production.snapshot }),
}))

import {
    collectFolderIdsUnderPath,
    countScenesUnderFolderPath,
    resolveGalleryModeAfterFolderRegistration,
    resolveGenerationFolderDiskPath,
} from '@/application/workbench/workbench-commands'
import { buildWorkbenchFolderTree, filterWorkbenchFolderRows } from '@/domain/workbench/folder-tree'
import { AgentCommandPanel } from '@/presentation/agent/AgentCommandPanel'
import { GalleryBlock, describeFolderWatchNotice, type GalleryBlockProps } from '@/components/images/GalleryBlock'
import { BottomQueueBar, handleAgentTrayKeyDown } from '@/components/shell/AppShell'
import type { FolderWatchStatus } from '@/domain/image-index/types'

const DEFAULT_ID = 'generation-folder-default'
const OUTPUT_ROOT = 'E:/Output'

function folder(patch: Partial<GenerationFolderV2> & Pick<GenerationFolderV2, 'id' | 'pathSegment'>): GenerationFolderV2 {
    return {
        displayName: patch.pathSegment,
        parentId: null,
        rootDirectory: null,
        useAbsolutePath: false,
        commonPrompt: '',
        autoUpload: false,
        r2ProfilePolicy: { mode: 'inherit' },
        r2BucketPolicy: { mode: 'inherit' },
        r2PrefixPolicy: { mode: 'inherit' },
        ...patch,
    }
}

const FOLDERS: readonly GenerationFolderV2[] = [
    folder({ id: DEFAULT_ID, pathSegment: '', rootDirectory: OUTPUT_ROOT, useAbsolutePath: true }),
    folder({ id: 'child-portraits', pathSegment: 'Portraits', parentId: DEFAULT_ID }),
    folder({ id: 'child-portraits-night', pathSegment: 'Night', parentId: 'child-portraits' }),
    folder({ id: 'external-mcp', pathSegment: 'mcp', rootDirectory: 'D:/Agent/mcp', useAbsolutePath: true }),
    // Shares the string prefix "E:/Output" but is a sibling directory, not a descendant.
    folder({ id: 'external-sibling', pathSegment: 'Output2', rootDirectory: 'E:/Output2', useAbsolutePath: true }),
]

function folderPaths(): Map<string, string> {
    return new Map(FOLDERS.map(f => [f.id, resolveGenerationFolderDiskPath(f.id, FOLDERS, OUTPUT_ROOT)]))
}

describe('folder registration lands in a visible gallery mode', () => {
    it('switches to image view for a folder without scenes, even when it has no images yet', () => {
        const scenesInEmptyExternal = countScenesUnderFolderPath({
            sceneFolderIds: [DEFAULT_ID, 'child-portraits'],
            folders: FOLDERS,
            defaultOutputRoot: OUTPUT_ROOT,
            targetPath: 'D:/Agent/mcp',
        })
        expect(scenesInEmptyExternal).toBe(0)
        expect(resolveGalleryModeAfterFolderRegistration('scenes', scenesInEmptyExternal)).toBe('images')
        expect(resolveGalleryModeAfterFolderRegistration('images', scenesInEmptyExternal)).toBe('images')
    })

    it('keeps the current mode when the folder already holds scenes', () => {
        const scenesInOutput = countScenesUnderFolderPath({
            // An unknown folder id resolves to the default root, matching the folder tree fallback.
            sceneFolderIds: [DEFAULT_ID, 'child-portraits-night', 'missing-folder', 'external-mcp'],
            folders: FOLDERS,
            defaultOutputRoot: OUTPUT_ROOT,
            targetPath: 'e:\\output',
        })
        expect(scenesInOutput).toBe(3)
        expect(resolveGalleryModeAfterFolderRegistration('scenes', scenesInOutput)).toBe('scenes')
        expect(resolveGalleryModeAfterFolderRegistration('images', scenesInOutput)).toBe('images')
    })
})

describe('default folder grid scope matches its tree count', () => {
    it('limits the default folder query to its own subtree so external roots never inflate the grid', () => {
        const paths = folderPaths()
        const scope = collectFolderIdsUnderPath(paths.get(DEFAULT_ID)!, paths)
        expect(scope.sort()).toEqual([DEFAULT_ID, 'child-portraits', 'child-portraits-night'].sort())

        const imagesPerFolder: Record<string, number> = {
            [DEFAULT_ID]: 4,
            'child-portraits': 3,
            'child-portraits-night': 2,
            'external-mcp': 7,
            'external-sibling': 5,
        }
        const indexedImages = Object.entries(imagesPerFolder)
            .flatMap(([folderId, count]) => Array.from({ length: count }, (_, i) => ({ id: `${folderId}-${i}`, folderId })))

        // Tree: the default row sums per-folder counts for folders under the row's own path.
        const roots = buildWorkbenchFolderTree({
            registeredPaths: [...paths.values()],
            scenePaths: [],
            rootMode: 'parent',
        })
        const rows = filterWorkbenchFolderRows({ roots, collapsedPaths: new Set(), query: '' })
        const defaultRow = rows.find(row => row.path.toLowerCase() === OUTPUT_ROOT.toLowerCase())
        expect(defaultRow).toBeDefined()
        const treeCount = collectFolderIdsUnderPath(defaultRow!.path, paths)
            .reduce((sum, id) => sum + (imagesPerFolder[id] ?? 0), 0)

        // Grid: a `folderIds` query returns exactly the images in that scope.
        const scopeSet = new Set(scope)
        const gridTotal = indexedImages.filter(image => scopeSet.has(image.folderId)).length

        expect(gridTotal).toBe(9)
        expect(treeCount).toBe(gridTotal)
        // The previous unscoped query (`folderId: null`) counted every root, including the external ones.
        expect(indexedImages.length).not.toBe(treeCount)
    })
})

describe('agent inbox recent requests follow the live queue state', () => {
    const baseSnapshot: ForegroundAgentSnapshot = {
        status: 'ready', workspaceId: 'workspace', clients: [], capabilities: [],
        authoringConsent: DEFAULT_AGENT_AUTHORING_CONSENT, generationConsent: DEFAULT_AGENT_AUTHORING_CONSENT,
        changingClient: false, changingExecution: false, policy: DEFAULT_AGENT_EXECUTION_POLICY,
        recent: [
            { requestId: 'request-live', state: 'completed', batchId: 'batch-live' },
            { requestId: 'request-unknown', state: 'completed', batchId: 'batch-unknown' },
        ],
        pendingApprovals: [],
    }
    const render = () => {
        const runtime = { subscribe: () => () => undefined, getSnapshot: () => baseSnapshot } as unknown as ForegroundAgentCommandRuntime
        return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AgentCommandPanel, { runtime })))
    }
    const rowFor = (html: string, batchId: string) => {
        const start = html.lastIndexOf('<li', html.indexOf(`data-batch-id="${batchId}"`))
        return html.slice(start, html.indexOf('</li>', start))
    }
    const run = (state: string, patch: Record<string, unknown> = {}) => ({
        batchId: 'batch-live', requestId: 'request-live', clientId: 'client-1', clientLabel: 'Local helper',
        workflow: 'main', sceneId: null, folderId: null, state, progress: null, previewUrl: null,
        latestArtifactId: null, latestImageId: null, totalJobs: 4, completedJobs: 1, failedJobs: 0,
        errorMessage: null, seq: 1, updatedAtMs: 1, ...patch,
    })

    it('shows a still-running batch as running with its job count instead of a premature completion', () => {
        telemetry.state.activeRuns = { 'batch-live': run('running') }
        telemetry.state.recentRuns = []
        const html = render()
        const live = rowFor(html, 'batch-live')
        expect(live).toContain('agentInbox.state_running')
        expect(live).toContain('data-live-state="running"')
        expect(live).toContain('agentInbox.trayJobs')
        expect(live).not.toContain('agentInbox.state_completed')
        // A batch the telemetry store does not know keeps the request's own state.
        const unknown = rowFor(html, 'batch-unknown')
        expect(unknown).toContain('agentInbox.state_completed')
        expect(unknown).not.toContain('data-live-state')
    })

    it('reports queued and failed batches from recent telemetry, and completion once persisted', () => {
        telemetry.state.activeRuns = { 'batch-live': run('queued') }
        expect(rowFor(render(), 'batch-live')).toContain('agentInbox.state_queued')

        telemetry.state.activeRuns = {}
        telemetry.state.recentRuns = [run('failed', { failedJobs: 4, completedJobs: 0 })]
        expect(rowFor(render(), 'batch-live')).toContain('agentInbox.state_failed')

        telemetry.state.recentRuns = [run('persisted', { completedJobs: 4 })]
        const persisted = rowFor(render(), 'batch-live')
        expect(persisted).toContain('agentInbox.state_completed')
        expect(persisted).not.toContain('agentInbox.trayJobs')
    })
})

describe('folders the OS cannot watch say so in the image grid', () => {
    const noop = () => undefined
    const renderGallery = (patch: Partial<GalleryBlockProps>) => renderToStaticMarkup(createElement(GalleryBlock, {
        folderName: 'NAS', folderBreadcrumb: '', scenes: [], activeSceneId: null, viewMode: 'grid', galleryMode: 'images',
        galleryCols: 4, sheetOpen: false, onViewModeChange: noop, onGalleryModeChange: noop, onGalleryColsChange: noop,
        onSelectScene: noop, onOpenHistory: noop, onNewScene: noop, onRenameScene: noop, onStepFolder: noop, onCloseSheet: noop,
        onRescanFolder: async () => undefined,
        ...patch,
    }))
    const unsupported: FolderWatchStatus = { folderId: 'nas', status: 'unsupported', reason: 'network-unc' }

    it('shows an unsupported network folder with its reason and a manual refresh button', () => {
        const html = renderGallery({ activeFolderWatchStatus: unsupported })
        expect(html).toContain('data-testid="gallery-watch-notice"')
        expect(html).toContain('data-watch-status="unsupported"')
        expect(html).toContain('자동 감시 미지원')
        expect(html).toContain('네트워크(SMB)')
        expect(html).toMatch(/<button[^>]*class="nb-act nb-watch-notice-act"[^>]*>.*새로고침/)
        expect(html).toMatch(/<svg[^>]*nb-watch-notice-icon/)
    })

    it('explains a failed watch separately and stays silent for watched folders and scene view', () => {
        expect(describeFolderWatchNotice({ folderId: 'local', status: 'error', reason: 'ReadDirectoryChangesW failed' })?.title).toBe('자동 감시 중단')
        expect(describeFolderWatchNotice({ folderId: 'usb', status: 'unsupported', reason: null })?.description).not.toContain('SMB')
        expect(renderGallery({ activeFolderWatchStatus: { folderId: 'local', status: 'watching', reason: null } })).not.toContain('gallery-watch-notice')
        expect(renderGallery({ activeFolderWatchStatus: null })).not.toContain('gallery-watch-notice')
        expect(renderGallery({ activeFolderWatchStatus: unsupported, galleryMode: 'scenes' })).not.toContain('gallery-watch-notice')
    })
})

describe('queue tray agent states', () => {
    const forced = globalThis as { __NAI_BLUE_FORCE_AGENT_TELEMETRY__?: boolean }
    const idleStats = { ...production.snapshot.stats }
    const agentRun = (patch: Record<string, unknown> = {}) => ({
        batchId: 'batch-tray', requestId: 'request-tray', clientId: 'client-1', clientLabel: 'Claude Code',
        workflow: 'main', sceneId: null, folderId: null, state: 'running', progress: null, previewUrl: null,
        latestArtifactId: null, latestImageId: null, totalJobs: 28, completedJobs: 14, failedJobs: 0,
        errorMessage: null, seq: 3, updatedAtMs: 3, ...patch,
    })
    const approval = { requestId: 'approval-1', command: 'generation.enqueue', clientId: 'client-1', clientLabel: 'Claude Code',
        imageCount: 24, estimatedAnlas: 480, expiresAt: '2026-12-21T12:00:00.000Z' }
    const renderTray = (entry = '/') => renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: [entry] }, createElement(BottomQueueBar)),
    )

    beforeEach(() => {
        forced.__NAI_BLUE_FORCE_AGENT_TELEMETRY__ = true
        production.snapshot.running = false
        production.snapshot.stats = { ...idleStats }
        telemetry.state.activeRuns = {}
        telemetry.state.recentRuns = []
        telemetry.state.pendingApprovals = []
    })
    afterEach(() => { delete forced.__NAI_BLUE_FORCE_AGENT_TELEMETRY__ })

    it('shows the live agent run with its image count and step while production is idle', () => {
        telemetry.state.activeRuns = { 'batch-tray': agentRun({ progress: { stage: 'sampling', current: 18, total: 28 } }) }
        const html = renderTray()
        expect(html).toContain('data-testid="queue-bar-agent-strip"')
        expect(html).toContain('14/28장')
        expect(html).toContain('단계 18/28')
        expect(html).toContain('Claude Code')
        expect(html).toContain('aria-expanded="false"')
        expect(html).not.toContain('tray-agent-approval-badge')
    })

    it('links pending approvals from the strip without a duplicate side badge', () => {
        telemetry.state.pendingApprovals = [approval]
        const html = renderTray()
        expect(html).toContain('data-testid="queue-bar-agent-approvals"')
        expect(html).toContain('AI 승인 대기 1건')
        expect(html).toContain('href="/data?section=agents"')
        expect(html).not.toContain('tray-agent-approval-badge')
    })

    it('keeps an approval badge beside production controls while production is running', () => {
        production.snapshot.running = true
        production.snapshot.stats = { ...idleStats, total: 10, done: 3, left: 7, runnableLeft: 7 }
        telemetry.state.activeRuns = { 'batch-tray': agentRun() }
        telemetry.state.pendingApprovals = [approval, { ...approval, requestId: 'approval-2' }]
        const html = renderTray()
        expect(html).not.toContain('queue-bar-agent-strip')
        const actions = html.slice(html.indexOf('class="nb-tray-acts"'))
        expect(actions).toContain('data-testid="tray-agent-approval-badge"')
        expect(actions).toContain('AI 승인 대기 2건')
        expect(actions).toMatch(/href="\/data\?section=agents"/)
        expect(actions).toMatch(/<svg[^>]*nb-agent-tray-icon/)
    })

    it('hides every agent element on runtimes without the native inbox', () => {
        delete forced.__NAI_BLUE_FORCE_AGENT_TELEMETRY__
        production.snapshot.running = true
        production.snapshot.stats = { ...idleStats, total: 10, runnableLeft: 10 }
        telemetry.state.pendingApprovals = [approval]
        const html = renderTray()
        expect(html).not.toContain('tray-agent-approval-badge')
        expect(html).not.toContain('queue-bar-agent')
    })

    it('opens the run list for the popover demo and closes it on Escape with focus returned', () => {
        telemetry.state.activeRuns = { 'batch-tray': agentRun() }
        const opened = renderTray('/?agentTelemetryDemo=popover')
        expect(opened).toMatch(/data-testid="queue-bar-agent-strip"[^>]*aria-expanded="true"[^>]*aria-controls="[^"]+"/)

        const close = vi.fn()
        const escape = (patch: Record<string, unknown> = {}) => ({
            key: 'Escape', isComposing: false, repeat: false, target: null as unknown as EventTarget,
            preventDefault: vi.fn(), stopPropagation: vi.fn(), ...patch,
        })
        const popover = { contains: (node: unknown) => node === insideInput }
        const insideInput = { tagName: 'INPUT' }
        expect(handleAgentTrayKeyDown(escape(), { popover, close })).toBe(true)
        expect(close).toHaveBeenLastCalledWith(true)
        expect(handleAgentTrayKeyDown(escape({ target: insideInput }), { popover, close })).toBe(true)
        close.mockClear()
        // IME composition, key repeat, other keys and text fields outside the popover keep the key.
        expect(handleAgentTrayKeyDown(escape({ isComposing: true }), { popover, close })).toBe(false)
        expect(handleAgentTrayKeyDown(escape({ repeat: true }), { popover, close })).toBe(false)
        expect(handleAgentTrayKeyDown(escape({ key: 'Enter' }), { popover, close })).toBe(false)
        expect(handleAgentTrayKeyDown(escape({ target: { tagName: 'TEXTAREA' } }), { popover, close })).toBe(false)
        expect(close).not.toHaveBeenCalled()
    })
})
