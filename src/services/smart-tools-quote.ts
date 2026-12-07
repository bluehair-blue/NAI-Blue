/**
 * Single authoritative Smart Tools cost quote & input eligibility evaluator.
 * Used identically by ToolOptionsBlock UI and SmartToolsRuntime pre-dispatch consent.
 */

import { getNaiModelCapabilityEntry } from '@/domain/generation/model-capability-table'
import { getSmartToolDef } from '@/domain/smart-tools/catalog'
import {
    computeCanvasExpansionLayout,
    computeFocusedInpaintCrop,
    fitDimensionsToNaiLimit,
    hasCanvasExpansion,
    type LogicalMaskGrid,
} from '@/domain/smart-tools/inpaint-geometry'
import type {
    SmartToolCostQuote,
    SmartToolId,
    SmartToolOptionsById,
} from '@/domain/smart-tools/types'
import {
    calculateAnlasCost,
    calculateDirectorToolAnlasCost,
    calculateUpscaleAnlasCost,
    MAX_BILLABLE_PIXEL_LIMIT,
    resolveAnlasPricingBasis,
} from '@/lib/anlas-calculator'
import { canUseEnhanceMaxForPixels } from '@/services/nai/enhance-max'

export interface EstimateSmartToolInput {
    readonly toolId: SmartToolId
    readonly options: SmartToolOptionsById
    readonly imageWidth: number | null
    readonly imageHeight: number | null
    readonly hasImage: boolean
    readonly hasPaintedMask: boolean
    readonly maskGrid?: LogicalMaskGrid | null
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable: boolean
    readonly remoteConsentAccepted: boolean
    readonly isMockMode: boolean
    readonly hasToken: boolean
}

