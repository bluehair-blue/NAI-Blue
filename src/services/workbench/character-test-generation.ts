/**
 * Module-level owner for Character Test Generation (`4 시험 생성`, Phase 7).
 *
 * Dependencies: domain/*, application/workbench/*, services/{nai,image-index,workbench}/*, platform/*.
 * Why:
 * - Owns in-flight test generation OUTSIDE React component lifecycles so closing the sheet,
 *   pressing Esc, or navigating away NEVER drops a paid in-flight request (Decision 10).
 * - Routes directly through `NaiRequestGate` (`generateImageStream`/`generateImage`) so the
 *   bottom Queue Bar shows active in-flight status WITHOUT entering multi generation / batch totals.
 * - Pre-creates & authorizes the folder-independent `<charactersRoot>/_tests/<safeCharId>` path
 *   via `WorkbenchDiskPort` (QA-confined) BEFORE spending Anlas, re-validates actual params cost,
 *   saves output to disk (with asset-store fallback if disk write fails), and ingests into Phase 4 imageIndex.
 */

import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import { clampOfficialResolutionPair } from '@/domain/generation/resolutions'
import { THUMB_TIER_SM, type ImageIndexItem } from '@/domain/image-index/types'
import type { AnlasPricingBasis } from '@/domain/queue/anlas-cost-consent'
import { isPathUnder, joinDiskPath, sanitizeDiskFolderSegment } from '@/domain/workbench/folder-tree'
import {
    normalizeWorkbenchRefsForModel,
    normalizeWorkbenchSettingsForModel,
    type NormalizedWorkbenchRefs,
    type NormalizedWorkbenchSettings,
} from '@/domain/workbench/model-normalization'
import {
    assembleCharacterPrompts,
    gridCellToCoords,
    qualityPresetToLegacyToggle,
    ucPresetIdToIndex,
} from '@/domain/workbench/prompt-flow'
import {
    DEFAULT_WORKBENCH_REFS_PART,
    type PromptPresetRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchRefsPart,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import type { WorkbenchDiskPort } from '@/application/workbench/workbench-repository'
import { buildPresetLookup } from '@/application/workbench/workbench-commands'
import {
    calculateAnlasCost,
    calculateGenerationParamsAnlasCost,
    PRECISE_REFERENCE_ANLAS_COST,
    resolveAnlasPricingBasis,
} from '@/lib/anlas-calculator'
import { validateNovelAiGenerationParams } from '@/services/nai/adapter'
import { generateImage, generateImageStream } from '@/services/nai/client'
import type { GenerationParams } from '@/services/novelai-types'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { ensureImageFileExtension } from '@/services/output/filename-policy'
import { notifyImageIndexChanged } from './image-index-events'
import { putReferenceAsset } from './reference-asset-store'
import { createTauriWorkbenchDiskPort } from './tauri-workbench-disk'
import { hydratePreciseReferenceItems } from './workbench-scene-generation'
import { timestampFileStem } from '@/domain/image-output/output-naming'

export const CHARACTER_TEST_FOLDER_ID = '__character_tests__' as const

export function characterTestSceneId(characterId: string): string {
    return `__char_test__:${characterId}`
}

export interface CharacterTestCostBreakdown {
    readonly totalAnlas: number
    readonly baseAnlas: number
    readonly preciseRefAnlas: number
    readonly preciseRefCount: number
    readonly effectiveWidth: number
    readonly effectiveHeight: number
    readonly pricingBasis: AnlasPricingBasis
    readonly v5OpusAllowanceAvailable: boolean
    readonly preciseUnsupportedOnModel: boolean
}

export interface CharacterTestPlan {
    readonly characterId: string
    readonly characterName: string
    readonly normalizedSettings: NormalizedWorkbenchSettings
    readonly normalizedRefs: NormalizedWorkbenchRefs
    readonly basePrompt: string
    readonly baseUc: string
    readonly charPrompt: string
    readonly charUc: string
    readonly params: GenerationParams
    readonly cost: CharacterTestCostBreakdown
}

export interface CharacterTestLiveState {
    readonly runningCharacterId: string | null
    readonly progress: number
    readonly previewDataUrl: string | null
    readonly lastError: string | null
    readonly lastResultImageId: string | null
    readonly lastSavedFallbackAssetId: string | null
}

const INITIAL_LIVE_STATE: CharacterTestLiveState = Object.freeze({
    runningCharacterId: null,
    progress: 0,
    previewDataUrl: null,
    lastError: null,
    lastResultImageId: null,
    lastSavedFallbackAssetId: null,
})

let liveState: CharacterTestLiveState = INITIAL_LIVE_STATE
const listeners = new Set<() => void>()

function emitState(patch: Partial<CharacterTestLiveState>): void {
    liveState = { ...liveState, ...patch }
    for (const listener of listeners) listener()
}

export function subscribeCharacterTestState(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function getCharacterTestSnapshot(): CharacterTestLiveState {
    return liveState
}

export function resetCharacterTestStateForTest(): void {
    liveState = INITIAL_LIVE_STATE
    for (const listener of listeners) listener()
}

function randomSeed(): number {
    return Math.floor(Math.random() * 4_294_967_295)
}

function buildCharOnlyRefsPart(character: Pick<WorkbenchCharacterRecord, 'precise' | 'preciseStrength' | 'refImages'>): WorkbenchRefsPart {
    return {
        ...DEFAULT_WORKBENCH_REFS_PART,
        precise: character.precise,
        preciseStrength: character.preciseStrength,
        preciseImages: character.refImages.filter(i => i.enabled !== false).slice(0, 10),
        vibe: false,
        vibeImages: [],
        i2i: false,
        i2iImages: [],
    }
}

export function estimateCharacterTestCost(input: {
    readonly state: WorkbenchStateDocument
    readonly character: Pick<WorkbenchCharacterRecord, 'precise' | 'preciseStrength' | 'refImages'>
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable: boolean
}): CharacterTestCostBreakdown {
    const normalizedSettings = normalizeWorkbenchSettingsForModel(input.state.shared.settings)
    const charRefsPart = buildCharOnlyRefsPart(input.character)
    const normalizedRefs = normalizeWorkbenchRefsForModel(charRefsPart, normalizedSettings.model)
    const clampedSize = clampOfficialResolutionPair(
        input.state.shared.size.width,
        input.state.shared.size.height,
        'width',
    )
    const pricingBasis = resolveAnlasPricingBasis({
        model: normalizedSettings.model,
        activeCredentialsAreOpus: input.activeCredentialsAreOpus,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
    })

    const preciseRefCount = normalizedRefs.precise.length
    const totalAnlas = calculateAnlasCost({
        model: normalizedSettings.model,
        width: clampedSize.width,
        height: clampedSize.height,
        steps: normalizedSettings.steps,
        imageCount: 1,
        pricingBasis,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        vibeCount: 0,
        unencodedVibeCount: 0,
        preciseReferenceCount: preciseRefCount,
        isImageToImage: false,
    })
    const preciseRefAnlas = preciseRefCount * PRECISE_REFERENCE_ANLAS_COST
    const baseAnlas = Math.max(0, totalAnlas - preciseRefAnlas)
    const preciseUnsupportedOnModel = Boolean(
        input.character.precise
        && input.character.refImages.some(i => i.enabled !== false)
        && !normalizedSettings.entry.capabilities.preciseReference,
    )

    return {
        totalAnlas,
        baseAnlas,
        preciseRefAnlas,
        preciseRefCount,
        effectiveWidth: clampedSize.width,
        effectiveHeight: clampedSize.height,
        pricingBasis,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
        preciseUnsupportedOnModel,
    }
}

export async function buildCharacterTestPlan(input: {
    readonly state: WorkbenchStateDocument
    readonly character: WorkbenchCharacterRecord
    readonly presets: readonly PromptPresetRecord[]
    readonly activeCredentialsAreOpus: boolean
    readonly v5OpusAllowanceAvailable: boolean
    readonly persistentAssets: boolean
    readonly seed?: number
    readonly imageFormat?: 'png' | 'webp'
}): Promise<CharacterTestPlan> {
    const normalizedSettings = normalizeWorkbenchSettingsForModel(input.state.shared.settings)
    const charRefsPart = buildCharOnlyRefsPart(input.character)
    const normalizedRefs = normalizeWorkbenchRefsForModel(charRefsPart, normalizedSettings.model)
    const presetById = buildPresetLookup(input.presets)
    const charAssembled = assembleCharacterPrompts({ character: input.character, presetById })

    const basePrompt = input.state.base.trim()
    const baseUc = normalizedSettings.suppressCustomUc ? '' : input.state.uc.trim()
    const charPrompt = charAssembled.prompt
    const charUc = normalizedSettings.suppressCustomUc ? '' : charAssembled.uc

    const {
        charImages,
        charStrength,
        charFidelity,
        charReferenceType,
        charCacheKeys,
    } = await hydratePreciseReferenceItems(normalizedRefs.precise, {
        persistentAssets: input.persistentAssets,
    })

    const clampedSize = clampOfficialResolutionPair(
        input.state.shared.size.width,
        input.state.shared.size.height,
        'width',
    )

    const params: GenerationParams = {
        prompt: basePrompt,
        negative_prompt: baseUc,
        model: normalizedSettings.model,
        width: clampedSize.width,
        height: clampedSize.height,
        steps: normalizedSettings.steps,
        cfg_scale: normalizedSettings.guidance,
        cfg_rescale: normalizedSettings.rescale,
        sampler: normalizedSettings.sampler,
        scheduler: normalizedSettings.noise,
        smea: false,
        smea_dyn: false,
        variety: normalizedSettings.variety,
        seed: input.seed ?? randomSeed(),
        qualityToggle: qualityPresetToLegacyToggle(normalizedSettings.quality),
        qualityPreset: normalizedSettings.quality,
        promptMode: normalizedSettings.mode,
        ucPreset: ucPresetIdToIndex(normalizedSettings.ucPreset),
        transparentBackground: normalizedSettings.transparent,
        characterPrompts: [
            {
                stableId: input.character.id,
                prompt: charPrompt,
                negative: charUc,
                enabled: true,
                position: gridCellToCoords('auto'),
            },
        ],
        characterPositionEnabled: false,
        imageFormat: input.imageFormat ?? 'png',
        ...(charImages.length > 0
            ? {
                charImages,
                charStrength,
                charFidelity,
                charReferenceType,
                charCacheKeys,
            }
            : {}),
    }

    validateNovelAiGenerationParams(params)

    const cost = estimateCharacterTestCost({
        state: input.state,
        character: input.character,
        activeCredentialsAreOpus: input.activeCredentialsAreOpus,
        v5OpusAllowanceAvailable: input.v5OpusAllowanceAvailable,
    })

    return {
        characterId: input.character.id,
        characterName: input.character.name,
        normalizedSettings,
        normalizedRefs,
        basePrompt,
        baseUc,
        charPrompt,
        charUc,
        params,
        cost,
    }
}

function base64ToUint8Array(base64: string): Uint8Array {
    const clean = base64.replace(/^data:[^;]+;base64,/, '')
    const binary = atob(clean)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i)
    }
    return out
}

