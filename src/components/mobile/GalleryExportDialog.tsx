/**
 * Android Photo Library (MediaStore) export dialog (Phase 13, Decision 31).
 *
 * - Supports single image, multi-select, and full-folder chunked export with live
 *   progress, cancellation, per-chunk failure isolation, and guaranteed unlock in `finally`.
 * - Shows a one-time notice that exported images enter the device gallery and may
 *   be picked up by Google Photos / Samsung Cloud auto-backup.
 * - Surfaces duplicate-numbered files ("name (2).png") in a dedicated section with
 *   inline 1-tap rename via `renameAndroidGalleryExport` (preserving original extension
 *   and reporting per-row errors).
 */

import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, ImageDown, Loader2, Pencil, X } from 'lucide-react'
import '@/styles/mobile-workbench.css'
import { Button } from '@/components/ui/button'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import {
    applyExportFilenamePrefix,
    chunkGalleryExportItems,
    describeGalleryExportErrorCode,
    GALLERY_CLOUD_BACKUP_NOTICE_STORAGE_KEY,
    getAllowedImageExtension,
    sanitizeAlbumSubdir,
    sanitizeGalleryDisplayName,
    summarizeGalleryExportResult,
    type GalleryExportedRecord,
    type GalleryExportFailedRecord,
    type GalleryExportItemSpec,
    type GalleryExportSummary,
} from '@/domain/mobile/gallery-export'
import {
    exportImagesToAndroidGallery,
    renameAndroidGalleryExport,
} from '@/platform/android-mobile-bridge'

export interface GalleryExportDialogProps {
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly items: readonly GalleryExportItemSpec[]
    readonly defaultAlbumSubdir?: string
    /** Optional test/override exporter; defaults to native Android MediaStore bridge. */
    readonly exportBatchImpl?: typeof exportImagesToAndroidGallery
    readonly renameImpl?: typeof renameAndroidGalleryExport
}

function hasSeenCloudNotice(): boolean {
    if (typeof window === 'undefined') return false
    try {
        return window.localStorage.getItem(GALLERY_CLOUD_BACKUP_NOTICE_STORAGE_KEY) === '1'
    } catch {
        return false
    }
}

function markCloudNoticeSeen(): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(GALLERY_CLOUD_BACKUP_NOTICE_STORAGE_KEY, '1')
    } catch {
        // Ignore storage write failure.
    }
}

function extractErrorCode(err: unknown): string {
    if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
        return (err as { code: string }).code
    }
    return 'E_EXPORT_FAILED'
}

