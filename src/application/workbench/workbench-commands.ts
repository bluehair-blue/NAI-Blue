/**
 * Screen-ready workbench queries and commands for scenes, presets, characters,
 * prompt/UC flows, trash restore, and real-disk folders (Phase 3 Scope #4 & #5, ADR-021).
 *
 * Dependencies: domain/* and application/scene/scene-repository.ts only.
 * Interacts with: UI screens (Phase 5/7/8), MCP projection sync, unit tests.
 * Why: centralizes all mutations as pure/transactional operations with failure rollback
 * and exact trash-link restoration before screens are attached.
 */

import {
    isGenerationFolderDocument,
    isGenerationFolderName,
    type GenerationFolderDocument,
    type GenerationFolderV2,
} from '@/domain/generation-folders'
import {
    assembleCharacterPrompts,
    assembleScenePrompts,
    capturePresetLinkFromOwner,
    dropFlowItemInOwner,
    gridCellToCoords,
    legacyQualityToggleToPreset,
    linkPresetInOwner,
    moveFlowItemInOwner,
    parsePromptToFlow,
    qualityPresetToLegacyToggle,
    resolveEffectiveSceneParts,
    restorePresetLinkToOwner,
    serializeOwnFlow,
    setFlowSlotInOwner,
    swapPresetInOwner,
    syncUcPresetsFlow,
    toggleFlowBreakInOwner,
    ucPresetIdToIndex,
    ucPresetIndexToId,
    unlinkPresetInOwner,
    unpackGlobalInScene,
    unpackPresetInOwner,
    unpackUcPresetInScene,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import {
    buildWorkbenchFolderTree,
    expandLibraryFolderAncestors,
    filterWorkbenchFolderRows,
    isLibraryFolderOrDescendant,
    isPathUnder,
    joinDiskPath,
    normalizeDiskPath,
    normalizeLibraryFolderPath,
    rewriteLibraryFolderPrefix,
    sanitizeDiskFolderSegment,
    type WorkbenchFolderTreeNode,
    type WorkbenchFolderTreeRow,
} from '@/domain/workbench/folder-tree'
import {
    createDefaultWorkbenchParts,
    DEFAULT_LIBRARY_FOLDER_NAME,
    type CharacterPositionValue,
    type GalleryContentMode,
    type PromptFlowEntry,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type TrashFlowRestoreLink,
    type UcFlowEntry,
    type WorkbenchCharacterRecord,
    type WorkbenchPartKey,
    type WorkbenchParts,
    type WorkbenchRefImageItem,
    type WorkbenchRefKind,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import { normalizeWorkbenchSettingsForModel } from '@/domain/workbench/model-normalization'
import { SINGLE_IMAGE_SCENE_ID } from '@/domain/image-output/output-naming'
import type { SceneAuthoringRecord, SceneDocument } from '@/application/scene/scene-repository'
import type { WorkbenchDiskPort, WorkbenchStorageRoots } from './workbench-repository'

export interface WorkbenchDataset {
    readonly state: WorkbenchStateDocument
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly folders: GenerationFolderDocument
    readonly sceneDocuments: readonly SceneDocument[]
}

export interface TrashedPresetPayload {
    readonly item: PromptPresetRecord
    readonly folder: string
    readonly links: readonly TrashFlowRestoreLink[]
}

export interface TrashedCharacterPayload {
    readonly item: WorkbenchCharacterRecord
    readonly folder: string
    readonly sceneLinks: ReadonlyArray<{ readonly sceneId: string; readonly index: number }>
}

export function buildPresetLookup(
    presets: readonly PromptPresetRecord[],
): Readonly<Record<string, PromptPresetRecord | undefined>> {
    const map: Record<string, PromptPresetRecord> = {}
    for (const preset of presets) map[preset.id] = preset
    return map
}

export function buildFlowContext(dataset: Pick<WorkbenchDataset, 'state' | 'presets'>): FlowContext {
    return {
        base: dataset.state.base,
        uc: dataset.state.uc,
        presetById: buildPresetLookup(dataset.presets),
    }
}

/** Resolves a GenerationFolderV2's physical disk path using rootDirectory + ancestor pathSegments. */
export function resolveGenerationFolderDiskPath(
    folderId: string,
    folders: readonly GenerationFolderV2[],
    defaultOutputRoot: string,
): string {
    const byId = new Map(folders.map(f => [f.id, f]))
    const segments: string[] = []
    let rootDir: string | null = null
    let useAbsolute = false
    const visited = new Set<string>()

    let cursor: string | null = folderId
    while (cursor && !visited.has(cursor)) {
        visited.add(cursor)
        const folder = byId.get(cursor)
        if (!folder) break
        if (folder.parentId === null) {
            rootDir = folder.rootDirectory
            useAbsolute = folder.useAbsolutePath
            // Root default folder lives directly at defaultOutputRoot; explicit non-empty pathSegment nests under it.
            if (!rootDir && folder.pathSegment && folder.id !== 'generation-folder-default') {
                segments.unshift(folder.pathSegment)
            }
            break
        }
        segments.unshift(folder.pathSegment)
        cursor = folder.parentId
    }

    const normOutputRoot = normalizeDiskPath(defaultOutputRoot)
    const normRootDir = rootDir ? normalizeDiskPath(rootDir) : null
    const base = useAbsolute && normRootDir
        ? normRootDir
        : normRootDir
            ? (normOutputRoot.toLowerCase().endsWith(`/${normRootDir.toLowerCase()}`) || normOutputRoot.toLowerCase() === normRootDir.toLowerCase()
                ? normOutputRoot
                : joinDiskPath(normOutputRoot, normRootDir))
            : normOutputRoot
    return joinDiskPath(base, ...segments)
}

/** Every registered folder's directory; Scene folders are named around these. */
export function generationFolderDiskPaths(folders: readonly GenerationFolderV2[], defaultOutputRoot: string): string[] {
    return folders.map(folder => resolveGenerationFolderDiskPath(folder.id, folders, defaultOutputRoot))
}

/**
 * Query: ids of folders whose disk path is `scopePath` itself or lies beneath it.
 * The folder tree image count and the gallery image query share this one rule so both totals match.
 */
export function collectFolderIdsUnderPath(
    scopePath: string,
    folderPathById: ReadonlyMap<string, string>,
): string[] {
    const ids: string[] = []
    for (const [id, path] of folderPathById) {
        if (isPathUnder(path, scopePath)) ids.push(id)
    }
    return ids
}

/** Query: scenes stored in `targetPath` or beneath it; a scene whose folder is unknown resolves to the default root. */
export function countScenesUnderFolderPath(input: {
    readonly sceneFolderIds: readonly string[]
    readonly folders: readonly GenerationFolderV2[]
    readonly defaultOutputRoot: string
    readonly targetPath: string
}): number {
    let count = 0
    for (const folderId of input.sceneFolderIds) {
        const scenePath = resolveGenerationFolderDiskPath(folderId, input.folders, input.defaultOutputRoot)
        if (isPathUnder(scenePath, input.targetPath)) count += 1
    }
    return count
}

/** Query: a folder without scenes opens in image view so outputs (including MCP generations) show up at once. */
export function resolveGalleryModeAfterFolderRegistration(
    current: GalleryContentMode,
    scenesInTarget: number,
): GalleryContentMode {
    return scenesInTarget === 0 ? 'images' : current
}

/** Query: user-facing reason for a failed folder scan; the raw native message is kept for support. */
export function describeFolderScanFailure(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error ?? '')
    const guidance = /symlink|junction/i.test(raw)
        ? '바로 가기(심볼릭 링크·정션)로 연결된 폴더는 안전을 위해 색인하지 않아요. 실제 폴더를 직접 선택해 주세요.'
        : /outside authorized|no authorized roots/i.test(raw)
            ? '앱이 이 폴더에 접근할 권한을 얻지 못했어요. 폴더를 다시 추가해 주세요.'
            : /inaccessible|not a regular accessible directory|failed to read directory/i.test(raw)
                ? '폴더를 읽을 수 없어요. 폴더가 있는지, 접근 권한이 있는지 확인해 주세요.'
                : /safe length limit/i.test(raw)
                    ? '폴더 경로가 너무 길어 색인할 수 없어요. 더 짧은 경로의 폴더를 선택해 주세요.'
                    : null
    if (!guidance) return raw || '알 수 없는 오류로 이미지를 색인하지 못했어요.'
    return raw ? `${guidance} (${raw})` : guidance
}

/** Query: builds folder tree rows from registered folders & scene folders. */
export function queryWorkbenchFolderTree(input: {
    readonly dataset: WorkbenchDataset
    readonly defaultOutputRoot: string
    readonly missingPaths?: ReadonlySet<string>
    readonly rootMode?: 'parent' | 'drive'
    readonly query?: string
    readonly expandAll?: boolean
}): { readonly roots: readonly WorkbenchFolderTreeNode[]; readonly rows: readonly WorkbenchFolderTreeRow[] } {
    const folders = input.dataset.folders.folders
    const registeredPaths = input.dataset.state.registeredFolderIds.map(id =>
        resolveGenerationFolderDiskPath(id, folders, input.defaultOutputRoot),
    )
    const scenePaths: string[] = []
    for (const doc of input.dataset.sceneDocuments) {
        for (const scene of doc.scenes) {
            const folderId = scene.generationFolderId ?? 'generation-folder-default'
            scenePaths.push(resolveGenerationFolderDiskPath(folderId, folders, input.defaultOutputRoot))
        }
    }
    const roots = buildWorkbenchFolderTree({
        registeredPaths,
        scenePaths,
        missingPaths: input.missingPaths,
        rootMode: input.rootMode ?? 'parent',
    })
    const collapsedPaths = new Set(
        input.dataset.state.collapsedFolderIds.map(id =>
            resolveGenerationFolderDiskPath(id, folders, input.defaultOutputRoot),
        ),
    )
    const rows = filterWorkbenchFolderRows({
        roots,
        collapsedPaths,
        query: input.query,
        expandAll: input.expandAll,
    })
    return { roots, rows }
}

/** Query: lists where a preset or character is used (`쓰는 곳`). */
export function queryUsedIn(
    dataset: Pick<WorkbenchDataset, 'scenes' | 'characters'>,
    kind: 'preset' | 'character',
    id: string,
): { readonly sceneIds: readonly string[]; readonly characterIds: readonly string[] } {
    // The single-image draft is not a Scene the user could open from a usage list.
    const sceneList = Object.values(dataset.scenes).filter(scene => scene.sceneId !== SINGLE_IMAGE_SCENE_ID)
    if (kind === 'preset') {
        const sceneIds = sceneList
            .filter(scene => scene.flow.some(entry => entry.kind === 'preset' && entry.presetId === id))
            .map(scene => scene.sceneId)
        const characterIds = dataset.characters
            .filter(char => char.flow.some(entry => entry.kind === 'preset' && entry.presetId === id))
            .map(char => char.id)
        return { sceneIds, characterIds }
    }
    const sceneIds = sceneList
        .filter(scene => scene.characterIds.includes(id))
        .map(scene => scene.sceneId)
    return { sceneIds, characterIds: [] }
}

/**
 * Command: creates a real disk folder under `parentPath` (enforcing Android AppData-only policy)
 * and registers a new `GenerationFolderV2` + `registeredFolderIds`. Rolls back empty dir if commit fails.
 */
export async function createRealSceneFolderCommand(input: {
    readonly disk: WorkbenchDiskPort
    readonly dataset: WorkbenchDataset
    readonly parentFolderId: string | null
    readonly folderName: string
    readonly newFolderId: string
    readonly nowIso?: string
}): Promise<{
    readonly ok: true
    readonly folder: GenerationFolderV2
    readonly diskPath: string
    readonly nextFolders: GenerationFolderDocument
    readonly nextState: WorkbenchStateDocument
} | { readonly ok: false; readonly reason: string }> {
    const roots = await input.disk.getStorageRoots()
    const { segment } = sanitizeDiskFolderSegment(input.folderName)
    if (!segment) return { ok: false, reason: '폴더 이름이 비어 있어요.' }

    if (input.dataset.folders.folders.some(f => f.id === input.newFolderId)) {
        return { ok: false, reason: '같은 폴더 ID가 이미 존재해요.' }
    }
    const siblingExists = input.dataset.folders.folders.some(f =>
        f.parentId === input.parentFolderId && f.pathSegment.toLowerCase() === segment.toLowerCase(),
    )
    if (siblingExists) {
        return { ok: false, reason: '같은 위치에 같은 이름의 폴더가 이미 있어요.' }
    }

    const parentPath = input.parentFolderId
        ? resolveGenerationFolderDiskPath(input.parentFolderId, input.dataset.folders.folders, roots.outputRoot)
        : roots.outputRoot

    const targetPath = joinDiskPath(parentPath, segment)
    if (roots.isMobile && !isPathUnder(targetPath, roots.outputRoot)) {
        return { ok: false, reason: 'Android에서는 앱 전용 폴더 아래에만 새 폴더를 만들 수 있어요.' }
    }

    const rawDisplay = input.folderName.trim()
    const displayName = isGenerationFolderName(rawDisplay) ? rawDisplay : segment

    const newFolder: GenerationFolderV2 = {
        id: input.newFolderId,
        displayName,
        pathSegment: segment,
        parentId: input.parentFolderId,
        rootDirectory: input.parentFolderId === null
            ? (roots.isMobile ? segment : targetPath)
            : null,
        useAbsolutePath: input.parentFolderId === null ? !roots.isMobile : false,
        commonPrompt: '',
        autoUpload: false,
        r2ProfilePolicy: { mode: 'inherit' },
        r2BucketPolicy: { mode: 'inherit' },
        r2PrefixPolicy: { mode: 'inherit' },
    }

    const nextFolders: GenerationFolderDocument = {
        ...input.dataset.folders,
        revision: input.dataset.folders.revision + 1,
        folders: [...input.dataset.folders.folders, newFolder],
    }
    if (!isGenerationFolderDocument(nextFolders)) {
        return { ok: false, reason: '폴더 문서 형식 검증에 실패했어요.' }
    }

    const existedBefore = await input.disk.exists(targetPath)
    try {
        if (!existedBefore) {
            await input.disk.mkdir(targetPath)
        }
        await input.disk.authorizeDirectory(targetPath)
    } catch (error) {
        if (!existedBefore && await input.disk.isEmptyDir(targetPath)) {
            await input.disk.removeEmptyDir(targetPath).catch(() => undefined)
        }
        return { ok: false, reason: error instanceof Error ? error.message : '폴더를 만들거나 권한을 얻지 못했어요.' }
    }

    const nextState: WorkbenchStateDocument = {
        ...input.dataset.state,
        registeredFolderIds: [...new Set([...input.dataset.state.registeredFolderIds, newFolder.id])],
        updatedAt: input.nowIso ?? new Date().toISOString(),
    }

    return { ok: true, folder: newFolder, diskPath: targetPath, nextFolders, nextState }
}

/**
 * Command: registers an existing disk folder selected via the system folder picker
 * into `GenerationFolderV2` + `registeredFolderIds` and authorizes native access.
 * Re-adding an already registered folder restores its access scope instead of creating anything.
 */
export async function registerExternalSceneFolderCommand(input: {
    readonly disk: WorkbenchDiskPort
    readonly dataset: WorkbenchDataset
    readonly selectedPath: string
    readonly newFolderId: string
    readonly nowIso?: string
}): Promise<{
    readonly ok: true
    readonly folder: GenerationFolderV2
    readonly diskPath: string
    readonly alreadyRegistered: boolean
    readonly nextFolders: GenerationFolderDocument
    readonly nextState: WorkbenchStateDocument
} | { readonly ok: false; readonly reason: string }> {
    const roots = await input.disk.getStorageRoots()
    const normalizedTarget = normalizeDiskPath(input.selectedPath)
    if (!normalizedTarget) return { ok: false, reason: '폴더 경로가 비어 있어요.' }
    if (roots.isMobile && !isPathUnder(normalizedTarget, roots.outputRoot)) {
        return { ok: false, reason: 'Android에서는 앱 전용 폴더 아래만 등록할 수 있어요.' }
    }

    const existing = input.dataset.folders.folders.find(folder => {
        const resolved = normalizeDiskPath(
            resolveGenerationFolderDiskPath(folder.id, input.dataset.folders.folders, roots.outputRoot),
        )
        return resolved.toLowerCase() === normalizedTarget.toLowerCase()
    })
    if (existing) {
        // Scope grants live in memory per boot, so a re-added folder must be re-authorized without creating it.
        try {
            if (input.disk.restoreDirectoryAccess) {
                const restored = await input.disk.restoreDirectoryAccess(normalizedTarget)
                if (!restored) {
                    return { ok: false, reason: `이미 등록된 폴더에 접근할 수 없어요. 폴더가 있는지 확인해 주세요: ${normalizedTarget}` }
                }
            } else {
                await input.disk.authorizeDirectory(normalizedTarget)
            }
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : '이미 등록된 폴더의 권한을 다시 얻지 못했어요.' }
        }
        const nextState: WorkbenchStateDocument = {
            ...input.dataset.state,
            registeredFolderIds: [...new Set([...input.dataset.state.registeredFolderIds, existing.id])],
            activeFolderId: existing.id,
            updatedAt: input.nowIso ?? new Date().toISOString(),
        }
        return {
            ok: true,
            folder: existing,
            diskPath: normalizedTarget,
            alreadyRegistered: true,
            nextFolders: input.dataset.folders,
            nextState,
        }
    }

    const leafRaw = normalizedTarget.split('/').filter(Boolean).pop() ?? '폴더'
    const { segment } = sanitizeDiskFolderSegment(leafRaw)
    const displayName = isGenerationFolderName(leafRaw) ? leafRaw : (segment || '폴더')

    try {
        await input.disk.authorizeDirectory(normalizedTarget)
    } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : '선택한 폴더 권한을 얻지 못했어요.' }
    }

    const newFolder: GenerationFolderV2 = {
        id: input.newFolderId,
        displayName,
        pathSegment: segment || 'folder',
        parentId: null,
        rootDirectory: normalizedTarget,
        useAbsolutePath: true,
        commonPrompt: '',
        autoUpload: false,
        r2ProfilePolicy: { mode: 'inherit' },
        r2BucketPolicy: { mode: 'inherit' },
        r2PrefixPolicy: { mode: 'inherit' },
    }

    const nextFolders: GenerationFolderDocument = {
        ...input.dataset.folders,
        revision: input.dataset.folders.revision + 1,
        folders: [...input.dataset.folders.folders, newFolder],
    }
    if (!isGenerationFolderDocument(nextFolders)) {
        return { ok: false, reason: '폴더 문서 형식 검증에 실패했어요.' }
    }

    const nextState: WorkbenchStateDocument = {
        ...input.dataset.state,
        registeredFolderIds: [...new Set([...input.dataset.state.registeredFolderIds, newFolder.id])],
        activeFolderId: newFolder.id,
        updatedAt: input.nowIso ?? new Date().toISOString(),
    }

    return {
        ok: true,
        folder: newFolder,
        diskPath: normalizedTarget,
        alreadyRegistered: false,
        nextFolders,
        nextState,
    }
}

