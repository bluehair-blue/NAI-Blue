import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseNAIMetadata, toMetadataConvertInput } from '@/lib/metadata-parser'
import {
    convertMetadataToPromptPreset,
    convertMetadataToWorkbenchCharacters,
    convertMetadataToWorkbenchScene,
} from '@/domain/workbench/metadata-converter'
import {
    computePageForItemRank,
    resolveAnchorImageId,
    resolveGalleryPageSize,
    resolveThumbTierForView,
} from '@/domain/image-index/pagination'
import { MemoryImageIndexAdapter } from '@/adapters/image-index/memory-image-index'
import { migrateLegacyImageRecordsToIndex } from '@/application/image-index/migrate-image-index'
import {
    buildBatchRenameSpecs,
    recoverImageFileOperationsOnStartup,
    relocateFolderSafely,
} from '@/application/image-index/file-operations'
import {
    applyGenerationFolderChanges,
    type FolderOccupancyResult,
} from '@/application/folder/apply-folder-changes'
import { planGenerationFolderChanges } from '@/application/folder/plan-folder-changes'
import type { SceneDocument, SceneRepositoryPort } from '@/application/scene/scene-repository'
import type { ArtifactRecord } from '@/domain/organizer/types'
import { DEFAULT_GENERATION_FOLDER_ID, type GenerationFolderDocument } from '@/domain/generation-folders'

const GOLDEN_DIR = path.resolve('tests/fixtures/metadata-golden')

interface GoldenEntry {
    file: string
    expected: {
        parsed: boolean
        prompt?: string
        negativePrompt?: string
        seed?: number
        steps?: number
        cfgScale?: number
        sampler?: string
        scheduler?: string
        width?: number
        height?: number
        useCoords?: boolean
        characterCount?: number
        strength?: number
        noise?: number
        hasVibeTransfer?: boolean
        promptPartsBase?: string
        promptPartsAdditional?: string
        exifOrientation?: number
        source?: string
        corrupt?: boolean
    }
}

describe('Phase 4 shared golden metadata fixture parity (TS <-> Rust)', () => {
    const manifest = JSON.parse(
        readFileSync(path.join(GOLDEN_DIR, 'manifest.json'), 'utf8'),
    ) as GoldenEntry[]

    it('matches every golden fixture identically to Rust cargo test', async () => {
        expect(manifest.length).toBeGreaterThanOrEqual(12)

        for (const entry of manifest) {
            const bytes = new Uint8Array(readFileSync(path.join(GOLDEN_DIR, entry.file)))
            const parsed = await parseNAIMetadata(bytes)

            if (!entry.expected.parsed) {
                expect(parsed, `expected null for ${entry.file}`).toBeNull()
                continue
            }
            expect(parsed, `expected parsed metadata for ${entry.file}`).not.toBeNull()
            if (!parsed) continue

            if (entry.expected.prompt !== undefined) {
                expect(parsed.prompt, `prompt mismatch in ${entry.file}`).toBe(entry.expected.prompt)
            }
            if (entry.expected.negativePrompt !== undefined) {
                expect(parsed.negativePrompt, `uc mismatch in ${entry.file}`).toBe(entry.expected.negativePrompt)
            }
            if (entry.expected.seed !== undefined) {
                expect(parsed.seed, `seed mismatch in ${entry.file}`).toBe(entry.expected.seed)
            }
            if (entry.expected.steps !== undefined) {
                expect(parsed.steps, `steps mismatch in ${entry.file}`).toBe(entry.expected.steps)
            }
            if (entry.expected.useCoords !== undefined) {
                expect(parsed.v4_prompt?.use_coords, `useCoords in ${entry.file}`).toBe(entry.expected.useCoords)
            }
            if (entry.expected.characterCount !== undefined) {
                expect(parsed.v4_prompt?.caption?.char_captions?.length, `chars in ${entry.file}`).toBe(
                    entry.expected.characterCount,
                )
            }
            if (entry.expected.strength !== undefined) {
                expect(parsed.strength, `strength in ${entry.file}`).toBe(entry.expected.strength)
            }
            if (entry.expected.noise !== undefined) {
                expect(parsed.noise, `noise in ${entry.file}`).toBe(entry.expected.noise)
            }
            if (entry.expected.hasVibeTransfer !== undefined) {
                expect(parsed.hasVibeTransfer, `vibe in ${entry.file}`).toBe(entry.expected.hasVibeTransfer)
            }
            if (entry.expected.promptPartsBase !== undefined) {
                expect(parsed.promptParts?.base, `promptParts.base in ${entry.file}`).toBe(
                    entry.expected.promptPartsBase,
                )
            }
            if (entry.expected.exifOrientation !== undefined && entry.file.endsWith('.jpg')) {
                expect(parsed.exifOrientation, `exifOrientation in ${entry.file}`).toBe(
                    entry.expected.exifOrientation,
                )
            }
            if (entry.expected.source !== undefined) {
                expect(parsed.source, `source in ${entry.file}`).toBe(entry.expected.source)
            }
        }
    })
})

