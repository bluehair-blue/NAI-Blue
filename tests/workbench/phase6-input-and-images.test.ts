import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
    applyTagSuggestionAtCaret,
    extractTagFragmentAtCaret,
    FastTagIndex,
    mergeLocalAndRemoteSuggestions,
    type RawTagEntry,
} from '@/domain/autocomplete/tag-index'
import { buildRenamePlan } from '@/domain/image-index/rename-template'
import { computeSceneTokenBreakdown } from '@/domain/tokenizer/breakdown'
import { resolveModelTokenSpec } from '@/domain/tokenizer/types'
import {
    convertMetadataToPromptPreset,
    convertMetadataToWorkbenchCharacters,
    convertMetadataToWorkbenchScene,
} from '@/domain/workbench/metadata-converter'
import { tokenizePromptSyntax } from '@/domain/workbench/prompt-syntax-highlight'
import { createDefaultWorkbenchParts, createDefaultWorkbenchState, type SceneWorkbenchRecord } from '@/domain/workbench/types'
import {
    IMAGE_CONTEXT_MENU_ITEMS,
    isImageContextActionDisabled,
    type ImageContextMenuTarget,
} from '@/components/images/ImageContextMenu'
import {
    detectImageContainerFormat,
    extractImageHeaderDimensions,
    injectPngPortableMetadata,
    injectWebPPortableMetadata,
} from '@/lib/image-metadata-transfer'
import { parseNAIMetadata } from '@/lib/metadata-parser'
import { createTagAutocompleteService } from '@/services/autocomplete/tag-autocomplete-service'
import { assessPromptLengths, assessPromptLengthsWithTokenizer } from '@/services/guidance/prompt-length-assessment'
import { setTokenizerTestEngines } from '@/services/tokenizer/tokenizer-runtime'
import {
    importImagesToFolder,
    isAbsoluteDiskPath,
    prepareImportedImageBytes,
} from '@/services/workbench/image-import-service'
import { loadTestTokenizers } from '../helpers/load-tokenizers'

// Minimal valid 1x1 transparent PNG (67 bytes)
const MINIMAL_1X1_PNG = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00,
    0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc, 0x33, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
])

// Minimal valid 1x1 lossless VP8L WebP (28 bytes)
const MINIMAL_1X1_WEBP = Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x08, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
    0x00, 0x88, 0x88, 0x08,
])

function sha256Hex(bytes: Uint8Array): string {
    return crypto.createHash('sha256').update(bytes).digest('hex')
}