/** Resolves a normalized library folder name to its confined disk path under Presets/Characters root. */
export function resolveLibraryFolderDiskPath(
    roots: Pick<WorkbenchStorageRoots, 'presetsRoot' | 'charactersRoot'>,
    kind: 'preset' | 'character',
    folderName: string,
): { readonly ok: true; readonly normalizedFolder: string; readonly diskPath: string } | { readonly ok: false; readonly reason: string } {
    const normalized = normalizeLibraryFolderPath(folderName)
    if (!normalized) {
        return { ok: false, reason: '올바른 폴더 이름이 아니에요. 역슬래시·..·빈 이름은 쓸 수 없어요.' }
    }
    const baseRoot = kind === 'preset' ? roots.presetsRoot : roots.charactersRoot
    const diskPath = joinDiskPath(baseRoot, ...normalized.split('/'))
    if (!isPathUnder(diskPath, baseRoot)) {
        return { ok: false, reason: '허용된 자료 폴더 바깥 경로예요.' }
    }
    return { ok: true, normalizedFolder: normalized, diskPath }
}

/**
 * Command: creates a real disk library folder under `NAI_Blue_Library/Presets/<name>`
 * or `NAI_Blue_Library/Characters/<name>` (ADR-021 #2).
 * Supports nested relative folders (`부모/자식`), rolls back newly created empty dirs on error,
 * and returns `{ ok: false, reason }` instead of throwing.
 */
