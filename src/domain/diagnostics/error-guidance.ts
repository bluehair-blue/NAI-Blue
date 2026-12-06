/**
 * Single-source-of-truth error guidance dictionary for Phase 12.
 *
 * Pure domain module (zero React/Zustand/Tauri imports): maps every DiagnosticEvent
 * and every ProductionErrorKind to plain Korean 1-line summary, 1-line cause,
 * numbered recovery steps, and a primary jump action so every UI surface
 * (toast, queue bar, production popup, smart tools, rescue screen, Data > Logs)
 * speaks with one consistent voice.
 */

import type { DiagnosticCategory, DiagnosticEvent } from '@/domain/diagnostics/types'
import type { ProductionErrorKind } from '@/domain/production/types'

export type ErrorGuidanceKey =
    | 'auth'
    | 'insufficient_anlas'
    | 'consent_mismatch'
    | 'concurrent_generation'
    | 'rate_limit'
    | 'novelai_api'
    | 'provider_outcome_unknown'
    | 'invalid_request'
    | 'network'
    | 'timeout'
    | 'stalled'
    | 'local_io_disk_full'
    | 'local_io_permission'
    | 'local_io_missing_folder'
    | 'missing_reference'
    | 'local_io'
    | 'metadata_parse'
    | 'image_processing'
    | 'response_decode'
    | 'r2_auth'
    | 'r2_upload'
    | 'r2_conflict'
    | 'suggest_tags_offline'
    | 'migration_failed'
    | 'persistence'
    | 'sync'
    | 'cancelled'
    | 'unknown'

export type ErrorGuidanceActionTarget =
    | 'settings-account'
    | 'settings-storage'
    | 'settings-general'
    | 'data-backup'
    | 'data-r2'
    | 'data-info'
    | 'data-logs'
    | 'production-popup'
    | 'resume-queue'
    | 'retry'

export interface ErrorGuidanceStep {
    readonly key: string
    readonly text: string
}

export interface ErrorGuidanceAction {
    readonly labelKey: string
    readonly label: string
    readonly target: ErrorGuidanceActionTarget
}

export interface ErrorGuidance {
    readonly key: ErrorGuidanceKey
    readonly titleKey: string
    readonly title: string
    readonly causeKey: string
    readonly cause: string
    readonly steps: readonly ErrorGuidanceStep[]
    readonly action: ErrorGuidanceAction
    /** Short inline queue-bar status label when this error stops or pauses production. */
    readonly queueBarSummary: string
    /** True when NovelAI x-correlation-id should be highlighted for support reports. */
    readonly supportCorrelationHint?: boolean
}