describe('Phase 4 metadata -> ADR-021 workbench converters', () => {
    it('converts parsed V4.5 metadata into Scene, PromptPreset, and Characters with coords, i2i, and Vibe', async () => {
        const bytes = new Uint8Array(readFileSync(path.join(GOLDEN_DIR, '01-novelai-text-v45.png')))
        const meta = await parseNAIMetadata(bytes)
        expect(meta).not.toBeNull()

        const input = toMetadataConvertInput(meta!, {
            filePath: 'E:/Work/source.png',
            fileName: 'source.png',
        })
        const sceneBundle = convertMetadataToWorkbenchScene(input, {
            sceneId: 'scene-imp-1',
            presetId: 'preset-doc-1',
            name: '코발트 스튜디오',
            nowIso: '2026-12-04T00:00:00.000Z',
        })

        expect(sceneBundle.useCoords).toBe(true)
        expect(sceneBundle.seed).toBe(42424242)
        expect(sceneBundle.i2iNoise).toBe(0.15)
        expect(sceneBundle.workbench.own.refs.i2i).toBe(true)
        expect(sceneBundle.workbench.own.refs.i2iStrength).toBe(0.65)
        expect(sceneBundle.workbench.own.refs.i2iImages[0]?.filePath).toBe('E:/Work/source.png')
        // Vibe metadata strength/IE is preserved, while toggle remains disabled without attached image/encoded payload.
        expect(sceneBundle.workbench.own.refs.vibe).toBe(false)
        expect(sceneBundle.workbench.own.refs.vibeImages[0]?.informationExtracted).toBe(1)
        const withoutSource = convertMetadataToWorkbenchScene(toMetadataConvertInput(meta!), {
            sceneId: 'scene-imp-2',
            presetId: 'preset-doc-1',
            name: '원본 없음',
            nowIso: '2026-12-04T00:00:00.000Z',
        })
        expect(withoutSource.workbench.own.refs.i2i).toBe(false)
        expect(withoutSource.workbench.own.refs.i2iStrength).toBe(0.65)
        expect(sceneBundle.characters).toHaveLength(1)
        expect(sceneBundle.workbench.positions[sceneBundle.characters[0].id]).toEqual({ x: 0.3, y: 0.5 })

        const preset = convertMetadataToPromptPreset(input, {
            id: 'pp-1',
            name: '스튜디오 프리셋',
            nowIso: '2026-12-04T00:00:00.000Z',
        })
        expect(preset.prompt).toContain('blue hair')
        expect(preset.uc).toContain('lowres')

        const chars = convertMetadataToWorkbenchCharacters(input, {
            idPrefix: 'char-imp',
            namePrefix: '나하린',
            nowIso: '2026-12-04T00:00:00.000Z',
        })
        expect(chars[0].prompt).toContain('silver earrings')
        expect(chars[0].uc).toContain('frown')
    })
})

