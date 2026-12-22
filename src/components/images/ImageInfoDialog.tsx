import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Copy, FileImage, SlidersHorizontal, Wand2, X } from 'lucide-react'
import type { ImageDetailRecord, ImageIndexItem } from '@/domain/image-index/types'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { SafeThumbImage } from '@/components/workbench/SafeThumbImage'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { toast } from '@/lib/toast'

export interface ImageInfoDialogProps {
    readonly open: boolean
    readonly item: ImageIndexItem | null
    readonly detail: ImageDetailRecord | null
    readonly previewUrl: string | null
    readonly onLoadSettings?: (imageId: string) => void
    readonly onSaveAsScene?: (imageId: string) => void
    readonly onSendToTools?: (imageId: string) => void
    readonly onClose: () => void
}

function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '-'
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${bytes} B`
}

export function ImageInfoDialog({
    open,
    item,
    detail,
    previewUrl,
    onLoadSettings,
    onSaveAsScene,
    onSendToTools,
    onClose,
}: ImageInfoDialogProps) {
    const overlayId = useId()
    const closeBtnRef = useRef<HTMLButtonElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => {
        if (!open) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `image-info-${overlayId}`,
            kind: 'modal',
            onClose: () => onCloseRef.current(),
        })
        const handleWindowKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.keyCode === 229) return
            if (event.key !== 'Escape') return
            if (workbenchFocusRegistry.getTopOverlay()?.id !== overlayId) return
            event.preventDefault()
            event.stopPropagation()
            onCloseRef.current()
        }
        window.addEventListener('keydown', handleWindowKeyDown, true)
        requestAnimationFrame(() => closeBtnRef.current?.focus())
        return () => {
            window.removeEventListener('keydown', handleWindowKeyDown, true)
            releaseBack()
            release()
        }
    }, [open, overlayId])

    if (!open || !item || typeof document === 'undefined') return null

    let parsed: Record<string, unknown> = {}
    if (detail?.parsedParamsJson) {
        try {
            const obj = JSON.parse(detail.parsedParamsJson)
            if (obj && typeof obj === 'object') parsed = obj as Record<string, unknown>
        } catch {
            // ignore malformed JSON
        }
    }

    const promptText = detail?.prompt || (typeof parsed.prompt === 'string' ? parsed.prompt : '')
    const ucText = detail?.negativePrompt || (typeof parsed.negativePrompt === 'string' ? parsed.negativePrompt : '')
    const hasMetadata = Boolean(promptText || ucText || item.model || item.seed !== null)
    const characters = Array.isArray(parsed.characters)
        ? (parsed.characters as ReadonlyArray<{ readonly prompt?: string; readonly negativePrompt?: string }>)
        : []

    const copyText = (label: string, text: string) => {
        if (!text) return
        void navigator.clipboard?.writeText(text).then(() => {
            toast({ title: `${label} 복사됨` })
        }).catch(() => undefined)
    }

    const metaPairs: Array<{ readonly k: string; readonly v: string }> = [
        { k: '파일 이름', v: item.fileName },
        { k: '해상도 · 크기', v: `${item.width}×${item.height} · ${formatFileSize(item.fileSize)} · ${item.format.toUpperCase()}` },
        { k: '모델', v: (typeof parsed.model === 'string' && parsed.model) || item.model || '-' },
        { k: '시드', v: item.seed !== null ? String(item.seed) : '-' },
        {
            k: '샘플러 · 스텝 · CFG',
            v: [
                typeof parsed.sampler === 'string' ? parsed.sampler : null,
                typeof parsed.steps === 'number' ? `${parsed.steps}스텝` : null,
                typeof parsed.cfgScale === 'number' ? `CFG ${parsed.cfgScale}` : null,
            ].filter(Boolean).join(' · ') || '-',
        },
        { k: '메타데이터 출처', v: detail?.rawFormat || item.source || '-' },
        { k: '경로', v: item.filePath },
    ]

    return createPortal(
        <div
            className="nb-modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
        >
            <div role="dialog" aria-modal="true" aria-label="이미지 정보" className="nb-modal-card max-w-3xl">
                <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                    <h3 className="truncate text-base font-semibold text-foreground">{item.fileName}</h3>
                    <button
                        ref={closeBtnRef}
                        type="button"
                        className="nb-act min-h-8 px-2.5 text-xs"
                        onClick={onClose}
                    >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>닫기</span>
                        <kbd className="nb-kbd">Esc</kbd>
                    </button>
                </div>

                <div className="grid max-h-[65vh] gap-4 overflow-y-auto md:grid-cols-[220px_minmax(0,1fr)]">
                    <div className="flex flex-col gap-2">
                        <div className="aspect-[3/4] overflow-hidden rounded-md bg-muted flex items-center justify-center">
                            <SafeThumbImage
                                src={previewUrl}
                                alt={item.fileName}
                                fallbackSize="card"
                                className="h-full w-full object-contain"
                            />
                        </div>
                        <div className="flex flex-col gap-1.5">
                            {hasMetadata && onLoadSettings && (
                                <button
                                    type="button"
                                    className="nb-primary h-8 justify-center px-3 text-xs"
                                    onClick={() => {
                                        onClose()
                                        onLoadSettings(item.id)
                                    }}
                                >
                                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>이 설정으로 편집</span>
                                </button>
                            )}
                            {hasMetadata && onSaveAsScene && (
                                <button
                                    type="button"
                                    className="nb-act min-h-8 justify-center px-3 text-xs"
                                    onClick={() => {
                                        onClose()
                                        onSaveAsScene(item.id)
                                    }}
                                >
                                    <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>씬으로 저장</span>
                                </button>
                            )}
                            {onSendToTools && (
                                <button
                                    type="button"
                                    className="nb-act min-h-8 justify-center px-3 text-xs"
                                    onClick={() => {
                                        onClose()
                                        onSendToTools(item.id)
                                    }}
                                >
                                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>스마트 툴로 보내기</span>
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="space-y-3 min-w-0">
                        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
                            {metaPairs.map(pair => (
                                <div key={pair.k} className="contents">
                                    <dt className="font-medium text-muted-foreground">{pair.k}</dt>
                                    <dd className="break-all tabular-nums text-foreground">{pair.v}</dd>
                                </div>
                            ))}
                        </dl>

                        <div className="space-y-1">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-muted-foreground">프롬프트</span>
                                {promptText && (
                                    <button
                                        type="button"
                                        className="nb-act min-h-6 px-2 text-xs"
                                        onClick={() => copyText('프롬프트', promptText)}
                                    >
                                        <Copy className="h-3 w-3" aria-hidden="true" />
                                        <span>복사</span>
                                    </button>
                                )}
                            </div>
                            <p className="rounded-md bg-muted/60 p-2.5 text-xs text-foreground whitespace-pre-wrap break-words">
                                {promptText || '메타데이터가 없어요.'}
                            </p>
                        </div>

                        {ucText && (
                            <div className="space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs font-semibold text-muted-foreground">제외 프롬프트 (UC)</span>
                                    <button
                                        type="button"
                                        className="nb-act min-h-6 px-2 text-xs"
                                        onClick={() => copyText('UC', ucText)}
                                    >
                                        <Copy className="h-3 w-3" aria-hidden="true" />
                                        <span>복사</span>
                                    </button>
                                </div>
                                <p className="rounded-md bg-muted/60 p-2.5 text-xs text-foreground whitespace-pre-wrap break-words">
                                    {ucText}
                                </p>
                            </div>
                        )}

                        {characters.length > 0 && (
                            <div className="space-y-1.5">
                                <span className="text-xs font-semibold text-muted-foreground">
                                    캐릭터 프롬프트 ({characters.length}명)
                                </span>
                                <div className="space-y-1.5">
                                    {characters.map((c, idx) => (
                                        <div key={idx} className="rounded-md bg-muted/60 p-2 text-xs space-y-1">
                                            <p className="font-semibold text-foreground">캐릭터 {idx + 1}</p>
                                            <p className="text-foreground break-words">{c.prompt || '-'}</p>
                                            {c.negativePrompt && (
                                                <p className="text-muted-foreground break-words">UC: {c.negativePrompt}</p>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    )
}
