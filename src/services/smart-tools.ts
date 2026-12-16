// @ts-ignore
import { Client } from '@gradio/client'
import { augmentImage, generateImage, upscaleImage, type GenerationParams } from '@/services/novelai-api'
import {
    assertAnlasCostConsentAllows,
    type AnlasCostConsentSnapshot,
    type AnlasPricingBasis,
} from '@/domain/queue/anlas-cost-consent'
import {
    calculateAnlasCost,
    calculateDirectorToolAnlasCost,
    calculateUpscaleAnlasCost,
    MAX_BILLABLE_PIXEL_LIMIT,
    resolveAnlasPricingBasis,
    type DirectorToolCostKind,
} from '@/lib/anlas-calculator'
import { canUseEnhanceMaxForPixels } from '@/services/nai/enhance-max'
import { getNovelAiModelProfile } from '@/services/nai/model-catalog'
import { assertRemoteImageProcessingConsent } from '@/services/privacy/remote-image-processing'
import { stripImageMetadata } from '@/domain/organizer/metadata-sanitizer'
import { eradicateImageMetadata } from '@/lib/image-metadata-purge'

const KALOSCOPE_SPACE = 'DraconicDragon/Kaloscope-artist-style-classifier'
const KALOSCOPE_ENDPOINT = '/predict'
const KALOSCOPE_PAYLOAD_DEFAULTS = {
    model_selection: 'Kaloscope v2.0 ONNX',
    top_k: 5,
    threshold: 0,
} as const

const NAI_UPSCALE_MAX_INPUT_PIXELS = MAX_BILLABLE_PIXEL_LIMIT

export {
    NAI_ENHANCE_MAX_EXPOSE_PIXELS,
    NAI_ENHANCE_MAX_PIXELS,
    calculateEnhanceMaxScale,
    canUseEnhanceMaxForPixels,
} from '@/services/nai/enhance-max'

export type EnhanceMaxSettings = Pick<GenerationParams,
    | 'prompt'
    | 'negative_prompt'
    | 'model'
    | 'steps'
    | 'cfg_scale'
    | 'cfg_rescale'
    | 'sampler'
    | 'scheduler'
    | 'smea'
    | 'smea_dyn'
    | 'variety'
    | 'strength'
    | 'noise'
    | 'qualityToggle'
    | 'ucPreset'
> & {
    readonly seed?: number
}

export interface SmartToolI2iSettings {
    readonly prompt: string
    readonly negative_prompt: string
    readonly model: string
    readonly steps: number
    readonly cfg_scale: number
    readonly cfg_rescale?: number
    readonly sampler: string
    readonly scheduler: string
    readonly variety?: boolean
    readonly qualityToggle?: boolean
    readonly qualityPreset?: 'standard' | 'light' | 'none'
    readonly promptMode?: 'anime' | 'furry'
    readonly ucPreset?: number
    readonly strength: number
    readonly noise: number
    readonly seed?: number
}

export interface TagResult {
    label: string
    score: number | null
}

export interface SmartToolLabeledImage {
    readonly id: string
    readonly label: string
    readonly fileName: string
    readonly dataUrl: string
}

export interface SmartToolCostEstimate {
    readonly tool: string
    readonly estimatedAnlas: number
    readonly pricingBasis: AnlasPricingBasis
    readonly width: number
    readonly height: number
}

export interface SmartToolBillingOptions {
    readonly activeCredentialsAreOpus?: boolean
    readonly v5OpusAllowanceAvailable?: boolean
    readonly costConsent?: AnlasCostConsentSnapshot
    readonly requireExplicitConsent?: boolean
    readonly onRequestConsent?: (estimate: SmartToolCostEstimate) => boolean | Promise<boolean>
    readonly onBalanceRefresh?: () => void | Promise<void>
    /** Gate-internal final check right before network dispatch; returning false aborts without spending Anlas. */
    readonly beforeDispatch?: () => Promise<boolean>
}

