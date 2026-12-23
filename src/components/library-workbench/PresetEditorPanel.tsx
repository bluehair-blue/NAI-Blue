import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Copy, Trash2 } from 'lucide-react'
import { PromptSyntaxTextarea } from '@/components/images/PromptSyntaxTextarea'
import { TokenBreakdownDialog, type TokenBreakdownTab } from '@/components/images/TokenBreakdownDialog'
import { TokenGaugeBar } from '@/components/images/TokenGaugeBar'
import { SelectField } from '@/components/workbench/SelectField'
import { folderSelectOptions } from '@/domain/workbench/folder-tree'
import { commitTrimmedName, displayItemName } from '@/domain/workbench/item-name'
import { parsePromptToFlow } from '@/domain/workbench/prompt-flow'
import {
    createDefaultWorkbenchParts,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import type { ActionId } from '@/domain/shortcuts/types'
import { EDITOR_STEP_ACTIONS, useActionKey } from '@/hooks/useActionKey'
import { useSceneTokenBreakdown } from '@/hooks/useSceneTokenBreakdown'
import type { LibraryUsedInResult } from '@/hooks/useLibraryWorkbenchRuntime'
import { defaultTagAutocompleteService } from '@/services/autocomplete/tag-autocomplete-service'
import { PromptStage } from './PromptStage'

export type PresetEditStep = 1 | 2 | 3

export interface PresetEditorPanelProps {
    readonly state: WorkbenchStateDocument
    readonly preset: PromptPresetRecord | null
    readonly folderNames: readonly string[]
    readonly usedIn: LibraryUsedInResult
    readonly activeStep: PresetEditStep
    readonly onStepChange: (step: PresetEditStep) => void
    readonly nameInputRef?: React.RefObject<HTMLInputElement | null>
    readonly promptTextareaRef?: React.RefObject<HTMLTextAreaElement | null>
    readonly onPatchPreset: (
        presetId: string,
        patch: Partial<Pick<PromptPresetRecord, 'folder' | 'name' | 'prompt' | 'uc'>>,
    ) => void
    readonly onDuplicate: (id: string) => void
    readonly onDelete: (id: string) => void
    readonly onOpenScene: (sceneId: string) => void
    readonly onOpenCharacter: (characterId: string) => void
}

const STEP_ACTIONS: readonly ActionId[] = EDITOR_STEP_ACTIONS.slice(0, 3)

const STEP_META: readonly { readonly step: PresetEditStep; readonly label: string }[] = [
    { step: 1, label: '1 프롬프트' },
    { step: 2, label: '2 UC' },
    { step: 3, label: '3 쓰는 곳' },
]

export function PresetEditorPanel({
    state,
    preset,
    folderNames,
    usedIn,
    activeStep,
    onStepChange,
    nameInputRef,
    promptTextareaRef,
    onPatchPreset,
    onDuplicate,
    onDelete,
    onOpenScene,
    onOpenCharacter,
}: PresetEditorPanelProps) {
    const localNameRef = useRef<HTMLInputElement | null>(null)
    const localPromptRef = useRef<HTMLTextAreaElement | null>(null)
    const ucRef = useRef<HTMLTextAreaElement | null>(null)
    const [tokenDialogTab, setTokenDialogTab] = useState<TokenBreakdownTab | null>(null)

    const effectiveNameRef = nameInputRef ?? localNameRef
    const effectivePromptRef = promptTextareaRef ?? localPromptRef

    // Build a synthetic scene so the shared Phase 6 off-thread tokenizer computes exact preset token counts.
    const tokenState = useMemo<WorkbenchStateDocument>(() => ({
        ...state,
        base: '',
        uc: '',
        pins: ['settings', 'refs', 'size'],
    }), [state])

    const syntheticScene = useMemo<SceneWorkbenchRecord | null>(() => {
        if (!preset) return null
        return {
            sceneId: `preset-preview:${preset.id}`,
            presetId: 'preset-preview',
            flow: parsePromptToFlow(preset.prompt),
            ucFlow: parsePromptToFlow(preset.uc),
            baseUnpacked: true,
            globalUcUnpacked: true,
            ucUnpacked: [],
            prompt: preset.prompt,
            uc: preset.uc,
            characterIds: [],
            positions: {},
            own: createDefaultWorkbenchParts({ settings: state.shared.settings }),
            syncedDocumentRevision: 0,
            updatedAt: preset.updatedAt,
        }
    }, [preset, state.shared.settings])

    const { breakdown, loading: tokenLoading } = useSceneTokenBreakdown({
        state: tokenState,
        scene: syntheticScene,
        presets: preset ? [preset] : [],
        characters: [],
    })

    // Focus UC textarea automatically when jumping to Step 2
    useEffect(() => {
        if (activeStep === 2) {
            requestAnimationFrame(() => ucRef.current?.focus())
        }
    }, [activeStep])

    const findAction = useActionKey()
    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        const action = findAction(event, [...STEP_ACTIONS, 'editor.tokenDetails'])
        if (action === 'editor.tokenDetails') {
            if (!preset) return
            event.preventDefault()
            setTokenDialogTab(activeStep === 2 ? 'uc' : 'prompt')
        } else if (action) {
            event.preventDefault()
            onStepChange((STEP_ACTIONS.indexOf(action) + 1) as PresetEditStep)
        }
    }

    if (!preset) {
        return (
            <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                왼쪽 목록에서 프리셋을 고르거나 새 프리셋을 만들어 주세요.
            </div>
        )
    }

    const totalUsed = usedIn.scenes.length + usedIn.characters.length

    const renderPromptStage = (channel: 'prompt' | 'uc') => {
        const isUc = channel === 'uc'
        const title = isUc ? '제외 프롬프트 (UC)' : '프롬프트'
        const fieldRef = isUc ? ucRef : effectivePromptRef
        return (
            <PromptStage label={title} resetKey={preset.id}>
                {toggle => (
                    <>
                        <div className="nb-prompt-head">
                            <span className="nb-field-label">{title}</span>
                            {toggle}
                        </div>
                        <div
                            className="nb-lib-syntax-scroll"
                            onClick={(event) => {
                                const field = fieldRef.current
                                if (event.target !== event.currentTarget || !field) return
                                field.focus({ preventScroll: true })
                                field.setSelectionRange(field.value.length, field.value.length)
                            }}
                        >
                            <PromptSyntaxTextarea
                                textareaRef={fieldRef}
                                aria-label={title}
                                value={preset[channel]}
                                placeholder={isUc ? '이 프리셋을 연결할 때 함께 제외할 태그…' : '태그와 가중치를 적어 주세요…'}
                                modelId={state.shared.settings.model}
                                autocompletePort={defaultTagAutocompleteService}
                                rows={1}
                                minHeightPx={32}
                                onValueChange={val => onPatchPreset(preset.id, { [channel]: val })}
                            />
                        </div>
                        <TokenGaugeBar
                            breakdown={breakdown?.[channel] ?? null}
                            loading={tokenLoading}
                            onOpenDetails={() => setTokenDialogTab(channel)}
                        />
                    </>
                )}
            </PromptStage>
        )
    }

    return (
        <div className="nb-lib-editor-root" onKeyDown={handleKeyDown}>
            <div className="nb-lib-steps" role="tablist" aria-label="프리셋 편집 단계">
                {STEP_META.map(meta => (
                    <button
                        key={meta.step}
                        type="button"
                        role="tab"
                        aria-selected={activeStep === meta.step}
                        data-current={activeStep === meta.step ? 'true' : undefined}
                        className="nb-lib-step-tab"
                        onClick={() => onStepChange(meta.step)}
                    >
                        <span>{meta.label}</span>
                        {meta.step === 3 && totalUsed > 0 && (
                            <span className="tabular-nums text-xs text-muted-foreground">{totalUsed}</span>
                        )}
                    </button>
                ))}
            </div>

            <div
                className={activeStep === 3 ? 'nb-lib-editor-body nb-scroll-hint' : 'nb-lib-editor-body'}
                data-prompt-step={activeStep === 3 ? undefined : 'true'}
            >
                {activeStep === 1 && (
                    <>
                        <div className="nb-lib-inline-form">
                            <label className="nb-field nb-lib-inline-field">
                                <span className="nb-field-label">이름</span>
                                <input
                                    ref={effectiveNameRef}
                                    type="text"
                                    aria-label="프리셋 이름"
                                    spellCheck={false}
                                    value={preset.name}
                                    placeholder="프리셋 이름"
                                    className="nb-field-input"
                                    onChange={e => onPatchPreset(preset.id, { name: e.target.value })}
                                    onBlur={() => commitTrimmedName(preset.name, name => onPatchPreset(preset.id, { name }))}
                                    onKeyDown={e => {
                                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                        if (e.key === 'Enter') {
                                            e.preventDefault()
                                            effectivePromptRef.current?.focus()
                                        }
                                    }}
                                />
                            </label>

                            <div className="nb-field nb-lib-inline-field">
                                <span className="nb-field-label">폴더</span>
                                <SelectField
                                    ariaLabel="프리셋 폴더"
                                    value={preset.folder}
                                    onChange={folder => onPatchPreset(preset.id, { folder })}
                                    options={folderSelectOptions(folderNames, preset.folder)}
                                />
                            </div>
                        </div>

                        {renderPromptStage('prompt')}
                    </>
                )}

                {activeStep === 2 && renderPromptStage('uc')}
                {activeStep === 3 && (
                    <div className="space-y-5">
                        <section className="space-y-2">
                            <h4 className="text-sm font-semibold text-foreground">
                                쓰는 씬 ({usedIn.scenes.length})
                            </h4>
                            {usedIn.scenes.length === 0 ? (
                                <p className="text-xs text-muted-foreground">아직 이 프리셋을 연결한 씬이 없어요.</p>
                            ) : (
                                <div className="nb-lib-used-list">
                                    {usedIn.scenes.map(scene => (
                                        <button
                                            key={scene.id}
                                            type="button"
                                            className="nb-lib-used-item"
                                            onClick={() => onOpenScene(scene.id)}
                                        >
                                            <span className="min-w-0 flex-1 truncate font-medium">{scene.name}</span>
                                            <span className="text-xs text-muted-foreground">이미지 화면에서 열기</span>
                                            <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                        </button>
                                    ))}
                                </div>
                            )}
                        </section>

                        <section className="space-y-2">
                            <h4 className="text-sm font-semibold text-foreground">
                                쓰는 캐릭터 ({usedIn.characters.length})
                            </h4>
                            {usedIn.characters.length === 0 ? (
                                <p className="text-xs text-muted-foreground">아직 이 프리셋을 연결한 캐릭터가 없어요.</p>
                            ) : (
                                <div className="nb-lib-used-list">
                                    {usedIn.characters.map(char => (
                                        <button
                                            key={char.id}
                                            type="button"
                                            className="nb-lib-used-item"
                                            onClick={() => onOpenCharacter(char.id)}
                                        >
                                            <span className="min-w-0 flex-1 truncate font-medium">{displayItemName(char.name)}</span>
                                            <span className="text-xs text-muted-foreground">캐릭터 화면에서 열기</span>
                                            <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                        </button>
                                    ))}
                                </div>
                            )}
                        </section>
                    </div>
                )}
            </div>

            <footer className="nb-lib-editor-foot">
                <button
                    type="button"
                    className="nb-act min-h-9 px-3 text-xs"
                    onClick={() => onDuplicate(preset.id)}
                >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>복제</span>
                </button>
                <button
                    type="button"
                    className="nb-act ml-auto min-h-9 px-3 text-xs text-destructive"
                    onClick={() => onDelete(preset.id)}
                >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>삭제</span>
                </button>
            </footer>

            <TokenBreakdownDialog
                open={tokenDialogTab !== null}
                initialTab={tokenDialogTab ?? 'prompt'}
                breakdown={breakdown}
                onClose={() => setTokenDialogTab(null)}
            />
        </div>
    )
}
