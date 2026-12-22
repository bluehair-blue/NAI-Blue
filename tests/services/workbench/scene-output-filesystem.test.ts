import 'fake-indexeddb/auto'
import { mkdtemp, mkdir, readdir, readFile, rename, rm, rmdir, stat, unlink, writeFile, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Real queue repository, allocator and OutputWriter over a real temporary directory; only Tauri IPC is replaced. */
const disk = vi.hoisted(() => ({ adapter: null as unknown, binding: null as unknown }))

vi.mock('@/services/output/tauri-output-adapter', () => ({ createRuntimeOutputPlatformAdapter: () => disk.adapter }))
vi.mock('@/services/queue/queue-resource-materializer', () => ({
    getRuntimeQueueResourceMaterializer: () => ({}),
    dehydrateGenerationParams: async (value: unknown) => ({
        parameters: { generationParams: value, resourceBindings: [], resourceArrayLengths: {} }, records: [], resources: [],
    }),
}))
vi.mock('@/services/queue/main-queue-runtime-dependencies', async importOriginal => ({
    ...await importOriginal<object>(),
    getRuntimeMainQueueDependencies: () => ({ outputReservations: {
        getAuthoritativeFolderBinding: async () => disk.binding,
        getCurrentFolderBinding: () => disk.binding,
        planBatch: async (requests: never) => (await import('@/composition-root/core-runtime')).planOutputCommitSetBatch(requests),
    } }),
}))
vi.mock('@/platform/capabilities', async importOriginal => {
    const actual = await importOriginal<typeof import('@/platform/capabilities')>()
    return { ...actual, runtimeCapabilities: actual.createRuntimeCapabilities('windows') }
})
vi.mock('@/platform/native-file-system', async importOriginal => ({
    ...await importOriginal<object>(),
    authorizeNativeDirectory: async () => undefined,
    nativePathExists: async (path: string) => stat(path).then(() => true, () => false),
}))

import { createDefaultWorkbenchParts, createDefaultWorkbenchState, type SceneWorkbenchRecord } from '@/domain/workbench/types'
import { DEFAULT_SCENE_OUTPUT_SETTINGS, SINGLE_IMAGE_SCENE_ID, type SceneOutputSettings } from '@/domain/image-output/output-naming'
import { buildWorkbenchGenerationPlan, enqueueRealWorkbenchGeneration, type ProductionGenerationOverride } from '@/services/workbench/workbench-scene-generation'
import { getRuntimeQueueRepository } from '@/services/queue/indexeddb-queue-repository'
import { decodeSceneJobSnapshot } from '@/services/queue/scene-job-snapshot-codec'
import { getRuntimeOutputWriter, resetRuntimeOutputWriterForTests } from '@/services/output/output-writer'
import { retireReplacedImage } from '@/services/output/replace-existing-image'
import { renameSceneWithFolder } from '@/services/workbench/rename-scene'
import { MemoryImageIndexAdapter } from '@/adapters/image-index/memory-image-index'
import * as imageIndexRuntime from '@/services/image-index/runtime'
import type { OutputDestinationRequest, OutputFileRef, OutputPlatformAdapter } from '@/services/output/platform-adapter'
import { useSceneStore } from '@/stores/scene-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

const present = (path: string) => stat(path).then(() => true, () => false)

class NodeOutputAdapter implements OutputPlatformAdapter {
    readonly capabilities = {
        absolutePaths: true, atomicSiblingRename: true, outputReservationGuarantee: 'atomic-no-replace' as const, runtime: 'desktop' as const,
    }
    readonly journals = new Map<string, Uint8Array>()
    async resolveDirectory(request: OutputDestinationRequest) {
        const path = String(request.directory)
        return { path, displayPath: path, capabilityFallbackUsed: false }
    }
    async ensureDirectory(directory: OutputFileRef) { await mkdir(directory.path, { recursive: true }) }
    exists(file: OutputFileRef) { return present(file.path) }
    async writeFile(file: OutputFileRef, bytes: Uint8Array) { await writeFile(file.path, bytes) }
    async readFile(file: OutputFileRef) { return new Uint8Array(await readFile(file.path)) }
    async readDirectoryEntries(directory: OutputFileRef) { return readdir(directory.path).catch(() => []) }
    async rename(from: OutputFileRef, to: OutputFileRef) { await rename(from.path, to.path) }
    async commitSiblingIfAbsent(from: OutputFileRef, to: OutputFileRef) {
        if (await present(to.path)) return { status: 'destination-exists' as const }
        await link(from.path, to.path)
        await unlink(from.path)
        return { status: 'committed' as const }
    }
    async remove(file: OutputFileRef) { await unlink(file.path) }
    async removeEmptyDirectory(directory: OutputFileRef) { await rmdir(directory.path) }
    async writeJournal(id: string, bytes: Uint8Array) { this.journals.set(id, bytes) }
    async readJournal(id: string) { return this.journals.get(id) ?? null }
    async removeJournal(id: string) { this.journals.delete(id) }
    async listJournalIds() { return [...this.journals.keys()] }
}

let root = ''
let index: MemoryImageIndexAdapter

const scene = (sceneId: string): SceneWorkbenchRecord => ({
    sceneId, presetId: 'preset', flow: [{ kind: 'tag', text: '1girl' }], ucFlow: [], baseUnpacked: false, globalUcUnpacked: false,
    ucUnpacked: [], prompt: '1girl', uc: '', characterIds: [], positions: {}, own: createDefaultWorkbenchParts(),
    syncedDocumentRevision: 0, updatedAt: '2026-12-22T00:00:00.000Z',
})

async function configure(sceneId: string, patch: Partial<SceneOutputSettings>) {
    const { state } = useWorkbenchDataStore.getState()
    await useWorkbenchDataStore.getState().setStateDocument({ ...state, sceneOutputs: {
        ...state.sceneOutputs, [sceneId]: { ...DEFAULT_SCENE_OUTPUT_SETTINGS, ...state.sceneOutputs?.[sceneId], ...patch },
    } })
}

async function enqueue(input: { sceneId: string; name: string; count?: number; production?: ProductionGenerationOverride }) {
    const plan = await buildWorkbenchGenerationPlan({
        state: useWorkbenchDataStore.getState().state, scene: scene(input.sceneId), sceneName: input.name,
        folderId: null, outputDirectory: root, folderPaths: [root], useAbsolutePath: false, presets: [], characters: [],
        count: input.count ?? 1, seedText: '7', activeCredentialsAreOpus: true, v5OpusAllowanceAvailable: true, persistentAssets: false,
        ...(input.production ? { productionOverride: input.production } : {}),
    })
    return enqueueRealWorkbenchGeneration({ plan, approvedTotalAnlas: plan.cost.totalAnlas })
}

/** Runs what the Scene executor does with a delivered image, without the Provider. */
async function save(jobIds: readonly string[], body = 1, commit = async (): Promise<void> => undefined, finish = true) {
    const queue = getRuntimeQueueRepository()
    for (const jobId of jobIds) {
        const job = (await queue.getJob(jobId))!
        const context = decodeSceneJobSnapshot(job.snapshot).sceneWorkflow.outputContext
        const reservation = job.snapshot.outputReservation!
        if (reservation.reservationSchemaVersion !== 1) throw new Error('Expected a commit-set reservation')
        const destination = { directory: context.directory, workflowDefaultDirectory: 'unused', fileName: context.fileName,
            extension: 'png' as const, collisionPolicy: 'error' as const }
        const identity = { reservationId: reservation.reservationId, directoryIdentity: reservation.directoryIdentity,
            relativePath: reservation.relativePath, commitSet: reservation.commitSet, commitSetHash: reservation.commitSetHash }
        await getRuntimeOutputWriter().preflightExactDestination({ destination, fileName: reservation.relativePath,
            reservation: identity, collisionPolicy: 'fail', allowExistingFiles: context.replaceExisting, probeWrite: true })
        const undo = context.replaceExisting ? await retireReplacedImage(destination, { id: 'folder', depth: context.directorySegments!.length }) : null
        try {
            await getRuntimeOutputWriter().write({ sourceJobId: job.id, outputReservation: identity, destination,
                imageBytes: new Uint8Array([body]), imageDataUrl: 'data:image/png;base64,AQ==', canCommit: () => true, commitWorkflow: commit })
        } catch (error) {
            await undo?.()
            throw error
        }
        // Ends the job without a Provider lease; like a commit it releases the reserved names.
        if (finish) await queue.requestCancel({ jobId, now: new Date().toISOString() })
    }
}

async function tree(directory = root, prefix = ''): Promise<string[]> {
    const rows = await readdir(directory, { withFileTypes: true })
    const out = await Promise.all(rows.map(row => row.isDirectory()
        ? tree(join(directory, row.name), `${prefix}${row.name}/`).then(inner => inner.length ? inner : [`${prefix}${row.name}/`])
        : [`${prefix}${row.name}`]))
    return out.flat().sort()
}

beforeEach(async () => {
    root = (await mkdtemp(join(tmpdir(), 'nai-blue-output-'))).replace(/\\/g, '/')
    disk.adapter = new NodeOutputAdapter()
    disk.binding = { resourceType: 'generation-folder-document', resourceId: 'local', revision: 1, contentHash: `sha256:${'d'.repeat(64)}` }
    index = new MemoryImageIndexAdapter()
    vi.spyOn(imageIndexRuntime, 'getRuntimeImageIndex').mockReturnValue(index)
    resetRuntimeOutputWriterForTests()
    useWorkbenchDataStore.setState({ hydrated: true, state: createDefaultWorkbenchState(), scenes: {} })
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 22, 15, 4, 5) })
})

afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
})

describe('images on disk', () => {
    it('creates the Scene folder only when an image is saved, with a clean name', async () => {
        const { jobIds } = await enqueue({ sceneId: 'a', name: '창가: 오후 빛', count: 3 })
        expect(await tree()).toEqual([])
        await save(jobIds)
        expect(await tree()).toEqual([
            '창가_ 오후 빛/20261222_150405.png', '창가_ 오후 빛/20261222_150405_1.png', '창가_ 오후 빛/20261222_150405_2.png',
        ])
    })

    it('saves a single image straight into the chosen folder', async () => {
        await configure(SINGLE_IMAGE_SCENE_ID, { fileName: '표지' })
        await save((await enqueue({ sceneId: SINGLE_IMAGE_SCENE_ID, name: '단일 이미지', count: 2 })).jobIds)
        expect(await tree()).toEqual(['표지.png', '표지_1.png'])
    })

    it('leaves no empty folder when the provider or the save fails', async () => {
        const { jobIds } = await enqueue({ sceneId: 'a', name: '실패하는 씬' })
        await expect(save(jobIds, 1, async () => { throw new Error('workflow failed') })).rejects.toThrow('workflow failed')
        expect(await tree()).toEqual([])
    })

    it('leaves no shared parent behind when sibling Scenes are checked at the same time', async () => {
        await Promise.all(['가', '나', '다'].map(name => getRuntimeOutputWriter().preflightExactDestination({
            destination: { directory: `${root}/새 상위/${name}`, workflowDefaultDirectory: 'unused', extension: 'png' }, fileName: '1.png', probeWrite: true,
        })))
        expect(await tree()).toEqual([])
    })

    it('numbers by the Scene rule, above queued and deleted numbers', async () => {
        await configure('a', { naming: { mode: 'sequence', prefix: '컷 ', digits: 2 } })
        const first = await enqueue({ sceneId: 'a', name: '순번', count: 2 })
        const second = await enqueue({ sceneId: 'a', name: '순번' })
        await save([...first.jobIds, ...second.jobIds])
        expect(await tree()).toEqual(['순번/컷 01.png', '순번/컷 02.png', '순번/컷 03.png'])
        await unlink(join(root, '순번', '컷 02.png'))
        await unlink(join(root, '순번', '컷 03.png'))
        await save((await enqueue({ sceneId: 'a', name: '순번' })).jobIds)
        expect(await tree()).toEqual(['순번/컷 01.png', '순번/컷 04.png'])
    })

    it('gives two Scenes with the same name their own folders', async () => {
        const jobs = await Promise.all([enqueue({ sceneId: 'a', name: '같은 이름' }), enqueue({ sceneId: 'b', name: '같은 이름' })])
        await save(jobs.flatMap(job => job.jobIds))
        expect(await tree()).toEqual(['같은 이름/20261222_150405.png', '같은 이름_1/20261222_150405.png'])
    })

    it('keeps both files by default and replaces only an explicit name on request', async () => {
        await configure('a', { fileName: '표지' })
        await save((await enqueue({ sceneId: 'a', name: '표지 씬' })).jobIds, 1)
        await save((await enqueue({ sceneId: 'a', name: '표지 씬' })).jobIds, 2)
        expect(await tree()).toEqual(['표지 씬/표지.png', '표지 씬/표지_1.png'])

        await configure('a', { conflict: 'overwrite' })
        const old = join(root, '표지 씬', '표지.png').replace(/\\/g, '/')
        vi.spyOn(index, 'findImageIdByPath').mockResolvedValue('old')
        const trash = vi.spyOn(index, 'trashFiles').mockImplementation(async () => {
            await rename(old, `${root}/trashed.png`)
            return { opId: 'trash', status: 'committed', affectedCount: 1, pendingFolderSync: null, diagnostic: null }
        })
        // Only the named file gives way; the second image of the batch replaces neither it nor `표지_1`.
        const { jobIds } = await enqueue({ sceneId: 'a', name: '표지 씬', count: 2 })
        await save(jobIds, 3)
        expect(trash).toHaveBeenCalledTimes(1)
        expect(await tree()).toEqual(['trashed.png', '표지 씬/표지.png', '표지 씬/표지_1.png', '표지 씬/표지_2.png'])
        expect([...await readFile(join(root, '표지 씬', '표지_1.png'))]).toEqual([2])
        expect([...await readFile(old)]).toEqual([3])
        expect([...await readFile(`${root}/trashed.png`)]).toEqual([1])
    })

    it('never overwrites in a production run', async () => {
        await configure('a', { fileName: '표지', conflict: 'overwrite' })
        const production = (slot: string): ProductionGenerationOverride => ({
            productionRunId: 'run', productionJobKey: 'a', productionSlotKey: slot, queueJobId: `job-${slot}`, queueBatchId: `batch-${slot}`,
        })
        await save((await enqueue({ sceneId: 'a', name: '생산', production: production('1') })).jobIds, 1)
        await save((await enqueue({ sceneId: 'a', name: '생산', production: { ...production('2') } })).jobIds, 2)
        expect(await tree()).toEqual(['생산/표지.png', '생산/표지_1.png'])
    })

    it('restores the replaced image when the new one cannot be saved', async () => {
        await configure('a', { fileName: '표지' })
        await save((await enqueue({ sceneId: 'a', name: '복구' })).jobIds, 1)
        await configure('a', { conflict: 'overwrite' })
        const { jobIds } = await enqueue({ sceneId: 'a', name: '복구' })
        await expect(save(jobIds, 2, async () => { throw new Error('commit failed') })).rejects.toThrow('commit failed')
        expect(await tree()).toEqual(['복구/표지.png'])
        expect([...await readFile(join(root, '복구', '표지.png'))]).toEqual([1])
    })
})