export class SmartToolCostCancelledError extends Error {
    constructor(readonly estimate: SmartToolCostEstimate) {
        super(`Anlas cost consent declined (${estimate.estimatedAnlas} Anlas)`)
        this.name = 'SmartToolCostCancelledError'
    }
}

export class SmartToolHttpError extends Error {
    constructor(
        message: string,
        readonly httpStatus?: number,
        readonly notDispatched?: boolean,
    ) {
        super(message)
        this.name = 'SmartToolHttpError'
    }
}

async function verifySmartToolCostConsent(
    estimate: SmartToolCostEstimate,
    billing: SmartToolBillingOptions | undefined,
    requireExplicitForPaid: boolean,
): Promise<void> {
    if (billing?.costConsent !== undefined) {
        if (billing.costConsent.pricingBasis !== estimate.pricingBasis) {
            throw new Error('Smart tool pricing basis changed after approval')
        }
        assertAnlasCostConsentAllows(billing.costConsent, estimate.estimatedAnlas)
        return
    }
    if (estimate.estimatedAnlas > 0) {
        if (billing?.onRequestConsent !== undefined) {
            const approved = await billing.onRequestConsent(estimate)
            if (!approved) {
                throw new SmartToolCostCancelledError(estimate)
            }
            return
        }
        if (requireExplicitForPaid) {
            throw new SmartToolCostCancelledError(estimate)
        }
    }
}

/**
 * Labels NovelAI `bg-removal` ZIP entries deterministically without dropping any returned image.
 * Official docs specify 3 outputs (Masked, Generated, Blend). When 3 files arrive in standard
 * `image_0/1/2.png` order, we map them cleanly and default the primary active output to Blend.
 */
export function labelBgRemovalOutputs(
    entries: readonly { readonly name: string; readonly base64: string }[],
): readonly SmartToolLabeledImage[] {
    if (entries.length === 0) return []
    const canonicalThree: readonly { readonly id: string; readonly label: string }[] = [
        { id: 'masked', label: 'Masked' },
        { id: 'generated', label: 'Generated' },
        { id: 'blend', label: 'Blend' },
    ]
    const labeled = entries.map((entry, idx) => {
        const lower = entry.name.toLowerCase()
        let id: string
        let label: string
        if (lower.includes('blend')) {
            id = 'blend'
            label = 'Blend'
        } else if (lower.includes('mask')) {
            id = 'masked'
            label = 'Masked'
        } else if (lower.includes('gen')) {
            id = 'generated'
            label = 'Generated'
        } else if (entries.length === 3) {
            id = canonicalThree[idx].id
            label = canonicalThree[idx].label
        } else {
            id = `output-${idx + 1}`
            label = `결과 ${idx + 1}`
        }
        return {
            id,
            label,
            fileName: entry.name,
            dataUrl: `data:image/png;base64,${entry.base64}`,
        }
    })
    // Put Blend first when present so Blend is the default primary view while preserving all 3 outputs.
    const blendIdx = labeled.findIndex(item => item.id === 'blend')
    if (blendIdx > 0) {
        const [blend] = labeled.splice(blendIdx, 1)
        labeled.unshift(blend)
    }
    return labeled
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = ''
    const chunkSize = 0x8000
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
    }
    return btoa(binary)
}

/**
 * Strictly strips PNG/WebP/JPEG metadata chunks (and alpha/RGB LSB stealth payloads in DOM
 * runtimes via `eradicateImageMetadata`) before uploading pixels to external Kaloscope Space.
 * Fail-closed: throws if metadata stripping cannot be guaranteed.
 */
async function stripMetadataForExternalUpload(blob: Blob): Promise<Blob> {
    const rawBuffer = await blob.arrayBuffer()
    const rawBytes = new Uint8Array(rawBuffer)
    if (rawBytes.byteLength === 0) {
        throw new Error('외부 전송 전 메타데이터 제거 실패: 빈 이미지입니다.')
    }

    if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
        const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png'
        const dataUrl = `data:${mime};base64,${bytesToBase64(rawBytes)}`
        const purged = await eradicateImageMetadata(dataUrl, 'png')
        return new Blob([new Uint8Array(purged.bytes)], { type: 'image/png' })
    }

    // Non-DOM contract / worker path: strictly parse container and strip all metadata chunks.
    const stripped = stripImageMetadata(rawBytes)
    return new Blob([new Uint8Array(stripped)], { type: blob.type || 'image/png' })
}