describe('Phase 6 — Real Tokenizers (Qwen 3.5 & T5) 20/20 Official Web Parity', () => {
    const { t5, qwen35 } = loadTestTokenizers()
    const fixtureDoc = JSON.parse(
        fs.readFileSync(
            path.resolve(process.cwd(), 'tests/fixtures/tokenizer/official-web-token-samples.json'),
            'utf8',
        ),
    ) as {
        readonly limits: Record<string, { readonly maxCount: number; readonly emptyQualityStandardCount: number; readonly emptyQualityNoneCount: number }>
        readonly samples: ReadonlyArray<{
            readonly id: number
            readonly prompt: string
            readonly v5Curated: number
            readonly v5FullMedium: number
            readonly v5FullHigh: number | null
            readonly v45Full: number
            readonly v4Full: number
        }>
    }

    it('matches all 20/20 official web samples for Qwen 3.5 (V5) and T5 (V4 / V4.5)', () => {
        for (const sample of fixtureDoc.samples) {
            const qRes = qwen35.encode(sample.prompt)
            const tRes = t5.encode(sample.prompt)
            expect(qRes.count, `Qwen 3.5 sample #${sample.id}: ${sample.prompt}`).toBe(sample.v5Curated)
            expect(qRes.count, `Qwen 3.5 Medium sample #${sample.id}`).toBe(sample.v5FullMedium)
            if (sample.v5FullHigh !== null) {
                expect(qRes.count, `Qwen 3.5 High sample #${sample.id}`).toBe(sample.v5FullHigh)
            }
            expect(tRes.count, `T5 V4.5 sample #${sample.id}: ${sample.prompt}`).toBe(sample.v45Full)
            expect(tRes.count, `T5 V4 sample #${sample.id}: ${sample.prompt}`).toBe(sample.v4Full)
        }
    })

    it('matches single-source model capability limits and empty Quality Standard token counts', () => {
        expect(resolveModelTokenSpec('nai-diffusion-5-curated').maxTokens).toBe(703)
        expect(resolveModelTokenSpec('nai-diffusion-5-full').maxTokens).toBe(1471)
        expect(resolveModelTokenSpec('nai-diffusion-5-full-medium').maxTokens).toBe(1471)
        expect(resolveModelTokenSpec('nai-diffusion-4-5-full').maxTokens).toBe(512)
        expect(resolveModelTokenSpec('unknown-model-xyz').supported).toBe(false)
        expect(qwen35.encode('very aesthetic, masterpiece, no text').count).toBe(7)
    })

    it('reconciles scene token breakdown parts to exact total wire count and fails closed on engine mismatch', () => {
        const baseState = createDefaultWorkbenchState()
        const state = {
            ...baseState,
            shared: {
                ...baseState.shared,
                settings: {
                    ...baseState.shared.settings,
                    model: 'nai-diffusion-5-full',
                },
            },
            base: 'masterpiece, best quality',
            uc: 'lowres, blurry',
        }
        const scene: SceneWorkbenchRecord = {
            sceneId: 's1',
            presetId: 'p1',
            flow: [{ kind: 'base' }, { kind: 'tag', text: '1girl, ||red dress|blue dress||, smile' }],
            ucFlow: [{ kind: 'globalUc' }, { kind: 'tag', text: 'bad hands' }],
            baseUnpacked: false,
            globalUcUnpacked: false,
            ucUnpacked: [],
            prompt: '1girl, ||red dress|blue dress||, smile',
            uc: 'bad hands',
            characterIds: [],
            positions: {},
            own: createDefaultWorkbenchParts(),
            syncedDocumentRevision: 1,
            updatedAt: new Date().toISOString(),
        }

        const bd = computeSceneTokenBreakdown({
            state,
            scene,
            presets: [],
            characters: [],
            engine: qwen35,
        })
        const sumParts = bd.prompt.parts.reduce((acc, p) => acc + p.tokens, 0)
        expect(sumParts).toBe(bd.prompt.totalTokens)
        expect(bd.prompt.hasRandomizer).toBe(true)
        expect(bd.prompt.classification).toBe('estimated')
        expect(bd.uc.parts.reduce((acc, p) => acc + p.tokens, 0)).toBe(bd.uc.totalTokens)
        expect(bd.uc.classification).toBe('exact')

        // Mismatched engine (T5 on V5 model) must fail closed rather than report exact
        const mismatched = computeSceneTokenBreakdown({
            state,
            scene,
            presets: [],
            characters: [],
            engine: t5,
        })
        expect(mismatched.prompt.classification).toBe('unavailable')
    })

    it('upgrades prompt-length-assessment to exact tokenizer counts while failing closed for unknown models', async () => {
        setTokenizerTestEngines({ t5, qwen35 })
        try {
            const exact = await assessPromptLengthsWithTokenizer({
                model: 'nai-diffusion-5-full',
                positivePrompt: '1girl, solo, blue hair',
                negativePrompt: 'blurry',
                characters: [],
                qualityToggle: false,
                ucPreset: 4,
            })
            expect(exact.classification).toBe('exact')
            expect(exact.tokenCount).toBe(qwen35.encode('1girl, solo, blue hair').count)
            expect(exact.contextLimitTokens).toBe(1471)
            expect(exact.safetyMarginTokens).toBe(1471 - exact.tokenCount!)

            const unknown = assessPromptLengths({
                model: 'nonexistent-model',
                positivePrompt: '1girl',
                negativePrompt: '',
                characters: [],
                qualityToggle: false,
                ucPreset: 4,
            })
            expect(unknown.classification).toBe('unavailable')
            expect(unknown.reason).toBe('UNSUPPORTED_MODEL')
        } finally {
            setTokenizerTestEngines(null)
        }
    })
})