export async function createRealLibraryFolderCommand(input: {
    readonly disk: WorkbenchDiskPort
    readonly state: WorkbenchStateDocument
    readonly kind: 'preset' | 'character'
    readonly folderName: string
    readonly allowExisting?: boolean
    readonly nowIso?: string
}): Promise<{
    readonly ok: true
    readonly folderName: string
    readonly diskPath: string
    readonly nextState: WorkbenchStateDocument
} | { readonly ok: false; readonly reason: string }> {
    let roots: WorkbenchStorageRoots
    try {
        roots = await input.disk.getStorageRoots()
    } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : '저장소 루트 경로를 확인하지 못했어요.' }
    }
    const resolved = resolveLibraryFolderDiskPath(roots, input.kind, input.folderName)
    if (!resolved.ok) return resolved
    const { normalizedFolder, diskPath } = resolved

    const existing = input.state.libFolders[input.kind]
    const alreadyExists = existing.some(name => name.toLowerCase() === normalizedFolder.toLowerCase())
    if (alreadyExists && !input.allowExisting) {
        return { ok: false, reason: '같은 이름의 폴더가 이미 있어요.' }
    }

    let existedBefore = false
    try {
        existedBefore = await input.disk.exists(diskPath)
        if (!existedBefore) {
            await input.disk.mkdir(diskPath)
        }
        await input.disk.authorizeDirectory(diskPath)
    } catch (error) {
        if (!existedBefore && await input.disk.isEmptyDir(diskPath).catch(() => false)) {
            await input.disk.removeEmptyDir(diskPath).catch(() => undefined)
        }
        return { ok: false, reason: error instanceof Error ? error.message : '폴더를 만들거나 권한을 얻지 못했어요.' }
    }

    const nextFolderList = [...existing]
    for (const ancestor of expandLibraryFolderAncestors(normalizedFolder)) {
        if (!nextFolderList.some(name => name.toLowerCase() === ancestor.toLowerCase())) {
            nextFolderList.push(ancestor)
        }
    }

    const nextState: WorkbenchStateDocument = {
        ...input.state,
        libFolders: {
            ...input.state.libFolders,
            [input.kind]: nextFolderList,
        },
        updatedAt: input.nowIso ?? new Date().toISOString(),
    }
    return { ok: true, folderName: normalizedFolder, diskPath, nextState }
}

