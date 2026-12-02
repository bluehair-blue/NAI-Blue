import type { NaiAuditRequestKind } from '@/services/nai/audit-log'

/**
 * Cooldown rationale (Phase 1):
 * - A single high-res / 50-step NovelAI generation typically completes in 10–30s
 *   and is hard-bounded by the 120s transport timeout.
 * - After a timeout (already waited up to 120s), 30s covers residual server drain.
 * - After an abnormal disconnect, abort, or app crash/restart while a request was
 *   in flight, 60s from dispatch start (minimum 15s from abnormal end) protects
 *   against NovelAI 409 concurrent-generation locks.
 * - After HTTP 409, 15s lets the conflicting remote job finish; after HTTP 429,
 *   Retry-After is honored (or 5s fallback).
 */
export const NAI_GATE_DEFAULT_MIN_INTERVAL_MS = 300
export const NAI_GATE_DEFAULT_429_COOLDOWN_MS = 5_000
export const NAI_GATE_MIN_429_COOLDOWN_MS = 3_000
export const NAI_GATE_MAX_429_COOLDOWN_MS = 120_000
export const NAI_GATE_409_COOLDOWN_MS = 15_000
export const NAI_GATE_BUSY_COOLDOWN_MS = 5_000
export const NAI_GATE_TIMEOUT_COOLDOWN_MS = 30_000
export const NAI_GATE_ABNORMAL_INFLIGHT_WINDOW_MS = 60_000
export const NAI_GATE_ABNORMAL_MIN_COOLDOWN_MS = 15_000
export const NAI_GATE_TICKET_WATCHDOG_MS = 150_000

const PERSISTED_INFLIGHT_STORAGE_KEY = 'nai-blue-request-gate-inflight-v1'
const TICKET_BRAND = Symbol('NaiGateTicketBrand')

export type NaiGateCooldownReason =
    | 'min-interval'
    | 'rate-limit-429'
    | 'concurrent-409'
    | 'native-busy'
    | 'timeout'
    | 'abnormal-termination'
    | 'restart-recovery'
    | 'watchdog-reclaim'

export type NaiGateOutcome =
    | { readonly status: 'ok'; readonly httpStatus?: number }
    | { readonly status: 'http_error'; readonly httpStatus: number; readonly retryAfter?: string | null }
    | { readonly status: 'timeout' }
    | { readonly status: 'aborted' }
    | { readonly status: 'network_error' }
    | { readonly status: 'not_dispatched' }

export interface NaiGateAcquireOptions {
    readonly kind: NaiAuditRequestKind
    readonly model?: string | null
    readonly slotId?: string
    readonly attempt?: number
    readonly estimatedAnlas?: number | null
    readonly requestId?: string
    readonly signal?: AbortSignal
    /** Caller-supplied AbortController aborted if the watchdog reclaims a leaked ticket. */
    readonly leaseController?: AbortController
}

export interface NaiGateTicket {
    readonly [TICKET_BRAND]: true
    readonly ticketId: string
    readonly requestId: string
    readonly kind: NaiAuditRequestKind
    readonly model: string | null
    readonly slotId: string
    readonly attempt: number
    readonly estimatedAnlas: number | null
    readonly acquiredAtMs: number
    readonly isReleased: () => boolean
    readonly release: (outcome: NaiGateOutcome) => void
}

export interface NaiGateSnapshot {
    readonly activeRequest: {
        readonly ticketId: string
        readonly requestId: string
        readonly kind: NaiAuditRequestKind
        readonly model: string | null
        readonly startedAtMs: number
    } | null
    readonly pendingCount: number
    readonly cooldownUntilMs: number | null
    readonly cooldownReason: NaiGateCooldownReason | null
}

export interface NaiGatePersistenceStorage {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
}

interface PersistedInFlightRecord {
    readonly requestId: string
    readonly kind: NaiAuditRequestKind
    readonly dispatchStartedAtMs: number
}

export interface NaiRequestGateOptions {
    readonly now?: () => number
    readonly minIntervalMs?: number | (() => number)
    readonly watchdogMs?: number
    readonly storage?: NaiGatePersistenceStorage | null
    readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export class NaiGateTicketError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'NaiGateTicketError'
    }
}