describe('Phase 6 — Off-Thread Tag Autocomplete, 2x (600k) Latency, and Remote Gate', () => {
    it('supports NovelAI renamed tags, caret extraction, and fast search on 600k (2x) tags', () => {
        const sampleEntries: RawTagEntry[] = [
            { label: 'v', value: 'v', count: 500000, type: 'general' },
            { label: '1girl', value: '1girl', count: 5000000, type: 'general' },
            { label: 'blue hair', value: 'blue hair', count: 1200000, type: 'general' },
            { label: 'blue eyes', value: 'blue eyes', count: 1400000, type: 'general' },
        ]
        // Expand to 600,000 synthetic tags (2x the 300k production tag file)
        const synthetic600k: RawTagEntry[] = [...sampleEntries]
        for (let i = 0; i < 600_000; i += 1) {
            const prefix = i % 3 === 0 ? 'alpha' : i % 3 === 1 ? 'crimson' : 'velvet'
            synthetic600k.push({
                label: `${prefix}_tag_${i}`,
                value: `${prefix} tag ${i}`,
                count: 600_000 - i,
                type: 'general',
            })
        }

        const idx = new FastTagIndex(synthetic600k)
        expect(idx.size).toBeGreaterThanOrEqual(600_000)

        // Renamed tag lookup (`v` -> `peace sign`)
        const renamedHits = idx.search('v', 5)
        expect(renamedHits.some(h => h.value === 'peace sign')).toBe(true)

        // Latency benchmark across exact, prefix, and substring queries (< 30ms desktop budget)
        const queries = ['1girl', 'blue', 'crimson_tag_1', 'velvet_tag_9', 'tag_42']
        const start = performance.now()
        for (const q of queries) {
            const hits = idx.search(q, 12)
            expect(hits.length).toBeGreaterThan(0)
        }
        const avgMs = (performance.now() - start) / queries.length
        expect(avgMs).toBeLessThan(30)
    })

    it('makes ZERO remote calls when remoteTagAutocompleteEnabled is false or offline, and appends remote strictly below local', async () => {
        const localIdx = new FastTagIndex([
            { label: 'blue hair', value: 'blue hair', count: 1000, type: 'general' },
            { label: 'blue eyes', value: 'blue eyes', count: 900, type: 'general' },
        ])
        const fetchSpy = vi.fn().mockResolvedValue([
            { tag: 'blue_hair', count: 9999 }, // duplicate of local (underscore form)
            { tag: 'blue_sky', count: 5000 },  // new remote suggestion
        ])

        // 1. Disabled -> 0 network calls
        const disabledSvc = createTagAutocompleteService({
            localIndexOverride: localIdx,
            isRemoteEnabled: () => false,
            isOnline: () => true,
            fetchRemote: fetchSpy,
        })
        expect(await disabledSvc.searchRemote!('blue', { model: 'nai-diffusion-5-full' })).toEqual([])
        expect(fetchSpy).toHaveBeenCalledTimes(0)

        // 2. Offline -> 0 network calls
        const offlineSvc = createTagAutocompleteService({
            localIndexOverride: localIdx,
            isRemoteEnabled: () => true,
            isOnline: () => false,
            fetchRemote: fetchSpy,
        })
        expect(await offlineSvc.searchRemote!('blue', { model: 'nai-diffusion-5-full' })).toEqual([])
        expect(fetchSpy).toHaveBeenCalledTimes(0)

        // 3. Enabled & online -> remote appended strictly below local without reordering local
        const enabledSvc = createTagAutocompleteService({
            localIndexOverride: localIdx,
            isRemoteEnabled: () => true,
            isOnline: () => true,
            fetchRemote: fetchSpy,
        })
        const local = await enabledSvc.searchLocal('blue', 12)
        const remote = await enabledSvc.searchRemote!('blue', { model: 'nai-diffusion-5-full' })
        expect(fetchSpy).toHaveBeenCalledTimes(1)

        const merged = mergeLocalAndRemoteSuggestions(local, remote)
        expect(merged.slice(0, local.length)).toEqual(local)
        expect(merged.length).toBe(local.length + 1)
        expect(merged[merged.length - 1]).toMatchObject({ value: 'blue_sky', source: 'remote' })
    })

    it('extracts & replaces caret fragments cleanly inside weight prefixes', () => {
        const text = '1girl, 1.2::blu'
        const ctx = extractTagFragmentAtCaret(text, text.length)
        expect(ctx).not.toBeNull()
        expect(ctx?.query).toBe('blu')
        const applied = applyTagSuggestionAtCaret(text, ctx!, 'blue hair', true)
        expect(applied.nextText).toBe('1girl, 1.2::blue hair, ')
    })
})

