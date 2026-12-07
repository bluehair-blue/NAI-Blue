import { useCallback, useEffect, useRef, useState } from 'react'
import { BookmarkPlus, Copy, Trash2, X } from 'lucide-react'
import { isFreshCombo } from '@/domain/style-lab/workbench-workflow'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { isDesktopRuntime, isMobileRuntime } from '@/platform/runtime'
import type { StyleCombination } from '@/stores/style-lab-store'
import { ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export function resolveComboPreviewUrl(combo: StyleCombination): string | null {
    if (combo.previewImage) return combo.previewImage
    if (
        combo.previewPath
        && !combo.previewPath.startsWith('memory://')
        && (isDesktopRuntime || isMobileRuntime)
    ) {
        return toNativeAssetUrl(combo.previewPath)
    }
    if (combo.previewThumbnail) return combo.previewThumbnail
    return null
}

export interface LabDetailBlockProps {
    readonly combo: StyleCombination | null
    readonly displayNumber: number | null
    readonly displayNumbers: ReadonlyMap<string, number>
    readonly onUpdateWeight: (comboId: string, tagIndex: number, weight: number) => void
    readonly onUpdateNote: (comboId: string, note: string) => void
    readonly onToggleFavorite: (comboId: string) => void
    readonly onToggleLock: (comboId: string) => void
    readonly onSavePreset: (combo: StyleCombination) => void
    readonly onCopyTags: (combo: StyleCombination) => void
    readonly onDeleteCombo: (combo: StyleCombination) => void
    readonly onCloseMobileDetail?: () => void
}

export function LabDetailBlock({
    combo,
    displayNumber,
    displayNumbers,
    onUpdateWeight,
    onUpdateNote,
    onToggleFavorite,
    onToggleLock,
    onSavePreset,
    onCopyTags,
    onDeleteCombo,
    onCloseMobileDetail,
}: LabDetailBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const [weightDrafts, setWeightDrafts] = useState<Record<string, string>>({})

    useEffect(() => {
        setWeightDrafts({})
    }, [combo?.id, combo?.tags])

    const commitWeightDraft = (comboId: string, tagIndex: number, raw: string, fallback: number) => {
        const key = `${comboId}:${tagIndex}`
        const parsed = Number(raw)
        setWeightDrafts(prev => {
            if (!(key in prev)) return prev
            const next = { ...prev }
            delete next[key]
            return next
        })
        if (Number.isFinite(parsed) && Math.abs(parsed - fallback) >= 0.001) {
            onUpdateWeight(comboId, tagIndex, parsed)
        }
    }

    const focusDetail = useCallback(() => {
        const first = scrollRef.current?.querySelector<HTMLElement>(
            'input:not([disabled]), textarea:not([disabled]), button:not([disabled])',
        )
        ;(first ?? blockRef.current)?.focus()
    }, [])

    useFocusZone({
        id: 'lab-detail',
        title: '조합 상세',
        slot: 'side',
        page: 'stylelab',
        ref: blockRef,
        onFocus: focusDetail,
        canLeave: () => true,
        onLeave: () => {
            onCloseMobileDetail?.()
            workbenchFocusRegistry.goToZone('lab-main', false)
            return true
        },
    })

    const handleDetailKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if (
            (event.ctrlKey || event.metaKey)
            && !event.altKey
            && !event.shiftKey
            && event.key.toLowerCase() === 's'
            && combo
        ) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) onSavePreset(combo)
        }
    }

    const previewUrl = combo ? resolveComboPreviewUrl(combo) : null
    const parentLabel = combo?.lineage?.parentIds?.length
        ? combo.lineage.parentIds
            .map(id => displayNumbers.get(id))
            .filter((n): n is number => n !== undefined)
            .join(' · ')
        : ''

    return (
        <aside
            ref={blockRef}
            tabIndex={-1}
            data-block="lab-detail"
            className="nb-lab-detail"
            aria-label="조합 상세"
            onKeyDown={handleDetailKeyDown}
        >
            <header className="nb-lab-head">
                <ZoneHead
                    title="조합 상세"
                    zoneId="lab-detail"
                    slot="side"
                    actions={
                        onCloseMobileDetail ? (
                            <button
                                type="button"
                                className="nb-act nb-lab-mobile-only text-xs"
                                aria-label="조합 상세 닫기"
                                onClick={onCloseMobileDetail}
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                                <span>닫기</span>
                            </button>
                        ) : undefined
                    }
                />
            </header>

            {!combo ? (
                <div className="nb-lab-detail-scroll">
                    <p className="nb-lab-empty">
                        조합을 고르면<br />여기에 자세히 보여요.
                    </p>
                </div>
            ) : (
                <>
                    <div ref={scrollRef} className="nb-lab-detail-scroll">
                        <div className="nb-lab-detail-name">
                            <b>조합 {displayNumber ?? '—'}</b>
                            <small>
                                {combo.generation + 1}세대 ·{' '}
                                {isFreshCombo(combo)
                                    ? '새 후보'
                                    : `${Math.round(combo.elo)} · ${combo.wins}승 ${combo.losses}패 ${combo.ties}무`}
                                {parentLabel ? ` · 부모 ${parentLabel}` : ''}
                            </small>
                        </div>

                        {previewUrl ? (
                            <div className="nb-lab-shot">
                                <img src={previewUrl} alt={`조합 ${displayNumber ?? ''}`} />
                            </div>
                        ) : (
                            <p className="nb-lab-note">
                                아직 견본이 없어요. 3 견본 뽑기에서 뽑으면 여기에 보여요.
                            </p>
                        )}

                        <div className="nb-lab-sect">
                            <h4 className="nb-lab-sect-title">작가와 가중치</h4>
                            {combo.tags.map((item, idx) => {
                                const draftKey = `${combo.id}:${idx}`
                                const weightDisabled = combo.locked || Boolean(combo.isPreviewing)
                                const displayVal = draftKey in weightDrafts
                                    ? weightDrafts[draftKey]
                                    : String(Number(item.weight.toFixed(2)))
                                return (
                                    <div key={`${item.tag}-${idx}`} className="nb-lab-weight-row">
                                        <span className="nb-lab-weight-name" title={item.tag}>
                                            {item.tag}
                                        </span>
                                        <div className="nb-lab-stepper">
                                            <button
                                                type="button"
                                                disabled={weightDisabled || item.weight <= 0.2}
                                                aria-label={`${item.tag} 가중치 줄이기`}
                                                onClick={() => onUpdateWeight(combo.id, idx, item.weight - 0.05)}
                                            >
                                                −
                                            </button>
                                            <input
                                                type="number"
                                                className="nb-lab-num-input"
                                                aria-label={`${item.tag} 가중치`}
                                                disabled={weightDisabled}
                                                min={0.2}
                                                max={2.0}
                                                step={0.05}
                                                value={displayVal}
                                                onChange={e => {
                                                    setWeightDrafts(prev => ({ ...prev, [draftKey]: e.target.value }))
                                                }}
                                                onBlur={e => commitWeightDraft(combo.id, idx, e.target.value, item.weight)}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                                        e.preventDefault()
                                                        commitWeightDraft(combo.id, idx, e.currentTarget.value, item.weight)
                                                    }
                                                }}
                                            />
                                            <button
                                                type="button"
                                                disabled={weightDisabled || item.weight >= 2.0}
                                                aria-label={`${item.tag} 가중치 늘리기`}
                                                onClick={() => onUpdateWeight(combo.id, idx, item.weight + 0.05)}
                                            >
                                                ＋
                                            </button>
                                        </div>
                                    </div>
                                )
                            })}
                            {combo.locked && (
                                <p className="nb-lab-note">잠긴 조합은 가중치를 고치기 전에 잠금을 풀어 주세요.</p>
                            )}
                            {combo.isPreviewing && !combo.locked && (
                                <p className="nb-lab-note">견본을 뽑는 중에는 가중치를 고칠 수 없어요.</p>
                            )}
                        </div>

                        <div className="nb-lab-sect">
                            <label className="nb-lab-field">
                                <span className="nb-lab-field-label">메모</span>
                                <textarea
                                    className="nb-lab-textarea"
                                    rows={2}
                                    placeholder="이 조합의 인상을 적어 둬요"
                                    value={combo.note}
                                    onChange={e => onUpdateNote(combo.id, e.target.value)}
                                />
                            </label>

                            <div className="nb-lab-detail-pair">
                                <div className="nb-lab-field">
                                    <span className="nb-lab-field-label">즐겨찾기</span>
                                    <SwitchControl<'off' | 'on'>
                                        ariaLabel="즐겨찾기"
                                        value={combo.favorite ? 'on' : 'off'}
                                        onChange={val => {
                                            if ((val === 'on') !== combo.favorite) onToggleFavorite(combo.id)
                                        }}
                                        options={[
                                            { value: 'off', label: '빼기' },
                                            { value: 'on', label: '담기' },
                                        ]}
                                    />
                                </div>
                                <div className="nb-lab-field">
                                    <span className="nb-lab-field-label">잠금</span>
                                    <SwitchControl<'off' | 'on'>
                                        ariaLabel="잠금"
                                        value={combo.locked ? 'on' : 'off'}
                                        onChange={val => {
                                            if ((val === 'on') !== combo.locked) onToggleLock(combo.id)
                                        }}
                                        options={[
                                            { value: 'off', label: '풀기' },
                                            { value: 'on', label: '잠그기' },
                                        ]}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>

                    <footer className="nb-lab-detail-foot">
                        <button
                            type="button"
                            className="nb-lab-primary-btn w-full"
                            onClick={() => onSavePreset(combo)}
                        >
                            <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                            <span>프리셋으로 저장</span>
                            <ShortcutBadge actionId="lab.savePreset" />
                        </button>
                        <div className="nb-lab-detail-foot-row">
                            <button
                                type="button"
                                className="nb-act min-h-8 justify-center text-xs"
                                onClick={() => onCopyTags(combo)}
                            >
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>태그 복사</span>
                            </button>
                            <button
                                type="button"
                                className="nb-act min-h-8 justify-center text-xs text-destructive-text"
                                disabled={combo.locked || Boolean(combo.isPreviewing)}
                                onClick={() => onDeleteCombo(combo)}
                            >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>지우기</span>
                            </button>
                        </div>
                    </footer>
                </>
            )}
        </aside>
    )
}
