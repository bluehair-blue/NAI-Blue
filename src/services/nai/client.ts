import JSZip from 'jszip'
import { invoke } from '@tauri-apps/api/core'
import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import { embedNaiBlueParams } from '@/lib/nai-blue-metadata'
import {
    buildNaiBlueParams,
    redactSentPayloadForMetadata,
    shouldEmbedNaiBlueParams,
} from '@/lib/generation-metadata'
import {
    NovelAiModelCapabilityError,
    adaptGenerationParams,
} from '@/services/nai/adapter'
import { buildGenerateImagePayload } from '@/services/nai/payload'
import { stripBase64Header } from '@/services/nai/refs'
import { getNaiRequestGate, NaiGateWaitCancelledError } from '@/services/nai/request-gate'
import { readNaiImageStream } from '@/services/nai/stream'
import { NAI_ENDPOINTS } from '@/services/nai/endpoints'
import {
    NaiTransportBusyError,
    NaiTransportCancelledError,
    NaiTransportTimeoutError,
    getNaiReadOnlyFetch,
    getRuntimeNaiTransport,
    type NaiProviderFaultInjector,
    type NaiProviderObserver,
    type NaiTransportStage,
} from '@/services/nai/transport'
import { recordDiagnosticEvent, reportDiagnostic } from '@/services/diagnostics/error-registry'
import { OperationMonitor } from '@/services/diagnostics/operation-monitor'
import {
    NovelAIHttpError,
    sanitizeCorrelationId,
    type GenerateImageResult,
    type GenerationParams,
    type NovelAIUserInfo,
    type OpusGenerationUsage,
} from '@/services/novelai-types'

export const NAI_STANDARD_TIMEOUT_MS = 120_000
export const NAI_STREAM_TIMEOUT_MS = 120_000

export interface NaiGenerationExecutionHooks {
    readonly observer?: NaiProviderObserver
    /** Opt-in Queue mode; existing presentation callers keep failure results. */
    readonly errorMode?: 'result' | 'throw'
}

function isAbortError(error: unknown): boolean {
    return error instanceof NaiTransportCancelledError
        || (error instanceof DOMException && error.name === 'AbortError')
        || (error instanceof Error && error.name === 'AbortError')
}

function isTimeoutError(error: unknown): boolean {
    return error instanceof NaiTransportTimeoutError
}

function observeTransportStage(
    operation: ReturnType<OperationMonitor['start']>,
): (stage: NaiTransportStage) => void {
    return stage => {
        if (stage === 'stream-heartbeat') operation.heartbeat(stage)
        else operation.stageStart(stage)
    }
}

function taggedImage(base64: string, params: GenerationParams): string {
    return shouldEmbedNaiBlueParams(params.metadataMode)
        ? embedNaiBlueParams(base64, buildNaiBlueParams(params))
        : base64
}

async function firstZipEntryBase64(
    data: ArrayBuffer,
    emptyMessage: string,
    requireNamedPng = false,
): Promise<string> {
    const zip = await JSZip.loadAsync(data)
    const imageFilename = Object.keys(zip.files).find(name => /^image.*\.png$/i.test(name))
    const filename = imageFilename ?? (requireNamedPng ? undefined : Object.keys(zip.files)[0])
    if (!filename) throw new Error(emptyMessage)
    const file = zip.file(filename)
    if (!file) throw new Error('ZIP 파일에서 이미지를 읽을 수 없습니다.')
    return file.async('base64')
}

export interface ExtractedZipImage {
    readonly name: string
    readonly base64: string
}

/**
 * Extracts every image file from a multi-output NovelAI ZIP (e.g. `bg-removal` 3 outputs)
 * in deterministic numeric filename order without altering single-image `generate` decoding.
 */
