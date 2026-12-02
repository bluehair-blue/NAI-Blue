import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NaiRequestGate, type NaiGateTicket } from '@/services/nai/request-gate'
import {
    NaiTransportCancelledError,
    NaiTransportNetworkError,
    NaiTransportTimeoutError,
    createFetchNaiTransport,
    createRustNaiTransport,
    type NaiNativeTransportEvent,
    type NaiTransportRequest,
    type RustNaiTransportBindings,
} from '@/services/nai/transport'

let activeTestGate: NaiRequestGate | null = null
let activeTestTicket: NaiGateTicket | null = null

beforeEach(async () => {
    activeTestGate = new NaiRequestGate({ minIntervalMs: 0, storage: null })
    activeTestTicket = await activeTestGate.acquire({ kind: 'generate', model: 'nai-diffusion-5-curated' })
})

afterEach(() => {
    activeTestTicket?.release({ status: 'ok' })
    activeTestTicket = null
    activeTestGate?.dispose()
    activeTestGate = null
})

const request = (overrides: Partial<NaiTransportRequest> = {}): NaiTransportRequest => ({
    endpoint: 'standard',
    token: 'synthetic-token',
    payload: '{"input":"synthetic"}',
    timeoutMs: 100,
    ticket: activeTestTicket!,
    ...overrides,
})

