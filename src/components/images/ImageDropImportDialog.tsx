import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookmarkPlus, Download, FileImage, UserPlus, X } from 'lucide-react'
import { parseNAIMetadata, type NAIMetadata } from '@/lib/metadata-parser'
import type { ImportTargetFormat } from '@/services/workbench/image-import-service'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import type { MoveFolderOption } from './ImageMoveDialog'

export interface ImageDropImportDialogProps {
    readonly open: boolean
    readonly files: readonly File[]
    readonly folders: readonly MoveFolderOption[]
    readonly activeFolderId: string
    readonly onSaveAsScene: (meta: NAIMetadata, fileName: string) => void
    readonly onSaveAsPreset: (meta: NAIMetadata, fileName: string) => void
    readonly onSaveAsCharacter: (meta: NAIMetadata, fileName: string) => void
    readonly onImportToFolder: (options: {
        readonly files: readonly File[]
        readonly targetFolderId: string
        readonly targetFolderPath: string
        readonly targetFormat: ImportTargetFormat
        readonly preserveMetadata: boolean
    }) => Promise<void> | void
    readonly onClose: () => void
}

export function ImageDropImportDialog({
    open,
    files,
    folders,
    activeFolderId,
    onSaveAsScene,
    onSaveAsPreset,
    onSaveAsCharacter,
    onImportToFolder,
    onClose,
}: ImageDropImportDialogProps) {
    const overlayId = useId()
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    const [activeFileIdx, setActiveFileIdx] = useState(0)
    const [previewUrl, setPreviewUrl] = useState<string | null>(null)
    const [parsedMeta, setParsedMeta] = useState<NAIMetadata | null>(null)
    const [parsing, setParsing] = useState(false)
    const [targetFolderId, setTargetFolderId] = useState(activeFolderId)
    const [targetFormat, setTargetFormat] = useState<ImportTargetFormat>('keep')
    const [preserveMetadata, setPreserveMetadata] = useState(true)
    const [importing, setImporting] = useState(false)

    const currentFile = files[activeFileIdx] ?? files[0] ?? null

    useEffect(() => {
        if (!open) return
        setActiveFileIdx(0)
        setTargetFolderId(activeFolderId)
        setTargetFormat('keep')
        setPreserveMetadata(true)
        setImporting(false)
    }, [open, activeFolderId, files])

    useEffect(() => {
        if (!open || !currentFile) {
            setPreviewUrl(null)
            setParsedMeta(null)
            return
        }
        let cancelled = false
        const objectUrl = URL.createObjectURL(currentFile)
        setPreviewUrl(objectUrl)
        setParsing(true)
        void currentFile.arrayBuffer()
            .then(buf => parseNAIMetadata(buf))
            .then(meta => {
                if (!cancelled) {
                    setParsedMeta(meta)
                    setParsing(false)
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setParsedMeta(null)
                    setParsing(false)
                }
            })
        return () => {
            cancelled = true
            URL.revokeObjectURL(objectUrl)
        }
    }, [open, currentFile])

    useEffect(() => {
        if (!open) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        return release
    }, [open, overlayId])

    if (!open || files.length === 0 || typeof document === 'undefined') return null

    const hasMetadata = Boolean(parsedMeta && (parsedMeta.prompt || parsedMeta.negativePrompt || parsedMeta.model || parsedMeta.seed !== undefined))
    const chosenFolder = folders.find(f => f.folderId === targetFolderId) ?? folders[0] ?? null

    const handleImport = async () => {
        if (!chosenFolder || importing) return
        setImporting(true)
        try {
            await onImportToFolder({
                files,
                targetFolderId: chosenFolder.folderId,
                targetFolderPath: chosenFolder.diskPath,
                targetFormat,
                preserveMetadata,
            })
            onClose()
        } finally {
            setImporting(false)
        }
    }

    return createPortal(
        <div
            className="nb-modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !importing) onClose()
            }}
        >
            <div role="dialog" aria-modal="true" aria-label="이미지 가져오기" className="nb-modal-card max-w-2xl">
                <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                    <div>
                        <h3 className="text-base font-semibold text-foreground">
                            이미지 가져오기 ({files.length}장)
                        </h3>
                        <p className="text-xs text-muted-foreground">
                            메타데이터를 씬·프리셋·캐릭터로 저장하거나 선택한 폴더로 사본을 가져올 수 있어요.
                        </p>
                    </div>
                    <button
                        type="button"
                        disabled={importing}
                        className="nb-act min-h-8 px-2.5 text-xs"
                        onClick={onClose}
                    >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>닫기</span>
                    </button>
                </div>

                {files.length > 1 && (
                    <div className="flex flex-wrap gap-1.5">
                        {files.slice(0, 8).map((file, idx) => (
                            <button
                                key={`${file.name}-${idx}`}
                                type="button"
                                data-current={idx === activeFileIdx ? 'true' : undefined}
                                className="nb-act min-h-7 max-w-[160px] truncate px-2 text-xs"
                                onClick={() => setActiveFileIdx(idx)}
                            >
                                {file.name}
                            </button>
                        ))}
                        {files.length > 8 && (
                            <span className="self-center text-xs text-muted-foreground">+{files.length - 8}장</span>
                        )}
                    </div>
                )}

                <div className="grid gap-4 md:grid-cols-[180px_minmax(0,1fr)]">
                    <div className="aspect-[3/4] max-h-[180px] md:max-h-none overflow-hidden rounded-md bg-muted flex items-center justify-center">
                        {previewUrl ? (
                            <img src={previewUrl} alt={currentFile?.name ?? ''} className="h-full w-full object-contain" />
                        ) : (
                            <FileImage className="h-8 w-8 text-muted-foreground/50" aria-hidden="true" />
                        )}
                    </div>

                    <div className="space-y-3 min-w-0">
                        <div className="rounded-md bg-muted/60 p-3 space-y-1.5 text-xs">
                            <p className="font-semibold text-foreground truncate">{currentFile?.name}</p>
                            {parsing ? (
                                <p className="text-muted-foreground">메타데이터를 읽고 있어요…</p>
                            ) : hasMetadata && parsedMeta ? (
                                <>
                                    <p className="tabular-nums text-muted-foreground">
                                        {[
                                            parsedMeta.model || '모델 미상',
                                            parsedMeta.width && parsedMeta.height ? `${parsedMeta.width}×${parsedMeta.height}` : null,
                                            parsedMeta.steps ? `${parsedMeta.steps}스텝` : null,
                                            parsedMeta.seed !== undefined ? `seed ${parsedMeta.seed}` : null,
                                            parsedMeta.v4_prompt?.caption?.char_captions?.length
                                                ? `캐릭터 ${parsedMeta.v4_prompt.caption.char_captions.length}명`
                                                : null,
                                        ].filter(Boolean).join(' · ')}
                                    </p>
                                    {parsedMeta.prompt && (
                                        <p className="text-foreground line-clamp-3 break-words">{parsedMeta.prompt}</p>
                                    )}
                                </>
                            ) : (
                                <p className="text-muted-foreground">
                                    생성 메타데이터가 없는 일반 이미지예요. 폴더로 사본 가져오기는 바로 사용할 수 있어요.
                                </p>
                            )}
                        </div>

                        <div className="flex flex-wrap gap-2">
                            <button
                                type="button"
                                disabled={!hasMetadata || !parsedMeta || !currentFile}
                                className="nb-act min-h-8 px-3 text-xs"
                                onClick={() => {
                                    if (parsedMeta && currentFile) {
                                        onSaveAsScene(parsedMeta, currentFile.name)
                                        onClose()
                                    }
                                }}
                            >
                                <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>씬으로 저장</span>
                            </button>
                            <button
                                type="button"
                                disabled={!hasMetadata || !parsedMeta || !currentFile}
                                className="nb-act min-h-8 px-3 text-xs"
                                onClick={() => {
                                    if (parsedMeta && currentFile) {
                                        onSaveAsPreset(parsedMeta, currentFile.name)
                                        onClose()
                                    }
                                }}
                            >
                                <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>프리셋으로 저장</span>
                            </button>
                            <button
                                type="button"
                                disabled={!hasMetadata || !parsedMeta || !currentFile}
                                className="nb-act min-h-8 px-3 text-xs"
                                onClick={() => {
                                    if (parsedMeta && currentFile) {
                                        onSaveAsCharacter(parsedMeta, currentFile.name)
                                        onClose()
                                    }
                                }}
                            >
                                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>캐릭터로 저장</span>
                            </button>
                        </div>

                        <div className="border-t border-border pt-3 space-y-2.5">
                            <p className="text-xs font-semibold text-foreground">폴더로 가져오기 (원본 파일 보존)</p>

                            <div className="grid gap-2.5 sm:grid-cols-2">
                                <label className="nb-field">
                                    <span className="nb-field-label">저장할 폴더</span>
                                    <select
                                        aria-label="저장할 폴더"
                                        className="nb-field-input h-9 text-xs"
                                        value={chosenFolder?.folderId ?? ''}
                                        onChange={e => setTargetFolderId(e.target.value)}
                                    >
                                        {folders.map(f => (
                                            <option key={f.folderId} value={f.folderId}>
                                                {f.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <div className="nb-field">
                                    <span className="nb-field-label">저장 형식</span>
                                    <SwitchControl<ImportTargetFormat>
                                        ariaLabel="가져오기 저장 형식"
                                        value={targetFormat}
                                        onChange={setTargetFormat}
                                        options={[
                                            { value: 'keep', label: '원본 유지' },
                                            { value: 'png', label: 'PNG' },
                                            { value: 'webp', label: 'WebP' },
                                        ]}
                                    />
                                </div>
                            </div>

                            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={preserveMetadata}
                                    onChange={e => setPreserveMetadata(e.target.checked)}
                                />
                                <span>형식을 바꿔 저장해도 생성 메타데이터 유지</span>
                            </label>

                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    disabled={importing}
                                    className="nb-act min-h-9 px-3.5 text-sm"
                                    onClick={onClose}
                                >
                                    취소
                                </button>
                                <button
                                    type="button"
                                    disabled={!chosenFolder || importing}
                                    className="nb-primary h-9 px-4 text-sm"
                                    onClick={() => void handleImport()}
                                >
                                    <Download className="h-4 w-4" aria-hidden="true" />
                                    <span>{importing ? '가져오는 중…' : `${files.length}장 폴더로 가져오기`}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    )
}
