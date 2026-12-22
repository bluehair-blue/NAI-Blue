import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, RotateCcw, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/use-toast'
import { MobileUnsupportedNotice } from '@/components/workbench/MobileUnsupportedNotice'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import {
    evaluateSwapEligibility,
    findKeymapConflicts,
    hasHardConflict,
    type SwapEligibilityResult,
} from '@/domain/shortcuts/conflicts'
import { ACTION_BY_ID, PAGE_LABELS } from '@/domain/shortcuts/keymap'
import { isImeProtectedKey, normalizeKeyboardEvent } from '@/domain/shortcuts/normalize'
import type { ActionDefinition, ActionId, KeyChord, ShortcutConflict, WorkbenchPageId } from '@/domain/shortcuts/types'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { supportsKeyboardShortcuts } from '@/platform/runtime'
import {
    DEFAULT_ACTIONS,
    FIXED_SHORTCUTS,
    formatKeyChordDisplay,
    useShortcutStore,
} from '@/stores/shortcut-store'

interface PendingConflictPrompt {
    readonly actionId: ActionId
    readonly chord: KeyChord
    readonly conflicts: readonly ShortcutConflict[]
    readonly swapEligibility: SwapEligibilityResult
}

const PAGE_DISPLAY_ORDER: readonly WorkbenchPageId[] = [
    'images',
    'presets',
    'characters',
    'tools',
    'stylelab',
    'data',
    'settings',
]

const isMacPlatform = typeof navigator !== 'undefined'
    && (navigator.platform.toUpperCase().includes('MAC') || navigator.userAgent.toUpperCase().includes('MAC'))