describe('NaiTransport fetch adapters', () => {
    it('completes a standard response and reports bounded transport stages', async () => {
        const stages: string[] = []
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'content-type': 'application/zip' },
        }))
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        const response = await transport.request(request({ onStage: stage => stages.push(stage) }))

        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
        expect(fetchImpl).toHaveBeenCalledTimes(1)
        expect(stages).toEqual([
            'dns-connect',
            'request-sent',
            'response-headers',
            'body-first-byte',
            'stream-heartbeat',
        ])
    })

    it('streams chunks with a first-byte marker and ongoing heartbeats', async () => {
        const stages: string[] = []
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array([1]))
                controller.enqueue(new Uint8Array([2, 3]))
                controller.close()
            },
        }), { status: 200 }))
        const transport = createFetchNaiTransport('tauri-http-plugin', fetchImpl)

        const response = await transport.request(request({
            endpoint: 'stream',
            onStage: stage => stages.push(stage),
        }))

        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
        expect(stages.filter(stage => stage === 'body-first-byte')).toHaveLength(1)
        expect(stages.filter(stage => stage === 'stream-heartbeat')).toHaveLength(2)
    })

    it('exposes deterministic provider fault points in transport order', async () => {
        const points: string[] = []
        const fetchImpl = vi.fn<typeof fetch>(async () => {
            points.push('fetch-dispatch')
            return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        })
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        const response = await transport.request(request({
            endpoint: 'stream',
            faultInjector: point => { points.push(point) },
        }))
        await response.arrayBuffer()

        expect(points).toEqual([
            'before-request',
            'fetch-dispatch',
            'after-dispatch',
            'after-first-stream-chunk',
            'after-response-received',
        ])
    })

    it('awaits durable observations before dispatch and reports response boundaries', async () => {
        const observations: unknown[] = []
        let releaseDispatch!: () => void
        const dispatchGate = new Promise<void>(resolve => { releaseDispatch = resolve })
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('limited', {
            status: 429,
            headers: { 'Retry-After': '7' },
        }))
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)
        const pending = transport.request(request({
            timeoutMs: 1_000,
            observer: async observation => {
                observations.push(observation)
                if (observation.stage === 'possibly-dispatched') await dispatchGate
            },
        }))

        await vi.waitFor(() => expect(observations).toEqual([
            { stage: 'before-request' },
            { stage: 'possibly-dispatched' },
        ]))
        expect(fetchImpl).not.toHaveBeenCalled()
        releaseDispatch()
        const response = await pending
        expect(observations).toEqual([
            { stage: 'before-request' },
            { stage: 'possibly-dispatched' },
            { stage: 'response-started', status: 429, retryAfter: '7' },
        ])
        await response.text()
        expect(observations).toEqual([
            { stage: 'before-request' },
            { stage: 'possibly-dispatched' },
            { stage: 'response-started', status: 429, retryAfter: '7' },
            { stage: 'response-complete', status: 429, retryAfter: '7' },
        ])
    })

    it.each(['before-request', 'possibly-dispatched'] as const)(
        'times out a never-settling %s observation before fetch',
        async blockedStage => {
            const fetchImpl = vi.fn<typeof fetch>()
            const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

            await expect(transport.request(request({
                timeoutMs: 10,
                observer: observation => observation.stage === blockedStage
                    ? new Promise<void>(() => undefined)
                    : undefined,
            }))).rejects.toBeInstanceOf(NaiTransportTimeoutError)
            expect(fetchImpl).not.toHaveBeenCalled()
        },
    )

    it('cancels a never-settling dispatch observation before fetch', async () => {
        const fetchImpl = vi.fn<typeof fetch>()
        const controller = new AbortController()
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)
        const pending = transport.request(request({
            signal: controller.signal,
            observer: observation => observation.stage === 'possibly-dispatched'
                ? new Promise<void>(() => undefined)
                : undefined,
        }))

        await Promise.resolve()
        controller.abort()

        await expect(pending).rejects.toBeInstanceOf(NaiTransportCancelledError)
        expect(fetchImpl).not.toHaveBeenCalled()
    })

    it('times out a never-settling response-started observation', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('complete'))
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        await expect(transport.request(request({
            timeoutMs: 10,
            observer: observation => observation.stage === 'response-started'
                ? new Promise<void>(() => undefined)
                : undefined,
        }))).rejects.toBeInstanceOf(NaiTransportTimeoutError)
        expect(fetchImpl).toHaveBeenCalledTimes(1)
    })

    it.each([
        ['no body', () => new Response(null, { status: 204 })],
        ['stream EOF', () => new Response(new Uint8Array([1]), { status: 200 })],
    ] as const)('times out a never-settling response-complete observation at %s', async (_label, responseFactory) => {
        const transport = createFetchNaiTransport('browser-fetch', async () => responseFactory())
        const pending = transport.request(request({
            timeoutMs: 10,
            observer: observation => observation.stage === 'response-complete'
                ? new Promise<void>(() => undefined)
                : undefined,
        }))

        if (_label === 'no body') {
            await expect(pending).rejects.toBeInstanceOf(NaiTransportTimeoutError)
        } else {
            const response = await pending
            await expect(response.arrayBuffer()).rejects.toBeInstanceOf(NaiTransportTimeoutError)
        }
    })

    it('does not report response completion after a partial stream failure', async () => {
        const observations: string[] = []
        const transport = createFetchNaiTransport(
            'browser-fetch',
            async () => new Response(new Uint8Array([1]), { status: 200 }),
        )
        const response = await transport.request(request({
            endpoint: 'stream',
            observer: observation => { observations.push(observation.stage) },
            faultInjector: point => {
                if (point === 'after-first-stream-chunk') throw new Error('partial stream failure')
            },
        }))

        await expect(response.arrayBuffer()).rejects.toBeInstanceOf(NaiTransportNetworkError)
        expect(observations).toEqual(['before-request', 'possibly-dispatched', 'response-started'])
    })

    it('can fail before dispatch without calling the provider', async () => {
        const fetchImpl = vi.fn<typeof fetch>()
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        await expect(transport.request(request({
            faultInjector: point => {
                if (point === 'before-request') throw new Error('injected before request')
            },
        }))).rejects.toThrow('injected before request')
        expect(fetchImpl).not.toHaveBeenCalled()
    })

    it('can fail after dispatch and during response consumption', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1]), { status: 200 }))
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        await expect(transport.request(request({
            faultInjector: point => {
                if (point === 'after-dispatch') throw new Error('injected after dispatch')
            },
        }))).rejects.toBeInstanceOf(NaiTransportNetworkError)

        for (const failurePoint of ['after-first-stream-chunk', 'after-response-received'] as const) {
            const response = await transport.request(request({
                endpoint: 'stream',
                faultInjector: point => {
                    if (point === failurePoint) throw new Error(`injected ${point}`)
                },
            }))
            await expect(response.arrayBuffer()).rejects.toBeInstanceOf(NaiTransportNetworkError)
        }
    })

    it('rejects an already-cancelled request before fetch is called', async () => {
        const fetchImpl = vi.fn<typeof fetch>()
        const controller = new AbortController()
        controller.abort()
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        await expect(transport.request(request({ signal: controller.signal })))
            .rejects.toBeInstanceOf(NaiTransportCancelledError)
        expect(fetchImpl).not.toHaveBeenCalled()
    })

    it('passes cancellation to the active fetch and terminates even if fetch never settles', async () => {
        let receivedSignal: AbortSignal | undefined
        const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
            receivedSignal = init?.signal ?? undefined
            return new Promise<Response>(() => undefined)
        })
        const controller = new AbortController()
        const transport = createFetchNaiTransport('tauri-http-plugin', fetchImpl)
        const pending = transport.request(request({ signal: controller.signal }))

        await vi.waitFor(() => expect(receivedSignal).toBeDefined())
        controller.abort()

        await expect(pending).rejects.toBeInstanceOf(NaiTransportCancelledError)
        expect(receivedSignal?.aborted).toBe(true)
    })

    it('terminates a hung request with a typed timeout', async () => {
        const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined))
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)

        await expect(transport.request(request({ timeoutMs: 10 })))
            .rejects.toBeInstanceOf(NaiTransportTimeoutError)
    })

    it('aborts an active response body and rejects the reader with a typed cancellation', async () => {
        let bodyCancelled = false
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
            pull() {
                return new Promise<void>(() => undefined)
            },
            cancel() {
                bodyCancelled = true
            },
        }), { status: 200 }))
        const controller = new AbortController()
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)
        const response = await transport.request(request({
            endpoint: 'stream',
            signal: controller.signal,
        }))
        const body = response.arrayBuffer()

        controller.abort()

        await expect(body).rejects.toBeInstanceOf(NaiTransportCancelledError)
        await vi.waitFor(() => expect(bodyCancelled).toBe(true))
    })

    it('terminates a hung streaming body with a typed timeout', async () => {
        let bodyCancelled = false
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
            pull() {
                return new Promise<void>(() => undefined)
            },
            cancel() {
                bodyCancelled = true
            },
        }), { status: 200 }))
        const transport = createFetchNaiTransport('browser-fetch', fetchImpl)
        const response = await transport.request(request({ endpoint: 'stream', timeoutMs: 10 }))

        await expect(response.arrayBuffer()).rejects.toBeInstanceOf(NaiTransportTimeoutError)
        await vi.waitFor(() => expect(bodyCancelled).toBe(true))
    })

    it('preserves a 429 response for the existing retry policy', async () => {
        const transport = createFetchNaiTransport(
            'browser-fetch',
            async () => new Response('rate limited', { status: 429 }),
        )

        const response = await transport.request(request())

        expect(response.status).toBe(429)
        expect(await response.text()).toBe('rate limited')
    })
})

