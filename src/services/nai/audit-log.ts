import { invoke } from '@tauri-apps/api/core'
import { runtimeCapabilities } from '@/platform/capabilities'

export type NaiAuditEventKind = 'start' | 'end'
export type NaiAuditRequestKind =
    | 'generate'
    | 'generate-stream'
    | 'augment'
    | 'upscale'
    | 'encode-vibe'
export type NaiAuditStatus =
    | 'pending'
    | 'ok'
    | 'http_error'
    | 'aborted'
    | 'timeout'
    | 'network_error'

export interface NaiAuditRecord {
    readonly schemaVersion: 1
    readonly event: NaiAuditEventKind
    readonly layer: 'js'
    readonly pid: number
    readonly seq: number
    readonly monoMs: number
    readonly atUtc: string
    readonly requestId: string
    readonly gateTicketId: string | null
    readonly slotId: string
    readonly attempt: number
    readonly kind: NaiAuditRequestKind
    readonly model: string | null
    readonly status: NaiAuditStatus
    readonly httpStatus: number | null
    readonly estimatedAnlas: number | null
}

export interface NaiAuditEmitInput {
    readonly event: NaiAuditEventKind
    readonly requestId: string
    readonly gateTicketId: string | null
    readonly slotId?: string
    readonly attempt?: number
    readonly kind: NaiAuditRequestKind
    readonly model?: string | null
    readonly status: NaiAuditStatus
    readonly httpStatus?: number | null
    readonly estimatedAnlas?: number | null
}

export type NaiAuditLogSink = (record: NaiAuditRecord) => void | Promise<void>

const MEMORY_AUDIT_LIMIT = 500
const memoryAuditLog: NaiAuditRecord[] = []
let jsAuditSeq = 0
let customSink: NaiAuditLogSink | null = null

function currentMonoMs(): number {
    const value = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
    return Math.round(value * 100) / 100
}

const BROWSER_SESSION_PID = (() => {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
        const buf = new Uint32Array(1)
        globalThis.crypto.getRandomValues(buf)
        return 100_000 + (buf[0] % 899_999_999)
    }
    return 100_000 + Math.floor(Math.random() * 899_999_999)
})()

function currentPid(): number {
    const maybeProcess = (globalThis as { process?: { pid?: unknown } }).process
    return typeof maybeProcess?.pid === 'number' && Number.isFinite(maybeProcess.pid) && maybeProcess.pid > 0
        ? maybeProcess.pid
        : BROWSER_SESSION_PID
}

export function setNaiAuditLogSinkForTests(sink: NaiAuditLogSink | null): void {
    customSink = sink
}

export function getInMemoryNaiAuditLog(): readonly NaiAuditRecord[] {
    return [...memoryAuditLog]
}

export function clearInMemoryNaiAuditLog(): void {
    memoryAuditLog.length = 0
    jsAuditSeq = 0
}

export function recordJsNaiAuditEvent(input: NaiAuditEmitInput): NaiAuditRecord {
    const record: NaiAuditRecord = Object.freeze({
        schemaVersion: 1,
        event: input.event,
        layer: 'js',
        pid: currentPid(),
        seq: ++jsAuditSeq,
        monoMs: currentMonoMs(),
        atUtc: new Date().toISOString(),
        requestId: input.requestId,
        gateTicketId: input.gateTicketId,
        slotId: input.slotId ?? 'slot-1',
        attempt: input.attempt ?? 1,
        kind: input.kind,
        model: input.model ?? null,
        status: input.status,
        httpStatus: input.httpStatus ?? null,
        estimatedAnlas: input.estimatedAnlas ?? null,
    })

    memoryAuditLog.push(record)
    if (memoryAuditLog.length > MEMORY_AUDIT_LIMIT) {
        memoryAuditLog.splice(0, memoryAuditLog.length - MEMORY_AUDIT_LIMIT)
    }

    if (customSink !== null) {
        void Promise.resolve(customSink(record)).catch(() => undefined)
    } else if (typeof runtimeCapabilities?.platform === 'string' && runtimeCapabilities.platform !== 'web' && runtimeCapabilities.platform !== 'unknown') {
        void invoke<void>('append_js_nai_audit_log', {
            entryJson: JSON.stringify(record),
        }).catch(() => undefined)
    }

    return record
}