export async function allZipEntriesBase64(
    data: ArrayBuffer,
    emptyMessage: string,
): Promise<readonly ExtractedZipImage[]> {
    const zip = await JSZip.loadAsync(data)
    const entries = Object.values(zip.files)
        .filter(entry => !entry.dir && /\.(?:png|webp|jpe?g)$/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }))
    const fallbackEntries = entries.length > 0
        ? entries
        : Object.values(zip.files)
            .filter(entry => !entry.dir)
            .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }))
    if (fallbackEntries.length === 0) throw new Error(emptyMessage)
    const out: ExtractedZipImage[] = []
    for (const file of fallbackEntries) {
        out.push({
            name: file.name,
            base64: await file.async('base64'),
        })
    }
    return out
}

function makeSentPayloadSummary(sentPayload: string): string {
    return `sha256:${sha256Utf8(redactSentPayloadForMetadata(sentPayload))}`
}

const naiOperationMonitor = new OperationMonitor({
    slowThresholdMs: 45_000,
    stalledThresholdMs: 90_000,
    hardTimeoutMs: 180_000,
    onObservation: (event) => {
        // Advisory slow ticks during normal NovelAI renders must not spam diagnostics or fake-abort toasts.
        if (event.code === 'OPERATION_SLOW') return
        recordDiagnosticEvent(event)
    },
    autoCheck: true,
    pollIntervalMs: 1_000,
})

interface NativeAnlasResult {
    success: boolean
    fixed?: number
    purchased?: number
    usage?: unknown
    error?: string
}

function parseOpusGenerationUsage(value: unknown): OpusGenerationUsage | undefined {
    if (value === null || typeof value !== 'object') return undefined
    const record = value as Record<string, unknown>
    const { percent, isNegative, timeUntilNextPercent } = record
    if (
        typeof percent !== 'number'
        || !Number.isFinite(percent)
        || typeof isNegative !== 'boolean'
        || typeof timeUntilNextPercent !== 'number'
        || !Number.isFinite(timeUntilNextPercent)
        || timeUntilNextPercent < 0
    ) return undefined
    const purchasedPercent = typeof record.purchasedPercent === 'number'
        && Number.isFinite(record.purchasedPercent)
        ? Math.min(400, Math.max(0, record.purchasedPercent))
        : undefined
    return {
        percent: Math.min(100, Math.max(0, percent)),
        isNegative,
        timeUntilNextPercent,
        ...(purchasedPercent === undefined ? {} : { purchasedPercent }),
    }
}

export async function getUserInfo(token: string): Promise<NovelAIUserInfo | null> {
    try {
        const result = await invoke<NativeAnlasResult>(
            'get_anlas_balance',
            { token: token.trim() },
        )
        if (!result.success) return null
        const fixed = result.fixed ?? 0
        const purchased = result.purchased ?? 0
        const usage = parseOpusGenerationUsage(result.usage)
        return {
            anlas: { fixed, purchased, total: fixed + purchased },
            ...(usage === undefined ? {} : { usage }),
        }
    } catch (error) {
        reportDiagnostic(error, { operation: 'nai.user-info', stage: 'invoke' })
        return null
    }
}

export async function verifyToken(token: string): Promise<{
    valid: boolean
    tier?: 'paper' | 'tablet' | 'scroll' | 'opus'
    error?: string
}> {
    try {
        const result = await invoke<{ valid: boolean; tier?: string; error?: string }>(
            'verify_token',
            { token: token.trim() },
        )
        if (result.valid && result.tier) {
            return { valid: true, tier: result.tier as 'paper' | 'tablet' | 'scroll' | 'opus' }
        }
        const event = reportDiagnostic(new Error(result.error || '인증 실패'), {
            operation: 'nai.verify-token',
            stage: 'invoke',
            category: 'auth',
        })
        return { valid: false, error: event.userSummary }
    } catch (error) {
        const event = reportDiagnostic(error, { operation: 'nai.verify-token', stage: 'invoke', category: 'auth' })
        return { valid: false, error: event.userSummary }
    }
}