export function GalleryExportDialog({
    open,
    onOpenChange,
    items,
    defaultAlbumSubdir = '',
    exportBatchImpl = exportImagesToAndroidGallery,
    renameImpl = renameAndroidGalleryExport,
}: GalleryExportDialogProps) {
    const reactId = useId()
    const [albumSubdir, setAlbumSubdir] = useState(defaultAlbumSubdir)
    const [filenamePrefix, setFilenamePrefix] = useState('')
    const [exporting, setExporting] = useState(false)
    const [progressDone, setProgressDone] = useState(0)
    const [summary, setSummary] = useState<GalleryExportSummary | null>(null)
    const [renameDrafts, setRenameDrafts] = useState<Record<string, string>>({})
    const [renamedUris, setRenamedUris] = useState<Record<string, string>>({})
    const [renamingUri, setRenamingUri] = useState<string | null>(null)
    const [renameErrors, setRenameErrors] = useState<Record<string, string>>({})
    const [showCloudNotice, setShowCloudNotice] = useState(() => !hasSeenCloudNotice())
    const cancelRef = useRef(false)

    useEffect(() => {
        if (!open) return
        setAlbumSubdir(defaultAlbumSubdir)
        setFilenamePrefix('')
        setExporting(false)
        setProgressDone(0)
        setSummary(null)
        setRenameDrafts({})
        setRenamedUris({})
        setRenamingUri(null)
        setRenameErrors({})
        setShowCloudNotice(!hasSeenCloudNotice())
        cancelRef.current = false
    }, [open, defaultAlbumSubdir])

    const onOpenChangeRef = useRef(onOpenChange)
    onOpenChangeRef.current = onOpenChange

    useEffect(() => {
        if (!open) return
        const layerId = `gallery-export-dialog-${reactId}`
        let unregister: (() => void) | null = null
        const pushGuard = () => {
            unregister = mobileBackStack.push({
                id: layerId,
                kind: 'modal',
                onClose: () => {
                    if (exporting) {
                        cancelRef.current = true
                        // Keep guard on top until the active chunk finishes and unlocks closing.
                        pushGuard()
                    } else {
                        onOpenChangeRef.current(false)
                    }
                },
            })
        }
        pushGuard()
        return () => {
            unregister?.()
        }
    }, [open, exporting, reactId])

    const handleStartExport = async () => {
        if (exporting || items.length === 0) return
        cancelRef.current = false
        setExporting(true)
        setProgressDone(0)
        setSummary(null)
        markCloudNoticeSeen()
        setShowCloudNotice(false)

        const cleanSubdir = sanitizeAlbumSubdir(albumSubdir)
        // Pick only schema-whitelisted fields so Rust `#[serde(deny_unknown_fields)]` never rejects.
        const prepared: GalleryExportItemSpec[] = items.map(item => ({
            relativePath: item.relativePath,
            albumSubdir: cleanSubdir ?? sanitizeAlbumSubdir(item.albumSubdir),
            displayName: applyExportFilenamePrefix(item.displayName, filenamePrefix),
            mimeType: item.mimeType,
        }))

        const chunks = chunkGalleryExportItems(prepared)
        const exportedAll: GalleryExportedRecord[] = []
        const failedAll: GalleryExportFailedRecord[] = []
        let cancelled = false

        try {
            for (const chunk of chunks) {
                if (cancelRef.current) {
                    cancelled = true
                    break
                }
                try {
                    const res = await exportBatchImpl(chunk)
                    exportedAll.push(...res.exported)
                    failedAll.push(...res.failed)
                    if (res.exported.length === 0 && res.failed.length === 0 && chunk.length > 0) {
                        for (const entry of chunk) {
                            failedAll.push({
                                relativePath: entry.relativePath,
                                displayName: entry.displayName,
                                code: 'E_TRANSFER_UNSUPPORTED',
                            })
                        }
                    }
                } catch (err) {
                    const code = extractErrorCode(err)
                    for (const entry of chunk) {
                        failedAll.push({
                            relativePath: entry.relativePath,
                            displayName: entry.displayName,
                            code,
                        })
                    }
                }
                setProgressDone(exportedAll.length + failedAll.length)
            }

            const nextSummary = summarizeGalleryExportResult(
                prepared.length,
                exportedAll,
                failedAll,
                cancelled,
            )
            const initialDrafts: Record<string, string> = {}
            for (const dup of nextSummary.duplicates) {
                if (dup.mediaUri) {
                    initialDrafts[dup.mediaUri] = dup.savedDisplayName
                }
            }
            setRenameDrafts(initialDrafts)
            setSummary(nextSummary)
        } finally {
            setExporting(false)
        }
    }

    const handleRenameDuplicate = async (mediaUri: string, originalSavedName: string) => {
        const draft = renameDrafts[mediaUri]?.trim()
        if (!draft) return
        const fallbackExt = getAllowedImageExtension(originalSavedName, '.png')
        const safeName = sanitizeGalleryDisplayName(draft, fallbackExt)
        setRenamingUri(mediaUri)
        setRenameErrors(curr => {
            const next = { ...curr }
            delete next[mediaUri]
            return next
        })
        try {
            const res = await renameImpl(mediaUri, safeName)
            if (res.renamed) {
                setRenamedUris(curr => ({ ...curr, [mediaUri]: res.savedDisplayName }))
                setRenameDrafts(curr => ({ ...curr, [mediaUri]: res.savedDisplayName }))
            } else {
                setRenameErrors(curr => ({
                    ...curr,
                    [mediaUri]: '이름을 바꾸지 못했어요. 같은 이름의 파일이 이미 있는지 확인해 주세요.',
                }))
            }
        } catch (err) {
            const code = extractErrorCode(err)
            setRenameErrors(curr => ({
                ...curr,
                [mediaUri]: describeGalleryExportErrorCode(code),
            }))
        } finally {
            setRenamingUri(null)
        }
    }

    const cleanSubdirPreview = sanitizeAlbumSubdir(albumSubdir)
    const previewAlbum = cleanSubdirPreview
        ? `Pictures/NAI Blue/${cleanSubdirPreview}`
        : 'Pictures/NAI Blue'
    const progressPct = items.length > 0 ? Math.min(100, Math.round((progressDone / items.length) * 100)) : 0
    const allFailed = summary !== null && summary.exportedCount === 0 && summary.failedCount > 0

    return (
        <Dialog open={open} onOpenChange={next => { if (!exporting) onOpenChange(next) }}>
            <DialogContent className="max-w-md" data-testid="gallery-export-dialog">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <ImageDown className="h-4 w-4 text-primary" aria-hidden="true" />
                        사진 보관함으로 내보내기
                    </DialogTitle>
                    <DialogDescription>
                        고른 {items.length}장을 휴대폰 갤러리({previewAlbum})에 복사해요. 앱 안의 원본은 그대로 남습니다.
                    </DialogDescription>
                </DialogHeader>

                {!summary ? (
                    <div className="flex flex-col gap-4">
                        {showCloudNotice && (
                            <div className="nb-m-fg-banner" data-tone="warning" role="note">
                                <div className="nb-m-fg-head">
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 nb-m-icon-warning" aria-hidden="true" />
                                    <div className="nb-m-fg-copy">
                                        <span className="nb-m-fg-title">클라우드 자동 백업 안내</span>
                                        <span className="nb-m-fg-body">
                                            사진 보관함으로 내보낸 이미지는 휴대폰 갤러리와 Google 포토·삼성 클라우드 자동 백업에 포함될 수 있어요.
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="gallery-export-album" className="text-xs font-semibold">
                                갤러리 앨범 하위 폴더 (선택)
                            </label>
                            <Input
                                id="gallery-export-album"
                                className="nb-m-touch-input"
                                value={albumSubdir}
                                disabled={exporting}
                                onChange={e => setAlbumSubdir(e.target.value)}
                                placeholder="예: 봄 화보"
                            />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="gallery-export-prefix" className="text-xs font-semibold">
                                파일명 앞 접두어 (선택 · 중복 방지용)
                            </label>
                            <Input
                                id="gallery-export-prefix"
                                className="nb-m-touch-input"
                                value={filenamePrefix}
                                disabled={exporting}
                                onChange={e => setFilenamePrefix(e.target.value)}
                                placeholder="예: 2026-12-06"
                            />
                            <p className="text-xs text-muted-foreground">
                                같은 이름의 파일이 이미 있으면 번호를 붙여(예: 이름 (2).png) 보존하고, 완료 후 바로 이름을 고칠 수 있어요.
                            </p>
                        </div>

                        {exporting && (
                            <div className="flex flex-col gap-2" role="status" aria-live="polite">
                                <div className="flex items-center justify-between text-xs text-muted-foreground">
                                    <span>내보내는 중…</span>
                                    <span className="tabular-nums">{progressDone} / {items.length}장 ({progressPct}%)</span>
                                </div>
                                <div className="nb-m-export-progress-track">
                                    <div className="nb-m-export-progress-fill" style={{ width: `${progressPct}%` }} />
                                </div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="flex flex-col gap-3" data-testid="gallery-export-summary">
                        <div
                            className="nb-m-fg-banner"
                            data-tone={allFailed || summary.failedCount > 0 ? 'warning' : undefined}
                            role="status"
                        >
                            <div className="nb-m-fg-head">
                                {allFailed ? (
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 nb-m-icon-warning" aria-hidden="true" />
                                ) : (
                                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                                )}
                                <div className="nb-m-fg-copy">
                                    <span className="nb-m-fg-title">
                                        {allFailed
                                            ? '사진 보관함으로 내보내지 못했어요'
                                            : summary.cancelled
                                                ? `${summary.exportedCount}장까지 내보내고 멈췄어요`
                                                : `${summary.exportedCount}장을 사진 보관함에 저장했어요`}
                                    </span>
                                    <span className="nb-m-fg-body">
                                        {summary.duplicateCount > 0 ? `번호가 붙은 중복 파일 ${summary.duplicateCount}장` : '중복 파일 없음'}
                                        {summary.failedCount > 0 ? ` · 실패 ${summary.failedCount}장` : ''}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {summary.failed.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                                <span className="text-xs font-semibold">
                                    실패한 파일 ({summary.failed.length}장)
                                </span>
                                <div className="nb-m-export-dup-list">
                                    {summary.failed.slice(0, 10).map((item, idx) => (
                                        <div key={`${item.relativePath}-${idx}`} className="nb-m-export-dup-row">
                                            <span className="nb-m-export-dup-meta">{item.displayName}</span>
                                            <span className="text-xs text-destructive">
                                                {describeGalleryExportErrorCode(item.code)}
                                            </span>
                                        </div>
                                    ))}
                                    {summary.failed.length > 10 && (
                                        <span className="text-xs text-muted-foreground">
                                            외 {summary.failed.length - 10}건
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}

                        {summary.duplicates.length > 0 && (
                            <div className="flex flex-col gap-2">
                                <span className="text-xs font-semibold">
                                    번호가 붙은 중복 파일 — 여기서 바로 이름을 고칠 수 있어요
                                </span>
                                <div className="nb-m-export-dup-list">
                                    {summary.duplicates.map((dup, index) => {
                                        const uri = dup.mediaUri
                                        const renamedTo = uri ? renamedUris[uri] : undefined
                                        const rowError = uri ? renameErrors[uri] : undefined
                                        return (
                                            <div key={`${uri ?? dup.savedDisplayName}-${index}`} className="nb-m-export-dup-row">
                                                <span className="nb-m-export-dup-meta">
                                                    {dup.albumPath}/{renamedTo ?? dup.savedDisplayName}
                                                </span>
                                                {uri ? (
                                                    <>
                                                        <div className="nb-m-export-dup-edit">
                                                            <Input
                                                                className="nb-m-touch-input"
                                                                value={renameDrafts[uri] ?? dup.savedDisplayName}
                                                                onChange={e => setRenameDrafts(curr => ({
                                                                    ...curr,
                                                                    [uri]: e.target.value,
                                                                }))}
                                                                aria-label={`${dup.savedDisplayName} 새 파일명`}
                                                                disabled={renamingUri === uri}
                                                            />
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                className="nb-m-touch-btn"
                                                                disabled={renamingUri === uri}
                                                                onClick={() => {
                                                                    void handleRenameDuplicate(
                                                                        uri,
                                                                        renamedTo ?? dup.savedDisplayName,
                                                                    )
                                                                }}
                                                            >
                                                                {renamingUri === uri
                                                                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                                                    : <Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
                                                                변경
                                                            </Button>
                                                        </div>
                                                        {rowError && (
                                                            <p className="text-xs text-destructive" role="alert">
                                                                {rowError}
                                                            </p>
                                                        )}
                                                    </>
                                                ) : (
                                                    <span className="text-xs text-muted-foreground">
                                                        저장됨: {dup.savedDisplayName} (Android 10 이상에서 인라인 이름 변경 지원)
                                                    </span>
                                                )}
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                <DialogFooter>
                    {!summary ? (
                        exporting ? (
                            <Button
                                type="button"
                                variant="outline"
                                className="nb-m-touch-btn"
                                onClick={() => { cancelRef.current = true }}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                                내보내기 멈추기
                            </Button>
                        ) : (
                            <>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="nb-m-touch-btn"
                                    onClick={() => onOpenChange(false)}
                                >
                                    취소
                                </Button>
                                <Button
                                    type="button"
                                    className="nb-m-touch-btn"
                                    disabled={items.length === 0}
                                    onClick={() => { void handleStartExport() }}
                                >
                                    <Download className="h-4 w-4" aria-hidden="true" />
                                    {items.length}장 내보내기
                                </Button>
                            </>
                        )
                    ) : (
                        <Button type="button" className="nb-m-touch-btn" onClick={() => onOpenChange(false)}>
                            확인
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
