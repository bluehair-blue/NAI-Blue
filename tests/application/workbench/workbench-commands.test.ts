import { describe, expect, it } from 'vitest'
import {
    createRealLibraryFolderCommand,
    createRealSceneFolderCommand,
    deleteCharactersToTrashCommand,
    deletePresetsToTrashCommand,
    forkPresetCommand,
    projectWorkbenchToSceneAuthoring,
    queryUsedIn,
    queryWorkbenchFolderTree,
    registerExternalSceneFolderCommand,
    restoreCharactersFromTrashCommand,
    restorePresetsFromTrashCommand,
    setSceneCharacterPositionCommand,
    syncSceneWorkbenchFromMcpDocument,
    toggleWorkbenchPartCommand,
    updatePresetCommand,
    updateRefImagesCommand,
    type WorkbenchDataset,
} from '@/application/workbench/workbench-commands'
import type { WorkbenchDiskPort, WorkbenchStorageRoots } from '@/application/workbench/workbench-repository'
import type { SceneAuthoringRecord, SceneDocument } from '@/application/scene/scene-repository'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
} from '@/domain/workbench/types'

function createMemoryDisk(options?: {
    readonly isMobile?: boolean
    readonly failAuthorize?: boolean
    readonly restoreAccess?: 'restored' | 'missing' | 'throws'
}): {
    readonly disk: WorkbenchDiskPort
    readonly dirs: Set<string>
    readonly authorized: string[]
    readonly restored: string[]
} {
    const authorized: string[] = []
    const restored: string[] = []
    const dirs = new Set<string>(['E:/Output', 'E:/Lib/Presets', 'E:/Lib/Characters'])
    const roots: WorkbenchStorageRoots = {
        outputRoot: options?.isMobile ? '/data/app/NAI_Blue_Output' : 'E:/Output',
        presetsRoot: options?.isMobile ? '/data/app/NAI_Blue_Library/Presets' : 'E:/Lib/Presets',
        charactersRoot: options?.isMobile ? '/data/app/NAI_Blue_Library/Characters' : 'E:/Lib/Characters',
        isMobile: Boolean(options?.isMobile),
        isQaBuild: false,
    }
    if (options?.isMobile) {
        dirs.add(roots.outputRoot)
        dirs.add(roots.presetsRoot)
        dirs.add(roots.charactersRoot)
    }
    const disk: WorkbenchDiskPort = {
        getStorageRoots: async () => roots,
        exists: async path => dirs.has(path),
        mkdir: async path => { dirs.add(path) },
        renameDir: async (fromPath, toPath) => {
            dirs.delete(fromPath)
            dirs.add(toPath)
        },
        isEmptyDir: async () => true,
        removeEmptyDir: async path => { dirs.delete(path) },
        authorizeDirectory: async path => {
            if (options?.failAuthorize) throw new Error('authorize denied')
            authorized.push(path)
        },
        ...(options?.restoreAccess
            ? {
                restoreDirectoryAccess: async (path: string) => {
                    restored.push(path)
                    if (options.restoreAccess === 'throws') throw new Error('scope restore denied')
                    return options.restoreAccess === 'restored'
                },
            }
            : {}),
    }
    return { disk, dirs, authorized, restored }
}

