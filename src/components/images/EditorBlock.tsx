import {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from 'react'
import { createPortal } from 'react-dom'
import {
    ArrowLeftRight,
    BookmarkPlus,
    ChevronLeft,
    ChevronRight,
    History,
    ImagePlus,
    Minus,
    Plus,
    Sparkles,
    Trash2,
    X,
} from 'lucide-react'
import {
    NAI_MODEL_CAPABILITY_TABLE,
    type NaiNoiseScheduleId,
    type NaiPromptMode,
    type NaiQualityPresetId,
    type NaiSamplerId,
    type NaiUcPresetId,
} from '@/domain/generation/model-capability-table'
import {
    PRECISE_REFERENCE_TYPES,
    supportsPreferSameOutfit,
    type PreciseReferenceType,
} from '@/domain/generation/precise-reference'
import {
    clampOfficialResolutionPair,
    findOfficialResolutionPreset,
    OFFICIAL_RESOLUTION_PRESETS,
} from '@/domain/generation/resolutions'
import {
    normalizeWorkbenchRefsForModel,
    normalizeWorkbenchSettingsForModel,
} from '@/domain/workbench/model-normalization'
import { resolveEffectiveSceneParts, ucPresetIdToIndex } from '@/domain/workbench/prompt-flow'
import type {
    CharacterPositionValue,
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
    WorkbenchGridCell,
    WorkbenchPartKey,
    WorkbenchRefImageItem,
    WorkbenchRefKind,
    WorkbenchRefsPart,
    WorkbenchSettingsPart,
    WorkbenchSizePart,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { UC_PRESETS_BY_SELECTABLE_MODEL, UC_PRESETS_V45_FULL } from '@/lib/nai-preset-text'
import type { LiveQueuePreview } from '@/services/queue/queue-live-preview'
import type { WorkbenchCostBreakdown } from '@/services/workbench/workbench-scene-generation'
import { isVibeItemEncodedFor } from '@/services/workbench/reference-image-service'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import {
    OutputDestinationSection,
    type OutputDestinationSectionProps,
    type OutputDestinationView,
} from './OutputDestinationSection'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useAnchoredCard } from '@/lib/workbench/use-anchored-card'
import type { TagAutocompletePort } from '@/application/autocomplete/tag-autocomplete-port'
import { useSceneTokenBreakdown } from '@/hooks/useSceneTokenBreakdown'
import { PromptFlowEditor, type FlowRestoreOption } from './PromptFlowEditor'
import { PromptSyntaxTextarea } from './PromptSyntaxTextarea'
import { TokenBreakdownDialog, type TokenBreakdownTab } from './TokenBreakdownDialog'
import { TokenGaugeBar } from './TokenGaugeBar'
import type { SheetHistoryThumb } from './EditSheet'

const GRID_COLS = ['A', 'B', 'C', 'D', 'E'] as const
const GRID_ROWS = [1, 2, 3, 4, 5] as const

const QUALITY_LABELS: Readonly<Record<NaiQualityPresetId, string>> = {
    standard: 'Standard',
    light: 'Light',
    none: 'None',
}

const UC_PRESET_LABELS: Readonly<Record<NaiUcPresetId, string>> = {
    heavy: 'Heavy',
    light: 'Light',
    'furry-focus': 'Furry Focus',
    'human-focus': 'Human Focus',
    none: 'None',
}

const SAMPLER_LABELS: Readonly<Record<NaiSamplerId, string>> = {
    k_euler_ancestral: 'Euler Ancestral',
    k_euler: 'Euler',
    k_dpmpp_2s_ancestral: 'DPM++ 2S Ancestral',
    k_dpmpp_2m_sde: 'DPM++ 2M SDE',
    k_dpmpp_2m: 'DPM++ 2M',
    k_dpmpp_sde: 'DPM++ SDE',
}

const NOISE_LABELS: Readonly<Record<NaiNoiseScheduleId, string>> = {
    karras: 'Karras',
    exponential: 'Exponential',
    polyexponential: 'Polyexponential',
}

const PRECISE_TYPE_LABELS: Readonly<Record<PreciseReferenceType, string>> = {
    'character&style': 'Character & Style',
    character: 'Character',
    style: 'Style',
    outfit: 'Outfit',
}

export interface EditorBlockProps {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly recentHistoryThumbs: readonly SheetHistoryThumb[]
    readonly cost: WorkbenchCostBreakdown
    readonly opusUsagePercent: number | null
    readonly livePreview: LiveQueuePreview | null
    readonly isGenerating: boolean
    readonly activeStep: 1 | 2 | 3 | 4 | 5
    readonly onStepChange: (step: 1 | 2 | 3 | 4 | 5) => void
    readonly usedInPreset: (presetId: string) => { readonly sceneCount: number; readonly charCount: number }
    readonly primaryPromptRef: React.MutableRefObject<HTMLTextAreaElement | null>
    readonly onCompositionChange: (composing: boolean, el: HTMLTextAreaElement | null) => void
    readonly onCloseSheet: () => void
    readonly onTogglePinPart: (part: WorkbenchPartKey) => void
    readonly onPatchSettings: (patch: Partial<WorkbenchSettingsPart>) => void
    readonly onPatchSize: (size: WorkbenchSizePart) => void
    readonly onPatchRefs: (patch: Partial<WorkbenchRefsPart>) => void
    readonly onSetCount: (count: number) => void
    readonly onSetSeed: (seed: string) => void
    // Prompt & UC flow callbacks
    readonly onSetFlowSlot: (channel: 'prompt' | 'uc', slotIndex: number, text: string) => void
    readonly onMoveFlowItem: (channel: 'prompt' | 'uc', from: number, to: number) => void
    readonly onDropFlowItem: (channel: 'prompt' | 'uc', index: number) => void
    readonly onRestoreGlobal: (channel: 'prompt' | 'uc') => void
    readonly onRestorePresetUc: (presetId: string) => void
    readonly onSetUcPreset: (ucPreset: NaiUcPresetId) => void
    readonly onToggleFlowBreak: (channel: 'prompt' | 'uc', atIndex: number) => void
    readonly onLinkPreset: (presetId: string, afterIndex?: number) => void
    readonly onUnlinkPreset: (channel: 'prompt' | 'uc', presetId: string) => void
    readonly onForkPreset: (presetId: string, next: { readonly folder: string; readonly name: string; readonly prompt: string; readonly uc: string }) => void
    readonly onOverwritePreset: (presetId: string, next: { readonly prompt: string; readonly uc: string }) => void
    readonly onUnpackPreset: (channel: 'prompt' | 'uc', presetId: string, text: string) => void
    readonly onSaveGlobal: (channel: 'prompt' | 'uc', text: string) => void
    readonly onUnpackGlobal: (channel: 'prompt' | 'uc', text: string) => void
    readonly onUnpackUcPreset: (text: string) => void
    readonly onOpenSavePresetModal: () => void
    // Characters
    readonly onUpdateCharacterPromptUc: (charId: string, patch: { readonly prompt?: string; readonly uc?: string }) => void
    readonly onCreateInlineCharacter: (initialPrompt: string) => void
    readonly onRemoveSceneCharacter: (charId: string) => void
    readonly onSetCharacterPosition: (charId: string, position: CharacterPositionValue) => void
    // References
    readonly encodingRefIds?: ReadonlySet<string>
    readonly onAttachRefFiles: (kind: WorkbenchRefKind, files: readonly File[]) => void
    readonly onAttachRefFromHistory: (kind: WorkbenchRefKind, imageId: string) => void
    readonly onUpdateRefItem: (kind: WorkbenchRefKind, itemId: string, patch: Partial<WorkbenchRefImageItem>) => void
    readonly onRemoveRefItem: (kind: WorkbenchRefKind, itemId: string) => void
    readonly onEncodeVibeRef: (itemId: string) => void
    // Autocomplete
    readonly autocompletePort?: TagAutocompletePort | null
    // Output
    readonly destination: OutputDestinationView
    readonly onChangeDestination: OutputDestinationSectionProps['onChange']
    readonly onPickDestinationFolder?: () => void
    // Generate
    readonly onGenerate: () => void
}

function formatPositionLabel(pos: CharacterPositionValue | undefined): string {
    if (!pos || pos === 'auto') return '자동'
    if (typeof pos === 'string') return pos
    return `${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}`
}

export function EditorBlock({
    state,
    scene,
    presets,
    characters,
    recentHistoryThumbs,
    cost,
    opusUsagePercent,
    livePreview,
    isGenerating,
    activeStep,
    onStepChange,
    usedInPreset,
    primaryPromptRef,
    onCompositionChange,
    onCloseSheet,
    onTogglePinPart,
    onPatchSettings,
    onPatchSize,
    onPatchRefs,
    onSetCount,
    onSetSeed,
    onSetFlowSlot,
    onMoveFlowItem,
    onDropFlowItem,
    onRestoreGlobal,
    onRestorePresetUc,
    onSetUcPreset,
    onToggleFlowBreak,
    onLinkPreset,
    onUnlinkPreset,
    onForkPreset,
    onOverwritePreset,
    onUnpackPreset,
    onSaveGlobal,
    onUnpackGlobal,
    onUnpackUcPreset,
    onOpenSavePresetModal,
    onUpdateCharacterPromptUc,
    onCreateInlineCharacter,
    onRemoveSceneCharacter,
    onSetCharacterPosition,
    encodingRefIds,
    onAttachRefFiles,
    onAttachRefFromHistory,
    onUpdateRefItem,
    onRemoveRefItem,
    onEncodeVibeRef,
    autocompletePort = null,
    destination,
    onChangeDestination,
    onPickDestinationFolder,
    onGenerate,
}: EditorBlockProps) {
    const blockRef = useRef<HTMLDivElement | null>(null)
    const [ghostPrompt, setGhostPrompt] = useState('')
    const [ghostComposing, setGhostComposing] = useState(false)
    const [pendingFocusNewChar, setPendingFocusNewChar] = useState(false)
    const [posPopup, setPosPopup] = useState<{ readonly charId: string; readonly charName: string; readonly rect: DOMRect } | null>(null)
    const [historyPickerKind, setHistoryPickerKind] = useState<WorkbenchRefKind | null>(null)
    const [dragOverKind, setDragOverKind] = useState<WorkbenchRefKind | null>(null)
    const [tokenModalTab, setTokenModalTab] = useState<TokenBreakdownTab | null>(null)
    const isTokenModalOpen = tokenModalTab !== null

    useEffect(() => {
        if (!isTokenModalOpen) return
        return mobileBackStack.push({
            id: 'editor-token-breakdown-modal',
            kind: 'modal',
            onClose: () => setTokenModalTab(null),
        })
    }, [isTokenModalOpen])

    const { breakdown: tokenBreakdown, loading: tokenLoading } = useSceneTokenBreakdown({
        state,
        scene,
        presets,
        characters,
    })

    const effective = useMemo(() => resolveEffectiveSceneParts(state, scene), [state, scene])
    const [widthDraft, setWidthDraft] = useState<string>(String(effective.size.width))
    const [heightDraft, setHeightDraft] = useState<string>(String(effective.size.height))

    useEffect(() => {
        setWidthDraft(String(effective.size.width))
        setHeightDraft(String(effective.size.height))
    }, [effective.size.width, effective.size.height])
    const normalizedSettings = useMemo(() => normalizeWorkbenchSettingsForModel(effective.settings), [effective.settings])
    const normalizedRefs = useMemo(() => normalizeWorkbenchRefsForModel(effective.refs, normalizedSettings.model), [effective.refs, normalizedSettings.model])
    const caps = normalizedSettings.entry.capabilities
    const preciseRules = caps.preciseReferenceRules

    const connectedChars = useMemo(() => {
        const byId = new Map(characters.map(c => [c.id, c]))
        return scene.characterIds
            .map(id => byId.get(id))
            .filter((c): c is WorkbenchCharacterRecord => c !== undefined)
    }, [characters, scene.characterIds])

    // Hand focus immediately to the newly created inline character textarea so typing continues in one card.
    useEffect(() => {
        if (!pendingFocusNewChar || connectedChars.length === 0) return
        const newest = connectedChars[connectedChars.length - 1]
        const ta = blockRef.current?.querySelector<HTMLTextAreaElement>(`[data-char-prompt="${newest.id}"]`)
        if (ta) {
            ta.focus()
            ta.setSelectionRange(ta.value.length, ta.value.length)
            setPendingFocusNewChar(false)
        }
    }, [pendingFocusNewChar, connectedChars])

    const hasExplicitCharPos = useMemo(
        () => connectedChars.some(c => {
            const p = scene.positions[c.id]
            return p !== undefined && p !== 'auto'
        }),
        [connectedChars, scene.positions],
    )
    const hasAutoCharPos = useMemo(
        () => connectedChars.some(c => !scene.positions[c.id] || scene.positions[c.id] === 'auto'),
        [connectedChars, scene.positions],
    )

    const ucPresetText = useMemo(() => {
        const idx = ucPresetIdToIndex(normalizedSettings.ucPreset)
        const table = UC_PRESETS_BY_SELECTABLE_MODEL[normalizedSettings.model] ?? UC_PRESETS_V45_FULL
        return table[idx] ?? ''
    }, [normalizedSettings.model, normalizedSettings.ucPreset])

    const promptRestoreOptions = useMemo<readonly FlowRestoreOption[]>(() => (
        state.base.trim() && !scene.flow.some(entry => entry.kind === 'base')
            ? [{ key: 'base', name: '베이스', hint: '모든 씬 공통', onRestore: () => onRestoreGlobal('prompt') }]
            : []
    ), [state.base, scene.flow, onRestoreGlobal])

    const ucRestoreOptions = useMemo<readonly FlowRestoreOption[]>(() => [
        ...(state.uc.trim() && !scene.ucFlow.some(entry => entry.kind === 'globalUc')
            ? [{ key: 'global-uc', name: '글로벌 UC', hint: '모든 씬 공통', onRestore: () => onRestoreGlobal('uc') }]
            : []),
        ...(normalizedSettings.ucPreset === 'none'
            ? caps.ucPresets.filter(id => id !== 'none').map(id => ({
                key: `uc-preset-${id}`,
                name: `UC 프리셋 · ${UC_PRESET_LABELS[id]}`,
                hint: '모델 내장',
                onRestore: () => onSetUcPreset(id),
            }))
            : []),
        ...presets
            .filter(preset => preset.uc.trim()
                && scene.flow.some(entry => entry.kind === 'preset' && entry.presetId === preset.id)
                && !scene.ucFlow.some(entry => entry.kind === 'preset' && entry.presetId === preset.id))
            .map(preset => ({ key: preset.id, name: preset.name, hint: '프리셋 UC', onRestore: () => onRestorePresetUc(preset.id) })),
    ], [state.uc, scene.ucFlow, scene.flow, normalizedSettings.ucPreset, caps.ucPresets, presets, onRestoreGlobal, onSetUcPreset, onRestorePresetUc])

    const closePosPopup = () => {
        const trigger = blockRef.current?.querySelector<HTMLElement>(`[data-char-pos-btn="${posPopup?.charId}"]`)
        setPosPopup(null)
        trigger?.focus()
    }

    const focusEditor = useCallback(() => {
        if (activeStep === 1 && primaryPromptRef.current) {
            primaryPromptRef.current.focus()
            return
        }
        blockRef.current?.focus()
    }, [activeStep, primaryPromptRef])

    useFocusZone({
        id: 'editor',
        title: '편집',
        slot: 'edit',
        page: 'images',
        ref: blockRef,
        onFocus: focusEditor,
        canLeave: () => true,
        onLeave: () => {
            onCloseSheet()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'editor.savePreset',
        blockId: 'editor',
        page: 'images',
        run: () => {
            onOpenSavePresetModal()
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'editor.toggleScope',
        blockId: 'editor',
        page: 'images',
        run: () => {
            const target: WorkbenchPartKey = activeStep === 4 ? 'refs' : activeStep === 5 ? 'size' : 'settings'
            onTogglePinPart(target)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'editor.tokenDetails',
        blockId: 'editor',
        page: 'images',
        run: () => {
            if (activeStep === 2) {
                setTokenModalTab('uc')
            } else if (activeStep === 3 && connectedChars.length > 0) {
                const focusedCard = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-char-id]')
                const cid = focusedCard?.dataset.charId ?? connectedChars[0].id
                setTokenModalTab(`char:${cid}`)
            } else {
                setTokenModalTab('prompt')
            }
            return true
        },
    })

    const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        // Alt+1..5 jump directly to steps 1..5
        if (event.altKey && !event.ctrlKey && !event.shiftKey && /^Digit[1-5]$/.test(event.code)) {
            event.preventDefault()
            onStepChange(Number(event.code.slice(5)) as 1 | 2 | 3 | 4 | 5)
            return
        }
        // Alt+P opens 5x5 position popup for focused or first connected character
        if (event.altKey && !event.ctrlKey && !event.shiftKey && event.code === 'KeyP' && connectedChars.length > 0) {
            event.preventDefault()
            const focusedCharCard = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-char-id]')
            const targetId = focusedCharCard?.dataset.charId ?? connectedChars[0].id
            const targetChar = connectedChars.find(c => c.id === targetId) ?? connectedChars[0]
            const btn = blockRef.current?.querySelector<HTMLElement>(`[data-char-pos-btn="${targetChar.id}"]`)
            const rect = btn?.getBoundingClientRect() ?? blockRef.current?.getBoundingClientRect()
            if (rect) setPosPopup({ charId: targetChar.id, charName: targetChar.name, rect })
        }
    }

    const isShared = (part: WorkbenchPartKey) => state.pins.includes(part)
    const renderScopeToggle = (part: WorkbenchPartKey, label: string) => (
        <SwitchControl
            ariaLabel={`${label} 적용 범위`}
            value={isShared(part) ? 'shared' : 'own'}
            onChange={(next) => {
                if ((next === 'shared') !== isShared(part)) onTogglePinPart(part)
            }}
            actionId="editor.toggleScope"
            zoneOnly="editor"
            options={[
                { value: 'shared', label: '공통' },
                { value: 'own', label: destination.kind === 'single' ? '단일 이미지만' : '이 씬만' },
            ]}
        />
    )

    const currentPresetRes = findOfficialResolutionPreset(effective.size.width, effective.size.height)
    const activeRefSummaryParts = [
        normalizedRefs.precise.length > 0 ? `Precise ${normalizedRefs.precise.length}` : '',
        normalizedRefs.vibe.length > 0 ? `Vibe ${normalizedRefs.vibe.length}` : '',
        normalizedRefs.i2i ? 'i2i' : '',
    ].filter(Boolean)

    const stepMeta: Array<{ readonly step: 1 | 2 | 3 | 4 | 5; readonly title: string; readonly summary: string }> = [
        { step: 1, title: '프롬프트', summary: `${normalizedSettings.entry.name} · ${normalizedSettings.mode === 'furry' ? 'Furry' : 'Anime'}` },
        { step: 2, title: 'UC', summary: normalizedSettings.suppressCustomUc ? 'Medium 고정(Heavy)' : `UC ${UC_PRESET_LABELS[normalizedSettings.ucPreset]}` },
        { step: 3, title: '캐릭터', summary: connectedChars.length > 0 ? `${connectedChars.length}명` : '없음' },
        { step: 4, title: '레퍼런스', summary: activeRefSummaryParts.length > 0 ? activeRefSummaryParts.join(' · ') : '없음' },
        { step: 5, title: '생성', summary: `${cost.effectiveWidth}×${cost.effectiveHeight} · ${state.count}장 · ${normalizedSettings.steps}스텝` },
    ]
    const currentStepMeta = stepMeta.find(m => m.step === activeStep) ?? stepMeta[0]

    const selectStepPage = useCallback((nextStep: 1 | 2 | 3 | 4 | 5) => {
        onStepChange(nextStep)
        const isCompact = typeof window !== 'undefined' && window.innerWidth <= 900
        if (!isCompact) return
        let node: HTMLElement | null = blockRef.current
        while (node) {
            if (node.scrollTop > 0) {
                node.scrollTop = 0
                break
            }
            node = node.parentElement
        }
    }, [onStepChange])

    const handleDropFiles = (kind: WorkbenchRefKind, event: React.DragEvent) => {
        event.preventDefault()
        setDragOverKind(null)
        const files = Array.from(event.dataTransfer.files)
        if (files.length > 0) onAttachRefFiles(kind, files)
    }

    const triggerFileInput = (kind: WorkbenchRefKind) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = kind !== 'i2i'
        input.accept = kind === 'vibe' ? 'image/png,image/jpeg,image/webp,.naiv4vibe' : 'image/png,image/jpeg,image/webp'
        input.onchange = () => {
            const files = Array.from(input.files ?? [])
            if (files.length > 0) onAttachRefFiles(kind, files)
        }
        input.click()
    }

    return (
        <div
            ref={blockRef}
            data-block="editor"
            tabIndex={-1}
            aria-label="편집"
            className="nb-editor-block"
            onKeyDown={handleEditorKeyDown}
        >
            <div className="nb-editor-head">
                <ZoneHead title="편집" zoneId="editor" slot="edit" className="nb-editor-zone-head" />
                <div className="nb-editor-mobile-steps" role="tablist" aria-label="편집 단계">
                    {stepMeta.map(meta => {
                        const isCurrent = activeStep === meta.step
                        return (
                            <button
                                key={meta.step}
                                type="button"
                                role="tab"
                                aria-selected={isCurrent}
                                data-current={isCurrent ? 'true' : undefined}
                                className="nb-editor-mobile-step"
                                onClick={() => selectStepPage(meta.step)}
                            >
                                <i>{meta.step}</i>
                                <span>{meta.title}</span>
                            </button>
                        )
                    })}
                </div>
            </div>

            <div className="nb-editor-grid">
                {stepMeta.map(meta => {
                    const isCurrent = activeStep === meta.step
                    return (
                        <div key={meta.step} className="nb-step-wrap" data-step={meta.step} data-current={isCurrent ? 'true' : undefined}>
                            <button
                                type="button"
                                className="nb-step-line"
                                aria-expanded={isCurrent}
                                onClick={() => selectStepPage(meta.step)}
                            >
                                <i>{meta.step}</i>
                                <b>{meta.title}</b>
                                <span>{meta.summary}</span>
                            </button>

                            {isCurrent && (
                                <div className="nb-step-body" data-step-body={meta.step}>
                                    {/* ---- STEP 1: 프롬프트 ---- */}
                                    {meta.step === 1 && (
                                        <>
                                            <div className="nb-model-grid" role="group" data-testid="editor-model-bar" aria-label="모델 및 옵션">
                                                <select
                                                    aria-label="이미지 모델"
                                                    data-testid="editor-model-select"
                                                    className="nb-field-input nb-model-select"
                                                    value={normalizedSettings.model}
                                                    onChange={event => onPatchSettings({ model: event.target.value })}
                                                >
                                                    {NAI_MODEL_CAPABILITY_TABLE.map(model => (
                                                        <option key={model.id} value={model.id}>
                                                            {model.name}
                                                        </option>
                                                    ))}
                                                </select>

                                                <div className="nb-model-scope" data-testid="editor-model-scope">
                                                    {renderScopeToggle('settings', '모델·옵션')}
                                                </div>

                                                <div className="nb-model-cell" data-testid="editor-model-mode">
                                                    <SwitchControl<NaiPromptMode>
                                                        ariaLabel="프롬프트 Mode"
                                                        value={normalizedSettings.mode}
                                                        onChange={mode => onPatchSettings({ mode })}
                                                        options={[
                                                            { value: 'anime', label: 'Anime' },
                                                            { value: 'furry', label: 'Furry' },
                                                        ]}
                                                    />
                                                </div>

                                                <div className="nb-model-cell" data-testid="editor-model-quality">
                                                    <SwitchControl<NaiQualityPresetId>
                                                        ariaLabel="Quality Tags"
                                                        value={normalizedSettings.quality}
                                                        onChange={quality => onPatchSettings({ quality })}
                                                        options={caps.qualityPresets.map(q => ({
                                                            value: q,
                                                            label: QUALITY_LABELS[q],
                                                        }))}
                                                    />
                                                </div>

                                                {caps.transparentBackground && (
                                                    <div className="nb-model-row-full">
                                                        <button
                                                            type="button"
                                                            aria-pressed={normalizedSettings.transparent}
                                                            className="nb-act w-full min-h-10 justify-between px-3.5"
                                                            data-current={normalizedSettings.transparent ? 'true' : undefined}
                                                            onClick={() => onPatchSettings({ transparent: !normalizedSettings.transparent })}
                                                        >
                                                            <span>투명 배경</span>
                                                            <span className="text-muted-foreground">
                                                                {normalizedSettings.transparent ? '켜짐' : '꺼짐'}
                                                            </span>
                                                        </button>
                                                    </div>
                                                )}

                                                {isShared('settings') && (
                                                    <p className="nb-model-shared-note">
                                                        공통 범위가 켜져 있어 모델·옵션 변경이 공통 핀을 쓰는 씬에 함께 적용돼요.
                                                    </p>
                                                )}
                                            </div>

                                            <PromptFlowEditor
                                                id="scene-prompt"
                                                title="최종 프롬프트"
                                                channel="prompt"
                                                globalText={state.base}
                                                entries={scene.flow}
                                                presets={presets}
                                                usedInPreset={usedInPreset}
                                                restoreOptions={promptRestoreOptions}
                                                ownerWord={destination.kind === 'single' ? '단일 이미지' : '이 씬'}
                                                placeholder="태그를 적어 주세요 (쉼표로 구분, Enter 줄바꿈)…"
                                                modelId={normalizedSettings.model}
                                                autocompletePort={autocompletePort}
                                                primaryTextareaRef={primaryPromptRef}
                                                onCompositionChange={onCompositionChange}
                                                footerContent={(
                                                    <TokenGaugeBar
                                                        breakdown={tokenBreakdown?.prompt ?? null}
                                                        loading={tokenLoading}
                                                        showShortcutBadge
                                                        onOpenDetails={() => setTokenModalTab('prompt')}
                                                    />
                                                )}
                                                headActions={(
                                                    <button
                                                        type="button"
                                                        className="nb-act min-h-7 px-2.5 text-xs"
                                                        onClick={onOpenSavePresetModal}
                                                    >
                                                        <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                                        <span>프리셋으로 저장</span>
                                                        <ShortcutBadge actionId="editor.savePreset" zoneOnly="editor" />
                                                    </button>
                                                )}
                                                onSetSlot={(slotIndex, text) => onSetFlowSlot('prompt', slotIndex, text)}
                                                onMoveItem={(from, to) => onMoveFlowItem('prompt', from, to)}
                                                onDropItem={index => onDropFlowItem('prompt', index)}
                                                onToggleBreak={atIndex => onToggleFlowBreak('prompt', atIndex)}
                                                onLinkPreset={onLinkPreset}
                                                onUnlinkPreset={presetId => onUnlinkPreset('prompt', presetId)}
                                                onForkPreset={onForkPreset}
                                                onOverwritePreset={onOverwritePreset}
                                                onUnpackPreset={(presetId, text) => onUnpackPreset('prompt', presetId, text)}
                                                onSaveGlobal={text => onSaveGlobal('prompt', text)}
                                                onUnpackGlobal={text => onUnpackGlobal('prompt', text)}
                                            />
                                        </>
                                    )}

                                    {/* ---- STEP 2: UC ---- */}
                                    {meta.step === 2 && (
                                        normalizedSettings.suppressCustomUc ? (
                                            <div className="rounded-md bg-card p-4 text-sm text-muted-foreground space-y-1.5">
                                                <p className="font-semibold text-foreground">V5 Full Medium은 커스텀 UC를 지원하지 않아요</p>
                                                <p>
                                                    생성 시 모델 내장 Heavy UC만 전송되며, 이 씬에 저장해 둔 UC와 프리셋 연결은 그대로 보존됩니다.
                                                    High 또는 다른 모델로 바꾸면 원래 UC가 다시 적용돼요.
                                                </p>
                                            </div>
                                        ) : (
                                            <>
                                                <PromptFlowEditor
                                                    id="scene-uc"
                                                    title="제외 프롬프트 (UC)"
                                                    channel="uc"
                                                    globalText={state.uc}
                                                    entries={scene.ucFlow}
                                                    presets={presets}
                                                    usedInPreset={usedInPreset}
                                                    ucPresetChip={
                                                        normalizedSettings.ucPreset !== 'none' && ucPresetText
                                                            ? { name: UC_PRESET_LABELS[normalizedSettings.ucPreset], text: ucPresetText }
                                                            : null
                                                    }
                                                    restoreOptions={ucRestoreOptions}
                                                    onRemoveUcPreset={caps.ucPresets.includes('none') ? () => onSetUcPreset('none') : undefined}
                                                    ownerWord={destination.kind === 'single' ? '단일 이미지' : '이 씬'}
                                                    placeholder="제외할 태그를 적어 주세요…"
                                                    modelId={normalizedSettings.model}
                                                    autocompletePort={autocompletePort}
                                                    footerContent={(
                                                        <TokenGaugeBar
                                                            breakdown={tokenBreakdown?.uc ?? null}
                                                            loading={tokenLoading}
                                                            showShortcutBadge
                                                            onOpenDetails={() => setTokenModalTab('uc')}
                                                        />
                                                    )}
                                                    onSetSlot={(slotIndex, text) => onSetFlowSlot('uc', slotIndex, text)}
                                                    onMoveItem={(from, to) => onMoveFlowItem('uc', from, to)}
                                                    onDropItem={index => onDropFlowItem('uc', index)}
                                                    onToggleBreak={atIndex => onToggleFlowBreak('uc', atIndex)}
                                                    onLinkPreset={onLinkPreset}
                                                    onUnlinkPreset={presetId => onUnlinkPreset('uc', presetId)}
                                                    onForkPreset={onForkPreset}
                                                    onOverwritePreset={onOverwritePreset}
                                                    onUnpackPreset={(presetId, text) => onUnpackPreset('uc', presetId, text)}
                                                    onSaveGlobal={text => onSaveGlobal('uc', text)}
                                                    onUnpackGlobal={text => onUnpackGlobal('uc', text)}
                                                    onUnpackUcPreset={onUnpackUcPreset}
                                                />

                                                {/* Model UC Preset placed below the UC box so narrow windows never clip focus/Tab */}
                                                <div className="nb-field">
                                                    <div className="flex min-w-0 items-center justify-between gap-3">
                                                        <span className="nb-field-label">모델 UC 프리셋</span>
                                                        {normalizedSettings.ucPreset !== 'none' && ucPresetText && (
                                                            <button
                                                                type="button"
                                                                className="nb-act min-h-8 px-3 text-xs"
                                                                onClick={() => onUnpackUcPreset(ucPresetText)}
                                                            >
                                                                <span>이 씬 UC로 풀기</span>
                                                            </button>
                                                        )}
                                                    </div>
                                                    <SwitchControl<NaiUcPresetId>
                                                        ariaLabel="모델 UC 프리셋"
                                                        className="justify-self-start"
                                                        value={normalizedSettings.ucPreset}
                                                        onChange={ucPreset => onPatchSettings({ ucPreset })}
                                                        options={caps.ucPresets.map(id => ({
                                                            value: id,
                                                            label: UC_PRESET_LABELS[id],
                                                        }))}
                                                    />
                                                </div>
                                            </>
                                        )
                                    )}

                                    {/* ---- STEP 3: 캐릭터 ---- */}
                                    {meta.step === 3 && (
                                        <div className="space-y-5">
                                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                                <span>
                                                    연결된 캐릭터 {connectedChars.length} / 최대 {caps.maxCharacters}명 · 캐릭터 수정은 연결된 모든 씬에 반영돼요
                                                </span>
                                                {hasExplicitCharPos && hasAutoCharPos && (
                                                    <span>
                                                        명시 좌표가 있는 동안 `자동` 캐릭터는 중앙(0.5, 0.5)으로 전송돼요.
                                                    </span>
                                                )}
                                            </div>

                                            {connectedChars.map((char, idx) => {
                                                const pos = scene.positions[char.id] ?? 'auto'
                                                return (
                                                    <div
                                                        key={char.id}
                                                        data-char-id={char.id}
                                                        className="space-y-3 border-t border-input/40 pt-4 first:border-t-0 first:pt-0"
                                                    >
                                                        <div className="flex items-center gap-2.5">
                                                            <span className="text-sm font-semibold text-foreground">
                                                                {idx + 1}. {char.name}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                data-char-pos-btn={char.id}
                                                                className="nb-act min-h-7 px-2.5 text-xs font-mono"
                                                                onClick={(event) => {
                                                                    setPosPopup({
                                                                        charId: char.id,
                                                                        charName: char.name,
                                                                        rect: event.currentTarget.getBoundingClientRect(),
                                                                    })
                                                                }}
                                                            >
                                                                <span>위치 {formatPositionLabel(pos)}</span>
                                                                <kbd className="nb-kbd">Alt+P</kbd>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                aria-label={`${char.name} 씬에서 빼기`}
                                                                className="ml-auto inline-grid h-7 w-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-destructive"
                                                                onClick={() => onRemoveSceneCharacter(char.id)}
                                                            >
                                                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                                                            </button>
                                                        </div>

                                                        <div className="nb-field">
                                                            <span className="nb-field-label">캐릭터 프롬프트</span>
                                                            <PromptSyntaxTextarea
                                                                data-char-prompt={char.id}
                                                                rows={2}
                                                                value={char.prompt}
                                                                modelId={normalizedSettings.model}
                                                                autocompletePort={autocompletePort}
                                                                onValueChange={next => onUpdateCharacterPromptUc(char.id, { prompt: next })}
                                                                className="nb-field-textarea text-sm"
                                                            />
                                                            <TokenGaugeBar
                                                                breakdown={tokenBreakdown?.characters.find(c => c.characterId === char.id)?.prompt ?? null}
                                                                loading={tokenLoading}
                                                                onOpenDetails={() => setTokenModalTab(`char:${char.id}`)}
                                                            />
                                                        </div>

                                                        {!normalizedSettings.suppressCustomUc && (
                                                            <div className="nb-field">
                                                                <span className="nb-field-label">캐릭터 UC</span>
                                                                <PromptSyntaxTextarea
                                                                    rows={2}
                                                                    placeholder="없음"
                                                                    value={char.uc}
                                                                    modelId={normalizedSettings.model}
                                                                    autocompletePort={autocompletePort}
                                                                    onValueChange={next => onUpdateCharacterPromptUc(char.id, { uc: next })}
                                                                    className="nb-field-textarea text-sm"
                                                                />
                                                            </div>
                                                        )}
                                                    </div>
                                                )
                                            })}

                                            {/* Ghost trailing row: typing commits one character and hands focus to it cleanly */}
                                            {connectedChars.length < caps.maxCharacters && (
                                                <div className="space-y-2 border-t border-input/40 pt-4 opacity-80">
                                                    <span className="text-xs font-medium text-muted-foreground">
                                                        + 새 캐릭터 추가 (입력하면 자동으로 씬에 추가돼요)
                                                    </span>
                                                    <textarea
                                                        rows={2}
                                                        spellCheck={false}
                                                        placeholder="예: 1girl, red scarf, smiling…"
                                                        value={ghostPrompt}
                                                        onCompositionStart={() => setGhostComposing(true)}
                                                        onCompositionEnd={(event) => {
                                                            setGhostComposing(false)
                                                            const val = event.currentTarget.value
                                                            if (val.trim().length > 0) {
                                                                setPendingFocusNewChar(true)
                                                                onCreateInlineCharacter(val)
                                                                setGhostPrompt('')
                                                            }
                                                        }}
                                                        onChange={(event) => {
                                                            const val = event.target.value
                                                            const composingNow = ghostComposing || Boolean((event.nativeEvent as InputEvent).isComposing)
                                                            if (!composingNow && val.trim().length > 0) {
                                                                setPendingFocusNewChar(true)
                                                                onCreateInlineCharacter(val)
                                                                setGhostPrompt('')
                                                            } else {
                                                                setGhostPrompt(val)
                                                            }
                                                        }}
                                                        className="nb-field-textarea text-sm"
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* ---- STEP 4: 레퍼런스 (includes all new official-web options) ---- */}
                                    {meta.step === 4 && (
                                        <div>
                                            <div className="nb-part-head">
                                                <span>레퍼런스 이미지</span>
                                                {renderScopeToggle('refs', '레퍼런스')}
                                            </div>

                                            {/* 4-A. Precise Reference */}
                                            {caps.preciseReference && preciseRules && (
                                                <section className="nb-ref-section" data-ref-section="precise">
                                                    <div className="nb-ref-head">
                                                        <button
                                                            type="button"
                                                            aria-pressed={effective.refs.precise}
                                                            data-current={effective.refs.precise ? 'true' : undefined}
                                                            className="nb-act min-h-9 px-3 text-sm font-semibold"
                                                            onClick={() => onPatchRefs({ precise: !effective.refs.precise })}
                                                        >
                                                            <span>Precise Reference · {effective.refs.precise ? '켜짐' : '꺼짐'}</span>
                                                        </button>
                                                        <span className="text-xs text-muted-foreground">
                                                            +5 Anlas/장 · 강도 0–{preciseRules.strengthMax}
                                                            {preciseRules.outfit ? ' · Outfit 지원' : ' · Fidelity 지원'}
                                                        </span>
                                                    </div>

                                                    <div
                                                        className="nb-ref-drop"
                                                        data-ref-drop-zone="true"
                                                        data-drag-over={dragOverKind === 'precise' ? 'true' : undefined}
                                                        onDragOver={(e) => { e.preventDefault(); setDragOverKind('precise') }}
                                                        onDragLeave={() => setDragOverKind(null)}
                                                        onDrop={e => handleDropFiles('precise', e)}
                                                    >
                                                        <button type="button" className="nb-act min-h-8 px-3 text-xs" onClick={() => triggerFileInput('precise')}>
                                                            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                                            <span>이미지 추가</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="nb-act min-h-8 px-3 text-xs"
                                                            onClick={() => setHistoryPickerKind(prev => (prev === 'precise' ? null : 'precise'))}
                                                        >
                                                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                                                            <span>기록에서 가져오기</span>
                                                        </button>
                                                        <span className="text-xs text-muted-foreground">또는 여기에 이미지 드롭</span>
                                                    </div>

                                                    {historyPickerKind === 'precise' && (
                                                        <InlineHistoryRefPicker
                                                            thumbs={recentHistoryThumbs}
                                                            onPick={(id) => {
                                                                onAttachRefFromHistory('precise', id)
                                                                setHistoryPickerKind(null)
                                                            }}
                                                            onClose={() => setHistoryPickerKind(null)}
                                                        />
                                                    )}

                                                    {effective.refs.preciseImages.map(item => {
                                                        const refType: PreciseReferenceType = PRECISE_REFERENCE_TYPES.includes(item.referenceType as PreciseReferenceType)
                                                            ? (item.referenceType as PreciseReferenceType)
                                                            : 'character&style'
                                                        const allowedTypes = preciseRules.outfit
                                                            ? PRECISE_REFERENCE_TYPES
                                                            : (['character&style', 'character', 'style'] as const)
                                                        const effectiveType = allowedTypes.includes(refType as never) ? refType : 'character&style'
                                                        const strengthVal = Math.min(preciseRules.strengthMax, item.strength ?? effective.refs.preciseStrength)
                                                        const fidelityVal = item.fidelity ?? 1

                                                        return (
                                                            <div key={item.id} className="nb-ref-item-card">
                                                                <div className="nb-ref-thumb">
                                                                    {item.thumbnail && <img src={item.thumbnail} alt={item.name} />}
                                                                </div>
                                                                <div className="min-w-0 space-y-2.5">
                                                                    <div className="flex items-center gap-2">
                                                                        <label className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                                                                            <input
                                                                                type="checkbox"
                                                                                checked={item.enabled !== false}
                                                                                onChange={e => onUpdateRefItem('precise', item.id, { enabled: e.target.checked })}
                                                                            />
                                                                            <span className="truncate max-w-[160px]">{item.name}</span>
                                                                        </label>
                                                                        <button
                                                                            type="button"
                                                                            aria-label={`${item.name} 제거`}
                                                                            className="ml-auto inline-grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-destructive"
                                                                            onClick={() => onRemoveRefItem('precise', item.id)}
                                                                        >
                                                                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                                                        </button>
                                                                    </div>

                                                                    <div className="flex items-center gap-2">
                                                                        <select
                                                                            aria-label="Precise Reference 유형"
                                                                            className="nb-field-input h-8 min-w-0 flex-1 text-xs"
                                                                            value={effectiveType}
                                                                            onChange={e => onUpdateRefItem('precise', item.id, { referenceType: e.target.value })}
                                                                        >
                                                                            {allowedTypes.map(typeOpt => (
                                                                                <option key={typeOpt} value={typeOpt}>
                                                                                    {PRECISE_TYPE_LABELS[typeOpt]}
                                                                                </option>
                                                                            ))}
                                                                        </select>

                                                                        {preciseRules.outfit && supportsPreferSameOutfit(effectiveType) && (
                                                                            <label className="inline-flex items-center gap-1.5 text-xs text-foreground">
                                                                                <input
                                                                                    type="checkbox"
                                                                                    checked={item.preferSameOutfit ?? (effectiveType === 'character&style')}
                                                                                    onChange={e => onUpdateRefItem('precise', item.id, { preferSameOutfit: e.target.checked })}
                                                                                />
                                                                                <span>Prefer Same Outfit</span>
                                                                            </label>
                                                                        )}
                                                                    </div>

                                                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                                        <label className="space-y-1 text-xs">
                                                                            <div className="flex justify-between text-muted-foreground">
                                                                                <span>Strength</span>
                                                                                <span className="font-mono text-foreground">{strengthVal.toFixed(2)}</span>
                                                                            </div>
                                                                            <input
                                                                                type="range"
                                                                                min={0}
                                                                                max={preciseRules.strengthMax}
                                                                                step={0.05}
                                                                                value={strengthVal}
                                                                                onChange={e => onUpdateRefItem('precise', item.id, { strength: Number(e.target.value) })}
                                                                                className="w-full accent-primary"
                                                                            />
                                                                        </label>

                                                                        {preciseRules.fidelity && (
                                                                            <label className="space-y-1 text-xs">
                                                                                <div className="flex justify-between text-muted-foreground">
                                                                                    <span>Fidelity</span>
                                                                                    <span className="font-mono text-foreground">{fidelityVal.toFixed(2)}</span>
                                                                                </div>
                                                                                <input
                                                                                    type="range"
                                                                                    min={0}
                                                                                    max={1}
                                                                                    step={0.05}
                                                                                    value={fidelityVal}
                                                                                    onChange={e => onUpdateRefItem('precise', item.id, { fidelity: Number(e.target.value) })}
                                                                                    className="w-full accent-primary"
                                                                                />
                                                                            </label>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        )
                                                    })}
                                                </section>
                                            )}

                                            {/* 4-B. Vibe Transfer (V4 / V4.5 only; official exclusivity with Precise Reference) */}
                                            {caps.vibeTransfer && (
                                                <section className="nb-ref-section" data-ref-section="vibe">
                                                    <div className="nb-ref-head">
                                                        <button
                                                            type="button"
                                                            aria-pressed={effective.refs.vibe}
                                                            data-current={effective.refs.vibe ? 'true' : undefined}
                                                            className="nb-act min-h-9 px-3 text-sm font-semibold"
                                                            onClick={() => onPatchRefs({ vibe: !effective.refs.vibe })}
                                                        >
                                                            <span>Vibe Transfer · {effective.refs.vibe ? '켜짐' : '꺼짐'}</span>
                                                        </button>

                                                        <label className="inline-flex items-center gap-1.5 text-xs text-foreground">
                                                            <input
                                                                type="checkbox"
                                                                checked={effective.refs.vibeNormalizeStrength ?? true}
                                                                onChange={e => onPatchRefs({ vibeNormalizeStrength: e.target.checked })}
                                                            />
                                                            <span>Normalize Reference Strength Values</span>
                                                        </label>
                                                    </div>

                                                    {normalizedRefs.vibeBlockedByPrecise && (
                                                        <p className="rounded-md bg-accent/60 px-3 py-2 text-xs text-foreground">
                                                            Precise Reference가 켜져 있어 생성 시 Vibe Transfer는 함께 적용되지 않아요(공식 웹과 동일).
                                                        </p>
                                                    )}

                                                    <div
                                                        className="nb-ref-drop"
                                                        data-ref-drop-zone="true"
                                                        data-drag-over={dragOverKind === 'vibe' ? 'true' : undefined}
                                                        onDragOver={(e) => { e.preventDefault(); setDragOverKind('vibe') }}
                                                        onDragLeave={() => setDragOverKind(null)}
                                                        onDrop={e => handleDropFiles('vibe', e)}
                                                    >
                                                        <button type="button" className="nb-act min-h-8 px-3 text-xs" onClick={() => triggerFileInput('vibe')}>
                                                            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                                            <span>이미지 · .naiv4vibe 추가</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="nb-act min-h-8 px-3 text-xs"
                                                            onClick={() => setHistoryPickerKind(prev => (prev === 'vibe' ? null : 'vibe'))}
                                                        >
                                                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                                                            <span>기록에서 가져오기</span>
                                                        </button>
                                                        <span className="text-xs text-muted-foreground">드롭 지원 · 5장째부터 +2 Anlas/장</span>
                                                    </div>

                                                    {historyPickerKind === 'vibe' && (
                                                        <InlineHistoryRefPicker
                                                            thumbs={recentHistoryThumbs}
                                                            onPick={(id) => {
                                                                onAttachRefFromHistory('vibe', id)
                                                                setHistoryPickerKind(null)
                                                            }}
                                                            onClose={() => setHistoryPickerKind(null)}
                                                        />
                                                    )}

                                                    {effective.refs.vibeImages.map(item => {
                                                        const ieVal = item.informationExtracted ?? 0.7
                                                        const strVal = item.strength ?? effective.refs.vibeStrength
                                                        const encoded = isVibeItemEncodedFor(item, normalizedSettings.model)
                                                        const isEncoding = Boolean(encodingRefIds?.has(item.id))

                                                        return (
                                                            <div key={item.id} className="nb-ref-item-card">
                                                                <div className="nb-ref-thumb">
                                                                    {item.thumbnail && <img src={item.thumbnail} alt={item.name} />}
                                                                </div>
                                                                <div className="min-w-0 space-y-2.5">
                                                                    <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                                                                        <label className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                                                                            <input
                                                                                type="checkbox"
                                                                                checked={item.enabled !== false}
                                                                                onChange={e => onUpdateRefItem('vibe', item.id, { enabled: e.target.checked })}
                                                                            />
                                                                            <span className="truncate max-w-[140px]">{item.name}</span>
                                                                        </label>
                                                                        {encoded ? (
                                                                            <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-primary">
                                                                                인코딩됨 · 0 Anlas
                                                                            </span>
                                                                        ) : item.preEncodedOnly ? (
                                                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                                                                사전 인코딩 없음
                                                                            </span>
                                                                        ) : !normalizedRefs.vibeBlockedByPrecise && (
                                                                            <button
                                                                                type="button"
                                                                                disabled={isEncoding}
                                                                                className="nb-act min-h-6 px-2 text-[11px] disabled:opacity-50"
                                                                                onClick={() => onEncodeVibeRef(item.id)}
                                                                            >
                                                                                <Sparkles className="h-3 w-3" aria-hidden="true" />
                                                                                <span>{isEncoding ? '인코딩 중…' : '인코딩 (2 Anlas)'}</span>
                                                                            </button>
                                                                        )}
                                                                        <button
                                                                            type="button"
                                                                            aria-label={`${item.name} 제거`}
                                                                            className="ml-auto inline-grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-destructive"
                                                                            onClick={() => onRemoveRefItem('vibe', item.id)}
                                                                        >
                                                                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                                                        </button>
                                                                    </div>

                                                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                                        <label className="space-y-1 text-xs">
                                                                            <div className="flex justify-between text-muted-foreground">
                                                                                <span>Information Extracted</span>
                                                                                <span className="font-mono text-foreground">{ieVal.toFixed(2)}</span>
                                                                            </div>
                                                                            <input
                                                                                type="range"
                                                                                min={0.01}
                                                                                max={1}
                                                                                step={0.01}
                                                                                value={ieVal}
                                                                                onChange={e => onUpdateRefItem('vibe', item.id, { informationExtracted: Number(e.target.value) })}
                                                                                className="w-full accent-primary"
                                                                            />
                                                                        </label>

                                                                        <label className="space-y-1 text-xs">
                                                                            <div className="flex justify-between text-muted-foreground">
                                                                                <span>Reference Strength</span>
                                                                                <span className="font-mono text-foreground">{strVal.toFixed(2)}</span>
                                                                            </div>
                                                                            <input
                                                                                type="range"
                                                                                min={0.01}
                                                                                max={1}
                                                                                step={0.01}
                                                                                value={strVal}
                                                                                onChange={e => onUpdateRefItem('vibe', item.id, { strength: Number(e.target.value) })}
                                                                                className="w-full accent-primary"
                                                                            />
                                                                        </label>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        )
                                                    })}
                                                </section>
                                            )}

                                            {/* 4-C. Image2Image */}
                                            <section className="nb-ref-section" data-ref-section="i2i">
                                                <div className="nb-ref-head">
                                                    <button
                                                        type="button"
                                                        aria-pressed={effective.refs.i2i}
                                                        data-current={effective.refs.i2i ? 'true' : undefined}
                                                        className="nb-act min-h-9 px-3 text-sm font-semibold"
                                                        onClick={() => onPatchRefs({ i2i: !effective.refs.i2i })}
                                                    >
                                                        <span>Image2Image · {effective.refs.i2i ? '켜짐' : '꺼짐'}</span>
                                                    </button>
                                                    {normalizedRefs.i2i && (
                                                        <span className="text-xs tabular-nums text-muted-foreground">
                                                            원본 기준 {cost.effectiveWidth}×{cost.effectiveHeight}
                                                        </span>
                                                    )}
                                                </div>

                                                <div
                                                    className="nb-ref-drop"
                                                    data-drag-over={dragOverKind === 'i2i' ? 'true' : undefined}
                                                    onDragOver={(e) => { e.preventDefault(); setDragOverKind('i2i') }}
                                                    onDragLeave={() => setDragOverKind(null)}
                                                    onDrop={e => handleDropFiles('i2i', e)}
                                                >
                                                    <button type="button" className="nb-act min-h-8 px-3 text-xs" onClick={() => triggerFileInput('i2i')}>
                                                        <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                                        <span>원본 이미지 고르기</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="nb-act min-h-8 px-3 text-xs"
                                                        onClick={() => setHistoryPickerKind(prev => (prev === 'i2i' ? null : 'i2i'))}
                                                    >
                                                        <History className="h-3.5 w-3.5" aria-hidden="true" />
                                                        <span>기록에서 가져오기</span>
                                                    </button>
                                                    <span className="text-xs text-muted-foreground">또는 여기에 드롭</span>
                                                </div>

                                                {historyPickerKind === 'i2i' && (
                                                    <InlineHistoryRefPicker
                                                        thumbs={recentHistoryThumbs}
                                                        onPick={(id) => {
                                                            onAttachRefFromHistory('i2i', id)
                                                            setHistoryPickerKind(null)
                                                        }}
                                                        onClose={() => setHistoryPickerKind(null)}
                                                    />
                                                )}

                                                {effective.refs.i2iImages.map(item => (
                                                    <div key={item.id} className="nb-ref-item-card">
                                                        <div className="nb-ref-thumb">
                                                            {item.thumbnail && <img src={item.thumbnail} alt={item.name} />}
                                                        </div>
                                                        <div className="min-w-0 space-y-2.5">
                                                            <div className="flex items-center gap-2">
                                                                <span className="truncate text-xs font-medium text-foreground">{item.name}</span>
                                                                {item.width && item.height && (
                                                                    <span className="font-mono text-[11px] text-muted-foreground">
                                                                        {item.width}×{item.height}
                                                                    </span>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    aria-label={`${item.name} 제거`}
                                                                    className="ml-auto inline-grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-destructive"
                                                                    onClick={() => onRemoveRefItem('i2i', item.id)}
                                                                >
                                                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                                                </button>
                                                            </div>

                                                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                                <label className="space-y-1 text-xs">
                                                                    <div className="flex justify-between text-muted-foreground">
                                                                        <span>Strength</span>
                                                                        <span className="font-mono text-foreground">{(effective.refs.i2iStrength ?? 0.7).toFixed(2)}</span>
                                                                    </div>
                                                                    <input
                                                                        type="range"
                                                                        min={0.01}
                                                                        max={0.99}
                                                                        step={0.01}
                                                                        value={effective.refs.i2iStrength ?? 0.7}
                                                                        onChange={e => onPatchRefs({ i2iStrength: Number(e.target.value) })}
                                                                        className="w-full accent-primary"
                                                                    />
                                                                </label>

                                                                <label className="space-y-1 text-xs">
                                                                    <div className="flex justify-between text-muted-foreground">
                                                                        <span>Noise</span>
                                                                        <span className="font-mono text-foreground">{(effective.refs.i2iNoise ?? 0).toFixed(2)}</span>
                                                                    </div>
                                                                    <input
                                                                        type="range"
                                                                        min={0}
                                                                        max={0.99}
                                                                        step={0.01}
                                                                        value={effective.refs.i2iNoise ?? 0}
                                                                        onChange={e => onPatchRefs({ i2iNoise: Number(e.target.value) })}
                                                                        className="w-full accent-primary"
                                                                    />
                                                                </label>
                                                            </div>
                                                        </div>
                                                    </div>
                                                ))}
                                            </section>
                                        </div>
                                    )}

                                    {/* ---- STEP 5: 생성 (4 separated vertical sections) ---- */}
                                    {meta.step === 5 && (
                                        <div>
                                            {/* 5-1. 해상도 */}
                                            <div className="nb-part-head">
                                                <span>해상도</span>
                                                {renderScopeToggle('size', '해상도')}
                                            </div>
                                            <div className="mt-4 space-y-3">
                                                <label className="nb-field">
                                                    <span className="nb-field-label">프리셋</span>
                                                    <select
                                                        aria-label="해상도 프리셋"
                                                        className="nb-field-input"
                                                        value={currentPresetRes?.id ?? 'custom'}
                                                        onChange={(event) => {
                                                            const picked = OFFICIAL_RESOLUTION_PRESETS.find(p => p.id === event.target.value)
                                                            if (picked) onPatchSize({ width: picked.width, height: picked.height })
                                                        }}
                                                    >
                                                        <option value="custom">사용자 지정 ({effective.size.width}×{effective.size.height})</option>
                                                        {(['normal', 'large', 'wallpaper', 'small'] as const).map(group => (
                                                            <optgroup key={group} label={group.toUpperCase()}>
                                                                {OFFICIAL_RESOLUTION_PRESETS.filter(p => p.group === group).map(p => (
                                                                    <option key={p.id} value={p.id}>
                                                                        {p.label} ({p.width} × {p.height})
                                                                    </option>
                                                                ))}
                                                            </optgroup>
                                                        ))}
                                                    </select>
                                                </label>

                                                <div className="flex items-end gap-3">
                                                    <label className="nb-field flex-1">
                                                        <span className="nb-field-label">가로 (64 단위)</span>
                                                        <input
                                                            type="text"
                                                            inputMode="numeric"
                                                            aria-label="가로 해상도"
                                                            value={widthDraft}
                                                            onChange={e => setWidthDraft(e.target.value.replace(/[^0-9]/g, ''))}
                                                            onBlur={() => {
                                                                const parsed = Number(widthDraft)
                                                                const next = clampOfficialResolutionPair(
                                                                    Number.isFinite(parsed) && parsed > 0 ? parsed : effective.size.width,
                                                                    effective.size.height,
                                                                    'width',
                                                                )
                                                                setWidthDraft(String(next.width))
                                                                setHeightDraft(String(next.height))
                                                                onPatchSize(next)
                                                            }}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') e.currentTarget.blur()
                                                            }}
                                                            className="nb-field-input font-mono"
                                                        />
                                                    </label>
                                                    <button
                                                        type="button"
                                                        aria-label="가로 세로 바꾸기"
                                                        className="nb-act h-10 px-2.5"
                                                        onClick={() => onPatchSize(clampOfficialResolutionPair(effective.size.height, effective.size.width, 'width'))}
                                                    >
                                                        <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
                                                    </button>
                                                    <label className="nb-field flex-1">
                                                        <span className="nb-field-label">세로 (64 단위)</span>
                                                        <input
                                                            type="text"
                                                            inputMode="numeric"
                                                            aria-label="세로 해상도"
                                                            value={heightDraft}
                                                            onChange={e => setHeightDraft(e.target.value.replace(/[^0-9]/g, ''))}
                                                            onBlur={() => {
                                                                const parsed = Number(heightDraft)
                                                                const next = clampOfficialResolutionPair(
                                                                    effective.size.width,
                                                                    Number.isFinite(parsed) && parsed > 0 ? parsed : effective.size.height,
                                                                    'height',
                                                                )
                                                                setWidthDraft(String(next.width))
                                                                setHeightDraft(String(next.height))
                                                                onPatchSize(next)
                                                            }}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') e.currentTarget.blur()
                                                            }}
                                                            className="nb-field-input font-mono"
                                                        />
                                                    </label>
                                                </div>
                                            </div>

                                            {/* 5-2. 장수 */}
                                            <div className="nb-part-head">
                                                <span>장수</span>
                                            </div>
                                            <div className="mt-4">
                                                <div className="nb-stepper">
                                                    <button
                                                        type="button"
                                                        aria-label="장수 줄이기"
                                                        className="nb-stepper-btn"
                                                        onClick={() => onSetCount(Math.max(1, state.count - 1))}
                                                    >
                                                        <Minus className="h-4 w-4" aria-hidden="true" />
                                                    </button>
                                                    <input
                                                        type="number"
                                                        aria-label="생성 장수"
                                                        min={1}
                                                        max={50}
                                                        value={state.count}
                                                        onWheel={e => e.currentTarget.blur()}
                                                        onChange={e => onSetCount(Math.max(1, Math.min(50, Math.round(Number(e.target.value) || 1))))}
                                                    />
                                                    <button
                                                        type="button"
                                                        aria-label="장수 늘리기"
                                                        className="nb-stepper-btn"
                                                        onClick={() => onSetCount(Math.min(50, state.count + 1))}
                                                    >
                                                        <Plus className="h-4 w-4" aria-hidden="true" />
                                                    </button>
                                                </div>
                                            </div>

                                            {/* 5-3. AI 세팅 */}
                                            <div className="nb-part-head">
                                                <span>AI 세팅</span>
                                                {normalizedSettings.isMedium && (
                                                    <span className="text-xs text-muted-foreground">
                                                        V5 Full Medium 고정: 14 Steps · Euler Ancestral
                                                    </span>
                                                )}
                                            </div>
                                            <div className="mt-4 space-y-4">
                                                <div className="nb-field-pair">
                                                    {caps.steps.editable && (
                                                        <label className="nb-field">
                                                            <span className="nb-field-label">Steps ({caps.steps.min}–{caps.steps.max})</span>
                                                            <input
                                                                type="number"
                                                                min={caps.steps.min}
                                                                max={caps.steps.max}
                                                                step={1}
                                                                value={normalizedSettings.steps}
                                                                onWheel={e => e.currentTarget.blur()}
                                                                onChange={e => onPatchSettings({ steps: Math.max(caps.steps.min, Math.min(caps.steps.max, Math.round(Number(e.target.value) || 1))) })}
                                                                className="nb-field-input font-mono"
                                                            />
                                                        </label>
                                                    )}

                                                    <label className="nb-field">
                                                        <span className="nb-field-label">Prompt Guidance ({caps.cfgScale.min}–{caps.cfgScale.max})</span>
                                                        <input
                                                            type="number"
                                                            min={caps.cfgScale.min}
                                                            max={caps.cfgScale.max}
                                                            step={0.1}
                                                            value={normalizedSettings.guidance}
                                                            onWheel={e => e.currentTarget.blur()}
                                                            onChange={e => onPatchSettings({ guidance: Number(Math.max(caps.cfgScale.min, Math.min(caps.cfgScale.max, Number(e.target.value) || 1)).toFixed(1)) })}
                                                            className="nb-field-input font-mono"
                                                        />
                                                    </label>
                                                </div>

                                                {caps.samplers.length > 1 && (
                                                    <label className="nb-field">
                                                        <span className="nb-field-label">Sampler</span>
                                                        <select
                                                            aria-label="Sampler"
                                                            className="nb-field-input"
                                                            value={normalizedSettings.sampler}
                                                            onChange={e => onPatchSettings({ sampler: e.target.value as NaiSamplerId })}
                                                        >
                                                            {caps.samplers.map(id => (
                                                                <option key={id} value={id}>{SAMPLER_LABELS[id]}</option>
                                                            ))}
                                                        </select>
                                                    </label>
                                                )}

                                                <div className="nb-field-pair">
                                                    {caps.noiseScheduleVisible && (
                                                        <label className="nb-field">
                                                            <span className="nb-field-label">Noise Schedule</span>
                                                            <select
                                                                aria-label="Noise Schedule"
                                                                className="nb-field-input"
                                                                value={normalizedSettings.noise}
                                                                onChange={e => onPatchSettings({ noise: e.target.value as NaiNoiseScheduleId })}
                                                            >
                                                                {caps.noiseSchedules.map(id => (
                                                                    <option key={id} value={id}>{NOISE_LABELS[id]}</option>
                                                                ))}
                                                            </select>
                                                        </label>
                                                    )}

                                                    {caps.cfgRescale.editable && (
                                                        <label className="nb-field">
                                                            <span className="nb-field-label">Guidance Rescale (0–1)</span>
                                                            <input
                                                                type="number"
                                                                min={0}
                                                                max={1}
                                                                step={0.02}
                                                                value={normalizedSettings.rescale}
                                                                onWheel={e => e.currentTarget.blur()}
                                                                onChange={e => onPatchSettings({ rescale: Number(Math.max(0, Math.min(1, Number(e.target.value) || 0)).toFixed(2)) })}
                                                                className="nb-field-input font-mono"
                                                            />
                                                        </label>
                                                    )}
                                                </div>

                                                {caps.variety && (
                                                    <label className="inline-flex items-center gap-2 text-sm text-foreground">
                                                        <input
                                                            type="checkbox"
                                                            checked={normalizedSettings.variety}
                                                            onChange={e => onPatchSettings({ variety: e.target.checked })}
                                                        />
                                                        <span>Variety+ (CFG Delay)</span>
                                                    </label>
                                                )}
                                            </div>

                                            {/* 5-4. 시드 */}
                                            <div className="nb-part-head">
                                                <span>시드</span>
                                            </div>
                                            <div className="mt-4 flex items-center gap-2">
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    spellCheck={false}
                                                    aria-label="시드"
                                                    placeholder="비워 두면 무작위 시드"
                                                    value={state.seed}
                                                    onChange={e => onSetSeed(e.target.value.replace(/[^0-9]/g, ''))}
                                                    className="nb-field-input flex-1 font-mono"
                                                />
                                                {state.seed && (
                                                    <button
                                                        type="button"
                                                        className="nb-act min-h-10 px-3 text-xs"
                                                        onClick={() => onSetSeed('')}
                                                    >
                                                        비우기
                                                    </button>
                                                )}
                                            </div>

                                            {/* 5-5. 저장 */}
                                            <OutputDestinationSection
                                                destination={destination}
                                                onChange={onChangeDestination}
                                                onPickFolder={onPickDestinationFolder}
                                            />
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )
                })}
            </div>

            <nav className="nb-editor-mobile-pager" aria-label="편집 페이지 이동">
                <button
                    type="button"
                    className="nb-act nb-editor-pager-btn"
                    disabled={activeStep <= 1}
                    onClick={() => selectStepPage(Math.max(1, activeStep - 1) as 1 | 2 | 3 | 4 | 5)}
                >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    <span>이전</span>
                </button>
                <span className="nb-editor-pager-status">
                    {activeStep} / 5 · {currentStepMeta.title}
                </span>
                <button
                    type="button"
                    className="nb-act nb-editor-pager-btn"
                    disabled={activeStep >= 5}
                    onClick={() => selectStepPage(Math.min(5, activeStep + 1) as 1 | 2 | 3 | 4 | 5)}
                >
                    <span>다음</span>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
            </nav>

            {/* Sticky Bottom Generate Bar + Live Streaming Preview (NO immediate cancel button — Decision 10) */}
            <footer className="nb-editor-foot">
                {livePreview && (
                    <div className="nb-live-strip" role="status" aria-live="polite">
                        <div className="nb-live-thumb">
                            {livePreview.preview && <img src={livePreview.preview} alt="실시간 미리보기" />}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-foreground">생성 중…</span>
                                <span className="font-mono text-muted-foreground">
                                    {livePreview.progress.total > 0
                                        ? `${livePreview.progress.current} / ${livePreview.progress.total}`
                                        : '요청 중…'}
                                </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                    className={`h-full bg-primary transition-all duration-150 ${livePreview.progress.total <= 0 ? 'animate-pulse' : ''}`}
                                    style={{
                                        width: livePreview.progress.total > 0
                                            ? `${Math.min(100, Math.round((livePreview.progress.current / livePreview.progress.total) * 100))}%`
                                            : '35%',
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                )}

                <div className="flex min-w-0 items-center gap-3">
                    <button
                        type="button"
                        data-generate-btn="true"
                        className="nb-primary h-11 shrink-0 px-5 text-sm font-semibold"
                        onClick={onGenerate}
                    >
                        <span>{isGenerating ? '생성 대기열 추가' : '생성'}</span>
                        <em className="not-italic font-mono text-xs opacity-90">
                            {cost.totalAnlas === 0 ? '0 Anlas' : `${cost.totalAnlas} Anlas`}
                        </em>
                        <ShortcutBadge actionId="global.generate" />
                    </button>

                    <div className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">
                        <p className="truncate">
                            {cost.effectiveWidth}×{cost.effectiveHeight} · {state.count}장 · {normalizedSettings.steps}스텝
                        </p>
                        <button
                            type="button"
                            className="block max-w-full truncate text-left hover:text-foreground"
                            title={destination.directory}
                            onClick={() => selectStepPage(5)}
                        >
                            저장: {destination.folderLabel}
                        </button>
                        {caps.opusUsageLimitBar && opusUsagePercent !== null && (
                            <p className="truncate font-mono text-[11px] text-primary">
                                V5 Opus 무료 한도 {opusUsagePercent}% 남음
                            </p>
                        )}
                    </div>
                </div>
            </footer>

            {posPopup && (
                <CharacterPositionPopup
                    charName={posPopup.charName}
                    rect={posPopup.rect}
                    value={scene.positions[posPopup.charId] ?? 'auto'}
                    onPick={(next) => {
                        onSetCharacterPosition(posPopup.charId, next)
                        closePosPopup()
                    }}
                    onClose={closePosPopup}
                />
            )}

            <TokenBreakdownDialog
                open={tokenModalTab !== null}
                initialTab={tokenModalTab ?? 'prompt'}
                breakdown={tokenBreakdown}
                onClose={() => setTokenModalTab(null)}
            />
        </div>
    )
}

function InlineHistoryRefPicker({
    thumbs,
    onPick,
    onClose,
}: {
    readonly thumbs: readonly SheetHistoryThumb[]
    readonly onPick: (imageId: string) => void
    readonly onClose: () => void
}) {
    return (
        <div className="rounded-md bg-card p-2.5 space-y-2 border border-input/70">
            <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground">최근 생성 기록에서 고르기</span>
                <button type="button" className="text-muted-foreground hover:text-foreground" onClick={onClose}>
                    닫기
                </button>
            </div>
            {thumbs.length === 0 ? (
                <p className="text-xs text-muted-foreground">이 씬의 생성 기록이 아직 없어요.</p>
            ) : (
                <div className="flex flex-wrap gap-1.5">
                    {thumbs.slice(0, 12).map(t => (
                        <button
                            key={t.id}
                            type="button"
                            className="h-14 w-11 overflow-hidden rounded border border-input/60 hover:border-primary"
                            onClick={() => onPick(t.id)}
                        >
                            {t.url && <img src={t.url} alt="" className="h-full w-full object-cover" />}
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}

function CharacterPositionPopup({
    charName,
    rect,
    value,
    onPick,
    onClose,
}: {
    readonly charName: string
    readonly rect: DOMRect
    readonly value: CharacterPositionValue
    readonly onPick: (value: CharacterPositionValue) => void
    readonly onClose: () => void
}) {
    const overlayId = useId()
    const cardRef = useRef<HTMLDivElement | null>(null)
    const [colIdx, setColIdx] = useState(() => {
        if (typeof value === 'string' && value !== 'auto') {
            return Math.max(0, GRID_COLS.indexOf(value[0] as typeof GRID_COLS[number]))
        }
        return 2
    })
    const [rowIdx, setRowIdx] = useState(() => {
        if (typeof value === 'string' && value !== 'auto') {
            return Math.max(0, Number(value[1]) - 1)
        }
        return 2
    })
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => {
        const releaseFocus = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: null,
            close: () => onCloseRef.current(),
        })
        const releaseBack = mobileBackStack.push({
            id: `char-pos-popup-${overlayId}`,
            kind: 'menu',
            onClose: () => onCloseRef.current(),
        })
        return () => {
            releaseBack()
            releaseFocus()
        }
    }, [overlayId])

    const cardStyle = useAnchoredCard(cardRef, rect)
    const placed = cardStyle.visibility !== 'hidden'
    useEffect(() => {
        if (placed) cardRef.current?.focus()
    }, [placed])

    if (typeof document === 'undefined') return null

    return createPortal(
        <div
            className="fixed inset-0 z-50"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose()
            }}
        >
            <div
                ref={cardRef}
                role="dialog"
                aria-modal="true"
                aria-label={`${charName} 위치 고르기`}
                tabIndex={0}
                className="nb-pos-card outline-none"
                style={cardStyle}
                onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Escape') {
                        event.preventDefault()
                        onClose()
                    } else if (event.key === 'ArrowRight') {
                        event.preventDefault()
                        setColIdx(prev => Math.min(4, prev + 1))
                    } else if (event.key === 'ArrowLeft') {
                        event.preventDefault()
                        setColIdx(prev => Math.max(0, prev - 1))
                    } else if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        setRowIdx(prev => Math.min(4, prev + 1))
                    } else if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        setRowIdx(prev => Math.max(0, prev - 1))
                    } else if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        onPick(`${GRID_COLS[colIdx]}${GRID_ROWS[rowIdx]}` as WorkbenchGridCell)
                    } else if (event.key === '0' || event.key === 'Backspace') {
                        event.preventDefault()
                        onPick('auto')
                    }
                }}
            >
                <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="flex min-w-0 items-baseline gap-1">
                        <b className="min-w-0 truncate text-foreground" title={charName}>{charName}</b>
                        <span className="shrink-0">위치</span>
                    </span>
                    <button
                        type="button"
                        data-current={value === 'auto' ? 'true' : undefined}
                        className="nb-act min-h-6 shrink-0 px-2 text-xs"
                        onClick={() => onPick('auto')}
                    >
                        자동
                    </button>
                </div>

                <div className="nb-pos-grid">
                    <span />
                    {GRID_COLS.map(col => <span key={col}>{col}</span>)}
                    {GRID_ROWS.map((row, rIdx) => (
                        <div key={row} className="contents">
                            <span>{row}</span>
                            {GRID_COLS.map((col, cIdx) => {
                                const cell = `${col}${row}` as WorkbenchGridCell
                                const isCurrent = value === cell
                                const isCursor = rIdx === rowIdx && cIdx === colIdx
                                return (
                                    <button
                                        key={cell}
                                        type="button"
                                        aria-label={cell}
                                        data-current={isCurrent ? 'true' : undefined}
                                        data-cursor={isCursor ? 'true' : undefined}
                                        className="nb-pos-cell"
                                        onClick={() => onPick(cell)}
                                    />
                                )
                            })}
                        </div>
                    ))}
                </div>

                <p className="text-[11px] text-muted-foreground">방향키 이동 · Enter 적용 · 0 자동 · Esc 닫기</p>
            </div>
        </div>,
        document.body,
    )
}