export async function getAnlasBalance(token: string): Promise<{
    success: boolean
    fixedTrainingStepsLeft?: number
    purchasedTrainingSteps?: number
    usage?: OpusGenerationUsage
    error?: string
}> {
    try {
        const result = await invoke<NativeAnlasResult>(
            'get_anlas_balance',
            { token: token.trim() },
        )
        if (!result.success) {
            const event = reportDiagnostic(new Error(result.error || 'Anlas balance request failed'), {
                operation: 'nai.anlas-balance',
                stage: 'invoke',
            })
            return { success: false, error: event.userSummary }
        }
        const usage = parseOpusGenerationUsage(result.usage)
        return {
            success: result.success,
            fixedTrainingStepsLeft: result.fixed,
            purchasedTrainingSteps: result.purchased,
            ...(usage === undefined ? {} : { usage }),
            error: result.error,
        }
    } catch (error) {
        const event = reportDiagnostic(error, { operation: 'nai.anlas-balance', stage: 'invoke' })
        return { success: false, error: event.userSummary }
    }
}

export async function generateImage(
    token: string,
    params: GenerationParams,
    signal?: AbortSignal,
    faultInjector?: NaiProviderFaultInjector,
    hooks?: NaiGenerationExecutionHooks,
): Promise<GenerateImageResult> {
    if (!token) return { success: false, error: 'API 토큰이 필요합니다' }

    try {
        // Adapt and encode Vibe references BEFORE acquiring the generation gate ticket
        // so Vibe encoding acquires its own sequential ticket without self-deadlock.
        const adapted = await adaptGenerationParams(token, params, undefined, signal)
        const payload = buildGenerateImagePayload(adapted.request, adapted.buildOptions)
        const sentPayload = JSON.stringify(payload)

        return await getNaiRequestGate().runWithTicket(
            {
                kind: 'generate',
                model: adapted.request.model,
                signal,
            },
            async (ticket, leaseSignal) => {
                // Start the operation timeout monitor only after the gate ticket is issued
                // so cooldown waiting never triggers false timeouts.
                const operation = naiOperationMonitor.start({
                    operation: 'nai.generate',
                    stage: 'payload',
                    prompt: params.prompt,
                })
                try {
                    const response = await getRuntimeNaiTransport().request({
                        endpoint: 'standard',
                        token,
                        payload: sentPayload,
                        signal: leaseSignal,
                        timeoutMs: NAI_STANDARD_TIMEOUT_MS,
                        ticket,
                        onStage: observeTransportStage(operation),
                        faultInjector,
                        observer: hooks?.observer,
                    })

                    if (!response.ok) {
                        const errorText = await response.text()
                        throw new NovelAIHttpError(response.status, errorText, response.headers.get('Retry-After'), response.headers.get('x-correlation-id'))
                    }

                    const sentPayloadSummary = makeSentPayloadSummary(sentPayload)
                    const responseBody = await response.arrayBuffer()
                    operation.stageStart('decode')
                    const imageData = await firstZipEntryBase64(responseBody, 'ZIP 파일이 비어있습니다.')
                    return {
                        result: {
                            success: true,
                            imageData: taggedImage(imageData, { ...params, sentPayloadSummary }),
                            encodedVibes: adapted.encodedVibes,
                            sentPayloadSummary,
                        },
                        outcome: { status: 'ok' as const, httpStatus: response.status },
                    }
                } finally {
                    operation.finish()
                }
            },
        )
    } catch (error) {
        if (error instanceof NovelAIHttpError) throw error
        const event = reportDiagnostic(error, {
            operation: 'nai.generate',
            stage: isAbortError(error) ? 'cancelled' : isTimeoutError(error) ? 'timeout' : 'request',
            prompt: params.prompt,
            cancelled: isAbortError(error),
            timeout: isTimeoutError(error),
        })
        if (hooks?.errorMode === 'throw') throw error
        return {
            success: false,
            error: error instanceof NovelAiModelCapabilityError ? error.message : event.userSummary,
            ...(isAbortError(error) ? { termination: 'cancelled' as const } : {}),
            ...(isTimeoutError(error) ? { termination: 'timeout' as const } : {}),
        }
    }
}