/**
 * Command: renames a real disk library folder (and its nested descendants) cleanly on Windows
 * (including case-only renames via 2-step temp path), updating `libFolders` and all presets/characters.
 */
export async function renameRealLibraryFolderCommand(input: {
    readonly disk: WorkbenchDiskPort
    readonly state: WorkbenchStateDocument
    readonly kind: 'preset' | 'character'
    readonly oldFolderName: string
    readonly newFolderName: string
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly nowIso?: string
}): Promise<{
    readonly ok: true
    readonly oldFolderName: string
    readonly newFolderName: string
    readonly fromPath: string
    readonly toPath: string
    readonly nextState: WorkbenchStateDocument
    readonly nextPresets: readonly PromptPresetRecord[]
    readonly nextCharacters: readonly WorkbenchCharacterRecord[]
    readonly rollbackDisk: () => Promise<void>
} | { readonly ok: false; readonly reason: string }> {
    const oldNorm = normalizeLibraryFolderPath(input.oldFolderName)
    if (!oldNorm) return { ok: false, reason: '원본 폴더 이름이 올바르지 않아요.' }
    if (oldNorm === DEFAULT_LIBRARY_FOLDER_NAME) {
        return { ok: false, reason: `'${DEFAULT_LIBRARY_FOLDER_NAME}' 기본 폴더는 이름을 바꿀 수 없어요.` }
    }

    const roots = await input.disk.getStorageRoots()
    const fromResolved = resolveLibraryFolderDiskPath(roots, input.kind, oldNorm)
    if (!fromResolved.ok) return fromResolved
    const toResolved = resolveLibraryFolderDiskPath(roots, input.kind, input.newFolderName)
    if (!toResolved.ok) return toResolved

    const newNorm = toResolved.normalizedFolder
    if (newNorm === oldNorm) {
        return {
            ok: true,
            oldFolderName: oldNorm,
            newFolderName: newNorm,
            fromPath: fromResolved.diskPath,
            toPath: toResolved.diskPath,
            nextState: input.state,
            nextPresets: input.presets,
            nextCharacters: input.characters,
            rollbackDisk: async () => undefined,
        }
    }
    if (newNorm === DEFAULT_LIBRARY_FOLDER_NAME) {
        return { ok: false, reason: `'${DEFAULT_LIBRARY_FOLDER_NAME}' 이름은 기본 폴더 전용이에요.` }
    }
    if (isLibraryFolderOrDescendant(newNorm, oldNorm) && newNorm.toLowerCase() !== oldNorm.toLowerCase()) {
        return { ok: false, reason: '폴더를 자기 자신의 하위 폴더로 옮길 수 없어요.' }
    }

    const existing = input.state.libFolders[input.kind]
    const isCaseOnly = newNorm.toLowerCase() === oldNorm.toLowerCase()
    if (!isCaseOnly && existing.some(name => name.toLowerCase() === newNorm.toLowerCase())) {
        return { ok: false, reason: '같은 이름의 폴더가 이미 있어요.' }
    }

    const fromExists = await input.disk.exists(fromResolved.diskPath)
    const toExists = await input.disk.exists(toResolved.diskPath)
    if (!isCaseOnly && toExists) {
        return { ok: false, reason: '디스크에 같은 이름의 폴더가 이미 있어 덮어쓸 수 없어요.' }
    }

    // Ensure parent directory exists when renaming into a nested path.
    const parentSegments = newNorm.split('/').slice(0, -1)
    if (parentSegments.length > 0) {
        const baseRoot = input.kind === 'preset' ? roots.presetsRoot : roots.charactersRoot
        const parentDiskPath = joinDiskPath(baseRoot, ...parentSegments)
        try {
            if (!(await input.disk.exists(parentDiskPath))) {
                await input.disk.mkdir(parentDiskPath)
            }
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : '상위 폴더를 만들지 못했어요.' }
        }
    }

    let renamedOnDisk = false
    let createdOnDisk = false
    const rollbackDisk = async () => {
        if (renamedOnDisk) {
            if (isCaseOnly) {
                const tempPath = `${toResolved.diskPath}.__rollback_${Date.now().toString(36)}`
                await input.disk.renameDir(toResolved.diskPath, tempPath).catch(() => undefined)
                await input.disk.renameDir(tempPath, fromResolved.diskPath).catch(() => undefined)
            } else {
                await input.disk.renameDir(toResolved.diskPath, fromResolved.diskPath).catch(() => undefined)
            }
        } else if (createdOnDisk) {
            await input.disk.removeEmptyDir(toResolved.diskPath).catch(() => undefined)
        }
    }

    try {
        if (fromExists) {
            if (isCaseOnly) {
                const tempPath = `${fromResolved.diskPath}.__renaming_${Date.now().toString(36)}`
                await input.disk.renameDir(fromResolved.diskPath, tempPath)
                try {
                    await input.disk.renameDir(tempPath, toResolved.diskPath)
                } catch (secondErr) {
                    await input.disk.renameDir(tempPath, fromResolved.diskPath).catch(() => undefined)
                    throw secondErr
                }
            } else {
                await input.disk.renameDir(fromResolved.diskPath, toResolved.diskPath)
            }
            renamedOnDisk = true
        } else {
            await input.disk.mkdir(toResolved.diskPath)
            createdOnDisk = true
        }
        await input.disk.authorizeDirectory(toResolved.diskPath)
    } catch (error) {
        await rollbackDisk()
        return {
            ok: false,
            reason: error instanceof Error
                ? `디스크 폴더 이름을 바꾸지 못했어요: ${error.message}`
                : '디스크 폴더 이름을 바꾸지 못했어요. 폴더 안의 파일이 열려 있는지 확인해 주세요.',
        }
    }

    const nowIso = input.nowIso ?? new Date().toISOString()
    const rewrittenFolders: string[] = []
    for (const folder of existing) {
        const nextName = rewriteLibraryFolderPrefix(folder, oldNorm, newNorm)
        for (const anc of expandLibraryFolderAncestors(nextName)) {
            if (!rewrittenFolders.some(item => item.toLowerCase() === anc.toLowerCase())) {
                rewrittenFolders.push(anc)
            }
        }
    }

    const nextPresets = input.kind === 'preset'
        ? input.presets.map(p => (
            isLibraryFolderOrDescendant(p.folder || DEFAULT_LIBRARY_FOLDER_NAME, oldNorm)
                ? { ...p, folder: rewriteLibraryFolderPrefix(p.folder || DEFAULT_LIBRARY_FOLDER_NAME, oldNorm, newNorm), updatedAt: nowIso }
                : p
        ))
        : input.presets

    const nextCharacters = input.kind === 'character'
        ? input.characters.map(c => (
            isLibraryFolderOrDescendant(c.folder || DEFAULT_LIBRARY_FOLDER_NAME, oldNorm)
                ? { ...c, folder: rewriteLibraryFolderPrefix(c.folder || DEFAULT_LIBRARY_FOLDER_NAME, oldNorm, newNorm), updatedAt: nowIso }
                : c
        ))
        : input.characters

    const nextState: WorkbenchStateDocument = {
        ...input.state,
        libFolders: {
            ...input.state.libFolders,
            [input.kind]: rewrittenFolders,
        },
        updatedAt: nowIso,
    }

    return {
        ok: true,
        oldFolderName: oldNorm,
        newFolderName: newNorm,
        fromPath: fromResolved.diskPath,
        toPath: toResolved.diskPath,
        nextState,
        nextPresets,
        nextCharacters,
        rollbackDisk,
    }
}