export class NaiGateWaitCancelledError extends Error {
    readonly kind = 'cancelled' as const

    constructor() {
        super('NovelAI request gate wait was cancelled')
        this.name = 'AbortError'
    }
}

export function assertValidNaiGateTicket(ticket: unknown): asserts ticket is NaiGateTicket {
    if (
        typeof ticket !== 'object'
        || ticket === null
        || (ticket as { [TICKET_BRAND]?: unknown })[TICKET_BRAND] !== true
        || typeof (ticket as NaiGateTicket).ticketId !== 'string'
        || typeof (ticket as NaiGateTicket).isReleased !== 'function'
    ) {
        throw new NaiGateTicketError('NovelAI transport requires an active NaiRequestGate ticket')
    }
    if ((ticket as NaiGateTicket).isReleased()) {
        throw new NaiGateTicketError('NovelAI transport ticket has already been released or reclaimed')
    }
}

export function parseRetryAfterMs(value: string | null | undefined, nowMs: number): number | null {
    if (!value) return null
    const trimmed = value.trim()
    if (/^(?:0|[1-9][0-9]*)$/.test(trimmed)) {
        const seconds = Number(trimmed)
        if (Number.isSafeInteger(seconds)) {
            return Math.min(NAI_GATE_MAX_429_COOLDOWN_MS, Math.max(NAI_GATE_MIN_429_COOLDOWN_MS, seconds * 1_000))
        }
        return null
    }
    const parsedDate = Date.parse(trimmed)
    if (Number.isFinite(parsedDate) && parsedDate > nowMs) {
        const diff = parsedDate - nowMs
        return Math.min(NAI_GATE_MAX_429_COOLDOWN_MS, Math.max(NAI_GATE_MIN_429_COOLDOWN_MS, diff))
    }
    return null
}

function defaultStorage(): NaiGatePersistenceStorage | null {
    try {
        if (typeof globalThis.localStorage !== 'undefined') {
            return globalThis.localStorage
        }
    } catch {
        // Storage may be disabled in sandboxed environments.
    }
    return null
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    if (signal?.aborted) return Promise.reject(new NaiGateWaitCancelledError())
    return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer)
            reject(new NaiGateWaitCancelledError())
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

let ticketCounter = 0

function nextId(prefix: string): string {
    const uuid = globalThis.crypto?.randomUUID?.()
    return uuid ? `${prefix}-${uuid}` : `${prefix}-${Date.now()}-${++ticketCounter}`
}

interface PendingWaiter {
    readonly options: NaiGateAcquireOptions
    readonly resolve: (ticket: NaiGateTicket) => void
    readonly reject: (error: Error) => void
    readonly cleanupAbort: () => void
    settled: boolean
}

export class NaiRequestGate {
    private readonly now: () => number
    private readonly minIntervalMs: () => number
    private readonly watchdogMs: number
    private readonly storage: NaiGatePersistenceStorage | null
    private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>
    private readonly waiters: PendingWaiter[] = []
    private readonly listeners = new Set<(snapshot: NaiGateSnapshot) => void>()

    private active: {
        readonly ticket: NaiGateTicket
        readonly leaseController?: AbortController
        readonly watchdogTimer: ReturnType<typeof setTimeout>
        released: boolean
    } | null = null
    private cooldownUntilMs: number | null = null
    private cooldownReason: NaiGateCooldownReason | null = null
    private cooldownTimer: ReturnType<typeof setTimeout> | null = null
    private pumping = false

    constructor(options: NaiRequestGateOptions = {}) {
        this.now = options.now ?? (() => Date.now())
        const minInterval = options.minIntervalMs ?? NAI_GATE_DEFAULT_MIN_INTERVAL_MS
        this.minIntervalMs = typeof minInterval === 'function' ? minInterval : () => minInterval
        this.watchdogMs = options.watchdogMs ?? NAI_GATE_TICKET_WATCHDOG_MS
        this.storage = options.storage === undefined ? defaultStorage() : options.storage
        this.sleepFn = options.sleep ?? defaultSleep
        this.restoreInFlightCooldownOnStartup()
    }

