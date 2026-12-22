import { useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Play } from 'lucide-react'
import { NAI_MODEL_CAPABILITY_TABLE } from '@/domain/generation/model-capability-table'
import { EMOTION_LABELS_KO } from '@/domain/smart-tools/catalog'
import {
    clampExpandValue,
    computeSquareExpansionPreset,
    hasCanvasExpansion,
    MAX_EXPAND_SIDE,
} from '@/domain/smart-tools/inpaint-geometry'
import {
    OFFICIAL_EMOTION_STRENGTHS,
    OFFICIAL_EMOTIONS,
    type PixelSnapPalettizeMode,
    type SmartToolCostQuote,
    type SmartToolDefinition,
    type SmartToolId,
    type SmartToolOptionsById,
    type SmartToolStyleTag,
} from '@/domain/smart-tools/types'
import { calculateEnhanceMaxScale, canUseEnhanceMaxForPixels } from '@/services/smart-tools'
import { ErrorGuidanceCard } from '@/components/diagnostics/ErrorGuidanceCard'
import { ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import type { DiagnosticEvent } from '@/domain/diagnostics/types'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { toast } from '@/lib/toast'

export interface ToolOptionsBlockProps {
    readonly tool: SmartToolDefinition
    readonly options: SmartToolOptionsById
    readonly quote: SmartToolCostQuote
    readonly imageWidth: number | null
    readonly imageHeight: number | null
    readonly busyLabel: string | null
    readonly styleTags: readonly SmartToolStyleTag[] | null
    readonly lastDiagnostic?: DiagnosticEvent | null
    readonly remoteConsentAccepted: boolean
    readonly onRemoteConsentChange: (accepted: boolean) => void
    readonly onPatchOptions: <K extends SmartToolId>(
        toolId: K,
        patch: Partial<SmartToolOptionsById[K]>,
    ) => void
    readonly onRun: () => void
    readonly onClearDiagnostic?: () => void
}

function StepperRow({
    label,
    value,
    min,
    max,
    step,
    unit = '',
    disabled = false,
    onChange,
}: {
    readonly label: string
    readonly value: number
    readonly min: number
    readonly max: number
    readonly step: number
    readonly unit?: string
    readonly disabled?: boolean
    readonly onChange: (next: number) => void
}) {
    const decimals = step < 1 ? 2 : 0
    const clamp = (raw: number) => {
        const clamped = Math.max(min, Math.min(max, raw))
        return decimals > 0 ? Number(clamped.toFixed(decimals)) : Math.round(clamped)
    }

    return (
        <div className="nb-tool-field">
            <div className="nb-tool-field-label">
                <span>{label}</span>
                <span className="nb-tool-field-val">
                    {decimals > 0 ? value.toFixed(decimals) : value}{unit}
                </span>
            </div>
            <div className="nb-tool-stepper">
                <button
                    type="button"
                    disabled={disabled || value <= min}
                    aria-label={`${label} 줄이기`}
                    onClick={() => onChange(clamp(value - step))}
                >
                    −
                </button>
                <input
                    type="number"
                    className="nb-tool-input"
                    aria-label={label}
                    disabled={disabled}
                    min={min}
                    max={max}
                    step={step}
                    value={value}
                    onChange={(e) => {
                        const parsed = Number(e.target.value)
                        if (Number.isFinite(parsed)) onChange(clamp(parsed))
                    }}
                />
                <button
                    type="button"
                    disabled={disabled || value >= max}
                    aria-label={`${label} 늘리기`}
                    onClick={() => onChange(clamp(value + step))}
                >
                    ＋
                </button>
            </div>
        </div>
    )
}

export function ToolOptionsBlock({
    tool,
    options,
    quote,
    imageWidth,
    imageHeight,
    busyLabel,
    styleTags,
    lastDiagnostic = null,
    remoteConsentAccepted,
    onRemoteConsentChange,
    onPatchOptions,
    onRun,
    onClearDiagnostic,
}: ToolOptionsBlockProps) {
    const { t } = useTranslation()
    const blockRef = useRef<HTMLElement | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)

    const focusOptions = useCallback(() => {
        const firstControl = scrollRef.current?.querySelector<HTMLElement>(
            'textarea:not([disabled]), input:not([disabled]), select:not([disabled]), button:not([disabled])',
        )
        ;(firstControl ?? blockRef.current)?.focus()
    }, [])

    useFocusZone({
        id: 'tool-options',
        title: '옵션',
        slot: 'side',
        page: 'tools',
        ref: blockRef,
        onFocus: focusOptions,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('tool-stage', false)
            return true
        },
    })

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if (event.key === 'Enter') {
            const target = event.target as Element | null
            const inInteractive = Boolean(target?.closest('textarea, button, select, input'))
            if (inInteractive && !(event.ctrlKey || event.metaKey)) return
            event.preventDefault()
            onRun()
        }
    }

    const isBusy = Boolean(busyLabel)
    const runDisabled = isBusy || !quote.eligible

    const inpaintOpt = options.inpaint
    const expandActive = hasCanvasExpansion(inpaintOpt.expand)
    const enhanceOpt = options.enhance
    const enhanceModelSupported = NAI_MODEL_CAPABILITY_TABLE.some(
        m => m.id === enhanceOpt.model && m.capabilities.enhanceMax,
    )
    const enhanceSizeOk = imageWidth !== null && imageHeight !== null
        && canUseEnhanceMaxForPixels(imageWidth, imageHeight)
    const enhanceScale = imageWidth !== null && imageHeight !== null
        ? calculateEnhanceMaxScale(imageWidth, imageHeight)
        : null

    return (
        <aside
            ref={blockRef}
            tabIndex={-1}
            data-block="tool-options"
            className="nb-tool-options"
            aria-label="도구 옵션"
            onKeyDown={handleKeyDown}
        >
            <header className="nb-tool-options-head">
                <ZoneHead title="옵션" zoneId="tool-options" slot="side" />
            </header>

            <div ref={scrollRef} className="nb-tool-options-scroll">
                <div className="nb-tool-side-title">
                    <b>{tool.name}</b>
                    <small>{tool.groupLabel}</small>
                </div>
                <p className="nb-tool-note">{tool.note}</p>

                {lastDiagnostic && !isBusy && (
                    <ErrorGuidanceCard
                        event={lastDiagnostic}
                        variant="compact"
                        live
                        onRetry={
                            lastDiagnostic.operation.startsWith('nai.smart-tools.')
                            || lastDiagnostic.operation === 'smart-tools.style'
                                ? onRun
                                : undefined
                        }
                        onDismiss={onClearDiagnostic}
                        testId="tool-error-guidance-card"
                    />
                )}

                {/* ---- Inpainting ---- */}
                {tool.id === 'inpaint' && (
                    <>
                        <div className="nb-tool-sect">
                            <label className="nb-tool-field">
                                <span className="nb-tool-field-label">모델</span>
                                <select
                                    className="nb-tool-select"
                                    value={inpaintOpt.model}
                                    onChange={e => onPatchOptions('inpaint', { model: e.target.value })}
                                >
                                    {NAI_MODEL_CAPABILITY_TABLE.filter(m => m.capabilities.inpainting).map(m => (
                                        <option key={m.id} value={m.id}>{m.name}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="nb-tool-field">
                                <span className="nb-tool-field-label">채울 내용 (프롬프트)</span>
                                <textarea
                                    className="nb-tool-textarea"
                                    rows={2}
                                    placeholder="칠한 자리나 확장된 테두리에 그릴 내용"
                                    value={inpaintOpt.prompt}
                                    onChange={e => onPatchOptions('inpaint', { prompt: e.target.value })}
                                />
                            </label>
                            <label className="nb-tool-field">
                                <span className="nb-tool-field-label">피할 내용 (UC)</span>
                                <textarea
                                    className="nb-tool-textarea"
                                    rows={2}
                                    placeholder="선택 사항"
                                    value={inpaintOpt.negativePrompt}
                                    onChange={e => onPatchOptions('inpaint', { negativePrompt: e.target.value })}
                                />
                            </label>
                            <StepperRow
                                label="Inpainting Strength"
                                value={inpaintOpt.strength}
                                min={0.01}
                                max={0.99}
                                step={0.05}
                                onChange={strength => onPatchOptions('inpaint', { strength })}
                            />
                            <StepperRow
                                label="Noise"
                                value={inpaintOpt.noise}
                                min={0}
                                max={0.99}
                                step={0.05}
                                onChange={noise => onPatchOptions('inpaint', { noise })}
                            />
                            <StepperRow
                                label="Steps"
                                value={inpaintOpt.steps}
                                min={1}
                                max={50}
                                step={1}
                                onChange={steps => onPatchOptions('inpaint', { steps })}
                            />
                            <StepperRow
                                label="붓 크기"
                                value={inpaintOpt.brush}
                                min={8}
                                max={200}
                                step={8}
                                unit="px"
                                onChange={brush => onPatchOptions('inpaint', { brush })}
                            />
                        </div>

                        <div className="nb-tool-sect">
                            <h4 className="nb-tool-sect-title">선택 영역 확대 (Focused Inpainting)</h4>
                            <SwitchControl<'off' | 'on'>
                                ariaLabel="선택 영역 확대"
                                value={inpaintOpt.focusedInpaint && !expandActive ? 'on' : 'off'}
                                onChange={val => onPatchOptions('inpaint', {
                                    focusedInpaint: val === 'on',
                                    ...(val === 'on' ? { expand: { top: 0, bottom: 0, left: 0, right: 0 } } : {}),
                                })}
                                options={[
                                    { value: 'off', label: '끄기' },
                                    { value: 'on', label: '켜기' },
                                ]}
                            />
                            <p className="nb-tool-note">
                                {expandActive
                                    ? '캔버스 확장이 켜져 있을 때는 전체 캔버스로 인페인트해요.'
                                    : '칠한 영역만 1MP 해상도로 확대해 인페인트한 뒤 원본에 부드럽게 합성해요.'}
                            </p>
                        </div>

                        <div className="nb-tool-sect">
                            <h4 className="nb-tool-sect-title">캔버스 확장 (아웃페인트)</h4>
                            <div className="nb-tool-preset-row">
                                <button
                                    type="button"
                                    className="nb-act min-h-7 px-2 text-xs"
                                    onClick={() => onPatchOptions('inpaint', {
                                        expand: { top: 0, bottom: 0, left: 0, right: 0 },
                                    })}
                                >
                                    초기화
                                </button>
                                <button
                                    type="button"
                                    className="nb-act min-h-7 px-2 text-xs"
                                    onClick={() => onPatchOptions('inpaint', {
                                        focusedInpaint: false,
                                        expand: { top: 0, bottom: 0, left: 128, right: 128 },
                                    })}
                                >
                                    좌우 +128
                                </button>
                                <button
                                    type="button"
                                    className="nb-act min-h-7 px-2 text-xs"
                                    onClick={() => onPatchOptions('inpaint', {
                                        focusedInpaint: false,
                                        expand: { top: 128, bottom: 128, left: 0, right: 0 },
                                    })}
                                >
                                    상하 +128
                                </button>
                                {imageWidth !== null && imageHeight !== null && (
                                    <button
                                        type="button"
                                        className="nb-act min-h-7 px-2 text-xs"
                                        onClick={() => onPatchOptions('inpaint', {
                                            focusedInpaint: false,
                                            expand: computeSquareExpansionPreset(imageWidth, imageHeight),
                                        })}
                                    >
                                        정사각 맞춤
                                    </button>
                                )}
                            </div>
                            <div className="nb-tool-expand-grid">
                                {([
                                    ['top', '위'],
                                    ['bottom', '아래'],
                                    ['left', '왼쪽'],
                                    ['right', '오른쪽'],
                                ] as const).map(([side, label]) => (
                                    <StepperRow
                                        key={side}
                                        label={label}
                                        value={inpaintOpt.expand[side]}
                                        min={0}
                                        max={MAX_EXPAND_SIDE}
                                        step={64}
                                        unit="px"
                                        onChange={next => onPatchOptions('inpaint', {
                                            focusedInpaint: false,
                                            expand: {
                                                ...inpaintOpt.expand,
                                                [side]: clampExpandValue(next),
                                            },
                                        })}
                                    />
                                ))}
                            </div>
                            {quote.sendWidth > 0 && (
                                <p className="nb-tool-note tabular-nums">
                                    송신 해상도: {quote.sendWidth}×{quote.sendHeight}
                                </p>
                            )}
                        </div>
                    </>
                )}

                {/* ---- Image to Image ---- */}
                {tool.id === 'i2i' && (
                    <div className="nb-tool-sect">
                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">모델</span>
                            <select
                                className="nb-tool-select"
                                value={options.i2i.model}
                                onChange={e => onPatchOptions('i2i', { model: e.target.value })}
                            >
                                {NAI_MODEL_CAPABILITY_TABLE.filter(m => m.capabilities.imageToImage).map(m => (
                                    <option key={m.id} value={m.id}>{m.name}</option>
                                ))}
                            </select>
                        </label>
                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">프롬프트</span>
                            <textarea
                                className="nb-tool-textarea"
                                rows={3}
                                placeholder="바꿔 그릴 내용"
                                value={options.i2i.prompt}
                                onChange={e => onPatchOptions('i2i', { prompt: e.target.value })}
                            />
                        </label>
                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">피할 내용 (UC)</span>
                            <textarea
                                className="nb-tool-textarea"
                                rows={2}
                                placeholder="선택 사항"
                                value={options.i2i.negativePrompt}
                                onChange={e => onPatchOptions('i2i', { negativePrompt: e.target.value })}
                            />
                        </label>
                        <StepperRow
                            label="Strength"
                            value={options.i2i.strength}
                            min={0.01}
                            max={0.99}
                            step={0.05}
                            onChange={strength => onPatchOptions('i2i', { strength })}
                        />
                        <StepperRow
                            label="Noise"
                            value={options.i2i.noise}
                            min={0}
                            max={0.99}
                            step={0.05}
                            onChange={noise => onPatchOptions('i2i', { noise })}
                        />
                        <StepperRow
                            label="Steps"
                            value={options.i2i.steps}
                            min={1}
                            max={50}
                            step={1}
                            onChange={steps => onPatchOptions('i2i', { steps })}
                        />
                        {quote.sendWidth > 0 && (
                            <p className="nb-tool-note tabular-nums">
                                송신 해상도: {quote.sendWidth}×{quote.sendHeight}
                            </p>
                        )}
                    </div>
                )}

                {/* ---- Mosaic ---- */}
                {tool.id === 'mosaic' && (
                    <div className="nb-tool-sect">
                        <StepperRow
                            label="붓 크기"
                            value={options.mosaic.brush}
                            min={8}
                            max={200}
                            step={8}
                            unit="px"
                            onChange={brush => onPatchOptions('mosaic', { brush })}
                        />
                        <StepperRow
                            label="픽셀 크기"
                            value={options.mosaic.pixelSize}
                            min={4}
                            max={64}
                            step={4}
                            unit="px"
                            onChange={pixelSize => onPatchOptions('mosaic', { pixelSize })}
                        />
                    </div>
                )}

                {/* ---- Upscale (4x pixel area = 2x linear) ---- */}
                {tool.id === 'upscale' && (
                    <div className="nb-tool-sect">
                        <p className="nb-tool-note">
                            {imageWidth !== null && imageHeight !== null
                                ? `예상 출력 해상도: ${imageWidth * 2}×${imageHeight * 2} (가로·세로 2배 · 면적 4배)`
                                : '이미지를 열면 예상 출력 해상도를 보여 드려요.'}
                        </p>
                    </div>
                )}

                {/* ---- Enhance MAX ---- */}
                {tool.id === 'enhance' && (
                    <div className="nb-tool-sect">
                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">모델</span>
                            <select
                                className="nb-tool-select"
                                value={enhanceOpt.model}
                                onChange={e => onPatchOptions('enhance', { model: e.target.value })}
                            >
                                {NAI_MODEL_CAPABILITY_TABLE.map(m => (
                                    <option key={m.id} value={m.id}>
                                        {m.name}{m.capabilities.enhanceMax ? '' : ' (미지원)'}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <p className="nb-tool-note">
                            {!enhanceModelSupported
                                ? t('smartTools.enhanceMaxUnsupported', '선택한 이미지 모델은 Enhance MAX를 지원하지 않아요.')
                                : imageWidth !== null && !enhanceSizeOk
                                    ? t('smartTools.enhanceMaxTooLarge', 'Enhance MAX는 3MP 목표 해상도의 80% 미만 이미지에서만 사용할 수 있습니다.')
                                    : enhanceScale !== null
                                        ? t('smartTools.enhanceMaxScale', '예상 배율 약 {{scale}}배 (3MP 목표)', { scale: enhanceScale.toFixed(2) })
                                        : t('smartTools.enhanceMaxNeedImage', '이미지를 먼저 열어 주세요.')}
                        </p>
                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">프롬프트</span>
                            <textarea
                                className="nb-tool-textarea"
                                rows={2}
                                placeholder="다듬을 때 강조할 태그 (선택)"
                                value={enhanceOpt.prompt}
                                onChange={e => onPatchOptions('enhance', { prompt: e.target.value })}
                            />
                        </label>
                        <StepperRow
                            label="Strength"
                            value={enhanceOpt.strength}
                            min={0.01}
                            max={0.99}
                            step={0.05}
                            onChange={strength => onPatchOptions('enhance', { strength })}
                        />
                        <StepperRow
                            label="Noise"
                            value={enhanceOpt.noise}
                            min={0}
                            max={0.99}
                            step={0.05}
                            onChange={noise => onPatchOptions('enhance', { noise })}
                        />
                        <StepperRow
                            label="Steps"
                            value={enhanceOpt.steps}
                            min={1}
                            max={50}
                            step={1}
                            onChange={steps => onPatchOptions('enhance', { steps })}
                        />
                    </div>
                )}

                {/* ---- Colorize ---- */}
                {tool.id === 'colorize' && (
                    <div className="nb-tool-sect">
                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">색상 힌트 (Prompt)</span>
                            <textarea
                                className="nb-tool-textarea"
                                rows={2}
                                placeholder="예: silver hair, blue eyes, white dress"
                                value={options.colorize.prompt}
                                onChange={e => onPatchOptions('colorize', { prompt: e.target.value })}
                            />
                        </label>
                        <StepperRow
                            label="Defry (원본 유지도)"
                            value={options.colorize.defry}
                            min={0}
                            max={5}
                            step={1}
                            onChange={defry => onPatchOptions('colorize', { defry })}
                        />
                    </div>
                )}

                {/* ---- Emotion (Official 24 + 6-step strength stepper) ---- */}
                {tool.id === 'emotion' && (
                    <div className="nb-tool-sect">
                        <div className="nb-tool-field">
                            <span className="nb-tool-field-label">
                                <span>표정 (24종)</span>
                                <span className="nb-tool-field-val">
                                    {options.emotion.emotion} · {EMOTION_LABELS_KO[options.emotion.emotion]}
                                </span>
                            </span>
                            <div className="nb-tool-emotion-grid" role="radiogroup" aria-label="표정 선택">
                                {OFFICIAL_EMOTIONS.map(em => {
                                    const active = options.emotion.emotion === em
                                    return (
                                        <button
                                            key={em}
                                            type="button"
                                            role="radio"
                                            aria-checked={active}
                                            data-current={active ? 'true' : undefined}
                                            className="nb-tool-emotion-chip"
                                            title={EMOTION_LABELS_KO[em]}
                                            onClick={() => onPatchOptions('emotion', { emotion: em })}
                                        >
                                            {EMOTION_LABELS_KO[em]}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>

                        <div className="nb-tool-field">
                            <div className="nb-tool-field-label">
                                <span>강도 (6단계)</span>
                                <span className="nb-tool-field-val">
                                    {OFFICIAL_EMOTION_STRENGTHS[options.emotion.defry]?.label ?? 'Normal'}
                                </span>
                            </div>
                            <div className="nb-tool-stepper">
                                <button
                                    type="button"
                                    disabled={options.emotion.defry <= 0}
                                    aria-label="표정 강도 더 강하게"
                                    onClick={() => onPatchOptions('emotion', { defry: Math.max(0, options.emotion.defry - 1) })}
                                >
                                    −
                                </button>
                                <span className="flex-1 text-center text-xs font-medium text-foreground">
                                    {OFFICIAL_EMOTION_STRENGTHS[options.emotion.defry]?.ko ?? '보통'}
                                </span>
                                <button
                                    type="button"
                                    disabled={options.emotion.defry >= 5}
                                    aria-label="표정 강도 더 약하게"
                                    onClick={() => onPatchOptions('emotion', { defry: Math.min(5, options.emotion.defry + 1) })}
                                >
                                    ＋
                                </button>
                            </div>
                        </div>

                        <label className="nb-tool-field">
                            <span className="nb-tool-field-label">추가 프롬프트 (선택)</span>
                            <textarea
                                className="nb-tool-textarea"
                                rows={2}
                                placeholder="예: closed eyes, open mouth"
                                value={options.emotion.prompt}
                                onChange={e => onPatchOptions('emotion', { prompt: e.target.value })}
                            />
                        </label>
                    </div>
                )}

                {/* ---- Pixel Snap (Local, 0 Anlas) ---- */}
                {tool.id === 'pixel-snap' && (
                    <div className="nb-tool-sect">
                        <div className="nb-tool-field">
                            <span className="nb-tool-field-label">Palettize (색상 정리)</span>
                            <SwitchControl<PixelSnapPalettizeMode>
                                ariaLabel="Pixel Snap Palettize"
                                value={options['pixel-snap'].palettize}
                                onChange={palettize => onPatchOptions('pixel-snap', { palettize })}
                                options={[
                                    { value: 'off', label: 'Off' },
                                    { value: 'auto', label: 'Auto' },
                                    { value: 'custom', label: 'Custom' },
                                ]}
                            />
                        </div>

                        {options['pixel-snap'].palettize === 'custom' && (
                            <StepperRow
                                label="Colors"
                                value={options['pixel-snap'].colors}
                                min={16}
                                max={256}
                                step={16}
                                onChange={colors => onPatchOptions('pixel-snap', { colors })}
                            />
                        )}

                        <div className="nb-tool-field">
                            <span className="nb-tool-field-label">Avoid Over-Refining</span>
                            <SwitchControl<'off' | 'on'>
                                ariaLabel="Avoid Over-Refining"
                                value={options['pixel-snap'].avoidOverRefining ? 'on' : 'off'}
                                onChange={v => onPatchOptions('pixel-snap', { avoidOverRefining: v === 'on' })}
                                options={[
                                    { value: 'off', label: '끄기' },
                                    { value: 'on', label: '켜기' },
                                ]}
                            />
                        </div>

                        <div className="nb-tool-field">
                            <span className="nb-tool-field-label">Upscale (입력 크기 복원)</span>
                            <SwitchControl<'off' | 'on'>
                                ariaLabel="Pixel Snap Upscale"
                                value={options['pixel-snap'].upscale ? 'on' : 'off'}
                                onChange={v => onPatchOptions('pixel-snap', { upscale: v === 'on' })}
                                options={[
                                    { value: 'off', label: '끄기' },
                                    { value: 'on', label: '켜기' },
                                ]}
                            />
                        </div>
                    </div>
                )}

                {/* ---- Style Analysis (External Hugging Face Kaloscope) ---- */}
                {tool.id === 'style' && (
                    <>
                        <div className="nb-tool-sect">
                            <span className="nb-tool-field-label">외부 전송 동의</span>
                            <SwitchControl<'off' | 'on'>
                                ariaLabel="외부 전송 동의"
                                value={remoteConsentAccepted ? 'on' : 'off'}
                                onChange={val => onRemoteConsentChange(val === 'on')}
                                options={[
                                    { value: 'off', label: '안 함' },
                                    { value: 'on', label: '동의' },
                                ]}
                            />
                            <p className="nb-tool-note">
                                Hugging Face Kaloscope Space로 픽셀만 보내 작가·스타일 태그를 읽어요. NovelAI 토큰과 PNG 메타데이터(프롬프트·시드)는 제거하고 보내지 않아요.
                            </p>
                        </div>

                        {styleTags && styleTags.length > 0 && (
                            <div className="nb-tool-sect">
                                <div className="flex items-center justify-between gap-2">
                                    <h4 className="nb-tool-sect-title">읽은 태그 ({styleTags.length}개)</h4>
                                    <button
                                        type="button"
                                        className="nb-act min-h-7 px-2 text-xs"
                                        onClick={() => {
                                            const text = styleTags.map(tag => tag.label).join(', ')
                                            void navigator.clipboard?.writeText(text)
                                            toast({ title: '스타일 태그를 복사했어요' })
                                        }}
                                    >
                                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>태그 복사</span>
                                    </button>
                                </div>
                                <dl className="nb-tool-tag-list">
                                    {styleTags.map((tag, idx) => (
                                        <div key={tag.label} className="contents">
                                            <dt>{tag.score === null ? `#${idx + 1}` : `${Math.round(tag.score * 100)}%`}</dt>
                                            <dd title={tag.label}>{tag.label}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>
                        )}
                    </>
                )}
            </div>

            <footer className="nb-tool-options-foot">
                {quote.blockedReason && !isBusy && (
                    <p className="nb-tool-note text-destructive-text">{quote.blockedReason}</p>
                )}
                {!quote.blockedReason && !isBusy && quote.isUpperBound && quote.estimatedAnlas > 0 && (
                    <p className="nb-tool-note">예상 상한이며 실제 차감은 더 적을 수 있어요.</p>
                )}
                <button
                    type="button"
                    className="nb-tool-run-btn"
                    aria-disabled={runDisabled ? 'true' : undefined}
                    onClick={onRun}
                >
                    <Play className="h-4 w-4" aria-hidden="true" />
                    <span>{isBusy ? '실행 중…' : '실행'}</span>
                    {!isBusy && <span className="nb-tool-run-cost">{quote.badgeText}</span>}
                    <kbd className="nb-kbd">Enter</kbd>
                </button>
            </footer>
        </aside>
    )
}
