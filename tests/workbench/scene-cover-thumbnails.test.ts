import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationFolderDocument, GenerationFolderV2 } from '@/domain/generation-folders'
import type { ImageIndexItem, ThumbBatchResult, ThumbReadyItem } from '@/domain/image-index/types'

const invokeMock = vi.hoisted(() => vi.fn())
const reportDiagnosticMock = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/api/core', () => ({
    invoke: invokeMock,
    convertFileSrc: (path: string) => `asset://${path}`,
}))
vi.mock('@/platform/runtime', async importOriginal => ({
    ...(await importOriginal<typeof import('@/platform/runtime')>()),
    isDesktopRuntime: true,
}))
vi.mock('@/services/diagnostics/error-registry', () => ({
    reportDiagnostic: reportDiagnosticMock,
}))

import {
    ensureMissingThumbnails,
    patchItemsWithReadyThumbnails,
    resolveSceneCoverUrl,
    selectMissingThumbnailIds,
    type EnsureThumbnails,
} from '@/application/image-index/thumbnail-fill'
import {
    collectAuthorizedWorkspaceDirectories,
    restoreAuthorizedWorkspaceDirectories,
} from '@/lib/authorized-workspace-directories'
import { restoreImageIndexAuthorizedRoots } from '@/platform/native-file-system'

function folder(patch: Partial<GenerationFolderV2> & Pick<GenerationFolderV2, 'id' | 'pathSegment'>): GenerationFolderV2 {
    return {
        displayName: patch.pathSegment,
        parentId: null,
        rootDirectory: null,
        useAbsolutePath: false,
        commonPrompt: '',
        autoUpload: false,
        r2ProfilePolicy: { mode: 'inherit' },
        r2BucketPolicy: { mode: 'inherit' },
        r2PrefixPolicy: { mode: 'inherit' },
        ...patch,
    }
}

const folderDoc: GenerationFolderDocument = {
    schemaVersion: 2,
    workspaceId: 'default',
    revision: 1,
    folders: [
        folder({
            id: 'generation-folder-default',
            pathSegment: 'nais-output',
            rootDirectory: 'E:\\Assets\\nais-output',
            useAbsolutePath: true,
        }),
        folder({ id: 'folder-child', pathSegment: 'portraits', parentId: 'generation-folder-default' }),
        folder({ id: 'folder-relative', pathSegment: 'scenes', rootDirectory: 'NAI_Blue_Scene' }),
    ],
}

function indexItem(id: string, patch: Partial<ImageIndexItem> = {}): ImageIndexItem {
    return {
        id,
        folderId: 'generation-folder-default',
        primarySceneId: `scene-${id}`,
        fileName: `${id}.png`,
        filePath: `E:\\Assets\\nais-output/${id}.png`,
        fileSize: 1024,
        mtimeMs: 1,
        createdAt: 1,
        width: 832,
        height: 1216,
        format: 'png',
        contentSha256: null,
        seed: null,
        model: '',
        source: 'app',
        productionRunId: null,
        productionJobKey: null,
        excluded: false,
        seen: true,
        favorite: false,
        state: 'active',
        metaStatus: 'pending',
        thumbKey: null,
        thumbPath: null,
        thumbUrl: null,
        thumbRev: 1,
        sidecarPath: null,
        artifactId: null,
        sourceJobId: null,
        ...patch,
    }
}

function ready(imageId: string): ThumbReadyItem {
    return {
        imageId,
        thumbKey: `key-${imageId}`,
        thumbPath: `C:\\cache\\thumbs\\${imageId}_480.jpg`,
        thumbRev: 2,
        metaUpdated: false,
    }
}

function batch(patch: Partial<ThumbBatchResult>): ThumbBatchResult {
    return { generated: 0, cached: 0, failed: 0, pausedByCap: false, items: [], ...patch }
}

const displayUrl = (shot: Pick<ImageIndexItem, 'id'>): string => `asset://original/${shot.id}`
const thumbAssetUrl = (thumbPath: string): string => `asset://${thumbPath}`

beforeEach(() => {
    invokeMock.mockReset()
    reportDiagnosticMock.mockReset()
})