function makeDataset(): WorkbenchDataset {
    const state = {
        ...createDefaultWorkbenchState('2026-12-03T00:00:00.000Z'),
        base: 'masterpiece',
        uc: 'lowres',
        registeredFolderIds: ['generation-folder-default'],
    }
    const presets: PromptPresetRecord[] = [
        {
            id: 'p-1',
            folder: '그림체',
            name: '셀화',
            prompt: 'cel shading',
            uc: '3d',
            createdAt: '2026-12-03T00:00:00.000Z',
            updatedAt: '2026-12-03T00:00:00.000Z',
        },
    ]
    const characters: WorkbenchCharacterRecord[] = [
        {
            id: 'c-1',
            folder: '주인공',
            name: '은발 소녀',
            prompt: 'girl, silver hair',
            uc: 'hat',
            flow: [{ kind: 'preset', presetId: 'p-1' }, { kind: 'tag', text: 'girl, silver hair' }],
            ucFlow: [{ kind: 'preset', presetId: 'p-1' }, { kind: 'tag', text: 'hat' }],
            ucUnpacked: [],
            cover: '',
            precise: false,
            preciseStrength: 0.6,
            refImages: [],
            createdAt: '2026-12-03T00:00:00.000Z',
            updatedAt: '2026-12-03T00:00:00.000Z',
        },
    ]
    const sceneRecord: SceneWorkbenchRecord = {
        sceneId: 's-1',
        presetId: 'default',
        flow: [{ kind: 'base' }, { kind: 'preset', presetId: 'p-1' }, { kind: 'tag', text: 'cafe' }],
        ucFlow: [{ kind: 'globalUc' }, { kind: 'preset', presetId: 'p-1' }, { kind: 'tag', text: 'blurry' }],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt: 'cafe',
        uc: 'blurry',
        characterIds: ['c-1'],
        positions: { 'c-1': 'B3' },
        own: createDefaultWorkbenchParts(),
        syncedDocumentRevision: 1,
        updatedAt: '2026-12-03T00:00:00.000Z',
    }
    const authoringScene: SceneAuthoringRecord = {
        id: 's-1',
        name: '카페',
        scenePrompt: 'cafe',
        generationFolderId: 'generation-folder-default',
        artifactRefs: [],
        createdAt: 1700000000000,
    }
    const sceneDocuments: SceneDocument[] = [{
        schemaVersion: 1,
        presetId: 'default',
        revision: 1,
        scenes: [authoringScene],
        updatedAt: '2026-12-03T00:00:00.000Z',
    }]
    return {
        state,
        scenes: { 's-1': sceneRecord },
        presets,
        characters,
        folders: {
            schemaVersion: 2,
            workspaceId: 'local',
            revision: 1,
            folders: [{
                id: 'generation-folder-default',
                displayName: '기본 출력',
                pathSegment: 'NAI_Blue_Output',
                parentId: null,
                rootDirectory: 'E:/Output',
                useAbsolutePath: true,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            }],
        },
        sceneDocuments,
    }
}

