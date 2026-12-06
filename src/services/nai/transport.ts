import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'

import { NAI_ENDPOINTS } from '@/services/nai/endpoints'
import { sanitizeCorrelationId } from '@/services/novelai-types'
import {
    recordJsNaiAuditEvent,
    type NaiAuditRequestKind,
    type NaiAuditStatus,
} from '@/services/nai/audit-log'
import {
    assertValidNaiGateTicket,
    type NaiGateTicket,
} from '@/services/nai/request-gate'

import {
    NaiTransportBusyError,
    NaiTransportCancelledError,
    NaiTransportNetworkError,
    NaiTransportTimeoutError,
    type NaiGenerationEndpoint,
    type NaiProviderFaultInjector,
    type NaiProviderObservation,
    type NaiProviderObserver,
    type NaiTransportKind,
    type NaiTransportStage,
} from '@/services/nai/transport-types'

export {
    NaiTransportBusyError,
    NaiTransportCancelledError,
    NaiTransportNetworkError,
    NaiTransportTimeoutError,
    type NaiGenerationEndpoint,
    type NaiProviderFaultInjector,
    type NaiProviderFaultPoint,
    type NaiProviderObservation,
    type NaiProviderObserver,
    type NaiTransportKind,
    type NaiTransportStage,
} from '@/services/nai/transport-types'

export interface NaiTransportRequest {
    endpoint: NaiGenerationEndpoint
    token: string
    payload: string
    /** Required for multipart endpoints ('augment' | 'upscale'). */
    imageBase64?: string
    timeoutMs: number
    /** Required branded ticket from NaiRequestGate; transport refuses un-gated calls. */
    ticket: NaiGateTicket
    signal?: AbortSignal
    onStage?: (stage: NaiTransportStage) => void
    /** Awaited evidence seam; callers persist each observation before transport advances. */
    observer?: NaiProviderObserver
    /** Optional deterministic test seam; production requests leave it absent. */
    faultInjector?: NaiProviderFaultInjector
}

export interface NaiTransport {
    readonly kind: NaiTransportKind
    request: (request: NaiTransportRequest) => Promise<Response>
}

class RequestLifetime {
    private readonly controller = new AbortController()
    private readonly abortHandlers = new Set<(error: Error) => void>()
    private readonly rejection: Promise<never>
    private rejectRejection!: (error: Error) => void
    private timer: ReturnType<typeof setTimeout> | undefined
    private failureValue: Error | null = null
    private finished = false

    constructor(
        private readonly externalSignal: AbortSignal | undefined,
        timeoutMs: number,
    ) {
        this.rejection = new Promise<never>((_resolve, reject) => {
            this.rejectRejection = reject
        })
        void this.rejection.catch(() => undefined)

        if (externalSignal?.aborted) {
            this.fail(new NaiTransportCancelledError())
            return
        }

        externalSignal?.addEventListener('abort', this.handleExternalAbort, { once: true })
        this.timer = setTimeout(() => this.fail(new NaiTransportTimeoutError(timeoutMs)), timeoutMs)
    }

    get signal(): AbortSignal {
        return this.controller.signal
    }

    get failure(): Error | null {
        return this.failureValue
    }

    race<T>(promise: Promise<T>): Promise<T> {
        if (this.failureValue) return Promise.reject(this.failureValue)
        return Promise.race([promise, this.rejection])
    }

    cancel(): void {
        this.fail(new NaiTransportCancelledError())
    }

    fail(error: Error): void {
        if (this.finished || this.failureValue) return
        this.failureValue = error
        this.controller.abort(error)
        this.rejectRejection(error)
        for (const handler of this.abortHandlers) handler(error)
    }

    onAbort(handler: (error: Error) => void): () => void {
        this.abortHandlers.add(handler)
        if (this.failureValue) handler(this.failureValue)
        return () => this.abortHandlers.delete(handler)
    }

    normalize(error: unknown): Error {
        if (this.failureValue) return this.failureValue
        if (
            error instanceof NaiTransportCancelledError
            || error instanceof NaiTransportTimeoutError
            || error instanceof NaiTransportBusyError
        ) return error
        if (error instanceof DOMException && error.name === 'AbortError') return new NaiTransportCancelledError()
        if (error instanceof Error && error.name === 'AbortError') return new NaiTransportCancelledError()
        return new NaiTransportNetworkError(error)
    }

