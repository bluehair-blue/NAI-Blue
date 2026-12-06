import {
    DIAGNOSTIC_SCHEMA_VERSION,
    type DiagnosticBreadcrumb,
    type DiagnosticCategory,
    type DiagnosticContext,
    type DiagnosticEvent,
    type DiagnosticEventInput,
    type DiagnosticSeverity,
} from '@/domain/diagnostics/types'
import {
    resolveErrorGuidance,
    sanitizeCorrelationId,
    type ErrorGuidance,
} from '@/domain/diagnostics/error-guidance'
import {
    PersistenceFault,
    type PersistenceCriticality,
} from '@/domain/persistence/fault'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'
import {
    redactDiagnosticText,
    redactProviderResponseBody,
    redactedCauseChain,
    summarizePrompt,
} from './redactor'
import { persistDiagnosticEvent } from './exporter'

export type { DiagnosticCategory, DiagnosticContext, DiagnosticEvent, DiagnosticSeverity }

const BREADCRUMB_LIMIT = 20
const breadcrumbs: DiagnosticBreadcrumb[] = []
const reportedErrorObjects = new WeakMap<object, DiagnosticEvent>()

type ErrorShape = Error & {
    status?: unknown
    httpStatus?: unknown
    responseBody?: unknown
    correlationId?: unknown
    phase?: unknown
    retryable?: unknown
}

function nowIso(): string {
    return new Date().toISOString()
}

function appVersion(): string {
    return import.meta.env.VITE_APP_VERSION ?? '2.9.1'
}

function runtimePlatform(): { platform: string, architecture: string } {
    const navigatorValue = globalThis.navigator
    return {
        platform: navigatorValue?.platform || 'unknown',
        architecture: navigatorValue?.userAgent || 'unknown',
    }
}