class SmartToolsService {
    private static instance: SmartToolsService

    private constructor() { }

    public static getInstance(): SmartToolsService {
        if (!SmartToolsService.instance) {
            SmartToolsService.instance = new SmartToolsService()
        }
        return SmartToolsService.instance
    }

    /**
     * Analyze Artist/Style using Kaloscope (Hugging Face Space API).
     * Strips embedded image metadata before uploading to avoid leaking prompts/seeds.
     */
    public async analyzeStyle(
        imageUrl: string,
        _progressCallback: ((progress: number) => void) | undefined,
        consentVersion: number,
    ): Promise<TagResult[]> {
        assertRemoteImageProcessingConsent(consentVersion)
        try {
            const response = await fetch(imageUrl)
            const rawBlob = await response.blob()
            const cleanBlob = await stripMetadataForExternalUpload(rawBlob)

            const client = await Client.connect(KALOSCOPE_SPACE)
            const result = await client.predict(KALOSCOPE_ENDPOINT, {
                image: cleanBlob,
                ...KALOSCOPE_PAYLOAD_DEFAULTS,
            })

            const dataArray = result.data as unknown[]
            const rawData = dataArray?.[0]

            if (typeof rawData === 'string') {
                const artists = rawData.split(',').map(a => a.trim()).filter(a => a.length > 0)
                return artists.map((artist) => ({
                    label: `artist:${artist}`,
                    score: null,
                }))
            }

            if (typeof rawData === 'object' && rawData !== null) {
                const entries = Object.entries(rawData as Record<string, number>)
                return entries
                    .map(([label, score]) => ({ label: `artist:${label}`, score }))
                    .sort((a, b) => b.score - a.score)
            }

            return []
        } catch (error) {
            const message = this.getErrorMessage(error)
            throw new Error(`Kaloscope API 연결 실패: ${message}`)
        }
    }

