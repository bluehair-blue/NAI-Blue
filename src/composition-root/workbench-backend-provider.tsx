import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type {
    WorkbenchBackendMode,
    WorkbenchBackendPorts,
    WorkbenchGateStatusPort,
    WorkbenchGateStatusSnapshot,
} from '@/application/workbench/ports'
import { createMockWorkbenchBackend } from '@/adapters/workbench/mock-workbench-backend'
import { createRealWorkbenchBackend } from '@/adapters/workbench/real-workbench-backend'
import { runtimeCapabilities } from '@/platform/runtime'
import { getNaiRequestGate, type NaiGateSnapshot } from '@/services/nai/request-gate'

function mapGateSnapshot(snapshot: NaiGateSnapshot): WorkbenchGateStatusSnapshot {
    return Object.freeze({
        activeRequest: snapshot.activeRequest
            ? Object.freeze({
                requestId: snapshot.activeRequest.requestId,
                kind: snapshot.activeRequest.kind,
                model: snapshot.activeRequest.model,
                startedAtMs: snapshot.activeRequest.startedAtMs,
            })
            : null,
        gateWaiterCount: snapshot.pendingCount,
        cooldownUntilMs: snapshot.cooldownUntilMs,
        cooldownReason: snapshot.cooldownReason,
    })
}

function isSameGateSnapshot(
    cached: WorkbenchGateStatusSnapshot | null,
    raw: NaiGateSnapshot,
): boolean {
    if (!cached) return false
    if (
        cached.gateWaiterCount !== raw.pendingCount
        || cached.cooldownUntilMs !== raw.cooldownUntilMs
        || cached.cooldownReason !== raw.cooldownReason
    ) {
        return false
    }
    const prevReq = cached.activeRequest
    const nextReq = raw.activeRequest
    if (prevReq === null && nextReq === null) return true
    if (prevReq === null || nextReq === null) return false
    return (
        prevReq.requestId === nextReq.requestId
        && prevReq.kind === nextReq.kind
        && prevReq.model === nextReq.model
        && prevReq.startedAtMs === nextReq.startedAtMs
    )
}

let cachedGateStatusPort: WorkbenchGateStatusPort | null = null

export function getRuntimeGateStatusPort(): WorkbenchGateStatusPort {
    if (cachedGateStatusPort) return cachedGateStatusPort
    let lastMapped: WorkbenchGateStatusSnapshot | null = null

    const syncSnapshot = (raw: NaiGateSnapshot): WorkbenchGateStatusSnapshot => {
        if (isSameGateSnapshot(lastMapped, raw) && lastMapped !== null) {
            return lastMapped
        }
        lastMapped = mapGateSnapshot(raw)
        return lastMapped
    }

    cachedGateStatusPort = {
        getSnapshot() {
            // NaiRequestGate.getSnapshot() allocates a fresh object; preserve reference identity for useSyncExternalStore.
            return syncSnapshot(getNaiRequestGate().getSnapshot())
        },
        subscribe(listener) {
            return getNaiRequestGate().subscribe(raw => {
                listener(syncSnapshot(raw))
            })
        },
    }
    return cachedGateStatusPort
}

function resolveDefaultBackendMode(): WorkbenchBackendMode {
    if (typeof window !== 'undefined') {
        const param = new URLSearchParams(window.location.search).get('backend')
        if (param === 'mock') return 'mock'
        if (param === 'real') return 'real'
    }
    return runtimeCapabilities.platform !== 'web' ? 'real' : 'mock'
}

const WorkbenchBackendContext = createContext<WorkbenchBackendPorts | null>(null)

export interface WorkbenchBackendProviderProps {
    readonly mode?: WorkbenchBackendMode
    readonly ports?: WorkbenchBackendPorts
    readonly children: ReactNode
}

export function WorkbenchBackendProvider({ mode, ports, children }: WorkbenchBackendProviderProps) {
    const resolvedPorts = useMemo<WorkbenchBackendPorts>(() => {
        if (ports) return ports
        const effectiveMode = mode ?? resolveDefaultBackendMode()
        if (effectiveMode === 'mock') return createMockWorkbenchBackend()
        return createRealWorkbenchBackend(getRuntimeGateStatusPort())
    }, [mode, ports])

    return (
        <WorkbenchBackendContext.Provider value={resolvedPorts}>
            {children}
        </WorkbenchBackendContext.Provider>
    )
}

export function useWorkbenchBackend(): WorkbenchBackendPorts {
    const ctx = useContext(WorkbenchBackendContext)
    if (ctx) return ctx
    return createRealWorkbenchBackend(getRuntimeGateStatusPort())
}