export function ShortcutEditorSection() {
    const { t } = useTranslation()
    const {
        bindings,
        overrides,
        upgradeConflicts,
        enabled,
        setEnabled,
        setOverride,
        clearOverride,
        resetAction,
        resetAll,
    } = useShortcutStore()

    const [query, setQuery] = useState('')
    const [recordingActionId, setRecordingActionId] = useState<ActionId | null>(null)
    const [recordingError, setRecordingError] = useState<string | null>(null)
    const [pendingConflict, setPendingConflict] = useState<PendingConflictPrompt | null>(null)
    const [resetAllConfirmOpen, setResetAllConfirmOpen] = useState(false)
    const searchInputRef = useRef<HTMLInputElement | null>(null)
    const overlayCleanupRef = useRef<(() => void) | null>(null)

    const cancelRecording = useCallback(() => {
        setRecordingActionId(null)
        setRecordingError(null)
    }, [])

    useWorkbenchAction({
        actionId: 'settings.searchKeys',
        blockId: 'set-main',
        page: 'settings',
        label: t('settingsPage.shortcuts.searchAction', '단축키 찾기'),
        when: () => supportsKeyboardShortcuts && recordingActionId === null && pendingConflict === null,
        run: () => {
            searchInputRef.current?.focus()
            searchInputRef.current?.select()
            return true
        },
    })

    // Hold a focus-registry overlay while recording so useShortcuts blocks app chords & Alt-peek.
    useEffect(() => {
        if (!recordingActionId) {
            overlayCleanupRef.current?.()
            overlayCleanupRef.current = null
            return
        }
        const release = workbenchFocusRegistry.pushOverlay({
            id: `shortcut-recorder:${recordingActionId}`,
            openerActionId: null,
            close: cancelRecording,
        })
        overlayCleanupRef.current = release
        return () => {
            release()
            overlayCleanupRef.current = null
        }
    }, [recordingActionId, cancelRecording])

    // Capture-phase key recorder.
    useEffect(() => {
        if (!recordingActionId) return

        const handleKeyDown = (event: KeyboardEvent) => {
            if (isImeProtectedKey(event)) return

            // Allow native Tab navigation out of the recorder without capturing Tab.
            if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                cancelRecording()
                return
            }

            event.preventDefault()
            event.stopPropagation()

            if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
                cancelRecording()
                return
            }

            if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) {
                return
            }

            if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
                clearOverride(recordingActionId)
                cancelRecording()
                toast({ title: t('settingsPage.shortcuts.unbound', '단축키 지정을 비웠어요') })
                return
            }

            const chord = normalizeKeyboardEvent(event, isMacPlatform)
            if (!chord) {
                setRecordingError(t('settingsPage.shortcuts.unrecognizedKey', '인식할 수 없는 키 조합이에요.'))
                return
            }

            const currentOverrides = useShortcutStore.getState().overrides
            const conflicts = findKeymapConflicts(recordingActionId, chord, currentOverrides)
            if (hasHardConflict(conflicts)) {
                const reason = conflicts.find(c => c.kind !== 'warning')?.reason
                    ?? t('settingsPage.shortcuts.hardBlocked', '이 키는 지정할 수 없어요.')
                setRecordingError(reason)
                toast({ title: reason, variant: 'destructive' })
                return
            }

            const actionOrWarningConflicts = conflicts.filter(c => c.kind === 'action' || c.kind === 'warning')
            if (actionOrWarningConflicts.length > 0) {
                const swapEligibility = evaluateSwapEligibility(currentOverrides, recordingActionId, chord)
                setPendingConflict({
                    actionId: recordingActionId,
                    chord,
                    conflicts: actionOrWarningConflicts,
                    swapEligibility,
                })
                setRecordingActionId(null)
                setRecordingError(null)
                return
            }

            const result = setOverride(recordingActionId, chord, 'replace')
            if (result.ok) {
                cancelRecording()
                toast({
                    title: t('settingsPage.shortcuts.assigned', '{{key}}로 지정했어요', {
                        key: formatKeyChordDisplay(chord),
                    }),
                })
            } else {
                const reason = result.conflicts[0]?.reason ?? t('settingsPage.shortcuts.hardBlocked', '이 키는 지정할 수 없어요.')
                setRecordingError(reason)
            }
        }

        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target instanceof Element ? event.target : null
            if (target?.closest('[data-recording="true"]')) return
            cancelRecording()
        }

        window.addEventListener('keydown', handleKeyDown, true)
        window.addEventListener('pointerdown', handlePointerDown, true)
        return () => {
            window.removeEventListener('keydown', handleKeyDown, true)
            window.removeEventListener('pointerdown', handlePointerDown, true)
        }
    }, [recordingActionId, cancelRecording, clearOverride, setOverride, t])

    const matchesQuery = useCallback((parts: readonly string[]): boolean => {
        const needle = query.trim().toLowerCase()
        if (!needle) return true
        const compactNeedle = needle.replace(/\s*\+\s*/g, '+')
        const haystack = parts.join(' ').toLowerCase()
        return haystack.includes(needle) || haystack.replace(/\s*\+\s*/g, '+').includes(compactNeedle)
    }, [query])

    const groupedActions = useMemo(() => {
        const describeAction = (action: ActionDefinition) => {
            const pageMeta = PAGE_LABELS[action.page]
            const pageLabel = t(pageMeta.key, pageMeta.fallback)
            const blockLabel = t(action.blockTitleKey, action.defaultBlockTitle)
            const label = t(action.labelKey, action.defaultLabel)
            const chord = bindings[action.id]
            const displayKey = chord ? formatKeyChordDisplay(chord) : t('settingsPage.shortcuts.unassigned', '지정 없음')
            const modified = Object.prototype.hasOwnProperty.call(overrides, action.id)
            return { action, pageLabel, blockLabel, label, chord, displayKey, modified }
        }

        const filterList = (list: readonly ActionDefinition[]) =>
            list.map(describeAction).filter(row =>
                matchesQuery([row.pageLabel, row.blockLabel, row.label, row.displayKey, row.chord ?? '']),
            )

        const zoneJumps = filterList(DEFAULT_ACTIONS.filter(a => a.scope === 'zone-jump'))
        const globals = filterList(DEFAULT_ACTIONS.filter(a => a.scope === 'global'))
        const sharedPager = filterList(DEFAULT_ACTIONS.filter(a => a.blockId === 'center-pager'))

        const byPage = PAGE_DISPLAY_ORDER.map(page => ({
            page,
            title: t(PAGE_LABELS[page].key, PAGE_LABELS[page].fallback),
            rows: filterList(
                DEFAULT_ACTIONS.filter(a => a.scope === 'block' && a.blockId !== 'center-pager' && a.page === page),
            ),
        })).filter(group => group.rows.length > 0)

        const fixedRows = FIXED_SHORTCUTS.map(item => {
            const pageMeta = PAGE_LABELS[item.page]
            const pageLabel = t(pageMeta.key, pageMeta.fallback)
            const blockLabel = t(item.blockTitleKey, item.defaultBlockTitle)
            const label = t(item.labelKey, item.defaultLabel)
            const displayKeys = item.displayKeys.map(formatKeyChordDisplay)
            return { item, pageLabel, blockLabel, label, displayKeys }
        }).filter(row => matchesQuery([row.pageLabel, row.blockLabel, row.label, ...row.displayKeys]))

        return { zoneJumps, globals, sharedPager, byPage, fixedRows }
    }, [bindings, overrides, matchesQuery, t])

    const totalMatches = groupedActions.zoneJumps.length
        + groupedActions.globals.length
        + groupedActions.sharedPager.length
        + groupedActions.byPage.reduce((sum, g) => sum + g.rows.length, 0)
        + groupedActions.fixedRows.length

    const overrideCount = Object.keys(overrides).length

    const handleResetSingle = (actionId: ActionId) => {
        const def = ACTION_BY_ID[actionId]
        const defaultChord = def?.defaultKey ?? null
        const conflicts = findKeymapConflicts(actionId, defaultChord, overrides)
        const actionConflicts = conflicts.filter(c => c.kind === 'action')
        if (actionConflicts.length > 0 && defaultChord) {
            setPendingConflict({
                actionId,
                chord: defaultChord,
                conflicts: actionConflicts,
                swapEligibility: evaluateSwapEligibility(overrides, actionId, defaultChord),
            })
            return
        }
        const res = resetAction(actionId, 'replace')
        if (res.ok) {
            toast({ title: t('settingsPage.shortcuts.resetSingleDone', '기본 키로 되돌렸어요') })
        }
    }

    const handleResolveConflict = (resolution: 'replace' | 'swap') => {
        if (!pendingConflict) return
        const res = setOverride(pendingConflict.actionId, pendingConflict.chord, resolution)
        if (res.ok) {
            toast({
                title: resolution === 'swap'
                    ? t('settingsPage.shortcuts.swapped', '두 동작의 단축키를 맞바꿨어요')
                    : t('settingsPage.shortcuts.replaced', '{{key}}로 교체했어요', {
                        key: formatKeyChordDisplay(pendingConflict.chord),
                    }),
            })
            setPendingConflict(null)
        } else {
            toast({
                title: res.conflicts[0]?.reason ?? t('settingsPage.shortcuts.hardBlocked', '이 키는 지정할 수 없어요.'),
                variant: 'destructive',
            })
        }
    }

    if (!supportsKeyboardShortcuts) {
        return (
            <MobileUnsupportedNotice
                title={t('settingsPage.shortcuts.mobileTitle', '모바일에서는 키보드 단축키 편집을 쓰지 않아요')}
                reason={t('settingsPage.shortcuts.mobileReason', '터치 화면에서는 버튼과 탭으로 바로 조작합니다.')}
                alternative={t('settingsPage.shortcuts.mobileAlt', '데스크톱에서 저장한 단축키 설정은 백업과 기기 연결에서 그대로 보존돼요.')}
            />
        )
    }

    const renderEditableRow = (row: {
        action: ActionDefinition
        pageLabel: string
        blockLabel: string
        label: string
        chord: KeyChord | null
        displayKey: string
        modified: boolean
    }) => {
        const isRecording = recordingActionId === row.action.id
        return (
            <div
                key={row.action.id}
                className="nb-keys-row"
                data-shortcut-action={row.action.id}
                data-recording={isRecording ? 'true' : undefined}
                data-modified={row.modified ? 'true' : undefined}
            >
                <div className="nb-keys-row-meta">
                    <div className="nb-keys-row-title">
                        <span>{row.label}</span>
                        {row.modified && (
                            <span className="nb-keys-badge">
                                {t('settingsPage.shortcuts.modified', '변경됨')}
                            </span>
                        )}
                        {!row.action.customizable && (
                            <span className="nb-keys-badge nb-keys-badge-fixed">
                                {t('settingsPage.shortcuts.fixed', '고정')}
                            </span>
                        )}
                    </div>
                    <span className="nb-keys-row-scope">
                        {row.pageLabel} · {row.blockLabel}
                    </span>
                </div>
                <div className="nb-keys-row-actions">
                    <button
                        type="button"
                        className="nb-keys-btn"
                        data-recording={isRecording ? 'true' : undefined}
                        disabled={!row.action.customizable || !enabled}
                        aria-label={`${row.label} 단축키 ${isRecording ? '입력 대기 중' : row.displayKey}`}
                        onClick={() => {
                            if (isRecording) {
                                cancelRecording()
                            } else {
                                setRecordingError(null)
                                setRecordingActionId(row.action.id)
                            }
                        }}
                    >
                        {isRecording
                            ? t('settingsPage.shortcuts.recording', '키를 누르세요…')
                            : row.displayKey}
                    </button>
                    {row.modified && row.action.customizable && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title={t('settingsPage.shortcuts.resetOne', '기본값으로 되돌리기')}
                            aria-label={`${row.label} 기본값으로 되돌리기`}
                            onClick={() => handleResetSingle(row.action.id)}
                        >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                    )}
                </div>
            </div>
        )
    }

    const pendingActionDef = pendingConflict ? ACTION_BY_ID[pendingConflict.actionId] : null
    const pendingActionConflicts = pendingConflict
        ? pendingConflict.conflicts.filter(c => c.kind === 'action')
        : []
    const pendingWarnings = pendingConflict
        ? pendingConflict.conflicts.filter(c => c.kind === 'warning')
        : []

    return (
        <div className="nb-ds-form nb-ds-form-wide" data-testid="shortcut-editor-section">
            <section className="nb-ds-sect">
                <div className="nb-ds-row nb-ds-toggle-row">
                    <div>
                        <div className="nb-ds-field-label">{t('settingsPage.shortcuts.enable', '단축키 쓰기')}</div>
                        <p className="nb-ds-note">
                            {t('settingsPage.shortcuts.enableDesc', '끄면 화면의 모든 앱 단축키가 쉬고, 켠 상태에서는 아래에서 원하는 키로 바꿀 수 있어요.')}
                        </p>
                    </div>
                    <Switch
                        checked={enabled}
                        onChange={event => setEnabled(event.target.checked)}
                        aria-label={t('settingsPage.shortcuts.enable', '단축키 쓰기')}
                    />
                </div>

                <div className="nb-keys-toolbar">
                    <div className="nb-keys-search-wrap">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input
                            ref={searchInputRef}
                            value={query}
                            onChange={event => setQuery(event.target.value)}
                            placeholder={t('settingsPage.shortcuts.searchPlaceholder', '이름, 화면, 키로 찾기 (/)')}
                            aria-label={t('settingsPage.shortcuts.searchAria', '단축키 검색')}
                            className="pl-9 pr-8"
                        />
                        {query && (
                            <button
                                type="button"
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                aria-label={t('common.clear', '지우기')}
                                onClick={() => setQuery('')}
                            >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                        )}
                    </div>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={overrideCount === 0}
                        onClick={() => setResetAllConfirmOpen(true)}
                    >
                        <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        {t('settingsPage.shortcuts.resetAll', '전체 기본값 복원')}
                        {overrideCount > 0 ? ` (${overrideCount})` : ''}
                    </Button>
                </div>

                <p className="nb-ds-note">
                    {t('settingsPage.shortcuts.recordHint', '키 버튼을 눌러 원하는 키 조합을 누르면 바로 바뀌어요. Esc는 취소, Backspace는 지정 해제, Tab은 다음 칸으로 이동해요.')}
                </p>

                {recordingError && (
                    <div className="nb-ds-warn" role="alert">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{recordingError}</span>
                    </div>
                )}

                {upgradeConflicts.length > 0 && (
                    <div className="nb-ds-warn" role="status">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <div>
                            <div className="font-medium">
                                {t('settingsPage.shortcuts.upgradeConflictTitle', '업데이트로 새 기본 단축키 {{count}}개가 비워졌어요', {
                                    count: upgradeConflicts.length,
                                })}
                            </div>
                            <p className="nb-ds-note mt-1">
                                {t('settingsPage.shortcuts.upgradeConflictDesc', '이미 지정해 둔 사용자 단축키를 우선 유지했어요. 아래 목록에서 비어 있는 동작에 새 키를 지정할 수 있어요.')}
                            </p>
                        </div>
                    </div>
                )}
            </section>

            {totalMatches === 0 && (
                <div className="nb-ds-empty">
                    <span>{t('settingsPage.shortcuts.noResults', '찾는 단축키가 없어요.')}</span>
                </div>
            )}

            {groupedActions.zoneJumps.length > 0 && (
                <section className="nb-keys-group" data-shortcut-group="zone-jump">
                    <div className="nb-keys-group-head">
                        <span className="nb-keys-group-title">
                            {t('settingsPage.shortcuts.zoneJumpTitle', '공통 · 블록 이동 (전 화면 공통 6자리)')}
                        </span>
                        <span className="nb-keys-group-sub">
                            {t('settingsPage.shortcuts.zoneJumpSub', '이미지·프리셋·캐릭터·스마트 툴·그림체 연구소·데이터·설정 모든 화면에 함께 적용돼요')}
                        </span>
                    </div>
                    <div className="nb-keys-list">
                        {groupedActions.zoneJumps.map(renderEditableRow)}
                    </div>
                </section>
            )}

            {groupedActions.globals.length > 0 && (
                <section className="nb-keys-group" data-shortcut-group="global">
                    <div className="nb-keys-group-head">
                        <span className="nb-keys-group-title">
                            {t('settingsPage.shortcuts.globalTitle', '공통 · 전역 명령')}
                        </span>
                        <span className="nb-keys-group-sub">
                            {t('settingsPage.shortcuts.globalSub', '어느 화면에서나 동작해요 (Ctrl, Alt 또는 F1~F12 조합 필요)')}
                        </span>
                    </div>
                    <div className="nb-keys-list">
                        {groupedActions.globals.map(renderEditableRow)}
                    </div>
                </section>
            )}

            {groupedActions.sharedPager.length > 0 && (
                <section className="nb-keys-group" data-shortcut-group="center-pager">
                    <div className="nb-keys-group-head">
                        <span className="nb-keys-group-title">
                            {t('settingsPage.shortcuts.pagerTitle', '공통 · 가운데 목록 페이지 이동')}
                        </span>
                    </div>
                    <div className="nb-keys-list">
                        {groupedActions.sharedPager.map(renderEditableRow)}
                    </div>
                </section>
            )}

            {groupedActions.byPage.map(group => (
                <section key={group.page} className="nb-keys-group" data-shortcut-group={group.page}>
                    <div className="nb-keys-group-head">
                        <span className="nb-keys-group-title">{group.title}</span>
                    </div>
                    <div className="nb-keys-list">
                        {group.rows.map(renderEditableRow)}
                    </div>
                </section>
            ))}

            {groupedActions.fixedRows.length > 0 && (
                <section className="nb-keys-group" data-shortcut-group="fixed">
                    <div className="nb-keys-group-head">
                        <span className="nb-keys-group-title">
                            {t('settingsPage.shortcuts.fixedTitle', '고정 단축키 (변경 불가)')}
                        </span>
                        <span className="nb-keys-group-sub">
                            {t('settingsPage.shortcuts.fixedSub', '화면 전환, 탐색, 입력 기본 동작은 항상 고정돼요')}
                        </span>
                    </div>
                    <div className="nb-keys-list">
                        {groupedActions.fixedRows.map(row => (
                            <div key={row.item.id} className="nb-keys-row">
                                <div className="nb-keys-row-meta">
                                    <div className="nb-keys-row-title">
                                        <span>{row.label}</span>
                                        <span className="nb-keys-badge nb-keys-badge-fixed">
                                            {t('settingsPage.shortcuts.fixed', '고정')}
                                        </span>
                                    </div>
                                    <span className="nb-keys-row-scope">
                                        {row.pageLabel} · {row.blockLabel}
                                    </span>
                                </div>
                                <div className="nb-keys-row-actions">
                                    {row.displayKeys.map(key => (
                                        <span key={key} className="nb-keys-btn" aria-disabled="true">
                                            {key}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            <Dialog open={pendingConflict !== null} onOpenChange={open => { if (!open) setPendingConflict(null) }}>
                <DialogContent className="sm:max-w-lg" data-testid="shortcut-conflict-dialog">
                    <DialogHeader>
                        <DialogTitle>
                            {pendingActionConflicts.length > 0
                                ? t('settingsPage.shortcuts.conflictTitle', '이미 쓰고 있는 단축키예요')
                                : t('settingsPage.shortcuts.warningTitle', '운영체제와 겹칠 수 있는 키예요')}
                        </DialogTitle>
                        <DialogDescription>
                            {pendingConflict && pendingActionDef && t(
                                'settingsPage.shortcuts.conflictDesc',
                                '{{action}}에 {{key}}를 지정하려고 해요.',
                                {
                                    action: t(pendingActionDef.labelKey, pendingActionDef.defaultLabel),
                                    key: formatKeyChordDisplay(pendingConflict.chord),
                                },
                            )}
                        </DialogDescription>
                    </DialogHeader>

                    {pendingConflict && (
                        <div className="space-y-3">
                            {pendingActionConflicts.length > 0 && (
                                <div className="nb-keys-conflict-list">
                                    <div className="font-medium text-foreground">
                                        {t('settingsPage.shortcuts.conflictingTargets', '겹치는 동작 ({{count}}개)', {
                                            count: pendingActionConflicts.length,
                                        })}
                                    </div>
                                    {pendingActionConflicts.map((conflict, idx) => {
                                        const target = conflict.targetActionId ? ACTION_BY_ID[conflict.targetActionId] : null
                                        const targetPageLabel = target
                                            ? t(PAGE_LABELS[target.page].key, PAGE_LABELS[target.page].fallback)
                                            : ''
                                        return (
                                            <div key={`${conflict.targetActionId ?? idx}`}>
                                                • {target
                                                    ? `${targetPageLabel} > ${t(target.blockTitleKey, target.defaultBlockTitle)} > ${t(target.labelKey, target.defaultLabel)}`
                                                    : conflict.reason}
                                            </div>
                                        )
                                    })}
                                </div>
                            )}

                            {pendingWarnings.map((warning, idx) => (
                                <div key={idx} className="nb-ds-warn">
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                                    <span>{warning.reason}</span>
                                </div>
                            ))}

                            {pendingActionConflicts.length > 0 && !pendingConflict.swapEligibility.canSwap && pendingConflict.swapEligibility.reason && (
                                <p className="nb-ds-note" data-testid="swap-disabled-reason">
                                    {t('settingsPage.shortcuts.swapUnavailable', '맞바꾸기 불가: {{reason}}', {
                                        reason: pendingConflict.swapEligibility.reason,
                                    })}
                                </p>
                            )}
                        </div>
                    )}

                    <DialogFooter className="gap-2 sm:justify-end">
                        <Button type="button" variant="outline" onClick={() => setPendingConflict(null)}>
                            {t('common.cancel', '취소')}
                        </Button>
                        {pendingActionConflicts.length > 0 ? (
                            <>
                                <Button
                                    type="button"
                                    variant="secondary"
                                    disabled={!pendingConflict?.swapEligibility.canSwap}
                                    onClick={() => handleResolveConflict('swap')}
                                >
                                    {t('settingsPage.shortcuts.swapAction', '맞바꾸기')}
                                </Button>
                                <Button type="button" onClick={() => handleResolveConflict('replace')}>
                                    {t('settingsPage.shortcuts.replaceAction', '교체 (기존 해제)')}
                                </Button>
                            </>
                        ) : (
                            <Button type="button" onClick={() => handleResolveConflict('replace')}>
                                {t('settingsPage.shortcuts.assignAnyway', '그래도 지정')}
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <ConfirmDialog
                open={resetAllConfirmOpen}
                onOpenChange={setResetAllConfirmOpen}
                title={t('settingsPage.shortcuts.resetAllTitle', '단축키를 모두 기본값으로 되돌릴까요?')}
                description={t('settingsPage.shortcuts.resetAllDesc', '바꿔 둔 단축키 {{count}}개가 기본값으로 돌아가요.', {
                    count: overrideCount,
                })}
                confirmText={t('settingsPage.shortcuts.resetAllConfirm', '기본값으로 복원')}
                onConfirm={() => {
                    resetAll()
                    setResetAllConfirmOpen(false)
                    toast({ title: t('settingsPage.shortcuts.resetAllDone', '모든 단축키를 기본값으로 되돌렸어요') })
                }}
            />
        </div>
    )
}