    private getErrorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error)
    }

    private blobToDataUrl(blob: Blob): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onloadend = () => resolve(reader.result as string)
            reader.onerror = reject
            reader.readAsDataURL(blob)
        })
    }

    private async loadImageDimensions(imageInput: string): Promise<{
        readonly dataUrl: string
        readonly width: number
        readonly height: number
    }> {
        let imageBase64 = imageInput
        if (!imageInput.startsWith('data:')) {
            const response = await fetch(imageInput)
            const blob = await response.blob()
            imageBase64 = await this.blobToDataUrl(blob)
        }

        const img = new Image()
        await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve()
            img.onerror = reject
            img.src = imageBase64
        })
        const width = img.width
        const height = img.height
        img.src = ''
        return { dataUrl: imageBase64, width, height }
    }

    /**
     * Run NovelAI Director Tools (`/ai/augment-image`) returning all output images
     * (3 images for `bg-removal`, 1 image for lineart/sketch/colorize/emotion/declutter).
     */
    public async directorToolAll(
        imageInput: string,
        token: string,
        reqType: Exclude<DirectorToolCostKind, 'pixel-snap'>,
        options?: {
            readonly defry?: number
            readonly prompt?: string
            readonly emotion?: string
            readonly billing?: SmartToolBillingOptions
            readonly signal?: AbortSignal
            readonly requireExplicitConsent?: boolean
        },
    ): Promise<readonly SmartToolLabeledImage[]> {
        const { dataUrl, width, height } = await this.loadImageDimensions(imageInput)
        if (width * height > MAX_BILLABLE_PIXEL_LIMIT) {
            throw new Error('Director Tool 입력 이미지는 3MP 이하만 지원합니다.')
        }

        let prompt = options?.prompt
        if (reqType === 'emotion' && options?.emotion) {
            prompt = `${options.emotion};;${options.prompt || ''}`
        }

        const activeCredentialsAreOpus = options?.billing?.activeCredentialsAreOpus === true
        const pricingBasis: AnlasPricingBasis = activeCredentialsAreOpus ? 'all-active-opus' : 'paid'
        const estimatedAnlas = calculateDirectorToolAnlasCost({
            tool: reqType,
            width,
            height,
            pricingBasis,
        })
        await verifySmartToolCostConsent(
            { tool: `director:${reqType}`, estimatedAnlas, pricingBasis, width, height },
            options?.billing,
            options?.requireExplicitConsent === true || options?.billing?.requireExplicitConsent === true,
        )

        try {
            const result = await augmentImage(
                token,
                dataUrl,
                width,
                height,
                reqType,
                options?.defry,
                prompt,
                options?.signal,
                estimatedAnlas,
            )

            if (!result.success) {
                throw new SmartToolHttpError(result.error || 'Director tool failed', result.httpStatus)
            }

            const entries = result.images && result.images.length > 0
                ? result.images
                : result.imageData
                    ? [{ name: 'image_0.png', base64: result.imageData }]
                    : []

            if (entries.length === 0) {
                throw new Error('Director tool returned no image data')
            }

            if (reqType === 'bg-removal') {
                return labelBgRemovalOutputs(entries)
            }

            return entries.map((entry, idx) => ({
                id: `output-${idx}`,
                label: reqType,
                fileName: entry.name,
                dataUrl: `data:image/png;base64,${entry.base64}`,
            }))
        } finally {
            void options?.billing?.onBalanceRefresh?.()
        }
    }

    /**
     * Backward-compatible single-output Director Tool wrapper.
     */
    public async directorTool(
        imageInput: string,
        token: string,
        reqType: Exclude<DirectorToolCostKind, 'pixel-snap'>,
        options?: { defry?: number; prompt?: string; emotion?: string; billing?: SmartToolBillingOptions },
    ): Promise<string> {
        const outputs = await this.directorToolAll(imageInput, token, reqType, options)
        return outputs[0].dataUrl
    }

    /**
     * Remove background strictly via NovelAI official `/ai/augment-image` (`bg-removal`),
     * returning all extracted variants (Masked / Generated / Blend).
     */
    public async removeBackgroundViaNovelAi(
        imageInput: string,
        token: string,
        billing: SmartToolBillingOptions,
        signal?: AbortSignal,
    ): Promise<readonly SmartToolLabeledImage[]> {
        return this.directorToolAll(imageInput, token, 'bg-removal', {
            billing,
            signal,
            requireExplicitConsent: true,
        })
    }

    /**
     * Upscale image using NovelAI's provider-sized upscale API.
     */
    public async upscale(
        imageInput: string,
        token: string,
        billing?: SmartToolBillingOptions,
        signal?: AbortSignal,
    ): Promise<string> {
        const { dataUrl, width, height } = await this.loadImageDimensions(imageInput)

        if (width * height > NAI_UPSCALE_MAX_INPUT_PIXELS) {
            throw new Error('업스케일 입력 이미지는 3MP 이하만 지원합니다.')
        }
        if (!dataUrl.startsWith('data:image/png;base64,')) {
            throw new Error('업스케일 입력은 PNG 이미지만 지원합니다.')
        }

        const pricingBasis: AnlasPricingBasis = billing?.activeCredentialsAreOpus === true ? 'all-active-opus' : 'paid'
        const estimatedAnlas = calculateUpscaleAnlasCost({ width, height })
        await verifySmartToolCostConsent(
            { tool: 'upscale', estimatedAnlas, pricingBasis, width, height },
            billing,
            billing?.requireExplicitConsent === true,
        )

        try {
            const result = await upscaleImage(token, dataUrl, width, height, signal, estimatedAnlas, billing?.beforeDispatch)

            if (!result.success || !result.imageData) {
                throw new SmartToolHttpError(result.error || 'Upscale failed', result.httpStatus, result.notDispatched)
            }

            return `data:image/png;base64,${result.imageData}`
        } finally {
            void billing?.onBalanceRefresh?.()
        }
    }

    /**
     * Enhance MAX using NovelAI img2img upscaled_enhance through the request gate.
     */
    public async enhanceMax(
        imageInput: string,
        token: string,
        settings: EnhanceMaxSettings,
        billing?: SmartToolBillingOptions,
        signal?: AbortSignal,
    ): Promise<string> {
        const profile = getNovelAiModelProfile(settings.model)
        if (!profile?.capabilities.enhanceMax) {
            throw new Error('선택한 이미지 모델은 Enhance MAX를 지원하지 않습니다.')
        }

        const { dataUrl, width, height } = await this.loadImageDimensions(imageInput)

        if (!canUseEnhanceMaxForPixels(width, height)) {
            throw new Error('Enhance MAX는 3MP 목표 해상도의 80% 미만 이미지에서만 사용할 수 있습니다.')
        }

        const pricingBasis = resolveAnlasPricingBasis({
            model: profile.modelId,
            activeCredentialsAreOpus: billing?.activeCredentialsAreOpus === true,
            v5OpusAllowanceAvailable: billing?.v5OpusAllowanceAvailable,
        })
        const estimatedAnlas = calculateAnlasCost({
            model: profile.modelId,
            width,
            height,
            steps: settings.steps,
            imageCount: 1,
            pricingBasis,
            isImageToImage: true,
            isEnhance: true,
            strength: settings.strength,
        })
        await verifySmartToolCostConsent(
            { tool: 'enhance-max', estimatedAnlas, pricingBasis, width, height },
            billing,
            billing?.requireExplicitConsent === true,
        )

        const seed = settings.seed ?? Math.floor(Math.random() * 4_294_967_295)
        const params: GenerationParams = {
            ...settings,
            model: profile.modelId,
            width,
            height,
            seed,
            sourceImage: dataUrl,
            upscaledEnhance: true,
            imageFormat: 'png',
            metadataMode: 'strip-only',
        }
        try {
            const result = signal
                ? await generateImage(token, params, signal)
                : await generateImage(token, params)

            if (!result.success || !result.imageData) {
                throw new Error(result.error || 'Enhance MAX failed')
            }

            return `data:image/png;base64,${result.imageData}`
        } finally {
            void billing?.onBalanceRefresh?.()
        }
    }

    /**
     * Direct Smart Tools Image to Image execution (fail-closed billing consent, zero reference surcharges).
     */
    public async runImageToImage(
        imageInput: string,
        token: string,
        settings: SmartToolI2iSettings,
        billing: SmartToolBillingOptions,
        signal?: AbortSignal,
    ): Promise<{ readonly dataUrl: string; readonly seed: number; readonly width: number; readonly height: number }> {
        const profile = getNovelAiModelProfile(settings.model)
        if (!profile) {
            throw new Error(`지원하지 않는 이미지 모델입니다: ${settings.model}`)
        }

        const { dataUrl, width, height } = await this.loadImageDimensions(imageInput)
        const pricingBasis = resolveAnlasPricingBasis({
            model: profile.modelId,
            activeCredentialsAreOpus: billing.activeCredentialsAreOpus === true,
            v5OpusAllowanceAvailable: billing.v5OpusAllowanceAvailable,
        })
        const estimatedAnlas = calculateAnlasCost({
            model: profile.modelId,
            width,
            height,
            steps: settings.steps,
            imageCount: 1,
            pricingBasis,
            isImageToImage: true,
            strength: settings.strength,
        })
        await verifySmartToolCostConsent(
            { tool: 'i2i', estimatedAnlas, pricingBasis, width, height },
            billing,
            true,
        )

        const seed = settings.seed ?? Math.floor(Math.random() * 4_294_967_295)
        const params: GenerationParams = {
            prompt: settings.prompt,
            negative_prompt: settings.negative_prompt,
            model: profile.modelId,
            width,
            height,
            steps: settings.steps,
            cfg_scale: settings.cfg_scale,
            cfg_rescale: settings.cfg_rescale ?? 0,
            sampler: settings.sampler,
            scheduler: settings.scheduler,
            smea: false,
            smea_dyn: false,
            variety: settings.variety ?? false,
            qualityToggle: settings.qualityToggle ?? true,
            qualityPreset: settings.qualityPreset,
            promptMode: settings.promptMode,
            ucPreset: settings.ucPreset ?? 0,
            strength: settings.strength,
            noise: settings.noise,
            seed,
            sourceImage: dataUrl,
            imageFormat: 'png',
            metadataMode: 'embedded',
            // Smart Tools i2i never attaches Vibe or Precise References implicitly.
            vibeImages: undefined,
            charImages: undefined,
        }

        try {
            const result = signal
                ? await generateImage(token, params, signal)
                : await generateImage(token, params)
            if (!result.success || !result.imageData) {
                throw new Error(result.error || 'Image to Image failed')
            }
            return {
                dataUrl: `data:image/png;base64,${result.imageData}`,
                seed,
                width,
                height,
            }
        } finally {
            void billing.onBalanceRefresh?.()
        }
    }

    /**
     * Direct Smart Tools Inpainting / Outpainting execution (fail-closed billing consent).
     */
    public async runInpaint(
        imageInput: string,
        maskInput: string,
        token: string,
        settings: SmartToolI2iSettings,
        billing: SmartToolBillingOptions,
        signal?: AbortSignal,
    ): Promise<{ readonly dataUrl: string; readonly seed: number; readonly width: number; readonly height: number }> {
        const profile = getNovelAiModelProfile(settings.model)
        if (!profile) {
            throw new Error(`지원하지 않는 이미지 모델입니다: ${settings.model}`)
        }

        const { dataUrl, width, height } = await this.loadImageDimensions(imageInput)
        const pricingBasis = resolveAnlasPricingBasis({
            model: profile.modelId,
            activeCredentialsAreOpus: billing.activeCredentialsAreOpus === true,
            v5OpusAllowanceAvailable: billing.v5OpusAllowanceAvailable,
        })
        const estimatedAnlas = calculateAnlasCost({
            model: profile.modelId,
            width,
            height,
            steps: settings.steps,
            imageCount: 1,
            pricingBasis,
            isImageToImage: true,
            isInpaint: true,
            strength: settings.strength,
        })
        await verifySmartToolCostConsent(
            { tool: 'inpaint', estimatedAnlas, pricingBasis, width, height },
            billing,
            true,
        )

        const seed = settings.seed ?? Math.floor(Math.random() * 4_294_967_295)
        const params: GenerationParams = {
            prompt: settings.prompt,
            negative_prompt: settings.negative_prompt,
            model: profile.modelId,
            width,
            height,
            steps: settings.steps,
            cfg_scale: settings.cfg_scale,
            cfg_rescale: settings.cfg_rescale ?? 0,
            sampler: settings.sampler,
            scheduler: settings.scheduler,
            smea: false,
            smea_dyn: false,
            variety: settings.variety ?? false,
            qualityToggle: settings.qualityToggle ?? true,
            qualityPreset: settings.qualityPreset,
            promptMode: settings.promptMode,
            ucPreset: settings.ucPreset ?? 0,
            strength: settings.strength,
            noise: settings.noise,
            seed,
            sourceImage: dataUrl,
            mask: maskInput,
            imageFormat: 'png',
            metadataMode: 'embedded',
            vibeImages: undefined,
            charImages: undefined,
        }

        try {
            const result = signal
                ? await generateImage(token, params, signal)
                : await generateImage(token, params)
            if (!result.success || !result.imageData) {
                throw new Error(result.error || 'Inpainting failed')
            }
            return {
                dataUrl: `data:image/png;base64,${result.imageData}`,
                seed,
                width,
                height,
            }
        } finally {
            void billing.onBalanceRefresh?.()
        }
    }
}

export const smartTools = SmartToolsService.getInstance()