describe('Phase 6 — Weight Syntax Highlighting (Lossless Backdrop Mirror)', () => {
    it('tokenizes weights, braces, brackets, comments, and randomizers losslessly', () => {
        const prompt = '# comment line\n{{masterpiece}}, [blurry], 1.4::cinematic lighting::, -0.8::feet::, ||red|blue||, 1::neutral::, 한글 태그'
        const spans = tokenizePromptSyntax(prompt)
        expect(spans.map(s => s.text).join('')).toBe(prompt)
        expect(spans.some(s => s.kind === 'comment' && s.text === '# comment line')).toBe(true)
        expect(spans.some(s => s.kind === 'weight-up' && s.text.includes('masterpiece'))).toBe(true)
        expect(spans.some(s => s.kind === 'weight-up' && s.text.includes('cinematic lighting'))).toBe(true)
        expect(spans.some(s => s.kind === 'weight-down' && s.text.includes('blurry'))).toBe(true)
        expect(spans.some(s => s.kind === 'weight-down' && s.text.includes('feet'))).toBe(true)
        expect(spans.some(s => s.kind === 'randomizer' && s.text === 'red|blue')).toBe(true)
        expect(spans.some(s => s.kind === 'weight-neutral' && s.text === 'neutral')).toBe(true)
    })

    it('highlights leading # lines as Markdown headings on V5 while keeping comment styling by default', () => {
        const prompt = '# character appearance\n## hair style\n- front hair: parted bangs,'
        const v5Spans = tokenizePromptSyntax(prompt, { preserveMarkdownHeadings: true })
        expect(v5Spans.map(s => s.text).join('')).toBe(prompt)
        expect(v5Spans.some(s => s.kind === 'heading' && s.text === '# character appearance')).toBe(true)
        expect(v5Spans.some(s => s.kind === 'heading' && s.text === '## hair style')).toBe(true)
        expect(v5Spans.some(s => s.kind === 'comment')).toBe(false)

        const v4Spans = tokenizePromptSyntax(prompt)
        expect(v4Spans.map(s => s.text).join('')).toBe(prompt)
        expect(v4Spans.some(s => s.kind === 'comment' && s.text === '# character appearance')).toBe(true)
        expect(v4Spans.some(s => s.kind === 'heading')).toBe(false)
    })
})