describe('workspace authorized roots restoration', () => {
    it('collects unique absolute directories from the folder document and settings', () => {
        const paths = collectAuthorizedWorkspaceDirectories(folderDoc, {
            savePath: 'NAI_Blue_Output',
            useAbsolutePath: false,
            sceneSavePath: 'e:/assets/NAIS-OUTPUT/',
            useAbsoluteScenePath: true,
            libraryPath: 'D:\\Library\\nais-library',
            useAbsoluteLibraryPath: true,
        })

        expect(paths).toEqual([
            'E:\\Assets\\nais-output',
            'E:\\Assets\\nais-output\\portraits',
            'D:\\Library\\nais-library',
        ])
    })

    it('ignores settings paths that are relative or not flagged absolute', () => {
        const paths = collectAuthorizedWorkspaceDirectories(null, {
            savePath: 'E:\\Output',
            useAbsolutePath: false,
            sceneSavePath: 'NAI_Blue_Scene',
            useAbsoluteScenePath: true,
            libraryPath: '\\\\nas\\share\\library',
            useAbsoluteLibraryPath: true,
        })

        expect(paths).toEqual(['\\\\nas\\share\\library'])
    })

    it('passes the collected directories to the native restore command', async () => {
        invokeMock.mockResolvedValue(['E:\\Assets\\nais-output'])

        const restored = await restoreAuthorizedWorkspaceDirectories(folderDoc, {
            savePath: 'E:\\Assets\\nais-output',
            useAbsolutePath: true,
        })

        expect(restored).toEqual(['E:\\Assets\\nais-output'])
        expect(invokeMock).toHaveBeenCalledTimes(1)
        expect(invokeMock).toHaveBeenCalledWith('restore_image_index_authorized_roots', {
            paths: ['E:\\Assets\\nais-output', 'E:\\Assets\\nais-output\\portraits'],
        })
    })

    it('skips the native call when nothing absolute is configured', async () => {
        const restored = await restoreAuthorizedWorkspaceDirectories(null, {
            savePath: 'NAI_Blue_Output',
            useAbsolutePath: false,
        })

        expect(restored).toEqual([])
        expect(invokeMock).not.toHaveBeenCalled()
        expect(await restoreImageIndexAuthorizedRoots(['  ', ''])).toEqual([])
        expect(invokeMock).not.toHaveBeenCalled()
    })

    it('reports a recoverable warning and resolves when the native restore fails', async () => {
        const failure = new Error('scope unavailable')
        invokeMock.mockRejectedValue(failure)

        await expect(restoreAuthorizedWorkspaceDirectories(folderDoc, {
            savePath: 'E:\\Assets\\nais-output',
            useAbsolutePath: true,
        })).resolves.toEqual([])

        expect(reportDiagnosticMock).toHaveBeenCalledWith(failure, expect.objectContaining({
            stage: 'restore-authorized-roots',
            severity: 'warning',
            recoverable: true,
        }))
    })
})

