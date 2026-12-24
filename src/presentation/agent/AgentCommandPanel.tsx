import { Fragment, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { runtimeAgentCommands } from '@/composition-root/runtime-agent-commands'
import type { ForegroundAgentCommandRuntime } from '@/composition-root/foreground-agent-command-runtime'
import type { AgentExecutionReview, AgentGenerationExecutionReview } from '@/application/agent/agent-execution-coordinator'
import { useAgentTelemetryStore } from '@/stores/agent-telemetry-store'
import { useQueueStore } from '@/stores/queue-store'
import { scenePresetsToArchive, scenePresetsToRestore, useSceneStore } from '@/stores/scene-store'
import type { JsonObject, JsonValue } from '@/domain/composition/types'
import { AgentPolicyForm } from './AgentPolicyForm'
import { hasAgentAuthoringConsent } from '@/application/agent/agent-authoring-consent'
import { hasAgentGenerationConsent } from '@/application/agent/agent-generation-consent'

const RECENT_STATE_FALLBACKS: Readonly<Record<string, string>> = {
    completed: '완료',
    delivered: '완료',
    accepted: '접수됨',
    'needs-input': '확인 필요',
    reserved: '예약됨',
    rejected: '거절됨',
    failed: '실패',
    cancelled: '취소됨',
    canceled: '취소됨',
    pending: '대기 중',
    running: '진행 중',
    queued: '대기열 등록됨',
    blocked: '확인 필요',
    expired: '만료됨',
    unknown: '상태 미확인',
}

type TrackedAgentRun = ReturnType<typeof useAgentTelemetryStore.getState>['recentRuns'][number]

/** A request is "completed" once its batch is enqueued; the queue's live state tells whether the images exist yet. */
function liveBatchState(run: TrackedAgentRun | undefined): TrackedAgentRun['state'] | null {
    return run && run.state !== 'persisted' ? run.state : null
}

const CAPABILITY_FALLBACKS: Readonly<Record<string, string>> = {
    'artifact.get_image': '생성 이미지 조회',
    'artifact.import': '이미지 가져오기',
    'artifact.upscale': '이미지 업스케일',
    'folder.apply_changes': '생성 폴더 변경 적용',
    'folder.plan_changes': '생성 폴더 변경 계획',
    'generation.cancel': '진행 중 작업 중단',
    'generation.enqueue': '이미지 생성 대기열 등록',
    'generation.get_run': '생성 실행 상태 조회',
    'generation.plan': '이미지 생성 계획 수립',
    'generation.retry_storage': '저장 결과 등록 복구',
    'output.abandon_reservation': '출력 예약 해제',
    'production.create': '대량 생산 요청 만들기',
    'production.get': '대량 생산 상태 조회',
    'production.list': '대량 생산 목록 조회',
    'production.plan_next': '다음 생산 단계 계획',
    'r2.get_readiness': 'R2 업로드 준비 상태 확인',
    'scene.patch_many': '씬·프리셋 편집',
    'scene.resolve_many': '씬·프리셋 조회',
    'scene.retry_link': '씬 연결 복구',
    'system.describe_capabilities': '지원 기능 목록 조회',
    'workspace.get_snapshot': '작업공간 상태 조회',
}

function shortIdSuffix(id: string): string {
    const cleaned = id.trim()
    return cleaned.length > 8 ? `#${cleaned.slice(-6)}` : cleaned
}

/** Show every signed input field for review; display labels never alter the consent binding. */
function authoringRows(value: JsonValue, prefix = ''): { label: string; value: string }[] {
    const labels: Record<string, string> = { presetId: '프리셋 ID', presetName: '프리셋 이름', presetArchived: '프리셋 보관', expectedRevision: '기준 버전',
        expectedPlanHash: '검토 계획 확인값', changes: '변경 항목', sceneId: '에셋 ID', name: '에셋 이름', prompts: '프롬프트',
        base: '기본', additional: '추가', character: '캐릭터', negative: '제외', characterNegative: '캐릭터 제외', promptTextMode: '프롬프트 처리 방식',
        generation: '생성 설정', model: '모델', steps: '단계', cfgScale: '프롬프트 강도', cfgRescale: '강도 보정', sampler: '샘플러',
        scheduler: '노이즈 일정', smea: 'SMEA', smeaDyn: '동적 SMEA', variety: '다양성', qualityToggle: '품질 태그',
        strength: '강도', noise: '노이즈', characterStrength: '캐릭터 강도', characterFidelity: '캐릭터 충실도',
        characterReferenceType: '캐릭터 참조 방식', characterPositionEnabled: '캐릭터 위치 사용', imageFormat: '이미지 형식',
        upscaledEnhance: '업스케일 보정', transparentBackground: '투명 배경',
        ucPreset: '제외 프리셋', seed: '시드', seedLocked: '시드 고정', width: '너비', height: '높이', generationFolderId: '저장 폴더 ID',
        productionCount: '생성 수량', filenameTemplate: '파일 이름 규칙', op: '작업', folderId: '폴더 ID', parentId: '상위 폴더 ID',
        displayName: '폴더 이름', pathSegment: '저장 폴더 이름', commonPrompt: '공통 프롬프트', autoUpload: 'R2 자동 업로드 설정',
        prompt: '프롬프트', position: '위치', x: '가로', y: '세로', enabled: '활성화',
        r2ProfilePolicy: 'R2 프로필', r2BucketPolicy: 'R2 버킷', r2PrefixPolicy: 'R2 저장 위치', mode: '적용 방식', value: '설정값' }
    if (Array.isArray(value)) return value.flatMap((item, index) => authoringRows(item, `${prefix} ${index + 1}`))
    if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) =>
        authoringRows(item, [prefix, labels[key] ?? key].filter(Boolean).join(' · ')))
    return [{ label: prefix, value: value === null ? '없음' : typeof value === 'boolean' ? value ? '켜짐' : '꺼짐' : String(value) }]
}