/**
 * Command: deletes a library folder (and its nested descendants) from `libFolders`,
 * reassigning items in those folders to `'미분류'`, and removes empty directories bottom-up on disk
 * (NEVER deletes non-empty user files on disk).
 */
export async function deleteRealLibraryFolderCommand(input: {
    readonly disk: WorkbenchDiskPort
    readonly state: WorkbenchStateDocument
    readonly kind: 'preset' | 'character'
    readonly folderName: string
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly nowIso?: string
}): Promise<{
    readonly ok: true
    readonly removedFolders: readonly string[]
    readonly retainedNonEmptyDiskPaths: readonly string[]
    readonly previousItemFolders: Readonly<Record<string, string>>
    readonly nextState: WorkbenchStateDocument
    readonly nextPresets: readonly PromptPresetRecord[]
    readonly nextCharacters: readonly WorkbenchCharacterRecord[]
} | { readonly ok: false; readonly reason: string }> {
    const norm = normalizeLibraryFolderPath(input.folderName)
    if (!norm) return { ok: false, reason: '폴더 이름이 올바르지 않아요.' }
    if (norm === DEFAULT_LIBRARY_FOLDER_NAME) {
        return { ok: false, reason: `'${DEFAULT_LIBRARY_FOLDER_NAME}' 기본 폴더는 삭제할 수 없어요.` }
    }

    const existing = input.state.libFolders[input.kind]
    const removedFolders = existing.filter(f => isLibraryFolderOrDescendant(f, norm))
    const remainingFolders = existing.filter(f => !isLibraryFolderOrDescendant(f, norm))
    if (!remainingFolders.some(f => f === DEFAULT_LIBRARY_FOLDER_NAME)) {
        remainingFolders.unshift(DEFAULT_LIBRARY_FOLDER_NAME)
    }

    const roots = await input.disk.getStorageRoots()
    const retainedNonEmptyDiskPaths: string[] = []

    // Remove deepest folders first so newly emptied parents can also be removed cleanly.
    const sortedDeepestFirst = [...removedFolders].sort((a, b) => b.split('/').length - a.split('/').length)
    for (const folder of sortedDeepestFirst) {
        const res = resolveLibraryFolderDiskPath(roots, input.kind, folder)
        if (!res.ok) continue
        if (await input.disk.exists(res.diskPath)) {
            if (await input.disk.isEmptyDir(res.diskPath)) {
                await input.disk.removeEmptyDir(res.diskPath).catch(() => {
                    retainedNonEmptyDiskPaths.push(res.diskPath)
                })
            } else {
                retainedNonEmptyDiskPaths.push(res.diskPath)
            }
        }
    }

    const nowIso = input.nowIso ?? new Date().toISOString()
    const previousItemFolders: Record<string, string> = {}

    const nextPresets = input.kind === 'preset'
        ? input.presets.map(p => {
            const cur = p.folder || DEFAULT_LIBRARY_FOLDER_NAME
            if (!isLibraryFolderOrDescendant(cur, norm)) return p
            previousItemFolders[p.id] = cur
            return { ...p, folder: DEFAULT_LIBRARY_FOLDER_NAME, updatedAt: nowIso }
        })
        : input.presets

    const nextCharacters = input.kind === 'character'
        ? input.characters.map(c => {
            const cur = c.folder || DEFAULT_LIBRARY_FOLDER_NAME
            if (!isLibraryFolderOrDescendant(cur, norm)) return c
            previousItemFolders[c.id] = cur
            return { ...c, folder: DEFAULT_LIBRARY_FOLDER_NAME, updatedAt: nowIso }
        })
        : input.characters

    const nextState: WorkbenchStateDocument = {
        ...input.state,
        libFolders: {
            ...input.state.libFolders,
            [input.kind]: remainingFolders,
        },
        updatedAt: nowIso,
    }

    return {
        ok: true,
        removedFolders,
        retainedNonEmptyDiskPaths,
        previousItemFolders,
        nextState,
        nextPresets,
        nextCharacters,
    }
}

/** Checks disk existence for each library folder without ever deleting DB items (ADR-021 #2). */
export async function inspectRealLibraryFoldersCommand(input: {
    readonly disk: WorkbenchDiskPort
    readonly kind: 'preset' | 'character'
    readonly folderNames: readonly string[]
}): Promise<Readonly<Record<string, { readonly diskPath: string; readonly exists: boolean }>>> {
    const roots = await input.disk.getStorageRoots()
    const out: Record<string, { readonly diskPath: string; readonly exists: boolean }> = {}
    for (const name of input.folderNames) {
        const res = resolveLibraryFolderDiskPath(roots, input.kind, name)
        if (!res.ok) continue
        const present = await input.disk.exists(res.diskPath)
        out[name] = { diskPath: res.diskPath, exists: present }
    }
    return out
}

/** Command: toggles a parameter part (`settings` | `refs` | `size`) between shared and scene-own. */
export function toggleWorkbenchPartCommand(input: {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly part: WorkbenchPartKey
    readonly nowIso?: string
}): { readonly state: WorkbenchStateDocument; readonly scene: SceneWorkbenchRecord; readonly isShared: boolean } {
    const nowIso = input.nowIso ?? new Date().toISOString()
    const isCurrentlyShared = input.state.pins.includes(input.part)
    if (isCurrentlyShared) {
        // Copy current shared part values into scene.own before unpinning.
        const nextOwn: WorkbenchParts = {
            ...input.scene.own,
            [input.part]: structuredClone(input.state.shared[input.part]),
        }
        return {
            state: {
                ...input.state,
                pins: input.state.pins.filter(p => p !== input.part),
                updatedAt: nowIso,
            },
            scene: { ...input.scene, own: nextOwn, updatedAt: nowIso },
            isShared: false,
        }
    }
    // Promote scene.own part values into shared before pinning.
    const nextShared: WorkbenchParts = {
        ...input.state.shared,
        [input.part]: structuredClone(input.scene.own[input.part]),
    }
    return {
        state: {
            ...input.state,
            shared: nextShared,
            pins: [...input.state.pins, input.part],
            updatedAt: nowIso,
        },
        scene: input.scene,
        isShared: true,
    }
}

/** Command: updates a character's position within a specific scene ('auto', 'A1'..'E5', or {x,y}). */
export function setSceneCharacterPositionCommand(
    scene: SceneWorkbenchRecord,
    characterId: string,
    position: CharacterPositionValue,
    nowIso = new Date().toISOString(),
): SceneWorkbenchRecord {
    const nextPositions: Record<string, CharacterPositionValue> = { ...scene.positions }
    if (position === 'auto') {
        delete nextPositions[characterId]
    } else {
        nextPositions[characterId] = position
    }
    return {
        ...scene,
        positions: nextPositions,
        updatedAt: nowIso,
    }
}

/** Command: adds or removes a reference image in the effective `refs` part (shared or scene-own). */
export function updateRefImagesCommand(input: {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord
    readonly refKind: WorkbenchRefKind
    readonly op: { readonly kind: 'add'; readonly image: WorkbenchRefImageItem } | { readonly kind: 'remove'; readonly imageId: string }
    readonly nowIso?: string
}): { readonly state: WorkbenchStateDocument; readonly scene: SceneWorkbenchRecord } {
    const nowIso = input.nowIso ?? new Date().toISOString()
    const isShared = input.state.pins.includes('refs')
    const currentRefs = isShared ? input.state.shared.refs : input.scene.own.refs
    const listKey = `${input.refKind}Images` as const
    const nextList = input.op.kind === 'add'
        ? [...currentRefs[listKey], input.op.image]
        : currentRefs[listKey].filter(img => img.id !== (input.op as { readonly kind: 'remove'; readonly imageId: string }).imageId)

    const nextRefs = {
        ...currentRefs,
        [listKey]: nextList,
        ...(input.op.kind === 'add' ? { [input.refKind]: true } : {}),
    }

    if (isShared) {
        return {
            state: {
                ...input.state,
                shared: { ...input.state.shared, refs: nextRefs },
                updatedAt: nowIso,
            },
            scene: input.scene,
        }
    }
    return {
        state: input.state,
        scene: {
            ...input.scene,
            own: { ...input.scene.own, refs: nextRefs },
            updatedAt: nowIso,
        },
    }
}