describe('scene cover thumbnail fill', () => {
    it('requests priority 1 thumbnails only for covers without one and patches the result', async () => {
        const covers = [
            indexItem('a'),
            indexItem('b', { thumbPath: 'C:\\cache\\thumbs\\b_480.jpg', thumbUrl: 'asset://b-thumb' }),
            indexItem('c'),
        ]
        const ensureThumbnails = vi.fn<EnsureThumbnails>().mockResolvedValue(
            batch({ generated: 2, items: [ready('a'), { ...ready('c'), thumbUrl: 'asset://c-thumb?v=2' }] }),
        )

        const imageIds = selectMissingThumbnailIds(covers)
        const outcome = await ensureMissingThumbnails({ imageIds, ensureThumbnails, tier: 480, priority: 1 })

        expect(ensureThumbnails).toHaveBeenCalledTimes(1)
        expect(ensureThumbnails).toHaveBeenCalledWith(['a', 'c'], 480, 1)
        expect(outcome.failedIds).toEqual([])
        expect(outcome.pendingIds).toEqual([])

        const readyById = new Map(outcome.ready.map(item => [item.imageId, item]))
        const patched = patchItemsWithReadyThumbnails(covers, readyById, thumbAssetUrl)
        expect(patched[0]).toMatchObject({
            thumbKey: 'key-a',
            thumbPath: 'C:\\cache\\thumbs\\a_480.jpg',
            thumbUrl: 'asset://C:\\cache\\thumbs\\a_480.jpg',
            thumbRev: 2,
        })
        expect(patched[1]).toBe(covers[1])
        expect(patched[2].thumbUrl).toBe('asset://c-thumb?v=2')
        expect(resolveSceneCoverUrl(patched[0], new Set(), displayUrl)).toBe('asset://C:\\cache\\thumbs\\a_480.jpg')
        expect(patchItemsWithReadyThumbnails(covers, new Map(), thumbAssetUrl)).toBe(covers)
    })

    it('falls back to the original only for covers whose thumbnail failed, without asking again', async () => {
        const covers = [indexItem('broken'), indexItem('fine')]
        const failed = new Set<string>()
        const ensureThumbnails = vi.fn<EnsureThumbnails>().mockResolvedValue(
            batch({ generated: 1, failed: 1, items: [ready('fine')] }),
        )

        // While the request is in flight no cover decodes a full-resolution original.
        expect(resolveSceneCoverUrl(covers[0], failed, displayUrl)).toBeNull()
        expect(resolveSceneCoverUrl(undefined, failed, displayUrl)).toBeNull()

        const outcome = await ensureMissingThumbnails({
            imageIds: selectMissingThumbnailIds(covers, id => failed.has(id)),
            ensureThumbnails,
            tier: 480,
            priority: 1,
        })
        expect(outcome.failedIds).toEqual(['broken'])
        for (const id of outcome.failedIds) failed.add(id)

        expect(resolveSceneCoverUrl(covers[0], failed, displayUrl)).toBe('asset://original/broken')
        expect(resolveSceneCoverUrl(covers[1], failed, displayUrl)).toBeNull()

        // The same covers come back on every re-query; a failed id must not be requested again.
        const stillMissing = [covers[0]]
        for (let rerun = 0; rerun < 5; rerun++) {
            const imageIds = selectMissingThumbnailIds(stillMissing, id => failed.has(id))
            expect(imageIds).toEqual([])
            await ensureMissingThumbnails({ imageIds, ensureThumbnails, tier: 480, priority: 1 })
        }
        expect(ensureThumbnails).toHaveBeenCalledTimes(1)
    })

    it('keeps preempted or cap-paused covers pending instead of marking them failed', async () => {
        const preempted = await ensureMissingThumbnails({
            imageIds: ['a', 'b'],
            ensureThumbnails: vi.fn<EnsureThumbnails>().mockResolvedValue(batch({ generated: 1, items: [ready('a')] })),
            tier: 480,
            priority: 1,
        })
        expect(preempted.failedIds).toEqual([])
        expect(preempted.pendingIds).toEqual(['b'])

        const paused = await ensureMissingThumbnails({
            imageIds: ['a'],
            ensureThumbnails: vi.fn<EnsureThumbnails>().mockResolvedValue(batch({ pausedByCap: true })),
            tier: 480,
            priority: 2,
        })
        expect(paused.failedIds).toEqual([])
        expect(paused.pendingIds).toEqual(['a'])
    })

    it('re-asks one image at a time when a batch mixes failed and preempted images', async () => {
        const ensureThumbnails = vi.fn<EnsureThumbnails>(async imageIds => {
            if (imageIds.length > 1) return batch({ generated: 1, failed: 1, items: [ready('ok')] })
            if (imageIds[0] === 'broken') return batch({ failed: 1 })
            if (imageIds[0] === 'late') return batch({ generated: 1, items: [ready('late')] })
            return batch({})
        })

        const outcome = await ensureMissingThumbnails({
            imageIds: ['ok', 'broken', 'late', 'preempted'],
            ensureThumbnails,
            tier: 480,
            priority: 1,
        })

        expect(outcome.ready.map(item => item.imageId)).toEqual(['ok', 'late'])
        expect(outcome.failedIds).toEqual(['broken'])
        expect(outcome.pendingIds).toEqual(['preempted'])
        expect(ensureThumbnails).toHaveBeenCalledTimes(4)
    })

    it('marks the whole request failed and surfaces the error when the index call rejects', async () => {
        const failure = new Error('ipc closed')
        const outcome = await ensureMissingThumbnails({
            imageIds: ['a', 'b'],
            ensureThumbnails: vi.fn<EnsureThumbnails>().mockRejectedValue(failure),
            tier: 480,
            priority: 1,
        })

        expect(outcome.ready).toEqual([])
        expect(outcome.failedIds).toEqual(['a', 'b'])
        expect(outcome.errors).toEqual([failure])
    })
})
