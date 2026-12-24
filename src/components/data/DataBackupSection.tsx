import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Database, Download, HardDrive, History, Loader2, Trash2, Upload } from 'lucide-react'
import { RestoreDialog } from '@/components/backup/RestoreDialog'
import { StoreSnapshotRestoreDialog } from '@/components/backup/StoreSnapshotRestoreDialog'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/use-toast'
import { OverflowRow } from '@/components/workbench/OverflowRow'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import type { CacheStats } from '@/domain/image-index/types'
import {
    ASSET_PROFILE_FILE_RESTORE_KEY,
    createCurrentBackupEnvelopeV3,
    createFullAutoBackup,
    DISK_AUTO_BACKUP_LAST_KEY,
    prepareBackupRestore,
    type PreparedBackupRestore,
} from '@/lib/auto-backup'
import { relaunchApplication } from '@/lib/app-relaunch'
import { getStoreSizes, importAllData } from '@/lib/indexed-db'
import { openNativeFileDialog, saveNativeFileDialog } from '@/platform/native-file-dialog'
import { readNativeTextFile, writeNativeTextFile } from '@/platform/native-file-system'
import { isMobileRuntime } from '@/platform/runtime'
import {
    loadRawAssetProfileFile,
    restoreRawAssetProfileFile,
    restoreRawAssetProfileFilePreimage,
} from '@/services/asset-profile-file'
import {
    consumePostRestoreMissingPaths,
    describeActiveBlockingWork,
    executeGuardedRestore,
    snapshotAnnotationsBeforeBackup,
    subscribeActiveBlockingWork,
} from '@/services/backup/backup-restore-coordinator'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { getSafeErrorGuidance } from '@/services/diagnostics/error-registry'

const STORE_LABELS: Readonly<Record<string, string>> = {
    'nai-blue-workbench-data': '폴더 · 씬 · 프리셋 · 캐릭터',
    'nai-blue-workbench-state': '작업공간 상태',
    'nai-blue-workbench-scenes': '씬 작업 기록',
    'nai-blue-workbench-migration-journal': '데이터 이관 기록',
    'nai-blue-workbench-migration-snapshot': '데이터 이관 백업',
    'nai-blue-prompt-presets': '프롬프트 프리셋',
    'nai-blue-prompt-library': '프롬프트 라이브러리',
    'nai-blue-workflow-drafts': '작업 초안',
    'nai-blue-composition-repository': '프롬프트 · 조합 저장소',
    'nai-blue-composition-migration-backup': '조합 이관 백업',
    'nai-blue-generation-folder-documents': '생성 폴더 목록',
    'nai-blue-generation-folder-authority': '생성 폴더 기준 정보',
    'nai-blue-generation-folder-v1-preimage': '생성 폴더 이전 백업',
    'nai-blue-scene-documents': '씬 문서',
    'nai-blue-scene-authority': '씬 기준 정보',
    'nai-blue-scene-presentation': '씬 표시 설정',
    'nai-blue-scene-output-portable-tokens': '폴더 경로 연결 정보',
    'nai-blue-folder-migration-map': '폴더 이관 매핑',
    'nai-blue-wildcards': '와일드카드',
    'nai-blue-auth': '계정 정보 (토큰 제외)',
    'nai-blue-scenes': '씬 (구버전 호환)',
    'nai-blue-presets': '프리셋 (구버전 호환)',
    'nai-blue-character-prompts': '캐릭터 프롬프트',
    'nai-blue-character-store': '캐릭터 저장소',
    'nai-blue-character-rotation': '캐릭터 순환 설정',
    'nai-blue-generation': '생성 상태',
    'nai-blue-queue': '대기열',
    'nai-blue-queue-repository': '대기열 저장소',
    'nai-blue-durable-generation-queue': '대기열 복구 기록',
    'nai-blue-settings': '설정',
    'nai-blue-theme': '테마 · 밝기',
    'nai-blue-shortcuts': '단축키',
    'nai-blue-style-lab': '그림체 연구소',
    'nai-blue-style-lab-events': '그림체 연구소 기록',
    'nai-blue-trash': '휴지통',
    'nai-blue-tools': '스마트 툴',
    'nai-blue-fragments': '프래그먼트',
    'nai-blue-asset-module': 'R2 업로드 설정',
    'nai-blue-asset-modules': 'R2 업로드 설정',
    'nai-blue-r2-upload-queue': 'R2 업로드 대기열',
    'nai-blue-library': '라이브러리 (이관 호환)',
    'nai-blue-image-annotations': '이미지 주석 백업',
    'nai-blue-image-annotations-backup': '이미지 주석 백업',
    'nai-blue-vibe-cache': '바이브 캐시',
    'nai-blue-encoded-vibe': '인코딩된 바이브',
    'nai-blue-agent-execution': 'AI 작업 기록',
    'nai-blue-update': '업데이트 상태',
    'nai-blue-layout': '화면 배치',
    'nai-blue-diagnostics': '진단 기록',
}