function eventId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `diagnostic-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function asIso(value: Date | string | undefined): string | undefined {
    if (value === undefined) return undefined
    const parsed = value instanceof Date ? value : new Date(value)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()
}

function httpStatus(error: unknown, context: DiagnosticContext): number | undefined {
    if (context.httpStatus !== undefined) return context.httpStatus
    const shape = error as ErrorShape | null
    const status = shape?.status ?? shape?.httpStatus
    return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

function extractCorrelationId(
    error: unknown,
    context: DiagnosticContext,
    status: number | undefined,
): string | undefined {
    const fromError = sanitizeCorrelationId((error as ErrorShape | null)?.correlationId as string | null | undefined)
    if (fromError) return fromError
    if (context.correlationId === undefined) return undefined
    // Apply strict x-correlation-id header sanitization when HTTP status is present;
    // preserve non-HTTP app-internal correlation IDs via redaction instead of dropping them.
    if (status !== undefined) {
        return sanitizeCorrelationId(context.correlationId) ?? undefined
    }
    const trimmed = context.correlationId.trim()
    return trimmed.length > 0 ? trimmed : undefined
}

function errorName(error: unknown): string {
    return error instanceof Error ? error.name : ''
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

function hasOperation(context: DiagnosticContext, value: string): boolean {
    return context.operation.toLowerCase().includes(value)
}

const DISK_FULL_RE = /(?:enospc|disk\s*full|no\s+space\s+left|os\s+error\s+112\b|공간이\s*부족|용량이\s*부족)/i
const PERMISSION_DENIED_RE = /(?:eacces|eperm|permission\s+denied|access\s+is\s+denied|os\s+error\s+5\b|액세스가\s*거부|쓰기\s*권한)/i
const FOLDER_MISSING_RE = /(?:enoent|os\s+error\s+2\b|os\s+error\s+3\b|no\s+such\s+file|directory\s+not\s+found|folder\s+missing|지정된\s*(?:경로|파일)를\s*찾을\s*수\s*없|폴더를\s*찾을\s*수\s*없)/i
const LOCAL_IO_GENERIC_RE = /(?:write\s+failed|read\s+failed|output\s+writer|fs\s+error|io\s+error)/i

function classifyCategory(error: unknown, context: DiagnosticContext, status: number | undefined): DiagnosticCategory {
    if (context.category !== undefined) return context.category
    const msg = errorMessage(error)
    if (hasOperation(context, 'migration') || hasOperation(context, 'persistence') || /(?:indexeddb|localstorage|database)/i.test(msg)) return 'persistence'
    if (context.cancelled || errorName(error) === 'AbortError' || /(?:request aborted|operation aborted|cancelled|취소)/i.test(msg)) return 'cancelled'
    if (context.timeout || /(?:deadline exceeded|timed?\s*out)/i.test(msg)) return 'timeout'
    if (context.stalled || /(?:stalled|no progress heartbeat)/i.test(msg)) return 'stalled'

    if (hasOperation(context, 'r2')) {
        if (status === 401 || status === 403 || /(?:credential|auth|access denied|forbidden)/i.test(msg)) return 'r2_auth'
        if (status === 409 || /(?:conflict|already exists)/i.test(msg)) return 'r2_conflict'
        return 'r2_upload'
    }
    if (hasOperation(context, 'sync')) return 'sync'
    if (errorName(error) === 'OutputWriterError') return 'local_io'

    // Evaluate explicit HTTP response statuses before generic message regexes so a 403/404/5xx
    // provider body containing phrases like "access denied" or "no such file" never misclassifies as local_io.
    if (status === 400) return 'invalid_request'
    if (status === 401 || status === 403) return 'auth'
    if (status === 402) return 'insufficient_anlas'
    if (status === 409) return 'concurrent_generation'
    if (status === 429) return 'rate_limit'
    if (status !== undefined && status >= 500) return 'novelai_api'

    if (
        DISK_FULL_RE.test(msg)
        || PERMISSION_DENIED_RE.test(msg)
        || FOLDER_MISSING_RE.test(msg)
        || hasOperation(context, 'output')
        || hasOperation(context, 'folder.scan')
        || LOCAL_IO_GENERIC_RE.test(msg)
    ) {
        return 'local_io'
    }
    if (/(?:invalid zip|zip file|archive|decode response|msgpack)/i.test(msg)) return 'response_decode'
    if (hasOperation(context, 'metadata') || /(?:canvas|thumbnail|image decode|image processing|png chunk|stealth metadata|invalid png)/i.test(msg)) {
        return 'image_processing'
    }
    if (/(?:api\s*token.*(?:missing|required|invalid|not\s+configured|not\s+set)|토큰이\s*(?:없|등록되지)|인증\s*토큰)/i.test(msg)) return 'auth'
    if (/(?:enotfound|eai_again|dns|network|fetch failed|connection reset|socket|offline)/i.test(msg)) return 'network'
    return 'unknown'
}

const categoryDefaults: Record<DiagnosticCategory, { code: string, severity: DiagnosticSeverity, recoverable: boolean }> = {
    auth: { code: 'AUTH_UNAUTHORIZED', severity: 'error', recoverable: true },
    network: { code: 'NETWORK_UNAVAILABLE', severity: 'warning', recoverable: true },
    rate_limit: { code: 'RATE_LIMITED', severity: 'warning', recoverable: true },
    invalid_request: { code: 'NOVELAI_INVALID_REQUEST', severity: 'error', recoverable: true },
    insufficient_anlas: { code: 'NOVELAI_INSUFFICIENT_ANLAS', severity: 'error', recoverable: true },
    concurrent_generation: { code: 'NOVELAI_CONCURRENT_GENERATION', severity: 'warning', recoverable: true },
    novelai_api: { code: 'NOVELAI_API_FAILURE', severity: 'error', recoverable: true },
    response_decode: { code: 'RESPONSE_DECODE_FAILED', severity: 'error', recoverable: true },
    image_processing: { code: 'IMAGE_PROCESSING_FAILED', severity: 'error', recoverable: true },
    local_io: { code: 'LOCAL_IO_FAILED', severity: 'error', recoverable: true },
    persistence: { code: 'PERSISTENCE_FAILED', severity: 'fatal', recoverable: false },
    r2_auth: { code: 'R2_AUTH_FAILED', severity: 'error', recoverable: true },
    r2_upload: { code: 'R2_UPLOAD_FAILED', severity: 'error', recoverable: true },
    r2_conflict: { code: 'R2_CONFLICT', severity: 'warning', recoverable: true },
    sync: { code: 'SYNC_FAILED', severity: 'warning', recoverable: true },
    cancelled: { code: 'OPERATION_CANCELLED', severity: 'info', recoverable: true },
    timeout: { code: 'OPERATION_TIMEOUT', severity: 'error', recoverable: true },
    stalled: { code: 'OPERATION_STALLED', severity: 'warning', recoverable: true },
    unknown: { code: 'UNKNOWN_FAILURE', severity: 'error', recoverable: true },
}

/**
 * Deterministic sub-code refinement (priority: disk full > permission denied >
 * missing folder > metadata parse > suggest-tags > migration > category default).
 */
function resolveRefinedCode(
    error: unknown,
    context: DiagnosticContext,
    category: DiagnosticCategory,
): string {
    if (context.code) return context.code
    const msg = errorMessage(error)
    if (category === 'local_io') {
        if (DISK_FULL_RE.test(msg)) return 'LOCAL_IO_DISK_FULL'
        if (PERMISSION_DENIED_RE.test(msg)) return 'LOCAL_IO_PERMISSION_DENIED'
        if (FOLDER_MISSING_RE.test(msg)) return 'LOCAL_IO_FOLDER_MISSING'
    }
    if (category === 'image_processing' && hasOperation(context, 'metadata')) {
        return 'METADATA_PARSE_FAILED'
    }
    if (hasOperation(context, 'suggest-tags') && category !== 'auth') {
        return 'SUGGEST_TAGS_UNAVAILABLE'
    }
    if (category === 'persistence' && hasOperation(context, 'migration')) {
        return 'MIGRATION_FAILED'
    }
    return categoryDefaults[category].code
}

export function addDiagnosticBreadcrumb(
    operation: string,
    stage: string,
    message?: string,
): void {
    breadcrumbs.push({
        occurredAt: nowIso(),
        operation: redactDiagnosticText(operation),
        stage: redactDiagnosticText(stage),
        ...(message === undefined ? {} : { message: redactDiagnosticText(message) }),
    })
    if (breadcrumbs.length > BREADCRUMB_LIMIT) breadcrumbs.splice(0, breadcrumbs.length - BREADCRUMB_LIMIT)
}

export function recentDiagnosticBreadcrumbs(): DiagnosticBreadcrumb[] {
    return breadcrumbs.map(item => ({ ...item }))
}

export function createDiagnosticEvent(input: DiagnosticEventInput): DiagnosticEvent {
    const occurredAt = nowIso()
    const startedAt = asIso(input.startedAt)
    const startedMs = startedAt === undefined ? undefined : new Date(startedAt).getTime()
    const derivedElapsed = startedMs === undefined ? undefined : Math.max(0, new Date(occurredAt).getTime() - startedMs)
    const runtime = runtimePlatform()
    const cause = redactedCauseChain(input.cause)
    const sanitizedCorrelationId = input.httpStatus !== undefined
        ? sanitizeCorrelationId(input.correlationId)
        : (input.correlationId?.trim() || null)

    return {
        schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
        eventId: eventId(),
        occurredAt,
        appVersion: appVersion(),
        platform: runtime.platform,
        architecture: runtime.architecture,
        severity: input.severity,
        code: input.code,
        category: input.category,
        operation: redactDiagnosticText(input.operation),
        stage: redactDiagnosticText(input.stage ?? 'unknown'),
        ...(sanitizedCorrelationId === null ? {} : { correlationId: redactDiagnosticText(sanitizedCorrelationId) }),
        ...(input.userActionId === undefined ? {} : { userActionId: redactDiagnosticText(input.userActionId) }),
        ...(input.jobId === undefined ? {} : { jobId: redactDiagnosticText(input.jobId) }),
        ...(input.sceneId === undefined ? {} : { sceneId: redactDiagnosticText(input.sceneId) }),
        ...(input.attemptId === undefined ? {} : { attemptId: redactDiagnosticText(input.attemptId) }),
        ...(input.httpStatus === undefined ? {} : { httpStatus: input.httpStatus }),
        ...(input.providerRequestId === undefined ? {} : { providerRequestId: redactDiagnosticText(input.providerRequestId) }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(input.elapsedMs ?? derivedElapsed) === undefined ? {} : { elapsedMs: input.elapsedMs ?? derivedElapsed },
        ...(asIso(input.lastProgressAt) === undefined ? {} : { lastProgressAt: asIso(input.lastProgressAt) }),
        ...(input.retryAttempt === undefined ? {} : { retryAttempt: input.retryAttempt }),
        ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
        cancelled: input.cancelled ?? false,
        timeout: input.timeout ?? false,
        stalled: input.stalled ?? false,
        recoverable: input.recoverable ?? true,
        userSummary: redactDiagnosticText(input.userSummary),
        recommendedAction: redactDiagnosticText(input.recommendedAction ?? '잠시 후 다시 시도해 주세요.'),
        ...(input.prompt === undefined ? {} : { prompt: summarizePrompt(input.prompt) }),
        redactedDeveloperMessage: redactDiagnosticText(input.developerMessage ?? 'No developer message provided.'),
        redactedCauseChain: cause,
        recentBreadcrumbs: recentDiagnosticBreadcrumbs(),
    }
}

export function diagnoseError(error: unknown, context: DiagnosticContext): DiagnosticEvent {
    const status = httpStatus(error, context)
    const category = classifyCategory(error, context, status)
    const defaults = categoryDefaults[category]
    const code = resolveRefinedCode(error, context, category)
    const guidance = resolveErrorGuidance({ category, code, operation: context.operation })
    const correlationId = extractCorrelationId(error, context, status)
    const shape = error as ErrorShape
    const providerBody = typeof shape?.responseBody === 'string'
        ? redactProviderResponseBody(shape.responseBody)
        : undefined
    const phase = typeof shape?.phase === 'string' ? shape.phase : context.stage
    const developerMessage = providerBody === undefined
        ? errorMessage(error)
        : `${errorName(error) || 'ProviderError'} (${status ?? 'unknown'}): ${providerBody}`

    return createDiagnosticEvent({
        ...context,
        category,
        code,
        severity: context.severity ?? (context.fatal ? 'fatal' : defaults.severity),
        userSummary: guidance.title,
        recommendedAction: guidance.steps[0]?.text ?? guidance.cause,
        developerMessage,
        cause: error,
        ...(correlationId === undefined ? {} : { correlationId }),
        ...(status === undefined ? {} : { httpStatus: status }),
        ...(phase === undefined ? {} : { stage: phase }),
        cancelled: context.cancelled ?? category === 'cancelled',
        timeout: context.timeout ?? category === 'timeout',
        stalled: context.stalled ?? category === 'stalled',
        recoverable: context.recoverable ?? defaults.recoverable,
    })
}

/**
 * Pure read-only helper for UI catch blocks: returns structured Korean guidance
 * without double-recording to the diagnostic store or triggering a duplicate toast.
 */
export function getSafeErrorGuidance(
    error: unknown,
    context: DiagnosticContext,
): { readonly event: DiagnosticEvent; readonly guidance: ErrorGuidance } {
    const event = diagnoseError(error, context)
    return { event, guidance: resolveErrorGuidance(event) }
}

/** Records only the already-redacted event in memory and production diagnostics logging. */
export function reportDiagnostic(error: unknown, context: DiagnosticContext): DiagnosticEvent {
    if (error && typeof error === 'object') {
        const existing = reportedErrorObjects.get(error)
        // Reuse prior event unless caller is upgrading severity to fatal.
        if (existing && !(context.fatal === true && existing.severity !== 'fatal')) {
            return existing
        }
    }
    // Preserve the typed persistence code when a startup/background boundary
    // catches and re-reports a DB fault. Generic PERSISTENCE_FAILED hides the
    // affected operation/key and makes one timeout look like a new failure.
    if (error instanceof PersistenceFault && (context.category === undefined || context.category === 'persistence')) {
        const persistedEvent = reportPersistenceFault(error, {
            operation: context.operation,
            stage: context.stage,
            criticality: error.criticality,
            fatal: context.fatal,
        })
        reportedErrorObjects.set(error, persistedEvent)
        return persistedEvent
    }
    const recorded = recordDiagnosticEvent(diagnoseError(error, context))
    if (error && typeof error === 'object') {
        reportedErrorObjects.set(error, recorded)
    }
    return recorded
}

export interface PersistenceDiagnosticContext {
    operation?: string
    stage?: string
    criticality?: PersistenceCriticality
    fatal?: boolean
}

/** Converts a typed persistence failure into the one redacted DiagnosticEvent projection. */
export function diagnosePersistenceFault(
    fault: PersistenceFault,
    context: PersistenceDiagnosticContext = {},
): DiagnosticEvent {
    const criticality = context.criticality ?? fault.criticality
    return diagnoseError(fault, {
        operation: context.operation ?? fault.operation,
        stage: context.stage ?? fault.kind,
        category: 'persistence',
        code: fault.code,
        severity: context.fatal === false || criticality === 'best-effort' ? 'warning' : 'fatal',
        recoverable: true,
        fatal: context.fatal ?? criticality === 'critical',
    })
}

export function reportPersistenceFault(
    fault: PersistenceFault,
    context: PersistenceDiagnosticContext = {},
): DiagnosticEvent {
    return recordDiagnosticEvent(diagnosePersistenceFault(fault, context))
}

/** Stores and writes a pre-built event after the same redaction boundary. */
export function recordDiagnosticEvent(event: DiagnosticEvent): DiagnosticEvent {
    useDiagnosticsStore.getState().record(event)
    persistDiagnosticEvent(event)
    return event
}

export function diagnosticPromptSummary(prompt: string | undefined) {
    return prompt === undefined ? undefined : summarizePrompt(prompt)
}