export async function generateImageStream(
    token: string,
    params: GenerationParams,
    onProgress?: (progress: number, partialImage?: string) => void,
    signal?: AbortSignal,
    faultInjector?: NaiProviderFaultInjector,
    hooks?: NaiGenerationExecutionHooks,
): Promise<GenerateImageResult> {
    if (!token) return { success: false, error: 'API 토큰이 필요합니다' }

    try {
        // Adapt and encode Vibe references BEFORE acquiring the generation gate ticket.
        const adapted = await adaptGenerationParams(token, params, 'msgpack', signal)
        const payload = buildGenerateImagePayload(adapted.request, adapted.buildOptions)
        const sentPayload = JSON.stringify(payload)

        return await getNaiRequestGate().runWithTicket<GenerateImageResult>(
            {
                kind: 'generate-stream',
                model: adapted.request.model,
                signal,
            },
            async (ticket, leaseSignal) => {
                const operation = naiOperationMonitor.start({
                    operation: 'nai.generate-stream',
                    stage: 'payload',
                    prompt: params.prompt,
                })
                try {
                    const response = await getRuntimeNaiTransport().request({
                        endpoint: 'stream',
                        token,
                        payload: sentPayload,
                        signal: leaseSignal,
                        timeoutMs: NAI_STREAM_TIMEOUT_MS,
                        ticket,
                        onStage: observeTransportStage(operation),
                        faultInjector,
                        observer: hooks?.observer,
                    })

                    if (!response.ok) {
                        const errorText = await response.text()
                        throw new NovelAIHttpError(response.status, errorText, response.headers.get('Retry-After'), response.headers.get('x-correlation-id'))
                    }
                    if (!response.body) {
                        return {
                            result: { success: false, error: '스트리밍 응답 없음' },
                            outcome: { status: 'ok' as const, httpStatus: response.status },
                        }
                    }

                    let lastStepShown = -1
                    const totalSteps = params.steps || 28
                    const sentPayloadSummary = makeSentPayloadSummary(sentPayload)
                    let decodeStarted = false
                    const imageData = await readNaiImageStream(response.body, {
                        onEvent: event => {
                            if (!decodeStarted) {
                                decodeStarted = true
                                operation.stageStart('decode')
                            }
                            operation.heartbeat('streaming-progress')
                            if (typeof event.stepIx === 'number') {
                                const progress = Math.round((event.stepIx / totalSteps) * 100)
                                if (event.eventType === 'intermediate' && event.imageBase64 && event.stepIx > lastStepShown + 1) {
                                    lastStepShown = event.stepIx
                                    onProgress?.(progress, event.imageBase64)
                                } else if (event.eventType === 'intermediate') {
                                    onProgress?.(progress)
                                }
                            }
                            if (event.eventType === 'final') onProgress?.(100, event.imageBase64)
                        },
                    }, leaseSignal)

                    return {
                        result: {
                            success: true,
                            imageData: taggedImage(imageData, { ...params, sentPayloadSummary }),
                            encodedVibes: adapted.encodedVibes,
                            sentPayloadSummary,
                        },
                        outcome: { status: 'ok' as const, httpStatus: response.status },
                    }
                } finally {
                    operation.finish()
                }
            },
        )
    } catch (error) {
        if (error instanceof NovelAIHttpError) throw error
        const event = reportDiagnostic(error, {
            operation: 'nai.generate-stream',
            stage: isAbortError(error) ? 'cancelled' : isTimeoutError(error) ? 'timeout' : 'stream',
            prompt: params.prompt,
            cancelled: isAbortError(error),
            timeout: isTimeoutError(error),
        })
        if (hooks?.errorMode === 'throw') throw error
        return {
            success: false,
            error: error instanceof NovelAiModelCapabilityError ? error.message : event.userSummary,
            ...(isAbortError(error) ? { termination: 'cancelled' as const } : {}),
            ...(isTimeoutError(error) ? { termination: 'timeout' as const } : {}),
        }
    }
}

