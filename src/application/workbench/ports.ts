/**
 * Application-layer backend port skeleton for the new workbench screens (Plan 2.3).
 *
 * Dependencies: none (pure TypeScript contracts; later phases extend with domain types).
 * Interacts with: adapters/workbench/{real,mock}-workbench-backend.ts,
 * composition-root/workbench-backend-provider.tsx, and workbench UI components.
 * Why: maintains a strict boundary between UI and external I/O so browser dev checks
 * can run on the dummy adapter without invoking NovelAI or Tauri APIs.
 */

export type WorkbenchBackendMode = 'real' | 'mock'

export interface WorkbenchPickedImage {
    readonly name: string
    readonly src: string
    readonly width: number
    readonly height: number
}

export interface WorkbenchGateStatusSnapshot {
    readonly activeRequest: {
        readonly requestId: string
        readonly kind: string
        readonly model: string | null
        readonly startedAtMs: number
    } | null
    readonly gateWaiterCount: number
    readonly cooldownUntilMs: number | null
    readonly cooldownReason: string | null
}

/** Read-only status view of the single request gate (never exposes ticket acquisition to UI). */
export interface WorkbenchGateStatusPort {
    getSnapshot: () => WorkbenchGateStatusSnapshot
    subscribe: (listener: (snapshot: WorkbenchGateStatusSnapshot) => void) => () => void
}

export interface WorkbenchSystemPort {
    pickFolder: (options?: { readonly title?: string; readonly defaultPath?: string }) => Promise<string | null>
    pickImage: () => Promise<WorkbenchPickedImage | null>
    pickText: (accept?: string) => Promise<string | null>
    saveText: (defaultName: string, content: string) => Promise<boolean>
}

export interface WorkbenchBackendPorts {
    readonly mode: WorkbenchBackendMode
    readonly system: WorkbenchSystemPort
    readonly gateStatus: WorkbenchGateStatusPort
}