/**
 * Command: forks an existing preset into a brand-new preset and swaps the owner's
 * flow/ucFlow link in place without touching the original preset (Decision 21 `forkPreset`).
 */
export function forkPresetCommand(input: {
    readonly dataset: WorkbenchDataset
    readonly ownerKind: 'scene' | 'character'
    readonly ownerId: string
    readonly oldPresetId: string
    readonly newPreset: {
        readonly id: string
        readonly folder: string
        readonly name: string
        readonly prompt: string
        readonly uc: string
    }
    readonly nowIso?: string
}): {
    readonly created: PromptPresetRecord
    readonly presets: readonly PromptPresetRecord[]
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly characters: readonly WorkbenchCharacterRecord[]
} | null {
    const cleanName = input.newPreset.name.trim()
    if (!cleanName) return null
    const nowIso = input.nowIso ?? new Date().toISOString()
    const cleanFolder = normalizeLibraryFolderPath(input.newPreset.folder || DEFAULT_LIBRARY_FOLDER_NAME)
        ?? DEFAULT_LIBRARY_FOLDER_NAME

    const created: PromptPresetRecord = {
        id: input.newPreset.id,
        folder: cleanFolder,
        name: cleanName,
        prompt: input.newPreset.prompt,
        uc: input.newPreset.uc,
        createdAt: nowIso,
        updatedAt: nowIso,
    }
    const nextPresets = [...input.dataset.presets, created]
    const ctx: FlowContext = {
        base: input.dataset.state.base,
        uc: input.dataset.state.uc,
        presetById: buildPresetLookup(nextPresets),
    }

    if (input.ownerKind === 'scene') {
        const scene = input.dataset.scenes[input.ownerId]
        if (!scene) return null
        const swapped = swapPresetInOwner(scene, input.oldPresetId, created.id, ctx)
        return {
            created,
            presets: nextPresets,
            scenes: { ...input.dataset.scenes, [scene.sceneId]: { ...swapped, updatedAt: nowIso } },
            characters: input.dataset.characters,
        }
    }

    const charIdx = input.dataset.characters.findIndex(c => c.id === input.ownerId)
    if (charIdx < 0) return null
    const swapped = swapPresetInOwner(input.dataset.characters[charIdx], input.oldPresetId, created.id, ctx)
    const nextChars = [...input.dataset.characters]
    nextChars[charIdx] = { ...swapped, updatedAt: nowIso }
    return {
        created,
        presets: nextPresets,
        scenes: input.dataset.scenes,
        characters: nextChars,
    }
}

/**
 * Command: updates a preset and re-syncs all scene/character `ucFlow`s when its UC changed.
 * The name is stored as typed unless `normalizeName` is set: a name being edited may be empty or end in a space.
 */
export function updatePresetCommand(input: {
    readonly dataset: WorkbenchDataset
    readonly presetId: string
    readonly patch: Partial<Pick<PromptPresetRecord, 'folder' | 'name' | 'prompt' | 'uc'>>
    readonly normalizeName?: boolean
    readonly nowIso?: string
}): {
    readonly presets: readonly PromptPresetRecord[]
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly characters: readonly WorkbenchCharacterRecord[]
} | null {
    const idx = input.dataset.presets.findIndex(p => p.id === input.presetId)
    if (idx < 0) return null
    const nowIso = input.nowIso ?? new Date().toISOString()
    const current = input.dataset.presets[idx]
    const updated: PromptPresetRecord = {
        ...current,
        ...(input.patch.folder !== undefined
            ? { folder: normalizeLibraryFolderPath(input.patch.folder) ?? DEFAULT_LIBRARY_FOLDER_NAME }
            : {}),
        ...(input.patch.name !== undefined
            ? { name: input.normalizeName ? input.patch.name.trim() : input.patch.name }
            : {}),
        ...(input.patch.prompt !== undefined ? { prompt: input.patch.prompt } : {}),
        ...(input.patch.uc !== undefined ? { uc: input.patch.uc } : {}),
        updatedAt: nowIso,
    }
    const nextPresets = [...input.dataset.presets]
    nextPresets[idx] = updated

    if (input.patch.uc === undefined) {
        return { presets: nextPresets, scenes: input.dataset.scenes, characters: input.dataset.characters }
    }

    const presetById = buildPresetLookup(nextPresets)
    const nextScenes: Record<string, SceneWorkbenchRecord> = {}
    for (const [sceneId, scene] of Object.entries(input.dataset.scenes)) {
        nextScenes[sceneId] = {
            ...scene,
            ucFlow: syncUcPresetsFlow(scene.flow, scene.ucFlow, scene.ucUnpacked, presetById),
        }
    }
    const nextCharacters = input.dataset.characters.map(char => ({
        ...char,
        ucFlow: syncUcPresetsFlow(char.flow, char.ucFlow, char.ucUnpacked, presetById),
    }))
    return { presets: nextPresets, scenes: nextScenes, characters: nextCharacters }
}

/** Command: deletes presets to trash, stripping them from all flows and capturing exact restore links. */
export function deletePresetsToTrashCommand(input: {
    readonly dataset: WorkbenchDataset
    readonly presetIds: readonly string[]
    readonly nowIso?: string
}): {
    readonly trashed: readonly TrashedPresetPayload[]
    readonly presets: readonly PromptPresetRecord[]
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly characters: readonly WorkbenchCharacterRecord[]
} {
    const idSet = new Set(input.presetIds)
    const gone = input.dataset.presets.filter(p => idSet.has(p.id))
    if (gone.length === 0) {
        return {
            trashed: [],
            presets: input.dataset.presets,
            scenes: input.dataset.scenes,
            characters: input.dataset.characters,
        }
    }

    const trashed: TrashedPresetPayload[] = gone.map(preset => {
        const links: TrashFlowRestoreLink[] = []
        for (const scene of Object.values(input.dataset.scenes)) {
            const link = capturePresetLinkFromOwner('scene', scene.sceneId, scene, preset.id)
            if (link) links.push(link)
        }
        for (const char of input.dataset.characters) {
            const link = capturePresetLinkFromOwner('character', char.id, char, preset.id)
            if (link) links.push(link)
        }
        return { item: preset, folder: preset.folder || DEFAULT_LIBRARY_FOLDER_NAME, links }
    })

    const nextPresets = input.dataset.presets.filter(p => !idSet.has(p.id))
    const ctx: FlowContext = {
        base: input.dataset.state.base,
        uc: input.dataset.state.uc,
        presetById: buildPresetLookup(nextPresets),
    }

    const nextScenes: Record<string, SceneWorkbenchRecord> = {}
    for (const [sceneId, scene] of Object.entries(input.dataset.scenes)) {
        let updated = scene
        for (const id of idSet) {
            updated = unlinkPresetInOwner(updated, id, ctx).owner
        }
        nextScenes[sceneId] = updated
    }

    const nextCharacters = input.dataset.characters.map(char => {
        let updated = char
        for (const id of idSet) {
            updated = unlinkPresetInOwner(updated, id, ctx).owner
        }
        return updated
    })

    return { trashed, presets: nextPresets, scenes: nextScenes, characters: nextCharacters }
}