describe('Phase 4 pagination, 2-tier thumbnails, and anchor rank preservation', () => {
    it('enforces cols x 6 desktop rule, mobile 24 cap, and 480/960px thumbnail tiers', () => {
        expect(resolveGalleryPageSize('grid', 2, false)).toBe(12)
        expect(resolveGalleryPageSize('grid', 4, false)).toBe(24)
        expect(resolveGalleryPageSize('grid', 8, false)).toBe(48)
        expect(resolveGalleryPageSize('list', 8, false)).toBe(24)
        expect(resolveGalleryPageSize('grid', 8, true)).toBe(24)
        expect(resolveGalleryPageSize('grid', 2, true)).toBe(12)

        expect(resolveThumbTierForView('grid', 2, false)).toBe(960)
        expect(resolveThumbTierForView('grid', 4, false)).toBe(480)
        expect(resolveThumbTierForView('grid', 8, false)).toBe(480)
        expect(resolveThumbTierForView('grid', 2, true)).toBe(480)
    })

    it('preserves viewport-visible anchor image across 8-col -> 4-col switch with deterministic tie-breakers', async () => {
        const index = new MemoryImageIndexAdapter()
        const records = Array.from({ length: 60 }, (_, i) => ({
            id: `img-${String(i).padStart(3, '0')}`,
            folderId: 'f1',
            sceneIds: [],
            fileName: `pic_${i}.png`,
            filePath: `E:/Out/pic_${i}.png`,
            fileSize: 1000,
            mtimeMs: 1700000000000,
            createdAt: 1700000000000, // all tied
            width: 832,
            height: 1216,
            format: 'png',
            contentSha256: null,
            seed: 100 + (i % 4),
            model: 'nai-diffusion-5-curated',
            prompt: '1girl',
            negativePrompt: 'lowres',
            parsedParamsJson: null,
            rawFormat: 'novelai',
            source: 'app',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: false,
            sidecarPath: null,
            artifactId: null,
            sourceJobId: null,
        }))
        await index.upsertRecords(records)

        const page8 = await index.queryPage({
            folderId: 'f1',
            sortBy: 'created_desc',
            page: 1,
            pageSize: 48,
        })
        // User scrolled down to item index 38 inside 8-col page 1
        const anchorId = resolveAnchorImageId({
            firstVisibleViewportImageId: page8.items[38].id,
            currentPageImageIds: page8.items.map(i => i.id),
        })
        expect(anchorId).toBe(page8.items[38].id)

        const rank = await index.getItemRank(
            { folderId: 'f1', sortBy: 'created_desc', page: 1, pageSize: 24 },
            anchorId!,
        )
        expect(rank).toBe(38)
        const nextPage = computePageForItemRank(rank, 24)
        expect(nextPage).toBe(2)

        const page4 = await index.queryPage({
            folderId: 'f1',
            sortBy: 'created_desc',
            page: nextPage,
            pageSize: 24,
        })
        expect(page4.items.some(item => item.id === anchorId)).toBe(true)
    })
})