const visibleGenerationSettings = new Set([
    'cfgScale', 'cfgRescale', 'sampler', 'scheduler', 'smea', 'smeaDyn', 'variety', 'strength', 'noise',
    'characterStrength', 'characterFidelity', 'characterReferenceType', 'characterPositionEnabled',
    'imageFormat', 'upscaledEnhance', 'qualityToggle', 'ucPreset', 'transparentBackground', 'promptTextMode',
])

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
    return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)
}

function generationSettingsRows(value: JsonValue): { label: string; value: string }[] {
    if (!isJsonObject(value)) return []
    const settings = Object.fromEntries(Object.entries(value).filter(([key]) => visibleGenerationSettings.has(key))) as JsonObject
    return authoringRows(settings)
}

function renderGenerationPreview(item: AgentGenerationExecutionReview) {
    const strata = [...new Set(item.previewJobs.map(job => job.model))]
        .map(model => ({ model, jobs: item.previewJobs.filter(job => job.model === model) }))
    return <details className="nb-ds-disclosure">
        <summary>프롬프트와 생성 설정 확인 · {item.previewJobs.length}장</summary>
        <div className="nb-ds-disclosure-body nb-ds-strata max-h-[32rem] overflow-y-auto pr-1">
            {strata.map(({ model, jobs }) => <section key={model}>
                <div className="nb-stratum-head">
                    <h4 className="nb-stratum-title break-all">{model}</h4>
                    <span className="nb-stratum-meta shrink-0">{jobs.length}장</span>
                </div>
                <div className="nb-stack-list">{jobs.map(job => {
                    const parameters = isJsonObject(job.generationParameters) ? job.generationParameters : {}
                    const characters = Array.isArray(parameters.characterPrompts)
                        ? parameters.characterPrompts.filter(isJsonObject)
                        : []
                    // Open from the start: the prompts are what the approval is about.
                    return <details key={job.ordinal} open>
                        <summary className="nb-stack-row cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                            <b className="shrink-0">이미지 {job.ordinal + 1}</b>
                            <span className="min-w-0 truncate tabular-nums text-muted-foreground">{job.width} × {job.height} · Steps {job.steps} · Seed {job.seed}</span>
                        </summary>
                        <div className="grid gap-3 p-3">
                            <section><h5 className="font-medium">전체 프롬프트</h5><p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{job.prompt || '없음'}</p></section>
                            <section><h5 className="font-medium">제외 프롬프트</h5><p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{job.negativePrompt || '없음'}</p></section>
                            {characters.map((character, index) => {
                                const position = isJsonObject(character.position) ? character.position : {}
                                return <section key={index}>
                                    <h5 className="font-medium">캐릭터 프롬프트 {index + 1}{character.enabled === false ? ' · 꺼짐' : ''}</h5>
                                    <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{typeof character.prompt === 'string' ? character.prompt : '없음'}</p>
                                    <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">제외 요소: {typeof character.negative === 'string' && character.negative ? character.negative : '없음'}</p>
                                    <p className="mt-1 text-muted-foreground">위치: {typeof position.x === 'number' ? position.x.toFixed(2) : '—'}, {typeof position.y === 'number' ? position.y.toFixed(2) : '—'}</p>
                                </section>
                            })}
                            <dl className="nb-ds-kv">
                                {generationSettingsRows(job.generationParameters).map((row, index) => <Fragment key={`${row.label}-${index}`}>
                                    <dt>{row.label}</dt><dd>{row.value}</dd>
                                </Fragment>)}
                            </dl>
                        </div>
                    </details>
                })}</div>
            </section>)}
        </div>
    </details>
}

