/**
 * DEV / QA-build-only fault injection harness for Phase 12 error guidance verification.
 *
 * Strictly imported dynamically behind compile-time `import.meta.env.DEV || import.meta.env.VITE_NAI_BLUE_QA === '1'`
 * so production `npm run build` completely tree-shakes this module out of `dist/`.
 * Zero paid NovelAI API requests are ever made.
 */

import type { DiagnosticEvent } from '@/domain/diagnostics/types'
import type { ProductionErrorKind } from '@/domain/production/types'
import { NovelAIHttpError } from '@/services/novelai-types'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { getProductionScheduler } from '@/services/production/production-runtime'
import { smartToolsRuntime } from '@/services/smart-tools-runtime'
import { useDiagnosticsStore } from '@/stores/diagnostics-store'

export type QaFaultScenarioId =
    | 'auth-401'
    | 'anlas-402'
    | 'concurrent-409'
    | 'rate-limit-429'
    | 'server-500'
    | 'bad-request-400'
    | 'network-offline'
    | 'timeout'
    | 'folder-permission'
    | 'folder-missing'
    | 'disk-full'
    | 'metadata-parse'
    | 'r2-upload'
    | 'suggest-tags-offline'
    | 'migration-failed'

export interface QaFaultScenarioSpec {
    readonly id: QaFaultScenarioId
    readonly label: string
    readonly productionErrorKind?: ProductionErrorKind
    readonly inject: () => DiagnosticEvent
}

export const QA_FAULT_SCENARIOS: readonly QaFaultScenarioSpec[] = [
    {
        id: 'auth-401',
        label: '인증 실패 (401)',
        productionErrorKind: 'authentication',
        inject: () => reportDiagnostic(new NovelAIHttpError(401, 'Unauthorized: invalid API token'), {
            operation: 'nai.generate',
            stage: 'request',
            httpStatus: 401,
        }),
    },
    {
        id: 'anlas-402',
        label: 'Anlas 잔액 부족 (402)',
        productionErrorKind: 'insufficient-anlas',
        inject: () => reportDiagnostic(new NovelAIHttpError(402, 'Insufficient Anlas balance'), {
            operation: 'nai.generate',
            stage: 'request',
            httpStatus: 402,
        }),
    },
    {
        id: 'concurrent-409',
        label: '동시 생성 충돌 (409)',
        productionErrorKind: 'concurrent-generation',
        inject: () => reportDiagnostic(new NovelAIHttpError(409, 'Concurrent generation locked'), {
            operation: 'nai.generate',
            stage: 'request',
            httpStatus: 409,
        }),
    },
    {
        id: 'rate-limit-429',
        label: '요청 과다 (429)',
        productionErrorKind: 'rate-limited',
        inject: () => reportDiagnostic(new NovelAIHttpError(429, 'Too Many Requests'), {
            operation: 'nai.generate',
            stage: 'request',
            httpStatus: 429,
        }),
    },
    {
        id: 'server-500',
        label: '서버 오류 (500 + x-correlation-id)',
        productionErrorKind: 'transient',
        inject: () => reportDiagnostic(
            new NovelAIHttpError(500, 'Internal Server Error', undefined, 'corr-qa-500-9f3a2c'),
            {
                operation: 'nai.generate',
                stage: 'request',
                httpStatus: 500,
                correlationId: 'corr-qa-500-9f3a2c',
            },
        ),
    },
    {
        id: 'bad-request-400',
        label: '잘못된 요청 (400)',
        productionErrorKind: 'compatibility',
        inject: () => reportDiagnostic(new NovelAIHttpError(400, 'Invalid resolution/model combination'), {
            operation: 'nai.generate',
            stage: 'request',
            httpStatus: 400,
        }),
    },
    {
        id: 'network-offline',
        label: '네트워크 끊김',
        productionErrorKind: 'network',
        inject: () => reportDiagnostic(new TypeError('Failed to fetch'), {
            operation: 'nai.generate',
            stage: 'network',
            category: 'network',
        }),
    },
    {
        id: 'timeout',
        label: '응답 시간 초과',
        productionErrorKind: 'timeout',
        inject: () => reportDiagnostic(new Error('Request timed out after 90000ms'), {
            operation: 'nai.generate',
            stage: 'timeout',
            category: 'timeout',
        }),
    },
    {
        id: 'folder-permission',
        label: '저장 폴더 권한 없음',
        productionErrorKind: 'local-io',
        inject: () => reportDiagnostic(new Error('Access is denied. (os error 5)'), {
            operation: 'output.write',
            stage: 'write-file',
            category: 'local_io',
        }),
    },
    {
        id: 'folder-missing',
        label: '저장 폴더 없음',
        productionErrorKind: 'local-io',
        inject: () => reportDiagnostic(new Error('The system cannot find the path specified. (os error 3)'), {
            operation: 'output.write',
            stage: 'ensure-dir',
            category: 'local_io',
        }),
    },
    {
        id: 'disk-full',
        label: '디스크 공간 부족',
        productionErrorKind: 'local-io',
        inject: () => reportDiagnostic(new Error('There is not enough space on the disk. (os error 112)'), {
            operation: 'output.write',
            stage: 'write-file',
            category: 'local_io',
        }),
    },
    {
        id: 'metadata-parse',
        label: '메타데이터 읽기 실패',
        inject: () => reportDiagnostic(new Error('PNG chunk signature mismatch'), {
            operation: 'metadata.parse',
            stage: 'decode',
            category: 'image_processing',
            code: 'METADATA_PARSE_FAILED',
        }),
    },
    {
        id: 'r2-upload',
        label: 'R2 업로드 실패',
        inject: () => reportDiagnostic(new Error('R2 PutObject failed due to network interruption'), {
            operation: 'r2.upload',
            stage: 'put-object',
            category: 'r2_upload',
        }),
    },
    {
        id: 'suggest-tags-offline',
        label: '원격 태그 자동완성 연결 실패',
        inject: () => reportDiagnostic(new Error('suggest-tags endpoint unreachable'), {
            operation: 'nai.suggest-tags',
            stage: 'fetch',
            category: 'network',
            code: 'SUGGEST_TAGS_UNAVAILABLE',
            severity: 'warning',
        }),
    },
    {
        id: 'migration-failed',
        label: '데이터 마이그레이션 실패',
        inject: () => reportDiagnostic(new Error('IndexedDB schema migration rolled back'), {
            operation: 'startup.workbench-migration',
            stage: 'migrate',
            category: 'persistence',
            code: 'MIGRATION_FAILED',
        }),
    },
]

