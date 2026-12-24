import { useEffect, useMemo, useRef, useState } from 'react'
import {
    ArrowUpRight,
    Copy,
    ImagePlus,
    Loader2,
    Sparkles,
    Trash2,
} from 'lucide-react'
import { PromptFlowEditor } from '@/components/images/PromptFlowEditor'
import { TokenBreakdownDialog, type TokenBreakdownTab } from '@/components/images/TokenBreakdownDialog'
import { TokenGaugeBar } from '@/components/images/TokenGaugeBar'
import { SelectField } from '@/components/workbench/SelectField'
import { getNaiModelCapabilityEntry } from '@/domain/generation/model-capability-table'
import {
    PRECISE_REFERENCE_TYPES,
    supportsPreferSameOutfit,
    type PreciseReferenceType,
} from '@/domain/generation/precise-reference'
import type { ImageIndexItem } from '@/domain/image-index/types'
import { folderSelectOptions } from '@/domain/workbench/folder-tree'
import { commitTrimmedName } from '@/domain/workbench/item-name'
import { assembleCharacterPrompts } from '@/domain/workbench/prompt-flow'
import {
    createDefaultWorkbenchParts,
    type FlowChannel,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchRefImageItem,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { buildPresetLookup } from '@/application/workbench/workbench-commands'
import type { ActionId } from '@/domain/shortcuts/types'
import { EDITOR_STEP_ACTIONS, useActionKey } from '@/hooks/useActionKey'
import { useSceneTokenBreakdown } from '@/hooks/useSceneTokenBreakdown'
import type { LibraryUsedInResult } from '@/hooks/useLibraryWorkbenchRuntime'
import { toNativeAssetUrl } from '@/platform/asset-url'
import { defaultTagAutocompleteService } from '@/services/autocomplete/tag-autocomplete-service'
import type {
    CharacterTestCostBreakdown,
    CharacterTestLiveState,
} from '@/services/workbench/character-test-generation'
import { PromptStage } from './PromptStage'

export type CharacterEditStep = 1 | 2 | 3 | 4 | 5

export interface CharacterEditorPanelProps {
    readonly state: WorkbenchStateDocument
    readonly character: WorkbenchCharacterRecord | null
    readonly presets: readonly PromptPresetRecord[]
    readonly folderNames: readonly string[]
    readonly usedIn: LibraryUsedInResult
    readonly usedInPreset: (presetId: string) => { readonly sceneCount: number; readonly charCount: number }
    readonly activeStep: CharacterEditStep
    readonly onStepChange: (step: CharacterEditStep) => void
    readonly embedded?: boolean
    readonly nameInputRef?: React.RefObject<HTMLInputElement | null>
    readonly primaryPromptRef?: React.MutableRefObject<HTMLTextAreaElement | null>
    readonly testCost: CharacterTestCostBreakdown | null
    readonly testLive: CharacterTestLiveState
    readonly testImages: readonly ImageIndexItem[]
    readonly testThumbMap: Readonly<Record<string, string>>
    readonly onPatchCharacter: (
        characterId: string,
        patch: Partial<Pick<WorkbenchCharacterRecord, 'name' | 'folder' | 'cover' | 'precise' | 'preciseStrength' | 'refImages'>>,
    ) => void
    readonly onSetFlowSlot: (characterId: string, channel: FlowChannel, slot: number, text: string) => void
    readonly onMoveFlowItem: (characterId: string, channel: FlowChannel, from: number, to: number) => void
    readonly onDropFlowItem: (characterId: string, channel: FlowChannel, index: number) => void
    readonly onToggleFlowBreak: (characterId: string, channel: FlowChannel, atIndex: number) => void
    readonly onLinkPreset: (characterId: string, presetId: string, afterIndex?: number) => void
    readonly onUnlinkPreset: (characterId: string, presetId: string) => void
    readonly onForkPreset: (
        characterId: string,
        oldPresetId: string,
        next: { readonly folder: string; readonly name: string; readonly prompt: string; readonly uc: string },
    ) => void
    readonly onOverwritePreset: (presetId: string, next: { readonly prompt: string; readonly uc: string }) => void
    readonly onUnpackPreset: (characterId: string, channel: FlowChannel, presetId: string, text: string) => void
    readonly onAttachRefFiles: (characterId: string, files: readonly File[]) => void
    readonly onUpdateRefItem: (characterId: string, itemId: string, patch: Partial<WorkbenchRefImageItem>) => void
    readonly onRemoveRefItem: (characterId: string, itemId: string) => void
    readonly onRunTestGenerate: (character: WorkbenchCharacterRecord) => void
    readonly onToggleCover: (character: WorkbenchCharacterRecord, imageUrl: string) => void
    readonly onDuplicate?: (characterId: string) => void
    readonly onDelete?: (characterId: string) => void
    readonly onOpenScene: (sceneId: string) => void
}

const STEP_ACTIONS: readonly ActionId[] = EDITOR_STEP_ACTIONS

const STEP_META: readonly { readonly step: CharacterEditStep; readonly label: string }[] = [
    { step: 1, label: '1 프롬프트' },
    { step: 2, label: '2 UC' },
    { step: 3, label: '3 참조' },
    { step: 4, label: '4 시험' },
    { step: 5, label: '5 씬' },
]

const PRECISE_TYPE_LABELS: Readonly<Record<PreciseReferenceType, string>> = {
    'character&style': '캐릭터 + 그림체',
    character: '캐릭터만',
    style: '그림체만',
    outfit: '의상 (V5)',
}

const MAX_PRECISE_IMAGES = 10

function resolveRefThumbnailSrc(item: WorkbenchRefImageItem): string {
    if (item.thumbnail) return item.thumbnail
    if (item.filePath && !item.filePath.startsWith('memory:')) {
        return toNativeAssetUrl(item.filePath)
    }
    return ''
}

export function CharacterEditorPanel({
    state,
    character,
    presets,
    folderNames,
    usedIn,
    usedInPreset,
    activeStep,
    onStepChange,
    embedded = false,
    nameInputRef,
    primaryPromptRef,
    testCost,
    testLive,
    testImages,
    testThumbMap,
    onPatchCharacter,
    onSetFlowSlot,
    onMoveFlowItem,
    onDropFlowItem,
    onToggleFlowBreak,
    onLinkPreset,
    onUnlinkPreset,
    onForkPreset,
    onOverwritePreset,
    onUnpackPreset,
    onAttachRefFiles,
    onUpdateRefItem,
    onRemoveRefItem,
    onRunTestGenerate,
    onToggleCover,
    onDuplicate,
    onDelete,
    onOpenScene,
}: CharacterEditorPanelProps) {
    const localNameRef = useRef<HTMLInputElement | null>(null)
    const localPromptRef = useRef<HTMLTextAreaElement | null>(null)
    const refFileInputRef = useRef<HTMLInputElement | null>(null)
    const testBtnRef = useRef<HTMLButtonElement | null>(null)
    const [dragOverRef, setDragOverRef] = useState(false)
    const [tokenDialogTab, setTokenDialogTab] = useState<TokenBreakdownTab | null>(null)

    const effectiveNameRef = nameInputRef ?? localNameRef
    const effectivePromptRef = primaryPromptRef ?? localPromptRef

    const modelId = state.shared.settings.model
    const modelEntry = useMemo(
        () => getNaiModelCapabilityEntry(modelId) ?? getNaiModelCapabilityEntry('nai-diffusion-4-5-full')!,
        [modelId],
    )
    const caps = modelEntry.capabilities
    const preciseRules = caps.preciseReferenceRules

    const assembledChar = useMemo(() => {
        if (!character) return { prompt: '', uc: '' }
        return assembleCharacterPrompts({ character, presetById: buildPresetLookup(presets) })
    }, [character, presets])

    // Synthetic scene wrapping this character so Phase 6 real Qwen 3.5 / T5 tokenizer computes exact tokens.
    const syntheticScene = useMemo<SceneWorkbenchRecord | null>(() => {
        if (!character) return null
        return {
            sceneId: `char-preview:${character.id}`,
            presetId: 'char-preview',
            flow: [{ kind: 'base' }],
            ucFlow: [{ kind: 'globalUc' }],
            baseUnpacked: false,
            globalUcUnpacked: false,
            ucUnpacked: [],
            prompt: '',
            uc: '',
            characterIds: [character.id],
            positions: {},
            own: createDefaultWorkbenchParts({ settings: state.shared.settings }),
            syncedDocumentRevision: 0,
            updatedAt: character.updatedAt,
        }
    }, [character, state.shared.settings])

    const { breakdown, loading: tokenLoading } = useSceneTokenBreakdown({
        state,
        scene: syntheticScene,
        presets,
        characters: character ? [character] : [],
    })
    const charTokenBreakdown = breakdown?.characters[0] ?? null

    // Focus the primary Test Generate button when jumping to Step 4 (matches draft `Enter, Alt+4, Enter`!)
    useEffect(() => {
        if (activeStep === 4) {
            requestAnimationFrame(() => testBtnRef.current?.focus())
        }
    }, [activeStep])

    const findAction = useActionKey()
    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        const action = findAction(event, [...STEP_ACTIONS, 'editor.tokenDetails'])
        if (action === 'editor.tokenDetails') {
            if (!character) return
            event.preventDefault()
            setTokenDialogTab(`char:${character.id}`)
        } else if (action) {
            event.preventDefault()
            onStepChange((STEP_ACTIONS.indexOf(action) + 1) as CharacterEditStep)
        }
    }

    if (!character) {
        return (
            <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                왼쪽 목록에서 캐릭터를 고르거나 새 캐릭터를 만들어 주세요.
            </div>
        )
    }

    const isThisCharTesting = testLive.runningCharacterId === character.id
    const isAnyTesting = testLive.runningCharacterId !== null
    const enabledRefCount = character.precise
        ? character.refImages.filter(i => i.enabled !== false).length
        : 0

    return (
        <div
            className="nb-lib-editor-root"
            data-embed={embedded ? 'true' : undefined}
            onKeyDown={handleKeyDown}
        >
            <input
                ref={refFileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="hidden"
                onChange={e => {
                    const files = Array.from(e.target.files ?? [])
                    if (files.length > 0) onAttachRefFiles(character.id, files)
                    e.target.value = ''
                }}
            />

            <div className="nb-lib-steps" role="tablist" aria-label="캐릭터 편집 단계">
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
                        {meta.step === 3 && enabledRefCount > 0 && (
                            <span className="tabular-nums text-xs text-primary">{enabledRefCount}</span>
                        )}
                        {meta.step === 5 && usedIn.scenes.length > 0 && (
                            <span className="tabular-nums text-xs text-muted-foreground">{usedIn.scenes.length}</span>
                        )}
                    </button>
                ))}
            </div>

            <div
                className={activeStep <= 2 ? 'nb-lib-editor-body' : 'nb-lib-editor-body nb-scroll-hint'}
                data-prompt-step={activeStep <= 2 ? 'true' : undefined}
            >
                {/* ---- STEP 1: 프롬프트 (unified PromptFlowEditor, Decision 21) ---- */}
                {activeStep === 1 && (
                    <>
                        <div className="nb-lib-inline-form">
                            <label className="nb-field nb-lib-inline-field">
                                <span className="nb-field-label">이름</span>
                                <input
                                    ref={effectiveNameRef}
                                    type="text"
                                    aria-label="캐릭터 이름"
                                    spellCheck={false}
                                    value={character.name}
                                    placeholder="캐릭터 이름"
                                    className="nb-field-input"
                                    onChange={e => onPatchCharacter(character.id, { name: e.target.value })}
                                    onBlur={() => commitTrimmedName(character.name, name => onPatchCharacter(character.id, { name }))}
                                    onKeyDown={e => {
                                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                        if (e.key === 'Enter') {
                                            e.preventDefault()
                                            effectivePromptRef.current?.focus()
                                        }
                                    }}
                                />
                            </label>

                            {!embedded && (
                                <div className="nb-field nb-lib-inline-field">
                                    <span className="nb-field-label">폴더</span>
                                    <SelectField
                                        ariaLabel="캐릭터 폴더"
                                        value={character.folder}
                                        onChange={folder => onPatchCharacter(character.id, { folder })}
                                        options={folderSelectOptions(folderNames, character.folder)}
                                    />
                                </div>
                            )}
                        </div>

                        <PromptStage label="캐릭터 프롬프트" resetKey={character.id} embedded={embedded}>
                            {toggle => (
                                <PromptFlowEditor
                                    id={`char-prompt-flow-${character.id}`}
                                    title="캐릭터 프롬프트"
                                    channel="prompt"
                                    ownerWord="이 캐릭터"
                                    globalText=""
                                    entries={character.flow}
                                    presets={presets}
                                    usedInPreset={usedInPreset}
                                    modelId={modelId}
                                    autocompletePort={defaultTagAutocompleteService}
                                    headActions={toggle}
                                    slotRows={1}
                                    placeholder="캐릭터 외형·의상·표정 태그를 적거나 프리셋을 연결하세요…"
                                    primaryTextareaRef={effectivePromptRef}
                                    footerContent={
                                        <TokenGaugeBar
                                            breakdown={charTokenBreakdown?.prompt ?? null}
                                            loading={tokenLoading}
                                            onOpenDetails={() => setTokenDialogTab(`char:${character.id}`)}
                                        />
                                    }
                                    onSetSlot={(slot, text) => onSetFlowSlot(character.id, 'prompt', slot, text)}
                                    onMoveItem={(from, to) => onMoveFlowItem(character.id, 'prompt', from, to)}
                                    onDropItem={index => onDropFlowItem(character.id, 'prompt', index)}
                                    onToggleBreak={atIndex => onToggleFlowBreak(character.id, 'prompt', atIndex)}
                                    onLinkPreset={(presetId, afterIndex) => onLinkPreset(character.id, presetId, afterIndex)}
                                    onUnlinkPreset={presetId => onUnlinkPreset(character.id, presetId)}
                                    onForkPreset={(oldPresetId, next) => onForkPreset(character.id, oldPresetId, next)}
                                    onOverwritePreset={(presetId, next) => onOverwritePreset(presetId, next)}
                                    onUnpackPreset={(presetId, text) => onUnpackPreset(character.id, 'prompt', presetId, text)}
                                    onSaveGlobal={() => undefined}
                                    onUnpackGlobal={() => undefined}
                                />
                            )}
                        </PromptStage>
                    </>
                )}

                {/* ---- STEP 2: UC (unified PromptFlowEditor) ---- */}
                {activeStep === 2 && (
                    <PromptStage label="캐릭터 제외 프롬프트 (UC)" resetKey={character.id} embedded={embedded}>
                        {toggle => (
                            <PromptFlowEditor
                                id={`char-uc-flow-${character.id}`}
                                title="캐릭터 제외 프롬프트 (UC)"
                                channel="uc"
                                ownerWord="이 캐릭터"
                                globalText=""
                                entries={character.ucFlow}
                                presets={presets}
                                usedInPreset={usedInPreset}
                                modelId={modelId}
                                autocompletePort={defaultTagAutocompleteService}
                                headActions={toggle}
                                slotRows={1}
                                placeholder="이 캐릭터에서 제외할 태그…"
                                footerContent={
                                    <TokenGaugeBar
                                        breakdown={charTokenBreakdown?.uc ?? null}
                                        loading={tokenLoading}
                                        onOpenDetails={() => setTokenDialogTab(`char:${character.id}`)}
                                    />
                                }
                                onSetSlot={(slot, text) => onSetFlowSlot(character.id, 'uc', slot, text)}
                                onMoveItem={(from, to) => onMoveFlowItem(character.id, 'uc', from, to)}
                                onDropItem={index => onDropFlowItem(character.id, 'uc', index)}
                                onToggleBreak={atIndex => onToggleFlowBreak(character.id, 'uc', atIndex)}
                                onLinkPreset={(presetId, afterIndex) => onLinkPreset(character.id, presetId, afterIndex)}
                                onUnlinkPreset={presetId => onUnlinkPreset(character.id, presetId)}
                                onForkPreset={(oldPresetId, next) => onForkPreset(character.id, oldPresetId, next)}
                                onOverwritePreset={(presetId, next) => onOverwritePreset(presetId, next)}
                                onUnpackPreset={(presetId, text) => onUnpackPreset(character.id, 'uc', presetId, text)}
                                onSaveGlobal={() => undefined}
                                onUnpackGlobal={() => undefined}
                            />
                        )}
                    </PromptStage>
                )}
                {/* ---- STEP 3: 레퍼런스 (Precise Reference up to 10 images) ---- */}
                {activeStep === 3 && (
                    <section className="nb-settings-card" data-ref-section="character-precise">
                        <div className="nb-ref-head">
                            <button
                                type="button"
                                aria-pressed={character.precise}
                                data-current={character.precise ? 'true' : undefined}
                                className="nb-act min-h-9 px-3 text-sm font-semibold"
                                onClick={() => onPatchCharacter(character.id, { precise: !character.precise })}
                            >
                                <span>Precise Reference · {character.precise ? '켜짐' : '꺼짐'}</span>
                            </button>
                            <span className="text-xs text-muted-foreground">
                                {character.refImages.length} / {MAX_PRECISE_IMAGES}장 · +5 Anlas/장
                                {preciseRules
                                    ? ` · ${modelEntry.name} (강도 0–${preciseRules.strengthMax}${preciseRules.outfit ? ', Outfit' : ', Fidelity'})`
                                    : ''}
                            </span>
                        </div>

                        {!caps.preciseReference && (
                            <p className="rounded-md bg-accent/60 px-3 py-2 text-xs text-foreground">
                                현재 공통 모델({modelEntry.name})은 Precise Reference를 지원하지 않아 생성 시 레퍼런스가 생략돼요. 저장된 이미지는 그대로 유지돼요.
                            </p>
                        )}

                        <div
                            className="nb-ref-drop"
                            data-ref-drop-zone="true"
                            data-drag-over={dragOverRef ? 'true' : undefined}
                            onDragOver={e => { e.preventDefault(); setDragOverRef(true) }}
                            onDragLeave={() => setDragOverRef(false)}
                            onDrop={e => {
                                e.preventDefault()
                                setDragOverRef(false)
                                const files = Array.from(e.dataTransfer.files)
                                if (files.length > 0) onAttachRefFiles(character.id, files)
                            }}
                        >
                            <button
                                type="button"
                                className="nb-act min-h-8 px-3 text-xs"
                                aria-disabled={character.refImages.length >= MAX_PRECISE_IMAGES ? 'true' : undefined}
                                onClick={() => {
                                    if (character.refImages.length < MAX_PRECISE_IMAGES) {
                                        refFileInputRef.current?.click()
                                    }
                                }}
                            >
                                <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>레퍼런스 이미지 추가</span>
                            </button>
                            <span className="text-xs text-muted-foreground">
                                PNG · JPEG · WebP 드롭 가능 (최대 {MAX_PRECISE_IMAGES}장, 원본 보존)
                            </span>
                        </div>

                        {character.refImages.length === 0 ? (
                            <p className="py-4 text-center text-xs text-muted-foreground">
                                기준 이미지를 붙이면 Precise Reference가 자동으로 켜져요.
                            </p>
                        ) : (
                            character.refImages.map(item => {
                                const allowOutfit = Boolean(preciseRules?.outfit)
                                const strengthMax = preciseRules?.strengthMax ?? 1
                                const showFidelity = preciseRules ? preciseRules.fidelity : true
                                const allowedTypes = allowOutfit
                                    ? PRECISE_REFERENCE_TYPES
                                    : (['character&style', 'character', 'style'] as const)
                                const rawType = PRECISE_REFERENCE_TYPES.includes(item.referenceType as PreciseReferenceType)
                                    ? (item.referenceType as PreciseReferenceType)
                                    : 'character&style'
                                const effectiveType = allowedTypes.includes(rawType as never) ? rawType : 'character&style'
                                const strengthVal = Math.min(strengthMax, item.strength ?? character.preciseStrength)
                                const fidelityVal = item.fidelity ?? 1
                                const thumbSrc = resolveRefThumbnailSrc(item)

                                return (
                                    <div key={item.id} className="nb-ref-item-card">
                                        <div className="nb-ref-thumb">
                                            {thumbSrc ? (
                                                <img src={thumbSrc} alt={item.name} loading="lazy" />
                                            ) : (
                                                <span className="text-xs text-muted-foreground">미리보기 없음</span>
                                            )}
                                        </div>
                                        <div className="min-w-0 space-y-2.5">
                                            <div className="flex items-center gap-2">
                                                <label className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                                                    <input
                                                        type="checkbox"
                                                        checked={item.enabled !== false}
                                                        onChange={e => onUpdateRefItem(character.id, item.id, { enabled: e.target.checked })}
                                                    />
                                                    <span className="min-w-0 max-w-[160px] truncate">{item.name}</span>
                                                </label>
                                                <button
                                                    type="button"
                                                    aria-label={`${item.name} 제거`}
                                                    className="ml-auto inline-grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-destructive"
                                                    onClick={() => onRemoveRefItem(character.id, item.id)}
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                                </button>
                                            </div>

                                            <div className="flex flex-wrap items-center gap-2">
                                                <SelectField
                                                    ariaLabel="참조 타입"
                                                    size="compact"
                                                    className="min-w-0 flex-[1_1_160px]"
                                                    value={effectiveType}
                                                    onChange={referenceType => onUpdateRefItem(character.id, item.id, { referenceType })}
                                                    options={allowedTypes.map(type => ({ value: type, label: PRECISE_TYPE_LABELS[type] }))}
                                                />

                                                {allowOutfit && supportsPreferSameOutfit(effectiveType) && (
                                                    <label className="inline-flex items-center gap-1.5 text-xs text-foreground">
                                                        <input
                                                            type="checkbox"
                                                            checked={item.preferSameOutfit ?? (effectiveType === 'character&style')}
                                                            onChange={e => onUpdateRefItem(character.id, item.id, { preferSameOutfit: e.target.checked })}
                                                        />
                                                        <span>Prefer Same Outfit</span>
                                                    </label>
                                                )}
                                            </div>

                                            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-2">
                                                <label className="space-y-1 text-xs">
                                                    <div className="flex justify-between text-muted-foreground">
                                                        <span>강도 (Strength)</span>
                                                        <span className="tabular-nums text-foreground">{strengthVal.toFixed(2)}</span>
                                                    </div>
                                                    <input
                                                        type="range"
                                                        min={0}
                                                        max={strengthMax}
                                                        step={0.05}
                                                        value={strengthVal}
                                                        onChange={e => onUpdateRefItem(character.id, item.id, { strength: Number(e.target.value) })}
                                                        className="w-full accent-primary"
                                                    />
                                                </label>

                                                {showFidelity && (
                                                    <label className="space-y-1 text-xs">
                                                        <div className="flex justify-between text-muted-foreground">
                                                            <span>충실도 (Fidelity)</span>
                                                            <span className="tabular-nums text-foreground">{fidelityVal.toFixed(2)}</span>
                                                        </div>
                                                        <input
                                                            type="range"
                                                            min={0}
                                                            max={1}
                                                            step={0.05}
                                                            value={fidelityVal}
                                                            onChange={e => onUpdateRefItem(character.id, item.id, { fidelity: Number(e.target.value) })}
                                                            className="w-full accent-primary"
                                                        />
                                                    </label>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )
                            })
                        )}
                    </section>
                )}

                {/* ---- STEP 4: 시험 생성 ---- */}
                {activeStep === 4 && (
                    <div className="space-y-4">
                        <div className="rounded-md border border-border/70 bg-canvas p-3 text-xs space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-foreground">{modelEntry.name}</span>
                                <span className="tabular-nums text-muted-foreground">
                                    {testCost ? `${testCost.effectiveWidth}×${testCost.effectiveHeight}` : ''}
                                </span>
                            </div>
                            <p className="text-muted-foreground line-clamp-2">
                                <b>글로벌 베이스:</b> {state.base.trim() || '(비어 있음)'}
                            </p>
                            <p className="text-foreground line-clamp-3">
                                <b>캐릭터 프롬프트:</b> {assembledChar.prompt || '(비어 있음)'}
                            </p>
                            {testCost?.preciseUnsupportedOnModel && (
                                <p className="text-destructive">
                                    현재 모델은 Precise Reference를 지원하지 않아 텍스트만으로 시험 생성돼요.
                                </p>
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            <button
                                ref={testBtnRef}
                                type="button"
                                aria-disabled={isAnyTesting ? 'true' : undefined}
                                className="nb-primary flex-1 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
                                onClick={() => {
                                    if (!isAnyTesting) onRunTestGenerate(character)
                                }}
                            >
                                {isThisCharTesting ? (
                                    <>
                                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                        <span>시험 생성 중… {Math.round(testLive.progress * 100)}%</span>
                                    </>
                                ) : (
                                    <>
                                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                                        <span>시험 생성 (1장)</span>
                                        {testCost && (
                                            <span className="tabular-nums text-xs opacity-90">
                                                · {testCost.totalAnlas} Anlas
                                            </span>
                                        )}
                                    </>
                                )}
                            </button>
                        </div>

                        <p className="text-xs text-muted-foreground">
                            다수 생성과 대기열 합계에는 들어가지 않고, 하단 대기열 바에 요청 상태로만 보여요. 결과를 누르면 카드 대표 이미지로 지정돼요.
                        </p>

                        {isThisCharTesting && testLive.previewDataUrl && (
                            <div className="overflow-hidden rounded-md border border-primary/50 bg-canvas">
                                <img
                                    src={testLive.previewDataUrl}
                                    alt="시험 생성 미리보기"
                                    className="max-h-64 w-full object-contain"
                                />
                            </div>
                        )}

                        {testImages.length > 0 && (
                            <section className="space-y-2">
                                <h4 className="text-xs font-semibold text-muted-foreground">
                                    저장된 시험 결과 ({testImages.length}) · 클릭해 대표 이미지 지정
                                </h4>
                                <div className="nb-lib-test-grid">
                                    {testImages.map(shot => {
                                        const isRealDiskPath = Boolean(
                                            shot.filePath
                                            && !shot.filePath.startsWith('memory:')
                                            && !shot.filePath.startsWith('asset:'),
                                        )
                                        const displaySrc = testThumbMap[shot.id]
                                            ?? (isRealDiskPath ? toNativeAssetUrl(shot.filePath) : '')
                                        // Persist durable disk filePath (survives restarts & cache eviction);
                                        // for ephemeral mock memory:// items fall back to stable data URL.
                                        const durableCoverKey = isRealDiskPath ? shot.filePath : displaySrc
                                        const isCover = Boolean(durableCoverKey && character.cover === durableCoverKey)
                                        return (
                                            <button
                                                key={shot.id}
                                                type="button"
                                                data-cover={isCover ? 'true' : undefined}
                                                className="nb-lib-test-shot"
                                                title={isCover ? '클릭해 대표 이미지 해제' : '클릭해 카드 대표 이미지로 지정'}
                                                onClick={() => {
                                                    if (durableCoverKey) onToggleCover(character, durableCoverKey)
                                                }}
                                            >
                                                {displaySrc && <img src={displaySrc} alt={shot.fileName} loading="lazy" />}
                                                {isCover && <span className="nb-lib-test-cover-tag">대표</span>}
                                            </button>
                                        )
                                    })}
                                </div>
                            </section>
                        )}
                    </div>
                )}

                {/* ---- STEP 5: 쓰는 씬 ---- */}
                {activeStep === 5 && (
                    <section className="space-y-2">
                        <h4 className="text-sm font-semibold text-foreground">
                            이 캐릭터를 쓰는 씬 ({usedIn.scenes.length})
                        </h4>
                        {usedIn.scenes.length === 0 ? (
                            <p className="text-xs text-muted-foreground">아직 이 캐릭터를 연결한 씬이 없어요.</p>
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
                                        <span className="text-xs text-muted-foreground">씬 편집 열기</span>
                                        <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </section>
                )}
            </div>

            {!embedded && (
                <footer className="nb-lib-editor-foot">
                    {onDuplicate && (
                        <button
                            type="button"
                            className="nb-act min-h-9 px-3 text-xs"
                            onClick={() => onDuplicate(character.id)}
                        >
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>복제</span>
                        </button>
                    )}
                    {onDelete && (
                        <button
                            type="button"
                            className="nb-act ml-auto min-h-9 px-3 text-xs text-destructive"
                            onClick={() => onDelete(character.id)}
                        >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>삭제</span>
                        </button>
                    )}
                </footer>
            )}

            <TokenBreakdownDialog
                open={tokenDialogTab !== null}
                initialTab={tokenDialogTab ?? `char:${character.id}`}
                breakdown={breakdown}
                onClose={() => setTokenDialogTab(null)}
            />
        </div>
    )
}