describe('Phase 6 — Unified 11-Item Context Menu & Rename Template Planner', () => {
    it('defines the exact 11 shared menu items and enforces disabled rules', () => {
        expect(IMAGE_CONTEXT_MENU_ITEMS).toHaveLength(11)
        expect(IMAGE_CONTEXT_MENU_ITEMS.map(i => i.label)).toEqual([
            '스마트 툴로 보내기',
            '씬으로 저장',
            '프리셋으로 저장',
            '캐릭터로 저장',
            '이 설정으로 편집',
            '이 시드 적용',
            '이름 변경',
            '이동',
            '폴더 열기',
            '이미지 정보',
            '휴지통',
        ])

        const noMetaTarget: ImageContextMenuTarget = {
            anchorImageId: 'img-1',
            selectedImageIds: ['img-1'],
            hasMetadata: false,
            hasSeed: false,
            canOpenFolder: false,
            x: 0,
            y: 0,
        }
        expect(isImageContextActionDisabled('saveAsScene', noMetaTarget).disabled).toBe(true)
        expect(isImageContextActionDisabled('applySeed', noMetaTarget).disabled).toBe(true)
        expect(isImageContextActionDisabled('openFolder', noMetaTarget).disabled).toBe(true)
        expect(isImageContextActionDisabled('sendToTools', noMetaTarget).disabled).toBe(false)
        expect(isImageContextActionDisabled('trash', noMetaTarget).disabled).toBe(false)
    })

    it('plans batch template renames and blocks invalid names or case-insensitive collisions', () => {
        const localNoon = new Date(2026, 11, 5, 12, 0, 0).getTime()
        const items = [
            { id: '1', fileName: 'shot_a.png', createdAt: localNoon, mtimeMs: 0, seed: 12345 },
            { id: '2', fileName: 'shot_b.png', createdAt: localNoon, mtimeMs: 0, seed: null },
        ]
        const okPlan = buildRenamePlan({
            items,
            mode: 'template',
            template: '{datetime:YYYYMMDD}_{seed}_{index:000}',
            startNumber: 1,
        })
        expect(okPlan.valid).toBe(true)
        expect(okPlan.specs[0].newFileName).toBe('20261205_12345_001.png')
        expect(okPlan.specs[1].newFileName).toBe('20261205_noseed_002.png')

        // Duplicate collision inside batch
        const dupPlan = buildRenamePlan({
            items,
            mode: 'template',
            template: 'same_name',
        })
        expect(dupPlan.valid).toBe(false)
        expect(dupPlan.errorCount).toBe(2)

        // Windows reserved name blocked
        const reservedPlan = buildRenamePlan({
            items: [items[0]],
            mode: 'single',
            singleBaseName: 'CON',
        })
        expect(reservedPlan.valid).toBe(false)

        // Existing sibling collision blocked (case-insensitive)
        const siblingPlan = buildRenamePlan({
            items: [items[0]],
            mode: 'single',
            singleBaseName: 'EXISTING_FILE',
            existingSiblingNames: ['existing_file.png'],
        })
        expect(siblingPlan.valid).toBe(false)
    })
})