    getSnapshot(): NaiGateSnapshot {
        const now = this.now()
        const activeCooldown = this.cooldownUntilMs !== null && this.cooldownUntilMs > now
            ? this.cooldownUntilMs
            : null
        return Object.freeze({
            activeRequest: this.active === null
                ? null
                : Object.freeze({
                    ticketId: this.active.ticket.ticketId,
                    requestId: this.active.ticket.requestId,
                    kind: this.active.ticket.kind,
                    model: this.active.ticket.model,
                    startedAtMs: this.active.ticket.acquiredAtMs,
                }),
            pendingCount: this.waiters.length,
            cooldownUntilMs: activeCooldown,
            cooldownReason: activeCooldown === null ? null : this.cooldownReason,
        })
    }

    subscribe(listener: (snapshot: NaiGateSnapshot) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    private notify(): void {
        const snapshot = this.getSnapshot()
        for (const listener of this.listeners) {
            try {
                listener(snapshot)
            } catch {
                // Subscriber errors must not stall the request gate.
            }
        }
    }

    private restoreInFlightCooldownOnStartup(): void {
        if (!this.storage) return
        try {
            const raw = this.storage.getItem(PERSISTED_INFLIGHT_STORAGE_KEY)
            if (!raw) return
            const parsed = JSON.parse(raw) as Partial<PersistedInFlightRecord>
            if (typeof parsed.dispatchStartedAtMs !== 'number' || !Number.isFinite(parsed.dispatchStartedAtMs)) {
                this.storage.removeItem(PERSISTED_INFLIGHT_STORAGE_KEY)
                return
            }
            const now = this.now()
            const elapsed = Math.max(0, now - parsed.dispatchStartedAtMs)
            const remaining = Math.max(0, NAI_GATE_ABNORMAL_INFLIGHT_WINDOW_MS - elapsed)
            if (remaining > 0) {
                this.applyCooldown(now + remaining, 'restart-recovery')
            }
            this.storage.removeItem(PERSISTED_INFLIGHT_STORAGE_KEY)
        } catch {
            try {
                this.storage.removeItem(PERSISTED_INFLIGHT_STORAGE_KEY)
            } catch {
                // Ignore cleanup failure.
            }
        }
    }

    private persistInFlight(record: PersistedInFlightRecord | null): void {
        if (!this.storage) return
        try {
            if (record === null) {
                this.storage.removeItem(PERSISTED_INFLIGHT_STORAGE_KEY)
            } else {
                this.storage.setItem(PERSISTED_INFLIGHT_STORAGE_KEY, JSON.stringify(record))
            }
        } catch {
            // Persistence failure must not crash request dispatch.
        }
    }

    private applyCooldown(untilMs: number, reason: NaiGateCooldownReason): void {
        if (this.cooldownUntilMs !== null && this.cooldownUntilMs >= untilMs) return
        this.cooldownUntilMs = untilMs
        this.cooldownReason = reason
        if (this.cooldownTimer !== null) clearTimeout(this.cooldownTimer)
        const waitMs = Math.max(0, untilMs - this.now())
        if (waitMs > 0) {
            this.cooldownTimer = setTimeout(() => {
                this.cooldownTimer = null
                if (this.cooldownUntilMs !== null && this.now() >= this.cooldownUntilMs) {
                    this.cooldownUntilMs = null
                    this.cooldownReason = null
                    this.notify()
                }
                void this.pump()
            }, waitMs)
        }
    }

    acquire(options: NaiGateAcquireOptions): Promise<NaiGateTicket> {
        if (options.signal?.aborted) {
            return Promise.reject(new NaiGateWaitCancelledError())
        }
        return new Promise<NaiGateTicket>((resolve, reject) => {
            const waiter: PendingWaiter = {
                options,
                resolve,
                reject,
                cleanupAbort: () => undefined,
                settled: false,
            }
            const onAbort = () => {
                if (waiter.settled) return
                waiter.settled = true
                const idx = this.waiters.indexOf(waiter)
                if (idx >= 0) this.waiters.splice(idx, 1)
                waiter.cleanupAbort()
                this.notify()
                reject(new NaiGateWaitCancelledError())
            }
            if (options.signal) {
                options.signal.addEventListener('abort', onAbort, { once: true })
                ;(waiter as { cleanupAbort: () => void }).cleanupAbort = () => {
                    options.signal?.removeEventListener('abort', onAbort)
                }
            }
            this.waiters.push(waiter)
            this.notify()
            void this.pump()
        })
    }

    async runWithTicket<T>(
        options: Omit<NaiGateAcquireOptions, 'leaseController'>,
        executor: (ticket: NaiGateTicket, leaseSignal: AbortSignal) => Promise<{ result: T; outcome: NaiGateOutcome }>,
    ): Promise<T> {
        const leaseController = new AbortController()
        const onExternalAbort = () => leaseController.abort(options.signal?.reason)
        if (options.signal) {
            if (options.signal.aborted) {
                leaseController.abort(options.signal.reason)
            } else {
                options.signal.addEventListener('abort', onExternalAbort, { once: true })
            }
        }
        const ticket = await this.acquire({ ...options, leaseController })
        let outcome: NaiGateOutcome = { status: 'network_error' }
        try {
            const executed = await executor(ticket, leaseController.signal)
            outcome = executed.outcome
            return executed.result
        } catch (error) {
            if (error instanceof Error && (error.name === 'AbortError' || error.name === 'NaiTransportCancelledError')) {
                outcome = { status: 'aborted' }
            } else if (error instanceof Error && error.name === 'NaiTransportTimeoutError') {
                outcome = { status: 'timeout' }
            } else if (error instanceof Error && error.name === 'NaiTransportBusyError') {
                outcome = { status: 'not_dispatched' }
            } else if (typeof (error as { status?: unknown })?.status === 'number') {
                const httpError = error as { status: number; retryAfter?: string | null }
                outcome = {
                    status: 'http_error',
                    httpStatus: httpError.status,
                    retryAfter: httpError.retryAfter ?? null,
                }
            }
            throw error
        } finally {
            options.signal?.removeEventListener('abort', onExternalAbort)
            ticket.release(outcome)
        }
    }

    private async pump(): Promise<void> {
        if (this.pumping) return
        this.pumping = true
        try {
            while (this.active === null && this.waiters.length > 0) {
                const next = this.waiters[0]
                if (next.settled || next.options.signal?.aborted) {
                    this.waiters.shift()
                    if (!next.settled) {
                        next.settled = true
                        next.cleanupAbort()
                        next.reject(new NaiGateWaitCancelledError())
                    }
                    this.notify()
                    continue
                }

                const now = this.now()
                if (this.cooldownUntilMs !== null && this.cooldownUntilMs > now) {
                    const remaining = this.cooldownUntilMs - now
                    const targetUntilMs = this.cooldownUntilMs
                    try {
                        await this.sleepFn(remaining, next.options.signal)
                    } catch {
                        // The head waiter cancelled while waiting for cooldown; re-evaluate queue.
                        continue
                    }
                    if (this.now() <= now && this.cooldownUntilMs === targetUntilMs) {
                        // Wall clock did not advance (NTP rollback or frozen test clock);
                        // the full remaining cooldown interval was already awaited.
                        this.cooldownUntilMs = null
                        this.cooldownReason = null
                        this.notify()
                    }
                    continue
                }

                this.waiters.shift()
                if (next.settled || next.options.signal?.aborted) {
                    if (!next.settled) {
                        next.settled = true
                        next.cleanupAbort()
                        next.reject(new NaiGateWaitCancelledError())
                    }
                    this.notify()
                    continue
                }

                next.settled = true
                next.cleanupAbort()
                const ticket = this.issueTicket(next.options)
                next.resolve(ticket)
                return
            }
        } finally {
            this.pumping = false
            if (this.active === null && this.waiters.length > 0) {
                const now = this.now()
                if (this.cooldownUntilMs === null || this.cooldownUntilMs <= now) {
                    void this.pump()
                }
            }
        }
    }

    private issueTicket(options: NaiGateAcquireOptions): NaiGateTicket {
        const acquiredAtMs = this.now()
        const ticketId = nextId('gate')
        const requestId = options.requestId ?? nextId('nai-req')
        const stateRef = { released: false }

        const release = (outcome: NaiGateOutcome): void => {
            if (stateRef.released) return
            stateRef.released = true
            if (this.active?.ticket.ticketId === ticketId) {
                clearTimeout(this.active.watchdogTimer)
                this.active.released = true
                this.active = null
            }
            this.persistInFlight(null)
            const finishedAtMs = this.now()
            const elapsedMs = Math.max(0, finishedAtMs - acquiredAtMs)

            if (outcome.status === 'http_error') {
                if (outcome.httpStatus === 429) {
                    const delay = parseRetryAfterMs(outcome.retryAfter, finishedAtMs) ?? NAI_GATE_DEFAULT_429_COOLDOWN_MS
                    this.applyCooldown(finishedAtMs + delay, 'rate-limit-429')
                } else if (outcome.httpStatus === 409) {
                    this.applyCooldown(finishedAtMs + NAI_GATE_409_COOLDOWN_MS, 'concurrent-409')
                } else {
                    const interval = Math.max(0, this.minIntervalMs())
                    if (interval > 0) this.applyCooldown(finishedAtMs + interval, 'min-interval')
                }
            } else if (outcome.status === 'timeout') {
                this.applyCooldown(finishedAtMs + NAI_GATE_TIMEOUT_COOLDOWN_MS, 'timeout')
            } else if (outcome.status === 'aborted' || outcome.status === 'network_error') {
                const remainingWindow = Math.max(
                    NAI_GATE_ABNORMAL_MIN_COOLDOWN_MS,
                    NAI_GATE_ABNORMAL_INFLIGHT_WINDOW_MS - elapsedMs,
                )
                this.applyCooldown(finishedAtMs + remainingWindow, 'abnormal-termination')
            } else if (outcome.status === 'not_dispatched') {
                this.applyCooldown(finishedAtMs + NAI_GATE_BUSY_COOLDOWN_MS, 'native-busy')
            } else if (outcome.status === 'ok') {
                const interval = Math.max(0, this.minIntervalMs())
                if (interval > 0) this.applyCooldown(finishedAtMs + interval, 'min-interval')
            }

            this.notify()
            void this.pump()
        }

        const ticket: NaiGateTicket = Object.freeze({
            [TICKET_BRAND]: true as const,
            ticketId,
            requestId,
            kind: options.kind,
            model: options.model ?? null,
            slotId: options.slotId ?? 'slot-1',
            attempt: options.attempt ?? 1,
            estimatedAnlas: options.estimatedAnlas ?? null,
            acquiredAtMs,
            isReleased: () => stateRef.released,
            release,
        })

        const watchdogTimer = setTimeout(() => {
            if (stateRef.released) return
            options.leaseController?.abort('nai-gate-watchdog-reclaim')
            stateRef.released = true
            if (this.active?.ticket.ticketId === ticketId) {
                this.active.released = true
                this.active = null
            }
            this.persistInFlight(null)
            const now = this.now()
            this.applyCooldown(now + NAI_GATE_TIMEOUT_COOLDOWN_MS, 'watchdog-reclaim')
            this.notify()
            void this.pump()
        }, this.watchdogMs)

        this.active = {
            ticket,
            leaseController: options.leaseController,
            watchdogTimer,
            released: false,
        }
        this.persistInFlight({
            requestId,
            kind: options.kind,
            dispatchStartedAtMs: acquiredAtMs,
        })
        this.notify()
        return ticket
    }

    /** Clears pending timers/waiters in tests only. */
    dispose(): void {
        if (this.active !== null) {
            clearTimeout(this.active.watchdogTimer)
            this.active.released = true
            this.active = null
        }
        if (this.cooldownTimer !== null) {
            clearTimeout(this.cooldownTimer)
            this.cooldownTimer = null
        }
        while (this.waiters.length > 0) {
            const waiter = this.waiters.shift()!
            if (!waiter.settled) {
                waiter.settled = true
                waiter.cleanupAbort()
                waiter.reject(new NaiGateWaitCancelledError())
            }
        }
        this.cooldownUntilMs = null
        this.cooldownReason = null
        this.persistInFlight(null)
    }
}

let runtimeGate: NaiRequestGate | null = null

export function getNaiRequestGate(): NaiRequestGate {
    runtimeGate ??= new NaiRequestGate()
    return runtimeGate
}

export function setNaiRequestGateForTests(gate: NaiRequestGate | null): void {
    runtimeGate?.dispose()
    runtimeGate = gate
}