async function augmentViaGate(
    token: string,
    imageBase64: string,
    width: number,
    height: number,
    reqType: string,
    defry?: number,
    prompt?: string,
    signal?: AbortSignal,
    estimatedAnlas?: number,
): Promise<readonly ExtractedZipImage[]> {
    const rawBase64 = stripBase64Header(imageBase64)
    const payload: Record<string, unknown> = {
        image: 'image',
        width,
        height,
        req_type: reqType,
    }
    if (reqType === 'colorize' || reqType === 'emotion') {
        payload.defry = defry ?? 0
        payload.prompt = prompt || ''
    }

    return getNaiRequestGate().runWithTicket(
        {
            kind: 'augment',
            model: reqType,
            ...(estimatedAnlas === undefined ? {} : { estimatedAnlas }),
            signal,
        },
        async (ticket, leaseSignal) => {
            const response = await getRuntimeNaiTransport().request({
                endpoint: 'augment',
                token,
                payload: JSON.stringify(payload),
                imageBase64: rawBase64,
                timeoutMs: NAI_STANDARD_TIMEOUT_MS,
                ticket,
                signal: leaseSignal,
            })

            if (!response.ok) {
                const errorText = await response.text()
                throw new NovelAIHttpError(response.status, errorText, response.headers.get('Retry-After'), response.headers.get('x-correlation-id'))
            }
            const buffer = await response.arrayBuffer()
            const images = reqType === 'bg-removal'
                ? await allZipEntriesBase64(buffer, 'ZIP 파일이 비어있습니다')
                : [{ name: 'image_0.png', base64: await firstZipEntryBase64(buffer, 'ZIP 파일이 비어있습니다') }]
            return {
                result: images,
                outcome: { status: 'ok' as const, httpStatus: response.status },
            }
        },
    )
}

export async function augmentImage(
    token: string,
    imageBase64: string,
    width: number,
    height: number,
    reqType: string,
    defry?: number,
    prompt?: string,
    signal?: AbortSignal,
    estimatedAnlas?: number,
): Promise<{
    success: boolean
    imageData?: string
    images?: readonly ExtractedZipImage[]
    httpStatus?: number
    error?: string
}> {
    try {
        const images = await augmentViaGate(
            token,
            imageBase64,
            width,
            height,
            reqType,
            defry,
            prompt,
            signal,
            estimatedAnlas,
        )
        return {
            success: true,
            imageData: images[0]?.base64,
            images,
        }
    } catch (error) {
        const event = reportDiagnostic(error, { operation: 'nai.augment', stage: 'request', prompt })
        return {
            success: false,
            ...(error instanceof NovelAIHttpError ? { httpStatus: error.status } : {}),
            error: event.userSummary,
        }
    }
}