export function estimateSmartToolQuote(input: EstimateSmartToolInput): SmartToolCostQuote {
    const def = getSmartToolDef(input.toolId)
    const fallbackBasis = input.activeCredentialsAreOpus ? 'all-active-opus' : 'paid'

    if (!input.hasImage || !input.imageWidth || !input.imageHeight) {
        return {
            toolId: input.toolId,
            estimatedAnlas: 0,
            isUpperBound: false,
            pricingBasis: fallbackBasis,
            sendWidth: 0,
            sendHeight: 0,
            eligible: false,
            blockedReason: '이미지를 먼저 열어 주세요.',
            badgeText: def.remoteExternal
                ? '외부 · 이미지 필요'
                : def.usesNovelAi
                    ? '이미지 필요'
                    : '로컬 · 이미지 필요',
        }
    }

    const width = Math.max(1, Math.round(input.imageWidth))
    const height = Math.max(1, Math.round(input.imageHeight))
    const pixels = width * height

    if (input.toolId === 'mosaic') {
        return {
            toolId: 'mosaic',
            estimatedAnlas: 0,
            isUpperBound: false,
            pricingBasis: fallbackBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: input.hasPaintedMask,
            blockedReason: input.hasPaintedMask ? null : '작업대의 그림에 모자이크할 자리를 먼저 칠해 주세요.',
            badgeText: '로컬 · 0 Anlas',
        }
    }

    if (input.toolId === 'pixel-snap') {
        return {
            toolId: 'pixel-snap',
            estimatedAnlas: 0,
            isUpperBound: false,
            pricingBasis: fallbackBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: true,
            blockedReason: null,
            badgeText: '로컬 · 0 Anlas',
        }
    }

    if (input.toolId === 'style') {
        const blocked = input.remoteConsentAccepted
            ? null
            : '외부 전송 동의를 켜야 스타일 분석을 실행할 수 있어요.'
        return {
            toolId: 'style',
            estimatedAnlas: 0,
            isUpperBound: false,
            pricingBasis: fallbackBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: blocked === null,
            blockedReason: blocked,
            badgeText: '외부 · 0 Anlas',
        }
    }

    if (!input.isMockMode && !input.hasToken) {
        return {
            toolId: input.toolId,
            estimatedAnlas: 0,
            isUpperBound: false,
            pricingBasis: fallbackBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: false,
            blockedReason: 'NovelAI API 토큰이 필요해요. 설정에서 토큰을 입력해 주세요.',
            badgeText: '토큰 필요',
        }
    }

    if (input.toolId === 'upscale') {
        if (pixels > MAX_BILLABLE_PIXEL_LIMIT) {
            return {
                toolId: 'upscale',
                estimatedAnlas: 0,
                isUpperBound: true,
                pricingBasis: fallbackBasis,
                sendWidth: width,
                sendHeight: height,
                eligible: false,
                blockedReason: '업스케일은 3MP(3,145,728px) 이하 이미지만 지원해요.',
                badgeText: '3MP 초과',
            }
        }
        const cost = calculateUpscaleAnlasCost({ width, height })
        const isUpperBound = pixels > 1_048_576
        return {
            toolId: 'upscale',
            estimatedAnlas: cost,
            isUpperBound,
            pricingBasis: fallbackBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: true,
            blockedReason: null,
            badgeText: isUpperBound ? `최대 ${cost} Anlas` : `${cost} Anlas`,
        }
    }

    if (input.toolId === 'enhance') {
        const opt = input.options.enhance
        const modelEntry = getNaiModelCapabilityEntry(opt.model)
        const pricingBasis = resolveAnlasPricingBasis({
            model: opt.model,
            activeCredentialsAreOpus: input.activeCredentialsAreOpus,
            v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        })
        if (!modelEntry?.capabilities.enhanceMax) {
            return {
                toolId: 'enhance',
                estimatedAnlas: 0,
                isUpperBound: true,
                pricingBasis,
                sendWidth: width,
                sendHeight: height,
                eligible: false,
                blockedReason: '선택한 이미지 모델은 Enhance MAX를 지원하지 않아요. 옵션에서 V5 모델을 골라 주세요.',
                badgeText: '모델 미지원',
            }
        }
        if (!canUseEnhanceMaxForPixels(width, height)) {
            return {
                toolId: 'enhance',
                estimatedAnlas: 0,
                isUpperBound: true,
                pricingBasis,
                sendWidth: width,
                sendHeight: height,
                eligible: false,
                blockedReason: 'Enhance MAX는 3MP 목표 해상도의 80% 미만 이미지에서만 사용할 수 있어요.',
                badgeText: '크기 초과',
            }
        }
        const cost = calculateAnlasCost({
            model: opt.model,
            width,
            height,
            steps: Math.max(1, Math.round(opt.steps)),
            imageCount: 1,
            pricingBasis,
            isImageToImage: true,
            isEnhance: true,
            strength: opt.strength,
        })
        return {
            toolId: 'enhance',
            estimatedAnlas: cost,
            isUpperBound: true,
            pricingBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: true,
            blockedReason: null,
            badgeText: `최대 ${cost} Anlas`,
        }
    }

    if (input.toolId === 'i2i') {
        const opt = input.options.i2i
        const send = fitDimensionsToNaiLimit(width, height)
        const pricingBasis = resolveAnlasPricingBasis({
            model: opt.model,
            activeCredentialsAreOpus: input.activeCredentialsAreOpus,
            v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        })
        const cost = calculateAnlasCost({
            model: opt.model,
            width: send.width,
            height: send.height,
            steps: Math.max(1, Math.round(opt.steps)),
            imageCount: 1,
            pricingBasis,
            isImageToImage: true,
            strength: opt.strength,
        })
        return {
            toolId: 'i2i',
            estimatedAnlas: cost,
            isUpperBound: opt.model.startsWith('nai-diffusion-5-') && cost > 0,
            pricingBasis,
            sendWidth: send.width,
            sendHeight: send.height,
            eligible: true,
            blockedReason: null,
            badgeText: cost === 0 ? '무료 · 0 Anlas' : `${cost} Anlas`,
        }
    }

    if (input.toolId === 'inpaint') {
        const opt = input.options.inpaint
        const expandActive = hasCanvasExpansion(opt.expand)
        const layout = computeCanvasExpansionLayout(width, height, opt.expand)
        let sendWidth = layout.sendWidth
        let sendHeight = layout.sendHeight

        if (!expandActive && opt.focusedInpaint && input.maskGrid && input.hasPaintedMask) {
            const focused = computeFocusedInpaintCrop(layout.sendWidth, layout.sendHeight, input.maskGrid)
            if (focused) {
                sendWidth = focused.targetWidth
                sendHeight = focused.targetHeight
            }
        }

        const pricingBasis = resolveAnlasPricingBasis({
            model: opt.model,
            activeCredentialsAreOpus: input.activeCredentialsAreOpus,
            v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        })
        const cost = calculateAnlasCost({
            model: opt.model,
            width: sendWidth,
            height: sendHeight,
            steps: Math.max(1, Math.round(opt.steps)),
            imageCount: 1,
            pricingBasis,
            isImageToImage: true,
            isInpaint: true,
            strength: opt.strength,
        })
        const needsMask = !expandActive && !input.hasPaintedMask
        return {
            toolId: 'inpaint',
            estimatedAnlas: cost,
            isUpperBound: cost > 0,
            pricingBasis,
            sendWidth,
            sendHeight,
            eligible: !needsMask,
            blockedReason: needsMask
                ? '작업대의 그림에 고칠 자리를 칠하거나 캔버스 확장을 설정해 주세요.'
                : null,
            badgeText: cost === 0 ? '무료 · 0 Anlas' : `${cost} Anlas`,
        }
    }

    // Director Tools (bg-removal, lineart, sketch, colorize, emotion, declutter)
    if (pixels > MAX_BILLABLE_PIXEL_LIMIT) {
        return {
            toolId: input.toolId,
            estimatedAnlas: 0,
            isUpperBound: false,
            pricingBasis: fallbackBasis,
            sendWidth: width,
            sendHeight: height,
            eligible: false,
            blockedReason: 'Director Tool은 3MP(3,145,728px) 이하 이미지만 지원해요.',
            badgeText: '3MP 초과',
        }
    }

    const cost = calculateDirectorToolAnlasCost({
        tool: input.toolId,
        width,
        height,
        pricingBasis: fallbackBasis,
    })
    return {
        toolId: input.toolId,
        estimatedAnlas: cost,
        isUpperBound: false,
        pricingBasis: fallbackBasis,
        sendWidth: width,
        sendHeight: height,
        eligible: true,
        blockedReason: null,
        badgeText: cost === 0 ? '무료 · 0 Anlas' : `${cost} Anlas`,
    }
}