class FakeChannel<T> {
    constructor(readonly onmessage: (message: T) => void) {}

    emit(message: T): void {
        this.onmessage(message)
    }
}

describe('NaiTransport Android Rust adapter', () => {
    it('times out a never-settling dispatch observation before native invoke', async () => {
        const invoke = vi.fn<RustNaiTransportBindings['invoke']>()
        const transport = createRustNaiTransport({
            createChannel: onmessage => new FakeChannel(onmessage),
            invoke,
        })

        await expect(transport.request(request({
            timeoutMs: 10,
            observer: observation => observation.stage === 'possibly-dispatched'
                ? new Promise<void>(() => undefined)
                : undefined,
        }))).rejects.toBeInstanceOf(NaiTransportTimeoutError)
        expect(invoke).not.toHaveBeenCalled()
    })

    it('times out never-settling response observations from the native channel', async () => {
        for (const blockedStage of ['response-started', 'response-complete'] as const) {
            const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
                if (command !== 'nai_generate_request') return true as never
                const event = args.onEvent as FakeChannel<NaiNativeTransportEvent>
                event.emit({ type: 'response-headers', status: 200, contentType: 'application/zip' })
                event.emit({ type: 'body-chunk', bytesBase64: 'AQ==' })
                event.emit({ type: 'end' })
                return undefined as never
            })
            const transport = createRustNaiTransport({
                createChannel: onmessage => new FakeChannel(onmessage),
                invoke,
            })
            const pending = transport.request(request({
                timeoutMs: 10,
                observer: observation => observation.stage === blockedStage
                    ? new Promise<void>(() => undefined)
                    : undefined,
            }))

            if (blockedStage === 'response-started') {
                await expect(pending).rejects.toBeInstanceOf(NaiTransportTimeoutError)
            } else {
                const response = await pending
                await expect(response.arrayBuffer()).rejects.toBeInstanceOf(NaiTransportTimeoutError)
            }
            expect(invoke).toHaveBeenCalledWith('nai_generate_request', expect.any(Object))
        }
    })

    it('awaits the durable dispatch and response-header gates', async () => {
        const observations: string[] = []
        let releaseDispatch!: () => void
        let releaseHeaders!: () => void
        const dispatchGate = new Promise<void>(resolve => { releaseDispatch = resolve })
        const headerGate = new Promise<void>(resolve => { releaseHeaders = resolve })
        const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
            if (command !== 'nai_generate_request') return false as never
            const event = args.onEvent as FakeChannel<NaiNativeTransportEvent>
            event.emit({ type: 'response-headers', status: 200, contentType: 'application/zip' })
            event.emit({ type: 'body-chunk', bytesBase64: 'AQ==' })
            event.emit({ type: 'end' })
            return undefined as never
        })
        const transport = createRustNaiTransport({
            createChannel: onmessage => new FakeChannel(onmessage),
            invoke,
        })
        const pending = transport.request(request({
            timeoutMs: 1_000,
            observer: async observation => {
                observations.push(observation.stage)
                if (observation.stage === 'possibly-dispatched') await dispatchGate
                if (observation.stage === 'response-started') {
                    expect(observation.retryAfter).toBeNull()
                    await headerGate
                }
            },
        }))

        await vi.waitFor(() => expect(observations).toEqual(['before-request', 'possibly-dispatched']))
        expect(invoke).not.toHaveBeenCalled()
        releaseDispatch()
        await vi.waitFor(() => expect(observations).toContain('response-started'))
        let settled = false
        void pending.then(() => { settled = true })
        await Promise.resolve()
        expect(settled).toBe(false)
        releaseHeaders()
        const response = await pending
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1]))
        expect(observations).toEqual([
            'before-request', 'possibly-dispatched', 'response-started', 'response-complete',
        ])
    })

    it('consumes JSON body chunks on the ordered mobile event channel before end', async () => {
        const bindings: RustNaiTransportBindings = {
            createChannel: onmessage => new FakeChannel(onmessage),
            invoke: async (command, args) => {
                if (command !== 'nai_generate_request') return false as never
                expect(args).not.toHaveProperty('onBody')
                const event = args.onEvent as FakeChannel<NaiNativeTransportEvent>
                event.emit({ type: 'response-headers', status: 200, contentType: 'application/zip' })
                event.emit({
                    type: 'body-chunk',
                    bytesBase64: 'AQID',
                })
                event.emit({ type: 'end' })
                return undefined as never
            },
        }
        const transport = createRustNaiTransport(bindings)

        const response = await transport.request(request())

        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    })

    it.each(['standard', 'stream'] as const)(
        'assembles a %s channel response without exposing a general URL',
        async endpoint => {
            const invocations: string[] = []
            const endpointArguments: unknown[] = []
            const bindings: RustNaiTransportBindings = {
                createChannel: onmessage => new FakeChannel(onmessage),
                invoke: async (command, args) => {
                    invocations.push(command)
                    if (command !== 'nai_generate_request') return false as never
                    endpointArguments.push(args.endpoint)
                    expect(args).not.toHaveProperty('url')
                    expect(args).not.toHaveProperty('onBody')
                    const event = args.onEvent as FakeChannel<NaiNativeTransportEvent>
                    event.emit({ type: 'dns-connect' })
                    event.emit({ type: 'request-sent' })
                    event.emit({ type: 'response-headers', status: 200, contentType: 'application/zip' })
                    event.emit({ type: 'body-chunk', bytesBase64: 'AQI=' })
                    event.emit({ type: 'body-chunk', bytesBase64: 'Aw==' })
                    event.emit({ type: 'end' })
                    return undefined as never
                },
            }
            const transport = createRustNaiTransport(bindings)

            const response = await transport.request(request({ endpoint }))

            expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
            expect(invocations).toEqual(['nai_generate_request'])
            expect(endpointArguments).toEqual([endpoint])
        },
    )

    it('invokes native cancellation when a channel response is in flight', async () => {
        const invocations: string[] = []
        const bindings: RustNaiTransportBindings = {
            createChannel: onmessage => new FakeChannel(onmessage),
            invoke: async (command, args) => {
                invocations.push(command)
                if (command === 'cancel_nai_request') return true as never
                const event = args.onEvent as FakeChannel<NaiNativeTransportEvent>
                event.emit({ type: 'dns-connect' })
                event.emit({ type: 'request-sent' })
                event.emit({ type: 'response-headers', status: 200, contentType: 'application/x-msgpack' })
                return new Promise<never>(() => undefined)
            },
        }
        const controller = new AbortController()
        const transport = createRustNaiTransport(bindings)
        const response = await transport.request(request({
            endpoint: 'stream',
            signal: controller.signal,
        }))
        const body = response.arrayBuffer()

        controller.abort()

        await expect(body).rejects.toBeInstanceOf(NaiTransportCancelledError)
        await vi.waitFor(() => expect(invocations).toContain('cancel_nai_request'))
    })
})
