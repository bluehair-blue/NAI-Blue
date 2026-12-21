import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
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

vi.mock('@/composition-root/runtime-agent-commands', () => ({ runtimeAgentCommands: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
// Server rendering reads a zustand store's initial state, so the live telemetry is served from a fixed snapshot.
vi.mock('@/stores/agent-telemetry-store', () => {
    const useAgentTelemetryStore = (selector: (state: typeof telemetry.state) => unknown) => selector(telemetry.state)
    useAgentTelemetryStore.getState = () => telemetry.state
    return { useAgentTelemetryStore }
})

import {
    collectFolderIdsUnderPath,
    countScenesUnderFolderPath,
    resolveGalleryModeAfterFolderRegistration,
    resolveGenerationFolderDiskPath,
} from '@/application/workbench/workbench-commands'
import { buildWorkbenchFolderTree, filterWorkbenchFolderRows } from '@/domain/workbench/folder-tree'
import { AgentCommandPanel } from '@/presentation/agent/AgentCommandPanel'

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
