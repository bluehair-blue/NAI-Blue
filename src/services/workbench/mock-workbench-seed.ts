/**
 * Deterministic in-memory seed dataset for `?backend=mock` browser dev & `ui-capture` QA.
 *
 * Dependencies: domain/* only (NEVER writes to real IndexedDB or real disk).
 * Interacts with: hooks/useWorkbenchImagesRuntime.ts.
 */

import type { GenerationFolderDocument } from '@/domain/generation-folders'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import type { ImageIndexPort } from '@/application/image-index/image-index-port'
import { putReferenceAsset, putVibeEncoding } from './reference-asset-store'

export interface MockSceneMeta {
    readonly id: string
    readonly name: string
    readonly folderId: string
    readonly presetId: string
    readonly createdAt: string
}

export interface MockWorkbenchDataset {
    readonly state: WorkbenchStateDocument
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly sceneMeta: Readonly<Record<string, MockSceneMeta>>
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly folders: GenerationFolderDocument
    readonly defaultOutputRoot: string
}

function isMixedAspectMockEnabled(): boolean {
    if (typeof window === 'undefined') return false
    try {
        return new URLSearchParams(window.location.search).get('mockMix') === '1'
    } catch {
        return false
    }
}

function makeMockArtworkBase64(
    label: string,
    accentHue: number,
    seed: number,
    width = 832,
    height = 1216,
): string {
    const safe = label.replace(/[<>&"]/g, '')
    const h2 = (accentHue + 36) % 360
    const scale = 600 / Math.max(width, height)
    const vw = Math.round(width * scale)
    const vh = Math.round(height * scale)
    const cx = Math.round(vw * 0.5)
    const cy = Math.round(vh * 0.38)
    const r1 = Math.round(Math.min(vw, vh) * 0.25)
    const r2 = Math.round(r1 * 0.55)
    const boxW = vw - 40
    const boxH = 88
    const boxY = vh - boxH - 20
    const aspectTag = width === height ? '1:1' : (width > height ? '3:2' : '2:3')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="0 0 ${vw} ${vh}"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="oklch(0.28 0.08 ${accentHue})"/><stop offset="100%" stop-color="oklch(0.18 0.07 ${h2})"/></linearGradient></defs><rect width="${vw}" height="${vh}" fill="url(#bg)"/><circle cx="${cx}" cy="${cy}" r="${r1}" fill="oklch(0.68 0.14 ${accentHue})" fill-opacity="0.24"/><circle cx="${Math.round(cx - r1 * 0.2)}" cy="${Math.round(cy - r1 * 0.15)}" r="${r2}" fill="oklch(0.76 0.14 ${h2})" fill-opacity="0.32"/><rect x="20" y="${boxY}" width="${boxW}" height="${boxH}" rx="10" fill="oklch(0.14 0.02 250 / 0.80)"/><text x="36" y="${boxY + 36}" fill="oklch(0.96 0.01 250)" font-family="sans-serif" font-size="20" font-weight="700">${safe}</text><text x="36" y="${boxY + 66}" fill="oklch(0.78 0.12 245)" font-family="monospace" font-size="13">${aspectTag} · ${width}×${height} · #${seed}</text></svg>`
    return btoa(unescape(encodeURIComponent(svg)))
}

export async function createMockWorkbenchDataset(imageIndex: ImageIndexPort): Promise<MockWorkbenchDataset> {
    const nowIso = '2026-12-05T09:00:00.000Z'
    const defaultOutputRoot = 'E:/NAI_Blue_Mock'
    const mixedAspect = isMixedAspectMockEnabled()

    const folders: GenerationFolderDocument = {
        schemaVersion: 2,
        workspaceId: 'mock-workspace',
        revision: 1,
        folders: [
            {
                id: 'generation-folder-default',
                displayName: '기본 출력',
                pathSegment: '',
                parentId: null,
                rootDirectory: defaultOutputRoot,
                useAbsolutePath: true,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            },
            {
                id: 'folder-spring',
                displayName: '봄 화보',
                pathSegment: '봄 화보',
                parentId: 'generation-folder-default',
                rootDirectory: null,
                useAbsolutePath: false,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            },
            {
                id: 'folder-spring-outdoor',
                displayName: '야외 스냅',
                pathSegment: '야외 스냅',
                parentId: 'folder-spring',
                rootDirectory: null,
                useAbsolutePath: false,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            },
            {
                id: 'folder-studio',
                displayName: '실내 스튜디오',
                pathSegment: '실내 스튜디오',
                parentId: 'generation-folder-default',
                rootDirectory: null,
                useAbsolutePath: false,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            },
        ],
    }

    const presets: PromptPresetRecord[] = [
        {
            id: 'preset-watercolor',
            folder: '그림체',
            name: '수채화',
            prompt: 'watercolor (medium), soft light, delicate brushstrokes',
            uc: 'harsh shadows, thick outline',
            createdAt: nowIso,
            updatedAt: nowIso,
        },
        {
            id: 'preset-cel',
            folder: '그림체',
            name: '선명한 셀화',
            prompt: 'cel rendering, crisp lineart, vibrant palette',
            uc: 'muddy colors, painterly blur',
            createdAt: nowIso,
            updatedAt: nowIso,
        },
        {
            id: 'preset-bust',
            folder: '구도',
            name: '상반신',
            prompt: 'upper body, looking at viewer, shallow depth of field',
            uc: 'cropped head',
            createdAt: nowIso,
            updatedAt: nowIso,
        },
        {
            id: 'preset-sunset',
            folder: '조명',
            name: '노을 역광',
            prompt: 'golden hour, warm rim lighting, lens flare',
            uc: 'flat lighting',
            createdAt: nowIso,
            updatedAt: nowIso,
        },
    ]

    const makeCoverDataUrl = (label: string, hue: number, seed: number, w: number, h: number) =>
        `data:image/svg+xml;base64,${makeMockArtworkBase64(label, hue, seed, w, h)}`

    const characters: WorkbenchCharacterRecord[] = [
        {
            id: 'char-sora',
            folder: '주연',
            name: '소라',
            prompt: '1girl, silver hair, blue eyes, navy blazer, ribbon',
            uc: 'short hair, red eyes',
            flow: [{ kind: 'tag', text: '1girl, silver hair, blue eyes, navy blazer, ribbon' }],
            ucFlow: [{ kind: 'tag', text: 'short hair, red eyes' }],
            ucUnpacked: [],
            cover: mixedAspect ? makeCoverDataUrl('소라 · 2:3', 214, 5101, 832, 1216) : '',
            precise: false,
            preciseStrength: 1,
            refImages: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        },
        {
            id: 'char-haru',
            folder: '주연',
            name: '하루',
            prompt: '1boy, dark brown hair, amber eyes, white knit sweater',
            uc: 'beard, sunglasses',
            flow: [{ kind: 'tag', text: '1boy, dark brown hair, amber eyes, white knit sweater' }],
            ucFlow: [{ kind: 'tag', text: 'beard, sunglasses' }],
            ucUnpacked: [],
            cover: mixedAspect ? makeCoverDataUrl('하루 · 3:2', 32, 5102, 1216, 832) : '',
            precise: false,
            preciseStrength: 1,
            refImages: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        },
        ...(mixedAspect
            ? [
                {
                    id: 'char-mika',
                    folder: '주연',
                    name: '미카',
                    prompt: '1girl, bob cut, violet eyes, studio cardigan, headphones',
                    uc: 'long hair',
                    flow: [{ kind: 'tag' as const, text: '1girl, bob cut, violet eyes, studio cardigan, headphones' }],
                    ucFlow: [{ kind: 'tag' as const, text: 'long hair' }],
                    ucUnpacked: [],
                    cover: makeCoverDataUrl('미카 · 1:1', 276, 5103, 1024, 1024),
                    precise: false,
                    preciseStrength: 1,
                    refImages: [],
                    createdAt: nowIso,
                    updatedAt: nowIso,
                },
                {
                    id: 'char-ren',
                    folder: '주연',
                    name: '렌',
                    prompt: '1boy, black hair, silver glasses, trench coat',
                    uc: 'hat',
                    flow: [{ kind: 'tag' as const, text: '1boy, black hair, silver glasses, trench coat' }],
                    ucFlow: [{ kind: 'tag' as const, text: 'hat' }],
                    ucUnpacked: [],
                    cover: '',
                    precise: false,
                    preciseStrength: 1,
                    refImages: [],
                    createdAt: nowIso,
                    updatedAt: nowIso,
                },
            ]
            : []),
        {
            id: 'char-yuna',
            folder: '조연',
            name: '유나',
            prompt: '1girl, twin tails, emerald eyes, white summer dress',
            uc: 'dark clothes',
            flow: [{ kind: 'tag', text: '1girl, twin tails, emerald eyes, white summer dress' }],
            ucFlow: [{ kind: 'tag', text: 'dark clothes' }],
            ucUnpacked: [],
            cover: mixedAspect ? makeCoverDataUrl('유나 · 3:2', 148, 5104, 1216, 832) : '',
            precise: false,
            preciseStrength: 1,
            refImages: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        },
        ...(mixedAspect
            ? [
                {
                    id: 'char-hana',
                    folder: '조연',
                    name: '하나',
                    prompt: '1girl, auburn ponytail, warm smile, apron, bakery counter',
                    uc: 'frown',
                    flow: [{ kind: 'tag' as const, text: '1girl, auburn ponytail, warm smile, apron, bakery counter' }],
                    ucFlow: [{ kind: 'tag' as const, text: 'frown' }],
                    ucUnpacked: [],
                    cover: makeCoverDataUrl('하나 · 2:3', 16, 5105, 832, 1216),
                    precise: false,
                    preciseStrength: 1,
                    refImages: [],
                    createdAt: nowIso,
                    updatedAt: nowIso,
                },
                {
                    id: 'char-kai',
                    folder: '조연',
                    name: '카이',
                    prompt: '1boy, short blonde hair, hoodie, camera strap',
                    uc: 'suit',
                    flow: [{ kind: 'tag' as const, text: '1boy, short blonde hair, hoodie, camera strap' }],
                    ucFlow: [{ kind: 'tag' as const, text: 'suit' }],
                    ucUnpacked: [],
                    cover: '',
                    precise: false,
                    preciseStrength: 1,
                    refImages: [],
                    createdAt: nowIso,
                    updatedAt: nowIso,
                },
            ]
            : []),
    ]

    // Seed sample reference assets in memory so Step 4 shows realistic populated options in mock/ui-capture
    const preciseSvg = `data:image/svg+xml;base64,${makeMockArtworkBase64('캐릭터 기준화', 210, 4401)}`
    const vibeSvg = `data:image/svg+xml;base64,${makeMockArtworkBase64('수채화 분위기', 32, 4402)}`
    const i2iSvg = `data:image/svg+xml;base64,${makeMockArtworkBase64('러프 구도', 268, 4403)}`

    const [preciseAsset, vibeAsset, i2iAsset] = await Promise.all([
        putReferenceAsset({ dataUrl: preciseSvg, width: 832, height: 1216 }, { persistent: false }),
        putReferenceAsset({ dataUrl: vibeSvg, width: 832, height: 1216 }, { persistent: false }),
        putReferenceAsset({ dataUrl: i2iSvg, width: 832, height: 1216 }, { persistent: false }),
    ])
    const preEncodedKey = await putVibeEncoding(
        {
            assetId: vibeAsset.assetId,
            modelId: 'nai-diffusion-4-5-full',
            informationExtracted: 0.7,
            encodingBase64: btoa('mock-preencoded-vibe-v45'),
        },
        { persistent: false },
    )

    const sceneSpecs: Array<{
        readonly id: string
        readonly name: string
        readonly folderId: string
        readonly presetIds: readonly string[]
        readonly charIds: readonly string[]
        readonly tags: string
        readonly hue: number
        readonly shotCount: number
        readonly withRefs?: boolean
        readonly mixSize: readonly [number, number]
    }> = [
        { id: 'scene-1', name: '창가 오후 빛', folderId: 'folder-spring', presetIds: ['preset-watercolor', 'preset-bust', 'preset-sunset'], charIds: ['char-sora'], tags: 'sunlit window, floating dust, calm smile', hue: 214, shotCount: 4, withRefs: true, mixSize: [832, 1216] },
        { id: 'scene-2', name: '벚꽃길 산책', folderId: 'folder-spring-outdoor', presetIds: ['preset-watercolor', 'preset-sunset'], charIds: ['char-sora', 'char-haru'], tags: 'cherry blossom petals, riverside promenade', hue: 338, shotCount: 3, mixSize: [1216, 832] },
        { id: 'scene-3', name: '옥상 바람', folderId: 'folder-spring-outdoor', presetIds: ['preset-cel', 'preset-bust'], charIds: ['char-yuna'], tags: 'school rooftop, blue sky, fluttering scarf', hue: 196, shotCount: 2, mixSize: [1024, 1024] },
        { id: 'scene-4', name: '도서관 정오', folderId: 'folder-studio', presetIds: ['preset-watercolor'], charIds: ['char-sora'], tags: 'wooden bookshelves, open book, warm lamp', hue: 34, shotCount: 2, mixSize: [832, 1216] },
        { id: 'scene-5', name: '비 온 뒤 골목', folderId: 'folder-spring', presetIds: ['preset-cel', 'preset-sunset'], charIds: ['char-haru'], tags: 'wet pavement reflection, clear umbrella', hue: 240, shotCount: 1, mixSize: [1216, 832] },
        { id: 'scene-6', name: '아침 카페 창가', folderId: 'folder-studio', presetIds: ['preset-bust'], charIds: ['char-yuna'], tags: 'coffee cup, morning steam, wooden table', hue: 24, shotCount: 2, mixSize: [1024, 1024] },
        { id: 'scene-7', name: '해질녘 플랫폼', folderId: 'folder-spring', presetIds: ['preset-sunset'], charIds: ['char-sora'], tags: 'train station platform, amber sky', hue: 16, shotCount: 1, mixSize: [832, 1216] },
        { id: 'scene-8', name: '온실 유리 천장', folderId: 'folder-spring-outdoor', presetIds: ['preset-watercolor', 'preset-bust'], charIds: ['char-yuna'], tags: 'botanical greenhouse, dappled sunlight', hue: 148, shotCount: 2, mixSize: [1216, 832] },
        { id: 'scene-9', name: '작업실 스케치북', folderId: 'folder-studio', presetIds: ['preset-cel'], charIds: ['char-haru'], tags: 'art studio, easel, scattered pencils', hue: 276, shotCount: 1, mixSize: [1024, 1024] },
        { id: 'scene-10', name: '호숫가 벤치', folderId: 'folder-spring', presetIds: ['preset-watercolor'], charIds: ['char-sora'], tags: 'calm lake, distant mountains, soft breeze', hue: 190, shotCount: 1, mixSize: [832, 1216] },
    ]

    const scenes: Record<string, SceneWorkbenchRecord> = {}
    const sceneMeta: Record<string, MockSceneMeta> = {}

    let shotCounter = 1
    for (const spec of sceneSpecs) {
        const [shotWidth, shotHeight] = mixedAspect ? spec.mixSize : [832, 1216]
        const parts = createDefaultWorkbenchParts(spec.withRefs
            ? {
                size: { width: shotWidth, height: shotHeight },
                settings: {
                    model: 'nai-diffusion-4-5-full',
                    mode: 'anime',
                    quality: 'standard',
                    ucPreset: 'heavy',
                    steps: 23,
                    guidance: 5,
                },
                refs: {
                    precise: true,
                    preciseStrength: 0.85,
                    preciseImages: [{
                        id: 'ref-precise-1',
                        name: 'sora_sheet.png',
                        assetId: preciseAsset.assetId,
                        enabled: true,
                        width: 832,
                        height: 1216,
                        thumbnail: preciseSvg,
                        referenceType: 'character&style',
                        preferSameOutfit: true,
                        strength: 0.85,
                        fidelity: 0.9,
                    }],
                    vibe: true,
                    vibeStrength: 0.6,
                    vibeNormalizeStrength: true,
                    vibeImages: [
                        {
                            id: 'ref-vibe-1',
                            name: 'watercolor_soft.naiv4vibe',
                            assetId: vibeAsset.assetId,
                            enabled: true,
                            width: 832,
                            height: 1216,
                            thumbnail: vibeSvg,
                            strength: 0.6,
                            informationExtracted: 0.7,
                            encodedKeys: [preEncodedKey],
                        },
                        {
                            id: 'ref-vibe-2',
                            name: 'sunlit_palette.png',
                            assetId: preciseAsset.assetId,
                            enabled: true,
                            width: 832,
                            height: 1216,
                            thumbnail: preciseSvg,
                            strength: 0.5,
                            informationExtracted: 0.8,
                            encodedKeys: [],
                        },
                    ],
                    i2i: true,
                    i2iStrength: 0.65,
                    i2iNoise: 0.08,
                    i2iImages: [{
                        id: 'ref-i2i-1',
                        name: 'rough_layout.png',
                        assetId: i2iAsset.assetId,
                        enabled: true,
                        width: 832,
                        height: 1216,
                        thumbnail: i2iSvg,
                    }],
                },
            }
            : { size: { width: shotWidth, height: shotHeight } })

        scenes[spec.id] = {
            sceneId: spec.id,
            presetId: 'mock-preset',
            flow: [
                { kind: 'base' },
                ...spec.presetIds.map(presetId => ({ kind: 'preset' as const, presetId })),
                { kind: 'tag', text: spec.tags },
            ],
            ucFlow: [
                { kind: 'globalUc' },
                ...spec.presetIds.map(presetId => ({ kind: 'preset' as const, presetId })),
            ],
            baseUnpacked: false,
            globalUcUnpacked: false,
            ucUnpacked: [],
            prompt: spec.tags,
            uc: '',
            characterIds: [...spec.charIds],
            positions: spec.charIds.length > 1
                ? { [spec.charIds[0]]: 'B3', [spec.charIds[1]]: 'D3' }
                : { [spec.charIds[0]]: 'C3' },
            own: parts,
            syncedDocumentRevision: 1,
            updatedAt: nowIso,
        }
        sceneMeta[spec.id] = {
            id: spec.id,
            name: spec.name,
            folderId: spec.folderId,
            presetId: 'mock-preset',
            createdAt: nowIso,
        }

        for (let s = 0; s < spec.shotCount; s++) {
            const seed = 8842100 + shotCounter * 137
            const createdMs = Date.parse(nowIso) - (40 - shotCounter) * 60_000
            const base64 = makeMockArtworkBase64(`${spec.name} #${s + 1}`, (spec.hue + s * 14) % 360, seed, shotWidth, shotHeight)
            const fileName = `${spec.id}_${s + 1}.png`
            await imageIndex.ingestGeneratedImage({
                id: `mock-img-${spec.id}-${s + 1}`,
                folderId: spec.folderId,
                sceneIds: [spec.id],
                fileName,
                filePath: `${defaultOutputRoot}/${spec.folderId}/${fileName}`,
                fileSize: base64.length,
                mtimeMs: createdMs,
                createdAt: createdMs,
                width: shotWidth,
                height: shotHeight,
                format: 'svg+xml',
                contentSha256: `sha256:mock-${spec.id}-${s + 1}`,
                seed,
                model: 'nai-diffusion-4-5-full',
                prompt: `highres, finely detailed eyes, ${spec.tags}`,
                negativePrompt: 'lowres, bad hands',
                parsedParamsJson: JSON.stringify({
                    model: 'nai-diffusion-4-5-full',
                    width: shotWidth,
                    height: shotHeight,
                    steps: 23,
                    cfgScale: 5,
                    cfgRescale: 0,
                    sampler: 'k_euler_ancestral',
                    noiseSchedule: 'karras',
                    variety: false,
                    qualityPreset: 'standard',
                    promptMode: 'anime',
                    transparentBackground: false,
                    ucPreset: 'heavy',
                    seed,
                }),
                rawFormat: 'png',
                source: 'generated',
                productionRunId: null,
                productionJobKey: null,
                excluded: false,
                seen: true,
                favorite: false,
                sidecarPath: null,
                artifactId: `mock-art-${spec.id}-${s + 1}`,
                sourceJobId: null,
            }, base64)
            shotCounter += 1
        }
    }

    const state: WorkbenchStateDocument = {
        ...createDefaultWorkbenchState(nowIso),
        base: 'highres, finely detailed eyes',
        uc: 'lowres, bad hands',
        shared: scenes['scene-1'].own,
        pins: ['settings'],
        registeredFolderIds: ['generation-folder-default', 'folder-spring', 'folder-spring-outdoor', 'folder-studio'],
        activeFolderId: 'generation-folder-default',
        activeSceneId: 'scene-1',
        galleryCols: 4,
    }

    return {
        state,
        scenes,
        sceneMeta,
        presets,
        characters,
        folders,
        defaultOutputRoot,
    }
}