    finish(): void {
        if (this.finished) return
        this.finished = true
        if (this.timer !== undefined) clearTimeout(this.timer)
        this.externalSignal?.removeEventListener('abort', this.handleExternalAbort)
        this.abortHandlers.clear()
    }

    private readonly handleExternalAbort = (): void => {
        this.fail(new NaiTransportCancelledError())
    }
}

function validateTimeout(timeoutMs: number): void {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('NaiTransport timeout must be a positive finite duration')
    }
}

function endpointUrl(endpoint: NaiGenerationEndpoint): string {
    switch (endpoint) {
        case 'standard': return NAI_ENDPOINTS.generateImage
        case 'stream': return NAI_ENDPOINTS.generateImageStream
        case 'augment': return NAI_ENDPOINTS.augmentImage
        case 'upscale': return NAI_ENDPOINTS.upscale
        case 'encode-vibe': return NAI_ENDPOINTS.encodeVibe
    }
}

function auditKindForEndpoint(endpoint: NaiGenerationEndpoint): NaiAuditRequestKind {
    switch (endpoint) {
        case 'standard': return 'generate'
        case 'stream': return 'generate-stream'
        case 'augment': return 'augment'
        case 'upscale': return 'upscale'
        case 'encode-vibe': return 'encode-vibe'
    }
}

function isMultipartEndpoint(endpoint: NaiGenerationEndpoint): boolean {
    return endpoint === 'augment' || endpoint === 'upscale'
}

function buildFetchBodyAndHeaders(request: NaiTransportRequest): {
    headers: Record<string, string>
    body: BodyInit
} {
    if (isMultipartEndpoint(request.endpoint)) {
        const raw = (request.imageBase64 ?? '').replace(/^data:[^,]+,/, '')
        if (!raw) throw new Error('Multipart NovelAI request requires imageBase64')
        const imageBytes = Uint8Array.from(globalThis.atob(raw), char => char.charCodeAt(0))
        const formData = new FormData()
        formData.append('image', new Blob([imageBytes], { type: 'image/png' }), 'image.png')
        formData.append('request', new Blob([request.payload], { type: 'application/json' }), 'blob')
        return {
            headers: { Authorization: `Bearer ${request.token.trim()}` },
            body: formData,
        }
    }
    return {
        headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'NAI-Blue/1.0',
            Authorization: `Bearer ${request.token.trim()}`,
            ...(request.endpoint === 'stream' ? { Accept: 'application/x-msgpack' } : {}),
        },
        body: request.payload,
    }
}

function auditStatusFromError(error: unknown): NaiAuditStatus {
    if (error instanceof NaiTransportCancelledError) return 'aborted'
    if (error instanceof NaiTransportTimeoutError) return 'timeout'
    return 'network_error'
}

function createAuditTracker(request: NaiTransportRequest) {
    const { ticket } = request
    const kind = auditKindForEndpoint(request.endpoint)
    let started = false
    let ended = false
    return {
        start(): void {
            if (started) return
            started = true
            recordJsNaiAuditEvent({
                event: 'start',
                requestId: ticket.requestId,
                gateTicketId: ticket.ticketId,
                slotId: ticket.slotId,
                attempt: ticket.attempt,
                kind,
                model: ticket.model,
                status: 'pending',
                httpStatus: null,
                estimatedAnlas: ticket.estimatedAnlas,
            })
        },
        end(status: NaiAuditStatus, httpStatus: number | null = null): void {
            if (!started || ended) return
            ended = true
            recordJsNaiAuditEvent({
                event: 'end',
                requestId: ticket.requestId,
                gateTicketId: ticket.ticketId,
                slotId: ticket.slotId,
                attempt: ticket.attempt,
                kind,
                model: ticket.model,
                status,
                httpStatus,
                estimatedAnlas: ticket.estimatedAnlas,
            })
        },
    }
}