export async function upscaleImage(
    token: string,
    imageBase64: string,
    width: number,
    height: number,
    signal?: AbortSignal,
    estimatedAnlas?: number,
    beforeDispatch?: () => Promise<boolean>,
): Promise<{ success: boolean; imageData?: string; httpStatus?: number; notDispatched?: boolean; error?: string }> {
    try {
        if (width * height > 3_145_728) {
            return { success: false, notDispatched: true, error: '업스케일 입력 이미지는 3MP 이하만 지원합니다.' }
        }
        if (imageBase64.startsWith('data:') && !imageBase64.startsWith('data:image/png;base64,')) {
            return { success: false, notDispatched: true, error: '업스케일 입력은 PNG 이미지만 지원합니다.' }
        }

        const rawBase64 = stripBase64Header(imageBase64)
        const payload = JSON.stringify({
            image: 'image',
            model: 'nai-diffusion-5-curated',
            declared_blur_sigma: 0,
        })

        const imageData = await getNaiRequestGate().runWithTicket(
            {
                kind: 'upscale',
                model: 'nai-diffusion-5-curated',
                ...(estimatedAnlas === undefined ? {} : { estimatedAnlas }),
                signal,
            },
            async (ticket, leaseSignal) => {
                if (beforeDispatch !== undefined && !await beforeDispatch()) {
                    throw new NaiTransportBusyError('업스케일 요청이 전송 전에 취소되었습니다.')
                }
                const response = await getRuntimeNaiTransport().request({
                    endpoint: 'upscale',
                    token,
                    payload,
                    imageBase64: rawBase64,
                    timeoutMs: NAI_STANDARD_TIMEOUT_MS,
                    ticket,
                    signal: leaseSignal,
                })

                if (!response.ok) {
                    const errorText = await response.text()
                    throw new NovelAIHttpError(response.status, errorText, response.headers.get('Retry-After'), response.headers.get('x-correlation-id'))
                }

                return {
                    result: await firstZipEntryBase64(
                        await response.arrayBuffer(),
                        '업스케일 응답에 image*.png 파일이 없습니다.',
                        true,
                    ),
                    outcome: { status: 'ok' as const, httpStatus: response.status },
                }
            },
        )

        return {
            success: true,
            imageData,
        }
    } catch (error) {
        const event = reportDiagnostic(error, { operation: 'nai.upscale', stage: 'request' })
        const notDispatched = error instanceof NaiTransportBusyError || error instanceof NaiGateWaitCancelledError
        return {
            success: false,
            ...(error instanceof NovelAIHttpError ? { httpStatus: error.status } : {}),
            ...(notDispatched ? { notDispatched: true } : {}),
            error: event.userSummary,
        }
    }
}

export interface RemoteSuggestedTagItem {
    readonly tag: string
    readonly count: number
    readonly confidence?: number
}

const SUGGEST_TAGS_TIMEOUT_MS = 3_000
const SUGGEST_TAGS_BACKOFF_MS = 30_000
let suggestTagsBackoffUntil = 0
let suggestTagsDegraded = false
let suggestTagsUnavailableReported = false
let suggestTagsAuthReported = false
const suggestTagsListeners = new Set<() => void>()

function emitSuggestTagsStatus(): void {
    for (const listener of suggestTagsListeners) {
        try { listener() } catch { /* isolate */ }
    }
}

export function isSuggestTagsDegraded(): boolean {
    return suggestTagsDegraded
}

export function subscribeSuggestTagsStatus(listener: () => void): () => void {
    suggestTagsListeners.add(listener)
    return () => { suggestTagsListeners.delete(listener) }
}

/** Resets remote suggest-tags backoff & degraded state (intended for tests). */
export function resetSuggestTagsBackoff(): void {
    suggestTagsBackoffUntil = 0
    suggestTagsDegraded = false
    suggestTagsUnavailableReported = false
    suggestTagsAuthReported = false
    emitSuggestTagsStatus()
}

function reportSuggestTagsFailureOnce(error: unknown, httpStatus?: number, correlationId?: string | null): void {
    const isAuth = httpStatus === 401 || httpStatus === 403
    if (isAuth) {
        if (suggestTagsAuthReported) return
        suggestTagsAuthReported = true
    } else {
        if (!suggestTagsDegraded) {
            suggestTagsDegraded = true
            emitSuggestTagsStatus()
        }
        if (suggestTagsUnavailableReported) return
        suggestTagsUnavailableReported = true
    }
    try {
        reportDiagnostic(error, {
            operation: 'nai.suggest-tags',
            stage: 'fetch',
            category: isAuth ? 'auth' : 'network',
            code: isAuth ? 'AUTH_UNAUTHORIZED' : 'SUGGEST_TAGS_UNAVAILABLE',
            severity: 'warning',
            ...(httpStatus === undefined ? {} : { httpStatus }),
            ...(correlationId ? { correlationId } : {}),
        })
    } catch {
        // Diagnostic recording must never cause live prompt autocomplete to throw.
    }
}

