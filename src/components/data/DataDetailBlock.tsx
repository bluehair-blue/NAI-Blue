import { useCallback, useRef } from 'react'
import { OverflowRow } from '@/components/workbench/OverflowRow'
import { useTranslation } from 'react-i18next'
import { ClipboardCopy, RotateCcw, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ErrorGuidanceCard } from '@/components/diagnostics/ErrorGuidanceCard'
import { PageSide, ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import type { DiagnosticEvent } from '@/domain/diagnostics/types'
import type { DataSectionId } from '@/domain/workbench/section-routes'
import { daysRemainingUntilExpiry, type UnifiedTrashRow } from '@/domain/workbench/trash-ordering'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { copyDiagnosticEvent } from '@/services/diagnostics/exporter'
import type { MetadataBatchItem } from '@/services/metadata/batch-metadata-reader'
import type { AgentWorkspaceBridgeStatus } from '@/services/agent/agent-workspace-runtime'
import type { AssetProfile } from '@/types/asset-profile'

export interface DataInfoRow {
    readonly id: string
    readonly fileName: string
    readonly sizeBytes: number
    readonly mimeType: string
    readonly previewUrl?: string | null
    readonly status: 'found' | 'empty' | 'failed'
    readonly error?: string | null
    readonly metadata: MetadataBatchItem['metadata']
}

export interface DataDetailBlockProps {
    readonly section: DataSectionId
    readonly selectedInfo: DataInfoRow | null
    readonly selectedTrash: UnifiedTrashRow | null
    readonly selectedTrashCount: number
    readonly onRestoreTrash: () => void
    readonly onPurgeTrash: () => void
    readonly r2Profile: AssetProfile
    readonly backupMeta: {
        readonly lastBackupTime: string | null
        readonly lastAutoBackupTime: string | null
        readonly blockingReason: string | null
    }
    readonly syncPhaseLabel: string
    readonly agentBridgeStatus: AgentWorkspaceBridgeStatus
    readonly selectedLog: DiagnosticEvent | null
    readonly onCloseMobileDetail?: () => void
}

function formatBytes(bytes: number): string {
    if (bytes <= 0) return '—'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function KvRow({ label, value, numeric = false }: { label: string; value?: string | number | null; numeric?: boolean }) {
    if (value === undefined || value === null || value === '') return null
    return (
        <>
            <dt>{label}</dt>
            <dd className={numeric ? 'tabular-nums text-xs' : undefined}>{String(value)}</dd>
        </>
    )
}

export function DataDetailBlock({
    section,
    selectedInfo,
    selectedTrash,
    selectedTrashCount,
    onRestoreTrash,
    onPurgeTrash,
    r2Profile,
    backupMeta,
    syncPhaseLabel,
    agentBridgeStatus,
    selectedLog,
    onCloseMobileDetail,
}: DataDetailBlockProps) {
    const { t } = useTranslation()
    const blockRef = useRef<HTMLElement | null>(null)

    const focusSide = useCallback(() => {
        blockRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'data-detail',
        title: t('dataHub.detailTitle', '상세'),
        slot: 'side',
        page: 'data',
        ref: blockRef,
        onFocus: focusSide,
        canLeave: () => true,
        onLeave: () => {
            onCloseMobileDetail?.()
            workbenchFocusRegistry.goToZone('data-main', false)
            return true
        },
    })

    const r2Configured = Boolean(r2Profile.r2.accountId && r2Profile.r2.bucket)

    return (
        <PageSide blockId="data-detail" elementRef={blockRef}>
            <div className="nb-ds-side-head">
                <ZoneHead
                    title={t('dataHub.detailTitle', '상세')}
                    zoneId="data-detail"
                    slot="side"
                    actions={
                        onCloseMobileDetail ? (
                            <button
                                type="button"
                                className="nb-act nb-ds-mobile-only text-xs"
                                aria-label="상세 패널 닫기"
                                onClick={onCloseMobileDetail}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                                <span>닫기</span>
                            </button>
                        ) : undefined
                    }
                />
            </div>

            {section === 'info' && (
                selectedInfo ? (
                    <div className="flex flex-col gap-4" data-testid="data-detail-info">
                        <div className="nb-ds-side-name">
                            <b>{selectedInfo.fileName}</b>
                            <small>
                                {formatBytes(selectedInfo.sizeBytes)}
                                {selectedInfo.mimeType ? ` · ${selectedInfo.mimeType}` : ''}
                            </small>
                        </div>

                        {selectedInfo.previewUrl && (
                            <div className="nb-ds-shot">
                                <img src={selectedInfo.previewUrl} alt={selectedInfo.fileName} />
                            </div>
                        )}

                        {selectedInfo.metadata ? (
                            <dl className="nb-ds-kv">
                                <KvRow label="프롬프트" value={selectedInfo.metadata.prompt || '없음'} />
                                <KvRow label="UC" value={selectedInfo.metadata.negativePrompt} />
                                <KvRow label="모델" value={selectedInfo.metadata.model} />
                                <KvRow
                                    label="해상도"
                                    value={selectedInfo.metadata.width && selectedInfo.metadata.height
                                        ? `${selectedInfo.metadata.width} × ${selectedInfo.metadata.height}`
                                        : null}
                                />
                                <KvRow label="샘플러" value={selectedInfo.metadata.sampler} />
                                <KvRow label="스케줄러" value={selectedInfo.metadata.scheduler} />
                                <KvRow label="스텝" value={selectedInfo.metadata.steps} />
                                <KvRow label="CFG" value={selectedInfo.metadata.cfgScale} />
                                <KvRow label="시드" value={selectedInfo.metadata.seed} numeric />
                                <KvRow
                                    label="캐릭터 수"
                                    value={selectedInfo.metadata.characterPrompts.length > 0
                                        ? `${selectedInfo.metadata.characterPrompts.length}명`
                                        : null}
                                />
                            </dl>
                        ) : (
                            <p className="nb-ds-note">
                                {selectedInfo.error ?? t('dataHub.metadata.noMetadataDetail', '이 이미지에는 읽을 수 있는 생성 정보가 없어요.')}
                            </p>
                        )}
                    </div>
                ) : (
                    <p className="nb-ds-note py-6 text-center">
                        {t('dataHub.info.emptyDetail', '이미지를 읽고 고르면 여기에 프롬프트와 생성 세팅이 보여요.')}
                    </p>
                )
            )}

            {section === 'trash' && (
                selectedTrash ? (
                    <div className="flex flex-col gap-4" data-testid="data-detail-trash">
                        <div className="nb-ds-side-name">
                            <b>{selectedTrash.title}</b>
                            <small>{selectedTrash.kindLabel}</small>
                        </div>

                        {selectedTrash.previewUrl && (
                            <div className="nb-ds-shot">
                                <img src={selectedTrash.previewUrl} alt={selectedTrash.title} />
                            </div>
                        )}

                        <dl className="nb-ds-kv">
                            <KvRow label="원래 자리" value={selectedTrash.location} />
                            <KvRow label="지운 날" value={new Date(selectedTrash.deletedAt).toLocaleDateString('ko-KR')} />
                            <KvRow label="남은 기간" value={`${daysRemainingUntilExpiry(selectedTrash.expiresAt)}일`} />
                            <KvRow
                                label="포함 이미지"
                                value={selectedTrash.imageCount !== undefined && selectedTrash.imageCount > 0
                                    ? `${selectedTrash.imageCount}장`
                                    : null}
                            />
                            <KvRow
                                label="연결된 씬"
                                value={selectedTrash.linkedSceneCount && selectedTrash.linkedSceneCount > 0
                                    ? `${selectedTrash.linkedSceneCount}개 · 되살리면 다시 연결돼요`
                                    : null}
                            />
                            <KvRow label="프롬프트" value={selectedTrash.promptSummary} />
                            <KvRow label="UC" value={selectedTrash.negativePromptSummary} />
                        </dl>

                        <OverflowRow label="휴지통 항목" align="start" className="pt-2">
                            <Button type="button" size="sm" onClick={onRestoreTrash}>
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                {selectedTrashCount > 1 ? `고른 ${selectedTrashCount}개 되살리기` : '되살리기'}
                            </Button>
                            <Button type="button" size="sm" variant="destructive" onClick={onPurgeTrash}>
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                {selectedTrashCount > 1 ? `${selectedTrashCount}개 영구 삭제` : '영구 삭제'}
                            </Button>
                        </OverflowRow>
                    </div>
                ) : (
                    <p className="nb-ds-note py-6 text-center">
                        {t('dataHub.trash.emptyDetail', '휴지통에서 항목을 고르면 여기에 자세히 보여요.')}
                    </p>
                )
            )}

            {section === 'r2' && (
                <div className="flex flex-col gap-4" data-testid="data-detail-r2">
                    <div className="nb-ds-side-name">
                        <b>{t('dataHub.r2.detailTitle', '준비 상태')}</b>
                        <small>Cloudflare R2</small>
                    </div>
                    <dl className="nb-ds-kv">
                        <KvRow label="계정 · 버킷" value={r2Configured ? `${r2Profile.r2.bucket}` : '설정 필요'} />
                        <KvRow label="프리픽스" value={r2Profile.r2.keyPrefix || '(루트)'} numeric />
                        <KvRow label="공개 기본 주소" value={r2Profile.r2.publicBaseUrl || '비공개'} />
                    </dl>
                    <p className="nb-ds-note">
                        {t('dataHub.r2.detailNote', '폴더의 이미지를 Cloudflare R2 버킷에 올려 공유 링크로 쓸 수 있어요. R2 비밀 키는 OS 보안 저장소에만 두고 백업이나 동기화에 포함하지 않아요.')}
                    </p>
                </div>
            )}

            {section === 'backup' && (
                <div className="flex flex-col gap-4" data-testid="data-detail-backup">
                    <div className="nb-ds-side-name">
                        <b>{t('dataHub.backup.detailTitle', '백업 상태')}</b>
                        <small>{t('dataHub.backup.detailSub', '설정 · 프리셋 · 이미지 주석')}</small>
                    </div>
                    <dl className="nb-ds-kv">
                        <KvRow
                            label="마지막 내보내기"
                            value={backupMeta.lastBackupTime ? new Date(backupMeta.lastBackupTime).toLocaleString('ko-KR') : '기록 없음'}
                        />
                        <KvRow
                            label="마지막 스냅샷"
                            value={backupMeta.lastAutoBackupTime ? new Date(backupMeta.lastAutoBackupTime).toLocaleString('ko-KR') : '기록 없음'}
                        />
                        <KvRow
                            label="복원 가능 여부"
                            value={backupMeta.blockingReason ? '진행 중 작업 있음 (차단됨)' : '지금 복원 가능'}
                        />
                    </dl>
                    <p className="nb-ds-note">
                        {t('dataHub.backup.pathPrivacyNote', '백업 파일에는 이 PC의 폴더 경로가 들어가요. 다른 사람에게 줄 때는 확인해 주세요. API 토큰과 R2 키는 절대 포함되지 않아요.')}
                    </p>
                </div>
            )}

            {section === 'sync' && (
                <div className="flex flex-col gap-4" data-testid="data-detail-sync">
                    <div className="nb-ds-side-name">
                        <b>{t('dataHub.sync.detailTitle', '연결 상태')}</b>
                        <small>{syncPhaseLabel}</small>
                    </div>
                    <dl className="nb-ds-kv">
                        <KvRow label="오가는 것" value="프리셋, 생성 세팅" />
                        <KvRow label="보내지 않는 것" value="API 토큰, 이미지, 폴더 경로, 진단 로그" />
                    </dl>
                </div>
            )}

            {section === 'agents' && (
                <div className="flex flex-col gap-4" data-testid="data-detail-agents">
                    <div className="nb-ds-side-name">
                        <b>{t('dataHub.agents.detailTitle', 'AI 작업공간 상태')}</b>
                        <small>{agentBridgeStatus.running ? '감시 중' : '중지됨'}</small>
                    </div>
                    <dl className="nb-ds-kv">
                        <KvRow label="상태 버전" value={agentBridgeStatus.revision} numeric />
                        <KvRow
                            label="마지막 갱신"
                            value={agentBridgeStatus.lastSnapshotAt ? new Date(agentBridgeStatus.lastSnapshotAt).toLocaleString('ko-KR') : '없음'}
                        />
                        <KvRow
                            label="마지막 결과"
                            value={
                                agentBridgeStatus.lastResult === 'applied'
                                    ? '적용됨'
                                    : agentBridgeStatus.lastResult === 'rejected'
                                        ? '거절됨'
                                        : agentBridgeStatus.lastResult === 'stale'
                                            ? '이전 버전으로 보류됨'
                                            : null
                            }
                        />
                    </dl>
                    <p className="nb-ds-note">
                        {t('dataHub.agents.detailNote', '토큰, R2 키, 이미지 원본, 진단 로그는 에이전트 작업공간에 노출되지 않아요.')}
                    </p>
                </div>
            )}

            {section === 'logs' && (
                selectedLog ? (
                    <div className="flex flex-col gap-4" data-testid="data-detail-logs">
                        <ErrorGuidanceCard
                            event={selectedLog}
                            testId="data-detail-guidance-card"
                        />

                        <OverflowRow label="진단 기록" align="start">
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => { void copyDiagnosticEvent(selectedLog, 'summary') }}
                            >
                                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                                요약 복사
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => { void copyDiagnosticEvent(selectedLog, 'full') }}
                            >
                                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                                전체 로그 복사
                            </Button>
                        </OverflowRow>
                    </div>
                ) : (
                    <p className="nb-ds-note py-6 text-center">
                        {t('dataHub.logs.emptyDetail', '진단 기록을 고르면 원인과 해결 방법이 여기에 보여요.')}
                    </p>
                )
            )}
        </PageSide>
    )
}
