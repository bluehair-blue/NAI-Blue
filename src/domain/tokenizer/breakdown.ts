/**
 * Pure domain scene token breakdown aligned with `assembleScenePrompts`.
 *
 * Dependencies: domain/* only (zero React/Zustand/Tauri/npm imports).
 * Reconciles per-part token counts with the exact assembled final wire string
 * count so the gauge total always matches NovelAI's real encoder 1:1.
 */

import {
    getNaiModelCapabilityEntry,
    isNovelAiV5ModelId,
} from '@/domain/generation/model-capability-table'
import { resolveQualityTagsText, resolveUcPresetText } from '@/domain/generation/nai-preset-text'
import {
    assembleCharacterPrompts,
    assembleScenePrompts,
    getVisibleFlowItems,
    resolveEffectiveSceneParts,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import type {
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    classifyGaugeStatus,
    resolveModelTokenSpec,
    type ChannelTokenBreakdown,
    type CharacterTokenBreakdown,
    type PureTokenizerEngine,
    type SceneTokenBreakdown,
    type TokenBreakdownPart,
} from './types'

interface RawPartInput {
    readonly id: string
    readonly label: string
    readonly kind: TokenBreakdownPart['kind']
    readonly text: string
}

function buildChannelBreakdown(
    channel: 'prompt' | 'uc' | 'character',
    label: string,
    model: string,
    finalWireText: string,
    rawParts: readonly RawPartInput[],
    engine: PureTokenizerEngine | null,
): ChannelTokenBreakdown {
    const spec = resolveModelTokenSpec(model)
    if (!engine || !spec.supported || engine.family !== spec.tokenizer) {
        return {
            channel,
            label,
            model: spec.model,
            tokenizer: spec.tokenizer,
            totalTokens: 0,
            maxTokens: spec.maxTokens,
            ratio: 0,
            status: 'unknown',
            classification: 'unavailable',
            finalWireText,
            parts: [],
            hasRandomizer: false,
            hasComment: false,
        }
    }

    const totalEncoded = engine.encode(finalWireText)
    const totalTokens = totalEncoded.count
    // For T5, each standalone encode appends 1 EOS token; strip per-part EOS when computing individual contribution.
    const perPartEosAdjustment = engine.family === 't5' ? 1 : 0

    const nonEmptyParts = rawParts.filter(part => part.text.trim().length > 0)
    const encodedParts: Array<{ readonly raw: RawPartInput; readonly tokens: number; readonly pieces: readonly string[] }> = []
    let sumParts = 0

    for (const raw of nonEmptyParts) {
        const res = engine.encode(raw.text)
        const pieceList = engine.family === 't5' && res.pieces[res.pieces.length - 1] === '</s>'
            ? res.pieces.slice(0, -1)
            : res.pieces
        const partCount = Math.max(0, res.count - perPartEosAdjustment)
        sumParts += partCount
        encodedParts.push({ raw, tokens: partCount, pieces: pieceList })
    }

    const parts: TokenBreakdownPart[] = encodedParts.map(({ raw, tokens, pieces }) => ({
        id: raw.id,
        label: raw.label,
        kind: raw.kind,
        text: raw.text,
        tokens,
        share: totalTokens > 0 ? tokens / totalTokens : 0,
        pieces,
    }))

    // Reconcile boundary commas, spaces, BPE cross-boundary merges, or T5 </s> EOS so sum(parts) === totalTokens.
    const delta = totalTokens - sumParts
    if (delta !== 0) {
        parts.push({
            id: `${channel}-overhead`,
            label: engine.family === 't5' ? '구분자 · 종료 토큰 (</s>)' : '구분자 · 경계 병합',
            kind: 'overhead',
            text: '',
            tokens: delta,
            share: totalTokens > 0 ? Math.max(0, delta) / totalTokens : 0,
            pieces: engine.family === 't5' ? ['</s>'] : [],
        })
    }

    const maxTokens = spec.maxTokens
    const ratio = maxTokens && maxTokens > 0 ? totalTokens / maxTokens : 0

    return {
        channel,
        label,
        model: spec.model,
        tokenizer: spec.tokenizer,
        totalTokens,
        maxTokens,
        ratio,
        status: classifyGaugeStatus(totalTokens, maxTokens),
        classification: totalEncoded.classification,
        finalWireText,
        parts,
        hasRandomizer: totalEncoded.hasRandomizer,
        hasComment: totalEncoded.hasComment,
    }
}

function collectFlowParts(
    owner: Pick<SceneWorkbenchRecord, 'flow' | 'ucFlow' | 'prompt' | 'uc' | 'ucUnpacked'>,
    channel: 'prompt' | 'uc',
    ctx: FlowContext,
    ownLabel: string,
): RawPartInput[] {
    const items = getVisibleFlowItems(owner, channel, ctx)
    const parts: RawPartInput[] = []
    let ownBuffer: string[] = []
    let ownChunkIndex = 0

    const flushOwn = () => {
        const joined = ownBuffer.join(', ').trim()
        if (joined) {
            ownChunkIndex += 1
            parts.push({
                id: `${channel}-own-${ownChunkIndex}`,
                label: ownChunkIndex === 1 ? ownLabel : `${ownLabel} (${ownChunkIndex})`,
                kind: 'scene',
                text: joined,
            })
        }
        ownBuffer = []
    }

    for (const item of items) {
        if (item.kind === 'tag') {
            ownBuffer.push(item.text)
        } else if (item.kind === 'break') {
            if (ownBuffer.length > 0) ownBuffer[ownBuffer.length - 1] += '\n'
        } else {
            flushOwn()
            if (item.kind === 'base') {
                parts.push({ id: 'global-base', label: '글로벌 베이스', kind: 'base', text: item.text })
            } else if (item.kind === 'globalUc') {
                parts.push({ id: 'global-uc', label: '글로벌 UC', kind: 'global-uc', text: item.text })
            } else if (item.kind === 'preset') {
                const text = channel === 'uc' ? item.uc.trim() : item.prompt.trim()
                if (text) {
                    parts.push({
                        id: `${channel}-preset-${item.presetId}`,
                        label: `프리셋 · ${item.name}`,
                        kind: 'preset',
                        text,
                    })
                }
            }
        }
    }
    flushOwn()
    return parts
}

export interface ComputeSceneTokenBreakdownInput {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly engine: PureTokenizerEngine | null
}

/**
 * Computes full token breakdown for a scene's Prompt, UC, and connected Characters.
 */
export function computeSceneTokenBreakdown(input: ComputeSceneTokenBreakdownInput): SceneTokenBreakdown {
    const { state, scene, presets, characters, engine } = input
    const effective = resolveEffectiveSceneParts(state, scene)
    const model = effective.settings.model
    const spec = resolveModelTokenSpec(model)

    const presetById: Record<string, PromptPresetRecord | undefined> = {}
    for (const p of presets) presetById[p.id] = p
    const ctx: FlowContext = {
        base: state.base,
        uc: state.uc,
        presetById,
    }

    const assembled = assembleScenePrompts({
        state,
        scene,
        presetById,
        includeModelPresets: true,
    })

    // 1. Prompt breakdown parts matching `assembleScenePrompts`
    const cap = getNaiModelCapabilityEntry(model)?.capabilities
    const promptParts: RawPartInput[] = []
    if (effective.settings.mode === 'furry' && cap?.animeFurryMode) {
        promptParts.push({ id: 'mode-furry', label: 'Mode · Furry', kind: 'mode', text: 'fur dataset' })
    }
    promptParts.push(...collectFlowParts(scene, 'prompt', ctx, '이 씬 프롬프트'))
    if (effective.settings.transparent && isNovelAiV5ModelId(model)) {
        promptParts.push({
            id: 'transparent-bg',
            label: 'Transparent BG',
            kind: 'transparent',
            text: 'transparent background',
        })
    }
    const qualityText = resolveQualityTagsText(model, effective.settings.quality)
    if (qualityText) {
        promptParts.push({
            id: 'quality-tags',
            label: `Quality Tags (${effective.settings.quality})`,
            kind: 'quality',
            text: qualityText,
        })
    }

    const promptBreakdown = buildChannelBreakdown(
        'prompt',
        '최종 프롬프트',
        model,
        assembled.prompt,
        promptParts,
        engine,
    )

    // 2. UC breakdown parts matching `assembleScenePrompts`
    const ucParts: RawPartInput[] = []
    const ucPresetText = resolveUcPresetText(model, effective.settings.ucPreset)
    if (ucPresetText) {
        ucParts.push({
            id: 'model-uc-preset',
            label: `모델 UC 프리셋 (${effective.settings.ucPreset})`,
            kind: 'uc-preset',
            text: ucPresetText,
        })
    }
    ucParts.push(...collectFlowParts(scene, 'uc', ctx, '이 씬 UC'))

    const ucBreakdown = buildChannelBreakdown(
        'uc',
        '제외 프롬프트 (UC)',
        model,
        assembled.uc,
        ucParts,
        engine,
    )

    // 3. Connected Characters breakdown
    const charById = new Map(characters.map(c => [c.id, c]))
    const characterBreakdowns: CharacterTokenBreakdown[] = scene.characterIds
        .map(cid => charById.get(cid))
        .filter((c): c is WorkbenchCharacterRecord => c !== undefined)
        .map((record) => {
            const charName = record.name || '캐릭터'
            const assembledChar = assembleCharacterPrompts({ character: record, presetById })
            const charPromptParts = collectFlowParts(record, 'prompt', { base: '', uc: '', presetById }, `${charName} 프롬프트`)
            if (charPromptParts.length === 0 && assembledChar.prompt.trim()) {
                charPromptParts.push({
                    id: `char-${record.id}-p`,
                    label: `${charName} 프롬프트`,
                    kind: 'character',
                    text: assembledChar.prompt.trim(),
                })
            }

            const charUcParts = collectFlowParts(record, 'uc', { base: '', uc: '', presetById }, `${charName} UC`)
            if (charUcParts.length === 0 && assembledChar.uc.trim()) {
                charUcParts.push({
                    id: `char-${record.id}-u`,
                    label: `${charName} UC`,
                    kind: 'character',
                    text: assembledChar.uc.trim(),
                })
            }

            return {
                characterId: record.id,
                characterName: charName,
                prompt: buildChannelBreakdown('character', `${charName} 프롬프트`, model, assembledChar.prompt, charPromptParts, engine),
                uc: buildChannelBreakdown('character', `${charName} UC`, model, assembledChar.uc, charUcParts, engine),
            }
        })

    return {
        model: spec.model,
        tokenizer: spec.tokenizer,
        maxTokens: spec.maxTokens,
        prompt: promptBreakdown,
        uc: ucBreakdown,
        characters: characterBreakdowns,
    }
}