/** Command: restores trashed presets back to their exact flow/ucFlow slots across scenes and characters. */
export function restorePresetsFromTrashCommand(input: {
    readonly dataset: WorkbenchDataset
    readonly payloads: readonly TrashedPresetPayload[]
}): {
    readonly presets: readonly PromptPresetRecord[]
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
    readonly characters: readonly WorkbenchCharacterRecord[]
} {
    const existingIds = new Set(input.dataset.presets.map(p => p.id))
    const nextPresets = [...input.dataset.presets]
    for (const payload of input.payloads) {
        if (!existingIds.has(payload.item.id)) {
            nextPresets.push(payload.item)
            existingIds.add(payload.item.id)
        }
    }

    const ctx: FlowContext = {
        base: input.dataset.state.base,
        uc: input.dataset.state.uc,
        presetById: buildPresetLookup(nextPresets),
    }

    const nextScenes: Record<string, SceneWorkbenchRecord> = { ...input.dataset.scenes }
    const nextCharacters = [...input.dataset.characters]

    // Group links per owner and sort by ascending flowIndex so batch restore reproduces exact original slots.
    const sceneLinksByOwner = new Map<string, Array<{ readonly presetId: string; readonly link: TrashFlowRestoreLink }>>()
    const charLinksByOwner = new Map<string, Array<{ readonly presetId: string; readonly link: TrashFlowRestoreLink }>>()
    for (const payload of input.payloads) {
        for (const link of payload.links) {
            if (link.ownerKind === 'scene') {
                const list = sceneLinksByOwner.get(link.ownerId) ?? []
                list.push({ presetId: payload.item.id, link })
                sceneLinksByOwner.set(link.ownerId, list)
            } else {
                const list = charLinksByOwner.get(link.ownerId) ?? []
                list.push({ presetId: payload.item.id, link })
                charLinksByOwner.set(link.ownerId, list)
            }
        }
    }

    for (const [sceneId, entries] of sceneLinksByOwner.entries()) {
        const scene = nextScenes[sceneId]
        if (!scene) continue
        const ordered = [...entries].sort((a, b) => a.link.flowIndex - b.link.flowIndex)
        let current = scene
        for (const entry of ordered) {
            current = restorePresetLinkToOwner(current, entry.presetId, entry.link, ctx)
        }
        nextScenes[sceneId] = current
    }

    for (const [charId, entries] of charLinksByOwner.entries()) {
        const charIdx = nextCharacters.findIndex(c => c.id === charId)
        if (charIdx < 0) continue
        const ordered = [...entries].sort((a, b) => a.link.flowIndex - b.link.flowIndex)
        let current = nextCharacters[charIdx]
        for (const entry of ordered) {
            current = restorePresetLinkToOwner(current, entry.presetId, entry.link, ctx)
        }
        nextCharacters[charIdx] = current
    }

    return { presets: nextPresets, scenes: nextScenes, characters: nextCharacters }
}