export function injectQaFaultScenario(
    scenarioId: QaFaultScenarioId,
    options?: {
        readonly backendMode?: 'real' | 'mock'
        readonly projectToQueue?: boolean
        readonly projectToTools?: boolean
    },
): DiagnosticEvent | null {
    const spec = QA_FAULT_SCENARIOS.find(item => item.id === scenarioId)
    if (!spec) return null
    const event = spec.inject()
    useDiagnosticsStore.getState().selectEvent(event.eventId)

    if (options?.projectToQueue && options.backendMode === 'mock' && spec.productionErrorKind) {
        const scheduler = getProductionScheduler('mock')
        const ctx = scheduler.getSnapshot().plan.jobs[0]
        const sceneId = ctx?.sceneId ?? 'scene-1'
        scheduler.recordPairDiagnosticFailure({
            sceneId,
            characterId: null,
            errorKind: spec.productionErrorKind,
            message: event.userSummary,
            diagnosticEventId: event.eventId,
            diagnosticCode: event.code,
            httpStatus: event.httpStatus ?? null,
            correlationId: event.correlationId ?? null,
        })
    }

    if (options?.projectToTools) {
        smartToolsRuntime.setLastDiagnostic(event)
    }

    return event
}

export function injectAllQaFaultScenarios(): readonly DiagnosticEvent[] {
    const events: DiagnosticEvent[] = []
    for (const spec of QA_FAULT_SCENARIOS) {
        events.push(spec.inject())
    }
    if (events.length > 0) {
        useDiagnosticsStore.getState().selectEvent(events[events.length - 1].eventId)
    }
    return events
}