async function observeProvider(
    lifetime: RequestLifetime,
    observer: NaiTransportRequest['observer'],
    observation: NaiProviderObservation,
): Promise<void> {
    if (lifetime.failure !== null) throw lifetime.failure
    if (observer === undefined) return
    await lifetime.race(Promise.resolve().then(() => observer(observation)))
}

async function observeResponse(
    response: Response,
    lifetime: RequestLifetime,
    endpoint: NaiGenerationEndpoint,
    onStage: NaiTransportRequest['onStage'],
    faultInjector: NaiTransportRequest['faultInjector'],
    observer: NaiTransportRequest['observer'],
    audit: ReturnType<typeof createAuditTracker>,
): Promise<Response> {
    const responseObservation = {
        status: response.status,
        retryAfter: response.headers.get('Retry-After'),
    }
    const okStatus: NaiAuditStatus = response.status >= 200 && response.status < 300 ? 'ok' : 'http_error'
    if (!response.body) {
        await observeProvider(lifetime, observer, { stage: 'response-complete', ...responseObservation })
        audit.end(okStatus, response.status)
        lifetime.finish()
        return response
    }

    const reader = response.body.getReader()
    let firstByteSeen = false
    let released = false
    const removeAbortHandler = lifetime.onAbort(() => {
        void reader.cancel().catch(() => undefined)
    })
    const release = (): void => {
        if (released) return
        released = true
        removeAbortHandler()
        lifetime.finish()
        try {
            reader.releaseLock()
        } catch {
            // The stream owns the reader until completion or cancellation.
        }
    }

    const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done, value } = await lifetime.race(reader.read())
                if (done) {
                    await observeProvider(lifetime, observer, { stage: 'response-complete', ...responseObservation })
                    if (faultInjector !== undefined) {
                        await faultInjector('after-response-received')
                    }
                    audit.end(okStatus, response.status)
                    release()
                    controller.close()
                    return
                }
                if (!firstByteSeen) {
                    firstByteSeen = true
                    onStage?.('body-first-byte')
                    if (endpoint === 'stream' && faultInjector !== undefined) {
                        await faultInjector('after-first-stream-chunk')
                    }
                }
                onStage?.('stream-heartbeat')
                controller.enqueue(value)
            } catch (error) {
                const normalized = lifetime.normalize(error)
                audit.end(auditStatusFromError(normalized), response.status)
                release()
                controller.error(normalized)
            }
        },
        async cancel(reason) {
            lifetime.cancel()
            audit.end('aborted', response.status)
            try {
                await reader.cancel(reason)
            } finally {
                release()
            }
        },
    })

    return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
    })
}

export function createFetchNaiTransport(
    kind: Exclude<NaiTransportKind, 'android-rust-reqwest'>,
    fetchImpl: typeof fetch,
): NaiTransport {
    return {
        kind,
        async request(request) {
            assertValidNaiGateTicket(request.ticket)
            validateTimeout(request.timeoutMs)
            const lifetime = new RequestLifetime(request.signal, request.timeoutMs)
            const audit = createAuditTracker(request)
            let preservePreparationError = false
            try {
                await observeProvider(lifetime, request.observer, { stage: 'before-request' })
                if (request.faultInjector !== undefined) {
                    preservePreparationError = true
                    await request.faultInjector('before-request')
                    preservePreparationError = false
                    if (request.signal?.aborted) throw new NaiTransportCancelledError()
                }
                const { headers, body } = buildFetchBodyAndHeaders(request)
                await observeProvider(lifetime, request.observer, { stage: 'possibly-dispatched' })
                audit.start()
                request.onStage?.('dns-connect')
                const pending = fetchImpl(endpointUrl(request.endpoint), {
                    method: 'POST',
                    headers,
                    body,
                    signal: lifetime.signal,
                })
                request.onStage?.('request-sent')
                const observedPending = lifetime.race(pending)
                void observedPending.catch(() => undefined)
                if (request.faultInjector !== undefined) {
                    await request.faultInjector('after-dispatch')
                }
                const response = await observedPending
                request.onStage?.('response-headers')
                await observeProvider(lifetime, request.observer, {
                    stage: 'response-started',
                    status: response.status,
                    retryAfter: response.headers.get('Retry-After'),
                })
                return observeResponse(
                    response,
                    lifetime,
                    request.endpoint,
                    request.onStage,
                    request.faultInjector,
                    request.observer,
                    audit,
                )
            } catch (error) {
                const normalized = preservePreparationError && lifetime.failure === null
                    ? error
                    : lifetime.normalize(error)
                audit.end(auditStatusFromError(normalized), null)
                lifetime.finish()
                throw normalized
            }
        },
    }
}