describe('Phase 6 — Metadata-Preserving Format Conversion (PNG <-> WebP) & Original Safety', () => {
    it('preserves full NovelAI metadata including Korean UTF-8 across PNG -> WebP -> PNG without modifying source bytes', async () => {
        const commentJson = JSON.stringify({
            prompt: '1girl, blue hair, 한글 프롬프트 테스트',
            uc: 'lowres, bad hands',
            steps: 28,
            scale: 6.5,
            seed: 987654321,
            sampler: 'k_euler_ancestral',
            noise_schedule: 'karras',
            width: 832,
            height: 1216,
        })
        const sourcePng = injectPngPortableMetadata(MINIMAL_1X1_PNG, [
            { keyword: 'Software', value: 'NovelAI' },
            { keyword: 'Source', value: 'NovelAI Diffusion V4.5 4BDE2A90' },
            { keyword: 'Description', value: '1girl, blue hair, 한글 프롬프트 테스트' },
            { keyword: 'Comment', value: commentJson },
        ])
        const originalHash = sha256Hex(sourcePng)

        const mockTranscode = async (_bytes: Uint8Array, target: 'png' | 'webp') => ({
            bytes: target === 'webp' ? MINIMAL_1X1_WEBP.slice() : MINIMAL_1X1_PNG.slice(),
            width: 832,
            height: 1216,
        })

        // 1. PNG -> WebP (preserveMetadata: true)
        const toWebp = await prepareImportedImageBytes({
            sourceFileName: 'sample_korean.png',
            sourceBytes: sourcePng,
            targetFormat: 'webp',
            preserveMetadata: true,
            transcode: mockTranscode,
        })
        // Original source buffer strictly untouched
        expect(sha256Hex(sourcePng)).toBe(originalHash)
        expect(detectImageContainerFormat(toWebp.bytes)).toBe('webp')
        expect(toWebp.fileName).toBe('sample_korean.webp')

        const parsedFromWebp = await parseNAIMetadata(toWebp.bytes)
        expect(parsedFromWebp?.prompt).toContain('한글 프롬프트 테스트')
        expect(parsedFromWebp?.negativePrompt).toBe('lowres, bad hands')
        expect(parsedFromWebp?.seed).toBe(987654321)
        expect(parsedFromWebp?.steps).toBe(28)

        // 2. WebP -> PNG (preserveMetadata: true) -> UTF-8 iTXt round-trip
        const backToPng = await prepareImportedImageBytes({
            sourceFileName: 'sample_korean.webp',
            sourceBytes: toWebp.bytes,
            targetFormat: 'png',
            preserveMetadata: true,
            transcode: mockTranscode,
        })
        expect(detectImageContainerFormat(backToPng.bytes)).toBe('png')
        const parsedFromPng = await parseNAIMetadata(backToPng.bytes)
        expect(parsedFromPng?.prompt).toContain('한글 프롬프트 테스트')
        expect(parsedFromPng?.seed).toBe(987654321)

        // 3. Keep format + preserveMetadata: false strips metadata cleanly
        const strippedPng = await prepareImportedImageBytes({
            sourceFileName: 'sample_korean.png',
            sourceBytes: sourcePng,
            targetFormat: 'keep',
            preserveMetadata: false,
            transcode: mockTranscode,
        })
        expect(await parseNAIMetadata(strippedPng.bytes)).toBeNull()

        const strippedWebp = await prepareImportedImageBytes({
            sourceFileName: 'sample_korean.webp',
            sourceBytes: injectWebPPortableMetadata(MINIMAL_1X1_WEBP, [{ keyword: 'Comment', value: commentJson }]),
            targetFormat: 'keep',
            preserveMetadata: false,
            transcode: mockTranscode,
        })
        expect(await parseNAIMetadata(strippedWebp.bytes)).toBeNull()

        // 4. JPEG + keep + preserveMetadata: false -> emits true .png extension & format (never PNG bytes in .jpg)
        const fakeJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
        const strippedJpeg = await prepareImportedImageBytes({
            sourceFileName: 'CON.jpg',
            sourceBytes: fakeJpeg,
            targetFormat: 'keep',
            preserveMetadata: false,
            transcode: mockTranscode,
        })
        expect(strippedJpeg.format).toBe('png')
        expect(strippedJpeg.fileName).toBe('imported_image.png')
        expect(detectImageContainerFormat(strippedJpeg.bytes)).toBe('png')

        // 5. Header dimension extraction works on metadata-less PNG and WebP
        expect(extractImageHeaderDimensions(MINIMAL_1X1_PNG)).toEqual({ width: 1, height: 1 })
        expect(extractImageHeaderDimensions(MINIMAL_1X1_WEBP)).toEqual({ width: 1, height: 1 })
    })

    it('fails closed on folder inspection error and never overwrites existing files during importImagesToFolder', async () => {
        const file = new File([MINIMAL_1X1_PNG], 'existing.png', { type: 'image/png' })
        const writeSpy = vi.fn(async () => undefined)

        // Fail closed when listFileNames throws
        const aborted = await importImagesToFolder({
            files: [file],
            targetFormat: 'keep',
            preserveMetadata: true,
            targetFolderId: 'f1',
            targetFolderPath: 'E:/out',
            imageIndex: null,
            writer: {
                writeBytes: writeSpy,
                listFileNames: async () => { throw new Error('EACCES') },
            },
        })
        expect(aborted.importedCount).toBe(0)
        expect(aborted.failedCount).toBe(1)
        expect(writeSpy).not.toHaveBeenCalled()

        // Collision avoidance via listFileNames + exists check never overwrites existing.png
        const writtenPaths: string[] = []
        const ok = await importImagesToFolder({
            files: [file],
            targetFormat: 'keep',
            preserveMetadata: true,
            targetFolderId: 'f1',
            targetFolderPath: 'E:/out',
            imageIndex: null,
            writer: {
                writeBytes: async (p) => { writtenPaths.push(p) },
                listFileNames: async () => ['existing.png'],
                exists: async (p) => p.endsWith('existing.png') || p.endsWith('existing_1.png'),
            },
        })
        expect(ok.importedCount).toBe(1)
        expect(writtenPaths[0]).toMatch(/existing_2\.png$/)
    })

    it('classifies Windows drive, UNC, extended-length, POSIX, and URI paths as absolute and resolves indexed paths before writing', async () => {
        expect(isAbsoluteDiskPath('C:\\Users\\test\\img.png')).toBe(true)
        expect(isAbsoluteDiskPath('E:/out/img.png')).toBe(true)
        expect(isAbsoluteDiskPath('\\\\server\\share\\NAI_Blue')).toBe(true)
        expect(isAbsoluteDiskPath('\\\\?\\C:\\long\\path')).toBe(true)
        expect(isAbsoluteDiskPath('/data/user/0/blue.bluehair.naiblue/NAI_Blue_Output')).toBe(true)
        expect(isAbsoluteDiskPath('content://media/external/images/media/42')).toBe(true)
        expect(isAbsoluteDiskPath('NAI_Blue_Scene/NAI_Blue_Output')).toBe(false)
        expect(isAbsoluteDiskPath('NAI_Blue_Output')).toBe(false)

        const file = new File([MINIMAL_1X1_PNG], 'shot.png', { type: 'image/png' })
        const events: string[] = []

        // If resolveIndexedPath fails, neither ensureDir nor writeBytes is called (no orphan files or empty dirs).
        const failed = await importImagesToFolder({
            files: [file],
            targetFormat: 'keep',
            preserveMetadata: true,
            targetFolderId: 'f1',
            targetFolderPath: 'NAI_Blue_Scene/NAI_Blue_Output',
            imageIndex: null,
            writer: {
                listFileNames: async () => [],
                resolveIndexedPath: async () => { throw new Error('root unavailable') },
                ensureDir: async () => { events.push('ensureDir') },
                writeBytes: async () => { events.push('writeBytes') },
            },
        })
        expect(failed.importedCount).toBe(0)
        expect(failed.failedCount).toBe(1)
        expect(events).toEqual([])

        // Happy path: resolveIndexedPath -> ensureDir -> writeBytes and returns absolute indexed path.
        const ok = await importImagesToFolder({
            files: [file],
            targetFormat: 'keep',
            preserveMetadata: true,
            targetFolderId: 'f1',
            targetFolderPath: 'NAI_Blue_Scene/NAI_Blue_Output',
            imageIndex: null,
            writer: {
                listFileNames: async () => [],
                resolveIndexedPath: async (rel) => {
                    events.push('resolveIndexedPath')
                    return `/data/user/0/blue.bluehair.naiblue/${rel}`
                },
                ensureDir: async (dir) => { events.push(`ensureDir:${dir}`) },
                writeBytes: async (rel) => { events.push(`writeBytes:${rel}`) },
            },
        })
        expect(ok.importedCount).toBe(1)
        expect(ok.importedPaths).toEqual(['/data/user/0/blue.bluehair.naiblue/NAI_Blue_Scene/NAI_Blue_Output/shot.png'])
        expect(events).toEqual([
            'resolveIndexedPath',
            'ensureDir:NAI_Blue_Scene/NAI_Blue_Output',
            'writeBytes:NAI_Blue_Scene/NAI_Blue_Output/shot.png',
        ])
    })

    it('converts parsed metadata from real golden fixtures into Scene, Preset, and Character', async () => {
        const goldenDir = path.resolve(process.cwd(), 'tests/fixtures/metadata-golden')
        expect(fs.existsSync(goldenDir)).toBe(true)
        const pngs = fs.readdirSync(goldenDir).filter(f => f.endsWith('.png') || f.endsWith('.webp')).slice(0, 6)
        expect(pngs.length).toBeGreaterThan(0)

        let convertedCount = 0
        for (const file of pngs) {
            const bytes = fs.readFileSync(path.join(goldenDir, file))
            const meta = await parseNAIMetadata(bytes)
            if (!meta || !meta.prompt) continue
            const scene = convertMetadataToWorkbenchScene(meta, {
                sceneId: 'sc-test',
                presetId: 'pr-test',
                name: file,
            })
            expect(scene.workbench.prompt.length).toBeGreaterThan(0)
            const preset = convertMetadataToPromptPreset(meta, { id: 'p-1', name: file })
            expect(preset.prompt.length).toBeGreaterThan(0)
            const chars = convertMetadataToWorkbenchCharacters(meta, { idPrefix: 'c', namePrefix: file })
            expect(chars.length).toBeGreaterThan(0)
            convertedCount += 1
        }
        expect(convertedCount).toBeGreaterThan(0)
    })
})