/**
 * Calls NovelAI's read-only `suggest-tags` endpoint without acquiring the
 * generation request gate, so live typing never competes with generation.
 */
export async function fetchSuggestedTags(options: {
    readonly model: string
    readonly prompt: string
    readonly token?: string | null
    readonly lang?: string
    readonly signal?: AbortSignal
    readonly fetchImpl?: typeof fetch
}): Promise<readonly RemoteSuggestedTagItem[]> {
    const query = options.prompt.trim()
    if (query.length < 2) return []
    if (Date.now() < suggestTagsBackoffUntil) return []

    const url = new URL(NAI_ENDPOINTS.suggestTags)
    url.searchParams.set('model', options.model)
    url.searchParams.set('prompt', query)
    url.searchParams.set('lang', options.lang ?? 'en')

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
    }, SUGGEST_TAGS_TIMEOUT_MS)
    const onExternalAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
        const headers: Record<string, string> = {
            Accept: 'application/json',
        }
        const trimmedToken = options.token?.trim()
        if (trimmedToken) {
            headers.Authorization = `Bearer ${trimmedToken}`
        }
        const fetchFn = options.fetchImpl ?? getNaiReadOnlyFetch()
        const response = await fetchFn(url.toString(), {
            method: 'GET',
            headers,
            signal: controller.signal,
        })
        const correlationId = sanitizeCorrelationId(response.headers.get('x-correlation-id'))
        if (response.status === 401 || response.status === 403) {
            suggestTagsBackoffUntil = Date.now() + SUGGEST_TAGS_BACKOFF_MS
            reportSuggestTagsFailureOnce(
                new NovelAIHttpError(response.status, '', response.headers.get('Retry-After'), correlationId),
                response.status,
                correlationId,
            )
            return []
        }
        if (response.status === 429 || response.status >= 500) {
            suggestTagsBackoffUntil = Date.now() + SUGGEST_TAGS_BACKOFF_MS
            reportSuggestTagsFailureOnce(
                new NovelAIHttpError(response.status, '', response.headers.get('Retry-After'), correlationId),
                response.status,
                correlationId,
            )
            return []
        }
        // Prompt-specific 4xx (e.g. 400/404) should NOT mark remote autocomplete globally degraded.
        if (!response.ok) return []
        const data = (await response.json()) as {
            readonly tags?: ReadonlyArray<{ readonly tag?: unknown; readonly count?: unknown; readonly confidence?: unknown }>
        }
        if (suggestTagsDegraded || suggestTagsUnavailableReported || suggestTagsAuthReported) {
            suggestTagsDegraded = false
            suggestTagsUnavailableReported = false
            suggestTagsAuthReported = false
            emitSuggestTagsStatus()
        }
        if (!Array.isArray(data?.tags)) return []
        const out: RemoteSuggestedTagItem[] = []
        for (const item of data.tags) {
            if (typeof item?.tag !== 'string' || !item.tag.trim()) continue
            out.push({
                tag: item.tag.trim(),
                count: typeof item.count === 'number' && Number.isFinite(item.count) ? item.count : 0,
                ...(typeof item.confidence === 'number' && Number.isFinite(item.confidence)
                    ? { confidence: item.confidence }
                    : {}),
            })
        }
        return out
    } catch (error) {
        // External abort from typing/unmount is normal cancellation, never an error.
        if (options.signal?.aborted && !timedOut) return []
        suggestTagsBackoffUntil = Date.now() + SUGGEST_TAGS_BACKOFF_MS
        reportSuggestTagsFailureOnce(
            timedOut ? new Error('suggest-tags request timed out') : error,
        )
        return []
    } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onExternalAbort)
    }
}
