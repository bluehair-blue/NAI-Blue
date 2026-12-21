import { create } from 'zustand'

export type AgentTrackedRunState = 'queued' | 'running' | 'persisted' | 'failed' | 'blocked' | 'cancelled'

export interface AgentRunProgress {
    readonly stage: string
    readonly current: number
    readonly total: number
}

export interface AgentPendingApprovalSummary {
    readonly requestId: string
    readonly command: string
    readonly clientId: string
    readonly clientLabel: string
    readonly imageCount?: number
    readonly estimatedAnlas?: number
    readonly expiresAt: string
}

export interface AgentTrackedRun {
    readonly batchId: string
    readonly requestId: string | null
    readonly clientId: string | null
    readonly clientLabel: string | null
    readonly workflow: 'main' | 'scene' | 'style-lab'
    readonly sceneId: string | null
    readonly folderId: string | null
    readonly state: AgentTrackedRunState
    readonly progress: AgentRunProgress | null
    readonly previewUrl: string | null
    readonly latestArtifactId: string | null
    readonly latestImageId: string | null
    readonly totalJobs: number
    readonly completedJobs: number
    readonly failedJobs: number
    readonly errorMessage: string | null
    readonly seq: number
    readonly updatedAtMs: number
}

export interface AgentQueueLifecycleEvent {
    readonly seq: number
    readonly updatedAtMs: number
    readonly batchId: string
    readonly jobId: string
    readonly workflow: 'main' | 'scene' | 'style-lab'
    readonly sceneId: string | null
    readonly folderId?: string | null
    readonly state: AgentTrackedRunState
    readonly progress?: AgentRunProgress | null
    readonly previewUrl?: string | null
    readonly artifactId?: string | null
    readonly imageId?: string | null
    readonly totalJobs?: number
    readonly completedJobs?: number
    readonly failedJobs?: number
    readonly errorMessage?: string | null
}

export interface AgentTelemetryState {
    readonly runtimeStatus: 'unsupported' | 'starting' | 'ready' | 'busy' | 'app-unavailable' | 'stopping' | 'stopped'
    readonly hydrated: boolean
    readonly hydratedAtSeq: number
    readonly latestSeq: number
    readonly pendingApprovals: readonly AgentPendingApprovalSummary[]
    readonly activeRuns: Readonly<Record<string, AgentTrackedRun>>
    readonly recentRuns: readonly AgentTrackedRun[]
    readonly hydrateSnapshot: (snapshot: {
        readonly snapshotSeq: number
        readonly runs: readonly AgentTrackedRun[]
        readonly pendingApprovals?: readonly AgentPendingApprovalSummary[]
        readonly runtimeStatus?: AgentTelemetryState['runtimeStatus']
    }) => void
    readonly applyQueueEvent: (event: AgentQueueLifecycleEvent) => void
    readonly registerAgentBatch: (info: {
        readonly batchId: string
        readonly requestId: string
        readonly clientId: string | null
        readonly clientLabel: string | null
        readonly workflow?: 'main' | 'scene' | 'style-lab'
        readonly sceneId?: string | null
        readonly folderId?: string | null
        readonly totalJobs?: number
        readonly updatedAtMs: number
        /** When false (startup recovery replay), only enriches an already hydrated run. */
        readonly createIfMissing?: boolean
    }) => void
    readonly syncAgentRuntime: (patch: {
        readonly runtimeStatus: AgentTelemetryState['runtimeStatus']
        readonly pendingApprovals: readonly AgentPendingApprovalSummary[]
        readonly seq?: number
    }) => void
    readonly dismissRecentRun: (batchId: string) => void
    readonly resetForTests: () => void
}

const MAX_RECENT_RUNS = 12
const ACTIVE_STATES: ReadonlySet<AgentTrackedRunState> = new Set(['queued', 'running'])

let seqCounter = 0
// Runtime/approval pushes carry their own seq so an older hydration snapshot cannot roll them back.
let runtimeDeliveredSeq = 0

/** Callers take a seq before their async read so any push that lands meanwhile outranks the read. */
export function nextAgentTelemetrySeq(): number {
    seqCounter = Math.max(seqCounter, useAgentTelemetryStore.getState().latestSeq) + 1
    return seqCounter
}

type RunPlacement = Pick<AgentTelemetryState, 'activeRuns' | 'recentRuns'>

function findRun(placement: RunPlacement, batchId: string): AgentTrackedRun | undefined {
    return placement.activeRuns[batchId] ?? placement.recentRuns.find(run => run.batchId === batchId)
}

function backfillIdentity(primary: AgentTrackedRun, secondary: AgentTrackedRun | undefined): AgentTrackedRun {
    if (secondary === undefined) return primary
    return {
        ...primary,
        requestId: primary.requestId ?? secondary.requestId,
        clientId: primary.clientId ?? secondary.clientId,
        clientLabel: primary.clientLabel ?? secondary.clientLabel,
        folderId: primary.folderId ?? secondary.folderId,
    }
}

function newestFirst(left: AgentTrackedRun, right: AgentTrackedRun): number {
    return right.updatedAtMs - left.updatedAtMs || right.seq - left.seq
}

function placeRun(placement: RunPlacement, run: AgentTrackedRun): RunPlacement {
    const activeRuns = { ...placement.activeRuns }
    delete activeRuns[run.batchId]
    const recentRuns = placement.recentRuns.filter(candidate => candidate.batchId !== run.batchId)
    if (ACTIVE_STATES.has(run.state)) {
        activeRuns[run.batchId] = run
        return { activeRuns, recentRuns }
    }
    return { activeRuns, recentRuns: [run, ...recentRuns].sort(newestFirst).slice(0, MAX_RECENT_RUNS) }
}