export const ERROR_GUIDANCE_CATALOG: Readonly<Record<ErrorGuidanceKey, ErrorGuidance>> = Object.freeze({
    auth: {
        key: 'auth',
        titleKey: 'errorGuidance.auth.title',
        title: 'NovelAI 계정 인증에 실패했어요.',
        causeKey: 'errorGuidance.auth.cause',
        cause: '저장된 NovelAI API 토큰이 만료됐거나 올바르지 않아요.',
        steps: [
            { key: 'errorGuidance.auth.step1', text: '설정 > NovelAI 계정에서 토큰을 다시 확인하거나 새 Persistent API 토큰으로 교체해 주세요.' },
            { key: 'errorGuidance.auth.step2', text: '토큰 확인이 끝나면 멈춘 작업을 다시 시작해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openAccount',
            label: 'NovelAI 계정 설정 열기',
            target: 'settings-account',
        },
        queueBarSummary: '인증 실패로 멈춤 · 설정 > NovelAI 계정에서 토큰을 확인한 뒤 다시 시작해요',
    },
    insufficient_anlas: {
        key: 'insufficient_anlas',
        titleKey: 'errorGuidance.insufficientAnlas.title',
        title: 'Anlas 잔액이 부족해 생성을 진행할 수 없어요.',
        causeKey: 'errorGuidance.insufficientAnlas.cause',
        cause: '현재 요청에 필요한 유료 Anlas가 계정 잔액보다 많아요.',
        steps: [
            { key: 'errorGuidance.insufficientAnlas.step1', text: '설정 > NovelAI 계정에서 남은 Anlas와 구독 등급을 확인해 주세요.' },
            { key: 'errorGuidance.insufficientAnlas.step2', text: 'Anlas를 충전하거나, Opus 무료 조건(1024×1024 이하·28스텝 이하 등)으로 설정을 낮춘 뒤 다시 시작해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openAccount',
            label: 'NovelAI 계정 설정 열기',
            target: 'settings-account',
        },
        queueBarSummary: 'Anlas 잔액 부족으로 멈춤 · 잔액 확인 또는 무료 조건으로 바꾼 뒤 다시 시작해요',
    },
    consent_mismatch: {
        key: 'consent_mismatch',
        titleKey: 'errorGuidance.consentMismatch.title',
        title: '예상 Anlas 기준이 바뀌어 다시 확인이 필요해요.',
        causeKey: 'errorGuidance.consentMismatch.cause',
        cause: '처음 동의한 예상 비용보다 현재 요청의 계산 비용이 높아져 자동으로 멈췄어요.',
        steps: [
            { key: 'errorGuidance.consentMismatch.step1', text: '생산 팝업에서 바뀐 예상 Anlas를 확인하고 다시 동의해 주세요.' },
            { key: 'errorGuidance.consentMismatch.step2', text: '비용을 줄이려면 해상도·스텝·레퍼런스 설정을 조정한 뒤 다시 시작해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openProduction',
            label: '생산 팝업에서 다시 확인',
            target: 'production-popup',
        },
        queueBarSummary: '예상 Anlas 기준이 바뀌어 멈춤 · 생산 팝업에서 다시 확인해 주세요',
    },
    concurrent_generation: {
        key: 'concurrent_generation',
        titleKey: 'errorGuidance.concurrent.title',
        title: '다른 곳에서 생성이 진행 중이라 요청이 거절됐어요.',
        causeKey: 'errorGuidance.concurrent.cause',
        cause: '같은 NovelAI 계정의 공식 웹이나 다른 기기에서 이미 이미지를 생성하고 있어요.',
        steps: [
            { key: 'errorGuidance.concurrent.step1', text: '공식 웹이나 다른 기기의 생성이 끝날 때까지 잠시 기다려 주세요.' },
            { key: 'errorGuidance.concurrent.step2', text: '다른 작업이 끝나면 대기열의 다시 시도 버튼으로 이어서 생성해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.resumeQueue',
            label: '대기열 다시 시작',
            target: 'resume-queue',
        },
        queueBarSummary: '다른 기기에서 생성 중이라 멈춤 · 끝난 뒤 다시 시도해요',
    },
    rate_limit: {
        key: 'rate_limit',
        titleKey: 'errorGuidance.rateLimit.title',
        title: '짧은 시간에 요청이 몰려 잠시 제한됐어요.',
        causeKey: 'errorGuidance.rateLimit.cause',
        cause: 'NovelAI 서버가 짧은 시간의 연속 요청을 일시적으로 막았어요(429).',
        steps: [
            { key: 'errorGuidance.rateLimit.step1', text: '안내된 대기 시간 동안 기다렸다가 다시 시도해 주세요.' },
            { key: 'errorGuidance.rateLimit.step2', text: '대량 생산 중이라면 생산 팝업 실행 규칙에서 이미지 간 대기 간격을 2~8초로 늘려 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openProduction',
            label: '생산 팝업 실행 규칙 열기',
            target: 'production-popup',
        },
        queueBarSummary: '요청이 몰려 잠시 멈춤 · 잠시 기다린 뒤 대기 간격을 늘려 다시 시도해요',
    },
    novelai_api: {
        key: 'novelai_api',
        titleKey: 'errorGuidance.novelaiApi.title',
        title: 'NovelAI 서버 오류로 요청이 완료되지 않았어요.',
        causeKey: 'errorGuidance.novelaiApi.cause',
        cause: 'NovelAI 서버 쪽 일시적 장애가 발생해 이미지를 만들지 못했어요(5xx).',
        steps: [
            { key: 'errorGuidance.novelaiApi.step1', text: '잠시 기다린 뒤 같은 요청을 다시 시도해 주세요.' },
            { key: 'errorGuidance.novelaiApi.step2', text: '오류가 반복되면 아래 상관 ID(x-correlation-id)를 복사해 NovelAI 지원 문의에 함께 첨부해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록 열기',
            target: 'data-logs',
        },
        queueBarSummary: 'NovelAI 서버 오류로 멈춤 · 잠시 후 다시 시도하고 반복되면 상관 ID를 확인해요',
        supportCorrelationHint: true,
    },
    provider_outcome_unknown: {
        key: 'provider_outcome_unknown',
        titleKey: 'errorGuidance.providerOutcomeUnknown.title',
        title: '서버 응답이 끊겨 생성 완료 여부를 확인할 수 없어요.',
        causeKey: 'errorGuidance.providerOutcomeUnknown.cause',
        cause: '요청을 보낸 뒤 응답을 받지 못해, 중복 과금을 막기 위해 자동으로 다시 보내지 않고 멈췄어요.',
        steps: [
            { key: 'errorGuidance.providerOutcomeUnknown.step1', text: '중복 과금을 피하려면 먼저 설정 > NovelAI 계정에서 Anlas 잔액과 저장 폴더의 새 이미지를 확인해 주세요.' },
            { key: 'errorGuidance.providerOutcomeUnknown.step2', text: '생성이 되지 않은 것이 확인되면 대기열에서 수동으로 다시 시도해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록 확인하기',
            target: 'data-logs',
        },
        queueBarSummary: '응답 미확인으로 멈춤 · 중복 과금 방지를 위해 결과 확인 후 다시 시도해요',
        supportCorrelationHint: true,
    },
    invalid_request: {
        key: 'invalid_request',
        titleKey: 'errorGuidance.invalidRequest.title',
        title: '현재 생성 설정 조합을 NovelAI가 받아들이지 못했어요.',
        causeKey: 'errorGuidance.invalidRequest.cause',
        cause: '선택한 모델과 해상도·스텝·레퍼런스 조합이 NovelAI 허용 범위와 맞지 않아요(400).',
        steps: [
            { key: 'errorGuidance.invalidRequest.step1', text: '해상도(64의 배수), 스텝 수, 레퍼런스 옵션이 선택한 모델에서 지원되는지 확인해 주세요.' },
            { key: 'errorGuidance.invalidRequest.step2', text: '설정을 기본 범위로 조정한 뒤 다시 시도해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록에서 상세 확인',
            target: 'data-logs',
        },
        queueBarSummary: '생성 설정 조합 오류로 멈춤 · 모델·해상도·레퍼런스 조합을 확인해 주세요',
    },
    network: {
        key: 'network',
        titleKey: 'errorGuidance.network.title',
        title: '네트워크 연결이 끊어져 요청을 보내지 못했어요.',
        causeKey: 'errorGuidance.network.cause',
        cause: '인터넷 연결이 불안정하거나 방화벽·VPN이 NovelAI 서버 접속을 막고 있어요.',
        steps: [
            { key: 'errorGuidance.network.step1', text: 'Wi-Fi 또는 유선 인터넷 연결과 VPN·방화벽 상태를 확인해 주세요.' },
            { key: 'errorGuidance.network.step2', text: '연결이 돌아오면 다시 시도해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.retry',
            label: '다시 시도',
            target: 'retry',
        },
        queueBarSummary: '네트워크 연결 끊김으로 멈춤 · 인터넷 상태를 확인한 뒤 다시 시도해요',
    },
    timeout: {
        key: 'timeout',
        titleKey: 'errorGuidance.timeout.title',
        title: '서버 응답 시간이 초과됐어요.',
        causeKey: 'errorGuidance.timeout.cause',
        cause: '제한 시간 안에 NovelAI 서버에서 응답이 도착하지 않았어요.',
        steps: [
            { key: 'errorGuidance.timeout.step1', text: '인터넷 연결이 안정적인지 확인하고 잠시 뒤 다시 시도해 주세요.' },
            { key: 'errorGuidance.timeout.step2', text: '스트리밍 중 반복되면 설정 > 일반에서 스트리밍 미리 보기를 끄고 시도해 볼 수 있어요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.retry',
            label: '다시 시도',
            target: 'retry',
        },
        queueBarSummary: '응답 시간 초과로 멈춤 · 연결을 확인한 뒤 다시 시도해요',
    },
    stalled: {
        key: 'stalled',
        titleKey: 'errorGuidance.stalled.title',
        title: '진행 응답이 오래 멈춰 작업을 중단했어요.',
        causeKey: 'errorGuidance.stalled.cause',
        cause: '네트워크 지연이나 서버 혼잡으로 진행 신호가 끊어졌어요.',
        steps: [
            { key: 'errorGuidance.stalled.step1', text: '네트워크 상태를 확인한 뒤 같은 요청을 다시 시도해 주세요.' },
            { key: 'errorGuidance.stalled.step2', text: '계속 반복되면 데이터 > 진단 기록에서 멈춘 단계를 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록 열기',
            target: 'data-logs',
        },
        queueBarSummary: '응답 지연으로 멈춤 · 잠시 후 다시 시도해요',
    },
    local_io_disk_full: {
        key: 'local_io_disk_full',
        titleKey: 'errorGuidance.diskFull.title',
        title: '디스크 공간이 부족해 파일을 저장하지 못했어요.',
        causeKey: 'errorGuidance.diskFull.cause',
        cause: '저장 드라이브의 남은 용량이 부족해 이미지나 썸네일 캐시를 쓸 수 없어요.',
        steps: [
            { key: 'errorGuidance.diskFull.step1', text: '드라이브의 불필요한 파일을 정리하거나, 데이터 > 백업 · 복원에서 썸네일 캐시를 비워 여유 공간을 확보해 주세요.' },
            { key: 'errorGuidance.diskFull.step2', text: '여유 공간이 충분한 다른 드라이브로 저장 위치를 바꾼 뒤 다시 시도해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openBackup',
            label: '백업 · 복원 (캐시 비우기) 열기',
            target: 'data-backup',
        },
        queueBarSummary: '디스크 공간 부족으로 멈춤 · 여유 공간 확보 또는 썸네일 캐시 비우기 후 다시 시도해요',
    },
    local_io_permission: {
        key: 'local_io_permission',
        titleKey: 'errorGuidance.permissionDenied.title',
        title: '저장 폴더에 파일을 쓸 권한이 없어요.',
        causeKey: 'errorGuidance.permissionDenied.cause',
        cause: '선택한 폴더가 읽기 전용이거나 보안 프로그램이 앱의 쓰기를 차단하고 있어요.',
        steps: [
            { key: 'errorGuidance.permissionDenied.step1', text: '설정 > 저장 위치에서 쓰기 가능한 폴더로 바꾸거나 기본 위치로 되돌려 주세요.' },
            { key: 'errorGuidance.permissionDenied.step2', text: 'Windows 제어된 폴더 액세스 등 보안 프로그램이 NAI Blue를 막고 있는지 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openStorage',
            label: '저장 위치 설정 열기',
            target: 'settings-storage',
        },
        queueBarSummary: '저장 폴더 권한 없음으로 멈춤 · 설정 > 저장 위치에서 폴더를 확인해 주세요',
    },
    local_io_missing_folder: {
        key: 'local_io_missing_folder',
        titleKey: 'errorGuidance.missingFolder.title',
        title: '지정한 저장 폴더를 찾을 수 없어요.',
        causeKey: 'errorGuidance.missingFolder.cause',
        cause: '저장 폴더가 이동·삭제되었거나 외장 드라이브·네트워크 드라이브 연결이 끊어졌어요.',
        steps: [
            { key: 'errorGuidance.missingFolder.step1', text: '설정 > 저장 위치에서 폴더 경로를 다시 지정하거나 기본 위치로 되돌려 주세요.' },
            { key: 'errorGuidance.missingFolder.step2', text: '외장 드라이브를 쓰고 있다면 연결 상태를 먼저 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openStorage',
            label: '저장 위치 설정 열기',
            target: 'settings-storage',
        },
        queueBarSummary: '저장 폴더를 찾을 수 없어 멈춤 · 설정 > 저장 위치에서 폴더를 다시 지정해요',
    },
    missing_reference: {
        key: 'missing_reference',
        titleKey: 'errorGuidance.missingReference.title',
        title: '연결된 레퍼런스 이미지를 찾을 수 없어요.',
        causeKey: 'errorGuidance.missingReference.cause',
        cause: '씬이나 캐릭터에 연결된 Vibe 또는 레퍼런스 원본 이미지가 삭제되었거나 이동됐어요.',
        steps: [
            { key: 'errorGuidance.missingReference.step1', text: '해당 씬 또는 캐릭터 편집 화면에서 레퍼런스 이미지를 다시 등록해 주세요.' },
            { key: 'errorGuidance.missingReference.step2', text: '레퍼런스 없이 생성하려면 생산 팝업 실행 규칙에서 캐릭터 레퍼런스를 끄고 다시 시도할 수 있어요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openProduction',
            label: '생산 팝업 열기',
            target: 'production-popup',
        },
        queueBarSummary: '레퍼런스 이미지를 찾을 수 없어 멈춤 · 레퍼런스를 다시 연결해 주세요',
    },
    local_io: {
        key: 'local_io',
        titleKey: 'errorGuidance.localIo.title',
        title: '로컬 파일 저장 또는 읽기에 실패했어요.',
        causeKey: 'errorGuidance.localIo.cause',
        cause: '저장 폴더의 권한, 남은 용량, 또는 파일 잠금 상태 때문에 작업이 중단됐어요.',
        steps: [
            { key: 'errorGuidance.localIo.step1', text: '설정 > 저장 위치에서 지정한 폴더가 존재하고 쓰기 가능한지 확인해 주세요.' },
            { key: 'errorGuidance.localIo.step2', text: '저장 드라이브 여유 공간을 확인한 뒤 다시 시도해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openStorage',
            label: '저장 위치 설정 열기',
            target: 'settings-storage',
        },
        queueBarSummary: '파일 저장 오류로 멈춤 · 저장 폴더와 여유 공간을 확인한 뒤 다시 시도해요',
    },
    metadata_parse: {
        key: 'metadata_parse',
        titleKey: 'errorGuidance.metadataParse.title',
        title: '이미지에서 생성 정보를 읽지 못했어요.',
        causeKey: 'errorGuidance.metadataParse.cause',
        cause: '파일이 손상됐거나 NovelAI·NAI Blue 생성 메타데이터가 포함되지 않은 이미지예요.',
        steps: [
            { key: 'errorGuidance.metadataParse.step1', text: '재인코딩되지 않은 원본 PNG/WebP 파일이나 함께 저장된 사이드카(.json) 파일인지 확인해 주세요.' },
            { key: 'errorGuidance.metadataParse.step2', text: '데이터 > 이미지 정보 읽기에서 다른 원본 파일로 다시 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openInfo',
            label: '이미지 정보 읽기 열기',
            target: 'data-info',
        },
        queueBarSummary: '메타데이터 읽기 오류가 발생했어요',
    },
    image_processing: {
        key: 'image_processing',
        titleKey: 'errorGuidance.imageProcessing.title',
        title: '이미지를 처리하는 도중 오류가 났어요.',
        causeKey: 'errorGuidance.imageProcessing.cause',
        cause: '입력 이미지 형식이 손상됐거나 현재 브라우저·디코더가 읽을 수 없는 데이터예요.',
        steps: [
            { key: 'errorGuidance.imageProcessing.step1', text: '원본 이미지가 PNG·WebP·JPEG로 정상 열리는지 확인해 주세요.' },
            { key: 'errorGuidance.imageProcessing.step2', text: '다른 이미지로 다시 시도하거나 진단 기록에서 세부 원인을 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록 열기',
            target: 'data-logs',
        },
        queueBarSummary: '이미지 처리 오류로 멈춤 · 입력 이미지를 확인해 주세요',
    },
    response_decode: {
        key: 'response_decode',
        titleKey: 'errorGuidance.responseDecode.title',
        title: '생성된 이미지 응답을 열지 못했어요.',
        causeKey: 'errorGuidance.responseDecode.cause',
        cause: '전송 중 응답 데이터가 끊어졌거나 압축 파일 형식이 손상됐어요.',
        steps: [
            { key: 'errorGuidance.responseDecode.step1', text: '네트워크 연결을 확인한 뒤 같은 요청을 다시 시도해 주세요.' },
            { key: 'errorGuidance.responseDecode.step2', text: '계속 반복되면 데이터 > 진단 기록에서 세부 원인을 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.retry',
            label: '다시 시도',
            target: 'retry',
        },
        queueBarSummary: '응답 해석 실패로 멈춤 · 같은 요청을 다시 시도해요',
    },
    r2_auth: {
        key: 'r2_auth',
        titleKey: 'errorGuidance.r2Auth.title',
        title: 'Cloudflare R2 인증에 실패했어요.',
        causeKey: 'errorGuidance.r2Auth.cause',
        cause: 'R2 Account ID, 버킷 이름 또는 API 키의 쓰기 권한이 올바르지 않아요.',
        steps: [
            { key: 'errorGuidance.r2Auth.step1', text: '데이터 > R2 업로드에서 Account ID·버킷·API 키를 다시 저장해 주세요.' },
            { key: 'errorGuidance.r2Auth.step2', text: '연결 및 권한 확인을 통과한 뒤 업로드를 다시 시작해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openR2',
            label: 'R2 업로드 설정 열기',
            target: 'data-r2',
        },
        queueBarSummary: 'R2 인증 오류 · 데이터 > R2 업로드에서 키를 확인해요',
    },
    r2_upload: {
        key: 'r2_upload',
        titleKey: 'errorGuidance.r2Upload.title',
        title: 'Cloudflare R2 업로드에 실패했어요.',
        causeKey: 'errorGuidance.r2Upload.cause',
        cause: '네트워크 연결이 불안정하거나 R2 버킷 접근·설정 확인이 필요해요.',
        steps: [
            { key: 'errorGuidance.r2Upload.step1', text: '데이터 > R2 업로드에서 연결 확인을 다시 실행해 버킷 접근이 되는지 확인해 주세요.' },
            { key: 'errorGuidance.r2Upload.step2', text: '인터넷 연결을 확인한 뒤 업로드를 다시 시작해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openR2',
            label: 'R2 업로드 열기',
            target: 'data-r2',
        },
        queueBarSummary: 'R2 업로드 실패 · 데이터 > R2 업로드에서 다시 시도해요',
    },
    r2_conflict: {
        key: 'r2_conflict',
        titleKey: 'errorGuidance.r2Conflict.title',
        title: 'R2 버킷에 같은 이름의 파일이 이미 있어요.',
        causeKey: 'errorGuidance.r2Conflict.cause',
        cause: '같은 이름 충돌 처리 규칙이 중단으로 설정되어 기존 파일을 덮어쓰지 않았어요.',
        steps: [
            { key: 'errorGuidance.r2Conflict.step1', text: '데이터 > R2 업로드에서 같은 이름 파일 처리 규칙(건너뛰기·둘 다 보관·교체)을 선택해 주세요.' },
            { key: 'errorGuidance.r2Conflict.step2', text: '규칙을 정한 뒤 업로드를 다시 시작해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openR2',
            label: 'R2 업로드 설정 열기',
            target: 'data-r2',
        },
        queueBarSummary: 'R2 파일 이름 충돌 · 데이터 > R2 업로드에서 처리 규칙을 확인해요',
    },
    suggest_tags_offline: {
        key: 'suggest_tags_offline',
        titleKey: 'errorGuidance.suggestTagsOffline.title',
        title: '원격 태그 자동완성에 연결할 수 없어 내장 목록으로 동작해요.',
        causeKey: 'errorGuidance.suggestTagsOffline.cause',
        cause: 'NovelAI 원격 태그 추천(suggest-tags) 서버에 일시적으로 연결하지 못했어요.',
        steps: [
            { key: 'errorGuidance.suggestTagsOffline.step1', text: '내장 태그 자동완성은 그대로 사용할 수 있으니 평소처럼 프롬프트를 입력해 주세요.' },
            { key: 'errorGuidance.suggestTagsOffline.step2', text: '원격 태그 추천을 끄고 싶다면 설정 > 일반에서 원격 태그 자동완성을 끌 수 있어요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openGeneral',
            label: '일반 설정 열기',
            target: 'settings-general',
        },
        queueBarSummary: '원격 태그 자동완성 연결 불가 · 내장 목록으로 계속 동작해요',
    },
    migration_failed: {
        key: 'migration_failed',
        titleKey: 'errorGuidance.migrationFailed.title',
        title: '이전 데이터를 옮기는 중 오류가 발생해 작업을 멈췄어요.',
        causeKey: 'errorGuidance.migrationFailed.cause',
        cause: '앱 데이터베이스를 열거나 마이그레이션하는 도중 오류가 나 기존 데이터 보호를 위해 덮어쓰기를 중단했어요.',
        steps: [
            { key: 'errorGuidance.migrationFailed.step1', text: '진단 파일을 내보내고, 백업 폴더(Pictures/NAI_Blue_Backup)에 기존 스냅샷이 있는지 확인해 주세요.' },
            { key: 'errorGuidance.migrationFailed.step2', text: '다시 시도해도 열리지 않으면 데이터 > 백업 · 복원에서 이전 백업으로 복원해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openBackup',
            label: '백업 · 복원 열기',
            target: 'data-backup',
        },
        queueBarSummary: '데이터 마이그레이션 실패 · 백업을 확인한 뒤 다시 시도해요',
    },
    persistence: {
        key: 'persistence',
        titleKey: 'errorGuidance.persistence.title',
        title: '앱 데이터를 안전하게 열거나 저장하지 못했어요.',
        causeKey: 'errorGuidance.persistence.cause',
        cause: '로컬 데이터베이스가 잠겼거나 저장 공간 부족·손상으로 읽고 쓸 수 없어요.',
        steps: [
            { key: 'errorGuidance.persistence.step1', text: '다른 NAI Blue 창이 열려 있다면 닫고 다시 시도해 주세요.' },
            { key: 'errorGuidance.persistence.step2', text: '계속 실패하면 데이터 > 백업 · 복원에서 스냅샷을 확인하거나 진단 파일을 내보내 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openBackup',
            label: '백업 · 복원 열기',
            target: 'data-backup',
        },
        queueBarSummary: '데이터 저장소 오류 · 백업 및 저장 공간을 확인해 주세요',
    },
    sync: {
        key: 'sync',
        titleKey: 'errorGuidance.sync.title',
        title: '기기 연결 동기화를 완료하지 못했어요.',
        causeKey: 'errorGuidance.sync.cause',
        cause: '두 기기가 같은 Wi-Fi에 있지 않거나 방화벽·세션 만료로 연결이 끊겼어요.',
        steps: [
            { key: 'errorGuidance.sync.step1', text: '두 기기가 같은 개인 Wi-Fi에 연결되어 있는지 확인해 주세요.' },
            { key: 'errorGuidance.sync.step2', text: '데이터 > 기기 연결에서 새 연결 코드를 만들어 다시 페어링해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록 열기',
            target: 'data-logs',
        },
        queueBarSummary: '기기 연결 동기화 실패 · Wi-Fi와 연결 코드를 확인해요',
    },
    cancelled: {
        key: 'cancelled',
        titleKey: 'errorGuidance.cancelled.title',
        title: '요청이 취소됐어요.',
        causeKey: 'errorGuidance.cancelled.cause',
        cause: '사용자 요청 또는 화면 전환으로 진행 중이던 작업을 멈췄어요.',
        steps: [
            { key: 'errorGuidance.cancelled.step1', text: '필요하면 언제든 다시 시작할 수 있어요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.retry',
            label: '다시 시도',
            target: 'retry',
        },
        queueBarSummary: '작업이 취소됐어요',
    },
    unknown: {
        key: 'unknown',
        titleKey: 'errorGuidance.unknown.title',
        title: '예상하지 못한 오류로 작업을 완료하지 못했어요.',
        causeKey: 'errorGuidance.unknown.cause',
        cause: '일시적인 앱 또는 외부 서비스 오류가 발생했어요.',
        steps: [
            { key: 'errorGuidance.unknown.step1', text: '잠시 후 같은 작업을 다시 시도해 주세요.' },
            { key: 'errorGuidance.unknown.step2', text: '문제가 계속되면 데이터 > 진단 기록에서 요약을 복사해 확인해 주세요.' },
        ],
        action: {
            labelKey: 'errorGuidance.actions.openLogs',
            label: '진단 기록 열기',
            target: 'data-logs',
        },
        queueBarSummary: '예상치 못한 오류로 멈춤 · 진단 기록을 확인한 뒤 다시 시도해요',
    },
})

/** Compile-time exhaustive mapping from every DiagnosticCategory to its default guidance key. */
export const CATEGORY_DEFAULT_GUIDANCE_KEY: Readonly<Record<DiagnosticCategory, ErrorGuidanceKey>> = Object.freeze({
    auth: 'auth',
    network: 'network',
    rate_limit: 'rate_limit',
    invalid_request: 'invalid_request',
    insufficient_anlas: 'insufficient_anlas',
    concurrent_generation: 'concurrent_generation',
    novelai_api: 'novelai_api',
    response_decode: 'response_decode',
    image_processing: 'image_processing',
    local_io: 'local_io',
    persistence: 'persistence',
    r2_auth: 'r2_auth',
    r2_upload: 'r2_upload',
    r2_conflict: 'r2_conflict',
    sync: 'sync',
    cancelled: 'cancelled',
    timeout: 'timeout',
    stalled: 'stalled',
    unknown: 'unknown',
})

/** Compile-time exhaustive mapping from every ProductionErrorKind to its guidance key. */
export const PRODUCTION_ERROR_GUIDANCE_KEY: Readonly<Record<ProductionErrorKind, ErrorGuidanceKey>> = Object.freeze({
    'insufficient-anlas': 'insufficient_anlas',
    'authentication': 'auth',
    'consent-mismatch': 'consent_mismatch',
    'missing-scene': 'unknown',
    'missing-character': 'unknown',
    'missing-reference': 'missing_reference',
    'spooled-paused': 'local_io',
    'provider-result-lost': 'novelai_api',
    'provider-outcome-unknown': 'provider_outcome_unknown',
    'local-io': 'local_io',
    'compatibility': 'invalid_request',
    'rate-limited': 'rate_limit',
    'concurrent-generation': 'concurrent_generation',
    'timeout': 'timeout',
    'network': 'network',
    'decode': 'response_decode',
    'transient': 'novelai_api',
    'fatal': 'unknown',
})

export function resolveGuidanceKeyForEvent(
    event: Pick<DiagnosticEvent, 'category' | 'code' | 'operation'>,
): ErrorGuidanceKey {
    const code = event.code.toUpperCase()
    const op = event.operation.toLowerCase()

    if (code === 'LOCAL_IO_DISK_FULL') return 'local_io_disk_full'
    if (code === 'LOCAL_IO_PERMISSION_DENIED') return 'local_io_permission'
    if (code === 'LOCAL_IO_FOLDER_MISSING') return 'local_io_missing_folder'
    if (code === 'METADATA_PARSE_FAILED') return 'metadata_parse'
    if (
        code === 'SUGGEST_TAGS_UNAVAILABLE'
        || (op.includes('suggest-tags') && event.category !== 'auth' && event.category !== 'cancelled')
    ) {
        return 'suggest_tags_offline'
    }
    if (code === 'MIGRATION_FAILED' || (event.category === 'persistence' && op.includes('migration'))) {
        return 'migration_failed'
    }
    return CATEGORY_DEFAULT_GUIDANCE_KEY[event.category] ?? 'unknown'
}

export function resolveErrorGuidance(
    event: Pick<DiagnosticEvent, 'category' | 'code' | 'operation'>,
): ErrorGuidance {
    return ERROR_GUIDANCE_CATALOG[resolveGuidanceKeyForEvent(event)]
}

export function resolveGuidanceForProductionError(
    errorKind: ProductionErrorKind | null | undefined,
    diagnosticCode?: string | null,
): ErrorGuidance {
    if (diagnosticCode) {
        const upper = diagnosticCode.toUpperCase()
        if (upper === 'LOCAL_IO_DISK_FULL') return ERROR_GUIDANCE_CATALOG.local_io_disk_full
        if (upper === 'LOCAL_IO_PERMISSION_DENIED') return ERROR_GUIDANCE_CATALOG.local_io_permission
        if (upper === 'LOCAL_IO_FOLDER_MISSING') return ERROR_GUIDANCE_CATALOG.local_io_missing_folder
        if (upper === 'NOVELAI_API_FAILURE') return ERROR_GUIDANCE_CATALOG.novelai_api
        if (upper === 'AUTH_UNAUTHORIZED') return ERROR_GUIDANCE_CATALOG.auth
        if (upper === 'NOVELAI_INSUFFICIENT_ANLAS') return ERROR_GUIDANCE_CATALOG.insufficient_anlas
        if (upper === 'NOVELAI_CONCURRENT_GENERATION') return ERROR_GUIDANCE_CATALOG.concurrent_generation
        if (upper === 'RATE_LIMITED') return ERROR_GUIDANCE_CATALOG.rate_limit
        if (upper === 'NOVELAI_INVALID_REQUEST') return ERROR_GUIDANCE_CATALOG.invalid_request
    }
    if (!errorKind) return ERROR_GUIDANCE_CATALOG.unknown
    return ERROR_GUIDANCE_CATALOG[PRODUCTION_ERROR_GUIDANCE_KEY[errorKind] ?? 'unknown']
}

/**
 * Sanitize an HTTP `x-correlation-id` header value for safe diagnostic storage.
 * Matches Rust `nai_transport::sanitize_correlation_id`: printable ASCII `0x21..=0x7E`,
 * length `1..=120` (below redactor's 128-char binary heuristic); drops malformed/oversized values.
 */
export function sanitizeCorrelationId(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed.length > 120) return null
    for (let i = 0; i < trimmed.length; i += 1) {
        const code = trimmed.charCodeAt(i)
        if (code < 0x21 || code > 0x7e) return null
    }
    return trimmed
}

/** True only when `correlationId` came from a NovelAI HTTP error response and should be shown as x-correlation-id. */
export function isNovelAiCorrelationEvent(
    event: Pick<DiagnosticEvent, 'category' | 'operation' | 'correlationId' | 'httpStatus'>,
): boolean {
    if (!event.correlationId || event.correlationId.trim().length === 0) return false
    if (event.httpStatus === undefined || event.httpStatus < 400) return false
    return event.operation.toLowerCase().startsWith('nai.') || event.category === 'novelai_api'
}
