import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, X } from 'lucide-react'
import type { ChannelTokenBreakdown, SceneTokenBreakdown } from '@/domain/tokenizer/types'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { trapTabKey } from '@/lib/workbench/focus-trap'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export type TokenBreakdownTab = 'prompt' | 'uc' | `char:${string}`

export interface TokenBreakdownDialogProps {
    readonly open: boolean
    readonly initialTab?: TokenBreakdownTab
    readonly breakdown: SceneTokenBreakdown | null
    readonly onClose: () => void
}

function formatTokenizerLabel(tokenizer: SceneTokenBreakdown['tokenizer']): string {
    if (tokenizer === 'qwen35') return 'Qwen 3.5 (V5)'
    if (tokenizer === 't5') return 'T5 SentencePiece (V4 / V4.5)'
    return '미지원 모델'
}

export function TokenBreakdownDialog({
    open,
    initialTab = 'prompt',
    breakdown,
    onClose,
}: TokenBreakdownDialogProps) {
    const overlayId = useId()
    const cardRef = useRef<HTMLDivElement | null>(null)
    const closeBtnRef = useRef<HTMLButtonElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    const [activeTab, setActiveTab] = useState<TokenBreakdownTab>(initialTab)
    const [expandedPartIds, setExpandedPartIds] = useState<ReadonlySet<string>>(() => new Set())

    useEffect(() => {
        if (open) {
            setActiveTab(initialTab)
            setExpandedPartIds(new Set())
        }
    }, [open, initialTab])

    useEffect(() => {
        if (!open) return
        const opener = document.activeElement
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: 'editor.tokenDetails',
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `token-breakdown-${overlayId}`,
            kind: 'modal',
            onClose: () => onCloseRef.current(),
        })
        // Caught before anything below sees it, wherever focus is, so one Escape closes one layer.
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
            if (workbenchFocusRegistry.getTopOverlay()?.id !== overlayId) return
            event.preventDefault()
            event.stopPropagation()
            onCloseRef.current()
        }
        window.addEventListener('keydown', handleEscape, true)
        const frame = requestAnimationFrame(() => closeBtnRef.current?.focus())
        return () => {
            cancelAnimationFrame(frame)
            window.removeEventListener('keydown', handleEscape, true)
            releaseBack()
            release()
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
        }
    }, [open, overlayId])

    const tabs = useMemo(() => {
        if (!breakdown) return []
        const list: Array<{ readonly id: TokenBreakdownTab; readonly label: string; readonly channel: ChannelTokenBreakdown }> = [
            { id: 'prompt', label: `프롬프트 (${breakdown.prompt.totalTokens})`, channel: breakdown.prompt },
            { id: 'uc', label: `UC (${breakdown.uc.totalTokens})`, channel: breakdown.uc },
        ]
        breakdown.characters.forEach((char, idx) => {
            list.push({
                id: `char:${char.characterId}`,
                label: `캐릭터 ${idx + 1} · ${char.characterName} (${char.prompt.totalTokens})`,
                channel: char.prompt,
            })
        })
        return list
    }, [breakdown])

    const activeChannel = useMemo(() => {
        if (!breakdown) return null
        return tabs.find(t => t.id === activeTab)?.channel ?? tabs[0]?.channel ?? null
    }, [breakdown, tabs, activeTab])

    const activeCharUc = useMemo(() => {
        if (!breakdown || !activeTab.startsWith('char:')) return null
        const charId = activeTab.slice(5)
        return breakdown.characters.find(c => c.characterId === charId)?.uc ?? null
    }, [breakdown, activeTab])

    if (!open || typeof document === 'undefined') return null

    const togglePart = (partId: string) => {
        setExpandedPartIds(prev => {
            const next = new Set(prev)
            if (next.has(partId)) next.delete(partId)
            else next.add(partId)
            return next
        })
    }

    const renderChannelBody = (channel: ChannelTokenBreakdown, heading?: string) => {
        const fillPct = channel.maxTokens && channel.maxTokens > 0
            ? Math.min(100, Math.round((channel.totalTokens / channel.maxTokens) * 100))
            : 0
        return (
            <div className="space-y-3">
                {heading && (
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {heading}
                    </h4>
                )}
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-baseline gap-2">
                        <strong className="tabular-nums text-lg text-foreground">
                            {channel.classification === 'estimated' ? '~' : ''}
                            {channel.totalTokens.toLocaleString('ko-KR')}
                        </strong>
                        {channel.maxTokens !== null && (
                            <span className="tabular-nums text-sm text-muted-foreground">
                                / {channel.maxTokens.toLocaleString('ko-KR')} 토큰 ({fillPct}%)
                            </span>
                        )}
                    </div>
                    <span className="text-xs text-muted-foreground">
                        {channel.classification === 'exact'
                            ? '실측 토크나이저 일치'
                            : channel.classification === 'estimated'
                                ? '랜덤 그룹(||…||) 첫 갈래 기준'
                                : '토크나이저 미지원'}
                    </span>
                </div>

                <div className="nb-token-bar-track h-2" data-status={channel.status}>
                    <div className="nb-token-bar-fill" style={{ width: `${fillPct}%` }} />
                </div>

                {(channel.hasRandomizer || channel.hasComment) && (
                    <p className="text-xs text-muted-foreground">
                        {channel.hasRandomizer && '랜덤 그룹(||a|b||)은 생성 시 한 갈래만 선택되므로 실제 토큰 수가 달라질 수 있어요. '}
                        {channel.hasComment && (
                            breakdown?.tokenizer === 'qwen35'
                                ? 'V5에서는 # 줄이 주석으로 제거되지 않고 마크다운 제목 그대로 전송되어 토큰에 포함돼요.'
                                : '공식 웹 토크나이저와 맞추기 위해 # 주석 줄도 현재 계산에 포함되며, 생성 전송 시에는 주석 줄이 제거돼요.'
                        )}
                    </p>
                )}

                {channel.parts.length === 0 ? (
                    <p className="py-4 text-sm text-muted-foreground">비어 있습니다.</p>
                ) : (
                    <div className="divide-y divide-border rounded-md border border-border bg-card">
                        {channel.parts.map(part => {
                            const expanded = expandedPartIds.has(part.id)
                            const pct = Math.round(part.share * 100)
                            return (
                                <div key={part.id} className="p-2.5">
                                    <button
                                        type="button"
                                        className="flex w-full items-center gap-2 text-left"
                                        onClick={() => togglePart(part.id)}
                                    >
                                        {expanded ? (
                                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                        ) : (
                                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                        )}
                                        <span className="text-sm font-medium text-foreground">{part.label}</span>
                                        <span className="ml-auto tabular-nums text-xs text-foreground">
                                            {part.tokens >= 0 ? `${part.tokens}` : part.tokens} 토큰
                                        </span>
                                        <span className="w-10 text-right tabular-nums text-xs text-muted-foreground">
                                            {pct}%
                                        </span>
                                    </button>
                                    {part.text && (
                                        <p className="mt-1 pl-5 text-xs text-muted-foreground line-clamp-2 break-all">
                                            {part.text}
                                        </p>
                                    )}
                                    {expanded && part.pieces.length > 0 && (
                                        <div className="mt-2 flex flex-wrap gap-1 pl-5">
                                            {part.pieces.map((piece, pieceIdx) => (
                                                <span key={pieceIdx} className="nb-token-piece">
                                                    {piece}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                )}
            </div>
        )
    }

    return createPortal(
        <div
            className="nb-modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
        >
            <div
                ref={cardRef}
                role="dialog"
                aria-modal="true"
                aria-label="토큰 분해 보기"
                tabIndex={-1}
                className="nb-modal-card max-w-2xl"
                onKeyDown={event => trapTabKey(cardRef.current, event)}
            >
                <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                    <div>
                        <h3 className="text-base font-semibold text-foreground">토큰 분해</h3>
                        {breakdown && (
                            <p className="text-xs text-muted-foreground">
                                {breakdown.model} · {formatTokenizerLabel(breakdown.tokenizer)}
                            </p>
                        )}
                    </div>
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

                {tabs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="토큰 분해 대상">
                        {tabs.map(tab => (
                            <button
                                key={tab.id}
                                type="button"
                                role="tab"
                                aria-selected={activeTab === tab.id}
                                data-current={activeTab === tab.id ? 'true' : undefined}
                                className="nb-act min-h-8 px-2.5 text-xs"
                                onClick={() => setActiveTab(tab.id)}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>
                )}

                <div className="max-h-[60vh] space-y-5 overflow-y-auto pr-1">
                    {activeChannel ? (
                        <>
                            {renderChannelBody(activeChannel)}
                            {activeCharUc && activeCharUc.finalWireText.trim().length > 0 && (
                                <div className="border-t border-border pt-4">
                                    {renderChannelBody(activeCharUc, '캐릭터 UC')}
                                </div>
                            )}
                        </>
                    ) : (
                        <p className="py-6 text-sm text-muted-foreground">토큰을 계산하고 있어요…</p>
                    )}
                </div>
            </div>
        </div>,
        document.body,
    )
}