function labelForStoreKey(key: string): string {
    return STORE_LABELS[key] ?? '기타 내부 데이터'
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export interface DataBackupSectionHandle {
    exportBackup: () => Promise<void>
    importBackup: () => Promise<void>
}

export interface DataBackupSectionProps {
    readonly onMetaChange?: (meta: {
        lastBackupTime: string | null
        lastAutoBackupTime: string | null
        blockingReason: string | null
    }) => void
}

export const DataBackupSection = forwardRef<DataBackupSectionHandle, DataBackupSectionProps>(
    function DataBackupSection({ onMetaChange }, ref) {
        const { t } = useTranslation()
        const backupFileInputRef = useRef<HTMLInputElement>(null)
        const [isExporting, setIsExporting] = useState(false)
        const [isImporting, setIsImporting] = useState(false)
        const [isCreatingAutoBackup, setIsCreatingAutoBackup] = useState(false)
        const [pendingBackupRestore, setPendingBackupRestore] = useState<PreparedBackupRestore | null>(null)
        const [restoreDialogOpen, setRestoreDialogOpen] = useState(false)
        const [storeSnapshotRestoreDialogOpen, setStoreSnapshotRestoreDialogOpen] = useState(false)
        const [storeSizes, setStoreSizes] = useState<Record<string, number>>({})
        const [thumbCacheStats, setThumbCacheStats] = useState<CacheStats | null>(null)
        const [isClearingCache, setIsClearingCache] = useState(false)
        const [clearCacheConfirmOpen, setClearCacheConfirmOpen] = useState(false)
        const [lastBackupTime, setLastBackupTime] = useState<string | null>(null)
        const [lastAutoBackupTime, setLastAutoBackupTime] = useState<string | null>(null)
        const [missingPathsWarning, setMissingPathsWarning] = useState<readonly string[]>([])

        const refreshSizesAndCache = useCallback(async () => {
            try {
                const sizes = await getStoreSizes()
                setStoreSizes(sizes)
            } catch (err) {
                console.warn('[DataBackup] Failed to read store sizes:', err)
            }
            try {
                const stats = await getRuntimeImageIndex().getCacheStats()
                setThumbCacheStats(stats)
            } catch (err) {
                console.warn('[DataBackup] Failed to read thumbnail cache stats:', err)
            }
        }, [])

        useEffect(() => {
            const lastBackup = localStorage.getItem('nai-blue-last-backup-time')
            if (lastBackup) setLastBackupTime(lastBackup)
            const lastAutoBackup = localStorage.getItem(DISK_AUTO_BACKUP_LAST_KEY)
            if (lastAutoBackup) {
                const parsed = Number(lastAutoBackup)
                if (Number.isFinite(parsed)) setLastAutoBackupTime(new Date(parsed).toISOString())
            }
            const persistedMissing = consumePostRestoreMissingPaths()
            if (persistedMissing.length > 0) setMissingPathsWarning(persistedMissing)
            void refreshSizesAndCache()
        }, [refreshSizesAndCache])

        const blockingWork = useSyncExternalStore(
            subscribeActiveBlockingWork,
            describeActiveBlockingWork,
            describeActiveBlockingWork,
        )
        useEffect(() => {
            onMetaChange?.({
                lastBackupTime,
                lastAutoBackupTime,
                blockingReason: blockingWork,
            })
        }, [lastBackupTime, lastAutoBackupTime, blockingWork, onMetaChange])

        const prepareImportedBackup = useCallback((content: string) => {
            const blocking = describeActiveBlockingWork()
            if (blocking) {
                toast({
                    title: t('settingsPage.backup.blockedByActiveWork', '진행 중인 작업이 있어 복원할 수 없어요'),
                    description: blocking,
                    variant: 'destructive',
                })
                return
            }
            const parsed = JSON.parse(content) as unknown
            const prepared = prepareBackupRestore(parsed)
            if (!prepared.report.canRestore) {
                toast({
                    title: t('settingsPage.backup.invalidFile', '올바른 백업 파일이 아닙니다.'),
                    description: prepared.report.errors[0]?.message ?? '',
                    variant: 'destructive',
                })
                return
            }
            setPendingBackupRestore(prepared)
        }, [t])

        const handleExportBackup = useCallback(async () => {
            if (isExporting) return
            setIsExporting(true)
            try {
                const snap = await snapshotAnnotationsBeforeBackup()
                if (!snap.snapshotted && (snap.skippedReason === 'export-failed' || snap.skippedReason === 'index-not-ready')) {
                    toast({
                        title: t('settingsPage.backup.annotationsSnapshotWarning', '최신 이미지 주석을 읽지 못해 이전 스냅샷으로 내보냈어요'),
                        variant: 'destructive',
                    })
                }
                const envelope = await createCurrentBackupEnvelopeV3()
                const jsonString = JSON.stringify(envelope, null, 2)
                const dateStr = new Date().toISOString().slice(0, 10)
                const defaultName = `nai-blue-backup-${dateStr}.json`

                if (isMobileRuntime) {
                    const blob = new Blob([jsonString], { type: 'application/json' })
                    const url = URL.createObjectURL(blob)
                    const anchor = document.createElement('a')
                    anchor.href = url
                    anchor.download = defaultName
                    document.body.appendChild(anchor)
                    anchor.click()
                    anchor.remove()
                    URL.revokeObjectURL(url)
                } else {
                    const filePath = await saveNativeFileDialog({
                        defaultPath: defaultName,
                        filters: [{ name: 'JSON', extensions: ['json'] }],
                        title: t('settingsPage.backup.exportTitle', '백업 파일 저장'),
                    })
                    if (!filePath) return
                    await writeNativeTextFile(filePath, jsonString)
                }

                const nowIso = new Date().toISOString()
                localStorage.setItem('nai-blue-last-backup-time', nowIso)
                setLastBackupTime(nowIso)
                toast({
                    title: t('settingsPage.backup.exportSuccess', '백업 파일을 내보냈어요'),
                    variant: 'success',
                })
            } catch (error) {
                const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.export', category: 'local_io' })
                toast({
                    title: t('settingsPage.backup.exportFailed', '백업을 내보내지 못했어요'),
                    description: guidance.cause,
                    variant: 'destructive',
                })
            } finally {
                setIsExporting(false)
            }
        }, [isExporting, t])

        const handleImportBackup = useCallback(async () => {
            if (isImporting) return
            const blocking = describeActiveBlockingWork()
            if (blocking) {
                toast({
                    title: t('settingsPage.backup.blockedByActiveWork', '진행 중인 작업이 있어 복원할 수 없어요'),
                    description: blocking,
                    variant: 'destructive',
                })
                return
            }

            if (isMobileRuntime) {
                backupFileInputRef.current?.click()
                return
            }

            try {
                const filePath = await openNativeFileDialog({
                    directory: false,
                    multiple: false,
                    filters: [{ name: 'JSON', extensions: ['json'] }],
                    title: t('settingsPage.backup.importTitle', '백업 파일 선택'),
                })
                if (!filePath || typeof filePath !== 'string') return
                const content = await readNativeTextFile(filePath)
                prepareImportedBackup(content)
            } catch (error) {
                const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.import-read', category: 'local_io' })
                toast({
                    title: t('settingsPage.backup.importFailed', '백업 파일을 읽지 못했어요'),
                    description: guidance.cause,
                    variant: 'destructive',
                })
            }
        }, [isImporting, prepareImportedBackup, t])

        useImperativeHandle(ref, () => ({
            exportBackup: handleExportBackup,
            importBackup: handleImportBackup,
        }), [handleExportBackup, handleImportBackup])

        const handleMobileBackupFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            try {
                prepareImportedBackup(await file.text())
            } catch (error) {
                const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.import-mobile', category: 'local_io' })
                toast({
                    title: t('settingsPage.backup.importFailed', '백업 파일을 읽지 못했어요'),
                    description: guidance.cause,
                    variant: 'destructive',
                })
            }
        }

        const handleConfirmImportRestore = async () => {
            if (!pendingBackupRestore) return
            const prepared = pendingBackupRestore
            setPendingBackupRestore(null)
            setIsImporting(true)
            setMissingPathsWarning([])

            try {
                const assetProfilePreimage = prepared.assetProfileJson !== undefined
                    ? await loadRawAssetProfileFile()
                    : null

                let indexedDbMutated = false
                const guarded = await executeGuardedRestore(async () => {
                    const result = await importAllData(prepared.restorePayload)
                    if (result.success.length > 0) indexedDbMutated = true
                    if (result.failed.length > 0) {
                        return {
                            restored: result.success,
                            failed: result.failed,
                        }
                    }

                    if (prepared.assetProfileJson !== undefined) {
                        try {
                            await restoreRawAssetProfileFile(prepared.assetProfileJson)
                        } catch {
                            if (assetProfilePreimage) {
                                await restoreRawAssetProfileFilePreimage(assetProfilePreimage).catch(() => undefined)
                            }
                            return {
                                restored: result.success,
                                failed: [ASSET_PROFILE_FILE_RESTORE_KEY],
                            }
                        }
                    }

                    return {
                        restored: result.success,
                        failed: [],
                    }
                }, { scope: 'full' })

                if (guarded.blockedReason || !guarded.result || (guarded.result.failed?.length ?? 0) > 0) {
                    toast({
                        title: t('settingsPage.backup.restoreFailed', '백업을 복원하지 못했어요'),
                        description: guarded.blockedReason
                            ?? guarded.result?.failed?.join(', ')
                            ?? '',
                        variant: 'destructive',
                    })
                    if (indexedDbMutated) {
                        await relaunchApplication()
                    }
                    return
                }

                if (guarded.sync && guarded.sync.missingAbsolutePaths.length > 0) {
                    setMissingPathsWarning(guarded.sync.missingAbsolutePaths)
                }

                toast({
                    title: t('settingsPage.backup.restoreSuccess', '백업을 복원했어요. 앱을 다시 열어요.'),
                    description: t(
                        'settingsPage.backup.credentialReentryRequired',
                        '토큰은 백업에 포함되지 않으므로 필요하면 설정 > NovelAI 계정에서 다시 입력해 주세요.',
                    ),
                    variant: 'success',
                })
                await relaunchApplication()
            } catch (error) {
                const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.restore', category: 'persistence' })
                toast({
                    title: t('settingsPage.backup.restoreFailed', '백업을 복원하지 못했어요'),
                    description: guidance.cause,
                    variant: 'destructive',
                })
            } finally {
                setIsImporting(false)
            }
        }

        const handleCreateAutoSnapshot = async () => {
            if (isCreatingAutoBackup) return
            setIsCreatingAutoBackup(true)
            try {
                const snap = await snapshotAnnotationsBeforeBackup()
                if (!snap.snapshotted && (snap.skippedReason === 'export-failed' || snap.skippedReason === 'index-not-ready')) {
                    toast({
                        title: t('settingsPage.backup.annotationsSnapshotWarning', '최신 이미지 주석을 읽지 못해 이전 스냅샷으로 저장했어요'),
                        variant: 'destructive',
                    })
                }
                const created = await createFullAutoBackup({ force: true })
                if (created.status === 'created') {
                    const nowIso = new Date().toISOString()
                    setLastAutoBackupTime(nowIso)
                    toast({
                        title: t('settingsPage.backup.snapshotCreated', '자동 복구 스냅샷을 만들었어요'),
                        variant: 'success',
                    })
                } else {
                    toast({
                        title: t('settingsPage.backup.snapshotFailed', '스냅샷을 만들지 못했어요'),
                        variant: 'destructive',
                    })
                }
            } catch (error) {
                const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.auto-snapshot', category: 'persistence' })
                toast({
                    title: t('settingsPage.backup.snapshotFailed', '스냅샷을 만들지 못했어요'),
                    description: guidance.cause,
                    variant: 'destructive',
                })
            } finally {
                setIsCreatingAutoBackup(false)
            }
        }

        const handleConfirmClearThumbCache = async () => {
            const blocking = describeActiveBlockingWork()
            if (blocking) {
                setClearCacheConfirmOpen(false)
                toast({
                    title: t('settingsPage.backup.thumbCacheBlocked', '진행 중인 작업이 있어 캐시를 비울 수 없어요'),
                    description: blocking,
                    variant: 'destructive',
                })
                return
            }
            setIsClearingCache(true)
            try {
                const nextStats = await getRuntimeImageIndex().clearThumbnailCache()
                setThumbCacheStats(nextStats)
                toast({
                    title: t('settingsPage.backup.thumbCacheCleared', '썸네일 캐시를 비웠어요'),
                    description: t('settingsPage.backup.thumbCacheClearedDesc', '원본 이미지와 즐겨찾기·제외 표시는 그대로예요.\n목록을 열면 필요한 썸네일을 다시 만들어요.'),
                    variant: 'success',
                })
            } catch (error) {
                const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.clear-thumbnail-cache', category: 'local_io' })
                toast({
                    title: t('settingsPage.backup.thumbCacheClearFailed', '썸네일 캐시를 비우지 못했어요'),
                    description: guidance.cause,
                    variant: 'destructive',
                })
            } finally {
                setIsClearingCache(false)
                setClearCacheConfirmOpen(false)
            }
        }

        const totalStoreBytes = Object.values(storeSizes).reduce((sum, n) => sum + n, 0)
        const storeEntries = Object.entries(storeSizes).sort((a, b) => b[1] - a[1])

        return (
            <div className="nb-ds-form" data-testid="data-backup-section">
                <input
                    ref={backupFileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={event => void handleMobileBackupFileChange(event)}
                />

                {blockingWork && (
                    <div className="nb-ds-warn" role="status" data-testid="backup-active-work-warning">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <div>
                            <div className="font-medium">
                                {t('settingsPage.backup.restoreBlockedBanner', '진행 중인 작업이 끝나면 복원할 수 있어요')}
                            </div>
                            <p className="nb-ds-note mt-1">{blockingWork}</p>
                        </div>
                    </div>
                )}

                {missingPathsWarning.length > 0 && (
                    <div className="nb-ds-warn" role="status">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <div>
                            <div className="font-medium">
                                {t('settingsPage.backup.missingPathsTitle', '이 PC에 없는 폴더 경로가 있어요')}
                            </div>
                            <p className="nb-ds-note mt-1">{missingPathsWarning.join(', ')}</p>
                        </div>
                    </div>
                )}

                <section className="nb-ds-sect">
                    <h3 className="nb-ds-sect-title">
                        <Database className="h-4 w-4 text-primary" aria-hidden="true" />
                        {t('settingsPage.backup.manualFileTitle', '수동 백업 파일')}
                    </h3>
                    <p className="nb-ds-note">
                        {t(
                            'settingsPage.backup.manualDesc',
                            '모든 작업 데이터와 설정을 JSON 파일 하나로 내보내고 복원해요.',
                        )}
                    </p>
                    <OverflowRow label="백업 파일" align="start">
                        <Button
                            type="button"
                            disabled={isExporting || isImporting}
                            onClick={() => void handleExportBackup()}
                        >
                            {isExporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                            {t('settingsPage.backup.exportBtn', '백업 내보내기')}
                            <ShortcutBadge actionId="data.export" />
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={isExporting || isImporting || Boolean(blockingWork)}
                            onClick={() => void handleImportBackup()}
                        >
                            {isImporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                            {t('settingsPage.backup.importBtn', '백업 복원')}
                            <ShortcutBadge actionId="data.openFile" />
                        </Button>
                    </OverflowRow>
                </section>

                <section className="nb-ds-sect">
                    <h3 className="nb-ds-sect-title">
                        <History className="h-4 w-4 text-primary" aria-hidden="true" />
                        {t('settingsPage.backup.autoSnapshotTitle', '자동 복구 스냅샷')}
                    </h3>
                    <p className="nb-ds-note">
                        {t(
                            'settingsPage.backup.autoSnapshotDesc',
                            '이전 시점으로 되돌릴 전체·항목별 스냅샷을 Pictures/NAI_Blue_Backup에 보관해요.',
                        )}
                    </p>
                    <OverflowRow label="복구 스냅샷" align="start">
                        <Button
                            type="button"
                            variant="secondary"
                            disabled={isCreatingAutoBackup}
                            onClick={() => void handleCreateAutoSnapshot()}
                        >
                            {isCreatingAutoBackup && <Loader2 className="h-4 w-4 animate-spin" />}
                            {t('settingsPage.backup.createSnapshot', '지금 스냅샷 만들기')}
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={Boolean(blockingWork)}
                            onClick={() => setRestoreDialogOpen(true)}
                        >
                            {t('settingsPage.backup.openFullSnapshots', '전체 스냅샷에서 복원')}
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={Boolean(blockingWork)}
                            onClick={() => setStoreSnapshotRestoreDialogOpen(true)}
                        >
                            {t('settingsPage.backup.openStoreSnapshots', '항목별 스냅샷에서 복원')}
                        </Button>
                    </OverflowRow>
                </section>

                <section className="nb-ds-sect">
                    <div className="nb-ds-row">
                        <h3 className="nb-ds-sect-title">
                            <HardDrive className="h-4 w-4 text-primary" aria-hidden="true" />
                            {t('settingsPage.backup.sizesTitle', '데이터 크기 및 썸네일 캐시')}
                        </h3>
                        <Button type="button" variant="ghost" size="sm" onClick={() => void refreshSizesAndCache()}>
                            {t('common.refresh', '새로고침')}
                        </Button>
                    </div>

                    <div className="nb-ds-summary-box" data-testid="thumb-cache-card">
                        <div>
                            <div className="text-sm font-medium">
                                {t('settingsPage.backup.thumbCacheTitle', '썸네일 캐시')}
                            </div>
                            <p className="nb-ds-note mt-1">
                                {thumbCacheStats
                                    ? t('settingsPage.backup.thumbCacheSummary', '{{size}} · {{count}}개 (최대 {{cap}})', {
                                        size: formatBytes(thumbCacheStats.totalBytes),
                                        count: thumbCacheStats.itemCount,
                                        cap: formatBytes(thumbCacheStats.capBytes),
                                    })
                                    : t('settingsPage.backup.thumbCacheUnavailable', '캐시 크기를 확인하는 중…')}
                            </p>
                        </div>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={isClearingCache || Boolean(blockingWork)}
                            onClick={() => setClearCacheConfirmOpen(true)}
                        >
                            {isClearingCache
                                ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                            {t('settingsPage.backup.clearThumbCache', '캐시 비우기')}
                        </Button>
                    </div>

                    <div className="nb-ds-summary-box">
                        <span className="text-sm font-medium">
                            {t('settingsPage.backup.totalSize', '앱 데이터 합계')}
                        </span>
                        <span className="tabular-nums text-sm font-semibold">{formatBytes(totalStoreBytes)}</span>
                    </div>

                    {storeEntries.length > 0 && (
                        <details className="nb-ds-disclosure">
                            <summary>
                                {t('settingsPage.backup.storeDetailsSummary', '항목별 저장 용량 ({{count}}개)', {
                                    count: storeEntries.length,
                                })}
                            </summary>
                            <div className="nb-ds-disclosure-body">
                                <dl className="nb-ds-kv">
                                    {storeEntries.map(([key, bytes]) => (
                                        <div key={key} className="contents">
                                            <dt>{labelForStoreKey(key)}</dt>
                                            <dd className="tabular-nums">{formatBytes(bytes)}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>
                        </details>
                    )}

                    <p className="nb-ds-foot-note">
                        {t(
                            'settingsPage.backup.securityFootNote',
                            'API 토큰과 R2 비밀 키는 백업 파일·스냅샷에 포함되지 않아요.',
                        )}
                    </p>
                </section>

                <ConfirmDialog
                    open={pendingBackupRestore !== null}
                    onOpenChange={open => { if (!open) setPendingBackupRestore(null) }}
                    title={t('settingsPage.backup.confirmRestoreTitle', '이 백업으로 복원할까요?')}
                    description={t('settingsPage.backup.confirmRestoreDesc')}
                    confirmText={t('settingsPage.backup.confirmRestoreBtn', '복원하고 다시 시작')}
                    variant="destructive"
                    onConfirm={() => void handleConfirmImportRestore()}
                />

                <ConfirmDialog
                    open={clearCacheConfirmOpen}
                    onOpenChange={setClearCacheConfirmOpen}
                    title={t('settingsPage.backup.clearThumbCacheTitle', '썸네일 캐시를 비울까요?')}
                    description={t(
                        'settingsPage.backup.clearThumbCacheDesc',
                        '원본 이미지와 즐겨찾기·제외 표시는 지워지지 않아요. 갤러리를 열면 필요한 썸네일만 다시 만들어요.',
                    )}
                    confirmText={t('settingsPage.backup.clearThumbCacheConfirm', '캐시 비우기')}
                    onConfirm={() => void handleConfirmClearThumbCache()}
                />

                <RestoreDialog open={restoreDialogOpen} onOpenChange={setRestoreDialogOpen} />
                <StoreSnapshotRestoreDialog
                    open={storeSnapshotRestoreDialogOpen}
                    onOpenChange={setStoreSnapshotRestoreDialogOpen}
                />
            </div>
        )
    },
)