function initialData() {
    return {
        runtimeStatus: 'unsupported' as const,
        hydrated: false,
        hydratedAtSeq: 0,
        latestSeq: 0,
        pendingApprovals: [] as readonly AgentPendingApprovalSummary[],
        activeRuns: {} as Readonly<Record<string, AgentTrackedRun>>,
        recentRuns: [] as readonly AgentTrackedRun[],
    }
}

/**
 * Memory-only projection of agent-visible Queue runs. A one-shot hydration snapshot and
 * live pushes merge by seq, so whichever observation is newer wins regardless of arrival order.
 */
export const useAgentTelemetryStore = create<AgentTelemetryState>((set) => ({
    ...initialData(),

    hydrateSnapshot: snapshot => set(state => {
        let placement: RunPlacement = { activeRuns: state.activeRuns, recentRuns: state.recentRuns }
        let latestSeq = Math.max(state.latestSeq, snapshot.snapshotSeq)
        for (const run of snapshot.runs) {
            const existing = findRun(placement, run.batchId)
            const existingIsNewer = existing !== undefined && (existing.seq > run.seq
                || (existing.seq === run.seq && existing.updatedAtMs >= run.updatedAtMs))
            const merged = existingIsNewer ? backfillIdentity(existing, run) : backfillIdentity(run, existing)
            placement = placeRun(placement, merged)
            latestSeq = Math.max(latestSeq, run.seq)
        }
        const runtimeCurrent = runtimeDeliveredSeq <= snapshot.snapshotSeq
        return {
            ...placement,
            hydrated: true,
            hydratedAtSeq: Math.max(state.hydratedAtSeq, snapshot.snapshotSeq),
            latestSeq,
            ...(runtimeCurrent && snapshot.pendingApprovals !== undefined
                ? { pendingApprovals: [...snapshot.pendingApprovals] } : {}),
            ...(runtimeCurrent && snapshot.runtimeStatus !== undefined ? { runtimeStatus: snapshot.runtimeStatus } : {}),
        }
    }),

    applyQueueEvent: event => set(state => {
        const existing = findRun(state, event.batchId)
        if (existing !== undefined && existing.seq > event.seq) return state
        const terminal = !ACTIVE_STATES.has(event.state)
        const base: AgentTrackedRun = existing ?? {
            batchId: event.batchId, requestId: null, clientId: null, clientLabel: null,
            workflow: event.workflow, sceneId: event.sceneId, folderId: null, state: event.state,
            progress: null, previewUrl: null, latestArtifactId: null, latestImageId: null,
            totalJobs: 0, completedJobs: 0, failedJobs: 0, errorMessage: null,
            seq: event.seq, updatedAtMs: event.updatedAtMs,
        }
        const run: AgentTrackedRun = {
            ...base,
            workflow: event.workflow,
            sceneId: event.sceneId ?? base.sceneId,
            folderId: event.folderId ?? base.folderId,
            state: event.state,
            progress: event.progress === undefined ? base.progress : event.progress,
            // Live frames are large data URLs; a finished run points at its artifact instead.
            previewUrl: terminal ? event.previewUrl ?? null
                : event.previewUrl === undefined ? base.previewUrl : event.previewUrl,
            latestArtifactId: event.artifactId ?? base.latestArtifactId,
            latestImageId: event.imageId ?? base.latestImageId,
            totalJobs: event.totalJobs ?? base.totalJobs,
            completedJobs: event.completedJobs ?? base.completedJobs,
            failedJobs: event.failedJobs ?? base.failedJobs,
            errorMessage: event.errorMessage === undefined ? base.errorMessage : event.errorMessage,
            seq: event.seq,
            updatedAtMs: event.updatedAtMs,
        }
        return { ...placeRun(state, run), latestSeq: Math.max(state.latestSeq, event.seq) }
    }),

    registerAgentBatch: info => set(state => {
        const existing = findRun(state, info.batchId)
        if (existing === undefined && info.createIfMissing === false) return state
        const run: AgentTrackedRun = existing === undefined
            ? {
                batchId: info.batchId, requestId: info.requestId, clientId: info.clientId, clientLabel: info.clientLabel,
                workflow: info.workflow ?? 'main', sceneId: info.sceneId ?? null, folderId: info.folderId ?? null,
                state: 'queued', progress: null, previewUrl: null, latestArtifactId: null, latestImageId: null,
                totalJobs: info.totalJobs ?? 0, completedJobs: 0, failedJobs: 0, errorMessage: null,
                // Seq 0 lets every Queue observation outrank this placeholder while keeping its identity.
                seq: 0, updatedAtMs: info.updatedAtMs,
            }
            : {
                ...existing,
                requestId: info.requestId,
                clientId: info.clientId ?? existing.clientId,
                clientLabel: info.clientLabel ?? existing.clientLabel,
                folderId: existing.folderId ?? info.folderId ?? null,
                totalJobs: existing.totalJobs > 0 ? existing.totalJobs : info.totalJobs ?? 0,
            }
        return placeRun(state, run)
    }),

    syncAgentRuntime: patch => set(state => {
        const seq = patch.seq ?? nextAgentTelemetrySeq()
        if (seq < runtimeDeliveredSeq) return state
        runtimeDeliveredSeq = seq
        return {
            runtimeStatus: patch.runtimeStatus,
            pendingApprovals: [...patch.pendingApprovals],
            latestSeq: Math.max(state.latestSeq, seq),
        }
    }),

    dismissRecentRun: batchId => set(state => (
        state.recentRuns.some(run => run.batchId === batchId)
            ? { recentRuns: state.recentRuns.filter(run => run.batchId !== batchId) }
            : state
    )),

    resetForTests: () => {
        seqCounter = 0
        runtimeDeliveredSeq = 0
        set(initialData())
    },
}))