/** Human registration controls share the live dispatcher's capabilities, never its secret keys. */
export function AgentCommandPanel({ runtime = runtimeAgentCommands }: { runtime?: ForegroundAgentCommandRuntime }) {
    const { t } = useTranslation()
    const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
    const scenePresets = useSceneStore(store => store.presets)
    const liveActiveRuns = useAgentTelemetryStore(store => store.activeRuns)
    const liveRecentRuns = useAgentTelemetryStore(store => store.recentRuns)
    const liveRunFor = (batchId: string): TrackedAgentRun | undefined =>
        liveActiveRuns[batchId] ?? liveRecentRuns.find(run => run.batchId === batchId)
    // Archiving hides the preset's sub-folders and restoring brings back archived parents; the approval names how many.
    const alsoChangedPresets = (presetId: string, archived: boolean) => [...(archived ? scenePresetsToArchive : scenePresetsToRestore)(
        scenePresets, [presetId])].filter(id => id !== presetId).length
    const [label, setLabel] = useState('')
    const [message, setMessage] = useState<string | null>(null)
    const ready = state.status === 'ready' && !state.changingClient && !state.changingExecution
    const decide = async (item: AgentExecutionReview, decision: 'approve' | 'approve-canary' | 'reject') => {
        setMessage(null)
        try {
            // Each human decision binds the reviewed plan or exact existing Queue result.
            const expected = item.command === 'generation.retry_storage'
                ? { requestHash: item.requestHash, runId: item.runId, jobId: item.jobId, targetHash: item.targetHash, policyRevision: item.policyRevision }
                : item.command === 'generation.cancel'
                ? { requestHash: item.requestHash, runId: item.runId, targetHash: item.targetHash, policyRevision: item.policyRevision }
                : item.command === 'artifact.upscale'
                ? { requestHash: item.requestHash, artifactId: item.artifactId, contentChecksum: item.contentChecksum, targetHash: item.targetHash, policyRevision: item.policyRevision }
                : 'input' in item
                ? { requestHash: item.requestHash, resourceId: item.resourceId, targetHash: item.targetHash, policyRevision: item.policyRevision }
                : { requestHash: item.requestHash, planHash: item.planHash, policyRevision: item.policyRevision }
            await runtime.decideApproval(item.requestId, decision, expected)
            setMessage(t('agentInbox.approvalChanged'))
        } catch { setMessage(t('agentInbox.approvalFailed')) }
    }
    const change = async (action: 'register' | 'rotate' | 'revoke', value: string) => {
        setMessage(null)
        try {
            await runtime.changeClient(action, value)
            if (action === 'register') setLabel('')
            setMessage(t('agentInbox.clientChanged', '접속 권한을 갱신했습니다.'))
        } catch { setMessage(t('agentInbox.changeFailed', '접속 권한을 갱신하지 못했습니다. 앱의 복구 상태를 확인해 주세요.')) }
    }
    const toggle = async () => {
        setMessage(null)
        try { if (state.status === 'ready') await runtime.stop(); else await runtime.start() }
        catch { setMessage(t('agentInbox.toggleFailed', '수신 상태를 변경하지 못했습니다. 앱을 다시 시작해 주세요.')) }
    }
    const changeEditingApproval = async (clientId: string, enabled: boolean) => {
        setMessage(null)
        try {
            await runtime.changeAuthoringApproval(state.authoringConsent.revision, clientId, enabled)
            setMessage(t('agentInbox.editApprovalSaved'))
        } catch { setMessage(t('agentInbox.editApprovalFailed')) }
    }
    const changeGenerationApproval = async (clientId: string, enabled: boolean) => {
        setMessage(null)
        try {
            await runtime.changeGenerationApproval(state.generationConsent.revision, clientId, enabled)
            setMessage(t('agentInbox.approvalChanged'))
        } catch { setMessage(t('agentInbox.policySaveFailed')) }
    }
    const statusLabels = {
        unsupported: t('agentInbox.windowsOnly', 'Windows 앱에서 사용 가능'),
        starting: t('agentInbox.starting', '저장 데이터와 복구 상태 확인 중'),
        ready: t('agentInbox.ready', '인증된 요청 수신 중'),
        busy: t('agentInbox.busy', '다른 앱 프로세스가 처리 중'),
        'app-unavailable': t('agentInbox.unavailable', '수신을 준비하지 못했습니다. 복구 상태 확인 후 앱을 다시 시작해 주세요.'),
        stopped: t('agentInbox.stopped', '요청 수신 중지됨'),
        stopping: t('agentInbox.stopping', '진행 중인 요청을 정리하는 중'),
    }
    const policyModeSummary = state.policy.globalPause
        ? t('agentInbox.globalPause')
        : state.policy.mode === 'observe'
            ? t('agentInbox.modeObserve')
            : state.policy.mode === 'bounded-auto'
                ? t('agentInbox.modeBoundedAuto')
                : t('agentInbox.modeSuggest')

    const dotState = state.status === 'ready'
        ? 'ready'
        : state.status === 'app-unavailable'
            ? 'error'
            : 'idle'

    return <div data-testid="agent-command-panel" className="nb-agent-panel">
        <div className="nb-agent-status-bar">
            <div className="nb-agent-status-main">
                <div className="nb-agent-status-line">
                    <span className="nb-agent-dot" data-state={dotState} aria-hidden="true" />
                    <span className="text-sm font-semibold">{statusLabels[state.status]}</span>
                </div>
                <p className="nb-ds-note">{t('agentInbox.description')}</p>
            </div>
            {state.workspaceId && <Button variant="outline" size="sm" disabled={state.changingClient || state.changingExecution || !['ready', 'stopped'].includes(state.status)} onClick={() => void toggle()}>
                {state.status === 'stopped' ? t('agentInbox.resume', '수신 재개') : t('agentInbox.pause', '수신 중지')}
            </Button>}
        </div>

        {message && <p role="status" className="rounded-control bg-card px-4 py-2.5 text-sm font-medium">{message}</p>}

        {/* Step 1: Pending approvals first so urgent human decisions are immediately visible without scrolling. */}
        <section className="nb-agent-section">
            <div className="nb-agent-section-head">
                <h3 className="nb-agent-section-title">
                    {t('agentInbox.pendingApprovals')}
                    {state.pendingApprovals.length > 0 && <Badge variant="secondary">{state.pendingApprovals.length}</Badge>}
                </h3>
                {state.pendingApprovals.length === 0 && <span className="nb-ds-note">{t('agentInbox.noPendingApprovals')}</span>}
            </div>
            {state.pendingApprovals.length > 0 && <ul className="space-y-4">{state.pendingApprovals.map(item => <li key={item.requestId} className="nb-agent-card text-xs">
                <div className="space-y-1">
                    <p className="break-all text-sm font-semibold">{state.clients.find(client => client.clientId === item.clientId)?.label ?? item.clientId}</p>
                    <p className="break-all text-muted-foreground">{t('agentInbox.request')}: {item.requestId} · {item.clientId}</p>
                </div>
                {item.command === 'generation.cancel' ? <>
                    <p className="text-sm font-medium">{t('agentInbox.cancelAction')}</p>
                    <p className="break-all">{t('agentInbox.cancelRun')}: {item.runId}</p>
                    <p>{t('agentInbox.cancelJobCount', { count: item.jobCount })}</p>
                    <p className="break-all text-muted-foreground">{item.jobIds.join(', ')}</p>
                    <p className="text-muted-foreground">{t('agentInbox.cancelEffect')}</p>
                </> : item.command === 'generation.retry_storage' ? <>
                    <p className="text-sm font-medium">{t('agentInbox.storageAction')}</p>
                    <p className="break-all">{t('agentInbox.storageRun')}: {item.runId}</p>
                    <p className="break-all">{t('agentInbox.storageJob')}: {item.jobId}</p>
                    <p className="break-all">{t('agentInbox.storageArtifact')}: {item.artifactId}</p>
                    <p className="text-muted-foreground">{t('agentInbox.storageEffect')}</p>
                </> : item.command === 'artifact.upscale' ? <>
                    <p className="text-sm font-medium">{t('agentInbox.upscaleAction')} · {item.estimatedAnlas} Anlas</p>
                    <p className="break-all text-muted-foreground">{item.artifactId} · {item.width} × {item.height} ({t('agentInbox.upscaleBudgetCap', { maxAnlas: item.maxAnlas })})</p>
                    <p className="text-muted-foreground">{t('agentInbox.upscaleEffect')}</p>
                </> : 'input' in item ? <>
                    <p className="text-sm font-medium">{item.command === 'scene.patch_many' ? t('agentInbox.sceneAuthoringAction', '에셋 설정 편집') : t('agentInbox.folderAuthoringAction', '생성 폴더 설정 편집')}</p>
                    <p className="break-all text-muted-foreground">{item.resourceId} · {t('agentInbox.authoringChangeCount', '{{count}}개 항목', { count: item.changeCount })}</p>
                    {typeof item.input.presetArchived === 'boolean' && <p className="font-medium">{item.input.presetArchived
                        ? t('agentInbox.presetArchive', '이 프리셋을 보관함으로 옮깁니다. 씬과 결과 이미지는 그대로입니다.')
                        : t('agentInbox.presetRestore', '이 프리셋을 보관함에서 복원합니다.')}</p>}
                    {typeof item.input.presetArchived === 'boolean' && alsoChangedPresets(item.resourceId, item.input.presetArchived) > 0 && <p>{item.input.presetArchived
                        ? t('agentInbox.presetArchiveBranch', '하위 폴더 {{count}}개도 함께 보관함으로 옮깁니다.', { count: alsoChangedPresets(item.resourceId, true) })
                        : t('agentInbox.presetRestoreBranch', '함께 보관한 하위 폴더와 보관된 상위 폴더 {{count}}개도 복원합니다.', { count: alsoChangedPresets(item.resourceId, false) })}</p>}
                    <details className="nb-ds-disclosure"><summary>{t('agentInbox.authoringChanges', '바뀌는 내용')}</summary>
                        <div className="mt-2 max-h-96 space-y-2 overflow-y-auto">{authoringRows(item.input).map((row, index) => <label key={index} className="block space-y-1">
                            <span>{row.label}</span><textarea readOnly className="w-full resize-y rounded border bg-background p-2" value={row.value} rows={Math.min(6, Math.max(1, row.value.split('\n').length))} />
                        </label>)}</div>
                    </details>
                    {item.createsFolders && <p>{t('agentInbox.authoringCreatesFolders', '설정된 저장 위치 아래에 폴더를 만듭니다.')}</p>}
                    {item.renamesPathSegments && <p>{t('agentInbox.authoringRenamesFolders', '비어 있는 폴더의 저장 경로를 변경합니다.')}</p>}
                </> : <>
                    <p className="text-sm font-medium">{t('agentInbox.reviewCost', { count: item.imageCount, anlas: item.estimatedAnlas })}</p>
                    <p className="text-muted-foreground">{t('agentInbox.outputEffect')}: {t(item.outputEffect === 'local-output-and-r2' ? 'agentInbox.outputLocalR2' : 'agentInbox.outputLocal')}</p>
                    <p className="break-all text-muted-foreground">{t('agentInbox.reviewedSource')}: {item.sourceIds.join(', ')} · {t('agentInbox.allowedCompatibility')}: {item.compatibilityStatuses.join(', ')}</p>
                    {item.canaryEligible && <p>{t('agentInbox.canaryNotice')}</p>}
                    {renderGenerationPreview(item)}
                </>}
                <div className="space-y-1 text-muted-foreground">
                    <p>{t('agentInbox.approvalExpiry')}: <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time></p>
                    <p>{t('agentInbox.approvalReasons')}: {item.reasons.map(reason => t(`agentInbox.reason_${reason}`, { defaultValue: reason })).join(', ')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button size="sm" disabled={!ready || (!['generation.cancel', 'generation.retry_storage'].includes(item.command ?? 'generation.enqueue') && state.policy.globalPause) || state.policy.mode === 'observe' || Date.parse(item.expiresAt) <= Date.now()}
                        onClick={() => void decide(item, 'canaryEligible' in item && item.canaryEligible ? 'approve-canary' : 'approve')}>
                        {t('canaryEligible' in item && item.canaryEligible ? 'agentInbox.approveCanary' : 'agentInbox.approveOnce')}</Button>
                    <Button size="sm" variant="outline" disabled={!ready} onClick={() => void decide(item, 'reject')}>{t('agentInbox.rejectApproval')}</Button>
                    {state.policy.mode === 'observe' && <span className="text-xs text-muted-foreground">{t('agentInbox.reason_AGENT_OBSERVE_ONLY', '현재 모드는 조회만 허용합니다')}</span>}
                    {state.policy.mode !== 'observe' && state.policy.globalPause && !['generation.cancel', 'generation.retry_storage'].includes(item.command ?? 'generation.enqueue') && <span className="text-xs text-muted-foreground">{t('agentInbox.reason_AGENT_GLOBAL_PAUSE', '새 생성 등록이 일시 중지되어 있습니다')}</span>}
                </div>
            </li>)}</ul>}
        </section>

        {/* Step 2: Registered AI clients + compact registration disclosure */}
        <section className="nb-agent-section">
            <div className="nb-agent-section-head">
                <h3 className="nb-agent-section-title">
                    {t('agentInbox.clients', '등록된 AI 접속')}
                    {state.clients.length > 0 && <span className="tabular-nums text-xs font-medium text-muted-foreground">{state.clients.length}</span>}
                </h3>
            </div>
            {state.clients.length > 0 && <ul className="space-y-3" aria-label={t('agentInbox.clients', '등록된 AI 접속')}>
                {state.clients.map(client => <li key={client.clientId} data-client-id={client.clientId} className="nb-agent-card">
                    <div className="nb-agent-client-top">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="break-words text-sm font-semibold">{client.label}</span>
                            <span className="font-mono text-xs text-muted-foreground" title={client.clientId}>{shortIdSuffix(client.clientId)}</span>
                            {client.revokedAt && <Badge variant="outline">{t('agentInbox.revoked', '권한 폐기됨')}</Badge>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button variant="outline" size="sm" disabled={!ready || client.revokedAt !== null} onClick={() => {
                                void navigator.clipboard.writeText(JSON.stringify({ workspaceId: state.workspaceId, clientId: client.clientId, keyId: client.keyId, actorKind: client.actorKind }, null, 2))
                                    .then(() => setMessage(t('agentInbox.copied', '비밀키가 없는 접속 정보를 복사했습니다.')))
                                    .catch(() => setMessage(t('agentInbox.copyFailed', '접속 정보를 복사하지 못했습니다.')))
                            }}>{t('agentInbox.copyConnection', '접속 정보 복사')}</Button>
                            <Button variant="ghost" size="sm" disabled={!ready || client.revokedAt !== null} onClick={() => void change('rotate', client.clientId)}>{t('agentInbox.rotate', '키 교체')}</Button>
                            <Button variant="ghost" size="sm" disabled={!ready || client.revokedAt !== null} onClick={() => void change('revoke', client.clientId)}>{t('agentInbox.revoke', '권한 폐기')}</Button>
                        </div>
                    </div>
                    <div className="nb-agent-client-toggles">
                        <label className="nb-agent-toggle-pill">
                            <input className="choice-checkbox" type="checkbox" disabled={!ready || client.revokedAt !== null}
                                aria-label={t('agentInbox.alwaysApproveEditingFor', { client: client.label })}
                                checked={state.workspaceId !== null && hasAgentAuthoringConsent(state.authoringConsent, state.workspaceId, client.clientId)}
                                onChange={event => void changeEditingApproval(client.clientId, event.target.checked)} />
                            <span>{t('agentInbox.alwaysApproveEditing')}</span>
                        </label>
                        <label className="nb-agent-toggle-pill">
                            <input className="choice-checkbox" type="checkbox" disabled={!ready || client.revokedAt !== null}
                                aria-label={t('agentInbox.alwaysApproveGenerationFor', { client: client.label })}
                                checked={state.workspaceId !== null && hasAgentGenerationConsent(state.generationConsent, state.workspaceId, client.clientId)}
                                onChange={event => void changeGenerationApproval(client.clientId, event.target.checked)} />
                            <span>{t('agentInbox.alwaysApproveGeneration')}</span>
                        </label>
                    </div>
                </li>)}
            </ul>}

            <details className="nb-ds-disclosure" open={state.clients.length === 0}>
                <summary>{t('agentInbox.register', 'AI 접속 등록')}</summary>
                <div className="nb-ds-disclosure-body space-y-3">
                    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); if (ready && label.trim()) void change('register', label.trim()) }}>
                        <Input aria-label={t('agentInbox.clientLabel', 'AI 접속 이름')} placeholder={t('agentInbox.clientPlaceholder', '예: 로컬 작업 도우미')}
                            className="min-w-0 flex-1" value={label} maxLength={100} disabled={!ready} onChange={event => setLabel(event.target.value)} />
                        <Button disabled={!ready || !label.trim()} type="submit">{t('agentInbox.register', 'AI 접속 등록')}</Button>
                    </form>
                    <p className="nb-ds-note">{t('agentInbox.registrationScope')}</p>
                </div>
            </details>
        </section>

        {/* Step 3: Progressive disclosures for policy, recent activity, setup guide, and capabilities */}
        <section className="space-y-1">
            <details className="nb-ds-disclosure">
                <summary>
                    <span>{t('agentInbox.executionPolicy')}</span>
                    <span className="ml-auto mr-2 text-xs font-normal text-muted-foreground">{policyModeSummary}</span>
                </summary>
                <div className="nb-ds-disclosure-body">
                    <AgentPolicyForm key={`${state.policy.revision}:${state.policy.mode}:${state.policy.globalPause}`} policy={state.policy}
                        disabled={!ready}
                        onSave={async (revision, next) => {
                            setMessage(null)
                            try { await runtime.changePolicy(revision, next); setMessage(t('agentInbox.policySaved')) }
                            catch (error) { setMessage(t('agentInbox.policySaveFailed')); throw error }
                        }} />
                </div>
            </details>

            {state.recent.length > 0 && <details className="nb-ds-disclosure">
                <summary>
                    <span>{t('agentInbox.recent', '이번 실행의 최근 요청')}</span>
                    <span className="ml-auto mr-2 tabular-nums text-xs font-normal text-muted-foreground">{state.recent.length}</span>
                </summary>
                <div className="nb-ds-disclosure-body">
                    <ul className="nb-stack-list">{state.recent.map(item => {
                        const actionLabel = item.cancelRequested
                            ? t('agentInbox.recentCancel', '작업 중단 요청')
                            : item.storageRegistered
                                ? t('agentInbox.recentStorage', '결과 등록 복구')
                                : item.batchId
                                    ? t('agentInbox.recentGeneration', '이미지 생성 작업')
                                    : t('agentInbox.recentRequest', 'AI 요청')
                        const liveRun = item.batchId && !item.cancelRequested && !item.storageRegistered
                            ? liveRunFor(item.batchId)
                            : undefined
                        const displayState = liveBatchState(liveRun) ?? item.state
                        const statusText = item.cancelRequested
                            ? t('agentInbox.cancelRequested')
                            : item.storageRegistered
                                ? t('agentInbox.storageRegistered')
                                : t(`agentInbox.state_${displayState}`, RECENT_STATE_FALLBACKS[displayState] ?? displayState)
                        const liveJobs = liveRun && liveRun.state !== 'persisted' && liveRun.totalJobs > 0
                            ? t('agentInbox.trayJobs', { done: liveRun.completedJobs, total: liveRun.totalJobs })
                            : null
                        return <li key={item.requestId} className="nb-stack-row justify-between text-sm">
                            <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate font-medium text-foreground">{actionLabel}</span>
                                <span className="font-mono text-xs text-muted-foreground" title={item.requestId}>{shortIdSuffix(item.requestId)}</span>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                                <span className="text-xs text-muted-foreground" data-live-state={liveRun ? liveRun.state : undefined}>
                                    {statusText}{liveJobs && ` · ${liveJobs}`}
                                </span>
                                {item.batchId && <Link className="text-xs font-medium text-primary underline underline-offset-4" data-batch-id={item.batchId} to="/" onClick={() => useQueueStore.getState().setSelectedBatchId(item.batchId!)}>{t(item.cancelRequested || item.storageRegistered ? 'agentInbox.openTargetBatch' : 'agentInbox.openBatch')}</Link>}
                            </div>
                        </li>
                    })}</ul>
                </div>
            </details>}

            <details className="nb-ds-disclosure">
                <summary>{t('readableChoices.connectionDetails')}</summary>
                <div className="nb-ds-disclosure-body space-y-2">
                    {state.workspaceId && <p className="break-all text-xs text-muted-foreground">{t('agentInbox.workspace', '작업공간 ID')}: <code className="font-mono">{state.workspaceId}</code></p>}
                    <p className="nb-ds-note">{t('agentInbox.keyStorage', '비밀키는 Windows 자격 증명 저장소에 보관됩니다. 접속 정보를 복사해 외부 제출 도구에 전달할 수 있으며, 키 교체 후에는 새 접속 정보를 사용해야 합니다.')}</p>
                </div>
            </details>

            {state.capabilities.length > 0 && <details className="nb-ds-disclosure">
                <summary>{t('agentInbox.capabilities', '요청별 지원 상태')}</summary>
                <div className="nb-ds-disclosure-body nb-ds-strata">
                    {[true, false].map(available => {
                        const items = state.capabilities.filter(capability => capability.available === available)
                        return items.length > 0 && <section key={String(available)}>
                            <div className="nb-stratum-head">
                                <h4 className="nb-stratum-title">{available ? t('agentInbox.available', '사용 가능') : t('agentInbox.notAvailable', '현재 사용 불가')}</h4>
                                <span className="nb-stratum-meta">{items.length}</span>
                            </div>
                            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-x-5 gap-y-1.5 text-xs">{items.map(capability => <li key={capability.command} title={capability.command}>
                                {t(`agentInbox.cap_${capability.command}`, CAPABILITY_FALLBACKS[capability.command] ?? capability.command)}
                            </li>)}</ul>
                        </section>
                    })}
                </div>
            </details>}
        </section>
    </div>
}