/** Command: deletes characters to trash and captures scene linkage positions for exact restore. */
export function deleteCharactersToTrashCommand(input: {
    readonly dataset: WorkbenchDataset
    readonly characterIds: readonly string[]
}): {
    readonly trashed: readonly TrashedCharacterPayload[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
} {
    const idSet = new Set(input.characterIds)
    const gone = input.dataset.characters.filter(c => idSet.has(c.id))
    if (gone.length === 0) {
        return { trashed: [], characters: input.dataset.characters, scenes: input.dataset.scenes }
    }

    const trashed: TrashedCharacterPayload[] = gone.map(char => {
        const sceneLinks: Array<{ readonly sceneId: string; readonly index: number }> = []
        for (const scene of Object.values(input.dataset.scenes)) {
            const idx = scene.characterIds.indexOf(char.id)
            if (idx >= 0) sceneLinks.push({ sceneId: scene.sceneId, index: idx })
        }
        return { item: char, folder: char.folder || DEFAULT_LIBRARY_FOLDER_NAME, sceneLinks }
    })

    const nextCharacters = input.dataset.characters.filter(c => !idSet.has(c.id))
    const nextScenes: Record<string, SceneWorkbenchRecord> = {}
    for (const [sceneId, scene] of Object.entries(input.dataset.scenes)) {
        nextScenes[sceneId] = {
            ...scene,
            characterIds: scene.characterIds.filter(id => !idSet.has(id)),
        }
    }

    return { trashed, characters: nextCharacters, scenes: nextScenes }
}

/** Command: restores trashed characters back into scenes at their original characterIds index. */
export function restoreCharactersFromTrashCommand(input: {
    readonly dataset: WorkbenchDataset
    readonly payloads: readonly TrashedCharacterPayload[]
}): {
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly scenes: Readonly<Record<string, SceneWorkbenchRecord>>
} {
    const existingIds = new Set(input.dataset.characters.map(c => c.id))
    const nextCharacters = [...input.dataset.characters]
    const nextScenes: Record<string, SceneWorkbenchRecord> = { ...input.dataset.scenes }

    // Group scene character links per scene and sort by ascending index so multi-delete undo restores exact slots.
    const linksByScene = new Map<string, Array<{ readonly characterId: string; readonly index: number }>>()
    for (const payload of input.payloads) {
        if (!existingIds.has(payload.item.id)) {
            nextCharacters.push(payload.item)
            existingIds.add(payload.item.id)
        }
        for (const link of payload.sceneLinks) {
            const list = linksByScene.get(link.sceneId) ?? []
            list.push({ characterId: payload.item.id, index: link.index })
            linksByScene.set(link.sceneId, list)
        }
    }

    for (const [sceneId, entries] of linksByScene.entries()) {
        const scene = nextScenes[sceneId]
        if (!scene) continue
        const nextIds = [...scene.characterIds]
        const ordered = [...entries].sort((a, b) => a.index - b.index)
        for (const entry of ordered) {
            if (nextIds.includes(entry.characterId)) continue
            nextIds.splice(Math.min(entry.index, nextIds.length), 0, entry.characterId)
        }
        nextScenes[sceneId] = { ...scene, characterIds: nextIds }
    }

    return { characters: nextCharacters, scenes: nextScenes }
}

/**
 * Projects a workbench scene record onto `SceneAuthoringRecord` v1 fields so MCP
 * (`scene.resolve_many`, `generation.plan`) reads exact up-to-date values without
 * altering `SceneAuthoringRecord` strict schema keys (ADR-021 #11).
 */
export function projectWorkbenchToSceneAuthoring(input: {
    readonly baseRecord: SceneAuthoringRecord
    readonly state: WorkbenchStateDocument
    readonly workbenchScene: SceneWorkbenchRecord
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
}): SceneAuthoringRecord {
    const presetById = buildPresetLookup(input.presets)
    const effective = resolveEffectiveSceneParts(input.state, input.workbenchScene)
    const normalizedSettings = normalizeWorkbenchSettingsForModel(effective.settings)
    const assembled = assembleScenePrompts({
        state: input.state,
        scene: input.workbenchScene,
        presetById,
        promptTextMode: input.baseRecord.promptTextMode,
        includeModelPresets: false,
    })

    const charById = new Map(input.characters.map(c => [c.id, c]))
    const connectedChars = input.workbenchScene.characterIds
        .map(id => charById.get(id))
        .filter((c): c is WorkbenchCharacterRecord => c !== undefined)
    const characterCaptions = connectedChars.map(char => {
        const charAssembled = assembleCharacterPrompts({ character: char, presetById })
        const pos = input.workbenchScene.positions[char.id] ?? 'auto'
        return {
            id: char.id,
            name: char.name,
            prompt: charAssembled.prompt,
            negative: normalizedSettings.suppressCustomUc ? '' : charAssembled.uc,
            enabled: true,
            position: gridCellToCoords(pos),
        }
    })

    // Only connected characters determine use_coords; orphaned keys in positions never leak.
    const hasExplicitPos = connectedChars.some(char => {
        const pos = input.workbenchScene.positions[char.id]
        return pos !== undefined && pos !== 'auto'
    })

    return {
        ...input.baseRecord,
        scenePrompt: assembled.prompt,
        prompts: {
            base: '',
            additional: assembled.prompt,
            character: input.baseRecord.prompts?.character ?? '',
            negative: normalizedSettings.suppressCustomUc ? '' : assembled.uc,
            characterNegative: input.baseRecord.prompts?.characterNegative ?? '',
        },
        characterCaptions,
        characterPositionEnabled: characterCaptions.length > 0 && hasExplicitPos,
        generation: {
            ...input.baseRecord.generation,
            model: normalizedSettings.model,
            steps: normalizedSettings.steps,
            cfgScale: normalizedSettings.guidance,
            cfgRescale: normalizedSettings.rescale,
            sampler: normalizedSettings.sampler,
            scheduler: normalizedSettings.noise,
            variety: normalizedSettings.variety,
            qualityToggle: qualityPresetToLegacyToggle(normalizedSettings.quality),
            ucPreset: ucPresetIdToIndex(normalizedSettings.ucPreset),
        },
        width: effective.size.width,
        height: effective.size.height,
    }
}

/**
 * Syncs a `SceneWorkbenchRecord` when MCP (`scene.patch_many`) advanced `SceneDocument.revision`
 * past `workbench.syncedDocumentRevision` (ADR-021 #11-5).
 */
export function syncSceneWorkbenchFromMcpDocument(input: {
    readonly document: SceneDocument
    readonly scene: SceneAuthoringRecord
    readonly existing?: SceneWorkbenchRecord
    readonly state?: Pick<WorkbenchStateDocument, 'base' | 'uc' | 'shared' | 'pins'>
    readonly presets?: readonly PromptPresetRecord[]
    readonly nowIso?: string
}): { readonly record: SceneWorkbenchRecord; readonly unpackedPresetChips: boolean } {
    const nowIso = input.nowIso ?? new Date().toISOString()
    if (input.existing && input.existing.syncedDocumentRevision >= input.document.revision) {
        return { record: input.existing, unpackedPresetChips: false }
    }

    const positiveRaw = [input.scene.prompts?.base, input.scene.prompts?.additional ?? input.scene.scenePrompt]
        .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
        .join(', ')
    const negativeRaw = input.scene.prompts?.negative ?? ''

    // Compare against current normalized projection so unrelated revision bumps or V5 Medium
    // fixed-setting projections never wipe intact preset/base chips or saved user settings.
    const existingEffective = input.existing && input.state
        ? resolveEffectiveSceneParts(input.state, input.existing)
        : (input.existing ? input.existing.own : null)
    const existingNormalized = existingEffective
        ? normalizeWorkbenchSettingsForModel(existingEffective.settings)
        : null

    const currentAssembled = input.existing && input.state
        ? assembleScenePrompts({
            state: input.state,
            scene: input.existing,
            presetById: buildPresetLookup(input.presets ?? []),
            promptTextMode: input.scene.promptTextMode,
            includeModelPresets: false,
        })
        : null
    const expectedNegative = existingNormalized?.suppressCustomUc
        ? ''
        : (currentAssembled ? currentAssembled.uc : (input.existing?.uc ?? ''))

    const promptChanged = !input.existing
        || (currentAssembled ? currentAssembled.prompt.trim() !== positiveRaw.trim() : input.existing.prompt.trim() !== positiveRaw.trim())
    const ucChanged = !input.existing
        || expectedNegative.trim() !== negativeRaw.trim()

    const unpackedPromptPresets = Boolean(promptChanged && input.existing?.flow.some(e => e.kind === 'preset'))
    const unpackedUcPresets = Boolean(ucChanged && input.existing?.ucFlow.some(e => e.kind === 'preset'))

    const flow: PromptFlowEntry[] = promptChanged
        ? (positiveRaw.length > 0 ? [{ kind: 'tag', text: positiveRaw }] : [])
        : [...input.existing!.flow]
    const ucFlow: UcFlowEntry[] = ucChanged
        ? (negativeRaw.length > 0 ? [{ kind: 'tag', text: negativeRaw }] : [])
        : [...input.existing!.ucFlow]

    const gen = input.scene.generation
    const baseParts = input.existing?.own ?? createDefaultWorkbenchParts()
    const nextSettings = { ...baseParts.settings }
    if (gen?.model && gen.model !== existingNormalized?.model) nextSettings.model = gen.model
    if (gen?.steps !== undefined && gen.steps !== existingNormalized?.steps) nextSettings.steps = gen.steps
    if (gen?.cfgScale !== undefined && gen.cfgScale !== existingNormalized?.guidance) nextSettings.guidance = gen.cfgScale
    if (gen?.cfgRescale !== undefined && gen.cfgRescale !== existingNormalized?.rescale) nextSettings.rescale = gen.cfgRescale
    if (gen?.sampler && gen.sampler !== existingNormalized?.sampler) nextSettings.sampler = gen.sampler as typeof baseParts.settings.sampler
    if (gen?.scheduler && gen.scheduler !== existingNormalized?.noise) nextSettings.noise = gen.scheduler as typeof baseParts.settings.noise
    if (gen?.variety !== undefined && gen.variety !== existingNormalized?.variety) nextSettings.variety = gen.variety
    if (
        gen?.qualityToggle !== undefined
        && existingNormalized !== null
        && gen.qualityToggle !== qualityPresetToLegacyToggle(existingNormalized.quality)
    ) {
        nextSettings.quality = legacyQualityToggleToPreset(gen.qualityToggle)
    } else if (gen?.qualityToggle !== undefined && existingNormalized === null) {
        nextSettings.quality = legacyQualityToggleToPreset(gen.qualityToggle)
    }
    if (
        gen?.ucPreset !== undefined
        && (existingNormalized === null || gen.ucPreset !== ucPresetIdToIndex(existingNormalized.ucPreset))
    ) {
        nextSettings.ucPreset = ucPresetIndexToId(gen.ucPreset)
    }

    const nextOwn = createDefaultWorkbenchParts({
        settings: nextSettings,
        refs: baseParts.refs,
        size: {
            width: input.scene.width ?? baseParts.size.width,
            height: input.scene.height ?? baseParts.size.height,
        },
    })

    return {
        record: {
            sceneId: input.scene.id,
            presetId: input.document.presetId,
            flow,
            ucFlow,
            baseUnpacked: promptChanged ? true : input.existing!.baseUnpacked,
            globalUcUnpacked: ucChanged ? true : input.existing!.globalUcUnpacked,
            ucUnpacked: ucChanged ? [] : [...input.existing!.ucUnpacked],
            prompt: promptChanged ? positiveRaw : input.existing!.prompt,
            uc: ucChanged ? negativeRaw : input.existing!.uc,
            characterIds: input.existing?.characterIds ?? [],
            positions: input.existing?.positions ?? {},
            own: nextOwn,
            syncedDocumentRevision: input.document.revision,
            rawLegacyBlock: (promptChanged || ucChanged) ? true : input.existing!.rawLegacyBlock,
            updatedAt: nowIso,
        },
        unpackedPresetChips: unpackedPromptPresets || unpackedUcPresets,
    }
}

export {
    dropFlowItemInOwner,
    linkPresetInOwner,
    moveFlowItemInOwner,
    parsePromptToFlow,
    serializeOwnFlow,
    setFlowSlotInOwner,
    toggleFlowBreakInOwner,
    unlinkPresetInOwner,
    unpackGlobalInScene,
    unpackPresetInOwner,
    unpackUcPresetInScene,
}