// Earlier tests leave failed work queued for their own Scenes in the shared database.
describe('renaming a Scene', () => {
    const renameTo = (name: string) => renameSceneWithFolder({
        presetId: 'preset', sceneId: 'renamed', name, parentFolderId: 'generation-folder-default', parentDirectory: root, folderPaths: [root],
    })
    beforeEach(() => {
        vi.spyOn(index, 'relocateFolder').mockImplementation(async input => {
            await rename(input.oldPath, input.newPath)
            return { opId: 'move', status: 'committed', affectedCount: 1, pendingFolderSync: null, diagnostic: null }
        })
        vi.spyOn(useSceneStore.getState(), 'renameScene').mockImplementation(() => undefined)
    })

    it('refuses while images are queued, then moves the folder with the name', async () => {
        const { jobIds } = await enqueue({ sceneId: 'renamed', name: '옛 이름' })
        await save(jobIds, 1, undefined, false)
        expect(await renameTo('새 이름')).toMatchObject({ ok: false })
        expect(await tree()).toEqual(['옛 이름/20261222_150405.png'])

        for (const jobId of jobIds) await getRuntimeQueueRepository().requestCancel({ jobId, now: new Date().toISOString() })
        await mkdir(join(root, '새 이름'))
        expect(await renameTo('새 이름')).toEqual({ ok: true })
        // An unrelated folder already used that name, so nothing is mixed into it.
        expect(await tree()).toEqual(['새 이름/', '새 이름_1/20261222_150405.png'])
        expect(useWorkbenchDataStore.getState().state.sceneOutputs?.renamed.folder).toMatchObject({ segment: '새 이름_1', sceneName: '새 이름' })
    })

    it('renames without touching the disk before the first image', async () => {
        expect(await renameTo('아직 빈 씬')).toEqual({ ok: true })
        expect(index.relocateFolder).not.toHaveBeenCalled()
        expect(await tree()).toEqual([])
    })
})