describe('Phase 4 legacy 4-source migration and SceneDocument.artifactRefs decoupling', () => {
    it('migrates artifacts, multi-scene refs, library stacks, strips scene artifactRefs, and preserves MCP counts', async () => {
        const index = new MemoryImageIndexAdapter()
        let storedDoc: SceneDocument = {
            schemaVersion: 2,
            presetId: 'preset-1',
            revision: 3,
            updatedAt: '2026-12-01T00:00:00.000Z',
            scenes: [
                {
                    id: 'scene-a',
                    name: 'Scene A',
                    scenePrompt: '1girl',
                    width: 832,
                    height: 1216,
                    generationFolderId: null,
                    artifactRefs: [
                        { artifactId: 'art-1', createdAt: '2026-12-01T01:00:00.000Z', favorite: true },
                        { artifactId: 'art-deleted', createdAt: '2026-12-01T02:00:00.000Z', favorite: false },
                    ],
                },
                {
                    id: 'scene-b',
                    name: 'Scene B',
                    scenePrompt: '1boy',
                    width: 832,
                    height: 1216,
                    generationFolderId: null,
                    artifactRefs: [
                        { artifactId: 'art-1', createdAt: '2026-12-01T01:00:00.000Z', favorite: false },
                    ],
                },
            ],
        }
        const scenesRepo: SceneRepositoryPort = {
            readLegacyProjection: async () => null,
            getDocument: async id => (id === 'preset-1' ? storedDoc : null),
            listDocuments: async () => [{ presetId: 'preset-1', revision: storedDoc.revision, sceneCount: 2, updatedAt: storedDoc.updatedAt }],
            listDocumentRecords: async () => [storedDoc],
            commit: async (next, expectedRev) => {
                if (expectedRev !== storedDoc.revision) return { status: 'REVISION_CONFLICT', current: storedDoc }
                storedDoc = next
                return { status: 'COMMITTED', document: next }
            },
        }
        const sha = 'sha256:' + 'a'.repeat(64)
        const artifacts: ArtifactRecord[] = [
            {
                schemaVersion: 1,
                artifactId: 'art-1',
                sourceJobId: 'job-1',
                sourceSceneId: 'scene-a',
                contentChecksum: sha,
                version: 1,
                createdAt: '2026-12-01T01:00:00.000Z',
                updatedAt: '2026-12-01T01:00:00.000Z',
                original: {
                    variantId: 'original',
                    file: { directory: { kind: 'workflow-default', relativePath: '' }, fileName: 'out1.png' },
                    format: 'png',
                    contentChecksum: sha,
                    size: 4096,
                    createdAt: '2026-12-01T01:00:00.000Z',
                },
                thumbnail: null,
                distributions: [],
                remoteObjects: [],
            },
        ]

        const res = await migrateLegacyImageRecordsToIndex({
            index,
            scenes: scenesRepo,
            defaultFolderId: DEFAULT_GENERATION_FOLDER_ID,
            folderMigrationMap: {
                schemaVersion: 1,
                legacyPresetToFolderId: { 'preset-1': 'folder-real-1' },
                legacyGenerationFolderToFolderId: {},
                mergedPresets: [],
                renamedFolders: [],
                migratedAt: '2026-12-03T00:00:00.000Z',
            },
            artifacts,
            resolveArtifactPath: async a => `E:/Out/${a.original.file.fileName}`,
            deletedSceneOverlay: { 'preset-1:scene-a:art-deleted': { deleted: true } },
            libraryItems: [
                {
                    id: 'stack-1',
                    name: 'Stack',
                    path: 'E:/Out/stack.png',
                    width: 832,
                    height: 1216,
                    createdAt: 1700000005000,
                    isStack: true,
                    stackItems: [
                        { id: 'leaf-1', name: 'Leaf', path: 'E:/Out/leaf1.png', width: 832, height: 1216, createdAt: 1700000005000 },
                    ],
                },
            ],
            stripSceneArtifactRefs: true,
        })

        expect(res.migratedCount).toBe(2)
        expect(res.strippedSceneDocuments).toBe(1)
        expect(storedDoc.scenes.every(s => s.artifactRefs.length === 0)).toBe(true)

        const summaries = await index.getSceneArtifactSummaries(['scene-a', 'scene-b'])
        expect(summaries[0].totalArtifactCount).toBe(1)
        expect(summaries[0].artifactIds).toEqual(['art-1'])
        expect(summaries[1].totalArtifactCount).toBe(1)
        expect(res.annotationsBackup.rows[0].artifactId).toBe('art-1')
        expect(res.annotationsBackup.rows[0].sceneIds).toEqual(['scene-a', 'scene-b'])
    })

    it('preserves unresolvable artifactRefs, blocks deleted sourceSceneId resurrection, and keeps favorites on re-run', async () => {
        const index = new MemoryImageIndexAdapter()
        let storedDoc: SceneDocument = {
            schemaVersion: 2,
            presetId: 'preset-2',
            revision: 1,
            updatedAt: '2026-12-01T00:00:00.000Z',
            scenes: [
                {
                    id: 'scene-x',
                    name: 'Scene X',
                    scenePrompt: '1girl',
                    width: 832,
                    height: 1216,
                    generationFolderId: null,
                    artifactRefs: [
                        { artifactId: 'art-ok', createdAt: '2026-12-01T01:00:00.000Z', favorite: true },
                        { artifactId: 'art-unresolvable', createdAt: '2026-12-01T02:00:00.000Z', favorite: true },
                    ],
                },
            ],
        }
        const scenesRepo: SceneRepositoryPort = {
            readLegacyProjection: async () => null,
            getDocument: async id => (id === 'preset-2' ? storedDoc : null),
            listDocuments: async () => [{ presetId: 'preset-2', revision: storedDoc.revision, sceneCount: 1, updatedAt: storedDoc.updatedAt }],
            listDocumentRecords: async () => [storedDoc],
            commit: async (next, expectedRev) => {
                if (expectedRev !== storedDoc.revision) return { status: 'REVISION_CONFLICT', current: storedDoc }
                storedDoc = next
                return { status: 'COMMITTED', document: next }
            },
        }
        const sha = 'sha256:' + 'b'.repeat(64)
        const makeArtifact = (artifactId: string, sourceSceneId: string): ArtifactRecord => ({
            schemaVersion: 1,
            artifactId,
            sourceJobId: 'job-1',
            sourceSceneId,
            contentChecksum: sha,
            version: 1,
            createdAt: '2026-12-01T01:00:00.000Z',
            updatedAt: '2026-12-01T01:00:00.000Z',
            original: {
                variantId: 'original',
                file: { directory: { kind: 'workflow-default', relativePath: '' }, fileName: `${artifactId}.png` },
                format: 'png',
                contentChecksum: sha,
                size: 4096,
                createdAt: '2026-12-01T01:00:00.000Z',
            },
            thumbnail: null,
            distributions: [],
            remoteObjects: [],
        })
        const artifacts = [
            makeArtifact('art-ok', 'scene-x'),
            makeArtifact('art-unresolvable', 'scene-x'),
            makeArtifact('art-removed-from-scene', 'scene-x'),
        ]

        await migrateLegacyImageRecordsToIndex({
            index,
            scenes: scenesRepo,
            defaultFolderId: DEFAULT_GENERATION_FOLDER_ID,
            folderMigrationMap: null,
            folderPathToId: { 'E:/Out/Custom': 'folder-custom' },
            artifacts,
            resolveArtifactPath: async a => (a.artifactId === 'art-unresolvable' ? null : `E:/Out/Custom/${a.original.file.fileName}`),
            deletedSceneOverlay: { 'preset-2:scene-x:art-removed-from-scene': { deleted: true } },
            stripSceneArtifactRefs: true,
        })

        // Only art-ok was stripped; art-unresolvable MUST remain in SceneDocument.artifactRefs!
        expect(storedDoc.scenes[0].artifactRefs.map(r => r.artifactId)).toEqual(['art-unresolvable'])

        // art-removed-from-scene must NOT be linked back to scene-x via sourceSceneId!
        const summaries = await index.getSceneArtifactSummaries(['scene-x'])
        expect(summaries[0].artifactIds).toEqual(['art-ok'])

        // Re-running migration after refs were stripped must preserve favorite=true AND folder-custom!
        await migrateLegacyImageRecordsToIndex({
            index,
            scenes: scenesRepo,
            defaultFolderId: DEFAULT_GENERATION_FOLDER_ID,
            folderMigrationMap: null,
            folderPathToId: { 'E:/Out/Custom': 'folder-custom' },
            artifacts,
            resolveArtifactPath: async a => (a.artifactId === 'art-unresolvable' ? null : `E:/Out/Custom/${a.original.file.fileName}`),
            deletedSceneOverlay: { 'preset-2:scene-x:art-removed-from-scene': { deleted: true } },
            stripSceneArtifactRefs: true,
        })
        const page = await index.queryPage({ folderId: 'folder-custom', sortBy: 'created_desc', page: 1, pageSize: 10 })
        const okRow = page.items.find(i => i.artifactId === 'art-ok')
        expect(okRow?.favorite).toBe(true)
        expect(okRow?.folderId).toBe('folder-custom')

        // Backup import roundtrip onto a fresh index restores annotations & scene links!
        const exported = await index.exportAnnotations()
        const freshIndex = new MemoryImageIndexAdapter()
        await freshIndex.upsertRecords([{
            id: 'art-art-ok',
            folderId: 'folder-custom',
            sceneIds: [],
            fileName: 'art-ok.png',
            filePath: 'E:/Out/Custom/art-ok.png',
            fileSize: 4096,
            mtimeMs: 1700000000000,
            createdAt: 1700000000000,
            width: 832,
            height: 1216,
            format: 'png',
            contentSha256: 'b'.repeat(64),
            seed: null,
            model: '',
            prompt: '',
            negativePrompt: '',
            parsedParamsJson: null,
            rawFormat: null,
            source: 'app',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: false,
            sidecarPath: null,
            artifactId: 'art-ok',
            sourceJobId: null,
        }])
        const imported = await freshIndex.importAnnotations(exported)
        expect(imported).toBe(1)
        const restoredSummaries = await freshIndex.getSceneArtifactSummaries(['scene-x'])
        expect(restoredSummaries[0].artifactIds).toEqual(['art-ok'])
    })
})

