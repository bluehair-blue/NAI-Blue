export type NaiTransportKind = 'browser-fetch' | 'tauri-http-plugin' | 'android-rust-reqwest'
export type NaiGenerationEndpoint = 'standard' | 'stream' | 'augment' | 'upscale' | 'encode-vibe'
export type NaiTransportStage =
    | 'dns-connect'
    | 'request-sent'
    | 'response-headers'
    | 'body-first-byte'
    | 'stream-heartbeat'

export type NaiProviderObservation =
    | { readonly stage: 'before-request' }
    | { readonly stage: 'possibly-dispatched' }
    | { readonly stage: 'response-started'; readonly status: number; readonly retryAfter: string | null }
    | { readonly stage: 'response-complete'; readonly status: number; readonly retryAfter: string | null }

export type NaiProviderObserver = (
    observation: NaiProviderObservation,
) => void | Promise<void>

export type NaiProviderFaultPoint =
    | 'before-request'
    | 'after-dispatch'
    | 'after-first-stream-chunk'
    | 'after-response-received'
    | 'after-spool-commit'

export type NaiProviderFaultInjector = (
    point: NaiProviderFaultPoint,
) => void | Promise<void>

export class NaiTransportCancelledError extends Error {
    readonly kind = 'cancelled' as const
    readonly phase = 'transport-cancelled'

    constructor() {
        super('NovelAI request was cancelled')
        this.name = 'NaiTransportCancelledError'
    }
}

export class NaiTransportTimeoutError extends Error {
    readonly kind = 'timeout' as const
    readonly phase = 'transport-timeout'

    constructor(readonly timeoutMs: number) {
        super('NovelAI request timed out')
        this.name = 'NaiTransportTimeoutError'
    }
}

export class NaiTransportNetworkError extends Error {
    readonly kind = 'network' as const
    readonly phase = 'transport-network'

    constructor(cause?: unknown) {
        super('NovelAI network transport failed')
        this.name = 'NaiTransportNetworkError'
        if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause
    }
}

export class NaiTransportBusyError extends Error {
    readonly kind = 'busy' as const
    readonly phase = 'transport-busy'

    constructor(message = 'Another NovelAI request is already in flight') {
        super(message)
        this.name = 'NaiTransportBusyError'
    }
}
