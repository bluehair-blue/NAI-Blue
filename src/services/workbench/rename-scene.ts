/**
 * Renames a Scene together with its folder (ADR-023).
 *
 * Dependencies: domain/image-output, Queue and R2 repositories, image index, scene/workbench stores.
 * Interacts with: hooks/useWorkbenchImagesRuntime.ts.
 * Why: the Scene name, the disk folder and the index paths must change as one step, or later images would
 * split over two folders and earlier ones would disappear from the gallery.
 */

import { generationFolderDocumentMutationKey } from '@/application/workspace/workspace-mutation-gate'
import { allocateSceneFolderSegment, childSegmentsUnder } from '@/domain/image-output/scene-output-target'
import { TERMINAL_JOB_STATES, GENERATION_JOB_STATES } from '@/domain/queue/types'
import { isPathUnder, joinDiskPath } from '@/domain/workbench/folder-tree'
import { DEFAULT_GENERATION_FOLDER_WORKSPACE_ID } from '@/lib/generation-folder-authority-runtime'
import { runtimeWorkspaceMutationGate } from '@/lib/workspace-mutation-gate'
import { authorizeNativeDirectory, nativePathExists } from '@/platform/native-file-system'
import { isDesktopRuntime } from '@/platform/runtime'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { getRuntimeQueueRepository } from '@/services/queue/indexeddb-queue-repository'
import { getRuntimeR2UploadRepository } from '@/services/r2/runtime'
import { useSceneStore } from '@/stores/scene-store'
import { readSceneOutputs, updateSceneOutputSettings } from '@/services/output/scene-output-store'

const TERMINAL = new Set<string>(TERMINAL_JOB_STATES)
const ACTIVE_STATES = GENERATION_JOB_STATES.filter(state => !TERMINAL.has(state))

export type RenameSceneResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

async function hasActiveJob(sceneId: string): Promise<boolean> {
    let cursor: string | null = null
    do {
        const page: Awaited<ReturnType<ReturnType<typeof getRuntimeQueueRepository>['listJobs']>> = await getRuntimeQueueRepository()
            .listJobs({ states: ACTIVE_STATES, cursor, limit: 500 })
        if (page.items.some(job => job.sceneId === sceneId)) return true
        cursor = page.nextCursor
    } while (cursor !== null)
    return false
}

async function hasPendingUpload(directory: string): Promise<boolean> {
    const uploads = await getRuntimeR2UploadRepository().listJobs()
    return uploads.some(job => job.state !== 'succeeded' && isPathUnder(job.localVariant, directory))
}

export function renameSceneWithFolder(input: {
    readonly presetId: string
    readonly sceneId: string
    readonly name: string
    readonly parentFolderId: string
    readonly parentDirectory: string
    readonly folderPaths: Iterable<string>
}): Promise<RenameSceneResult> {
    const rename = (moved?: { readonly from: string; readonly to: string }) => {
        useSceneStore.getState().renameScene(input.presetId, input.sceneId, input.name, moved)
    }
    // Shares the enqueue gate, so no job can be reserved for the old folder while it moves.
    return runtimeWorkspaceMutationGate.runExclusive(
        generationFolderDocumentMutationKey(DEFAULT_GENERATION_FOLDER_WORKSPACE_ID),
        async (): Promise<RenameSceneResult> => {
            const outputs = await readSceneOutputs()
            const folder = outputs?.[input.sceneId]?.folder
            if (folder === undefined || folder.parentFolderId !== input.parentFolderId) {
                // Nothing was saved under this name yet; the first image picks the new one.
                rename()
                return { ok: true }
            }
            const siblings = Object.entries(outputs ?? {}).flatMap(([sceneId, settings]) => (
                sceneId !== input.sceneId && settings.folder?.parentFolderId === input.parentFolderId ? [settings.folder.segment] : []
            ))
            const occupied = [...siblings, ...childSegmentsUnder(input.parentDirectory, input.folderPaths)]
            const oldPath = joinDiskPath(input.parentDirectory, folder.segment)
            let segment = allocateSceneFolderSegment({ sceneName: input.name, occupiedSegments: occupied })
            const exists = async (candidate: string) => (
                candidate.toLowerCase() !== folder.segment.toLowerCase()
                && await nativePathExists(joinDiskPath(input.parentDirectory, candidate))
            )
            while (await exists(segment)) {
                occupied.push(segment)
                segment = allocateSceneFolderSegment({ sceneName: input.name, occupiedSegments: occupied })
            }
            const newPath = joinDiskPath(input.parentDirectory, segment)

            const saved = segment !== folder.segment && await nativePathExists(oldPath)
            if (saved) {
                if (await hasActiveJob(input.sceneId)) {
                    return { ok: false, reason: '이 씬의 생성이 대기열에 남아 있어요. 끝나거나 취소한 뒤 이름을 바꿔 주세요.' }
                }
                if (await hasPendingUpload(oldPath)) {
                    return { ok: false, reason: '이 씬의 이미지를 R2에 올리는 중이에요. 업로드가 끝난 뒤 이름을 바꿔 주세요.' }
                }
                if (isDesktopRuntime) await authorizeNativeDirectory(input.parentDirectory)
                const moved = await getRuntimeImageIndex().relocateFolder({
                    folderId: input.parentFolderId, oldPath, newPath, descendants: [], sceneFolder: true,
                })
                if (moved.status !== 'committed') {
                    return { ok: false, reason: moved.diagnostic ?? '씬 폴더를 옮기지 못했어요. 폴더 안의 파일이 열려 있는지 확인해 주세요.' }
                }
            }
            await updateSceneOutputSettings(input.sceneId, current => ({
                ...current,
                folder: { ...folder, segment, sceneName: input.name },
            }))
            rename(saved ? { from: oldPath, to: newPath } : undefined)
            return { ok: true }
        },
    )
}