describe('Phase 4 file operations, journaled folder relocation, and occupancy guard', () => {
    it('renders batch rename templates cleanly', () => {
        const specs = buildBatchRenameSpecs(
            [
                { id: '1', fileName: 'old.png', seed: 12345, createdAt: Date.UTC(2026, 11, 4) },
                { id: '2', fileName: 'pic.webp', seed: null, createdAt: Date.UTC(2026, 11, 4) },
            ],
            '{name}_{index}_{seed}',
        )
        expect(specs[0].newFileName).toBe('old_01_12345.png')
        expect(specs[1].newFileName).toBe('pic_02_noseed.webp')
    })

    it('blocks unknown/active occupancy, retries CAS on folder relocation, and recovers pending syncs', async () => {
        const index = new MemoryImageIndexAdapter()
        const blocked = await relocateFolderSafely(
            index,
            { folderId: 'f1', oldPath: 'E:/Out/A', newPath: 'E:/Out/B', descendants: [] },
            { checkActiveQueueOrUnknown: async () => ({ allowed: false, reason: 'Active queue reservation' }) },
            {
                authorizeDirectory: async () => {},
                applyFolderPathSync: async () => ({ status: 'COMMITTED' }),
            },
        )
        expect(blocked.status).toBe('rolled_back')

        let attempts = 0
        const ok = await relocateFolderSafely(
            index,
            {
                folderId: 'f1',
                oldPath: 'E:/Out/A',
                newPath: 'E:/Out/B',
                descendants: [{ folderId: 'f2', oldPath: 'E:/Out/A/Sub' }],
            },
            { checkActiveQueueOrUnknown: async () => ({ allowed: true }) },
            {
                authorizeDirectory: async () => {},
                applyFolderPathSync: async () => {
                    attempts += 1
                    return attempts === 1 ? { status: 'REVISION_CONFLICT' } : { status: 'COMMITTED' }
                },
            },
        )
        expect(ok.status).toBe('committed')
        expect(attempts).toBe(2)

        const rec = await recoverImageFileOperationsOnStartup(index, {
            authorizeDirectory: async () => {},
            applyFolderPathSync: async () => ({ status: 'COMMITTED' }),
        })
        expect(rec.failedFolderSyncs).toHaveLength(0)
    })

    it('applyGenerationFolderChanges allows occupied move only with journaled-relocate and still blocks deletes/unknown', async () => {
        const doc: GenerationFolderDocument = {
            schemaVersion: 2,
            workspaceId: 'local',
            revision: 1,
            folders: [
                {
                    id: DEFAULT_GENERATION_FOLDER_ID,
                    displayName: '기본 출력',
                    pathSegment: 'NAI_Blue_Output',
                    parentId: null,
                    rootDirectory: 'NAI_Blue_Output',
                    useAbsolutePath: false,
                    commonPrompt: '',
                    autoUpload: false,
                    r2ProfilePolicy: { mode: 'inherit' },
                    r2BucketPolicy: { mode: 'inherit' },
                    r2PrefixPolicy: { mode: 'inherit' },
                },
                {
                    id: 'f-user',
                    displayName: 'Alpha',
                    pathSegment: 'Alpha',
                    parentId: DEFAULT_GENERATION_FOLDER_ID,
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
        const defaults = { directory: 'NAI_Blue_Output', useAbsolutePath: false }
        const moveChanges = [{ folderId: 'f-user', pathSegment: 'Beta', displayName: 'Beta' }]
        const plan = planGenerationFolderChanges(doc, moveChanges, defaults)
        expect(plan.status).toBe('PLANNED')
        if (plan.status !== 'PLANNED') return

        const runWith = (occupancy: FolderOccupancyResult, relocationPolicy?: 'block-occupied' | 'journaled-relocate') =>
            applyGenerationFolderChanges({
                repository: {
                    getDocument: async () => doc,
                    commit: async next => ({ status: 'COMMITTED', document: next }),
                },
                workspaceId: 'local',
                expectedRevision: doc.revision,
                expectedPlanHash: plan.planHash,
                changes: moveChanges,
                defaults,
                occupancyGuard: async () => occupancy,
                mutationGate: { runExclusive: async (_k, fn) => fn() },
                authorizeDirectories: async () => {},
                relocationPolicy,
            })

        expect((await runWith({ status: 'occupied', folderIds: ['f-user'] }, 'block-occupied')).status).toBe('UNSUPPORTED')
        expect((await runWith({ status: 'occupied', folderIds: ['f-user'] }, 'journaled-relocate')).status).toBe('COMMITTED')
        expect((await runWith({ status: 'unknown', folderIds: ['f-user'] }, 'journaled-relocate')).status).toBe('UNSUPPORTED')
    })
})