export type NaiNativeTransportEvent =
    | { type: 'dns-connect' }
    | { type: 'request-sent' }
    | { type: 'response-headers', status: number, contentType?: string | null, retryAfter?: string | null, correlationId?: string | null }
    | { type: 'body-chunk', bytesBase64: string }
    | { type: 'end' }
    | { type: 'cancelled' }
    | { type: 'timeout' }
    | { type: 'error', kind: 'network' | 'transport' }

export interface RustNaiChannel<T> {
    onmessage: (message: T) => void
}

export interface RustNaiTransportBindings {
    createChannel: <T>(onmessage: (message: T) => void) => RustNaiChannel<T>
    invoke: <T>(command: string, args: Record<string, unknown>) => Promise<T>
}

const defaultRustBindings: RustNaiTransportBindings = {
    createChannel: onmessage => new Channel(onmessage),
    invoke: (command, args) => invoke(command, args),
}

function decodeNativeBodyChunk(value: string): Uint8Array {
    const binary = globalThis.atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index)
    }
    return bytes
}

function isNativeBusyError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error)
    return message.includes('E_NATIVE_TRANSPORT_BUSY')
}

export function createRustNaiTransport(
    bindings: RustNaiTransportBindings = defaultRustBindings,
): NaiTransport {
    return {
        kind: 'android-rust-reqwest',
        async request(request) {
            assertValidNaiGateTicket(request.ticket)
            validateTimeout(request.timeoutMs)
            const lifetime = new RequestLifetime(request.signal, request.timeoutMs)
            const audit = createAuditTracker(request)
            let preservePreparationError = false
            try {
                await observeProvider(lifetime, request.observer, { stage: 'before-request' })
                if (request.faultInjector !== undefined) {
                    preservePreparationError = true
                    await request.faultInjector('before-request')
                    preservePreparationError = false
                    if (request.signal?.aborted) throw new NaiTransportCancelledError()
                }
                await observeProvider(lifetime, request.observer, { stage: 'possibly-dispatched' })
                const requestId = request.ticket.requestId
                let nativeAccepted = false
                const markNativeAccepted = (): void => {
                    if (!nativeAccepted) {
                        nativeAccepted = true
                        audit.start()
                    }
                }
                let responseResolved = false
                let nativeComplete = false
                let bodyController: ReadableStreamDefaultController<Uint8Array> | null = null
                let resolveResponse!: (response: Response) => void
                let rejectResponse!: (error: Error) => void
                const responsePromise = new Promise<Response>((resolve, reject) => {
                    resolveResponse = resolve
                    rejectResponse = reject
                })
                const body = new ReadableStream<Uint8Array>({
                    start(controller) {
                        bodyController = controller
                    },
                    cancel() {
                        lifetime.cancel()
                    },
                })

                const rejectNative = (error: Error): void => {
                    nativeComplete = true
                    if (!responseResolved) rejectResponse(error)
                    lifetime.fail(error)
                }

                const onEvent = bindings.createChannel<NaiNativeTransportEvent>(event => {
                    if (event.type === 'dns-connect' || event.type === 'request-sent') {
                        markNativeAccepted()
                        request.onStage?.(event.type)
                        return
                    }
                    if (event.type === 'response-headers') {
                        if (responseResolved) return
                        responseResolved = true
                        markNativeAccepted()
                        request.onStage?.('response-headers')
                        const headers: Record<string, string> = {}
                        if (event.contentType) headers['content-type'] = event.contentType
                        if (event.retryAfter) headers['retry-after'] = event.retryAfter
                        const correlationId = sanitizeCorrelationId(event.correlationId)
                        if (correlationId) headers['x-correlation-id'] = correlationId
                        const response = new Response(body, {
                            status: event.status,
                            headers,
                        })
                        void observeProvider(lifetime, request.observer, {
                            stage: 'response-started',
                            status: event.status,
                            retryAfter: event.retryAfter ?? null,
                        }).then(() => resolveResponse(response)).catch(error => {
                            rejectNative(error instanceof Error ? error : new NaiTransportNetworkError(error))
                        })
                        return
                    }
                    if (event.type === 'body-chunk') {
                        if (nativeComplete || lifetime.failure) return
                        try {
                            bodyController?.enqueue(decodeNativeBodyChunk(event.bytesBase64))
                        } catch {
                            rejectNative(new NaiTransportNetworkError())
                        }
                        return
                    }
                    if (event.type === 'end') {
                        nativeComplete = true
                        if (!lifetime.failure) bodyController?.close()
                        return
                    }
                    if (event.type === 'timeout') {
                        rejectNative(new NaiTransportTimeoutError(request.timeoutMs))
                        return
                    }
                    if (event.type === 'cancelled') {
                        rejectNative(new NaiTransportCancelledError())
                        return
                    }
                    const error = new NaiTransportNetworkError()
                    nativeComplete = true
                    if (!responseResolved) rejectResponse(error)
                    lifetime.fail(error)
                })
                lifetime.onAbort(() => {
                    if (nativeComplete) return
                    void bindings.invoke<boolean>('cancel_nai_request', { requestId }).catch(() => undefined)
                })

                void bindings.invoke<void>('nai_generate_request', {
                    requestId,
                    endpoint: request.endpoint,
                    token: request.token,
                    payload: request.payload,
                    ...(request.imageBase64 === undefined ? {} : { imageBase64: request.imageBase64 }),
                    timeoutMs: request.timeoutMs,
                    audit: {
                        gateTicketId: request.ticket.ticketId,
                        slotId: request.ticket.slotId,
                        attempt: request.ticket.attempt,
                        model: request.ticket.model,
                        estimatedAnlas: request.ticket.estimatedAnlas,
                    },
                    onEvent,
                }).catch((invokeError: unknown) => {
                    if (nativeComplete || lifetime.failure) return
                    const error = isNativeBusyError(invokeError)
                        ? new NaiTransportBusyError()
                        : new NaiTransportNetworkError(invokeError)
                    nativeComplete = true
                    if (!responseResolved) rejectResponse(error)
                    lifetime.fail(error)
                })

                const observedResponse = lifetime.race(responsePromise)
                void observedResponse.catch(() => undefined)
                if (request.faultInjector !== undefined) {
                    markNativeAccepted()
                    await request.faultInjector('after-dispatch')
                }
                const response = await observedResponse
                return observeResponse(
                    response,
                    lifetime,
                    request.endpoint,
                    request.onStage,
                    request.faultInjector,
                    request.observer,
                    audit,
                )
            } catch (error) {
                const normalized = preservePreparationError && lifetime.failure === null
                    ? error
                    : lifetime.normalize(error)
                audit.end(auditStatusFromError(normalized), null)
                lifetime.finish()
                throw normalized
            }
        },
    }
}

const browserTransport = createFetchNaiTransport('browser-fetch', (input, init) => {
    const browserFetch = typeof window !== 'undefined' && typeof window.fetch === 'function'
        ? window.fetch.bind(window)
        : globalThis.fetch.bind(globalThis)
    return browserFetch(input, init)
})

const nativeRustTransport = createRustNaiTransport()

/**
 * In Tauri (both desktop and Android), every NovelAI generation/transform call
 * goes through the single Rust `nai_generate_request` command so the native
 * single-slot guard and Rust audit log protect against WebView reload races.
 */
export function getRuntimeNaiTransport(): NaiTransport {
    return isTauri() ? nativeRustTransport : browserTransport
}

/**
 * Retained strictly for read-only auxiliary endpoints (e.g. suggest-tags).
 * Generation, augment, upscale, and Vibe encoding must use getRuntimeNaiTransport.
 */
export function getNaiReadOnlyFetch(): typeof fetch {
    if (isTauri()) return tauriFetch
    return typeof window !== 'undefined' && typeof window.fetch === 'function'
        ? window.fetch.bind(window)
        : globalThis.fetch.bind(globalThis)
}