describe('application/workbench/workbench-commands', () => {
    it('creates real disk folders and rolls back newly created empty dir when authorization fails', async () => {
        const dataset = makeDataset()
        const { disk, dirs } = createMemoryDisk()

        const created = await createRealSceneFolderCommand({
            disk,
            dataset,
            parentFolderId: 'generation-folder-default',
            folderName: '포토부스',
            newFolderId: 'folder-pb',
        })
        expect(created.ok).toBe(true)
        if (created.ok) {
            expect(created.diskPath).toBe('E:/Output/포토부스')
            expect(dirs.has('E:/Output/포토부스')).toBe(true)
            expect(created.nextState.registeredFolderIds).toContain('folder-pb')
        }

        // Failure rollback removes newly created empty directory
        const failing = createMemoryDisk({ failAuthorize: true })
        const failed = await createRealSceneFolderCommand({
            disk: failing.disk,
            dataset,
            parentFolderId: 'generation-folder-default',
            folderName: '롤백폴더',
            newFolderId: 'folder-rb',
        })
        expect(failed.ok).toBe(false)
        expect(failing.dirs.has('E:/Output/롤백폴더')).toBe(false)

        // Library folder creation creates real disk folder under Presets/Characters root
        const libCreated = await createRealLibraryFolderCommand({
            disk,
            state: dataset.state,
            kind: 'preset',
            folderName: '구도',
        })
        expect(libCreated.ok).toBe(true)
        if (libCreated.ok) {
            expect(dirs.has('E:/Lib/Presets/구도')).toBe(true)
            expect(libCreated.nextState.libFolders.preset).toContain('구도')
        }
    })

    it('deletes presets and characters to trash and restores exact flow slots and scene indices', () => {
        const dataset = makeDataset()
        expect(queryUsedIn(dataset, 'preset', 'p-1')).toEqual({
            sceneIds: ['s-1'],
            characterIds: ['c-1'],
        })

        const delPreset = deletePresetsToTrashCommand({ dataset, presetIds: ['p-1'] })
        expect(delPreset.presets).toEqual([])
        expect(delPreset.scenes['s-1'].flow.some(e => e.kind === 'preset')).toBe(false)
        expect(delPreset.characters[0].flow.some(e => e.kind === 'preset')).toBe(false)
        expect(delPreset.trashed[0].links).toHaveLength(2)

        const restoredPreset = restorePresetsFromTrashCommand({
            dataset: { ...dataset, presets: delPreset.presets, scenes: delPreset.scenes, characters: delPreset.characters },
            payloads: delPreset.trashed,
        })
        expect(restoredPreset.scenes['s-1'].flow[1]).toEqual({ kind: 'preset', presetId: 'p-1' })
        expect(restoredPreset.characters[0].flow[0]).toEqual({ kind: 'preset', presetId: 'p-1' })

        const delChar = deleteCharactersToTrashCommand({ dataset, characterIds: ['c-1'] })
        expect(delChar.scenes['s-1'].characterIds).toEqual([])
        const restoredChar = restoreCharactersFromTrashCommand({
            dataset: { ...dataset, characters: delChar.characters, scenes: delChar.scenes },
            payloads: delChar.trashed,
        })
        expect(restoredChar.scenes['s-1'].characterIds).toEqual(['c-1'])
    })

    it('supports forkPreset, updatePreset UC sync, togglePart, position, refImages, and folder tree queries', () => {
        const dataset = makeDataset()
        const forked = forkPresetCommand({
            dataset,
            ownerKind: 'scene',
            ownerId: 's-1',
            oldPresetId: 'p-1',
            newPreset: { id: 'p-2', folder: '그림체', name: '셀화 사본', prompt: 'soft cel', uc: '' },
        })
        expect(forked?.presets).toHaveLength(2)
        expect(forked?.scenes['s-1'].flow[1]).toEqual({ kind: 'preset', presetId: 'p-2' })
        // Empty UC on forked preset automatically removes preset chip from ucFlow
        expect(forked?.scenes['s-1'].ucFlow.some(e => e.kind === 'preset')).toBe(false)

        const updatedPreset = updatePresetCommand({
            dataset: { ...dataset, presets: forked!.presets, scenes: forked!.scenes },
            presetId: 'p-2',
            patch: { uc: 'worst quality' },
        })
        expect(updatedPreset?.scenes['s-1'].ucFlow.some(e => e.kind === 'preset' && e.presetId === 'p-2')).toBe(true)

        const toggled = toggleWorkbenchPartCommand({
            state: dataset.state,
            scene: dataset.scenes['s-1'],
            part: 'settings',
        })
        expect(toggled.isShared).toBe(false)
        expect(toggled.state.pins).not.toContain('settings')

        const movedPos = setSceneCharacterPositionCommand(dataset.scenes['s-1'], 'c-1', 'D4')
        expect(movedPos.positions['c-1']).toBe('D4')

        const withRef = updateRefImagesCommand({
            state: dataset.state,
            scene: dataset.scenes['s-1'],
            refKind: 'precise',
            op: { kind: 'add', image: { id: 'ref-1', name: 'pose.png' } },
        })
        expect(withRef.state.shared.refs.precise).toBe(true)
        expect(withRef.state.shared.refs.preciseImages).toHaveLength(1)

        const tree = queryWorkbenchFolderTree({ dataset, defaultOutputRoot: 'E:/Output' })
        expect(tree.rows.some(r => r.path === 'E:/Output')).toBe(true)
    })

    it('stores a preset name exactly as typed and trims it only on request', () => {
        const rename = (name: string, normalizeName?: boolean) => updatePresetCommand({
            dataset: makeDataset(), presetId: 'p-1', patch: { name }, normalizeName,
        })!.presets[0].name
        for (const name of ['', ' ', '작화 ', '작화 조명']) expect(rename(name)).toBe(name)
        expect(rename('  작화 조명 ', true)).toBe('작화 조명')
        expect(rename('   ', true)).toBe('')
    })

    it('keeps the name when another field changes and syncs UC in scenes and characters together with a name', () => {
        const dataset = makeDataset()
        expect(updatePresetCommand({ dataset, presetId: 'p-1', patch: { prompt: 'x' } })!.presets[0].name).toBe('셀화')

        const renamed = updatePresetCommand({ dataset, presetId: 'p-1', patch: { name: '' } })!
        expect(renamed.scenes).toBe(dataset.scenes)
        expect(renamed.characters).toBe(dataset.characters)

        const cleared = updatePresetCommand({ dataset, presetId: 'p-1', patch: { name: '', uc: '' } })!
        expect(cleared.presets[0]).toMatchObject({ name: '', uc: '' })
        expect(cleared.scenes['s-1'].ucFlow.some(e => e.kind === 'preset')).toBe(false)
        expect(cleared.characters[0].ucFlow.some(e => e.kind === 'preset')).toBe(false)

        const restored = updatePresetCommand({ dataset: { ...dataset, ...cleared }, presetId: 'p-1', patch: { uc: '3d' } })!
        expect(restored.scenes['s-1'].ucFlow.some(e => e.kind === 'preset')).toBe(true)
        expect(restored.characters[0].ucFlow.some(e => e.kind === 'preset')).toBe(true)
    })

    it('projects workbench scenes cleanly to SceneAuthoringRecord v1 and resyncs when MCP patches advance revision', () => {
        const dataset = makeDataset()
        const projected = projectWorkbenchToSceneAuthoring({
            baseRecord: dataset.sceneDocuments[0].scenes[0],
            state: dataset.state,
            workbenchScene: dataset.scenes['s-1'],
            presets: dataset.presets,
            characters: dataset.characters,
        })
        expect(projected.prompts?.additional).toBe('masterpiece, cel shading, cafe')
        expect(projected.prompts?.negative).toBe('lowres, 3d, blurry')
        expect(projected.characterCaptions?.[0]?.prompt).toBe('cel shading, girl, silver hair')
        expect(projected.characterCaptions?.[0]?.position).toEqual({ x: 0.3, y: 0.5 })

        // Simulate MCP `scene.patch_many` advancing document revision to 2
        const mcpDoc: SceneDocument = {
            ...dataset.sceneDocuments[0],
            revision: 2,
            scenes: [{
                ...projected,
                prompts: { base: 'mcp base', additional: 'mcp scene', character: '', negative: 'mcp uc', characterNegative: '' },
            }],
        }
        const synced = syncSceneWorkbenchFromMcpDocument({
            document: mcpDoc,
            scene: mcpDoc.scenes[0],
            existing: dataset.scenes['s-1'],
        })
        expect(synced.unpackedPresetChips).toBe(true)
        expect(synced.record.syncedDocumentRevision).toBe(2)
        expect(synced.record.prompt).toBe('mcp base, mcp scene')
        expect(synced.record.uc).toBe('mcp uc')
    })

    it('restores scope for an already registered folder without creating it, and fails loud when it cannot', async () => {
        const dataset = makeDataset()

        const restoring = createMemoryDisk({ restoreAccess: 'restored' })
        const restored = await registerExternalSceneFolderCommand({
            disk: restoring.disk,
            dataset,
            selectedPath: 'E:\\Output',
            newFolderId: 'folder-unused',
            nowIso: '2026-12-21T00:00:00.000Z',
        })
        expect(restored.ok).toBe(true)
        if (restored.ok) {
            expect(restored.alreadyRegistered).toBe(true)
            expect(restored.folder.id).toBe('generation-folder-default')
            expect(restored.nextState.activeFolderId).toBe('generation-folder-default')
            expect(restored.nextFolders).toBe(dataset.folders)
        }
        expect(restoring.restored).toEqual(['E:/Output'])
        // The non-creating restore path is used instead of authorize (which would mkdir a missing folder).
        expect(restoring.authorized).toEqual([])

        const missing = createMemoryDisk({ restoreAccess: 'missing' })
        const missingResult = await registerExternalSceneFolderCommand({
            disk: missing.disk,
            dataset,
            selectedPath: 'E:/Output',
            newFolderId: 'folder-unused',
        })
        expect(missingResult.ok).toBe(false)
        if (!missingResult.ok) expect(missingResult.reason).toContain('E:/Output')
        expect(missing.authorized).toEqual([])

        const throwing = createMemoryDisk({ restoreAccess: 'throws' })
        const throwingResult = await registerExternalSceneFolderCommand({
            disk: throwing.disk,
            dataset,
            selectedPath: 'E:/Output',
            newFolderId: 'folder-unused',
        })
        expect(throwingResult).toEqual({ ok: false, reason: 'scope restore denied' })

        // Ports without the restore capability fall back to authorizeDirectory, still failing cleanly.
        const legacy = createMemoryDisk()
        const legacyResult = await registerExternalSceneFolderCommand({
            disk: legacy.disk,
            dataset,
            selectedPath: 'E:/Output',
            newFolderId: 'folder-unused',
        })
        expect(legacyResult.ok).toBe(true)
        expect(legacy.authorized).toEqual(['E:/Output'])

        const legacyDenied = createMemoryDisk({ failAuthorize: true })
        const legacyDeniedResult = await registerExternalSceneFolderCommand({
            disk: legacyDenied.disk,
            dataset,
            selectedPath: 'E:/Output',
            newFolderId: 'folder-unused',
        })
        expect(legacyDeniedResult).toEqual({ ok: false, reason: 'authorize denied' })
    })
})