function renderMockCharacterSvgDataUrl(input: {
    readonly name: string
    readonly prompt: string
    readonly seed: number
    readonly width: number
    readonly height: number
    readonly hasPrecise: boolean
    readonly stepProgress: number
}): string {
    const hue = (input.seed % 360 + 360) % 360
    const hue2 = (hue + 52) % 360
    const safeName = input.name.replace(/[<>&"]/g, '').slice(0, 22) || '캐릭터'
    const safePrompt = input.prompt.replace(/[<>&"]/g, '').slice(0, 44) || '(프롬프트 없음)'
    const badge = input.hasPrecise ? ' · Precise Ref' : ''
    const opacity = (0.45 + input.stepProgress * 0.55).toFixed(2)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600" viewBox="0 0 480 600"><defs><linearGradient id="cg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="oklch(0.30 0.09 ${hue})"/><stop offset="100%" stop-color="oklch(0.18 0.08 ${hue2})"/></linearGradient></defs><rect width="480" height="600" fill="url(#cg)"/><circle cx="240" cy="215" r="88" fill="oklch(0.74 0.13 ${hue})" fill-opacity="${opacity}"/><path d="M128 430 C128 330 352 330 352 430 Z" fill="oklch(0.64 0.11 ${hue2})" fill-opacity="${opacity}"/><rect x="28" y="454" width="424" height="118" rx="12" fill="oklch(0.14 0.02 250 / 0.8)"/><text x="48" y="492" fill="oklch(0.96 0.01 250)" font-family="sans-serif" font-size="22" font-weight="700">${safeName}</text><text x="48" y="522" fill="oklch(0.86 0.02 250)" font-family="sans-serif" font-size="14">${safePrompt}</text><text x="48" y="550" fill="oklch(0.78 0.12 245)" font-family="monospace" font-size="13">test · seed ${input.seed} · ${input.width}×${input.height}${badge}</text></svg>`
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`
}

async function svgToPngDataUrl(svgDataUrl: string, width: number, height: number): Promise<string | null> {
    if (typeof Image === 'undefined' || typeof document === 'undefined') return null
    return new Promise(resolve => {
        const img = new Image()
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas')
                canvas.width = width
                canvas.height = height
                const ctx = canvas.getContext('2d')
                if (!ctx) { resolve(null); return }
                ctx.drawImage(img, 0, 0, width, height)
                resolve(canvas.toDataURL('image/png'))
            } catch {
                resolve(null)
            }
        }
        img.onerror = () => resolve(null)
        img.src = svgDataUrl
    })
}

export async function loadCharacterTestImages(characterId: string): Promise<readonly ImageIndexItem[]> {
    const index = getRuntimeImageIndex()
    const result = await index.queryPage({
        sceneId: characterTestSceneId(characterId),
        sortBy: 'created_desc',
        page: 1,
        pageSize: 40,
        thumbTier: THUMB_TIER_SM,
    })
    return result.items
}

export interface RunCharacterTestInput {
    readonly mode: 'real' | 'mock'
    readonly token?: string | null
    readonly plan: CharacterTestPlan
    readonly approvedTotalAnlas: number
    readonly streaming?: boolean
    readonly disk?: WorkbenchDiskPort
    readonly onComplete?: (item: ImageIndexItem) => void
}

/**
 * Executes a single character test generation owned by this module (survives UI unmount).
 * In real mode: pre-authorizes `<charactersRoot>/_tests/<safeCharId>`, re-validates actual params
 * Anlas cost, dispatches through `NaiRequestGate`, saves output to disk (or asset store fallback),
 * and registers in Phase 4 `imageIndex`.
 */
export async function runCharacterTestGeneration(input: RunCharacterTestInput): Promise<ImageIndexItem> {
    if (liveState.runningCharacterId) {
        throw new Error('이미 캐릭터 시험 생성이 진행 중이에요. 완료된 뒤 다시 시도해 주세요.')
    }

    const { plan } = input
    const actualParamsAnlas = calculateGenerationParamsAnlasCost(
        plan.params,
        plan.cost.pricingBasis,
        plan.cost.v5OpusAllowanceAvailable,
    )
    if (!Number.isSafeInteger(input.approvedTotalAnlas) || actualParamsAnlas > input.approvedTotalAnlas) {
        throw new Error(
            `실제 시험 생성 비용(${actualParamsAnlas} Anlas)이 승인된 금액(${input.approvedTotalAnlas} Anlas)을 넘어 중단했어요.`,
        )
    }

    emitState({
        runningCharacterId: plan.characterId,
        progress: 0.05,
        previewDataUrl: null,
        lastError: null,
        lastSavedFallbackAssetId: null,
    })

    try {
        const index = getRuntimeImageIndex()
        const nowMs = Date.now()
        const seed = plan.params.seed ?? randomSeed()
        const extension: 'png' | 'webp' = plan.params.imageFormat === 'webp' ? 'webp' : 'png'
        const safeName = sanitizeDiskFolderSegment(plan.characterName || 'character').segment
        const safeCharDir = sanitizeDiskFolderSegment(plan.characterId).segment
        const fileName = ensureImageFileExtension(
            `${safeName}_test_${timestampFileStem(new Date(nowMs))}`,
            extension,
        ) ?? `character_test_${seed}.${extension}`

        if (input.mode === 'mock') {
            for (const fraction of [0.35, 0.72, 1]) {
                await new Promise(resolve => setTimeout(resolve, 110))
                const svg = renderMockCharacterSvgDataUrl({
                    name: plan.characterName,
                    prompt: plan.charPrompt || plan.basePrompt,
                    seed,
                    width: plan.params.width,
                    height: plan.params.height,
                    hasPrecise: plan.normalizedRefs.precise.length > 0,
                    stepProgress: fraction,
                })
                const png = (await svgToPngDataUrl(svg, 320, 400)) ?? svg
                emitState({ progress: fraction, previewDataUrl: png })
            }

            const finalSvg = renderMockCharacterSvgDataUrl({
                name: plan.characterName,
                prompt: plan.charPrompt || plan.basePrompt,
                seed,
                width: plan.params.width,
                height: plan.params.height,
                hasPrecise: plan.normalizedRefs.precise.length > 0,
                stepProgress: 1,
            })
            const finalPng = (await svgToPngDataUrl(finalSvg, 480, 600)) ?? finalSvg
            const base64Body = finalPng.replace(/^data:[^;]+;base64,/, '')
            const id = `char-test:${plan.characterId}:${nowMs.toString(36)}`
            const ingested = await index.ingestGeneratedImage({
                id,
                folderId: CHARACTER_TEST_FOLDER_ID,
                sceneIds: [characterTestSceneId(plan.characterId)],
                fileName,
                filePath: `memory://character-tests/${safeCharDir}/${fileName}`,
                fileSize: base64Body.length,
                mtimeMs: nowMs,
                createdAt: nowMs,
                width: plan.params.width,
                height: plan.params.height,
                format: 'png',
                contentSha256: `sha256:ctest-${seed.toString(16).padStart(10, '0')}`,
                seed,
                model: plan.normalizedSettings.model,
                prompt: [plan.basePrompt, plan.charPrompt].filter(Boolean).join(', '),
                negativePrompt: [plan.baseUc, plan.charUc].filter(Boolean).join(', '),
                parsedParamsJson: JSON.stringify({
                    model: plan.normalizedSettings.model,
                    width: plan.params.width,
                    height: plan.params.height,
                    steps: plan.normalizedSettings.steps,
                    cfgScale: plan.normalizedSettings.guidance,
                    seed,
                    characterId: plan.characterId,
                    preciseRefCount: plan.normalizedRefs.precise.length,
                }),
                rawFormat: 'png',
                source: 'generated',
                productionRunId: null,
                productionJobKey: null,
                excluded: false,
                seen: true,
                favorite: false,
                sidecarPath: null,
                artifactId: `mock-ctest:${id}`,
                sourceJobId: id,
            }, base64Body)

            notifyImageIndexChanged({
                sceneId: characterTestSceneId(plan.characterId),
                folderId: CHARACTER_TEST_FOLDER_ID,
                imageId: ingested.id,
            })
            emitState({
                runningCharacterId: null,
                progress: 1,
                previewDataUrl: null,
                lastResultImageId: ingested.id,
            })
            input.onComplete?.(ingested)
            return ingested
        }

        // ---- REAL MODE ----
        const token = input.token?.trim()
        if (!token) {
            throw new Error('NovelAI API 토큰이 필요해요. 설정에서 계정을 연결해 주세요.')
        }

        // Pre-create & authorize folder-independent test output dir BEFORE spending Anlas!
        const disk = input.disk ?? createTauriWorkbenchDiskPort()
        const roots = await disk.getStorageRoots()
        const testDir = joinDiskPath(roots.charactersRoot, '_tests', safeCharDir)
        if (!isPathUnder(testDir, roots.charactersRoot)) {
            throw new Error('시험 생성 저장 경로가 허용된 캐릭터 자료 폴더 바깥이에요.')
        }
        if (!(await disk.exists(testDir))) {
            await disk.mkdir(testDir)
        }
        await disk.authorizeDirectory(testDir)
        const targetPath = joinDiskPath(testDir, fileName)

        const useStream = input.streaming ?? true
        const result = useStream
            ? await generateImageStream(
                token,
                plan.params,
                (progress, partialBase64) => {
                    const previewDataUrl = partialBase64
                        ? (partialBase64.startsWith('data:') ? partialBase64 : `data:image/png;base64,${partialBase64}`)
                        : liveState.previewDataUrl
                    emitState({ progress: Math.max(0.05, Math.min(0.98, progress)), previewDataUrl })
                },
            )
            : await generateImage(token, plan.params)

        if (!result.success || !result.imageData) {
            throw new Error(result.error || '캐릭터 시험 생성에 실패했어요.')
        }

        const base64Body = result.imageData.replace(/^data:[^;]+;base64,/, '')
        const mime = extension === 'webp' ? 'image/webp' : 'image/png'
        const fullDataUrl = `data:${mime};base64,${base64Body}`
        let savedPath = targetPath
        let fallbackAssetId: string | null = null

        // Persist to disk; if disk write fails after paid generation, preserve in persistent asset store!
        try {
            if (disk.writeBinaryFile) {
                await disk.writeBinaryFile(targetPath, base64ToUint8Array(base64Body))
            } else {
                const saved = await putReferenceAsset(
                    { dataUrl: fullDataUrl, width: plan.params.width, height: plan.params.height },
                    { persistent: true },
                )
                fallbackAssetId = saved.assetId
                savedPath = `asset://${saved.assetId}`
            }
        } catch (diskErr) {
            console.error('[CharacterTest] Disk save failed after paid generation; preserving in asset store:', diskErr)
            const saved = await putReferenceAsset(
                { dataUrl: fullDataUrl, width: plan.params.width, height: plan.params.height },
                { persistent: true },
            )
            fallbackAssetId = saved.assetId
            savedPath = `asset://${saved.assetId}`
        }

        const id = `char-test:${plan.characterId}:${nowMs.toString(36)}`
        const contentSha256 = `sha256:${sha256Utf8(base64Body)}`
        const recordInput = {
            id,
            folderId: CHARACTER_TEST_FOLDER_ID,
            sceneIds: [characterTestSceneId(plan.characterId)],
            fileName,
            filePath: savedPath,
            fileSize: Math.ceil((base64Body.length * 3) / 4),
            mtimeMs: nowMs,
            createdAt: nowMs,
            width: plan.params.width,
            height: plan.params.height,
            format: extension,
            contentSha256,
            seed,
            model: plan.normalizedSettings.model,
            prompt: [plan.basePrompt, plan.charPrompt].filter(Boolean).join(', '),
            negativePrompt: [plan.baseUc, plan.charUc].filter(Boolean).join(', '),
            parsedParamsJson: JSON.stringify({
                model: plan.normalizedSettings.model,
                width: plan.params.width,
                height: plan.params.height,
                steps: plan.normalizedSettings.steps,
                cfgScale: plan.normalizedSettings.guidance,
                cfgRescale: plan.normalizedSettings.rescale,
                sampler: plan.normalizedSettings.sampler,
                noiseSchedule: plan.normalizedSettings.noise,
                seed,
                characterId: plan.characterId,
                preciseRefCount: plan.normalizedRefs.precise.length,
            }),
            rawFormat: extension,
            source: 'generated',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: false,
            sidecarPath: null,
            artifactId: id,
            sourceJobId: id,
        }

        let ingested: ImageIndexItem
        try {
            ingested = await index.ingestGeneratedImage(recordInput, base64Body)
        } catch (ingestErr) {
            // Paid image was ALREADY saved to disk/asset store; never report a hard failure that hides the saved file.
            console.warn('[CharacterTest] Saved image but imageIndex ingest failed:', ingestErr)
            ingested = {
                id,
                folderId: CHARACTER_TEST_FOLDER_ID,
                primarySceneId: characterTestSceneId(plan.characterId),
                fileName,
                filePath: savedPath,
                fileSize: recordInput.fileSize,
                mtimeMs: nowMs,
                createdAt: nowMs,
                width: plan.params.width,
                height: plan.params.height,
                format: extension,
                contentSha256,
                seed,
                model: plan.normalizedSettings.model,
                source: 'generated',
                productionRunId: null,
                productionJobKey: null,
                excluded: false,
                seen: true,
                favorite: false,
                state: 'active',
                metaStatus: 'parsed',
                thumbKey: null,
                thumbPath: null,
                thumbUrl: fullDataUrl,
                thumbRev: 1,
                sidecarPath: null,
                artifactId: id,
                sourceJobId: id,
            }
        }

        notifyImageIndexChanged({
            sceneId: characterTestSceneId(plan.characterId),
            folderId: CHARACTER_TEST_FOLDER_ID,
            imageId: ingested.id,
        })
        emitState({
            runningCharacterId: null,
            progress: 1,
            previewDataUrl: null,
            lastResultImageId: ingested.id,
            lastSavedFallbackAssetId: fallbackAssetId,
        })
        input.onComplete?.(ingested)
        return ingested
    } catch (error) {
        const message = error instanceof Error ? error.message : '캐릭터 시험 생성 중 오류가 발생했어요.'
        emitState({
            runningCharacterId: null,
            progress: 0,
            previewDataUrl: null,
            lastError: message,
        })
        throw error
    }
}
